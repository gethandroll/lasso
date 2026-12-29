/**
 * The Cloudflare git gateway, run here with a stand-in for the Workers runtime's
 * `WorkerEntrypoint` and for `fetch`, which is GitHub: with the push window open,
 * only the lab's own push reaches GitHub, its bytes unchanged.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
	WorkerEntrypoint: class {
		constructor(
			readonly ctx: unknown,
			readonly env: unknown,
		) {}
	},
}));

const { GitGateway, Passthrough } = await import("../adapters/cloudflare/gateway.ts");

const TOKEN = "ghp_stand_in_token";
const branch = "swarm/row";
const [one, head, other] = ["1", "2", "3"].map((digit) => digit.repeat(40)) as [string, string, string];
const line = (text: string) => `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
/** A push's body: its commands, then a pack that is not text. */
const body = (...commands: string[]) =>
	new Uint8Array([...new TextEncoder().encode(`${commands.map(line).join("")}0000PACK`), 0, 255, 128, 13, 10, 31, 139]);

/** What reached GitHub. */
let sent: { url: string; authorization: string | null; body: Uint8Array }[];
beforeEach(() => {
	sent = [];
	vi.stubGlobal("fetch", async (request: Request) => {
		sent.push({ url: request.url, authorization: request.headers.get("authorization"), body: new Uint8Array(await request.arrayBuffer()) });
		return new Response("ok");
	});
});
afterEach(() => vi.unstubAllGlobals());

const gateway = (push?: { branch: string; commit: string }) =>
	new GitGateway({ props: { repository: "o/r", ...(push ? { push } : {}) } } as never, { GITHUB_TOKEN: TOKEN } as never);
const receivePack = (bytes: Uint8Array, headers: Record<string, string> = {}) =>
	new Request("https://github.com/o/r.git/git-receive-pack", { method: "POST", body: bytes, headers: { "content-type": "application/x-git-receive-pack-request", ...headers } });

it("refuses a push to another branch while the window is open, and GitHub never hears of it", async () => {
	const answer = await gateway({ branch, commit: head }).fetch(receivePack(body(`${one} ${head} refs/heads/main\0 report-status`)));
	expect(answer.status).toBe(403);
	expect(await answer.text()).toContain(`swarm-lab: refused a push of anything but ${head} to refs/heads/${branch}`);
	expect(sent).toEqual([]);
});

it("refuses another commit to the row's branch while the window is open", async () => {
	const answer = await gateway({ branch, commit: head }).fetch(receivePack(body(`${one} ${other} refs/heads/${branch}\0 report-status`)));
	expect(answer.status).toBe(403);
	expect(sent).toEqual([]);
});

it("passes git's probe, which is only a flush, and refuses a body that starts with one and goes on", async () => {
	expect((await gateway({ branch, commit: head }).fetch(receivePack(new TextEncoder().encode("0000")))).status).toBe(200);
	expect(sent.map((one) => one.body)).toEqual([new TextEncoder().encode("0000")]);
	sent = [];
	const answer = await gateway({ branch, commit: head }).fetch(receivePack(new TextEncoder().encode(`0000${line(`${one} ${other} refs/heads/main`)}0000PACK`)));
	expect(answer.status).toBe(403);
	expect(sent).toEqual([]);
});

it("refuses a push it would have to decode, which git never sends", async () => {
	const answer = await gateway({ branch, commit: head }).fetch(receivePack(body(`${one} ${head} refs/heads/${branch}\0 report-status`), { "content-encoding": "gzip" }));
	expect(answer.status).toBe(403);
	expect(sent).toEqual([]);
});

it("passes the lab's own push with its bytes unchanged and the token added", async () => {
	const bytes = body(`${one} ${head} refs/heads/${branch}\0 report-status side-band-64k`);
	const answer = await gateway({ branch, commit: head }).fetch(receivePack(bytes));
	expect(answer.status).toBe(200);
	expect(sent).toEqual([{ url: "https://github.com/o/r.git/git-receive-pack", authorization: `Basic ${btoa(`x-access-token:${TOKEN}`)}`, body: bytes }]);
});

it("refuses a push larger than it reads, with a sentence", async () => {
	const chunk = new Uint8Array(1024 * 1024);
	let left = 40;
	const stream = new ReadableStream<Uint8Array>({
		start: (controller) => controller.enqueue(body(`${one} ${head} refs/heads/${branch}\0 report-status`)),
		pull: (controller) => (left-- > 0 ? controller.enqueue(chunk) : controller.close()),
	});
	const request = new Request("https://github.com/o/r.git/git-receive-pack", { method: "POST", body: stream, duplex: "half" } as RequestInit);
	const answer = await gateway({ branch, commit: head }).fetch(request);
	expect(answer.status).toBe(413);
	expect(await answer.text()).toMatch(/^swarm-lab: refused a push larger than \d+ MiB/);
	expect(sent).toEqual([]);
});

it("passes a named host's request to that host only, adding nothing", async () => {
	const passthrough = new Passthrough({ props: { host: "Registry.test" } } as never, { GITHUB_TOKEN: TOKEN } as never);
	expect((await passthrough.fetch(new Request("https://registry.test/pkg"))).status).toBe(200);
	expect(sent).toEqual([{ url: "https://registry.test/pkg", authorization: null, body: new Uint8Array() }]);
	sent = [];
	// As a request to the named host's server name with another `Host` would arrive.
	const answer = await passthrough.fetch(new Request("https://other.example/"));
	expect(answer.status).toBe(403);
	expect(await answer.text()).toBe("swarm-lab: refused a request to other.example on the intercept for registry.test, the host this row named.\n");
	expect(sent).toEqual([]);
});

it("refuses every push while the window is closed, and passes a fetch", async () => {
	expect((await gateway().fetch(receivePack(body(`${one} ${head} refs/heads/${branch}\0 report-status`)))).status).toBe(403);
	expect(sent).toEqual([]);
	expect((await gateway().fetch(new Request("https://github.com/o/r.git/info/refs?service=git-upload-pack"))).status).toBe(200);
	expect(sent.map((one) => one.url)).toEqual(["https://github.com/o/r.git/info/refs?service=git-upload-pack"]);
});
