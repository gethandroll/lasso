"""stop_unit.py run as a subprocess against a FakeLasso."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import FakeLasso
from hook_harness import checkout, requests_of, run_hook, unit_writes
from test_session_start import UNIT

NO_UNIT = {"unit": None, "plan": None, "open": [], "settled": []}
HAS_UNIT = {"unit": UNIT, "plan": {}, "open": [], "settled": []}


class StopUnitTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def stop(self, cwd, view, **event):
        event = dict({"session_id": "s1", "cwd": cwd, "hook_event_name": "Stop", "last_assistant_message": "Done.", "stop_hook_active": False, "background_tasks": []}, **event)
        with FakeLasso(session=view) as fake:
            done = run_hook("stop_unit.py", event, fake.url)
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))
        return fake

    def repo(self, branch):
        return checkout(os.path.join(self.tmp.name, "repo-" + branch.replace("/", "_")), branch)

    def test_an_existing_unit_gets_the_first_line_idle_and_this_session(self):
        fake = self.stop(self.repo("feature/x"), dict(HAS_UNIT, unit=dict(UNIT, session="old")), last_assistant_message="\nAll green.\nSecond line.")
        expected = {key: value for key, value in UNIT.items() if key != "last_at"}
        self.assertEqual(unit_writes(fake), [dict(expected, session="s1", last_line="All green.", state="idle", session_title="feature x", branch="feature/x")])

    def test_background_tasks_keep_it_working(self):
        busy = self.stop(self.repo("feature/x"), HAS_UNIT, background_tasks=[{"id": "b1"}])
        self.assertEqual(unit_writes(busy)[0]["state"], "working")
        self.assertEqual(unit_writes(self.stop(self.repo("feature/y"), HAS_UNIT, background_tasks=[]))[0]["state"], "idle")

    def test_the_last_line_is_cut_to_500_characters(self):
        fake = self.stop(self.repo("feature/x"), HAS_UNIT, last_assistant_message="x" * 600 + "\nmore")
        self.assertEqual(unit_writes(fake)[0]["last_line"], "x" * 500)

    def test_a_feature_branch_without_a_unit_gets_a_plan_and_a_unit(self):
        fake = self.stop(self.repo("feature/x"), NO_UNIT)
        requests = requests_of(fake)
        unit_path = "/api/units/acme%2Fapp%2Ffeature-x%2Fsession"
        self.assertEqual([(method, path.split("?")[0]) for method, path, _ in requests],
                         [("GET", "/api/session"), ("PUT", "/api/plans/acme%2Fapp%2Ffeature-x"), ("PUT", unit_path), ("PUT", unit_path)])
        plan = requests[1][2]
        self.assertEqual((plan["key"], plan["stage"]), ("acme/app/feature-x", "building"))
        made, written = unit_writes(fake)
        self.assertEqual((made["key"], made["plan"]), ("acme/app/feature-x/session", "acme/app/feature-x"))
        self.assertEqual((written["key"], written["session"], written["last_line"], written["state"]), ("acme/app/feature-x/session", "s1", "Done.", "idle"))

    def test_a_branch_named_for_an_active_plan_joins_it_and_makes_no_copy(self):
        plans = [
            {"key": "acme/app/guide", "title": "Guide", "stage": "proposal"},
            {"key": "acme/app/guide-cut", "title": "Cut the guide", "stage": "proposal"},
            {"key": "acme/app/ops", "title": "Ops", "stage": "building"},
        ]
        cwd = self.repo("plan/guide-cut-review")
        fake = self.stop(cwd, dict(NO_UNIT, repo_plans=plans))
        self.assertEqual([path for method, path, _ in requests_of(fake) if method == "PUT" and path.startswith("/api/plans/")], [])
        made = unit_writes(fake)[0]
        self.assertEqual((made["key"], made["plan"]), ("acme/app/guide-cut/session", "acme/app/guide-cut"))
        with open(os.path.join(cwd, ".git", "lasso-plans", "s1")) as pin:
            self.assertEqual(pin.read().split("\n")[0], "acme/app/guide-cut")

    def test_a_branch_named_for_no_active_plan_still_gets_its_own(self):
        plans = [{"key": "acme/app/guide-cut", "title": "Cut the guide", "stage": "proposal"}]
        fake = self.stop(self.repo("feature/guide-cutter"), dict(NO_UNIT, repo_plans=plans))
        self.assertIn(("PUT", "/api/plans/acme%2Fapp%2Ffeature-guide-cutter"), [(m, p) for m, p, _ in requests_of(fake)])

    def test_a_plan_it_makes_is_session_made(self):
        plan = requests_of(self.stop(self.repo("feature/x"), NO_UNIT))[1][2]
        self.assertIs(plan["session_made"], True)

    def test_it_closes_the_permission_asks_left_open_on_its_unit_and_no_others(self):
        on_unit = {"plan": UNIT["plan"], "unit": UNIT["key"]}
        asks = [
            {"key": "acme/app/feature-x/perm-aaaa", "permission_id": "abcde", "on": on_unit, "status": "open"},
            {"key": "acme/app/feature-x/perm-bbbb", "permission_id": "fghij", "on": {"plan": UNIT["plan"], "unit": "acme/app/feature-x/other"}, "status": "open"},
            {"key": "acme/app/feature-x/ship", "on": on_unit, "status": "open"},
        ]
        fake = self.stop(self.repo("feature/x"), dict(HAS_UNIT, open=asks))
        closes = [(path, body) for method, path, body in requests_of(fake) if path.endswith("/close")]
        self.assertEqual(closes, [("/api/asks/acme%2Fapp%2Ffeature-x%2Fperm-aaaa/close", {"status": "done", "reason": "Settled in the terminal."})])

    def test_nothing_is_made_on_the_default_branch(self):
        fake = self.stop(self.repo("main"), NO_UNIT)
        self.assertEqual([method for method, _, _ in requests_of(fake)], ["GET"])

    def test_nothing_is_made_outside_git(self):
        fake = self.stop(self.tmp.name, NO_UNIT)
        self.assertEqual(fake.requests, [])


if __name__ == "__main__":
    unittest.main()
