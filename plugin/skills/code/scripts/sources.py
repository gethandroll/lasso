"""Whether every claim of a document names a source that is in the document's list.

    python3 sources.py DOCUMENT             print each problem and exit 1, or the counts
    python3 sources.py --claims DOCUMENT    print each claim, numbered, with its sources

Beside `x.md` is its list, `x.sources.json`, one entry for each passage a claim rests on:

    [{"id": "S1", "address": "https://example.com/page", "read": "2026-12-25", "passage": "word for word"}]

Each sentence, and each row of a table, is a claim and names its entries: `[S1]` or `[S1, S4]`. One that is the
writer's own, such as a recommendation or what could not be found, says `[own]`.

Its limits: headings, a table's header and closed code fences are not read here, only by the checker. A sentence ends
at a full stop and a space, so a name such as "U.S. House" or "John D. Rockefeller" is cut in two and refused: reword it.
Two statements joined in one sentence count as one claim.

Standard library only, and one file: the runner puts a copy in the sandbox of each row that reads the web.
"""

import datetime
import json
import os
import re
import sys

KEYS = ("id", "address", "read", "passage")
MARK = r"\[(?:own|S\d+(?:,\s*S\d+)*)\]"
# A sentence ends at its full stop, with the quotes, brackets and marks that follow it.
END = re.compile(rf"[.!?][\"'”’)*_]*(?:\s*{MARK})*(?=\s|$)")
# A full stop that ends no sentence, given what stands before and after it: "e.g. Safari", "U.S. market", "No. 5".
ABBREVIATION = re.compile(r"\b(?:(?:e\.g|i\.e|vs|approx|Dr|Mr|Mrs|Ms)\.|(?:[A-Za-z]\.){2,}(?=\s+[a-z])|Nos?\.(?=\s+\d))")
# A sentence so far that ends in a person's initial: "D. Richard Hipp", "made by D. Richard Hipp".
INITIAL = re.compile(r"\W*(?:.*\bby )?[A-Z]\.")
HEADING = re.compile(r"#{1,6}(\s|$)")
FENCE = re.compile(r"`{3,}(?=[^`]*$)|~{3,}")
ITEM = re.compile(r"\s*(?:[-*+]|\d+[.)])\s+")
TABLE_RULE = re.compile(r"\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?")


def list_path(document):
    return document.removesuffix(".md") + ".sources.json"


def blocks(text):
    """The document's paragraphs, list items and table rows, each on one line."""
    out, current, fence, fenced, above = [], [], None, [], ""
    lines = [line.strip().removeprefix(">").strip() for line in text.splitlines()]

    def close():
        if current:
            out.append(" ".join(current))
            current.clear()

    for line, following in zip(lines, [*lines[1:], ""]):
        opens = FENCE.match(line)
        if fence:
            fenced.append(line)
            if line.startswith(fence) and not line.strip(fence[0]):
                fence = None
        elif opens:
            close()
            fence, fenced = opens.group(), []
        elif not line or HEADING.match(line) or TABLE_RULE.fullmatch(line):
            close()
        elif line.startswith("|"):
            close()
            # A table's header is its first row. A later row may stand above one of dashes.
            if above.startswith("|") or not ("-" in following and TABLE_RULE.fullmatch(following)):
                out.append(line)
        else:
            item = ITEM.match(line)
            if item:
                close()
            current.append(line[item.end():] if item else line)
        above = line
    close()
    # A fence that is never closed is a slip, and what follows it is read as any text.
    return out + blocks("\n".join(fenced)) if fence else out


def sentences(block):
    if block.startswith("|"):
        return [block]
    out, start = [], 0
    for end in END.finditer(block):
        if not (any(a.end() == end.end() for a in ABBREVIATION.finditer(block, start))
                or INITIAL.fullmatch(block[start:end.end()])):
            out.append(block[start:end.end()].strip())
            start = end.end()
    return [s for s in [*out, block[start:].strip()] if re.search(r"\w", s)]


def claims(text):
    """Each claim as (sentence, its marks): a mark is an entry's id or `own`."""
    return [(s, re.findall(r"own|S\d+", " ".join(re.findall(MARK, s)))) for b in blocks(text) for s in sentences(b)]


def read_list(path):
    """The list's entries by id, and what is wrong with it."""
    try:
        with open(path, encoding="utf-8") as fh:
            entries = json.load(fh)
    except (OSError, ValueError) as error:
        return {}, [f"{path}: cannot be read: {error}"]
    if not isinstance(entries, list):
        return {}, [f"{path}: is not a list"]
    found, problems = {}, []
    for number, entry in enumerate(entries, 1):
        at = f"{path}, entry {number}"
        if not isinstance(entry, dict) or not all(isinstance(entry.get(k), str) and entry[k].strip() for k in KEYS):
            problems.append(f"{at}: needs {', '.join(KEYS)}, each a text that is not empty")
            continue
        if not re.fullmatch(r"S\d+", entry["id"]):
            problems.append(f"{at}: an id is S and a number, not {entry['id']}")
        if entry["id"] in found:
            problems.append(f"{at}: {entry['id']} is used twice")
        if not re.match(r"https://[^\s/]+\.[^\s/]+", entry["address"]):
            problems.append(f"{at}: the address is not a whole https address: {entry['address']}")
        try:
            datetime.date.fromisoformat(entry["read"])
        except ValueError:
            problems.append(f"{at}: the day it was read is written 2026-12-25, not {entry['read']}")
        found[entry["id"]] = entry
    return found, problems


def check(document):
    """What is wrong with a document and its list, a line each."""
    entries, problems = read_list(list_path(document))
    with open(document, encoding="utf-8") as fh:
        found = claims(fh.read())
    if not found:
        problems.append(f"{document}: has no claim")
    for sentence, marks in found:
        if not marks:
            problems.append(f"{document}: names no source, and is not marked [own]: {sentence}")
        problems += [f"{document}: {mark} is not in the list: {sentence}" for mark in marks
                     if mark != "own" and mark not in entries]
    return problems


def claims_text(document):
    """Each claim, numbered, with the address and the passage of each source it names."""
    entries, _ = read_list(list_path(document))
    with open(document, encoding="utf-8") as fh:
        found = claims(fh.read())
    out = []
    for number, (sentence, marks) in enumerate(found, 1):
        out.append(f"{number}. {sentence}")
        for mark in marks:
            entry = entries.get(mark)
            out.append(f"   {mark}: {entry['address']}, read {entry['read']}\n      {json.dumps(entry['passage'], ensure_ascii=False)}"
                       if entry else f"   {mark}: " + ("the writer's own" if mark == "own" else "not in the list"))
    return "\n".join(out)


def main():
    arguments = [a for a in sys.argv[1:] if a != "--claims"]
    if len(arguments) != 1 or not os.path.isfile(arguments[0]):
        print("usage: sources.py [--claims] DOCUMENT", file=sys.stderr)
        return 2
    problems = check(arguments[0])
    if "--claims" in sys.argv:
        print(claims_text(arguments[0]))
    elif not problems:
        entries, _ = read_list(list_path(arguments[0]))
        with open(arguments[0], encoding="utf-8") as fh:
            print(f"sound: {len(claims(fh.read()))} claims, {len(entries)} sources")
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
