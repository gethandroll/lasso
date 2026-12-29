/**
 * A container's way out, with no container: the proxy's decisions as
 * functions, then the image's relay and the proxy run here as they are, with real
 * `git` and TLS going through them to a stand-in for GitHub (`git http-backend`)
 * and for a named host (a self-signed server), both on the loopback address.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { connect, createServer as tcpServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as tlsServer, connect as tlsConnect } from "node:tls";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { egress, gitRequest, serverName, tunnelHost, type Egress } from "../adapters/local/egress.ts";

const TOKEN = "ghp_stand_in_token";
const BASIC = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
const RELAY = join(fileURLToPath(import.meta.url), "../../relay/relay.mjs");

const listening = (server: { listen(port: number, host: string, done: () => void): unknown; address(): unknown }) =>
	new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

/** The bytes a TLS client opens with, for `servername` or none. */
async function clientHello(servername?: string): Promise<Buffer> {
	let got: (bytes: Buffer) => void;
	const bytes = new Promise<Buffer>((done) => (got = done));
	const server = tcpServer((socket) => socket.once("data", (data) => (got(data as Buffer), socket.destroy())));
	const port = await listening(server);
	const client = tlsConnect({ host: "127.0.0.1", port, ...(servername ? { servername } : {}) });
	client.on("error", () => {});
	const hello = await bytes;
	client.destroy();
	server.close();
	return hello;
}

describe("the git gateway's rules", () => {
	const url = (path: string) => `http://github.com${path}`;

	it("passes git's fetch requests for the row's repository, and its push's only while pushing", () => {
		expect(gitRequest("GET", url("/o/r.git/info/refs?service=git-upload-pack"), "o/r", false)).toEqual({ path: "/o/r.git/info/refs?service=git-upload-pack", pushes: false });
		expect(gitRequest("POST", url("/o/r.git/git-upload-pack"), "o/r", false)).toEqual({ path: "/o/r.git/git-upload-pack", pushes: false });
		expect(gitRequest("GET", url("/o/r.git/info/refs?service=git-receive-pack"), "o/r", false)).toBeUndefined();
		expect(gitRequest("POST", url("/o/r.git/git-receive-pack"), "o/r", false)).toBeUndefined();
		expect(gitRequest("GET", url("/o/r.git/info/refs?service=git-receive-pack"), "o/r", true)?.pushes).toBe(false);
		expect(gitRequest("POST", url("/o/r.git/git-receive-pack"), "o/r", true)?.pushes).toBe(true);
	});

	it.each([
		["GET", url("/o/other.git/info/refs?service=git-upload-pack")],
		["GET", url("/o/r.git/../other.git/info/refs?service=git-upload-pack")],
		["GET", url("/o/r.git/info/refs?service=git-upload-pack&service=git-receive-pack")],
		["GET", url("/o/r.git/info/refs")],
		["GET", url("/o/r/info/refs?service=git-upload-pack")],
		["GET", url("/repos/o/r")],
		["PUT", url("/o/r.git/git-upload-pack")],
		["GET", "http://api.github.com/o/r.git/info/refs?service=git-upload-pack"],
		["GET", "http://github.com.evil.test/o/r.git/info/refs?service=git-upload-pack"],
		["GET", "/o/r.git/info/refs?service=git-upload-pack"],
	])("refuses %s %s", (method, asked) => {
		expect(gitRequest(method, asked, "o/r", true)).toBeUndefined();
	});
});

describe("a tunnel's rules", () => {
	it("tunnels only to a named host's port 443, and never to github.com", () => {
		const hosts = ["registry.npmjs.org", "github.com"];
		expect(tunnelHost("registry.npmjs.org:443", hosts)).toBe("registry.npmjs.org");
		expect(tunnelHost("Registry.NPMJS.org:443", hosts)).toBe("registry.npmjs.org");
		for (const refused of ["example.com:443", "registry.npmjs.org:80", "registry.npmjs.org", "evil.registry.npmjs.org:443", "github.com:443", "127.0.0.1:443"]) {
			expect(tunnelHost(refused, hosts), refused).toBeUndefined();
		}
	});

	it("reads the server name of a real ClientHello, however it arrives", async () => {
		const hello = await clientHello("allowed.test");
		expect(serverName(hello)).toEqual({ name: "allowed.test" });
		expect(serverName(hello.subarray(0, 3))).toBeUndefined();
		expect(serverName(hello.subarray(0, hello.length - 1))).toBeUndefined();
	});

	it("refuses what names no server or is not TLS", async () => {
		expect(serverName(await clientHello())).toEqual({ refused: "it does not name one server" });
		expect(serverName(Buffer.from("GET / HTTP/1.1\r\n"))).toHaveProperty("refused");
		// A record too short to hold the ClientHello it starts.
		const hello = await clientHello("allowed.test");
		const split = Buffer.from(hello.subarray(0, 45));
		split.writeUInt16BE(40, 3);
		expect(serverName(split)).toHaveProperty("refused");
	});
});

describe("the relay, when a connection to the host goes wrong before the host has answered", () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "relay-")));
	const path = join(dir, "host.sock");
	let relay: ChildProcess;
	let port: number;

	beforeAll(async () => {
		relay = spawn(process.execPath, [RELAY, path, "0"], { stdio: ["ignore", "pipe", "inherit"] });
		port = await new Promise<number>((done) => relay.stdout!.once("data", (said) => done(Number(String(said).match(/relay on (\d+)/)![1]))));
	});
	afterAll(() => {
		relay.kill();
		rmSync(dir, { recursive: true, force: true });
	});

	/** A connection the host dials, once the relay holds it. */
	const dial = async (taken: (socket: Socket) => void) => {
		const socket = connect(path);
		socket.on("error", () => {});
		socket.once("data", () => taken(socket));
		await new Promise((done) => socket.once("connect", done));
		return socket;
	};

	it.each([
		["stays silent, as one whose first byte was lost", () => {}],
		["closes", (socket: Socket) => void socket.destroy()],
	])("gives the client the next connection when one %s", async (_, wrong) => {
		await dial(wrong);
		await dial((socket) => {
			socket.on("data", (asked) => socket.end(`heard ${asked}`));
			socket.write("\n");
		});
		const answer = await new Promise<string>((done) => {
			const client = connect(port, "127.0.0.1", () => client.write("hello"));
			let got = "";
			client.on("data", (chunk) => (got += chunk));
			client.on("error", () => {});
			client.on("close", () => done(got));
		});
		expect(answer).toBe("heard hello");
	}, 15_000);

	it("leaves a connection alone when it opens, which is when Apple's socket can lose it", async () => {
		const client = connect(port, "127.0.0.1");
		client.on("error", () => {});
		await new Promise((done) => client.once("connect", done));
		const dialled = Date.now();
		const taken = await new Promise<number>((done) => void dial(() => done(Date.now())));
		expect(taken - dialled).toBeGreaterThanOrEqual(150);
		client.destroy();
	});

	it("waits longer on each connection, so a host too busy to answer in time still serves the client", async () => {
		// Each connection is answered after 3 seconds, which is past what the first is given.
		const slow = async (): Promise<Socket> => dial((socket) => {
			void slow();
			setTimeout(() => {
				socket.on("data", (asked) => socket.end(`heard ${asked}`));
				socket.write("\n");
			}, 3000);
		});
		await slow();
		const answer = await new Promise<string>((done) => {
			const client = connect(port, "127.0.0.1", () => client.write("hello"));
			let got = "";
			client.on("data", (chunk) => (got += chunk));
			client.on("close", () => done(got));
		});
		expect(answer).toBe("heard hello");
	}, 30_000);
});

describe("through the relay and the proxy", () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "egress-")));
	/** What reached the stand-in for GitHub. */
	const seen: { url: string; authorization?: string }[] = [];
	const tunnelled: string[] = [];
	const log: string[] = [];
	let github: Server;
	let named: ReturnType<typeof tlsServer>;
	let relay: ChildProcess;
	let proxy: Egress;
	let port: number;

	const environment = { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" } as unknown as NodeJS.ProcessEnv;

	/** Run git without blocking this process, which is the proxy. */
	const git = (cwd: string, ...args: string[]) =>
		new Promise<{ code: number | null; output: string }>((done) => {
			// As the container's git is set up by the sandbox.
			const settings = [`http.proxy=http://127.0.0.1:${port}`, "url.http://github.com/.insteadOf=https://github.com/", "user.name=t", "user.email=t@invalid", "commit.gpgsign=false"];
			const child = spawn("git", [...settings.flatMap((setting) => ["-c", setting]), ...args], { cwd, env: environment });
			let output = "";
			child.stdout.on("data", (chunk) => (output += chunk));
			child.stderr.on("data", (chunk) => (output += chunk));
			child.on("close", (code) => done({ code, output }));
		});

	/** Ask the relay for `CONNECT authority`, as a client with `HTTPS_PROXY` does. */
	const tunnel = (authority: string) =>
		new Promise<{ status: number; body: string; socket: Socket }>((done) => {
			const socket = connect(port, "127.0.0.1", () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
			let got = "";
			const read = (chunk: Buffer) => {
				got += chunk;
				const end = got.indexOf("\r\n\r\n");
				const status = Number(got.split(" ")[1]);
				if (end < 0 || status !== 200) return;
				socket.off("data", read);
				done({ status, body: "", socket });
			};
			socket.on("data", read);
			socket.on("error", () => {});
			socket.on("close", () => done({ status: Number(got.split(" ")[1]), body: got.slice(got.indexOf("\r\n\r\n") + 4), socket }));
		});

	/** Speak TLS for `servername` over a tunnel: what the far end says, or `closed`. */
	const speak = (socket: Socket, servername: string) =>
		new Promise<string>((done) => {
			const secure = tlsConnect({ socket, servername, rejectUnauthorized: false });
			let said = "";
			secure.on("data", (chunk) => (said += chunk));
			secure.on("error", () => {});
			secure.on("close", () => done(said || "closed"));
		});

	beforeAll(async () => {
		execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", join(dir, "o/r.git")], { env: environment });
		execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", join(dir, "o/other.git")], { env: environment });

		github = createServer((request, response) => {
			seen.push({ url: request.url!, authorization: request.headers.authorization });
			if (request.headers.authorization !== BASIC) return void response.writeHead(401).end();
			const url = new URL(request.url!, "http://stand-in");
			const backend = spawn("git", ["http-backend"], {
				env: {
					...environment,
					GIT_PROJECT_ROOT: dir,
					GIT_HTTP_EXPORT_ALL: "1",
					REMOTE_USER: "t",
					PATH_INFO: url.pathname,
					QUERY_STRING: url.search.slice(1),
					REQUEST_METHOD: request.method!,
					CONTENT_TYPE: request.headers["content-type"] ?? "",
					...(request.headers["content-length"] ? { CONTENT_LENGTH: request.headers["content-length"] } : {}),
					HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
					GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
				},
			});
			request.pipe(backend.stdin);
			const chunks: Buffer[] = [];
			backend.stdout.on("data", (chunk) => chunks.push(chunk));
			backend.on("close", () => {
				const all = Buffer.concat(chunks);
				const end = all.indexOf("\r\n\r\n");
				const headers = Object.fromEntries(all.subarray(0, end).toString().split("\r\n").map((one: string) => one.split(": ") as [string, string]));
				const status = parseInt(headers.Status ?? "200", 10);
				delete headers.Status;
				response.writeHead(status, headers).end(all.subarray(end + 4));
			});
		});
		const githubPort = await listening(github);

		execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=allowed.test"], { stdio: "ignore" });
		named = tlsServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (socket) => {
			socket.on("error", () => {});
			socket.end("hello from the named host");
		});
		const namedPort = await listening(named);

		const path = join(dir, "egress.sock");
		// The proxy first, as it is when a container is still starting.
		proxy = egress({
			socket: path,
			repository: "o/r",
			hosts: ["allowed.test"],
			githubToken: TOKEN,
			log: (one) => log.push(one),
			upstream: {
				github: (options) => httpRequest({ ...options, host: "127.0.0.1", port: githubPort }),
				tunnel: (host) => (tunnelled.push(host), connect(namedPort, "127.0.0.1")),
			},
		});
		// On a port of the relay's own taking: one freed here could be another's by then.
		relay = spawn(process.execPath, [RELAY, path, "0"], { stdio: ["ignore", "pipe", "inherit"] });
		port = await new Promise<number>((done) => relay.stdout!.once("data", (said) => done(Number(String(said).match(/relay on (\d+)/)![1]))));
		await vi.waitFor(async () => expect((await tunnel("ready.test:443")).status).toBe(403), { timeout: 30_000 });

		// A first commit, put there directly: the sandbox is not allowed to.
		execFileSync("git", ["init", "-q", "--initial-branch=main", join(dir, "seed")], { env: environment });
		writeFileSync(join(dir, "seed/README.md"), "seed\n");
		for (const args of [["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "seed"], ["push", "-q", "../o/r.git", "HEAD:refs/heads/main"]]) {
			execFileSync("git", args, { cwd: join(dir, "seed"), env: environment });
		}
	});

	afterAll(() => {
		proxy.close();
		relay.kill();
		github.close();
		named.close();
		rmSync(dir, { recursive: true, force: true });
	});

	it("clones the row's repository, adding the token itself", async () => {
		seen.length = 0;
		const cloned = await git(dir, "clone", "https://github.com/o/r.git", "work");
		expect(cloned.code, cloned.output).toBe(0);
		expect(readFileSync(join(dir, "work/README.md"), "utf8")).toBe("seed\n");
		expect(seen.length).toBeGreaterThan(1);
		expect(seen.every((one) => one.authorization === BASIC)).toBe(true);
	});

	it("refuses another repository, which GitHub never hears of", async () => {
		seen.length = 0;
		const cloned = await git(dir, "clone", "https://github.com/o/other.git", "other");
		expect(cloned.code).not.toBe(0);
		expect(cloned.output).toContain("403");
		expect(seen).toEqual([]);
	});

	it("refuses a push outside the sandbox's own, and takes only the read commit to its branch", async () => {
		const work = join(dir, "work");
		await git(work, "commit", "-q", "--allow-empty", "-m", "not the row's");
		const other = (await git(work, "rev-parse", "HEAD")).output.trim();
		await git(work, "reset", "-q", "--hard", "HEAD~1");
		// Large enough that git probes first and then sends the pack in chunks.
		writeFileSync(join(work, "big"), randomBytes(3 * 1024 * 1024));
		await git(work, "add", "-A");
		await git(work, "commit", "-qm", "row");
		const head = (await git(work, "rev-parse", "HEAD")).output.trim();
		const push = (branch: string, commit = head) => git(work, "push", "origin", `${commit}:refs/heads/${branch}`);
		const branches = () => execFileSync("git", ["for-each-ref", "--format=%(refname:short)"], { cwd: join(dir, "o/r.git"), env: environment }).toString().trim().split("\n");

		expect((await push("swarm/row")).code).not.toBe(0);
		const done = proxy.allowPush("swarm/row", head);
		try {
			const elsewhere = await push("main2");
			expect(elsewhere.code, elsewhere.output).not.toBe(0);
			expect((await push("main")).code).not.toBe(0);
			// Another commit to the row's own branch, as a hook the row left would push.
			seen.length = 0;
			const notRead = await push("swarm/row", other);
			expect(notRead.code, notRead.output).not.toBe(0);
			expect(log.at(-1)).toBe(`refused a push of anything but ${head} to refs/heads/swarm/row`);
			expect(seen.filter((one) => one.url.endsWith("/git-receive-pack"))).toEqual([]);
			const own = await push("swarm/row");
			expect(own.code, own.output).toBe(0);
		} finally {
			done();
		}
		expect((await push("swarm/after")).code).not.toBe(0);
		expect(branches()).toEqual(["main", "swarm/row"]);
		expect(execFileSync("git", ["rev-parse", "refs/heads/swarm/row"], { cwd: join(dir, "o/r.git"), env: environment }).toString().trim()).toBe(head);
	});

	it("tunnels to a named host whose TLS server name is that host", async () => {
		const open = await tunnel("allowed.test:443");
		expect(open.status).toBe(200);
		expect(await speak(open.socket, "allowed.test")).toBe("hello from the named host");
		expect(tunnelled).toEqual(["allowed.test"]);
	});

	it("closes a tunnel that asks for another server, or is not TLS, before the host hears of it", async () => {
		tunnelled.length = 0;
		const other = await tunnel("allowed.test:443");
		expect(await speak(other.socket, "other.test")).toBe("closed");
		expect(log.at(-1)).toContain("its TLS server name is other.test");

		const plain = await tunnel("allowed.test:443");
		const closed = new Promise((done) => plain.socket.on("close", done));
		plain.socket.resume();
		plain.socket.write("GET / HTTP/1.1\r\nHost: allowed.test\r\n\r\n");
		await closed;
		expect(log.at(-1)).toContain("does not start with a TLS ClientHello");
		expect(tunnelled).toEqual([]);
	});

	it.each(["example.com:443", "github.com:443", "api.anthropic.com:443", "192.168.64.1:443", "allowed.test:22"])("refuses a tunnel to %s with a sentence", async (authority) => {
		const refused = await tunnel(authority);
		expect(refused.status).toBe(403);
		expect(refused.body).toContain(`swarm-lab: refused a tunnel to ${authority}.`);
	});

	it("answers a refused request only once it has all of it, so a client still sending is not cut off", async () => {
		let status: number | undefined;
		const request = httpRequest({ host: "127.0.0.1", port, method: "POST", path: "http://example.com/", headers: { "content-length": "2000" } });
		const answered = new Promise((done) => request.on("response", (response) => ((status = response.statusCode), response.resume(), done(status))));
		request.write("a".repeat(1000));
		await new Promise((done) => setTimeout(done, 300));
		expect(status).toBeUndefined();
		request.end("a".repeat(1000));
		expect(await answered).toBe(403);
	});

	it("refuses plain HTTP to anywhere else, a named host too", async () => {
		for (const url of ["http://example.com/", "http://allowed.test/", "http://127.0.0.1:1/"]) {
			const answered = await new Promise<{ status?: number; body: string }>((done) => {
				httpRequest({ host: "127.0.0.1", port, path: url }, (response) => {
					let body = "";
					response.on("data", (chunk) => (body += chunk));
					response.on("end", () => done({ status: response.statusCode, body }));
				}).end();
			});
			expect(answered.status, url).toBe(403);
			expect(answered.body).toContain(`swarm-lab: refused GET ${url}.`);
		}
	});

	/** The answer to `request`, written to the proxy as it is, up to a 200's headers or the connection's end. */
	const raw = (request: string) =>
		new Promise<string>((done) => {
			const socket = connect(port, "127.0.0.1", () => socket.write(request, "latin1"));
			let got = "";
			socket.on("data", (chunk) => {
				got += chunk;
				if (/HTTP\/1\.1 200[^]*\r\n\r\n/.test(got)) socket.destroy();
				// A refusal may keep the connection open after its body.
				else if (/HTTP\/1\.1 [45]/.test(got)) socket.setTimeout(500);
			});
			socket.on("error", () => {});
			socket.setTimeout(30_000, () => socket.destroy());
			socket.on("close", () => done(got));
		});
	const refs = "GET http://github.com/o/r.git/info/refs?service=git-upload-pack HTTP/1.1";
	const upload = "POST http://github.com/o/r.git/git-upload-pack HTTP/1.1";
	const receive = "POST http://github.com/o/r.git/git-receive-pack HTTP/1.1";
	const request = (line: string, headers: string[], body = "") => `${[line, "Host: github.com", ...headers].join("\r\n")}\r\n\r\n${body}`;
	/** That the proxy, and so the host's process, is still there. */
	const stillServes = async () => expect(await raw(request(refs, []))).toContain("HTTP/1.1 200");

	it.each([
		["a fetch", request(refs, ["Trailer: X-Sum"])],
		["a fetch's body of a known length", request(upload, ["Trailer: X-Sum", "Content-Length: 4"], "0000")],
		["a push", request(receive, ["Trailer: X-Sum", "Content-Length: 4"], "0000")],
	])("refuses a Trailer on %s that is not chunked, which Node's client will not send, and goes on serving", async (_, asked) => {
		const done = proxy.allowPush("swarm/row", "a".repeat(40));
		try {
			const answered = await raw(asked);
			expect(answered).toContain("HTTP/1.1 400");
			expect(answered).toMatch(/swarm-lab: refused (GET|POST) http:\/\/github\.com\/o\/r\.git\/\S+, whose headers cannot be sent on/);
		} finally {
			done();
		}
		await stillServes();
	});

	it.each([
		["a header name with a space", request(refs, ["Bad Name: x"]), "400"],
		["a control character in a value", request(refs, ["X-A: a\x01b"]), "400"],
		["a NUL in a value", request(refs, ["X-A: a\0b"]), "400"],
		["bytes above ASCII in a value", request(refs, ["X-A: \x80\xff"]), "200"],
		["Transfer-Encoding with Content-Length", request(upload, ["Transfer-Encoding: chunked", "Content-Length: 4"], "0\r\n\r\n"), "400"],
		["a Host that disagrees", `${refs}\r\nHost: evil.test\r\n\r\n`, "200"],
		["Expect: 100-continue", request(refs, ["Expect: 100-continue"]), "200"],
		["another Expect", request(refs, ["Expect: nothing"]), "417"],
		["a Trailer on a chunked body", request(upload, ["Trailer: X-Sum", "Transfer-Encoding: chunked", "Content-Type: application/x-git-upload-pack-request"],"4\r\n0000\r\n0\r\nX-Sum: 1\r\n\r\n"), "200"],
	])("answers %s without throwing, and goes on serving", async (_, asked, status) => {
		expect(await raw(asked)).toContain(`HTTP/1.1 ${status}`);
		await stillServes();
	});

	it("carries many connections at once", async () => {
		const all = await Promise.all(Array.from({ length: 40 }, async () => speak((await tunnel("allowed.test:443")).socket, "allowed.test")));
		expect(new Set(all)).toEqual(new Set(["hello from the named host"]));
	});
});
