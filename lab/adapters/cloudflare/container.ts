import type { Row } from "../../core/row.ts";
import type { Ran, Sandbox } from "../../core/sandbox.ts";

/** Where the row's clone is in the container. */
export const WORKSPACE = "/workspace";
/** The certificate Cloudflare's outbound intercepts present. The sandbox adds it to the container's trust store at boot. */
export const CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
const BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
export const TOOL_ENV = {
	NODE_EXTRA_CA_CERTS: CA,
	// Python, curl and uv read the system bundle from these.
	SSL_CERT_FILE: BUNDLE,
	REQUESTS_CA_BUNDLE: BUNDLE,
	UV_SYSTEM_CERTS: "1",
	// Also set in the Dockerfile, but a deployed container does not hand the image's variables to exec.
	PLAYWRIGHT_BROWSERS_PATH: "/opt/playwright",
	CI: "1",
};

/** Run one command in the container to its end. */
async function run(container: Container, command: readonly string[], cwd: string): Promise<Ran> {
	const process = await container.exec([...command], { cwd, env: TOOL_ENV, stderr: "combined" });
	const output = await process.output();
	return { exitCode: output.exitCode, output: new TextDecoder().decode(output.stdout) };
}

/**
 * The row's sandbox on Cloudflare: the container attached to its `Lab` object,
 * with no internet. It reaches `github.com` only through `GitGateway`, which holds
 * the token, and the row's `hosts` through `Passthrough`.
 */
export function containerSandbox(ctx: DurableObjectState, row: Row): Sandbox {
	const container = () => {
		if (!ctx.container) throw new Error("no container is configured for Lab");
		return ctx.container;
	};
	const gateway = (push?: { branch: string; commit: string }) =>
		container().interceptOutboundHttps("github.com", ctx.exports.GitGateway({ props: { repository: row.repository, ...(push ? { push } : {}) } }));
	return {
		workspace: WORKSPACE,
		env: TOOL_ENV,
		origin: (repository) => `https://github.com/${repository}.git`,
		boot: async () => {
			// The window closed, whether or not the container is up: a push whose close
			// threw, or that a reset of this object cut short, may have left it open.
			await gateway();
			if (container().running) return false;
			for (const host of row.hosts ?? []) await container().interceptOutboundHttps(host, ctx.exports.Passthrough({ props: { host } }));
			container().start({ image: container().images.row, enableInternet: false, instance: row.instance ?? "standard-1" });
			await container().setInactivityTimeout(30 * 60 * 1000);
			// The intercepts present Cloudflare's certificate, which exists only once the container runs.
			const trusted = await run(container(), ["sh", "-c", `cp ${CA} /usr/local/share/ca-certificates/cloudflare-containers.crt && update-ca-certificates >/dev/null`], "/");
			if (trusted.exitCode !== 0) throw new Error(`trusting the gateway's certificate failed: ${trusted.output.slice(-500)}`);
			return true;
		},
		run: (command, cwd) => run(container(), command, cwd),
		daemon: async (token, events) => {
			const daemon = await container().exec(["pi-env", "serve", "--token", token], {
				cwd: WORKSPACE, env: TOOL_ENV, stdin: "pipe", stdout: "pipe", stderr: "pipe",
			});
			const pump = async (stream: ReadableStream<Uint8Array>, each: (chunk: Uint8Array) => void) => {
				for await (const chunk of stream) each(chunk);
			};
			const decoder = new TextDecoder();
			void pump(daemon.stderr!, (chunk) => events.log(decoder.decode(chunk, { stream: true })));
			void pump(daemon.stdout!, (chunk) => events.data(chunk)).then(
				() => events.end("the pi-env daemon exited"),
				(error) => events.end(`the pi-env daemon's output failed: ${error}`),
			);
			const writer = daemon.stdin!.getWriter();
			return {
				write: (data) => void writer.write(data).catch(() => {}),
				close: () => daemon.kill(),
			};
		},
		// Nothing run in the container can be trusted, the Lab's own `git` included:
		// while this runs, the gateway passes only `commit` to the row's branch.
		push: async (branch, commit) => {
			await gateway({ branch, commit });
			try {
				return await run(container(), ["git", "push", "origin", `${commit}:refs/heads/${branch}`], WORKSPACE);
			} finally {
				await gateway();
			}
		},
		stop: async () => {
			await ctx.container?.destroy();
		},
	};
}
