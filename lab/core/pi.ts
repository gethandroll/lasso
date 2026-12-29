import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Harness, Storage } from "@earendil-works/pi-durable";
import type { Outcome, Pi } from "./host.ts";

/**
 * The core's `Pi` over a pi-durable `Harness` that a host opens itself, as a Node
 * process does; on Cloudflare the Agents SDK's `PiHarness` is one as it is. `open`
 * runs once, when Pi is first used, so it may read what `RowRun` makes: open Pi
 * with `run.registry` and `env: () => run.env()`.
 */
export function durablePi(open: () => Promise<{ readonly pi: Harness; readonly storage: Pick<Storage, "submissionByRequest"> }>): Pi {
	let opened: ReturnType<typeof open> | undefined;
	const harness = () => (opened ??= open());
	const root = async () => (await harness()).pi.root(context);
	return {
		root: async ({ agent }) => (await harness()).pi.root(context, { agent }),
		submit: async (content, { operationId }) => (await root()).submit({ type: "input", content, requestId: operationId }, context),
		wait: async (operationId): Promise<Outcome> => {
			const { pi, storage } = await harness();
			const record = await storage.submissionByRequest((await root()).id, operationId, context);
			const submission = record && (await pi.submission(record.id, context));
			if (!submission) return { status: "unanswered", reason: "not_found" };
			const settled = await submission.wait(context);
			return settled.status === "unanswered" ? { status: "unanswered", reason: settled.reason } : { status: "done" };
		},
		pending: async () =>
			(await (await harness()).pi.inspect(context)).submissions.filter(
				(submission) => submission.requestId !== undefined && (submission.status === "queued" || submission.status === "placed"),
			),
		messages: async () => [...(await (await root()).context(context)).entries],
		pi: async () => (await harness()).pi,
	};
}
