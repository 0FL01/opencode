import { Plugin } from "@opencode/plugin/tui"
import { BoxRenderable, TextRenderable, StyledText, TextAttributes, RGBA } from "@opentui/core"
import { parseFence, barSegments, delta, type Panel, type Tone, type Bar, type Line, type Metric } from "./chart.ts"
import { axisFor, plotLine, xLabels } from "./plot.ts"

const MAX_WIDTH = 120
const MIN_LINE = 42
const GAP = 3
const palette = {
  blue: ["#82b1ff", "#2459a6"], green: ["#73d3ac", "#19724e"],
  red: ["#ff8b93", "#ad2536"], purple: ["#c2a4ff", "#6841aa"], orange: ["#ffd08a", "#92530d"],
} as const
const order: Tone[] = ["blue", "purple", "green", "orange", "red"]
const luminance = (c: RGBA) => {
  const f = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
}
const contrast = (a: RGBA, b: RGBA) => {
  const [x, y] = [luminance(a), luminance(b)].sort((a, b) => b - a)
  return (x + 0.05) / (y + 0.05)
}

export function dataColor(tone: Tone, background: RGBA): RGBA {
  const colors = palette[tone].map(hex => RGBA.fromHex(hex))
  return contrast(colors[0], background) >= contrast(colors[1], background) ? colors[0] : colors[1]
}

const widthOf = (s: string) => Bun.stringWidth(s)
const number = (v: number) => String(Object.is(v, -0) ? 0 : v)
const display = (v: number, unit?: string) => number(v) + (unit ? " " + unit : "")
const signed = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + number(Math.abs(v))
const changeText = (value: number, baseline: number, unit?: string) => {
  const change = delta(value, baseline)
  if (change.percent === undefined) return "Δ " + signed(change.difference) + (unit ? " " + unit : "")
  const p = change.percent
  return (p > 0 ? "+" : p < 0 ? "−" : "") + (Math.abs(p) < 0.01 && p !== 0 ? Math.abs(p).toPrecision(2) : Math.abs(p).toFixed(2)) + "%"
}

export default Plugin.define({
  id: "local-rich-ui",
  setup(context) {
    return context.markdown.registerCodeBlockRenderer("ocui", (token, claim) => {
      const spec = parseFence(token.raw, token.text)
      if (!spec) return undefined
      const available = (claim as { width?: number }).width
      // This plugin requires the responsive native claim contract. Do not
      // guess terminal width or silently clip data with a legacy renderer.
      if (!Number.isInteger(available) || available! < 18) return undefined
      const outer = Math.min(available!, MAX_WIDTH)
      const inner = outer - 4
      const theme = context.theme
      const fg = theme.text.base, muted = theme.text.muted, faint = theme.text.faint
      const background = theme.background.raised.base
      const color = (tone: Tone) => dataColor(tone, background)
      const box = (options: ConstructorParameters<typeof BoxRenderable>[1] = {}) =>
        new BoxRenderable(context.renderer, options)
      const text = (content: string | StyledText, ink = fg, bold = false, options: ConstructorParameters<typeof TextRenderable>[1] = {}) =>
        new TextRenderable(context.renderer, { content, fg: ink, attributes: bold ? TextAttributes.BOLD : 0, ...options })
      const styled = (parts: Array<[string, RGBA, RGBA?]>) => new StyledText(parts.filter(([s]) => s.length).map(([s, ink, bg]) => ({
        __isChunk: true as const, text: s, fg: ink, ...(bg ? { bg } : {}),
      })))
      const column = (width: number) => box({ width, flexDirection: "column", flexShrink: 0 })
      const row = () => box({ width: "100%", flexDirection: "row", alignItems: "flex-start", gap: GAP })
      const rule = (width: number) => text("─".repeat(width), faint, false, { width, height: 1, selectable: false, wrapMode: "none" })
      const blank = () => box({ height: 1 })
      const plain = (s: string, ink = fg, bold = false) => text(s, ink, bold, { width: "100%", wrapMode: "char" })
      const fixedLine = (parts: Array<[string, RGBA, RGBA?]>, width: number) =>
        text(styled(parts), fg, false, { width, height: 1, wrapMode: "none", selectable: false })

      function bar(panel: Bar, width: number, out: BoxRenderable) {
        const max = Math.max(...panel.data.map(p => p[1]))
        const values = panel.data.map(p => number(p[1]))
        const labelWidth = Math.max(...panel.data.map(p => widthOf(p[0])))
        const valueWidth = Math.max(...values.map(widthOf))
        const compact = width - labelWidth - valueWidth - 4 >= 12
        for (const [i, [label, value]] of panel.data.entries()) {
          const marked = label === panel.highlight
          const ink = color(marked ? "green" : "blue")
          const valueText = values[i]
          const barWidth = compact ? width - labelWidth - valueWidth - 4 : width
          const [fill, rest] = barSegments(value, max, barWidth)
          const track = theme.background.raised.high
          if (compact) {
            out.add(fixedLine([
              [label + " ".repeat(labelWidth - widthOf(label)) + "  ", marked ? ink : fg],
              [fill, ink, track], [rest, ink, track],
              ["  " + " ".repeat(valueWidth - widthOf(valueText)) + valueText, marked ? ink : fg],
            ], width))
          } else {
            const remaining = width - widthOf(label) - widthOf(valueText)
            if (remaining >= 1) out.add(fixedLine([[label + " ".repeat(remaining), fg], [valueText, ink]], width))
            else { out.add(plain(label)); out.add(plain(valueText, ink, marked)) }
            out.add(fixedLine([[fill, ink, track], [rest, ink, track]], width))
          }
        }
      }

      function line(panel: Line, width: number, out: BoxRenderable) {
        const rows = width >= 48 ? 13 : 9
        const axis = axisFor(panel, rows)
        const cols = width - axis.width - 1
        const colors = panel.series.map((s, i) => color(s.color ?? order[i % order.length]))
        // In extremely narrow windows show all samples instead of a clipped plot.
        if (cols >= 12) {
          if (axis.offset) out.add(plain("Y offset: " + axis.offset, muted))
          const plot = plotLine(panel, cols, rows, axis)
          for (const [y, cells] of plot.rows.entries()) {
            const label = axis.labels.get(y)
            const parts: Array<[string, RGBA]> = [[(label ?? "").padStart(axis.width) + (label === undefined ? "│" : "┤"), muted]]
            for (const cell of cells) {
              const ink = cell.series === "grid" ? faint : cell.series === "mixed" ? fg : colors[cell.series]
              const previous = parts.at(-1)!
              if (previous[1] === ink) previous[0] += cell.text
              else parts.push([cell.text, ink])
            }
            out.add(fixedLine(parts, width))
          }
          out.add(fixedLine([[" ".repeat(axis.width) + "└" + "─".repeat(cols), muted]], width))
          const labels = panel.labels ?? panel.series[0].data.map((_, i) => String(i + 1))
          out.add(fixedLine([[" ".repeat(axis.width + 1) + xLabels(labels, cols), muted]], width))
          if (panel.x) out.add(plain(panel.x, muted))
          for (const [i, s] of panel.series.entries()) {
            out.add(text(styled([[(i === 0 ? "━━" : i === 1 ? "┅┅" : i === 2 ? "··" : "━·") + " ", colors[i]],
              [s.label, fg], ["  " + number(s.data[0]) + " → " + number(s.data.at(-1)!), muted]]), fg, false, { width: "100%", wrapMode: "char" }))
          }
        } else {
          for (const [i, s] of panel.series.entries()) {
            out.add(plain(s.label, colors[i], true))
            for (const [j, value] of s.data.entries()) out.add(plain((panel.labels?.[j] ?? String(j + 1)) + ": " + number(value)))
          }
        }
      }

      function metric(panel: Metric, width: number, out: BoxRenderable) {
        for (const [i, [label, value, baseline]] of panel.data.entries()) {
          if (i) out.add(blank())
          out.add(plain(label, muted))
          if (baseline === undefined) {
            out.add(plain(display(value, panel.unit), fg, true))
          } else {
            const d = value - baseline
            const ink = !panel.better || d === 0 ? fg :
              color((panel.better === "higher" ? d > 0 : d < 0) ? "green" : "red")
            out.add(plain(changeText(value, baseline, panel.unit), ink, true))
            out.add(plain(number(baseline) + " → " + display(value, panel.unit)))
          }
        }
      }

      function section(panel: Panel, width: number, sameTitle = false) {
        const out = column(width)
        if (!sameTitle) out.add(plain(panel.title, fg, true))
        if (panel.unit && panel.type !== "metric") out.add(plain(panel.unit, muted))
        if (panel.type === "bar") bar(panel, width, out)
        else if (panel.type === "line") line(panel, width, out)
        else metric(panel, width, out)
        if (panel.note) out.add(plain(panel.note, muted))
        return out
      }

      // Keep the claim itself stretched; only its card is capped. Otherwise a
      // capped card can feed its own width back into the resize contract.
      const root = box({ width: "100%", flexDirection: "column" })
      const card = box({ width: outer, flexDirection: "column", border: true, borderStyle: "rounded",
        borderColor: theme.border.base, paddingLeft: 1, paddingRight: 1, paddingTop: 1, paddingBottom: 1,
        backgroundColor: background })
      card.add(plain(spec.title, fg, true))
      if (spec.type !== "dashboard") {
        card.add(section(spec, inner, true))
      } else {
        const panels = spec.children
        const groups: Panel[][] = []
        const metrics = panels.filter(p => p.type === "metric")
        const charts = panels.filter(p => p.type !== "metric")
        for (let i = 0; i < charts.length; i++) {
          const p = charts[i], next = charts[i + 1]
          if (p.type === "line" && next?.type === "line" && inner >= MIN_LINE * 2 + GAP) {
            groups.push([p, next]); i++
          } else groups.push([p])
        }
        const count = Math.max(1, Math.min(3, Math.floor((inner + GAP) / (24 + GAP))))
        for (let i = 0; i < metrics.length; i += count) groups.push(metrics.slice(i, i + count))
        for (const [i, group] of groups.entries()) {
          if (i) card.add(rule(inner))
          if (group.length === 1) card.add(section(group[0], inner, group[0].title === spec.title))
          else {
            const r = row()
            const room = inner - GAP * (group.length - 1)
            const base = Math.floor(room / group.length)
            group.forEach((p, j) => r.add(section(p, base + (j < room % group.length ? 1 : 0), p.title === spec.title)))
            card.add(r)
          }
        }
        if (spec.note) { card.add(rule(inner)); card.add(plain(spec.note, muted)) }
      }
      root.add(card)
      return root
    })
  },
})
