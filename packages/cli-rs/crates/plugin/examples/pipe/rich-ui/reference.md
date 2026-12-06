# OCUI reference

The terminal renders one JSON object in each closed `ocui` fence. Every object has a `type` and `title`. Each panel may have `unit` and `note`; a dashboard may have `note`. No version field.

## Shapes

Fields marked ? are optional. Examples use illustrative values.

- **bar**: `data: [[label, value], ...]` (1–24 nonnegative values); `highlight?` is an exact data label.
- **line**: `series` (1–4 series, 2–64 numbers each), `labels?`, `x?` axis title, `domain?` [min,max] containing all samples. Equal-length, equally spaced series.
- **area**: same series and labels as line, nonnegative values, `x?`, `stacked?` boolean. No domain field.
- **grouped-bar / stacked-bar**: `labels` (1–12), `series` (1–4), one nonnegative value per label.
- **scatter**: `series` (1–4, 1–128 [x,y] pairs each), `x?` and `y?` axis titles.
- **histogram**: `data` (1–512 raw numbers), `bins?` integer 1–24. Counts are calculated.
- **boxplot**: `series` (1–8, 1–256 raw samples each). R7 quartiles, median and 1.5×IQR whiskers; outliers are marked.
- **heatmap**: `x` and `y` label arrays (1–12 each), `data` matrix with one row per y and one column per x. null represents missing data.
- **pie / donut**: `data: [[label, value], ...]` (1–8 nonnegative values, positive total).
- **trace**: `data: [[label,start,end], ...]` (1–24, end ≥ start, one time unit).
- **flame**: `data: [[[root,caller,leaf],weight], ...]` (1–64 actual weighted stacks, 1–8 frames per stack, positive weights). Shared prefixes aggregate.
- **metric**: `data: [[label,value], [label,value,baseline], ...]` (1–12), `better?` "higher" or "lower". The renderer calculates deltas and percentages.
- **dashboard**: `children` (1–4 panels with their own type/title). No nested dashboards.

A series is `{"label":"A","data":[1,2,3]}`. Optional color: blue, green, red, purple, orange, cyan, yellow, pink.

## Examples

```ocui
{"type":"bar","title":"Throughput","unit":"tok/s","data":[["Before",42.12],["After",95.1]],"highlight":"After","note":"Illustrative"}
```

```ocui
{"type":"line","title":"Latency","unit":"ms","x":"Run","series":[{"label":"A","data":[20,18,14]},{"label":"B","data":[16,13,12]}],"note":"Illustrative"}
```

```ocui
{"type":"metric","title":"Latency change","unit":"ms","data":[["Median",12,20]],"better":"lower","note":"Illustrative"}
```

```ocui
{"type":"dashboard","title":"Benchmarks","children":[{"type":"bar","title":"Speed","unit":"tok/s","data":[["A",42],["B",95]]},{"type":"metric","title":"Change","unit":"tok/s","data":[["B",95,42]],"better":"higher"}],"note":"Illustrative"}
```

Examples of all remaining plot types: `~/.config/opencode/plugins/rich-ui/gallery.json`.

## Renderer limits

Finite JSON numbers with absolute magnitude ≤ 1e15. Titles ≤120 characters; point/stack labels ≤64; series labels ≤48; axis titles/sample labels ≤32; unit ≤24; note ≤240. Nonempty strings and unique labels in labeled collections (stack paths may repeat). No extra keys, control characters or executable markup. Each JSON body ≤24,576 characters. Invalid or unfinished blocks appear as ordinary code.

The native client also renders Mermaid flowchart, sequence, state, Gantt, timeline and gitGraph, and LaTeX math.
