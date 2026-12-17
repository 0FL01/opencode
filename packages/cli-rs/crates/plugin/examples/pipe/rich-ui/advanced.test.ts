import { test, expect } from "bun:test"
import { parseChart, type Advanced } from "./chart.ts"
import { buildGraphic, percent } from "./advanced.ts"
import { boxStats, flameLayout, histogram, portions } from "./statistics.ts"
import type { Ink } from "./raster.ts"
import gallery from "./gallery.json"

const examples = gallery.filter((s) => s.type !== "flow").map((s) => parseChart(JSON.stringify(s)) as Advanced)
const bg: Ink = [20, 20, 20, 255]
const paint = { background: bg, grid: [40, 40, 40, 255] as Ink, axis: [80, 80, 80, 255] as Ink }
const colors: Ink[] = [
  [130, 177, 255, 255],
  [115, 211, 172, 255],
  [255, 139, 147, 255],
  [194, 164, 255, 255],
  [255, 208, 138, 255],
  [115, 211, 237, 255],
  [230, 223, 121, 255],
  [243, 165, 219, 255],
]

test("gallery covers all advanced charts and dashboard accepts them", () => {
  expect(examples.every(Boolean)).toBe(true)
  expect(new Set(examples.map((s) => s.type)).size).toBe(11)
  for (let i = 0; i < examples.length; i += 4)
    expect(
      parseChart(JSON.stringify({ type: "dashboard", title: "Gallery", children: examples.slice(i, i + 4) })),
    ).toBeDefined()
})

test("advanced schemas reject malformed, mismatched and unbounded data", () => {
  const invalid = [
    { ...gallery[0], series: [{ label: "A", data: [[1, 2, 3]] }] },
    {
      ...gallery[1],
      data: [
        [1, 2, 3],
        [1, 2],
      ],
    },
    {
      ...gallery[1],
      data: [
        [1, 2, null],
        [3, "4", 5],
      ],
    },
    { ...gallery[2], data: [] },
    { ...gallery[2], bins: 25 },
    { ...gallery[3], series: [{ label: "A", data: [] }] },
    { ...gallery[4], labels: ["A"] },
    { ...gallery[5], series: [{ label: "A", data: [1, -1] }] },
    { ...gallery[6], data: [["zero", 0]] },
    { ...gallery[7], data: [["negative", -1]] },
    { ...gallery[8], stacked: "yes" },
    { ...gallery[10], data: [["invalid", 2, 1]] },
    { ...gallery[11], data: [[[], 1]] },
    { ...gallery[11], data: [[["a"], 0]] },
    { ...gallery[11], data: [[["\u001b[31m"], 1]] },
  ]
  for (const s of invalid) expect(parseChart(JSON.stringify(s))).toBeUndefined()
})

test("histogram conserves counts, includes max, handles ties and floating precision", () => {
  expect(histogram([0, 1, 2, 3, 4], 4)).toEqual({ edges: [0, 1, 2, 3, 4], counts: [1, 1, 1, 2] })
  expect(histogram([7, 7, 7], 8)).toEqual({ edges: [7, 7], counts: [3] })
  for (const values of [
    [-1e15, 1e15],
    [1e15 - 1, 1e15],
    [0, Number.MIN_VALUE],
  ]) {
    const h = histogram(values, 24)
    expect(h.counts.reduce((a, b) => a + b, 0)).toBe(values.length)
    expect(h.edges.every((v, i) => i === 0 || v > h.edges[i - 1])).toBe(true)
  }
})

test("boxplot uses R7 quartiles and observed Tukey whiskers", () => {
  expect(boxStats([1, 2, 3, 4, 5, 30])).toEqual({
    q1: 2.25,
    median: 3.5,
    q3: 4.75,
    low: 1,
    high: 5,
    outliers: [30],
    n: 6,
  })
  expect(boxStats([4]).median).toBe(4)
})

test("flame layout aggregates shared prefixes and leaves room for self weight", () => {
  const layout = flameLayout([
    [["a", "b"], 2],
    [["a", "b"], 3],
    [["a"], 5],
    [["c"], 10],
  ])
  expect(layout.total).toBe(20)
  expect(layout.frames).toEqual([
    { label: "a", weight: 10, x: 0, width: 0.5, depth: 0 },
    { label: "b", weight: 5, x: 0, width: 0.25, depth: 1 },
    { label: "c", weight: 10, x: 0.5, width: 0.5, depth: 0 },
  ])
  expect(layout.paths.length).toBe(3)
  expect(portions([0, 1, 3]).map((p) => p.fraction)).toEqual([0, 0.25, 0.75])
  expect(percent(0.000001)).toBe("0.00010%")
})

test("raster charts have bounded PNGs and a populated cell fallback at narrow and wide sizes", () => {
  for (const panel of examples) {
    if (panel.type === "flame" || panel.type === "heatmap") continue
    for (const width of [14, 36, 80, 116]) {
      const g = buildGraphic(panel, width, 2.2, paint, colors)
      expect(g.cols + g.leftWidth).toBeLessThanOrEqual(width)
      const png = g.raster.png()
      expect(png.readUInt32BE(16)).toBe(g.raster.width)
      expect(png.readUInt32BE(20)).toBe(g.raster.height)
      expect(png.length).toBeLessThan(512 * 1024)
      const cells = g.raster.cellRows(g.cols, g.rows, bg)
      expect(cells).toHaveLength(g.rows)
      expect(cells.every((row) => row.length === g.cols)).toBe(true)
      expect(
        cells
          .flat()
          .some((c) =>
            [c.top, c.bottom].some((ink) => Math.max(...ink.slice(0, 3)) - Math.min(...ink.slice(0, 3)) > 25),
          ),
      ).toBe(true)
    }
  }
})

test("all advanced PNGs use the plotted cells, excluding the label column", () => {
  const pixels = { cellPixelWidth: 10, cellPixelHeight: 21 }
  for (const panel of examples) {
    if (panel.type === "flame" || panel.type === "heatmap") continue
    const g = buildGraphic(panel, 80, 2.1, { ...paint, pixels }, colors)
    const png = g.raster.png()
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([g.cols * 10, g.rows * 21])
  }
})

test("constant, zero and tiny samples render without non-finite geometry", () => {
  const cases: Advanced[] = [
    { type: "scatter", title: "Single", series: [{ label: "point", data: [[1e15, Number.MIN_VALUE]] }] },
    { type: "histogram", title: "Constant", data: [7, 7, 7] },
    { type: "boxplot", title: "Constant", series: [{ label: "sample", data: [0] }] },
    { type: "area", title: "Zero", series: [{ label: "zero", data: [0, 0] }] },
    { type: "stacked-bar", title: "Zero", labels: ["A"], series: [{ label: "zero", data: [0] }] },
    { type: "trace", title: "Event", data: [["event", 0, 0]] },
    {
      type: "donut",
      title: "Small",
      data: [
        ["a", Number.MIN_VALUE],
        ["b", Number.MIN_VALUE],
      ],
    },
  ]
  for (const panel of cases)
    if (panel.type !== "heatmap" && panel.type !== "flame")
      expect(buildGraphic(panel, 14, 4, paint, colors).raster.png().length).toBeLessThan(512 * 1024)
})
