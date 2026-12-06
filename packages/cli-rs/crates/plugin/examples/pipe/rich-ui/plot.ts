import type { Line } from "./chart.ts"

export type PlotCell = { text: string; series: number | "mixed" | "grid" }
export type Axis = { domain: [number, number]; labels: Map<number, string>; offset?: string; width: number }
const dots = [
  [1, 8],
  [2, 16],
  [4, 32],
  [64, 128],
]

export function lineDomain(line: Line): [number, number] {
  if (line.domain) return line.domain
  return numericDomain(line.series.flatMap((s) => s.data))
}

export function numericDomain(values: number[]): [number, number] {
  const min = Math.min(...values),
    max = Math.max(...values)
  if (min === max) {
    if (min === 0) return [-1, 1]
    const pad = Math.max(Math.abs(min) * 0.1, Number.MIN_VALUE)
    return [min - pad, max + pad]
  }
  const span = max - min
  // Nice bounds only when the step is representable and the data is not a
  // tiny variation around a large offset. Explicit domains are never rounded.
  if (span / 4 === 0 || Math.abs(min) / span > 1e4) return [min, max]
  const base = 10 ** Math.floor(Math.log10(span / 4))
  const step = [1, 2, 2.5, 5, 10].map((n) => n * base).find((n) => n >= span / 4)
  if (!step || !Number.isFinite(step)) return [min, max]
  const lo = Math.min(min, Math.floor(min / step) * step)
  const hi = Math.max(max, Math.ceil(max / step) * step)
  return Number.isFinite(lo) && Number.isFinite(hi) && hi > lo ? [lo, hi] : [min, max]
}

export function tick(value: number, precision = 5): string {
  return String(Number(value.toPrecision(precision)))
}

export function axisFor(line: Line, rows: number): Axis {
  return axisFromDomain(lineDomain(line), rows)
}

export function axisFromDomain(domain: [number, number], rows: number): Axis {
  const [lo, hi] = domain
  // Subtract a large common offset rather than printing identical tick labels.
  const offset = Math.abs(lo) / (hi - lo) > 1e4 ? lo : 0
  const intervals = rows >= 13 ? 4 : 2
  const positions = Array.from({ length: intervals + 1 }, (_, i) => Math.round((i * (rows - 1)) / intervals))
  const values = positions.map((_, i) =>
    i === 0 ? hi - offset : i === intervals ? lo - offset : hi - offset - ((hi - lo) * i) / intervals,
  )
  let labels = values.map((v) => tick(v))
  for (let precision = 6; precision <= 17 && new Set(labels).size < new Set(values).size; precision++) {
    labels = values.map((v) => tick(v, precision))
  }
  // With subnormal numbers multiple intermediate values can be identical.
  // Keep the endpoints, omit repeated interior labels.
  const seen = new Set([labels[0], labels.at(-1)!])
  const entries = positions.flatMap((position, i): [number, string][] => {
    const label = labels[i]
    if (i !== 0 && i !== positions.length - 1 && seen.has(label)) return []
    seen.add(label)
    return [[position, label]]
  })
  return {
    domain,
    labels: new Map(entries),
    offset: offset === 0 ? undefined : String(offset),
    width: Math.max(...entries.map(([, label]) => label.length)),
  }
}

function segment(x: number, y: number, x1: number, y1: number, put: (x: number, y: number) => void) {
  const dx = Math.abs(x1 - x),
    sx = x < x1 ? 1 : -1
  const dy = -Math.abs(y1 - y),
    sy = y < y1 ? 1 : -1
  let err = dx + dy
  for (;;) {
    put(x, y)
    if (x === x1 && y === y1) break
    const e = 2 * err
    if (e >= dy) {
      err += dy
      x += sx
    }
    if (e <= dx) {
      err += dx
      y += sy
    }
  }
}

export function plotLine(line: Line, cols: number, rows: number, axis = axisFor(line, rows)) {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || cols > 120 || rows < 3 || rows > 25)
    throw new RangeError("plot dimensions")
  const [lo, hi] = axis.domain
  const masks = Array.from({ length: line.series.length }, () => new Uint8Array(cols * rows))
  const w = cols * 2 - 1,
    h = rows * 4 - 1
  for (const [i, s] of line.series.entries()) {
    const xy = s.data.map(
      (v, j) => [Math.round((j / (s.data.length - 1)) * w), Math.round((1 - (v - lo) / (hi - lo)) * h)] as const,
    )
    const put = (x: number, y: number) => {
      if (x < 0 || x > w || y < 0 || y > h) return
      masks[i][Math.floor(y / 4) * cols + Math.floor(x / 2)] |= dots[y % 4][x % 2]
    }
    let step = 0
    const period = [1, 14, 8, 20][i],
      ink = [1, 10, 4, 13][i]
    let previous: string | undefined
    const stroke = (x: number, y: number) => {
      put(x, y)
      // A three-dot brush improves visibility without changing the sampled path.
      put(x, y < h ? y + 1 : y - 1)
      put(x < w ? x + 1 : x - 1, y)
    }
    for (let j = 1; j < xy.length; j++) {
      const [x0, y0] = xy[j - 1],
        [x1, y1] = xy[j]
      segment(x0, y0, x1, y1, (x, y) => {
        const key = x + "," + y
        if (previous === key) return
        previous = key
        if (step++ % period < ink) stroke(x, y)
      })
    }
    for (const [x, y] of xy) stroke(x, y)
  }
  const cells: PlotCell[][] = Array.from({ length: rows }, (_, y) =>
    Array.from({ length: cols }, (_, x) => {
      let bits = 0,
        owner: PlotCell["series"] = "grid"
      for (let i = 0; i < masks.length; i++) {
        const mask = masks[i][y * cols + x]
        if (!mask) continue
        owner = bits === 0 ? i : "mixed"
        bits |= mask
      }
      return { text: bits ? String.fromCharCode(0x2800 + bits) : axis.labels.has(y) ? "·" : " ", series: owner }
    }),
  )
  return { rows: cells, domain: axis.domain }
}

// Label only samples that fit, preserving first and last when possible. The
// strings occupy actual terminal cells, not UTF-16 code units.
export function xLabels(labels: string[], cols: number): string {
  const width = (s: string) => Bun.stringWidth(s)
  const result = Array.from({ length: cols }, () => " ")
  const candidates = [0, labels.length - 1, Math.round((labels.length - 1) / 2)]
  const placed: [number, number][] = []
  for (const i of new Set(candidates)) {
    const text = labels[i],
      w = width(text)
    if (!w || w > cols) continue
    const center = Math.round((i / (labels.length - 1)) * (cols - 1))
    const start =
      i === 0 ? 0 : i === labels.length - 1 ? cols - w : Math.max(0, Math.min(cols - w, center - Math.floor(w / 2)))
    if (placed.some(([a, b]) => start < b + 1 && start + w + 1 > a)) continue
    placed.push([start, start + w])
    result[start] = text
    for (let j = 1; j < w; j++) result[start + j] = ""
  }
  return result.join("")
}
