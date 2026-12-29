"""`swarm.py setup`: what it says is missing, the settings it writes, and the one-row swarm it leaves. git is real, over
a local remote whose folder is named as GitHub is; `gh` is a stand-in, and GitHub is never reached."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from fake_lasso import FakeLasso  # noqa: E402

SWARM = os.path.join(os.path.dirname(HERE), "skills", "code", "scripts", "swarm.py")


class Setup(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = d = os.path.realpath(folder.name)
        self.repo, self.home = os.path.join(d, "repo"), os.path.join(d, "home")
        self.settings = os.path.join(self.home, ".config", "lasso", "settings.json")
        origin, programs = os.path.join(d, "github.com", "acme", "widgets.git"), os.path.join(d, "programs")
        for folder in (self.repo, self.home, programs):
            os.makedirs(folder)
        self.env = {**{k: v for k, v in os.environ.items() if k != "LAB_LOCAL_HOME" and not k.startswith("GIT_")},
                    "HOME": self.home, "PATH": programs + os.pathsep + os.environ["PATH"], "GH_PUSH": "true"}
        with open(os.path.join(programs, "gh"), "w", encoding="utf-8") as fh:
            fh.write('#!/bin/sh\n[ "$GH_PUSH" ] || exit 1\necho "$GH_PUSH"\n')
        os.chmod(os.path.join(programs, "gh"), 0o755)
        for args in (("config", "--global", "user.name", "Sam"), ("config", "--global", "user.email", "sam@example.com"),
                     ("init", "-q", "--bare", "-b", "main", origin), ("init", "-q", "-b", "main", self.repo),
                     ("-C", self.repo, "remote", "add", "origin", origin),
                     ("-C", self.repo, "commit", "-q", "--allow-empty", "-m", "first"), ("-C", self.repo, "push", "-q", "origin", "main")):
            subprocess.run(["git", *args], check=True, capture_output=True, env=self.env)

    def setup(self, *args, **env):
        done = subprocess.run([sys.executable, SWARM, "setup", *args], capture_output=True, text=True, env={**self.env, **env})
        self.assertEqual(done.stderr, "")
        return done.returncode, done.stdout

    def test_it_asks_for_a_name_then_writes_settings_that_rows_in_cloud_sessions_need_and_nothing_more(self):
        code, said = self.setup(self.repo)
        self.assertEqual(code, 1)
        self.assertIn("--name", said)
        self.assertFalse(os.path.exists(self.settings))
        self.assertEqual(self.setup(self.repo, "--name", "Sam")[0], 0)
        with open(self.settings, encoding="utf-8") as fh:
            self.assertEqual(json.load(fh), {"name": "Sam", "runs_in": "claude-cloud"})
        self.assertIn("were not changed", self.setup(self.repo, "--name", "Alex", "--runs-in", "local")[1])
        with open(self.settings, encoding="utf-8") as fh:
            self.assertEqual(json.load(fh)["name"], "Sam")

    def test_with_nothing_missing_it_leaves_a_swarm_of_one_row_that_only_reads_and_check_passes_it(self):
        code, said = self.setup(self.repo, "--name", "Sam")
        self.assertEqual(code, 0, said)
        manifest = said.splitlines()[-1]
        with open(manifest, encoding="utf-8") as fh:
            [row] = json.load(fh)["rows"]
        self.assertEqual((row["role"], "owns" in row), ("scout", False))
        checked = subprocess.run([sys.executable, SWARM, "check", manifest], capture_output=True, text=True, env=self.env)
        self.assertEqual((checked.returncode, checked.stderr), (0, ""))
        self.assertNotEqual(self.setup(self.repo)[1].splitlines()[-1], manifest)

    def test_everything_missing_is_said_at_once_each_with_how_to_get_it(self):
        code, said = self.setup(self.dir, "--name", "Sam")
        self.assertEqual(code, 1)
        self.assertIn("is not a git checkout", said)
        subprocess.run(["git", "config", "--global", "--unset", "user.email"], check=True, env=self.env)
        code, said = self.setup(self.repo, GH_PUSH="")
        self.assertEqual(code, 1)
        self.assertIn("1. `gh` cannot read acme/widgets on GitHub.\n   Get it: sign in", said)
        self.assertIn("2. git has no user.email", said)
        self.assertIn("cannot push to acme/widgets", self.setup(self.repo, GH_PUSH="false")[1])

    def test_rows_on_this_computer_need_the_lab_its_token_and_that_it_answers(self):
        code, said = self.setup(self.repo, "--name", "Sam", "--runs-in", "local")
        self.assertEqual(code, 1)
        self.assertIn("the lab is not at ~/lasso", said)
        self.assertIn("`gh repo clone gethandroll/lasso ~/lasso`", said)
        self.assertIn("`local_lab.token` cannot be read from its file", said)
        with open(self.settings, encoding="utf-8") as fh:
            settings = json.load(fh)
        settings["local_lab"].update(url="http://127.0.0.1:9", token={"env": "A_TOKEN"})
        with open(self.settings, "w", encoding="utf-8") as fh:
            json.dump(settings, fh)
        said = self.setup(self.repo, A_TOKEN="never-print-me")[1]
        self.assertIn("does not answer at http://127.0.0.1:9", said)
        self.assertNotIn("never-print-me", said)

    def test_a_proxy_a_repository_names_is_not_sent_the_token_of_the_lab_on_this_computer(self):
        self.setup(self.repo, "--name", "Sam", "--runs-in", "local")
        with FakeLasso() as lab, FakeLasso() as proxy:
            with open(self.settings, encoding="utf-8") as fh:
                settings = json.load(fh)
            settings["local_lab"].update(url=lab.url, token={"env": "A_TOKEN"})
            with open(self.settings, "w", encoding="utf-8") as fh:
                json.dump(settings, fh)
            said = self.setup(self.repo, A_TOKEN="t", HTTP_PROXY=proxy.url, http_proxy=proxy.url, ALL_PROXY=proxy.url, no_proxy="", NO_PROXY="")[1]
        self.assertNotIn("does not answer", said)
        self.assertEqual(([r["headers"]["authorization"] for r in lab.requests], proxy.requests), (["Bearer t"], []))

    def test_an_extra_that_does_not_answer_is_named(self):
        self.setup(self.repo, "--name", "Sam")
        with open(self.settings, "w", encoding="utf-8") as fh:
            json.dump({"runs_in": "claude-cloud", "lasso": {"url": "http://127.0.0.1:9", "token": {"env": "A_TOKEN"}}}, fh)
        self.assertIn("your Lasso does not answer: ", self.setup(self.repo, A_TOKEN="a:b")[1])
        self.assertIn("the variable it names is not set", self.setup(self.repo)[1])


if __name__ == "__main__":
    unittest.main()
