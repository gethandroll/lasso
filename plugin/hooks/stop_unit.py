#!/usr/bin/env python3
"""Stop: record the turn on this session's unit in Lasso: a clean status line (skipping headers and filler),
and idle, or working while background tasks run. Makes the unit when a feature branch or bound plan has none.

Closes the permission asks the channel filed on this unit and the owner has not answered: a turn that stopped is waiting
on no tool, so they settled each prompt in the terminal. Claude Code tells the channel of a permission prompt
(`notifications/claude/channel/permission_request`) but never that it was answered locally, so Stop is the first
moment the plugin can know. Prints nothing, ever: it must not hold a stop.
"""
import hooklib


def main():
    event = hooklib.read_event()
    unit, open_asks = hooklib.ensure_session(event)
    if not unit:
        return
    where = hooklib.repo_and_branch(event.get("cwd"))
    branch = where[1] if where else unit.get("branch")
    title = unit.get("session_title") or hooklib.session_title(event, branch)
    unit = {key: value for key, value in unit.items() if key not in ("last_at", "activity")}
    working = bool(event.get("background_tasks"))
    hooklib.lasso(
        "unit",
        body=dict(
            unit,
            session=event.get("session_id"),
            last_line=hooklib.clean_status_line(event.get("last_assistant_message"), 500),
            state="working" if working else "idle",
            **({"session_title": title[:200]} if title else {}),
            **({"branch": branch} if branch else {}),
        ),
    )
    for ask in open_asks:
        if ask.get("permission_id") and (ask.get("on") or {}).get("unit") == unit.get("key"):
            hooklib.lasso("close", "--key", ask["key"], body={"status": "done", "reason": "Settled in the terminal."})


if __name__ == "__main__":
    try:
        main()
    except BaseException:  # A hook must never fail a session.
        pass
