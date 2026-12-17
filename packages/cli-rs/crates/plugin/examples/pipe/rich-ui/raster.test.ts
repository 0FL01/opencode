import { expect, test } from "bun:test"
import { inflateSync } from "node:zlib"
import { barPng, dimensions, linePng, type Ink } from "./raster.ts"
import { axisFor } from "./plot.ts"
import type { Bar, Line } from "./chart.ts"

const bg: Ink = [20, 20, 20, 255]
const track: Ink = [45, 45, 45, 255]
const blue: Ink = [100, 160, 255, 255]
const green: Ink = [75, 210, 150, 255]
const red: Ink = [245, 100, 120, 255]

function readPng(png: Buffer) {
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  const idat: Buffer[] = []
  for (let i = 8; i < png.length;) {
    const n = png.readUInt32BE(i)
    if (png.toString("ascii", i + 4, i + 8) === "IDAT") idat.push(png.subarray(i + 8, i + 8 + n))
    i += n + 12
  }
  const pixels = inflateSync(Buffer.concat(idat))
  const stride = 1 + width * 4
  expect(pixels.length).toBe(stride * height)
  const pixel = (x: number, y: number) => [...pixels.subarray(y * stride + 1 + x * 4, y * stride + 5 + x * 4)]
  return { width, height, pixel }
}

test("pixel bars have independent row gutters, exact endpoints, and no fabricated zero bar", () => {
  const panel: Bar = { type: "bar", title: "Bar", data: [["zero", 0], ["half", 50], ["full", 100]], highlight: "full" }
  const png = barPng(panel, 30, 2, bg, track, blue, green)
  const { width, height, pixel } = readPng(png)
  expect([width, height]).toEqual([360, 72])
  expect(pixel(20, 12)).toEqual([...track])
  expect(pixel(20, 36)).toEqual([...blue])
  expect(pixel(300, 36)).toEqual([...track])
  expect(pixel(300, 60)).toEqual([...green])
  for (const y of [0, 23, 24, 47, 48, 71]) expect(pixel(20, y)).toEqual([...bg])
  expect(png.length).toBeLessThan(512 * 1024)
})

test("pixel lines use the full domain and both endpoint samples", () => {
  const line: Line = { type: "line", title: "Line", domain: [0, 100], series: [{ label: "Rising", data: [0, 100] }] }
  const axis = axisFor(line, 13)
  const png = linePng(line, axis, 40, 13, 2, { background: bg, grid: track, axis: track }, [red])
  const { width, height, pixel } = readPng(png)
  expect([width, height]).toEqual([480, 312])
  expect(pixel(6, 300)).toEqual([...red])
  expect(pixel(474, 12)).toEqual([...red])
  expect(pixel(6, 12)).not.toEqual([...red])
  expect(png.length).toBeLessThan(512 * 1024)
})

test("large chart rendering is bounded and deterministic", () => {
  const line: Line = { type: "line", title: "Dense", series: Array.from({ length: 4 }, (_, j) => ({
    label: String(j), data: Array.from({ length: 64 }, (_, i) => Math.sin(i / 7 + j) * 100),
  })) }
  const axis = axisFor(line, 13)
  const render = () => linePng(line, axis, 116, 13, 2.2, { background: bg, grid: track, axis: track }, [blue, green, red, blue])
  const png = render()
  expect(png.length).toBeLessThan(512 * 1024)
  expect(render().equals(png)).toBe(true)
  expect(() => linePng(line, axis, 121, 13, 2, { background: bg, grid: track, axis: track }, [blue, green, red, blue])).toThrow()
})

test("PNG placements round only after multiplying by the native cell size", () => {
  const pixels = { cellPixelWidth: 9.5, cellPixelHeight: 20.25 }
  const panel: Bar = { type: "bar", title: "Bars", data: [["a", 1], ["b", 2]] }
  const bars = readPng(barPng(panel, 31, 2, bg, track, blue, green, pixels))
  expect([bars.width, bars.height]).toEqual([295, 41])
  expect(bars.pixel(20, 10)).toEqual([...blue])
  expect(bars.pixel(20, 20)).toEqual([...bg])
  const line: Line = { type: "line", title: "Trend", domain: [0, 1], series: [{ label: "a", data: [0, 1] }] }
  const paint = { background: bg, grid: track, axis: track, pixels }
  const plot = readPng(linePng(line, axisFor(line, 13), 40, 13, 2, paint, [red]))
  expect([plot.width, plot.height]).toEqual([380, 263])
  expect(plot.pixel(4, 253)).toEqual([...red])
  expect(plot.pixel(375, 10)).toEqual([...red])
})

test("missing or invalid cell pairs keep the old aspect-based raster; large placements stay bounded", () => {
  for (const pixels of [
    undefined,
    { cellPixelWidth: 9 },
    { cellPixelWidth: 0, cellPixelHeight: 18 },
    { cellPixelWidth: 9, cellPixelHeight: NaN },
    { cellPixelWidth: Infinity, cellPixelHeight: 18 },
  ]) {
    expect(dimensions(40, 13, 2.2, pixels)).toEqual({ cell: 12, row: 26, width: 480, height: 338 })
  }
  const large = { cellPixelWidth: 24, cellPixelHeight: 48 }
  expect(dimensions(120, 25, 2, large)).toEqual({ cell: 12, row: 24, width: 1440, height: 600 })
  expect(dimensions(10, 25, 2, { cellPixelWidth: 40, cellPixelHeight: 80 }).height).toBe(1440)
  expect(() => dimensions(121, 25, 2, large)).toThrow()
  expect(() => dimensions(120, 26, 2, large)).toThrow()
})
