"""`swarm.py setup`: what a person needs before their first swarm, their settings file, and a swarm of one small row.

It writes the settings file when there is none and never changes one that is there. It prints everything that is
missing at once, each with how to get it, and installs and signs in to nothing. When nothing is missing it writes a
swarm of one row that only reads, for the person's session to run.

Standard library only. swarm.py does the running.
"""

import json
import os
import re
import secrets
import shutil
import subprocess
import time
import urllib.error
import urllib.request

import lasso_settings
from manifest import RUNNER_VERSION, git, github_name

LAB_REPOSITORY = "gethandroll/lasso"
LOCAL_LAB = {"url": "http://127.0.0.1:8788", "token": {"file": "~/.swarm-lab/token"}, "clone": "~/lasso", "releases": LAB_REPOSITORY}
NODE = 24  # The lab's own code needs it.

PLAN = """# PLAN-setup

## Goal

One row runs from this machine's settings and reports back, which shows that a swarm can run here. It changes nothing.

## Acceptance

| # | Item | Check |
|---|---|---|
| 1 | A row reads the repository and says what it is | The row ends `done` |

## Decomposition

**Verdict:** one row, because this only proves the set-up.
"""
BRIEF = """# Say what this repository is

Read this repository's README, or its top-level files when it has none. In your report's `summary`, say in one sentence
what the repository is, then name up to five of its top-level files or folders. Read no more than that needs, change
no file, and leave `checks`, `contract_requests` and `blockers` empty.
"""


def run(*args, cwd=None):
    """(whether it exited 0, what it printed), and (False, "") for a program that is not here."""
    try:
        done = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return False, ""
    return done.returncode == 0, (done.stdout or done.stderr).strip()


def write_settings(name, runs_in):
    """Write the settings file. The local lab's part only for rows on this computer."""
    found = {"name": name, "runs_in": runs_in, **({"local_lab": LOCAL_LAB} if runs_in == "local" else {})}
    path = lasso_settings.path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "x", encoding="utf-8") as fh:
        json.dump(found, fh, indent=2, ensure_ascii=False)
        fh.write("\n")


def answers(section, path):
    """Why the lab of a settings section does not answer with its token, or None."""
    try:
        request = urllib.request.Request(lasso_settings.need(f"{section}.url").rstrip("/") + path, headers={
            "Authorization": f"Bearer {lasso_settings.token(section)}", "User-Agent": "swarm-runner"})
        with lasso_settings.send(request, timeout=15):
            return None
    except lasso_settings.SettingsError as error:
        return str(error)
    except urllib.error.HTTPError as error:
        return f"it answered {error.code}"
    except (OSError, ValueError) as error:
        return f"it could not be reached: {getattr(error, 'reason', None) or error}"


def missing_here():
    """What every swarm needs of the computer."""
    out = []
    if not shutil.which("git"):
        out.append(("git is not installed", "https://git-scm.com/downloads"))
    if not shutil.which("gh"):
        out.append(("GitHub's `gh` is not installed", "https://cli.github.com, then `gh auth login`"))
    return out


def missing_in(repo):
    """What the repository at `repo` lacks for a swarm."""
    if not git(repo, "rev-parse", "HEAD"):
        return [(f"{repo} is not a git checkout with a commit", "run this with the folder of a repository of yours on GitHub")]
    repository = github_name(repo)
    if not repository:
        return [(f"{repo} has no `origin` on GitHub", "make the repository on GitHub, private if you like: `gh repo create --private --source . --push`")]
    out = []
    ok, said = run("gh", "api", f"repos/{repository}", "--jq", ".permissions.push")
    if not ok:
        out.append((f"`gh` cannot read {repository} on GitHub", "sign in with an account that can: `gh auth login`"))
    elif said != "true":
        out.append((f"your GitHub account cannot push to {repository}", "a row pushes its work to a branch: use a repository you can write to"))
    if not git(repo, "ls-remote", "origin", "HEAD"):
        out.append((f"git cannot read {repository} from {repo}", "`gh auth setup-git`, then `git fetch`"))
    for key in ("user.name", "user.email"):
        if not git(repo, "config", key):
            out.append((f"git has no {key} for the commits a swarm makes", f"`git config --global {key} <yours>`"))
    return out


def missing_for_local_lab():
    """What rows on this computer need: the lab, its clone, its token, and a signed-in Claude Code."""
    out = []
    ok, said = run("node", "--version")
    if not ok or int((re.match(r"v(\d+)", said) or ["", "0"])[1]) < NODE:
        out.append((f"Node {NODE} or later is not installed, which the lab runs on", "https://nodejs.org/en/download"))
    if not shutil.which("pnpm"):
        out.append(("pnpm is not installed, which installs the lab", "https://pnpm.io/installation"))
    ok, said = run("claude", "auth", "status")
    if not ok:
        out.append(("Claude Code is not signed in on this computer, whose plan pays for the rows", "`claude auth login`"))
    clone, releases = lasso_settings.get("local_lab.clone"), lasso_settings.get("local_lab.releases")
    for name in ("clone", "releases"):
        if not lasso_settings.get(f"local_lab.{name}"):
            out.append((f"`local_lab.{name}`, {lasso_settings.FIELDS[f'local_lab.{name}'][1]}, is not in your settings",
                        f"add it to {lasso_settings.path()}, such as {LOCAL_LAB[name]}"))
    if releases and not run("gh", "api", f"repos/{releases}/releases?per_page=1")[0]:
        out.append((f"your GitHub account cannot read {releases}, the lab's repository", "set `runs_in` to claude-cloud, which needs no lab on this computer, or sign in with an account that can: `gh auth login`"))
    if clone and not os.path.isdir(os.path.join(os.path.expanduser(clone), "lab")):
        out.append((f"the lab is not at {clone}", f"`gh repo clone {releases or LAB_REPOSITORY} {clone}`"))
    try:
        lasso_settings.token("local_lab")
    except lasso_settings.SettingsError as error:
        out.append((str(error), "make one, which only this computer uses: `(umask 077; mkdir -p ~/.swarm-lab; openssl rand -hex 32 > ~/.swarm-lab/token)`"))
    else:
        why = answers("local_lab", "/spend")
        if why:
            out.append((f"the lab on this computer does not answer at {lasso_settings.get('local_lab.url')}: {why}",
                        f"start it in a terminal of its own, and leave it running: `cd {clone}/lab && pnpm install --ignore-workspace --frozen-lockfile && "
                        'GITHUB_TOKEN="$(gh auth token)" LAB_LOCAL_TOKEN="$(cat ~/.swarm-lab/token)" node adapters/local/main.ts`'))
    return out


def missing_extras():
    """What is wrong with the services of their own a person's settings name. None of them is needed."""
    out = []
    if lasso_settings.get("lab.url"):
        why = answers("lab", "/spend")
        if why:
            out.append((f"your lab on Cloudflare does not answer: {why}", f"put `lab` right in {lasso_settings.path()}, or take it out"))
    if lasso_settings.has_lasso():
        import lasso

        try:
            ok = lasso.send("GET", "/api/brief", None, None, lasso.credential()) is not None
            why = None if ok else "it refused the token, or gave no answer"
        except lasso_settings.SettingsError as error:
            why = str(error)
        except (OSError, ValueError) as error:
            why = str(error) or type(error).__name__
        if why:
            out.append((f"your Lasso does not answer: {why}", f"put `lasso` right in {lasso_settings.path()}, or take it out"))
    return out


def proof(repo, home):
    """Write the swarm of one row that proves the set-up, in a working folder of its own, and return its manifest's path."""
    repository = github_name(repo).lower()
    # A folder of its own each time, so a second try never meets the first one's state.
    folder = os.path.join(home, "plans", *repository.split("/"), f"setup-{time.strftime('%Y%m%d')}-{secrets.token_hex(2)}")
    head = git(repo, "ls-remote", "--symref", "origin", "HEAD")
    base = "origin/" + next(line for line in head if line.startswith("ref: refs/heads/"))[len("ref: refs/heads/"):].split("\t")[0]
    tree = os.path.join(folder, "tree")
    os.makedirs(folder)
    subprocess.run(["git", "-C", repo, "fetch", "--quiet", "origin"], check=True, capture_output=True)
    subprocess.run(["git", "-C", repo, "worktree", "add", "--quiet", "--detach", tree, base], check=True, capture_output=True)
    for name, text in (("PLAN-setup.md", PLAN), ("brief.md", BRIEF)):
        with open(os.path.join(folder, name), "w", encoding="utf-8") as fh:
            fh.write(text)
    path = os.path.join(folder, "setup.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"min_runner": RUNNER_VERSION, "swarm": os.path.basename(folder), "repo": os.path.abspath(repo), "plan": os.path.join(folder, "PLAN-setup.md"),
                   "base": base, "state_dir": "state",
                   "rows": [{"id": "check", "role": "scout", "credentials": "subscription", "worktree": tree, "brief": "brief.md"}]}, fh, indent=2)
        fh.write("\n")
    return path


def setup(repo, name, runs_in, home):
    """Say what is missing and how to get it, or write the proving swarm and say how to run it. The exit status."""
    path = lasso_settings.path()
    if not os.path.exists(path):
        if not name:
            print(f"There are no settings yet. Run this again with --name <what to call you>, and --runs-in "
                  f"{' or '.join(lasso_settings.RUNS_IN)} for where a swarm's rows run (claude-cloud when left out).")
            return 1
        write_settings(name, runs_in or "claude-cloud")
        print(f"Wrote your settings to {path}.")
    elif name or runs_in:
        print(f"Your settings are at {path} already, and were not changed: edit that file.")
    where = lasso_settings.need("runs_in")
    lacks = missing_here()
    if not lacks:
        lacks = missing_in(repo) + (missing_for_local_lab() if where == "local" else []) + missing_extras()
    if lacks:
        print(f"Missing, for rows that run in {where}:")
        for number, (what, how) in enumerate(lacks, 1):
            print(f"{number}. {what}.\n   Get it: {how}")
        print("Then run this again.")
        return 1
    manifest = proof(repo, home)
    print(f"Nothing is missing. A swarm of one row that only reads is ready to prove it:\n{manifest}")
    return 0
