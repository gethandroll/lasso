"""Tests for the Lasso Claude Code Channel MCP server (`scripts/lasso_channel.py`)."""
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading

PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(PLUGIN_ROOT, "scripts"))
sys.path.insert(0, os.path.join(PLUGIN_ROOT, "hooks"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import hooklib  # noqa: E402
import lasso_channel  # noqa: E402
from hook_harness import checkout  # noqa: E402
from settings_file import NO_SETTINGS, lasso_env  # noqa: E402


UNIT = {"key": "acme/app/feat-ux/session", "plan": "acme/app/feat-ux", "title": "UX", "session": "sess-1"}


class FakeDispatchServer:
    """Lasso for the channel: GET /api/session answers this session's unit and `dispatches`; `refused` paths answer 400."""

    def __init__(self, dispatches=None, unit=UNIT, refused=()):
        self.dispatches = list(dispatches or [])
        self.unit, self.refused = unit, set(refused)
        self.requests = []
        parent = self

        class Handler(BaseHTTPRequestHandler):
            def handle_req(self):
                n = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(n) if n else b""
                parent.requests.append({"method": self.command, "path": self.path, "body": json.loads(body) if body else None})
                status = 400 if self.path in parent.refused else 200
                if self.command == "GET" and self.path.startswith("/api/session"):
                    out = json.dumps({"unit": parent.unit, "plan": None, "open": [], "settled": [], "dispatches": parent.dispatches}).encode()
                elif self.command == "GET" and self.path.startswith("/api/dispatch"):
                    out = json.dumps({"dispatches": parent.dispatches}).encode()
                else:
                    out = json.dumps({"ok": True}).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            do_GET = do_POST = do_PUT = handle_req

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def __enter__(self):
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()


class ChannelTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = checkout(os.path.join(self.tmp.name, "repo"), "feat-ux")
        self.saved_env = dict(os.environ)
        os.environ.update(NO_SETTINGS)
        self.addCleanup(self._restore)

    def _restore(self):
        os.environ.clear()
        os.environ.update(self.saved_env)

    def test_initialize_declares_channel_and_permission_capabilities(self):
        out = io.StringIO()
        srv = lasso_channel.ChannelServer(out=out, cwd=self.repo, listening=False)
        srv.handle_message({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
        resp = json.loads(out.getvalue().strip())
        self.assertEqual(resp["id"], 1)
        exp = resp["result"]["capabilities"]["experimental"]
        self.assertIn("claude/channel", exp)
        self.assertIn("claude/channel/permission", exp)

    def test_without_a_lasso_it_offers_no_tool_and_polls_nothing(self):
        for env, tools in ((NO_SETTINGS, []), (lasso_env("https://lasso.example"), ["lasso_bind", "lasso_complete_dispatch"])):
            os.environ.update(env)
            out = io.StringIO()
            srv = lasso_channel.ChannelServer(out=out, cwd=self.repo, session="s", poll_seconds=60, listening=not tools)
            polled = []
            srv.poll_once = lambda: polled.append(True)
            srv.serve(io.StringIO('{"jsonrpc": "2.0", "id": 1, "method": "initialize"}\n{"jsonrpc": "2.0", "id": 2, "method": "tools/list"}\n'))
            first, second = [json.loads(line)["result"] for line in out.getvalue().splitlines()]
            self.assertEqual([t["name"] for t in second["tools"]], tools)
            self.assertEqual("instructions" in first, bool(tools))
            self.assertEqual(polled, [])

    def test_poll_once_claims_and_emits_channel_and_permission_notifications(self):
        jobs = [
            {
                "id": "ans-1",
                "kind": "answer",
                "plan": "acme/app/feat-ux",
                "repo": "acme/app",
                "ask": "acme/app/feat-ux/q1",
                "prompt": "the owner chose Option A.",
                "summary": "Chose Option A",
            },
            {
                "id": "perm-1",
                "kind": "permission",
                "plan": "acme/app/feat-ux",
                "repo": "acme/app",
                "permission_id": "req-99",
                "behavior": "allow",
                "prompt": "Allow Bash",
                "summary": "Allow",
            },
        ]
        with FakeDispatchServer(jobs) as fake:
            os.environ.update(lasso_env(fake.url, "cid", "sec"))
            out = io.StringIO()
            srv = lasso_channel.ChannelServer(out=out, cwd=self.repo, session="sess-1", listening=True)
            delivered = srv.poll_once()
            self.assertEqual(delivered, 2)
            lines = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]
            self.assertEqual(lines[0]["method"], "notifications/claude/channel")
            self.assertEqual(lines[0]["params"]["meta"]["dispatch_id"], "ans-1")
            self.assertEqual(lines[1]["method"], "notifications/claude/channel/permission")
            self.assertEqual(lines[1]["params"], {"request_id": "req-99", "behavior": "allow"})
            paths = [r["path"] for r in fake.requests]
            self.assertTrue(paths[0].startswith("/api/session?repo=acme%2Fapp&branch=feat-ux&session=sess-1"))
            claims = [r["body"] for r in fake.requests if r["path"] == "/api/dispatch/ans-1/claim"]
            self.assertEqual(claims, [{"by": "channel:repo", "session": "sess-1"}])
            self.assertIn("/api/dispatch/perm-1/claim", paths)
            self.assertIn("/api/dispatch/perm-1/done", paths)

    def test_permission_request_files_one_tap_decision_ask_in_lasso(self):
        with FakeDispatchServer() as fake:
            os.environ.update(lasso_env(fake.url, "cid", "sec"))
            out = io.StringIO()
            srv = lasso_channel.ChannelServer(out=out, cwd=self.repo, session="sess-1", listening=True)
            srv.handle_message(
                {
                    "jsonrpc": "2.0",
                    "method": "notifications/claude/channel/permission_request",
                    "params": {"request_id": "req-7", "tool_name": "Bash", "description": "pnpm release"},
                }
            )
            ask_posts = [r for r in fake.requests if r["method"] == "POST" and r["path"] == "/api/asks"]
            self.assertEqual(len(ask_posts), 1)
            body = ask_posts[0]["body"]
            self.assertEqual(body["on"], {"plan": "acme/app/feat-ux", "unit": "acme/app/feat-ux/session"})
            self.assertEqual(body["permission_id"], "req-7")
            self.assertEqual(body["stated_name"], "Claude Code")
            self.assertEqual([(o["label"], o["behavior"]) for o in body["options"]], [("Allow", "allow"), ("Deny", "deny")])

    def test_it_listens_only_when_claude_code_names_it_as_a_channel(self):
        enabled = lasso_channel.channels_enabled
        self.assertTrue(enabled("claude --dangerously-load-development-channels plugin:lasso@lasso"))
        self.assertTrue(enabled("/usr/bin/claude --model x --channels=plugin:other@m,plugin:lasso@lasso --verbose"))
        self.assertTrue(enabled("claude --channels server:lasso"))
        self.assertFalse(enabled("claude --output-format stream-json --verbose"))
        self.assertFalse(enabled("claude --channels plugin:lasso-other@m"))
        self.assertFalse(enabled("claude --resume plugin:lasso@lasso"))
        self.assertFalse(enabled(""))

    def test_a_session_not_started_as_a_channel_claims_nothing(self):
        jobs = [{"id": "ans-1", "kind": "answer", "plan": "acme/app/feat-ux", "prompt": "the owner chose A."}]
        with FakeDispatchServer(jobs) as fake:
            os.environ.update(lasso_env(fake.url, "cid", "sec"))
            out = io.StringIO()
            srv = lasso_channel.ChannelServer(out=out, cwd=self.repo, session="sess-1", poll_seconds=0.05, listening=False)
            srv.serve(io.StringIO(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}) + "\n"))
            time.sleep(0.3)
            self.assertEqual(fake.requests, [])
            self.assertEqual([json.loads(line)["id"] for line in out.getvalue().splitlines()], [1])

    def test_a_dispatch_another_session_or_hook_claimed_first_is_not_delivered(self):
        jobs = [{"id": "ans-1", "kind": "answer", "plan": "acme/app/feat-ux", "prompt": "the owner chose A."}]
        with FakeDispatchServer(jobs, refused={"/api/dispatch/ans-1/claim"}) as fake:
            os.environ.update(lasso_env(fake.url, "cid", "sec"))
            out = io.StringIO()
            srv = lasso_channel.ChannelServer(out=out, cwd=self.repo, session="sess-1", listening=True)
            self.assertEqual(srv.poll_once(), 0)
            self.assertEqual(out.getvalue(), "")

    def test_lasso_bind_answers_an_error_and_the_server_lives_on_when_the_gitdir_cannot_be_written(self):
        os.chmod(os.path.join(self.repo, ".git"), 0o500)
        self.addCleanup(os.chmod, os.path.join(self.repo, ".git"), 0o700)
        out = io.StringIO()
        srv = lasso_channel.ChannelServer(out=out, cwd=self.repo, session="sess-1", listening=False)
        lines = [
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "lasso_bind", "arguments": {"plan": "acme/app/x"}}},
            {"jsonrpc": "2.0", "id": 2, "method": "ping"},
        ]
        srv.serve(io.StringIO("".join(json.dumps(line) + "\n" for line in lines)))
        answers = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual([answer["id"] for answer in answers], [1, 2])
        self.assertTrue(answers[0]["result"]["isError"])

    def test_lasso_bind_binds_only_this_session_and_refuses_another_repos_plan(self):
        def bind(session, plan):
            out = io.StringIO()
            srv = lasso_channel.ChannelServer(out=out, cwd=self.repo, session=session, listening=False)
            srv.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "lasso_bind", "arguments": {"plan": plan}}})
            return json.loads(out.getvalue())["result"]

        self.assertFalse(bind("sess-1", "acme/app/ios-testflight").get("isError"))
        self.assertFalse(bind("sess-2", "acme/app/chatgpt-directory").get("isError"))
        self.assertTrue(bind("sess-1", "acme/site/runner-creds")["isError"])
        self.assertEqual(hooklib.bound_plan(self.repo, "sess-1"), "acme/app/ios-testflight")
        self.assertEqual(hooklib.bound_plan(self.repo, "sess-2"), "acme/app/chatgpt-directory")

    def test_lasso_bind_binds_the_worktree_a_session_made_after_it_started(self):
        started = os.path.join(self.tmp.name, "home")
        os.makedirs(started)
        worktree = os.path.join(self.tmp.name, "worktree")
        subprocess.run(["git", "-C", self.repo, "worktree", "add", "-q", "-b", "build/x", worktree], check=True, capture_output=True)

        def bind(arguments):
            out = io.StringIO()
            srv = lasso_channel.ChannelServer(out=out, cwd=started, session="sess-1", listening=False)
            srv.handle_message({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "lasso_bind", "arguments": arguments}})
            return json.loads(out.getvalue())["result"]

        refused = bind({"plan": "acme/app/x"})
        self.assertTrue(refused["isError"])
        self.assertIn("pass `folder`", refused["content"][0]["text"])
        self.assertFalse(bind({"plan": "acme/app/x", "folder": worktree}).get("isError"))
        self.assertEqual(hooklib.bound_plan(worktree, "sess-1"), "acme/app/x")
        self.assertIn("not a plan of acme/app", bind({"plan": "acme/site/y", "folder": worktree})["content"][0]["text"])

    def test_the_server_answers_with_the_plugins_version(self):
        out = io.StringIO()
        lasso_channel.ChannelServer(out=out, cwd=self.repo, listening=False).handle_message({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
        with open(os.path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json")) as manifest:
            self.assertEqual(json.loads(out.getvalue())["result"]["serverInfo"]["version"], json.load(manifest)["version"])


if __name__ == "__main__":
    unittest.main()
