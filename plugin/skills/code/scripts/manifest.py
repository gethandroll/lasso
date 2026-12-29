"""The parts of a swarm run that need no model: the manifest and its checks.

Standard library only, so the tests run anywhere. swarm.py does the running.
"""

import fcntl
import json
import subprocess
import os
import re
import sys
import unicodedata

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "scripts"))
import lasso_settings

MAX_PARALLEL = 4  # foundation rule 2
MAX_FIX_ROUNDS = 2  # after two failed fix rounds a row goes up, not round again
PLUGIN_JSON = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", ".claude-plugin", "plugin.json")
with open(PLUGIN_JSON, encoding="utf-8") as _fh:
    RUNNER_VERSION = json.load(_fh)["version"]  # the runner is the plugin's, so it has the plugin's version


class ManifestError(Exception):
    """A manifest that must not be run. Its message lists every problem."""


# Where a row runs: an adapter of the lab, or `claude-cloud`, a Claude Code cloud session the orchestrator starts.
# `local` is a container on this machine and `host` the machine itself.
RUNS_IN = ("cloudflare", "local", "host", "claude-cloud")
# Where each kind of sandbox runs.
SANDBOX_RUNS_IN = {"container": ("cloudflare", "local"), "host": ("host",), "session": ("claude-cloud",)}
# What pays for a row's model calls: the owner's Claude plan, or the API credit through the AI Gateway.
CREDENTIALS = ("subscription", "gateway")
# What a row once carried and its lab file carries now.
LAB_KEYS = ("hosts", "env", "instance")


def _glob_regex(pattern):
    """Translate a path glob to a regex. `**` crosses directories, `*` does not."""
    out, i = [], 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out) + r"\Z")


def owned(path, patterns):
    """True when a repository-relative path matches one of a row's patterns."""
    return any(_glob_regex(p.lstrip("/")).match(path) for p in patterns)


def outside_owned(paths, patterns):
    """The paths a row changed that it does not own, in the order given."""
    return [p for p in paths if not owned(p, patterns)]


def overlaps(rows, files):
    """Files that two merging rows both own: (path, first row, second row)."""
    found = []
    for path in files:
        owners = [r["id"] for r in rows if owned(path, r.get("owns", []))]
        if len(owners) > 1:
            found.append((path, owners[0], owners[1]))
    return found


def flat(text):
    """A row's text on one line, for printing: a newline or a control character in a report, a commit's subject or a
    command could otherwise pass for a line of the runner's own."""
    return " ".join("".join(" " if unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp") else c for c in str(text)).split())


def version_tuple(text):
    """A dotted version as a tuple of integers, so 0.10.0 sorts after 0.9.0 and 0.3 equals 0.3.0."""
    parts = [int(part) for part in text.split(".")]
    while parts and parts[-1] == 0:
        parts.pop()
    return tuple(parts)


def _cycle(rows):
    after = {r["id"]: list(r.get("after", [])) for r in rows}
    done = set()
    while len(done) < len(after):
        free = [i for i in after if i not in done and all(a in done for a in after[i])]
        if not free:
            return sorted(set(after) - done)
        done.update(free)
    return []


def placement(row, labs):
    """The lab a row runs in and the adapter it runs on, as (lab, runs_in), with what the row leaves out filled in.

    What pays is the owner's Claude plan unless a manifest names a lab on the API credit.
    A row that names neither runs on the plan: on `host`, this machine itself, when it reads other worktrees, which
    only `host` gives it, and else where the owner's settings say (`runs_in`): in a container on this machine, or in
    a cloud session. SettingsError when they do not say. A row that names only its lab runs where that lab
    runs: a host lab on `host`, a lab on the plan on `local`, a lab on the credit on `cloudflare`. A row that names
    only where it runs gets the plan's lab there, and on `cloudflare`, which no plan serves, none: it must name
    one. Either part is None when it cannot be told."""
    name, runs_in = row.get("lab"), row.get("runs_in")
    if name is None and runs_in is None and not row.get("reads"):
        runs_in = lasso_settings.need("runs_in")
    if name is None and runs_in == "claude-cloud":
        name = "claude-cloud"
    if name is None and runs_in != "cloudflare":
        name = "host" if runs_in in ("host", None) else "local"
    lab = labs.get(name) if isinstance(name, str) else None
    if runs_in is None and lab is not None:
        runs_in = SANDBOX_RUNS_IN[lab.sandbox][0] if lab.sandbox != "container" else "local" if lab.credentials == "subscription" else "cloudflare"
    return name, runs_in


def lab_problems(rid, row, labs):
    """What is wrong with a row's lab, where it runs and its escalation, as lines for `validate`."""
    problems = []
    for key in LAB_KEYS:
        if key in row:
            where = f"labs/{row['lab']}.md" if isinstance(row.get("lab"), str) else "a lab file in labs/"
            problems.append(f"{rid}: {key} is a lab's now, not a row's: put it in {where}, "
                            "and name that lab in the row's 'lab'")
    escalate = row.get("escalate")
    if escalate is not None and not (isinstance(escalate, str) and escalate.strip()):
        problems.append(f"{rid}: escalate names the model a failed row runs on once more, such as "
                        "anthropic/claude-opus-5-5")
    name, runs_in = placement(row, labs)
    if runs_in not in RUNS_IN and "runs_in" in row:
        problems.append(f"{rid}: runs_in is one of {', '.join(RUNS_IN)}, not {runs_in!r}")
    credentials = row.get("credentials")
    if credentials not in CREDENTIALS:
        problems.append(f"{rid}: every row names what pays for its model calls in 'credentials': subscription, "
                        f"the owner's Claude plan, or gateway, the API credit, which only a plan that says so uses; "
                        f"not {credentials!r}")
    if name is None:
        gateway = [n for n, lab in labs.items() if lab.credentials == "gateway"]
        problems.append(f"{rid}: a row on Cloudflare is paid by the API credit, so it names its lab, one on the "
                        f"gateway: {', '.join(gateway)}")
        return problems
    lab = labs.get(name) if isinstance(name, str) else None
    if lab is None:
        problems.append(f"{rid}: unknown lab {name!r}: labs/ has {', '.join(labs)}")
        return problems
    if credentials in CREDENTIALS and credentials != lab.credentials:
        matching = ", ".join(n for n, other in labs.items() if other.credentials == credentials)
        problems.append(f"{rid}: credentials says {credentials}, but lab {name} is paid by "
                        f"{'the API credit' if lab.credentials == 'gateway' else 'the Claude plan'}: "
                        f"name a lab paid as the row says ({matching})")
    if runs_in not in RUNS_IN:
        return problems
    fits = SANDBOX_RUNS_IN[lab.sandbox]
    if runs_in not in fits:
        problems.append(f"{rid}: lab {name} has sandbox: {lab.sandbox}, which runs "
                        + (f"only with runs_in: {fits[0]}" if len(fits) == 1
                           else f"with runs_in: {' or '.join(fits)}, not {runs_in}"))
    if lab.sandbox == "session":
        # Refused rather than passed over: a cloud session can hold neither.
        if "budget_usd" in row:
            problems.append(f"{rid}: a cloud session has no spending cap to hold budget_usd: leave it out")
        if row.get("reads"):
            problems.append(f"{rid}: a cloud session sees only its own clone, so reads needs lab: host")
    if lab.credentials == "subscription" and runs_in == "cloudflare":
        problems.append(f"{rid}: lab {name} is paid by a subscription, which Cloudflare does not serve: "
                        "give the row runs_in: local or host, or a lab on the gateway")
    return problems


def web_problems(rows, roles, labs):
    """What is wrong with where the rows that read web pages run, and with who else is given what they read."""
    problems, readers, on_host = [], {}, []
    for row in rows:
        role, rid, name = roles.get(row.get("role")), row.get("id", "?"), placement(row, labs)[0]
        lab = labs.get(name) if isinstance(name, str) else None
        if role is None or lab is None:  # `validate` has said so.
            continue
        if not role.web:
            on_host += [row] if lab.sandbox == "host" else []
            continue
        if role.merges and not any(r.get("role") == "checker" and rid in r.get("after", []) for r in rows):
            problems.append(f"{rid}: a {row['role']} row's document lands only once a checker has passed it: add a checker "
                            f"row with \"after\": [\"{rid}\"] and the same worktree")
        if row.get("worktree"):
            readers[os.path.realpath(row["worktree"])] = rid
        able = ", ".join(n for n, other in labs.items() if other.web)
        if lab.sandbox == "host":
            problems.append(f"{rid}: a {row['role']} row reads strangers' web pages, which must never reach a row that "
                            f"runs on this machine itself: give it a lab that reads the web ({able})")
        elif not lab.web:
            problems.append(f"{rid}: a {row['role']} row reads web pages, and lab {name} has no web tool: give it a lab "
                            f"that does ({able})")
    for row in on_host:
        for path in map(os.path.realpath, filter(None, [row.get("worktree"), *(row.get("reads") or [])])):
            for tree, reader in readers.items():
                if os.path.commonpath([path, tree]) in (path, tree):
                    problems.append(f"{row.get('id', '?')}: runs on this machine itself and would read {reader}'s worktree, "
                                    "which holds text from strangers' web pages")
    return problems


def validate(manifest, roles, labs, base_dir="."):
    """Raise ManifestError unless the manifest can be run.

    `roles` maps a role name to an object with `.writes` (the row edits files) and
    `.merges` (its edits are meant to land, so its files need one owner) and `.web` (it reads web pages). `labs`
    maps a lab's name to an object with `.sandbox`, `.credentials` and `.web`. Every row names its
    `credentials`, which must be its lab's, so the API credit pays only for a row that says `gateway` in so many
    words.
    """
    problems = []
    for key in ("swarm", "repo", "plan", "base", "state_dir", "rows"):
        if not manifest.get(key):
            problems.append(f"manifest: missing '{key}'")
    # A wave is run from a plan document, so the manifest must point at one.
    if manifest.get("repo") and manifest.get("plan"):
        if not os.path.isfile(os.path.join(manifest["repo"], manifest["plan"])):
            problems.append(f"manifest: plan not found in the repository: {manifest['plan']}")
    rows = manifest.get("rows") or []
    ids = [r.get("id") for r in rows]
    for dup in sorted({i for i in ids if ids.count(i) > 1}, key=str):
        problems.append(f"row id used twice: {dup}")
    if manifest.get("max_parallel", MAX_PARALLEL) > MAX_PARALLEL:
        problems.append(f"max_parallel is over {MAX_PARALLEL}")
    needed = manifest.get("min_runner")
    if needed is not None:
        if not isinstance(needed, str) or not re.fullmatch(r"\d+(\.\d+)*", needed):
            problems.append(f"manifest: min_runner must be a version such as 0.3.0, not {needed!r}")
        elif version_tuple(needed) > version_tuple(RUNNER_VERSION):
            problems.append(f"manifest: written for runner {needed} or later, and this runner is "
                            f"{RUNNER_VERSION}: update the lasso plugin")
    prepare = manifest.get("prepare", [])
    if not isinstance(prepare, list) or not all(isinstance(c, str) and c.strip() for c in prepare):
        problems.append("manifest: prepare must be a list of commands, which the lab runs in each row's sandbox "
                        "before its session, such as [\"pnpm install\"]")
    copy = manifest.get("copy", [])
    if not isinstance(copy, list) or not all(isinstance(p, str) and p.strip() for p in copy):
        problems.append("manifest: copy must be a list of paths in the repository, which the runner copies into "
                        "each host row's worktree, such as [\".dev.vars\"]")
    elif any(os.path.isabs(p) or ".." in p.split("/") for p in copy):
        problems.append("manifest: a path in copy is relative to the repository and stays inside it")

    worktrees = {}
    for row in rows:
        rid = row.get("id", "?")
        role = roles.get(row.get("role"))
        if role is None:
            problems.append(f"{rid}: unknown role '{row.get('role')}'")
            continue
        for key in ("worktree", "brief"):
            if not row.get(key):
                problems.append(f"{rid}: missing '{key}'")
        est = row.get("est_hours")
        if est is not None and (isinstance(est, bool) or not isinstance(est, (int, float)) or est <= 0):
            problems.append(f"{rid}: est_hours must be a number of hours above 0, not {est!r}")
        problems += lab_problems(rid, row, labs)
        brief = row.get("brief")
        if brief and not os.path.isfile(os.path.join(base_dir, brief)):
            problems.append(f"{rid}: brief not found: {brief}")
        for dep in row.get("after", []):
            if dep not in ids:
                problems.append(f"{rid}: waits for a row that is not here: {dep}")
        if role.merges and not row.get("owns"):
            problems.append(f"{rid}: a {row['role']} row must list the files it owns")
        if role.writes and row.get("worktree"):
            other = worktrees.setdefault(os.path.realpath(row["worktree"]), rid)
            if other != rid:
                problems.append(f"{rid}: shares a worktree with {other}")

    problems += web_problems(rows, roles, labs)
    stuck = _cycle([r for r in rows if r.get("id")])
    if stuck:
        problems.append("rows wait on each other in a circle: " + ", ".join(map(str, stuck)))

    merging = [r for r in rows if roles.get(r.get("role")) and roles[r["role"]].merges]
    for row in merging:
        for other in merging:
            if row["id"] < other["id"] and set(row.get("owns", [])) & set(other.get("owns", [])):
                problems.append(f"{row['id']} and {other['id']} list the same owned pattern")

    if problems:
        raise ManifestError("\n".join(problems))


def ready(rows, state, running):
    """Ids of rows that may start now: every row they wait for ended done, and they have
    not started or were cut off by a runner that died, which says nothing about their work."""
    passed = {i for i, s in state.items() if s.get("status") == "done"}
    return [
        r["id"]
        for r in rows
        if state.get(r["id"], {}).get("status") in (None, "interrupted")
        and r["id"] not in running
        and all(dep in passed for dep in r.get("after", []))
    ]


def blocked(rows, state):
    """Ids of rows that can never start because a row they wait for did not end done."""
    failed = {i for i, s in state.items() if s.get("status") not in ("done", "running")}
    out, grew = set(), True
    while grew:
        grew = False
        for r in rows:
            if r["id"] in state or r["id"] in out:
                continue
            if any(dep in failed or dep in out for dep in r.get("after", [])):
                out.add(r["id"])
                grew = True
    return sorted(out)


def glob_source(pattern):
    """A path glob as a regex source that JavaScript reads the same way."""
    return "^" + _glob_regex(pattern).pattern.removesuffix(r"\Z") + "$"


def command_source(rule):
    """An allow rule such as `Bash(pnpm test *)` as a regex source for the command it allows. None for other rules."""
    if not (rule.startswith("Bash(") and rule.endswith(")")):
        return None
    return "^" + re.escape(rule[5:-1]).replace(r"\*", ".*") + "$"


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def read_state(state_dir):
    path = os.path.join(state_dir, "STATE.json")
    if not os.path.isfile(path):
        return {}
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def write_state(state_dir, state):
    os.makedirs(state_dir, exist_ok=True)
    tmp = os.path.join(state_dir, f"STATE.json.{os.getpid()}.tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(state, fh, indent=2, sort_keys=True)
        fh.write("\n")
    os.replace(tmp, os.path.join(state_dir, "STATE.json"))


def update_state(state_dir, change):
    """Rewrite STATE.json with `change(state)`, which edits the state in place, and return it.

    A run and any fix rounds are separate processes sharing one STATE.json. Each reads the
    file afresh under an exclusive lock, so none writes back another's rows from a stale copy."""
    os.makedirs(state_dir, exist_ok=True)
    with open(os.path.join(state_dir, "STATE.json.lock"), "a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = read_state(state_dir)
        change(state)
        write_state(state_dir, state)
        return state


def update_row_state(state_dir, row_id, change):
    """Rewrite one row's entry in STATE.json and return the whole state as it now stands."""
    return update_state(state_dir, lambda state: state.update({row_id: change(state.get(row_id, {}))}))


def alive(pid):
    """True when a process with this id is running."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:  # it exists, under another user
        return True
    return True


def mark_interrupted(state_dir):
    """Mark `interrupted` each `running` row whose runner is gone, and return the state.

    A runner records its process id in the row when it starts it. A row with no `pid` was
    started by a runner that did not record one, which is not running now either."""
    def change(state):
        for entry in state.values():
            if entry.get("status") == "running" and not (isinstance(entry.get("pid"), int) and alive(entry["pid"])):
                entry["status"] = "interrupted"
                entry["reason"] = f"the runner that started it (process {entry.get('pid', 'unrecorded')}) stopped"
    return update_state(state_dir, change)


def git(cwd, *args):
    out = subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True)
    return out.stdout.splitlines() if out.returncode == 0 else []


def github_name(path):
    """`owner/name` of the GitHub repository a checkout's origin points at, or None."""
    origin = re.search(r"github\.com[:/]([^/]+/[^/]+?)(\.git)?$", "".join(git(path, "remote", "get-url", "origin")))
    return origin.group(1) if origin else None


def changed_files(worktree, base):
    """Everything the worktree changed since it left base, committed or not.

    Measured from the merge base, so commits that land on a moving base (a branch name such as
    origin/preview) while the row runs are not counted as the row's own changes."""
    since = (git(worktree, "merge-base", base, "HEAD") or [base])[0]
    tracked = git(worktree, "diff", "--name-only", since)
    untracked = git(worktree, "ls-files", "--others", "--exclude-standard")
    return sorted(set(tracked) | set(untracked))
