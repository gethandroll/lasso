"""hooklib against real git checkouts and a stand-in lasso.py that records how it was called."""
import importlib
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest

HOOKS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "hooks")
sys.path.insert(0, HOOKS)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from settings_file import lasso_env  # noqa: E402

# Records each call as a line of JSON, waits, then prints the answer the test queued for that command, or its stdin back.
STAND_IN = """
import json, os, sys, time
calls, stdin = os.environ["STAND_IN_CALLS"], sys.stdin.read()
with open(calls, "a") as out:
    out.write(json.dumps({"argv": sys.argv[1:], "stdin": stdin}) + "\\n")
time.sleep(float(os.environ.get("STAND_IN_WAIT", "0")))
answer = json.loads(os.environ.get("STAND_IN_ANSWERS", "{}")).get(sys.argv[1], "echo")
if answer == "echo":
    sys.stdout.write(stdin)
elif answer is not None:
    sys.stdout.write(json.dumps(answer))
"""


def git(cwd, *args):
    subprocess.run(["git", "-C", cwd, *args], check=True, capture_output=True)


def checkout(root, branch, origin="git@github.com:acme/app.git"):
    """A git checkout on `branch` whose default branch is main."""
    os.makedirs(root)
    git(root, "init", "-q", "-b", "main")
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first")
    if origin:
        git(root, "remote", "add", "origin", origin)
    if branch != "main":
        git(root, "checkout", "-q", "-b", branch)
    return root


class HooklibTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.calls = os.path.join(self.tmp.name, "calls.jsonl")
        stand_in = os.path.join(self.tmp.name, "lasso.py")
        with open(stand_in, "w") as out:
            out.write(STAND_IN)
        self.stand_in = stand_in
        self.env = {"STAND_IN_CALLS": self.calls, **lasso_env("https://lasso.example")}
        self.saved = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(self.saved)))

    def lib(self, answers=None, wait=0):
        """hooklib loaded afresh, as a hook loads it: its budget starts now."""
        os.environ.update(self.env, STAND_IN_ANSWERS=json.dumps(answers or {}), STAND_IN_WAIT=str(wait))
        import hooklib

        importlib.reload(hooklib)
        hooklib.LASSO_PY = self.stand_in
        return hooklib

    def called(self):
        if not os.path.exists(self.calls):
            return []
        with open(self.calls) as lines:
            return [json.loads(line) for line in lines]

    def repo(self, branch, **kwargs):
        return checkout(os.path.join(self.tmp.name, "repo-" + branch.replace("/", "_")), branch, **kwargs)

    def test_read_event_takes_json_and_survives_anything_else(self):
        lib = self.lib()
        for text, expected in (('{"session_id": "s1"}', {"session_id": "s1"}), ("not json", {}), ("[1]", {}), ("", {})):
            sys.stdin = io.StringIO(text)
            self.addCleanup(setattr, sys, "stdin", sys.__stdin__)
            self.assertEqual(lib.read_event(), expected)

    def test_repo_and_branch_reads_origin_in_both_forms_and_knows_the_default(self):
        lib = self.lib()
        self.assertEqual(lib.repo_and_branch(self.repo("feature/x")), ("acme/app", "feature/x", False))
        self.assertEqual(lib.repo_and_branch(self.repo("main")), ("acme/app", "main", True))
        https = checkout(os.path.join(self.tmp.name, "https"), "topic", origin="https://github.com/acme/site.git")
        self.assertEqual(lib.repo_and_branch(https), ("acme/site", "topic", False))

    def test_repo_and_branch_follows_origins_default_when_it_is_not_main(self):
        lib = self.lib()
        root = self.repo("trunk-work")
        git(root, "update-ref", "refs/remotes/origin/trunk-work", "HEAD")
        git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk-work")
        self.assertEqual(lib.repo_and_branch(root), ("acme/app", "trunk-work", True))

    def test_repo_and_branch_is_none_outside_git_without_origin_or_detached(self):
        lib = self.lib()
        plain = os.path.join(self.tmp.name, "plain")
        os.makedirs(plain)
        self.assertIsNone(lib.repo_and_branch(plain))
        self.assertIsNone(lib.repo_and_branch(os.path.join(self.tmp.name, "missing")))
        self.assertIsNone(lib.repo_and_branch(None))
        self.assertIsNone(lib.repo_and_branch(checkout(os.path.join(self.tmp.name, "no-origin"), "topic", origin=None)))
        detached = self.repo("gone")
        git(detached, "checkout", "-q", "--detach")
        self.assertIsNone(lib.repo_and_branch(detached))

    def test_the_key_rule_writes_what_a_key_cannot_hold_as_a_dash(self):
        lib = self.lib()
        self.assertEqual(lib.plan_key("acme/app", "feature/x"), "acme/app/feature-x")
        self.assertEqual(lib.unit_key("acme/app", "feature/x"), "acme/app/feature-x/session")
        self.assertEqual(lib.plan_key("acme/app", "fix#12 now"), "acme/app/fix-12-now")
        self.assertEqual(lib.plan_key("acme/app", "v1.2_rc@x"), "acme/app/v1.2_rc@x")

    def test_first_line_skips_blank_lines_and_cuts(self):
        lib = self.lib()
        self.assertEqual(lib.first_line("\n\n  Done: the tests pass.  \nMore.", 500), "Done: the tests pass.")
        self.assertEqual(lib.first_line("abcdef", 3), "abc")
        self.assertEqual(lib.first_line("", 10), "")
        self.assertEqual(lib.first_line(None, 10), "")

    def test_unit_for_asks_lasso_once_and_answers_only_when_there_is_a_unit(self):
        view = {"unit": {"key": "acme/app/feature-x/session"}, "plan": {"key": "acme/app/feature-x"}, "open": [], "settled": []}
        root = self.repo("feature/x")
        self.assertEqual(self.lib({"session": view}).unit_for({"session_id": "s1", "cwd": root}), view)
        self.assertEqual(self.called(), [{"argv": ["session", "--repo", "acme/app", "--branch", "feature/x", "--session", "s1"], "stdin": ""}])
        self.assertIsNone(self.lib({"session": {"unit": None, "plan": None, "open": [], "settled": []}}).unit_for({"session_id": "s1", "cwd": root}))
        self.assertIsNone(self.lib({"session": None}).unit_for({"session_id": "s1", "cwd": root}))

    def test_unit_for_calls_nothing_without_a_session_or_a_checkout(self):
        lib = self.lib()
        self.assertIsNone(lib.unit_for({"cwd": self.repo("feature/x")}))
        self.assertIsNone(lib.unit_for({"session_id": "s1", "cwd": self.tmp.name}))
        self.assertIsNone(lib.unit_for({}))
        self.assertEqual(self.called(), [])

    def test_ensure_unit_gives_the_unit_there_is_and_writes_nothing(self):
        unit = {"key": "acme/app/other/row"}
        lib = self.lib({"session": {"unit": unit, "plan": {}, "open": [], "settled": []}})
        self.assertEqual(lib.ensure_unit({"session_id": "s1", "cwd": self.repo("feature/x")}), unit)
        self.assertEqual([call["argv"][0] for call in self.called()], ["session"])

    def test_ensure_unit_makes_the_plan_then_the_unit_on_a_feature_branch(self):
        root = self.repo("feature/x")
        lib = self.lib({"session": {"unit": None, "plan": None, "open": [], "settled": []}})
        made = lib.ensure_unit({"session_id": "s1", "cwd": root})
        session, plan, unit = self.called()
        self.assertEqual(session["argv"][0], "session")
        self.assertEqual(plan["argv"], ["plan"])
        self.assertEqual(json.loads(plan["stdin"]), {"key": "acme/app/feature-x", "repo": "acme/app", "title": "feature x", "stage": "building", "session_made": True})
        self.assertEqual(unit["argv"], ["unit"])
        expected = {
            "key": "acme/app/feature-x/session",
            "plan": "acme/app/feature-x",
            "title": "feature x",
            "session_title": "feature x",
            "branch": "feature/x",
            "state": "working",
            "host": "local",
            "session": "s1",
            "folder": root,
        }
        self.assertEqual(json.loads(unit["stdin"]), expected)
        self.assertEqual(made, expected)

    def test_ensure_unit_uses_session_title_and_binds_worktree(self):
        root = self.repo("claude/fix-the-very-long-branch-name")
        lib = self.lib({"session": {"unit": None, "plan": None, "open": [], "settled": []}})
        lib.ensure_unit({"session_id": "s1", "cwd": root, "session_title": "Tighten Lasso UX and dispatch"})
        self.assertEqual(json.loads(self.called()[1]["stdin"])["title"], "Tighten Lasso UX and dispatch")
        self.assertEqual(lib.bound_plan(root, "s1"), "acme/app/claude-fix-the-very-long-branch-name")

    def test_a_binding_holds_only_on_the_branch_it_was_made_on(self):
        root = self.repo("feature/x")
        lib = self.lib()
        self.assertTrue(lib.bind_plan(root, "acme/app/old-plan", "s1"))
        self.assertEqual(lib.bound_plan(root, "s1"), "acme/app/old-plan")
        git(root, "checkout", "-q", "-b", "feature/y")
        self.assertIsNone(lib.bound_plan(root, "s1"))
        git(root, "checkout", "-q", "feature/x")
        self.assertEqual(lib.bound_plan(root, "s1"), "acme/app/old-plan")
        git(root, "checkout", "-q", "--detach")
        self.assertIsNone(lib.bound_plan(root, "s1"))
        self.assertIsNone(lib.bind_plan(root, "acme/app/detached", "s1"))

    def test_two_sessions_in_one_checkout_each_keep_their_own_binding(self):
        root = self.repo("main")
        lib = self.lib()
        self.assertTrue(lib.bind_plan(root, "acme/app/ios-testflight", "sess-a"))
        self.assertTrue(lib.bind_plan(root, "acme/app/chatgpt-directory", "sess-b"))
        self.assertEqual(lib.bound_plan(root, "sess-a"), "acme/app/ios-testflight")
        self.assertEqual(lib.bound_plan(root, "sess-b"), "acme/app/chatgpt-directory")
        self.assertIsNone(lib.bound_plan(root, "sess-c"))
        self.assertIsNone(lib.bound_plan(root, None))
        self.assertIsNone(lib.bind_plan(root, "acme/app/plan", None))
        self.assertFalse(os.path.exists(os.path.join(root, ".git", "lasso-plan")))

    def test_a_session_is_never_bound_to_a_plan_of_another_repo(self):
        root = self.repo("main")
        lib = self.lib()
        self.assertIsNone(lib.bind_plan(root, "acme/site/runner-creds", "s1"))
        self.assertIsNone(lib.bind_plan(root, "acme/application/x", "s1"))
        self.assertIsNone(lib.bound_plan(root, "s1"))
        # A binding written by hand, or before a checkout changed origin, to another repo's plan says nothing.
        os.makedirs(os.path.join(root, ".git", "lasso-plans"))
        with open(os.path.join(root, ".git", "lasso-plans", "s1"), "w") as out:
            out.write("acme/site/runner-creds\nmain\n")
        self.assertIsNone(lib.bound_plan(root, "s1"))

    def test_a_session_id_cannot_write_outside_the_bindings_folder(self):
        root = self.repo("main")
        lib = self.lib()
        path = lib.bind_plan(root, "acme/app/plan", "../../escape")
        self.assertEqual(os.path.dirname(path), os.path.join(root, ".git", "lasso-plans"))
        self.assertIsNone(lib.bind_plan(root, "acme/app/plan", ".."))

    def test_a_binding_with_no_branch_holds_nothing(self):
        root = self.repo("feature/x")
        lib = self.lib()
        os.makedirs(os.path.join(root, ".git", "lasso-plans"))
        with open(os.path.join(root, ".git", "lasso-plans", "s1"), "w") as out:
            out.write("acme/app/old-plan\n")
        self.assertIsNone(lib.bound_plan(root, "s1"))

    def test_bind_plan_answers_none_when_the_gitdir_cannot_be_written(self):
        root = self.repo("feature/x")
        lib = self.lib()
        os.chmod(os.path.join(root, ".git"), 0o500)
        self.addCleanup(os.chmod, os.path.join(root, ".git"), 0o700)
        self.assertIsNone(lib.bind_plan(root, "acme/app/plan", "s1"))

    def test_clean_status_line_skips_headers_and_filler(self):
        lib = self.lib()
        self.assertEqual(lib.clean_status_line("## Summary\n\nSure!\nImplemented the dispatch queue and tests.\n"), "Implemented the dispatch queue and tests.")

    def test_ensure_unit_makes_nothing_on_the_default_branch_outside_git_or_when_lasso_is_silent(self):
        empty = {"session": {"unit": None, "plan": None, "open": [], "settled": []}}
        self.assertIsNone(self.lib(empty).ensure_unit({"session_id": "s1", "cwd": self.repo("main")}))
        self.assertIsNone(self.lib(empty).ensure_unit({"session_id": "s1", "cwd": self.tmp.name}))
        self.assertIsNone(self.lib({"session": None}).ensure_unit({"session_id": "s1", "cwd": self.repo("feature/x")}))
        self.assertEqual([call["argv"][0] for call in self.called()], ["session", "session"])

    def test_ensure_unit_stops_when_the_plan_is_refused(self):
        lib = self.lib({"session": {"unit": None, "plan": None, "open": [], "settled": []}, "plan": None})
        self.assertIsNone(lib.ensure_unit({"session_id": "s1", "cwd": self.repo("feature/x")}))
        self.assertEqual([call["argv"][0] for call in self.called()], ["session", "plan"])

    def test_every_call_shares_one_budget(self):
        lib = self.lib({"session": {"unit": None}}, wait=2)
        started = time.monotonic()
        answers = [lib.lasso("session") for _ in range(5)]
        self.assertLess(time.monotonic() - started, 6.5)
        self.assertEqual(answers[-1], None)
        self.assertLessEqual(len(self.called()), 3)
        self.assertEqual(lib.remaining(), 0.0)


if __name__ == "__main__":
    unittest.main()
