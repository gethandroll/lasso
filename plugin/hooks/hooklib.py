"""What every Lasso hook shares: reading the event, finding the session's repo/branch/bound plan,
deriving human session titles and clean status lines, and calling lasso.py.

A hook never fails a session and never slows one by more than the budget below. Every function here answers
None, or does nothing, when something is missing or late.

The matching rule:
1. Session id match on an existing unit
2. This session's own binding in `<git-dir>/lasso-plans/<session id>`, on the branch it was made on and to a plan of this
   checkout's repo (set via `lasso_bind`, `lasso.py bind` or `ensure_unit`). Bindings are per session: two sessions
   in one checkout, or in one folder, each keep their own.
3. Branch key `<owner>/<repo>/<branch>` (with non-key characters written as `-`)

A session with none of these, on a branch named for one of the repo's active plans, joins that plan (`named_plan`);
only a branch named for none gets a session-made plan of its own.
"""
import json
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
import lasso_settings

# Not from the environment, which a repository can set: it would name a program of its own.
LASSO_PY = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts", "lasso.py")

# One budget for everything a hook asks of Lasso, counted from the hook's start: 5 seconds in all, not 5 a call.
BUDGET_SECONDS = 5
_deadline = time.monotonic() + BUDGET_SECONDS

FILLER_PREFIX = re.compile(r"^(sure|okay|ok|got it|let me|i['’]ll|great|thanks|alright)\b", re.I)


def remaining():
    """Seconds of the budget left."""
    return max(0.0, _deadline - time.monotonic())


def read_event():
    """The hook's JSON from stdin, or an empty event when it is not JSON."""
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return {}
    return event if isinstance(event, dict) else {}


def _git(cwd, *args):
    try:
        done = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, timeout=2)
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip() if done.returncode == 0 and done.stdout.strip() else None


def git_dir(cwd):
    """Absolute path to the git directory of `cwd` (worktree-aware), or None outside git."""
    if not cwd or not os.path.isdir(cwd):
        return None
    found = _git(cwd, "rev-parse", "--git-dir")
    if not found:
        return None
    return found if os.path.isabs(found) else os.path.join(cwd, found)


def current_branch(cwd):
    """The branch checked out in `cwd`, or None when detached or outside git."""
    if not cwd or not os.path.isdir(cwd):
        return None
    return _git(cwd, "symbolic-ref", "--short", "HEAD")


def _pin(cwd, session):
    """(path of `session`'s binding in this checkout, the checkout's repo), or None outside a repo or with no session."""
    gdir = git_dir(cwd)
    where = repo_and_branch(cwd)
    name = re.sub(r"[^\w.-]", "_", str(session or ""))
    if not gdir or not where or not name.strip("._"):
        return None
    return os.path.join(gdir, "lasso-plans", name), where[0]


def bound_plan(cwd, session):
    """The Lasso plan key `session` bound itself to in this checkout, on the branch now checked out, or None.

    The binding holds the plan key and the branch it was made on; on any other branch it says nothing, so a checkout
    that moves on to new work is not held to an old plan. A key outside this checkout's repo is never answered.
    """
    pin = _pin(cwd, session)
    if not pin:
        return None
    try:
        with open(pin[0], encoding="utf-8") as fh:
            lines = fh.read().split("\n")
    except OSError:
        return None
    key, branch = ((lines + ["", ""])[0].strip(), (lines + ["", ""])[1].strip())
    return key if key.startswith(pin[1] + "/") and branch and branch == current_branch(cwd) else None


def bind_plan(cwd, key, session):
    """Binds `session` to `key` on the branch now checked out, so its restarts keep the same plan.

    Answers the binding's path, or None when there is no checkout, branch or session, when `key` is a plan of
    another repo than this checkout's, or when the git directory cannot be written.
    """
    pin = _pin(cwd, session)
    branch = current_branch(cwd)
    key = (key or "").strip()
    if not pin or not branch or not key.startswith(pin[1] + "/"):
        return None
    try:
        os.makedirs(os.path.dirname(pin[0]), exist_ok=True)
        with open(pin[0], "w", encoding="utf-8") as fh:
            fh.write(key + "\n" + branch + "\n")
    except OSError:
        return None
    return pin[0]


def default_branch(cwd):
    """The default branch `origin` names, or None when it names none."""
    head = _git(cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    return head.split("/", 1)[1] if head and "/" in head else None


def repo_and_branch(cwd):
    """(`owner/name` from `origin`, the branch, whether it is the default branch), or None outside such a checkout."""
    if not cwd or not os.path.isdir(cwd):
        return None
    origin = _git(cwd, "remote", "get-url", "origin")
    found = re.search(r"[:/]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", origin or "")
    branch = current_branch(cwd)
    if not found or not branch:
        return None
    default = default_branch(cwd)
    return f"{found.group(1)}/{found.group(2)}", branch, branch == default if default else branch in ("main", "master")


def plan_key(repo, branch):
    return repo + "/" + re.sub(r"[^\w.@-]", "-", branch)


def unit_key(repo, branch):
    return f"{plan_key(repo, branch)}/session"


def has_lasso():
    """Whether the owner's settings name a Lasso. Settings that will not do name none: SessionStart says what is wrong."""
    try:
        return lasso_settings.has_lasso()
    except lasso_settings.SettingsError:
        return False


def lasso(command, *args, body=None, raw=None):
    """Runs `lasso.py <command>` inside the budget and gives its answer, or None when it said nothing or there is no Lasso."""
    if not has_lasso():
        return None
    left = remaining()
    if left <= 0:
        return None
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else b"")
    try:
        done = subprocess.run([sys.executable, "-E", LASSO_PY, command, *args], input=data, capture_output=True, timeout=left)
        return json.loads(done.stdout) if done.returncode == 0 and done.stdout.strip() else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def _session(event, where):
    """Lasso's view of this session ({unit, plan, open, settled, dispatches, repo_plans}), or None."""
    session = event.get("session_id")
    if not where or not session:
        return None
    argv = ["session", "--repo", where[0], "--branch", where[1], "--session", session]
    pinned = bound_plan(event.get("cwd"), session)
    if pinned:
        argv += ["--plan", pinned]
    view = lasso(*argv)
    return view if isinstance(view, dict) else None


def session_view(event):
    """Full session view from Lasso (including repo_plans even when unbound), or None."""
    return _session(event, repo_and_branch(event.get("cwd")))


def unit_for(event):
    """This session's view from Lasso when it has a unit; else None. It reads and never writes."""
    view = session_view(event)
    return view if view and view.get("unit") else None


def transcript_title(path):
    """Extracts a session title or first human prompt from the JSONL transcript, cut to 80 chars, or None."""
    if not path:
        return None
    first_prompt = None
    custom_title = None
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(entry, dict):
                    continue
                if entry.get("type") == "custom-title" and isinstance(entry.get("customTitle"), str) and entry["customTitle"].strip():
                    custom_title = entry["customTitle"].strip()
                if first_prompt is None and entry.get("type") == "user" and not entry.get("isMeta") and not entry.get("isCompactSummary"):
                    content = (entry.get("message") or {}).get("content")
                    if isinstance(content, list):
                        content = " ".join(p.get("text", "") for p in content if isinstance(p, dict) and p.get("type") == "text")
                    if isinstance(content, str):
                        cleaned = " ".join(content.split()).strip()
                        if cleaned and not cleaned.startswith(("<task-notification", "<system-reminder", "<channel")):
                            first_prompt = cleaned[:80]
    except (OSError, TypeError, ValueError):
        return None
    return (custom_title or first_prompt or "")[:80] or None


def session_title(event, branch=None):
    """Human title matching the Claude session: explicit `session_title`, transcript title/prompt, or cleaned branch."""
    explicit = " ".join(str(event.get("session_title") or "").split()).strip()
    if explicit:
        return explicit[:100]
    from_log = transcript_title(event.get("transcript_path"))
    if from_log:
        return from_log[:100]
    if branch:
        words = re.findall(r"[A-Za-z0-9]+", branch)
        if words:
            return " ".join(words)[:100]
    return "Session"


def ensure_unit(event):
    """This session's unit, made with its plan when it has none (preferring any worktree-bound plan,
    else creating a session-made plan on a non-default branch). None on default branch when unbound."""
    return ensure_session(event)[0]


def ensure_session(event):
    """(`ensure_unit`'s unit, the asks open on its plan or on it), or (None, []). A unit it makes has none open."""
    cwd = event.get("cwd")
    where = repo_and_branch(cwd)
    view = _session(event, where)
    if view is None:
        return None, []
    if view.get("unit"):
        bind_plan(cwd, view["unit"].get("plan"), event.get("session_id"))
        return view["unit"], [ask for ask in view.get("open") or [] if isinstance(ask, dict)]
    return _made_unit(event, cwd, where, view), []


def _made_unit(event, cwd, where, view):
    repo, branch, is_default = where
    title = session_title(event, branch)
    if view.get("plan"):
        pkey = view["plan"]["key"]
        bind_plan(cwd, pkey, event["session_id"])
        return lasso(
            "unit",
            body={
                "key": f"{pkey}/session",
                "plan": pkey,
                "title": first_line(title, 300) or f"Session on {branch}",
                "session_title": title[:200],
                "branch": branch,
                "state": "working",
                "host": "local",
                "session": event["session_id"],
                "folder": cwd,
            },
        )
    if is_default:
        return None
    named = named_plan(repo, branch, view.get("repo_plans") or [])
    if named:
        bind_plan(cwd, named, event["session_id"])
        return lasso(
            "unit",
            body={
                "key": f"{named}/session",
                "plan": named,
                "title": first_line(title, 300) or f"Session on {branch}",
                "session_title": title[:200],
                "branch": branch,
                "state": "working",
                "host": "local",
                "session": event["session_id"],
                "folder": cwd,
            },
        )
    pkey = plan_key(repo, branch)
    # Lasso takes this stage only for a new plan: sent with `session_made`, it never moves one already there.
    if lasso("plan", body={"key": pkey, "repo": repo, "title": title[:100], "stage": "building", "session_made": True}) is None:
        return None
    bind_plan(cwd, pkey, event["session_id"])
    return lasso(
        "unit",
        body={
            "key": unit_key(repo, branch),
            "plan": pkey,
            "title": first_line(title, 300) or f"Session on {branch}",
            "session_title": title[:200],
            "branch": branch,
            "state": "working",
            "host": "local",
            "session": event["session_id"],
            "folder": cwd,
        },
    )


def named_plan(repo, branch, repo_plans):
    """The key of the repo's active plan the branch is named for, or None: the plan whose last key part appears whole
    among the branch's words, the longest when several do. A branch `plan/chatgpt-directory-review` is work on the plan
    `<repo>/chatgpt-directory`, so the session joins that plan rather than making a copy of it."""
    words = "-" + re.sub(r"[^a-z0-9]+", "-", branch.lower()).strip("-") + "-"
    own = plan_key(repo, branch)
    found = None
    for plan in repo_plans:
        key = plan.get("key") if isinstance(plan, dict) else None
        name = key.rsplit("/", 1)[-1].lower() if isinstance(key, str) else ""
        if key == own or len(name) < 4 or "-" + name + "-" not in words:
            continue
        if found is None or len(name) > len(found.rsplit("/", 1)[-1]):
            found = key
    return found


def first_line(text, limit):
    """The first line of `text` that is not blank, cut to `limit` characters."""
    for line in (text or "").splitlines():
        if line.strip():
            return line.strip()[:limit]
    return ""


def clean_status_line(text, limit=500):
    """First meaningful status line from an assistant reply, skipping blank lines, markdown headers, fences, and filler."""
    fallback = ""
    in_fence = False
    for raw in (text or "").splitlines():
        stripped = raw.strip()
        if not stripped:
            continue
        if stripped.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        cleaned = re.sub(r"^[#>*\-\s]+", "", stripped).strip()
        if not cleaned:
            continue
        if not fallback:
            fallback = cleaned
        # Skip bare markdown headings or short conversational filler when a better sentence follows.
        if stripped.startswith("#") or (len(cleaned) < 40 and FILLER_PREFIX.match(cleaned)):
            continue
        return cleaned[:limit]
    return fallback[:limit]
