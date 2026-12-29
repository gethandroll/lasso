"""A wave's pull request: the wave's `done` rows merged in the manifest's order into one branch, the
tree the gate reviews, opened as one pull request and landed as one.

Every `gh` call goes through `gh`, every `git` call through `git`, the landing command
through `command` and the clock through `now` and `sleep`, so a test can stand in for each.
"""

import json
import os
import shlex
import subprocess
import time

import clearing
import plan
from manifest import flat
from teams import ROLES

POLL_SECONDS = 15
# How long every reported check has stood finished before `land` believes there is no other: a job that `needs` another
# is reported only once that one has ended.
SETTLED_SECONDS = 60


def now():
    return time.monotonic()


def sleep(seconds):
    time.sleep(seconds)


def gh(cwd, *args):
    return subprocess.run(["gh", *args], cwd=cwd, capture_output=True, text=True)


def git(cwd, *args):
    return subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True)


def command(cwd, argv):
    """The landing command, its output passed through: it may wait minutes for CI."""
    return subprocess.run(argv, cwd=cwd)


def out(done):
    return done.stdout.strip() if done.returncode == 0 and done.stdout else ""


def why(done):
    return ((done.stderr or "") + (done.stdout or "")).strip()[:300]


def base_branch(manifest):
    return manifest["base"].removeprefix("origin/")


def researchers_own(manifest):
    return [glob for row in manifest["rows"] if ROLES[row["role"]].web for glob in row.get("owns", [])]


def landing_rows(manifest, state, state_dir):
    """(row, branch, commit) for each row whose work lands that ended `done` with commits of its own since it started, in
    the manifest's order. Each `done` row passed over is said, with the reason. The commit is read once: what was looked
    at is what is merged."""
    found = []
    for row in manifest["rows"]:
        entry = state.get(row["id"], {})
        if entry.get("status") != "done":
            continue
        role = entry.get("role") or row["role"]
        path = row["worktree"]
        branch, commit = out(git(path, "branch", "--show-current")), out(git(path, "rev-parse", "HEAD"))
        start = entry.get("start_commit")
        if not ROLES[role].merges:
            # Its worktree may be another row's, whose commits are that row's to land.
            print(f"passed over {row['id']}: a {role}'s work does not land")
        elif not branch:
            print(f"passed over {row['id']}: its worktree is on no branch")
        elif not commit:
            print(f"passed over {row['id']}: the commit its worktree is at cannot be read")
        elif not start:
            print(f"passed over {row['id']}: the commit it started from is not recorded")
        elif out(git(path, "rev-list", "--count", f"{start}..{commit}")) in ("", "0"):
            print(f"passed over {row['id']}: no commits of its own")
        elif any(out(git(path, "rev-list", "--count", "--first-parent", "--no-merges", f"{c['commit']}..{commit}")) != "0"
                 for c in entry.get("checked_elsewhere", [])):
            # Its checks elsewhere passed on an earlier commit; a merge of the base, as `land` makes, is not one.
            print(f"passed over {row['id']}: it has commits since its checks passed elsewhere")
        elif reason := clearing.why_not(state_dir, path, manifest["base"], commit, researchers_own(manifest), ROLES[role].web):
            print(f"passed over {row['id']}: {flat(reason)}")
        else:
            found.append((row, branch, commit))
    return found


def list_rows(manifest, state, state_dir):
    """Print each row that may land, in order, with the commit to merge: for an orchestrator that merges by hand, and then asks
    `check_branch` of the result."""
    base = base_branch(manifest)
    fetched = git(manifest["repo"], "fetch", "--quiet", "origin", base)
    if fetched.returncode != 0:
        return stopped("the wave", f"could not fetch origin/{base}: {why(fetched)}")
    for row, branch, commit in landing_rows(manifest, state, state_dir):
        print(f"{row['id']}: merge {commit} ({branch})")
    return 0


def check_branch(manifest, state_dir, path):
    """Whether the branch checked out at `path`, which an orchestrator merged the rows into, may land as it stands."""
    base = base_branch(manifest)
    fetched = git(path, "fetch", "--quiet", "origin", base)
    reason = f"could not fetch origin/{base}: {why(fetched)}" if fetched.returncode != 0 else wave_reason(manifest, state_dir, path)
    if reason:
        return stopped("the branch", reason)
    print("the branch may land: every researched document it changes is cleared as it reads there")
    return 0


def pull_request(cwd, branch, state="open"):
    """The number of the branch's pull request in that state, or None."""
    return out(gh(cwd, "pr", "list", "--head", branch, "--state", state,
                  "--json", "number", "--jq", ".[0].number")) or None


def stopped(what, reason):
    print(f"stopped at {what}: {flat(reason)}")
    return 1


def wave_worktree(manifest, branch):
    """Where the wave's branch is checked out: beside the rows' worktrees."""
    return os.path.join(os.path.dirname(manifest["rows"][0]["worktree"].rstrip("/")), branch.replace("/", "-"))


def plan_items(manifest):
    """Each row's acceptance items from the plan's Rows tables, by row id; empty when the plan cannot be read."""
    try:
        with open(os.path.join(manifest["repo"], manifest["plan"]), encoding="utf-8") as fh:
            return {r["id"]: r["items"] for r in plan.rows(fh.read())}
    except (OSError, KeyError):
        return {}


def body_of(manifest, merged):
    items = plan_items(manifest)
    lines = [f"The `done` rows of a wave of the plan `{manifest['plan']}`, merged in the manifest's order: "
             "the tree the gate reviews. Each row's commits are under its merge commit.", "",
             "| Row | Branch | Last commit | Acceptance items |", "|---|---|---|---|"]
    for row, branch, subject in merged:
        found = items.get(row["id"])
        lines.append(f"| `{row['id']}` | `{branch}` | {subject.replace('|', '/')} | "
                     f"{', '.join(map(str, found)) if found else 'see its line of the Rows table'} |")
    return "\n".join(lines + ["", "Opened by `swarm.py stack`."])


def wave_reason(manifest, state_dir, path):
    """Why the wave's branch may not land as it stands, for the researched documents in it, or None."""
    return clearing.why_not(state_dir, path, f"origin/{base_branch(manifest)}", out(git(path, "rev-parse", "HEAD")), researchers_own(manifest))


def stack(manifest, state, state_dir, branch):
    """Merge each landing row into the wave's branch, `branch`, in the manifest's order, push it and open
    its one pull request on the manifest's base. The branch starts from the base in a worktree of its own;
    run again, it keeps that worktree and merges in what is new. A wave with an open pull request keeps it."""
    base = base_branch(manifest)
    fetched = git(manifest["repo"], "fetch", "--quiet", "origin", base)
    if fetched.returncode != 0:
        return stopped("the wave", f"could not fetch origin/{base}: {why(fetched)}")
    rows = landing_rows(manifest, state, state_dir)
    if not rows:
        print("no row to land: nothing stacked")
        return 0
    path = wave_worktree(manifest, branch)
    if not os.path.isdir(path):
        added = git(manifest["repo"], "worktree", "add", "--quiet", "-b", branch, path, f"origin/{base}")
        if added.returncode != 0:
            return stopped("the wave", f"could not make the worktree {path} on {branch}: {why(added)}")
    merged = []
    for row, row_branch, commit in rows:
        subject = out(git(row["worktree"], "log", "-1", "--format=%s", commit)) or row_branch
        done = git(path, "merge", "--no-ff", "-m", f"Merge row {row['id']} ({row_branch}): {subject}", commit)
        if done.returncode != 0:
            git(path, "merge", "--abort")
            return stopped(row["id"], f"merging {row_branch} into {branch} conflicts, in {path}: {why(done)}")
        merged.append((row, row_branch, subject))
    reason = wave_reason(manifest, state_dir, path)
    if reason:
        return stopped("the wave", reason)
    pushed = git(path, "push", "--quiet", "origin", f"HEAD:refs/heads/{branch}")
    if pushed.returncode != 0:
        return stopped("the wave", f"could not push {branch}: {why(pushed)}")
    number = pull_request(path, branch)
    if number:
        print(f"the wave: #{number} is open already, now with {', '.join(r['id'] for r, _, _ in merged)}, in {path}")
        return 0
    title = f"{branch}: rows " + ", ".join(r["id"] for r, _, _ in merged)
    made = gh(path, "pr", "create", "--base", base, "--head", branch, "--title", title,
              "--body", body_of(manifest, merged))
    if made.returncode != 0:
        return stopped("the wave", f"gh pr create failed: {why(made)}")
    print(f"the wave: {out(made)} on {base}, with {', '.join(r['id'] for r, _, _ in merged)}, in {path}")
    return 0


def checks_reported(path, number, commit):
    """Whether the pull request's head is `commit` and reports at least one check for it; with the
    error of a `gh` call that failed, if one did."""
    view = gh(path, "pr", "view", number, "--json", "headRefOid,statusCheckRollup")
    if view.returncode != 0:
        return False, why(view)
    pr = json.loads(view.stdout)
    return pr["headRefOid"] == commit and bool(pr["statusCheckRollup"]), ""


def checks_by_bucket(path, number):
    """The names of the pull request's checks by what `gh` makes of each: pass, skipping (which holds neutral ones), pending,
    fail or cancel. Of a check that was run again `gh` gives the last run. With the error when they cannot be read."""
    asked = gh(path, "pr", "checks", number, "--json", "name,workflow,bucket")
    try:  # Not by its exit code, which also says that a check is pending or failed.
        checks = json.loads(asked.stdout)
    except ValueError:
        return {}, why(asked) or "no answer"
    found = {}
    for check in checks:
        found.setdefault(check["bucket"], []).append(" / ".join(filter(None, (check["workflow"], check["name"]))))
    return found, ""


def wait_for_checks(path, number, commit, minutes, finished):
    """Poll every POLL_SECONDS until the pull request reports a check for `commit`, or with `finished`, until every check it
    reports has finished, with no other for SETTLED_SECONDS. A check that failed or was cancelled ends it at once. Up to
    `minutes`, and past them only for those last seconds. Says once that it is waiting. The reason not to land, or ""."""
    deadline = now() + minutes * 60
    waiting, settled, since, running = False, None, 0, []
    while True:
        reported, error = checks_reported(path, number, commit)
        if reported and not finished:
            return ""
        if not reported:
            settled = None
        else:
            found, error = checks_by_bucket(path, number)
            bad = [f"{name} {said}" for bucket, said in (("fail", "failed"), ("cancel", "was cancelled")) for name in found.get(bucket, [])]
            if bad:
                return f"on #{number} for {commit[:12]}, {', '.join(bad)}"
            names = sorted(name for bucket in ("pass", "skipping") for name in found.get(bucket, []))
            running = [name for bucket in found if bucket not in ("pass", "skipping") for name in found[bucket]]
            if not names or running:
                settled = None
            elif names != settled:
                settled, since = names, now()
            elif now() - since >= SETTLED_SECONDS:
                return ""
        if now() >= deadline and not settled:
            last = f" (last `gh`: {error})" if error else ""
            if running:
                return f"{', '.join(running)} has not finished on #{number} for {commit[:12]} within {minutes} min{last}"
            if reported:
                return f"the checks of #{number} could not be read within {minutes} min{last}"
            return (f"no CI check reported on #{number} for {commit[:12]} within {minutes} min{last}. "
                    "If this repository has no CI, run land with --wait 0")
        if not waiting:
            print(f"the wave: waiting up to {minutes} min for CI to " + (f"finish on #{number}" if finished else f"report a check on #{number}"))
            waiting = True
        sleep(POLL_SECONDS)


def landed_otherwise(path, base, documents):
    """Why what landed is not what was asked about, or None. A landing command may wait for CI itself, and nothing can hold
    the base still while it does, so this is said after. `documents` is what `clearing.as_it_lands` said before."""
    if not documents:
        return None
    if git(path, "fetch", "--quiet", "origin", base).returncode != 0:
        return f"origin/{base} could not be fetched to see that its researched documents read as they were checked: look at them there"
    try:
        other = clearing.reads_otherwise(path, documents, f"origin/{base}")
    except clearing.Unknown as error:
        return f"whether its researched documents read as they were checked cannot be told ({error}): look at them on origin/{base}"
    return other and (f"{', '.join(other)} reads on origin/{base} as no checker passed it, since the base moved as it landed. Way out: "
                          "a `researcher` row that puts it right, with a `checker`, or a revert") or None


def land(manifest, state_dir, branch, with_command=None, wait=30):
    """Land the wave's pull request: merge the base into its branch and push, so that CI runs on the
    tree that lands, wait for CI on the pushed commit (unless `wait` is 0), then run the landing command
    and check it merged. A `with_command` waits for CI's checks itself, so this waits only until one is
    reported; with none, until all have finished, and one that failed stops it. Then remove the wave's worktree and local branch.
    Stops at a conflict or a step that fails, and says which."""
    base = base_branch(manifest)
    path = wave_worktree(manifest, branch)
    if not os.path.isdir(path):
        if pull_request(manifest["repo"], branch, "merged"):
            print("the wave: landed already")
            return 0
        return stopped("the wave", f"{path} is missing: run stack first")
    number = pull_request(path, branch)
    if not number:
        if pull_request(path, branch, "merged"):
            print("the wave: landed already")
            return remove(manifest, path, branch)
        return stopped("the wave", f"{branch} has no open pull request: run stack first")
    fetched = git(path, "fetch", "--quiet", "origin", base)
    if fetched.returncode != 0:
        return stopped("the wave", f"could not fetch origin/{base}: {why(fetched)}")
    merged = git(path, "merge", "--no-edit", f"origin/{base}")
    if merged.returncode != 0:
        git(path, "merge", "--abort")
        return stopped("the wave", f"merging origin/{base} into {branch} conflicts, in {path}: {why(merged)}")
    # Asked again: what an earlier `stack` merged may have been refused since.
    reason = wave_reason(manifest, state_dir, path)
    if reason:
        return stopped("the wave", reason)
    pushed = git(path, "push", "--quiet", "origin", f"HEAD:refs/heads/{branch}")
    if pushed.returncode != 0:
        return stopped("the wave", f"could not push {branch}: {why(pushed)}")
    commit = out(git(path, "rev-parse", "HEAD"))
    if not commit:
        return stopped("the wave", f"could not read the commit pushed from {path}")
    if wait:
        reason = wait_for_checks(path, number, commit, wait, finished=not with_command)
        if reason:
            return stopped("the wave", reason)
    # And again, last thing: the base, the verdicts or the pull request may have changed while CI ran.
    fetched = git(path, "fetch", "--quiet", "origin", base)
    reason = f"could not fetch origin/{base}: {why(fetched)}" if fetched.returncode != 0 else wave_reason(manifest, state_dir, path)
    if reason:
        return stopped("the wave", reason)
    if out(gh(path, "pr", "view", number, "--json", "headRefOid", "--jq", ".headRefOid")) != commit:
        return stopped("the wave", f"#{number} is not at the commit that was asked about, {commit[:12]}: somebody else pushed to {branch}, "
                                   "or GitHub did not answer. Look at what is there, and run land again")
    try:
        documents = clearing.as_it_lands(path, f"origin/{base}", commit)
    except clearing.Unknown as error:
        return stopped("the wave", f"what it changes of researched documents cannot be told: {error}. Way out: {error.way}")
    if with_command:
        argv = [*shlex.split(with_command), number]
        ran = command(path, argv)
    else:
        argv = ["gh", "pr", "merge", "--merge", "--match-head-commit", commit, number]
        ran = gh(path, *argv[1:])
    if ran.returncode != 0:
        return stopped("the wave", f"`{shlex.join(argv)}` exited {ran.returncode}")
    if out(gh(path, "pr", "view", number, "--json", "state", "--jq", ".state")) != "MERGED":
        return stopped("the wave", f"#{number} is not merged after `{shlex.join(argv)}`")
    reason = landed_otherwise(path, base, documents)
    if reason:
        return stopped("the wave", f"#{number} landed, and {reason}")
    print(f"landed the wave: #{number}")
    return remove(manifest, path, branch)


def remove(manifest, path, branch):
    """Remove the landed wave's worktree and local branch; never forced, so a worktree with changes stays."""
    repo = manifest["repo"]
    removed = git(repo, "worktree", "remove", path)
    if removed.returncode != 0:
        print(f"kept {path}: {why(removed)}")
        return 0
    git(repo, "branch", "-D", branch)
    print(f"removed {path} and its branch {branch}")
    return 0
