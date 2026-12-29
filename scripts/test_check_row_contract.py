import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from check_row_contract import GUARD, ROW, RUNNER, TEAMS

HERE = Path(__file__).resolve().parent
GIT_ENV = {**{k: v for k, v in os.environ.items() if not k.startswith("GIT_")}, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}


class RowContract(unittest.TestCase):
    """On copies of the real files, so a file whose form the check no longer reads fails here too."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.repo = Path(folder.name)
        for path in (ROW, GUARD, RUNNER, TEAMS):
            (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(HERE.parent / path, self.repo / path)
        self.git("init", "-q")
        self.commit()

    def git(self, *args):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", *args], cwd=self.repo, env=GIT_ENV, check=True)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "change")

    def change(self, path, old, new):
        text = (self.repo / path).read_text()
        self.assertIn(old, text)
        (self.repo / path).write_text(text.replace(old, new, 1))

    def lab_adds(self, field):
        self.change(ROW, "\treadonly brief: string;\n", f"\treadonly brief: string;\n\treadonly {field}: string;\n")

    def runner_sends(self, field):
        self.change(RUNNER, '"brief": prompt,', f'"brief": prompt, "{field}": "x",')

    def check(self, *args):
        done = subprocess.run([sys.executable, HERE / "check_row_contract.py", *args], cwd=self.repo, env=GIT_ENV, capture_output=True, text=True)
        return done.returncode, done.stderr

    def test_the_two_sides_agree(self):
        self.assertEqual(self.check("HEAD"), (0, ""))

    def test_a_field_only_one_side_knows_fails(self):
        self.runner_sends("colour")
        self.assertIn("the runner sends `colour`", self.check()[1])

    def test_a_field_the_lab_needs_and_the_runner_does_not_send_fails(self):
        self.lab_adds("colour")
        self.assertIn("needs `colour`", self.check()[1])

    def test_an_answer_the_lab_does_not_give_fails(self):
        self.change(ROW, "\treadonly denials: number;\n", "")
        self.assertIn("reads `denials`", self.check()[1])

    def test_a_tool_the_lab_does_not_have_fails(self):
        self.change(ROW, ', "web"]', "]")
        self.assertIn("the tool `web`", self.check()[1])

    def test_a_new_field_takes_two_merges_the_lab_first(self):
        self.lab_adds("colour?")
        self.runner_sends("colour")
        self.assertEqual(self.check()[0], 0)
        self.assertIn("release the lab's change first", self.check("HEAD")[1])
        self.change(RUNNER, ' "colour": "x",', "")
        self.assertEqual(self.check("HEAD"), (0, ""))
        self.commit()
        self.runner_sends("colour")
        self.assertEqual(self.check("HEAD"), (0, ""))

    def test_a_field_leaves_the_runner_before_the_lab(self):
        self.change(ROW, '\treadonly effort?: "minimal" | "low" | "medium" | "high" | "xhigh";\n', "")
        self.change(RUNNER, '"effort": role.effort,', "")
        self.assertIn("The lab must still serve it", self.check("HEAD")[1])


if __name__ == "__main__":
    unittest.main()
