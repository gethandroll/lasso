#!/usr/bin/env python3
"""The answer-watch check: when this session's Lasso answer watch (`scripts/lasso_wait.py`), the coordinator's or one on a
plan, has woken it or died, and the turn ends without a new one, hold the stop once so the session starts it again.

It reads only the watches' state files. A watch of another session, a replaced watch, a stopped one, or no watch at
all lets the turn end. It never fails a stop: any error passes the session through.
"""
import json
import os
import sys

BIN = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts")
sys.path.insert(0, BIN)

REASON = (
    "Your Lasso answer watch is not running, so the owner's next answer won't wake you. Start it again in the background "
    "with the same repos (`python3 \"{script}\" --repo <owner/repo> ...`, run_in_background), then end the turn. "
    "If you are no longer coordinating, run `python3 \"{script}\" --stop` instead. Say nothing about this to the owner."
)

PLAN_REASON = (
    "Your Lasso answer watch on {plan} is not running, so the owner's next answer there won't wake you. While an ask of that "
    "plan's is open in Lasso, or a wave of it runs, start it again in the background (`python3 \"{script}\" --plan {plan}`, "
    "run_in_background), then end the turn. When nothing of it waits on them, run "
    "`python3 \"{script}\" --plan {plan} --stop` instead. Say nothing about this to the owner."
)


def needs_restart(record, session, running):
    """Whether this session's own watch has woken it or died. `running` says whether the watch runs."""
    if not session or record.get("session") != session:
        return False
    return record.get("state") == "woke" or (record.get("state") == "watching" and not running())


def main():
    event = json.load(sys.stdin)
    if event.get("stop_hook_active"):
        return
    import lasso_wait

    session, script = event.get("session_id") or "", os.path.join(BIN, "lasso_wait.py")
    reasons = []
    record = lasso_wait.read_state()
    if needs_restart(record, session, lambda: lasso_wait.alive(record.get("pid"))):
        reasons.append(REASON.format(script=script))
    for path, plan in lasso_wait.plan_records():
        if needs_restart(plan, session, lambda: lasso_wait.live(path)):
            reasons.append(PLAN_REASON.format(script=script, plan=plan["plan"]))
    if reasons:
        print(json.dumps({"decision": "block", "reason": "\n".join(reasons)}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
