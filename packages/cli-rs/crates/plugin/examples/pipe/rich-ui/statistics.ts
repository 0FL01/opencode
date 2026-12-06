import type { Flame } from "./chart.ts"

export function quantile(sorted: number[], p: number): number {
  const pos = (sorted.length - 1) * p
  const i = Math.floor(pos)
  return sorted[i] + ((sorted[i + 1] ?? sorted[i]) - sorted[i]) * (pos - i)
}

export function boxStats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const q1 = quantile(sorted, 0.25),
    median = quantile(sorted, 0.5),
    q3 = quantile(sorted, 0.75)
  const iqr = q3 - q1
  const lo = q1 - 1.5 * iqr,
    hi = q3 + 1.5 * iqr
  const inside = sorted.filter((v) => v >= lo && v <= hi)
  return {
    q1,
    median,
    q3,
    low: inside[0],
    high: inside.at(-1)!,
    outliers: sorted.filter((v) => v < lo || v > hi),
    n: sorted.length,
  }
}

export function histogram(values: number[], requested?: number) {
  const min = Math.min(...values),
    max = Math.max(...values)
  if (min === max) return { edges: [min, max], counts: [values.length] }
  const span = max - min
  // Prefer a small, readable Sturges partition by default. Deduplicate edges
  // that cannot be represented, notably a small range at a large offset.
  const bins = requested ?? Math.min(24, Math.max(2, Math.ceil(Math.log2(values.length) + 1)))
  const edges = Array.from(
    new Set(Array.from({ length: bins + 1 }, (_, i) => (i === bins ? max : min + span * (i / bins)))),
  )
  const counts = Array(edges.length - 1).fill(0) as number[]
  for (const value of values) {
    const index = edges.findIndex((edge, i) => i > 0 && value < edge)
    counts[index < 0 ? counts.length - 1 : index - 1]++
  }
  return { edges, counts }
}

export type FlameFrame = { label: string; weight: number; x: number; width: number; depth: number }

export function flameLayout(data: Flame["data"]) {
  type Node = { label: string; weight: number; children: Map<string, Node> }
  const node = (label: string): Node => ({ label, weight: 0, children: new Map() })
  const root = node("")
  const paths = new Map<string, { stack: string[]; weight: number }>()
  for (const [stack, weight] of data) {
    root.weight += weight
    let at = root
    for (const label of stack) {
      let child = at.children.get(label)
      if (!child) {
        child = node(label)
        at.children.set(label, child)
      }
      child.weight += weight
      at = child
    }
    const key = JSON.stringify(stack)
    const previous = paths.get(key)
    paths.set(key, { stack, weight: weight + (previous?.weight ?? 0) })
  }
  const frames: FlameFrame[] = []
  function visit(parent: Node, x: number, depth: number) {
    let next = x
    for (const child of [...parent.children.values()].sort((a, b) =>
      a.label < b.label ? -1 : a.label > b.label ? 1 : 0,
    )) {
      const width = child.weight / root.weight
      frames.push({ label: child.label, weight: child.weight, x: next, width, depth })
      visit(child, next, depth + 1)
      next += width
    }
  }
  visit(root, 0, 0)
  return {
    total: root.weight,
    frames,
    depth: Math.max(...frames.map((f) => f.depth)) + 1,
    paths: [...paths.values()].sort((a, b) => b.weight - a.weight),
  }
}

export function portions(values: number[]) {
  const sum = values.reduce((a, b) => a + b, 0)
  let start = 0
  const last = values.findLastIndex((v) => v > 0)
  return values.map((value, i) => {
    const from = start
    start = i === last ? 1 : Math.min(1, start + value / sum)
    return { from, to: start, fraction: value / sum }
  })
}
