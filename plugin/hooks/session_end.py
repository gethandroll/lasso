#!/usr/bin/env python3
"""StopFailure and SessionEnd: on a failed turn mark this session's unit failed with the error as its last line; on
the session's end mark the unit done unless it failed. Neither makes a unit. Prints nothing.
"""
import hooklib


def main():
    event = hooklib.read_event()
    view = hooklib.unit_for(event)
    if not view:
        return
    unit = {key: value for key, value in view["unit"].items() if key != "last_at"}
    if event.get("hook_event_name") == "StopFailure":
        changes = {"state": "failed", "last_line": str(event.get("error") or "")}
    elif event.get("hook_event_name") == "SessionEnd" and unit.get("state") != "failed":
        changes = {"state": "done"}
    else:
        return
    hooklib.lasso("unit", body=dict(unit, **changes))


if __name__ == "__main__":
    try:
        main()
    except BaseException:  # A hook must never fail a session.
        pass
