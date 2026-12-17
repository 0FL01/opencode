import type { Advanced, Area, Bars, Scatter, Histogram, Boxplot, Trace, Pie, Series } from "./chart.ts"
import { axisFromDomain, numericDomain, xLabels } from "./plot.ts"
import { Raster, dimensions, polyline, type Ink, type Paint, type Point } from "./raster.ts"
import { boxStats, histogram, portions } from "./statistics.ts"

type Plotted = Exclude<Advanced, { type: "heatmap" | "flame" }>
export type { Paint } from "./raster.ts"
export type Legend = { text: string; ink: Ink }
export type Graphic = {
  raster: Raster
  cols: number
  rows: number
  leftWidth: number
  left: string[]
  bottom?: string
  legend: Legend[]
  details: string[]
}
const widthOf = (s: string) => Bun.stringWidth(s)
export const num = (v: number) => String(Object.is(v, -0) ? 0 : v)
export const short = (v: number) => String(Number(v.toPrecision(5)))
export const percent = (fraction: number) => {
  const p = fraction * 100
  return (p > 0 && p < 0.01 ? p.toPrecision(2) : p.toFixed(2).replace(/\.?0+$/, "")) + "%"
}
const range = ([lo, hi]: [number, number]) => num(lo) + " … " + num(hi)
const scale = (v: number, d: [number, number]) => Math.max(0, Math.min(1, (v - d[0]) / (d[1] - d[0])))
const fromZero = (values: number[]): [number, number] => {
  const max = Math.max(0, ...values)
  return [0, max === 0 ? 1 : numericDomain([0, max])[1]]
}
const alpha = (ink: Ink, a: number): Ink => [ink[0], ink[1], ink[2], a]
const key = (s: Series<unknown>[], colors: Ink[]): Legend[] =>
  s.map((item, i) => ({ text: item.label, ink: colors[i] }))

function make(cols: number, rows: number, aspect: number, paint: Paint, leftWidth = 0, left: string[] = []) {
  const dim = dimensions(cols, rows, aspect, paint.pixels)
  const result: Graphic = {
    raster: new Raster(dim.width, dim.height, paint.background),
    cols,
    rows,
    leftWidth,
    left,
    legend: [],
    details: [],
  }
  return { ...dim, result }
}

function vertical(width: number, rows: number, aspect: number, paint: Paint, domain: [number, number]) {
  const axis = axisFromDomain(domain, rows)
  const showTicks = axis.width <= Math.floor(width / 3)
  const leftWidth = showTicks ? axis.width + 1 : 0
  const g = make(
    width - leftWidth,
    rows,
    aspect,
    paint,
    leftWidth,
    Array.from({ length: rows }, (_, i) => (showTicks ? (axis.labels.get(i) ?? "") : "")),
  )
  const { raster: r } = g.result
  const x0 = g.cell / 2,
    x1 = g.width - g.cell / 2,
    y0 = g.row / 2,
    y1 = g.height - g.row / 2
  for (const [i] of axis.labels) {
    const y = (i + 0.5) * g.row
    r.line([x0, y], [x1, y], i === rows - 1 ? paint.axis : paint.grid, 1)
  }
  r.line([x0, y0], [x0, y1], paint.axis, 1)
  if (axis.offset && showTicks) g.result.details.push("Y offset: " + axis.offset)
  if (!showTicks) g.result.details.push("Y range: " + range(domain))
  return {
    ...g,
    x0,
    x1,
    y0,
    y1,
    px: (v: number, d: [number, number]) => x0 + (x1 - x0) * scale(v, d),
    py: (v: number) => y1 - (y1 - y0) * scale(v, domain),
  }
}

function numericX(g: Graphic, d: [number, number], label?: string) {
  const middle = d[0] + (d[1] - d[0]) / 2
  const ticks = [short(d[0]), short(middle), short(d[1])]
  // For a large offset with a small span, retain the exact range rather than
  // placing three identical rounded labels on the axis.
  if (new Set(ticks).size < 3 || Math.max(...ticks.map(widthOf)) > Math.floor(g.cols / 2))
    g.details.push((label ?? "X") + " range: " + range(d))
  else {
    g.bottom = xLabels(ticks, g.cols)
    if (label) g.details.push(label)
  }
}

function namedX(g: Graphic, labels: string[], title?: string) {
  if (labels.length >= 2) g.bottom = xLabels(labels, g.cols)
  else g.bottom = labels[0] ?? ""
  if (title) g.details.push(title)
  // Endpoints may not fit in narrow windows; keep their meaning as text.
  if (labels.length && (!g.bottom.includes(labels[0]) || !g.bottom.includes(labels.at(-1)!)))
    g.details.push(labels[0] + " → " + labels.at(-1))
}

function area(panel: Area, width: number, aspect: number, paint: Paint, colors: Ink[]) {
  const n = panel.series[0].data.length
  const totals = Array.from({ length: n }, (_, i) => panel.series.reduce((a, s) => a + s.data[i], 0))
  const g = vertical(
    width,
    width >= 48 ? 13 : 9,
    aspect,
    paint,
    fromZero(panel.stacked ? totals : panel.series.flatMap((s) => s.data)),
  )
  const points = (values: number[]): Point[] => values.map((v, i) => [g.x0 + ((g.x1 - g.x0) * i) / (n - 1), g.py(v)])
  let lower = Array(n).fill(0) as number[]
  const outlines: Point[][] = []
  for (const [i, s] of panel.series.entries()) {
    const upper = s.data.map((v, j) => v + lower[j])
    const top = points(upper)
    g.result.raster.polygon([...top, ...points(lower).reverse()], alpha(colors[i], panel.stacked ? 140 : 70))
    outlines.push(top)
    if (panel.stacked) lower = upper
  }
  outlines.forEach((p, i) => polyline(g.result.raster, p, colors[i], []))
  namedX(g.result, panel.labels ?? Array.from({ length: n }, (_, i) => String(i + 1)), panel.x)
  g.result.legend = panel.series.map((s, i) => ({
    ink: colors[i],
    text: s.label + "  " + num(s.data[0]) + " → " + num(s.data.at(-1)!),
  }))
  return g.result
}

function scatter(panel: Scatter, width: number, aspect: number, paint: Paint, colors: Ink[]) {
  const samples = panel.series.flatMap((s) => s.data)
  const dx = numericDomain(samples.map((p) => p[0])),
    dy = numericDomain(samples.map((p) => p[1]))
  const g = vertical(width, width >= 48 ? 13 : 9, aspect, paint, dy)
  for (const [i, s] of panel.series.entries())
    for (const [x, y] of s.data) {
      const p: Point = [g.px(x, dx), g.py(y)]
      g.result.raster.line(p, p, colors[i], 5)
    }
  numericX(g.result, dx, panel.x)
  if (panel.y) g.result.details.unshift("Y: " + panel.y)
  g.result.legend = panel.series.map((s, i) => ({
    ink: colors[i],
    text: s.label + "  ·  " + s.data.length + " points",
  }))
  return g.result
}

function histogramGraphic(panel: Histogram, width: number, aspect: number, paint: Paint, colors: Ink[]) {
  const { edges, counts } = histogram(panel.data, panel.bins)
  const g = vertical(width, width >= 48 ? 13 : 9, aspect, paint, fromZero(counts))
  const constant = edges[0] === edges.at(-1)
  const dx = constant ? numericDomain(edges) : ([edges[0], edges.at(-1)!] as [number, number])
  for (const [i, count] of counts.entries()) {
    if (count === 0) continue
    const a = constant ? g.x0 : g.px(edges[i], dx),
      b = constant ? g.x1 : g.px(edges[i + 1], dx)
    const inset = Math.min(1.5, (b - a) * 0.06)
    const y = g.py(count)
    g.result.raster.rounded(a + inset, y, Math.max(0, b - a - 2 * inset), g.y1 - y, 0, colors[0])
  }
  numericX(g.result, dx, panel.unit)
  g.result.legend = [{ text: "Count · n=" + panel.data.length, ink: colors[0] }]
  if (constant) g.result.details.push("All samples: " + num(edges[0]))
  else g.result.details.push("Bins: " + counts.length + " · min " + num(edges[0]) + " · max " + num(edges.at(-1)!))
  return g.result
}

function horizontal(
  labels: string[],
  width: number,
  rowHeight: number,
  aspect: number,
  paint: Paint,
  dx: [number, number],
) {
  const longest = Math.max(...labels.map(widthOf))
  const useNames = longest <= Math.max(4, Math.floor(width / 3))
  const names = useNames ? labels : labels.map((_, i) => String(i + 1))
  const leftWidth = Math.max(...names.map(widthOf)) + 1
  const rows = labels.length * rowHeight
  const g = make(
    width - leftWidth,
    rows,
    aspect,
    paint,
    leftWidth,
    names.flatMap((label) =>
      Array.from({ length: rowHeight }, (_, i) => (i === Math.floor((rowHeight - 1) / 2) ? label : "")),
    ),
  )
  const x0 = g.cell / 2,
    x1 = g.width - g.cell / 2
  const x = (v: number) => x0 + (x1 - x0) * scale(v, dx)
  for (let i = 0; i <= 4; i++) {
    const p = x0 + ((x1 - x0) * i) / 4
    g.result.raster.line([p, 0], [p, g.height], i === 0 ? paint.axis : paint.grid, 1)
  }
  numericX(g.result, dx)
  return { ...g, x, labels: names, detailLabel: (i: number) => (useNames ? labels[i] : names[i] + ". " + labels[i]) }
}

function grouped(panel: Bars, width: number, aspect: number, paint: Paint, colors: Ink[]) {
  const stacked = panel.type === "stacked-bar",
    n = panel.labels.length
  const max = stacked
    ? Math.max(...panel.labels.map((_, j) => panel.series.reduce((a, s) => a + s.data[j], 0)))
    : Math.max(...panel.series.flatMap((s) => s.data))
  const rowHeight = stacked ? 1 : 2
  const g = horizontal(panel.labels, width, rowHeight, aspect, paint, fromZero([max]))
  const r = g.result.raster
  const band = g.row * rowHeight
  for (let j = 0; j < n; j++) {
    let left = 0
    const gap = Math.min(3, band * 0.08),
      usable = band - gap * 2
    for (const [i, s] of panel.series.entries()) {
      const value = s.data[j]
      if (value === 0) continue
      const start = stacked ? left : 0,
        end = start + value
      const thickness = stacked ? usable * 0.62 : (usable / panel.series.length) * 0.7
      const y =
        j * band + (stacked ? (band - thickness) / 2 : gap + ((i + 0.5) * usable) / panel.series.length - thickness / 2)
      r.rounded(g.x(start), y, Math.max(0.5, g.x(end) - g.x(start)), thickness, stacked ? 0 : 1.5, colors[i])
      if (stacked) left = end
    }
    g.result.details.push(g.detailLabel(j) + ": " + panel.series.map((s) => num(s.data[j])).join(" · "))
  }
  g.result.legend = key(panel.series, colors)
  return g.result
}

function boxplot(panel: Boxplot, width: number, aspect: number, paint: Paint, colors: Ink[]) {
  const dx = numericDomain(panel.series.flatMap((s) => s.data))
  const g = horizontal(
    panel.series.map((s) => s.label),
    width,
    2,
    aspect,
    paint,
    dx,
  )
  const r = g.result.raster
  for (const [i, s] of panel.series.entries()) {
    const stat = boxStats(s.data),
      y = (i + 0.5) * g.row * 2,
      h = g.row * 0.55
    const c = colors[i],
      low = g.x(stat.low),
      high = g.x(stat.high),
      q1 = g.x(stat.q1),
      q3 = g.x(stat.q3),
      median = g.x(stat.median)
    r.line([low, y], [high, y], c, 2)
    for (const x of [low, high]) r.line([x, y - h * 0.5], [x, y + h * 0.5], c, 2)
    r.rounded(q1, y - h, Math.max(1, q3 - q1), 2 * h, 1, alpha(c, 135))
    r.line([q1, y - h], [q3, y - h], c, 1.5)
    r.line([q1, y + h], [q3, y + h], c, 1.5)
    r.line([q1, y - h], [q1, y + h], c, 1.5)
    r.line([q3, y - h], [q3, y + h], c, 1.5)
    r.line([median, y - h], [median, y + h], c, 3)
    for (const outlier of stat.outliers) {
      const p: Point = [g.x(outlier), y]
      r.line(p, p, c, 5)
    }
    g.result.details.push(
      g.detailLabel(i) +
        ": median " +
        num(stat.median) +
        " · Q1 " +
        num(stat.q1) +
        " · Q3 " +
        num(stat.q3) +
        " · n=" +
        stat.n,
    )
  }
  g.result.details.push("Whiskers: 1.5×IQR; dots are outliers")
  return g.result
}

function trace(panel: Trace, width: number, aspect: number, paint: Paint, colors: Ink[]) {
  const dx = numericDomain(panel.data.flatMap(([, a, b]) => [a, b]))
  const g = horizontal(
    panel.data.map((p) => p[0]),
    width,
    1,
    aspect,
    paint,
    dx,
  )
  const r = g.result.raster
  for (const [i, [, start, end]] of panel.data.entries()) {
    const x = g.x(start),
      w = g.x(end) - x,
      y = (i + 0.5) * g.row,
      c = colors[i % colors.length]
    if (start === end) r.line([x, y], [x, y], c, 5)
    else r.rounded(x, y - g.row * 0.23, Math.max(0.5, w), g.row * 0.46, 2, c)
    g.result.details.push(g.detailLabel(i) + ": " + num(start) + " → " + num(end) + " (Δ " + short(end - start) + ")")
  }
  return g.result
}

function pie(panel: Pie, width: number, aspect: number, paint: Paint, colors: Ink[]) {
  const cols = Math.min(width, Math.max(10, Math.round(11 * aspect)))
  const rows = Math.max(3, Math.min(11, Math.round(cols / aspect)))
  const g = make(cols, rows, aspect, paint)
  const radius = Math.min(g.width, g.height) * 0.46
  const parts = portions(panel.data.map((p) => p[1]))
  g.result.raster.ring(
    g.width / 2,
    g.height / 2,
    radius,
    panel.type === "donut" ? radius * 0.58 : 0,
    parts.flatMap((p, i) => (p.fraction > 0 ? [{ to: p.to, ink: colors[i] }] : [])),
  )
  g.result.legend = panel.data.map(([label, value], i) => ({
    ink: colors[i],
    text: label + "  " + num(value) + " · " + percent(parts[i].fraction),
  }))
  g.result.details.push(
    "Total: " + num(panel.data.reduce((a, p) => a + p[1], 0)) + (panel.unit ? " " + panel.unit : ""),
  )
  return g.result
}

export function buildGraphic(panel: Plotted, width: number, aspect: number, paint: Paint, colors: Ink[]): Graphic {
  switch (panel.type) {
    case "area":
      return area(panel, width, aspect, paint, colors)
    case "scatter":
      return scatter(panel, width, aspect, paint, colors)
    case "histogram":
      return histogramGraphic(panel, width, aspect, paint, colors)
    case "grouped-bar":
    case "stacked-bar":
      return grouped(panel, width, aspect, paint, colors)
    case "boxplot":
      return boxplot(panel, width, aspect, paint, colors)
    case "trace":
      return trace(panel, width, aspect, paint, colors)
    case "pie":
    case "donut":
      return pie(panel, width, aspect, paint, colors)
  }
}
