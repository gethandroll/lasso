/**
 * What a row's sandbox may ask of GitHub, and how the lab asks it for the row.
 * Each adapter's git gateway applies these outside the sandbox: nothing run
 * inside it can be trusted, the lab's own push included, so while the lab
 * pushes, the gateway passes only the one update the lab asked for.
 */

const FETCH = "git-upload-pack";
const PUSH = "git-receive-pack";

/**
 * Whether a request for `path` (a URL's path and query) is git's own for
 * `repository`, and if so whether it carries a push. A push's requests are
 * allowed only while `push`.
 */
export function gitAllowed(method: string, path: string, repository: string, push: boolean): { readonly pushes: boolean } | undefined {
	const base = `/${repository}.git`;
	for (const service of push ? [FETCH, PUSH] : [FETCH]) {
		if (method === "GET" && path === `${base}/info/refs?service=${service}`) return { pushes: false };
		if (method === "POST" && path === `${base}/${service}`) return { pushes: service === PUSH };
	}
	return undefined;
}

/** A push's commands come first in its body; more than this before they end is refused. */
export const COMMANDS_MAX = 65536;

/**
 * Whether a push's body, as sent with `Content-Encoding: encoding`, does nothing
 * but set `refs/heads/<branch>` to `commit`: undefined while more of it is needed
 * to say, which is never once `ended` says `body` is the whole of it. Its
 * commands, in pkt-lines up to the first flush, must be exactly that one update.
 * A body that is nothing but a flush, as git sends to probe before a large push,
 * updates nothing and passes; one that goes on after it is refused. git does not
 * compress a push, so an encoded body is not read and is refused.
 */
export function pushAllowed(encoding: string | undefined, body: Uint8Array, branch: string, commit: string, ended: boolean): boolean | undefined {
	if (encoding && encoding !== "identity") return false;
	const text = (from: number, to: number) => new TextDecoder("latin1").decode(body.subarray(from, to));
	/** The body stops at `end`, before its commands are read. */
	const short = (end: number) => (ended || end > COMMANDS_MAX ? false : undefined);
	const commands: string[] = [];
	for (let at = 0; ; ) {
		if (body.length < at + 4) return short(at + 4);
		const size = text(at, at + 4);
		if (!/^[0-9a-f]{4}$/.test(size)) return false;
		const length = parseInt(size, 16);
		if (length === 0) break;
		if (length < 4) return false;
		if (body.length < at + length) return short(at + length);
		commands.push(text(at + 4, at + length).split("\0")[0]!.replace(/\n$/, ""));
		at += length;
	}
	if (commands.length === 0) return body.length > 4 ? false : ended || undefined;
	const [, to, ref] = /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) (\S+)$/.exec(commands[0]!) ?? [];
	// An all-zero commit would delete the branch.
	return commands.length === 1 && ref === `refs/heads/${branch}` && to === commit.toLowerCase() && !/^0+$/.test(to);
}

/** The `Authorization` of a request made with the lab's GitHub token. */
export const gitAuthorization = (token: string) => `Basic ${btoa(`x-access-token:${token}`)}`;

/** A GET of `path` on GitHub's REST API, made outside the sandbox with the lab's token. */
export type GitHub = (path: string) => Promise<Response>;

/** `GitHub` with `token`: how an adapter that holds the token asks. */
export const githubApi = (token: string): GitHub => (path) =>
	fetch(`https://api.github.com${path}`, {
		headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "swarm-lab", "X-GitHub-Api-Version": "2022-11-28" },
	});

/**
 * The commit GitHub holds as `refs/heads/<branch>` in `repository`, or undefined
 * when it has no such branch. Whether a push reached GitHub is this, not what
 * the sandbox that pushed prints or exits with.
 */
export async function branchHead(github: GitHub, repository: string, branch: string): Promise<string | undefined> {
	const segments = (name: string) => name.split("/").map(encodeURIComponent).join("/");
	const path = `/repos/${segments(repository)}/git/ref/heads/${segments(branch)}`;
	const response = await github(path);
	if (response.status === 404) return undefined;
	if (!response.ok) throw new Error(`GitHub answered ${response.status} to GET ${path}: ${(await response.text()).slice(0, 200)}`);
	const { ref, object } = (await response.json()) as { ref?: string; object?: { sha?: string } };
	return ref === `refs/heads/${branch}` ? object?.sha : undefined;
}
