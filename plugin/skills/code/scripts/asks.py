"""A swarm's asks for an owner with no Lasso: `asks.json` in the state folder, and the chat.

An ask is what waits on the owner: a gate's blockers, or a question the orchestrator adds. The runner prints it, for the
orchestrator to put to the owner in its reply, and keeps it until their answer is recorded, so it survives a session
that ended. With a Lasso every ask is there and this file is not used.

Standard library only. swarm.py does the running.
"""

import json
import os


def _path(state_dir):
    return os.path.join(state_dir, "asks.json")


def read(state_dir):
    """The asks by key, in the order they were filed: {question, summary?, options?, answer?}."""
    try:
        with open(_path(state_dir), encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return {}


def write(state_dir, asks):
    os.makedirs(state_dir, exist_ok=True)
    tmp = f"{_path(state_dir)}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(asks, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    os.replace(tmp, _path(state_dir))


def keep_gate(asks, ask, prefix):
    """File a gate's `ask`, as `gate_ask` makes it, unless this look at the gate is there already, and drop what its
    earlier looks still asked. `ask` is None when the gate asks nothing. `prefix` starts every key of the gate's."""
    for key in [k for k, a in asks.items() if k.startswith(prefix) and "answer" not in a and (ask is None or k != ask["key"])]:
        del asks[key]
    if ask and ask["key"] not in asks:
        asks[ask["key"]] = {"question": ask["question"], "summary": ask["summary"], "options": [o["label"] for o in ask["options"]]}


def open_text(asks):
    """The asks that wait on the owner, whole, or "" when none does."""
    out = []
    for key, ask in asks.items():
        if "answer" in ask:
            continue
        out.append(f"Waits on the owner: {key}\n  {ask['question']}")
        out += [f"  {line}" for line in ask.get("summary", "").splitlines() if line.strip()]
        if ask.get("options"):
            out.append("  Answers: " + ", or ".join(f'"{o}"' for o in ask["options"]))
    return "\n".join(out)
