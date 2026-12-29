"""A local stand-in for Lasso that the plugin's tests run against. It records every request it is sent.

    with FakeLasso() as lasso:
        ... run a hook or lasso.py with settings_file.lasso_env(lasso.url) ...
        lasso.requests  # [{"method", "path", "headers", "body"}], in the order they came

`delay` holds each answer back that many seconds; `status` answers every request with that status;
`session` is what GET /api/session answers; `refused` lists paths answered 400, as Lasso refuses a claim taken already; `refusal` is what a refusal says;
`dispatches` is the list GET /api/dispatch answers, by `status` and `plan` (a test may change it while a client polls);
a claim marks one claimed, and `lost` lists claim paths that do so and then answer 500, as a cut connection would look.
A write answers the JSON it was sent, as Lasso answers the record.
"""
import json
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

EMPTY_SESSION = {"unit": None, "plan": None, "open": [], "settled": []}


BRIEF = "acme/app\n  plan building feature-x Feature X"


class FakeLasso:
    def __init__(self, delay=0.0, status=200, session=None, refused=(), dispatches=None, lost=(), refusal=None):
        self.delay, self.status, self.session, self.refused = delay, status, session or EMPTY_SESSION, set(refused)
        self.dispatches = dispatches
        self.lost = set(lost)
        self.refusal = refusal or {"error": "refused"}
        self.claiming = threading.Lock()
        self.requests = []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def answer(self):
                length = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(length) if length else b""
                fake.requests.append({"method": self.command, "path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body})
                time.sleep(fake.delay)
                status = 400 if self.path in fake.refused else fake.status
                if status == 200 and self.path.endswith("/claim") and fake.dispatches is not None:
                    status = fake.claim(self.path.split("/")[3], json.loads(body or b"{}").get("by"))
                    status = 500 if self.path in fake.lost else status
                if status != 200:
                    out = json.dumps(fake.refusal).encode()
                elif self.command == "GET" and self.path.startswith("/api/session"):
                    out = json.dumps(fake.session).encode()
                elif self.command == "GET" and self.path.startswith("/api/dispatch") and fake.dispatches is not None:
                    out = json.dumps({"dispatches": fake.asked_for(self.path)}).encode()
                elif self.command == "GET" and self.path.startswith("/api/brief"):
                    out = json.dumps({"text": BRIEF}).encode()
                elif self.path.startswith("/api/files/"):
                    key = self.path[len("/api/files/"):]
                    out = json.dumps({"name": key.rsplit("%2F", 1)[-1], "type": self.headers.get("content-type"), "key": key.replace("%2F", "/")}).encode()
                else:
                    out = body or b"{}"
                try:
                    self.send_response(status)
                    self.send_header("content-type", "application/json")
                    self.send_header("content-length", str(len(out)))
                    self.end_headers()
                    self.wfile.write(out)
                except OSError:
                    pass  # The caller gave up waiting.

            do_GET = do_PUT = do_POST = do_DELETE = answer

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def asked_for(self, path):
        query = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(path).query))
        statuses = query.get("status", "").split(",")
        return [d for d in list(self.dispatches) if (statuses == [""] or d.get("status", "pending") in statuses) and query.get("plan") in (None, d.get("plan"))]

    def claim(self, id, by):
        """Claims a pending dispatch once: 200, or 400 when there is none to claim."""
        with self.claiming:
            for dispatch in list(self.dispatches):
                if dispatch["id"] == id and dispatch.get("status", "pending") == "pending":
                    dispatch.update(status="claimed", claimed_by=by)
                    return 200
        return 400

    def __enter__(self):
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.server.shutdown()
        self.server.server_close()


def closed_port():
    """An address nothing listens on."""
    server = ThreadingHTTPServer(("127.0.0.1", 0), BaseHTTPRequestHandler)
    port = server.server_address[1]
    server.server_close()
    return f"http://127.0.0.1:{port}"
