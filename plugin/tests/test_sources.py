"""A researched document and its list: every claim names a source, and every source is in the list."""
import asyncio
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SCRIPTS = os.path.join(os.path.dirname(__file__), "..", "skills", "code", "scripts")
sys.path.insert(0, SCRIPTS)

import sources  # noqa: E402
import swarm  # noqa: E402
from manifest import read_state  # noqa: E402
from test_cloud import DONE, PlayedSession, git, write  # noqa: E402

ENTRY = {"id": "S1", "address": "https://example.com/a", "read": "2026-12-25", "passage": "It costs $5."}
SOUND = """# What it costs, and why

**In short:** it costs $5 a month [S1]. That is e.g. the price in the US.
[S1, S2] I would wait. [own]

- It is "cheap." [S1]
  It went up in 2026 [S2]
1. Ask again in May [own].

| Plan | Price |
|---|---|
| Pro | $5. Billed yearly. [S1] |

> Quoted here [S2].

```
not a claim
```
"""


class Sources(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir, self.doc = folder.name, os.path.join(folder.name, "x.md")

    def problems(self, text, entries=(ENTRY, {**ENTRY, "id": "S2"})):
        write(self.dir, "x.md", text)
        write(self.dir, "x.sources.json", entries if isinstance(entries, str) else json.dumps(entries))
        return "\n".join(sources.check(self.doc))

    def test_a_document_whose_every_claim_names_a_source_in_the_list_is_sound(self):
        self.assertEqual(self.problems(SOUND), "")
        self.assertEqual([marks for _, marks in sources.claims(SOUND)],
                         [["S1"], ["S1", "S2"], ["own"], ["S1"], ["S2"], ["own"], ["S1"], ["S2"]])

    def test_a_claim_that_names_no_source_is_found_wherever_it_stands(self):
        for text in ("Bare.", "One [S1]. Bare.", "Bare. One [S1].", "Bare! One [S1].", "- One [S1]\n- Bare", "One [S1].\n\nBare",
                     "One [S1]. bare in lower case.", "| A |\n|---|\n| Bare |", "> Bare", "Bare [1].", "Bare [S1; S2].",
                     "Bare [see S1].", "#1 bare", "One [S1].\n```\nBare", "```\ncode\n```\nBare", "```\n~~~\n```\nBare",
                     "```bare``` it is", "One in the U.S. [S1] Bare.", "No [S1]. Bare", "| A |\n|---|\n| Bare |\n| - |", "| A |\n|---|\n| One [S1] |\n| Bare |\n|---|", "Take plan B [S1]. Bare", "Plan B. [S1] Bare.",
                     "**Bare.** One [S1].", "He said \"bare.\" One [S1]."):
            with self.subTest(text=text):
                self.assertRegex(self.problems(text), r"^\S+x\.md: names no source, and is not marked \[own\]: [^\n]*(?i:bare)[^\n]*$")

    def test_a_full_stop_that_ends_no_sentence_does_not_cut_one(self):
        for text in ("In the U.S. market it costs $5 [S1].", "It is No. 5 of 10 [S1].", "Nos. 5 and 6 [S1].", "It opens at 9 a.m. daily [S1].",
                     "Browsers, e.g. Safari, do it [S1].", "D. Richard Hipp wrote it [S1].", "**D. Richard Hipp** wrote it [S1].",
                     "It was written by D. Richard Hipp [S1].", "One [S1]. D. Richard Hipp wrote it [S1].", "```\nBare\n```\nOne [S1].", "~~~\n```\n~~~\nOne [S1]."):
            with self.subTest(text=text):
                self.assertEqual(self.problems(text), "")

    def test_a_source_that_is_not_in_the_list_is_found(self):
        self.assertIn("S3 is not in the list: One [S1, S3].", self.problems("One [S1, S3]."))

    def test_an_entry_of_the_list_with_a_part_missing_or_wrong_is_found(self):
        for change, says in (({"address": ""}, "needs id, address, read, passage"), ({"passage": " "}, "needs id"),
                             ({"read": "yesterday"}, "the day it was read"), ({"address": "http://example.com"}, "not a whole https"),
                             ({"address": "https://example"}, "not a whole https"), ({"id": "one"}, "an id is S and a number")):
            with self.subTest(change=change):
                self.assertIn(says, self.problems("One [S1].", [ENTRY, {**ENTRY, "id": "S2", **change}]))
        self.assertIn("S1 is used twice", self.problems("One [S1].", [ENTRY, ENTRY]))
        self.assertIn("is not a list", self.problems("One [S1].", {"S1": ENTRY}))
        self.assertIn("cannot be read", self.problems("One [S1].", "{"))

    def test_a_document_with_no_list_or_no_claim_is_not_sound(self):
        write(self.dir, "x.md", "One [S1].")
        self.assertIn("cannot be read", "\n".join(sources.check(self.doc)))
        self.assertIn("has no claim", self.problems("# Only a title\n"))

    def run_script(self, *arguments):
        return subprocess.run([sys.executable, sources.__file__, *arguments], capture_output=True, text=True)

    def test_the_script_exits_1_with_the_problems_and_prints_the_claims_with_their_passages(self):
        self.problems(SOUND)
        done = self.run_script(self.doc)
        self.assertEqual((done.returncode, done.stdout), (0, "sound: 8 claims, 2 sources\n"))
        shown = self.run_script("--claims", self.doc).stdout
        self.assertIn("1. **In short:** it costs $5 a month [S1].\n   S1: https://example.com/a, read 2026-12-25\n"
                      "      \"It costs $5.\"\n2. ", shown)
        self.assertIn("I would wait. [own]\n   own: the writer's own", shown)
        self.problems("Bare. One [S9].")
        done = self.run_script(self.doc)
        self.assertEqual((done.returncode, len(done.stderr.splitlines())), (1, 2))
        self.assertEqual(self.run_script(self.doc + ".gone").returncode, 2)


class ResearchRow(PlayedSession):
    """A researcher's row from its start to its end, with the session played as in test_cloud."""

    def setUp(self):
        super().setUp()
        self.row.update(role="researcher", owns=["x.md", "x.sources.json"])

    recorded = True

    def research(self, text):
        def session():
            if self.recorded:
                swarm.record_session(self.manifest, self.state_dir, "A", "session_1")
            path = self.clone()
            # The session readies its checkout as told, which puts the script where its role says it is.
            command = self.create()["prompt"].split("make ready\n", 1)[1].split("SWARM_SOURCES'\n", 1)[1].split("\nSWARM_SOURCES\n")[0]
            with open(sources.__file__, encoding="utf-8") as fh:
                self.assertEqual(command + "\n", fh.read())
            write(path, "x.md", text)
            write(path, "x.sources.json", json.dumps([ENTRY]))
            git(path, "add", ".")
            git(path, "commit", "-qm", "research")
            self.finish(path)

        return self.run_wave(session)

    def test_a_document_whose_claims_have_sources_ends_done(self):
        code, entry = self.research("It costs $5 [S1].\n")
        self.assertEqual((code, entry["status"]), (0, "done"), entry)
        self.assertIn(f"`Bash(python3 {swarm.SOURCES_COPY} *)`", self.create()["prompt"])
        self.assertIn("a tool that hands you a summary has not opened the page", self.create()["append_system_prompt"])

    def test_a_claim_with_no_source_fails_the_row_whatever_it_reported(self):
        code, entry = self.research("It costs $5 [S1]. It is loved by all.\n")
        self.assertEqual((code, entry["status"]), (1, "failed"), entry)
        self.assertEqual(entry["reason"], "1 problems with its sources: x.md: names no source, and is not marked [own]: "
                                          "It is loved by all.")

    def found(self):
        """What is wrong with what the worktree holds, committed."""
        git(self.tree, "add", "-A")
        git(self.tree, "commit", "-qm", "research", "--allow-empty")
        return swarm.clearing.source_problems(self.tree, "origin/main", "HEAD")

    def test_a_researcher_that_leaves_two_documents_fails(self):
        # A checker's verdicts go by number, so claim 1 of one document would pass for claim 1 of the other.
        for name in ("x", "y"):
            write(self.tree, f"{name}.md", "It costs $5 [S1].\n")
            write(self.tree, f"{name}.sources.json", json.dumps([ENTRY]))
        self.assertEqual(self.found(), ["it left 2 documents, x.md, y.md, and a researcher leaves one"])

    def test_a_file_the_script_does_not_read_fails_the_row(self):
        for name in ("x.txt", "x.html", "x.mdx"):
            with self.subTest(name=name):
                write(self.tree, name, "Bare.")
                self.assertIn(f"{name}: is not a markdown document", "".join(self.found()))
                git(self.tree, "rm", "-q", name)
        # A list changed by itself has its document checked, and one without a document is a problem.
        write(self.tree, "x.sources.json", json.dumps([ENTRY]))
        self.assertIn("are not both there", "".join(self.found()))
        write(self.tree, "x.md", "It costs $5 [S1].\n")
        self.assertEqual(self.found(), [])

    def test_a_document_is_read_from_the_commit_that_lands_and_not_from_the_worktree(self):
        write(self.tree, "x.sources.json", json.dumps([ENTRY]))
        write(self.tree, "x.md", "Bare.\n")
        self.assertIn("names no source", "".join(self.found()))
        write(self.tree, "x.md", "It costs $5 [S1].\n")  # Mended, and not committed.
        self.assertIn("names no source", "".join(swarm.clearing.source_problems(self.tree, "origin/main", "HEAD")))
        os.remove(os.path.join(self.tree, "x.md"))
        os.symlink("base.txt", os.path.join(self.tree, "x.md"))
        self.assertIn("names no source", "".join(self.found()))

    def checked(self, commands, result="pass", when="final", output="It costs $5.", recorded=True):
        """How a checker's row ends whose report has these checks, of a document with two claims."""
        write(self.tree, "x.md", "It costs $5 [S1]. I would wait [own].\n")
        write(self.tree, "x.sources.json", json.dumps([ENTRY]))
        write(self.tree, "README.md", "A builder's. It has. No. List.\n")
        git(self.tree, "add", ".")
        git(self.tree, "commit", "-qm", "research")
        git(self.tree, "push", "-q", "origin", "HEAD:refs/heads/row-a")
        self.row.update(role="checker", owns=[])
        report = {**DONE, "files_changed": [], "checks": [{"command": c, "result": result, "output": output, "when": when} for c in commands]}
        def session():
            if recorded:
                swarm.record_session(self.manifest, self.state_dir, "A", "session_1")
            self.finish(self.clone(), report)

        return self.run_wave(session)[1]

    def test_a_check_by_a_session_nobody_recorded_does_not_end_done(self):
        entry = self.checked(["1. It costs $5 [S1].", "2. I would wait [own]."], recorded=False)
        self.assertEqual(entry["status"], "failed")
        self.assertIn("cannot be told", entry["reason"])

    def test_a_researcher_whose_session_nobody_recorded_does_not_end_done(self):
        self.recorded = False
        _, entry = self.research("It costs $5 [S1].\n")
        self.assertEqual(entry["status"], "failed")
        self.assertIn("was not recorded", entry["reason"])

    def test_the_writers_session_never_becomes_a_checkers(self):
        swarm.update_row_state(self.state_dir, "R", lambda e: {"role": "researcher", "sessions": ["session_1"], "cloud": {"session": "session_2"}})
        with mock.patch.object(sys, "stderr", io.StringIO()):  # Its first session, before a fix round.
            entry = self.checked(["1. It costs $5 [S1].", "2. I would wait [own]."])
        self.assertEqual(entry["status"], "failed")
        self.assertIn("cannot be told", entry["reason"])

    def test_a_pass_with_no_words_of_the_page_does_not_end_done(self):
        entry = self.checked(["1. It costs $5 [S1].", "2. I would wait [own]."], output=" ")
        self.assertEqual((entry["status"], entry["reason"]), ("failed", 'x.md: passed with no words of the page: "It costs $5 [S1]."'))

    def test_a_checker_that_gave_every_claim_a_verdict_ends_done_on_the_commit_it_checked(self):
        entry = self.checked(["python3 /tmp/swarm-sources.py x.md", "1. It costs $5 [S1].", "Claim 2:  I would wait\n[own].", "The headings"])
        self.assertEqual((entry["status"], entry["session_commit"]), ("done", git(self.tree, "rev-parse", "HEAD")), entry)

    def test_a_check_taken_up_again_clears_only_the_commit_its_session_was_given(self):
        def commit(price):
            # The claim reads the same: only the passage it rests on is another.
            write(self.tree, "x.md", "It costs little [S1].\n")
            write(self.tree, "x.sources.json", json.dumps([{**ENTRY, "passage": f"It costs {price}."}]))
            git(self.tree, "add", ".")
            git(self.tree, "commit", "-qm", price)
            git(self.tree, "push", "-q", "origin", "HEAD:refs/heads/row-a")
            return git(self.tree, "rev-parse", "HEAD")

        def die():
            swarm.record_session(self.manifest, self.state_dir, "A", "session_1")
            raise RuntimeError("the runner died")

        checked = commit("$5")
        self.row.update(role="checker", owns=[], after=["R"])
        with self.assertRaises(RuntimeError), mock.patch.object(swarm.os, "getpid", lambda: 2 ** 22 + 1):
            self.run_wave(die, lambda: swarm.run_row(self.row, self.manifest, self.dir, {}, asyncio.Lock()))
        commit("$900")
        report = {**DONE, "files_changed": [], "checks": [{"command": "1. It costs little [S1].", "result": "pass", "output": "It costs little.", "when": "final"}]}
        self.run_wave(lambda: self.finish(self.clone(), report),
                      lambda: swarm.run_row(self.row, self.manifest, self.dir, {}, asyncio.Lock()))
        state = read_state(self.state_dir)
        self.assertEqual((state["A"]["status"], state["A"]["session_commit"]), ("done", checked), state["A"])
        def why(commit):
            return swarm.clearing.why_not(self.state_dir, self.tree, "origin/main", commit)

        self.assertIn("no checker has passed it as it reads there", why("HEAD"))
        self.assertIsNone(why(checked))  # Through the runner's own record of what it said.

    def test_verdicts_on_the_document_as_it_was_clear_nothing(self):
        entry = self.checked(["1. It costs $4 [S1].", "2. I would wait [own]."])
        self.assertEqual((entry["status"], entry["reason"]), ("failed", "x.md: given no verdict: \"It costs $5 [S1].\""))

    def test_a_right_number_on_another_claims_text_is_no_verdict(self):
        entry = self.checked(["1. I would wait [own].", "2. It costs $5 [S1]."])
        self.assertEqual((entry["status"], entry["reason"]), ("failed", "x.md: given no verdict: \"It costs $5 [S1].\""))

    def test_a_claim_its_checker_could_not_open_is_not_cleared_by_a_check_elsewhere(self):
        entry = self.checked(["1. It costs $5 [S1].", "2. I would wait [own]."], "not_run")
        self.assertEqual(entry["status"], "partial", entry)
        said = io.StringIO()
        with mock.patch.object(sys, "stderr", said):
            code = swarm.record_checked(self.manifest, self.state_dir, "A", "1. It costs $5 [S1].", "local", git(self.tree, "rev-parse", "HEAD"))
        self.assertEqual((code, read_state(self.state_dir)["A"]["status"]), (1, "partial"))
        self.assertIn("another source", said.getvalue())

    def test_an_older_session_that_ends_last_leaves_the_commit_it_was_given(self):
        # Two sessions of one lab row at once: the first to start is the last to end.
        first = git(self.tree, "rev-parse", "HEAD")

        async def run_lab(row, role, prompt, log, manifest):
            swarm.update_row_state(self.state_dir, "A", lambda e: {**e, "session_commit": "another session's"})
            return {"status": "done", "report": DONE}

        self.row.update(role="verifier", lab="node", owns=[])
        with mock.patch.object(swarm, "run_lab", run_lab), mock.patch.object(sys, "stdout", io.StringIO()):
            asyncio.run(swarm.run_row(self.row, self.manifest, self.dir, {}, asyncio.Lock()))
        self.assertEqual(read_state(self.state_dir)["A"]["session_commit"], first)

    def test_a_checker_that_reports_no_claim_does_not_end_done(self):
        entry = self.checked(["python3 /tmp/swarm-sources.py x.md"])
        self.assertEqual((entry["status"], entry["reason"]), ("failed", "x.md: given no verdict: \"It costs $5 [S1].\""))

    def test_a_baseline_check_is_no_verdict(self):
        entry = self.checked(["1. It costs $5 [S1].", "2. I would wait [own]."], when="baseline")
        self.assertEqual((entry["status"], entry["reason"]), ("failed", "x.md: given no verdict: \"It costs $5 [S1].\""))

    def test_half_an_emoji_in_a_report_does_not_stop_the_runner(self):
        entry = self.checked(["1. It costs $5 [S1]. \ud83d", "2. I would wait [own]."], "fail")
        self.assertEqual(entry["status"], "failed", entry)
        self.assertIn("refused", swarm.clearing.why_not(self.state_dir, self.tree, "origin/main", "HEAD~0") or "it lands")

    def test_a_checker_that_left_a_claim_out_does_not_end_done_or_partial(self):
        entry = self.checked(["1. It costs $5 [S1]."], "not_run")
        self.assertEqual(entry["status"], "failed", entry)
        self.assertIn("x.md: given no verdict: \"I would wait [own].\"", entry["reason"])
        self.assertNotIn("not_run", entry)

    def test_a_builders_document_needs_no_list(self):
        self.row.update(role="builder")
        with mock.patch.object(swarm, "with_sources_script", side_effect=AssertionError):
            def session():
                path = self.clone()
                self.build(path, "x.md")
                self.finish(path)
            self.assertEqual(self.run_wave(session)[1]["status"], "done")

    def test_the_script_reaches_a_sandbox_as_a_command_that_writes_it(self):
        given, wave = swarm.with_sources_script(self.row, self.manifest)
        self.assertEqual((self.row["allow"], self.manifest["prepare"]), (["Bash(true)"], ["make ready"]))
        copy = os.path.join(self.dir, "copy.py")
        subprocess.run(["sh", "-c", wave["prepare"][-1].replace(swarm.SOURCES_COPY, copy)], check=True)
        with open(copy, encoding="utf-8") as fh, open(sources.__file__, encoding="utf-8") as real:
            self.assertEqual(fh.read(), real.read())
        self.assertEqual(given["allow"][-1], f"Bash(python3 {swarm.SOURCES_COPY} *)")


if __name__ == "__main__":
    unittest.main()
