export type Point = [label: string, value: number]
export type MetricPoint = [label: string, value: number, baseline?: number]
export type Tone = "blue" | "green" | "red" | "purple" | "orange" | "cyan" | "yellow" | "pink"
export type Series<T = number> = { label: string; data: T[]; color?: Tone }
type Common = { title: string; note?: string }
type Units = Common & { unit?: string }
export type Bar = Units & { type: "bar"; data: Point[]; highlight?: string }
export type Line = Units & { type: "line"; series: Series[]; labels?: string[]; x?: string; domain?: [number, number] }
export type Area = Units & { type: "area"; series: Series[]; labels?: string[]; x?: string; stacked?: boolean }
export type Bars = Units & { type: "grouped-bar" | "stacked-bar"; labels: string[]; series: Series[] }
export type Scatter = Units & { type: "scatter"; series: Series<[number, number]>[]; x?: string; y?: string }
export type Heatmap = Units & { type: "heatmap"; x: string[]; y: string[]; data: (number | null)[][] }
export type Histogram = Units & { type: "histogram"; data: number[]; bins?: number }
export type Boxplot = Units & { type: "boxplot"; series: Series[] }
export type Pie = Units & { type: "pie" | "donut"; data: Point[] }
export type Trace = Units & { type: "trace"; data: [label: string, start: number, end: number][] }
export type Flame = Units & { type: "flame"; data: [stack: string[], weight: number][] }
export type Metric = Units & { type: "metric"; data: MetricPoint[]; better?: "higher" | "lower" }
export type FlowNode = { id: string; label: string; color?: Tone }
export type FlowEdge = { from: string; to: string; label?: string }
export type Flow = Common & { type: "flow"; nodes: FlowNode[]; edges: FlowEdge[] }

export type Advanced = Area | Bars | Scatter | Heatmap | Histogram | Boxplot | Pie | Trace | Flame
export type Panel = Bar | Line | Metric | Advanced | Flow
export type Dashboard = Common & { type: "dashboard"; children: Panel[] }
export type Chart = Panel | Dashboard

const controls = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u
const isText = (x: unknown, limit: number): x is string =>
  typeof x === "string" && x.trim().length > 0 && x.length <= limit && !controls.test(x)
const isValue = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 1e15
const nonnegative = (x: unknown): x is number => isValue(x) && x >= 0
const positive = (x: unknown): x is number => isValue(x) && x > 0
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x)
const keys = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k))
const optionalText = (x: unknown, limit: number) => x === undefined || isText(x, limit)
const unique = (xs: string[]) => new Set(xs).size === xs.length
const common = ["type", "title", "note"]
const units = [...common, "unit"]
const tones: Tone[] = ["blue", "green", "red", "purple", "orange", "cyan", "yellow", "pink"]
const array = (x: unknown, min: number, max: number): x is unknown[] =>
  Array.isArray(x) && x.length >= min && x.length <= max
const labels = (x: unknown, min: number, max: number): x is string[] =>
  array(x, min, max) && x.every((s) => isText(s, 32)) && unique(x)
const pair = (p: unknown, value: (x: unknown) => boolean): p is Point =>
  Array.isArray(p) && p.length === 2 && isText(p[0], 64) && value(p[1])

function series<T>(
  value: unknown,
  check: (x: unknown) => x is T,
  min: number,
  max: number,
  groups = 4,
): value is Series<T>[] {
  return (
    array(value, 1, groups) &&
    value.every(
      (s) =>
        record(s) &&
        keys(s, ["label", "data", "color"]) &&
        isText(s.label, 48) &&
        array(s.data, min, max) &&
        s.data.every(check) &&
        (s.color === undefined || tones.includes(s.color as Tone)),
    ) &&
    unique(value.map((s) => (s as Series<T>).label))
  )
}

function panel(o: unknown): o is Panel {
  if (!record(o) || !isText(o.title, 120) || !optionalText(o.note, 240) || !optionalText(o.unit, 24)) return false
  switch (o.type) {
    case "flow": {
      if (!keys(o, [...common, "nodes", "edges"]) || !array(o.nodes, 1, 16) || !array(o.edges, 0, 32)) return false
      if (
        !o.nodes.every(
          (n) =>
            record(n) &&
            keys(n, ["id", "label", "color"]) &&
            isText(n.id, 32) &&
            isText(n.label, 120) &&
            (n.color === undefined || tones.includes(n.color as Tone)),
        )
      )
        return false
      const ids = new Set((o.nodes as FlowNode[]).map((n) => n.id))
      if (ids.size !== o.nodes.length) return false
      if (
        !o.edges.every(
          (e) =>
            record(e) &&
            keys(e, ["from", "to", "label"]) &&
            typeof e.from === "string" &&
            ids.has(e.from) &&
            typeof e.to === "string" &&
            ids.has(e.to) &&
            optionalText(e.label, 96),
        )
      )
        return false
      return unique((o.edges as FlowEdge[]).map((e) => JSON.stringify([e.from, e.to, e.label ?? ""])))
    }
    case "bar":
    case "pie":
    case "donut": {
      const bar = o.type === "bar"
      if (
        !keys(o, [...units, "data", ...(bar ? ["highlight"] : [])]) ||
        !array(o.data, 1, bar ? 24 : 8) ||
        !o.data.every((p) => pair(p, nonnegative))
      )
        return false
      const names = o.data.map((p) => p[0])
      if (!unique(names)) return false
      return bar
        ? o.highlight === undefined || (isText(o.highlight, 64) && names.includes(o.highlight))
        : o.data.some((p) => p[1] > 0)
    }
    case "metric":
      return (
        keys(o, [...units, "data", "better"]) &&
        array(o.data, 1, 12) &&
        o.data.every(
          (p) =>
            Array.isArray(p) &&
            (p.length === 2 || p.length === 3) &&
            isText(p[0], 64) &&
            isValue(p[1]) &&
            (p.length === 2 || isValue(p[2])),
        ) &&
        unique(o.data.map((p) => (p as MetricPoint)[0])) &&
        (o.better === undefined || o.better === "higher" || o.better === "lower")
      )
    case "line":
    case "area":
    case "grouped-bar":
    case "stacked-bar": {
      const trend = o.type === "line" || o.type === "area"
      const extra = o.type === "line" ? ["x", "domain"] : o.type === "area" ? ["x", "stacked"] : []
      if (
        !keys(o, [...units, "series", "labels", ...extra]) ||
        !optionalText(o.x, 32) ||
        !series(o.series, o.type === "line" ? isValue : nonnegative, trend ? 2 : 1, trend ? 64 : 12)
      )
        return false
      const n = o.series[0].data.length
      if (!o.series.every((s) => s.data.length === n)) return false
      if (!trend || o.labels !== undefined) {
        if (!labels(o.labels, n, n)) return false
      }
      if (o.type === "area" && o.stacked !== undefined && typeof o.stacked !== "boolean") return false
      if (o.domain !== undefined) {
        const d = o.domain
        if (
          !Array.isArray(d) ||
          d.length !== 2 ||
          !d.every(isValue) ||
          d[0] >= d[1] ||
          !o.series.every((s) => s.data.every((v) => v >= d[0] && v <= d[1]))
        )
          return false
      }
      return true
    }
    case "scatter":
      return (
        keys(o, [...units, "series", "x", "y"]) &&
        optionalText(o.x, 32) &&
        optionalText(o.y, 32) &&
        series(o.series, (p): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every(isValue), 1, 128)
      )
    case "heatmap":
      return (
        keys(o, [...units, "x", "y", "data"]) &&
        labels(o.x, 1, 12) &&
        labels(o.y, 1, 12) &&
        array(o.data, o.y.length, o.y.length) &&
        o.data.every(
          (r) => Array.isArray(r) && r.length === (o.x as string[]).length && r.every((v) => v === null || isValue(v)),
        )
      )
    case "histogram":
      return (
        keys(o, [...units, "data", "bins"]) &&
        array(o.data, 1, 512) &&
        o.data.every(isValue) &&
        (o.bins === undefined ||
          (typeof o.bins === "number" && Number.isInteger(o.bins) && o.bins >= 1 && o.bins <= 24))
      )
    case "boxplot":
      return keys(o, [...units, "series"]) && series(o.series, isValue, 1, 256, 8)
    case "trace":
      return (
        keys(o, [...units, "data"]) &&
        array(o.data, 1, 24) &&
        o.data.every(
          (p) =>
            Array.isArray(p) && p.length === 3 && isText(p[0], 64) && isValue(p[1]) && isValue(p[2]) && p[2] >= p[1],
        ) &&
        unique(o.data.map((p) => (p as Trace["data"][number])[0]))
      )
    case "flame":
      return (
        keys(o, [...units, "data"]) &&
        array(o.data, 1, 64) &&
        o.data.every(
          (p) =>
            Array.isArray(p) &&
            p.length === 2 &&
            array(p[0], 1, 8) &&
            p[0].every((s) => isText(s, 64)) &&
            positive(p[1]),
        )
      )
    default:
      return false
  }
}

export function parseChart(raw: string): Chart | undefined {
  if (raw.length > 24_576) return
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return
  }
  if (!record(value)) return
  if (value.type === "dashboard") {
    if (
      !keys(value, [...common, "children"]) ||
      !isText(value.title, 120) ||
      !optionalText(value.note, 240) ||
      !array(value.children, 1, 4) ||
      !value.children.every(panel)
    )
      return
    return { type: "dashboard", title: value.title, note: value.note as string | undefined, children: value.children }
  }
  if (panel(value)) return value
}

export function parseFence(raw: string, text: string): Chart | undefined {
  return raw.trimEnd().endsWith("\n```") ? parseChart(text) : undefined
}

// Half-height bars leave a gutter between adjacent terminal rows.
export function barSegments(value: number, max: number, width: number): [string, string] {
  const capacity = width * 2
  const n = value > 0 && max > 0 ? Math.min(capacity, Math.max(1, Math.round((value / max) * capacity))) : 0
  const filled = "▄".repeat(Math.floor(n / 2)) + (n % 2 ? "⡀" : "")
  return [filled, " ".repeat(width - filled.length)]
}

export function delta(value: number, baseline: number): { difference: number; percent?: number } {
  const difference = value - baseline
  const percent = baseline > 0 ? (difference / baseline) * 100 : undefined
  return { difference, percent: percent !== undefined && Number.isFinite(percent) ? percent : undefined }
}
