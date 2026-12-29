"""session_end.py run as a subprocess against a FakeLasso, for both events it is registered for."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import FakeLasso
from hook_harness import checkout, requests_of, run_hook, unit_writes
from test_session_start import UNIT

NO_UNIT = {"unit": None, "plan": None, "open": [], "settled": []}
WITHOUT_LAST_AT = {key: value for key, value in UNIT.items() if key != "last_at"}


class SessionEndTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = checkout(os.path.join(tmp.name, "repo"), "feature/x")

    def run_with(self, name, unit, **event):
        view = dict(NO_UNIT, unit=unit) if unit else NO_UNIT
        with FakeLasso(session=view) as fake:
            done = run_hook("session_end.py", dict({"session_id": "s1", "cwd": self.root, "hook_event_name": name}, **event), fake.url)
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))
        return fake

    def test_a_failed_turn_marks_the_unit_failed_with_the_error_as_its_last_line(self):
        for state in ("working", "idle"):
            fake = self.run_with("StopFailure", dict(UNIT, state=state), error="server_error", last_assistant_message="API Error")
            self.assertEqual(unit_writes(fake), [dict(WITHOUT_LAST_AT, state="failed", last_line="server_error")])

    def test_an_ended_session_is_done(self):
        for state in ("working", "idle"):
            fake = self.run_with("SessionEnd", dict(UNIT, state=state), reason="logout")
            self.assertEqual(unit_writes(fake), [dict(WITHOUT_LAST_AT, state="done")])

    def test_a_failed_unit_stays_failed(self):
        self.assertEqual(unit_writes(self.run_with("SessionEnd", dict(UNIT, state="failed"), reason="logout")), [])

    def test_neither_event_makes_a_unit(self):
        for name, extra in (("StopFailure", {"error": "server_error"}), ("SessionEnd", {"reason": "logout"})):
            fake = self.run_with(name, None, **extra)
            self.assertEqual([method for method, _, _ in requests_of(fake)], ["GET"])


if __name__ == "__main__":
    unittest.main()
