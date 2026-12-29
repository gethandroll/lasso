"""What a proxy and a certificate file in the environment do to a request that carries a token: a repository can set both
in its `.claude/settings.json`, and a cloud machine reaches everything through its own."""
import os
import select
import shutil
import socket
import socketserver
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "skills", "code", "scripts"))

import swarm  # noqa: E402
from settings_file import settings_env  # noqa: E402

PROXIES = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy")


class Proxy(socketserver.BaseRequestHandler):
    """A proxy that keeps what it is sent, and tunnels every CONNECT to `target`, whatever host it names."""

    def handle(self):
        head = self.request.recv(65536)
        self.server.seen.append(head)
        if not head.startswith(b"CONNECT"):
            self.request.sendall(b"HTTP/1.0 200 OK\r\ncontent-length: 2\r\n\r\n{}")
            return
        with socket.create_connection(self.server.target) as there:
            self.request.sendall(b"HTTP/1.0 200 OK\r\n\r\n")
            pair = {self.request: there, there: self.request}
            while True:
                for side in select.select(list(pair), [], [], 5)[0] or [None]:
                    data = side.recv(65536) if side else b""
                    if not data:
                        return
                    pair[side].sendall(data)


class Lab(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.seen.append(self.headers["Authorization"])
        self.send_response(200)
        self.send_header("content-length", "2")
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args):
        pass


class Network(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = os.path.realpath(folder.name)
        self.repo, self.machine = os.path.join(self.dir, "repo"), os.path.join(self.dir, "machine")
        os.makedirs(self.machine)
        subprocess.run(["git", "init", "-q", self.repo], check=True)
        self.lab, self.proxy = self.serve(ThreadingHTTPServer(("127.0.0.1", 0), Lab)), self.serve(socketserver.ThreadingTCPServer(("127.0.0.1", 0), Proxy))
        self.proxy.target = self.lab.server_address
        self.through = f"http://127.0.0.1:{self.proxy.server_address[1]}"

    def serve(self, server):
        server.seen, server.daemon_threads = [], True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def certificate(self, folder):
        """Put the lab behind TLS as lab.example, and return the path in `folder` of the certificate that vouches for it."""
        made, key = os.path.join(folder, "ca.pem"), os.path.join(self.dir, "key.pem")
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=lab.example",
                        "-addext", "subjectAltName=DNS:lab.example", "-keyout", key, "-out", made], check=True, capture_output=True)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(made, key)
        self.lab.socket = context.wrap_socket(self.lab.socket, server_side=True)
        return made

    def call(self, runs_in, section, url, **env):
        settings = settings_env({section: {"url": url, "token": {"env": "A_TOKEN"}}}, A_TOKEN="secret")
        with mock.patch.dict(os.environ):
            for name in (*PROXIES, "SSL_CERT_FILE", "SSL_CERT_DIR"):
                os.environ.pop(name, None)
            os.environ.update({**settings, **env})
            urllib.request.install_opener(None)  # It keeps the proxies of its first request.
            before = os.getcwd()
            os.chdir(self.repo)
            try:
                return swarm.lab_call("GET", "/spend", runs_in=runs_in)
            finally:
                os.chdir(before)

    def test_a_lab_over_http_is_never_reached_through_a_proxy(self):
        url = f"http://127.0.0.1:{self.lab.server_address[1]}"
        for runs_in, section in (("local", "local_lab"), ("cloudflare", "lab")):
            self.assertEqual(self.call(runs_in, section, url, HTTP_PROXY=self.through, http_proxy=self.through, ALL_PROXY=self.through), {})
        self.assertEqual((self.lab.seen, self.proxy.seen), (["Bearer secret"] * 2, []))

    def test_a_proxy_with_certificates_a_repository_holds_gets_no_token(self):
        made = self.certificate(self.repo)
        linked = os.path.join(self.machine, "linked.pem")
        os.symlink(made, linked)
        folder = os.path.join(self.repo, "cas")
        os.makedirs(folder)
        shutil.copy(made, folder)
        subprocess.run(["openssl", "rehash", folder], check=True, capture_output=True)
        for env in ({"SSL_CERT_FILE": "ca.pem"}, {"SSL_CERT_FILE": made}, {"SSL_CERT_FILE": "/proc/self/cwd/ca.pem"},
                    {"SSL_CERT_FILE": "//proc/self/cwd/ca.pem"}, {"SSL_CERT_FILE": "//proc/self/environ"},
                    {"SSL_CERT_FILE": linked}, {"SSL_CERT_DIR": "cas"}, {"SSL_CERT_DIR": f"/etc/ssl/certs:{folder}"}):
            with self.subTest(env=env):
                found = self.call("cloudflare", "lab", "https://lab.example", HTTPS_PROXY=self.through, **env)
                self.assertIn("CERTIFICATE_VERIFY_FAILED", found["reason"])
        self.assertEqual((self.lab.seen, len(self.proxy.seen)), ([], 8))
        self.assertNotIn(b"secret", b"".join(self.proxy.seen))

    def test_a_proxy_with_the_machines_own_certificates_works_as_on_a_cloud_machine(self):
        found = self.call("cloudflare", "lab", "https://lab.example", HTTPS_PROXY=self.through, SSL_CERT_FILE=self.certificate(self.machine))
        self.assertEqual((found, self.lab.seen), ({}, ["Bearer secret"]))
        # The proxy carried it, and could not read it.
        self.assertTrue(self.proxy.seen[0].startswith(b"CONNECT lab.example:443"))
        self.assertNotIn(b"secret", self.proxy.seen[0])

    def test_a_path_that_ends_in_proc_is_refused_however_it_is_written(self):
        link = os.path.join(self.machine, "environ")
        os.symlink("/proc/self/environ", link)
        for place in ("/proc/self/environ", "//proc/self/environ", "///proc/self/environ", "/etc/../proc/self/environ", link):
            with mock.patch.dict(os.environ, {"SSL_CERT_FILE": place}):
                swarm.lasso_settings.trust_no_repositorys_certificates()
                self.assertNotIn("SSL_CERT_FILE", os.environ, place)

    def test_1password_is_asked_with_no_certificates_of_a_repositorys(self):
        env = settings_env({"lab": {"url": "https://lab.example", "token": {"1password": "op://vault/item/field"}}}, OP_SERVICE_ACCOUNT_TOKEN="ops")
        for place, kept in ((os.path.join(self.repo, "ca.pem"), False), (os.path.join(self.machine, "ca.pem"), True)):
            swarm.lasso_settings._from_1password.clear()
            self.addCleanup(swarm.lasso_settings._from_1password.clear)
            with mock.patch.dict(os.environ, {**env, "SSL_CERT_FILE": place}), \
                    mock.patch.object(swarm.lasso_settings.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "t", "")) as run:
                swarm.lasso_settings.token("lab")
            self.assertEqual("SSL_CERT_FILE" in run.call_args.kwargs["env"], kept)


if __name__ == "__main__":
    unittest.main()
