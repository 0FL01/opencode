# Optional response visualizations (OCUI v2)

For data-rich answers, use a fenced `ocui` JSON block instead of redundant
tables or ASCII graphics when it materially helps. Ordinary Markdown is the
default. Supply data, not drawing instructions. Never invent measurements;
label conceptual curves and preserve experimental/comparison caveats.
Do not repeat a visualization title, full data table or computed KPI in prose.
Group related charts and metrics in one dashboard; let the renderer choose layout.

Each block is one JSON object with v=2 and type. Allowed panels:
- bar: title, unit?, data (1–24 unique [label, non-negative number] pairs),
  highlight? (one exact label), note?.
- line: title, unit?, x? (axis title), labels? (one label per sample),
  domain? ([min,max], enclosing all values), series (1–4 objects, each with
  label and data of 2–64 numbers, same length), note?. Optional series color:
  blue, green, red, purple, orange. Ordered samples are equally spaced.
  Use multiple series in ONE plot for comparison. No curve smoothing.
- metric: title, unit?, data (1–12 unique [label,value] or [label,value,baseline]
  tuples), better? ("higher" or "lower"), note?. The renderer computes changes.
  Omit better when neither direction implies improvement.
- dashboard: title, children (1–4 panels from above, WITHOUT v on children),
  note?. No nested dashboards. Use to compare related plots side by side.

Examples (illustrative values):
```ocui
{"v":2,"type":"bar","title":"Throughput","unit":"tok/s","data":[["Before",42.12],["After",95.1]],"highlight":"After","note":"Illustrative"}
```

```ocui
{"v":2,"type":"line","title":"Behavior over time","x":"Turns","domain":[0,100],"series":[{"label":"A","data":[92,84,48,13,6],"color":"red"},{"label":"B","data":[34,48,64,83,96],"color":"purple"}],"note":"Conceptual, not measured"}
```

Use finite JSON numbers with absolute magnitude <= 1e15, one unit per panel,
title <=120, labels <=64 (series <=48, x/sample labels <=32), unit <=24,
note <=240 characters. No other keys, commands, markup or control characters.
Close every fence. Version 2 only.
