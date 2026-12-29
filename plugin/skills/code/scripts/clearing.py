"""Whether a commit may land, as far as researched documents go. The one place that decides it, for a row and for a wave.

A researched document is an `x.md` with its list, `x.sources.json`, beside it in the commit or on the base, or one that a
`researcher` row owns or a checker was given; in the commit of a `researcher` row, every file is one. Where a commit changes
one, its exact content, document and list together, must be as follows, both in the commit and as it reads merged with
the base, asked last thing before it lands:

1. content the base has already, or
2. content that a checker, in a session of its own, passed whole, and in which nothing stands that any checker refused, or
3. content that the owner cleared by its version (`overrule`), of which a checker left nothing out: that clears what was
   refused or not opened in that version until then, and nothing in another version or after it.

What cannot be read counts as no. A refusal stands against the statement it names, by its number or its text, until that
statement or its source changes; one that names none word for word stands against every line of the document. A document that
is gone lands nothing. In any row but a researcher's, text under another name with no list is not this rule's.

What checkers said is in `verdicts.jsonl` in the state folder, a line a report, and is only added to.
"""

import contextlib
import hashlib
import json
import os
import re
import subprocess
import tempfile

import sources
from manifest import owned

FIX = "change it or its source in a fix round of its researcher, have a new `checker` row check the whole document, and stack again"
CHECK = "have a new `checker` row check the whole document as it is"
OWNER = "the owner clears this version (`overrule` {version})"
# What the owner may clear. Anything else a report lacks, a checker has to do.
OWNERS = ("refused", "not opened")
# What a line of the record holds, a report's or the owner's.
SHAPES = ({"checker": str, "session": (str, type(None)), "document": str, "content": str, "statements": list, "lacks": list},
          {"cleared": str, "by": str, "because": str})
LACK = {"id": str, "text": str, "why": str, "against": list}
LINE = "#|`~ "  # What stands around the words of a heading, a table's header or a fence.


class Unknown(Exception):
    """Something the rule needs cannot be read, so the answer is no. `way` is the way out."""

    def __init__(self, why, way="make that readable, such as with `git fetch`, and ask again"):
        super().__init__(why)
        self.way = way


def git(worktree, *args):
    done = subprocess.run(["git", "-C", worktree, *args], capture_output=True)
    if done.returncode != 0:
        raise Unknown(f"git {args[0]} failed: {done.stderr.decode(errors='replace').strip()[:200]}")
    return done.stdout


def tree(worktree, commit):
    """Each file of a commit, from whichever folder of it this is asked, with git's name for its exact content."""
    entries = (line.split(b"\t", 1) for line in git(worktree, "ls-tree", "-r", "-z", "--full-tree", commit).split(b"\0") if line)
    return {os.fsdecode(path): about.decode() for about, path in entries}


def content(files, document):
    """The version of a document: a hash of its exact content and its list's, or None where one of them is not there."""
    pair = files.get(document), files.get(sources.list_path(document))
    return name(*pair)[:16] if all(pair) else None


def to_clear(worktree, base, commit, is_known=lambda path: False):
    """{document: its version, or None without its list} for each researched document that `commit` changes and whose
    version the base does not have. A file `is_known` says is one, whatever its name, is its own document."""
    fork = git(worktree, "merge-base", base, commit).decode().strip()
    return changed_from([tree(worktree, fork), tree(worktree, base)], tree(worktree, commit), is_known)


def changed_from(before, here, is_known):
    """`to_clear`, of the files `here` against those of the first of `before`, any of which may have the version."""
    had = {content(files, d) for files in before for d in files if d.endswith(".md")} - {None}
    out = {}
    for path in {*here, *before[0]}:
        document = path.removesuffix(".sources.json") + ".md" if path.endswith(".sources.json") else path
        if here.get(path) == before[0].get(path) or not (document in here or is_known(path)):
            continue
        if is_known(document) or any(content(files, document) for files in (here, *before)):
            version = content(here, document)
            if version is None or version not in had:
                out[document] = version
    return out


def touches(here, fork, tip, is_known=lambda path: False):
    """Whether a commit with the files `here`, made from `fork`, changes a researched document, whatever its version and
    though one side alone has its text and the other its list, or a file that `tip`, the base, no longer has: the base may
    have made one of it under another name."""
    anywhere = {*here, *fork, *tip}
    for path in {*here, *fork}:
        document = path.removesuffix(".sources.json") + ".md" if path.endswith(".sources.json") else path
        if here.get(path) != fork.get(path) and (is_known(document) or {document, sources.list_path(document)} <= anywhere
                                                 or path in fork and path not in tip):
            return True
    return False


def merged_with_base(worktree, base, commit):
    """The files of the two merged, None where they do not merge."""
    version = re.search(rb"(\d+)\.(\d+)", git(worktree, "version"))
    if version and (int(version[1]), int(version[2])) < (2, 38):  # Before `--write-tree`. How it fails there differs.
        raise Unknown("the base has moved, and git 2.38 or newer is needed to see how the two read merged",
                      "install it, or merge the base into its branch, and ask again")
    done = subprocess.run(["git", "-C", worktree, "merge-tree", "--write-tree", base, commit], capture_output=True)
    if done.returncode == 1:
        return None
    if done.returncode != 0:
        raise Unknown(f"git merge-tree failed: {done.stderr.decode(errors='replace').strip()[:200]}")
    return tree(worktree, done.stdout.split()[0].decode())


def plain(text):
    """A text without its marks, on one line."""
    return " ".join(re.sub(sources.MARK, " ", text).split())


def name(*parts):
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


@contextlib.contextmanager
def at_commit(worktree, commit, document):
    """The path of a copy of the document and its list as the commit has them, never as the worktree does."""
    with tempfile.TemporaryDirectory() as folder:
        for path in (document, sources.list_path(document)):
            os.makedirs(os.path.dirname(os.path.join(folder, path)), exist_ok=True)
            with open(os.path.join(folder, path), "wb") as fh:
                fh.write(git(worktree, "show", f"{commit}:{path}"))
        yield os.path.join(folder, document)


def read(worktree, commit, document):
    """(what `sources.py` finds wrong, the claims as {id, text}, the other lines as {id, text}). A claim's id is its text
    without its marks and the address and passage of each source, so a new number or date makes no new claim."""
    with at_commit(worktree, commit, document) as path:
        try:
            with open(path, encoding="utf-8") as fh:
                text = fh.read()
            entries, _ = sources.read_list(sources.list_path(path))
            wrong = [p.replace(path.removesuffix(document), "") for p in sources.check(path)]
        except UnicodeDecodeError:
            raise Unknown(f"{document} is not text") from None
    claims = []
    for sentence, marks in sources.claims(text):
        rests_on = sorted([entries[m]["address"], " ".join(entries[m]["passage"].split())] for m in marks if m in entries)
        claims.append({"id": name(plain(sentence), rests_on), "text": " ".join(sentence.split())})
    lines = [{"id": name(line), "text": line} for line in (plain(raw).strip(LINE) for raw in text.splitlines()) if re.search(r"\w", line)]
    return wrong, claims, lines


def source_problems(worktree, base, commit):
    """What is wrong with what a researcher left between the base and `commit`, which is one document and its list."""
    try:
        before, here = tree(worktree, git(worktree, "merge-base", base, commit).decode().strip()), tree(worktree, commit)
        changed = {p for p in {*here, *before} if here.get(p) != before.get(p)}
        documents = sorted({p.removesuffix(".sources.json") + ".md" if p.endswith(".sources.json") else p for p in changed})
        out = [f"it left {len(documents)} documents, {', '.join(documents)}, and a researcher leaves one"] if len(documents) > 1 else []
        for document in documents:
            if not document.endswith(".md"):
                out.append(f"{document}: is not a markdown document, so its claims cannot be checked")
            elif not content(here, document):
                out.append(f"{document}: it and its list, {sources.list_path(document)}, are not both there")
            else:
                out += read(worktree, commit, document)[0]
        return out
    except Unknown as why:
        return [f"what it left cannot be read: {why}"]


def record_path(state_dir):
    return os.path.join(state_dir, "verdicts.jsonl")


def is_like(value, shape):
    return isinstance(value, dict) and all(k in value and isinstance(value[k], kind) for k, kind in shape.items())


def read_record(state_dir):
    """(its lines in the order they were said, the lines that are cut short or not in their form as {number: text})."""
    try:
        with open(record_path(state_dir), encoding="utf-8", errors="replace") as fh:
            texts = fh.read().splitlines()
    except FileNotFoundError:
        return [], {}
    except OSError as error:
        raise Unknown(f"the record of verdicts, {record_path(state_dir)}: {error}", "make that file readable, and ask again") from None
    lines, broken = [], {}
    for number, text in enumerate(texts, 1):
        try:
            line = json.loads(text)
        except ValueError:
            line = None
        if any(is_like(line, shape) for shape in SHAPES) and all(is_like(k, LACK) for k in line.get("lacks", [])):
            lines.append(line)
        else:
            broken[number] = text
    return lines, broken


def is_about(text, path):
    """Whether a broken line of the record names this document, or was cut while it did. A report names it first."""
    named = re.search(r'"document": "([^"]*)("?)', text)
    return bool(named) and (path == named[1] if named[2] else path.startswith(named[1]))


def whole_record(state_dir, record, broken):
    """The record, or Unknown for one with a broken line, which may have held a refusal."""
    if broken:
        number = min(broken)
        raise Unknown(f"the record of verdicts, {record_path(state_dir)}: line {number} is cut short, or not in its form",
                      f"delete line {number} of it, and, since it may have held a refusal, {CHECK}")
    return record


def add_to_record(state_dir, line):
    os.makedirs(state_dir, exist_ok=True)
    with open(record_path(state_dir), "ab+") as fh:
        if fh.tell():
            fh.seek(-1, os.SEEK_END)
            if fh.read(1) != b"\n":  # A line before it was cut short: this one is not to be part of it.
                fh.write(b"\n")
        fh.write(json.dumps(line).encode() + b"\n")  # In ASCII: a report may hold half an emoji, which no file takes.


def take_report(state_dir, worktree, base, commit, checker, session, report):
    """Keep what a checker's report lacks of passing the document at `commit` whole, and return why the report is not in
    order, or None. A pass has the claim's number, its exact text and words of the page. `session` is None where nobody
    recorded one: then its refusals count, and it passes nothing."""
    try:
        documents = {d: exact for d, exact in to_clear(worktree, base, commit).items() if exact}
        if len(documents) != 1:
            return (f"a checker is given one changed document with its list, and it found {len(documents)}"
                    + "".join(f", {d}" for d in sorted(documents)) + ". Way out: a `researcher` row for each document, and a `checker` "
                    "row for each, in its researcher's worktree")
        [(document, exact)] = documents.items()
        wrong, claims, lines = read(worktree, commit, document)
    except Unknown as why:
        return f"the document it was given cannot be read: {why}"
    lacks = [{"id": exact, "text": problem, "why": "wrong in its sources", "against": []} for problem in wrong[:1]]
    lacks += [{"id": exact, "text": str(report["outcome"]), "why": "not finished", "against": []}] if report["outcome"] != "done" else []
    statements, said = [c["id"] for c in (*claims, *lines)], {}
    for check in report["checks"]:
        command = " ".join(check["command"].split())
        numbered = re.match(r"\W*(?:claim\s+)?(\d+)\b[.):]*", command, re.IGNORECASE)
        number, bare = (int(numbered.group(1)), plain(command[numbered.end():])) if numbered else (0, plain(command))
        if check["result"] == "fail":
            # Placed only where it cannot be meant for another statement: a number with its claim's text, or the bare text.
            named = [c for n, c in enumerate(claims, 1) if (n == number and plain(c["text"]) in bare) or plain(c["text"]) == bare]
            named = named or [line for line in lines if line["text"] in (plain(command), plain(command).strip(LINE))]
            lacks += [{**c, "why": "refused", "against": [c["id"]]} for c in named] or [
                {"id": name(exact, command), "text": command, "why": "refused", "against": statements}]
        if 0 < number <= len(claims) and check.get("when") != "baseline" and claims[number - 1]["text"] in command:
            worded = check["result"] != "pass" or check["output"].strip()
            why = {"pass": None, "fail": None, "not_run": "not opened"}[check["result"]] if worded else "passed with no words of the page"
            said[number] = said.get(number) or why  # Of two verdicts on a claim, the one that lacks something holds.
        elif check["result"] == "not_run":  # A title, or a claim nobody can tell from its words.
            lacks.append({"id": name(exact, command), "text": command, "why": "not opened", "against": []})
    unsaid = [{**c, "why": said.get(n, "given no verdict"), "against": []} for n, c in enumerate(claims, 1) if said.get(n, "given no verdict")]
    add_to_record(state_dir, {"document": document, "checker": checker, "session": session, "content": exact, "statements": statements,
                              "lacks": lacks + unsaid})
    for lack in lacks + unsaid:
        if lack["why"] not in OWNERS:  # Those two the row's own verdict says.
            return f'{document}: {lack["why"]}: "{lack["text"]}"'
    return None


def standing(record, version):
    """What stands against a version, as (what lacks, who said so): None where no checker with a session was given it, else
    first what a checker left out, if none did it whole, then each refusal and each claim not opened that the owner has not
    cleared since."""
    given = [(n, line) for n, line in enumerate(record) if line.get("content") == version]
    whole = [[lack for lack in line["lacks"] if lack["why"] not in OWNERS] for _, line in given if line["session"]]
    if not whole:
        return None
    since = max((n for n, line in enumerate(record) if line.get("cleared") == version), default=-1)
    there = {statement for _, line in given for statement in line["statements"]}
    refused = [(lack, line["checker"]) for n, line in enumerate(record) if n > since for lack in line.get("lacks", [])
               if lack["why"] == "refused" and there & set(lack["against"])]
    # A claim one checker could not open is no matter where another, or the owner, has passed it all.
    opened = since >= 0 or any(line["session"] and not line["lacks"] for _, line in given)
    unopened = [] if opened else [(lack, line["checker"]) for _, line in given for lack in line["lacks"] if lack["why"] == "not opened"]
    return [(lack, "") for lack in min(whole, key=len)] + refused + unopened


def why_not(state_dir, worktree, base, commit, owns=(), research=False):
    """Why `commit` may not land, with the way out, or None. `owns` is what the manifest's researcher rows own, and
    `research` says that the commit is such a row's."""
    try:
        record, broken = read_record(state_dir)
        given = {line["document"] for line in record if "document" in line}

        def is_known(path):
            return research or path in given or owned(path, owns) or any(is_about(text, path) for text in broken.values())

        fork, tip = (git(worktree, *args).decode().strip() for args in (("merge-base", base, commit), ("rev-parse", f"{base}^{{commit}}")))
        here, *before = [tree(worktree, at) for at in (commit, fork, tip)]
        found = changed_from(before, here, is_known)
        why = first_reason(whole_record(state_dir, record, broken), found, research) if found else None
        if why or fork == tip:
            return why
        # The base has moved: what lands is the two merged. A text the commit has from the base may be out of date there.
        if not touches(here, *before, is_known):
            return None
        merged = merged_with_base(worktree, base, commit)
        if merged is None:
            return found and f"{', '.join(sorted(found))}: the commit does not merge with the base. Way out: merge the base into its branch, and {CHECK}" or None
        found = changed_from([tree(worktree, tip)], merged, is_known)
        why = first_reason(whole_record(state_dir, record, broken), found, research) if found else None
        return why and f"merged with the base, {why.split(' Way out: ')[0]} Way out: merge the base into its branch, and {CHECK}"
    except Unknown as why:
        return f"whether it changes a researched document cannot be told: {why}. Way out: {why.way}"


def as_it_lands(worktree, base, commit):
    """{document: its version} for each researched document that `commit` changes of the base, as the two merged have it.
    Asked before it lands, so that nothing is left to find out after."""
    fork, tip = (git(worktree, *args).decode().strip() for args in (("merge-base", base, commit), ("rev-parse", f"{base}^{{commit}}")))
    merged, was, now = (tree(worktree, at) for at in (commit, fork, tip))
    if not touches(merged, was, now):
        return {}
    if fork != tip:
        merged = merged_with_base(worktree, base, commit)
    if merged is None:
        raise Unknown("it does not merge with the base", "merge the base into its branch, and ask again")
    return changed_from([now], merged, lambda path: False)


def reads_otherwise(worktree, documents, after):
    """Which of `documents`, as `as_it_lands` gave them, `after` has otherwise: the base moved while they landed."""
    there = tree(worktree, after)
    return sorted(d for d, version in documents.items() if content(there, d) != version)


def first_reason(record, found, research):
    """Why the first of the documents in `found`, as `to_clear` gives them, may not land, or None."""
    for document, version in sorted(found.items()):
        if version is None and research:
            return (f"{document}: a researcher's row changes only the document a checker cleared, with its list. Way out: put that file "
                    "back as the base has it, or take it away")
        if version is None:
            return (f"{document} is a researched document, and its list is not beside it. Way out: put both back as they were, "
                    f"{document} and {sources.list_path(document)}")
        against, owner = standing(record, version), OWNER.format(version=version)
        if against is None:
            return f"{document}: no checker has passed it as it reads there. Way out: put back what was there, or {CHECK}"
        for lack, checker in against:
            if lack["why"] not in OWNERS:
                return f'{document}: {lack["why"]}: "{lack["text"]}". Way out: {FIX if lack["why"] == "wrong in its sources" else CHECK}'
            if lack["why"] == "refused" and len(lack["against"]) > 1:
                return (f'{document}: {checker} refused "{lack["text"]}", which names no one statement word for word, so it stands '
                        f"while any line of the document does. Way out: {owner}")
            said = f'{checker} refused "{lack["text"]}", which still stands there' if lack["why"] == "refused" else f'not opened: "{lack["text"]}"'
            return f"{document}: {said}. Way out: {FIX}, or {owner}"
    return None


def overrule(state_dir, version, by, because):
    """Record that the owner clears one version of a document, with all that stands against it, on the word of the session
    that runs this. (Why not or None, what stood against it.)"""
    try:
        against = standing(whole_record(state_dir, *read_record(state_dir)), version)
    except Unknown as why:
        return f"{why}. Way out: {why.way}", []
    if against is None:
        return "no checker was given that version", []
    left_out = [lack for lack, _ in against if lack["why"] not in OWNERS]
    if left_out:
        return f'no checker has done it whole: {left_out[0]["why"]}: "{left_out[0]["text"]}"', []
    if not against:
        return "nothing stands against that version", []
    add_to_record(state_dir, {"cleared": version, "by": by, "because": because})
    return None, [f'{lack["why"]} by {checker}: "{lack["text"]}"' for lack, checker in against]
