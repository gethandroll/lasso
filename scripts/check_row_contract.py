#!/usr/bin/env python3
"""Fails when the lab and the swarm runner disagree on the row contract.

    check_row_contract.py [<base>]

The lab's side is the types `Row`, `RowResult` and `Guard` and the list `TOOLS` in lab/core. The runner's is the
request `run_lab` sends, what it and `wait_for_row` read of the answer, and the lab tools its roles may name. Names are
compared, and whether a field must be there; the types of values are not.

With <base>, a commit of main, each side is also held to the other side as it is there. The lab is released and
restarted, and the plugin updated, at different times, so each must work with the one already in use: a field goes
into the lab first and the runner second, and out of the runner first and the lab second, in two merges.
Python's standard library only.
"""
import ast
import re
import subprocess
import sys

ROW, GUARD = "lab/core/row.ts", "lab/core/guard.ts"
RUNNER, TEAMS = "plugin/skills/code/scripts/swarm.py", "plugin/skills/code/scripts/teams.py"
# What `lab_call` itself puts in an answer, so no field of the lab's.
RUNNERS_OWN = {"unreachable"}


def read(path, commit=None):
    """A file's text, here or in a commit."""
    if commit is None:
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    return subprocess.run(["git", "show", f"{commit}:{path}"], capture_output=True, text=True, check=True).stdout


def fields(source, name):
    """{field: whether it must be there} of an exported type."""
    body = re.search(rf"^export type {name} = {{\n(.*?)^}};", source, re.S | re.M)
    found = {field: not optional for field, optional in re.findall(r"^\treadonly (\w+)(\??):", body[1] if body else "", re.M)}
    if not found:
        sys.exit(f"No fields of the type {name} were found: has it moved?")
    return found


def lab_side(commit=None):
    row, guard = read(ROW, commit), read(GUARD, commit)
    tools = re.search(r"^export const TOOLS = \[(.*?)\]", row, re.S | re.M)
    if not tools:
        sys.exit(f"No list TOOLS was found in {ROW}: has it moved?")
    return {"row": fields(row, "Row"), "result": fields(row, "RowResult"), "guard": fields(guard, "Guard"),
            "tools": set(re.findall(r'"(\w+)"', tools[1]))}


def keys(node):
    """{key: whether it is always there} of a dict literal, whose `**({…} if … else {})` parts may be left out."""
    found = {}
    for key, value in zip(node.keys, node.values):
        if key is not None:
            found[key.value] = True
        else:
            for part in ast.walk(value):
                if isinstance(part, ast.Dict):
                    found.update(dict.fromkeys((k.value for k in part.keys if k is not None), False))
    return found


def assigned(tree, name):
    """The dict literal a name is given."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Dict) and getattr(node.targets[0], "id", None) == name:
            return node.value
    sys.exit(f"No dict named {name} was found in the runner: has it moved?")


def is_result(node):
    return isinstance(node, ast.Name) and node.id == "result"


def runner_side(commit=None):
    functions = {node.name: node for node in ast.parse(read(RUNNER, commit)).body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))}
    request = assigned(functions["run_lab"], "request")
    guard = next(value for key, value in zip(request.keys, request.values) if key is not None and key.value == "guard")
    reads = set()
    for name in ("run_lab", "wait_for_row"):
        for node in ast.walk(functions[name]):
            if isinstance(node, ast.Subscript) and is_result(node.value):
                reads.add(node.slice.value)
            elif isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "get" and is_result(node.func.value):
                reads.add(node.args[0].value)
    tools = ast.literal_eval(assigned(ast.parse(read(TEAMS, commit)), "TOOLS"))
    return {"row": keys(request), "guard": keys(guard), "reads": reads - RUNNERS_OWN, "tools": {tool for named in tools.values() for tool in named}}


def disagreements(lab, runner):
    out = []
    for name, sent in (("Row", runner["row"]), ("Guard", runner["guard"])):
        known = lab[name.lower()]
        out += [f"the runner sends `{field}`, which the lab's {name} does not have" for field in sent if field not in known]
        out += [f"the lab's {name} needs `{field}`, which the runner does not always send" for field, needed in known.items() if needed and not sent.get(field)]
    out += [f"the runner reads `{field}`, which the lab's RowResult does not have" for field in sorted(runner["reads"] - set(lab["result"]))]
    out += [f"a role may name the tool `{tool}`, which the lab does not have" for tool in sorted(runner["tools"] - lab["tools"])]
    return out


def main(base=None):
    lab, runner = lab_side(), runner_side()
    problems = disagreements(lab, runner)
    # A base from before the lab was in this repository has no lab to compare with.
    if base and subprocess.run(["git", "cat-file", "-e", f"{base}:{ROW}"], capture_output=True).returncode == 0:
        problems += [f"with the lab on main: {problem}. Merge and release the lab's change first" for problem in disagreements(lab_side(base), runner)]
        problems += [f"with the runner on main: {problem}. The lab must still serve it" for problem in disagreements(lab, runner_side(base))]
    if problems:
        print("\n".join(dict.fromkeys(problems)), file=sys.stderr)
        return 1
    print("The lab and the runner agree on the row contract.")
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
