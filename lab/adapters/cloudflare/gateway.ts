import { WorkerEntrypoint } from "cloudflare:workers";
import { gitAllowed, gitAuthorization, pushAllowed } from "../../core/git.ts";

/** The most of a push the gateway reads; it holds a push whole before GitHub hears of it. */
const PUSH_MAX_MIB = 32;

/**
 * The row's only route to GitHub. It adds the token after the request has left
 * the container, and lets through only git's own requests for the row's
 * repository. A push passes only while the Lab itself pushes (`push`), and then
 * only one setting the row's branch to the commit the Lab read as head: nothing
 * run in the container is trusted to push what the Lab asked.
 */
export class GitGateway extends WorkerEntrypoint<Env, { repository: string; push?: { branch: string; commit: string } }> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const { repository, push } = this.ctx.props;
		// A POST is held to its path alone.
		const path = request.method === "POST" ? url.pathname : `${url.pathname}${url.search}`;
		const allowed = url.hostname === "github.com" && gitAllowed(request.method, path, repository, push !== undefined);
		if (!allowed) return new Response("Forbidden", { status: 403 });
		const headers = new Headers(request.headers);
		headers.set("Authorization", gitAuthorization(this.env.GITHUB_TOKEN));
		if (!allowed.pushes) return fetch(new Request(request, { headers }));

		const body = await whole(request, PUSH_MAX_MIB * 1024 * 1024);
		if (!body) return new Response(`swarm-lab: refused a push larger than ${PUSH_MAX_MIB} MiB: the lab reads a push whole before GitHub hears of it.\n`, { status: 413 });
		if (!pushAllowed(request.headers.get("Content-Encoding") ?? undefined, body, push!.branch, push!.commit, true)) {
			return new Response(`swarm-lab: refused a push of anything but ${push!.commit} to refs/heads/${push!.branch}.\n`, { status: 403 });
		}
		// The same bytes, sent with their own length.
		headers.delete("Content-Length");
		headers.delete("Transfer-Encoding");
		return fetch(new Request(request, { headers, body }));
	}
}

/** The whole of `request`'s body, or undefined when it is longer than `max` bytes. */
async function whole(request: Request, max: number): Promise<Uint8Array | undefined> {
	const chunks: Uint8Array[] = [];
	let length = 0;
	if (request.body) {
		for await (const chunk of request.body) {
			length += chunk.length;
			if (length > max) return undefined;
			chunks.push(chunk);
		}
	}
	const body = new Uint8Array(length);
	let at = 0;
	for (const chunk of chunks) {
		body.set(chunk, at);
		at += chunk.length;
	}
	return body;
}

/**
 * Lets a request to `host`, a host the row named such as a package registry,
 * through unchanged, and refuses one whose URL names any other host: the
 * intercept it is registered on may be matched by one name and the URL built
 * from another. It adds no credential.
 */
export class Passthrough extends WorkerEntrypoint<Env, { host: string }> {
	async fetch(request: Request): Promise<Response> {
		const host = this.ctx.props.host.toLowerCase();
		const asked = new URL(request.url).hostname;
		if (asked !== host) return new Response(`swarm-lab: refused a request to ${asked} on the intercept for ${host}, the host this row named.\n`, { status: 403 });
		return fetch(request);
	}
}
