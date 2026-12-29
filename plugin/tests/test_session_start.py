"""session_start.py run as a subprocess against a FakeLasso."""
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import FakeLasso
from hook_harness import checkout, requests_of, run_hook, unit_writes

UNIT = {"key": "acme/app/feature-x/session", "plan": "acme/app/feature-x", "title": "Session on feature/x", "state": "idle",
        "attempts": 2, "pulls": 0, "last_at": "2026-01-01T00:00:00Z", "last_line": "Done."}
OPEN = {"key": "acme/app/feature-x/ask-1", "question": "Ship it?", "status": "open", "options": [{"label": "yes"}, {"label": "no"}]}
ANSWERED = {"key": "acme/app/feature-x/ask-2", "question": "Which database?", "status": "done", "options": [{"label": "sqlite"}, {"label": "postgres"}], "answer": 1}
CLOSED = {"key": "acme/app/feature-x/ask-3", "question": "Rename it?", "status": "dropped", "options": [], "reason": "No longer matters"}


class SessionStartTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = checkout(os.path.join(tmp.name, "repo"), "feature/x")

    def run_with(self, view):
        with FakeLasso(session=view) as fake:
            done = run_hook("session_start.py", {"session_id": "s1", "cwd": self.root, "hook_event_name": "SessionStart"}, fake.url)
        return done, fake

    def test_a_session_with_a_unit_marks_it_working_with_its_session_and_host(self):
        done, fake = self.run_with({"unit": UNIT, "plan": {}, "open": [], "settled": []})
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        expected = {key: value for key, value in UNIT.items() if key != "last_at"}
        self.assertEqual(unit_writes(fake), [dict(expected, state="working", session="s1", host="local", session_title="feature x", branch="feature/x")])

    def test_it_reads_the_session_before_it_writes_the_unit(self):
        _, fake = self.run_with({"unit": UNIT, "plan": {}, "open": [], "settled": []})
        self.assertEqual([(method, path.split("?")[0]) for method, path, _ in requests_of(fake)],
                         [("GET", "/api/session"), ("PUT", "/api/units/acme%2Fapp%2Ffeature-x%2Fsession")])

    def test_the_context_lists_open_asks_and_what_was_settled_with_the_chosen_label(self):
        done, _ = self.run_with({"unit": UNIT, "plan": {}, "open": [OPEN], "settled": [ANSWERED, CLOSED]})
        output = json.loads(done.stdout)["hookSpecificOutput"]
        self.assertEqual(output["hookEventName"], "SessionStart")
        text = output["additionalContext"]
        self.assertIn("acme/app/feature-x/ask-1: Ship it?", text)
        self.assertIn("acme/app/feature-x/ask-2: Which database? (answered: postgres)", text)
        self.assertNotIn("sqlite", text)
        self.assertIn("acme/app/feature-x/ask-3: Rename it? (dropped No longer matters)", text)

    def test_it_tells_the_session_only_the_dispatches_it_claimed(self):
        mine = {"id": "ans-1", "kind": "answer", "prompt": "the owner chose sqlite."}
        taken = {"id": "ans-2", "kind": "answer", "prompt": "the owner chose postgres."}
        view = {"unit": UNIT, "plan": {}, "open": [], "settled": [], "dispatches": [mine, taken]}
        with FakeLasso(session=view, refused={"/api/dispatch/ans-2/claim"}) as fake:
            done = run_hook("session_start.py", {"session_id": "s1", "cwd": self.root, "hook_event_name": "SessionStart"}, fake.url)
        claims = [(path, body) for method, path, body in requests_of(fake) if path.endswith("/claim")]
        self.assertEqual(claims, [("/api/dispatch/ans-1/claim", {"by": "session:s1", "session": "s1"}), ("/api/dispatch/ans-2/claim", {"by": "session:s1", "session": "s1"})])
        context = json.loads(done.stdout)["hookSpecificOutput"]["additionalContext"]
        self.assertIn("the owner chose sqlite.", context)
        self.assertNotIn("the owner chose postgres.", context)

    def test_a_session_with_no_unit_writes_nothing_and_says_nothing(self):
        done, fake = self.run_with({"unit": None, "plan": None, "open": [], "settled": []})
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))
        self.assertEqual([method for method, _, _ in requests_of(fake)], ["GET"])

    def test_it_tells_a_bound_session_the_repos_standing_rules_in_their_words(self):
        rule = {"key": "acme/app/rule-1", "words": "Always for acme/app: merge a pull request into `preview` when every changed file matches `docs/**`, once CI is green."}
        done, _ = self.run_with({"unit": UNIT, "plan": {}, "open": [OPEN], "settled": [], "rules": [rule]})
        text = json.loads(done.stdout)["hookSpecificOutput"]["additionalContext"]
        self.assertIn("acme/app/feature-x/ask-1: Ship it?", text)
        self.assertIn("Standing rules the owner set for this repo", text)
        self.assertIn(f"- acme/app/rule-1: {rule['words']}", text)

    def test_it_tells_an_unbound_session_the_rules_alone(self):
        rule = {"key": "acme/app/rule-1", "words": "Always for acme/app: merge."}
        done, fake = self.run_with({"unit": None, "plan": None, "open": [], "settled": [], "rules": [rule]})
        output = json.loads(done.stdout)["hookSpecificOutput"]
        self.assertEqual(output["hookEventName"], "SessionStart")
        self.assertIn("- acme/app/rule-1: Always for acme/app: merge.", output["additionalContext"])
        self.assertEqual([method for method, _, _ in requests_of(fake)], ["GET"])


if __name__ == "__main__":
    unittest.main()
