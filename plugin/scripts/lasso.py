#!/usr/bin/env python3
"""The one place this plugin talks to Lasso. Hooks, the channel server, and the swarm runner call it.

    lasso.py session --repo R --branch B --session S [--plan P] [--since T]   GET  /api/session
    lasso.py read --plan K                                                     GET  /api/plans/<key>
    lasso.py brief [--repo R ...]                                              GET  /api/brief (prints its text)
    lasso.py unit   < json                                                     PUT  /api/units/<key>
    lasso.py plan   < json                                                     PUT  /api/plans/<key>
    lasso.py ask    < json                                                     POST /api/asks
    lasso.py attach --key K [--type T] FILE                                    PUT  /api/files/<key>
    lasso.py attach --key K --type T < bytes                                   PUT  /api/files/<key>
    lasso.py landing --plan K < json                                           POST /api/plans/<key>/landing
    lasso.py asks [--status S] [--plan P]                                      GET  /api/asks
    lasso.py owing                                                             GET  /api/owing
    lasso.py dispatch [--status S] [--plan P] [--session S] [--repo R]         GET  /api/dispatch
    lasso.py claim --id ID [--by BY] [--session S]                             POST /api/dispatch/<id>/claim
    lasso.py done --id ID                                                      POST /api/dispatch/<id>/done
    lasso.py close --key K < json                                              POST /api/asks/<key>/close
    lasso.py bind --plan K [--cwd DIR] [--session S]                           local: write <git-dir>/lasso-plans/<session>

Each remote command but `brief` prints Lasso's answer as JSON; `brief` prints the coordinator's state as text. On any failure (no network, a refused read,
5 seconds passed) it prints nothing and exits 0: a session is never held up or told about Lasso's troubles. So only an
answer on stdout says that a write was taken.
Where Lasso is and where its token is read from are the owner's settings (lasso_settings.py): one that is missing, or a
token that is not where they say, is named on stderr, and the exit is 2.
A write that Lasso refuses, with its reason, is the caller's to put right: it says the reason on stderr and exits 1.
A body on stdin that will not do (none, no JSON, no `key` where one is needed) is the caller's mistake, not
Lasso's: it sends nothing, says what it needed on stderr and exits 2.
`attach` with a FILE is an agent's own step, not a hook's: it works the type out from the file's name, has a minute,
and when the file was not kept says why on stderr and exits 1.
"""
import argparse
import http.client
import json
import os
import sys
import threading
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lasso_settings

TIMEOUT = 5
FILE_TIMEOUT = 60
FILE_MAX_MIB = 10  # FILE_MAX_BYTES in src/shared/records.ts
# The types Lasso keeps (FILE_TYPES in src/shared/records.ts), by a file's extension.
TYPES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml",
    ".mp4": "video/mp4", ".webm": "video/webm", ".pdf": "application/pdf", ".html": "text/html", ".md": "text/markdown",
}


def credential():
    """The token Lasso is asked with, as (client id, secret), from where the owner's settings say it is.
    lasso_settings.SettingsError when they name no Lasso, or the token is not there."""
    lasso_settings.need("lasso.url")
    client_id, _, secret = lasso_settings.token("lasso").partition(":")
    if not secret:
        raise lasso_settings.SettingsError("`lasso.token` is not of the form `<client id>:<client secret>`")
    return client_id, secret


class QuietParser(argparse.ArgumentParser):
    """A parser that ends a bad command line in silence, exit 0, like every other failure."""

    def error(self, message):
        raise SystemExit(0)


class BadBody(Exception):
    """A command's stdin body that will not do; its message says what the command needs."""


class Refusal(Exception):
    """A write Lasso refused; its message is Lasso's reason."""


class NotKept(Exception):
    """A file on disk that Lasso does not have; its message says why."""


BODIES = {
    "attach": "the file's bytes",
    "close": 'a JSON object: {"status": "done|dropped", "reason": "..."}',
    "landing": 'a JSON object: {"where": "branch|pr|preview|main", "url": "...", "pr": 0, "commit": "..."}',
    "ask": "a JSON object: the ask",
    "unit": 'a JSON object with its "key"',
    "plan": 'a JSON object with its "key"',
}


def segment(key):
    """A key as one path segment, with no `/` left."""
    return urllib.parse.quote(key, safe="")


def keyed(body):
    """The `key` of a JSON object body, or None when it has none. ValueError when the body is no JSON object."""
    record = json.loads(body)
    if not isinstance(record, dict):
        raise ValueError("not a JSON object")
    key = record.get("key")
    return key if isinstance(key, str) and key else None


def bind_worktree(plan_key, cwd=None, session=None):
    """Binds this session (`session`, else `CLAUDE_CODE_SESSION_ID`) to `plan_key` in this checkout, on its branch
    (hooklib's binding), so the session's restarts attach to the same plan. Other sessions keep their own bindings.

    Answers `{"plan", "path"}` as JSON, or None with no session, no checkout on a branch, a plan of another repo
    than this checkout's, or a binding that cannot be written.
    """
    hooks = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "hooks")
    if hooks not in sys.path:
        sys.path.insert(0, hooks)
    import hooklib

    session = session or os.environ.get("CLAUDE_CODE_SESSION_ID")
    path = hooklib.bind_plan(cwd or os.getcwd(), plan_key, session)
    return json.dumps({"plan": plan_key.strip(), "path": path}) if path else None


def request_for(args):
    """The (method, path, body, content type) the command names. BadBody when its stdin body will not do."""
    if args.command == "session":
        query = {"repo": args.repo, "branch": args.branch, "session": args.session}
        if args.plan:
            query["plan"] = args.plan
        if args.since is not None:
            query["since"] = args.since
        return "GET", "/api/session?" + urllib.parse.urlencode(query), None, None
    if args.command == "read":
        return "GET", "/api/plans/" + segment(args.plan), None, None
    if args.command == "brief":
        query = [("repo", repo) for repo in args.repo or []]
        return "GET", "/api/brief" + (("?" + urllib.parse.urlencode(query)) if query else ""), None, None
    if args.command == "asks":
        query = {k: v for k, v in (("status", args.status), ("plan", args.plan)) if v}
        return "GET", "/api/asks" + (("?" + urllib.parse.urlencode(query)) if query else ""), None, None
    if args.command == "owing":
        return "GET", "/api/owing", None, None
    if args.command == "dispatch":
        query = {k: v for k, v in (("status", args.status), ("plan", args.plan), ("session", args.session), ("repo", args.repo)) if v}
        suffix = ("?" + urllib.parse.urlencode(query)) if query else ""
        return "GET", "/api/dispatch" + suffix, None, None
    if args.command == "claim":
        payload = json.dumps({k: v for k, v in (("by", args.by), ("session", args.session)) if v}).encode()
        return "POST", f"/api/dispatch/{segment(args.id)}/claim", payload, "application/json"
    if args.command == "done":
        return "POST", f"/api/dispatch/{segment(args.id)}/done", b"{}", "application/json"
    if args.command == "attach" and not args.type:
        raise BadBody("attach needs --type with bytes on stdin, or a FILE")
    if sys.stdin.isatty():
        raise BadBody(f"{args.command} needs {BODIES[args.command]} on stdin")
    body = sys.stdin.buffer.read()
    if args.command == "attach":
        return "PUT", "/api/files/" + segment(args.key), body, args.type
    try:
        key = keyed(body)
    except ValueError:
        raise BadBody(f"{args.command} needs {BODIES[args.command]} on stdin") from None
    if args.command == "close":
        return "POST", f"/api/asks/{segment(args.key)}/close", body, "application/json"
    if args.command == "landing":
        return "POST", f"/api/plans/{segment(args.plan)}/landing", body, "application/json"
    if args.command == "ask":
        return "POST", "/api/asks", body, "application/json"
    if key is None:
        raise BadBody(f"{args.command} needs {BODIES[args.command]} on stdin")
    return "PUT", f"/api/{args.command}s/{segment(key)}", body, "application/json"


def exchange(method, path, body, content_type, token, timeout):
    """Lasso's answer as (status, text). Never follows a redirect."""
    base = urllib.parse.urlsplit(lasso_settings.need("lasso.url"))
    connection_class = http.client.HTTPSConnection if base.scheme == "https" else http.client.HTTPConnection
    connection = connection_class(base.hostname, base.port, timeout=timeout)
    # A zone's Browser Integrity Check, on by default, turns away a request that names no user agent.
    headers = {"CF-Access-Client-Id": token[0], "CF-Access-Client-Secret": token[1], "User-Agent": "lasso"}
    if content_type is not None:
        headers["content-type"] = content_type
    try:
        connection.request(method, base.path.rstrip("/") + path, body=body, headers=headers)
        response = connection.getresponse()
        return response.status, response.read().decode("utf-8")
    finally:
        connection.close()


def send(method, path, body, content_type, token):
    """Lasso's answer as text when it is a 2xx with a JSON body, else None."""
    status, text = exchange(method, path, body, content_type, token, TIMEOUT)
    if not 200 <= status < 300:
        return None
    json.loads(text)
    return text


def reason_of(text):
    """The reason in a refusal's JSON, with each field that would not do, or None when it holds none."""
    try:
        refusal = json.loads(text)
        fields = [f"{'.'.join(map(str, issue['path']))}: {issue['message']}" for issue in refusal.get("detail") or []]
        return ": ".join([refusal["error"], *(["; ".join(fields)] if fields else [])])
    except (ValueError, KeyError, TypeError, AttributeError):
        return None


def write(command, method, path, body, content_type, token):
    """Lasso's answer to a write as text, or None when it failed. Refusal when Lasso refused it and said why."""
    status, text = exchange(method, path, body, content_type, token, TIMEOUT)
    if 400 <= status < 500 and reason_of(text):
        raise Refusal(f"Lasso refused the {command}: {reason_of(text)}")
    if not 200 <= status < 300:
        return None
    json.loads(text)
    return text


def attach_file(args):
    """Sends the file at `args.file` and gives back the attachment Lasso answers. NotKept when it is not kept."""
    extension = os.path.splitext(args.file)[1].lower()
    content_type = args.type or TYPES.get(extension)
    if content_type is None:
        raise NotKept(f"{args.file} is of no type Lasso keeps: one of {' '.join(TYPES)}")
    try:
        if os.path.getsize(args.file) > FILE_MAX_MIB * 1024 * 1024:
            raise NotKept(f"{args.file} is over {FILE_MAX_MIB} MiB")
        with open(args.file, "rb") as file:
            body = file.read()
    except OSError as error:
        raise NotKept(str(error)) from None
    token = credential()
    try:
        status, text = exchange("PUT", "/api/files/" + segment(args.key), body, content_type, token, FILE_TIMEOUT)
    except (OSError, ValueError, http.client.HTTPException):
        raise NotKept("Lasso could not be reached") from None
    if status == 200:
        return text
    try:
        why = json.loads(text)["error"]
    except (ValueError, KeyError, TypeError):
        why = "it gave no reason"
    raise NotKept(f"Lasso answered {status}: {why}")


def run(args):
    """Do the command and give back what to print, or None. BadBody when its stdin body will not do, Refusal when Lasso
    refuses a write."""
    if args.command == "bind":
        return bind_worktree(args.plan, args.cwd, args.session)
    if args.command == "attach" and args.file:
        return attach_file(args)
    request = request_for(args)
    token = credential()
    answer = send(*request, token) if request[0] == "GET" else write(args.command, *request, token)
    if answer is not None and args.command == "brief":
        return json.loads(answer)["text"]
    return answer


def within_deadline(args):
    """`run` with TIMEOUT seconds in all, or FILE_TIMEOUT for a file on disk; a command still going then is given up, its
    answer unprinted. A body that will not do comes back as its BadBody, a write refused as its Refusal, a file not kept as its NotKept,
    a setting that is missing as its SettingsError."""
    result = []
    of_file = args.command == "attach" and args.file

    def work():
        try:
            result.append(run(args))
        except (BadBody, Refusal, NotKept, lasso_settings.SettingsError) as bad:
            result.append(bad)
        except BaseException:  # Any failure is silent, and its message may hold the credential.
            pass

    worker = threading.Thread(target=work, daemon=True)
    worker.start()
    worker.join(FILE_TIMEOUT if of_file else TIMEOUT)
    if worker.is_alive() or not result:
        return NotKept("Lasso did not answer in time") if of_file else None
    return result[0]


def main(argv):
    # Hooks send `attach` well formed; an agent types it, and is told what was wrong with it.
    parser = (argparse.ArgumentParser if argv[:1] == ["attach"] else QuietParser)(prog="lasso.py")
    commands = parser.add_subparsers(dest="command", required=True)
    session = commands.add_parser("session")
    for name in ("--repo", "--branch", "--session"):
        session.add_argument(name, required=True)
    session.add_argument("--plan")
    session.add_argument("--since")
    commands.add_parser("read").add_argument("--plan", required=True)
    commands.add_parser("brief").add_argument("--repo", action="append")
    for name in ("unit", "plan", "ask"):
        commands.add_parser(name)
    attach = commands.add_parser("attach")
    attach.add_argument("--key", required=True)
    attach.add_argument("--type")
    attach.add_argument("file", nargs="?")
    landing = commands.add_parser("landing")
    landing.add_argument("--plan", required=True)
    asks = commands.add_parser("asks")
    asks.add_argument("--status")
    asks.add_argument("--plan")
    commands.add_parser("owing")
    disp = commands.add_parser("dispatch")
    for name in ("--status", "--plan", "--session", "--repo"):
        disp.add_argument(name)
    claim = commands.add_parser("claim")
    claim.add_argument("--id", required=True)
    claim.add_argument("--by")
    claim.add_argument("--session")
    commands.add_parser("done").add_argument("--id", required=True)
    commands.add_parser("close").add_argument("--key", required=True)
    bind = commands.add_parser("bind")
    bind.add_argument("--plan", required=True)
    bind.add_argument("--cwd")
    bind.add_argument("--session")
    answer = within_deadline(parser.parse_args(argv))
    if isinstance(answer, BadBody):
        sys.stderr.write(f"lasso.py: {answer}; sent nothing\n")
        return 2
    if isinstance(answer, lasso_settings.SettingsError):
        sys.stderr.write(f"lasso.py: {answer}\n")
        return 2
    if isinstance(answer, Refusal):
        sys.stderr.write(f"lasso.py: {answer}\n")
        return 1
    if isinstance(answer, NotKept):
        sys.stderr.write(f"lasso.py: the file was not attached: {answer}\n")
        return 1
    if answer is not None:
        sys.stdout.write(answer if answer.endswith("\n") else answer + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    try:
        code = main(sys.argv[1:])
    except Exception:
        code = 0
    sys.stderr.flush()
    os._exit(code)  # Leaves at once, even with a request still hanging in its thread.
