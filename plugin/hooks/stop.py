#!/usr/bin/env python3
"""The Stop check: hold a session once when its last message leaves a loop that nothing filed in Lasso,
or when the owner replied to asks filed last turn and none was closed.

A closing question, or a list of things left open, is filed already when it matches open asks in Lasso: each item
names an ask's key, a pull request or issue number an ask names, or most of the words of an ask's question. Then it
is no loop, and the check lets the turn end. So is a promise, an admission or a listed item that a unit's `owes`
already holds. When Lasso cannot be reached the check holds as before. Without a Lasso in the owner's settings it holds nothing.

Reads the Stop hook's JSON on stdin. Prints a block decision, or nothing. It never fails a stop: any
error passes the session through.
"""
import json
import re
import sys

LABELS = (
    "left for you",
    "still open",
    "still blocked on you",
    "not done",
    "choices i made that you should confirm",
    "decision for you",
)

# Each class of loop, with the patterns that state it. Matched against the final message, case ignored.
NOTICED = (r"\bseparately:", r"\bout of scope\b", r"\bworth a follow-up\b")
PROMISE = (r"\bI['’]ll\b[^.\n]*\bonce\b", r"\bthe next time\b")
ADMISSION = (r"\bI did not confirm\b", r"\bI have not seen\b[^.\n]*\bfinish", r"\bnot tested on a real\b")

# A write to Lasso: a tool of Lasso's own MCP server, or an Executor call whose input names one of the `lasso`
# app's writing tools. A shell command or an edit that only mentions them is not a write.
WRITES = r"(file_ask|put_plan|put_unit|close_ask)"
OWN_TOOL = re.compile(r"lasso.*__" + WRITES + r"$", re.I)
EXECUTOR_TOOL = re.compile(r"executor.*__(call|execute)$", re.I)
WRITE_NAME = re.compile(r"\b" + WRITES + r"\b")


def writes(name, tool_input):
    """The Lasso writing tools one tool call used."""
    own = OWN_TOOL.search(name)
    if own:
        return {own.group(1)}
    if EXECUTOR_TOOL.search(name):
        text = json.dumps(tool_input)
        # A program may hold the app in a variable (`const t = tools.lasso`), so the tool names need not follow it.
        return {match.group(1) for match in WRITE_NAME.finditer(text)} if re.search(r"\blasso\b", text) else set()
    return set()


LIST_ITEM = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
NUMBER = re.compile(r"(?:#|/pull/|/issues/|\bPR )(\d+)")
FIGURE = re.compile(r"\d+(?:\.\d+)*")
URL = re.compile(r"https?://\S+")
WORD = re.compile(r"[a-z][a-z0-9-]{3,}")
COMMON = frozenset(
    "that this with from into have will your what when which they them then than there their should would could about "
    "after before still only also just does done need needs left open wait waits once next time owner".split()
)
CLOSING = "a closing question (the `Next: …?` line)"
LISTED = "a list of things left open"
PROMISED = "a promise to do something later"
ADMITTED = "an admission of something not checked"


def plain(line):
    """A line without its markdown marks."""
    return re.sub(r"^[\s>#*_\-]+|[\s*_:]+$", "", line).strip()


def loops(message):
    """The classes of loop the message states, in the order the design lists them."""
    found = []
    lines = [line for line in message.splitlines() if line.strip()]
    if lines and re.match(r"next:.*\?$", plain(lines[-1]), re.I):
        found.append(CLOSING)
    if any(plain(line).lower().startswith(LABELS) for line in lines):
        found.append(LISTED)
    for name, patterns in (
        ("something noticed and set aside", NOTICED),
        (PROMISED, PROMISE),
        (ADMITTED, ADMISSION),
    ):
        if any(re.search(pattern, message, re.I) for pattern in patterns):
            found.append(name)
    return found


def listed_items(message):
    """The items of the first list of things left open: the rest of its label line, and each list line after it."""
    items, started = [], False
    for line in message.splitlines():
        if not started:
            if plain(line).lower().startswith(LABELS):
                started = True
                rest = plain(line.split(":", 1)[1]) if ":" in line else ""
                if rest:
                    items.append(rest)
        elif LIST_ITEM.match(line):
            items.append(LIST_ITEM.sub("", line).strip())
    return [item for item in items if item]


def words(text):
    return {word for word in WORD.findall(text.lower()) if word not in COMMON}


def filed(item, asks):
    """Whether an open ask already holds `item`: by its key, a number both name, or most of the words of its question."""
    text = item.lower()
    numbers = set(NUMBER.findall(item))
    said = words(item)
    for ask in asks:
        key = str(ask.get("key") or "").lower()
        if key and (key in text or (len(key.rsplit("/", 1)[-1]) >= 6 and key.rsplit("/", 1)[-1] in text)):
            return True
        named = " ".join(str(ask.get(field) or "") for field in ("key", "question", "summary", "closes_when"))
        if numbers & set(NUMBER.findall(named)):
            return True
        asked = words(str(ask.get("question") or ""))
        if asked and len(asked & said) >= max(2, -(-len(asked) * 3 // 5)):
            return True
    return False


def stated(message, patterns):
    """The sentences of `message` that match one of `patterns`."""
    sentences = re.split(r"(?<=[.!?])\s+|\n+", message)
    return [sentence for sentence in sentences if any(re.search(pattern, sentence, re.I) for pattern in patterns)]


def owed(item, owing):
    """Whether one thing a unit's `owes` lists holds all of `item`: every figure in it, and beside the number of a pull
    request or an issue one word, or else three of its words and three in four of them. When `item` names a repo, it is
    that repo's: the one the debt names, or else the unit's. `owing` is Lasso's answer: its repos and its units."""
    names = {str(repo).rsplit("/", 1)[-1].lower() for repo in owing.get("repos") or []}

    def repos(text):
        return {name for name in names if re.search(rf"(?<![\w-]){re.escape(name)}(?![\w-])", text.lower())}

    figures, said, about = set(FIGURE.findall(item)), words(URL.sub(" ", item)), repos(item)
    enough = 1 if NUMBER.search(item) else max(3, -(-len(said) * 3 // 4))
    for unit in owing.get("units") or []:
        for debt in re.split(r"[;\n]+|(?<=[.!?])\s+", str(unit.get("owes") or "")):
            if about and not about <= (repos(debt) or repos(str(unit.get("repo") or ""))):
                continue
            if figures <= set(FIGURE.findall(debt)) and len(said & words(URL.sub(" ", debt))) >= enough:
                return True
    return False


def unfiled(found, message):
    """`found` without the loops Lasso already holds: a closing question in an open ask, a promise or an admission in a
    unit's `owes`, and a listed item in either. Lasso is asked only for what there is to check."""
    import hooklib

    asks, owing = [], {}
    if CLOSING in found or LISTED in found:
        answer = hooklib.lasso("asks", "--status", "open,snoozed") or {}
        asks = [ask for ask in answer.get("asks") or [] if isinstance(ask, dict)]
    if {LISTED, PROMISED, ADMITTED} & set(found):
        owing = hooklib.lasso("owing") or {}
    lines = [line for line in message.splitlines() if line.strip()]

    def known(loop):
        if loop == CLOSING:
            return filed(plain(lines[-1]), asks)
        items = {LISTED: lambda: listed_items(message), PROMISED: lambda: stated(message, PROMISE), ADMITTED: lambda: stated(message, ADMISSION)}
        said = items[loop]() if loop in items else []
        return bool(said) and all((loop == LISTED and filed(item, asks)) or owed(item, owing) for item in said)

    return [loop for loop in found if not known(loop)]


def is_prompt(entry):
    """True for a message the person typed: not a tool result, a notice or a summary put there by the system."""
    if entry.get("type") != "user" or entry.get("isMeta") or entry.get("isCompactSummary"):
        return False
    origin = entry.get("origin")
    if isinstance(origin, dict) and origin.get("kind"):
        return origin["kind"] == "human"
    content = (entry.get("message") or {}).get("content")
    if isinstance(content, list):
        content = "".join(part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") == "text")
    return isinstance(content, str) and bool(content.strip()) and not content.lstrip().startswith(("<task-notification", "<system-reminder"))


def turns(transcript_path):
    """The Lasso writes of each turn, oldest first. A turn is everything after one message the person typed."""
    try:
        with open(transcript_path, encoding="utf-8") as handle:
            entries = [json.loads(line) for line in handle if line.strip()]
    except (OSError, ValueError, TypeError):
        return [set()]
    found = [set()]
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        if is_prompt(entry):
            found.append(set())
            continue
        content = (entry.get("message") or {}).get("content")
        if entry.get("type") != "assistant" or not isinstance(content, list):
            continue
        for part in content:
            if isinstance(part, dict) and part.get("type") == "tool_use":
                found[-1] |= writes(str(part.get("name", "")), part.get("input", ""))
    return found


def main():
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return
    if event.get("stop_hook_active"):
        return  # Held once already in this turn.
    import hooklib

    if not hooklib.has_lasso():
        return
    history = turns(event.get("transcript_path") or "")
    now, before = history[-1], history[-2] if len(history) > 1 else set()
    reasons = []
    message = event.get("last_assistant_message") or ""
    found = loops(message)
    if found and not now:
        found = unfiled(found, message)
    if found and not now:
        reasons.append(
            "Your last message leaves a loop that nothing filed in Lasso: "
            + "; ".join(found)
            + ". File each one that is a real loop with the lasso:ask skill; skip any that is not."
        )
    if "file_ask" in before and "close_ask" not in now:
        reasons.append(
            "Last turn you filed asks in Lasso, and the owner has replied since. For each ask their reply settled, "
            "close it with `close_ask` (status `done`, and their answer as the reason; `dropped` if it no longer "
            "matters), as the lasso:ask skill says. If their reply settled none, close nothing."
        )
    if not reasons:
        return
    reason = (
        " ".join(reasons)
        + " Do it silently: then end your turn by repeating your last message unchanged, with no mention of Lasso, "
        "of this check, or of what you filed, closed or skipped. This check holds a turn once only."
    )
    print(json.dumps({"decision": "block", "reason": reason}))


if __name__ == "__main__":
    try:
        main()
    except Exception:  # A check must never stop a session from stopping.
        pass
