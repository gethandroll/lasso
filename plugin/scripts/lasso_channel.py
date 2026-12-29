#!/usr/bin/env python3
"""Lasso Claude Code Channel MCP server (stdio JSON-RPC 2.0, stdlib only).

Bridges a running Claude Code session to Lasso's durable dispatch queue:
- Declares experimental `claude/channel` and `claude/channel/permission` capabilities.
- Polls Lasso for this session's pending dispatches (answers, custom replies, stage kickoffs, nudges).
  - Each one is claimed for this session (POST /api/dispatch/<id>/claim) and then pushed into Claude via
    `notifications/claude/channel`, so Lasso's UI flips to "Picked up" only for what is delivered.
  - Permission decisions emit `notifications/claude/channel/permission` (`allow` / `deny`) and mark the dispatch done.
- Listens for `notifications/claude/channel/permission_request` from Claude Code and files a 1-tap Allow/Deny
  decision ask on this session's unit in Lasso (which pushes to the owner's phone). Claude Code never says when the
  prompt was answered in the terminal instead; the Stop hook closes such asks when the turn ends.
- Exposes the `lasso_bind` and `lasso_complete_dispatch` tools.

Without a Lasso in the owner's settings (lasso_settings.py) it serves no tool and polls nothing.

Claude Code starts this server in every session, but drops channel notifications unless the session was started
with the server named in `--channels` or `--dangerously-load-development-channels`, and its `initialize` request
is the same either way. So the server polls only when its parent process, Claude Code, was started with this
plugin named in one of those flags; in any other session the SessionStart and UserPromptSubmit hooks deliver
dispatches. Launch Claude Code with:
    claude --dangerously-load-development-channels plugin:lasso@lasso
Or run a persistent foreman session with LASSO_FOREMAN=1 to claim global stage kickoffs.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.parse
import threading
import time

BIN_DIR = os.path.dirname(os.path.abspath(__file__))
HOOKS_DIR = os.path.join(os.path.dirname(BIN_DIR), "hooks")
if BIN_DIR not in sys.path:
    sys.path.insert(0, BIN_DIR)
if HOOKS_DIR not in sys.path:
    sys.path.insert(0, HOOKS_DIR)

import hooklib
import lasso as lasso_cli
import lasso_settings

with open(os.path.join(os.path.dirname(BIN_DIR), ".claude-plugin", "plugin.json"), encoding="utf-8") as manifest:
    VERSION = json.load(manifest)["version"]
POLL_SECONDS = float(os.environ.get("LASSO_CHANNEL_POLL", "2.0"))
FOREMAN = os.environ.get("LASSO_FOREMAN", "").lower() in ("1", "true", "yes")
PROTOCOL_VERSION = "2025-03-26"
CHANNEL_FLAG = re.compile(r"--(?:dangerously-load-development-channels|channels)(?:=|\s)(.*)")


def parent_command():
    """The command line Claude Code, this server's parent process, was started with, or ""."""
    try:
        done = subprocess.run(["ps", "-o", "args=", "-p", str(os.getppid())], capture_output=True, text=True, timeout=2)
    except (OSError, subprocess.SubprocessError):
        return ""
    return done.stdout.strip() if done.returncode == 0 else ""


def channels_enabled(command):
    """Whether a Claude Code command line names this plugin's server as a channel, so it will hear notifications."""
    found = CHANNEL_FLAG.search(command or "")
    return bool(found and re.search(r"(?:plugin|server):lasso(?:@[\w.-]+)?(?=[\s,]|$)", found.group(1)))


INSTRUCTIONS = (
    "Incoming Lasso events arrive inside <channel source=\"lasso\" ...> tags: the owner's answers to asks, "
    "custom replies, nudges, and stage kickoffs. Act on them immediately without asking the owner to repeat "
    "themselves, keep the plan doc and Lasso unit updated, and call lasso_complete_dispatch when finished."
)

TOOLS = [
    {
        "name": "lasso_bind",
        "description": "Bind this session to a canonical Lasso plan of a checkout's repo, so its restarts attach to the same plan. The binding is this session's own: other sessions in the same folder keep theirs. A plan of another repo is refused. A session that works in a git worktree it made after it started passes that worktree as `folder`.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "plan": {"type": "string", "description": "Canonical Lasso plan key (<owner>/<repo>/<slug>)."},
                "folder": {"type": "string", "description": "Absolute path of the checkout this session works in, on a branch, when it is not the folder the session started in (such as a worktree it made). Defaults to that folder."},
            },
            "required": ["plan"],
        },
    },
    {
        "name": "lasso_complete_dispatch",
        "description": "Mark a Lasso dispatch id done once the action requested in <channel source=\"lasso\"> is complete.",
        "inputSchema": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "The dispatch id attribute from the <channel> tag."}},
            "required": ["id"],
        },
    },
]


def bind_refusal(plan, folder, session):
    """Why `lasso_bind` could not bind `session` to `plan` in `folder`, in words the session can act on."""
    if not session:
        return "this session has no id (CLAUDE_CODE_SESSION_ID); bind from the shell with `lasso.py bind --plan <key> --session <id>`"
    if not hooklib.git_dir(folder):
        return f"{folder} is not a git checkout; pass `folder`, the worktree this session works in"
    where = hooklib.repo_and_branch(folder)
    if not where:
        return f"{folder} is not on a branch (a detached HEAD, or no `origin`); pass `folder`, the worktree this session works in"
    if not plan.strip().startswith(where[0] + "/"):
        return f"{plan} is not a plan of {where[0]}, the repo of {folder}"
    return f"the binding could not be written in {hooklib.git_dir(folder)}"


class ChannelServer:
    def __init__(self, out=None, cwd=None, poll_seconds=POLL_SECONDS, foreman=FOREMAN, session=None, listening=None):
        self.out = out or sys.stdout
        self.cwd = cwd or os.getcwd()
        self.poll_seconds = poll_seconds
        self.foreman = foreman
        self.session = session if session is not None else os.environ.get("CLAUDE_CODE_SESSION_ID")
        self.listening = channels_enabled(parent_command()) if listening is None else listening
        try:
            self.has_lasso = lasso_settings.has_lasso()
        except lasso_settings.SettingsError:
            self.has_lasso = False
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.seen = set()
        self.actor = f"channel:{os.path.basename(self.cwd) or 'session'}"

    def emit(self, message):
        data = json.dumps(message, separators=(",", ":")) + "\n"
        with self.lock:
            self.out.write(data)
            self.out.flush()

    def _remote(self, method, path, body=None):
        try:
            token = lasso_cli.credential()
        except lasso_settings.SettingsError:
            return None
        raw = json.dumps(body).encode() if body is not None else None
        text = lasso_cli.send(method, path, raw, "application/json" if raw is not None else None, token)
        if not text:
            return None
        try:
            return json.loads(text)
        except ValueError:
            return None

    def session_view(self):
        """Lasso's view of this session (its unit and the dispatches that are its to take), or None."""
        where = hooklib.repo_and_branch(self.cwd)
        if not where or not self.session:
            return None
        query = {"repo": where[0], "branch": where[1], "session": self.session}
        pinned = hooklib.bound_plan(self.cwd, self.session)
        if pinned:
            query["plan"] = pinned
        view = self._remote("GET", "/api/session?" + urllib.parse.urlencode(query))
        return view if isinstance(view, dict) else None

    def pending(self):
        """The dispatches to deliver: this session's own, or every pending one for a foreman."""
        if self.foreman:
            res = self._remote("GET", "/api/dispatch?status=pending")
            jobs = res.get("dispatches") if isinstance(res, dict) else None
        else:
            view = self.session_view()
            jobs = view.get("dispatches") if view and view.get("unit") else None
        return [job for job in jobs or [] if isinstance(job, dict) and job.get("id") and job["id"] not in self.seen]

    def poll_once(self):
        delivered = 0
        for job in self.pending():
            job_id = job["id"]
            claim = {"by": self.actor, **({"session": self.session} if self.session and not self.foreman else {})}
            if self._remote("POST", f"/api/dispatch/{lasso_cli.segment(job_id)}/claim", claim) is None:
                continue
            self.seen.add(job_id)
            delivered += 1
            if job.get("kind") == "permission" and job.get("permission_id"):
                self.emit(
                    {
                        "jsonrpc": "2.0",
                        "method": "notifications/claude/channel/permission",
                        "params": {"request_id": job["permission_id"], "behavior": job.get("behavior") or "deny"},
                    }
                )
                self._remote("POST", f"/api/dispatch/{lasso_cli.segment(job_id)}/done", {})
            else:
                self.emit(
                    {
                        "jsonrpc": "2.0",
                        "method": "notifications/claude/channel",
                        "params": {
                            "content": job.get("prompt") or job.get("summary") or "Carry on.",
                            "meta": {
                                "source": "lasso",
                                "dispatch_id": job_id,
                                "kind": job.get("kind") or "answer",
                                "plan": job.get("plan") or "",
                                **({"ask": job["ask"]} if job.get("ask") else {}),
                                **({"target_stage": job["target_stage"]} if job.get("target_stage") else {}),
                            },
                        },
                    }
                )
        return delivered

    def handle_permission_request(self, params):
        """Files a 1-tap Allow/Deny decision ask in Lasso when Claude Code relays a tool permission prompt."""
        if not isinstance(params, dict):
            return
        req_id = str(params.get("request_id") or "").strip()
        tool = str(params.get("tool_name") or params.get("tool") or "tool").strip()
        desc = str(params.get("description") or params.get("command") or json.dumps(params.get("input") or {}))[:300].strip()
        if not req_id:
            return
        view = self.session_view()
        unit = view.get("unit") if view else None
        if not isinstance(unit, dict) or not unit.get("key") or not unit.get("plan"):
            return
        plan = unit["plan"]
        short = hashlib.sha1(req_id.encode()).hexdigest()[:8]
        question = f"Allow {tool}: {desc[:220]}?"
        summary = (
            f"A live Claude Code session requests permission to run {tool}. Details: {desc}. "
            "Allow executes this step immediately; Deny cancels the tool call and lets Claude try another path."
        )[:2000]
        self._remote(
            "POST",
            "/api/asks",
            {
                "key": f"{plan}/perm-{short}",
                "stated_name": "Claude Code",
                "on": {"plan": plan, "unit": unit["key"]},
                "type": "decision",
                "kind": "question",
                "permission_id": req_id,
                "question": question[:300],
                "summary": summary,
                "why": f"The active session is paused waiting for tool approval ({tool}).",
                "risk": "med",
                "undo": "hard",
                "options": [
                    {"label": "Allow", "detail": f"Run {tool} now", "behavior": "allow"},
                    {"label": "Deny", "detail": "Block this tool call", "behavior": "deny"},
                ],
                "recommended": 0,
                "where": "phone",
                "minutes": 1,
            },
        )

    def handle_message(self, msg):
        if not isinstance(msg, dict):
            return
        method = msg.get("method")
        req_id = msg.get("id")
        params = msg.get("params") or {}
        if method == "initialize":
            self.emit(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": params.get("protocolVersion") or PROTOCOL_VERSION,
                        "capabilities": {
                            "experimental": {"claude/channel": {}, "claude/channel/permission": {}},
                            "tools": {},
                        },
                        "serverInfo": {"name": "lasso", "version": VERSION},
                        **({"instructions": INSTRUCTIONS} if self.has_lasso else {}),
                    },
                }
            )
            return
        if method == "ping" and req_id is not None:
            self.emit({"jsonrpc": "2.0", "id": req_id, "result": {}})
            return
        if method == "tools/list" and req_id is not None:
            self.emit({"jsonrpc": "2.0", "id": req_id, "result": {"tools": TOOLS if self.has_lasso else []}})
            return
        if method == "tools/call" and req_id is not None:
            name = params.get("name")
            args = params.get("arguments") or {}
            if name == "lasso_bind" and args.get("plan"):
                folder = os.path.abspath(os.path.expanduser(str(args.get("folder") or self.cwd)))
                bound = lasso_cli.bind_worktree(str(args["plan"]), folder, self.session)
                text = bound or json.dumps({"error": "not bound: " + bind_refusal(str(args["plan"]), folder, self.session)})
                self.emit({"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": text}], "isError": bound is None}})
                return
            if name == "lasso_complete_dispatch" and args.get("id"):
                done = self._remote("POST", f"/api/dispatch/{lasso_cli.segment(str(args['id']))}/done", {})
                text = json.dumps(done) if done is not None else json.dumps({"error": "could not complete dispatch"})
                self.emit({"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": text}], "isError": done is None}})
                return
            self.emit({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32602, "message": f"unknown tool {name}"}})
            return
        if method == "notifications/claude/channel/permission_request":
            self.handle_permission_request(params)
            return
        if req_id is not None:
            self.emit({"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"method not found: {method}"}})

    def _poll_loop(self):
        while not self.stop_event.is_set():
            try:
                self.poll_once()
            except Exception:
                pass
            self.stop_event.wait(self.poll_seconds)

    def serve(self, inp=None):
        stream = inp or sys.stdin
        if self.listening and self.has_lasso:
            threading.Thread(target=self._poll_loop, daemon=True).start()
        try:
            for line in stream:
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                try:
                    self.handle_message(msg)
                except Exception:  # One bad message must not end the server: it would end the session's tools.
                    if isinstance(msg, dict) and msg.get("id") is not None:
                        self.emit({"jsonrpc": "2.0", "id": msg["id"], "error": {"code": -32603, "message": "internal error"}})
        finally:
            self.stop_event.set()


if __name__ == "__main__":
    ChannelServer().serve()
