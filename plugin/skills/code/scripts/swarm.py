#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyyaml>=6"]
# ///
"""Run one wave of a swarm from a manifest, each row in the lab it names.

    swarm.py setup [REPO] [--name NAME] [--runs-in local|claude-cloud]
                                             what is missing for a first swarm and how to get it; writes the owner's
                                             settings, and a swarm of one small row that proves them
    swarm.py roles                           print the roles in roles/
    swarm.py labs                            print the labs in labs/
    swarm.py check MANIFEST                  check a manifest; starts no agent
    swarm.py run MANIFEST [--only ID ...]    run the wave's rows
    swarm.py fix MANIFEST ROW MESSAGE_FILE   a fix round: a new session, told its brief and the review
    swarm.py session MANIFEST ROW SESSION_ID [--failed REASON | --cost USD]
                                             a claude-cloud row's cloud session, once the orchestrator started it,
                                             that it ended without reporting, or what it cost
    swarm.py estimate [--repo OWNER/NAME]    hours and cost of past rows, by role, from the home ledger
    swarm.py record MANIFEST                 the plan's Record table from the wave's ledger
    swarm.py status MANIFEST [--watch]       each row's state, time, last tool call, cost and denials
    swarm.py folder PLAN                     make and print the plan's working folder, outside every worktree
    swarm.py clean MANIFEST                  remove the worktrees and branches of rows that landed, once the
                                             plan has no row running, failed or waiting and no gate not run
    swarm.py lasso STATE_DIR                 write the swarm of a state folder to Lasso: waves, rows, gates; without a
                                             Lasso, keep the gates' asks in the state folder and print them
    swarm.py ask STATE_DIR KEY QUESTION      without a Lasso: keep a question for the owner in the state folder
    swarm.py answer STATE_DIR KEY ANSWER     without a Lasso: record the owner's answer to an ask
    swarm.py items PLAN N...                 acceptance items and their checks, word for word (N: 3, 1-7)
    swarm.py lint-plan PLAN                  what a plan gets wrong that needs no model to see
    swarm.py sweep-plan PLAN REPO            the plan's names, the readers of each row's files and who owns
                                             the dependencies, checked against the code
    swarm.py ci-commands REPO                the commands a repository's CI runs on a pull request
    swarm.py checked MANIFEST ROW --where local|ci --commit SHA COMMAND
                                             record that a check the row's sandbox could not run passed elsewhere
    swarm.py overrule MANIFEST VERSION --by NAME --because WORDS
                                             the owner, by name, clears one version of a researched document
    swarm.py stack MANIFEST [--list|--check] merge the done rows into the wave's branch and open its one pull request;
                                             with --list, only print the rows that may land; with --check, only ask
                                             whether the branch checked out here may
    swarm.py land MANIFEST [--with COMMAND] [--wait MINUTES]
                                             land the wave's pull request

Each row is its own session, from its own worktree, in the lab its `lab` names,
on the adapter its `runs_in` names: by default on the owner's Claude plan, where their
settings say (`manifest.placement`). A row in the `claude-cloud` lab is a Claude Code cloud session
instead, which the orchestrator starts from a file the runner writes (`cloud.py`). Every row names what pays for it in `credentials`, and `run`,
`fix` and `land` print each row's payer and the wave's API credit before they start. A row may edit only the files it owns: the
lab's guard is built from the row's `owns` and `allow`. State and reports go to
the manifest's `state_dir`. Exit status is 0 when every row that ran ended `done`,
1 otherwise, 2 for a manifest that must not be run.
"""

import argparse
import asyncio
import dataclasses
import datetime
import glob
import hashlib
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request

from manifest import (
    MAX_FIX_ROUNDS,
    MAX_PARALLEL,
    ManifestError,
    blocked,
    changed_files,
    command_source,
    flat,
    git,
    github_name,
    glob_source,
    load,
    mark_interrupted,
    outside_owned,
    overlaps,
    placement,
    read_state,
    ready,
    update_row_state,
    update_state,
    validate,
)
import asks as kept_asks
import clearing
import cloud
import landing
import ledger
import setup as set_up
import sources
from ci import ci_text
import lasso_settings
from labs import LABS, PROVIDERS
from plan import PlanError, items_text, lint, numbers
from sweep import sweep
from teams import REPORT_SCHEMA, ROLES, kind

GIT_ALLOW = [
    "Bash(git add *)",
    "Bash(git commit *)",
    "Bash(git status*)",
    "Bash(git diff*)",
    "Bash(git log*)",
    # A writing row may delete what it owns; the ownership check after it holds it to its files.
    "Bash(git rm *)",
]
# Each adapter of the lab, by the `runs_in` that names it: the section of the owner's settings with its address and
# where its token is. The runner reads the token itself, so no session handles it.
# This machine's lab process serves both its container and its host rows.
ADAPTERS = {
    "cloudflare": "lab",
    "local": "local_lab",
    "host": "local_lab",
}
# Shell search, beside the `search` and `find` tools: these count and pipe, which the tools do not.
SEARCH_ALLOW = ["Bash(ls*)", "Bash(grep *)", "Bash(rg *)", "Bash(git grep *)", "Bash(git ls-files*)"]
# How long a row may run. The lab holds it to this: at the limit it ends the row's commands and lets it only
# report, as at its spending cap.
LAB_ROW_MINUTES = 60
# How long past that limit the runner waits for the row to report before it stops the row itself.
LAB_WIND_DOWN_SECONDS = 5 * 60
# Set in the commands of every row on this machine, where rows of several swarms share its processors, unless the
# row's lab sets it: a test runner that starts a worker per processor in each row stalls it.
LOCAL_ENV = {"VITEST_MAX_WORKERS": "2"}
LAB_POLL_SECONDS = 5
# How often the runner asks GitHub what a cloud session has pushed.
CLOUD_POLL_SECONDS = 15
# How the line starts that a row's log and `status` show while the local lab is full and the row waits to
# start. After it, what the lab says: how many rows are ahead and which rows hold the slots.
WAITING = "waiting for a lab slot"
# How long a row's polls may go unanswered before the runner stops waiting: a lab restarting or a network
# blip must not leave a row running, and spending, that its runner no longer watches.
LAB_UNREACHABLE_SECONDS = 5 * 60
# How long the runner waits for a row it stopped to end, with its cost and what it committed.
LAB_STOP_SECONDS = 5 * 60
# Where a row that reads the web finds `sources.py`, which its role tells it to run.
SOURCES_COPY = "/tmp/swarm-sources.py"


def say(row_id, text):
    print(f"[{time.strftime('%H:%M:%S')}] {row_id}: {flat(text)}", flush=True)


def owned_globs(row, role):
    """The files a row may edit. A writer whose work is thrown away may edit anything in its worktree."""
    return row.get("owns") or (["**"] if role.writes and not role.merges else [])


def verdict(report):
    """A row's status from its own report. A failed final check fails the row, whoever ran it;
    a failed baseline check shows only where the row started. A finished row with final checks its
    sandbox could not run is `partial`, with those checks in `not_run`, until `checked` records each
    as passed elsewhere."""
    if report["outcome"] != "done":
        reason = "; ".join(report.get("blockers", [])) or report.get("summary", "")
        return {"status": report["outcome"], "reason": reason}
    # A check with no `when` counts as final.
    final = [c for c in report.get("checks", []) if c.get("when") != "baseline"]
    failed = [c["command"] for c in final if c.get("result") == "fail"]
    if failed:
        return {"status": "failed", "reason": f"{len(failed)} of its checks failed: " + "; ".join(failed)}
    not_run = [c["command"] for c in final if c.get("result") == "not_run"]
    if not_run:
        return {"status": "partial", "not_run": not_run,
                "reason": f"{len(not_run)} of its checks could not run in its sandbox: " + "; ".join(not_run)}
    return {"status": "done"}


def adapter(runs_in):
    """The address and token of the lab adapter `runs_in` names, from the owner's settings: (url, token, None), or
    (None, None, why not)."""
    section = ADAPTERS[runs_in]
    try:
        return lasso_settings.need(f"{section}.url"), lasso_settings.token(section), None
    except lasso_settings.SettingsError as error:
        return None, None, str(error)


def adapter_unset(runs_in):
    """Why the lab adapter `runs_in` names cannot be reached with the owner's settings, or None."""
    return adapter(runs_in)[2]


def lab_call(method, path, body=None, runs_in="cloudflare"):
    """One request to a lab adapter: by default Cloudflare's, which also keeps the record of every session."""
    url, token, _ = adapter(runs_in)
    request = urllib.request.Request(
        url.rstrip("/") + path, method=method,
        data=None if body is None else json.dumps(body).encode(),
        # Cloudflare turns away urllib's default user agent (error 1010) before the Worker sees the request.
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json",
                 "User-Agent": "swarm-runner"},
    )
    try:
        with lasso_settings.send(request, timeout=120) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        # The local lab runs as many rows as it may at once: the start is to be sent again.
        if error.code == 429:
            try:
                return json.loads(error.read())
            except ValueError:  # A page from something before the lab.
                return {"status": "waiting"}
        # A gateway between the runner and the lab that could not reach it is the lab not answering, not its answer.
        return {"status": "failed", "reason": f"the lab answered {error.code}: {error.read().decode()[:200]}",
                **({"unreachable": True} if error.code in (502, 503, 504) else {})}
    except OSError as error:
        return {"status": "failed", "reason": f"the lab could not be reached: {error}", "unreachable": True}
    except ValueError:
        return {"status": "failed", "reason": "the lab's answer was not JSON"}


def gate_branch(manifest, row):
    """The local branch a read-only row's detached worktree is put on: `swarm/<swarm>-read/<row>`. The `-read` keeps
    it apart from the wave's branch (`wave_branch`), which exists while its gate runs: git holds no `a/b` beside an `a`."""
    return re.sub(r"[^A-Za-z0-9._/-]+", "-", f"swarm/{manifest['swarm']}-read/{row['id']}")


def row_branch(row, role, manifest):
    """The branch a row's worktree is on, as (branch, None), or (None, why not). A gate checks out a commit,
    so its worktree is often detached: a row that commits nothing is put on a local branch of its own
    (`gate_branch`), which its lab needs to name the branch it clones. A writing row
    on a detached worktree is refused, since its commits would land on a branch nobody named."""
    worktree = row["worktree"]
    branch = "".join(git(worktree, "branch", "--show-current"))
    if branch:
        return branch, None
    if role.writes:
        return None, (f"{worktree} is on a detached HEAD, and a {row['role']} row commits to its branch: "
                      "put the worktree on the row's branch")
    branch = gate_branch(manifest, row)
    switched = git_run(worktree, "switch", "--quiet", "-C", branch)
    if switched.returncode != 0:
        return None, f"could not put the detached worktree {worktree} on {branch}: {switched.stderr.strip()[:200]}"
    return branch, None


# Seconds to wait before each try of a push after the first: three tries in all.
PUSH_WAITS = (2, 10)


def push_branch(worktree, branch):
    """Push the worktree's HEAD to `branch` on origin, tried again after a failure that may pass: a push GitHub
    rejected (a branch that moved, a hook, a token's scope) is not."""
    for wait in (*PUSH_WAITS, None):
        pushed = git_run(worktree, "push", "--quiet", "origin", f"HEAD:refs/heads/{branch}")
        if pushed.returncode == 0 or wait is None or re.search(r"\[(remote )?rejected\]|refusing to allow|denied", pushed.stderr):
            return pushed
        time.sleep(wait)


async def wait_for_row(lab_id, runs_in, result, log):
    """Poll a lab row until it ends: (its last answer, None), or when the runner stops waiting, past
    LAB_ROW_MINUTES and LAB_WIND_DOWN_SECONDS, not counting its waits for a turn, by which time
    the lab should have wound the row down, or after
    LAB_UNREACHABLE_SECONDS of polls the lab did not answer, (its answer once stopped, why). A row the
    runner stops waiting for is stopped in the lab, so nothing runs, and spends, that no runner watches;
    its answer then has its cost and what it committed, if it ended in time, and else the cost of its
    last answer."""
    deadline = time.monotonic() + LAB_ROW_MINUTES * 60 + LAB_WIND_DOWN_SECONDS
    shown, unanswered_since, why = None, None, None
    answered = {}
    while result.get("status") == "running" or result.get("unreachable"):
        if result.get("unreachable"):
            unanswered_since = unanswered_since or time.monotonic()
            if time.monotonic() - unanswered_since > LAB_UNREACHABLE_SECONDS:
                why = f"the lab did not answer for {LAB_UNREACHABLE_SECONDS // 60} minutes: {result.get('reason')}"
                break
        else:
            unanswered_since, answered = None, result
            # The row's last tool call, as a `tool` line of its log, which `status` reads.
            last = (result.get("last") or "").replace("\n", " ")
            if last and last != shown:
                shown = last
                log.write(f"tool {last}\n")
                log.flush()
        if time.monotonic() > deadline + answered.get("waitedSeconds", 0):
            why = (f"the lab row was still running {LAB_WIND_DOWN_SECONDS // 60} minutes past its {LAB_ROW_MINUTES}-minute limit"
                   + (f", at {shown}" if shown else ""))
            break
        await asyncio.sleep(LAB_POLL_SECONDS)
        result = await asyncio.to_thread(lab_call, "GET", f"/rows/{lab_id}", None, runs_in)
    if why is None:
        return result, None
    log.write(f"stopping the row: {why}\n")
    log.flush()
    result = await asyncio.to_thread(lab_call, "POST", f"/rows/{lab_id}/stop", {"reason": why}, runs_in)
    stop_deadline = time.monotonic() + LAB_STOP_SECONDS
    while (result.get("status") == "running" or result.get("unreachable")) and time.monotonic() < stop_deadline:
        await asyncio.sleep(LAB_POLL_SECONDS)
        result = await asyncio.to_thread(lab_call, "GET", f"/rows/{lab_id}", None, runs_in)
    if result.get("status") == "running" or result.get("unreachable"):
        why += "; the lab had not ended it when the runner stopped waiting, so its cost is as of its last answer"
        result = {**answered, **({} if result.get("unreachable") else result)}
    return result, why


async def run_lab(row, role, prompt, log, manifest):
    """Run one row in a lab, on the adapter its `runs_in` names, with what its lab file says. A container
    row's branch goes there and comes back by way of GitHub; a host row works in its worktree itself."""
    lab, runs_in = lab_of(row)
    unset = adapter_unset(runs_in)
    if unset:
        return {"status": "failed", "reason": f"a row with runs_in: {runs_in} cannot reach its lab: {unset}"}
    on_host = lab.sandbox == "host"
    worktree = row["worktree"]
    branch, why = row_branch(row, role, manifest)
    if not branch:
        return {"status": "failed", "reason": why}
    repository = github_name(worktree)
    if not repository:
        return {"status": "failed", "reason": f"{worktree} is not a checkout of a GitHub repository"}
    # A container starts from what GitHub has, so the row's starting commit goes there first.
    if not on_host:
        pushed = push_branch(worktree, branch)
        if pushed.returncode != 0:
            return {"status": "failed", "reason": f"could not push {branch}: {pushed.stderr.strip()[:200]}"}
    allow = (GIT_ALLOW + SEARCH_ALLOW if role.writes else SEARCH_ALLOW) + row.get("allow", [])
    # Every swarm's rows share the lab, and ids such as `gate-2` are common: a start under a name the lab has
    # is answered with that row, so the name is random, not the time.
    lab_id = f"{row['id']}-{secrets.token_hex(5)}"
    request = {
        # The lab keeps the record of every row and caps spending by month and by wave.
        "wave": manifest["swarm"],
        "role": row["role"],
        **({"waveBudgetUsd": manifest["budget_usd"]} if "budget_usd" in manifest else {}),
        "repository": repository,
        "base": "".join(git(worktree, "rev-parse", "HEAD")),
        "branch": branch,
        "brief": prompt,
        "prompt": role.prompt,
        "model": role.model,
        "effort": role.effort,
        "tools": role.lab_tools(),
        # The lab runs these in the row's sandbox, after the clone and before the brief.
        **({"prepare": list(manifest["prepare"])} if manifest.get("prepare") else {}),
        "guard": {
            "owns": [glob_source(p.lstrip("/")) for p in owned_globs(row, role)],
            "commands": [c for c in map(command_source, allow) if c],
            "allow": allow,
        },
        # What the row's lab file says: what pays, where its commands run, what they reach and see, its size.
        "credentials": lab.credentials,
        "sandbox": lab.sandbox,
        "hosts": list(lab.hosts),
        "env": {**(LOCAL_ENV if runs_in in ("local", "host") else {}), **lab.env},
        **({"instance": lab.size} if lab.size else {}),
        # A host row works in the worktree the orchestrator made, and may read the folders the row names.
        **({"workspace": os.path.abspath(worktree), "reads": list(row.get("reads") or [])} if on_host else {}),
        "budgetUsd": row_cap(row),
        "minutes": LAB_ROW_MINUTES,
        "reportSchema": REPORT_SCHEMA,
    }
    out = {"auth": lab.credentials, "session_id": lab_id}
    result = await asyncio.to_thread(lab_call, "POST", f"/rows/{lab_id}", request, runs_in)
    # A full lab is sent the start again until it takes it. The row's hour starts once it does, in wait_for_row.
    shown = None
    while result.get("status") == "waiting":
        # What answers for the lab gives no reason, nor does a lab started before the plugin was updated.
        waits = f"{WAITING}: {result['reason']}" if "reason" in result else WAITING
        if waits != shown:
            log.write(f"{waits}\n")
            log.flush()
            if shown is None:
                say(row["id"], waits)
            shown = waits
        await asyncio.sleep(LAB_POLL_SECONDS)
        result = await asyncio.to_thread(lab_call, "POST", f"/rows/{lab_id}", request, runs_in)
    if result.get("unreachable"):
        # The start may have reached the lab: a read says whether the row is running, and a row never started says so.
        result = await asyncio.to_thread(lab_call, "GET", f"/rows/{lab_id}", None, runs_in)
        if result.get("reason") == "no such row":
            return {**out, "status": "failed", "reason": "the lab could not be reached to start the row"}
    try:
        result, stopped = await wait_for_row(lab_id, runs_in, result, log)
    except asyncio.CancelledError:
        # The runner is being interrupted: its row must not run on, and spend, with no runner to watch it.
        log.write("stopping the row: its runner was interrupted\n")
        log.flush()
        lab_call("POST", f"/rows/{lab_id}/stop", {"reason": "its runner was interrupted"}, runs_in)
        raise
    if stopped:
        # What the stopped row committed is fetched below, as any row's is; it ends failed, for the stop's reason.
        result = {**result, "status": "failed", "reason": stopped}
    transcript = await asyncio.to_thread(lab_call, "GET", f"/rows/{lab_id}/transcript", None, runs_in)
    for entry in transcript if isinstance(transcript, list) else []:
        log.write(json.dumps(entry.get("model"))[:2000] + "\n")
    out |= {"cost_usd": result.get("costUsd"), "denials": result.get("denials"), "uncommitted": result.get("uncommitted"),
            # A row past its budget that still reported and kept its commits ends `done` in the lab, with this note.
            "over_budget": result.get("reason") == "over_budget",
            # So does a row the lab wound down at its time limit, which reported what it had done.
            "out_of_time": result.get("reason") == "out_of_time"}
    # A host row committed in the worktree itself: there is nothing to fetch.
    if result.get("head") and not on_host:
        git_run(worktree, "fetch", "--quiet", "origin", branch)
        if not git(worktree, "merge", "--ff-only", result["head"]):
            return {**out, "status": "failed", "reason": f"could not bring the lab's commit {result['head'][:10]} into the worktree"}
    report = result.get("report")
    if result.get("status") != "done" or not isinstance(report, dict):
        return {**out, "status": "failed", "reason": result.get("reason") or "no report in the required form"}
    return {**out, "report": report, **verdict(report)}


def bring_in(worktree, commit):
    """Bring the commit a row ended at into its worktree. False when it does not follow from what is there."""
    return git_run(worktree, "merge", "--quiet", "--ff-only", commit).returncode == 0


def cloud_entry(state_dir, row_id):
    """What the state has of a row's cloud session, or {} when it has none that is still open."""
    entry = read_state(state_dir).get(row_id, {}).get("cloud") or {}
    return {} if entry.get("closed") else entry


async def run_cloud(row, role, prompt, log, manifest, state_dir):
    """Run one session of a row as a Claude Code cloud session, which only the orchestrator's tools can start.
    The runner writes the call to make, waits for the session's report commit on its branch, and checks it.
    A session whose runner died is taken up again, not started twice: the state has its branch."""
    worktree = row["worktree"]
    branch, why = row_branch(row, role, manifest)
    if not branch:
        return {"status": "failed", "reason": why}
    path = os.path.join(state_dir, "rows", f"{row['id']}.create.json")
    start = (f"START IT: call create_session with exactly the arguments in {path}, then run "
             f"swarm.py session <manifest> {row['id']} <session id>")
    asked = cloud_entry(state_dir, row["id"])
    if asked:
        if asked.get("session"):
            say(row["id"], f"goes on waiting for cloud session {asked['session']}, on {asked['branch']}")
        else:
            say(row["id"], f"{start}. If you started it already, only record it")
    else:
        repository = github_name(worktree)
        if not repository:
            return {"status": "failed", "reason": f"{worktree} is not a checkout of a GitHub repository"}
        base = "".join(git(worktree, "rev-parse", "HEAD"))
        # An orchestrator that is itself a cloud session can push only its own branch, so the runner pushes nothing.
        if not await asyncio.to_thread(cloud.on_github, worktree, base):
            return {"status": "failed", "reason": f"the commit the row starts from, {base[:12]}, is on no branch of "
                                                  "GitHub: push it, then run the row again"}
        end = secrets.token_hex(5)
        # A branch of the session's own: a session can push only to the branch it was created with, and one that
        # goes on after the runner gave up on it cannot touch the next session's.
        asked = {"name": f"{row['id']}-{end}", "branch": f"{branch}-{end}", "base": base, "asked": time.time()}
        brief = cloud.session_brief(prompt, asked["name"], asked["branch"], owned_globs(row, role), row.get("allow", []),
                                    manifest.get("prepare", []), LAB_ROW_MINUTES)
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(cloud.create_arguments(row, role, manifest, repository, base, asked["branch"], brief), fh, indent=2)
            fh.write("\n")
        update_row_state(state_dir, row["id"], lambda entry: {**entry, "cloud": asked})
        say(row["id"], start)
    shown, found, why = asked["base"], None, None
    while True:
        # Read before the fetch, so a session said to have failed still has its last push looked at.
        entry = cloud_entry(state_dir, row["id"]) or asked
        tip = await asyncio.to_thread(cloud.fetch_tip, worktree, entry["branch"])
        if tip and tip != shown:
            shown, title = tip, cloud.commit_subject(worktree, tip)
            log.write(f"tool pushed {tip[:10]} {title}\n")
            log.flush()
            found = cloud.find_report(worktree, entry["base"], tip, asked["name"])
            if found:
                break
        session = entry.get("session")
        if entry.get("failed"):
            why = entry["failed"]
        elif time.time() > entry.get("started", entry["asked"]) + LAB_ROW_MINUTES * 60 + LAB_WIND_DOWN_SECONDS:
            why = (f"no report {LAB_WIND_DOWN_SECONDS // 60} minutes past its {LAB_ROW_MINUTES}-minute limit: the runner "
                   f"cannot stop cloud session {session}, so interrupt it and archive it" if session
                   else "no session was started for it")
        if why:
            break
        await asyncio.sleep(CLOUD_POLL_SECONDS)
    # The orchestrator may have recorded the session while the runner asked GitHub.
    entry = cloud_entry(state_dir, row["id"]) or entry
    began, ended = entry.get("started", entry["asked"]), found["at"] if found else time.time()
    if began > ended:  # It had reported by the time the orchestrator recorded it.
        began = entry["asked"]
    out = {"auth": "subscription", "session_id": entry["name"], "seconds": max(0, round(ended - began)),
           # A session taken up again after its runner died started from its own base, not from where the worktree is now.
           "cloud": {**entry, "closed": True}, "session_commit": entry["base"], "left_behind": found["left_behind"] if found else [],
           "uncommitted": bool(found and found["uncommitted"])}
    work = found["work"] if found else shown
    # A fast-forward takes a commit the worktree is already past, so work that was reset away would still read as there.
    if git_run(worktree, "merge-base", "--is-ancestor", entry["base"], work).returncode != 0:
        return {**out, "status": "failed", "reason": f"it dropped commits it started from: {work[:10]}, on "
                                                     f"origin/{entry['branch']}, does not follow from {entry['base'][:10]}"}
    if not bring_in(worktree, work):
        return {**out, "status": "failed", "reason": f"could not bring the session's commit {work[:10]}, on "
                                                     f"origin/{entry['branch']}, into the worktree"}
    if not found or "problem" in found:
        return {**out, "status": "failed", "reason": why or found["problem"]}
    if found["left_behind"]:
        say(row["id"], f"left outside its HEAD, and kept on origin/{entry['branch']}: " + "; ".join(found["left_behind"]))
    report = found["report"]
    judged = verdict(report)
    # What no guard held the session to, and a report alone would hide.
    if not role.writes and work != entry["base"]:
        judged = {"status": "failed", "reason": f"a {row['role']} row commits nothing, and it committed"}
    elif judged["status"] == "done" and role.merges:
        if (cloud.same_files(worktree, entry["base"], work)
                and not re.match(re.escape(cloud.NO_CHANGE) + r"\s*\w", report["summary"].strip())):
            judged = {"status": "failed", "reason": "it reported done, changed nothing, and did not say why nothing was needed"}
        elif not any(c["when"] == "final" for c in report["checks"]):
            judged = {"status": "failed", "reason": "it reported done with no check run on its finished work"}
    return {**out, "report": report, **judged}


class SessionRefused(Exception):
    """A cloud session that cannot be recorded for a row, and why."""


def record_session(manifest, state_dir, row_id, session, failed=None, cost=None):
    """Record the cloud session the orchestrator started for a row, or, with `failed`, that it ended without
    reporting: the runner waiting for it then ends the row, with whatever it had pushed. With `cost`, what an
    ended session cost, which only its record says, after its report: a line of the ledger of its own, whose
    seconds are none, so the row's sums stay right."""
    session = re.sub(r"^(?:https?://.*/)?(?:cse|session)_", "session_", session)  # One session goes by both, and by its link.
    entry = read_state(state_dir).get(row_id, {})
    asked = entry.get("cloud")
    if not asked:
        print(f"{row_id}: waits for no cloud session", file=sys.stderr)
        return 1
    if cost is not None:
        if (not asked.get("closed") or asked.get("cost_usd") is not None or asked.get("session") not in (None, session)
                or session_owner(read_state(state_dir), session) not in (None, row_id)):
            print(f"{row_id}: its session {asked.get('session')} has not ended, has its cost already, or is not {session}",
                  file=sys.stderr)
            return 1
        row = next(r for r in manifest["rows"] if r["id"] == row_id)
        line = {"repo": ledger_repo(manifest), "swarm": manifest["swarm"], "row": row_id, "role": row["role"],
                "session": f"{asked['name']}/cost", "model": recorded_model(row, entry["model"]), "harness": "claude-code",
                "runs_in": "claude-cloud", "seconds": 0, "cost_usd": cost, "status": entry["status"],
                "started": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
        for path in (os.path.join(state_dir, "ledger.jsonl"), ledger.home_ledger()):
            ledger.append(path, line)
        update_row_state(state_dir, row_id, lambda e: {**e, "cost_usd": (e.get("cost_usd") or 0) + cost,
                                                       "cloud": {**e["cloud"], "session": session, "cost_usd": cost}})
        return 0

    def change(state):
        # Checked under the state's lock, against the state as it is then. Raising leaves it as it was.
        current = state[row_id]["cloud"]
        owner, recorded = session_owner(state, session), current.get("session")
        if current.get("closed"):
            raise SessionRefused("its session has ended")
        if owner not in (None, row_id):
            raise SessionRefused(f"{session} is {owner}'s session")
        if recorded not in (None, session):
            raise SessionRefused(f"its session is {recorded}, not {session}")
        state[row_id]["cloud"] = {**current, "session": session, "started": current.get("started") or time.time(),
                                  **({"failed": failed} if failed else {})}
        # Every session the row has had, which none of another row's may be: a writer never checks its own document.
        state[row_id]["sessions"] = sorted({*state[row_id].get("sessions", []), session})

    try:
        update_state(state_dir, change)
    except SessionRefused as why:
        print(f"{row_id}: {why}: nothing recorded", file=sys.stderr)
        return 1
    return 0


def overrule(state_dir, version, by, because):
    """Record that the owner clears one version of a researched document, by its hash. Nothing here can tell that the owner
    said so: it is the word of the session that runs it, and is kept and printed as that."""
    if by != lasso_settings.need("name"):
        why, against = f"only the owner clears it, and `--by` is their name as their settings have it, not {by!r}", []
    elif not because.strip():
        why, against = "`--because` says where and how the owner said so", []
    else:
        why, against = clearing.overrule(state_dir, version, by, because)
    if why:
        print(f"{why}: nothing recorded", file=sys.stderr)
        return 1
    print(f"version {version}, and no other, is cleared of:")
    for line in against:
        print(f"  {flat(line)}")
    print(f"Kept on this session's word that {by} said so: {flat(because)}")
    return 0


def session_owner(state, session):
    """The row that has, or had, this cloud session, or None."""
    return next((i for i, entry in state.items() if session in entry.get("sessions", [])
                 or (entry.get("cloud") or {}).get("session") == session), None)


def ledger_repo(manifest):
    """The manifest's repository as the ledger names it: `owner/name` on GitHub, else its path."""
    return github_name(manifest["repo"]) or manifest["repo"]


def refresh(state, fresh):
    """Bring this process's copy of the state up to what is on disk."""
    state.clear()
    state.update(fresh)


def copy_into_host_worktree(row, manifest, log):
    """Copy into a host row's worktree each of the manifest's `copy` paths that exists in the repository and
    is ignored by git. A container gets none: it would carry ignored files, often secrets, into the sandbox. The
    manifest's `prepare` commands are the lab's, which runs them in the row's sandbox."""
    repo, worktree = manifest["repo"], row["worktree"]
    for path in manifest.get("copy", []):
        source, target = os.path.join(repo, path), os.path.join(worktree, path)
        # A tracked path the worktree has already, and `check` refuses one.
        if (not os.path.exists(source) or os.path.realpath(source) == os.path.realpath(target)
                or git_run(repo, "check-ignore", "-q", path).returncode != 0):
            continue
        os.makedirs(os.path.dirname(target), exist_ok=True)
        if os.path.isdir(source):
            shutil.copytree(source, target, dirs_exist_ok=True)
        else:
            shutil.copy2(source, target)
        log.write(f"copied {path}\n")
    log.flush()


def fix_lines(review):
    """What a fix round is told after its brief: where its earlier work is, and what the review found."""
    return "\n\n# Fix round\n\nYour earlier work is committed on your branch. A review found:\n\n" + review


def escalation_lines(failed):
    """What a row's escalated session is told after its brief: how the session before it ended."""
    return ("\n\n# Second attempt\n\nA session on a cheaper model worked on this row before you and ended "
            f"{failed['status']}: {failed.get('reason') or 'it gave no reason'}. Whatever it committed is on "
            "your branch. Finish the row.")


def escalates(row, outcome, escalated):
    """Whether a session's end starts the row once more on its `escalate` model: it failed or ended partial
    for a reason that is not a limit or a budget (`error_*`), and the row has not been escalated before."""
    return (bool(row.get("escalate")) and not escalated and outcome["status"] in ("failed", "partial")
            and not outcome.get("not_run") and not (outcome.get("reason") or "").startswith("error_"))


def lab_of(row):
    """The lab a row runs in and the adapter it runs on, with the defaults `placement` gives."""
    name, runs_in = placement(row, LABS)
    return LABS[name], runs_in


def row_cap(row):
    """The most one run of a row may spend: its own `budget_usd`, else its role's, held to the owner's `caps.row_usd`."""
    cap, most = row.get("budget_usd", ROLES[row["role"]].budget_usd), lasso_settings.get("caps.row_usd")
    return cap if most is None else min(cap, most)


def held_to(row):
    """The most one run of a row may spend, or 0 for a cloud session, which nothing holds to a cap."""
    return 0 if lab_of(row)[1] == "claude-cloud" else row_cap(row)


def over_wave(manifest, state, starting):
    """Why the rows in `starting` may not run once more within the owner's `caps.wave_usd`, or None. What the
    manifest's rows have spent counts, and the caps of those that run now."""
    wave = lasso_settings.get("caps.wave_usd")
    if wave is None:
        return None
    ids = {row["id"] for row in starting}
    spent = sum(state.get(row["id"], {}).get("cost_usd") or 0 for row in manifest["rows"])
    may = sum(held_to(row) for row in manifest["rows"] if row["id"] not in ids and state.get(row["id"], {}).get("status") == "running")
    may += sum(held_to(row) * (2 if row.get("escalate") and not state.get(row["id"], {}).get("escalated") else 1) for row in starting)
    if spent + may <= wave and (spent < wave or not starting):
        return None
    return (f"the rows have spent ${spent:g} and may spend ${may:g} more, over your settings' caps.wave_usd, {wave:g}: lower "
            "their budget_usd, make two waves of them, or raise the cap")


def settings_problems(manifest, state=None, starting=None):
    """What the owner's settings lack for this manifest's rows, or do not allow them, as lines for `check`. `starting`
    is the rows about to run: without it, those that have not."""
    state = state or {}
    if starting is None:
        starting = [row for row in manifest["rows"] if state.get(row["id"], {}).get("status") in (None, "interrupted")]
    problems, most = [], lasso_settings.get("caps.row_usd")
    for section in sorted({ADAPTERS[r] for r in (lab_of(row)[1] for row in manifest["rows"]) if r in ADAPTERS}):
        for part in ("url", "token"):
            try:
                lasso_settings.need(f"{section}.{part}")
            except lasso_settings.SettingsError as error:
                problems.append(str(error))
    for row in manifest["rows"]:
        if most is not None and row.get("budget_usd", 0) > most:
            problems.append(f"{row['id']}: budget_usd is {row['budget_usd']:g}, over your settings' caps.row_usd, {most:g}")
    over = over_wave(manifest, state, starting)
    return problems + ([over] if over else [])


PAYERS = {"subscription": "Claude plan", "gateway": "API credit"}


def payers_text(rows):
    """Each row's payer and the most the rows may spend on the API credit, for before they start.

    A row on the credit may spend up to its cap, and as much again if it escalates; a row on the plan spends
    none of the credit."""
    lines, credit, on_credit = [], 0.0, []
    for row in rows:
        name, runs_in = placement(row, LABS)
        payer = LABS[name].credentials
        if runs_in == "claude-cloud":
            lines.append(f"{row['id']}: {PAYERS[payer]} ({payer}), a cloud session, no spending cap")
            continue
        cap = row_cap(row)
        lines.append(f"{row['id']}: {PAYERS[payer]} ({payer}), lab {name} on {runs_in}, ${cap:g} cap")
        if payer == "gateway":
            credit += cap * (2 if row.get("escalate") else 1)
            on_credit.append(row["id"])
    lines.append(f"API credit: up to ${credit:g}, for {', '.join(on_credit)}" if on_credit
                 else "API credit: none, every row is on the Claude plan")
    return "\n".join(lines)


def spent_text(manifest, state):
    """What each of the wave's rows ran on and cost, and what the wave spent on the API credit, for `land`."""
    lines, credit = [], 0.0
    for row in manifest["rows"]:
        entry = state.get(row["id"])
        if not entry:
            continue
        auth, cost = entry.get("auth"), entry.get("cost_usd")
        lines.append(f"{row['id']}: {PAYERS.get(auth, auth)} ({auth}), " + ("cost not recorded" if cost is None else f"${cost:.2f}"))
        credit += (cost or 0) if auth == "gateway" else 0
    lines.append(f"API credit spent: ${credit:.2f}" if credit else "API credit spent: none")
    return "\n".join(lines)


def recorded_model(row, model):
    """A session's model as the record has it: with the provider that served it, by its lab's credentials."""
    lab = lab_of(row)[0]
    provider = "claude-code" if lab.sandbox == "session" else PROVIDERS[lab.credentials]
    return f"{provider}/{model.split('/', 1)[-1]}"


def with_sources_script(row, manifest):
    """The row and its manifest with `sources.py` put in its sandbox, and allowed there: no sandbox has the plugin."""
    with open(sources.__file__, encoding="utf-8") as fh:
        copy = f"cat > {SOURCES_COPY} <<'SWARM_SOURCES'\n{fh.read()}SWARM_SOURCES"
    return ({**row, "allow": [*row.get("allow", []), f"Bash(python3 {SOURCES_COPY} *)"]},
            {**manifest, "prepare": [*manifest.get("prepare", []), copy]})


async def run_row(row, manifest, base_dir, state, lock, review=None, escalation=None):
    """Run one session of a row: its first, or with `review`, the review's message, a fix round.
    Every session is a new one, told the row's brief; a fix round's work starts from its branch.
    A row with `escalate` whose session fails is run once more on that model, told what failed
    (`escalation`), and every session after that runs on it too."""
    role = ROLES[row["role"]]
    fixing = review is not None
    state_dir = os.path.join(base_dir, manifest["state_dir"])
    os.makedirs(os.path.join(state_dir, "rows"), exist_ok=True)
    previous = {}
    started = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    head = "".join(git(row["worktree"], "rev-parse", "HEAD")) or None

    def start(current):
        previous.update(current)
        # What a session before this one could not run, and where it was checked, was about its commit.
        current = {k: v for k, v in current.items() if k not in ("not_run", "checked_elsewhere", "lab_status")}
        escalated = escalation is not None or bool(current.get("escalated") and row.get("escalate"))
        return {**current,
                "role": row["role"],
                # The model this session runs on.
                "model": row["escalate"] if escalated else role.model,
                **({"escalated": True} if escalated else {}),
                # An escalated session is the row's second try, not a review's fix round.
                "fix_rounds": current.get("fix_rounds", 0) + (1 if fixing and escalation is None else 0),
                # The commit the row's first session started from, so `clean` can tell a row that committed nothing.
                "start_commit": current.get("start_commit") or head,
                # The commit this session started from: for a checker, the one it checked.
                "session_commit": head,
                "status": "running",
                # A later runner that finds this process gone marks the row interrupted.
                "pid": os.getpid(),
                "started": started}

    async with lock:
        refresh(state, update_row_state(state_dir, row["id"], start))
    escalated = bool(state[row["id"]].get("escalated"))
    model = state[row["id"]]["model"]
    role = dataclasses.replace(role, model=model)
    say(row["id"], f"started ({row['role']}, lab {placement(row, LABS)[0]})" + (" for a fix round" if fixing else "")
        + (f" on {model}, escalated" if escalated else ""))

    # A resumed session pays for its whole history again on every turn: a fresh one is told the brief.
    with open(os.path.join(base_dir, row["brief"]), encoding="utf-8") as fh:
        message = (fh.read() + (fix_lines(review) if fixing else "")
                   + (escalation_lines(escalation) if escalation is not None else ""))
    given, wave = with_sources_script(row, manifest) if role.web else (row, manifest)
    began = time.monotonic()
    with open(os.path.join(state_dir, "rows", f"{row['id']}.log"), "a", encoding="utf-8") as log:
        # A container is not this machine: its worktree is not where it runs. A host row's is.
        if lab_of(row)[0].sandbox == "host":
            await asyncio.to_thread(copy_into_host_worktree, row, manifest, log)
        outcome = (await run_cloud(given, role, message, log, wave, state_dir) if lab_of(row)[0].sandbox == "session"
                   else await run_lab(given, role, message, log, wave))
    # A cloud session outlives its runner, so its time is its own, not this process's.
    seconds = outcome.pop("seconds", None)
    if seconds is None:
        seconds = round(time.monotonic() - began)

    # With its own commit in what it leaves, a session that ends after a later one of its row has started, or ended,
    # never has its verdict saved beside the later one's commit. A cloud session has said its own.
    # Before a container lab gets `web: true`: it starts a row from the tip of the row's branch on GitHub, not from the
    # commit it is sent, and a checker shares its researcher's branch. A fix round that pushes there while the checker
    # starts would have it read a commit other than this one, so a checker needs a branch of its own there first.
    outcome.setdefault("session_commit", head)

    session = outcome["cloud"].get("session") if "cloud" in outcome else outcome.get("session_id")
    # Ownership is checked here without a model, whatever the row reported.
    if role.merges:
        strays = outside_owned(changed_files(row["worktree"], manifest["base"]), row["owns"])
        outcome["outside_owned"] = strays
        if strays and (outcome["status"] == "done" or outcome.get("not_run")):
            outcome.update(status="failed", reason="changed files it does not own")
            outcome.pop("not_run", None)
        unsourced = clearing.source_problems(row["worktree"], manifest["base"], "HEAD") if role.web else []
        if unsourced and (outcome["status"] == "done" or outcome.get("not_run")):
            outcome.update(status="failed", reason=f"{len(unsourced)} problems with its sources: " + "; ".join(unsourced[:10]))
            outcome.pop("not_run", None)
    elif role.web and outcome.get("report"):
        # Kept however the row ended: a refusal stands after it.
        not_cleared = clearing.take_report(state_dir, row["worktree"], manifest["base"], outcome["session_commit"], row["id"],
                                           session, outcome["report"])
        if not_cleared and (outcome["status"] == "done" or outcome.get("not_run")):
            outcome.update(status="failed", reason=not_cleared)
            outcome.pop("not_run", None)
    if role.web and not session and (outcome["status"] == "done" or outcome.get("not_run")):
        outcome.update(status="failed", reason="it reported, and its cloud session was not recorded (`session`), so whether "
                                               "the writer checked its own document cannot be told")
        outcome.pop("not_run", None)
    if role.writes:
        outcome["uncommitted"] = bool(outcome.get("uncommitted") or git(row["worktree"], "status", "--porcelain"))

    report = outcome.pop("report", None)
    if report is not None:
        path = os.path.join(state_dir, "rows", f"{row['id']}.report.json")
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(report, fh, indent=2)
            fh.write("\n")
        outcome["report"] = os.path.relpath(path, base_dir)
    # The ledger has this session's own time and cost; the state has the row's cost so far.
    # One ledger line per session, keyed by `session`: the row's name in the lab, or for a row that never
    # reached the lab, the row and the time the session started.
    repo = ledger_repo(manifest)
    line = {
        "repo": repo,
        "swarm": manifest["swarm"],
        "row": row["id"],
        "session": outcome.get("session_id") or f"{repo}/{manifest['swarm']}/{row['id']}/{started}",
        "role": row["role"],
        "model": recorded_model(row, model),
        # The lab's record keeps the harness as a column.
        "harness": "claude-code" if lab_of(row)[0].sandbox == "session" else "pi",
        "runs_in": lab_of(row)[1],
        "est_hours": row.get("est_hours"),
        "seconds": seconds,
        "turns": outcome.get("turns"),
        "cost_usd": outcome.get("cost_usd"),
        "denials": outcome.get("denials"),
        "status": outcome["status"],
        "started": started,
    }
    for path in (os.path.join(state_dir, "ledger.jsonl"), ledger.home_ledger()):
        ledger.append(path, line)
    # An owner's lab on Cloudflare keeps the one record of every session, from every adapter.
    # Not reaching it changes nothing about the row.
    if lasso_settings.get("lab.url") and not adapter_unset("cloudflare"):
        try:
            posted = await asyncio.to_thread(lab_call, "POST", "/records", line)
        except Exception as error:  # a malformed address, a cut connection: whatever it is, the row's state is still saved
            posted = {"status": "failed", "reason": f"{type(error).__name__}: {error}"}
        if isinstance(posted, dict) and posted.get("status") == "failed":
            say(row["id"], f"the ledger line did not reach the lab: {posted.get('reason')}")
    if previous.get("cost_usd") and outcome.get("cost_usd") is not None:
        outcome["cost_usd"] += previous["cost_usd"]
    outcome["seconds"] = seconds

    def finish(current):
        merged = {**current, **outcome}
        if outcome["status"] == "done":
            merged.pop("reason", None)
        return merged

    async with lock:
        refresh(state, update_row_state(state_dir, row["id"], finish))
    cost = outcome.get("cost_usd")
    say(row["id"], outcome["status"]
        + (f": {outcome['reason']}" if outcome.get("reason") else "")
        + (" over its budget" if outcome.get("over_budget") else "")
        + (" out of time" if outcome.get("out_of_time") else "")
        + (f" (${cost:.2f})" if cost is not None else ""))
    over = escalates(row, outcome, escalated) and over_wave(manifest, state, [row])
    if over:
        say(row["id"], f"is not started once more: {over}")
    elif escalates(row, outcome, escalated):
        say(row["id"], f"starts once more, on {row['escalate']}")
        return await run_row(row, manifest, base_dir, state, lock, review=review, escalation=outcome)
    return outcome["status"]


def swarm_home():
    """The swarm's own folder on this machine, the local lab's: `LAB_LOCAL_HOME`, by default `~/.swarm-lab`."""
    return os.environ.get("LAB_LOCAL_HOME") or os.path.join(os.path.expanduser("~"), ".swarm-lab")


def working_folder(plan):
    """The working folder of the plan document at `plan`: `<swarm home>/plans/<owner>/<name>/<plan name>`, by the
    GitHub repository of the checkout the plan is in. Outside every worktree, so no cleanup of worktrees
    removes a plan's briefs, manifests and state. None when the plan's checkout has
    no GitHub origin."""
    repository = github_name(os.path.dirname(os.path.abspath(plan)))
    if not repository:
        return None
    name = os.path.basename(plan).removeprefix("PLAN-").removesuffix(".md")
    return os.path.join(swarm_home(), "plans", *repository.lower().split("/"), name)


def in_linked_worktree(path):
    """Whether `path` is inside a linked git worktree, one a cleanup of worktrees may remove with all it holds."""
    found = git(path, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir")
    return len(found) == 2 and os.path.realpath(found[0]) != os.path.realpath(found[1])


def checked(path, fixing=None):
    """Load and validate a manifest, including the one-owner-per-file check, for a run of its rows or a fix round of
    the row `fixing`."""
    manifest = load(path)
    base_dir = os.path.dirname(os.path.abspath(path))
    if in_linked_worktree(base_dir):
        raise ManifestError(f"{path} is in a git worktree, which a cleanup of worktrees removes with its briefs and "
                            "state: keep it in the plan's working folder, which `swarm.py folder <plan>` makes")
    validate(manifest, ROLES, LABS, base_dir)
    merging = [r for r in manifest["rows"] if ROLES[r["role"]].merges]
    clashes = overlaps(merging, git(manifest["repo"], "ls-files"))
    if clashes:
        shown = "\n".join(f"{p}: owned by {a} and {b}" for p, a, b in clashes[:20])
        raise ManifestError(f"{len(clashes)} files have two owners:\n{shown}")
    detached = [r["id"] for r in manifest["rows"] if ROLES[r["role"]].writes and os.path.isdir(r["worktree"])
                and git(r["worktree"], "rev-parse", "HEAD") and not git(r["worktree"], "branch", "--show-current")]
    if detached:
        raise ManifestError("worktrees on a detached HEAD, for rows that commit to their branch: "
                            + ", ".join(detached) + ". Put each on its row's branch; a row that only reads is "
                            "put on a branch of its own when it runs")
    tracked = [p for p in manifest.get("copy", []) if git(manifest["repo"], "ls-files", "--", p)]
    if tracked:
        raise ManifestError("copy names paths git tracks, which every worktree has already: " + ", ".join(tracked))
    problems = settings_problems(manifest, read_state(os.path.join(base_dir, manifest["state_dir"])),
                                 [r for r in manifest["rows"] if r["id"] == fixing] if fixing else None)
    if problems:
        raise ManifestError("\n".join(problems))
    return manifest, base_dir


async def run(manifest, base_dir, only):
    rows = [r for r in manifest["rows"] if not only or r["id"] in only]
    state_dir = os.path.join(base_dir, manifest["state_dir"])
    state = mark_interrupted(state_dir)
    lock = asyncio.Lock()
    limit = min(manifest.get("max_parallel", MAX_PARALLEL), MAX_PARALLEL)
    running = {}
    ran = []
    while True:
        for row_id in ready(rows, state, running):
            if len(running) >= limit:
                break
            row = next(r for r in rows if r["id"] == row_id)
            running[row_id] = asyncio.create_task(run_row(row, manifest, base_dir, state, lock))
        if not running:
            break
        done, _ = await asyncio.wait(running.values(), return_when=asyncio.FIRST_COMPLETED)
        for row_id in [i for i, t in running.items() if t in done]:
            ran.append(running.pop(row_id).result())
    for row_id in blocked(rows, state):
        say(row_id, "not started: a row it waits for did not end done")
    if not ran:
        print("No row was started: each already has a state in STATE.json.", file=sys.stderr)
    return 0 if ran and all(s == "done" for s in ran) and not blocked(rows, state) else 1


async def fix(manifest, base_dir, row_id, message_file):
    row = next((r for r in manifest["rows"] if r["id"] == row_id), None)
    state_dir = os.path.join(base_dir, manifest["state_dir"])
    state = mark_interrupted(state_dir)
    entry = state.get(row_id)
    if row is None or entry is None:
        print(f"{row_id}: no such row has run", file=sys.stderr)
        return 2
    if entry.get("status") == "interrupted" and cloud_entry(state_dir, row_id):
        print(f"{row_id}: its cloud session is still open: `run` takes it up again, then fix", file=sys.stderr)
        return 1
    if entry.get("fix_rounds", 0) >= MAX_FIX_ROUNDS:
        print(f"{row_id}: has had {MAX_FIX_ROUNDS} fix rounds. It goes up, with its branch "
              "and the failing evidence.", file=sys.stderr)
        return 1
    with open(message_file, encoding="utf-8") as fh:
        review = fh.read()
    status = await run_row(row, manifest, base_dir, state, asyncio.Lock(), review=review)
    return 0 if status == "done" else 1


def record_checked(manifest, state_dir, row_id, command, where, commit):
    """Record that `command`, a final check the row's sandbox could not run, passed on `where` at `commit`,
    the commit the row's worktree is at. Once each of the row's `not_run` checks has passed elsewhere at
    that commit, the row is `done`, with `lab_status` keeping what the lab said. Each record is a line of
    the ledger too. A check that ran and failed is never one of these: it failed the row already."""
    row = next((r for r in manifest["rows"] if r["id"] == row_id), None)
    entry = read_state(state_dir).get(row_id)
    if row is None or entry is None:
        print(f"{row_id}: no such row has run", file=sys.stderr)
        return 2
    if row.get("role") == "checker":
        print(f"{row_id}: a claim its checker could not open is cleared by a checker only: give the claim another source, "
              "or drop it, in a fix round of its researcher, and check again, or the owner clears that version (`overrule`)", file=sys.stderr)
        return 1
    not_run = entry.get("not_run") or []
    if not not_run:
        print(f"{row_id}: ended {entry.get('status')} with no check its sandbox could not run; "
              "only such a check can pass elsewhere", file=sys.stderr)
        return 1
    if command not in not_run:
        print(f"{row_id}: `{command}` is not one of the checks its sandbox could not run: "
              + "; ".join(f"`{flat(c)}`" for c in not_run), file=sys.stderr)
        return 1
    head = "".join(git(row["worktree"], "rev-parse", "HEAD"))
    named = "".join(git(row["worktree"], "rev-parse", "--verify", "--quiet", f"{commit}^{{commit}}"))
    if not head or named != head:
        print(f"{row_id}: {commit} is not the commit its worktree is at ({head[:12] or 'none'}): "
              "run the check there", file=sys.stderr)
        return 1
    record = {"command": command, "where": where, "commit": head}

    def change(current):
        found = [c for c in current.get("checked_elsewhere", []) if c["command"] != command] + [record]
        updated = {**current, "checked_elsewhere": found}
        if {c["command"] for c in found if c["commit"] == head} >= set(not_run):
            updated.update(status="done", lab_status=current.get("lab_status") or current.get("status"))
            updated.pop("reason", None)
        return updated

    saved = update_row_state(state_dir, row_id, change)[row_id]
    repo = ledger_repo(manifest)
    line = {"repo": repo, "swarm": manifest["swarm"], "row": row_id, "role": row["role"],
            "session": saved.get("session_id"), "status": saved["status"], "checked": record,
            "started": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    for path in (os.path.join(state_dir, "ledger.jsonl"), ledger.home_ledger()):
        ledger.append(path, line)
    left = [c for c in not_run if c not in {x["command"] for x in saved["checked_elsewhere"]}]
    print(f"{row_id}: `{flat(command)}` passed on {where} at {head[:12]}; "
          + (f"the row is done (the lab said {saved['lab_status']})" if saved["status"] == "done"
             else "still to check elsewhere: " + "; ".join(f"`{flat(c)}`" for c in left)))
    return 0


def state_dir_of(manifest_path, manifest):
    return os.path.join(os.path.dirname(os.path.abspath(manifest_path)), manifest["state_dir"])


def last_tool(log_path):
    """The last tool call a row's log records, without its `tool ` prefix, or its WAITING line while the
    row waits to start in a full lab; or ""."""
    found = ""
    if os.path.isfile(log_path):
        with open(log_path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("tool "):
                    found = line[5:].rstrip("\n")
                elif line.startswith(WAITING):
                    found = line.rstrip("\n")
    return found


def clock(seconds):
    return f"{seconds // 3600}:{seconds % 3600 // 60:02d}:{seconds % 60:02d}"


def elapsed(entry, now):
    """A running row's time since it started; any other row's last session's seconds. "-" when unknown."""
    if entry.get("status") == "running":
        try:
            started = datetime.datetime.strptime(entry["started"], "%Y-%m-%dT%H:%M:%S%z").timestamp()
        except (KeyError, TypeError, ValueError):
            return "-"
        return clock(max(0, int(now - started)))
    return clock(int(entry["seconds"])) if isinstance(entry.get("seconds"), (int, float)) else "-"


def status_text(manifest, state, state_dir, now, width=120):
    """One line per row of the manifest: id, role, status, elapsed, cost, denials and its last tool call,
    cut so the line fits `width`. A row with no state is `waiting`."""
    rows = manifest["rows"]
    id_width = max([len("ROW"), *(len(r["id"]) for r in rows)])
    role_width = max([len("ROLE"), *(len(r["role"]) for r in rows)])

    def line(row_id, role, status, spent, cost, denials, tool):
        return f"{row_id:<{id_width}}  {role:<{role_width}}  {status:<11}  {spent:>8}  {cost:>7}  {denials:>7}  {tool}"

    out = [line("ROW", "ROLE", "STATUS", "ELAPSED", "COST", "DENIALS", "LAST TOOL CALL")]
    for row in rows:
        entry = state.get(row["id"])
        if entry is None:
            out.append(line(row["id"], row["role"], "waiting", "-", "-", "-", "").rstrip())
            continue
        cost = entry.get("cost_usd")
        denials = entry.get("denials")
        head = line(row["id"], row["role"], entry.get("status", "?"), elapsed(entry, now),
                    "-" if cost is None else f"${cost:.2f}", "-" if denials is None else str(denials), "")
        tool = flat(last_tool(os.path.join(state_dir, "rows", f"{row['id']}.log")))
        room = max(10, width - len(head))
        out.append((head + (tool if len(tool) <= room else tool[:room - 1] + "…")).rstrip())
    return "\n".join(out) + "\n"


def status(manifest, state_dir, watch):
    """Print the wave's status table; with `watch`, redraw it every two seconds until no row is running."""
    while True:
        state = mark_interrupted(state_dir)
        text = status_text(manifest, state, state_dir, time.time(), shutil.get_terminal_size().columns)
        waiting = kept_asks.open_text(kept_asks.read(state_dir))
        text += f"\n{waiting}\n" if waiting else ""
        print(("\033[H\033[2J" if watch else "") + text, end="", flush=True)
        if not watch or not any(state.get(r["id"], {}).get("status") == "running" for r in manifest["rows"]):
            return 0
        time.sleep(2)


def worktrees(repo):
    """The repository's worktrees by real path, each with its branch (None when detached), and the main one's path."""
    found, path, main = {}, None, None
    for text in git(repo, "worktree", "list", "--porcelain"):
        if text.startswith("worktree "):
            path = os.path.realpath(text[len("worktree "):])
            found[path] = None
            main = main or path
        elif text.startswith("branch refs/heads/"):
            found[path] = text[len("branch refs/heads/"):]
    return found, main


def origin_default(repo):
    """The name of the branch origin's HEAD points at, or None."""
    for text in git(repo, "ls-remote", "--symref", "origin", "HEAD"):
        if text.startswith("ref: refs/heads/"):
            return text[len("ref: refs/heads/"):].split("\t")[0]
    return None


def git_run(cwd, *args):
    """A git command whose exit code and error text the caller reads."""
    return subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True)


def plan_open(manifest_path):
    """Why the plan of the manifest at `manifest_path` is not over, or None. Its manifests are the ones in
    the manifest's folder, the plan's working folder. It is open while one of their rows is `running` or
    ended other than `done` (`failed`, `partial`, `blocked`, `interrupted`), or a gate, a manifest whose
    rows all only read, has a row that has not run: each of those still needs its worktrees."""
    for path in sorted(glob.glob(os.path.join(os.path.dirname(os.path.abspath(manifest_path)), "*.json"))):
        try:
            other = load(path)
        except (OSError, ValueError):
            continue
        if not (isinstance(other, dict) and isinstance(other.get("rows"), list) and other.get("state_dir")):
            continue
        state = mark_interrupted(state_dir_of(path, other))
        gate = all(ROLES.get(r.get("role")) and not ROLES[r["role"]].writes for r in other["rows"])
        for row in other["rows"]:
            status = state.get(row.get("id"), {}).get("status")
            name = f"{os.path.basename(path)} row {row.get('id')}"
            if status is None and gate:
                return f"{name}, a gate's, has not run"
            if status not in (None, "done"):
                return f"{name} is {status}"
    return None


def landing_branch(repo, base):
    """The branch of origin a swarm lands into: its manifest's `base` when that names one of origin's branches
    (`origin/preview`, `preview`), else origin's default branch, or None."""
    name = base.removeprefix("refs/remotes/").removeprefix("origin/") if isinstance(base, str) else ""
    if name and git_run(repo, "rev-parse", "--verify", "--quiet", f"refs/remotes/origin/{name}").returncode == 0:
        return name
    return origin_default(repo)


def clean(manifest, state_dir, manifest_path):
    """Remove the worktree and local branch of each row whose branch is merged into the branch the swarm
    lands into (its `base` on origin, else origin's default) and whose worktree is clean, unless the plan
    is still open. Print each row kept, with the reason. Never forces a removal."""
    still = plan_open(manifest_path)
    if still:
        print(f"removed nothing: the plan is not over ({still}). A gate waiting on the owner or a row to fix still "
              "needs its worktrees; finish it, or drop the row from its manifest.", file=sys.stderr)
        return 1
    repo = manifest["repo"]
    fetched = git_run(repo, "fetch", "--quiet", "origin")
    default = landing_branch(repo, manifest.get("base")) if fetched.returncode == 0 else None
    if not default:
        print(f"could not read the branch the swarm lands into: {fetched.stderr.strip()[:200] or 'origin has no HEAD'}",
              file=sys.stderr)
        return 1
    target = f"refs/remotes/origin/{default}"
    state = mark_interrupted(state_dir)
    trees, main = worktrees(repo)
    for row in manifest["rows"]:
        path = row["worktree"]
        real = os.path.realpath(path)

        def kept(reason):
            print(f"kept {row['id']}: {path}: {reason}")

        entry = state.get(row["id"])
        if real not in trees:
            print(f"{row['id']}: no worktree at {path}")
            continue
        if entry is None:
            kept("not started")
            continue
        if real == main:
            kept("it is the repository's main checkout")
            continue
        if git(path, "status", "--porcelain"):
            kept("it has uncommitted changes")
            continue
        branch = trees[real]
        if branch is None:
            head = "".join(git(path, "rev-parse", "HEAD"))
            if not git(repo, "for-each-ref", "--contains", head, "refs/heads", "refs/remotes"):
                kept(f"it is detached at {head[:10]}, a commit on no branch")
                continue
        else:
            # A branch with no commits of its own is an ancestor of every later default branch, so it would
            # read as merged. Its commits are counted from where the row started: `base` is often a moving
            # branch that already holds the landed ones.
            start = entry.get("start_commit")
            if not start:
                kept("the commit it started from is not recorded")
                continue
            own = git(repo, "rev-list", "--count", f"{start}..{branch}")
            if not own:
                kept(f"could not count its commits since {start[:10]}")
                continue
            if own == ["0"]:
                kept("no commits of its own")
                continue
            if git_run(repo, "merge-base", "--is-ancestor", branch, target).returncode != 0:
                kept(f"its branch {branch} is not merged into origin/{default}")
                continue
        removed = git_run(repo, "worktree", "remove", path)
        if removed.returncode != 0:
            kept(f"git would not remove it: {removed.stderr.strip()[:200]}")
            continue
        # Merged into the branch the swarm lands into, checked above; -d would ask only about the local checkout's branch.
        if branch and git_run(repo, "branch", "-D", branch).returncode != 0:
            print(f"removed {row['id']}: {path}, and could not delete its branch {branch}")
            continue
        print(f"removed {row['id']}: {path}" + (f" and its branch {branch}" if branch else " (detached)"))
    return 0


def wave_name(manifest_path):
    return os.path.basename(manifest_path).removesuffix(".json")


def plan_name(manifest):
    return os.path.basename(manifest["plan"]).removeprefix("PLAN-").removesuffix(".md")


def wave_branch(manifest, manifest_path):
    """The branch `stack` merges the wave's rows into and `land` lands: `swarm/<plan>-<wave>`."""
    return f"swarm/{plan_name(manifest)}-{wave_name(manifest_path)}"


class PlanKeyError(Exception):
    """The manifest's GitHub repository could not be found, so Lasso has no key for its plan."""


def lasso_repo(manifest):
    """The manifest's repository on GitHub, `owner/name`, lowercase: from its `repo` checkout, or when that is
    gone, from any of its rows' worktrees. Never a path: a plan keyed by a folder is a stray plan in Lasso.
    Raises PlanKeyError when no checkout names a GitHub origin."""
    for path in (manifest["repo"], *(r.get("worktree") for r in manifest.get("rows", []))):
        if path and os.path.isdir(path):
            name = github_name(path)
            if name:
                return name.lower()
    raise PlanKeyError(f"no GitHub repository found for the plan: {manifest['repo']} and its rows' worktrees "
                       "are gone or have no github.com origin. Run it where the repository is checked out.")


def plan_key(manifest):
    """Lasso's key for the manifest's plan: `<owner>/<repo>/<plan name>`, lowercase."""
    return f"{lasso_repo(manifest)}/{plan_name(manifest)}".lower()


def state_manifests(state_dir):
    """Each manifest beside `state_dir` (a `*.json` in its parent with a `rows` list) whose state folder it is,
    as (path, manifest), in the order of their names: a wave's, a review's, a gate's."""
    found = []
    for path in sorted(glob.glob(os.path.join(os.path.dirname(state_dir), "*.json"))):
        try:
            manifest = load(path)
        except (OSError, ValueError):
            continue
        if (isinstance(manifest, dict) and isinstance(manifest.get("rows"), list) and manifest.get("state_dir")
                and os.path.realpath(state_dir_of(path, manifest)) == state_dir):
            found.append((path, manifest))
    return found


def row_report(state_dir, row_id):
    """The report a row wrote, or {}."""
    try:
        report = load(os.path.join(state_dir, "rows", f"{row_id}.report.json"))
    except (OSError, ValueError):
        return {}
    return report if isinstance(report, dict) else {}


def row_units(manifest, key, wave, state, state_dir):
    """What one manifest's rows are in Lasso: a unit per row with a state, the JSON `lasso.py unit` is given on stdin.
    `key` is the plan's, from `plan_key`."""
    units = []
    for row in manifest["rows"]:
        if row["id"] not in state:
            continue
        entry = state[row["id"]]
        status = entry.get("status", "")
        report = row_report(state_dir, row["id"])
        summary = report.get("summary")
        first = summary.strip().splitlines()[0] if isinstance(summary, str) and summary.strip() else ""
        pulls = [u for u in (entry.get("pulls") or []) if isinstance(u, str)]
        for candidate in (entry.get("pr"), entry.get("pr_url"), report.get("pr"), report.get("pr_url")):
            if isinstance(candidate, str) and candidate.startswith("http") and candidate not in pulls:
                pulls.append(candidate)
        units.append({
            "key": f"{key}/{row['id'].lower()}",
            "plan": key,
            "wave": wave,
            "title": f"{row['id']}: {row['role']}",
            "state": "working" if status == "running" else "done" if status == "done" else "failed",
            "host": "local",
            "attempts": 1 + entry.get("fix_rounds", 0),
            "last_line": (entry.get("reason") or first)[:500],
            "pulls": pulls,
        })
    return units


GATE_SUMMARY = ("{wave} is done and left you what follows to check. \"Checked, carry on\" wakes the orchestrator, which goes on "
                "with the plan. \"Something failed\" wakes it to start a fix round, within the caps the plan agreed. Neither "
                "answer passes the orchestrator's own permission check: a merge to production still needs your yes typed there, "
                "or a standing rule.\n\n")


FAILED = 1  # The place of "Something failed" among a gate's options.


def gate_ask(manifest, key, wave, state, state_dir):
    """The ask of a gate that waits on the owner, the JSON `lasso.py ask` is given on stdin: a decision, since only its
    answer wakes the session that waits for it. None when the manifest is no gate (a row of it writes), a row still
    runs, or no `done` row left blockers. Its key names the look, which is the sessions that left them: a row that runs
    again leaves a second look, with a key of its own, since Lasso refuses a key that has been answered."""
    if not all(row["role"] in ROLES and not ROLES[row["role"]].writes for row in manifest["rows"]):
        return None
    if any(state.get(row["id"], {}).get("status") == "running" for row in manifest["rows"]):
        return None
    look, blockers = [], []
    for row in manifest["rows"]:
        entry = state.get(row["id"], {})
        left = [b for b in row_report(state_dir, row["id"]).get("blockers", []) if isinstance(b, str)]
        if entry.get("status") == "done" and left:
            look.append([row["id"], entry.get("started")])
            blockers += left
    if not blockers:
        return None
    return {
        "key": f"{gate_key(key, wave)}-{hashlib.sha256(json.dumps(look).encode()).hexdigest()[:8]}",
        "stated_name": "Swarm runner",
        "on": {"plan": key, "wave": wave},
        "type": "decision",
        "kind": "gate",
        "question": f"Check what {wave} left for you",
        "summary": (GATE_SUMMARY.format(wave=wave) + "\n".join(blockers))[:2000],
        "options": [{"label": "Checked, carry on", "detail": f"The orchestrator goes on to what follows {wave}."},
                    {"label": "Something failed",
                     "detail": "Say what in a note. The orchestrator starts a fix round, within the plan's caps."}],
        "recommended": 0,
        "why": "The swarm waits here until you answer.",
        "risk": "med",
        "undo": "easy",
        "where": "desk",
        "minutes": 10,
    }


def gate_key(key, wave):
    """What the key of every ask the runner files for a gate starts with."""
    return f"{key}/{wave}/for-owner"


PLAN_FIELDS = ("key", "repo", "title", "owner", "priority", "rank", "outcome", "why_now", "link",
               "doc", "landing", "due", "est_agent_hours", "agent_hours", "attachments", "prompt")


def plan_summary(manifest):
    """The first paragraph under the plan document's `## Goal` heading, its lines joined by spaces and cut to
    2000 characters, or None when the document cannot be read or has no Goal paragraph."""
    try:
        with open(os.path.join(manifest["repo"], manifest["plan"]), encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    except (OSError, ValueError, KeyError, TypeError):
        return None
    start = next((i + 1 for i, line in enumerate(lines) if re.fullmatch(r"##\s+Goal\s*", line, re.I)), None)
    if start is None:
        return None
    paragraph = []
    for line in lines[start:]:
        if line.startswith("#"):
            break
        if not line.strip():
            if paragraph:
                break
            continue
        paragraph.append(line.strip())
    return " ".join(paragraph)[:2000] or None


def plan_request(manifest, key, existing, waves, doc=None):
    """The `plan` body that puts `waves` on a plan and keeps what the plan holds. It sends no stage for a
    plan Lasso holds, since a stage sent moves the plan. `existing` is the plan as Lasso holds it, or None. A wave is a name, and keeps the gate of
    the one of its name the plan had: Lasso works out its state from its units. The plan's `summary` is its document's goal; a numeric `priority` is not sent."""
    gates = {w["name"]: w["gate"] for w in (existing or {}).get("waves", []) if "gate" in w}
    waves = [{**w, **({"gate": gates[w["name"]]} if w["name"] in gates else {})} for w in waves]
    if existing is None:
        body = {"key": key, "repo": key.rsplit("/", 1)[0], "title": plan_name(manifest), "stage": "building", "waves": waves}
    else:
        kept = {f: existing[f] for f in PLAN_FIELDS if existing.get(f) is not None
                and not (f == "priority" and isinstance(existing[f], (int, float)))}
        body = {**kept, "key": key, "waves": waves}
    summary = plan_summary(manifest)
    if summary:
        body = {**body, "summary": summary}
    if doc:
        body = {**body, "doc": doc}
    return body


def lasso_script():
    """The path of this plugin's own scripts/lasso.py."""
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "scripts", "lasso.py")


def wait_line(key):
    """What the orchestrator does to be woken by the next answer on the plan `key`."""
    wait = os.path.normpath(os.path.join(os.path.dirname(lasso_script()), "lasso_wait.py"))
    return ("This plan waits on the owner. Unless your watch on it runs already, start it in the background; it ends, and wakes "
            f"you, when they answer:\n  python3 \"{wait}\" --plan {key}")


def lasso_call(script, *argv, body=None, raw=None):
    """Run one `lasso.py` command, given `body` as JSON or `raw` bytes on stdin, and return what it prints: its answer
    and what it said on stderr."""
    given = raw if raw is not None else None if body is None else json.dumps(body).encode()
    try:
        done = subprocess.run([sys.executable, script, *argv], input=given, capture_output=True, timeout=120)
    except (OSError, subprocess.SubprocessError) as error:
        return "", f"{type(error).__name__}"
    return tuple(out.decode("utf-8", errors="replace").strip() for out in (done.stdout, done.stderr))


def lasso_answer(script, *argv):
    """The JSON object a `lasso.py` read prints, or None."""
    try:
        found = json.loads(lasso_call(script, *argv)[0])
    except ValueError:
        return None
    return found if isinstance(found, dict) else None


def lasso_write(script, command, key, *argv, body):
    """Send one write about `key`. True when Lasso answered it; else what `lasso.py` said of it is printed. It
    says nothing of a Lasso it could not reach."""
    answer, said = lasso_call(script, command, *argv, body=body)
    if answer:
        return True
    why = flat(said).removeprefix("lasso.py: ") or "lasso.py gave no reason: it could not reach Lasso"
    print(f"Lasso: not sent: {command} {key}: {why}", file=sys.stderr)
    return False


class LassoReadError(Exception):
    """Lasso did not say whether it holds the plan."""


def held_plan(script, key):
    """The plan `key` as Lasso holds it, with its units and dispatches (`{"plan", "units", "dispatches", ...}`), or None
    when Lasso says it holds none. LassoReadError when it says neither.

    `lasso.py read` prints nothing both for no such plan and for a failure, so an empty read is settled by `session`,
    which always answers when Lasso does: its `plan` is the one named, or null. The branch and session it is asked
    about are no real ones (a branch has no space), so no unit of another plan answers in its place."""
    detail = lasso_answer(script, "read", "--plan", key)
    if detail and isinstance(detail.get("plan"), dict):
        return detail
    nobody = "swarm.py lasso"
    view = lasso_answer(script, "session", "--repo", key.rsplit("/", 1)[0], "--branch", nobody, "--session", nobody, "--plan", key)
    if view is None or "plan" not in view or view["plan"] is not None:
        raise LassoReadError(f"the plan {key} could not be read, so nothing was sent. "
                             "Run it again, unless this machine has no Lasso credential: then it cannot work here.")
    return None


def upload_plan_doc(script, manifest, key):
    """Uploads the plan markdown doc to Lasso R2 when present on disk, returning the `doc` object or None."""
    plan_rel = manifest.get("plan")
    repo_dir = manifest.get("repo")
    if not plan_rel or not repo_dir:
        return None
    full = os.path.join(repo_dir, plan_rel)
    if not os.path.isfile(full):
        return None
    try:
        with open(full, "rb") as fh:
            raw = fh.read()
    except OSError:
        return None
    if not raw.strip():
        return None
    doc_key = f"{key}/plan.md"
    lasso_call(script, "attach", "--key", doc_key, "--type", "text/markdown", raw=raw)
    return {"key": doc_key, "path": plan_rel}


def send_units(script, units, held):
    """Send the rows' units, and return how many Lasso took and whether it took all it was sent.

    Lasso cancels an answer that waits on a unit when the unit is put as `done` after it. So a done row is not put
    again when Lasso holds it as it is, and is put as `idle`, saying what it waits for, while an answer on it waits to
    be picked up. A permission answer holds nothing: the session it was for has ended with the row."""
    olds = {u.get("key"): u for u in held.get("units", [])}
    waiting = {d.get("unit") for d in held.get("dispatches", []) if d.get("status") == "pending" and d.get("kind") != "permission"}
    taken, whole = 0, True
    for unit in units:
        old = olds.get(unit["key"])
        if unit["state"] == "done" and old is not None and {**old, **unit} == old:
            continue
        if unit["state"] == "done" and unit["key"] in waiting:
            print(f"Lasso: {unit['key']} is sent as idle, though it is done: an answer of the owner's on it is not picked up yet. "
                  "Once you have acted on it, run this again.")
            unit = {**unit, "state": "idle", "last_line": f"Done. The owner's answer on it is not picked up yet. {unit['last_line']}"[:500]}
        if lasso_write(script, "unit", unit["key"], body=unit):
            taken += 1
        else:
            whole = False
    return taken, whole


def plan_asks(script, key):
    """The asks of the plan `key` as Lasso holds them; none when they can't be read."""
    return [a for a in (lasso_answer(script, "asks", "--plan", key) or {}).get("asks", []) if isinstance(a, dict)]


def failed_rows(gates, asks, key):
    """The unit of each row whose gate the owner answered "Something failed", with what Lasso shows of it. Its session ended
    `done`, but a gate they failed has not passed, and Lasso takes a wave with an answered gate and done rows as done. It
    holds for the look they answered: `gates` are the gates' asks as they stand, and a row that ran again makes another."""
    failed = {}
    for rows, ask in gates:
        now = next((a for a in asks if ask and a.get("key") == ask["key"]), None)
        if now and now.get("status") in ("answered", "done") and now.get("answer") == FAILED:
            line = f"The owner: something failed. {flat(now.get('note') or '')}".strip()[:500]
            failed.update({f"{key}/{row.lower()}": {"state": "failed", "last_line": line} for row in rows})
    return failed


def tell_answer(about, ask):
    """Print the owner's answer to an ask that is not closed yet as carried out."""
    options, chosen = ask.get("options") or [], ask.get("answer")
    said = f'"{options[chosen]["label"]}"' if isinstance(chosen, int) and chosen < len(options) else "in their own words"
    note = f" (note: {flat(ask['note'])})" if ask.get("note") else ""
    print(f"Lasso: {about}: the owner answered {said}{note}. Unless it is done or started already, act on it, then close {ask['key']} as done.")


def send_gate(script, key, wave, ask, over, asks):
    """File a gate's `ask`, unless Lasso holds this look's already, and drop the asks of its earlier looks. An answer
    not yet closed as carried out is printed. `ask` is None when the gate asks nothing, and `over` says whether it is
    done; `asks` are the plan's as Lasso holds them. Returns (asks sent, whether Lasso took all, whether one waits)."""
    now = next((a for a in asks if ask and a.get("key") == ask["key"]), None)
    sent = bool(ask and now is None and lasso_write(script, "ask", ask["key"], body=ask))
    whole = not ask or now is not None or sent
    waits = sent or bool(now and now.get("status") in ("open", "snoozed"))
    if now and now.get("status") == "answered":
        tell_answer(wave, now)
    if (now is not None or sent) if ask else over:
        for old in asks:
            if (old.get("status") in ("open", "snoozed") and old["key"].startswith(gate_key(key, wave))
                    and (ask is None or old["key"] != ask["key"])):
                whole = lasso_write(script, "close", old["key"], "--key", old["key"],
                                    body={"status": "dropped", "reason": f"{wave} was looked at again"}) and whole
    return int(sent), whole, waits


def keep_asks(state_dir):
    """What `lasso` does for an owner without one: file each gate's ask in the state folder's `asks.json` and print
    every ask that has no answer, for the orchestrator to put in its reply."""
    state_dir = os.path.realpath(state_dir)
    state, asks = mark_interrupted(state_dir), kept_asks.read(state_dir)
    for path, manifest in state_manifests(state_dir):
        key, wave = plan_name(manifest), wave_name(path)
        if not any(state.get(row["id"], {}).get("status") == "running" for row in manifest["rows"]):
            kept_asks.keep_gate(asks, gate_ask(manifest, key, wave, state, state_dir), gate_key(key, wave))
    kept_asks.write(state_dir, asks)
    waiting = kept_asks.open_text(asks)
    print(waiting + "\nPut each to the owner in your reply, whole. Once they answer, record it: "
          "swarm.py answer <state folder> <key> <their answer>" if waiting else "Nothing waits on the owner.")
    return 0


def keep_ask(state_dir, key, question=None, answer=None):
    """Add an ask to `asks.json`, or record the owner's answer to one."""
    if lasso_settings.has_lasso():
        print("the owner has a Lasso, which holds their asks: file it there, with the lasso:ask skill", file=sys.stderr)
        return 1
    asks = kept_asks.read(state_dir)
    if question is not None:
        if "answer" in asks.get(key, {}):
            print(f"{key} is answered already ({flat(asks[key]['answer'])}): give a new question a key of its own", file=sys.stderr)
            return 1
        asks[key] = {"question": question}
    elif key not in asks:
        print(f"no ask {key}: " + (", ".join(asks) or "none is kept here"), file=sys.stderr)
        return 1
    else:
        asks[key]["answer"] = answer
    kept_asks.write(state_dir, asks)
    return 0


def lasso(state_dir):
    """Write the swarm of `state_dir` to Lasso: the plan with a wave per manifest beside it, then each manifest's
    units, then the gates' asks. Exits 1 when Lasso did not take a write, each said on stderr.

    The asks are read again after the units are put, so an answer that putting a unit cancelled is still seen here."""
    script = lasso_script()
    state_dir = os.path.realpath(state_dir)
    state = mark_interrupted(state_dir)
    manifests = state_manifests(state_dir)
    if not manifests:
        print(f"Lasso was not written: no manifest keeps its state in {state_dir}.")
        return 0
    first_manifest = manifests[0][1]
    try:
        key = plan_key(first_manifest)
        held = held_plan(script, key) or {}
    except (PlanKeyError, LassoReadError) as error:
        print(f"Lasso was not written: {error}", file=sys.stderr)
        return 1
    doc = upload_plan_doc(script, first_manifest, key)
    waves = [{"name": wave_name(path)} for path, _ in manifests]
    if not lasso_write(script, "plan", key, body=plan_request(first_manifest, key, held.get("plan"), waves, doc=doc)):
        return 1
    gates = {path: gate_ask(manifest, key, wave_name(path), state, state_dir) for path, manifest in manifests}
    by_rows = [([row["id"] for row in manifest["rows"]], gates[path]) for path, manifest in manifests]
    units = [u for path, manifest in manifests for u in row_units(manifest, key, wave_name(path), state, state_dir)]
    failed = failed_rows(by_rows, plan_asks(script, key), key)
    taken, whole = send_units(script, [{**u, **failed.get(u["key"], {})} for u in units], held)
    asks = plan_asks(script, key)
    late = {k: v for k, v in failed_rows(by_rows, asks, key).items() if k not in failed}
    if late:  # They answered while the units were put.
        whole = send_units(script, [{**u, **late[u["key"]]} for u in units if u["key"] in late], held)[1] and whole
    looks = {ask["key"] for ask in gates.values() if ask}
    # An answer waits for the watch, unless it is to a look printed below.
    waits = any(d.get("status") == "pending" and d.get("ask") not in looks for d in held.get("dispatches", []))
    waits = waits or any(a.get("status") == "open" and a.get("type") == "decision" and "/for-owner" not in a["key"] for a in asks)
    # What a watch on this plan took, for a session that may have ended before acting on it.
    took = {d.get("ask") for d in held.get("dispatches", []) if str(d.get("claimed_by")).startswith("plan watch ")}
    for ask in asks:
        if ask.get("status") == "answered" and ask["key"] in took - looks:
            tell_answer(ask["key"].removeprefix(f"{key}/"), ask)
    filed = 0
    for path, manifest in manifests:
        over = all(state.get(row["id"], {}).get("status") == "done" for row in manifest["rows"])
        sent, all_taken, waiting = send_gate(script, key, wave_name(path), gates[path], over, asks)
        filed, whole, waits = filed + sent, whole and all_taken, waits or waiting
    print(f"Lasso: sent the plan {key} with {len(waves)} waves, {taken} units and {filed} asks.")
    if waits:
        print(wait_line(key))
    return 0 if whole else 1


def print_roles():
    print("A role runs where its row says: in a lab, or as a Claude Code cloud session.")
    for name, role in ROLES.items():
        model = role.model.split("/")[-1] + (f", {role.effort} effort" if role.effort else "")
        kind = "builds and lands" if role.merges else "writes, thrown away" if role.writes else "read-only"
        print(f"{name:16} {model:32} {kind}, ${role.budget_usd:g} cap")


def print_labs():
    for name, lab in LABS.items():
        size = lab.size or "-"
        hosts = ", ".join(lab.hosts) or {"host": "the machine's own network", "session": "its cloud environment's network"
                                         }.get(lab.sandbox, "GitHub only")
        env = f", env: {', '.join(lab.env)}" if lab.env else ""
        web = ", reads web pages" if lab.web else ""
        print(f"{name:12} {lab.sandbox:10} {lab.credentials:13} {size:11} {hosts}{env}{web}")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    setup_parser = sub.add_parser("setup")
    setup_parser.add_argument("repo", nargs="?", default=".")
    setup_parser.add_argument("--name", help="what the owner is called")
    setup_parser.add_argument("--runs-in", choices=lasso_settings.RUNS_IN, help="where rows run by default (default: claude-cloud)")
    sub.add_parser("roles")
    sub.add_parser("labs")
    sub.add_parser("check").add_argument("manifest")
    run_parser = sub.add_parser("run")
    run_parser.add_argument("manifest")
    run_parser.add_argument("--only", nargs="+", default=[])
    fix_parser = sub.add_parser("fix")
    fix_parser.add_argument("manifest")
    fix_parser.add_argument("row")
    fix_parser.add_argument("message_file")
    session_parser = sub.add_parser("session")
    session_parser.add_argument("manifest")
    session_parser.add_argument("row")
    session_parser.add_argument("session_id")
    ended = session_parser.add_mutually_exclusive_group()
    ended.add_argument("--failed", metavar="REASON", help="it ended without reporting, and why")
    ended.add_argument("--cost", type=float, metavar="USD", help="once its row ended: the usage.cost_usd that archiving it answers with")
    sub.add_parser("estimate").add_argument("--repo")
    sub.add_parser("record").add_argument("manifest")
    status_parser = sub.add_parser("status")
    status_parser.add_argument("manifest")
    status_parser.add_argument("--watch", action="store_true")
    sub.add_parser("clean").add_argument("manifest")
    sub.add_parser("folder").add_argument("plan")
    sub.add_parser("lasso").add_argument("state_dir")
    for name, given in (("ask", "question"), ("answer", "answer")):
        ask_parser = sub.add_parser(name)
        ask_parser.add_argument("state_dir")
        ask_parser.add_argument("key")
        ask_parser.add_argument(given)
    items_parser = sub.add_parser("items")
    items_parser.add_argument("plan")
    items_parser.add_argument("numbers", nargs="+")
    sub.add_parser("lint-plan").add_argument("plan")
    sub.add_parser("ci-commands").add_argument("repo")
    sweep_parser = sub.add_parser("sweep-plan")
    sweep_parser.add_argument("plan")
    sweep_parser.add_argument("repo")
    checked_parser = sub.add_parser("checked")
    checked_parser.add_argument("manifest")
    checked_parser.add_argument("row")
    checked_parser.add_argument("check", help="the command, as the row's report wrote it")
    checked_parser.add_argument("--where", required=True, choices=["local", "ci"])
    checked_parser.add_argument("--commit", required=True, help="the commit the check passed on: the row's worktree's")
    overrule_parser = sub.add_parser("overrule")
    overrule_parser.add_argument("manifest")
    overrule_parser.add_argument("version", help="the document's version, as the reason not to land names it")
    overrule_parser.add_argument("--by", required=True, metavar="NAME", help="the owner's name: only on their own word")
    overrule_parser.add_argument("--because", required=True, metavar="WORDS", help="what the owner said, and where")
    stack_parser = sub.add_parser("stack")
    stack_parser.add_argument("manifest")
    stack_parser.add_argument("--list", action="store_true", help="only print the rows that may land, and why others may not")
    stack_parser.add_argument("--check", action="store_true", help="only ask whether the branch checked out here may land")
    land_parser = sub.add_parser("land")
    land_parser.add_argument("manifest")
    land_parser.add_argument("--with", dest="with_command",
                             help="the command that lands a pull request, given its number (default: gh pr merge --merge)")
    land_parser.add_argument("--wait", type=int, default=30, metavar="MINUTES",
                             help="how long to wait for CI on the pushed branch: with --with, for a first check; "
                                  "without, for every check to finish (0: no wait, for a repository with no CI)")
    args = parser.parse_args()

    if args.command == "setup":
        return set_up.setup(args.repo, args.name, args.runs_in, swarm_home())
    if args.command == "roles":
        print_roles()
        return 0
    if args.command == "labs":
        print_labs()
        return 0
    if args.command == "ci-commands":
        print(ci_text(args.repo), end="")
        return 0
    if args.command in ("lasso", "ask", "answer"):
        if not os.path.isdir(args.state_dir):
            print(f"{args.state_dir}: no such state folder", file=sys.stderr)
            return 1
        if args.command != "lasso":
            return keep_ask(args.state_dir, args.key, getattr(args, "question", None), getattr(args, "answer", None))
        return lasso(args.state_dir) if lasso_settings.has_lasso() else keep_asks(args.state_dir)
    if args.command == "folder":
        folder = working_folder(args.plan)
        if folder is None:
            print(f"{args.plan}: its checkout has no GitHub origin to name the folder by", file=sys.stderr)
            return 1
        os.makedirs(folder, exist_ok=True)
        print(folder)
        return 0
    if args.command == "sweep-plan":
        with open(args.plan, encoding="utf-8") as fh:
            print("\n".join(sweep(fh.read(), args.repo)))
        return 0
    if args.command in ("items", "lint-plan"):
        with open(args.plan, encoding="utf-8") as fh:
            text = fh.read()
        if args.command == "items":
            try:
                print(items_text(text, numbers(args.numbers)), end="")
            except PlanError as err:
                print(f"{args.plan}: {err}", file=sys.stderr)
                return 1
            return 0
        problems = lint(text)
        print("\n".join(f"line {number}: {problem}" for number, problem in problems) or "sound")
        return 1 if problems else 0
    if args.command == "estimate":
        print(ledger.estimate_text(ledger.read(ledger.home_ledger()), args.repo), end="")
        return 0
    if args.command not in ("check", "run", "fix"):
        manifest = load(args.manifest)
        state_dir = state_dir_of(args.manifest, manifest)
        if args.command == "record":
            lines = ledger.read(os.path.join(state_dir, "ledger.jsonl"))
            print(ledger.record_text(lines, read_state(state_dir), kind), end="")
            return 0
        if args.command == "status":
            return status(manifest, state_dir, args.watch)
        if args.command == "checked":
            return record_checked(manifest, state_dir, args.row, args.check, args.where, args.commit)
        if args.command == "session":
            return record_session(manifest, state_dir, args.row, args.session_id, args.failed, args.cost)
        if args.command == "overrule":
            return overrule(state_dir, args.version, args.by, args.because)
        if args.command == "stack" and args.check:
            return landing.check_branch(manifest, state_dir, os.getcwd())
        if args.command == "stack" and args.list:
            return landing.list_rows(manifest, read_state(state_dir), state_dir)
        if args.command == "stack":
            return landing.stack(manifest, read_state(state_dir), state_dir, wave_branch(manifest, args.manifest))
        if args.command == "land":
            print(spent_text(manifest, read_state(state_dir)), flush=True)
            return landing.land(manifest, state_dir, wave_branch(manifest, args.manifest), args.with_command, args.wait)
        return clean(manifest, state_dir, args.manifest)
    try:
        lasso_settings.load()  # Settings that will not do are said before anything of the manifest is.
        manifest, base_dir = checked(args.manifest, args.row if args.command == "fix" else None)
    except ManifestError as err:
        print(err, file=sys.stderr)
        return 2
    if args.command == "check":
        print(f"{manifest['swarm']}: {len(manifest['rows'])} rows, manifest is sound")
        return 0
    # A runner told to end ends as one interrupted does, so it stops the lab rows it was waiting for.
    signal.signal(signal.SIGTERM, lambda *_: os.kill(os.getpid(), signal.SIGINT))
    if args.command == "run":
        print(payers_text([r for r in manifest["rows"] if not args.only or r["id"] in args.only]), flush=True)
        return asyncio.run(run(manifest, base_dir, set(args.only)))
    print(payers_text([r for r in manifest["rows"] if r["id"] == args.row]), flush=True)
    return asyncio.run(fix(manifest, base_dir, args.row, args.message_file))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except lasso_settings.SettingsError as error:
        print(error, file=sys.stderr)
        sys.exit(2)
