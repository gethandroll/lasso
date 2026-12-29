"""The facts a plan states about the code, checked against the code before a plan review: `swarm.py sweep-plan`.

Standard library and git only, no model. It prints three lists for the author to read and carry into the plan:

1. Names. Every code span in the `## Contract` section, as `exists` with where it is found, `near` when only its
   last part is found (`LIMITS.check_ms` written as `LIMITS.check_ms`, found as `check_ms`), or `new`. A name the
   plan treats as existing that prints `new` is wrong, and so is a new one that prints `exists`.
2. Readers. For each file or pattern a row owns, the tracked files outside it that name it (its path, its folder, or
   a distinctive file name), leaving out markdown: the tests, allow-lists, size budgets and scripts a change to it
   can fail. Each reader
   with the row that owns it, or `no owner`.
3. Dependencies. The rows that own a package manifest or lock file, with their wave, and the rows of earlier waves,
   which can add no dependency.
"""

import fnmatch
import os
import re
import subprocess

from plan import CODE, rows, sections

MANIFESTS = ("package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lockb", "pyproject.toml",
             "uv.lock", "requirements.txt", "Cargo.toml", "Cargo.lock", "go.mod", "go.sum")
PATH = re.compile(r"^[\w.@-]+(?:/[\w.@*-]+)+/?$|^[\w@-]+\.[A-Za-z]{1,6}$")
IDENTIFIER = re.compile(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$")
READERS_SHOWN = 12
SKIP = ("docs/plans/",)


def git(repo, *args):
    done = subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True)
    return done.stdout.splitlines() if done.returncode == 0 else []


def tracked(repo):
    return git(repo, "ls-files")


def contract_spans(text):
    """The code spans of the `## Contract` section, each once, in order."""
    seen = []
    for _, line, h2, _ in sections(text.splitlines()):
        if h2 != "Contract":
            continue
        for span in CODE.findall(line):
            span = span.strip("`").strip()
            if span and span not in seen:
                seen.append(span)
    return seen


def matches(files, pattern):
    """The tracked files a row's pattern names: a path, a folder, or a glob."""
    pattern = pattern.rstrip("/")
    if any(ch in pattern for ch in "*?["):
        return [f for f in files if fnmatch.fnmatch(f, pattern)]
    return [f for f in files if f == pattern or f.startswith(pattern + "/")]


def name_line(repo, files, span):
    """`exists <span>  <where>` or `new <span>`, or None for a span that is neither a path nor a name."""
    if PATH.match(span):
        found = matches(files, span)
        return f"exists  {span}" if found else f"new     {span}"
    if not IDENTIFIER.match(span) or re.fullmatch(r"[a-z]+", span):
        return None  # A command, prose in code, or a plain word that names nothing of its own.
    word = span.removesuffix("()")
    hits = git(repo, "grep", "-n", "-I", "-F", "-w", "-e", word, "--", ".", *[f":!{s}" for s in SKIP])
    if not hits and "." in word:
        last = word.rsplit(".", 1)[1]
        near = git(repo, "grep", "-n", "-I", "-F", "-w", "-e", last, "--", ".", *[f":!{s}" for s in SKIP])
        if near:
            return f"near    {span}  `{last}` is at {':'.join(near[0].split(':', 2)[:2])}"
    if not hits:
        return f"new     {span}"
    where = ", ".join(":".join(h.split(":", 2)[:2]) for h in hits[:3])
    more = f" and {len(hits) - 3} more" if len(hits) > 3 else ""
    return f"exists  {span}  {where}{more}"


def owner_of(path, found_rows):
    owners = [r["id"] for r in found_rows if any(matches([path], p) for p in r["owns"])]
    return ", ".join(owners) or "no owner"


def needles(pattern, files):
    """What a reader of a pattern's files would name: the pattern's path or folder, and distinctive file names."""
    base = re.split(r"[*?\[]", pattern, 1)[0].rstrip("/")
    out = {base} if "/" in base or "." in base else set()
    for path in matches(files, pattern) or [pattern]:
        name = os.path.basename(path)
        stem = name.split(".")[0]
        if not any(ch in name for ch in "*?[") and len(stem) >= 6 and name not in MANIFESTS:
            out.add(name)
    return sorted(n for n in out if n)


def readers(repo, files, pattern):
    """The tracked files outside `pattern` that name it."""
    found = set()
    for needle in needles(pattern, files):
        for hit in git(repo, "grep", "-l", "-I", "-F", "-e", needle, "--", ".", *[f":!{s}" for s in SKIP]):
            if not matches([hit], pattern) and not hit.endswith(".md"):
                found.add(hit)
    return sorted(found)


def wave_number(row):
    found = re.match(r"\s*(\d+)", row["wave"])
    return int(found.group(1)) if found else None


def sweep(text, repo):
    """The sweep's report, as lines."""
    files = tracked(repo)
    found_rows = rows(text)
    out = ["## Names in the Contract"]
    names = [line for line in (name_line(repo, files, s) for s in contract_spans(text)) if line]
    out += names or ["(no code spans in a `## Contract` section)"]

    out += ["", "## Readers of what each row writes"]
    for row in found_rows:
        for pattern in row["owns"]:
            if os.path.basename(pattern) in MANIFESTS:
                continue
            found = readers(repo, files, pattern)
            if not found:
                continue
            out.append(f"{row['id']} `{pattern}`:")
            out += [f"  {path}  ({owner_of(path, found_rows)})" for path in found[:READERS_SHOWN]]
            if len(found) > READERS_SHOWN:
                out.append(f"  and {len(found) - READERS_SHOWN} more")

    out += ["", "## Dependencies"]
    owners = [(r, p) for r in found_rows for p in r["owns"] if os.path.basename(p) in MANIFESTS]
    if not owners:
        out.append("No row owns a package manifest or lock file: no row can add a dependency.")
    for row, pattern in owners:
        wave = wave_number(row)
        earlier = [r["id"] for r in found_rows if wave is not None and wave_number(r) is not None
                   and wave_number(r) < wave]
        line = f"`{pattern}` is row {row['id']}'s, in wave {row['wave']}"
        out.append(line + (f"; rows of earlier waves can add no dependency: {', '.join(earlier)}" if earlier else ""))
    return out
