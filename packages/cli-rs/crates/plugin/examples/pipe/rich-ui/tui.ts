import { Plugin } from "@opencode/plugin/tui"
import { BoxRenderable, TextRenderable, StyledText, TextAttributes, RGBA } from "@opentui/core"
import {
  parseFence,
  barSegments,
  delta,
  type Panel,
  type Tone,
  type Bar,
  type Line,
  type Metric,
  type Advanced,
  type Heatmap,
  type Flame,
  type Flow,
} from "./chart.ts"
import { axisFor, plotLine, xLabels } from "./plot.ts"
import { barPng, linePng, type CellPixels, type Ink } from "./raster.ts"
import { buildGraphic, num, short, percent } from "./advanced.ts"
import { flameLayout } from "./statistics.ts"
import { layoutFlow, type FlowSpan } from "./flow.ts"

const MAX_WIDTH = 120
const MIN_LINE = 42
const GAP = 3
const mix = (a: Ink, b: Ink, t: number): Ink => [
  Math.round(a[0] * (1 - t) + b[0] * t),
  Math.round(a[1] * (1 - t) + b[1] * t),
  Math.round(a[2] * (1 - t) + b[2] * t),
  Math.round(a[3] * (1 - t) + b[3] * t),
]
const palette = {
  blue: ["#82b1ff", "#2459a6"],
  green: ["#73d3ac", "#19724e"],
  red: ["#ff8b93", "#ad2536"],
  purple: ["#c2a4ff", "#6841aa"],
  orange: ["#ffd08a", "#92530d"],
  cyan: ["#73d3ed", "#14697e"],
  yellow: ["#e6df79", "#75680b"],
  pink: ["#f3a5db", "#9d3e7d"],
} as const
const order: Tone[] = ["blue", "purple", "green", "orange", "red", "cyan", "yellow", "pink"]
const luminance = (c: RGBA) => {
  const f = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
}
const contrast = (a: RGBA, b: RGBA) => {
  const [x, y] = [luminance(a), luminance(b)].sort((a, b) => b - a)
  return (x + 0.05) / (y + 0.05)
}

export function dataColor(tone: Tone, background: RGBA): RGBA {
  const colors = palette[tone].map((hex) => RGBA.fromHex(hex))
  return contrast(colors[0], background) >= contrast(colors[1], background) ? colors[0] : colors[1]
}

const widthOf = (s: string) => Bun.stringWidth(s)
const number = num
const display = (v: number, unit?: string) => number(v) + (unit ? " " + unit : "")
const fitText = (s: string, width: number): string => {
  if (widthOf(s) <= width) return s
  if (width <= 0) return ""
  let out = ""
  for (const { segment } of new Intl.Segmenter().segment(s)) {
    if (widthOf(out + segment) >= width) break
    out += segment
  }
  return out + "…"
}
const pad = (s: string, width: number, right = false) => {
  const clipped = fitText(s, width)
  const space = " ".repeat(Math.max(0, width - widthOf(clipped)))
  return right ? space + clipped : clipped + space
}
const signed = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "") + number(Math.abs(v))
const changeText = (value: number, baseline: number, unit?: string) => {
  const change = delta(value, baseline)
  if (change.percent === undefined) return "Δ " + signed(change.difference) + (unit ? " " + unit : "")
  const p = change.percent
  return (
    (p > 0 ? "+" : p < 0 ? "−" : "") +
    (Math.abs(p) < 0.01 && p !== 0 ? Math.abs(p).toPrecision(2) : Math.abs(p).toFixed(2)) +
    "%"
  )
}

type NativeClaim = CellPixels & {
  width: number
  pixelGraphics: boolean
  cellAspect: number
  image(bytes: Uint8Array, size: { width: number; height: number }): BoxRenderable
}

export default Plugin.define({
  id: "local-rich-ui",
  setup(context) {
    // The native host adds geometry and a revision-local image factory to the renderer context.
    const register = context.markdown.registerCodeBlockRenderer as unknown as (
      language: string,
      render: (token: { raw: string; text: string }, claim: NativeClaim) => BoxRenderable | undefined,
      options: { palette: boolean },
    ) => () => void
    return register(
      "ocui",
      (token, claim) => {
        const spec = parseFence(token.raw, token.text)
        if (!spec) return undefined
        const available = claim.width
        // This plugin requires the responsive native claim contract. Do not
        // guess terminal width or silently clip data with a legacy renderer.
        if (!Number.isInteger(available) || available < 18) return undefined
        const outer = Math.min(available, MAX_WIDTH)
        const inner = outer - 4
        const theme = context.theme
        const fg = theme.text.base,
          muted = theme.text.muted,
          faint = theme.text.faint
        const background = theme.background.raised.base
        const color = (tone: Tone) => dataColor(tone, background)
        const pixels =
          context.options.graphics !== "cells" && (claim.pixelGraphics || context.options.graphics === "pixels")
        const aspect = Math.max(1, Math.min(4, Number.isFinite(claim.cellAspect) ? claim.cellAspect : 2))
        const bg = background.toInts()
        const paint = {
          pixels: pixels ? claim : undefined,
          background: bg,
          grid: mix(bg, fg.toInts(), 0.16),
          axis: mix(bg, fg.toInts(), 0.4),
        }
        const box = (options: ConstructorParameters<typeof BoxRenderable>[1] = {}) =>
          new BoxRenderable(context.renderer, options)
        const text = (
          content: string | StyledText,
          ink = fg,
          bold = false,
          options: ConstructorParameters<typeof TextRenderable>[1] = {},
        ) =>
          new TextRenderable(context.renderer, {
            content,
            fg: ink,
            attributes: bold ? TextAttributes.BOLD : 0,
            ...options,
          })
        type Span = [string, RGBA, RGBA?]
        const rgba = (ink: Ink) => RGBA.fromInts(...ink)
        const styled = (parts: Span[]) =>
          new StyledText(
            parts
              .filter(([s]) => s.length)
              .map(([s, ink, bg]) => ({
                __isChunk: true as const,
                text: s,
                fg: ink,
                ...(bg ? { bg } : {}),
              })),
          )
        const column = (width: number) => box({ width, flexDirection: "column", flexShrink: 0 })
        const row = () => box({ width: "100%", flexDirection: "row", alignItems: "flex-start", gap: GAP })
        const rule = (width: number) =>
          text("─".repeat(width), faint, false, { width, height: 1, selectable: false, wrapMode: "none" })
        const blank = () => box({ height: 1 })
        const plain = (s: string, ink = fg, bold = false) => text(s, ink, bold, { width: "100%", wrapMode: "char" })
        const fixedLine = (parts: Span[], width: number) =>
          text(styled(parts), fg, false, { width, height: 1, wrapMode: "none", selectable: false })

        function bar(panel: Bar, width: number, out: BoxRenderable) {
          const max = Math.max(...panel.data.map((p) => p[1]))
          const values = panel.data.map((p) => number(p[1]))
          const labelWidth = Math.max(...panel.data.map((p) => widthOf(p[0])))
          const valueWidth = Math.max(...values.map(widthOf))
          const compact = width - labelWidth - valueWidth - 4 >= 12
          if (pixels && compact) {
            const barWidth = width - labelWidth - valueWidth - 4
            const labels = column(labelWidth),
              numbers = column(valueWidth)
            for (const [i, [label]] of panel.data.entries()) {
              const marked = label === panel.highlight
              const ink = marked ? color("green") : fg
              labels.add(text(label, ink, marked, { width: labelWidth, height: 1, wrapMode: "none" }))
              numbers.add(
                text(values[i].padStart(valueWidth), ink, marked, { width: valueWidth, height: 1, wrapMode: "none" }),
              )
            }
            const picture = claim.image(
              barPng(
                panel,
                barWidth,
                aspect,
                bg,
                mix(bg, fg.toInts(), 0.12),
                color("blue").toInts(),
                color("green").toInts(),
                paint.pixels,
              ),
              { width: barWidth, height: panel.data.length },
            )
            const band = box({ width, flexDirection: "row", alignItems: "flex-start", gap: 2 })
            band.add(labels)
            band.add(picture)
            band.add(numbers)
            out.add(band)
            return
          }
          for (const [i, [label, value]] of panel.data.entries()) {
            const marked = label === panel.highlight
            const ink = color(marked ? "green" : "blue")
            const valueText = values[i]
            const barWidth = compact ? width - labelWidth - valueWidth - 4 : width
            const [fill, rest] = barSegments(value, max, barWidth)
            const track = RGBA.fromInts(...mix(bg, fg.toInts(), 0.14))
            if (compact) {
              out.add(
                fixedLine(
                  [
                    [label + " ".repeat(labelWidth - widthOf(label)) + "  ", marked ? ink : fg],
                    [fill, ink],
                    [rest.replaceAll(" ", "▄"), track],
                    ["  " + " ".repeat(valueWidth - widthOf(valueText)) + valueText, marked ? ink : fg],
                  ],
                  width,
                ),
              )
            } else {
              const remaining = width - widthOf(label) - widthOf(valueText)
              if (remaining >= 1)
                out.add(
                  fixedLine(
                    [
                      [label + " ".repeat(remaining), fg],
                      [valueText, ink],
                    ],
                    width,
                  ),
                )
              else {
                out.add(plain(label))
                out.add(plain(valueText, ink, marked))
              }
              out.add(
                fixedLine(
                  [
                    [fill, ink],
                    [rest.replaceAll(" ", "▄"), track],
                  ],
                  width,
                ),
              )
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
            if (pixels) {
              const ticks = column(axis.width + 1)
              for (let y = 0; y < rows; y++)
                ticks.add(
                  text((axis.labels.get(y) ?? "").padStart(axis.width) + " ", muted, false, {
                    width: axis.width + 1,
                    height: 1,
                    wrapMode: "none",
                  }),
                )
              const picture = claim.image(
                linePng(
                  panel,
                  axis,
                  cols,
                  rows,
                  aspect,
                  paint,
                  colors.map((c) => c.toInts()),
                ),
                { width: cols, height: rows },
              )
              const band = box({ width, flexDirection: "row", alignItems: "flex-start" })
              band.add(ticks)
              band.add(picture)
              out.add(band)
            } else {
              const plot = plotLine(panel, cols, rows, axis)
              for (const [y, cells] of plot.rows.entries()) {
                const label = axis.labels.get(y)
                const parts: Array<[string, RGBA]> = [
                  [(label ?? "").padStart(axis.width) + (label === undefined ? "│" : "┤"), muted],
                ]
                for (const cell of cells) {
                  const ink = cell.series === "grid" ? faint : cell.series === "mixed" ? fg : colors[cell.series]
                  const previous = parts.at(-1)!
                  if (previous[1] === ink) previous[0] += cell.text
                  else parts.push([cell.text, ink])
                }
                out.add(fixedLine(parts, width))
              }
              out.add(fixedLine([[" ".repeat(axis.width) + "└" + "─".repeat(cols), muted]], width))
            }
            const labels = panel.labels ?? panel.series[0].data.map((_, i) => String(i + 1))
            out.add(fixedLine([[" ".repeat(axis.width + 1) + xLabels(labels, cols), muted]], width))
            if (panel.x) out.add(plain(panel.x, muted))
            for (const [i, s] of panel.series.entries()) {
              out.add(
                text(
                  styled([
                    [(i === 0 ? "━━" : i === 1 ? "┅┅" : i === 2 ? "··" : "━·") + " ", colors[i]],
                    [s.label, fg],
                    ["  " + number(s.data[0]) + " → " + number(s.data.at(-1)!), muted],
                  ]),
                  fg,
                  false,
                  { width: "100%", wrapMode: "char" },
                ),
              )
            }
          } else {
            for (const [i, s] of panel.series.entries()) {
              out.add(plain(s.label, colors[i], true))
              for (const [j, value] of s.data.entries())
                out.add(plain((panel.labels?.[j] ?? String(j + 1)) + ": " + number(value)))
            }
          }
        }

        function metric(panel: Metric, width: number, out: BoxRenderable) {
          for (const [i, [label, value, baseline]] of panel.data.entries()) {
            if (i) out.add(blank())
            if (label !== panel.title || panel.data.length > 1) out.add(plain(label, muted))
            if (baseline === undefined) {
              out.add(plain(display(value, panel.unit), fg, true))
            } else {
              const d = value - baseline
              const ink =
                !panel.better || d === 0 ? fg : color((panel.better === "higher" ? d > 0 : d < 0) ? "green" : "red")
              out.add(plain(changeText(value, baseline, panel.unit), ink, true))
              out.add(plain(number(baseline) + " → " + display(value, panel.unit)))
            }
          }
        }

        function heatmap(panel: Heatmap, width: number, out: BoxRenderable) {
          const values = panel.data.flat().filter((v): v is number => v !== null)
          const lo = values.length ? Math.min(...values) : 0,
            hi = values.length ? Math.max(...values) : 0
          const base = color("blue").toInts()
          const display = (v: number | null) => (v === null ? "—" : short(v))
          const maxValue = Math.max(1, ...panel.data.flat().map((v) => widthOf(display(v))))
          // Use exact column names when they fit, numeric keys otherwise.
          const cellWidth = Math.max(4, maxValue + 2)
          const longest = Math.max(...panel.y.map(widthOf))
          const fullNames = longest + cellWidth + 2 <= width
          const names = fullNames ? panel.y : panel.y.map((_, i) => String(i + 1))
          const labelWidth = Math.max(...names.map(widthOf))
          const count = Math.floor((width - labelWidth - 1) / cellWidth)
          const black = RGBA.fromInts(0, 0, 0, 255),
            white = RGBA.fromInts(255, 255, 255, 255)
          if (count < 1) {
            for (const [i, row] of panel.data.entries()) {
              out.add(plain(panel.y[i], fg, true))
              out.add(plain(row.map((v, j) => panel.x[j] + ": " + (v === null ? "missing" : num(v))).join(" · ")))
            }
            return
          }
          let keyed = false
          for (let start = 0; start < panel.x.length; start += count) {
            const columns = panel.x.slice(start, start + count)
            const header: Span[] = [[" ".repeat(labelWidth + 1), muted]]
            for (const [j, label] of columns.entries()) {
              const name = widthOf(label) <= cellWidth - 1 ? label : String(start + j + 1)
              if (name !== label) keyed = true
              header.push([pad(name, cellWidth, true), muted])
            }
            out.add(fixedLine(header, width))
            for (const [i, row] of panel.data.entries()) {
              const parts: Span[] = [[pad(names[i], labelWidth) + " ", fg]]
              for (const v of row.slice(start, start + columns.length)) {
                if (v === null) parts.push([pad("—", cellWidth, true), muted])
                else {
                  const f = hi === lo ? 0.65 : 0.14 + (0.86 * (v - lo)) / (hi - lo)
                  const fill = rgba(mix(bg, base, f))
                  const ink = contrast(black, fill) >= contrast(white, fill) ? black : white
                  parts.push([pad(display(v) + " ", cellWidth, true), ink, fill])
                }
              }
              out.add(fixedLine(parts, width))
            }
            if (start + count < panel.x.length) out.add(blank())
          }
          if (keyed) out.add(plain("X: " + panel.x.map((s, i) => i + 1 + "=" + s).join(" · "), muted))
          if (!fullNames) out.add(plain("Y: " + panel.y.map((s, i) => i + 1 + "=" + s).join(" · "), muted))
          if (values.length) {
            const spans: Span[] = [[num(lo) + "  ", muted]]
            for (let i = 0; i < 10; i++) spans.push([" ", fg, rgba(mix(bg, base, 0.14 + (0.86 * i) / 9))])
            spans.push(["  " + num(hi), muted])
            out.add(text(styled(spans), fg, false, { width: "100%", wrapMode: "char" }))
            if (values.some((v) => num(v) !== short(v))) out.add(plain("Values rounded to 5 significant digits", muted))
          }
          if (panel.data.some((row) => row.includes(null))) out.add(plain("— missing", muted))
        }

        function flame(panel: Flame, width: number, out: BoxRenderable) {
          const result = flameLayout(panel.data)
          const inkFor = (label: string) => {
            let hash = 0
            for (const ch of label) hash = (Math.imul(hash, 31) + ch.codePointAt(0)!) >>> 0
            return color(order[hash % order.length])
          }
          const black = RGBA.fromInts(0, 0, 0, 255),
            white = RGBA.fromInts(255, 255, 255, 255)
          for (let depth = result.depth - 1; depth >= 0; depth--) {
            let x = 0
            const parts: Span[] = []
            for (const frame of result.frames.filter((f) => f.depth === depth)) {
              const start = Math.min(width, Math.max(x, Math.round(frame.x * width)))
              const end = Math.min(width, Math.max(start, Math.round((frame.x + frame.width) * width)))
              if (end === start) continue
              if (start > x) parts.push([" ".repeat(start - x), fg])
              const w = end - start
              const fill = rgba(mix(bg, inkFor(frame.label).toInts(), 0.75))
              const ink = contrast(black, fill) >= contrast(white, fill) ? black : white
              const label = w > 3 ? frame.label + " " + percent(frame.weight / result.total) : frame.label
              parts.push([pad(label, w), ink, fill])
              x = end
            }
            if (x < width) parts.push([" ".repeat(width - x), fg])
            out.add(fixedLine(parts, width))
          }
          out.add(plain("Root → leaf upwards · total " + display(result.total, panel.unit), muted))
          for (const path of result.paths.slice(0, 5))
            out.add(
              plain(
                path.stack.join(" → ") + "  ·  " + num(path.weight) + " (" + percent(path.weight / result.total) + ")",
              ),
            )
          if (result.paths.length > 5) out.add(plain("+" + (result.paths.length - 5) + " more paths", muted))
        }

        function advanced(panel: Advanced, width: number, out: BoxRenderable) {
          if (panel.type === "heatmap") return heatmap(panel, width, out)
          if (panel.type === "flame") return flame(panel, width, out)
          const colors =
            "series" in panel
              ? panel.series.map((s, i) => color(s.color ?? order[i % order.length]).toInts())
              : order.map((t) => color(t).toInts())
          const g = buildGraphic(panel, width, aspect, paint, colors)
          if (pixels) {
            const band = box({ width, flexDirection: "row", alignItems: "flex-start" })
            if (g.leftWidth) {
              const ticks = column(g.leftWidth)
              for (const label of g.left)
                ticks.add(
                  text(pad(label, g.leftWidth - 1, true) + " ", muted, false, {
                    width: g.leftWidth,
                    height: 1,
                    wrapMode: "none",
                  }),
                )
              band.add(ticks)
            }
            band.add(claim.image(g.raster.png(), { width: g.cols, height: g.rows }))
            out.add(band)
          } else {
            for (const [y, cells] of g.raster.cellRows(g.cols, g.rows, bg).entries()) {
              const parts: Span[] = g.leftWidth ? [[pad(g.left[y] ?? "", g.leftWidth - 1, true) + " ", muted]] : []
              let last = "",
                run = ""
              let top = bg,
                bottom = bg
              const flush = () => {
                if (run) parts.push([run, rgba(top), rgba(bottom)])
              }
              for (const cell of cells) {
                const k = cell.top.join(",") + ":" + cell.bottom.join(",")
                if (last !== k) {
                  flush()
                  last = k
                  run = ""
                  top = [...cell.top]
                  bottom = [...cell.bottom]
                }
                run += "▀"
              }
              flush()
              out.add(fixedLine(parts, width))
            }
          }
          if (g.bottom) out.add(fixedLine([[" ".repeat(g.leftWidth) + g.bottom, muted]], width))
          for (const item of g.legend)
            out.add(
              text(
                styled([
                  ["■ ", rgba(item.ink)],
                  [item.text, fg],
                ]),
                fg,
                false,
                { width: "100%", wrapMode: "char" },
              ),
            )
          for (const detail of g.details) out.add(plain(detail, muted))
        }

        function flow(panel: Flow, width: number, out: BoxRenderable) {
          const layout = layoutFlow(panel, width)
          const fill = rgba(mix(bg, fg.toInts(), 0.045))
          const ink = (part: FlowSpan) =>
            part.role === "return"
              ? color("orange")
              : part.role === "edge"
                ? color("blue")
                : part.role === "border"
                  ? color(part.tone ?? "blue")
                  : part.role === "muted"
                    ? muted
                    : fg
          const convert = (part: FlowSpan): Span => [
            part.text,
            ink(part),
            part.role === "node" && !layout.compact
              ? part.tone
                ? rgba(mix(bg, color(part.tone).toInts(), 0.1))
                : fill
              : undefined,
          ]
          for (const row of layout.rows) {
            out.add(text(styled(row.map(convert)), fg, false, { width, height: 1, wrapMode: "none", selectable: true }))
          }
          if (layout.details.length) {
            out.add(blank())
            if (layout.compact) out.add(plain("Connections", muted, true))
            for (const detail of layout.details) out.add(plain(detail.text, ink(detail)))
          }
        }

        function section(panel: Panel, width: number, sameTitle = false) {
          const out = column(width)
          if (!sameTitle) out.add(plain(panel.title, fg, true))
          if ("unit" in panel && panel.unit && panel.type !== "metric") out.add(plain(panel.unit, muted))
          if (panel.type === "bar") bar(panel, width, out)
          else if (panel.type === "line") line(panel, width, out)
          else if (panel.type === "metric") metric(panel, width, out)
          else if (panel.type === "flow") flow(panel, width, out)
          else advanced(panel, width, out)
          if (panel.note) out.add(plain(panel.note, muted))
          return out
        }

        // Keep the claim itself stretched; only its card is capped. Otherwise a
        // capped card can feed its own width back into the resize contract.
        const root = box({ width: "100%", flexDirection: "column" })
        const card = box({
          width: outer,
          flexDirection: "column",
          border: true,
          borderStyle: "rounded",
          borderColor: theme.border.base,
          paddingLeft: 1,
          paddingRight: 1,
          paddingTop: 1,
          paddingBottom: 1,
          backgroundColor: background,
        })
        card.add(plain(spec.title, fg, true))
        card.add(blank())
        if (spec.type !== "dashboard") {
          card.add(section(spec, inner, true))
        } else {
          const panels = spec.children
          const groups: Panel[][] = []
          const metrics = panels.filter((p) => p.type === "metric")
          const charts = panels.filter((p) => p.type !== "metric")
          for (let i = 0; i < charts.length; i++) {
            const p = charts[i],
              next = charts[i + 1]
            const plot = (p: Panel) => ["line", "area", "scatter", "histogram", "pie", "donut"].includes(p.type)
            if (next && plot(p) && plot(next) && inner >= MIN_LINE * 2 + GAP) {
              groups.push([p, next])
              i++
            } else groups.push([p])
          }
          const count = Math.max(1, Math.min(3, Math.floor((inner + GAP) / (24 + GAP))))
          for (let i = 0; i < metrics.length; i += count) groups.push(metrics.slice(i, i + count))
          for (const [i, group] of groups.entries()) {
            if (i) {
              card.add(rule(inner))
              card.add(blank())
            }
            if (group.length === 1) card.add(section(group[0], inner, group[0].title === spec.title))
            else {
              const r = row()
              const room = inner - GAP * (group.length - 1)
              const base = Math.floor(room / group.length)
              group.forEach((p, j) =>
                r.add(section(p, base + (j < room % group.length ? 1 : 0), p.title === spec.title)),
              )
              card.add(r)
            }
          }
          if (spec.note) {
            card.add(rule(inner))
            card.add(plain(spec.note, muted))
          }
        }
        root.add(card)
        return root
      },
      { palette: true },
    )
  },
})
