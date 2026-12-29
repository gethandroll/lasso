#!/usr/bin/env python3
"""Fails when a change to a Claude Code plugin does not raise the plugin's version.

    check_plugin_version.py <base> [<head>]

Compares two commits (head is HEAD by default). A plugin is any folder with .claude-plugin/plugin.json. Its READMEs,
licenses, tests and manifests are not counted as a change. Python's standard library only.
"""
import json
import re
import subprocess
import sys

MANIFEST = ".claude-plugin/plugin.json"
NOT_BEHAVIOUR = re.compile(r"(^|/)(README\.md|LICENSE[^/]*|tests/.*|\.(claude|codex)-plugin/.*)$")


def git(*args):
    done = subprocess.run(["git", *args], capture_output=True, text=True)
    return done.stdout if done.returncode == 0 else None


def version(commit, folder):
    text = git("show", f"{commit}:{folder}{MANIFEST}")
    return tuple(int(part) for part in json.loads(text)["version"].split(".")) if text else None


def main(base, head="HEAD"):
    tree, diff = git("ls-tree", "-r", "--name-only", head), git("diff", "--name-only", "--no-renames", base, head)
    if tree is None or diff is None:
        sys.exit(f"Cannot compare {base} with {head}. In CI, check out with fetch-depth: 2.")
    failed = False
    for folder in (path[: -len(MANIFEST)] for path in tree.splitlines() if path == MANIFEST or path.endswith("/" + MANIFEST)):
        changed = [path for path in diff.splitlines() if path.startswith(folder) and not NOT_BEHAVIOUR.search(path[len(folder) :])]
        was, now = version(base, folder), version(head, folder)
        if changed and was and now <= was:
            failed = True
            print(
                f"{folder}{MANIFEST}: {changed[0]} changed, and the version is {'.'.join(map(str, now))}, not above {'.'.join(map(str, was))}. "
                "An installed copy updates only when the version rises, so nobody would get this change. "
                "Raise the last number for a fix, the middle one for something new.",
                file=sys.stderr,
            )
    if not failed:
        print("Every plugin that changed has a higher version.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
