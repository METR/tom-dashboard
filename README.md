# tom-dashboard

Charts tracking AI capabilities, revenue, usage and R&D spending, published with GitHub Pages.

The site is static: `index.html` loads `data/dashboard.json`, then one JSON file per chart from `data/charts/`, and draws everything with a vendored copy of Chart.js. There is no build step.

## Run it locally

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

Opening `index.html` straight from disk will not work, because browsers block `fetch` on `file://` pages.

## Layout

| Path | What it holds |
|---|---|
| `index.html`, `assets/style.css`, `assets/app.js` | Page shell, styles, renderer |
| `assets/vendor/chart.umd.js` | Chart.js 4.4.9 (MIT) |
| `data/dashboard.json` | Title, tabs, and which charts go on which tab |
| `data/charts/<id>.json` | One chart: its series, axes, caveats and sources |
| `scripts/check.py` | Checks that every chart file is well formed |
| `scripts/build_eci.py` | Rebuilds the ECI chart from Epoch's score file (see the script for usage) |
| `scripts/build_math.py` | Rebuilds the math-benchmark charts from Epoch's benchmark data zip (see the script for usage) |

## Add a chart

1. Write `data/charts/<id>.json` (formats below).
2. Add `"<id>"` to a tab's `panels` list in `data/dashboard.json`. To override the height or axes on one tab, use an object: `{ "chart": "<id>", "height": 300, "x": { "min": 2023, "max": 2027 } }`. Add `"omit": ["series name"]` to leave series out on that tab.
3. Run `python3 scripts/check.py`.

The Sources tab is generated from each chart's `quotes`, `sources` and `notes`, so it needs no separate edit.

## Add a tab

Add an entry to `tabs` in `data/dashboard.json`:

```json
{ "id": "compute", "title": "Compute", "columns": 2, "panels": ["chart-a", "chart-b"] }
```

Optional keys: `"linkCharts": true` (each chart title links to the first other tab showing that chart; links look like `#capabilities/eci`), `"hideLabels": true` (drop point labels drawn on the charts, as on Overview) and `"height"` (chart height; the default is 170), and `"kind": "sources"`.

## Chart file formats

Every chart has `title`, `subtitle`, `kind`, `alt` (a one-sentence description for screen readers), `notes` (caveats), `sources` (`label`, optional `url`) and, where possible, `quotes`: key points backed by verbatim passages, as `{ "point": "the claim, in our words", "text": "the exact passage", "source": "label", "url": "...", "where": "optional section" }`. Copy quote text exactly; never paraphrase inside one. Consecutive entries with the same `point` are shown under one bullet.

Optional `rate` (for example `"+16.5 pts/yr"`) is shown in brackets after the title; the first note should say how it was calculated and over what window.

Only the title, legend and chart are visible by default. The collapsed "Data and sources" section below the chart shows, in order: source links, the subtitle, key points with quotes, a table of only the points marked `est` or carrying a `note`, and caveats. Every data point should trace to a public source linked there; prefer the primary source and label secondary ones "(secondary)". Keep titles plainly descriptive (what is measured, for whom), not interpretive.

### `"kind": "time"`

```json
{
  "kind": "time",
  "x": { "min": 2022.5, "max": 2027.1 },
  "y": { "scale": "log", "min": 1, "max": 400, "ticks": [1, 10, 100], "prefix": "$", "suffix": "B" },
  "series": [
    {
      "name": "OpenAI + Anthropic",
      "role": "primary",
      "color": "blue",
      "line": "solid",
      "marker": "circle",
      "points": [ { "t": "2024-01-01", "y": 2.1, "label": "optional", "period": "optional", "est": false, "hollow": false, "note": "optional" } ],
      "labels": [ { "i": 0, "text": "Label drawn on the chart", "align": "left", "dx": 7, "dy": 0 } ]
    }
  ]
}
```

- `t` is an ISO date. For a period total, use the mid-point and set `period` (for example `"2024 total"`), which replaces the date in tooltips and the data table.
- `y.scale` is `"log"` or omitted for linear. Linear axes take `step`; log axes take `ticks`. `decimals` fixes the number format.
- `role`: `"primary"` (drawn on top), `"trend"` (thin gray line, dashed or `"line": "dotted"`, no tooltip), or omitted for a context series.
- `line`: `solid`, `dashed`, `dotted`, `step` or `none`. `marker`: `circle`, `rect`, `triangle`, `diamond` or `none`.
- `est: true` marks an estimate or derived value; `hollow: true` draws an open marker (projections, unreleased models). Set `hollowMeans` on the chart to explain it in the legend.
- `legend: false` hides a series from the legend; `legendText` overrides its name there; `legendNote` adds a plain sentence.
- `size` sets the marker radius; `outline: true` gives markers a dark edge (useful for pale colours).
- Optional series: give a series `"group": "<id>"` and add a matching entry to the chart's `toggles`, for example `{ "id": "literature", "label": "Show estimates from other studies", "x": { "min": 2022 }, "y": { "min": 0.7 }, "hideLabels": true }`. The series are hidden until the reader ticks the box; the toggle can widen the axes and hide direct labels while it is on. A tab can switch a toggle on by default with `{ "chart": "<id>", "show": ["literature"] }`.

### `"kind": "bars"`

```json
{ "kind": "bars", "stacked": true, "categories": ["2024", "H1 25"], "y": { "prefix": "$", "suffix": "B" },
  "series": [ { "name": "Compute", "color": "orange", "values": [1.77, 2.63] } ] }
```

### `"kind": "hbars"`

```json
{ "kind": "hbars", "x": { "min": 0, "max": 8, "step": 2, "suffix": "x", "decimals": 1 },
  "bars": [ { "name": "R&D spend", "value": 6.19, "color": "blue", "note": "optional" } ] }
```

### Colours

`blue`, `orange`, `aqua`, `yellow`, `magenta`, `green`, `violet`, `red` for series, in that order of preference; `gray`, `ink` and `faint` for context. Each has a light and a dark value in `assets/app.js`. Keep one colour per entity across charts, and distinguish gray context series by line style and marker.

## Data conventions

- Never plot two measures against two y-axes; give each measure its own panel on the shared time axis.
- Anything interpolated, back-calculated or read off someone else's chart gets `est: true` and a `note` saying how it was derived.
- Each chart's `notes` should state the weak points of the series, not only its source.

## Lab colours

On the Capabilities tab every chart uses the same colour per developer: OpenAI blue, Anthropic orange, Google aqua, xAI magenta, Meta violet, Chinese labs yellow, others gray. Keep to these when adding capability charts.

## Imas & Garicano tab

A tab may carry a `"summary"` box (`title`, `key` of `{color, text}`, `quotes`, `sources`) shown above its charts. Time charts may shade date ranges with `"bands": [{"from", "to", "label"}]`, and `"kind": "xy"` plots points with a numeric `x` instead of a date. On this tab violet marks figures the authors report or construct and blue marks data they do not report. Where a series is our rebuild of their method, the chart's caveats say so.

## Sub-tabs, intervals and log-odds

A tab with `"parent": "<tab id>"` is shown as a second-level button under that tab instead of in the top bar; the parent's button uses its `"subtitle"`. Points may carry `"lo"` and `"hi"` for a 95% interval: whiskers are drawn unless the series sets `"bars": false`, and the interval always appears in the tooltip. A toggle whose `y` sets `"scale": "logit"` (with `min`, `max` and `ticks` in per cent) redraws a percentage chart on a log-odds axis. A toggle with `"shared": true` switches every chart on the tab that has the same toggle. A `y` axis may set `"title"` and `"hideTicks": true`.
