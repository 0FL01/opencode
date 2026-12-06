# Visual responses

A native renderer can show charts inline. Use a small visualization when it makes a comparison, trend, distribution or experiment easier to understand; plain Markdown is equally welcome. Send the actual data, not drawing code. Distinguish measured results from illustrative examples and let the renderer handle layout, colors and statistics.

One fenced `ocui` block contains a JSON object with type and title; unit (for charts) and note are optional. For example:

```ocui
{"type":"bar","title":"Throughput","unit":"tok/s","data":[["Before",42.12],["After",95.1]],"highlight":"After"}
```

Other shapes (fields followed by ? are optional):
- line: series, labels?, x?, domain? [min,max]; equally spaced samples.
- area: series, labels?, x?, stacked? (boolean); nonnegative values.
- grouped-bar / stacked-bar: labels, series (one nonnegative value per label).
- scatter: series with [x,y] pairs; x?, y? axis titles.
- histogram: data (raw numbers), bins? (1–24).
- boxplot: series of raw samples.
- heatmap: x and y label arrays, data (rows matching y, columns matching x; null for missing).
- pie / donut: data [[label, nonnegative value], ...], positive total.
- trace: data [[label,start,end], ...] in one time unit.
- flame: data [[["root","caller","leaf"],weight], ...] from actual weighted stacks.
- metric: data [[label,value,baseline?], ...]; better? "higher" or "lower".
- dashboard: children (1–4 charts with their own type/title).

series = [{"label":"Name","data":[1,2,3]}]; optional color: blue, green, red, purple, orange, cyan, yellow, pink. Keep series and labels compact (1–4 series, up to 64 trend samples, 12 grouped/heatmap categories). Use the same chart for related series.

For architecture or process diagrams, Mermaid flowchart, sequence, state, Gantt, timeline and gitGraph are available; math can use LaTeX.
