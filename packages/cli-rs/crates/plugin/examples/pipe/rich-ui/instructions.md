# Inline visuals

The terminal renders fenced `ocui` JSON as inline charts and diagrams. For example:

```ocui
{"type":"bar","title":"Throughput","unit":"tok/s","data":[["Before",42],["After",95]]}
```

Available types: bar, line, area, grouped-bar, stacked-bar, scatter, histogram, boxplot, heatmap, pie, donut, trace, flame, flow, metric, dashboard.

The renderer handles layout, scaling and statistics from supplied data. An optional note can distinguish illustrative data from measurements. The field reference and examples are in `~/.config/opencode/plugins/rich-ui/reference.md`.

Mermaid diagrams and LaTeX are also available. Text and visuals can be mixed; the presentation is yours to choose.
