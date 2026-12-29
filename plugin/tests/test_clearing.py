"""What lands of a researched document: only what is shown to be cleared, as a table of cases on a real repository."""
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SCRIPTS = os.path.join(os.path.dirname(__file__), "..", "skills", "code", "scripts")
sys.path.insert(0, SCRIPTS)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import clearing  # noqa: E402
import swarm  # noqa: E402
from settings_file import settings_env  # noqa: E402

DOCUMENT = "# Cost\n\nIt costs $5 [S1]. I would wait [own].\n"
OLD = DOCUMENT.replace("$5", "$3")
CLAIMS = ("It costs $5 [S1].", "I would wait [own].")
ALL = [{"command": f"{n}. {c}", "result": "pass", "output": "x", "when": "final"} for n, c in enumerate(CLAIMS, 1)]
ENTRY = {"id": "S1", "address": "https://example.com/a", "read": "2026-12-25", "passage": "It costs $5."}


def listed(**changes):
    return json.dumps([{**ENTRY, **changes}])


@contextlib.contextmanager
def old_git():
    """A `git` on PATH that answers as git 2.30.2 does, whose `merge-tree` takes `--write-tree` for a commit."""
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "git")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write('#!/bin/sh\ncase " $* " in *" version ") echo "git version 2.30.2"; exit;; '
                     '*" --write-tree "*) echo "fatal: unknown rev --write-tree" >&2; exit 128;; esac\n'
                     f'exec {shutil.which("git")} "$@"\n')
        os.chmod(path, 0o755)
        with mock.patch.dict(os.environ, {"PATH": folder + os.pathsep + os.environ["PATH"]}):
            yield


class Case(unittest.TestCase):
    """A repository whose `main` has one landed document, `old.md`, and a row's worktree on a branch from it."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.tree, self.state = os.path.join(folder.name, "tree"), os.path.join(folder.name, "state")
        os.makedirs(self.tree)
        self.git("init", "-qb", "main")
        self.commit({"code.txt": "one\n", "old.md": OLD, "old.sources.json": listed(passage="It costs $3.")})
        self.git("switch", "-qc", "row")

    def git(self, *args):
        return subprocess.run(["git", "-C", self.tree, "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                              capture_output=True, text=True, check=True).stdout.strip()

    def commit(self, files):
        """Commit these files, None for one that is deleted, and return the commit."""
        for name, text in files.items():
            path = os.path.join(self.tree, name)
            if text is None:
                os.remove(path)
            elif isinstance(text, bytes):
                with open(path, "wb") as fh:
                    fh.write(text)
            else:
                with open(path, "w", encoding="utf-8") as fh:
                    fh.write(text)
        self.git("add", "-A")
        self.git("commit", "-qm", "work", "--allow-empty")
        return self.git("rev-parse", "HEAD")

    def check(self, commit=None, results=("pass", "pass"), checker="K", session="s1", claims=CLAIMS, output="It costs $5.", **more):
        """Take a checker's report with one result for each claim, None for no entry, and return why it is not in order."""
        return self.take([{"command": f"{n}. {c}", "result": r, "output": output, "when": "final", **more}
                          for n, (c, r) in enumerate(zip(claims, results), 1) if r], commit, checker, session)

    def take(self, checks, commit=None, checker="K", session="s1", outcome="done"):
        return clearing.take_report(self.state, self.tree, "main", commit or self.git("rev-parse", "HEAD"), checker, session,
                                    {"outcome": outcome, "checks": checks})

    def overrule(self, version=None, by="Sam", because="They said so in the chat."):
        """The owner clears a version, by default the one the branch has: the exit status and what was printed."""
        if version is None:
            [version] = clearing.to_clear(self.tree, "main", "HEAD").values()
        out = io.StringIO()
        with mock.patch.dict(os.environ, settings_env({"name": "Sam"})), mock.patch.object(sys, "stderr", out), mock.patch.object(sys, "stdout", out):
            return swarm.overrule(self.state, version, by, because), out.getvalue()

    def refuse(self, command, **more):
        self.take([{"command": command, "result": "fail", "output": "", "when": "final"}], **more)

    def pass_as_it_stands(self, checker="K2"):
        """Another checker passes every claim of the document as the branch has it."""
        [document] = clearing.to_clear(self.tree, "main", "HEAD")
        claims = [c["text"] for c in clearing.read(self.tree, "HEAD", document)[1]]
        self.assertIsNone(self.check(results=["pass"] * len(claims), claims=claims, checker=checker, session="s2"))

    def why(self, commit=None, base="main", owns=("x.*",), research=False):
        """Why the branch may not land, by the one rule rows and waves share. `x.*` is what a researcher's row owns, and
        `research` says that the branch is such a row's."""
        why = clearing.why_not(self.state, self.tree, base, commit or self.git("rev-parse", "HEAD"), owns, research)
        self.assertTrue(why is None or "Way out: " in why, why)
        return why

    def table(self, cases, start=None):
        """Each case is (name, what is done, a part of why it does not land, or None where it does)."""
        for name, do, says in cases:
            with self.subTest(name):
                self.setUp()
                if start:
                    start()
                do()
                why = self.why()
                self.assertTrue(why is None if says is None else says in (why or ""), f"{name}: {why}")


PAIR = {"x.md": DOCUMENT, "x.sources.json": listed()}
FALSE = DOCUMENT.replace("$5", "$900")


class Verdicts(Case):
    def start(self):
        self.commit(PAIR)

    def test_what_a_checker_said_of_the_content(self):
        no = 'x.md: no checker has passed it as it reads there'
        self.table([
            ("passed whole", self.check, None),
            ("no checker ran", lambda: None, no),
            ("a claim with no verdict", lambda: self.check(results=("pass", None)), 'given no verdict: "I would wait [own]."'),
            ("a claim it could not open", lambda: self.check(results=("not_run", "pass")), 'not opened: "It costs $5 [S1]."'),
            ("a claim refused", lambda: self.check(results=("fail", "pass")), 'K refused "It costs $5 [S1]."'),
            ("a pass with no words", lambda: self.check(output=" \n"), "passed with no words of the page"),
            ("a baseline pass", lambda: self.check(when="baseline"), "given no verdict"),
            ("a claim both passed and refused", lambda: self.take([{"command": f"{n}. {CLAIMS[n - 1]}", "result": r, "output": "x", "when": "final"}
                                                                   for n, r in ((1, "fail"), (1, "pass"), (2, "pass"))]), "K refused"),
            ("a claim not opened, then passed", lambda: self.take([{**ALL[0], "result": "not_run"}, *ALL]), 'not opened: "It costs $5 [S1]."'),
            ("a claim passed, then with no words", lambda: self.take([*ALL, {**ALL[0], "output": ""}]), "passed with no words of the page"),
            ("every claim passed, and the title not opened", lambda: self.take(ALL + [{"command": "Cost", "result": "not_run", "output": "", "when": "final"}]), 'not opened: "Cost"'),
            ("every claim passed, and the check not finished", lambda: self.take(ALL, outcome="partial"), "not finished"),
            ("a refusal at the baseline", lambda: self.check() or self.check(results=("fail",), when="baseline"), "K refused"),
            ("the claims as they were", lambda: self.check(claims=("It costs $4 [S1].", CLAIMS[1])), "given no verdict"),
            ("the numbers changed about", lambda: self.check(claims=CLAIMS[::-1]), "given no verdict"),
            ("a session nobody recorded", lambda: self.check(session=None), no),
            ("a refusal by a session nobody recorded", lambda: self.check() or self.check(results=("fail", "pass"), session=None), "K refused"),
            ("passed, and changed since", lambda: self.check() or self.commit({"x.md": FALSE}), no),
            ("passed, and its list changed since", lambda: self.check() or self.commit({"x.sources.json": listed(passage="Another.")}), no),
            ("passed, and other work since", lambda: self.check() or self.commit({"code.txt": "two\n"}), None),
            ("passed, changed, and put back", lambda: self.check() or self.commit({"x.md": FALSE}) and self.commit(PAIR) and None, None),
        ], self.start)

    def test_a_refusal_stands_until_what_it_names_or_its_source_changes(self):
        def then(files, refusal=f"1. {CLAIMS[0]}"):
            def do():
                self.refuse(refusal)
                self.commit(files)
                self.pass_as_it_stands()
            return do

        other = {"x.md": DOCUMENT.replace("wait", "wait a week")}
        self.table([
            ("nothing changed", then({}), "K refused"),
            ("another claim changed", then(other), "K refused"),
            ("its mark dropped in the refusal", then(other, "1. It costs $5"), "K refused"),
            ("its number dropped", then(other, CLAIMS[0]), "K refused"),
            ("in other words, by its number", then(other, "1. costs five dollars"), "K refused"),
            ("in other words, with no number", then(other, "The price is wrong"), "K refused"),
            ("with the number of another", then(other, f"2. {CLAIMS[0]}"), "K refused"),
            ("in other words, with the number of the one that changed", then(other, "2. costs five dollars"), "K refused"),
            ("its place changed", then({"x.md": "I would wait a week [own]. It costs $5 [S1].\n"}), "K refused"),
            ("its mark changed", then({"x.md": DOCUMENT.replace("S1", "S7"), "x.sources.json": listed(id="S7")}), "K refused"),
            ("the day it was read changed", then({"x.sources.json": listed(read="2026-12-26")}), "K refused"),
            ("the document's name changed", then({"x.md": None, "x.sources.json": None, "z.md": DOCUMENT, "z.sources.json": listed()}), "K refused"),
            ("its text changed", then({"x.md": DOCUMENT.replace("costs $5", "costs $5 a month")}), None),
            ("its passage changed", then({"x.sources.json": listed(passage="It costs $5 a month.")}), None),
            ("its address changed", then({"x.sources.json": listed(address="https://example.com/b")}), None),
            ("a heading, and another claim changed", then(other, "# Cost"), 'K refused "Cost"'),
            ("a heading, and it changed", then({"x.md": DOCUMENT.replace("# Cost", "# Price")}, "Cost"), None),
        ], self.start)

    def test_the_owner_by_name_clears_one_version_with_all_that_stands_against_it(self):
        self.commit(PAIR)
        self.assertIn("no checker was given", self.overrule()[1])
        self.check(results=("fail", "not_run"))
        self.refuse("The title promises more")
        for version, by in ((None, "the orchestrator"), ("", "Sam"), ("0" * 16, "Sam"), (CLAIMS[0], "Sam")):
            self.assertEqual(self.overrule(version, by)[0], 1)
        self.assertEqual(self.overrule(because=" ")[0], 1)
        self.assertIsNotNone(self.why())
        code, said = self.overrule()
        self.assertEqual(code, 0, said)
        for text in (CLAIMS[0], CLAIMS[1], "The title promises more"):  # What they cleared is said whole.
            self.assertIn(text, said)
        self.assertIn("on this session's word that Sam said so: They said so in the chat.", said)
        with open(clearing.record_path(self.state), encoding="utf-8") as fh:
            self.assertEqual(json.loads(fh.readlines()[-1])["because"], "They said so in the chat.")
        self.assertIsNone(self.why())
        # What is refused after they said so was not in it.
        self.refuse(f"2. {CLAIMS[1]}", checker="K3", session="s3")
        self.assertIn("K3 refused", self.why())
        self.assertEqual(self.overrule()[0], 0)
        self.assertIsNone(self.why())
        # Another version has nothing of it, though the same sentence stands there.
        self.commit({"x.md": DOCUMENT.replace("wait", "wait a week")})
        self.pass_as_it_stands()
        self.assertIn('refused "It costs $5 [S1]."', self.why())

    def test_the_owner_clears_nothing_a_checker_did_not_look_at(self):
        self.commit(PAIR)
        self.check(results=("fail", None))
        code, said = self.overrule()
        self.assertEqual((code, "given no verdict" in said), (1, True), said)
        self.assertIsNotNone(self.why())

    def test_one_sentence_on_two_sources_is_never_cleared_for_both(self):
        two = "No limit is given [S1].\n\nNo limit is given [S2].\n"
        lists = lambda second: json.dumps([{**ENTRY, "passage": "One."}, {**ENTRY, "id": "S2", "passage": second}])  # noqa: E731
        self.commit({"x.md": two, "x.sources.json": lists("Two.")})
        self.check(results=("fail", "fail"), claims=("No limit is given [S1].", "No limit is given [S2]."))
        self.assertEqual(self.overrule()[0], 0)
        self.assertIsNone(self.why())
        self.commit({"x.sources.json": lists("Mended.")})
        self.pass_as_it_stands()
        self.assertIn('refused "No limit is given [S1]."', self.why())

    def test_one_partial_quote_refused_on_two_versions_is_cleared_with_the_version(self):
        self.commit(PAIR)
        self.refuse("costs five dollars")
        self.commit({"x.md": DOCUMENT.replace("wait", "wait a week")})
        self.refuse("costs five dollars", checker="K2", session="s2")
        self.commit({"x.md": DOCUMENT.replace("wait", "wait a year")})
        self.pass_as_it_stands("K3")
        self.assertIn("refused", self.why())
        self.assertEqual(self.overrule()[0], 0)
        self.assertIsNone(self.why())

    def test_the_way_out_that_is_printed_is_one(self):
        def fixed():
            self.commit({"x.md": DOCUMENT.replace("costs $5", "costs $5 a month")})
            self.pass_as_it_stands()

        def again():
            self.check(checker="K3", session="s3")

        for name, do, says, never, out in (
            ("a claim refused", lambda: self.check(results=("fail", "pass")), "a fix round", None, fixed),
            ("a claim refused", lambda: self.check(results=("fail", "pass")), "`overrule` {version}", None, self.overrule),
            ("refused in other words", lambda: self.check() or self.refuse("The price is wrong"), "`overrule` {version}", "a fix round", self.overrule),
            ("a claim not opened", lambda: self.check(results=("not_run", "pass")), "a fix round", None, fixed),
            ("a claim not opened", lambda: self.check(results=("not_run", "pass")), "`overrule` {version}", None, self.overrule),
            ("a claim with no verdict", lambda: self.check(results=("pass", None)), "a new `checker` row", "overrule", again),
            ("never checked", lambda: None, "a new `checker` row", "overrule", again),
            ("its list deleted", lambda: self.check() or self.commit({"x.sources.json": None}) and None, "put both back", "overrule", lambda: self.commit(PAIR)),
        ):
            with self.subTest(name, says=says):
                self.setUp()
                self.commit(PAIR)
                do()
                why = self.why()
                version = next(iter(clearing.to_clear(self.tree, "main", "HEAD", lambda d: d == "x.md").values()))
                self.assertIn(says.format(version=version), why)
                self.assertTrue(never is None or never not in why, why)
                out()
                self.assertIsNone(self.why())

    def test_a_line_cut_short_blocks_only_what_it_may_be_about_and_the_way_out_ends_it(self):
        self.commit(PAIR)
        self.check()
        with open(clearing.record_path(self.state), "r+", encoding="utf-8") as fh:
            whole = fh.read()
            fh.truncate(len(whole) // 2)
        why = self.why()
        self.assertIn("line 1 is cut short", why)
        self.assertNotIn("git fetch", why)
        self.assertIn("delete line 1", why)
        # Another row lands, unless it has the document the line names, by its list or without it.
        with_x = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "-c", "other", "main")
        self.commit({"code.txt": "two\n"})
        self.assertIsNone(self.why(owns=()))
        self.commit({"x.md": "Bare.\n"})
        self.assertIn("line 1 is cut short", self.why(owns=()))
        self.git("switch", "-q", "row")
        # A report that comes after it is a line of its own.
        self.assertIsNone(self.check(checker="K2", session="s2"))
        with open(clearing.record_path(self.state), encoding="utf-8") as fh:
            lines = fh.readlines()
        self.assertEqual(json.loads(lines[1])["checker"], "K2")
        with open(clearing.record_path(self.state), "w", encoding="utf-8") as fh:
            fh.writelines(lines[1:])  # The way out: that line deleted, and a check since.
        self.assertIsNone(self.why(with_x))

    def test_a_record_that_cannot_be_read_lands_nothing(self):
        good = {"checker": "K", "session": "s", "document": "x.md", "content": "c", "statements": [], "lacks": []}
        for line in ('{"checker": ', "[]", "{}", "7", '"x"', '{"cleared": 7, "by": "", "because": ""}', '{"cleared": "x", "by": "Sam"}', json.dumps({**good, "lacks": ["x"]}),
                     json.dumps({**good, "lacks": [{"id": "x"}]}), json.dumps({**good, "content": None}), json.dumps({"lacks": []})):
            with self.subTest(line):
                self.setUp()
                self.commit(PAIR)
                self.check()
                with open(clearing.record_path(self.state), "a", encoding="utf-8") as fh:
                    fh.write(line + "\n")
                self.assertIn("cannot be told: the record of verdicts", self.why())
                self.assertIn("delete line 2", self.why())


class Changes(Case):
    """What the branch does to documents and their lists, whoever's row it is, or the wave's own branch."""

    def commits(self, *steps):
        return lambda: [self.commit(files) for files in steps] and None

    def test_a_landed_document(self):
        no, bare = "old.md: no checker has passed it", "its list is not beside it"
        self.table([
            ("code alone", self.commits({"code.txt": "two\n"}), None),
            ("a document that never had a list", self.commits({"readme.md": "A builder's own.\n"}), None),
            ("its text edited", self.commits({"old.md": FALSE}), no),
            ("its list edited", self.commits({"old.sources.json": listed(passage="Another.")}), no),
            ("its text edited, its list deleted", self.commits({"old.md": FALSE, "old.sources.json": None}), bare),
            ("the same in two commits", self.commits({"old.sources.json": None}, {"old.md": FALSE}), bare),
            ("its list deleted", self.commits({"old.sources.json": None}), bare),
            ("edited, and put back", self.commits({"old.md": FALSE}, {"old.md": OLD}), None),
            ("its list deleted, and put back", self.commits({"old.sources.json": None}, {"old.sources.json": listed(passage="It costs $3.")}), None),
            ("moved with its list", self.commits({"old.md": None, "old.sources.json": None, "new.md": OLD, "new.sources.json": listed(passage="It costs $3.")}), None),
            ("moved with its list, and edited", self.commits({"old.md": None, "old.sources.json": None, "new.md": FALSE, "new.sources.json": listed(passage="It costs $3.")}), "new.md: no checker"),
            ("deleted whole", self.commits({"old.md": None, "old.sources.json": None}), None),
            ("a list of something else", self.commits({"data.sources.json": "[1]"}), None),
        ])

    def test_a_researchers_document_on_any_branch(self):
        bare = "its list is not beside it"
        self.table([
            ("never checked", self.commits(PAIR), "x.md: no checker has passed it"),
            ("another's, that no row owns", self.commits({"y.md": DOCUMENT, "y.sources.json": listed()}), "y.md: no checker has passed it"),
            ("its list deleted, never checked", self.commits(PAIR, {"x.sources.json": None}), bare),
            ("its list never there", self.commits({"x.md": "Bare."}), bare),
            ("a list that is not JSON", self.commits({**PAIR, "x.sources.json": "{"}), "x.md: no checker has passed it"),
            ("passed, and a second beside it", lambda: self.commit(PAIR) and self.check() or self.commit({"y.md": DOCUMENT.replace("5", "6"), "y.sources.json": listed()}), "y.md: no checker"),
        ])

    def test_a_waves_branch_after_a_stack(self):
        def stacked(*steps):
            def do():
                self.commit(PAIR)
                self.check()
                for step in steps:
                    step() if callable(step) else self.commit(step)
            return do

        def refused():
            self.refuse(f"1. {CLAIMS[0]}", checker="K2", session="s2")

        self.table([
            ("as it was passed", stacked({"code.txt": "two\n"}), None),
            ("refused since", stacked(refused), "K2 refused"),
            ("refused, its list deleted, a false claim written", stacked(refused, {"x.sources.json": None, "x.md": FALSE}), "its list is not beside it"),
            ("the same by a row no manifest names now", stacked(refused, {"x.sources.json": None, "x.md": FALSE}), "its list is not beside it"),
            ("refused, and the mended one stacked on it", stacked(refused, {"x.md": DOCUMENT.replace("costs $5", "costs $5 a month")}, self.pass_as_it_stands), None),
        ])
        # What a checker was given stays known when no row of the manifest owns it.
        self.assertIsNone(self.why(owns=()))
        self.commit({"x.sources.json": None})
        self.assertIn("its list is not beside it", self.why(owns=()))

    def test_a_researchers_row_changes_nothing_but_what_was_cleared(self):
        def cleared():
            self.commit(PAIR)
            self.check()

        for name, files, lands in (
            ("the document as it was cleared", {}, True),
            ("it moved to a name with no list", {"x.md": None, "x.markdown": FALSE}, False),
            ("the same, its list gone", {"x.md": None, "x.sources.json": None, "x.txt": FALSE}, False),
            ("a page beside it", {"x.html": FALSE}, False),
            ("a document with no list beside it", {"y.md": "Bare."}, False),
            ("code", {"code.txt": "two\n"}, False),
            ("a file of the base deleted", {"code.txt": None}, False),
            ("a list of nothing", {"data.sources.json": "[]"}, False),
        ):
            with self.subTest(name):
                self.setUp()
                cleared()
                self.commit(files)
                why = self.why(research=True)
                self.assertEqual(why is None, lands, why)

    def test_what_is_asked_is_the_text_as_it_reads_merged_with_the_base(self):
        long = "\n\n".join(f"Line {n} [S1]." for n in range(9)) + "\n"

        def main(files):
            self.git("switch", "-q", "main")
            self.commit(files)
            self.git("switch", "-q", "row")

        def start(ours="Line 0 [S1]"):
            self.setUp()
            main({"old.md": long})
            self.git("switch", "-q", "-C", "row", "main")
            self.commit({"old.md": long.replace(ours, "Ours [S1]")})
            self.pass_as_it_stands()
            self.assertIsNone(self.why())

        for research in (False, True):
            with self.subTest(research=research):
                start()
                main({"code.txt": "two\n"})
                self.assertIsNone(self.why(research=research))
                main({"old.md": long.replace("Line 8 [S1]", "Theirs [S1]")})
                self.assertIn("merged with the base", self.why(research=research))
                self.git("merge", "-q", "--no-edit", "main")  # The way out.
                self.pass_as_it_stands("K3")
                self.assertIsNone(self.why(research=research))
        start()
        main({"old.md": long.replace("Line 0 [S1]", "Theirs [S1]")})
        self.assertIn("does not merge with the base", self.why())

    def test_a_git_too_old_to_merge_the_two_stops_only_what_changes_a_researched_document(self):
        def base_moves():
            self.git("switch", "-q", "main")
            self.commit({"code.txt": "theirs\n"})
            self.git("switch", "-q", "row")

        with old_git():
            self.commit({**PAIR, "README.md": "Ours.\n"})
            self.assertIsNone(self.check())
            self.assertIsNone(self.why())  # The base has not moved: what lands is the commit.
            base_moves()
            why = self.why()
            self.assertIn("git 2.38 or newer is needed", why)
            self.assertNotIn("git fetch", why)
            self.git("merge", "-q", "--no-edit", "main")  # The other way out.
            self.assertIsNone(self.why())
            self.setUp()
            self.commit({"README.md": "Ours.\n", "more.txt": "x\n"})
            base_moves()
            self.assertIsNone(self.why())

    def test_a_document_whose_list_comes_from_the_other_side(self):
        for ours, theirs in (("n.md", "n.sources.json"), ("n.sources.json", "n.md")):
            with self.subTest(ours):
                self.setUp()
                files = {"n.md": DOCUMENT, "n.sources.json": listed()}
                self.commit({ours: files[ours]})
                self.git("switch", "-q", "main")
                self.commit({theirs: files[theirs]})
                self.git("switch", "-q", "row")
                self.assertIn("merged with the base, n.md: no checker has passed it", self.why() or "")

    def test_a_plain_file_the_base_made_a_researched_document_under_another_name(self):
        long = "\n\n".join(f"Line {n} [S1]." for n in range(9)) + "\n"
        self.git("switch", "-q", "main")
        self.commit({"plain.md": long})
        self.git("switch", "-q", "-C", "row", "main")
        self.commit({"plain.md": long.replace("Line 0", "Ours")})
        self.git("switch", "-q", "main")
        self.commit({"plain.md": None, "named.md": long, "named.sources.json": listed()})
        self.git("switch", "-q", "row")
        self.assertIn("named.md: no checker has passed it", self.why())

    def test_a_folder_inside_the_repository_sees_all_of_it(self):
        os.makedirs(os.path.join(self.tree, "docs"))
        os.makedirs(os.path.join(self.tree, "sub"))
        self.commit({"docs/x.md": DOCUMENT, "docs/x.sources.json": listed(), "sub/code.txt": "one\n"})
        root, self.tree = self.tree, os.path.join(self.tree, "sub")
        self.assertIn("docs/x.md: no checker has passed it", self.why())
        self.assertEqual(clearing.source_problems(self.tree, "main", "HEAD"), clearing.source_problems(root, "main", "HEAD"))
        self.assertIsNone(self.check())
        self.assertIsNone(self.why())

    def test_a_copy_of_what_the_base_has_since_corrected(self):
        old = {"copy.md": OLD, "copy.sources.json": listed(passage="It costs $3.")}
        self.commit(old)
        self.assertIsNone(self.why())
        self.git("switch", "-q", "main")
        self.commit({"old.md": OLD.replace("$3", "$4")})
        self.git("switch", "-q", "row")
        for research in (False, True):
            self.assertIn("copy.md: no checker has passed it", self.why(research=research))
        # A row that brings no such text is not asked for anything, though it does not merge.
        self.setUp()
        self.commit({"code.txt": "ours\n"})
        self.git("switch", "-q", "main")
        self.commit({"code.txt": "theirs\n"})
        self.git("switch", "-q", "row")
        self.assertIsNone(self.why())

    def test_a_document_that_landed_after_the_branch_was_made(self):
        def landed():
            self.git("switch", "-q", "main")
            self.commit({"late.md": DOCUMENT, "late.sources.json": listed(), "old.md": DOCUMENT.replace("$5", "$6")})
            self.git("switch", "-q", "row")

        self.table([
            ("one of its name, with no list", lambda: landed() or self.commit({"late.md": "Bare."}) and None, "late.md is a researched document"),
            ("one the branch never touched", lambda: landed() or self.commit({"code.txt": "two\n"}) and None, None),
            ("the base merged in", lambda: landed() or self.commit({"code.txt": "two\n"}) and self.git("merge", "-q", "--no-edit", "main") and None, None),
        ])

    def test_a_plain_file_of_the_base_that_nobody_touched_is_no_matter(self):
        self.git("switch", "-q", "main")
        self.commit({"x.plain.md": "It never had a list.\n"})
        self.git("switch", "-q", "-C", "row", "main")
        self.commit({"code.txt": "two\n"})
        self.assertIsNone(self.why())
        self.commit({"x.plain.md": "Changed, and its name is a researcher's to write.\n"})
        self.assertIn("its list is not beside it", self.why())

    def test_what_cannot_be_read_lands_nothing(self):
        self.commit({"code.txt": "two\n"})
        self.assertIn("cannot be told", self.why(base="origin/gone"))
        self.assertIn("cannot be told", self.why("0" * 40))
        self.commit({**PAIR, "x.md": b"\xff\xfe\x00"})
        self.assertIn("x.md is not text", self.check())
        self.assertIn("no checker has passed it", self.why())


class Reports(Case):
    def test_a_report_not_in_order_says_why(self):
        for name, files, says in (
            ("no document", {"code.txt": "two\n"}, "it found 0"),
            ("two", {**PAIR, "y.md": FALSE, "y.sources.json": listed()}, "it found 2, x.md, y.md. Way out: "),
            ("an unsound one", {**PAIR, "x.md": DOCUMENT + "\nBare.\n"}, "wrong in its sources"),
        ):
            with self.subTest(name):
                self.setUp()
                self.commit(files)
                self.assertIn(says, self.check(results=("pass", "pass", "pass"), claims=(*CLAIMS, "Bare.")))
                if "x.md" in files:
                    self.assertIsNotNone(self.why())

    def test_half_an_emoji_in_a_report_is_kept_and_printed_as_any_text(self):
        self.commit(PAIR)
        self.assertIsNone(self.check())
        self.refuse("Not so \ud83d")
        why = swarm.flat(self.why())
        self.assertIn("refused \"Not so", why)
        why.encode("utf-8")
        code, said = self.overrule()
        said.encode("utf-8")
        self.assertEqual(code, 0)

    def test_what_a_researcher_leaves(self):
        for name, files, says in (
            ("a pair", PAIR, None), ("no list", {"x.md": DOCUMENT}, "are not both there"), ("no document", {"x.sources.json": listed()}, "are not both there"),
            ("a claim with no source", {**PAIR, "x.md": "It costs $5."}, "names no source"), ("another file", {**PAIR, "x.txt": "Bare."}, "x.txt: is not a markdown document"),
            ("two documents", {**PAIR, "y.md": "Bare."}, "it left 2 documents"), ("a landed one's list deleted", {**PAIR, "old.sources.json": None}, "it left 2 documents"),
        ):
            with self.subTest(name):
                self.setUp()
                self.commit(files)
                found = "; ".join(clearing.source_problems(self.tree, "main", "HEAD"))
                self.assertTrue(found == "" if says is None else says in found, found)


if __name__ == "__main__":
    unittest.main()
