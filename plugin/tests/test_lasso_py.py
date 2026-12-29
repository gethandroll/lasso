"""Run lasso.py the way hooks and the swarm runner do, against a local fake Lasso."""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fake_lasso import BRIEF, FakeLasso, closed_port  # noqa: E402
from settings_file import NO_SETTINGS, lasso_env, settings_env  # noqa: E402

LASSO = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts", "lasso.py")
CLIENT_ID = "client-id-1234.access"
SECRET = "s3cr3t-never-print-me"
KEY = "acme/app/feature-x/session"
ENCODED = "acme%2Fapp%2Ffeature-x%2Fsession"


class LassoPyTest(unittest.TestCase):
    def run_lasso(self, url, args, stdin=b""):
        env = {**os.environ, **lasso_env(url, CLIENT_ID, SECRET)}
        started = time.monotonic()
        done = subprocess.run([sys.executable, LASSO, *args], input=stdin, capture_output=True, env=env, timeout=30)
        elapsed = time.monotonic() - started
        self.assertEqual(done.returncode, 0)
        self.assertEqual(done.stderr, b"")
        self.assertNotIn(SECRET.encode(), done.stdout)
        self.assertNotIn(SECRET.encode(), done.stderr)
        return done, elapsed

    def assert_access(self, request):
        self.assertEqual(request["headers"]["cf-access-client-id"], CLIENT_ID)
        self.assertEqual(request["headers"]["cf-access-client-secret"], SECRET)

    def assert_silent_failure(self, done, elapsed):
        self.assertEqual(done.stdout, b"")
        self.assertLess(elapsed, 6)

    # Each command's request and printed answer.

    def test_session_with_since(self):
        answer = {"unit": {"key": KEY}, "plan": None, "open": [], "settled": []}
        with FakeLasso(session=answer) as lasso:
            done, _ = self.run_lasso(lasso.url, ["session", "--repo", "acme/app x", "--branch", "feat/a&b", "--session", "s 1", "--since", "2026-01-01T00:00:00+00:00"])
        self.assertEqual(len(lasso.requests), 1)
        request = lasso.requests[0]
        self.assertEqual(request["method"], "GET")
        self.assertEqual(
            request["path"],
            "/api/session?repo=acme%2Fapp+x&branch=feat%2Fa%26b&session=s+1&since=2026-01-01T00%3A00%3A00%2B00%3A00",
        )
        self.assertEqual(request["body"], b"")
        self.assert_access(request)
        self.assertEqual(json.loads(done.stdout), answer)

    def test_read_a_plan(self):
        with FakeLasso() as lasso:
            done, _ = self.run_lasso(lasso.url, ["read", "--plan", "acme/app/feature-x"])
        request = lasso.requests[0]
        self.assertEqual((request["method"], request["path"], request["body"]), ("GET", "/api/plans/acme%2Fapp%2Ffeature-x", b""))
        self.assert_access(request)
        self.assertEqual(json.loads(done.stdout), {})

    def test_brief_prints_its_text_for_the_repos_named(self):
        with FakeLasso() as lasso:
            done, _ = self.run_lasso(lasso.url, ["brief", "--repo", "acme/app", "--repo", "site"])
        request = lasso.requests[0]
        self.assertEqual((request["method"], request["path"]), ("GET", "/api/brief?repo=acme%2Fapp&repo=site"))
        self.assert_access(request)
        self.assertEqual(done.stdout.decode(), BRIEF + "\n")

    def test_owing_reads_what_units_owe(self):
        with FakeLasso() as lasso:
            self.run_lasso(lasso.url, ["owing"])
        self.assertEqual((lasso.requests[0]["method"], lasso.requests[0]["path"]), ("GET", "/api/owing"))

    def test_brief_of_every_repo(self):
        with FakeLasso() as lasso:
            self.run_lasso(lasso.url, ["brief"])
        self.assertEqual(lasso.requests[0]["path"], "/api/brief")

    def test_session_without_since(self):
        with FakeLasso() as lasso:
            done, _ = self.run_lasso(lasso.url, ["session", "--repo", "r", "--branch", "b", "--session", "s"])
        self.assertEqual(lasso.requests[0]["path"], "/api/session?repo=r&branch=b&session=s")
        self.assertNotIn("since", lasso.requests[0]["path"])
        self.assertEqual(json.loads(done.stdout), {"unit": None, "plan": None, "open": [], "settled": []})

    def check_json_write(self, command, method, path, record):
        body = json.dumps(record).encode()
        with FakeLasso() as lasso:
            done, _ = self.run_lasso(lasso.url, [command], stdin=body)
        self.assertEqual(len(lasso.requests), 1)
        request = lasso.requests[0]
        self.assertEqual(request["method"], method)
        self.assertEqual(request["path"], path)
        self.assertEqual(request["headers"]["content-type"], "application/json")
        self.assertEqual(request["body"], body)
        self.assert_access(request)
        self.assertEqual(json.loads(done.stdout), record)

    def test_unit(self):
        self.check_json_write("unit", "PUT", "/api/units/" + ENCODED, {"key": KEY, "title": "Build it"})

    def test_plan(self):
        self.check_json_write("plan", "PUT", "/api/plans/" + ENCODED, {"key": KEY, "steps": ["a", "b"]})

    def test_ask(self):
        self.check_json_write("ask", "POST", "/api/asks", {"key": KEY + "/ask-1", "question": "Ship it?"})

    def test_close(self):
        body = {"status": "done", "reason": "Settled in the terminal."}
        with FakeLasso() as lasso:
            done, _ = self.run_lasso(lasso.url, ["close", "--key", KEY], stdin=json.dumps(body).encode())
        request = lasso.requests[0]
        self.assertEqual((request["method"], request["path"], json.loads(request["body"])), ("POST", f"/api/asks/{ENCODED}/close", body))
        self.assert_access(request)

    def test_asks_reads_by_state(self):
        with FakeLasso() as lasso:
            self.run_lasso(lasso.url, ["asks", "--status", "open,snoozed"])
        request = lasso.requests[0]
        self.assertEqual((request["method"], request["path"]), ("GET", "/api/asks?status=open%2Csnoozed"))
        self.assert_access(request)

    def test_claim_names_its_session(self):
        with FakeLasso() as lasso:
            self.run_lasso(lasso.url, ["claim", "--id", "ans-1", "--by", "session:s1", "--session", "s1"])
        request = lasso.requests[0]
        self.assertEqual((request["path"], json.loads(request["body"])), ("/api/dispatch/ans-1/claim", {"by": "session:s1", "session": "s1"}))

    def test_bind_binds_this_session_to_the_plan_with_its_branch(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["git", "init", "-q", "-b", "feat", tmp], check=True)
            subprocess.run(["git", "-C", tmp, "remote", "add", "origin", "git@github.com:acme/app.git"], check=True)
            done, _ = self.run_lasso("http://127.0.0.1:1", ["bind", "--plan", "acme/app/feat", "--cwd", tmp, "--session", "s1"])
            path = os.path.join(tmp, ".git", "lasso-plans", "s1")
            self.assertEqual(json.loads(done.stdout), {"plan": "acme/app/feat", "path": path})
            with open(path) as pin:
                self.assertEqual(pin.read(), "acme/app/feat\nfeat\n")
            refused, elapsed = self.run_lasso("http://127.0.0.1:1", ["bind", "--plan", "acme/site/feat", "--cwd", tmp, "--session", "s1"])
            self.assert_silent_failure(refused, elapsed)

    def test_bind_to_an_unwritable_gitdir_prints_nothing(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["git", "init", "-q", "-b", "feat", tmp], check=True)
            subprocess.run(["git", "-C", tmp, "remote", "add", "origin", "git@github.com:acme/app.git"], check=True)
            os.chmod(os.path.join(tmp, ".git"), 0o500)
            try:
                done, elapsed = self.run_lasso("http://127.0.0.1:1", ["bind", "--plan", "acme/app/feat", "--cwd", tmp, "--session", "s1"])
            finally:
                os.chmod(os.path.join(tmp, ".git"), 0o700)
            self.assert_silent_failure(done, elapsed)

    def test_attach(self):
        data = bytes(range(256))
        with FakeLasso() as lasso:
            done, _ = self.run_lasso(lasso.url, ["attach", "--key", KEY, "--type", "image/png"], stdin=data)
        request = lasso.requests[0]
        self.assertEqual(request["method"], "PUT")
        self.assertEqual(request["path"], "/api/files/" + ENCODED)
        self.assertEqual(request["headers"]["content-type"], "image/png")
        self.assertEqual(request["body"], data)
        self.assert_access(request)
        self.assertEqual(json.loads(done.stdout), {"name": "session", "type": "image/png", "key": KEY})

    def attach_file(self, url, name, *args, data=b"film", token=True):
        """`lasso.py attach` of a file on disk called `name`, with nothing on stdin, as (exit code, stdout, stderr)."""
        env = {**os.environ, **lasso_env(url, CLIENT_ID, SECRET)}
        if not token:
            del env["LASSO_TOKEN"]
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, name)
            if data is not None:
                with open(path, "wb") as file:
                    file.write(data)
            done = subprocess.run([sys.executable, LASSO, "attach", "--key", KEY, path, *args], stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=30)
        self.assertNotIn(SECRET.encode(), done.stdout + done.stderr)
        return done.returncode, done.stdout.decode(), done.stderr.decode()

    def test_attach_a_file_on_disk_works_out_its_type(self):
        for name, kind in (
            ("tab.mp4", "video/mp4"), ("tab.webm", "video/webm"), ("A.PNG", "image/png"), ("a.jpg", "image/jpeg"), ("a.webp", "image/webp"),
            ("a.svg", "image/svg+xml"), ("a.pdf", "application/pdf"), ("a.html", "text/html"), ("a.md", "text/markdown"),
        ):
            data = name.encode() * 1000
            with FakeLasso() as lasso:
                code, out, err = self.attach_file(lasso.url, name, data=data)
            request = lasso.requests[0]
            self.assertEqual((code, err), (0, ""), name)
            self.assertEqual((request["method"], request["path"], request["headers"]["content-type"]), ("PUT", "/api/files/" + ENCODED, kind))
            self.assertEqual(request["body"], data)
            self.assert_access(request)
            self.assertEqual(json.loads(out), {"name": "session", "type": kind, "key": KEY})

    def test_attach_a_file_takes_the_type_it_is_told(self):
        with FakeLasso() as lasso:
            code, _, _ = self.attach_file(lasso.url, "notes.txt", "--type", "text/markdown")
        self.assertEqual((code, lasso.requests[0]["headers"]["content-type"]), (0, "text/markdown"))

    def test_attach_a_file_waits_past_the_hooks_five_seconds(self):
        with FakeLasso(delay=6) as lasso:
            code, out, _ = self.attach_file(lasso.url, "tab.mp4")
        self.assertEqual((code, json.loads(out)["type"]), (0, "video/mp4"))

    def test_attach_a_file_says_why_it_was_not_kept(self):
        with FakeLasso() as lasso:
            for name, data, why in (("tab.mov", b"film", "tab.mov"), ("tab.mp4", None, "No such file")):
                code, out, err = self.attach_file(lasso.url, name, data=data)
                self.assertEqual((code, out), (1, ""))
                self.assertIn(why, err)
            code, out, err = self.attach_file(lasso.url, "tab.mp4", token=False)
            self.assertEqual((code, out), (2, ""))
            self.assertIn("`lasso.token` cannot be read: the variable it names is not set", err)
        self.assertEqual(lasso.requests, [])
        with FakeLasso(status=400) as lasso:
            code, out, err = self.attach_file(lasso.url, "tab.mp4")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("400: refused", err)
        code, out, err = self.attach_file(closed_port(), "tab.mp4")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("could not be reached", err)

    def test_attach_a_file_past_the_limit_is_not_sent(self):
        with FakeLasso() as lasso:
            code, out, err = self.attach_file(lasso.url, "tab.mp4", data=bytes(10 * 1024 * 1024 + 1))
        self.assertEqual((code, out, lasso.requests), (1, "", []))
        self.assertIn("10 MiB", err)

    def test_attach_with_a_wrong_command_line_says_so(self):
        for args in (["tab.mp4"], ["--key", KEY, "my", "film.mp4"]):
            done = subprocess.run([sys.executable, LASSO, "attach", *args], stdin=subprocess.DEVNULL, capture_output=True, timeout=30)
            self.assertEqual((done.returncode, done.stdout), (2, b""))
            self.assertIn(b"usage: lasso.py", done.stderr)

    # Failures: exit 0, nothing on stdout, inside 6 seconds.

    def test_a_refused_read_is_silent(self):
        with FakeLasso(status=403) as lasso:
            done, elapsed = self.run_lasso(lasso.url, ["read", "--plan", KEY])
        self.assertEqual(len(lasso.requests), 1)
        self.assert_silent_failure(done, elapsed)

    def test_a_refused_write_says_why_and_exits_one(self):
        why = "ask acme/app/x/gate is answered, so its key is used"
        issues = {"error": "invalid", "detail": [{"path": ["options"], "message": "a decision has 2 to 4 options"}]}
        for refusal, said in (({"error": why}, why), (issues, "invalid: options: a decision has 2 to 4 options")):
            with FakeLasso(status=400, refusal=refusal) as lasso:
                env = {**os.environ, **lasso_env(lasso.url, CLIENT_ID, SECRET)}
                body = json.dumps({"key": KEY}).encode()
                done = subprocess.run([sys.executable, LASSO, "ask"], input=body, capture_output=True, env=env, timeout=30)
            self.assertEqual((done.returncode, done.stdout), (1, b""))
            self.assertEqual(done.stderr.decode(), f"lasso.py: Lasso refused the ask: {said}\n")

    def test_a_server_error_on_a_write_is_silent(self):
        with FakeLasso(status=500) as lasso:
            done, elapsed = self.run_lasso(lasso.url, ["unit"], stdin=json.dumps({"key": KEY}).encode())
        self.assert_silent_failure(done, elapsed)

    def test_redirect_is_a_refusal(self):
        with FakeLasso(status=302) as lasso:
            done, elapsed = self.run_lasso(lasso.url, ["session", "--repo", "r", "--branch", "b", "--session", "s"])
        self.assertEqual(len(lasso.requests), 1)
        self.assert_silent_failure(done, elapsed)

    def test_dead_port(self):
        done, elapsed = self.run_lasso(closed_port(), ["plan"], stdin=json.dumps({"key": KEY}).encode())
        self.assert_silent_failure(done, elapsed)

    def test_slow_server(self):
        with FakeLasso(delay=8) as lasso:
            done, elapsed = self.run_lasso(lasso.url, ["session", "--repo", "r", "--branch", "b", "--session", "s"])
        self.assertEqual(len(lasso.requests), 1)
        self.assert_silent_failure(done, elapsed)

    def test_a_missing_setting_or_token_is_named_and_nothing_is_sent(self):
        with FakeLasso() as lasso:
            token = {"env": "LASSO_TOKEN"}
            for env, said in (
                (NO_SETTINGS, "`lasso.url`, the address of your Lasso, is not set in"),
                (settings_env({"name": "Sam"}), "`lasso.url`, the address of your Lasso, is not set in"),
                (settings_env({"lasso": {"url": lasso.url}}), "`lasso.token`, where the token of your Lasso is read from, is not set in"),
                (settings_env({"lasso": {"url": lasso.url, "token": token}}), "`lasso.token` cannot be read: the variable it names is not set"),
                (settings_env({"lasso": {"url": lasso.url, "token": token}}, LASSO_TOKEN=SECRET), "`lasso.token` is not of the form"),
            ):
                for args, stdin in ((["session", "--repo", "r", "--branch", "b", "--session", "s"], b""), (["unit"], json.dumps({"key": KEY}).encode())):
                    done = subprocess.run([sys.executable, LASSO, *args], input=stdin, capture_output=True, env={**os.environ, **env}, timeout=30)
                    self.assertEqual((done.returncode, done.stdout), (2, b""))
                    self.assertIn(said, done.stderr.decode())
                    self.assertNotIn(SECRET.encode(), done.stderr)
        self.assertEqual(lasso.requests, [])

    def test_a_body_that_will_not_do_sends_nothing_and_fails_loudly(self):
        with FakeLasso() as lasso:
            env = {**os.environ, **lasso_env(lasso.url, CLIENT_ID, SECRET)}
            for args, stdin, needs in (
                (["close", "--key", KEY], b"", '"status": "done|dropped"'),
                (["close", "--key", KEY], b"done", '"status": "done|dropped"'),
                (["landing", "--plan", KEY], b"", '"where"'),
                (["unit"], b"not json", '"key"'),
                (["plan"], b'{"title": "no key"}', '"key"'),
                (["unit"], b'["key"]', '"key"'),
                (["ask"], b"{broken", "the ask"),
                (["ask"], b'[{"key": "a"}]', "the ask"),
                (["plan"], b"", '"key"'),
                (["attach", "--key", KEY], b"bytes", "--type"),
            ):
                done = subprocess.run([sys.executable, LASSO, *args], input=stdin, capture_output=True, env=env, timeout=30)
                self.assertEqual(done.returncode, 2, args)
                self.assertEqual(done.stdout, b"")
                self.assertIn(f"lasso.py: {args[0]} needs".encode(), done.stderr)
                self.assertIn(needs.encode(), done.stderr)
                self.assertNotIn(SECRET.encode(), done.stderr)
        self.assertEqual(lasso.requests, [])


if __name__ == "__main__":
    unittest.main()
