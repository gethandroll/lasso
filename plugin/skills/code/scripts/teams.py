"""The swarm's roles, read from the markdown files in ../roles.

One file is one role. A role runs in the lab its row names. A role's
frontmatter names the model, the tools and what the role may do; its body is the
role's prompt. Change a file and every swarm run from this skill changes with it.

    model.name       as the lab's gateway names it: `anthropic/claude-sonnet-5-5`
    model.reasoning_effort
    tools            from: read, edit, shell, search, helper, web. `search` gives the `search` and `find`
                     tools; `helper` hands a reading question to a cheaper, read-only helper
                     inside the row, whose spending is the row's; `web` takes an https address and
                     returns the page's text, only in a lab whose file says `web: true`.
    writes           the row edits files in its worktree
    merges           its edits are meant to land, so its files need one owner
    budget_usd       cap on one run of the row

A role that writes and has a shell has GIT_RM appended to its prompt.
"""

import os
from dataclasses import dataclass

import yaml

ROLES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "roles")
# What each tool word means to Pi in the lab.
TOOLS = {"read": ["read"], "edit": ["edit", "write"], "shell": ["bash"], "search": ["search", "find"],
         "helper": ["helper"], "web": ["web"]}
# Keys a role file may not have, each with why.
REFUSED = {
    "harness": "a role runs in the lab its row names: remove harness",
    "helpers": "a row's only helper is the `helper` tool word in its tools, a read-only helper inside the row: "
               "remove helpers, and name `helper` in tools, or give the work they did a row of its own in an "
               "earlier wave",
}
# Appended to the prompt of every role with a shell that writes. A row on 2026-12-07
# could not remove a folder it had replaced.
GIT_RM = ("To delete a file you own, run `git rm` on it, which you are allowed, and commit the deletion. "
          "A file you do not own is not yours to delete.")


class RoleError(Exception):
    """A role file that cannot be used."""


@dataclass(frozen=True)
class Role:
    model: str
    prompt: str
    description: str = ""
    effort: str | None = None
    tools: tuple[str, ...] = ()
    writes: bool = False
    merges: bool = False
    budget_usd: float = 10.0

    @property
    def web(self):
        """Whether its rows read web pages."""
        return "web" in self.tools

    def lab_tools(self):
        """The role's tools as Pi names them."""
        return [t for word in self.tools for t in TOOLS[word]]


def parse_role(name, text):
    if not text.startswith("---\n") or "\n---\n" not in text[4:]:
        raise RoleError(f"{name}: no frontmatter")
    front, body = text[4:].split("\n---\n", 1)
    meta = yaml.safe_load(front) or {}
    for key, why in REFUSED.items():
        if key in meta:
            raise RoleError(f"{name}: has {key}, and {why}.")
    model = meta.pop("model", None) or {}
    tools = tuple(meta.pop("tools", ()))
    unknown = [t for t in tools if t not in TOOLS]
    if unknown:
        raise RoleError(f"{name}: no tool called {', '.join(unknown)}: a role's tools are from {', '.join(TOOLS)}")
    prompt = " ".join(body.split())
    if not (model.get("name") and prompt):
        raise RoleError(f"{name}: a role needs model.name and a prompt")
    if "shell" in tools and meta.get("writes"):
        prompt += "\n\n" + GIT_RM
    try:
        return Role(model=model["name"], prompt=prompt, effort=model.get("reasoning_effort"), tools=tools, **meta)
    except TypeError as err:
        raise RoleError(f"{name}: {err}") from None


def load_roles(directory=ROLES_DIR):
    roles = {}
    for filename in sorted(os.listdir(directory)):
        if filename.endswith(".md"):
            with open(os.path.join(directory, filename), encoding="utf-8") as fh:
                roles[filename[:-3]] = parse_role(filename[:-3], fh.read())
    return roles


ROLES = load_roles()

# Which roles each structure in STRUCTURES.md is staffed from.
STRUCTURES = {
    "solo": ("builder", "builder-strong", "scout", "explorer"),
    "contract-and-rows": ("builder", "builder-strong", "verifier", "verifier-outside"),
    "review-of-a-plan": ("plan-reviewer", "verifier-outside"),
    "explore-and-judge": ("explorer", "judge"),
    "research-and-check": ("researcher", "checker"),
}


def kind(name):
    """What a role's cost counts as in a wave's record: `building` for a role that writes, `reviews`
    for a plan reviewer, `gates` for a verifier or a checker, and None for any other."""
    if name == "plan-reviewer":
        return "reviews"
    if name.startswith("verifier") or name == "checker":
        return "gates"
    return "building" if name in ROLES and ROLES[name].writes else None

# What every row reports, as a JSON Schema. The lab holds every row to it.
REPORT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["outcome", "summary", "files_changed", "checks", "contract_requests", "blockers"],
    "properties": {
        "outcome": {
            "type": "string",
            "enum": ["done", "partial", "blocked"],
            "description": "done: the work is finished, even when some checks could not run in your sandbox "
                           "(report those as not_run). partial: work is left undone. blocked: you cannot go on.",
        },
        "summary": {"type": "string"},
        "files_changed": {"type": "array", "items": {"type": "string"}},
        "checks": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["command", "result", "output", "when"],
                "properties": {
                    "command": {"type": "string"},
                    "result": {
                        "type": "string",
                        "enum": ["pass", "fail", "not_run"],
                        "description": "pass or fail: what the check said. not_run: your sandbox could not run "
                                       "it at all (a program, file, host or service it needs is missing), "
                                       "which says nothing about your work; never for a check that ran and failed.",
                    },
                    "output": {"type": "string"},
                    # A failure from before the change shows where the row started; only a
                    # final failure fails the row.
                    "when": {
                        "type": "string",
                        "enum": ["baseline", "final"],
                        "description": "baseline: run before your change, to show the starting state; "
                                       "its failure does not fail the row. final: run on your finished "
                                       "work; its failure fails the row.",
                    },
                },
            },
        },
        "contract_requests": {"type": "array", "items": {"type": "string"}},
        "blockers": {"type": "array", "items": {"type": "string"}},
    },
}
