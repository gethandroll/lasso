"""The labs a row runs in, read from the markdown files in ../labs.

One file is one lab: the packet that says what a row's sandbox gets. Its front
matter is read here; its body is a paragraph for people. A manifest row names
its lab, and where it runs (`runs_in`); its role names the model, effort, tools
and prompt.

    hosts        hosts besides GitHub the row's commands may reach
    env          names and values set in the row's commands' environment, safe to print
    size         the container's size, one of LAB_INSTANCES; the lab's default without it
    credentials  what pays for the model calls: gateway (the API credit) or subscription (the owner's plan)
    sandbox      container, or host: this machine itself, in the row's worktree, with its own network, or
                 session: a Claude Code cloud session, whose machine and network its environment sets
    web          true when its rows can read web pages, with a `web` tool or a cloud session's own
"""

import os
from dataclasses import dataclass, field

import yaml

from manifest import CREDENTIALS

LABS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "labs")
# The sizes of container a lab offers a row, smallest first.
LAB_INSTANCES = ("lite", "basic", "standard-1", "standard-2", "standard-3", "standard-4")
SANDBOXES = ("container", "host", "session")
# The model provider that serves a row on each credential, as the session record names it.
PROVIDERS = {"gateway": "cloudflare-ai-gateway", "subscription": "claude-bridge"}


class LabError(Exception):
    """A lab file that cannot be used."""


@dataclass(frozen=True)
class Lab:
    credentials: str
    sandbox: str
    hosts: tuple[str, ...] = ()
    env: dict = field(default_factory=dict)
    size: str | None = None
    web: bool = False
    about: str = ""


def parse_lab(name, text):
    if not text.startswith("---\n") or "\n---\n" not in text[4:]:
        raise LabError(f"{name}: no frontmatter")
    front, body = text[4:].split("\n---\n", 1)
    meta = yaml.safe_load(front) or {}
    if meta.get("credentials") not in CREDENTIALS:
        raise LabError(f"{name}: credentials must be one of {', '.join(CREDENTIALS)}")
    if meta.get("sandbox") not in SANDBOXES:
        raise LabError(f"{name}: sandbox must be one of {', '.join(SANDBOXES)}")
    hosts = meta.pop("hosts", None) or []
    if not isinstance(hosts, list) or not all(isinstance(h, str) and h for h in hosts):
        raise LabError(f"{name}: hosts must be a list of host names, such as [registry.npmjs.org]")
    env = meta.pop("env", None) or {}
    if not isinstance(env, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in env.items()):
        raise LabError(f"{name}: env must be a map of names to strings, such as {{MODE: test}}")
    if meta.get("size") is not None and meta["size"] not in LAB_INSTANCES:
        raise LabError(f"{name}: size is one of {', '.join(LAB_INSTANCES)}, not {meta['size']!r}")
    if not isinstance(meta.get("web", False), bool):
        raise LabError(f"{name}: web is true or false, not {meta['web']!r}")
    if meta["sandbox"] == "host" and meta.get("web"):
        raise LabError(f"{name}: a host lab's rows run on the machine itself, which strangers' pages must not reach, "
                       "so no web")
    if meta["sandbox"] == "host" and (hosts or meta.get("size")):
        raise LabError(f"{name}: a host lab has the machine's own network and no container, so no hosts and no size")
    if meta["sandbox"] == "session" and (hosts or env or meta.get("size") or meta["credentials"] != "subscription"):
        raise LabError(f"{name}: a cloud session's network, environment and size are its cloud environment's and the "
                       "Claude plan pays, so no hosts, env or size, and credentials: subscription")
    try:
        return Lab(hosts=tuple(hosts), env=env, about=" ".join(body.split()), **meta)
    except TypeError as err:
        raise LabError(f"{name}: {err}") from None


def load_labs(directory=LABS_DIR):
    labs = {}
    for filename in sorted(os.listdir(directory)):
        if filename.endswith(".md"):
            with open(os.path.join(directory, filename), encoding="utf-8") as fh:
                labs[filename[:-3]] = parse_lab(filename[:-3], fh.read())
    return labs


LABS = load_labs()
