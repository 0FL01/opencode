import { test, expect } from "bun:test"
import { parseChart, parseFence, barSegments, delta, type Line } from "./chart.ts"
import { plotLine, lineDomain, axisFor, xLabels } from "./plot.ts"

const bar = {
  type: "bar",
  title: "Prefill",
  data: [
    ["Base", 285.79],
    ["Wave 11", 490.51],
  ],
}
const line: Line = {
  type: "line",
  title: "Illustrative",
  domain: [0, 100],
  series: [
    { label: "A", data: [0, 100] },
    { label: "B", data: [100, 0] },
  ],
}
const parse = (o: unknown) => parseChart(JSON.stringify(o))

test("bar, multi-series line, metrics and dashboard", () => {
  expect(parse(bar)).toMatchObject(bar)
  expect(parse(line)).toBeDefined()
  expect(parse({ type: "metric", title: "KPI", better: "lower", data: [["Time", 66.8, 114.65]] })).toBeDefined()
  expect(parse({ type: "dashboard", title: "Comparison", children: [bar, line] })).toBeDefined()
})

test("strict schema, no legacy, no arbitrary nesting or invalid data", () => {
  for (const o of [
    { ...bar, v: 2 },
    { ...bar, unknown: true },
    { ...bar, title: "\u001b[31m" },
    { ...bar, data: [["A", -1]] },
    {
      ...bar,
      data: [
        ["A", 1],
        ["A", 2],
      ],
    },
    { ...bar, highlight: "missing" },
    { ...bar, data: [["A", "1"]] },
    { ...bar, data: [["A", 1e16]] },
    { ...bar, data: Array.from({ length: 25 }, (_, i) => [String(i), 1]) },
    { ...line, domain: [0, 99] },
    { ...line, domain: [100, 0] },
    { ...line, labels: ["one"] },
    {
      ...line,
      series: [
        { label: "A", data: [1, 2] },
        { label: "B", data: [1, 2, 3] },
      ],
    },
    { ...line, series: [{ label: "A", data: [0, 1], color: "javascript:" }] },
    { type: "dashboard", title: "Nested", children: [{ type: "dashboard", title: "bad", children: [] }] },
    { type: "dashboard", title: "Versioned child", children: [{ ...bar, v: 2 }] },
  ])
    expect(parse(o)).toBeUndefined()
  expect(parseChart("{")).toBeUndefined()
  expect(parseChart(" ".repeat(24_577))).toBeUndefined()
  expect(parseChart('{"type":"metric","title":"x","data":[["A",1e999]]}')).toBeUndefined()
})

test("streaming and malformed fences fall back to code", () => {
  const body = JSON.stringify(bar)
  expect(parseFence("```ocui\n" + body, body)).toBeUndefined()
  expect(parseFence("```ocui\n" + body + "\n```", body)).toBeDefined()
  expect(parseFence("```ocui\n{\n```", "{")).toBeUndefined()
})

test("zero bars and relative delta", () => {
  expect(barSegments(0, 0, 26)).toEqual(["", " ".repeat(26)])
  expect(barSegments(1, 4, 24)).toEqual(["▄".repeat(6), " ".repeat(18)])
  expect(barSegments(490.51, 490.51, 26)).toEqual(["▄".repeat(26), ""])
  expect(barSegments(1, 100, 26)[0]).toBe("⡀")
  expect(delta(490.51, 285.79).percent).toBeCloseTo(71.633, 3)
  expect(delta(10, 0)).toEqual({ difference: 10, percent: undefined })
  expect(delta(-1, -2).percent).toBeUndefined()
  expect(delta(66.8, 114.65).percent).toBeCloseTo(-41.74, 2)
})

test("Braille bit mapping, shared scale and preserved endpoints", () => {
  const single: Line = { type: "line", title: "single", domain: [0, 100], series: [{ label: "A", data: [0, 100] }] }
  const p = plotLine(single, 42, 9)
  expect(p.rows).toHaveLength(9)
  expect(p.rows.every((r) => r.length === 42)).toBe(true)
  expect((p.rows[8][0].text.charCodeAt(0) - 0x2800) & 64).toBe(64)
  expect((p.rows[0][41].text.charCodeAt(0) - 0x2800) & 8).toBe(8)
  const q = plotLine(line, 42, 9)
  expect(q.rows.flat().some((c) => c.series === 0)).toBe(true)
  expect(q.rows.flat().some((c) => c.series === 1)).toBe(true)
  expect(q.rows.flat().some((c) => c.series === "mixed")).toBe(true)
  expect(q.domain).toEqual([0, 100])
  expect(plotLine(line, 42, 9)).toEqual(q)
})

test("constant, negative, tiny values and narrow bounded plots", () => {
  for (const values of [
    [7, 7],
    [-8, -2],
    [0, Number.MIN_VALUE],
    [-Number.MIN_VALUE, 0],
    [1e15, 1e15 - 1],
  ]) {
    const sample: Line = { type: "line", title: "edge", series: [{ label: "A", data: values }] }
    const p = plotLine(sample, 2, 3)
    const [lo, hi] = lineDomain(sample)
    expect(hi).toBeGreaterThan(lo)
    expect(p.rows.flat().some((c) => c.series === 0)).toBe(true)
    const axis = axisFor(sample, 9)
    expect(axis.labels.get(0)).not.toBe(axis.labels.get(8))
  }
  expect(() => plotLine(line, 0, 3)).toThrow()
})

test("axis offsets preserve small changes around large numbers", () => {
  const sample: Line = { type: "line", title: "Offset", series: [{ label: "A", data: [1e15 - 1, 1e15] }] }
  const axis = axisFor(sample, 13)
  expect(axis.offset).toBe("999999999999999")
  expect(axis.labels.get(0)).toBe("1")
  expect(axis.labels.get(12)).toBe("0")
})

test("constant small values keep a proportional domain", () => {
  const sample: Line = { type: "line", title: "Constant", series: [{ label: "A", data: [1e-6, 1e-6] }] }
  const [lo, hi] = lineDomain(sample)
  expect(lo).toBeGreaterThan(0)
  expect(hi).toBeLessThan(2e-6)
})

test("Unicode x labels fit without truncating wide glyphs", () => {
  const labels = xLabels(["初", "中央", "終"], 20)
  expect(Bun.stringWidth(labels)).toBe(20)
  expect(labels.startsWith("初")).toBe(true)
  expect(labels.endsWith("終")).toBe(true)
  expect(labels).toContain("中央")
})

test("adaptive plot widths preserve all series at both ends", () => {
  for (const cols of [12, 24, 42, 76, 110]) {
    const p = plotLine(line, cols, 13)
    expect(p.rows.every((r) => r.length === cols)).toBe(true)
    expect(p.rows[0][0].series).toBe(1)
    expect(p.rows[12][0].series).toBe(0)
    expect(p.rows[0][cols - 1].series).toBe(0)
    expect(p.rows[12][cols - 1].series).toBe(1)
  }
})
