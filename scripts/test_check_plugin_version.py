import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "check_plugin_version.py"
GIT_ENV = {**{k: v for k, v in os.environ.items() if not k.startswith("GIT_")}, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}


class PluginVersion(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.repo = Path(folder.name)
        self.git("init", "-q")
        self.commit("0.9.2", {"hooks/stop.py": "old"})

    def git(self, *args):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", *args], cwd=self.repo, env=GIT_ENV, check=True)

    def commit(self, version, files):
        for path, text in {".claude-plugin/plugin.json": json.dumps({"name": "p", "version": version}), **files}.items():
            file = self.repo / "plugin" / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(text)
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", "change")

    def check(self):
        return subprocess.run([sys.executable, SCRIPT, "HEAD^1"], cwd=self.repo, env=GIT_ENV, capture_output=True, text=True)

    def test_a_change_with_the_same_version_fails_and_says_what_to_do(self):
        self.commit("0.9.2", {"hooks/stop.py": "new"})
        done = self.check()
        self.assertEqual(done.returncode, 1)
        self.assertIn("hooks/stop.py changed", done.stderr)
        self.assertIn("Raise the last number", done.stderr)

    def test_a_lower_version_fails(self):
        self.commit("0.9.1", {"hooks/stop.py": "new"})
        self.assertEqual(self.check().returncode, 1)

    def test_versions_are_compared_as_numbers(self):
        self.commit("0.10.0", {"hooks/stop.py": "new"})
        self.assertEqual(self.check().returncode, 0)

    def test_words_and_tests_need_no_new_version(self):
        self.commit("0.9.2", {"README.md": "new", "tests/test_stop.py": "new"})
        self.assertEqual(self.check().returncode, 0)

    def test_a_base_that_is_not_there_fails(self):
        self.assertNotEqual(subprocess.run([sys.executable, SCRIPT, "nowhere"], cwd=self.repo, env=GIT_ENV, capture_output=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()
