"""Run lasso_wait.py as a coordinator does, in the background, against a local fake Lasso."""
import itertools
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import FakeLasso  # noqa: E402
from settings_file import lasso_env  # noqa: E402

PLUGIN = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WAIT = os.path.join(PLUGIN, "scripts", "lasso_wait.py")
STOP_WATCH = os.path.join(PLUGIN, "hooks", "stop_watch.py")
sys.path.insert(0, os.path.join(PLUGIN, "scripts"))
import lasso_wait  # noqa: E402
SECRET = "s3cr3t-never-print-me"


CLOCK = itertools.count()


def dispatch(id, repo="acme/app"):
    created = f"2026-12-18T10:{next(CLOCK):05.2f}Z"
    return {"id": id, "kind": "answer", "status": "pending", "repo": repo, "plan": repo + "/x", "created_at": created}


class LassoWaitTest(unittest.TestCase):
    def setUp(self):
        self.state = os.path.join(tempfile.mkdtemp(), "lasso-wait.json")

    def env(self, url, session="session-a"):
        env = {**os.environ, **lasso_env(url, "client-id.access", SECRET)}
        env.update(LASSO_WAIT_STATE=self.state, CLAUDE_CODE_SESSION_ID=session)
        return env

    def wait(self, url, *args, timeout=30, session="session-a"):
        command = [sys.executable, WAIT, "--interval", "0.1", "--settle", "0", "--json", *args]
        return subprocess.run(command, capture_output=True, env=self.env(url, session), timeout=timeout)

    def start(self, url, session="session-a", *args):
        process = subprocess.Popen([sys.executable, WAIT, "--interval", "0.1", "--json", *args], stdout=subprocess.PIPE, env=self.env(url, session))
        def end():
            process.kill()
            process.communicate()

        self.addCleanup(end)
        return process

    def read_state(self):
        with open(self.state, encoding="utf-8") as handle:
            return json.load(handle)

    def stop_check(self, session):
        env = dict(os.environ, LASSO_WAIT_STATE=self.state)
        event = json.dumps({"session_id": session, "stop_hook_active": False})
        return subprocess.run([sys.executable, STOP_WATCH], input=event, capture_output=True, text=True, env=env, timeout=10).stdout

    def later(self, seconds, change):
        timer = threading.Timer(seconds, change)
        timer.start()
        self.addCleanup(timer.cancel)

    def test_ignores_what_was_pending_and_wakes_on_a_new_answer(self):
        with FakeLasso(dispatches=[dispatch("old")]) as lasso:
            self.later(0.5, lambda: lasso.dispatches.append(dispatch("new")))
            done = self.wait(lasso.url)
        self.assertEqual(done.returncode, 0)
        self.assertEqual([d["id"] for d in json.loads(done.stdout)["dispatches"]], ["new"])
        self.assertNotIn(SECRET.encode(), done.stdout + done.stderr)

    def test_an_answer_given_between_two_watches_wakes_the_next_one(self):
        with FakeLasso(dispatches=[dispatch("old")]) as lasso:
            self.later(0.5, lambda: lasso.dispatches.append(dispatch("first")))
            self.wait(lasso.url)
            lasso.dispatches.append(dispatch("between"))
            done = self.wait(lasso.url, timeout=10)
        self.assertEqual([d["id"] for d in json.loads(done.stdout)["dispatches"]], ["between"])
        self.assertEqual(self.read_state()["state"], "woke")

    def test_the_mark_outlives_stop(self):
        with FakeLasso(dispatches=[]) as lasso:
            self.later(0.5, lambda: lasso.dispatches.append(dispatch("first")))
            self.wait(lasso.url)
            mark = self.read_state()["since"]
            self.wait(lasso.url, "--stop")
        self.assertEqual(self.read_state()["since"], mark)

    def test_prints_one_line_per_dispatch_and_gathers_answers_given_close_together(self):
        def answered(id, label):
            return dict(dispatch(id), ask="acme/app/x/" + id, summary=f'Chose "{label}" · Note: two\nlines')

        with FakeLasso(dispatches=[]) as lasso:
            self.later(0.3, lambda: lasso.dispatches.append(answered("one", "Yes")))
            self.later(0.9, lambda: lasso.dispatches.append(answered("two", "No")))
            command = [sys.executable, WAIT, "--interval", "0.1", "--settle", "1.5"]
            done = subprocess.run(command, capture_output=True, text=True, env=self.env(lasso.url), timeout=30)
        self.assertEqual(
            done.stdout.splitlines(),
            [
                'one | acme/app/x | acme/app/x/one | Chose "Yes" · Note: two lines',
                'two | acme/app/x | acme/app/x/two | Chose "No" · Note: two lines',
            ],
        )

    def test_asks_only_for_pending_dispatches_of_each_repo(self):
        with FakeLasso(dispatches=[]) as lasso:
            self.later(0.5, lambda: lasso.dispatches.append(dispatch("new")))
            self.wait(lasso.url, "--repo", "acme/app", "--repo", "acme/lab")
            queries = [urllib.parse.parse_qs(urllib.parse.urlsplit(r["path"]).query) for r in lasso.requests]
        self.assertTrue(all(q["status"] == ["pending"] for q in queries))
        self.assertEqual({q["repo"][0] for q in queries}, {"acme/app", "acme/lab"})

    def test_a_dispatch_that_was_handled_and_left_does_not_wake_it(self):
        with FakeLasso(dispatches=[dispatch("old")]) as lasso:
            self.later(0.3, lasso.dispatches.clear)
            self.later(0.8, lambda: lasso.dispatches.append(dispatch("new")))
            done = self.wait(lasso.url)
        self.assertEqual([d["id"] for d in json.loads(done.stdout)["dispatches"]], ["new"])

    def test_slows_down_when_nothing_happens(self):
        self.assertEqual(lasso_wait.interval(30, 60), 30)
        self.assertEqual(lasso_wait.interval(30, 45 * 60), 120)
        self.assertEqual(lasso_wait.interval(30, 3 * 3600), 300)

    def test_a_new_watch_replaces_the_one_before(self):
        with FakeLasso(dispatches=[]) as lasso:
            first = self.start(lasso.url, "session-a")
            time.sleep(1)
            second = self.start(lasso.url, "session-b")
            out, _ = first.communicate(timeout=10)
            self.assertEqual(json.loads(out), {"dispatches": [], "replaced": True})
            time.sleep(0.5)
            self.assertEqual(self.read_state()["session"], "session-b")
            self.assertIsNone(second.poll())

    def test_the_stop_check_asks_for_a_restart_after_a_wake(self):
        with FakeLasso(dispatches=[]) as lasso:
            self.later(0.5, lambda: lasso.dispatches.append(dispatch("new")))
            self.wait(lasso.url, session="session-a")
        self.assertEqual(self.read_state()["state"], "woke")
        self.assertIn("lasso_wait.py", json.loads(self.stop_check("session-a"))["reason"])
        self.assertEqual(self.stop_check("session-b"), "")

    def test_stop_ends_the_watch_and_the_reminders(self):
        with FakeLasso(dispatches=[]) as lasso:
            watch = self.start(lasso.url, "session-a")
            time.sleep(1)
            self.wait(lasso.url, "--stop", session="session-a")
            watch.communicate(timeout=10)
        self.assertEqual(self.read_state()["state"], "stopped")
        self.assertEqual(self.stop_check("session-a"), "")

    def test_keeps_waiting_through_failed_polls(self):
        with FakeLasso(dispatches=[], status=500) as lasso:
            def recover():
                lasso.status = 200

            self.later(0.4, recover)
            self.later(0.8, lambda: lasso.dispatches.append(dispatch("new")))
            done = self.wait(lasso.url)
        self.assertEqual(done.returncode, 0)
        self.assertEqual([d["id"] for d in json.loads(done.stdout)["dispatches"]], ["new"])

    # A watch on one plan, beside the coordinator's.

    PLAN, OTHER = "acme/app/x", "acme/app/y"

    def answer(self, id, plan=PLAN, **more):
        return dict(dispatch(id), plan=plan, **more)

    def plan_watch(self, url, plan=PLAN, session="orchestrator"):
        process = self.start(url, session, "--plan", plan)
        self.until(lambda: plan in self.live_plans())
        return process

    def coordinator(self, url):
        """A coordinator's watch that has taken its mark."""
        process = self.start(url, "coordinator", "--settle", "0")
        self.until(lambda: os.path.exists(self.state) and self.read_state().get("since") is not None)
        return process

    def live_plans(self):
        env = dict(os.environ, LASSO_WAIT_STATE=self.state)
        code = f"import sys, json; sys.path.insert(0, {os.path.dirname(WAIT)!r}); import lasso_wait; print(json.dumps(sorted(lasso_wait.live_plans())))"
        return json.loads(subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, env=env, timeout=10).stdout)

    def until(self, true, seconds=10):
        end = time.monotonic() + seconds
        while not true():
            self.assertLess(time.monotonic(), end, "timed out")
            time.sleep(0.05)

    def reported(self, process):
        """The ids a watch reported when it ended."""
        out, _ = process.communicate(timeout=15)
        self.assertEqual(process.returncode, 0)
        return [d["id"] for d in json.loads(out)["dispatches"]]

    def claims(self, lasso):
        return [(r["path"].split("/")[3], json.loads(r["body"])) for r in lasso.requests if r["path"].endswith("/claim")]

    def test_two_plan_watches_and_a_coordinators_each_report_only_their_own(self):
        with FakeLasso(dispatches=[]) as lasso:
            everyone = self.coordinator(lasso.url)
            first, second = self.plan_watch(lasso.url), self.plan_watch(lasso.url, self.OTHER, "orchestrator-2")
            self.assertEqual([p.poll() for p in (everyone, first, second)], [None] * 3)
            lasso.dispatches.append(self.answer("for-x"))
            self.assertEqual(self.reported(first), ["for-x"])
            lasso.dispatches.append(self.answer("for-y", self.OTHER))
            self.assertEqual(self.reported(second), ["for-y"])
            time.sleep(0.5)
            self.assertIsNone(everyone.poll())
            lasso.dispatches.append(self.answer("for-z", "acme/app/z"))
            self.assertEqual(self.reported(everyone), ["for-z"])
            claims = self.claims(lasso)
        self.assertEqual([id for id, _ in claims], ["for-x", "for-y"])
        self.assertTrue(all("session" not in body and body["by"].startswith("plan watch ") for _, body in claims))

    def test_the_coordinator_takes_the_plan_of_a_watch_that_was_killed(self):
        with FakeLasso(dispatches=[]) as lasso:
            everyone = self.coordinator(lasso.url)
            watch = self.plan_watch(lasso.url)
            watch.kill()
            watch.wait(timeout=10)
            self.assertEqual(self.live_plans(), [])
            lasso.dispatches.append(self.answer("orphan"))
            self.assertEqual(self.reported(everyone), ["orphan"])
        self.assertEqual(self.claims(lasso), [])

    def test_an_answer_the_coordinator_left_to_a_plan_watch_is_its_again_when_that_watch_dies(self):
        with FakeLasso(dispatches=[]) as lasso:
            everyone = self.coordinator(lasso.url)
            watch = self.plan_watch(lasso.url)
            os.kill(watch.pid, signal.SIGSTOP)
            lasso.dispatches.append(self.answer("left"))
            lasso.dispatches.append(self.answer("newer", "acme/app/z"))
            self.assertEqual(self.reported(everyone), ["newer"])
            watch.kill()
            watch.wait(timeout=10)
            again = self.start(lasso.url, "coordinator", "--settle", "0")
            self.assertEqual(self.reported(again), ["left"])

    def test_a_plan_watch_reports_an_answer_that_came_while_nobody_watched(self):
        with FakeLasso(dispatches=[self.answer("waiting"), self.answer("elsewhere", self.OTHER)]) as lasso:
            done = self.wait(lasso.url, "--plan", self.PLAN)
            self.assertEqual([d["id"] for d in json.loads(done.stdout)["dispatches"]], ["waiting"])

    def test_what_the_coordinator_was_told_no_plan_watch_reports_while_its_session_lives(self):
        with FakeLasso(dispatches=[self.answer("told")]) as lasso:
            record = {"session": "coordinator", "state": "woke", "since": "2026", "told": {"told": lasso_wait.process(os.getpid())}}
            with open(self.state, "w", encoding="utf-8") as handle:
                json.dump(record, handle)
            watch = self.plan_watch(lasso.url)
            time.sleep(0.5)
            self.assertIsNone(watch.poll())
            # Its pid is another process's now: the session that was told is gone.
            record["told"]["told"]["began"] -= 60
            with open(self.state, "w", encoding="utf-8") as handle:
                json.dump(record, handle)
            out, _ = watch.communicate(timeout=15)
        self.assertEqual([(d["id"], d.get("repeat")) for d in json.loads(out)["dispatches"]], [("told", True)])

    def test_a_coordinator_that_takes_over_does_not_take_on_what_a_dead_one_was_told(self):
        gone = subprocess.Popen([sys.executable, "-c", ""])
        gone.wait()
        with FakeLasso(dispatches=[self.answer("told")]) as lasso:
            with open(self.state, "w", encoding="utf-8") as handle:
                json.dump({"session": "first", "pid": None, "state": "woke", "since": "2027", "told": {"told": {"pid": gone.pid, "began": 1}}}, handle)
            self.start(lasso.url, "second", "--settle", "0")
            self.until(lambda: self.read_state().get("session") == "second")
            self.assertEqual(self.reported(self.plan_start(lasso.url)), ["told"])

    def plan_start(self, url, *args):
        return self.start(url, "orchestrator", "--plan", self.PLAN, *args)

    def test_the_coordinator_keeps_what_it_was_told(self):
        with FakeLasso(dispatches=[]) as lasso:
            everyone = self.coordinator(lasso.url)
            lasso.dispatches.append(self.answer("told"))
            self.reported(everyone)
        self.assertEqual(list(self.read_state()["told"]), ["told"])

    def test_an_answer_another_session_took_first_is_not_reported(self):
        with FakeLasso(dispatches=[self.answer("taken")], refused={"/api/dispatch/taken/claim"}) as lasso:
            watch = self.plan_watch(lasso.url)
            self.until(lambda: self.claims(lasso))
            lasso.dispatches[:] = [self.answer("mine")]
            self.assertEqual(self.reported(watch), ["mine"])

    def test_a_claim_whose_answer_was_lost_is_still_reported(self):
        with FakeLasso(dispatches=[self.answer("taken")], lost={"/api/dispatch/taken/claim"}) as lasso:
            self.assertEqual(self.reported(self.start(lasso.url, "orchestrator", "--plan", self.PLAN)), ["taken"])
        self.assertEqual(len(self.claims(lasso)), 1)

    def test_a_plan_watch_leaves_permission_answers_to_the_channel(self):
        with FakeLasso(dispatches=[self.answer("allow", kind="permission")]) as lasso:
            watch = self.plan_watch(lasso.url)
            time.sleep(0.5)
            lasso.dispatches.append(self.answer("gate"))
            self.assertEqual(self.reported(watch), ["gate"])

    def test_a_new_watch_on_a_plan_replaces_only_that_plans(self):
        with FakeLasso(dispatches=[]) as lasso:
            everyone, other = self.coordinator(lasso.url), self.plan_watch(lasso.url, self.OTHER)
            first = self.plan_watch(lasso.url)
            second = self.start(lasso.url, "orchestrator-2", "--plan", self.PLAN)
            out, _ = first.communicate(timeout=10)
            self.assertEqual(json.loads(out), {"dispatches": [], "replaced": True})
            self.until(lambda: self.PLAN in self.live_plans())
            lasso.dispatches.append(self.answer("next"))
            self.assertEqual(self.reported(second), ["next"])
            self.assertEqual([everyone.poll(), other.poll()], [None, None])

    def test_the_stop_check_asks_for_a_plan_watch_that_woke_or_died_until_it_is_stopped(self):
        with FakeLasso(dispatches=[self.answer("gate")]) as lasso:
            self.wait(lasso.url, "--plan", self.PLAN, session="orchestrator")
            reason = json.loads(self.stop_check("orchestrator"))["reason"]
            self.assertIn(f"--plan {self.PLAN}", reason)
            self.assertEqual(self.stop_check("coordinator"), "")
            lasso.dispatches.clear()
            watch = self.plan_watch(lasso.url)
            self.assertEqual(self.stop_check("orchestrator"), "")
            watch.kill()
            watch.wait(timeout=10)
            self.assertIn(f"--plan {self.PLAN}", self.stop_check("orchestrator"))
            self.wait(lasso.url, "--plan", self.PLAN, "--stop", session="orchestrator")
            self.assertEqual(self.stop_check("orchestrator"), "")

    def test_watches_that_start_and_stop_around_many_answers_report_each_once(self):
        """The coordinator's watch and a plan's, each started again as it wakes, while answers come in on both plans.
        With no Claude Code above the tests, as in CI, the coordinator's session can't be told, so a plan's watch may
        report what it was told once more: only ever with its mark."""
        with FakeLasso(dispatches=[]) as lasso:
            seen, over = [], threading.Event()

            def keep(session, *args):
                while not over.is_set():
                    watch = self.start(lasso.url, session, "--settle", "0", *args)
                    while watch.poll() is None and not over.is_set():
                        time.sleep(0.02)
                    if watch.poll() is not None:
                        reported = json.loads(watch.stdout.read())["dispatches"]
                        seen.extend((d["id"], bool(d.get("repeat"))) for d in reported)
                        # The coordinator closes what it acted on; it claims nothing.
                        for done in [d for d in list(lasso.dispatches) if d["id"] in {r["id"] for r in reported}]:
                            lasso.dispatches.remove(done)

            watchers = [threading.Thread(target=keep, args=args) for args in (("coordinator",), ("orchestrator", "--plan", self.PLAN))]
            for thread in watchers:
                thread.start()
            self.until(lambda: os.path.exists(self.state) and self.read_state().get("since") is not None and self.live_plans())
            expected = [f"d{n}" for n in range(24)]
            for n, id in enumerate(expected):
                lasso.dispatches.append(self.answer(id, self.PLAN if n % 3 else self.OTHER))
                time.sleep(0.15)
            self.until(lambda: {id for id, _ in seen} == set(expected), 20)
            time.sleep(0.5)
            over.set()
            for thread in watchers:
                thread.join(timeout=10)
        self.assertEqual(sorted(id for id, repeat in seen if not repeat), sorted(expected))
        if lasso_wait.claude_ancestor():
            self.assertEqual([id for id, repeat in seen if repeat], [])

    def test_a_plan_watch_that_comes_or_goes_while_the_coordinator_decides_loses_and_repeats_nothing(self):
        x, z = self.answer("x"), self.answer("z", "acme/app/z")
        for seen in ([{self.PLAN}, set(), set()], [set(), {self.PLAN}, {self.PLAN}]):
            watch = lasso_wait.CoordinatorWatch(None, [], "s", None)
            watch.save = lambda state: None
            watch.since = "2026"
            with mock.patch.object(lasso_wait, "poll", lambda *_: {"x": x, "z": z}), \
                    mock.patch.object(lasso_wait, "live_plans", mock.Mock(side_effect=seen)):
                told = [d["id"] for d in watch.take()]
                watch.printed([d for d in (x, z) if d["id"] in told])
            self.assertEqual(sorted(told + watch.left), ["x", "z"])

    def test_what_a_stopped_coordinator_was_told_is_the_plan_watchs(self):
        with FakeLasso(dispatches=[self.answer("told")]) as lasso:
            with open(self.state, "w", encoding="utf-8") as handle:
                json.dump({"state": "woke", "told": {"told": lasso_wait.process(os.getpid())}}, handle)
            self.wait(lasso.url, "--stop")
            self.assertEqual(self.reported(self.start(lasso.url, "orchestrator", "--plan", self.PLAN)), ["told"])

    # A watch that ends between claiming an answer and printing it.

    def test_a_claim_cut_off_after_another_was_printed_is_the_next_watchs(self):
        with FakeLasso(dispatches=[self.answer("one"), self.answer("two")], lost={"/api/dispatch/two/claim"}) as lasso:
            self.assertEqual(self.reported(self.plan_start(lasso.url)), ["one"])
            out, _ = self.plan_start(lasso.url).communicate(timeout=15)
        self.assertEqual([(d["id"], d.get("repeat")) for d in json.loads(out)["dispatches"]], [("two", True)])

    def test_a_watch_replaced_while_a_claim_is_unsure_leaves_it_to_the_next(self):
        with FakeLasso(dispatches=[self.answer("one")], lost={"/api/dispatch/one/claim"}) as lasso:
            first = self.plan_start(lasso.url, "--interval", "20")
            self.until(lambda: self.claims(lasso))
            second = self.plan_start(lasso.url)
            self.assertTrue(json.loads(first.communicate(timeout=15)[0])["replaced"])
            self.assertEqual(self.reported(second), ["one"])

    def test_an_answer_undone_after_a_cut_claim_is_not_reported(self):
        gone = self.answer("one", status="cancelled", claimed_by="plan watch old")
        os.makedirs(os.path.dirname(self.plan_state()))
        with open(self.plan_state(), "w", encoding="utf-8") as handle:
            json.dump({"plan": self.PLAN, "state": "watching", "claiming": {"one": ["plan watch old"]}}, handle)
        with FakeLasso(dispatches=[gone, self.answer("two")]) as lasso:
            self.assertEqual(self.reported(self.plan_start(lasso.url)), ["two"])
        with open(self.plan_state(), encoding="utf-8") as handle:
            self.assertEqual(json.load(handle)["claiming"], {})

    def plan_state(self):
        return os.path.join(os.path.splitext(self.state)[0] + "-plans", urllib.parse.quote(self.PLAN, safe="") + ".json")

    def test_a_line_says_that_it_may_be_a_repeat(self):
        one = dict(self.answer("one"), ask="a", summary="Yes")
        self.assertEqual(lasso_wait.line(one), "one | acme/app/x | a | Yes")
        self.assertEqual(lasso_wait.line(dict(one, repeat=True)), "one | acme/app/x | a | Yes | may be a repeat")

    # Kills this process at the given step: each write of a state file, claim and print has one before it and one after.
    KILLED = """
import builtins, os, signal, sys
sys.path.insert(0, sys.argv.pop(1))
import lasso_wait
at, step = int(sys.argv.pop(1)), 0
def wrapped(real):
    def call(*args, **more):
        global step
        step += 1
        if step == at:
            os.kill(os.getpid(), signal.SIGKILL)
        done = real(*args, **more)
        step += 1
        if step == at:
            os.kill(os.getpid(), signal.SIGKILL)
        return done
    return call
lasso_wait.write_state, lasso_wait.claim = wrapped(lasso_wait.write_state), wrapped(lasso_wait.claim)
lasso_wait.print = wrapped(builtins.print)
sys.exit(lasso_wait.main(sys.argv[1:]))
"""

    def killed_at(self, step, first, then):
        """Two answers; a watch run with the arguments `first` is killed at `step`, and watches with `then` follow until
        nothing is left. Returns whether the first was killed, and each id in the order it was reported, with its mark."""
        state = os.path.join(tempfile.mkdtemp(), "lasso-wait.json")
        with open(state, "w", encoding="utf-8") as handle:
            json.dump({"state": "stopped", "since": "2025"}, handle)
        with FakeLasso(dispatches=[self.answer("one"), self.answer("two")]) as lasso:
            env = dict(self.env(lasso.url), LASSO_WAIT_STATE=state)
            args = ["--interval", "0.05", "--settle", "0", "--json"]
            seen, was_killed = [], False
            for turn in range(4):
                command = [sys.executable, "-c", self.KILLED, os.path.dirname(WAIT), str(step)] + first if turn == 0 else [sys.executable, WAIT] + then
                process = subprocess.Popen(command + args, stdout=subprocess.PIPE, env=env)
                try:
                    out, _ = process.communicate(timeout=20 if turn == 0 else 3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.communicate()
                    break  # It found nothing left to report.
                was_killed = was_killed or process.returncode == -signal.SIGKILL
                seen += [(d["id"], bool(d.get("repeat"))) for d in (json.loads(out)["dispatches"] if out.strip() else [])]
            return was_killed, seen

    def check_kills(self, steps, first, then):
        with ThreadPoolExecutor(6) as pool:
            runs = list(pool.map(lambda step: self.killed_at(step, first, then), range(1, steps + 2)))
        self.assertEqual([was_killed for was_killed, _ in runs], [True] * steps + [False])
        for step, (_, seen) in enumerate(runs, 1):
            with self.subTest(step=step, seen=seen):
                self.assertEqual({id for id, _ in seen}, {"one", "two"})
                for n, (id, repeat) in enumerate(seen):
                    self.assertTrue(repeat or id not in {i for i, _ in seen[:n]}, "a repeat that does not say so")

    def test_a_plan_watch_killed_at_any_step_loses_nothing(self):
        plan = ["--plan", self.PLAN]
        self.check_kills(12, plan, plan)

    def test_the_coordinator_reports_what_a_plan_watch_killed_at_any_step_had_claimed(self):
        self.check_kills(12, ["--plan", self.PLAN], [])

    def test_a_coordinators_watch_killed_at_any_step_loses_nothing(self):
        self.check_kills(8, [], [])

    def test_a_plan_watch_reports_what_a_coordinators_killed_at_any_step_had_not(self):
        self.check_kills(8, [], ["--plan", self.PLAN])

    def test_a_plan_watch_takes_no_repo(self):
        done = self.wait("http://127.0.0.1:1", "--plan", self.PLAN, "--repo", "acme/app")
        self.assertEqual(done.returncode, 2)
        self.assertIn(b"--repo", done.stderr)


if __name__ == "__main__":
    unittest.main()
