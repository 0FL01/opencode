export type Point = [label: string, value: number]
export type MetricPoint = [label: string, value: number, baseline?: number]
export type Tone = "blue" | "green" | "red" | "purple" | "orange"
export type Series = { label: string; data: number[]; color?: Tone }
type Common = { title: string; note?: string }
type Units = Common & { unit?: string }
export type Bar = Units & { type: "bar"; data: Point[]; highlight?: string }
export type Line = Units & {
  type: "line"; series: Series[]; labels?: string[]; x?: string; domain?: [number, number]
}
export type Metric = Units & { type: "metric"; data: MetricPoint[]; better?: "higher" | "lower" }
export type Panel = Bar | Line | Metric
export type Dashboard = Common & { type: "dashboard"; children: Panel[] }
export type Chart = (Panel | Dashboard) & { v: 2 }

const controls = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u
const isText = (x: unknown, limit: number): x is string =>
  typeof x === "string" && x.trim().length > 0 && x.length <= limit && !controls.test(x)
const isValue = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 1e15
const record = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x)
const keys = (o: Record<string, unknown>, allowed: string[]) =>
  Object.keys(o).every(k => allowed.includes(k))
const optionalText = (x: unknown, limit: number) => x === undefined || isText(x, limit)
const unique = (xs: string[]) => new Set(xs).size === xs.length
const common = ["type", "title", "note"]
const units = [...common, "unit"]
const tones: Tone[] = ["blue", "green", "red", "purple", "orange"]

function panel(o: unknown): o is Panel {
  if (!record(o) || !isText(o.title, 120) || !optionalText(o.note, 240) || !optionalText(o.unit, 24)) return false
  if (o.type === "bar" || o.type === "metric") {
    const bar = o.type === "bar"
    if (!keys(o, [...units, "data", bar ? "highlight" : "better"])) return false
    const data = o.data
    if (!Array.isArray(data) || data.length < 1 || data.length > (bar ? 24 : 12)) return false
    if (!data.every(p => Array.isArray(p) && (p.length === 2 || (!bar && p.length === 3)) &&
      isText(p[0], 64) && isValue(p[1]) && (bar ? p[1] >= 0 : p.length === 2 || isValue(p[2])))) return false
    const labels = data.map(p => p[0])
    if (!unique(labels)) return false
    return bar
      ? o.highlight === undefined || (isText(o.highlight, 64) && labels.includes(o.highlight))
      : o.better === undefined || o.better === "higher" || o.better === "lower"
  }
  if (o.type !== "line" || !keys(o, [...units, "series", "labels", "x", "domain"])) return false
  if (!optionalText(o.x, 32) || !Array.isArray(o.series) || o.series.length < 1 || o.series.length > 4) return false
  const series = o.series
  if (!series.every(s => record(s) && keys(s, ["label", "data", "color"]) && isText(s.label, 48) &&
    Array.isArray(s.data) && s.data.length >= 2 && s.data.length <= 64 && s.data.every(isValue) &&
    (s.color === undefined || tones.includes(s.color as Tone)))) return false
  const n = series[0].data.length
  if (!unique(series.map(s => s.label)) || !series.every(s => s.data.length === n)) return false
  if (o.labels !== undefined && (!Array.isArray(o.labels) || o.labels.length !== n || !o.labels.every(s => isText(s, 32)))) return false
  if (o.domain !== undefined) {
    const d = o.domain
    if (!Array.isArray(d) || d.length !== 2 || !d.every(isValue) || d[0] >= d[1] ||
      !series.every(s => s.data.every((v: number) => v >= d[0] && v <= d[1]))) return false
  }
  return true
}

export function parseChart(raw: string): Chart | undefined {
  if (raw.length > 24_576) return
  let value: unknown
  try { value = JSON.parse(raw) } catch { return }
  if (!record(value) || value.v !== 2) return
  const { v, ...o } = value
  if (o.type === "dashboard") {
    if (!keys(o, [...common, "children"]) || !isText(o.title, 120) || !optionalText(o.note, 240) ||
      !Array.isArray(o.children) || o.children.length < 1 || o.children.length > 4 ||
      !o.children.every(panel)) return
    return { type: "dashboard", title: o.title, note: o.note as string | undefined, children: o.children, v: 2 }
  }
  if (panel(o)) return { ...o, v: 2 }
}

export function parseFence(raw: string, text: string): Chart | undefined {
  return raw.trimEnd().endsWith("\n```") ? parseChart(text) : undefined
}

// A positive value that is smaller than one eighth of a cell still has
// a visible minimum mark; exact numbers accompany every bar.
export function barSegments(value: number, max: number, width: number): [string, string] {
  const capacity = width * 8
  const n = value > 0 && max > 0 ? Math.min(capacity, Math.max(1, Math.round(value / max * capacity))) : 0
  const remainder = n % 8
  const filled = "█".repeat(Math.floor(n / 8)) + (remainder ? "▏▎▍▌▋▊▉"[remainder - 1] : "")
  return [filled, " ".repeat(width - filled.length)]
}

export function delta(value: number, baseline: number): { difference: number; percent?: number } {
  const difference = value - baseline
  // Percentage change from zero or a negative baseline is not meaningful here.
  const percent = baseline > 0 ? difference / baseline * 100 : undefined
  return { difference, percent: percent !== undefined && Number.isFinite(percent) ? percent : undefined }
}
