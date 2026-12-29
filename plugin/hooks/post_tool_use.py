#!/usr/bin/env python3
"""PostToolUse: keeps the unit's live activity current and records where this session's work landed: a PR it
created, a PR it merged (into the PR's real base branch), or a push to `preview` or the default branch.

A landing is sent at once. Activity alone is sent at most once a minute per session, so a busy session does not
call Lasso after every tool. Activity names the program a command ran, never the command: a command line can hold
a secret. Prints nothing, ever, and never blocks a tool.
"""
import hashlib
import json
import os
import re
import shlex
import subprocess
import tempfile
import time

import hooklib

PR_URL = re.compile(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/\d+")
PREVIEW_DOMAINS = ("pages.dev", "workers.dev")  # And the owner's `preview_domains`.
ACTIVITY_EVERY_SECONDS = 60


def response_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return "\n".join(str(value.get(k) or "") for k in ("stdout", "stderr", "output", "text"))
    return json.dumps(value) if value else ""


def program(command):
    """The name of the program a shell command runs first, past any `NAME=value` settings, or None."""
    try:
        words = shlex.split(command or "")
    except ValueError:
        words = (command or "").split()
    for word in words:
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", word):
            return os.path.basename(word)[:60] or None
    return None


def activity_for(tool, tool_input):
    if tool in ("Edit", "Write", "MultiEdit"):
        path = str(tool_input.get("file_path") or tool_input.get("path") or "")
        return f"Editing {os.path.basename(path) if path else 'files'}"[:200]
    if tool == "Bash":
        name = program(str(tool_input.get("command") or ""))
        return f"Ran {name}" if name else None
    return None


def own_pr(text, repo):
    """The first PR link in `text` that is in `repo`, or None."""
    for found in PR_URL.finditer(text or ""):
        if found.group(1).lower() == repo.lower():
            return found.group(0)
    return None


def merged_pr(command, cwd):
    """(base branch, URL) of the PR a `gh pr merge` names, once GitHub says it merged; None while it has not
    (`--auto` only queues the merge) or when gh cannot tell."""
    words = command.split()
    at = words.index("merge") + 1 if "merge" in words else len(words)
    target = next((word for word in words[at:] if not word.startswith("-")), None)
    try:
        done = subprocess.run(
            ["gh", "pr", "view", *([target] if target else []), "--json", "state,baseRefName,url"],
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=max(0.5, min(3.0, hooklib.remaining() - 2)),
        )
        found = json.loads(done.stdout) if done.returncode == 0 else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    if not isinstance(found, dict) or found.get("state") != "MERGED":
        return None
    return found.get("baseRefName"), found.get("url")


def detect_landing(command, output, cwd, repo):
    """`(landing, PR link)` for a Bash command that created or merged one of `repo`'s PRs or pushed to `preview` or
    the default branch; `(None, None)` for anything else. Only `gh pr create` and `gh pr merge` name a PR of the unit."""
    cmd = " ".join(str(command or "").split())
    main_names = {"main", "master", hooklib.default_branch(cwd)} - {None}

    if re.search(r"\bgh\s+pr\s+create\b", cmd):
        pr = own_pr(output, repo)
        return ({"where": "pr", "pr": pr}, pr) if pr else (None, None)

    if re.search(r"\bgh\s+pr\s+merge\b", cmd) and not re.search(r"\s-R\b|--repo\b", cmd):
        found = merged_pr(cmd, cwd)
        if not found or not own_pr(found[1], repo):
            return None, None
        base, pr = found
        where = "preview" if base == "preview" else "main" if base in main_names else None
        return ({"where": where, "pr": pr}, pr) if where else (None, pr)

    if re.search(r"\bgit\s+push\b", cmd):
        if re.search(r"(?:\s|:)preview(?:\s|$)", cmd):
            domains = "|".join(re.escape(d) for d in (*PREVIEW_DOMAINS, *(hooklib.lasso_settings.get("preview_domains") or ())))
            preview = re.search(rf"https://[^\s\"']+\.(?:{domains})[^\s\"']*", output)
            return {"where": "preview", **({"url": preview.group(0).rstrip(".,);")} if preview else {})}, None
        if any(re.search(rf"(?:\s|:){re.escape(name)}(?:\s|$)", cmd) for name in main_names):
            return {"where": "main"}, None

    return None, None


def activity_due(session):
    """Whether this session's activity may be sent now: true at most once a minute. Marks the time when it is."""
    folder = os.environ.get("CLAUDE_PLUGIN_DATA") or os.path.join(tempfile.gettempdir(), "lasso-plugin")
    stamp = os.path.join(folder, "activity-" + hashlib.sha1(str(session).encode()).hexdigest()[:16])
    try:
        if time.time() - os.path.getmtime(stamp) < ACTIVITY_EVERY_SECONDS:
            return False
    except OSError:
        pass
    try:
        os.makedirs(folder, exist_ok=True)
        with open(stamp, "w"):
            pass
    except OSError:
        return False
    return True


def main():
    event = hooklib.read_event()
    tool = event.get("tool_name")
    if tool not in ("Bash", "Edit", "Write", "MultiEdit") or not event.get("session_id"):
        return
    tool_input = event.get("tool_input") if isinstance(event.get("tool_input"), dict) else {}
    cwd = event.get("cwd")
    where = hooklib.repo_and_branch(cwd)
    if not where:
        return
    landing, pr_url = (None, None)
    if tool == "Bash":
        landing, pr_url = detect_landing(str(tool_input.get("command") or ""), response_text(event.get("tool_response")), cwd, where[0])
    activity = activity_for(tool, tool_input)
    if not landing and not pr_url and not (activity and activity_due(event["session_id"])):
        return

    view = hooklib.unit_for(event)
    if not view:
        return
    unit = {key: value for key, value in view["unit"].items() if key != "last_at"}
    pulls = list(unit.get("pulls") or [])
    if pr_url and pr_url not in pulls:
        pulls.append(pr_url)
    hooklib.lasso("unit", body=dict(unit, state="working", pulls=pulls, **({"activity": activity} if activity else {})))
    # A session that works in another repo's checkout keeps its own unit: what lands there is not its plan's landing.
    if landing and (view.get("plan") or {}).get("repo") == where[0]:
        hooklib.lasso("landing", "--plan", unit["plan"], body=landing)


if __name__ == "__main__":
    try:
        main()
    except BaseException:  # A hook must never fail a session.
        pass
