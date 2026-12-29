"""The ledger: one JSON line per row session, fix rounds included, and what is read from it.

Standard library only, so the tests run anywhere. swarm.py writes a line after each session to
the state folder's `ledger.jsonl` and to the home ledger, and prints `estimate` and `record`
from them.
"""

import json
import math
import os


def home_ledger():
    """The ledger every swarm on this machine appends to. SWARM_LEDGER names another file."""
    return os.environ.get("SWARM_LEDGER") or os.path.join(os.path.expanduser("~"), ".claude", "swarm", "ledger.jsonl")


def append(path, line):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(line) + "\n")


def read(path):
    if not os.path.isfile(path):
        return []
    with open(path, encoding="utf-8") as fh:
        return [json.loads(text) for text in fh if text.strip()]


def sessions(lines):
    """The lines that are sessions: not the records of a check that passed elsewhere (`checked`)."""
    return [line for line in lines if "checked" not in line]


def rows(lines):
    """One entry per row, in the order rows first appear, with its sessions' seconds, cost and denials summed."""
    out = {}
    for line in sessions(lines):
        row = out.setdefault((line.get("repo"), line.get("swarm"), line.get("row")), {
            "repo": line.get("repo"), "swarm": line.get("swarm"), "row": line.get("row"),
            "role": line.get("role"), "est_hours": None, "seconds": 0, "cost_usd": None, "denials": 0,
            "sessions": 0,
        })
        row["sessions"] += 1
        row["seconds"] += line.get("seconds") or 0
        row["denials"] += line.get("denials") or 0
        if line.get("cost_usd") is not None:
            row["cost_usd"] = (row["cost_usd"] or 0) + line["cost_usd"]
        if line.get("est_hours") is not None:
            row["est_hours"] = line["est_hours"]
    return list(out.values())


def nearest_rank(values, percent):
    """The nearest-rank percentile: the smallest value with at least `percent` of the values at or below it."""
    ordered = sorted(values)
    return ordered[max(1, math.ceil(percent / 100 * len(ordered))) - 1]


def hours(row):
    return row["seconds"] / 3600


def estimate_text(lines, repo=None):
    """Per role: rows on record, and the median and 80th percentile of a row's hours and cost.
    Then the ratio of rows run to rows planned, which are the rows that carry an estimate."""
    found = [r for r in rows(lines) if repo is None or r["repo"] == repo]
    where = f" in {repo}" if repo else ""
    if not found:
        return f"No rows on record{where}.\n"
    out = [f"Rows on record{where}. A row's hours and cost are its sessions summed, fix rounds included; "
           "percentiles are nearest-rank.", "",
           "| Role | Rows | Hours, median | Hours, 80th | Cost, median | Cost, 80th |",
           "|---|---|---|---|---|---|"]
    for role in sorted({r["role"] for r in found}):
        mine = [r for r in found if r["role"] == role]
        taken = [hours(r) for r in mine]
        costs = [r["cost_usd"] for r in mine if r["cost_usd"] is not None]
        cost = [f"${nearest_rank(costs, p):.2f}" if costs else "-" for p in (50, 80)]
        out.append(f"| {role} | {len(mine)} | {nearest_rank(taken, 50):.2f} | {nearest_rank(taken, 80):.2f} "
                   f"| {cost[0]} | {cost[1]} |")
    planned = sum(1 for r in found if r["est_hours"] is not None)
    out.append("")
    out.append(f"Rows run: {len(found)}. Planned rows: {planned}. "
               + (f"Rows run per planned row: {len(found) / planned:.1f}." if planned
                  else "No row carries an estimate, so there is no ratio."))
    return "\n".join(out) + "\n"


def record_text(lines, state, kind):
    """The plan's Record table for the rows in a state folder's ledger, the ratio of estimated
    to taken, and the dollars spent on building, reviews and gates, where `kind(role)` says which a
    role's sessions count as. The columns only a person fills are left empty; fix rounds come from
    STATE.json."""
    found = rows(lines)
    out = ["| Row | Structure | Role | Hours estimated | Hours taken | Fix rounds | What failed | Failure group |",
           "|---|---|---|---|---|---|---|---|"]
    for r in found:
        est = "" if r["est_hours"] is None else f"{r['est_hours']:g}"
        rounds = state.get(r["row"], {}).get("fix_rounds", 0)
        out.append(f"| {r['row']} | | {r['role']} | {est} | {hours(r):.2f} | {rounds} | | |")
    planned = [r for r in found if r["est_hours"] is not None]
    estimated = sum(r["est_hours"] for r in planned)
    taken = sum(hours(r) for r in planned)
    out.append("")
    if planned and taken:
        out.append(f"Estimated against taken: {estimated:.2f} hours estimated and {taken:.2f} taken "
                   f"by the {len(planned)} rows with an estimate, a ratio of {estimated / taken:.1f}.")
    else:
        out.append("No row with an estimate has taken any time, so there is no ratio.")
    spent = {"building": 0.0, "reviews": 0.0, "gates": 0.0}
    for line in lines:
        if kind(line.get("role") or "") in spent:
            spent[kind(line["role"])] += line.get("cost_usd") or 0
    unknown = [r["row"] for r in found if r["cost_usd"] is None]
    if unknown:
        out += ["", f"Not in the dollars below, since their cost was not recorded: {', '.join(unknown)}"]
    out.append("")
    out += [f"{name.capitalize()}: ${dollars:.2f}" for name, dollars in spent.items()]
    return "\n".join(out) + "\n"
