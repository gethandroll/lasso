"""Run the Stop hook the way Claude Code does and check when it holds."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hook_harness import with_stand_in  # noqa: E402
from settings_file import NO_SETTINGS, lasso_env  # noqa: E402

PROMPT = {"type": "user", "message": {"role": "user", "content": "do the thing"}}
RESULT = {"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "content": "ok"}]}}


def tool(name, tool_input):
    return {"type": "assistant", "message": {"role": "assistant", "content": [{"type": "tool_use", "name": name, "input": tool_input}]}}


FILE = tool("mcp__executor__call", {"calls": {"path": "tools.lasso.file_ask", "input": {"key": "a/b/c/d"}}})
EDIT = tool("Edit", {"file_path": "x.py", "new_string": "await tools.lasso.file_ask({})"})
SHELL = tool("Bash", {"command": "grep -r tools.lasso.file_ask ."})
PROGRAM = tool("mcp__executor__execute", {"code": 'return await tools["lasso"].put_unit({ key: "a/b/c/u" });'})
DIRECT = tool("mcp__lasso__file_ask", {"key": "a/b/c/d"})
CLOSE = tool("mcp__executor__call", {"calls": {"path": "tools.lasso.close_ask", "input": {"key": "a/b/c/d", "status": "done", "reason": "He said yes."}}})
NOTICE = {"type": "user", "origin": {"kind": "task-notification"}, "message": {"role": "user", "content": "<task-notification>done</task-notification>"}}
TYPED = {"type": "user", "origin": {"kind": "human"}, "message": {"role": "user", "content": "yes"}}
OTHER = tool("mcp__executor__call", {"calls": {"path": "tools.lasso.list_asks", "input": {}}})


def run(message, entries=(PROMPT,), active=False, stdin=None, asks=None, owes=None, has_lasso=True):
    """Runs the hook. `asks` is what Lasso answers for the open asks, and `owes` what its units owe; None stands for a
    Lasso that cannot be reached."""
    with tempfile.TemporaryDirectory() as tmp:
        transcript = os.path.join(tmp, "transcript.jsonl")
        with open(transcript, "w") as handle:
            handle.write("\n".join(json.dumps(entry) for entry in entries))
        stub = os.path.join(tmp, "lasso.py")
        with open(stub, "w") as handle:
            answer = "" if asks is None else json.dumps({"asks": asks})
            units = "" if owes is None else json.dumps({"repos": ["a/b", "a/widgets", "a/other"], "units": [{"key": f"{repo}/c/u", "repo": repo, "owes": text} for repo, text in (one if isinstance(one, tuple) else ("a/b", one) for one in owes)]})
            handle.write(
                f"import sys\nif sys.argv[1:] == ['asks', '--status', 'open,snoozed']:\n    print({answer!r})\n"
                f"if sys.argv[1:] == ['owing']:\n    print({units!r})\n"
            )
        event = {"hook_event_name": "Stop", "stop_hook_active": active, "last_assistant_message": message, "transcript_path": transcript}
        env = {**os.environ, **(lasso_env("https://lasso.example") if has_lasso else NO_SETTINGS)}
        return subprocess.run(with_stand_in("stop.py", stub), input=json.dumps(event) if stdin is None else stdin, capture_output=True, text=True, env=env)


def held(done):
    return done.returncode == 0 and '"block"' in done.stdout


class StopCheck(unittest.TestCase):
    def test_without_a_lasso_it_holds_nothing(self):
        message = "Built it.\n\nNext: shall I land it?"
        self.assertTrue(held(run(message)))
        done = run(message, has_lasso=False)
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))

    def test_a_message_with_no_loop_passes_and_prints_nothing(self):
        done = run("Renamed the function. Tests pass.")
        self.assertEqual((done.returncode, done.stdout), (0, ""))

    def test_a_promise_a_unit_already_owes_passes(self):
        owes = ["Merge #41 when its CI is green; then archive the release session", "Check the push on a real phone"]
        for message in (
            "Reviewed.\n\nI'll merge #41 once CI is green.",
            "Reviewed. I\u2019ll archive the release session once it lands.",
            "Built. The push was not tested on a real phone.",
            "Done.\n\n**Still open:**\n- merge #41\n- check the push on a phone",
        ):
            with self.subTest(message=message):
                self.assertFalse(held(run(message, owes=owes, asks=[])))

    def test_a_promise_no_unit_owes_still_holds(self):
        owes = ["Merge #41 when its CI is green"]
        for message in (
            "I'll rotate the staging token once the deploy ends.",
            "I'll merge #41 once CI is green. I'll rotate the staging token once the deploy ends.",
            "Done.\n\n**Still open:**\n- merge #41\n- the phone check",
            "Done.\n\nSomething else is broken in the parser, separately: merge #41.",
        ):
            with self.subTest(message=message):
                self.assertTrue(held(run(message, owes=owes, asks=[])))
        self.assertTrue(held(run("I'll merge #41 once CI is green.")))  # Lasso cannot be reached.

    def test_a_promise_that_only_resembles_what_a_unit_owes_still_holds(self):
        owes = [
            "Merge #12 once CI is green; then delete the branch",
            "Push the tag once the notes are ready",
            "Merge PR 12 once the release branch is green",
            "Publish plugin 0.14.2 to the marketplace once checks pass",
            "Merge https://github.com/acme/widgets/pull/12 when CI is green",
            "Check https://github.com/a/b/actions/runs/123 for the deploy",
            "Merge #15 once the 2 reviews are in",
            "Merge widgets #16 once CI is green",
        ]
        for message in (
            "I'll merge it once CI passes.",
            "I'll merge #77 once CI is green.",
            "I'll merge #12 and #90 once CI is green.",
            "I'll roll back #12 once the outage is confirmed.",
            "I'll push it once it's ready.",
            "I'll merge #77 once the branch is rebased.",
            "I did not confirm that #12 deployed.",
            "I'll merge PR 77 once the release branch is green.",
            "I'll merge it once the 2 checks pass.",
            "I'll merge other #16 once CI is green.",
            "**Still open:**\n- publish plugin 0.15.0 to the marketplace once checks pass",
            "**Still open:**\n- close https://github.com/a/other/pull/12 once the audit ends",
            "**Still open:**\n- check https://github.com/a/b/actions/runs/998 once the deploy ends",
        ):
            with self.subTest(message=message):
                self.assertTrue(held(run(message, owes=owes, asks=[])))

    def test_a_promise_about_a_named_repo_needs_that_repo(self):
        # The stub's units are in a/b; the first debt names another repo it knows.
        units = [("a/b", "Merge widgets #12 once CI is green; merge #41"), ("a/widgets", "Archive the release")]
        for message, holds in (("I'll merge b #12 once CI is green.", True), ("I'll merge widgets #12 once CI is green.", False), ("I'll merge b #41 once CI is green.", False)):
            with self.subTest(message=message):
                self.assertEqual(held(run(message, owes=units, asks=[])), holds)

    def test_each_class_of_loop_holds(self):
        for message in (
            "Done.\n\nNext: merge it?",
            "Done.\n\n**Next:** merge it?",
            "Fixed.\n\n**Still open:**\n- the phone check",
            "## Left for you\n- sign in",
            "Not done:\n- the release",
            "Fixed. Separately: the dependency is stale.",
            "That is out of scope here.",
            "This is worth a follow-up.",
            "I'll rerun it once CI passes.",
            "I’ll run it the next time your phone is plugged in.",
            "I did not confirm the deploy.",
            "I have not seen the release finish.",
            "It is not tested on a real phone.",
        ):
            with self.subTest(message=message):
                self.assertTrue(held(run(message)))

    def test_the_reason_names_the_skill_and_what_it_found(self):
        reason = json.loads(run("I did not confirm it.\n\nNext: merge it?").stdout)["reason"]
        self.assertIn("lasso:ask", reason)
        self.assertIn("closing question", reason)
        self.assertIn("admission", reason)

    def test_the_reason_tells_the_agent_to_work_silently(self):
        for entries in ([PROMPT], [PROMPT, FILE, RESULT, PROMPT, EDIT]):
            reason = json.loads(run("Next: merge it?", entries).stdout)["reason"]
            self.assertIn("silently", reason)
            self.assertIn("no mention of Lasso", reason)
            self.assertNotIn("say so", reason)
            self.assertNotIn("in one line", reason)

    def test_near_misses_pass(self):
        for message in ("Next: I will run the tests.", "What is next: the build?\nDone.", "The list is not done loading yet, fixed.", "I'll do it now."):
            with self.subTest(message=message):
                self.assertFalse(held(run(message)))

    def test_a_turn_that_filed_in_lasso_passes(self):
        self.assertFalse(held(run("Next: merge it?", [PROMPT, FILE, RESULT])))

    def test_every_way_of_writing_to_lasso_counts(self):
        alias = tool("mcp__executor__execute", {"code": 'const t = tools.lasso; await t.file_ask({ key: "a/b/c/d" });'})
        for entry in (PROGRAM, DIRECT, alias):
            with self.subTest(entry=entry):
                self.assertFalse(held(run("Next: merge it?", [PROMPT, entry, RESULT])))

    def test_reading_lasso_or_only_mentioning_it_is_not_a_filing(self):
        for entry in (SHELL, OTHER):
            with self.subTest(entry=entry):
                self.assertTrue(held(run("Next: merge it?", [PROMPT, entry, RESULT])))

    def test_a_filing_in_an_earlier_turn_does_not_count(self):
        self.assertTrue(held(run("Next: merge it?", [PROMPT, FILE, RESULT, PROMPT, EDIT, RESULT])))

    def test_an_edit_that_mentions_lasso_is_not_a_filing(self):
        self.assertTrue(held(run("Next: merge it?", [PROMPT, EDIT, RESULT])))

    def test_a_reply_to_asks_filed_last_turn_holds_until_one_is_closed(self):
        done = run("Merged.", [PROMPT, FILE, RESULT, PROMPT, EDIT, RESULT])
        self.assertTrue(held(done))
        self.assertIn("close_ask", json.loads(done.stdout)["reason"])
        self.assertFalse(held(run("Merged.", [PROMPT, FILE, RESULT, PROMPT, CLOSE, RESULT])))

    def test_asks_filed_two_turns_ago_or_never_do_not_hold(self):
        self.assertFalse(held(run("Merged.", [PROMPT, FILE, RESULT, PROMPT, EDIT, PROMPT, EDIT])))
        self.assertFalse(held(run("Merged.", [PROMPT, EDIT, RESULT, PROMPT, EDIT])))

    def test_a_notice_from_the_system_is_not_a_reply(self):
        self.assertFalse(held(run("Merged.", [TYPED, FILE, RESULT, NOTICE, EDIT, RESULT])))
        self.assertTrue(held(run("Merged.", [TYPED, FILE, RESULT, NOTICE, EDIT, TYPED, EDIT])))

    def test_both_reasons_are_given_together(self):
        reason = json.loads(run("Next: ship it?", [PROMPT, FILE, RESULT, PROMPT, EDIT]).stdout)["reason"]
        self.assertIn("close_ask", reason)
        self.assertIn("closing question", reason)

    def test_it_holds_once_only(self):
        self.assertFalse(held(run("Next: merge it?", active=True)))

    def test_bad_input_and_a_missing_transcript_never_fail_the_stop(self):
        done = run("", stdin="not json")
        self.assertEqual((done.returncode, done.stdout), (0, ""))
        event = {"last_assistant_message": "Next: merge it?", "transcript_path": "/nonexistent.jsonl"}
        done = run("", stdin=json.dumps(event))
        self.assertTrue(held(done))


OPEN = [
    {"key": "acme/widgets/launch-ops/release-1212-merge", "question": "Merge the Dec 12 launch-ops release?", "summary": "PR #489 holds it."},
    {"key": "acme/widgets/ios-testflight/install", "question": "Install the TestFlight build on your phone.", "closes_when": "the build runs"},
    {"key": "acme/lab/creds/rotate-token", "question": "Rotate the lab runner token in 1Password."},
]


class StopCheckReadsOpenAsks(unittest.TestCase):
    def test_a_list_whose_items_are_all_open_asks_passes(self):
        message = (
            "Status of the swarm.\n\n**Left for you:**\n"
            "- Merge #489 (the launch-ops release)\n"
            "- Install the TestFlight build on your phone\n"
            "- `acme/lab/creds/rotate-token`\n"
        )
        self.assertFalse(held(run(message, asks=OPEN)))

    def test_a_list_with_one_item_no_ask_holds_still(self):
        message = "**Left for you:**\n- Merge #489\n- Decide the pricing page copy\n"
        self.assertTrue(held(run(message, asks=OPEN)))

    def test_a_closing_question_that_an_ask_holds_passes(self):
        self.assertFalse(held(run("Ready.\n\nNext: merge the launch-ops release, PR #489?", asks=OPEN)))
        self.assertTrue(held(run("Ready.\n\nNext: rename the bucket?", asks=OPEN)))

    def test_other_loops_hold_whatever_is_open(self):
        self.assertTrue(held(run("**Left for you:**\n- Merge #489\n\nI did not confirm the deploy.", asks=OPEN)))

    def test_with_no_lasso_or_no_open_asks_it_holds_as_before(self):
        message = "**Left for you:**\n- Merge #489\n"
        self.assertTrue(held(run(message)))
        self.assertTrue(held(run(message, asks=[])))


if __name__ == "__main__":
    unittest.main()
