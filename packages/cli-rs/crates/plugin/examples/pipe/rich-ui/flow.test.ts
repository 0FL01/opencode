import { test, expect } from "bun:test"
import { parseChart, parseFence, type Flow } from "./chart.ts"
import { layoutFlow, wrapFlowLabel, type FlowLayout } from "./flow.ts"
import gallery from "./gallery.json"

const example = gallery.find((p) => p.type === "flow") as Flow
const parse = (o: unknown) => parseChart(JSON.stringify(o))
const rows = (g: FlowLayout) => g.rows.map((r) => r.map((s) => s.text).join(""))
const widthOf = (s: string) => Bun.stringWidth(s)

test("flow matches the emitted nodes/edges format, including a retry loop and dashboard nesting", () => {
  expect(parse(example)).toEqual(example)
  expect(
    parse({
      type: "dashboard",
      title: "Status",
      children: [example, { type: "metric", title: "Runs", data: [["Attempts", 3]] }],
    }),
  ).toBeDefined()
  const fence = String.fromCharCode(96).repeat(3),
    body = JSON.stringify(example)
  expect(parseFence(fence + "ocui\n" + body, body)).toBeUndefined()
  expect(parseFence(fence + "ocui\n" + body + "\n" + fence, body)).toEqual(example)
})

test("invalid nodes, edges, colors and bounds are rejected rather than drawing a misleading graph", () => {
  for (const bad of [
    { ...example, v: 2 },
    { ...example, nodes: [] },
    { ...example, nodes: [example.nodes[0], example.nodes[0]] },
    { ...example, nodes: [{ id: "start", label: "\u001b[31m" }] },
    { ...example, nodes: [{ id: "start", label: "Start", color: "url" }] },
    { ...example, nodes: [{ id: "start", label: "Start", x: 0 }] },
    { ...example, nodes: Array.from({ length: 17 }, (_, i) => ({ id: String(i), label: "X" })), edges: [] },
    { ...example, edges: [{ from: "start", to: "missing" }] },
    { ...example, edges: [{ from: "start", to: "upload", label: "\u202e" }] },
    { ...example, edges: [example.edges[0], example.edges[0]] },
    { ...example, edges: Array.from({ length: 33 }, (_, i) => ({ from: "start", to: "upload", label: String(i) })) },
    { ...example, unit: "ms" },
  ])
    expect(parse(bad)).toBeUndefined()
  expect(parse({ type: "flow", title: "One", nodes: [{ id: "a", label: "Only node" }], edges: [] })).toBeDefined()
})

test("retry loops draw one arrow for every edge and reserve a back edge lane", () => {
  for (const width of [14, 36, 80, 116]) {
    const g = layoutFlow(example, width)
    expect(g.compact).toBe(false)
    expect(g.order).toEqual(["start", "upload", "expire", "failed", "retry"])
    expect(g.routes).toHaveLength(example.edges.length)
    const text = rows(g).join("\n")
    expect(text.split("▼").length - 1).toBe(4)
    expect(text.split("◀").length - 1).toBe(1)
    expect(g.details.some((p) => p.text.includes("5 → 3") && p.role === "return")).toBe(true)
    const loop = g.routes.find((r) => r.back)!
    expect(loop.sourceRow!).toBeGreaterThan(loop.targetRow!)
    expect(rows(g).every((r) => widthOf(r) <= width)).toBe(true)
    expect(g).toEqual(layoutFlow(example, width))
  }
})

test("unordered DAGs, joins, crossings, parallel edges, isolated nodes and self loops stay directed", () => {
  const flow: Flow = {
    type: "flow",
    title: "Branches",
    nodes: [
      { id: "end", label: "End" },
      { id: "start", label: "Start" },
      { id: "a", label: "A" },
      { id: "b", label: "B" },
      { id: "isolated", label: "Isolated" },
    ],
    edges: [
      { from: "start", to: "a", label: "Yes" },
      { from: "start", to: "b", label: "No" },
      { from: "a", to: "end" },
      { from: "b", to: "end" },
      { from: "start", to: "a", label: "Again" },
      { from: "b", to: "b", label: "Wait" },
    ],
  }
  expect(parse(flow)).toEqual(flow)
  const g = layoutFlow(flow, 80)
  expect(g.compact).toBe(false)
  expect(g.routes).toHaveLength(flow.edges.length)
  expect(g.order.indexOf("start")).toBeLessThan(g.order.indexOf("a"))
  expect(g.order.indexOf("a")).toBeLessThan(g.order.indexOf("end"))
  const text = rows(g).join("\n")
  expect(text).toContain("Isolated")
  expect(text.split("▼").length + text.split("◀").length - 2).toBe(flow.edges.length)
  const loop = g.routes.find((r) => r.from === r.to)!
  expect(loop.lane).not.toBeNull()
  expect(loop.sourceRow).not.toBe(loop.targetRow)
  for (const label of ["Yes", "No", "Again", "Wait"])
    expect(text + "\n" + g.details.map((p) => p.text).join("\n")).toContain(label)
  for (const a of g.routes)
    for (const b of g.routes)
      if (a.index < b.index && a.lane !== null && a.lane === b.lane) {
        const [a0, a1] = [Math.min(a.sourceRow!, a.targetRow!), Math.max(a.sourceRow!, a.targetRow!)]
        const [b0, b1] = [Math.min(b.sourceRow!, b.targetRow!), Math.max(b.sourceRow!, b.targetRow!)]
        expect(a1 < b0 || b1 < a0).toBe(true)
      }
})

test("wide graphemes and Cyrillic labels wrap without clipping or changing topology", () => {
  const text = "Привет 世界 👩‍💻 e\u0301 一二三四五六七 восемьдевятьдесять"
  const wrapped = wrapFlowLabel(text, 7)
  expect(wrapped.every((l) => widthOf(l) <= 7)).toBe(true)
  expect(wrapped.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""))
  expect(wrapped.join("\n")).toContain("👩‍💻")
  const flow: Flow = {
    type: "flow",
    title: "Unicode",
    nodes: [
      { id: "a", label: text },
      { id: "b", label: "Готово" },
    ],
    edges: [{ from: "a", to: "b" }],
  }
  const g = layoutFlow(flow, 14)
  expect(g.compact).toBe(false)
  expect(rows(g).every((r) => widthOf(r) <= 14)).toBe(true)
  expect(rows(g).join("\n")).toContain("▼")
})

test("dense narrow graphs preserve all nodes and all transitions in compact layout", () => {
  const nodes = Array.from({ length: 8 }, (_, i) => ({ id: String(i), label: "Node " + i }))
  const edges = nodes.flatMap((n, i) => nodes.slice(i + 1).map((m) => ({ from: n.id, to: m.id })))
  const f: Flow = { type: "flow", title: "Dense", nodes, edges }
  expect(parse(f)).toEqual(f)
  const g = layoutFlow(f, 14)
  expect(g.compact).toBe(true)
  expect(g.rows.length).toBe(nodes.length)
  expect(g.details.length).toBe(edges.length)
  expect(g.routes).toHaveLength(edges.length)
  expect(rows(g).every((r) => widthOf(r) <= 14)).toBe(true)
})
