#!/usr/bin/env python3
"""Rebuild the math-benchmark charts from Epoch's benchmark data.

Usage (from the repository root):
    curl -sL -o /tmp/benchmark_data.zip https://epoch.ai/data/benchmark_data.zip
    unzip -o -q /tmp/benchmark_data.zip -d /tmp/benchmark_data
    python3 scripts/build_math.py /tmp/benchmark_data "3 December 2026"

Each benchmark becomes one chart: every evaluated model is a dot coloured by
lab (the best run per model), and models that set a new record at release are
joined by a step line with 95% confidence intervals. Each chart has a shared
"log-odds" option that redraws the same scores on a logit axis.
"""
import csv
import datetime
import json
import math
import pathlib
import statistics
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "charts"
HUB = "https://epoch.ai/benchmarks"
ZIP = "https://epoch.ai/data/benchmark_data.zip"

# One colour per lab, shared with the other Capabilities charts.
LABS = [
    ("OpenAI", "blue", ["OpenAI"]),
    ("Anthropic", "orange", ["Anthropic"]),
    ("Google", "aqua", ["Google DeepMind", "Google"]),
    ("xAI", "magenta", ["xAI"]),
    ("Meta", "violet", ["Meta AI"]),
    ("Chinese labs", "yellow", ["Alibaba", "DeepSeek", "Moonshot", "Z.ai (Zhipu AI)", "MiniMax",
                                "ByteDance", "Baichuan", "01.AI", "Xiaomi Corp"]),
]

# id, file, score column, stderr column, title, in ECI, x start, what it is, page
BENCHMARKS = [
    ("math-fm-v2", "frontiermath_tiers_1_3_v2.csv", "mean_score", "stderr",
     "FrontierMath Tiers 1–3 (v2)", True, 2024,
     "Original, unpublished problems from undergraduate to early-research level, written by mathematicians for Epoch. This is the second problem set, released June 2026.",
     "https://epoch.ai/frontiermath"),
    ("math-fm4-v2", "frontiermath_tier_4_v2.csv", "mean_score", "stderr",
     "FrontierMath Tier 4 (v2)", True, 2024,
     "The hardest FrontierMath tier: research-level problems. This is the second problem set, released June 2026. It has only about 40 problems, so intervals are wide.",
     "https://epoch.ai/frontiermath"),
    ("math-otis", "otis_mock_aime_2024_2025.csv", "mean_score", "stderr",
     "OTIS Mock AIME 2024–2025", True, 2023,
     "Forty-five competition problems at the level of the American Invitational Mathematics Examination, with numerical answers.",
     "https://epoch.ai/benchmarks/otis-mock-aime-2024-2025"),
    ("math-l5", "math_level_5.csv", "mean_score", "stderr",
     "MATH level 5", True, 2023,
     "The hardest level of the MATH dataset of high-school competition problems (2021). Epoch stopped adding models once scores neared 100%.",
     "https://epoch.ai/benchmarks/math-level-5"),
    ("math-fm-v1", "frontiermath.csv", "mean_score", "stderr",
     "FrontierMath Tiers 1–3 (original set)", True, 2024,
     "The first FrontierMath problem set (February 2025), now superseded by v2. Epoch puts the highest reachable score at 57%.",
     "https://epoch.ai/frontiermath"),
    ("math-fm4-v1", "frontiermath_tier_4.csv", "mean_score", "stderr",
     "FrontierMath Tier 4 (original set)", True, 2024,
     "The first Tier 4 problem set (July 2025), now superseded by v2. About 48 problems; Epoch puts the highest reachable score at 60%.",
     "https://epoch.ai/frontiermath"),
    ("math-proofbench", "proofbench_external.csv", "Accuracy", "Accuracy Standard Error",
     "ProofBench (Vals AI)", True, 2025,
     "About 100 proof-writing problems graded for correctness, run by Vals AI and collected by Epoch.",
     "https://www.vals.ai/benchmarks/proof_bench"),
    ("math-erdos", "frontiermath_erdos.csv", "mean_score", "stderr",
     "FrontierMath Erdős", False, 2025,
     "Open problems posed by Paul Erdős, released September 2026. Not part of the Epoch Capabilities Index.",
     "https://epoch.ai/frontiermath"),
    ("math-gsm8k", "gsm8k_external.csv", "EM", None,
     "GSM8K", True, 2020,
     "Grade-school word problems (2021). Scores are as reported by developers and leaderboards, collected by Epoch, with no standard errors.",
     "https://epoch.ai/benchmarks"),
]

LOGIT = {"id": "logit", "shared": True, "label": "Show log-odds scale",
         "y": {"scale": "logit", "min": 0.5, "max": 99.5, "ticks": [1, 5, 20, 50, 80, 95, 99], "step": None}}


def lab_of(org):
    first = org.split(",")[0].strip()
    for name, _, orgs in LABS:
        if first in orgs:
            return name
    return "Other"


def wilson(p, n):
    """95% Wilson interval for a proportion p from n effective trials, in per cent."""
    z = 1.96
    centre = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return round(100 * max(0.0, centre - half), 1), round(100 * min(1.0, centre + half), 1)


def build(spec, folder, names, downloaded, meta_by_file):
    cid, fname, col, secol, title, in_eci, x0, about, page = spec
    info = meta_by_file.get(fname, {})
    ceiling = float(info.get("score_ceiling") or 1)
    retired = None
    if info.get("superseded_by"):
        retired = meta_by_file["__by_name__"][info["superseded_by"]]["release_date"]
    rows = []
    for r in csv.DictReader(open(folder / fname, encoding="utf-8")):
        if not r.get("Release date") or not r.get(col):
            continue
        p = float(r[col])
        try:
            se = float(r[secol]) if secol and r.get(secol) else None
        except ValueError:
            se = None
        meta = names.get(r["Model version"], {})
        name = meta.get("display_name") or r.get("Name") or meta.get("model_group") or r["Model version"]
        group = meta.get("model_group") or name
        rows.append({"t": r["Release date"], "p": p, "se": se, "name": name, "group": group,
                     "lab": lab_of(r["Organization"])})
    # Effective number of questions, from rows where it can be computed.
    ns = [x["p"] * (1 - x["p"]) / x["se"] ** 2 for x in rows if x["se"] and 0 < x["p"] < 1]
    n_typical = statistics.median(ns) if ns else None
    # Best run per model (several reasoning settings are often evaluated).
    best = {}
    for x in rows:
        k = (x["group"], x["t"])
        if k not in best or x["p"] > best[k]["p"]:
            best[k] = x
    rows = sorted(best.values(), key=lambda x: (x["t"], -x["p"]))
    for x in rows:
        x["y"] = round(100 * x["p"], 1)
        n = None
        if x["se"] and 0 < x["p"] < 1:
            n = x["p"] * (1 - x["p"]) / x["se"] ** 2
        elif secol and n_typical:
            n = n_typical
        x["ci"] = wilson(x["p"], n) if n else None

    def point(x):
        d = {"t": x["t"], "y": x["y"], "label": x["name"]}
        if x["ci"]:
            d["lo"], d["hi"] = x["ci"]
        return d

    record, frontier = -1.0, []
    for x in rows:
        if x["p"] > record:
            record = x["p"]
            frontier.append(x)
    series = []
    fpoints = [point(x) for x in frontier]
    last = rows[-1]["t"]
    if fpoints and fpoints[-1]["t"] < last:
        fpoints.append({"t": last, "y": fpoints[-1]["y"]})
    series.append({"name": "Record at release, with 95% interval" if secol else "Record at release",
                   "role": "primary", "color": "ink", "line": "step", "marker": "none", "width": 1.5,
                   "tooltip": False, "points": fpoints})
    for lab, colour, _ in LABS + [("Other", "gray", [])]:
        pts = [point(x) for x in rows if x["lab"] == lab]
        if pts:
            series.append({"name": lab, "color": colour, "line": "none", "size": 2.6, "bars": False, "points": pts})

    top = frontier[-1]
    cutoff = (datetime.date.fromisoformat(last) - datetime.timedelta(days=365)).isoformat()
    before = [x for x in frontier if x["t"] <= cutoff]
    rate = "record %s%%" % format(top["y"], "g")
    if before:
        rate += ", %+.0f pts in year to %s" % (top["y"] - before[-1]["y"], datetime.date.fromisoformat(last).strftime("%b %Y"))
    x1 = int(last[:4]) + 1
    extra = {}
    if ceiling < 1:
        extra["refLines"] = [{"y": round(100 * ceiling, 1), "label": "Highest reachable score, per Epoch: %g%%" % (100 * ceiling)}]
    if retired:
        when = datetime.date.fromisoformat(retired).strftime("%B %Y")
        extra["bands"] = [{"from": retired, "to": "%d-01-01" % x1, "label": "Retired", "color": "gray"}]
        rate = "retired %s at %s%% of a possible %g%%" % (when, format(top["y"], "g"), 100 * ceiling)
    notes = [
        about,
        "Each dot is one model at its release date, using its best-scoring run where Epoch evaluated several reasoning settings. The step line joins the models that set a new record when released. %d models are shown." % len(rows),
    ]
    if secol:
        notes.append("Intervals are 95%% Wilson intervals built from Epoch's published standard error, by converting it to an effective number of questions (typically about %d here). Where the standard error is zero because the score is 0%% or 100%%, the benchmark's typical number is used. Whiskers are drawn on record-setting models only; every dot's interval is in its tooltip." % round(n_typical))
    else:
        notes.append("Epoch's file has no standard errors for this benchmark, so no intervals are shown.")
    notes.append("The log-odds option plots ln(p / (1 − p)) with the axis still labelled in per cent. It stretches the regions near 0% and 100%, where equal steps in percentage points are harder to gain. Scores are clamped to 0.5%–99.5% so that 0% and 100% can be drawn.")
    if ceiling < 1:
        notes.insert(1, "Epoch's data file lists %g%% as the highest score reachable on this set (the dashed line), so the top of the axis cannot be reached. The file gives the number without an explanation." % (100 * ceiling))
    if retired:
        notes.insert(1, "Epoch replaced this problem set on %s and has not scored later models on it, so the chart stops there. The shaded region marks the period after retirement. See the v2 chart for current models." % datetime.date.fromisoformat(retired).strftime("%-d %B %Y"))
    notes.append("Scores are from Epoch's benchmark data as downloaded on %s." % downloaded)
    chart = {
        "title": title,
        "rate": rate,
        "subtitle": about,
        "kind": "time",
        "alt": "%s scores by model release date, coloured by lab. The record rises to %s%% (%s, %s)." % (title, format(top["y"], "g"), top["name"], top["t"]),
        "x": {"min": x0, "max": x1},
        "y": {"min": 0, "max": 100, "step": 25, "suffix": "%", "decimals": 1},
        "toggles": [LOGIT],
        "legendNote": ("Part of the Epoch Capabilities Index" if in_eci else "Not part of the Epoch Capabilities Index"),
        "series": series,
        "notes": notes,
        **extra,
        "sources": [{"label": "Epoch AI, Benchmarking Hub data (%s in the zip file)" % fname, "url": ZIP},
                    {"label": "Epoch AI, Capabilities & benchmarking", "url": HUB},
                    {"label": "Benchmark page", "url": page}],
    }
    (OUT / (cid + ".json")).write_text(json.dumps(chart, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(cid, len(rows), "models; record", top["y"], top["name"], top["t"], "| n ~", n_typical and round(n_typical), "|", rate)


def main(folder, downloaded):
    folder = pathlib.Path(folder)
    names = {r["model_version"]: r for r in csv.DictReader(open(folder / "model_metadata.csv", encoding="utf-8"))}
    rows = list(csv.DictReader(open(folder / "benchmark_metadata.csv", encoding="utf-8")))
    meta_by_file = {r["source_file"]: r for r in rows if r["source_file"]}
    meta_by_file["__by_name__"] = {r["benchmark"]: r for r in rows}
    for spec in BENCHMARKS:
        build(spec, folder, names, downloaded, meta_by_file)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else datetime.date.today().strftime("%-d %B %Y"))
