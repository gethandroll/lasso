"""prompt.py run as a subprocess against a FakeLasso."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import FakeLasso
from hook_harness import checkout, requests_of, run_hook, unit_writes
from test_session_start import ANSWERED, CLOSED, OPEN, UNIT


class PromptTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = checkout(os.path.join(tmp.name, "repo"), "feature/x")

    def run_with(self, view):
        event = {"session_id": "s1", "cwd": self.root, "hook_event_name": "UserPromptSubmit", "prompt": "yes, ship it"}
        with FakeLasso(session=view) as fake:
            done = run_hook("prompt.py", event, fake.url)
        return done, fake

    def test_the_unit_is_put_working_after_the_read(self):
        done, fake = self.run_with({"unit": UNIT, "plan": {}, "open": [], "settled": []})
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        expected = {key: value for key, value in UNIT.items() if key != "last_at"}
        self.assertEqual(unit_writes(fake), [dict(expected, state="working", session_title="feature x", branch="feature/x")])
        self.assertEqual([method for method, _, _ in requests_of(fake)], ["GET", "PUT"])

    def test_open_asks_are_listed_with_their_keys_and_an_answer_names_its_label(self):
        done, _ = self.run_with({"unit": UNIT, "plan": {}, "open": [OPEN], "settled": [ANSWERED, CLOSED]})
        output = json.loads(done.stdout)["hookSpecificOutput"]
        self.assertEqual(output["hookEventName"], "UserPromptSubmit")
        lines = output["additionalContext"].splitlines()
        self.assertIn("- acme/app/feature-x/ask-1: Ship it?", lines)
        self.assertIn("- acme/app/feature-x/ask-2: Which database? (answered: postgres)", lines)
        self.assertIn("- acme/app/feature-x/ask-3: Rename it? (dropped No longer matters)", lines)
        self.assertIn("Lasso's `close_ask`", lines[-1])
        self.assertIn("Answered in chat", lines[-1])
        self.assertIn("do not mention it", lines[-1])

    def test_something_settled_alone_is_enough_to_say_something(self):
        done, _ = self.run_with({"unit": UNIT, "plan": {}, "open": [], "settled": [ANSWERED]})
        self.assertIn("answered: postgres", done.stdout)

    def test_nothing_is_printed_with_nothing_open_or_settled(self):
        done, fake = self.run_with({"unit": UNIT, "plan": {}, "open": [], "settled": []})
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))
        self.assertEqual(len(unit_writes(fake)), 1)

    def test_no_unit_writes_nothing_and_says_nothing(self):
        done, fake = self.run_with({"unit": None, "plan": None, "open": [OPEN], "settled": []})
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))
        self.assertEqual(unit_writes(fake), [])


if __name__ == "__main__":
    unittest.main()
