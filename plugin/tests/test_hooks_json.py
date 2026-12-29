"""hooks.json: every hook is short and real, and every hook that calls Lasso passes a session through untouched
when Lasso is unreachable or slow."""
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import FakeLasso, closed_port
from hook_harness import HOOKS, checkout, run_hook
from test_session_start import UNIT

with open(os.path.join(HOOKS, "hooks.json")) as handle:
    REGISTERED = json.load(handle)["hooks"]


def hook_files():
    """(event name, file name, timeout) for each command registered."""
    return [
        (event, os.path.basename(hook["command"].split('"')[1]), hook["timeout"])
        for event, groups in REGISTERED.items()
        for group in groups
        for hook in group["hooks"]
    ]


class HooksJsonTest(unittest.TestCase):
    def test_each_hook_has_a_timeout_of_10_seconds_or_less_and_names_a_file_that_exists(self):
        found = hook_files()
        self.assertTrue(found)
        for event, name, timeout in found:
            self.assertLessEqual(timeout, 10, name)
            self.assertTrue(os.path.isfile(os.path.join(HOOKS, name)), name)

    def test_every_hook_that_calls_lasso_passes_a_session_through_when_lasso_is_unreachable_or_slow(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = checkout(os.path.join(tmp, "repo"), "feature/x")
            view = {"unit": dict(UNIT, state="working"), "plan": {}, "open": [], "settled": []}
            with FakeLasso(delay=3, session=view) as slow:
                for url in (closed_port(), slow.url):
                    for event, name, _ in hook_files():
                        if name == "stop.py":
                            continue
                        payload = {"session_id": "s1", "cwd": root, "hook_event_name": event, "prompt": "go", "last_assistant_message": "Done.",
                                   "background_tasks": [], "stop_hook_active": False, "error": "server_error", "reason": "logout",
                                   "tool_name": "ExitPlanMode", "tool_input": {"plan": "Do it."}}
                        started = time.monotonic()
                        done = run_hook(name, payload, url)
                        with self.subTest(hook=name, event=event, url=url):
                            self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))
                            self.assertLess(time.monotonic() - started, 8)


if __name__ == "__main__":
    unittest.main()
