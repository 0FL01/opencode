import { deflateSync } from "node:zlib"
import type { Line, Bar } from "./chart.ts"
import type { Axis } from "./plot.ts"

export type Ink = readonly [number, number, number, number]
export type Point = readonly [number, number]
export type CellPixels = { cellPixelWidth?: number; cellPixelHeight?: number }
export type Paint = { background: Ink; grid: Ink; axis: Ink; pixels?: CellPixels }

const MAX_SIDE = 1440

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n >>> 0
})

function chunk(kind: string, data: Uint8Array): Buffer {
  const name = Buffer.from(kind, "ascii")
  let crc = 0xffffffff
  for (const bytes of [name, data]) {
    for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8)
  }
  const header = Buffer.alloc(8),
    checksum = Buffer.alloc(4)
  header.writeUInt32BE(data.length, 0)
  name.copy(header, 4)
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return Buffer.concat([header, data, checksum])
}

export class Raster {
  private pixels: Uint8Array

  constructor(
    readonly width: number,
    readonly height: number,
    background: Ink,
  ) {
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > MAX_SIDE ||
      height > MAX_SIDE
    )
      throw new RangeError("raster dimensions")
    this.pixels = new Uint8Array(width * height * 4)
    for (let i = 0; i < this.pixels.length; i += 4) this.pixels.set(background, i)
  }

  private blend(x: number, y: number, ink: Ink, coverage: number) {
    const a = (ink[3] / 255) * Math.max(0, Math.min(1, coverage))
    if (a === 0) return
    const i = (y * this.width + x) * 4
    const old = (this.pixels[i + 3] / 255) * (1 - a)
    const total = a + old
    for (let c = 0; c < 3; c++) this.pixels[i + c] = Math.round((ink[c] * a + this.pixels[i + c] * old) / total)
    this.pixels[i + 3] = Math.round(total * 255)
  }

  // Draw only the affected bounding rectangle. Distance to the segment gives
  // a one-pixel antialias fringe and round caps, including a zero-length point.
  line(a: Point, b: Point, ink: Ink, width: number) {
    const [x0, y0] = a,
      [x1, y1] = b
    const dx = x1 - x0,
      dy = y1 - y0,
      length2 = dx * dx + dy * dy
    const radius = width / 2
    const left = Math.max(0, Math.floor(Math.min(x0, x1) - radius - 1))
    const right = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1) + radius + 1))
    const top = Math.max(0, Math.floor(Math.min(y0, y1) - radius - 1))
    const bottom = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1) + radius + 1))
    for (let y = top; y <= bottom; y++)
      for (let x = left; x <= right; x++) {
        const px = x + 0.5 - x0,
          py = y + 0.5 - y0
        const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / length2))
        const distance = Math.hypot(px - t * dx, py - t * dy)
        this.blend(x, y, ink, radius + 0.5 - distance)
      }
  }

  rounded(x: number, y: number, width: number, height: number, radius: number, ink: Ink) {
    if (width <= 0 || height <= 0) return
    radius = Math.min(radius, width / 2, height / 2)
    const left = Math.max(0, Math.floor(x - 1))
    const right = Math.min(this.width - 1, Math.ceil(x + width + 1))
    const top = Math.max(0, Math.floor(y - 1))
    const bottom = Math.min(this.height - 1, Math.ceil(y + height + 1))
    for (let j = top; j <= bottom; j++)
      for (let i = left; i <= right; i++) {
        const dx = Math.abs(i + 0.5 - (x + width / 2)) - (width / 2 - radius)
        const dy = Math.abs(j + 0.5 - (y + height / 2)) - (height / 2 - radius)
        const d = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius
        this.blend(i, j, ink, 0.5 - d)
      }
  }

  // Fill a simple polygon with a scanline rasterizer. Area charts use this
  // for noncrossing bands; the line renderer supplies antialiased outlines.
  polygon(points: Point[], ink: Ink) {
    if (points.length < 3) return
    const top = Math.max(0, Math.floor(Math.min(...points.map((p) => p[1]))))
    const bottom = Math.min(this.height - 1, Math.ceil(Math.max(...points.map((p) => p[1]))))
    for (let y = top; y <= bottom; y++) {
      const scan = y + 0.5
      const xs: number[] = []
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[j],
          b = points[i]
        if (a[1] > scan !== b[1] > scan) xs.push(a[0] + ((b[0] - a[0]) * (scan - a[1])) / (b[1] - a[1]))
      }
      xs.sort((a, b) => a - b)
      for (let i = 1; i < xs.length; i += 2)
        for (
          let x = Math.max(0, Math.ceil(xs[i - 1] - 0.5));
          x <= Math.min(this.width - 1, Math.floor(xs[i] - 0.5));
          x++
        )
          this.blend(x, y, ink, 1)
    }
  }

  ring(cx: number, cy: number, radius: number, inner: number, sectors: { to: number; ink: Ink }[]) {
    for (
      let y = Math.max(0, Math.floor(cy - radius - 1));
      y <= Math.min(this.height - 1, Math.ceil(cy + radius + 1));
      y++
    )
      for (
        let x = Math.max(0, Math.floor(cx - radius - 1));
        x <= Math.min(this.width - 1, Math.ceil(cx + radius + 1));
        x++
      ) {
        const dx = x + 0.5 - cx,
          dy = y + 0.5 - cy
        const d = Math.hypot(dx, dy)
        const coverage = Math.min(radius + 0.5 - d, inner === 0 ? 1 : d - inner + 0.5)
        if (coverage <= 0) continue
        const angle = (Math.atan2(dy, dx) / (Math.PI * 2) + 1.25) % 1
        const sector = sectors.find((s) => angle < s.to)
        if (sector) this.blend(x, y, sector.ink, coverage)
      }
  }

  // The same picture has a dependency-free cell fallback. Keep a strong
  // colored mark when a thin stroke would vanish in an area average.
  cellRows(cols: number, rows: number, background: Ink) {
    const sample = (x: number, y: number): Ink => {
      const x0 = Math.floor((x * this.width) / cols),
        x1 = Math.max(x0 + 1, Math.floor(((x + 1) * this.width) / cols))
      const y0 = Math.floor((y * this.height) / (rows * 2)),
        y1 = Math.max(y0 + 1, Math.floor(((y + 1) * this.height) / (rows * 2)))
      let r = 0,
        g = 0,
        b = 0,
        n = 0,
        best = 0,
        ink: Ink = background
      for (let j = y0; j < y1; j++)
        for (let i = x0; i < x1; i++) {
          const k = (j * this.width + i) * 4
          const c: Ink = [this.pixels[k], this.pixels[k + 1], this.pixels[k + 2], 255]
          const d = (c[0] - background[0]) ** 2 + (c[1] - background[1]) ** 2 + (c[2] - background[2]) ** 2
          if (d > best) {
            best = d
            ink = c
          }
          r += c[0]
          g += c[1]
          b += c[2]
          n++
        }
      const avg: Ink = [Math.round(r / n), Math.round(g / n), Math.round(b / n), 255]
      // A faint grid should stay faint, but a colored sample remains visible.
      return best > 2500 && Math.max(...ink.slice(0, 3)) - Math.min(...ink.slice(0, 3)) > 25 ? ink : avg
    }
    return Array.from({ length: rows }, (_, y) =>
      Array.from({ length: cols }, (_, x) => ({
        top: sample(x, y * 2),
        bottom: sample(x, y * 2 + 1),
      })),
    )
  }

  png(): Buffer {
    const stride = this.width * 4
    const raw = Buffer.alloc((stride + 1) * this.height)
    for (let y = 0; y < this.height; y++)
      raw.set(this.pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
    const header = Buffer.alloc(13)
    header.writeUInt32BE(this.width, 0)
    header.writeUInt32BE(this.height, 4)
    header[8] = 8
    header[9] = 6
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw, { level: 3 })),
      chunk("IEND", new Uint8Array()),
    ])
  }
}

export function dimensions(cols: number, rows: number, aspect: number, pixels?: CellPixels) {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || cols > 120 || rows < 1 || rows > 25)
    throw new RangeError("chart cell dimensions")
  const cw = pixels?.cellPixelWidth ?? 0
  const ch = pixels?.cellPixelHeight ?? 0
  if (cw >= 1 && cw <= 256 && ch >= 1 && ch <= 256) {
    // OpenTUI rounds the full placement, not individual cells. Scale both axes
    // together only when native resolution would exceed the raster budget.
    const w = Math.round(cols * cw)
    const h = Math.round(rows * ch)
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale))
    const height = Math.max(1, Math.round(h * scale))
    return { cell: width / cols, row: height / rows, width, height }
  }
  const cell = 12,
    row = Math.round(cell * Math.max(1, Math.min(4, Number.isFinite(aspect) ? aspect : 2)))
  return { cell, row, width: cols * cell, height: rows * row }
}

export function polyline(raster: Raster, points: Point[], ink: Ink, pattern: number[]) {
  // Dash phase is measured in screen pixels and continues across samples.
  let phase = 0,
    remaining = pattern[0] ?? 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i]
    if (!pattern.length) {
      raster.line(a, b, ink, 2.8)
      continue
    }
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    const at = (d: number): Point => [a[0] + ((b[0] - a[0]) * d) / length, a[1] + ((b[1] - a[1]) * d) / length]
    let used = 0
    while (length - used > 1e-8) {
      const advance = Math.min(remaining, length - used)
      if (phase % 2 === 0) raster.line(at(used), at(used + advance), ink, 2.5)
      used += advance
      remaining -= advance
      if (remaining < 1e-8) {
        phase = (phase + 1) % pattern.length
        remaining = pattern[phase]
      }
    }
  }
  // Draw endpoints even when a dash finishes in its gap.
  raster.line(points[0], points[0], ink, 3.8)
  raster.line(points.at(-1)!, points.at(-1)!, ink, 3.8)
}

export function linePng(
  line: Line,
  axis: Axis,
  cols: number,
  rows: number,
  aspect: number,
  paint: Paint,
  colors: Ink[],
): Buffer {
  const { cell, row, width, height } = dimensions(cols, rows, aspect, paint.pixels)
  const raster = new Raster(width, height, paint.background)
  // Place the top and bottom samples at the native tick-row centres.
  const x0 = cell / 2,
    x1 = width - cell / 2
  const y0 = row / 2,
    y1 = height - row / 2
  for (const [index] of axis.labels) {
    const y = (index + 0.5) * row
    raster.line([x0, y], [x1, y], index === rows - 1 ? paint.axis : paint.grid, 1)
  }
  raster.line([x0, y0], [x0, y1], paint.axis, 1)
  const [lo, hi] = axis.domain
  for (const [i, series] of line.series.entries()) {
    const points = series.data.map(
      (value, j): Point => [
        x0 + ((x1 - x0) * j) / (series.data.length - 1),
        y0 + (y1 - y0) * (1 - (value - lo) / (hi - lo)),
      ],
    )
    polyline(raster, points, colors[i], [[], [10, 6], [2, 5], [12, 4, 3, 4]][i])
  }
  return raster.png()
}

export function barPng(
  panel: Bar,
  cols: number,
  aspect: number,
  background: Ink,
  track: Ink,
  normal: Ink,
  highlight: Ink,
  pixels?: CellPixels,
): Buffer {
  const { row, width, height } = dimensions(cols, panel.data.length, aspect, pixels)
  const raster = new Raster(width, height, background)
  const max = Math.max(...panel.data.map((p) => p[1]))
  const thickness = Math.max(3, Math.round(row * 0.38))
  for (const [i, [label, value]] of panel.data.entries()) {
    const y = (i + 0.5) * row - thickness / 2
    raster.rounded(0, y, width, thickness, 3, track)
    if (max > 0 && value > 0)
      raster.rounded(
        0,
        y,
        Math.max(1, (width * value) / max),
        thickness,
        3,
        label === panel.highlight ? highlight : normal,
      )
  }
  return raster.png()
}
