#!/usr/bin/env python3
"""SessionStart:
- When this session has a unit in Lasso, mark it working with its session title & branch, claim pending
  dispatches for it, and inject open asks, settled asks, and the dispatches it claimed into context.
- When unbound but the repo has active plans, inject a compact linking hint so Claude binds to the
  canonical plan instead of spawning a duplicate.
- Bound or not, inject the standing rules the owner set for the repo, in the words they ticked: with list_rules, the only
  source an agent may merge under one from.

Without a settings file, or with one that will not do, it says so to the person and does nothing else.

Reads before writing, because writing resets `last_at`. Never fails a session.
"""
import json

import hooklib


def settled_text(ask):
    options = ask.get("options") or []
    answer = ask.get("answer")
    note = ask.get("note")
    parts = []
    if isinstance(answer, int) and 0 <= answer < len(options):
        parts.append("answered: " + str(options[answer].get("label")))
    if note:
        parts.append("note: " + str(note))
    if parts:
        return "; ".join(parts)
    return " ".join(str(part) for part in (ask.get("status"), ask.get("reason")) if part)


def added_context(event_name, view, dispatches, closing=None):
    """The hook output that adds open asks, settled asks, and the dispatches this hook claimed as context, or None."""
    asks = view.get("open") or []
    settled = view.get("settled") or []
    if not asks and not settled and not dispatches:
        return None
    lines = []
    if asks:
        lines.append("Open asks in Lasso:")
        lines += [f"- {ask['key']}: {hooklib.first_line(ask.get('question'), 200)}" for ask in asks]
    if settled:
        lines.append("Settled since you last worked here:")
        lines += [f"- {ask['key']}: {hooklib.first_line(ask.get('question'), 200)} ({settled_text(ask)})" for ask in settled]
    if dispatches:
        lines.append("Dispatched from Lasso (act on these now):")
        lines += [f"- [{d.get('kind', 'answer')}] {hooklib.first_line(d.get('prompt') or d.get('summary'), 300)}" for d in dispatches]
    if closing:
        lines.append(closing)
    return {"hookSpecificOutput": {"hookEventName": event_name, "additionalContext": "\n".join(lines)}}


def repo_hint(event_name, repo_plans):
    """Compact linking hint when an unbound session starts in a repo with active plans."""
    if not repo_plans:
        return None
    lines = ["Active plans in Lasso for this repo (bind this session with `lasso_bind` if working on one):"]
    lines += [f"- {p['key']} ({p.get('stage', '')}): {p.get('title', '')}" for p in repo_plans[:6]]
    return {"hookSpecificOutput": {"hookEventName": event_name, "additionalContext": "\n".join(lines)}}


def with_rules(output, event_name, rules):
    """`output` with the repo's standing rules added to its context, or an output of the rules alone, or None."""
    if not rules:
        return output
    lines = ["Standing rules the owner set for this repo (merge under one without asking; name its key in the merge comment and landing.rule):"]
    lines += [f"- {rule.get('key')}: {hooklib.first_line(rule.get('words'), 400)}" for rule in rules]
    if output is None:
        return {"hookSpecificOutput": {"hookEventName": event_name, "additionalContext": "\n".join(lines)}}
    context = output["hookSpecificOutput"]["additionalContext"]
    return {"hookSpecificOutput": dict(output["hookSpecificOutput"], additionalContext=context + "\n" + "\n".join(lines))}


def claim_dispatches(view, session_id):
    """The pending dispatches in `view` that this session claimed. One Lasso refused, because the channel or another
    session took it first or it is not this session's, is left out: it is delivered once, by whoever claimed it."""
    claimed = []
    for job in view.get("dispatches") or []:
        job_id = job.get("id") if isinstance(job, dict) else None
        if not job_id or not session_id:
            continue
        if hooklib.lasso("claim", "--id", job_id, "--by", f"session:{session_id[:12]}", "--session", session_id) is not None:
            claimed.append(job)
    return claimed


def settings_problem():
    """What the person must put right in their settings before the plugin works, or None."""
    try:
        if hooklib.lasso_settings.load():
            return None
    except hooklib.lasso_settings.SettingsError as error:
        return f"lasso: {error}"
    return f"lasso: there are no settings at {hooklib.lasso_settings.path()}. Run /lasso:setup to write them."


def main():
    event = hooklib.read_event()
    problem = settings_problem()
    if problem:
        print(json.dumps({"systemMessage": problem}))
        return
    event_name = event.get("hook_event_name") or "SessionStart"
    view = hooklib.session_view(event)
    if not view:
        return
    rules = view.get("rules") or []
    if not view.get("unit"):
        hint = with_rules(repo_hint(event_name, view.get("repo_plans") or []), event_name, rules)
        if hint:
            print(json.dumps(hint))
        return
    where = hooklib.repo_and_branch(event.get("cwd"))
    branch = where[1] if where else view["unit"].get("branch")
    title = hooklib.session_title(event, branch)
    unit = {key: value for key, value in view["unit"].items() if key != "last_at"}
    hooklib.bind_plan(event.get("cwd"), unit.get("plan"), event.get("session_id"))
    hooklib.lasso(
        "unit",
        body=dict(
            unit,
            state="working",
            session=event.get("session_id"),
            host="local",
            **({"session_title": title[:200]} if title else {}),
            **({"branch": branch} if branch else {}),
        ),
    )
    claimed = claim_dispatches(view, event.get("session_id"))
    output = with_rules(added_context(event_name, view, claimed), event_name, rules)
    if output:
        print(json.dumps(output))


if __name__ == "__main__":
    try:
        main()
    except BaseException:  # A hook must never fail a session.
        pass
