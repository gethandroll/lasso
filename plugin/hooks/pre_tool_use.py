#!/usr/bin/env python3
"""PreToolUse: file in Lasso what is put to the owner in the session. A plan put with ExitPlanMode becomes an ask of
kind `plan` with the plan's text attached (and promoted as the plan's living doc); each question put with
AskUserQuestion becomes a decision on the unit, its summary the assistant's last words before it.
Prints nothing, ever, and never denies or delays the tool.
"""
import hashlib
import json
import re

import hooklib

SUMMARY_MAX = 2000
SUMMARY_MIN = 80
PLAN_LINE = "A plan to agree before it is built. The whole plan is attached to this ask as a file."
SENTENCE_END = re.compile(r"[.?!](?=\s+\S)")


def one_line(text):
    return " ".join(str(text or "").split())


def first_sentence(text, limit=300):
    """`text` cut after its first sentence, and to `limit` characters."""
    text = one_line(text)
    found = SENTENCE_END.search(text)
    return (text[: found.end()] if found else text)[:limit].strip()


def key_part(text):
    return re.sub(r"[^a-z0-9]", "-", str(text).lower())


def last_assistant_text(path):
    """The text of the last assistant message in the JSONL transcript at `path`, or "" when there is none."""
    last = ""
    try:
        with open(path, encoding="utf-8") as lines:
            for line in lines:
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                message = entry.get("message") if isinstance(entry, dict) and entry.get("type") == "assistant" else None
                content = message.get("content") if isinstance(message, dict) else None
                blocks = content if isinstance(content, list) else []
                text = "\n".join(b["text"] for b in blocks if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str))
                if text.strip():
                    last = text.strip()
    except (OSError, TypeError, ValueError):
        return ""
    return last


def options_text(item):
    """The question's header and every option with its description, a line each."""
    lines = [one_line(item.get("header"))]
    for option in item.get("options") if isinstance(item.get("options"), list) else []:
        if isinstance(option, dict) and one_line(option.get("label")):
            label = one_line(option["label"])
            description = one_line(option.get("description"))
            lines.append(f"{label}: {description}" if description else label)
    return "\n".join(line for line in lines if line)


def with_floor(text):
    """`text`, with the plan line before it when it is under the summary's floor."""
    return text if len(text) >= SUMMARY_MIN else f"{PLAN_LINE}\n{text}".strip()


def decision_summary(item, transcript_path):
    said = last_assistant_text(transcript_path)[:SUMMARY_MAX].strip()
    return said if len(said) >= SUMMARY_MIN else with_floor(options_text(item)[:SUMMARY_MAX])


def file_plan(event, unit, plan):
    text = plan if isinstance(plan, str) else ""
    if not text.strip():
        return
    short = key_part(str(event.get("session_id") or "")[:8]) or "session"
    file_key = f"{unit['key']}/plan-{short}.md"
    if hooklib.lasso("attach", "--key", file_key, "--type", "text/markdown", raw=text.encode()) is None:
        return  # Lasso refuses a plan ask with nothing to read.
    prefix = "Agree the plan for "
    title = one_line(unit.get("session_title") or unit.get("title"))
    hooklib.lasso(
        "ask",
        body={
            "key": f"{unit['plan']}/agree-{short}",
            "stated_name": "Claude Code",
            "on": {"plan": unit["plan"]},
            "type": "decision",
            "kind": "plan",
            "question": f"{prefix}{title[: 300 - len(prefix) - 1].rstrip()}?",
            "options": [{"label": "Agree", "effect": "advance"}, {"label": "Send it back"}],
            "recommended": 0,
            "attachments": [{"name": "plan.md", "type": "text/markdown", "key": file_key}],
            "summary": with_floor(text.strip()[:SUMMARY_MAX]),
            "why": "Reviewing the plan now keeps the build aligned before code is written.",
            "risk": "med",
            "undo": "easy",
            "where": "phone",
            "minutes": 3,
        },
    )


def option_of(option):
    if not isinstance(option, dict):
        return None
    label = one_line(option.get("label"))
    if not label:
        return None
    description = one_line(option.get("description"))
    return {"label": " ".join(label.split()[:6])[:300], "detail": (f"{label}: {description}" if description else label)[:300]}


def file_questions(unit, questions, transcript_path):
    for item in questions if isinstance(questions, list) else []:
        if not isinstance(item, dict):
            continue
        text = one_line(item.get("question"))
        options = [o for o in map(option_of, item.get("options") if isinstance(item.get("options"), list) else []) if o]
        question = first_sentence(text)
        if not question or len(options) < 2:
            continue
        hooklib.lasso(
            "ask",
            body={
                "key": f"{unit['key']}/q-{hashlib.sha1(text.encode()).hexdigest()[:8]}",
                "stated_name": "Claude Code",
                "on": {"plan": unit["plan"], "unit": unit["key"]},
                "type": "decision",
                "kind": "question",
                "question": question,
                "options": options[:4],
                "recommended": 0,
                "summary": decision_summary(item, transcript_path),
                "where": "phone",
            },
        )


def main():
    event = hooklib.read_event()
    tool = event.get("tool_name")
    if tool not in ("ExitPlanMode", "AskUserQuestion"):
        return
    unit = hooklib.ensure_unit(event)
    if not unit:
        return
    tool_input = event.get("tool_input") if isinstance(event.get("tool_input"), dict) else {}
    if tool == "ExitPlanMode":
        file_plan(event, unit, tool_input.get("plan"))
    else:
        file_questions(unit, tool_input.get("questions"), event.get("transcript_path"))


if __name__ == "__main__":
    try:
        main()
    except BaseException:  # A hook must never fail a session.
        pass
