"""The runner's own judgments, with no session started: what a row's log records, a row's
verdict from its report, and a row whose runner died."""
import asyncio
import calendar
import dataclasses
import http.client
import io
import itertools
import json
import os
import re
import shlex
import subprocess
import sys
import tempfile
import time
import types
import unittest
import urllib.error
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "skills", "code", "scripts"))

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import swarm  # noqa: E402
from test_clearing import old_git  # noqa: E402
from settings_file import NO_SETTINGS, labs_env, settings_env  # noqa: E402
from manifest import mark_interrupted, read_state, ready, write_state  # noqa: E402
from teams import ROLES  # noqa: E402

def setUpModule():
    # No test reaches the lab, whatever the environment running the tests has set.
    environment = mock.patch.dict(os.environ)
    environment.start()
    unittest.addModuleCleanup(environment.stop)
    os.environ.pop("OP_SERVICE_ACCOUNT_TOKEN", None)
    os.environ.update(labs_env(cloudflare=None))
    # Nor the working folders of the machine running them.
    home = tempfile.TemporaryDirectory()
    unittest.addModuleCleanup(home.cleanup)
    os.environ["LAB_LOCAL_HOME"] = home.name


def report(*checks):
    return {"outcome": "done", "summary": "", "files_changed": [], "contract_requests": [], "blockers": [],
            "checks": [{"command": c, "result": r, "output": "", "when": w} for c, r, w in checks]}


def fake_lab(results, calls=None):
    """A stand-in for run_lab that answers each call with the next (cost, denials) of `results`, as a new
    session each time: s1, s2 and so on. Each call's (row, role, prompt) goes into `calls`."""
    queue = iter(enumerate(results, 1))

    async def run_lab(row, role, prompt, log, manifest):
        if calls is not None:
            calls.append((row, role, prompt))
        n, (cost, denials) = next(queue)
        return {"session_id": f"s{n}", "cost_usd": cost, "denials": denials, "report": report(), "status": "done"}

    return run_lab


class Verdict(unittest.TestCase):
    def test_a_failure_before_the_change_and_a_pass_after_it_is_done(self):
        got = swarm.verdict(report(("pnpm test", "fail", "baseline"), ("pnpm test", "pass", "final")))
        self.assertEqual(got, {"status": "done"})

    def test_a_final_failure_fails_the_row(self):
        got = swarm.verdict(report(("pnpm test", "pass", "baseline"), ("pnpm test", "fail", "final")))
        self.assertEqual(got["status"], "failed")
        self.assertIn("pnpm test", got["reason"])

    def test_a_final_check_the_sandbox_could_not_run_leaves_a_finished_row_partial_and_names_it(self):
        got = swarm.verdict(report(("pnpm test", "pass", "final"), ("pnpm e2e", "not_run", "final"),
                                   ("pnpm lint", "not_run", "baseline")))
        self.assertEqual(got["status"], "partial")
        self.assertEqual(got["not_run"], ["pnpm e2e"])
        self.assertIn("could not run in its sandbox: pnpm e2e", got["reason"])

    def test_a_check_that_ran_and_failed_still_fails_the_row_beside_one_that_could_not_run(self):
        got = swarm.verdict(report(("pnpm test", "fail", "final"), ("pnpm e2e", "not_run", "final")))
        self.assertEqual(got["status"], "failed")
        self.assertNotIn("not_run", got)

    def test_a_row_that_reports_partial_itself_is_not_waiting_only_on_checks(self):
        got = swarm.verdict({**report(("pnpm e2e", "not_run", "final")), "outcome": "partial"})
        self.assertEqual(got["status"], "partial")
        self.assertNotIn("not_run", got)

    def test_a_check_with_no_when_counts_as_final(self):
        checks = [{"command": "pnpm test", "result": "fail", "output": ""}]
        self.assertEqual(swarm.verdict({**report(), "checks": checks})["status"], "failed")


class Interrupted(unittest.TestCase):
    def test_a_row_whose_runner_died_is_interrupted_and_ready_and_a_live_one_is_not(self):
        gone = subprocess.Popen([sys.executable, "-c", "pass"])
        gone.wait()
        rows = [{"id": "dead"}, {"id": "live"}, {"id": "old"}, {"id": "next", "after": ["live"]}]
        with tempfile.TemporaryDirectory() as d:
            write_state(d, {
                "dead": {"status": "running", "pid": gone.pid},
                "live": {"status": "running", "pid": os.getpid()},
                "old": {"status": "running"},  # from a runner that recorded no pid
            })
            state = mark_interrupted(d)
            self.assertEqual(read_state(d), state)
        self.assertEqual({k: v["status"] for k, v in state.items()},
                         {"dead": "interrupted", "live": "running", "old": "interrupted"})
        self.assertIn(str(gone.pid), state["dead"]["reason"])
        self.assertEqual(ready(rows, state, {}), ["dead", "old"])


class Ledger(unittest.TestCase):
    def test_a_row_with_one_fix_round_leaves_two_lines_each_with_its_own_sessions_seconds_and_cost(self):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "brief.md"), "w") as fh:
                fh.write("Check it.")
            row = {"id": "V", "role": "verifier", "lab": "node", "worktree": d, "brief": "brief.md", "est_hours": 1.5}
            manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "main"}
            home = os.path.join(d, "home", "ledger.jsonl")
            clock = mock.Mock(wraps=time)
            clock.monotonic.side_effect = [100, 103, 200, 207]  # run_row reads it twice a session
            state = {}
            with (mock.patch.object(swarm, "run_lab", fake_lab([(0.5, 0), (0.25, 1)])),
                  mock.patch.object(swarm, "time", clock), mock.patch.dict(os.environ, {"SWARM_LEDGER": home})):
                lock = asyncio.Lock()

                async def both():
                    await swarm.run_row(row, manifest, d, state, lock)
                    await swarm.run_row(row, manifest, d, state, lock, review="fix it")

                asyncio.run(both())
            kept = [swarm.ledger.read(p) for p in (os.path.join(d, "state", "ledger.jsonl"), home)]
            saved = read_state(os.path.join(d, "state"))
        for lines in kept:
            self.assertEqual(len(lines), 2)
            self.assertEqual([(x["seconds"], x["cost_usd"]) for x in lines], [(3, 0.5), (7, 0.25)])
            self.assertEqual([x["denials"] for x in lines], [0, 1])
            for x in lines:
                # The record's line names the one harness: the lab keeps it as a column.
                self.assertEqual((x["repo"], x["swarm"], x["row"], x["role"], x["model"], x["harness"]),
                                 (d, "w", "V", "verifier", "cloudflare-ai-gateway/claude-sonnet-5-5", "pi"))
                self.assertEqual((x["runs_in"], x["est_hours"], x["status"]), ("cloudflare", 1.5, "done"))
            # The fix round is a session of its own, under its own id.
            self.assertEqual([x["session"] for x in lines], ["s1", "s2"])
        self.assertAlmostEqual(saved["V"]["cost_usd"], 0.75)
        self.assertEqual(saved["V"]["fix_rounds"], 1)
        self.assertEqual(saved["V"]["session_id"], "s2")  # the last session's

    def test_a_row_that_never_reached_the_lab_has_a_session_on_its_line(self):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "brief.md"), "w") as fh:
                fh.write("Check it.")
            row = {"id": "X", "role": "verifier", "lab": "node", "worktree": d, "brief": "brief.md"}
            manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "main"}
            # No lab in the settings: run_lab answers failed before any session starts, with no session id.
            with mock.patch.dict(os.environ, {"SWARM_LEDGER": os.path.join(d, "home", "ledger.jsonl")}):
                status = asyncio.run(swarm.run_row(row, manifest, d, {}, asyncio.Lock()))
            [line] = swarm.ledger.read(os.path.join(d, "state", "ledger.jsonl"))
        self.assertEqual(status, "failed")
        self.assertEqual(line["session"], f"{d}/w/X/{line['started']}")
        self.assertEqual(line["denials"], None)


def entry(repo, swarm_name, row, role, seconds, cost, est):
    return {"repo": repo, "swarm": swarm_name, "row": row, "role": role, "est_hours": est,
            "seconds": seconds, "cost_usd": cost, "status": "done"}


# Twelve sessions over nine rows, two repositories and two roles. Hours are seconds / 3600.
FIXTURE = [
    entry("a/x", "s1", "A1", "builder", 3600, 1.00, 2),
    entry("a/x", "s1", "A1", "builder", 1800, 0.50, 2),      # A1's fix round: 1.5 h, $1.50
    entry("a/x", "s1", "A2", "builder", 7200, 3.00, 2),      # 2 h, $3.00
    entry("a/x", "s1", "A3", "builder", 1800, 0.50, None),   # 0.5 h, $0.50, no estimate
    entry("a/x", "s1", "A4", "verifier", 900, 0.20, 0.5),    # 0.25 h, $0.20
    entry("b/y", "s2", "B1", "builder", 5400, 2.00, 1),      # 1.5 h, $2.00
    entry("b/y", "s2", "B2", "builder", 3600, 1.00, 1),      # 1 h, $1.00
    entry("b/y", "s2", "B3", "verifier", 1800, 0.40, None),  # 0.5 h, $0.40, no estimate
    entry("b/y", "s2", "B4", "verifier", 3600, 0.80, 1),
    entry("b/y", "s2", "B4", "verifier", 1800, 0.30, 1),     # B4's fix round: 1.5 h, $1.10
    entry("b/y", "s2", "B5", "builder", 7200, 3.00, 3),
    entry("b/y", "s2", "B5", "builder", 1800, 1.00, 3),      # B5's fix round: 2.5 h, $4.00
]


def run_main(*argv, **env):
    out = io.StringIO()
    with mock.patch.object(sys, "argv", ["swarm.py", *argv]), mock.patch.dict(os.environ, env), \
            mock.patch.object(sys, "stdout", out):
        code = swarm.main()
    return code, out.getvalue()


class CommandLine(unittest.TestCase):
    """Every command, as it is typed: a function that works and a command that does not reach it is a command that fails."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        d = self.dir = folder.name
        origin, self.repo = os.path.join(d, "github.com", "o", "r.git"), os.path.join(d, "repo")
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", origin], check=True)
        subprocess.run(["git", "clone", "-q", origin, self.repo], check=True, capture_output=True)
        write_text(os.path.join(self.repo, "PLAN-p.md"), LANDING_PLAN)
        git_in(self.repo, "add", ".")
        git_in(self.repo, "commit", "-qm", "base")
        git_in(self.repo, "push", "-q", "origin", "HEAD:main")
        git_in(self.repo, "fetch", "-q")
        write_text(os.path.join(d, "brief.md"), "Look.")
        self.manifest, self.state = os.path.join(d, "wave.json"), os.path.join(d, "state")
        write_json(self.manifest, {"swarm": "s", "repo": self.repo, "plan": "PLAN-p.md", "base": "origin/main", "state_dir": "state",
                                   "rows": [{"id": "V", "role": "verifier", "credentials": "subscription", "lab": "claude-cloud",
                                             "worktree": self.repo, "brief": "brief.md"}]})
        head = git_in(self.repo, "rev-parse", "HEAD").strip()
        write_state(self.state, {"V": {"status": "partial", "role": "verifier", "start_commit": head, "not_run": ["make"], "model": "m",
                                       "cloud": {"name": "V-1", "branch": "b"}}})
        self.head = head

    def test_every_command_is_reached_as_it_is_typed(self):
        plan = os.path.join(self.repo, "PLAN-p.md")
        m, message = self.manifest, os.path.join(self.dir, "brief.md")
        typed = {
            "setup": ([self.repo], 1), "roles": ([], 0), "labs": ([], 0), "check": ([m], 0), "run": ([m, "--only", "V"], 7), "fix": ([m, "V", message], 7),
            "session": ([m, "V", "session_1"], 0), "estimate": ([], 0), "record": ([m], 0), "status": ([m], 0), "clean": ([m], 1), "folder": ([plan], 0),
            "lasso": ([self.state], 0), "ask": ([self.state, "k", "Which?"], 0), "answer": ([self.state, "k", "This."], 0), "items": ([plan, "1"], 1),
            "lint-plan": ([plan], None), "ci-commands": ([self.repo], 0), "sweep-plan": ([plan, self.repo], 0),
            "checked": ([m, "V", "make", "--where", "ci", "--commit", self.head], 0),
            "overrule": ([m, "0" * 16, "--by", "Sam", "--because", "They said so."], 1), "stack": ([m], 0), "land": ([m], 1),
        }
        with open(swarm.__file__, encoding="utf-8") as fh:
            named = set(re.findall(r'add_parser\("([\w-]+)"\)', fh.read())) | {"ask", "answer"}
        self.assertEqual(named, set(typed), "a command with no test here")

        async def seven(*_, **__):
            return 7

        env = {**settings_env({"name": "Sam", "runs_in": "claude-cloud"}), "SWARM_LEDGER": os.path.join(self.dir, "home.jsonl"), "LAB_LOCAL_HOME": self.dir}
        for command, (argv, expected) in typed.items():
            with self.subTest(command), mock.patch.object(swarm, "run", seven), mock.patch.object(swarm, "fix", seven), \
                    mock.patch.object(swarm.set_up, "missing_here", lambda: [("git", "get it")]), mock.patch.object(sys, "stderr", io.StringIO()) as said:
                code, out = run_main(command, *argv, **env)
                self.assertTrue(expected is None or code == expected, (code, out, said.getvalue()))
        with mock.patch.object(sys, "stderr", io.StringIO()):
            self.assertEqual(run_main("stack", m, "--list", **env)[0], 0)

    def test_the_owner_clears_a_version_and_the_branch_is_asked_from_the_command_line(self):
        entry = {"id": "S1", "address": "https://example.com/a", "read": "2026-12-25", "passage": "Five."}
        write_text(os.path.join(self.repo, "x.md"), "It costs $5 [S1].\n")
        write_json(os.path.join(self.repo, "x.sources.json"), [entry])
        git_in(self.repo, "add", ".")
        git_in(self.repo, "commit", "-qm", "x")
        env = settings_env({"name": "Sam", "runs_in": "claude-cloud"})
        swarm.clearing.take_report(self.state, self.repo, "origin/main", "HEAD", "K", "s", {"outcome": "done", "checks": [
            {"command": "1. It costs $5 [S1].", "result": "pass", "output": "x", "when": "final"},
            {"command": "The price is wrong", "result": "fail", "output": "x", "when": "final"}]})
        here = os.getcwd()
        os.makedirs(os.path.join(self.repo, "sub"))
        os.chdir(os.path.join(self.repo, "sub"))  # From any folder of it.
        self.addCleanup(os.chdir, here)
        code, text = run_main("stack", self.manifest, "--check", **env)
        self.assertEqual(code, 1, text)
        version = re.search(r"`overrule` (\w+)", text).group(1)
        self.assertEqual(run_main("overrule", self.manifest, version, "--by", "Sam", "--because", "Yes, in the chat.", **env)[0], 0)
        self.assertEqual(run_main("stack", self.manifest, "--check", **env)[0], 0)


class LandForReal(unittest.TestCase):
    """`land` on real repositories, with only GitHub played: what is on the base may change at any step."""

    ENTRY = {"id": "S1", "address": "https://example.com/a", "read": "2026-12-25", "passage": "x"}
    LINES = "\n\n".join(f"Line {n} [S1]." for n in range(9)) + "\n"

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        d = folder.name
        origin, self.repo, self.main = os.path.join(d, "origin.git"), os.path.join(d, "repo"), os.path.join(d, "main")
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", origin], check=True)
        for path in (self.repo, self.main):
            subprocess.run(["git", "clone", "-q", origin, path], check=True, capture_output=True)
        self.push(self.main, {"x.md": self.LINES, "x.sources.json": json.dumps([self.ENTRY]), "PLAN-p.md": LANDING_PLAN, "code.txt": "one\n"})
        self.state, self.manifest = os.path.join(d, "state"), os.path.join(d, "wave.json")
        write_json(self.manifest, {"swarm": "s", "repo": self.repo, "plan": "PLAN-p.md", "base": "origin/main", "state_dir": "state",
                                   "rows": [{"id": "A", "role": "builder", "worktree": os.path.join(d, "rows", "a"), "owns": ["x.*"]}]})
        git_in(self.repo, "fetch", "-q")
        self.wave = os.path.join(d, "rows", "swarm-p-wave")
        git_in(self.repo, "worktree", "add", "-q", "-b", "swarm/p-wave", self.wave, "origin/main")
        self.commit(self.wave, {"x.md": self.LINES.replace("Line 0", "Ours")})
        self.clear(self.wave)
        self.at, self.merged, self.args = {}, False, []

    def commit(self, tree, files):
        for name, text in files.items():
            write_text(os.path.join(tree, name), text)
        git_in(tree, "add", "-A")
        git_in(tree, "commit", "-qm", "work")

    def push(self, tree, files):
        self.commit(tree, files)
        git_in(tree, "push", "-q", "origin", "HEAD:main")

    def clear(self, tree):
        """A checker passes the document as `tree` has it."""
        with open(os.path.join(tree, "x.md"), encoding="utf-8") as fh:
            claims = [c for c, _ in swarm.clearing.sources.claims(fh.read())]
        self.assertIsNone(swarm.clearing.take_report(self.state, tree, "origin/main", "HEAD", "K", "s", {"outcome": "done", "checks": [
            {"command": f"{n}. {c}", "result": "pass", "output": "x", "when": "final"} for n, c in enumerate(claims, 1)]}))

    def gh(self, cwd, *args):
        """GitHub: `self.at` says what happens elsewhere as it is asked for the checks, or as it merges."""
        def done(text=""):
            return subprocess.CompletedProcess([], 0, text, "")

        if args[:2] == ("pr", "list"):
            return done("1" if args[5] == ("merged" if self.merged else "open") else "")
        if args[:2] == ("pr", "merge"):
            self.args = args
            self.at.pop("merge", lambda: None)()
            git_in(self.main, "pull", "-q", "origin", "main")
            git_in(self.main, "fetch", "-q", "origin", "swarm/p-wave")
            git_in(self.main, "merge", "-q", "--no-edit", "FETCH_HEAD")
            git_in(self.main, "push", "-q", "origin", "HEAD:main")
            self.merged = True
            return done()
        if args[:2] == ("pr", "checks"):
            return done(json.dumps([{"name": "t", "workflow": "CI", "bucket": "pass"}]))
        if args[4] == "headRefOid,statusCheckRollup":
            self.at.pop("checks", lambda: None)()
            return done(json.dumps({"headRefOid": self.head(), "statusCheckRollup": [{"name": "t"}]}))
        return done(self.head() if args[4] == "headRefOid" else "MERGED" if self.merged else "OPEN")

    def head(self):
        return git_in(self.main, "ls-remote", "origin", "swarm/p-wave").split()[0]

    def land(self, *more):
        env = settings_env({"name": "Sam", "runs_in": "claude-cloud"})
        clock = itertools.count(0, swarm.landing.SETTLED_SECONDS)
        with mock.patch.multiple(swarm.landing, gh=self.gh, command=lambda cwd, argv: self.gh(cwd, "pr", "merge"),
                                 now=lambda: next(clock), sleep=lambda seconds: None):
            return run_main("land", self.manifest, *more, **env)

    def theirs(self):
        git_in(self.main, "pull", "-q", "origin", "main")
        self.push(self.main, {"x.md": self.LINES.replace("Line 8", "Theirs")})

    def test_it_lands_what_was_checked(self):
        self.at["checks"] = lambda: self.push(self.main, {"code.txt": "two\n"})  # Nothing to do with the document.
        code, text = self.land()
        self.assertEqual((code, self.merged), (0, True), text)
        self.assertIn("landed the wave", text)

    def test_the_base_that_moves_while_ci_runs_is_asked_about_before_it_lands(self):
        self.at["checks"] = self.theirs
        code, text = self.land()
        self.assertEqual((code, self.merged), (1, False), text)
        self.assertIn("merged with the base, x.md: no checker has passed it", text)
        # The way out that is printed.
        git_in(self.wave, "merge", "-q", "--no-edit", "origin/main")
        self.clear(self.wave)
        code, text = self.land()
        self.assertEqual((code, self.merged), (0, True), text)

    def test_the_base_that_moves_while_the_landing_command_waits_is_said_after(self):
        for more in ((), ("--with", "land it")):
            with self.subTest(more):
                self.setUp()
                self.at["merge"] = self.theirs
                code, text = self.land(*more)
                self.assertEqual((code, self.merged), (1, True), text)
                self.assertIn("landed, and x.md reads on origin/main as no checker passed it", text)
                self.assertTrue(os.path.isdir(self.wave))

    def test_a_branch_somebody_else_pushed_to_while_ci_ran_does_not_land(self):
        def pushed():
            git_in(self.main, "fetch", "-q", "origin", "swarm/p-wave")
            git_in(self.main, "switch", "-q", "-C", "theirs", "FETCH_HEAD")
            self.commit(self.main, {"x.md": "False [S1].\n"})
            git_in(self.main, "push", "-q", "origin", "HEAD:swarm/p-wave")
            git_in(self.main, "switch", "-q", "main")

        real = swarm.landing.wait_for_checks

        def waited(*args, **more):
            found = real(*args, **more)
            pushed()
            return found

        with mock.patch.object(swarm.landing, "wait_for_checks", waited):
            code, text = self.land()
        self.assertEqual((code, self.merged), (1, False), text)
        self.assertIn("is not at the commit that was asked about", text)

    def test_a_researchers_row_with_another_file_in_it_is_passed_over(self):
        start = git_in(self.wave, "rev-parse", "origin/main").strip()
        self.commit(self.wave, {"code.txt": "ours\n"})
        for role, lands in (("builder", 1), ("researcher", 0)):
            row = {"id": "R", "role": role, "worktree": self.wave, "owns": ["x.*"]}
            with self.subTest(role), mock.patch.object(sys, "stdout", io.StringIO()) as said:
                found = swarm.landing.landing_rows({"base": "origin/main", "rows": [row]}, {"R": {"status": "done", "start_commit": start}}, self.state)
                self.assertEqual(len(found), lands, said.getvalue())
                self.assertEqual("code.txt: a researcher's row changes only the document" in said.getvalue(), not lands, said.getvalue())

    def test_a_git_too_old_to_merge_the_two(self):
        plain = lambda: git_in(self.wave, "reset", "-q", "--hard", "origin/main") or self.commit(self.wave, {"code.txt": "ours\n"})  # noqa: E731
        moves = lambda: self.push(self.main, {"other.txt": "x\n"})  # noqa: E731
        for name, start, at, lands in (
                ("a wave with no researched document", plain, {}, True),
                ("one, and the base moved during CI", plain, {"checks": moves}, True),
                ("one, and the base moved as it landed", plain, {"merge": moves}, True),
                ("a document, and the base stood still", lambda: None, {}, True),
                ("a document, and the base moved as it landed", lambda: None, {"merge": moves}, True),
                ("a document, and the base moved during CI", lambda: None, {"checks": moves}, False)):
            with self.subTest(name), old_git():
                self.setUp()
                start()
                self.at = at
                code, text = self.land()
                self.assertEqual((code, self.merged, os.path.isdir(self.wave)), (0, True, False) if lands else (1, False, True), text)
                self.assertEqual("git 2.38 or newer is needed" in text, not lands, text)

    def test_the_landing_names_the_commit_it_was_asked_about(self):
        self.land()
        self.assertEqual(self.args[self.args.index("--match-head-commit") + 1], git_in(self.repo, "rev-parse", "origin/swarm/p-wave").strip())


class Payers(unittest.TestCase):
    """What pays for each row, said before a wave runs or lands, so the API credit is never spent unseen."""

    def test_a_wave_on_the_plan_spends_none_of_the_credit(self):
        rows = [{"id": "A", "role": "builder", "lab": "local", "credentials": "subscription"},
                {"id": "J", "role": "judge", "reads": ["/w/A"], "credentials": "subscription", "budget_usd": 3}]
        self.assertEqual(swarm.payers_text(rows).splitlines(),
                         [f"A: Claude plan (subscription), lab local on local, ${swarm.ROLES['builder'].budget_usd:g} cap",
                          "J: Claude plan (subscription), lab host on host, $3 cap",
                          "API credit: none, every row is on the Claude plan"])

    def test_rows_on_the_credit_may_spend_their_caps_and_as_much_again_when_they_escalate(self):
        rows = [{"id": "A", "role": "builder", "lab": "node", "credentials": "gateway", "budget_usd": 4},
                {"id": "B", "role": "builder", "lab": "node-large", "credentials": "gateway", "budget_usd": 5,
                 "escalate": "anthropic/claude-opus-5-5"},
                {"id": "C", "role": "builder", "lab": "local", "credentials": "subscription", "budget_usd": 9}]
        self.assertEqual(swarm.payers_text(rows).splitlines()[-1], "API credit: up to $14, for A, B")

    def test_land_says_what_each_row_ran_on_and_what_the_credit_paid(self):
        manifest = {"rows": [{"id": "A"}, {"id": "B"}, {"id": "C"}]}
        state = {"A": {"auth": "subscription", "cost_usd": 1.5}, "B": {"auth": "gateway", "cost_usd": 0.25}}
        self.assertEqual(swarm.spent_text(manifest, state).splitlines(),
                         ["A: Claude plan (subscription), $1.50", "B: API credit (gateway), $0.25",
                          "API credit spent: $0.25"])
        self.assertEqual(swarm.spent_text(manifest, {"A": state["A"]}).splitlines()[-1], "API credit spent: none")
        self.assertIn("A: Claude plan (subscription), cost not recorded", swarm.spent_text(manifest, {"A": {"auth": "subscription"}}))


class Estimate(unittest.TestCase):
    def test_a_fixture_ledger_of_twelve_lines_is_twelve_lines(self):
        self.assertEqual(len(FIXTURE), 12)

    def test_estimate_prints_the_median_and_80th_percentile_by_role(self):
        text = swarm.ledger.estimate_text(FIXTURE).splitlines()
        # builder, 6 rows. Hours sorted 0.5 1 1.5 1.5 2 2.5: rank ceil(3)=3 -> 1.50, rank ceil(4.8)=5 -> 2.00.
        # Cost sorted 0.5 1 1.5 2 3 4: rank 3 -> $1.50, rank 5 -> $3.00.
        self.assertIn("| builder | 6 | 1.50 | 2.00 | $1.50 | $3.00 |", text)
        # verifier, 3 rows. Hours 0.25 0.5 1.5: rank ceil(1.5)=2 -> 0.50, rank ceil(2.4)=3 -> 1.50.
        # Cost 0.2 0.4 1.1: rank 2 -> $0.40, rank 3 -> $1.10.
        self.assertIn("| verifier | 3 | 0.50 | 1.50 | $0.40 | $1.10 |", text)
        # 9 rows run; planned (with an estimate): A1 A2 A4 B1 B2 B4 B5 = 7; 9 / 7 = 1.29 -> 1.3.
        self.assertIn("Rows run: 9. Planned rows: 7. Rows run per planned row: 1.3.", text)

    def test_estimate_for_one_repository_counts_only_its_rows(self):
        text = swarm.ledger.estimate_text(FIXTURE, repo="a/x").splitlines()
        self.assertIn("in a/x", text[0])
        # builder in a/x: hours 0.5 1.5 2 -> rank 2 = 1.50, rank ceil(2.4)=3 = 2.00; cost 0.5 1.5 3 -> $1.50, $3.00.
        self.assertIn("| builder | 3 | 1.50 | 2.00 | $1.50 | $3.00 |", text)
        # verifier in a/x: one row, 0.25 h and $0.20 at every percentile.
        self.assertIn("| verifier | 1 | 0.25 | 0.25 | $0.20 | $0.20 |", text)
        # 4 rows run, planned A1 A2 A4 = 3; 4 / 3 = 1.33 -> 1.3.
        self.assertIn("Rows run: 4. Planned rows: 3. Rows run per planned row: 1.3.", text)

    def test_swarm_estimate_prints_it_from_the_home_ledger(self):
        with tempfile.TemporaryDirectory() as d:
            home = os.path.join(d, "ledger.jsonl")
            for line in FIXTURE:
                swarm.ledger.append(home, line)
            code, text = run_main("estimate", SWARM_LEDGER=home)
            code_repo, text_repo = run_main("estimate", "--repo", "a/x", SWARM_LEDGER=home)
        self.assertEqual((code, code_repo), (0, 0))
        self.assertIn("| builder | 6 | 1.50 | 2.00 | $1.50 | $3.00 |", text.splitlines())
        self.assertIn("| builder | 3 | 1.50 | 2.00 | $1.50 | $3.00 |", text_repo.splitlines())


class Record(unittest.TestCase):
    ROWS = [
        # Row, role, estimated, taken (hours), fix rounds. A1 is the one row with a fix round in STATE.json.
        "| A1 | | builder | 2 | 1.50 | 1 | | |",
        "| A2 | | builder | 2 | 2.00 | 0 | | |",
        "| A3 | | builder |  | 0.50 | 0 | | |",
        "| A4 | | verifier | 0.5 | 0.25 | 0 | | |",
        "| B1 | | builder | 1 | 1.50 | 0 | | |",
        "| B2 | | builder | 1 | 1.00 | 0 | | |",
        "| B3 | | verifier |  | 0.50 | 0 | | |",
        "| B4 | | verifier | 1 | 1.50 | 0 | | |",
        "| B5 | | builder | 3 | 2.50 | 0 | | |",
    ]
    # Estimated, over the 7 rows with an estimate: 2 + 2 + 0.5 + 1 + 1 + 1 + 3 = 10.5.
    # Taken on those rows: 1.5 + 2 + 0.25 + 1.5 + 1 + 1.5 + 2.5 = 10.25. 10.5 / 10.25 = 1.02 -> 1.0.
    RATIO = ("Estimated against taken: 10.50 hours estimated and 10.25 taken "
             "by the 7 rows with an estimate, a ratio of 1.0.")
    # Builders 1.00 + 0.50 + 3.00 + 0.50 + 2.00 + 1.00 + 3.00 + 1.00 = 12.00; verifiers 0.20 + 0.40 + 0.80 + 0.30 = 1.70.
    COST = ["Building: $12.00", "Reviews: $0.00", "Gates: $1.70"]

    def test_record_text_has_a_row_per_row_with_estimated_against_taken(self):
        text = swarm.ledger.record_text(FIXTURE, {"A1": {"fix_rounds": 1}}, swarm.kind).splitlines()
        self.assertTrue(text[0].startswith("| Row | Structure | Role | Hours estimated | Hours taken | Fix rounds"))
        self.assertEqual(text[2:2 + len(self.ROWS)], self.ROWS)
        self.assertEqual(text[-5:], [self.RATIO, "", *self.COST])

    def test_record_gives_building_reviews_and_gates_apart_in_dollars(self):
        lines = [entry("a/x", "s", "P", "plan-reviewer", 60, 0.25, None),
                 entry("a/x", "s", "P", "plan-reviewer", 60, 0.5, None),     # a second round
                 entry("a/x", "s", "B", "builder-strong", 60, 1.0, 0.3),
                 entry("a/x", "s", "E", "explorer", 60, 0.25, None),         # writes, thrown away: building
                 entry("a/x", "s", "G", "verifier-outside", 60, 2.0, None),
                 entry("a/x", "s", "H", "verifier", 60, None, None),         # no cost reported
                 entry("a/x", "s", "J", "judge", 60, 9.0, None)]             # neither
        text = swarm.ledger.record_text(lines, {}, swarm.kind).splitlines()
        self.assertEqual(text[-3:], ["Building: $1.25", "Reviews: $0.75", "Gates: $2.00"])

    def test_swarm_record_prints_the_table_from_the_wave_state_folder(self):
        with tempfile.TemporaryDirectory() as d:
            state_dir = os.path.join(d, "state")
            for line in FIXTURE:
                swarm.ledger.append(os.path.join(state_dir, "ledger.jsonl"), line)
            write_state(state_dir, {"A1": {"status": "done", "fix_rounds": 1}})
            path = os.path.join(d, "manifest.json")
            with open(path, "w") as fh:
                json.dump({"state_dir": "state"}, fh)
            code, text = run_main("record", path)
        lines = text.splitlines()
        self.assertEqual(code, 0)
        self.assertEqual(lines[2:2 + len(self.ROWS)], self.ROWS)
        self.assertEqual(lines[-5:], [self.RATIO, "", *self.COST])


def write_json(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(value, fh)


def write_text(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


class Status(unittest.TestCase):
    STARTED = "2026-12-07T10:00:00+0000"

    def fixture(self, d):
        manifest = {"rows": [{"id": "A", "role": "builder"}, {"id": "B", "role": "verifier"},
                             {"id": "C", "role": "builder"}]}
        started = calendar.timegm(time.strptime("2026-12-07T10:00:00", "%Y-%m-%dT%H:%M:%S"))
        state = {"A": {"status": "running", "started": self.STARTED, "cost_usd": 0.5, "denials": 0},
                 "B": {"status": "done", "seconds": 3725, "cost_usd": 1.25, "denials": 7}}
        write_text(os.path.join(d, "rows", "A.log"),
                   "text thinking about it\ntool Read {\"file_path\": \"/w/a.txt\"}\n"
                   "tool Bash {\"command\": \"ls\"}\ndenied Bash rm -rf x\n")
        write_text(os.path.join(d, "rows", "B.log"),
                   "tool Read {\"file_path\": \"/w/a.txt\"}\n"
                   "tool Bash {\"command\": \"" + "x" * 300 + "\"}\n")
        return manifest, state, started + 125

    def line_of(self, text, row_id):
        found = [x for x in text.splitlines() if x.startswith(row_id + " ")]
        self.assertEqual(len(found), 1, text)
        return found[0]

    def test_status_shows_each_rows_state_elapsed_last_tool_call_cost_and_denials(self):
        with tempfile.TemporaryDirectory() as d:
            manifest, state, now = self.fixture(d)
            text = swarm.status_text(manifest, state, d, now, 100)
        a, b, c = (self.line_of(text, i) for i in "ABC")
        self.assertIn("running", a)
        self.assertIn("0:02:05", a)
        self.assertIn("$0.50", a)
        self.assertIn('Bash {"command": "ls"}', a)
        self.assertNotIn("Read", a)
        self.assertNotIn("tool Bash", a)
        self.assertNotIn("denied", a)
        self.assertIn("done", b)
        self.assertIn("1:02:05", b)
        self.assertIn("$1.25", b)
        self.assertIn("7", b.split())
        self.assertIn("waiting", c)

    def test_a_long_tool_call_is_cut_so_the_line_fits_the_width(self):
        with tempfile.TemporaryDirectory() as d:
            manifest, state, now = self.fixture(d)
            text = swarm.status_text(manifest, state, d, now, 100)
        b = self.line_of(text, "B")
        self.assertLessEqual(len(b), 100)
        self.assertIn("Bash", b)
        self.assertNotIn("x" * 200, b)

    def test_status_reads_a_running_row_whose_runner_is_dead_as_interrupted(self):
        gone = subprocess.Popen([sys.executable, "-c", "pass"])
        gone.wait()
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "manifest.json")
            write_json(path, {"state_dir": "state", "rows": [{"id": "A", "role": "builder"}]})
            write_state(os.path.join(d, "state"), {"A": {"status": "running", "pid": gone.pid,
                                                         "started": self.STARTED}})
            code, text = run_main("status", path)
        self.assertEqual(code, 0)
        self.assertIn("interrupted", text)
        self.assertNotIn("running", text)


def git_in(cwd, *args):
    done = subprocess.run(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com",
                           "-c", "commit.gpgsign=false", *args], capture_output=True, text=True)
    assert done.returncode == 0, f"git {args}: {done.stderr}"
    return done.stdout


class Clean(unittest.TestCase):
    def test_a_merged_rows_worktree_and_branch_are_removed_and_the_others_are_kept_and_named(self):
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            origin, repo = os.path.join(d, "origin.git"), os.path.join(d, "repo")
            subprocess.run(["git", "init", "--bare", "-b", "main", origin], capture_output=True, check=True)
            subprocess.run(["git", "init", "-b", "main", repo], capture_output=True, check=True)
            git_in(repo, "remote", "add", "origin", origin)
            write_text(os.path.join(repo, "base.txt"), "base\n")
            git_in(repo, "add", ".")
            git_in(repo, "commit", "-m", "base")
            git_in(repo, "push", "-u", "origin", "main")

            def tree(name, branch=True):
                path = os.path.join(d, "wt-" + name)
                if branch:
                    git_in(repo, "worktree", "add", "-b", name, path)
                else:
                    git_in(repo, "worktree", "add", "--detach", path, "main")
                return path

            merged = tree("merged")
            write_text(os.path.join(merged, "m.txt"), "m\n")
            git_in(merged, "add", ".")
            git_in(merged, "commit", "-m", "m")
            git_in(repo, "merge", "--no-ff", "-m", "merge m", "merged")
            git_in(repo, "push", "origin", "main")
            unmerged = tree("unmerged")
            write_text(os.path.join(unmerged, "u.txt"), "u\n")
            git_in(unmerged, "add", ".")
            git_in(unmerged, "commit", "-m", "u")
            dirty = tree("dirty")
            write_text(os.path.join(dirty, "scratch.txt"), "wip\n")
            detached = tree("detached", branch=False)
            # Neither has a commit of its own, so each branch is an ancestor of main and reads as merged.
            unstarted = tree("unstarted")
            empty = tree("empty")
            start = git_in(repo, "rev-parse", "main").strip()

            rows = [{"id": n, "role": "builder", "worktree": p} for n, p in
                    [("merged", merged), ("unmerged", unmerged), ("dirty", dirty),
                     ("detached", detached), ("unstarted", unstarted), ("empty", empty)]]
            path = os.path.join(d, "manifest.json")
            # `base` is main, which now holds the merged row's commit: its commits are counted from start_commit.
            write_json(path, {"repo": repo, "swarm": "s", "base": "main", "state_dir": "state", "rows": rows})
            first = git_in(repo, "rev-parse", "merged~1").strip()
            ran = {"status": "done"}
            write_state(os.path.join(d, "state"), {
                "merged": {**ran, "start_commit": first}, "unmerged": {**ran, "start_commit": first},
                "dirty": {**ran, "start_commit": start}, "detached": ran, "empty": {**ran, "start_commit": start}})
            code, text = run_main("clean", path)
            lines = text.splitlines()
            branches = git_in(repo, "branch", "--list").split()
            self.assertEqual(code, 0, text)
            self.assertFalse(os.path.exists(merged))
            self.assertNotIn("merged", branches)
            self.assertFalse(os.path.exists(detached))
            self.assertTrue(os.path.isdir(unmerged))
            self.assertIn("unmerged", branches)
            self.assertTrue(os.path.isfile(os.path.join(dirty, "scratch.txt")))
            self.assertTrue(os.path.isdir(unstarted))
            self.assertTrue(os.path.isdir(empty))
            self.assertIn("unstarted", branches)
            self.assertIn("empty", branches)
            by_row = {n: [x for x in lines if x.startswith(f"kept {n}:")]
                      for n in ("unmerged", "dirty", "merged", "unstarted", "empty")}
            self.assertEqual(len(by_row["unstarted"]), 1, text)
            self.assertIn("not started", by_row["unstarted"][0])
            self.assertEqual(len(by_row["empty"]), 1, text)
            self.assertIn("no commits of its own", by_row["empty"][0])
            self.assertEqual(len(by_row["unmerged"]), 1, text)
            self.assertIn("not merged", by_row["unmerged"][0])
            self.assertEqual(len(by_row["dirty"]), 1, text)
            self.assertIn("uncommitted", by_row["dirty"][0])
            self.assertEqual(by_row["merged"], [])


class PlanStillOpen(unittest.TestCase):
    """A cleanup removed a worktree while its plan waited on a gate."""

    def plan(self, d, wave_state, gate_state=None):
        repo = os.path.join(d, "repo")
        subprocess.run(["git", "init", "-b", "main", repo], capture_output=True, check=True)
        write_text(os.path.join(repo, "base.txt"), "base\n")
        git_in(repo, "add", ".")
        git_in(repo, "commit", "-m", "base")
        landed = os.path.join(d, "wt-landed")
        git_in(repo, "worktree", "add", "--detach", landed, "main")
        folder = os.path.join(d, "folder")
        wave = os.path.join(folder, "wave-1.json")
        write_json(wave, {"repo": repo, "swarm": "s", "base": "main", "state_dir": "state",
                          "rows": [{"id": "A", "role": "builder", "worktree": landed}]})
        write_json(os.path.join(folder, "gate-1.json"), {"repo": repo, "swarm": "s-gate", "base": "main",
                   "state_dir": "state-gate", "rows": [{"id": "G", "role": "verifier", "worktree": landed}]})
        write_state(os.path.join(folder, "state"), {"A": wave_state})
        if gate_state is not None:
            write_state(os.path.join(folder, "state-gate"), {"G": gate_state})
        return wave, landed

    def test_clean_removes_nothing_while_a_gate_has_not_run(self):
        with tempfile.TemporaryDirectory() as d:
            wave, landed = self.plan(os.path.realpath(d), {"status": "done"})
            with mock.patch.object(swarm, "git_run", wraps=swarm.git_run) as ran, \
                    mock.patch.object(sys, "stderr", io.StringIO()) as err:
                code, _ = run_main("clean", wave)
            text = err.getvalue()
            self.assertEqual(code, 1, text)
            self.assertIn("gate-1.json row G, a gate's, has not run", text)
            self.assertTrue(os.path.isdir(landed))
            self.assertFalse(any("remove" in call.args for call in ran.call_args_list))

    def test_clean_removes_nothing_while_a_row_failed_or_runs(self):
        for status in ("failed", "partial", "running"):
            with self.subTest(status), tempfile.TemporaryDirectory() as d:
                wave, landed = self.plan(os.path.realpath(d), {"status": status, "pid": os.getpid()}, {"status": "done"})
                with mock.patch.object(sys, "stderr", io.StringIO()) as err:
                    code, _ = run_main("clean", wave)
                text = err.getvalue()
                self.assertEqual(code, 1, text)
                self.assertIn(f"wave-1.json row A is {status}", text)
                self.assertTrue(os.path.isdir(landed))

    def test_clean_goes_on_once_every_row_and_gate_ended_done(self):
        with tempfile.TemporaryDirectory() as d:
            wave, landed = self.plan(os.path.realpath(d), {"status": "done"}, {"status": "done"})
            self.assertIsNone(swarm.plan_open(wave))


class WorkingFolder(unittest.TestCase):
    def test_a_plans_folder_is_under_the_swarm_home_by_repository_and_plan(self):
        with tempfile.TemporaryDirectory() as d:
            repo = os.path.join(d, "repo")
            subprocess.run(["git", "init", "-b", "main", repo], capture_output=True, check=True)
            git_in(repo, "remote", "add", "origin", "git@github.com:Acme/Widgets.git")
            plan = os.path.join(repo, "docs", "plans", "PLAN-beta-buyer.md")
            write_text(plan, "# plan\n")
            with mock.patch.dict(os.environ, {"LAB_LOCAL_HOME": os.path.join(d, "home")}):
                code, text = run_main("folder", plan)
            folder = os.path.join(d, "home", "plans", "acme", "widgets", "beta-buyer")
            self.assertEqual((code, text.strip()), (0, folder))
            self.assertTrue(os.path.isdir(folder))

    def test_a_manifest_in_a_linked_worktree_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            repo = os.path.join(d, "repo")
            subprocess.run(["git", "init", "-b", "main", repo], capture_output=True, check=True)
            write_text(os.path.join(repo, "base.txt"), "base\n")
            git_in(repo, "add", ".")
            git_in(repo, "commit", "-m", "base")
            tree = os.path.join(d, "wt")
            git_in(repo, "worktree", "add", "--detach", tree, "main")
            self.assertTrue(swarm.in_linked_worktree(os.path.join(tree)))
            self.assertFalse(swarm.in_linked_worktree(repo))
            self.assertFalse(swarm.in_linked_worktree(d))
            manifest = os.path.join(tree, "scratch", "wave.json")
            write_json(manifest, {"repo": repo, "swarm": "s", "base": "main", "state_dir": "state", "rows": []})
            with self.assertRaises(swarm.ManifestError) as caught:
                swarm.checked(manifest)
            self.assertIn("swarm.py folder", str(caught.exception))


class CleanIntoIntegrationBranch(unittest.TestCase):
    def test_a_row_merged_into_the_manifests_base_not_main_is_removed(self):
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            origin, repo = os.path.join(d, "origin.git"), os.path.join(d, "repo")
            subprocess.run(["git", "init", "--bare", "-b", "main", origin], capture_output=True, check=True)
            subprocess.run(["git", "init", "-b", "main", repo], capture_output=True, check=True)
            git_in(repo, "remote", "add", "origin", origin)
            write_text(os.path.join(repo, "base.txt"), "base\n")
            git_in(repo, "add", ".")
            git_in(repo, "commit", "-m", "base")
            git_in(repo, "push", "-u", "origin", "main")
            git_in(repo, "push", "origin", "main:preview")
            start = git_in(repo, "rev-parse", "main").strip()
            row = os.path.join(d, "wt-row")
            git_in(repo, "worktree", "add", "-b", "row", row, "main")
            write_text(os.path.join(row, "r.txt"), "r\n")
            git_in(row, "add", ".")
            git_in(row, "commit", "-m", "r")
            # The row lands into preview; main never gets it.
            git_in(row, "push", "origin", "row:preview")
            rows = [{"id": "row", "role": "builder", "worktree": row}]
            path = os.path.join(d, "manifest.json")
            write_json(path, {"repo": repo, "swarm": "s", "base": "origin/preview", "state_dir": "state", "rows": rows})
            write_state(os.path.join(d, "state"), {"row": {"status": "done", "start_commit": start}})
            code, text = run_main("clean", path)
            self.assertEqual(code, 0, text)
            self.assertFalse(os.path.exists(row), text)
            self.assertNotIn("row", git_in(repo, "branch", "--list").split())


class StartCommit(unittest.TestCase):
    def test_a_row_records_the_commit_its_first_session_started_from_and_a_fix_round_keeps_it(self):
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(["git", "init", "-b", "main", d], capture_output=True, check=True)
            write_text(os.path.join(d, "brief.md"), "Check it.")
            git_in(d, "add", ".")
            git_in(d, "commit", "-m", "base")
            first = git_in(d, "rev-parse", "HEAD").strip()
            row = {"id": "V", "role": "verifier", "lab": "node", "worktree": d, "brief": "brief.md"}
            manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "main"}
            state = {}
            with (mock.patch.object(swarm, "run_lab", fake_lab([(0.1, 0), (0.1, 0)])),
                  mock.patch.dict(os.environ, {"SWARM_LEDGER": os.path.join(d, "home", "ledger.jsonl")})):
                asyncio.run(swarm.run_row(row, manifest, d, state, asyncio.Lock()))
                write_text(os.path.join(d, "more.txt"), "more\n")
                git_in(d, "add", "more.txt")
                git_in(d, "commit", "-m", "more")
                second = git_in(d, "rev-parse", "HEAD").strip()
                asyncio.run(swarm.run_row(row, manifest, d, state, asyncio.Lock(), review="fix"))
            saved = read_state(os.path.join(d, "state"))
        self.assertEqual(saved["V"]["fix_rounds"], 1)
        self.assertEqual(saved["V"]["start_commit"], first)
        # A lab row's last session, a fix round here, started from where its worktree was by then.
        self.assertEqual(saved["V"]["session_commit"], second)


class FixRound(unittest.TestCase):
    BRIEF = "Build the thing."
    REVIEW = "Item 3 failed: the test printed 2."

    def fix_once(self, d, row, **patches):
        """Write the row's brief and a review, give the row a failed state, and run `fix` on it."""
        write_text(os.path.join(d, "brief.md"), self.BRIEF)
        write_text(os.path.join(d, "review.md"), self.REVIEW)
        write_state(os.path.join(d, "state"), {row["id"]: {"status": "failed", "fix_rounds": 0}})
        manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "main", "rows": [row]}
        with (mock.patch.multiple(swarm, **patches),
              mock.patch.dict(os.environ, {"SWARM_LEDGER": os.path.join(d, "home", "ledger.jsonl")})):
            code = asyncio.run(swarm.fix(manifest, d, row["id"], os.path.join(d, "review.md")))
        return code, swarm.ledger.read(os.path.join(d, "state", "ledger.jsonl"))

    def assert_told_brief_then_review(self, prompt):
        self.assertTrue(prompt.startswith(self.BRIEF), prompt)
        self.assertIn("# Fix round", prompt)
        self.assertIn("Your earlier work is committed on your branch.", prompt)
        self.assertTrue(prompt.endswith(self.REVIEW), prompt)

    def test_a_rows_fix_round_is_a_new_session_told_its_brief_and_the_review(self):
        calls = []
        with tempfile.TemporaryDirectory() as d:
            row = {"id": "B", "role": "builder", "lab": "node", "worktree": d, "brief": "brief.md", "owns": ["a.txt"]}
            # The row's first session, s1, is in the state before the fix round starts.
            write_text(os.path.join(d, "brief.md"), self.BRIEF)
            with (mock.patch.object(swarm, "run_lab", fake_lab([(0.5, 0), (0.1, 0)], calls)),
                  mock.patch.dict(os.environ, {"SWARM_LEDGER": os.path.join(d, "home", "ledger.jsonl")})):
                manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "main", "rows": [row]}
                asyncio.run(swarm.run_row(row, manifest, d, {}, asyncio.Lock()))
                write_text(os.path.join(d, "review.md"), self.REVIEW)
                code = asyncio.run(swarm.fix(manifest, d, "B", os.path.join(d, "review.md")))
            lines = swarm.ledger.read(os.path.join(d, "state", "ledger.jsonl"))
            saved = read_state(os.path.join(d, "state"))
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][2], self.BRIEF)
        self.assert_told_brief_then_review(calls[1][2])
        self.assertEqual([x["session"] for x in lines], ["s1", "s2"])
        self.assertEqual(saved["B"]["fix_rounds"], 1)

    def test_a_fix_round_on_its_own_is_told_the_same(self):
        prompts = []

        async def run(row, role_, prompt, log, manifest):
            prompts.append(prompt)
            return {"status": "done"}

        with tempfile.TemporaryDirectory() as d:
            row = {"id": "X", "role": "builder", "lab": "node", "worktree": d, "brief": "brief.md", "owns": ["a.txt"]}
            code, lines = self.fix_once(d, row, run_lab=run)
        self.assertEqual(code, 0)
        [prompt] = prompts
        self.assert_told_brief_then_review(prompt)
        self.assertEqual(len(lines), 1)


# Tables numbered 1 to 5 in Decisions, Waves and the Plan review, beside the Acceptance items.
ITEMS_PLAN = """# PLAN-items

## Decisions

| # | Decision | Why |
|---|---|---|
""" + "".join(f"| {n} | Decision {n} | because |\n" for n in range(1, 6)) + """
## Acceptance

### The runner

| # | Item | Check |
|---|---|---|
| 1 | The first item | `test_a.py` |
| 2 | The second item, word for word | `test_b.py`: prints `ok` |
| 3 | The third item | The owner reads it |

### The lab

| # | Item | Check |
|---|---|---|
| 4 | The fourth item | with a pipe in it | `grep x \\| wc -l` prints 1 |
| 5 | The fifth item | `pnpm test` |

## Decomposition

### Waves

| Wave | Structure | Chosen because | Starts when |
|---|---|---|---|
""" + "".join(f"| {n} | Solo | wave {n} | before |\n" for n in range(1, 6)) + """
## Plan review

| Test | Result | Blocking |
|---|---|---|
""" + "".join(f"| {n} | pass | review {n} |\n" for n in range(1, 6))


class Items(unittest.TestCase):
    def items(self, *numbers):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "PLAN-items.md")
            write_text(path, ITEMS_PLAN)
            with mock.patch.object(sys, "stderr", io.StringIO()):
                return run_main("items", path, *numbers)

    def test_items_2_and_4_come_from_acceptance_word_for_word(self):
        code, text = self.items("2", "4")
        self.assertEqual(code, 0)
        self.assertEqual(text, "**Item 2.** The second item, word for word\n\n"
                               "Check: `test_b.py`: prints `ok`\n\n"
                               "**Item 4.** The fourth item | with a pipe in it\n\n"
                               "Check: `grep x | wc -l` prints 1\n")
        self.assertNotIn("Decision", text)
        self.assertNotIn("review", text)

    def test_a_range_takes_each_item_in_it_once(self):
        code, text = self.items("1-3", "2", "5")
        self.assertEqual(code, 0)
        self.assertEqual([x for x in text.splitlines() if x.startswith("**Item")],
                         ["**Item 1.** The first item", "**Item 2.** The second item, word for word",
                          "**Item 3.** The third item", "**Item 5.** The fifth item"])

    def test_an_item_that_is_not_there_is_an_error(self):
        self.assertEqual(self.items("2", "9"), (1, ""))

    def test_a_number_that_is_not_one_is_an_error(self):
        with self.assertRaises(swarm.PlanError):
            swarm.numbers(["2", "x"])
        with self.assertRaises(swarm.PlanError):
            swarm.numbers(["7-3"])


SOUND_PLAN = """# PLAN-fixture

2026-12-07 · written by a test · for nobody

## Goal

Two rows build a thing. Read on 2026-12-07 from the ledger; measured on Monday.

## Acceptance

### The runner

| # | Item | Check |
|---|---|---|
| 1 | The first item | `test_a.py` |
| 2 | The second item, which says "by Friday" | `test_b.py` |

### The lab

| # | Item | Check |
|---|---|---|
| 3 | The third item | `pnpm test` |

## Decomposition

### Waves

| Wave | Structure | Chosen because | Starts when |
|---|---|---|---|
| 1 | Contract and rows | Own files | The plan is agreed |

### Rows

| Row | Wave | What it builds | Owns | Acceptance items | Waits for | Role | Hours | Cap |
|---|---|---|---|---|---|---|---|---|
| runner | 1 | The runner | `src/runner/**` | 1, 2 | — | `builder` | 0.5 (median 0.4) | $5 |
| lab | 1 | The lab | `src/lab/**`, `test/lab.ts` | 3 (the lab's part) | — | `builder` | 0.6 | $5 |

### Fixed dates

- The freeze: nothing is released by 2027-01-15.

## Amendments

**2026-12-07.** The gate ran on Friday and is read again tomorrow.
"""


SWEEP_PLAN = """# PLAN-sweep

## Contract

`LIMITS.check_ms` stays; `zValidator` and `src/schema.ts` are added; `src/contract.ts` gains a type. Run `pnpm test`.

## Decomposition

### Rows

| Row | Wave | What it builds | Owns | Acceptance items | Waits for | Role | Hours | Cap |
|---|---|---|---|---|---|---|---|---|
| contract | 0 | The contract | `src/contract.ts` | 1 | — | `builder` | 0.5 | $5 |
| guide | 1 | The guide | `src/guide/**` | 2 | — | `builder` | 0.5 | $5 |
| deps | 2 | The library | `src/lib.ts`, `package.json`, `pnpm-lock.yaml` | 3 | — | `builder` | 0.5 | $5 |
"""


class SweepPlan(unittest.TestCase):
    def sweep(self):
        with tempfile.TemporaryDirectory() as repo:
            for path, text in (("src/contract.ts", "export const LIMITS = {\n  check_ms: 50,\n};\n"),
                               ("src/guide/libraries.md", "# Libraries\n"),
                               ("src/lib.ts", "export {};\n"),
                               ("test/guide-libraries.test.ts", "read('src/guide/libraries.md');\n"),
                               ("scripts/publish-template.mjs", "const allowed = ['src/guide'];\n"),
                               ("test/contract.test.ts", "import '../src/contract.ts';\n"),
                               ("package.json", "{}\n")):
                os.makedirs(os.path.dirname(os.path.join(repo, path)) or repo, exist_ok=True)
                write_text(os.path.join(repo, path), text)
            subprocess.run(["git", "init", "-q", repo], check=True)
            subprocess.run(["git", "-C", repo, "add", "."], check=True)
            plan = os.path.join(repo, "docs", "plans", "PLAN-sweep.md")
            os.makedirs(os.path.dirname(plan))
            write_text(plan, SWEEP_PLAN)
            return run_main("sweep-plan", plan, repo)

    def test_names_readers_and_dependencies(self):
        code, out = self.sweep()
        self.assertEqual(code, 0)
        lines = out.splitlines()
        self.assertIn("near    LIMITS.check_ms  `check_ms` is at src/contract.ts:2", lines)
        self.assertIn("new     zValidator", lines)
        self.assertIn("new     src/schema.ts", lines)
        self.assertIn("exists  src/contract.ts", lines)
        self.assertFalse(any("pnpm test" in line for line in lines))
        guide = lines.index("guide `src/guide/**`:")
        self.assertEqual(sorted(lines[guide + 1:guide + 3]),
                         ["  scripts/publish-template.mjs  (no owner)", "  test/guide-libraries.test.ts  (no owner)"])
        self.assertIn("  test/contract.test.ts  (no owner)", lines)
        self.assertIn("`package.json` is row deps's, in wave 2; rows of earlier waves can add no dependency: "
                      "contract, guide", lines)


class LintPlan(unittest.TestCase):
    def lint(self, text):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "PLAN-fixture.md")
            write_text(path, text)
            return run_main("lint-plan", path)

    def line_of(self, text, needle):
        return next(n for n, line in enumerate(text.splitlines(), 1) if needle in line)

    def assert_one_problem(self, text, needle, *words):
        code, out = self.lint(text)
        self.assertEqual(code, 1, out)
        [problem] = out.splitlines()
        self.assertTrue(problem.startswith(f"line {self.line_of(text, needle)}: "), problem)
        for word in words:
            self.assertIn(word, problem)

    def test_a_sound_plan_with_an_observed_date_is_sound(self):
        self.assertEqual(self.lint(SOUND_PLAN), (0, "sound\n"))

    def test_an_item_on_no_row(self):
        plan = SOUND_PLAN.replace("| 1, 2 |", "| 1 |")
        self.assert_one_problem(plan, "| 2 | The second item", "item 2", "no row")

    def test_an_item_on_two_rows(self):
        plan = SOUND_PLAN.replace("| 3 (the lab's part) |", "| 2, 3 (the lab's part) |")
        self.assert_one_problem(plan, "| 2 | The second item", "item 2", "2 rows", "runner, lab")

    def test_an_item_the_plan_says_is_carried_by_two_rows_is_not_flagged(self):
        plan = SOUND_PLAN.replace("| 3 (the lab's part) |", "| 2, 3 (the lab's part) |").replace(
            "### Fixed dates", "Item 2 is carried by two rows, one for each side.\n\n### Fixed dates")
        self.assertEqual(self.lint(plan), (0, "sound\n"))

    def test_two_rows_of_one_wave_that_own_the_same_pattern(self):
        plan = SOUND_PLAN.replace("`src/lab/**`, ", "`src/lab/**`, `src/runner/**`, ")
        self.assert_one_problem(plan, "| lab | 1 |", "runner", "lab", "wave 1", "`src/runner/**`")

    def test_the_same_pattern_in_two_waves_is_not_flagged(self):
        plan = SOUND_PLAN.replace("`src/lab/**`, ", "`src/runner/**`, ").replace("| lab | 1 |", "| lab | 2 |")
        self.assertEqual(self.lint(plan), (0, "sound\n"))

    def test_a_row_of_2_hours(self):
        plan = SOUND_PLAN.replace("| 0.6 |", "| 2 |")
        self.assert_one_problem(plan, "| lab | 1 |", "row lab", "2 hours", "0.75")

    def test_a_line_that_puts_work_on_a_day(self):
        plan = SOUND_PLAN.replace("Two rows build a thing.", "Two rows build a thing by Friday.")
        self.assert_one_problem(plan, "by Friday.", '"by Friday"')

    def test_each_way_of_naming_a_day_is_flagged(self):
        for phrase, shown in (("today", "today"), ("Tomorrow", "Tomorrow"), ("this week", "this week"),
                              ("next week", "next week"), ("by 2026-12-09", "by 2026-12-09"),
                              ("by Dec 9", "by Dec 9"), ("on Tuesday", '"Tuesday"')):
            with self.subTest(phrase=phrase):
                plan = SOUND_PLAN.replace("Two rows build a thing.", f"The gate runs {phrase}.")
                self.assert_one_problem(plan, "The gate runs", shown)


class Lab(unittest.TestCase):
    def post_a_row(self, urlopen, **env):
        out = io.StringIO()
        with tempfile.TemporaryDirectory() as d:
            write_text(os.path.join(d, "brief.md"), "Check it.")
            row = {"id": "V", "role": "verifier", "lab": "node", "worktree": d, "brief": "brief.md"}
            manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "main"}
            env = {"SWARM_LEDGER": os.path.join(d, "home", "ledger.jsonl"), **env}
            state = {}
            with (mock.patch.object(swarm, "run_lab", fake_lab([(0.5, 1)])),
                  mock.patch.dict(os.environ, env),
                  mock.patch.object(swarm.urllib.request, "urlopen", urlopen),
                  mock.patch.object(sys, "stdout", out)):
                status = asyncio.run(swarm.run_row(row, manifest, d, state, asyncio.Lock()))
            line = swarm.ledger.read(os.path.join(d, "state", "ledger.jsonl"))
            saved = read_state(os.path.join(d, "state"))
        return status, line, saved, out.getvalue()

    def test_with_lab_url_a_sessions_ledger_line_is_posted_to_records(self):
        seen = []

        def urlopen(request, *args, **kwargs):
            seen.append(request)
            return io.BytesIO(b'{"ok": true}')

        status, lines, saved, _ = self.post_a_row(urlopen, **labs_env())
        self.assertEqual(status, "done")
        self.assertEqual(len(seen), 1)
        request = seen[0]
        self.assertEqual(request.full_url, "https://lab.example/records")
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(json.loads(request.data), lines[0])
        self.assertEqual(request.get_header("Authorization"), "Bearer t")
        self.assertEqual(request.get_header("User-agent"), "swarm-runner")

    def test_a_refused_post_does_not_fail_the_row_and_is_said_once(self):
        def urlopen(request, *args, **kwargs):
            raise urllib.error.HTTPError(request.full_url, 403, "Forbidden", {}, io.BytesIO(b"no"))

        status, lines, saved, text = self.post_a_row(urlopen, **labs_env())
        self.assertEqual(status, "done")
        self.assertEqual(saved["V"]["status"], "done")
        self.assertEqual(len(lines), 1)
        self.assertEqual(len([x for x in text.splitlines() if "403" in x]), 1, text)

    def test_a_post_that_raises_does_not_fail_the_row_either(self):
        def urlopen(request, *args, **kwargs):
            raise http.client.IncompleteRead(b"")

        status, lines, saved, text = self.post_a_row(urlopen, **labs_env())
        self.assertEqual(status, "done")
        self.assertEqual(saved["V"]["status"], "done")
        self.assertEqual(text.count("did not reach the lab"), 1, text)

    def test_without_lab_url_nothing_is_posted(self):
        calls = []

        def urlopen(request, *args, **kwargs):
            calls.append(request)
            return io.BytesIO(b"{}")

        status, _, _, _ = self.post_a_row(urlopen)
        self.assertEqual(status, "done")
        self.assertEqual(calls, [])


class Prepare(unittest.TestCase):
    """A manifest's `copy` files, in a host row's worktree before its session. Its `prepare` commands are the
    lab's to run: the runner sends them with the row and runs none."""

    def repository(self, d):
        """A repository that ignores `.dev.vars` and has one, and a row's worktree made from it."""
        repo, tree = os.path.join(d, "repo"), os.path.join(d, "wt")
        subprocess.run(["git", "init", "-b", "main", repo], capture_output=True, check=True)
        write_text(os.path.join(repo, ".gitignore"), ".dev.vars\n")
        write_text(os.path.join(repo, "README.md"), "readme\n")
        write_text(os.path.join(repo, "docs", "PLAN-p.md"), "# PLAN-p\n")
        git_in(repo, "add", ".")
        git_in(repo, "commit", "-m", "base")
        write_text(os.path.join(repo, ".dev.vars"), "MODE=local\n")
        git_in(repo, "worktree", "add", "-b", "row", tree)
        write_text(os.path.join(d, "brief.md"), "Check it.")
        return repo, tree

    def run_row(self, d, repo, tree, commands):
        found, prompts = {}, []

        async def run_lab(row, role, prompt, log, manifest):
            prompts.append(prompt)
            for name in (".dev.vars", "prepared.txt"):
                path = os.path.join(row["worktree"], name)
                if os.path.isfile(path):
                    with open(path) as fh:
                        found[name] = fh.read()
            return {"status": "done", "report": report()}

        row = {"id": "V", "role": "verifier", "lab": "host", "runs_in": "host", "worktree": tree, "brief": "brief.md"}
        manifest = {"repo": repo, "swarm": "w", "state_dir": "state", "base": "main",
                    "prepare": commands, "copy": [".dev.vars", "not-there.env"]}
        with (mock.patch.object(swarm, "run_lab", run_lab),
              mock.patch.dict(os.environ, {"SWARM_LEDGER": os.path.join(d, "home.jsonl")})):
            status = asyncio.run(swarm.run_row(row, manifest, d, {}, asyncio.Lock()))
        return status, found, prompts, read_state(os.path.join(d, "state"))["V"]

    def test_a_host_rows_session_finds_the_copied_dev_vars_and_no_prepare_command_has_run_on_this_machine(self):
        write = shlex.join([sys.executable, "-c", "open('prepared.txt', 'w').write('ready')"])
        with tempfile.TemporaryDirectory() as d:
            repo, tree = self.repository(os.path.realpath(d))
            status, found, prompts, _ = self.run_row(d, repo, tree, [write])
            ran = os.path.exists(os.path.join(tree, "prepared.txt"))
        self.assertEqual(status, "done")
        self.assertEqual(len(prompts), 1)
        self.assertEqual(found, {".dev.vars": "MODE=local\n"})
        self.assertFalse(ran)

    def test_a_failing_prepare_command_does_not_stop_the_runner_calling_the_lab(self):
        fail = shlex.join([sys.executable, "-c", "raise SystemExit(3)"])
        with tempfile.TemporaryDirectory() as d:
            repo, tree = self.repository(os.path.realpath(d))
            status, _, prompts, _ = self.run_row(d, repo, tree, [fail])
        self.assertEqual((status, len(prompts)), ("done", 1))

    def test_check_refuses_to_copy_a_path_git_tracks(self):
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            repo, tree = self.repository(d)
            path = os.path.join(d, "manifest.json")
            row = {"id": "V", "role": "verifier", "lab": "host", "runs_in": "host", "worktree": tree,
                   "brief": "brief.md", "credentials": "subscription"}
            base = {"swarm": "w", "repo": repo, "plan": "docs/PLAN-p.md", "base": "main", "state_dir": "state",
                    "rows": [row]}
            write_json(path, {**base, "copy": [".dev.vars", "README.md"]})
            with self.assertRaises(swarm.ManifestError) as caught:
                swarm.checked(path)
            write_json(path, {**base, "copy": [".dev.vars"], "prepare": ["pnpm install"]})
            with mock.patch.dict(os.environ, labs_env(local="https://local.example:8788")):
                swarm.checked(path)
        self.assertIn("README.md", str(caught.exception))
        self.assertNotIn(".dev.vars", str(caught.exception))


CI_WORKFLOW = """\
name: ci
on:
  pull_request:
  push:
    branches: [main]
jobs:
  test:
    name: Tests
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pnpm install --frozen-lockfile
      - name: checks
        run: |
          pnpm run typecheck
          # a comment

          pnpm test \\
            --reporter dot
      - run: pnpm build
        working-directory: site
  web:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: web
    steps:
      - uses: actions/checkout@v4
      - run: pnpm lint
      - run: pnpm format:check
  deploy:
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - run: pnpm run deploy
"""

# The workflow's default working directory, and a job's own over it.
LINT_WORKFLOW = """\
on: [pull_request]
defaults:
  run:
    working-directory: docs
jobs:
  docs:
    runs-on: ubuntu-latest
    steps:
      - run: vale .
  api:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: api
    steps:
      - run: go vet ./...
"""

RELEASE_WORKFLOW = """\
on:
  push:
    tags: ["v*"]
jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - run: pnpm publish
"""


class CiCommands(unittest.TestCase):
    def test_the_pull_request_commands_in_order_with_their_directories_and_no_push_job(self):
        with tempfile.TemporaryDirectory() as d:
            for name, text in (("ci.yml", CI_WORKFLOW), ("lint.yml", LINT_WORKFLOW),
                               ("release.yml", RELEASE_WORKFLOW)):
                write_text(os.path.join(d, ".github", "workflows", name), text)
            code, text = run_main("ci-commands", d)
        self.assertEqual(code, 0)
        self.assertEqual(text, "# Tests\n"
                               "pnpm install --frozen-lockfile\n"
                               "pnpm run typecheck\n"
                               "pnpm test --reporter dot\n"
                               "cd site && pnpm build\n"
                               "\n"
                               "# web\n"
                               "cd web && pnpm lint\n"
                               "cd web && pnpm format:check\n"
                               "\n"
                               "# docs\n"
                               "cd docs && vale .\n"
                               "\n"
                               "# api\n"
                               "cd api && go vet ./...\n")

    def test_a_repository_with_no_workflows_has_no_commands(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(run_main("ci-commands", d), (0, ""))


class FakeGitHub:
    """Stands in for landing's `gh`, `git`, `command` and clock: answers as GitHub would, and records
    each call as (program, worktree's name, arguments...). The clock moves only when `sleep` is called."""

    WAVE = "swarm-p-wave-1"  # the wave's worktree, beside the rows'

    def __init__(self, failing=(), conflicting=(), checks_on_poll=1, checks=()):
        self.calls = []
        self.prs = {}  # branch -> number
        self.merged = set()
        self.failing = set(failing)  # numbers whose landing command fails
        self.conflicting = set(conflicting)  # what does not merge into the wave's branch: a row's commit or origin/main
        self.checks_on_poll = checks_on_poll  # the poll on which CI reports a check, None for never
        # What `gh pr checks` answers, look by look, each a {name: bucket}, or None when the call fails; the last one stays.
        self.checks = [*checks] or [{"test": "pass"}]
        self.polls = {}  # number -> polls so far
        self.time = 0.0
        self.slept = []
        self.next = 10
        self.moved = set()  # worktrees with commits since their checks passed elsewhere

    def now(self):
        return self.time

    def sleep(self, seconds):
        self.slept.append(seconds)
        self.time += seconds

    def pr_view_checks(self, cwd, number):
        """Before CI reports on the pushed commit: first the head before the push with its checks,
        then the pushed head with none."""
        poll = self.polls[number] = self.polls.get(number, 0) + 1
        pushed = f"sha-{os.path.basename(cwd)}"
        if self.checks_on_poll is not None and poll >= self.checks_on_poll:
            head, checks = pushed, [{"name": "test", "status": "QUEUED"}]
        elif poll == 1:
            head, checks = "sha-before", [{"name": "test", "status": "COMPLETED"}]
        else:
            head, checks = pushed, []
        return self.done(json.dumps({"headRefOid": head, "statusCheckRollup": checks}))

    def pr_checks(self):
        look = self.checks.pop(0) if len(self.checks) > 1 else self.checks[0]
        if look is None:
            return self.done("HTTP 502\n", 1)
        return self.done(json.dumps([{"name": n, "workflow": "CI", "bucket": b} for n, b in look.items()]))

    @staticmethod
    def done(stdout="", code=0):
        return subprocess.CompletedProcess([], code, stdout, "")

    def git(self, cwd, *args):
        name = os.path.basename(cwd)
        self.calls.append(("git", name, *args))
        if args[:2] == ("worktree", "add"):
            os.makedirs(args[-2])
        if args[:2] == ("worktree", "remove"):
            os.rmdir(args[-1])
        if args[0] == "branch":
            return self.done(f"row-{name}\n")
        if args[:3] == ("rev-list", "--count", "--first-parent"):
            return self.done("1\n" if name in self.moved else "0\n")
        if args[0] == "rev-list":
            return self.done("0\n" if name == "d" else "2\n")
        if args[0] == "log":
            return self.done(f"Subject of row-{name}\n")
        if args[0] == "rev-parse":
            return self.done(f"sha-{name}\n")
        if args[0] == "merge" and args[-1] in self.conflicting:
            return self.done("CONFLICT (content): Merge conflict in a.txt\n", 1)
        return self.done()

    def gh(self, cwd, *args):
        self.calls.append(("gh", os.path.basename(cwd), *args))
        if args[:2] == ("pr", "list"):
            number = self.prs.get(args[3])
            wanted = number in self.merged if args[5] == "merged" else number is not None and number not in self.merged
            return self.done(f"{number}\n" if wanted else "")
        if args[:2] == ("pr", "create"):
            self.prs[args[args.index("--head") + 1]] = str(self.next)
            self.next += 1
            return self.done(f"https://github.com/o/r/pull/{self.next - 1}\n")
        if args[:2] == ("pr", "merge"):
            self.merged.add(args[-1])
        if args[:2] == ("pr", "view") and args[4] == "headRefOid,statusCheckRollup":
            return self.pr_view_checks(cwd, args[2])
        if args[:2] == ("pr", "checks"):
            return self.pr_checks()
        if args[:2] == ("pr", "view") and args[4] == "headRefOid":
            return self.done(f"sha-{os.path.basename(cwd)}\n")
        if args[:2] == ("pr", "view"):
            return self.done("MERGED\n" if args[2] in self.merged else "OPEN\n")
        return self.done()

    def command(self, cwd, argv):
        self.calls.append(("command", os.path.basename(cwd), *argv))
        if argv[-1] in self.failing:
            return self.done(code=1)
        self.merged.add(argv[-1])
        return self.done()

    def changes(self):
        """The calls that change something, in order."""
        return [c for c in self.calls if c[0] == "command" or c[2] in ("push", "fetch", "merge", "worktree")
                or c[2:4] in (("pr", "create"), ("pr", "edit"), ("pr", "merge"), ("branch", "-D"))]


LANDING_PLAN = """# Plan

## Decomposition

### Rows

| Row | Wave | What it builds | Owns | Acceptance items | Waits for | Role | Hours | Cap |
|---|---|---|---|---|---|---|---|---|
| A | 1 | One | `a/**` | 1, 2 | — | `builder` | 0.5 | $5 |
| B | 1 | Two | `b/**` | 3 | — | `builder` | 0.5 | $5 |
"""


class StackAndLand(unittest.TestCase):
    """One pull request per wave: the wave's done rows merged into one branch."""

    BRANCH = "swarm/p-wave-1"

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.root = self.dir.name
        self.wave = os.path.join(self.root, "w", FakeGitHub.WAVE)

    def main(self, fake, *argv, checked_elsewhere=False, refused=None):
        path = os.path.join(self.root, "wave-1.json")
        rows = [{"id": n.upper(), "role": "verifier" if n == "d" else "builder",
                 "worktree": os.path.join(self.root, "w", n)} for n in "abdec"]
        write_text(os.path.join(self.root, "docs", "plans", "PLAN-p.md"), LANDING_PLAN)
        write_json(path, {"repo": self.root, "plan": "docs/plans/PLAN-p.md", "base": "origin/main",
                          "state_dir": "state", "rows": rows})
        ran = {"status": "done", "start_commit": "s0"}
        if checked_elsewhere:
            ran = {**ran, "lab_status": "partial",
                   "checked_elsewhere": [{"command": "pnpm e2e", "where": "local", "commit": "c1"}]}
        # D is a reviewer with no commits of its own, and E failed: neither is stacked or landed.
        write_state(os.path.join(self.root, "state"), {"A": ran, "B": ran, "C": ran, "D": ran,
                                                       "E": {"status": "failed", "start_commit": "s0"}})
        # What test_clearing asks of the rule: here it refuses one row's commit, or the wave's branch, or nothing.
        rule = lambda state_dir, path, base, commit, owns, research=False: "it was refused" if commit == refused else None  # noqa: E731
        with mock.patch.object(swarm.clearing, "why_not", rule), mock.patch.object(swarm.clearing, "as_it_lands", lambda *_: {}), mock.patch.multiple(swarm.landing, gh=fake.gh, git=fake.git, command=fake.command,
                                 now=fake.now, sleep=fake.sleep):
            return run_main(*[path if a == "MANIFEST" else a for a in argv])

    def merge(self, name):
        return ("git", FakeGitHub.WAVE, "merge", "--no-ff", "-m",
                f"Merge row {name.upper()} (row-{name}): Subject of row-{name}", f"sha-{name}")

    def push(self):
        return ("git", FakeGitHub.WAVE, "push", "--quiet", "origin", f"HEAD:refs/heads/{self.BRANCH}")

    def start(self):
        root = os.path.basename(self.root)
        return [("git", root, "fetch", "--quiet", "origin", "main"),
                ("git", root, "worktree", "add", "--quiet", "-b", self.BRANCH, self.wave, "origin/main")]

    def create(self, title):
        return ("gh", FakeGitHub.WAVE, "pr", "create", "--base", "main", "--head", self.BRANCH,
                "--title", title, "--body", mock.ANY)

    def test_stack_merges_the_done_rows_in_order_into_one_branch_and_opens_one_pull_request(self):
        fake = FakeGitHub()
        code, text = self.main(fake, "stack", "MANIFEST")
        self.assertEqual(code, 0, text)
        self.assertEqual(fake.changes(), [*self.start(), self.merge("a"), self.merge("b"), self.merge("c"),
                                          self.push(), self.create(f"{self.BRANCH}: rows A, B, C")])
        body = next(c for c in fake.calls if c[2:4] == ("pr", "create"))[-1]
        self.assertIn("docs/plans/PLAN-p.md", body)
        self.assertIn("| `A` | `row-a` | Subject of row-a | 1, 2 |", body)
        self.assertIn("| `C` | `row-c` | Subject of row-c | see its line of the Rows table |", body)
        self.assertIn("passed over D: a verifier's work does not land", text)
        # No row's own branch is pushed: only the wave's.
        self.assertEqual([c for c in fake.calls if c[2] == "push"], [self.push()])
        # Run again after a fix round: the worktree is kept, the rows merged in again, nothing new opened.
        fake.calls.clear()
        code, text = self.main(fake, "stack", "MANIFEST")
        self.assertEqual(code, 0, text)
        self.assertEqual(fake.changes(), [self.start()[0], self.merge("a"), self.merge("b"), self.merge("c"), self.push()])
        self.assertIn("#10 is open already", text)

    def test_stack_takes_rows_done_by_checks_elsewhere_and_passes_over_one_with_commits_since(self):
        fake = FakeGitHub()
        fake.moved = {"b"}
        code, text = self.main(fake, "stack", "MANIFEST", checked_elsewhere=True)
        self.assertEqual(code, 0, text)
        self.assertEqual(fake.changes(), [*self.start(), self.merge("a"), self.merge("c"),
                                          self.push(), self.create(f"{self.BRANCH}: rows A, C")])
        self.assertIn("passed over B: it has commits since its checks passed elsewhere", text)
        a = os.path.basename(os.path.join(self.root, "w", "a"))
        self.assertIn(("git", a, "rev-list", "--count", "--first-parent", "--no-merges", "c1..sha-a"), fake.calls)

    def test_stack_list_says_what_may_land_by_the_same_rule_and_changes_nothing(self):
        fake = FakeGitHub()
        code, text = self.main(fake, "stack", "MANIFEST", "--list", refused="sha-a")
        # It only brings the base up to date, which the rule asks about.
        self.assertEqual((code, fake.changes()), (0, [self.start()[0]]), text)
        self.assertIn("passed over A: it was refused", text)
        self.assertIn("B: merge sha-b (row-b)", text)
        self.assertNotIn("A: merge", text)

    def test_a_row_the_rule_refuses_is_passed_over(self):
        fake = FakeGitHub()
        code, text = self.main(fake, "stack", "MANIFEST", refused="sha-a")
        self.assertIn("passed over A: it was refused", text)
        self.assertNotIn(self.merge("a"), fake.calls)
        self.assertIn(self.create(f"{self.BRANCH}: rows B, C"), fake.calls)

    def test_a_wave_the_rule_refuses_is_neither_pushed_nor_landed(self):
        fake = FakeGitHub()
        code, text = self.main(fake, "stack", "MANIFEST", refused=f"sha-{FakeGitHub.WAVE}")
        self.assertEqual((code, fake.prs), (1, {}), text)
        self.assertIn("stopped at the wave: it was refused", text)
        self.assertNotIn(self.push(), fake.calls)
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST", refused=f"sha-{FakeGitHub.WAVE}")
        self.assertEqual((code, fake.merged), (1, set()), text)
        self.assertNotIn(self.push(), fake.calls)
    def test_the_owners_caps_hold_the_rows_that_read_the_web(self):
        with mock.patch.dict(os.environ, settings_env({"caps": {"row_usd": 3}})):
            for role in ("researcher", "checker"):
                self.assertGreater(ROLES[role].budget_usd, 3)
                self.assertEqual(swarm.row_cap({"id": "A", "role": role}), 3)

    def test_a_row_whose_work_does_not_land_is_never_stacked_however_its_worktree_moved(self):
        # A gate, or an explorer, in the worktree of a row whose later fix failed.
        for role in sorted(name for name, r in ROLES.items() if not r.merges):
            with self.subTest(role=role), tempfile.TemporaryDirectory() as d:
                state = {"A": {"status": "failed", "role": "researcher", "start_commit": "s0"},
                         "V": {"status": "done", "role": role, "start_commit": "s0"}}
                rows = [{"id": "A", "role": "researcher", "worktree": d}, {"id": "V", "role": role, "worktree": d}]
                out = io.StringIO()
                with mock.patch.object(swarm.landing, "git", FakeGitHub().git), mock.patch.object(sys, "stdout", out):
                    self.assertEqual(swarm.landing.landing_rows({"rows": rows}, state, d), [])
                self.assertIn(f"passed over V: a {role}'s work does not land", out.getvalue())

    def test_stack_stops_at_a_row_that_does_not_merge_and_opens_nothing(self):
        fake = FakeGitHub(conflicting={"sha-b"})
        code, text = self.main(fake, "stack", "MANIFEST")
        self.assertEqual(code, 1)
        self.assertEqual(fake.changes()[-2:], [self.merge("b"), ("git", FakeGitHub.WAVE, "merge", "--abort")])
        self.assertIn(f"stopped at B: merging row-b into {self.BRANCH} conflicts", text)
        self.assertEqual(fake.prs, {})

    def landing(self, *merge):
        return [("git", FakeGitHub.WAVE, "fetch", "--quiet", "origin", "main"),
                ("git", FakeGitHub.WAVE, "merge", "--no-edit", "origin/main"), self.push(),
                *([("git", FakeGitHub.WAVE, "fetch", "--quiet", "origin", "main"), *merge] if merge else [])]

    def removal(self):
        root = os.path.basename(self.root)
        return [("git", root, "worktree", "remove", self.wave), ("git", root, "branch", "-D", self.BRANCH)]

    def test_land_lands_the_one_pull_request_and_removes_the_waves_worktree(self):
        fake = FakeGitHub()
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST", "--with", "pnpm land")
        self.assertEqual(code, 0, text)
        self.assertEqual(fake.changes(), [*self.landing(("command", FakeGitHub.WAVE, "pnpm", "land", "10")),
                                          *self.removal()])
        self.assertIn("landed the wave: #10", text)
        self.assertFalse(os.path.isdir(self.wave))
        # Run again: it says so and changes nothing.
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST")
        self.assertEqual((code, fake.changes()), (0, []))
        self.assertIn("the wave: landed already", text)

    def test_land_with_no_command_merges_with_gh(self):
        fake = FakeGitHub()
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST")
        self.assertEqual(code, 0, text)
        self.assertEqual(fake.changes(), [*self.landing(("gh", FakeGitHub.WAVE, "pr", "merge", "--merge", "--match-head-commit", f"sha-{FakeGitHub.WAVE}", "10")),
                                          *self.removal()])

    def test_land_stops_when_its_command_fails_and_keeps_the_worktree(self):
        fake = FakeGitHub(failing={"10"})
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST", "--with", "pnpm land")
        self.assertEqual(code, 1)
        self.assertIn("stopped at the wave: `pnpm land 10` exited 1", text)
        self.assertTrue(os.path.isdir(self.wave))

    def test_land_before_stack_says_to_run_stack(self):
        code, text = self.main(FakeGitHub(), "land", "MANIFEST")
        self.assertEqual(code, 1)
        self.assertIn("run stack first", text)

    def test_land_stops_at_a_conflict_with_the_base_and_leaves_the_merge_undone(self):
        fake = FakeGitHub(conflicting={"origin/main"})
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST")
        self.assertEqual(code, 1)
        self.assertEqual(fake.changes()[-2:], [("git", FakeGitHub.WAVE, "merge", "--no-edit", "origin/main"),
                                               ("git", FakeGitHub.WAVE, "merge", "--abort")])
        self.assertIn(f"stopped at the wave: merging origin/main into {self.BRANCH} conflicts", text)

    def checks_polls(self, fake):
        return [c for c in fake.calls if c[2:4] == ("pr", "view") and "headRefOid,statusCheckRollup" in c]

    def test_land_waits_for_ci_to_report_a_check_on_the_pushed_commit_then_runs_the_command(self):
        # The first poll sees the head before the push, the second the pushed head with no check yet.
        fake = FakeGitHub(checks_on_poll=3)
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST", "--with", "pnpm land")
        self.assertEqual(code, 0, text)
        self.assertEqual(len(self.checks_polls(fake)), 3)
        self.assertEqual(fake.slept, [15, 15])
        a = fake.calls
        self.assertLess(a.index(self.push()), a.index(self.checks_polls(fake)[0]))
        self.assertLess(a.index(self.checks_polls(fake)[-1]),
                        a.index(("command", FakeGitHub.WAVE, "pnpm", "land", "10")))
        self.assertEqual(text.count("the wave: waiting up to 30 min for CI to report a check on #10"), 1)

    def test_land_stops_before_the_command_when_no_check_is_reported_within_the_wait(self):
        fake = FakeGitHub(checks_on_poll=None)
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST", "--with", "pnpm land", "--wait", "1")
        self.assertEqual(code, 1)
        self.assertEqual(fake.changes(), self.landing())
        self.assertEqual(fake.time, 60)
        self.assertEqual(len(self.checks_polls(fake)), 5)
        self.assertIn("stopped at the wave: no CI check reported on #10 for sha-swarm-p- within 1 min", text)
        self.assertIn("run land with --wait 0", text)

    def test_land_with_wait_0_runs_the_command_at_once(self):
        fake = FakeGitHub(checks_on_poll=None)
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST", "--with", "pnpm land", "--wait", "0")
        self.assertEqual(code, 0, text)
        self.assertEqual(fake.changes(), [*self.landing(("command", FakeGitHub.WAVE, "pnpm", "land", "10")),
                                          *self.removal()])
        self.assertEqual(self.checks_polls(fake), [])
        self.assertEqual(fake.slept, [])
        self.assertNotIn("waiting", text)

    def land_after(self, *looks, more=()):
        """`land` with no command, while `gh pr checks` answers each of `looks` in turn."""
        fake = FakeGitHub(checks=looks)
        self.main(fake, "stack", "MANIFEST")
        fake.calls.clear()
        code, text = self.main(fake, "land", "MANIFEST", *more)
        return fake, code, text, "10" in fake.merged

    def test_land_with_no_command_waits_until_every_check_has_finished(self):
        running = {"lint": "pass", "test": "pending"}
        fake, code, text, merged = self.land_after(running, running, {"lint": "pass", "test": "pass"})
        self.assertEqual((code, merged), (0, True), text)
        self.assertEqual(fake.time, 2 * 15 + swarm.landing.SETTLED_SECONDS)

    def test_land_with_no_command_takes_skipped_and_neutral_checks_as_passed(self):
        # `gh` puts both in the one bucket.
        _, code, text, merged = self.land_after({"lint": "skipping", "test": "pass"})
        self.assertEqual((code, merged), (0, True), text)

    def test_land_with_no_command_stops_at_a_check_that_failed_or_was_cancelled_and_names_it(self):
        for bucket, said in (("fail", "failed"), ("cancel", "was cancelled")):
            with self.subTest(bucket):
                fake, code, text, merged = self.land_after({"lint": "pending", "test": "pending"}, {"lint": "pending", "test": bucket})
                self.assertEqual((code, merged), (1, False), text)
                self.assertIn(f"stopped at the wave: on #10 for sha-swarm-p-, CI / test {said}", text)
                self.assertTrue(os.path.isdir(self.wave))
                self.assertEqual(fake.changes(), self.landing())

    def test_land_with_no_command_waits_for_a_check_reported_after_the_first_ones_finished(self):
        built = {"build": "pass"}
        fake, code, text, merged = self.land_after(built, built, {**built, "test": "pending"}, {**built, "test": "fail"})
        self.assertEqual((code, merged), (1, False), text)
        self.assertIn("CI / test failed", text)
        # One that passes starts the minute again.
        fake, code, text, merged = self.land_after(built, built, {**built, "test": "pass"})
        self.assertEqual((code, merged), (0, True), text)
        self.assertEqual(fake.time, 2 * 15 + swarm.landing.SETTLED_SECONDS)

    def test_land_with_no_command_stops_when_a_check_still_runs_at_the_end_of_the_wait(self):
        fake, code, text, merged = self.land_after({"lint": "pass", "test": "pending"}, more=("--wait", "1"))
        self.assertEqual((code, merged, fake.time), (1, False, 60), text)
        self.assertIn("CI / test has not finished on #10 for sha-swarm-p- within 1 min", text)
        self.assertNotIn("--wait 0", text)

    def test_land_with_no_command_never_merges_on_checks_it_could_not_read(self):
        fake, code, text, merged = self.land_after(None, more=("--wait", "1"))
        self.assertEqual((code, merged), (1, False), text)
        self.assertIn("the checks of #10 could not be read within 1 min", text)
        self.assertIn("HTTP 502", text)
        fake, code, text, merged = self.land_after(None, {"test": "pass"})
        self.assertEqual((code, merged), (0, True), text)

    def test_land_with_no_command_stops_when_the_branch_moves_after_its_checks_finished(self):
        fake = FakeGitHub()
        self.main(fake, "stack", "MANIFEST")
        looks, real = [], fake.pr_view_checks

        def view(cwd, number):
            looks.append(number)
            return real(cwd, number) if len(looks) == 1 else fake.done(json.dumps({"headRefOid": "sha-theirs", "statusCheckRollup": [{}]}))

        fake.pr_view_checks = view
        code, text = self.main(fake, "land", "MANIFEST", "--wait", "1")
        self.assertEqual((code, fake.merged, fake.time), (1, set(), 60), text)

    def test_land_with_a_command_leaves_the_checks_to_it(self):
        fake, code, text, merged = self.land_after({"test": "fail"}, more=("--with", "pnpm land"))
        self.assertEqual((code, merged, fake.slept), (0, True, []), text)
        self.assertFalse([c for c in fake.calls if c[2:4] == ("pr", "checks")])

    def test_land_with_no_command_and_wait_0_merges_at_once(self):
        fake, code, text, merged = self.land_after({"test": "pending"}, more=("--wait", "0"))
        self.assertEqual((code, merged, fake.slept), (0, True, []), text)


class LabRow(unittest.TestCase):
    """What the runner sends a lab and what it writes while the row runs."""

    def run_lab(self, d, row, answers, env=None):
        posted, answers = [], iter(answers)

        def lab_call(method, path, body=None, runs_in="cloudflare"):
            posted.append((method, path, body, runs_in))
            if path == "/records":
                return {"ok": True}
            return [] if path.endswith("/transcript") else next(answers)

        with (mock.patch.object(swarm, "lab_call", lab_call),
              mock.patch.object(swarm, "git", lambda cwd, *a: ["row-v"] if a[0] == "branch" else ["abc123"]),
              mock.patch.object(swarm, "github_name", lambda path: "o/r"),
              mock.patch.object(swarm, "git_run", lambda cwd, *a: subprocess.CompletedProcess(a, 0, "", "")),
              mock.patch.object(swarm, "LAB_POLL_SECONDS", 0),
              mock.patch.dict(os.environ, env or labs_env())):
            log_path = os.path.join(d, "V.log")
            role = row.get("role", "builder")
            with open(log_path, "a", encoding="utf-8") as log:
                out = asyncio.run(swarm.run_lab({"worktree": d, "role": role, "lab": "node", **row},
                                                ROLES[role], "brief", log, {"swarm": "w"}))
        with open(log_path, encoding="utf-8") as fh:
            return out, posted, fh.read()

    DONE = {"status": "done", "report": report(), "costUsd": 0.1}

    def test_a_polls_last_tool_call_is_a_tool_line_of_the_log_each_time_it_changes(self):
        answers = [{"status": "running", "last": "bash pnpm install"},
                   {"status": "running", "last": "bash pnpm install"},
                   {"status": "running"},
                   {"status": "running", "last": "read src/a.ts\nwith a second line"},
                   self.DONE]
        with tempfile.TemporaryDirectory() as d:
            out, _, log = self.run_lab(d, {"id": "V"}, answers)
            shown = swarm.last_tool(os.path.join(d, "V.log"))
        self.assertEqual(out["status"], "done")
        self.assertEqual([x for x in log.splitlines() if x.startswith("tool ")],
                         ["tool bash pnpm install", "tool read src/a.ts with a second line"])
        self.assertEqual(shown, "read src/a.ts with a second line")

    def test_the_posted_row_carries_what_its_lab_file_says(self):
        with tempfile.TemporaryDirectory() as d:
            _, posted, _ = self.run_lab(d, {"id": "V"}, [self.DONE])
        method, path, body, runs_in = posted[0]
        self.assertEqual((method, runs_in), ("POST", "cloudflare"))
        self.assertTrue(path.startswith("/rows/V-"))
        self.assertEqual({k: body[k] for k in ("credentials", "sandbox", "hosts", "env", "instance")},
                         {"credentials": "gateway", "sandbox": "container", "hosts": ["registry.npmjs.org"],
                          "env": {}, "instance": "standard-1"})
        self.assertNotIn("workspace", body)
        self.assertNotIn("reads", body)
        # The manifest has no `prepare`, so the row has none.
        self.assertNotIn("prepare", body)
        self.assertIn("Bash(git rm *)", body["guard"]["allow"])
        self.assertEqual((body["role"], body["model"], body["effort"]), ("builder", "anthropic/claude-sonnet-5-5", "high"))
        self.assertEqual(set(body["tools"]), {"read", "edit", "write", "bash", "search", "find"})
        # The lab holds the row to its time limit and winds it down there.
        self.assertEqual(body["minutes"], 60)

    def test_two_rows_of_one_id_started_in_the_same_second_get_two_names_and_each_keeps_its_own(self):
        waiting = {"status": "waiting", "reason": "1 row ahead"}
        names = []
        with mock.patch.object(swarm.time, "time", lambda: 1_800_000_000.0), tempfile.TemporaryDirectory() as d:
            for _ in range(2):
                out, posted, _ = self.run_lab(d, {"id": "gate-2"}, [waiting, {"status": "running"}, self.DONE])
                # The start sent again to a full lab, the polls and the transcript all name the one row.
                self.assertEqual([m for m, _, _, _ in posted], ["POST", "POST", "GET", "GET"])
                used = {path.split("/")[2] for _, path, _, _ in posted}
                self.assertEqual(used, {out["session_id"]})
                names.append(out["session_id"])
        self.assertNotEqual(*names)
        for name in names:
            # What the lab's route takes as a name (`lab/core/routes.ts`), starting with the row's id.
            self.assertRegex(name, r"\Agate-2-[\w.-]+\Z")

    def test_a_row_the_lab_ended_done_over_budget_is_judged_by_its_report_and_keeps_the_note(self):
        for checks, status in (((), "done"), ((("pnpm test", "fail", "final"),), "failed")):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as d:
                out, _, _ = self.run_lab(d, {"id": "V"}, [{**self.DONE, "reason": "over_budget", "report": report(*checks)}])
            self.assertEqual((out["status"], out["over_budget"]), (status, True))
        with tempfile.TemporaryDirectory() as d:
            out, _, _ = self.run_lab(d, {"id": "V"}, [self.DONE])
        self.assertFalse(out["over_budget"])

    def test_a_row_the_lab_wound_down_at_its_time_limit_is_judged_by_its_report_and_keeps_the_note(self):
        for checks, status in (((), "done"), ((("pnpm test", "fail", "final"),), "failed")):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as d:
                out, _, _ = self.run_lab(d, {"id": "V"}, [{**self.DONE, "reason": "out_of_time", "report": report(*checks)}])
            self.assertEqual((out["status"], out["out_of_time"], out["cost_usd"]), (status, True, 0.1))
        with tempfile.TemporaryDirectory() as d:
            out, _, _ = self.run_lab(d, {"id": "V"}, [self.DONE])
        self.assertFalse(out["out_of_time"])

    LOCAL = labs_env(cloudflare=None, local="https://local.example:8788")

    def test_a_row_that_names_no_lab_runs_in_a_container_on_this_machine_on_the_plan(self):
        with tempfile.TemporaryDirectory() as d:
            _, posted, _ = self.run_lab(d, {"id": "V", "lab": None}, [self.DONE], env=self.LOCAL)
        _, _, body, runs_in = posted[0]
        self.assertEqual((runs_in, body["credentials"], body["sandbox"]), ("local", "subscription", "container"))

    def test_every_row_on_this_machine_caps_its_test_workers_and_a_row_on_cloudflare_does_not(self):
        for row, env, expected in (({"lab": "local"}, self.LOCAL, {"VITEST_MAX_WORKERS": "2"}),
                                   ({"lab": "node", "runs_in": "local"}, self.LOCAL, {"VITEST_MAX_WORKERS": "2"}),
                                   ({"lab": "node"}, None, {})):
            with self.subTest(row=row), tempfile.TemporaryDirectory() as d:
                _, posted, _ = self.run_lab(d, {"id": "V", **row}, [self.DONE], env=env)
                self.assertEqual(posted[0][2]["env"], expected)

    def test_a_lab_that_sets_the_test_workers_itself_keeps_its_own(self):
        lab = swarm.LABS["local"]
        own = dataclasses.replace(lab, env={"VITEST_MAX_WORKERS": "4", "MODE": "test"})
        with mock.patch.dict(swarm.LABS, {"local-wide": own}), tempfile.TemporaryDirectory() as d:
            _, posted, _ = self.run_lab(d, {"id": "V", "lab": "local-wide"}, [self.DONE], env=self.LOCAL)
        self.assertEqual(posted[0][2]["env"], {"VITEST_MAX_WORKERS": "4", "MODE": "test"})

    def test_a_reviewer_row_is_posted_read_only(self):
        with tempfile.TemporaryDirectory() as d:
            _, posted, _ = self.run_lab(d, {"id": "V", "role": "verifier", "allow": ["Bash(pnpm test*)"]}, [self.DONE])
        body = posted[0][2]
        self.assertEqual(body["role"], "verifier")
        self.assertEqual(set(body["tools"]), {"read", "bash", "search", "find"})
        self.assertEqual(body["guard"]["owns"], [])
        self.assertEqual(body["guard"]["allow"], swarm.SEARCH_ALLOW + ["Bash(pnpm test*)"])
        for rule in swarm.GIT_ALLOW:
            self.assertNotIn(rule, body["guard"]["allow"])

    def test_the_lab_is_sent_the_owners_cap_when_it_is_below_the_rows(self):
        for row, cap in (({}, 2), ({"budget_usd": 1}, 1)):
            with tempfile.TemporaryDirectory() as d:
                _, posted, _ = self.run_lab(d, {"id": "V", "lab": "node", **row}, [self.DONE], env=labs_env(caps={"row_usd": 2}))
            self.assertEqual(posted[0][2]["budgetUsd"], cap)

    def test_a_row_on_this_machine_without_its_address_ends_failed_saying_which(self):
        for runs_in, lab in (("local", "local"), ("host", "host")):
            with self.subTest(runs_in=runs_in), tempfile.TemporaryDirectory() as d:
                out, posted, _ = self.run_lab(d, {"id": "V", "lab": lab, "runs_in": runs_in}, [self.DONE],
                                              env=labs_env())
            self.assertEqual(out["status"], "failed")
            self.assertIn("cannot reach its lab: `local_lab.url`, the address of the lab on this computer, is not set in", out["reason"])
            self.assertTrue(out["reason"].startswith(f"a row with runs_in: {runs_in} "), out["reason"])
            self.assertEqual(posted, [])


class StopWaiting(LabRow):
    """A row the runner stops waiting for is stopped in the lab, and its cost and commits kept."""

    UNREACHABLE = {"status": "failed", "reason": "the lab could not be reached: timed out", "unreachable": True}
    STOPPED = {"status": "failed", "reason": "error_stopped: x", "costUsd": 2.5, "head": "f" * 40}

    def test_a_poll_the_lab_does_not_answer_is_tried_again_and_the_row_ends_as_the_lab_says(self):
        answers = [{"status": "running"}, self.UNREACHABLE, self.UNREACHABLE, {"status": "running"}, self.DONE]
        with tempfile.TemporaryDirectory() as d:
            out, posted, _ = self.run_lab(d, {"id": "V"}, answers)
        self.assertEqual(out["status"], "done")
        self.assertNotIn("/stop", "".join(p for _, p, _, _ in posted))

    def test_a_row_past_its_time_is_stopped_and_ends_failed_with_its_cost_and_last_tool_call(self):
        answers = [{"status": "running", "last": "bash pnpm test"}, {"status": "running"}, self.STOPPED]
        with (mock.patch.object(swarm, "LAB_ROW_MINUTES", 0), mock.patch.object(swarm, "LAB_WIND_DOWN_SECONDS", 0),
              tempfile.TemporaryDirectory() as d):
            out, posted, log = self.run_lab(d, {"id": "V"}, answers)
        stop = [(m, p, b) for m, p, b, _ in posted if p.endswith("/stop")]
        self.assertEqual(len(stop), 1)
        self.assertEqual(stop[0][0], "POST")
        self.assertEqual(stop[0][2]["reason"], "the lab row was still running 0 minutes past its 0-minute limit, at bash pnpm test")
        self.assertEqual((out["status"], out["cost_usd"]), ("failed", 2.5))
        self.assertEqual(out["reason"], "the lab row was still running 0 minutes past its 0-minute limit, at bash pnpm test")
        self.assertIn("stopping the row", log)

    def test_a_lab_that_stays_unreachable_has_its_row_stopped(self):
        answers = [self.UNREACHABLE, self.UNREACHABLE, self.STOPPED]
        with (mock.patch.object(swarm, "LAB_UNREACHABLE_SECONDS", 0), tempfile.TemporaryDirectory() as d):
            out, posted, _ = self.run_lab(d, {"id": "V"}, [{"status": "running"}, *answers])
        self.assertTrue(any(p.endswith("/stop") for _, p, _, _ in posted))
        self.assertEqual((out["status"], out["cost_usd"]), ("failed", 2.5))
        self.assertTrue(out["reason"].startswith("the lab did not answer for 0 minutes"), out["reason"])

    def test_a_stopped_row_that_does_not_end_keeps_the_cost_and_last_tool_call_of_its_last_answer(self):
        for stop_answer in ({"status": "running", "costUsd": 1.25}, self.UNREACHABLE):
            answers = [{"status": "running", "costUsd": 1.0, "last": "bash pnpm test"}, {"status": "running", "costUsd": 1.25}, stop_answer]
            with (self.subTest(stop_answer=stop_answer), mock.patch.object(swarm, "LAB_ROW_MINUTES", 0),
                  mock.patch.object(swarm, "LAB_WIND_DOWN_SECONDS", 0), mock.patch.object(swarm, "LAB_STOP_SECONDS", -1),
                  tempfile.TemporaryDirectory() as d):
                out, _, _ = self.run_lab(d, {"id": "V"}, answers)
            self.assertEqual((out["status"], out["cost_usd"]), ("failed", 1.25))
            self.assertIn("at bash pnpm test", out["reason"])
            self.assertIn("its cost is as of its last answer", out["reason"])

    def test_a_start_a_full_lab_turns_away_is_sent_again_and_the_rows_hour_starts_when_the_lab_takes_it(self):
        now = [0]

        def answers():
            # Each start the lab turns away takes an hour, the row's whole time once it runs.
            for _ in range(3):
                now[0] += swarm.LAB_ROW_MINUTES * 60 + swarm.LAB_WIND_DOWN_SECONDS
                yield {"status": "waiting", "reason": "1 row ahead"}
            yield {"status": "running"}
            yield self.DONE

        clock = types.SimpleNamespace(monotonic=lambda: now[0], time=time.time, sleep=time.sleep, strftime=time.strftime)
        with mock.patch.object(swarm, "time", clock), tempfile.TemporaryDirectory() as d:
            out, posted, log = self.run_lab(d, {"id": "V"}, answers())
            shown = swarm.last_tool(os.path.join(d, "V.log"))
        self.assertEqual(out["status"], "done")
        starts = [(m, p) for m, p, _, _ in posted if not p.endswith("/transcript") and m == "POST" and p != "/records"]
        self.assertEqual(len(starts), 4)
        self.assertEqual(len({p for _, p in starts}), 1)
        self.assertEqual(log.count(swarm.WAITING), 1)
        self.assertEqual(shown, "waiting for a lab slot: 1 row ahead")
        self.assertFalse(any(p.endswith("/stop") for _, p, _, _ in posted))

    def test_a_lab_answering_429_says_the_row_waits(self):
        def urlopen(request, *args, **kwargs):
            raise urllib.error.HTTPError(request.full_url, 429, "Too Many Requests", {}, io.BytesIO(b'{"status":"waiting","reason":"1 row ahead"}'))

        with (mock.patch.dict(os.environ, labs_env()),
              mock.patch.object(swarm.urllib.request, "urlopen", urlopen)):
            self.assertEqual(swarm.lab_call("POST", "/rows/V-1", {}), {"status": "waiting", "reason": "1 row ahead"})

        def page(request, timeout=None):
            raise urllib.error.HTTPError(request.full_url, 429, "Too Many Requests", {}, io.BytesIO(b"<html>"))
        with (mock.patch.dict(os.environ, labs_env("https://lab.invalid")),
              mock.patch.object(urllib.request, "urlopen", page)):
            self.assertEqual(swarm.lab_call("POST", "/rows/V-1", {}), {"status": "waiting"})

    def test_a_rows_waits_for_a_turn_are_not_its_hour(self):
        answers = [{"status": "running", "waitedSeconds": 60}, self.DONE]
        with (mock.patch.object(swarm, "LAB_ROW_MINUTES", 0), mock.patch.object(swarm, "LAB_WIND_DOWN_SECONDS", 0),
              tempfile.TemporaryDirectory() as d):
            out, posted, _ = self.run_lab(d, {"id": "V"}, answers)
        self.assertEqual(out["status"], "done")
        self.assertFalse(any(p.endswith("/stop") for _, p, _, _ in posted))

    def test_a_start_the_lab_never_received_ends_failed_without_a_stop(self):
        answers = [self.UNREACHABLE, {"status": "failed", "reason": "no such row", "costUsd": 0}]
        with tempfile.TemporaryDirectory() as d:
            out, posted, _ = self.run_lab(d, {"id": "V"}, answers)
        self.assertEqual(out["reason"], "the lab could not be reached to start the row")
        self.assertFalse(any(p.endswith("/stop") for _, p, _, _ in posted))

    def test_an_interrupted_runner_stops_its_row_in_the_lab(self):
        posted = []

        def lab_call(method, path, body=None, runs_in="cloudflare"):
            posted.append((method, path, body))
            return {"status": "running"}

        async def interrupted(log):
            task = asyncio.create_task(swarm.run_lab({"id": "V", "worktree": d, "role": "builder", "lab": "node"},
                                                     ROLES["builder"], "brief", log, {"swarm": "w"}))
            while not any(m == "GET" for m, _, _ in posted):
                await asyncio.sleep(0)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task

        with (tempfile.TemporaryDirectory() as d,
              mock.patch.object(swarm, "lab_call", lab_call),
              mock.patch.object(swarm, "git", lambda cwd, *a: ["row-v"] if a[0] == "branch" else ["abc123"]),
              mock.patch.object(swarm, "github_name", lambda path: "o/r"),
              mock.patch.object(swarm, "git_run", lambda cwd, *a: subprocess.CompletedProcess(a, 0, "", "")),
              mock.patch.object(swarm, "LAB_POLL_SECONDS", 0),
              mock.patch.dict(os.environ, labs_env()),
              open(os.path.join(d, "V.log"), "a", encoding="utf-8") as log):
            asyncio.run(interrupted(log))
        stop = [(m, b) for m, p, b in posted if p.endswith("/stop")]
        self.assertEqual(stop, [("POST", {"reason": "its runner was interrupted"})])


class LabCredentials(unittest.TestCase):
    """The runner reaches a lab by the owner's settings and reads its token itself, so no session handles one."""

    def test_an_adapter_is_the_address_and_token_of_its_section(self):
        with mock.patch.dict(os.environ, labs_env("https://cf.example", "https://local.example:8788")):
            self.assertEqual(swarm.adapter("cloudflare"), ("https://cf.example", "t", None))
            self.assertEqual(swarm.adapter("local"), ("https://local.example:8788", "local", None))
            self.assertEqual(swarm.adapter("host"), swarm.adapter("local"))

    def test_a_request_carries_the_token(self):
        seen = []

        def urlopen(request, *args, **kwargs):
            seen.append(request)
            return io.BytesIO(b'{"ok": true}')

        with mock.patch.dict(os.environ, labs_env()), mock.patch.object(swarm.urllib.request, "urlopen", urlopen):
            swarm.lab_call("GET", "/sessions?swarm=w")
        self.assertEqual(seen[0].full_url, "https://lab.example/sessions?swarm=w")
        self.assertEqual(seen[0].get_header("Authorization"), "Bearer t")

    def test_with_no_lab_in_the_settings_the_reason_names_the_setting(self):
        for runs_in, name in (("cloudflare", "`lab.url`"), ("local", "`local_lab.url`"), ("host", "`local_lab.url`")):
            url, token, why = swarm.adapter(runs_in)
            self.assertEqual((url, token), (None, None))
            self.assertIn(name, why)


class SettingsForAManifest(unittest.TestCase):
    """What `check` says of the owner's settings, before any row starts."""

    def problems(self, *rows, env):
        with mock.patch.dict(os.environ, env):
            return swarm.settings_problems({"rows": [{"id": f"R{i}", "role": "builder", **row} for i, row in enumerate(rows)]})

    def test_a_row_whose_lab_is_not_in_the_settings_is_refused_naming_the_setting(self):
        found = self.problems({"lab": "node"}, {"lab": "local"}, env=labs_env(cloudflare=None))
        self.assertEqual([p.split(",")[0] for p in found], ["`lab.url`", "`lab.token`", "`local_lab.url`", "`local_lab.token`"])
        self.assertEqual(self.problems({"lab": "claude-cloud"}, env=labs_env(cloudflare=None)), [])

    def test_the_caps_hold_a_rows_budget_its_roles_default_and_the_manifests_sum(self):
        env = labs_env(caps={"row_usd": 2, "wave_usd": 5})
        self.assertEqual(self.problems({"lab": "node"}, {"lab": "node", "budget_usd": 1}, env=env), [])
        self.assertEqual(self.problems({"lab": "node", "budget_usd": 3}, env=env),
                         ["R0: budget_usd is 3, over your settings' caps.row_usd, 2"])
        over = self.problems({"lab": "node"}, {"lab": "node", "escalate": "anthropic/x"}, env=env)
        self.assertEqual(len(over), 1)
        self.assertIn("have spent $0 and may spend $6 more, over your settings' caps.wave_usd, 5", over[0])
        with mock.patch.dict(os.environ, env):
            self.assertEqual(swarm.row_cap({"role": "builder"}), 2)
            self.assertIn("lab node on cloudflare, $2 cap", swarm.payers_text([{"id": "A", "role": "builder", "lab": "node"}]))

    def test_what_the_wave_has_spent_counts_and_what_runs_now(self):
        rows = [{"id": i, "role": "builder", "lab": "node", "budget_usd": 3} for i in "AB"]
        manifest = {"rows": rows}
        with mock.patch.dict(os.environ, labs_env(caps={"wave_usd": 10})):
            for state, starting, over in (({}, rows, None), ({"A": {"status": "failed", "cost_usd": 7}}, rows[:1], None),
                                          ({"A": {"status": "failed", "cost_usd": 7.5}}, rows[:1], "have spent $7.5 and may spend $3 more"),
                                          ({"A": {"status": "failed", "cost_usd": 5}, "B": {"status": "running"}}, rows[:1], "may spend $6 more")):
                said = swarm.over_wave(manifest, state, starting)
                self.assertTrue(said is None if over is None else over in said, (state, said))
            # A cloud session has no cap to add, and still none starts once the money is gone.
            cloud = [{"id": "C", "role": "builder", "lab": "claude-cloud"}]
            self.assertIsNone(swarm.over_wave({"rows": cloud}, {"C": {"cost_usd": 9}}, cloud))
            self.assertIn("have spent $10", swarm.over_wave({"rows": cloud}, {"C": {"cost_usd": 10}}, cloud))

    def test_check_run_and_fix_hold_a_manifest_to_the_caps_and_the_lab_is_sent_the_lower_one(self):
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            subprocess.run(["git", "init", "-q", "-b", "main", d], check=True)
            write_text(os.path.join(d, "PLAN.md"), "# p\n")
            write_text(os.path.join(d, "b.md"), "Do it.")
            path = os.path.join(d, "w.json")
            row = {"id": "A", "role": "verifier", "lab": "node", "credentials": "gateway", "worktree": d, "brief": "b.md"}

            def main(*argv, caps, **changes):
                write_json(path, {"swarm": "w", "repo": d, "plan": "PLAN.md", "base": "main", "state_dir": "state", "rows": [{**row, **changes}]})
                err = io.StringIO()
                with mock.patch.object(sys, "stderr", err), mock.patch.object(swarm, "run_row", side_effect=AssertionError("started")):
                    code, _ = run_main(*argv, **labs_env(caps=caps))
                return code, err.getvalue()

            self.assertEqual(main("check", path, caps={"row_usd": 2, "wave_usd": 2})[0], 0)
            for argv in (("check", path), ("run", path)):
                code, said = main(*argv, caps={"row_usd": 2}, budget_usd=3)
                self.assertEqual((code, "over your settings' caps.row_usd, 2" in said), (2, True), said)
                code, said = main(*argv, caps={"wave_usd": 2}, budget_usd=3)
                self.assertEqual((code, "over your settings' caps.wave_usd, 2" in said), (2, True), said)
            write_state(os.path.join(d, "state"), {"A": {"status": "failed", "cost_usd": 10}})
            code, said = main("fix", path, "A", os.path.join(d, "b.md"), caps={"wave_usd": 10}, budget_usd=1)
            self.assertEqual((code, "have spent $10" in said), (2, True), said)

    def test_no_settings_and_a_row_that_leaves_its_place_to_them_stops_with_the_name_of_what_is_missing(self):
        env = {**os.environ, **NO_SETTINGS}
        with tempfile.TemporaryDirectory() as d:
            write_text(os.path.join(d, "PLAN.md"), "# p\n")
            write_text(os.path.join(d, "b.md"), "Do it.")
            write_json(os.path.join(d, "w.json"), {"swarm": "w", "repo": d, "plan": "PLAN.md", "base": "main", "state_dir": "state", "rows": [
                {"id": "A", "role": "verifier", "credentials": "subscription", "worktree": d, "brief": "b.md"}]})
            done = subprocess.run([sys.executable, swarm.__file__, "check", os.path.join(d, "w.json")], env=env, capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stdout), (2, ""))
        self.assertIn("`runs_in`, where rows run by default, local or claude-cloud, is not set in", done.stderr)
        self.assertNotIn("Traceback", done.stderr)


class PushBranch(unittest.TestCase):
    """The runner's push of a container row's starting commit, tried again after a failure that may pass."""

    def pushes(self, *results):
        calls = []

        def git_run(cwd, *args):
            calls.append(args)
            code, err = results[min(len(calls), len(results)) - 1]
            return subprocess.CompletedProcess(args, code, "", err)

        with (mock.patch.object(swarm, "git_run", git_run), mock.patch.object(swarm, "PUSH_WAITS", (0, 0))):
            pushed = swarm.push_branch("/w", "row-a")
        return pushed, len(calls)

    def test_a_push_that_failed_to_connect_is_tried_again_until_it_passes(self):
        pushed, tries = self.pushes((128, "fatal: unable to access: Connection reset"), (0, ""))
        self.assertEqual((pushed.returncode, tries), (0, 2))

    def test_three_failed_tries_end_it(self):
        pushed, tries = self.pushes((128, "fatal: unable to access: Could not resolve host"))
        self.assertEqual((pushed.returncode, tries), (128, 3))

    def test_a_push_github_rejected_is_not_tried_again(self):
        for said in (" ! [rejected]        HEAD -> row-a (non-fast-forward)",
                     " ! [remote rejected] HEAD -> row-a (refusing to allow a Personal Access Token to create "
                     "or update workflow `.github/workflows/ci.yml` without `workflow` scope)"):
            pushed, tries = self.pushes((1, said))
            self.assertEqual((pushed.returncode, tries), (1, 1), said)


class Adapters(unittest.TestCase):
    """One manifest with a row on each adapter: Cloudflare, a container on this machine, and the machine itself.
    The network is a stand-in for urlopen; git is real, but for the pushes and fetches, which are recorded."""

    ENV = labs_env("https://cf.example", "https://local.example:8788")
    PLACES = (("C", "builder", "node", None), ("L", "builder", "local", "local"), ("H", "verifier", "host", "host"))
    # Were the runner to run it, `prepared.txt` would be in a worktree when the lab was called.
    PREPARE = shlex.join([sys.executable, "-c", "open('prepared.txt', 'w').write('ready')"])

    def wave(self, d):
        """A repository that ignores a `.dev.vars` it has, a worktree per row, a folder the host row may read,
        and the manifest, whose `prepare` writes `prepared.txt`. Returns the manifest's path and its rows."""
        repo = os.path.join(d, "repo")
        subprocess.run(["git", "init", "-b", "main", repo], capture_output=True, check=True)
        write_text(os.path.join(repo, ".gitignore"), ".dev.vars\nprepared.txt\n")
        write_text(os.path.join(repo, "docs", "PLAN-p.md"), "# PLAN-p\n")
        git_in(repo, "add", ".")
        git_in(repo, "commit", "-m", "base")
        write_text(os.path.join(repo, ".dev.vars"), "MODE=local\n")
        write_text(os.path.join(d, "brief.md"), "Do it.")
        rows = []
        for rid, role, lab, runs_in in self.PLACES:
            tree = os.path.join(d, rid)
            git_in(repo, "worktree", "add", "-b", f"row-{rid}", tree)
            rows.append({"id": rid, "role": role, "lab": lab, "worktree": tree, "brief": "brief.md",
                         "credentials": swarm.LABS[lab].credentials, **({"runs_in": runs_in} if runs_in else {}),
                         **({"owns": [f"{rid}.txt"]} if role == "builder" else {})})
        rows[2]["reads"] = [os.path.join(d, "explorer")]
        path = os.path.join(d, "manifest.json")
        write_json(path, {"swarm": "w", "repo": repo, "plan": "docs/PLAN-p.md", "base": "main", "state_dir": "state",
                          "prepare": [self.PREPARE], "copy": [".dev.vars"], "rows": rows})
        return path, rows

    def run_wave(self, d, path, rows):
        trees = {r["id"]: r["worktree"] for r in rows}
        seen, found, fetched = [], {}, []
        real_git_run = swarm.git_run

        def git_run(cwd, *args):
            if args[0] in ("push", "fetch"):
                fetched.append((os.path.basename(cwd), args[0]))
                return subprocess.CompletedProcess(args, 0, "", "")
            return real_git_run(cwd, *args)

        def urlopen(request, *args, **kwargs):
            body = json.loads(request.data) if request.data else None
            seen.append((request.get_method(), request.full_url, request.get_header("Authorization"), body))
            path = request.full_url.split("/", 3)[3]
            if path == "spend":
                return io.BytesIO(b'{"committedUsd": 1, "capUsd": 100}')
            if path == "records" or path.endswith("/transcript"):
                return io.BytesIO(b'{"ok": true}' if path == "records" else b"[]")
            tree = trees[path.split("/")[1].split("-")[0]]
            # What the row's worktree holds when the lab is asked to start it.
            found[tree] = {}
            for name in (".dev.vars", "prepared.txt"):
                if os.path.isfile(os.path.join(tree, name)):
                    with open(os.path.join(tree, name), encoding="utf-8") as fh:
                        found[tree][name] = fh.read()
            head = git_in(tree, "rev-parse", "HEAD").strip()
            return io.BytesIO(json.dumps({"status": "done", "report": report(), "costUsd": 0.1, "denials": 0,
                                          "head": head}).encode())

        with (mock.patch.object(swarm.urllib.request, "urlopen", urlopen),
              mock.patch.object(swarm, "github_name", lambda path: "o/r"),
              mock.patch.object(swarm, "git_run", git_run)):
            code, out = run_main("run", path, **self.ENV, SWARM_LEDGER=os.path.join(d, "home.jsonl"))
        lines = swarm.ledger.read(os.path.join(d, "state", "ledger.jsonl"))
        return code, out, seen, found, fetched, lines, read_state(os.path.join(d, "state"))

    def test_a_wave_with_one_row_on_each_adapter_runs_from_one_manifest(self):
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            path, rows = self.wave(d)
            code, out, seen, found, fetched, lines, saved = self.run_wave(d, path, rows)
        self.assertEqual(code, 0, out)
        # Before any row starts, the runner says what pays for each and the most the wave may spend on the credit.
        cap = swarm.ROLES["builder"].budget_usd
        self.assertTrue(out.startswith(f"C: API credit (gateway), lab node on cloudflare, ${cap:g} cap\n"
                                       f"L: Claude plan (subscription), lab local on local, ${cap:g} cap\n"
                                       f"H: Claude plan (subscription), lab host on host, "
                                       f"${swarm.ROLES['verifier'].budget_usd:g} cap\n"
                                       f"API credit: up to ${cap:g}, for C\n"), out)
        self.assertEqual({r: saved[r]["status"] for r in "CLH"}, {"C": "done", "L": "done", "H": "done"})
        starts = {url.split("/rows/")[1].split("-")[0]: (url.split("/rows/")[0], auth, body)
                  for method, url, auth, body in seen if method == "POST" and "/rows/" in url}
        self.assertEqual({r: starts[r][:2] for r in "CLH"},
                         {"C": ("https://cf.example", "Bearer t"),
                          "L": ("https://local.example:8788", "Bearer local"),
                          "H": ("https://local.example:8788", "Bearer local")})
        labs = {r: {k: v for k, v in starts[r][2].items()
                    if k in ("credentials", "sandbox", "hosts", "env", "instance", "workspace", "reads")} for r in "CLH"}
        self.assertEqual(labs["C"], {"credentials": "gateway", "sandbox": "container", "hosts": ["registry.npmjs.org"],
                                     "env": {}, "instance": "standard-1"})
        self.assertEqual(labs["L"], {"credentials": "subscription", "sandbox": "container",
                                     "hosts": ["registry.npmjs.org"], "env": swarm.LOCAL_ENV, "instance": "standard-1"})
        self.assertEqual(labs["H"], {"credentials": "subscription", "sandbox": "host", "hosts": [], "env": swarm.LOCAL_ENV,
                                     "workspace": os.path.join(d, "H"), "reads": [os.path.join(d, "explorer")]})
        # Every row carries the manifest's `prepare` to its lab, which runs it; the runner runs none.
        self.assertEqual({r: starts[r][2]["prepare"] for r in "CLH"}, {r: [self.PREPARE] for r in "CLH"})
        # The host row's worktree had `copy` before the lab was asked to start it; a container row's did not.
        self.assertEqual(found[os.path.join(d, "H")], {".dev.vars": "MODE=local\n"})
        self.assertEqual((found[os.path.join(d, "C")], found[os.path.join(d, "L")]), ({}, {}))
        # A host row works in its worktree: nothing is pushed for it or fetched back.
        self.assertEqual(sorted(fetched), [("C", "fetch"), ("C", "push"), ("L", "fetch"), ("L", "push")])
        # Every session reaches the one record, on Cloudflare, with where it ran and what paid for it.
        records = [(url, auth, body) for method, url, auth, body in seen if url.endswith("/records")]
        self.assertEqual({(url, auth) for url, auth, _ in records}, {("https://cf.example/records", "Bearer t")})
        self.assertEqual(sorted(body["row"] for _, _, body in records), ["C", "H", "L"])
        self.assertEqual({x["row"]: (x["runs_in"], x["model"]) for x in lines},
                         {"C": ("cloudflare", "cloudflare-ai-gateway/claude-sonnet-5-5"),
                          "L": ("local", "claude-bridge/claude-sonnet-5-5"),
                          "H": ("host", "claude-bridge/claude-sonnet-5-5")})
        self.assertEqual(sorted(body["session"] for _, _, body in records), sorted(x["session"] for x in lines))

    def test_check_refuses_a_lab_whose_sandbox_disagrees_with_runs_in(self):
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            path, rows = self.wave(d)
            code, out = run_main("check", path, **self.ENV)
            for rid, lab, runs_in in (("H", "host", "local"), ("L", "node", "host")):
                manifest = swarm.load(path)
                manifest["rows"] = [{**r, "lab": lab, "runs_in": runs_in} if r["id"] == rid else r
                                    for r in manifest["rows"]]
                write_json(path, manifest)
                err = io.StringIO()
                with mock.patch.object(sys, "stderr", err):
                    refused, _ = run_main("check", path)
                with self.subTest(row=rid):
                    self.assertEqual(refused, 2)
                    self.assertIn(f"{rid}: lab {lab} has sandbox: ", err.getvalue())
        self.assertEqual(code, 0, out)
        self.assertIn("manifest is sound", out)


class CheckedElsewhere(unittest.TestCase):
    """A row whose only shortfall is checks its sandbox could not run is done once each passed elsewhere."""

    def ran(self, d, checks, outcome="done"):
        """A git repository whose one row ran once, reporting `checks`; returns (manifest, state folder, head)."""
        subprocess.run(["git", "init", "-b", "main", d], capture_output=True, check=True)
        write_text(os.path.join(d, "brief.md"), "Build it.")
        # The swarm's working folder is ignored, as in a real repository: the ownership check passes it over.
        write_text(os.path.join(d, ".gitignore"), "state/\nhome.jsonl\nwave.json\nreview.md\n")
        git_in(d, "add", ".")
        git_in(d, "commit", "-m", "base")
        row = {"id": "B", "role": "builder", "lab": "node", "worktree": d, "brief": "brief.md", "owns": ["brief.md"],
               "escalate": "anthropic/claude-opus-5-5"}
        manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "HEAD", "rows": [row]}
        sessions = []

        async def run_lab(row_, role, prompt, log, manifest_):
            sessions.append(prompt)
            got = {**report(*checks), "outcome": outcome}
            return {"session_id": f"lab-{len(sessions)}", "cost_usd": 0.5, "report": got, **swarm.verdict(got)}

        with (mock.patch.object(swarm, "run_lab", run_lab), mock.patch.object(sys, "stdout", io.StringIO()),
              mock.patch.dict(os.environ, {"SWARM_LEDGER": os.path.join(d, "home.jsonl")})):
            asyncio.run(swarm.run(manifest, d, set()))
        write_json(os.path.join(d, "wave.json"), manifest)
        self.sessions = sessions
        return os.path.join(d, "wave.json"), os.path.join(d, "state"), git_in(d, "rev-parse", "HEAD").strip()

    def checked(self, d, manifest, *argv):
        err = io.StringIO()
        with mock.patch.object(sys, "stderr", err):
            code, out = run_main("checked", manifest, "B", *argv, SWARM_LEDGER=os.path.join(d, "home.jsonl"))
        return code, out + err.getvalue()

    E2E, UNIT = "pnpm test:e2e", "pnpm test:unit"

    def test_each_check_that_could_not_run_passes_elsewhere_and_the_row_is_done_with_the_labs_outcome_kept(self):
        with tempfile.TemporaryDirectory() as d:
            manifest, state_dir, head = self.ran(d, [("pnpm test", "pass", "final"), (self.E2E, "not_run", "final"),
                                                     (self.UNIT, "not_run", "final")])
            # Not escalated: a stronger model cannot run what the sandbox lacks.
            self.assertEqual(len(self.sessions), 1)
            self.assertEqual(read_state(state_dir)["B"]["not_run"], [self.E2E, self.UNIT])
            code, text = self.checked(d, manifest, self.E2E, "--where", "local", "--commit", head[:10])
            self.assertEqual(code, 0, text)
            self.assertIn(f"still to check elsewhere: `{self.UNIT}`", text)
            self.assertEqual(read_state(state_dir)["B"]["status"], "partial")
            code, text = self.checked(d, manifest, self.UNIT, "--where", "ci", "--commit", head)
            self.assertEqual(code, 0, text)
            self.assertIn("the row is done (the lab said partial)", text)
            saved = read_state(state_dir)["B"]
            lines = swarm.ledger.read(os.path.join(state_dir, "ledger.jsonl"))
            home = swarm.ledger.read(os.path.join(d, "home.jsonl"))
        self.assertEqual((saved["status"], saved["lab_status"]), ("done", "partial"))
        self.assertNotIn("reason", saved)
        self.assertEqual(saved["checked_elsewhere"], [{"command": self.E2E, "where": "local", "commit": head},
                                                      {"command": self.UNIT, "where": "ci", "commit": head}])
        # The session's line keeps the lab's outcome; a line per check says where it passed.
        self.assertEqual([x["status"] for x in lines], ["partial", "partial", "done"])
        self.assertEqual([x.get("checked", {}).get("where") for x in lines], [None, "local", "ci"])
        self.assertEqual(lines[1]["session"], "lab-1")
        self.assertEqual(home, lines)
        # A check passed elsewhere is not a session.
        self.assertEqual(swarm.ledger.rows(lines)[0]["sessions"], 1)

    def test_a_check_not_on_the_list_a_wrong_commit_or_a_row_that_failed_a_check_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            manifest, state_dir, head = self.ran(d, [(self.E2E, "not_run", "final")])
            code, text = self.checked(d, manifest, "pnpm lint", "--where", "local", "--commit", head)
            self.assertEqual(code, 1)
            self.assertIn(f"not one of the checks its sandbox could not run: `{self.E2E}`", text)
            write_text(os.path.join(d, "brief.md"), "More.")
            git_in(d, "commit", "-am", "more")
            code, text = self.checked(d, manifest, self.E2E, "--where", "local", "--commit", head)
            self.assertEqual(code, 1)
            self.assertIn("is not the commit its worktree is at", text)
            self.assertEqual(read_state(state_dir)["B"]["status"], "partial")
        with tempfile.TemporaryDirectory() as d:
            manifest, state_dir, head = self.ran(d, [("pnpm test", "fail", "final"), (self.E2E, "not_run", "final")])
            code, text = self.checked(d, manifest, self.E2E, "--where", "local", "--commit", head)
            self.assertEqual(code, 1)
            self.assertIn("ended failed with no check its sandbox could not run", text)
            self.assertEqual(read_state(state_dir)["B"]["status"], "failed")

    def test_where_is_local_or_ci(self):
        err = io.StringIO()
        with mock.patch.object(sys, "stderr", err), self.assertRaises(SystemExit) as refused:
            run_main("checked", "wave.json", "B", self.E2E, "--where", "mac", "--commit", "c1")
        self.assertEqual(refused.exception.code, 2)
        self.assertIn("argument --where: invalid choice: 'mac'", err.getvalue())

    def test_a_fix_round_forgets_what_was_checked_elsewhere_for_the_commit_before_it(self):
        with tempfile.TemporaryDirectory() as d:
            manifest, state_dir, head = self.ran(d, [(self.E2E, "not_run", "final")])
            self.checked(d, manifest, self.E2E, "--where", "local", "--commit", head)
            write_text(os.path.join(d, "review.md"), "Again.")

            async def run_lab(row, role, prompt, log, manifest_):
                return {"session_id": "lab-2", "status": "done", "report": report()}

            with (mock.patch.object(swarm, "run_lab", run_lab), mock.patch.object(sys, "stdout", io.StringIO()),
                  mock.patch.dict(os.environ, {"SWARM_LEDGER": os.path.join(d, "home.jsonl")})):
                asyncio.run(swarm.fix(swarm.load(manifest), d, "B", os.path.join(d, "review.md")))
            saved = read_state(state_dir)["B"]
        self.assertEqual(saved["status"], "done")
        for key in ("not_run", "checked_elsewhere", "lab_status"):
            self.assertNotIn(key, saved)


class Escalate(unittest.TestCase):
    """A row with `escalate` that fails on its role's model runs once more on the stronger one, and not again."""

    def run_row(self, d, outcomes, escalate="anthropic/claude-opus-5-5", fix=False):
        sessions = []
        outcomes = iter(outcomes)

        async def run_lab(row, role, prompt, log, manifest):
            sessions.append((role.model, prompt))
            return {"session_id": f"lab-{len(sessions)}", "cost_usd": 0.5, **next(outcomes)}

        write_text(os.path.join(d, "brief.md"), "Build it.")
        row = {"id": "B", "role": "builder", "lab": "node", "worktree": d, "brief": "brief.md", "owns": ["a.txt"],
               **({"escalate": escalate} if escalate else {})}
        manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "main", "rows": [row]}
        out = io.StringIO()
        with (mock.patch.object(swarm, "run_lab", run_lab), mock.patch.object(sys, "stdout", out),
              mock.patch.dict(os.environ, {"SWARM_LEDGER": os.path.join(d, "home.jsonl")})):
            code = asyncio.run(swarm.run(manifest, d, set()))
            if fix:
                write_text(os.path.join(d, "review.md"), "Still wrong.")
                asyncio.run(swarm.fix(manifest, d, "B", os.path.join(d, "review.md")))
        lines = swarm.ledger.read(os.path.join(d, "state", "ledger.jsonl"))
        return code, sessions, lines, read_state(os.path.join(d, "state"))["B"]

    FAILED = {"status": "failed", "reason": "2 of its checks failed: pnpm test"}

    def test_a_failed_row_is_started_once_more_on_the_escalate_model_and_not_a_third_time(self):
        with tempfile.TemporaryDirectory() as d:
            code, sessions, lines, saved = self.run_row(d, [self.FAILED, self.FAILED, self.FAILED], fix=True)
        self.assertEqual(code, 1)
        # Two sessions in the run, the second on the stronger model; a later fix round stays on it.
        self.assertEqual([model for model, _ in sessions],
                         ["anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5"])
        first, second, fixing = (prompt for _, prompt in sessions)
        self.assertEqual(first, "Build it.")
        self.assertTrue(second.startswith("Build it.\n\n# Second attempt"), second)
        self.assertIn("ended failed: 2 of its checks failed: pnpm test", second)
        self.assertNotIn("# Second attempt", fixing)
        self.assertEqual([x["model"] for x in lines],
                         ["cloudflare-ai-gateway/claude-sonnet-5-5", "cloudflare-ai-gateway/claude-opus-5-5",
                          "cloudflare-ai-gateway/claude-opus-5-5"])
        self.assertEqual((saved["model"], saved["escalated"], saved["fix_rounds"]),
                         ("anthropic/claude-opus-5-5", True, 1))
        self.assertAlmostEqual(saved["cost_usd"], 1.5)

    def test_a_partial_row_escalates_and_one_done_on_the_stronger_model_ends_done(self):
        with tempfile.TemporaryDirectory() as d:
            code, sessions, lines, saved = self.run_row(
                d, [{"status": "partial", "reason": "ran out of ideas"}, {"status": "done"}])
        self.assertEqual(code, 0)
        self.assertEqual(len(sessions), 2)
        self.assertEqual([x["status"] for x in lines], ["partial", "done"])
        self.assertEqual(saved["status"], "done")

    def test_a_limit_a_budget_or_a_row_without_escalate_is_not_started_again(self):
        for outcome, escalate in (({"status": "failed", "reason": "error_max_budget_usd"}, "anthropic/claude-opus-5-5"),
                                  ({"status": "failed", "reason": "error_month_budget"}, "anthropic/claude-opus-5-5"),
                                  ({"status": "blocked", "reason": "no plan"}, "anthropic/claude-opus-5-5"),
                                  (self.FAILED, None)):
            with self.subTest(outcome=outcome, escalate=escalate), tempfile.TemporaryDirectory() as d:
                _, sessions, lines, saved = self.run_row(d, [outcome], escalate=escalate)
                self.assertEqual(len(sessions), 1)
                self.assertEqual(saved["model"], "anthropic/claude-sonnet-5-5")
                self.assertNotIn("escalated", saved)


class Labs(unittest.TestCase):
    def test_labs_lists_each_lab_file(self):
        code, out = run_main("labs")
        self.assertEqual(code, 0)
        listed = {line.split()[0]: line.split()[1:4] for line in out.splitlines()}
        self.assertEqual(listed, {"claude-cloud": ["session", "subscription", "-"],
                                  "host": ["host", "subscription", "-"],
                                  "local": ["container", "subscription", "standard-1"],
                                  "node": ["container", "gateway", "standard-1"],
                                  "node-large": ["container", "gateway", "standard-2"],
                                  "node-python": ["container", "gateway", "standard-2"]})


class Wave(unittest.TestCase):
    def test_a_wave_of_a_builder_and_a_verifier_runs_in_the_lab(self):
        def lab_call(method, path, body=None, runs_in="cloudflare"):
            if path == "/records":
                return {"ok": True}
            if path.endswith("/transcript"):
                return []
            return {"status": "running", "last": "bash ls"} if method == "POST" else LabRow.DONE

        with tempfile.TemporaryDirectory() as d:
            write_text(os.path.join(d, "brief.md"), "Check it.")
            rows = [{"id": "B", "role": "builder", "lab": "node", "worktree": os.path.join(d, "b"),
                     "brief": "brief.md", "owns": ["a.txt"]},
                    {"id": "G", "role": "verifier", "lab": "node", "worktree": os.path.join(d, "g"),
                     "brief": "brief.md", "after": ["B"]}]
            for row in rows:
                os.makedirs(row["worktree"])
            manifest = {"repo": d, "swarm": "w", "state_dir": "state", "base": "main", "rows": rows}
            out = io.StringIO()
            with (mock.patch.object(swarm, "lab_call", lab_call),
                  mock.patch.object(swarm, "git", lambda cwd, *a: ["row"] if a[0] == "branch" else []),
                  mock.patch.object(swarm, "github_name", lambda path: "o/r"),
                  mock.patch.object(swarm, "git_run", lambda cwd, *a: subprocess.CompletedProcess(a, 0, "", "")),
                  mock.patch.object(swarm, "LAB_POLL_SECONDS", 0),
                  mock.patch.object(sys, "stdout", out),
                  mock.patch.dict(os.environ, {**labs_env(), "SWARM_LEDGER": os.path.join(d, "home.jsonl")})):
                code = asyncio.run(swarm.run(manifest, d, set()))
            saved = read_state(os.path.join(d, "state"))
        self.assertEqual(code, 0, out.getvalue())
        self.assertEqual((saved["B"]["status"], saved["G"]["status"]), ("done", "done"))
        self.assertEqual((saved["B"]["model"], saved["G"]["model"]),
                         ("anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5-5"))
        self.assertNotIn("harness", saved["B"])


if __name__ == "__main__":
    unittest.main()


class DetachedGate(unittest.TestCase):
    """A gate checks out a commit, so its worktree is detached."""

    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.repo = os.path.join(os.path.realpath(d.name), "repo")
        subprocess.run(["git", "init", "-b", "main", self.repo], capture_output=True, check=True)
        write_text(os.path.join(self.repo, "a.txt"), "a\n")
        git_in(self.repo, "add", ".")
        git_in(self.repo, "commit", "-m", "a")
        self.tree = os.path.join(os.path.realpath(d.name), "gate")
        git_in(self.repo, "worktree", "add", "--detach", self.tree, "main")
        self.manifest = {"swarm": "plan wave", "rows": []}

    def test_a_read_only_rows_detached_worktree_is_put_on_a_branch_of_its_own_at_the_same_commit(self):
        head = git_in(self.tree, "rev-parse", "HEAD").strip()
        row = {"id": "gate1", "role": "verifier", "worktree": self.tree}
        self.assertEqual(swarm.row_branch(row, ROLES["verifier"], self.manifest), ("swarm/plan-wave-read/gate1", None))
        self.assertEqual(git_in(self.tree, "branch", "--show-current").strip(), "swarm/plan-wave-read/gate1")
        self.assertEqual(git_in(self.tree, "rev-parse", "HEAD").strip(), head)

    def test_a_gates_branch_stands_beside_the_branch_of_the_wave_it_reviews(self):
        # The wave's branch exists while its gate runs, and git holds no `a/b` beside an `a`.
        manifest = {"swarm": "accounts-wave-1", "plan": "docs/plans/PLAN-accounts.md", "rows": []}
        git_in(self.repo, "branch", swarm.wave_branch(manifest, "wave-1.json"))
        branch, why = swarm.row_branch({"id": "gate1", "role": "verifier", "worktree": self.tree}, ROLES["verifier"], manifest)
        self.assertIsNone(why)
        self.assertEqual(git_in(self.tree, "branch", "--show-current").strip(), branch)

    def test_a_writing_rows_detached_worktree_is_refused_with_what_to_do(self):
        row = {"id": "b1", "role": "builder", "worktree": self.tree}
        branch, why = swarm.row_branch(row, ROLES["builder"], self.manifest)
        self.assertIsNone(branch)
        self.assertIn("detached HEAD", why)
        self.assertEqual(git_in(self.tree, "branch", "--show-current").strip(), "")

    def test_a_row_on_a_branch_keeps_it(self):
        git_in(self.tree, "switch", "-c", "row/one")
        row = {"id": "gate1", "role": "verifier", "worktree": self.tree}
        self.assertEqual(swarm.row_branch(row, ROLES["verifier"], self.manifest), ("row/one", None))
