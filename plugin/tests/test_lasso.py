"""`swarm.py lasso`: a state folder written to Lasso through the plugin's scripts/lasso.py."""

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "skills", "code", "scripts"))

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import swarm  # noqa: E402
from manifest import write_state  # noqa: E402
from settings_file import NO_SETTINGS, lasso_env  # noqa: E402


def setUpModule():
    settings = mock.patch.dict(os.environ, lasso_env("https://lasso.example"))
    settings.start()
    unittest.addModuleCleanup(settings.stop)


PLAN = "docs/plans/PLAN-Swarm-Labs.md"
KEY = "acme/widgets/swarm-labs"
SESSION = ["session", "--repo", "acme/widgets", "--branch", "swarm.py lasso", "--session", "swarm.py lasso", "--plan", KEY]

# A stand-in for lasso.py: it logs each call, and answers `read` with the plan in $LASSO_PLAN, if there is one, and
# `session` with that plan or null. A write answers what it was sent, as Lasso answers the record, and `asks` the asks in
# $LASSO_ASKS (the first time those in $LASSO_ASKS_FIRST, if set). A command $LASSO_FAILS names prints nothing, as lasso.py does on any failure, and one $LASSO_REFUSES names
# says why on stderr and exits 1.
LASSO_PY = """\
import json, os, sys
argv = sys.argv[1:]
with open(os.environ["LASSO_LOG"], "a") as log:
    body = sys.stdin.read() if argv[0] not in ("read", "session", "asks") else ""
    log.write(json.dumps({"argv": argv, "stdin": body}) + "\\n")
held = None
if os.path.exists(os.environ["LASSO_PLAN"]):
    with open(os.environ["LASSO_PLAN"]) as fh:
        held = json.load(fh)
if argv[0] in os.environ.get("LASSO_FAILS", "").split():
    pass
elif argv[0] in os.environ.get("LASSO_REFUSES", "").split():
    sys.exit("lasso.py: Lasso refused the " + argv[0] + ": its key is used")
elif argv[0] == "asks":
    with open(os.environ["LASSO_LOG"]) as log:
        first = sum('"asks"' in line for line in log) == 1
    asks = os.environ.get("LASSO_ASKS", "[]")
    print(json.dumps({"asks": json.loads(os.environ.get("LASSO_ASKS_FIRST", asks) if first else asks)}))
elif body:
    print(body)
elif argv[0] == "read" and held:
    print(json.dumps(held))
elif argv[0] == "session":
    print(json.dumps({"unit": None, "plan": held and held["plan"], "open": []}))
"""


def write_json(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(value, fh)


def stand_ins(test, d):
    """A stand-in for the plugin's scripts/lasso.py until `test` ends, and the environment it reads."""
    script = os.path.join(d, "plugin", "scripts", "lasso.py")
    os.makedirs(os.path.dirname(script))
    with open(script, "w") as fh:
        fh.write(LASSO_PY)
    patched = mock.patch.object(swarm, "lasso_script", lambda: script)
    patched.start()
    test.addCleanup(patched.stop)
    return {"LASSO_LOG": os.path.join(d, "log"), "LASSO_PLAN": os.path.join(d, "held.json")}


def run_lasso(*argv, **env):
    out = io.StringIO()
    with mock.patch.object(sys, "argv", ["swarm.py", *argv]), mock.patch.dict(os.environ, env), \
            mock.patch.object(sys, "stdout", out):
        code = swarm.main()
    return code, out.getvalue()


class Swarm:
    """Two waves in one state folder: a wave with a passed and a failed row, and a gate that passed with blockers."""

    def __init__(self, d):
        self.d = d
        self.repo = os.path.join(d, "repo")
        subprocess.run(["git", "init", "-q", self.repo], check=True)
        subprocess.run(["git", "-C", self.repo, "remote", "add", "origin", "https://github.com/Acme/Widgets.git"],
                       check=True)
        self.state_dir = os.path.join(d, "state")
        common = {"plan": PLAN, "repo": self.repo, "swarm": "s", "state_dir": "state"}
        write_json(os.path.join(d, "gate-1.json"), {
            **common, "rows": [{"id": "G1", "role": "verifier"}, {"id": "G2", "role": "judge"}]})
        write_json(os.path.join(d, "wave-1.json"), {
            **common, "rows": [{"id": "A1", "role": "builder"}, {"id": "B2", "role": "builder"},
                               {"id": "C3", "role": "builder"}]})
        write_json(os.path.join(d, "other.json"), {**common, "state_dir": "elsewhere",
                                                   "rows": [{"id": "X", "role": "builder"}]})
        write_state(self.state_dir, {
            "A1": {"status": "done", "fix_rounds": 2},
            "B2": {"status": "failed", "reason": "changed files it does not own"},
            "G1": {"status": "done", "started": "t1"}, "G2": {"status": "done", "started": "t2"}})
        write_json(os.path.join(self.state_dir, "rows", "A1.report.json"), {"outcome": "done", "summary": "Built it.\nMore."})
        write_json(os.path.join(self.state_dir, "rows", "G1.report.json"), {
            "outcome": "done", "summary": "Passed.", "blockers": ["look at the page", "check the deploy"]})
        write_json(os.path.join(self.state_dir, "rows", "G2.report.json"), {
            "outcome": "done", "summary": "Also passed.", "blockers": ["try it on a phone"]})

    def manifests(self):
        return swarm.state_manifests(os.path.realpath(self.state_dir))


class Requests(unittest.TestCase):
    def test_two_waves_with_a_failed_row_and_a_passed_gate_are_these_requests(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            state = swarm.mark_interrupted(os.path.realpath(s.state_dir))
            found = s.manifests()
            self.assertEqual([os.path.basename(p) for p, _ in found], ["gate-1.json", "wave-1.json"])
            requests = {os.path.basename(p): swarm.row_units(m, KEY, swarm.wave_name(p), state,
                                                                   os.path.realpath(s.state_dir))
                        for p, m in found}
            gate = dict((os.path.basename(p), m) for p, m in found)["gate-1.json"]
            ask = swarm.gate_ask(gate, KEY, "gate-1", state, s.state_dir)
        self.assertEqual(requests["wave-1.json"], [
            {
                "key": f"{KEY}/a1", "plan": KEY, "wave": "wave-1", "title": "A1: builder", "state": "done",
                "host": "local", "attempts": 3, "last_line": "Built it.", "pulls": []},
            {
                "key": f"{KEY}/b2", "plan": KEY, "wave": "wave-1", "title": "B2: builder", "state": "failed",
                "host": "local", "attempts": 1, "last_line": "changed files it does not own", "pulls": []}])
        self.assertEqual(requests["gate-1.json"], [
            {
                "key": f"{KEY}/g1", "plan": KEY, "wave": "gate-1", "title": "G1: verifier", "state": "done",
                "host": "local", "attempts": 1, "last_line": "Passed.", "pulls": []},
            {
                "key": f"{KEY}/g2", "plan": KEY, "wave": "gate-1", "title": "G2: judge", "state": "done",
                "host": "local", "attempts": 1, "last_line": "Also passed.", "pulls": []}])
        summary = ask.pop("summary")
        self.assertRegex(ask.pop("key"), f"^{KEY}/gate-1/for-owner-[0-9a-f]{{8}}$")
        self.assertEqual(ask, {
            "stated_name": "Swarm runner", "on": {"plan": KEY, "wave": "gate-1"}, "type": "decision", "kind": "gate",
            "question": "Check what gate-1 left for you",
            "options": [{"label": "Checked, carry on", "detail": "The orchestrator goes on to what follows gate-1."},
                        {"label": "Something failed",
                         "detail": "Say what in a note. The orchestrator starts a fix round, within the plan's caps."}],
            "recommended": 0, "why": "The swarm waits here until you answer.", "risk": "med", "undo": "easy",
            "where": "desk", "minutes": 10})
        # Lasso refuses a decision whose summary is under 80 characters.
        self.assertGreaterEqual(len(summary), 80)
        self.assertTrue(summary.endswith("look at the page\ncheck the deploy\ntry it on a phone"))
        self.assertIn("a merge to production still needs", summary)

    def test_a_second_look_at_a_gate_has_an_ask_key_of_its_own(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            state = swarm.mark_interrupted(os.path.realpath(s.state_dir))
            gate = {os.path.basename(p): m for p, m in s.manifests()}["gate-1.json"]

            def key(**rows):
                return swarm.gate_ask(gate, KEY, "gate-1", {**state, **rows}, s.state_dir)["key"]
            first = key()
            self.assertEqual(first, key())
            # The same blockers found again, by a row that ran again, are a second look.
            self.assertNotEqual(first, key(G1={"status": "done", "started": "t3"}))
            # Nothing is asked while a row of the gate still runs.
            self.assertIsNone(swarm.gate_ask(gate, KEY, "gate-1", {**state, "G2": {"status": "running"}}, s.state_dir))

    def test_a_long_list_of_blockers_is_cut_to_what_lasso_takes(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            write_json(os.path.join(s.state_dir, "rows", "G1.report.json"), {"outcome": "done", "blockers": ["x" * 3000]})
            state = swarm.mark_interrupted(os.path.realpath(s.state_dir))
            gate = {os.path.basename(p): m for p, m in s.manifests()}["gate-1.json"]
            self.assertEqual(len(swarm.gate_ask(gate, KEY, "gate-1", state, s.state_dir)["summary"]), 2000)

    def test_a_wave_that_writes_is_not_a_gate_and_a_failed_gate_asks_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            state = swarm.mark_interrupted(os.path.realpath(s.state_dir))
            state["A1"] = {"status": "done"}
            write_json(os.path.join(s.state_dir, "rows", "B2.report.json"), {"outcome": "done", "blockers": ["x"]})
            state["B2"] = {"status": "done"}
            found = {os.path.basename(p): m for p, m in s.manifests()}
            wave = found["wave-1.json"]
            self.assertIsNone(swarm.gate_ask(wave, KEY, "wave-1", state, s.state_dir))
            state["G1"] = {"status": "failed", "reason": "no"}
            state["G2"] = {"status": "failed", "reason": "no"}
            self.assertIsNone(swarm.gate_ask(found["gate-1.json"], KEY, "gate-1", state, s.state_dir))

    def test_a_plan_keeps_what_it_holds_and_the_gates_of_its_waves(self):
        manifest = {"plan": PLAN, "repo": "/nowhere"}
        waves = [{"name": "wave-1"}, {"name": "wave-2"}]
        held = {"key": KEY, "repo": "acme/widgets", "title": "Swarm Labs", "stage": "building", "state": "x",
                "captured": "t", "moved": "t", "priority": "high", "rank": None,
                "waves": [{"name": "wave-1", "state": "waiting", "gate": {"on": "me"}}]}
        body = swarm.plan_request(manifest, KEY, held, waves)
        self.assertEqual(body["waves"], [{"name": "wave-1", "gate": {"on": "me"}}, {"name": "wave-2"}])
        self.assertEqual({k: v for k, v in body.items() if k != "waves"},
                         {"key": KEY, "repo": "acme/widgets", "title": "Swarm Labs",
                          "priority": "high"})
        self.assertNotIn("priority", swarm.plan_request(manifest, KEY, {**held, "priority": 2}, waves))
        fresh = swarm.plan_request(manifest, KEY, None, waves)
        self.assertEqual(fresh, {"key": KEY, "repo": "acme/widgets", "title": "Swarm-Labs",
                                 "stage": "building", "waves": waves})


class Summary(unittest.TestCase):
    def request(self, text):
        with tempfile.TemporaryDirectory() as d:
            if text is not None:
                os.makedirs(os.path.join(d, "docs", "plans"))
                with open(os.path.join(d, PLAN), "w", encoding="utf-8") as fh:
                    fh.write(text)
            return swarm.plan_request({"plan": PLAN, "repo": d}, KEY, None, [])

    def test_the_plans_summary_is_its_goal(self):
        body = self.request("# Plan\n\n## Goal\n\nOne line\ncand two.\n\nSecond paragraph.\n\n## Steps\n")
        self.assertEqual(body["summary"], "One line cand two.")
        self.assertNotIn("priority", body)

    def test_no_goal_no_summary(self):
        self.assertNotIn("summary", self.request("# Plan\n\n## Steps\n\nText.\n"))
        self.assertNotIn("summary", self.request("# Plan\n\n## Goal\n\n## Steps\n"))
        self.assertNotIn("summary", self.request(None))

    def test_a_long_goal_is_cut(self):
        self.assertEqual(self.request("## Goal\n\n" + "x" * 3000 + "\n")["summary"], "x" * 2000)

    def test_unit_pulls_and_plan_doc_are_sent(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            os.makedirs(os.path.join(s.repo, "docs", "plans"), exist_ok=True)
            with open(os.path.join(s.repo, PLAN), "w", encoding="utf-8") as fh:
                fh.write("# Plan\n\n## Goal\n\nShip it.\n")
            state = swarm.mark_interrupted(os.path.realpath(s.state_dir))
            state["A1"]["pr"] = "https://github.com/Acme/Widgets/pull/77"
            found = {os.path.basename(p): m for p, m in s.manifests()}
            reqs = swarm.row_units(found["wave-1.json"], KEY, "wave-1", state, os.path.realpath(s.state_dir))
            self.assertEqual(reqs[0]["pulls"], ["https://github.com/Acme/Widgets/pull/77"])
            env = stand_ins(self, d)
            code, _ = run_lasso("lasso", s.state_dir, **env)
            self.assertEqual(code, 0)
            logged = Subcommand().calls(env)
            self.assertEqual(logged[2]["argv"], ["attach", "--key", f"{KEY}/plan.md", "--type", "text/markdown"])
            plan_body = json.loads(logged[3]["stdin"])
            self.assertEqual(plan_body["doc"], {"key": f"{KEY}/plan.md", "path": PLAN})


class Subcommand(unittest.TestCase):
    """`swarm.py lasso` with a stand-in for the plugin's scripts/lasso.py."""

    def calls(self, env):
        with open(env["LASSO_LOG"]) as fh:
            return [json.loads(line) for line in fh]

    def test_it_calls_lasso_py_and_a_second_run_sends_the_same(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            env = stand_ins(self, d)
            code, text = run_lasso("lasso", s.state_dir, **env)
            first = self.calls(env)
            os.remove(env["LASSO_LOG"])
            again = run_lasso("lasso", s.state_dir + "/", **env)
            second = self.calls(env)
        self.assertEqual((code, again[0]), (0, 0))
        self.assertIn(KEY, text)
        self.assertEqual(first, second)
        # The plan is read, and looked for once more as there is none, then put with a wave per manifest; the units
        # follow, wave by wave, and last the gate's ask; what Lasso holds of the asks is read before each.
        self.assertEqual([c["argv"] for c in first],
                         [["read", "--plan", KEY], SESSION, ["plan"], ["asks", "--plan", KEY], ["unit"], ["unit"], ["unit"], ["unit"],
                          ["asks", "--plan", KEY], ["ask"]])
        plan = json.loads(first[2]["stdin"])
        self.assertEqual(plan, {"key": KEY, "repo": "acme/widgets", "title": "Swarm-Labs", "stage": "building",
                                "waves": [{"name": "gate-1"}, {"name": "wave-1"}]})
        self.assertEqual(json.loads(first[9]["stdin"])["kind"], "gate")

    def sent(self, env, command):
        return [json.loads(c["stdin"]) for c in self.calls(env) if c["argv"][0] == command]

    def written(self, d, asks=(), held=None, **more):
        """`swarm.py lasso` run on the swarm in `d`, as (exit code, stdout, stderr, the stand-ins' environment)."""
        s = Swarm(d)
        env = stand_ins(self, d)
        if held:
            write_json(env["LASSO_PLAN"], held)
        state = swarm.mark_interrupted(os.path.realpath(s.state_dir))
        gate = {os.path.basename(p): m for p, m in s.manifests()}["gate-1.json"]
        self.gate_key = swarm.gate_ask(gate, KEY, "gate-1", state, s.state_dir)["key"]
        env["LASSO_ASKS"] = json.dumps([{"on": {"plan": KEY, "wave": "gate-1"}, "kind": "gate", "status": "open", **a,
                                         "key": a.get("key") or self.gate_key} for a in asks])
        err = io.StringIO()
        with mock.patch.object(sys, "stderr", err):
            code, text = run_lasso("lasso", s.state_dir, **env, **more)
        return code, text, err.getvalue(), env

    def test_a_refused_ask_is_said_and_not_counted_as_sent(self):
        with tempfile.TemporaryDirectory() as d:
            code, text, err, _ = self.written(d, LASSO_REFUSES="ask")
        self.assertEqual(code, 1)
        self.assertIn("sent the plan", text)
        self.assertIn("2 waves, 4 units and 0 asks", text)
        self.assertIn(f"not sent: ask {self.gate_key}: Lasso refused the ask: its key is used", err)
        self.assertNotIn("lasso_wait.py", text)

    def test_a_write_lasso_py_keeps_quiet_about_is_not_counted_either(self):
        with tempfile.TemporaryDirectory() as d:
            code, text, err, _ = self.written(d, LASSO_FAILS="ask unit")
        self.assertEqual(code, 1)
        self.assertIn("0 units and 0 asks", text)
        self.assertIn(f"not sent: ask {self.gate_key}: lasso.py gave no reason", err)

    def test_a_plan_that_was_not_taken_sends_nothing_more(self):
        with tempfile.TemporaryDirectory() as d:
            code, text, err, env = self.written(d, LASSO_REFUSES="plan")
            self.assertEqual((self.sent(env, "unit"), self.sent(env, "ask")), ([], []))
        self.assertEqual((code, text), (1, ""))
        self.assertIn(f"not sent: plan {KEY}: Lasso refused", err)

    def test_a_gate_that_waits_prints_how_to_wait_for_the_answer(self):
        for asks in ((), ({},)):
            with self.subTest(asks=asks), tempfile.TemporaryDirectory() as d:
                code, text, _, env = self.written(d, asks=asks)
                self.assertEqual(len(self.sent(env, "ask")), 0 if asks else 1)
            self.assertEqual(code, 0)
            self.assertIn(f"python3 \"{os.path.join(d, 'plugin', 'scripts', 'lasso_wait.py')}\" --plan {KEY}", text)

    def test_an_answered_gate_is_told_and_not_asked_again(self):
        options = [{"label": "Checked, carry on"}, {"label": "Something failed"}]
        with tempfile.TemporaryDirectory() as d:
            code, text, _, env = self.written(d, asks=[{"status": "answered", "answer": 1, "note": "the page\nis blank", "options": options}])
            self.assertEqual(self.sent(env, "ask"), [])
        self.assertEqual(code, 0)
        self.assertIn('gate-1: the owner answered "Something failed" (note: the page is blank)', text)
        self.assertNotIn("lasso_wait.py", text)
        with tempfile.TemporaryDirectory() as d:
            _, text, _, env = self.written(d, asks=[{"status": "done", "answer": 0, "options": options}])
            self.assertEqual(self.sent(env, "ask"), [])
        self.assertNotIn("the owner answered", text)

    def test_the_ask_of_an_earlier_look_is_dropped_once_the_new_one_is_filed(self):
        old = [{"key": f"{KEY}/gate-1/for-owner", "status": "open"}, {"key": f"{KEY}/gate-1/for-owner-0", "status": "answered"},
               {"key": f"{KEY}/gate-1/for-owner-1", "status": "snoozed"}, {"key": f"{KEY}/gate-1/other", "status": "open"}]
        with tempfile.TemporaryDirectory() as d:
            _, _, _, env = self.written(d, asks=old)
            closed = [c for c in self.calls(env) if c["argv"][0] == "close"]
        self.assertEqual([c["argv"][2] for c in closed], [old[0]["key"], old[2]["key"]])
        self.assertEqual(json.loads(closed[0]["stdin"])["status"], "dropped")
        with tempfile.TemporaryDirectory() as d:
            _, _, _, env = self.written(d, asks=old, LASSO_REFUSES="ask")
            self.assertEqual([c for c in self.calls(env) if c["argv"][0] == "close"], [])

    def test_a_row_is_not_put_again_over_an_answer_nobody_has_picked_up(self):
        """Lasso cancels an answer still pending on a unit that is put as done after it."""
        held = {"plan": {"key": KEY, "waves": []}, "units": [
                    {"key": f"{KEY}/g2", "plan": KEY, "wave": "gate-1", "title": "G2: judge", "state": "done", "host": "local",
                     "attempts": 1, "last_line": "Also passed.", "pulls": [], "last_at": "t"}],
                "dispatches": [{"id": "d1", "status": "pending", "unit": f"{KEY}/g1"},
                               {"id": "d2", "status": "done", "unit": f"{KEY}/a1"},
                               {"id": "d3", "status": "pending", "unit": f"{KEY}/b2"}]}
        with tempfile.TemporaryDirectory() as d:
            code, text, _, env = self.written(d, held=held)
            units = {u["key"].rsplit("/", 1)[1]: u for u in self.sent(env, "unit")}
        # g1 is done with an answer waiting on it, g2 is as Lasso holds it; b2 failed, which cancels nothing.
        self.assertEqual((code, {id: u["state"] for id, u in units.items()}), (0, {"a1": "done", "b2": "failed", "g1": "idle"}))
        self.assertEqual(units["g1"]["last_line"], "Done. The owner's answer on it is not picked up yet. Passed.")
        self.assertIn(f"{KEY}/g1 is sent as idle", text)
        self.assertIn("lasso_wait.py", text)

    def test_an_answer_a_plans_watch_took_is_told_until_its_ask_is_closed(self):
        """Its session may have ended before acting on it. What another took, or nobody has, is not told."""
        def ask(name, status="answered"):
            return {"key": f"{KEY}/{name}", "kind": "land", "on": {"plan": KEY}, "status": status, "answer": 0, "options": [{"label": "Merge it"}]}
        held = {"plan": {"key": KEY, "waves": []}, "units": [], "dispatches": [
            {"id": "d1", "status": "done", "ask": f"{KEY}/merge", "claimed_by": "plan watch 1a2b"},
            {"id": "d2", "status": "done", "ask": f"{KEY}/closed", "claimed_by": "plan watch 1a2b"},
            {"id": "d3", "status": "claimed", "ask": f"{KEY}/hook", "claimed_by": "session:s1"}]}
        with tempfile.TemporaryDirectory() as d:
            _, text, _, _ = self.written(d, held=held, asks=[ask("merge"), ask("closed", "done"), ask("hook"), ask("agree")])
        self.assertEqual([line for line in text.splitlines() if "the owner answered" in line],
                         [f'Lasso: merge: the owner answered "Merge it". Unless it is done or started already, act on it, then close {KEY}/merge as done.'])

    def test_a_permission_answer_nobody_took_does_not_hold_a_done_row(self):
        held = {"plan": {"key": KEY, "waves": []}, "units": [],
                "dispatches": [{"id": "d1", "kind": "permission", "status": "pending", "unit": f"{KEY}/g1"}]}
        with tempfile.TemporaryDirectory() as d:
            _, text, _, env = self.written(d, held=held)
            self.assertEqual({u["state"] for u in self.sent(env, "unit") if u["key"].endswith("/g1")}, {"done"})
        self.assertNotIn("sent as idle", text)

    def test_the_rows_of_a_gate_the_owner_failed_are_sent_as_failed_until_the_gate_runs_again(self):
        options = [{"label": "Checked, carry on"}, {"label": "Something failed"}]
        for status, answer, state in (("answered", 1, "failed"), ("done", 1, "failed"), ("answered", 0, "done"), ("dropped", 1, "done")):
            with self.subTest(status=status, answer=answer), tempfile.TemporaryDirectory() as d:
                _, _, _, env = self.written(d, asks=[{"status": status, "answer": answer, "note": "blank page", "options": options}])
                rows = {u["key"].rsplit("/", 1)[1]: u for u in self.sent(env, "unit")}
                self.assertEqual([rows["g1"]["state"], rows["g2"]["state"], rows["a1"]["state"]], [state, state, "done"])
                if state == "failed":
                    self.assertEqual(rows["g1"]["last_line"], "The owner: something failed. blank page")
        with tempfile.TemporaryDirectory() as d:  # An answer to an earlier look says nothing of this one.
            _, _, _, env = self.written(d, asks=[{"key": f"{KEY}/gate-1/for-owner-0", "status": "done", "answer": 1, "options": options}])
            self.assertEqual({u["state"] for u in self.sent(env, "unit") if "/g" in u["key"]}, {"done"})

    def test_a_gate_failed_while_the_units_were_put_is_sent_as_failed_in_the_same_run(self):
        options = [{"label": "Checked, carry on"}, {"label": "Something failed"}]
        with tempfile.TemporaryDirectory() as d:
            _, _, _, env = self.written(d, asks=[{"status": "answered", "answer": 1, "options": options}], LASSO_ASKS_FIRST="[]")
            states = [u["state"] for u in self.sent(env, "unit") if u["key"].endswith("/g1")]
        self.assertEqual(states, ["done", "failed"])

    def test_a_plan_lasso_holds_is_put_back_with_its_fields_and_the_new_waves(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            env = stand_ins(self, d)
            with open(env["LASSO_PLAN"], "w") as fh:
                json.dump({"plan": {"key": KEY, "repo": "acme/widgets", "title": "Labs", "stage": "planned",
                                    "owner": "sam", "captured": "t",
                                    "waves": [{"name": "wave-1", "state": "waiting", "gate": "g"}]}}, fh)
            run_lasso("lasso", s.state_dir, **env)
            plan = json.loads(self.calls(env)[1]["stdin"])
        self.assertEqual(plan, {"key": KEY, "repo": "acme/widgets", "title": "Labs", "owner": "sam",
                                "waves": [{"name": "gate-1"}, {"name": "wave-1", "gate": "g"}]})

    def test_a_read_that_failed_sends_nothing_says_so_and_exits_one(self):
        held = {"plan": {"key": KEY, "repo": "acme/widgets", "title": "Labs", "stage": "done", "waves": []}}
        for fails, plan in (("read session", None), ("read session", held), ("read", held), ("session", None)):
            with self.subTest(fails=fails, held=plan is not None), tempfile.TemporaryDirectory() as d:
                s = Swarm(d)
                os.makedirs(os.path.join(s.repo, "docs", "plans"))
                with open(os.path.join(s.repo, PLAN), "w", encoding="utf-8") as fh:
                    fh.write("# Plan\n")
                env = stand_ins(self, d)
                if plan:
                    write_json(env["LASSO_PLAN"], plan)
                err = io.StringIO()
                with mock.patch.object(sys, "stderr", err):
                    code, text = run_lasso("lasso", s.state_dir, **env, LASSO_FAILS=fails)
                self.assertEqual((code, text), (1, ""))
                self.assertIn(f"Lasso was not written: the plan {KEY} could not be read", err.getvalue())
                self.assertEqual([c["argv"] for c in self.calls(env)], [["read", "--plan", KEY], SESSION])

    def test_the_runner_and_the_two_scripts_it_names_are_of_one_plugin(self):
        self.assertTrue(os.path.samefile(swarm.lasso_script(), os.path.join(os.path.dirname(__file__), "..", "scripts", "lasso.py")))
        named = swarm.wait_line(KEY).split('"')[1]
        self.assertTrue(os.path.samefile(named, os.path.join(os.path.dirname(__file__), "..", "scripts", "lasso_wait.py")))

    def test_a_repo_that_is_gone_is_keyed_from_a_rows_worktree_and_never_by_its_path(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            env = stand_ins(self, d)
            worktree = os.path.join(d, "worktree")
            subprocess.run(["git", "init", "-q", worktree], check=True)
            subprocess.run(["git", "-C", worktree, "remote", "add", "origin", "git@github.com:Acme/Widgets.git"],
                           check=True)
            for name in ("gate-1.json", "wave-1.json"):
                path = os.path.join(d, name)
                with open(path) as fh:
                    manifest = json.load(fh)
                manifest["repo"] = os.path.join(d, "removed")
                manifest["rows"][0]["worktree"] = worktree
                write_json(path, manifest)
            code, text = run_lasso("lasso", s.state_dir, **env)
            calls = self.calls(env)
        self.assertEqual(code, 0)
        self.assertEqual(calls[0]["argv"], ["read", "--plan", KEY])
        self.assertEqual(json.loads(calls[2]["stdin"])["repo"], "acme/widgets")

    def test_with_no_github_checkout_left_it_sends_nothing_and_exits_one(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            env = stand_ins(self, d)
            for name in ("gate-1.json", "wave-1.json"):
                path = os.path.join(d, name)
                with open(path) as fh:
                    manifest = json.load(fh)
                manifest["repo"] = os.path.join(d, "removed")
                write_json(path, manifest)
            err = io.StringIO()
            with mock.patch.object(sys, "stderr", err):
                code, _ = run_lasso("lasso", s.state_dir, **env)
            self.assertFalse(os.path.exists(env["LASSO_LOG"]))
        self.assertEqual(code, 1)
        self.assertIn("no GitHub repository found", err.getvalue())

    def test_inbox_is_an_unknown_command(self):
        with mock.patch.object(sys, "argv", ["swarm.py", "inbox", "x"]), mock.patch.object(sys, "stderr", io.StringIO()):
            with self.assertRaises(SystemExit) as raised:
                swarm.main()
        self.assertNotEqual(raised.exception.code, 0)


class WithoutALasso(unittest.TestCase):
    """An owner with no Lasso: a gate's ask is printed for the chat and kept in the state folder until it is answered."""

    def test_a_gates_ask_is_printed_and_kept_until_its_answer_is_recorded(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            code, text = run_lasso("lasso", s.state_dir, **NO_SETTINGS)
            self.assertEqual(code, 0)
            for part in ("Waits on the owner: Swarm-Labs/gate-1/", "Check what gate-1 left for you", "look at the page",
                         "try it on a phone", 'Answers: "Checked, carry on", or "Something failed"', "swarm.py answer"):
                self.assertIn(part, text)
            with open(os.path.join(s.state_dir, "asks.json"), encoding="utf-8") as fh:
                [key] = json.load(fh)
            self.assertEqual(run_lasso("lasso", s.state_dir, **NO_SETTINGS), (0, text))
            self.assertIn(f"Waits on the owner: {key}", run_lasso("status", os.path.join(d, "gate-1.json"), **NO_SETTINGS)[1])
            self.assertEqual(run_lasso("answer", s.state_dir, key, "Checked, carry on", **NO_SETTINGS)[0], 0)
            self.assertEqual(run_lasso("lasso", s.state_dir, **NO_SETTINGS), (0, "Nothing waits on the owner.\n"))

    def test_a_gate_that_ran_again_asks_anew_and_drops_the_look_nobody_answered(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            run_lasso("lasso", s.state_dir, **NO_SETTINGS)
            swarm.update_row_state(s.state_dir, "G1", lambda e: {**e, "started": "t9"})
            before = list(swarm.kept_asks.read(s.state_dir))
            run_lasso("lasso", s.state_dir, **NO_SETTINGS)
            after = list(swarm.kept_asks.read(s.state_dir))
            self.assertEqual((len(before), len(after)), (1, 1))
            self.assertNotEqual(before, after)

    def test_a_question_of_the_orchestrators_is_kept_beside_them_and_its_key_is_used_once_answered(self):
        with tempfile.TemporaryDirectory() as d:
            s = Swarm(d)
            self.assertEqual(run_lasso("ask", s.state_dir, "land-wave-1", "May I land wave 1?", **NO_SETTINGS)[0], 0)
            self.assertIn("Waits on the owner: land-wave-1\n  May I land wave 1?", run_lasso("lasso", s.state_dir, **NO_SETTINGS)[1])
            self.assertEqual(run_lasso("answer", s.state_dir, "land-wave-1", "yes", **NO_SETTINGS)[0], 0)
            with mock.patch.object(sys, "stderr", io.StringIO()) as err:
                self.assertEqual(run_lasso("ask", s.state_dir, "land-wave-1", "Again?", **NO_SETTINGS)[0], 1)
                self.assertEqual(run_lasso("answer", s.state_dir, "no-such", "yes", **NO_SETTINGS)[0], 1)
                self.assertEqual(run_lasso("ask", s.state_dir, "k", "With a Lasso?")[0], 1)
            self.assertIn("is answered already (yes)", err.getvalue())
            self.assertIn("no ask no-such", err.getvalue())
            self.assertIn("the owner has a Lasso", err.getvalue())


if __name__ == "__main__":
    unittest.main()
