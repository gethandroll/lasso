/**
 * The Cloudflare sandbox's push window, against a stand-in for its Durable
 * Object's container: whatever happened to the window before, booting closes it.
 */
import { expect, it } from "vitest";
import { containerSandbox } from "../adapters/cloudflare/container.ts";
import type { Row } from "../core/row.ts";

const row = { repository: "o/r", branch: "swarm/row", hosts: ["registry.test"] } as unknown as Row;

/** A Durable Object whose container is up when `running`, and the intercepts set on it in turn. */
function object(running: boolean) {
	const intercepts: { host: string; props: unknown }[] = [];
	const container = {
		running,
		images: { row: "row" },
		interceptOutboundHttps: async (host: string, entry: { props: unknown }) => void intercepts.push({ host, props: entry.props }),
		start: () => void (container.running = true),
		setInactivityTimeout: async () => {},
		exec: async () => ({ output: async () => ({ exitCode: 0, stdout: new Uint8Array() }) }),
	};
	const entry = (props: unknown) => ({ props });
	const ctx = { container, exports: { GitGateway: ({ props }: { props: unknown }) => entry(props), Passthrough: ({ props }: { props: unknown }) => entry(props) } };
	return { ctx: ctx as unknown as DurableObjectState, intercepts };
}

it("closes the push window when it boots a container that was already up, as one left open by a reset would be", async () => {
	const { ctx, intercepts } = object(true);
	expect(await containerSandbox(ctx, row).boot(row)).toBe(false);
	expect(intercepts).toEqual([{ host: "github.com", props: { repository: "o/r" } }]);
});

it("closes the push window when it starts a container, and gives each named host's passthrough its host", async () => {
	const { ctx, intercepts } = object(false);
	expect(await containerSandbox(ctx, row).boot(row)).toBe(true);
	expect(intercepts).toEqual([
		{ host: "github.com", props: { repository: "o/r" } },
		{ host: "registry.test", props: { host: "registry.test" } },
	]);
});
