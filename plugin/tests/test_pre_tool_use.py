"""pre_tool_use.py run as a subprocess, through the real scripts/lasso.py, against a FakeLasso."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from urllib.parse import unquote

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import FakeLasso
from hook_harness import HOOKS, checkout
from settings_file import lasso_env
from test_session_start import UNIT

NO_UNIT = {"unit": None, "plan": None, "open": [], "settled": []}
HAS_UNIT = {"unit": UNIT, "plan": {}, "open": [], "settled": []}
SESSION = "abcdef12-3456-7890-abcd-ef1234567890"
PLAN = "# Build the thing\n\nStep one.\nStep two.\n"
PLAN_LINE = "A plan to agree before it is built. The whole plan is attached to this ask as a file."


def option(label, description=""):
    return {"label": label, "description": description}


def question(text, *options):
    return {"question": text, "header": "Q", "options": list(options), "multiSelect": False}


class PreToolUseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def repo(self, branch):
        root = os.path.join(self.tmp.name, "repo-" + branch.replace("/", "_"))
        return root if os.path.isdir(root) else checkout(root, branch)

    def transcript(self, *texts):
        path = os.path.join(self.tmp.name, "transcript.jsonl")
        with open(path, "w") as out:
            out.write(json.dumps({"type": "user", "message": {"content": "hi"}}) + "\n")
            for text in texts:
                block = {"type": "text", "text": text}
                out.write(json.dumps({"type": "assistant", "message": {"content": [block, {"type": "tool_use", "name": "X"}]}}) + "\n")
            out.write(json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "AskUserQuestion"}]}}) + "\n")
        return path

    def run_hook(self, cwd, tool, tool_input, view=HAS_UNIT, transcript_path=None, **fake_args):
        event = {"session_id": SESSION, "cwd": cwd, "hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": tool_input}
        if transcript_path:
            event["transcript_path"] = transcript_path
        env = dict(os.environ)
        with FakeLasso(session=view, **fake_args) as fake:
            env.update(lasso_env(fake.url))
            done = subprocess.run([sys.executable, os.path.join(HOOKS, "pre_tool_use.py")], input=json.dumps(event), capture_output=True, text=True, env=env, timeout=30)
        self.assertEqual((done.returncode, done.stdout, done.stderr), (0, "", ""))
        return fake

    def asks(self, fake):
        return [json.loads(r["body"]) for r in fake.requests if r["method"] == "POST" and r["path"] == "/api/asks"]

    def ask_questions(self, *questions, view=HAS_UNIT, transcript_path=None):
        fake = self.run_hook(self.repo("feature/x"), "AskUserQuestion", {"questions": list(questions)}, view=view, transcript_path=transcript_path)
        return fake, self.asks(fake)

    def test_a_plan_is_uploaded_and_asked_on_the_plans_plan(self):
        fake = self.run_hook(self.repo("feature/x"), "ExitPlanMode", {"plan": PLAN})
        uploads = [r for r in fake.requests if r["method"] == "PUT" and r["path"].startswith("/api/files/")]
        self.assertEqual(len(uploads), 1)
        self.assertEqual(unquote(uploads[0]["path"]), "/api/files/acme/app/feature-x/session/plan-abcdef12.md")
        self.assertEqual((uploads[0]["body"].decode(), uploads[0]["headers"]["content-type"]), (PLAN, "text/markdown"))
        (ask,) = self.asks(fake)
        self.assertEqual(
            ask,
            {
                "key": "acme/app/feature-x/agree-abcdef12",
                "stated_name": "Claude Code",
                "on": {"plan": "acme/app/feature-x"},
                "type": "decision",
                "kind": "plan",
                "question": "Agree the plan for Session on feature/x?",
                "options": [{"label": "Agree", "effect": "advance"}, {"label": "Send it back"}],
                "recommended": 0,
                "attachments": [{"name": "plan.md", "type": "text/markdown", "key": "acme/app/feature-x/session/plan-abcdef12.md"}],
                "summary": PLAN_LINE + "\n" + PLAN.strip(),
                "why": "Reviewing the plan now keeps the build aligned before code is written.",
                "risk": "med",
                "undo": "easy",
                "where": "phone",
                "minutes": 3,
            },
        )
        self.assertEqual([r["method"] for r in fake.requests], ["GET", "PUT", "POST"])

    def test_a_long_unit_title_is_cut_so_the_plan_question_fits(self):
        view = dict(HAS_UNIT, unit=dict(UNIT, title="word " * 100))
        (ask,) = self.asks(self.run_hook(self.repo("feature/x"), "ExitPlanMode", {"plan": PLAN}, view=view))
        self.assertLessEqual(len(ask["question"]), 300)
        self.assertTrue(ask["question"].startswith("Agree the plan for word word") and ask["question"].endswith("?"))

    def test_a_question_with_two_options(self):
        _, asks = self.ask_questions(question("Which database?", option("SQLite", "Small and local"), option("Postgres")))
        self.assertEqual(len(asks), 1)
        ask = asks[0]
        self.assertRegex(ask["key"], r"^acme/app/feature-x/session/q-[0-9a-f]{8}$")
        self.assertEqual(ask["stated_name"], "Claude Code")
        self.assertEqual(ask["on"], {"plan": "acme/app/feature-x", "unit": "acme/app/feature-x/session"})
        self.assertEqual((ask["type"], ask["kind"], ask["question"], ask["recommended"]), ("decision", "question", "Which database?", 0))
        self.assertEqual(ask["options"], [{"label": "SQLite", "detail": "SQLite: Small and local"}, {"label": "Postgres", "detail": "Postgres"}])

    def test_a_question_with_five_options_keeps_the_first_four(self):
        _, asks = self.ask_questions(question("Pick one?", *[option(f"opt{i}") for i in range(5)]))
        self.assertEqual([o["label"] for o in asks[0]["options"]], ["opt0", "opt1", "opt2", "opt3"])

    def test_a_label_of_nine_words_is_cut_to_six_with_the_full_text_as_detail(self):
        label = "one two three four five six seven eight nine"
        _, asks = self.ask_questions(question("Which?", option(label, "Because."), option("No")))
        self.assertEqual(asks[0]["options"][0], {"label": "one two three four five six", "detail": label + ": Because."})

    def test_a_question_of_two_sentences_is_cut_to_one(self):
        text = "Should we split it? It is big, and the tests are slow."
        _, asks = self.ask_questions(question(text, option("Yes"), option("No")))
        self.assertEqual(asks[0]["question"], "Should we split it?")

    def test_the_summary_is_the_text_before_the_question(self):
        said = "I weighed both stores. SQLite is simple and local, Postgres scales; I recommend SQLite for now."
        _, asks = self.ask_questions(question("Which?", option("a"), option("b")), transcript_path=self.transcript("An earlier thought that is long enough to be a summary on its own, really.", said))
        self.assertEqual(asks[0]["summary"], said)

    def test_a_short_transcript_falls_back_to_the_options(self):
        _, asks = self.ask_questions(
            question("Which?", option("SQLite", "Small and local, nothing to run beside the worker"), option("Postgres", "Scales out, but a server to keep")),
            transcript_path=self.transcript("Ok."),
        )
        self.assertEqual(asks[0]["summary"], "Q\nSQLite: Small and local, nothing to run beside the worker\nPostgres: Scales out, but a server to keep")

    def test_a_short_question_still_has_a_summary_of_80_characters(self):
        for path in (None, self.transcript("Ok.")):
            _, asks = self.ask_questions(question("Which?", option("a"), option("b")), transcript_path=path)
            self.assertEqual(asks[0]["summary"], PLAN_LINE + "\nQ\na\nb")
            self.assertGreaterEqual(len(asks[0]["summary"]), 80)

    def test_the_summary_is_cut_to_2000(self):
        _, asks = self.ask_questions(question("Which?", option("a"), option("b")), transcript_path=self.transcript("x" * 3000))
        self.assertEqual(asks[0]["summary"], "x" * 2000)

    def test_a_plan_ask_carries_the_plans_text(self):
        plan = "# Plan\n\n" + "Do the step and check it.\n" * 10
        (ask,) = self.asks(self.run_hook(self.repo("feature/x"), "ExitPlanMode", {"plan": plan}))
        self.assertEqual(ask["summary"], plan.strip())
        (ask,) = self.asks(self.run_hook(self.repo("feature/x"), "ExitPlanMode", {"plan": "x" * 3000}))
        self.assertEqual(ask["summary"], "x" * 2000)

    def test_a_one_line_plan_still_has_a_summary_of_80_characters(self):
        (ask,) = self.asks(self.run_hook(self.repo("feature/x"), "ExitPlanMode", {"plan": "Fix it."}))
        self.assertEqual(ask["summary"], PLAN_LINE + "\nFix it.")
        self.assertGreaterEqual(len(ask["summary"]), 80)

    def test_a_long_question_is_cut_to_300_characters(self):
        _, asks = self.ask_questions(question("x" * 400, option("Yes"), option("No")))
        self.assertEqual(asks[0]["question"], "x" * 300)

    def test_each_question_is_its_own_ask_and_one_with_fewer_than_two_options_is_not_filed(self):
        _, asks = self.ask_questions(
            question("First?", option("a"), option("b")), question("Lonely?", option("a")), question("Second?", option("a"), option("b"))
        )
        self.assertEqual([a["question"] for a in asks], ["First?", "Second?"])
        self.assertNotEqual(asks[0]["key"], asks[1]["key"])

    def test_the_same_question_has_the_same_key(self):
        _, first = self.ask_questions(question("Which?", option("a"), option("b")))
        _, second = self.ask_questions(question("Which?", option("c"), option("d")))
        self.assertEqual(first[0]["key"], second[0]["key"])

    def test_a_first_turn_with_no_unit_makes_the_plan_and_unit_then_the_ask(self):
        fake, asks = self.ask_questions(question("Which?", option("a"), option("b")), view=NO_UNIT)
        calls = [(r["method"], unquote(r["path"].split("?")[0])) for r in fake.requests]
        self.assertEqual(
            calls,
            [
                ("GET", "/api/session"),
                ("PUT", "/api/plans/acme/app/feature-x"),
                ("PUT", "/api/units/acme/app/feature-x/session"),
                ("POST", "/api/asks"),
            ],
        )
        self.assertEqual(asks[0]["on"], {"plan": "acme/app/feature-x", "unit": "acme/app/feature-x/session"})

    def test_a_plan_with_no_unit_makes_the_plan_and_unit_then_uploads_and_asks(self):
        fake = self.run_hook(self.repo("feature/x"), "ExitPlanMode", {"plan": PLAN}, view=NO_UNIT)
        self.assertEqual([r["method"] for r in fake.requests], ["GET", "PUT", "PUT", "PUT", "POST"])
        self.assertEqual(len(self.asks(fake)), 1)

    def test_nothing_is_filed_on_the_default_branch(self):
        for tool, tool_input in (("ExitPlanMode", {"plan": PLAN}), ("AskUserQuestion", {"questions": [question("Which?", option("a"), option("b"))]})):
            fake = self.run_hook(self.repo("main"), tool, tool_input, view=NO_UNIT)
            self.assertEqual([r["method"] for r in fake.requests], ["GET"])

    def test_nothing_is_filed_outside_git(self):
        fake = self.run_hook(self.tmp.name, "ExitPlanMode", {"plan": PLAN}, view=NO_UNIT)
        self.assertEqual(fake.requests, [])

    def test_another_tool_files_nothing(self):
        fake = self.run_hook(self.repo("feature/x"), "Bash", {"command": "ls"})
        self.assertEqual(fake.requests, [])

    def test_a_refusal_ends_in_exit_0_and_empty_output(self):
        for tool, tool_input in (("ExitPlanMode", {"plan": PLAN}), ("AskUserQuestion", {"questions": [question("Which?", option("a"), option("b"))]})):
            self.run_hook(self.repo("feature/x"), tool, tool_input, status=403)

    def test_odd_input_is_passed_through(self):
        self.run_hook(self.repo("feature/x"), "ExitPlanMode", {})
        self.run_hook(self.repo("feature/x"), "AskUserQuestion", {"questions": "nope"})
        self.run_hook(self.repo("feature/x"), "AskUserQuestion", {"questions": [None, {"question": "Q?", "options": [None, {"label": ""}, 3]}]})


if __name__ == "__main__":
    unittest.main()
