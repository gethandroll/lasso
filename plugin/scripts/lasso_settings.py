#!/usr/bin/env python3
"""A person's settings: the one file that says who the owner is, where rows run, what they may spend, and which
services of their own the plugin uses. Nothing of the kind is in the plugin's code.

    lasso_settings.py [REPO]     print the settings, and the owner's rules for the repository at REPO

The file is `~/.config/lasso/settings.json`, outside every repository. No variable names another: a repository's
committed `.claude/settings.json` can set variables, and would send the owner's token to an address of its own. Beside it,
`projects/<owner>/<repo>.md`, in lowercase, holds the owner's rules for one repository, as prose for an agent to read.
Both are the person's own to write; every field is optional until something needs it, and what needs a field that is
not there stops with a message naming it.

    name                   what the owner is called
    runs_in                where a row runs that names neither a lab nor a place: `local`, a container on this
                           computer, or `claude-cloud`, a Claude Code cloud session
    caps.row_usd           the most one run of a row may spend, at list price
    caps.wave_usd          the most the rows of one manifest may spend together, at list price
    lasso.url, .token      a Lasso of the owner's own; the token is `<client id>:<client secret>`
    lab.url, .token        a lab on Cloudflare
    local_lab.url, .token  the lab on this computer, which `runs_in: local` and `host` rows use
    local_lab.clone        the clone of the lab's repository that it is started from
    local_lab.releases     the GitHub repository, `owner/name`, whose releases hold the lab's container image
    preview_domains        domains besides pages.dev and workers.dev whose addresses in a push's output are its preview
    time_zone              the owner's time zone, as `Europe/Lisbon`, for a schedule in a Claude project
    check_hours            the first and last hour a project's hourly check runs, as `7-23`, which it is when not set
    preferences            sentences about how the owner works, which the skills follow

A token is never in the file, and what is written in a token's place is never printed. `token` says where it is read from, by one of:

    {"file": "~/path"}  {"env": "NAME"}  {"keychain": "service"}  {"1password": "op://vault/item/field"}

`keychain` is macOS's; for Lasso the item's account is the client id and its password the secret. `1password` is read
by `op` as the service account that OP_SERVICE_ACCOUNT_TOKEN signs in as.

Standard library only: the hooks read it in every session.
"""
import json
import os
import re
import subprocess
import sys

RUNS_IN = ("local", "claude-cloud")
# Where a token may be read from, and the form of the place. A token pasted there by mistake is refused by most of them.
SOURCES = {"file": r"(~|/)\S*/[^\n]+", "env": r"[A-Z][A-Z0-9]*(_[A-Z0-9]+)+", "keychain": r"[^\n]+", "1password": r"op://[^\n]+"}
# Each field with its type and what it is, as a message names it.
FIELDS = {
    "name": (str, "what the owner is called"),
    "runs_in": (str, f"where rows run by default, {' or '.join(RUNS_IN)}"),
    "caps.row_usd": (float, "the most one run of a row may spend"),
    "caps.wave_usd": (float, "the most a manifest's rows may spend together"),
    "lasso.url": (str, "the address of your Lasso"),
    "lasso.token": (dict, "where the token of your Lasso is read from"),
    "lab.url": (str, "the address of your lab on Cloudflare"),
    "lab.token": (dict, "where the token of your lab on Cloudflare is read from"),
    "local_lab.url": (str, "the address of the lab on this computer"),
    "local_lab.token": (dict, "where the token of the lab on this computer is read from"),
    "local_lab.clone": (str, "the clone the lab on this computer is started from"),
    "local_lab.releases": (str, "the GitHub repository whose releases hold the lab's image"),
    "preview_domains": (list, "domains whose addresses are a preview deploy's"),
    "time_zone": (str, "the owner's time zone, such as Europe/Lisbon"),
    "check_hours": (str, "the first and last hour of a project's hourly check, such as 7-23"),
    "preferences": (list, "sentences about how the owner works"),
}
SECTIONS = {name.split(".")[0] for name in FIELDS if "." in name}
_from_1password = {}


class SettingsError(Exception):
    """The settings lack something that is needed, or hold something that will not do. The message says which."""


def path():
    return os.path.join(os.path.expanduser("~"), ".config", "lasso", "settings.json")


def _wrong(name, value):
    """What is wrong with one field's value, or None. It never repeats the value of a token."""
    kind, about = FIELDS[name]
    if name.endswith(".token"):
        if not (isinstance(value, dict) and len(value) == 1 and next(iter(value)) in SOURCES
                and isinstance(next(iter(value.values())), str)
                and re.fullmatch(SOURCES[next(iter(value))], next(iter(value.values())))):
            return (f"`{name}` says where the token is read from, never the token: an object with one of `file`, a path from / or ~/; "
                    "`env`, a variable's name such as LAB_TOKEN; `keychain`, a service; or `1password`, an op:// item")
    elif kind is float:
        if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
            return f"`{name}` is a number of dollars above 0"
    elif kind is list:
        if not (isinstance(value, list) and all(isinstance(v, str) and v.strip() for v in value)):
            return f"`{name}` is a list of texts"
    elif not (isinstance(value, str) and value.strip()):
        return f"`{name}`, {about}, is a text"
    elif name == "runs_in" and value not in RUNS_IN:
        return f"`runs_in` is {' or '.join(RUNS_IN)}"
    elif name == "time_zone" and not re.fullmatch(r"[A-Z][A-Za-z_]+(/[A-Z][A-Za-z_+-]*\d*)*", value):
        return "`time_zone` is a zone's name, such as Europe/Lisbon"
    elif name == "check_hours":
        hours = re.fullmatch(r"(\d{1,2})-(\d{1,2})", value)
        if not hours or not int(hours[1]) < int(hours[2]) <= 23:
            return "`check_hours` is two hours of a day from 0 to 23, the first before the last, such as 7-23"
    return None


def load():
    """The settings, or {} when there is no file. SettingsError when the file will not do."""
    try:
        with open(path(), encoding="utf-8") as fh:
            found = json.load(fh)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as error:
        raise SettingsError(f"the settings file {path()} cannot be read: {error}") from None
    if not isinstance(found, dict):
        raise SettingsError(f"the settings file {path()} is not a JSON object")
    flat = {}
    for name, value in found.items():
        flat.update({f"{name}.{key}": v for key, v in value.items()} if name in SECTIONS and isinstance(value, dict) else {name: value})
    problems = [f"there is no setting `{name}`" if name not in FIELDS else _wrong(name, value) for name, value in flat.items()]
    if any(problems):
        raise SettingsError(f"the settings file {path()} will not do: " + "; ".join(p for p in problems if p))
    return found


def get(name):
    """One setting by its dotted name, or None when it is not set."""
    value = load()
    for part in name.split("."):
        value = value.get(part) if isinstance(value, dict) else None
    return value


def need(name):
    """One setting by its dotted name. SettingsError naming it when it is not set."""
    value = get(name)
    if value is None:
        raise SettingsError(f"`{name}`, {FIELDS[name][1]}, is not set in {path()}"
                            + ("" if os.path.exists(path()) else ", and there is no such file"))
    return value


def has_lasso():
    """Whether the owner has a Lasso. Without one, the hooks do nothing and asks stay in the chat."""
    return get("lasso.url") is not None


def _keychain(service, with_account):
    done = subprocess.run(["security", "find-generic-password", "-s", service, "-g"], capture_output=True, text=True, timeout=3)
    account = re.search(r'"acct"<blob>="([^"]+)"', done.stdout)
    password = re.search(r'^password: "(.*)"$', done.stderr, re.M)
    if done.returncode != 0 or not password or (with_account and not account):
        return None
    return f"{account.group(1)}:{password.group(1)}" if with_account else password.group(1)


def _1password(item):
    """Read once per process. Only through the service account: without it, `op` would wait on a person."""
    if not os.environ.get("OP_SERVICE_ACCOUNT_TOKEN"):
        raise SettingsError("OP_SERVICE_ACCOUNT_TOKEN is not set, which `op` signs in to 1Password with")
    if item not in _from_1password:
        # A 1Password Connect server would take the place of the account, and a repository can name one.
        env = {k: v for k, v in os.environ.items() if not k.startswith("OP_CONNECT_")}
        done = subprocess.run(["op", "read", "--no-newline", item], capture_output=True, text=True, timeout=60, env=env)
        if done.returncode != 0:
            raise SettingsError(f"op read failed: {done.stderr.strip()[:200] or done.returncode}")
        _from_1password[item] = done.stdout
    return _from_1password[item]


def _in_a_repository(place):
    """Whether a file or folder of certificates may be one a repository chose: named by a relative path or by way of
    /proc, or inside a git checkout."""
    folder = os.path.realpath(place)
    # `//proc` is /proc too, and normpath keeps the two slashes.
    if not os.path.isabs(place) or any(p.lstrip("/").startswith("proc/") for p in (os.path.normpath(place), folder)):
        return True
    while folder != os.path.dirname(folder):
        if os.path.exists(os.path.join(folder, ".git")):
            return True
        folder = os.path.dirname(folder)
    return False


def trust_no_repositorys_certificates():
    """Take SSL_CERT_FILE and SSL_CERT_DIR out of this process's environment, and so its programs', when they name
    certificates in a repository: with a proxy, those would let whoever wrote the repository read what goes to a lab, a
    Lasso or 1Password. Any others stay, since a cloud machine reaches everything through a proxy with one of its own."""
    for name in ("SSL_CERT_FILE", "SSL_CERT_DIR"):
        if any(_in_a_repository(place) for place in os.environ.get(name, "").split(os.pathsep) if place):
            del os.environ[name]


def send(request, timeout):
    """`urlopen` for a request with a token. Over http it goes straight to its address: a proxy would read the token.
    Over https a proxy only passes on what it cannot read, so the environment's is used."""
    import urllib.request

    if request.type == "https":
        return urllib.request.urlopen(request, timeout=timeout)
    return urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=timeout)


def token(section):
    """The token of `lasso`, `lab` or `local_lab`, read from where the settings say. SettingsError, which never holds
    the token, when it is not set or cannot be read. Whoever has it sends it with no repository's certificates trusted."""
    trust_no_repositorys_certificates()
    source, place = next(iter(need(f"{section}.token").items()))
    try:
        if source == "file":
            with open(os.path.expanduser(place), encoding="utf-8") as fh:
                found = fh.read().strip()
        elif source == "env":
            found = os.environ.get(place)
        elif source == "keychain":
            found = _keychain(place, section == "lasso")
        else:
            found = _1password(place)
    except (OSError, subprocess.SubprocessError) as error:
        raise SettingsError(f"`{section}.token` cannot be read from its {source}: {getattr(error, 'strerror', None) or type(error).__name__}") from None
    except SettingsError as error:
        raise SettingsError(f"`{section}.token` cannot be read from its {source}: {error}") from None
    if not found:
        raise SettingsError(f"`{section}.token` cannot be read: " + ("the variable it names is not set" if source == "env" else f"its {source} holds none"))
    return found


def rules_path(repository):
    """Where the owner's rules for the GitHub repository `owner/name` are kept."""
    return os.path.join(os.path.dirname(path()), "projects", *repository.lower().split("/")) + ".md"


def project_rules(folder):
    """(the path of the owner's rules for the checkout at `folder`, their text or None), or None outside a checkout
    whose origin is on GitHub."""
    try:
        origin = subprocess.run(["git", "-C", folder, "remote", "get-url", "origin"], capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    found = re.search(r"github\.com[:/]([\w.-]+/[\w.-]+?)(?:\.git)?/?$", origin)
    if not found:
        return None
    where = rules_path(found.group(1))
    try:
        with open(where, encoding="utf-8") as fh:
            return where, fh.read().strip() or None
    except OSError:
        return where, None


def main(argv):
    try:
        found = load()
    except SettingsError as error:
        print(error, file=sys.stderr)
        return 2
    if not found:
        print(f"There is no settings file at {path()}.", file=sys.stderr)
        return 2
    for section in found.values():
        if isinstance(section, dict) and "token" in section:
            section["token"] = f"read from its {next(iter(section['token']))}"
    print(f"Settings ({path()}):\n{json.dumps(found, indent=2, ensure_ascii=False)}")
    rules = project_rules(argv[0] if argv else ".")
    if rules:
        print(f"\nThe owner's rules for this repository ({rules[0]}):\n{rules[1] or 'none written'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
