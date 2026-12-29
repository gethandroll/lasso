"""What the runner reads from a plan document, without a model: its acceptance items and its rows.

Standard library only, so the tests run anywhere. swarm.py prints `items` and `lint-plan` from it.
A plan is the markdown `lasso:plan` writes from PLAN-TEMPLATE.md: `##` sections, tables under them.
"""

import re

ROW_HOURS_LIMIT = 0.75  # rule 7: 45 minutes of session time
# Sections that record what happened, where a day is history and not a schedule.
RECORD_SECTIONS = ("Plan review", "Amendments", "Results", "Record")
# The `###` section under Decomposition where the days the work cannot move are written.
FIXED_DATES = "Fixed dates"
TWO_ROWS = "carried by two rows"

PIPE = re.compile(r"(?<!\\)\|")  # a cell separator: a pipe that is not escaped as \|
SEPARATOR = re.compile(r"\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?")
CODE = re.compile(r"`[^`]*`")
MENTION = re.compile(r"`[^`]*`|\"[^\"]*\"|“[^”]*”")
WEEKDAY = r"(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)s?"
MONTH = (r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?")
DATE = rf"(?:\d{{4}}-\d{{2}}-\d{{2}}|{MONTH} \d{{1,2}}(?:st|nd|rd|th)?\b|\d{{1,2}}(?:st|nd|rd|th)? {MONTH}|{WEEKDAY})"
# A weekday after "read on", or after a past tense in -ed and "on" ("measured on Monday"), was observed.
OBSERVED = re.compile(r"\b(?:read|\w+ed) on $", re.IGNORECASE)
ON_A_DAY = re.compile(rf"\b(?:{WEEKDAY}|[Tt]oday|[Tt]omorrow|[Tt]his week|[Nn]ext week|by {DATE})")


class PlanError(Exception):
    """A plan, or a request of one, that cannot be answered."""


def cells(line):
    """A table line's cells, outer pipes dropped, an escaped `\\|` kept inside its cell."""
    inner = line.strip().removeprefix("|").removesuffix("|")
    return [c.strip() for c in PIPE.split(inner)]


def unescape(text):
    return text.replace("\\|", "|")


def sections(lines):
    """Each line's number (from 1) with the `##` and `###` headings it is under, as (number, line, h2, h3)."""
    h2 = h3 = None
    for number, line in enumerate(lines, 1):
        if line.startswith("## "):
            h2, h3 = line[3:].strip(), None
        elif line.startswith("### "):
            h3 = line[4:].strip()
        yield number, line, h2, h3


def tables(lines, heading):
    """Each table under the `## <heading>` section, as a list of (line number, line): its header
    first, then its body rows. The separator line is left out."""
    found, current = [], None
    for number, line, h2, _ in sections(lines):
        if h2 != heading or not line.lstrip().startswith("|"):
            current = None
            continue
        if SEPARATOR.fullmatch(line.strip()):
            continue
        if current is None:
            current = []
            found.append(current)
        current.append((number, line))
    return found


def acceptance(text):
    """The acceptance items, in order, as (number, item, check, line number). An item is a row of a
    table under `## Acceptance` whose first cell is a number; its last cell is the check, and what
    lies between is the item, which may itself hold a pipe."""
    out = []
    for table in tables(text.splitlines(), "Acceptance"):
        for number, line in table[1:]:
            inner = line.strip().removeprefix("|").removesuffix("|")
            pipes = [m.start() for m in PIPE.finditer(inner)]
            if len(pipes) < 2 or not inner[:pipes[0]].strip().isdigit():
                continue
            out.append((int(inner[:pipes[0]]), unescape(inner[pipes[0] + 1:pipes[-1]].strip()),
                        unescape(inner[pipes[-1] + 1:].strip()), number))
    return out


def numbers(args):
    """Item numbers from arguments such as `3`, `1-7`, in order, each once."""
    out = []
    for arg in args:
        found = re.fullmatch(r"(\d+)(?:-(\d+))?", arg)
        if not found:
            raise PlanError(f"not an item number or a range such as 1-7: {arg}")
        first, last = int(found.group(1)), int(found.group(2) or found.group(1))
        if last < first:
            raise PlanError(f"a range runs upward: {arg}")
        out += [n for n in range(first, last + 1) if n not in out]
    return out


def items_text(text, wanted):
    """The named acceptance items, each as `**Item N.** <item>`, a blank line and `Check: <check>`."""
    found = acceptance(text)
    missing = [n for n in wanted if not any(item[0] == n for item in found)]
    if missing:
        raise PlanError("not in the plan's Acceptance section: item " + ", ".join(map(str, missing)))
    return "\n\n".join(f"**Item {n}.** {item}\n\nCheck: {check}"
                       for want in wanted for n, item, check, _ in found if n == want) + "\n"


def item_numbers(cell):
    """The acceptance items a row's cell names: numbers and ranges, with words in brackets and code left out."""
    plain = CODE.sub("", re.sub(r"\([^)]*\)", "", cell))
    out = []
    for first, last in re.findall(r"\b(\d+)(?:\s*(?:-|–|to)\s*(\d+))?\b", plain):
        out += range(int(first), int(last or first) + 1)
    return out


def rows(text):
    """The rows of every Rows table under `## Decomposition`: a table whose header has Row, Wave,
    Owns, Acceptance items and Hours. Each as a dict with its line number."""
    out = []
    for table in tables(text.splitlines(), "Decomposition"):
        header = [c.lower() for c in cells(table[0][1])]
        if not {"row", "wave", "owns", "acceptance items", "hours"} <= set(header):
            continue
        for number, line in table[1:]:
            row = dict(zip(header, cells(line)))
            hours = re.match(r"\s*(\d+(?:\.\d+)?)", row.get("hours", ""))
            out.append({
                "line": number,
                "id": unescape(row.get("row", "")).strip("`"),
                "wave": row.get("wave", ""),
                "owns": [p.strip("`") for p in CODE.findall(row.get("owns", ""))],
                "items": item_numbers(row.get("acceptance items", "")),
                "hours": float(hours.group(1)) if hours else None,
            })
    return out


def lint(text):
    """What a plan gets wrong that a reader can tell without judgement, as (line number, problem)."""
    lines = text.splitlines()
    found_rows = rows(text)
    problems = []
    # An item may be on two rows when a sentence that says "carried by two rows" names its number.
    two_rows = {int(n) for line in lines for sentence in re.split(r"(?<=[.!?])\s+", line)
                if TWO_ROWS in sentence.lower() for n in re.findall(r"\b\d+\b", CODE.sub("", sentence))}
    for n, _, _, line in acceptance(text):
        carriers = [r["id"] for r in found_rows if n in r["items"]]
        if not carriers:
            problems.append((line, f"item {n} is carried by no row"))
        elif len(carriers) > 1 and not (len(carriers) == 2 and n in two_rows):
            problems.append((line, f"item {n} is carried by {len(carriers)} rows: {', '.join(carriers)}"))
    for i, row in enumerate(found_rows):
        for other in found_rows[:i]:
            for pattern in sorted(set(row["owns"]) & set(other["owns"])):
                if row["wave"] == other["wave"]:
                    problems.append((row["line"], f"rows {other['id']} and {row['id']} of wave {row['wave']} "
                                                  f"both own `{pattern}`"))
        if row["hours"] is not None and row["hours"] > ROW_HOURS_LIMIT:
            problems.append((row["line"], f"row {row['id']} is {row['hours']:g} hours, over the limit of "
                                          f"{ROW_HOURS_LIMIT:g}"))
    for number, line, h2, h3 in sections(lines):
        if h2 in RECORD_SECTIONS or h3 == FIXED_DATES:
            continue
        # Code and quoted words are mentions, not a schedule: blanked, so positions stay as they were.
        line = MENTION.sub(lambda m: " " * len(m.group(0)), line)
        for match in ON_A_DAY.finditer(line):
            if OBSERVED.search(line[:match.start()]):
                continue
            problems.append((number, f"puts work on a day: \"{match.group(0)}\""))
    return sorted(problems)
