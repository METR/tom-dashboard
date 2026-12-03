#!/usr/bin/env python3
"""Check that the dashboard's data files are well formed.

Run from the repository root:  python3 scripts/check.py
Exits non-zero and lists every problem if anything is wrong.
"""
import datetime
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
COLORS = {"blue", "orange", "aqua", "yellow", "magenta", "green", "violet", "red", "gray", "ink", "faint"}
LINES = {"solid", "dashed", "dotted", "step", "none"}
MARKERS = {"circle", "rect", "triangle", "diamond", "none"}
problems = []


def bad(where, message):
    problems.append(f"{where}: {message}")


def load(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as err:
        bad(path.relative_to(ROOT), f"cannot read ({err})")
        return None


def check_axis(where, axis, log_needs_ticks=True):
    if not isinstance(axis, dict):
        bad(where, "axis must be an object")
        return
    if axis.get("scale") == "log":
        if axis.get("min", 1) <= 0:
            bad(where, "log axis needs min > 0")
        if log_needs_ticks and not axis.get("ticks"):
            bad(where, "log axis needs explicit ticks")


def check_time(where, spec):
    check_axis(f"{where} y", spec.get("y", {}))
    log = spec.get("y", {}).get("scale") == "log"
    for s in spec.get("series", []):
        name = s.get("name", "?")
        if s.get("role") != "trend" and s.get("color") not in COLORS:
            bad(where, f"series '{name}' has unknown color {s.get('color')!r}")
        if s.get("line", "solid") not in LINES:
            bad(where, f"series '{name}' has unknown line {s.get('line')!r}")
        if s.get("marker", "circle") not in MARKERS:
            bad(where, f"series '{name}' has unknown marker {s.get('marker')!r}")
        points = s.get("points", [])
        if not points:
            bad(where, f"series '{name}' has no points")
        last = None
        for p in points:
            try:
                day = datetime.date.fromisoformat(p["t"])
            except (KeyError, ValueError):
                bad(where, f"series '{name}' has a bad date {p.get('t')!r}")
                continue
            if last and day < last:
                bad(where, f"series '{name}' is not in date order at {p['t']}")
            last = day
            if not isinstance(p.get("y"), (int, float)):
                bad(where, f"series '{name}' has a non-numeric value at {p['t']}")
            elif log and p["y"] <= 0:
                bad(where, f"series '{name}' has a non-positive value on a log axis at {p['t']}")
            if p.get("est") and not p.get("note") and s.get("role") != "trend":
                bad(where, f"series '{name}' marks {p['t']} as an estimate without a note")
        if s.get("group") and s["group"] not in {t.get("id") for t in spec.get("toggles", [])}:
            bad(where, f"series '{name}' is in group {s['group']!r}, which no toggle shows")
        for label in s.get("labels", []):
            if not 0 <= label.get("i", -1) < len(points):
                bad(where, f"series '{name}' has a label pointing at a missing point")


def check_bars(where, spec):
    cats = spec.get("categories", [])
    for s in spec.get("series", []):
        if s.get("color") not in COLORS:
            bad(where, f"series '{s.get('name')}' has unknown color {s.get('color')!r}")
        if len(s.get("values", [])) != len(cats):
            bad(where, f"series '{s.get('name')}' has {len(s.get('values', []))} values for {len(cats)} categories")


def check_hbars(where, spec):
    check_axis(f"{where} x", spec.get("x", {}), log_needs_ticks=False)
    for b in spec.get("bars", []):
        if b.get("color") not in COLORS:
            bad(where, f"bar '{b.get('name')}' has unknown color {b.get('color')!r}")
        if not isinstance(b.get("value"), (int, float)):
            bad(where, f"bar '{b.get('name')}' has a non-numeric value")


def main():
    config = load(ROOT / "data" / "dashboard.json")
    if config is None:
        return
    seen_tabs = set()
    used = set()
    for tab in config.get("tabs", []):
        if tab.get("id") in seen_tabs:
            bad("dashboard.json", f"duplicate tab id {tab.get('id')!r}")
        seen_tabs.add(tab.get("id"))
        on_tab = set()
        for entry in tab.get("panels", []):
            chart_id = entry if isinstance(entry, str) else entry.get("chart")
            used.add(chart_id)
            on_tab.add(chart_id)
        for row in tab.get("ledger", []):
            if row.get("chart") and row["chart"] not in on_tab:
                bad("dashboard.json", f"ledger row '{row.get('measure')}' links to a chart that is not on tab '{tab.get('id')}'")

    for chart_id in sorted(used):
        path = ROOT / "data" / "charts" / f"{chart_id}.json"
        where = f"charts/{chart_id}.json"
        if not path.exists():
            bad(where, "listed in dashboard.json but the file is missing")
            continue
        spec = load(path)
        if spec is None:
            continue
        for key in ("title", "kind", "alt", "notes", "sources"):
            if not spec.get(key):
                bad(where, f"missing '{key}'")
        for src in spec.get("sources", []):
            if not src.get("label"):
                bad(where, "a source has no label")
            if src.get("url") and not src["url"].startswith("https://"):
                bad(where, f"source url is not https: {src['url']}")
        for q in spec.get("quotes", []):
            if not q.get("text") or not q.get("source"):
                bad(where, "a quote needs text and source")
            if q.get("url") and not q["url"].startswith("https://"):
                bad(where, f"quote url is not https: {q['url']}")
        kind = spec.get("kind")
        if kind == "time":
            check_time(where, spec)
        elif kind == "bars":
            check_bars(where, spec)
        elif kind == "hbars":
            check_hbars(where, spec)
        else:
            bad(where, f"unknown kind {kind!r}")

    on_disk = {p.stem for p in (ROOT / "data" / "charts").glob("*.json")}
    for orphan in sorted(on_disk - used):
        bad(f"charts/{orphan}.json", "not listed on any tab")


if __name__ == "__main__":
    main()
    if problems:
        print("\n".join(problems))
        sys.exit(1)
    print("All data files look well formed.")
