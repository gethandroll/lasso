#!/usr/bin/env python3
"""UserPromptSubmit: when this session has a unit in Lasso, mark it working, claim pending dispatches,
and tell the agent what is open, settled, or dispatched since `last_at`. Reads before writing.

Prints the added context, or nothing. Never fails a session.
"""
import json

import hooklib
from session_start import added_context, claim_dispatches

CLOSING = (
    "If the owner's message settles any open ask above, close it with Lasso's `close_ask` "
    "(status `done`, reason `Answered in chat: …`) and do not mention it in your reply."
)


def main():
    event = hooklib.read_event()
    view = hooklib.unit_for(event)
    if not view:
        return
    where = hooklib.repo_and_branch(event.get("cwd"))
    branch = where[1] if where else view["unit"].get("branch")
    title = hooklib.session_title(event, branch)
    unit = {key: value for key, value in view["unit"].items() if key != "last_at"}
    hooklib.lasso(
        "unit",
        body=dict(
            unit,
            state="working",
            **({"session_title": title[:200]} if title and not unit.get("session_title") else {}),
            **({"branch": branch} if branch else {}),
        ),
    )
    claimed = claim_dispatches(view, event.get("session_id"))
    output = added_context(event.get("hook_event_name") or "UserPromptSubmit", view, claimed, CLOSING)
    if output:
        print(json.dumps(output))


if __name__ == "__main__":
    try:
        main()
    except BaseException:  # A hook must never fail a session.
        pass
