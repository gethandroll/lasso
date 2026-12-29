"""Tests for PostToolUse: live activity breadcrumbs and automatic PR/preview/main landing detection."""
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import FakeLasso  # noqa: E402
from hook_harness import HOOKS, checkout, requests_of, run_hook, unit_writes  # noqa: E402
from settings_file import settings_env  # noqa: E402

sys.path.insert(0, HOOKS)
import post_tool_use  # noqa: E402


class PostToolUseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = checkout(os.path.join(self.tmp.name, "repo"), "feat-landing")
        self.unit = {
            "key": "acme/app/feat-landing/session",
            "plan": "acme/app/feat-landing",
            "title": "Feature landing",
            "state": "working",
            "pulls": [],
        }
        self.session = {"unit": self.unit, "plan": {"key": "acme/app/feat-landing", "repo": "acme/app"}, "open": [], "settled": []}
        saved = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(saved)))
        os.environ["CLAUDE_PLUGIN_DATA"] = os.path.join(self.tmp.name, "data")
        # A stand-in gh: `gh pr view` answers FAKE_GH_VIEW, and records how it was called.
        bin_dir = os.path.join(self.tmp.name, "bin")
        os.makedirs(bin_dir)
        self.gh_calls = os.path.join(self.tmp.name, "gh-calls")
        with open(os.path.join(bin_dir, "gh"), "w") as gh:
            gh.write(f"#!/bin/sh\necho \"$@\" >> {self.gh_calls}\nprintf '%s' \"$FAKE_GH_VIEW\"\n")
        os.chmod(os.path.join(bin_dir, "gh"), 0o755)
        os.environ["PATH"] = bin_dir + os.pathsep + os.environ["PATH"]

    def bash(self, command, stdout="", **kwargs):
        """Runs the hook for a Bash call against a fresh FakeLasso; answers the fake."""
        with FakeLasso(session=self.session) as fake:
            done = run_hook(
                "post_tool_use.py",
                {
                    "hook_event_name": "PostToolUse",
                    "session_id": kwargs.get("session", "s1"),
                    "cwd": self.repo,
                    "tool_name": "Bash",
                    "tool_input": {"command": command},
                    "tool_response": {"stdout": stdout},
                },
                fake.url,
            )
        self.assertEqual((done.returncode, done.stdout), (0, ""))
        return fake

    def landings(self, fake):
        return [body for method, path, body in requests_of(fake) if method == "POST" and path.endswith("/landing")]

    def test_edit_updates_activity_breadcrumb(self):
        with FakeLasso(session=self.session) as fake:
            done = run_hook(
                "post_tool_use.py",
                {
                    "hook_event_name": "PostToolUse",
                    "session_id": "s1",
                    "cwd": self.repo,
                    "tool_name": "Edit",
                    "tool_input": {"file_path": "/code/web/src/swipe.tsx"},
                },
                fake.url,
            )
            self.assertEqual((done.returncode, done.stdout), (0, ""))
            writes = unit_writes(fake)
            self.assertEqual(len(writes), 1)
            self.assertEqual(writes[0]["activity"], "Editing swipe.tsx")

    def test_gh_pr_create_attaches_pull_and_records_pr_landing(self):
        with FakeLasso(session=self.session) as fake:
            done = run_hook(
                "post_tool_use.py",
                {
                    "hook_event_name": "PostToolUse",
                    "session_id": "s1",
                    "cwd": self.repo,
                    "tool_name": "Bash",
                    "tool_input": {"command": "gh pr create --fill"},
                    "tool_response": {"stdout": "https://github.com/acme/app/pull/42\n"},
                },
                fake.url,
            )
            self.assertEqual((done.returncode, done.stdout), (0, ""))
            self.assertEqual(unit_writes(fake)[0]["pulls"], ["https://github.com/acme/app/pull/42"])
            landings = [body for method, path, body in requests_of(fake) if method == "POST" and path.endswith("/landing")]
            self.assertEqual(landings, [{"where": "pr", "pr": "https://github.com/acme/app/pull/42"}])

    def test_a_pr_made_in_another_repos_checkout_lands_on_no_plan(self):
        session = dict(self.session, plan={"key": "acme/lab/coordinator", "repo": "acme/lab"})
        with FakeLasso(session=session) as fake:
            run_hook(
                "post_tool_use.py",
                {
                    "hook_event_name": "PostToolUse",
                    "session_id": "s1",
                    "cwd": self.repo,
                    "tool_name": "Bash",
                    "tool_input": {"command": "gh pr create --fill"},
                    "tool_response": {"stdout": "https://github.com/acme/app/pull/43\n"},
                },
                fake.url,
            )
            self.assertEqual(unit_writes(fake)[0]["pulls"], ["https://github.com/acme/app/pull/43"])
            self.assertEqual([path for method, path, _ in requests_of(fake) if path.endswith("/landing")], [])

    def test_a_push_to_preview_or_main_lands_there(self):
        self.assertEqual(self.landings(self.bash("git push origin HEAD:preview", "Deployed https://feat.acme.pages.dev")), [{"where": "preview", "url": "https://feat.acme.pages.dev"}])
        self.assertEqual(self.landings(self.bash("git push origin HEAD:main", session="s2")), [{"where": "main"}])

    def test_a_preview_on_a_domain_of_the_owners_settings_is_one_too(self):
        push = ("git push origin HEAD:preview", "Deployed https://feat.app.example.com/x.")
        for env, landing in ((settings_env({"preview_domains": ["example.com"]}), {"where": "preview", "url": "https://feat.app.example.com/x"}),
                             (settings_env({"name": "Sam"}), {"where": "preview"})):
            with mock.patch.dict(os.environ, env):
                self.assertEqual(post_tool_use.detect_landing(*push, self.repo, "acme/app")[0], landing)

    def test_gh_pr_merge_lands_on_the_prs_real_base(self):
        url = "https://github.com/acme/app/pull/42"
        os.environ["FAKE_GH_VIEW"] = json.dumps({"state": "MERGED", "baseRefName": "main", "url": url})
        fake = self.bash("gh pr merge 42 --squash")
        self.assertEqual(self.landings(fake), [{"where": "main", "pr": url}])
        self.assertEqual(unit_writes(fake)[0]["pulls"], [url])
        with open(self.gh_calls) as calls:
            self.assertEqual(calls.read().split(), ["pr", "view", "42", "--json", "state,baseRefName,url"])

        os.environ["FAKE_GH_VIEW"] = json.dumps({"state": "MERGED", "baseRefName": "preview", "url": url})
        self.assertEqual(self.landings(self.bash("gh pr merge 42 --squash", session="s2")), [{"where": "preview", "pr": url}])

    def test_a_merge_only_queued_or_into_another_branch_lands_nowhere(self):
        url = "https://github.com/acme/app/pull/42"
        os.environ["FAKE_GH_VIEW"] = json.dumps({"state": "OPEN", "baseRefName": "main", "url": url})
        self.assertEqual(self.landings(self.bash("gh pr merge 42 --auto --squash")), [])
        os.environ["FAKE_GH_VIEW"] = json.dumps({"state": "MERGED", "baseRefName": "release-2", "url": url})
        self.assertEqual(self.landings(self.bash("gh pr merge 42", session="s2")), [])

    def test_a_pr_of_another_repo_or_one_only_looked_at_is_not_the_units(self):
        fake = self.bash("gh pr view 7 -R other/repo", "https://github.com/other/repo/pull/7\nhttps://github.com/acme/app/pull/8")
        self.assertEqual(unit_writes(fake)[0]["pulls"], [])
        fake = self.bash("gh pr create --fill", "https://github.com/other/repo/pull/7", session="s2")
        self.assertEqual((self.landings(fake), unit_writes(fake)[0]["pulls"]), ([], []))

    def test_activity_names_the_program_never_the_command(self):
        fake = self.bash("API_TOKEN=sk-live-123 ./scripts/deploy.sh --password hunter2")
        self.assertEqual(unit_writes(fake)[0]["activity"], "Ran deploy.sh")
        self.assertNotIn(b"hunter2", b"".join(request["body"] for request in fake.requests))
        self.assertNotIn(b"sk-live-123", b"".join(request["body"] for request in fake.requests))

    def test_activity_alone_calls_lasso_at_most_once_a_minute_and_a_landing_always(self):
        self.assertEqual(len(self.bash("pnpm test").requests), 2)
        self.assertEqual(self.bash("pnpm lint").requests, [])
        self.assertEqual(len(self.landings(self.bash("git push origin main"))), 1)


if __name__ == "__main__":
    unittest.main()
