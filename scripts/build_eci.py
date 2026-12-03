#!/usr/bin/env python3
"""Rebuild data/charts/eci.json from Epoch's ECI score file.

Usage (from the repository root):
    curl -sL -o /tmp/eci_scores.csv https://epoch.ai/data/eci_scores.csv
    python3 scripts/build_eci.py /tmp/eci_scores.csv "3 December 2026"

The second argument is the download date, written into the chart's notes.
Every model becomes a dot coloured by lab; models that set a new record at
release are joined by a step line, and the trend is an ordinary least-squares
fit through those record-setting models from September 2024 onward.
Titles, quotes and sources already in eci.json are kept.
"""
import csv
import datetime
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "charts" / "eci.json"
TREND_FROM = "2024-09-12"  # o1-mini, the first reasoning model
ANCHORS = {"Claude 3.5 Sonnet": "3.5 Sonnet = 130", "GPT-5": "GPT-5 = 150"}  # fixed by Epoch
LABELLED = {"GPT-4 (Mar 2023)": ("GPT-4", "left", -4, -11), "o1": ("o1", None, None, None)}

# One colour per lab, shared by every chart on the Capabilities tab.
LABS = [
    ("OpenAI", "blue", ["OpenAI"]),
    ("Anthropic", "orange", ["Anthropic"]),
    ("Google", "aqua", ["Google DeepMind", "Google"]),
    ("xAI", "magenta", ["xAI"]),
    ("Meta", "violet", ["Meta AI"]),
    ("Chinese labs", "yellow", ["Alibaba", "DeepSeek", "Moonshot", "Z.ai (Zhipu AI)", "MiniMax",
                                "ByteDance", "Baichuan", "01.AI"]),
]


def lab_of(org):
    first = org.split(",")[0].strip()
    for name, _, orgs in LABS:
        if first in orgs:
            return name
    return "Other"


def year(iso):
    d = datetime.date.fromisoformat(iso)
    start = datetime.date(d.year, 1, 1)
    return d.year + (d - start).days / (datetime.date(d.year + 1, 1, 1) - start).days


def main(path, downloaded):
    rows = [r for r in csv.DictReader(open(path, encoding="utf-8")) if r["date"] and r["eci"]]
    rows.sort(key=lambda r: (r["date"], -float(r["eci"])))
    best, frontier = -1.0, []
    for r in rows:
        r["eci"] = round(float(r["eci"]), 2)
        r["lab"] = lab_of(r["Organization"])
        if r["eci"] > best:
            best = r["eci"]
            frontier.append(r)

    fit = [r for r in frontier if r["date"] >= TREND_FROM]
    xs = [year(r["date"]) for r in fit]
    ys = [r["eci"] for r in fit]
    mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
    slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
    at = lambda x: round(my + slope * (x - mx), 2)
    rate = f"+{slope:.1f} pts/yr"

    labels = []
    for i, r in enumerate(frontier):
        name = r["Display name"] or r["Model"]
        if name in LABELLED:
            text, align, dx, dy = LABELLED[name]
            lab = {"i": i, "text": text}
            if align:
                lab.update({"align": align, "dx": dx, "dy": dy})
            labels.append(lab)
    last = frontier[-1]
    labels.append({"i": len(frontier) - 1, "text": (last["Display name"] or last["Model"]).replace("Claude ", "")})

    series = [
        {"name": f"Trend: {rate.replace('pts', 'points')} since Sep 2024", "role": "trend",
         "points": [{"t": fit[0]["date"], "y": at(xs[0])}, {"t": fit[-1]["date"], "y": at(xs[-1])}]},
        {"name": "Record high", "legendText": "Record high at release", "role": "primary", "color": "ink",
         "line": "step", "marker": "none", "width": 1.5, "tooltip": False, "labels": labels,
         "points": [{"t": r["date"], "y": r["eci"], "label": r["Display name"] or r["Model"]} for r in frontier]},
    ]
    for name, color, _ in LABS + [("Other", "gray", [])]:
        pts = [{"t": r["date"], "y": r["eci"], "label": r["Display name"] or r["Model"]} for r in rows if r["lab"] == name]
        if pts:
            series.append({"name": name, "color": color, "line": "none", "marker": "circle", "size": 2.6, "points": pts})

    # Epoch fixes the scale with two anchor models; highlight them.
    anchors = [r for r in rows if (r["Display name"] or r["Model"]) in ANCHORS]
    series.append({"name": "Scale anchors", "legendText": "Scale anchors: Claude 3.5 Sonnet = 130, GPT-5 = 150",
                   "color": "ink", "line": "none", "marker": "diamond", "size": 5, "outline": True,
                   "labels": [{"i": i, "text": ANCHORS[r["Display name"] or r["Model"]], "align": "left", "dx": 7, "dy": 11}
                              for i, r in enumerate(anchors)],
                   "points": [{"t": r["date"], "y": r["eci"], "label": (r["Display name"] or r["Model"]) + " (anchor)"} for r in anchors]})

    spec = json.loads(OUT.read_text(encoding="utf-8"))
    spec["rate"] = rate
    spec["series"] = series
    spec["alt"] = (f"Epoch Capabilities Index for {len(rows)} models from {rows[0]['date'][:4]} to {rows[-1]['date'][:4]}, "
                   f"coloured by lab. The record high rose from {frontier[0]['eci']:.1f} to {last['eci']:.1f} "
                   f"({last['Display name']}), about {slope:.1f} points a year since September 2024.")
    spec["notes"][0] = (f"Growth rate in the title: {rate.replace('pts', 'points')}, an ordinary least-squares fit through "
                        f"the {len(fit)} record-setting models from September 2024 to {fit[-1]['date'][:7]}. "
                        "Epoch's own published slopes are lower: 14 points a year for the reasoning frontier "
                        "(September 2026) and about 15 after an April 2024 breakpoint (December 2025).")
    spec["notes"][1] = (f"Scores are from Epoch's score file as downloaded on {downloaded}. Epoch refits the index as "
                        "models are added, so values shift slightly between downloads.")
    OUT.write_text(json.dumps(spec, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{len(rows)} models, {len(frontier)} record-setting, trend {rate}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
