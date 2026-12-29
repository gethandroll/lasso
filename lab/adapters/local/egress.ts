/**
 * The row's only way out of its container, run on the host. Everything that
 * arrives over the relay's socket is the container's, so untrusted: this is
 * where it is decided.
 *
 * `github.com` is never a tunnel. git speaks plain HTTP to the proxy, which lets
 * through only git's own requests for the row's repository (`core/git.ts`), adds
 * the token and speaks HTTPS to GitHub. A host the row names is a tunnel to its
 * port 443, once the client's first TLS record names that host. Everything else
 * is refused.
 */
import { createServer, type ClientRequest, type IncomingMessage, type RequestOptions, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, type Socket } from "node:net";
import { gitAllowed, gitAuthorization, pushAllowed } from "../../core/git.ts";

/** How git in the container names GitHub to the proxy. */
const GITHUB = "http://github.com";
/** Idle connections held open to the container's relay, replaced as they are taken. */
const IDLE = 32;
/** The longest a TLS record may be, with its header. */
const RECORD = 5 + 16384;

/** What a request for `url` is to be sent to GitHub as, or undefined when it may not be sent. */
export function gitRequest(method: string, url: string, repository: string, push: boolean): { path: string; pushes: boolean } | undefined {
	if (!url.startsWith(`${GITHUB}/`)) return undefined;
	// Compared as written: nothing is normalised, so what is sent is what was checked.
	const path = url.slice(GITHUB.length);
	const allowed = gitAllowed(method, path, repository, push);
	return allowed && { path, ...allowed };
}

/** The host a `CONNECT` to `authority` may be tunnelled to, or undefined when it may not. */
export function tunnelHost(authority: string, hosts: readonly string[]): string | undefined {
	const [, name] = /^([^:]+):443$/.exec(authority.toLowerCase()) ?? [];
	return name && name !== "github.com" && hosts.some((host) => host.toLowerCase() === name) ? name : undefined;
}

/**
 * The server name in the TLS ClientHello that `bytes` start with: undefined while
 * more bytes are needed, `refused` when they are not a ClientHello that fits its
 * first record and names one server.
 */
export function serverName(bytes: Buffer): { name: string } | { refused: string } | undefined {
	const notTls = { refused: "it does not start with a TLS ClientHello" };
	if (bytes.length > 0 && bytes[0] !== 0x16) return notTls;
	if (bytes.length < 5) return undefined;
	const end = 5 + bytes.readUInt16BE(3);
	if (end > RECORD) return notTls;
	if (bytes.length < end) return undefined;
	const record = bytes.subarray(5, end);
	let at = 0;
	/** The next `length` bytes of the record. */
	const take = (length: number) => {
		if (at + length > record.length) throw new RangeError("short");
		return record.subarray(at, (at += length));
	};
	const number = (size: number) => take(size).readUIntBE(0, size);
	try {
		if (number(1) !== 1 || number(3) > record.length - 4) return notTls;
		take(2 + 32); // version, random
		take(number(1)); // session id
		take(number(2)); // cipher suites
		take(number(1)); // compression methods
		const last = number(2) + at;
		const names: string[] = [];
		let extensions = 0;
		while (at < last) {
			const type = number(2);
			const data = take(number(2));
			if (type !== 0) continue;
			extensions++;
			// A list of (type, length, name), type 0 being a host name.
			for (let i = 2; i + 3 <= data.length; i += 3 + data.readUInt16BE(i + 1)) {
				names.push(data[i] === 0 ? data.toString("latin1", i + 3, i + 3 + data.readUInt16BE(i + 1)) : "");
			}
		}
		return extensions === 1 && names.length === 1 && names[0] ? { name: names[0] } : { refused: "it does not name one server" };
	} catch (error) {
		if (error instanceof RangeError) return notTls;
		throw error;
	}
}

/** Where what the proxy lets through goes. */
export type Upstream = {
	/** A request to github.com. */
	github(options: RequestOptions): ClientRequest;
	/** A connection to a named host's TLS port. */
	tunnel(host: string): Socket;
};

const INTERNET: Upstream = {
	github: (options) => httpsRequest({ ...options, host: "github.com", port: 443 }),
	tunnel: (host) => connect(443, host),
};

export type Egress = {
	/** Let `branch` be set to `commit`, and nothing else be pushed, until the function this returns is called. */
	allowPush(branch: string, commit: string): () => void;
	/** Drop every connection and stop dialling. */
	close(): void;
};

/**
 * The proxy for one row, answering on connections it dials to `socket`, the
 * one that leads into its container, since the host can only dial in.
 */
export function egress(options: {
	readonly socket: string;
	readonly repository: string;
	readonly hosts: readonly string[];
	readonly githubToken: string;
	readonly log: (line: string) => void;
	readonly upstream?: Upstream;
}): Egress {
	const { socket: path, repository, hosts, githubToken, log, upstream = INTERNET } = options;
	let pushing: { branch: string; commit: string } | undefined;

	const refused = (what: string) => {
		log(`refused ${what}`);
		return `swarm-lab: refused ${what}. This row reaches git on github.com for ${repository}, fetch only, and over TLS: ${hosts.join(", ") || "no other host"}.\n`;
	};

	const server = createServer();
	server.keepAliveTimeout = 0;

	/** git's requests, in plain HTTP, and anything else asked of the proxy without a tunnel. */
	server.on("request", (request: IncomingMessage, response: ServerResponse) => {
		// The request is taken whole before the answer: closing on a client that is
		// still sending leaves it stuck behind the relay, as a large refused push was.
		const answer = (status: number, body: string) => {
			const say = () => response.writeHead(status, { "content-type": "text/plain", connection: "close" }).end(body);
			if (request.readableEnded) return void say();
			request.on("end", say).resume();
		};
		const allowed = gitRequest(request.method!, request.url!, repository, pushing !== undefined);
		if (!allowed) return answer(403, refused(`${request.method} ${request.url}`));

		const send = (start?: Buffer) => {
			const headers = { ...request.headers };
			for (const name of ["proxy-authorization", "proxy-connection", "connection", "expect"]) delete headers[name];
			headers.host = "github.com";
			headers.authorization = gitAuthorization(githubToken);
			let out: ClientRequest | undefined;
			try {
				out = upstream.github({ method: request.method, path: allowed.path, headers });
				// Node's client checks some headers, `Trailer` among them, only as it
				// writes them, which left to the body would throw where nothing catches.
				out.flushHeaders();
			} catch (error) {
				out?.on("error", () => {}).destroy();
				return answer(400, refused(`${request.method} ${request.url}, whose headers cannot be sent on (${(error as Error).message})`));
			}
			out.on("response", (from) => {
				response.writeHead(from.statusCode!, from.headers);
				from.pipe(response);
				from.on("error", () => response.destroy());
			});
			out.on("error", (error) => {
				if (response.headersSent) return response.destroy();
				answer(502, `swarm-lab: github.com could not be reached: ${error.message}\n`);
			});
			response.on("close", () => out.destroy());
			if (start) out.write(start);
			if (request.readableEnded) out.end();
			else request.pipe(out);
		};
		if (!allowed.pushes) return send();

		// A push is sent on only once its commands have been read, and held to the
		// window it arrived in: what it may do does not change as its body comes.
		const { branch, commit } = pushing!;
		let body = Buffer.alloc(0);
		const read = () => {
			const chunk: Buffer | null = request.read();
			if (chunk) body = Buffer.concat([body, chunk]);
			const allowed = pushAllowed(request.headers["content-encoding"], body, branch, commit, request.readableEnded);
			if (allowed === undefined) return;
			request.off("readable", read).off("end", read);
			if (!allowed) return answer(403, refused(`a push of anything but ${commit} to refs/heads/${branch}`));
			send(body);
		};
		request.on("readable", read).on("end", read);
	});

	/** A tunnel to a named host. */
	server.on("connect", (request: IncomingMessage, client: Socket, head: Buffer) => {
		client.on("error", () => {});
		const name = tunnelHost(request.url!, hosts);
		if (!name) {
			const body = refused(`a tunnel to ${request.url}`);
			return client.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
		}
		client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		let hello = Buffer.alloc(0);
		const read = (chunk: Buffer) => {
			hello = Buffer.concat([hello, chunk]);
			const found = serverName(hello);
			if (!found) return;
			client.off("data", read);
			if ("refused" in found || found.name.toLowerCase() !== name) {
				log(`refused a tunnel to ${name}: ${"refused" in found ? found.refused : `its TLS server name is ${found.name}`}`);
				return client.destroy();
			}
			client.pause();
			const out = upstream.tunnel(name);
			out.on("error", () => client.destroy());
			out.on("close", () => client.end());
			client.on("close", () => out.destroy());
			out.once("connect", () => {
				out.write(hello);
				client.pipe(out);
				out.pipe(client);
			});
		};
		client.on("data", read);
		if (head.length) read(head);
	});

	const sockets = new Set<Socket>();
	const timers = new Set<ReturnType<typeof setTimeout>>();
	let closed = false;
	const dial = () => {
		if (closed) return;
		const socket = connect(path);
		sockets.add(socket);
		let taken = false;
		socket.on("error", () => {});
		socket.on("close", () => {
			sockets.delete(socket);
			if (taken || closed) return;
			// Nothing listens there yet, or no longer does.
			const timer = setTimeout(() => (timers.delete(timer), dial()), 200);
			timers.add(timer);
		});
		// The relay's byte: a client has taken this connection. Ours back: send it.
		socket.once("data", () => {
			taken = true;
			dial();
			server.emit("connection", socket);
			socket.write("\n");
		});
	};
	for (let i = 0; i < IDLE; i++) dial();

	return {
		allowPush: (branch, commit) => {
			pushing = { branch, commit };
			return () => void (pushing = undefined);
		},
		close: () => {
			closed = true;
			for (const timer of timers) clearTimeout(timer);
			for (const socket of sockets) socket.destroy();
		},
	};
}
