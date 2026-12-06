import type { Flow, FlowNode, Tone } from "./chart.ts"

export type Role = "space" | "node" | "border" | "edge" | "return" | "muted"
export type FlowSpan = { text: string; role: Role; tone?: Tone }
type Route = {
  index: number
  from: number
  to: number
  label?: string
  back: boolean
  lane: number | null
  sourceRow?: number
  targetRow?: number
}
export type FlowLayout = {
  rows: FlowSpan[][]
  details: FlowSpan[]
  compact: boolean
  order: string[]
  routes: Route[]
}

const MAX_ROWS = 160
const MIN_BOX = 10
const widthOf = (s: string) => Bun.stringWidth(s)
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })
const span = (text: string, role: Role, tone?: Tone): FlowSpan => ({ text, role, ...(tone ? { tone } : {}) })
const spaces = (n: number) => " ".repeat(Math.max(0, n))
const pad = (text: string, width: number) => text + spaces(width - widthOf(text))

// Wrap without splitting a grapheme (including emoji and combining marks).
// Prefer word boundaries; long identifiers may wrap across several lines.
export function wrapFlowLabel(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ""
  const flush = () => {
    if (line) lines.push(line)
    line = ""
  }
  for (const word of text.trim().split(/\s+/u)) {
    if (widthOf(line + (line ? " " : "") + word) <= width) {
      line += (line ? " " : "") + word
      continue
    }
    flush()
    for (const { segment } of graphemes.segment(word)) {
      if (line && widthOf(line + segment) > width) flush()
      line += segment
    }
  }
  flush()
  return lines.length ? lines : [""]
}

// Stable topological order where possible. If a cycle prevents progress,
// start its earliest remaining node; all original edges are still routed.
function ordered(flow: Flow): FlowNode[] {
  const pending = new Map(flow.nodes.map((n) => [n.id, n]))
  const indegree = new Map(flow.nodes.map((n) => [n.id, 0]))
  const outgoing = new Map<string, string[]>()
  for (const e of flow.edges) {
    indegree.set(e.to, indegree.get(e.to)! + 1)
    if (!outgoing.has(e.from)) outgoing.set(e.from, [])
    outgoing.get(e.from)!.push(e.to)
  }
  const result: FlowNode[] = []
  while (pending.size) {
    const next = [...pending.values()].find((n) => indegree.get(n.id) === 0) ?? pending.values().next().value!
    result.push(next)
    pending.delete(next.id)
    for (const to of outgoing.get(next.id) ?? []) indegree.set(to, indegree.get(to)! - 1)
  }
  return result
}

function routesFor(flow: Flow, nodes: FlowNode[]): { routes: Route[]; lanes: number } {
  const positions = new Map(nodes.map((n, i) => [n.id, i]))
  const direct = new Set<number>()
  const routes = flow.edges.map((e, index): Route => {
    const from = positions.get(e.from)!,
      to = positions.get(e.to)!
    const down = to === from + 1 && !direct.has(from)
    if (down) direct.add(from)
    return { index, from, to, label: e.label, back: to <= from, lane: down ? null : -1 }
  })
  // Interval coloring gives independent lanes to overlapping side edges.
  // Nonoverlapping intervals reuse the same lane, keeping the gutter narrow.
  const ends: number[] = []
  const side = routes
    .filter((r) => r.lane !== null)
    .sort(
      (a, b) =>
        Math.min(a.from, a.to) - Math.min(b.from, b.to) ||
        Math.max(a.from, a.to) - Math.max(b.from, b.to) ||
        a.index - b.index,
    )
  for (const r of side) {
    const lo = Math.min(r.from, r.to),
      hi = Math.max(r.from, r.to)
    let lane = ends.findIndex((end) => end < lo)
    if (lane < 0) lane = ends.length
    ends[lane] = hi
    r.lane = lane
  }
  return { routes, lanes: ends.length }
}

function edgeText(r: Route) {
  return (r.back ? "↺ " : "") + (r.from + 1) + " → " + (r.to + 1) + (r.label ? "  ·  " + r.label : "")
}

function compact(nodes: FlowNode[], routes: Route[], width: number): FlowLayout {
  const rows = nodes.flatMap((n, i) =>
    wrapFlowLabel(i + 1 + ". " + n.label, width).map((text) => [span(text, "node", n.color)]),
  )
  const details = routes.map((r) => span(edgeText(r), r.back ? "return" : "edge"))
  return { rows, details, compact: true, order: nodes.map((n) => n.id), routes }
}

const N = 1,
  E = 2,
  S = 4,
  W = 8
const glyph: Record<number, string> = {
  [N]: "│",
  [S]: "│",
  [E]: "─",
  [W]: "─",
  [N | S]: "│",
  [E | W]: "─",
  [E | S]: "┌",
  [W | S]: "┐",
  [E | N]: "└",
  [W | N]: "┘",
  [N | E | S]: "├",
  [N | W | S]: "┤",
  [E | S | W]: "┬",
  [E | N | W]: "┴",
  [N | E | S | W]: "┼",
}
type Connector = { mask: number; owners: Set<number>; arrow: boolean }

// One column of native text boxes. Adjacent edges go down the center;
// branches, skips and loops use orthogonal right-hand lanes with explicit
// arrowheads. A crossing is not a junction. Dense narrow graphs retain
// every node and transition in a compact, numbered representation.
export function layoutFlow(flow: Flow, width: number): FlowLayout {
  if (!Number.isInteger(width) || width < 8 || width > 120) throw new RangeError("flow width")
  const nodes = ordered(flow)
  const { routes, lanes } = routesFor(flow, nodes)
  const gutter = lanes ? 2 * lanes + 1 : 0
  const labels = nodes.map((n, i) => i + 1 + ". " + n.label)
  const boxWidth = Math.min(width - gutter, 88, Math.max(20, ...labels.map((s) => widthOf(s) + 4)))
  if (boxWidth < MIN_BOX) return compact(nodes, routes, width)
  const bodyWidth = boxWidth - 4
  const center = Math.floor(boxWidth / 2)
  const direct = new Map(routes.filter((r) => r.lane === null).map((r) => [r.from, r]))
  const sides = routes.filter((r) => r.lane !== null)
  const placements = nodes.map((node, i) => {
    const lines = wrapFlowLabel(labels[i], bodyWidth)
    // Each side endpoint gets its own port row, including self-loops.
    const ports = sides
      .flatMap((r) => [
        ...(r.from === i ? [{ route: r, outgoing: true }] : []),
        ...(r.to === i ? [{ route: r, outgoing: false }] : []),
      ])
      .sort(
        (a, b) =>
          a.route.lane! - b.route.lane! || a.route.index - b.route.index || Number(b.outgoing) - Number(a.outgoing),
      )
    return { node, lines, ports, height: Math.max(lines.length, ports.length, 1) + 2, top: 0 }
  })
  let height = 0
  for (const [i, p] of placements.entries()) {
    p.top = height
    for (const [port, endpoint] of p.ports.entries()) {
      if (endpoint.outgoing) endpoint.route.sourceRow = height + 1 + port
      else endpoint.route.targetRow = height + 1 + port
    }
    height += p.height + (i === nodes.length - 1 ? 0 : direct.has(i) ? 2 : 1)
  }
  if (height > MAX_ROWS) return compact(nodes, routes, width)
  const rows: FlowSpan[][] = Array.from({ length: height }, () => [span(spaces(boxWidth), "space")])
  const details: FlowSpan[] = []
  const border = (left: string, middle: string, right: string, connection: string | undefined, tone?: Tone) => {
    if (connection)
      return [
        span(left + middle.repeat(center - 1), "border", tone),
        span(connection, "edge"),
        span(middle.repeat(boxWidth - center - 2) + right, "border", tone),
      ]
    return [span(left + middle.repeat(boxWidth - 2) + right, "border", tone)]
  }
  for (const [i, p] of placements.entries()) {
    const tone = p.node.color
    rows[p.top] = border("╭", "─", "╮", direct.has(i - 1) ? "┴" : undefined, tone)
    const offset = Math.floor((p.height - 2 - p.lines.length) / 2)
    for (let j = 0; j < p.height - 2; j++) {
      const port = p.ports[j],
        body = p.lines[j - offset] ?? ""
      rows[p.top + j + 1] = [
        span("│", "border", tone),
        span(" " + pad(body, bodyWidth) + " ", "node", tone),
        span(port ? "├" : "│", port ? (port.route.back ? "return" : "edge") : "border", port ? undefined : tone),
      ]
    }
    const bottom = p.top + p.height - 1
    const down = direct.get(i)
    rows[bottom] = border("╰", "─", "╯", down ? "┬" : undefined, tone)
    if (down) {
      const label = down.label
      const room = boxWidth - center - 3
      const inline = label !== undefined && widthOf(label) <= room
      rows[bottom + 1] = [
        span(spaces(center), "space"),
        span("│", "edge"),
        ...(inline ? [span("  " + label, "muted")] : []),
        span(spaces(boxWidth - center - 1 - (inline ? 2 + widthOf(label!) : 0)), "space"),
      ]
      rows[bottom + 2] = [
        span(spaces(center), "space"),
        span("▼", "edge"),
        span(spaces(boxWidth - center - 1), "space"),
      ]
      down.sourceRow = bottom
      down.targetRow = bottom + 3
      if (label && !inline) details.push(span(edgeText(down), "edge"))
    }
  }

  if (gutter) {
    const cells: Connector[][] = Array.from({ length: height }, () =>
      Array.from({ length: gutter }, () => ({ mask: 0, owners: new Set<number>(), arrow: false })),
    )
    function put(x: number, y: number, bit: number, route: Route) {
      if (x < 0) return
      const cell = cells[y][x]
      cell.mask |= bit
      cell.owners.add(route.index)
    }
    function segment(x: number, y: number, x1: number, y1: number, route: Route) {
      const dx = Math.sign(x1 - x),
        dy = Math.sign(y1 - y)
      const bit = dx > 0 ? E : dx < 0 ? W : dy > 0 ? S : N
      const inverse = bit === E ? W : bit === W ? E : bit === N ? S : N
      while (x !== x1 || y !== y1) {
        put(x, y, bit, route)
        x += dx
        y += dy
        put(x, y, inverse, route)
      }
    }
    for (const r of sides) {
      const x = 2 + 2 * r.lane!,
        y = r.sourceRow!,
        target = r.targetRow!
      segment(-1, y, x, y, r)
      segment(x, y, x, target, r)
      segment(x, target, -1, target, r)
      cells[target][0].arrow = true
      details.push(span(edgeText(r), r.back ? "return" : "edge"))
    }
    let crossed = false
    for (const [y, cellsRow] of cells.entries()) {
      for (const c of cellsRow) {
        if (!c.mask) rows[y].push(span(" ", "space"))
        else if (c.owners.size > 1) {
          crossed = true
          rows[y].push(span("╪", "muted"))
        } else {
          const r = routes[c.owners.values().next().value!]
          rows[y].push(span(c.arrow ? "◀" : (glyph[c.mask] ?? "┼"), r.back ? "return" : "edge"))
        }
      }
    }
    if (crossed) details.push(span("╪ crossing, not a junction", "muted"))
  }
  // Merge adjacent runs of the same role/color before serializing native spans.
  for (const [i, row] of rows.entries()) {
    const merged: FlowSpan[] = []
    for (const part of row) {
      const last = merged.at(-1)
      if (last && last.role === part.role && last.tone === part.tone) last.text += part.text
      else merged.push({ ...part })
    }
    rows[i] = merged
  }
  return { rows, details, compact: false, order: nodes.map((n) => n.id), routes }
}
