"""What the hook tests share: a git checkout on a branch, and a way to run a hook file against a Lasso."""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from settings_file import lasso_env  # noqa: E402

HOOKS = os.path.join(os.path.dirname(HERE), "hooks")


def git(cwd, *args):
    subprocess.run(["git", "-C", cwd, *args], check=True, capture_output=True)


def checkout(root, branch, origin="git@github.com:acme/app.git"):
    """A git checkout on `branch` whose default branch is main."""
    os.makedirs(root)
    git(root, "init", "-q", "-b", "main")
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "first")
    if origin:
        git(root, "remote", "add", "origin", origin)
    if branch != "main":
        git(root, "checkout", "-q", "-b", branch)
    return root


def run_hook(name, event, url, timeout=20):
    """Runs hooks/<name> with `event` on stdin, for an owner whose Lasso is at `url`."""
    env = {**os.environ, **lasso_env(url)}
    return subprocess.run(
        [sys.executable, os.path.join(HOOKS, name)], input=json.dumps(event), capture_output=True, text=True, env=env, timeout=timeout
    )


def requests_of(fake):
    """What a FakeLasso was sent, as (method, path, JSON body or None)."""
    return [(r["method"], r["path"], json.loads(r["body"]) if r["body"] else None) for r in fake.requests]


def unit_writes(fake):
    """The JSON bodies of the unit writes a FakeLasso was sent."""
    return [body for method, path, body in requests_of(fake) if method == "PUT" and path.startswith("/api/units/")]


def with_stand_in(name, script):
    """The command that runs hooks/<name> with `script` in the place of lasso.py. The hooks take it from no variable."""
    code = (f"import runpy, sys; sys.path.insert(0, {HOOKS!r}); import hooklib; hooklib.LASSO_PY = {script!r}; "
            f"runpy.run_path({os.path.join(HOOKS, name)!r}, run_name='__main__')")
    return [sys.executable, "-c", code]
