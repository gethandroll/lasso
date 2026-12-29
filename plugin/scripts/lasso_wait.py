#!/usr/bin/env python3
"""Wait for the owner's next answer in Lasso, then exit, so the session running this in the background wakes up.

    lasso_wait.py [--repo R ...] [--interval SECONDS] [--settle SECONDS] [--json]   the coordinator's watch, for this session
    lasso_wait.py --plan P [--interval SECONDS] [--settle SECONDS] [--json]         one plan's watch, for this session
    lasso_wait.py [--plan P] --stop          end that watch, and stop the Stop check asking for it

Polls Lasso's pending dispatches (GET /api/dispatch?status=pending) until one is this watch's to report, then prints it
and exits 0: one line per dispatch, oldest first:

    <id> | <plan> | <ask key, or the kind> | <summary: the option chosen, their note, the stage it moved to>

With `--json` it prints {"dispatches": [...them, whole]} instead, as one JSON document.

It slows down when nothing happens and speeds up again when something does. It polls every `--interval` seconds
(default 30) while the queue has changed in the last 30 minutes, every 4 times that up to 2 hours, and every 10 times
that after. It ends by itself when the Claude Code session that started it has gone.

**The coordinator's watch.** One on the machine. It reports what is newer than its mark, the `created_at` of the newest
dispatch it has reported, so an answer that came in after one watch woke its session and before the next started still
wakes it. With no mark yet (the first watch on the machine), it ignores what is pending when it starts, since the
caller has read those. Once one is new, it keeps polling for `--settle` seconds (default 90) so that answers the owner
gives a minute apart wake the session once. With no `--repo`, every repo's dispatches count; `--repo` may be given more
than once. It claims nothing: the coordinator closes each dispatch once it has acted.

**A plan's watch.** One for each plan, for the session that runs that plan (a swarm's orchestrator), beside the
coordinator's. It reports whatever is pending on its plan, answers given while nobody watched included, but for
permission answers, which are the channel's. It claims each dispatch first, naming no session, since a dispatch is
addressed to whichever unit of the plan was best, often one with no session. Lasso lets a dispatch be claimed once, so
nobody else reports it. It does not settle by default.

**Side by side.** The coordinator's watch leaves out the plans that have a live plan watch, and takes them again, with
what it had left to them, once that watch is gone. A plan watch leaves out what a coordinator's session was told while
that session, known by its pid and its start, runs and has not stopped its watch; one that can't be known, with no
Claude Code process above its watch, counts as gone. Both decide under one lock.

**Cut short.** A watch saves what it is about to claim or print before it does, and clears it once printed. So one that
is killed, replaced, or unsure whether a claim went through leaves the answer to the next watch, of the plan or the
coordinator's. That one can't know whether it was printed: the line then ends ` | may be a repeat` (with `--json`, the
dispatch has `"repeat": true`). An answer is reported at least once, and more than once only with that mark. The ask
says whether it was acted on: whoever acts closes it.

**Files.** The coordinator's state file is `~/.claude/lasso-wait.json`, or `$LASSO_WAIT_STATE`; each plan's is in the
folder `lasso-wait-plans` beside it. Each names its watch and the session it wakes. A plan watch holds a lock on the
`.lock` file next to its state file for as long as it runs, which is how it is known to live, however it ended. A new
watch ends the one before it of the same kind and plan, which prints `replaced` (with `--json`, {"dispatches": [],
"replaced": true}): the newest session gets the answers, and the one it replaced knows not to start another.

The Stop check (`hooks/stop_watch.py`) reads the same files. When this session's watch has woken it or died, and
the turn ends without a new one, it holds the stop once so the session starts it again. `--stop` turns that off.

A poll that fails (no network, a refusal) is skipped, not fatal. With no credential it says so on stderr and exits 2,
since waiting would never end.

This is for sessions the channel can't reach: the channel server pushes answers only into a session started with
the plugin named in `--channels`, and only for that session's own plan.
"""
import argparse
import calendar
import contextlib
import fcntl
import json
import os
import signal
import subprocess
import sys
import time
import urllib.parse
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lasso as lasso_cli  # noqa: E402

STATE = os.environ.get("LASSO_WAIT_STATE") or os.path.expanduser("~/.claude/lasso-wait.json")


PLANS = os.path.splitext(STATE)[0] + "-plans"
TAKE_OVER_SECONDS = 30


def plan_path(plan):
    """The state file of the watch on `plan`."""
    return os.path.join(PLANS, urllib.parse.quote(plan, safe="") + ".json")


def read_state(path=STATE):
    """The state file's record, or {} when there is none or it can't be read."""
    try:
        with open(path, encoding="utf-8") as handle:
            record = json.load(handle)
        return record if isinstance(record, dict) else {}
    except (OSError, ValueError):
        return {}


def write_state(path, **record):
    """Replace the state file with `record`, atomically."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temporary = f"{path}.{os.getpid()}"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(record, handle)
    os.replace(temporary, path)


@contextlib.contextmanager
def turn():
    """The one moment at a time in which a watch on this machine changes hands or decides what it reports. A watch told
    to end in it ends after it, so what it has claimed is always printed."""
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    with open(STATE + ".lock", "w", encoding="utf-8") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
        try:
            yield
        finally:
            signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGTERM})


def live(path):
    """Whether the plan watch of this state file runs: it holds its lock for as long as it does."""
    try:
        with open(path + ".lock", encoding="utf-8") as handle:
            fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    except OSError:
        return False
    return False


def plan_records():
    """The state file's path and record of each plan that has had a watch on this machine."""
    try:
        names = sorted(name for name in os.listdir(PLANS) if name.endswith(".json"))
    except OSError:
        return []
    return [(path, read_state(path)) for path in (os.path.join(PLANS, name) for name in names)]


def live_plans():
    """The plans a live plan watch answers for."""
    return {record["plan"] for path, record in plan_records() if isinstance(record.get("plan"), str) and live(path)}


def alive(pid):
    """Whether a process with this pid is running."""
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def process(pid):
    """A process as its pid and when it began, in seconds since 1970, so that another one given the same pid later is told
    apart; or None when there is none such, or it can't be told."""
    if not alive(pid):
        return None
    try:
        found = subprocess.run(
            ["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, timeout=2, env={**os.environ, "LC_ALL": "C", "TZ": "UTC"}
        )
        return {"pid": pid, "began": calendar.timegm(time.strptime(" ".join(found.stdout.split()), "%a %b %d %H:%M:%S %Y"))}
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def runs(one):
    """Whether the process `process` once described still runs. `ps` may give its start a second or two apart."""
    now = process(one.get("pid")) if isinstance(one, dict) else None
    return now is not None and isinstance(one.get("began"), int) and abs(now["began"] - one["began"]) <= 5


def claude_ancestor():
    """The pid of the nearest Claude Code process above this one, or None when there is none."""
    pid = os.getppid()
    for _ in range(12):
        if pid <= 1:
            return None
        try:
            found = subprocess.run(["ps", "-o", "ppid=,comm=", "-p", str(pid)], capture_output=True, text=True, timeout=2)
        except (OSError, subprocess.SubprocessError):
            return None
        fields = found.stdout.strip().split(None, 1)
        if found.returncode != 0 or len(fields) != 2:
            return None
        if os.path.basename(fields[1]).lower().startswith("claude"):
            return pid
        pid = int(fields[0])
    return None


def newest(dispatches, mark):
    """The latest `created_at` among `dispatches`, or `mark` when none is later."""
    for dispatch in dispatches:
        created = dispatch.get("created_at")
        if isinstance(created, str) and (mark is None or created > mark):
            mark = created
    return mark


def line(dispatch):
    """One line for a dispatch: id | plan | ask (or kind) | summary, and ` | may be a repeat` when it may have been told."""
    fields = (dispatch.get("id"), dispatch.get("plan"), dispatch.get("ask") or dispatch.get("kind"), dispatch.get("summary"))
    return " | ".join(" ".join(str(field or "").split()) for field in fields) + (" | may be a repeat" if dispatch.get("repeat") else "")


def report(dispatches, as_json):
    """What the watch prints when it wakes its session."""
    if as_json:
        return json.dumps({"dispatches": dispatches})
    return "\n".join(line(dispatch) for dispatch in dispatches)


def end_previous(path):
    """Tell the watch the state file names to end, unless it is this process."""
    record = read_state(path)
    pid = record.get("pid")
    if record.get("state") == "watching" and pid != os.getpid() and alive(pid):
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass


def take_over(path):
    """The lock of a plan's watch, open and held, once the watch before this one has ended; None when it does not end."""
    os.makedirs(PLANS, exist_ok=True)
    handle = open(path + ".lock", "w", encoding="utf-8")
    give_up = time.monotonic() + TAKE_OVER_SECONDS
    while True:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return handle
        except BlockingIOError:
            if live(path):
                end_previous(path)
        if time.monotonic() > give_up:
            handle.close()
            return None
        time.sleep(0.1)


def fetch(token, repo=None, plan=None, status="pending"):
    """The dispatches of one repo (or all) in `status`, as a list, or None when the poll failed."""
    query = {"status": status}
    if repo:
        query["repo"] = repo
    if plan:
        query["plan"] = plan
    try:
        answer = lasso_cli.send("GET", "/api/dispatch?" + urllib.parse.urlencode(query), None, None, token)
    except Exception:  # Any failure is skipped; its message may hold the credential.
        return None
    if answer is None:
        return None
    found = json.loads(answer).get("dispatches")
    return found if isinstance(found, list) else None


def claim(token, id, by):
    """Claims a dispatch as `by`, for no session, and says whether Lasso answered that it is ours. Any other answer, or
    none, does not say whose it is: the next poll does."""
    body = json.dumps({"by": by}).encode()
    try:
        status, _ = lasso_cli.exchange("POST", f"/api/dispatch/{lasso_cli.segment(id)}/claim", body, "application/json", token, lasso_cli.TIMEOUT)
    except Exception:  # Its message may hold the credential.
        return False
    return 200 <= status < 300


def poll(token, repos, plan=None):
    """Every pending dispatch across `repos` (all repos when empty), keyed by id, or None when any poll failed."""
    seen = {}
    for repo in repos or [None]:
        found = fetch(token, repo, plan)
        if found is None:
            return None
        for dispatch in found:
            if isinstance(dispatch, dict) and isinstance(dispatch.get("id"), str):
                seen[dispatch["id"]] = dispatch
    return seen


def claimed(token, plan, claiming):
    """The dispatches of `plan` that a watch claimed and may not have printed, by id, or None when the poll failed.
    `claiming` has the names each was claimed under. One that the owner has undone since is cancelled, and not among them."""
    found = fetch(token, None, plan, "claimed,done")
    if found is None:
        return None
    return {d["id"]: d for d in found if isinstance(d, dict) and d.get("claimed_by") in claiming.get(d.get("id"), [])}


def interval(base, quiet_seconds):
    """Seconds to the next poll after `quiet_seconds` with no change in the queue."""
    if quiet_seconds < 30 * 60:
        return base
    if quiet_seconds < 2 * 3600:
        return base * 4
    return base * 10


class CoordinatorWatch:
    """What the coordinator's watch reports: every pending dispatch newer than its mark or left to a plan watch that has
    since gone, and what such a watch claimed and may not have printed, on no plan that has a live plan watch.

    `told` has each pending dispatch it has reported, with the session told. `telling` has those it is about to print:
    one still there when the next watch starts was printed or not, nobody knows."""

    path = STATE

    def __init__(self, token, repos, session, owner):
        self.token, self.repos, self.session, self.owner = token, repos, session, owner
        self.since, self.left, self.told, self.telling = None, [], {}, []

    def start(self):
        """Take the machine's watch over from the one before, and carry on from its record."""
        with turn():
            end_previous(self.path)
            before = read_state()
            self.since = before.get("since") if isinstance(before.get("since"), str) else None
            self.left, self.told, self.telling = before.get("left") or [], before.get("told") or {}, before.get("telling") or []
            self.save("watching")
        return True

    def save(self, state):
        record = {"since": self.since, "left": self.left, "told": self.told, "telling": self.telling}
        write_state(self.path, pid=os.getpid(), session=self.session, state=state, **record)

    def poll(self):
        found = poll(self.token, self.repos)
        if found is None:
            return None
        if self.since is None:
            watched = live_plans()
            self.since = newest(found.values(), "")
            self.left = [id for id, dispatch in found.items() if dispatch.get("plan") in watched]
            with turn():
                if read_state().get("pid") == os.getpid():
                    self.save("watching")
        return self.with_orphans(found)

    def with_orphans(self, found):
        """`found`, with what a plan watch that has gone claimed and may not have printed."""
        for path, record in plan_records():
            if record.get("claiming") and not live(path):
                orphans = claimed(self.token, record.get("plan"), record["claiming"]) or {}
                found.update({id: dict(d, repeat=True) for id, d in orphans.items() if not self.repos or d.get("repo") in self.repos})
        return found

    def due(self, found):
        """The dispatches not reported yet, those left to a plan watch included."""
        return [d for id, d in found.items() if d.get("repeat") or str(d.get("created_at", "")) > self.since or id in self.left]

    def fresh(self, found):
        watched = live_plans()
        return [d for d in self.due(found) if d.get("plan") not in watched]

    def take(self):
        """What to report now, kept as `telling` until it is printed. Called in a `turn`."""
        found = poll(self.token, self.repos)
        if found is None:
            return []
        self.found = self.with_orphans(found)
        fresh = [dict(d, repeat=True) if d["id"] in self.telling else d for d in self.fresh(self.found)]
        if fresh:
            self.telling = sorted({*self.telling, *(d["id"] for d in fresh)})
            self.save("watching")
        return fresh

    def printed(self, dispatches):
        """Keep what was printed as told, and clear it from the plan watch that had claimed it."""
        ids = {d["id"] for d in dispatches}
        for dispatch in dispatches:
            path = plan_path(str(dispatch.get("plan")))
            record = read_state(path)
            if dispatch["id"] in (record.get("claiming") or {}):
                write_state(path, **{**record, "claiming": {id: names for id, names in record["claiming"].items() if id != dispatch["id"]}})
        unseen = [id for id in self.left if self.repos and id not in self.found]
        self.left = [d["id"] for d in self.due(self.found) if d["id"] not in ids] + unseen
        self.since = newest(dispatches, self.since)
        self.told = {**{id: who for id, who in self.told.items() if id in self.found or runs(who)}, **{id: process(self.owner) for id in ids}}
        self.telling = [id for id in self.telling if id not in ids]
        self.save("woke")


class PlanWatch:
    """What a plan's watch reports: every pending dispatch on its plan that it can claim, but for permission answers and
    what a living coordinator was told; and what a watch on this plan claimed and may not have printed.

    `claiming` has each dispatch it is about to claim, with the names it was claimed under, until it is printed."""

    def __init__(self, token, plan, session, owner):
        self.token, self.plan, self.session, self.owner = token, plan, session, owner
        self.path = plan_path(plan)
        self.by = f"plan watch {uuid.uuid4().hex[:8]}"
        self.claiming = {}

    def start(self):
        """Take the plan's watch over from the one before, and what it left. False when that one does not end."""
        self.lock = take_over(self.path)
        if self.lock is None:
            return False
        with turn():
            self.claiming = read_state(self.path).get("claiming") or {}
            self.save("watching")
        return True

    def save(self, state):
        write_state(self.path, plan=self.plan, pid=os.getpid(), session=self.session, state=state, claiming=self.claiming)

    def poll(self):
        found = poll(self.token, [], self.plan)
        if found is not None and self.claiming:
            ours = claimed(self.token, self.plan, self.claiming)
            if ours is None:
                return None
            found.update({id: dict(d, repeat=True) if d["claimed_by"] != self.by else d for id, d in ours.items()})
            self.claiming = {id: names for id, names in self.claiming.items() if id in found}  # Another's, or undone.
        return found

    def fresh(self, found):
        coordinator = read_state()
        told, telling = coordinator.get("told") or {}, coordinator.get("telling") or []
        fresh = []
        for id, dispatch in found.items():
            if dispatch.get("kind") == "permission" or (id in told and dispatch.get("status") == "pending" and runs(told[id])):
                continue
            fresh.append(dict(dispatch, repeat=True) if id in told or id in telling else dispatch)
        return fresh

    def take(self):
        """What to report now, each claimed. Called in a `turn`. What it is about to claim is saved first, so that a watch
        that ends before it has printed, or can't tell whether it has the claim, leaves it to the next."""
        fresh = self.fresh(self.poll() or {})
        for dispatch in fresh:
            names = self.claiming.setdefault(dispatch["id"], [])
            if self.by not in names:
                names.append(self.by)
        if fresh:
            self.save("watching")
        return [d for d in fresh if d.get("status") != "pending" or claim(self.token, d["id"], self.by)]

    def printed(self, dispatches):
        ids = {d["id"] for d in dispatches}
        self.claiming = {id: names for id, names in self.claiming.items() if id not in ids}
        self.save("woke")


def run(watch, args):
    """Poll until `watch` has something to report, then report it."""
    known, changed, woke = None, time.monotonic(), None
    while True:
        if watch.owner is not None and not alive(watch.owner):
            with turn():
                if read_state(watch.path).get("pid") == os.getpid():
                    watch.save("ended")
            return 0
        found = watch.poll()
        if found is not None:
            if not watch.fresh(found):
                woke = None
            elif woke is None:
                woke = time.monotonic()
            if woke is not None and time.monotonic() - woke >= args.settle:
                with turn():
                    taken = sorted(watch.take(), key=lambda d: str(d.get("created_at", "")))
                    if taken:
                        signal.signal(signal.SIGTERM, signal.SIG_IGN)
                        print(report(taken, args.json), flush=True)
                        watch.printed(taken)
                        return 0
            if known is not None and set(found) != known:
                changed = time.monotonic()
            known = set(found)
        pause = interval(args.interval, time.monotonic() - changed)
        if woke is not None and woke + args.settle > time.monotonic():
            pause = min(args.interval, woke + args.settle - time.monotonic())
        time.sleep(pause)


def watch(args, session):
    try:
        token = lasso_cli.credential()
    except lasso_cli.lasso_settings.SettingsError as error:
        sys.stderr.write(f"lasso_wait: {error}\n")
        return 2

    def replaced(*_):
        print(json.dumps({"dispatches": [], "replaced": True}) if args.json else "replaced", flush=True)
        os._exit(0)

    signal.signal(signal.SIGTERM, replaced)
    owner = claude_ancestor()
    mine = PlanWatch(token, args.plan, session, owner) if args.plan else CoordinatorWatch(token, args.repo, session, owner)
    if not mine.start():
        sys.stderr.write(f"lasso_wait: another watch on {args.plan} did not end, so this one did not start\n")
        return 1
    return run(mine, args)


def stop(plan, session):
    """End the coordinator's watch, or `plan`'s, and mark it stopped. What it was told, and had not closed, is anyone's."""
    path = plan_path(plan) if plan else STATE
    with turn():
        before = read_state(path)
        if not plan or live(path):
            end_previous(path)
        after = {"plan": plan} if plan else {"told": {id: None for id in before.get("told") or {}}}
        write_state(path, **{**before, **after, "pid": None, "session": session, "state": "stopped"})
    if plan and before.get("claiming"):
        sys.stderr.write(f"lasso_wait: an answer on {plan} was claimed and may not have been printed: start the watch once more to see it\n")


def main(argv):
    parser = argparse.ArgumentParser(prog="lasso_wait.py")
    parser.add_argument("--repo", action="append", default=[])
    parser.add_argument("--plan")
    parser.add_argument("--interval", type=float, default=30.0)
    parser.add_argument("--settle", type=float)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--stop", action="store_true")
    args = parser.parse_args(argv)
    if args.plan and args.repo:
        parser.error("--repo is for the coordinator's watch: a plan's watch takes --plan alone")
    if args.settle is None:
        args.settle = 0.0 if args.plan else 90.0
    session = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    if args.stop:
        stop(args.plan, session)
        return 0
    return watch(args, session)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
