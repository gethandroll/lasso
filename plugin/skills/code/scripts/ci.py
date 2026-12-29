"""The commands a repository's CI runs on a pull request, read from its GitHub workflows.

A plan's rows and a gate take their commands from this list, so that what CI runs on the
pull request has run before it is opened.
"""

import glob
import os

import yaml

# A job whose `if` holds one of these runs only for a push, never on a pull request.
PUSH_ONLY = ("github.event_name=='push'", "github.ref=='refs/heads/")


def triggered_by_pull_request(workflow):
    # YAML 1.1 reads a bare `on` key as True.
    on = workflow.get("on", workflow.get(True))
    if isinstance(on, str):
        return on == "pull_request"
    return "pull_request" in (on or [])


def push_only(job):
    condition = str(job.get("if", "")).replace(" ", "").replace('"', "'")
    return any(part in condition for part in PUSH_ONLY)


def run_lines(text):
    """A step's `run` as commands: one per line, a line ending in a backslash joined to the next,
    blank lines and comments left out."""
    commands, held = [], ""
    for line in str(text).splitlines():
        line = line.strip()
        if line.endswith("\\"):
            held += line[:-1].strip() + " "
            continue
        line = held + line
        held = ""
        if line and not line.startswith("#"):
            commands.append(line)
    if held.strip():
        commands.append(held.strip())
    return commands


def working_directory(*scopes):
    """The `defaults.run.working-directory` of the nearest scope that sets one: a job, then its workflow."""
    for scope in scopes:
        directory = ((scope.get("defaults") or {}).get("run") or {}).get("working-directory")
        if directory:
            return directory
    return None


def ci_commands(repo):
    """[(job name, [command, ...]), ...] for every job that runs on a pull request, in the order of
    the workflow files by name and of the jobs and steps within each."""
    found = []
    paths = sorted(glob.glob(os.path.join(repo, ".github", "workflows", "*.yml"))
                   + glob.glob(os.path.join(repo, ".github", "workflows", "*.yaml")))
    for path in paths:
        with open(path, encoding="utf-8") as fh:
            workflow = yaml.safe_load(fh) or {}
        if not triggered_by_pull_request(workflow):
            continue
        for job_id, job in (workflow.get("jobs") or {}).items():
            if push_only(job):
                continue
            default = working_directory(job, workflow)
            commands = []
            for step in job.get("steps") or []:
                if "run" not in step:
                    continue
                directory = step.get("working-directory") or default
                commands += [f"cd {directory} && {c}" if directory else c for c in run_lines(step["run"])]
            if commands:
                found.append((job.get("name") or job_id, commands))
    return found


def ci_text(repo):
    """One command per line, under a `# <job>` heading per job, with a blank line between jobs."""
    return "\n".join(f"# {name}\n" + "".join(c + "\n" for c in commands)
                     for name, commands in ci_commands(repo))
