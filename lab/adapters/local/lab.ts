/**
 * The lab on a machine of your own: the core's `Host` for each row over one store,
 * the core's routes served on the loopback address, and what it does when it
 * starts again.
 */
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { Harness } from "@earendil-works/pi-durable";
import { githubApi } from "../../core/git.ts";
import type { RowRecord } from "../../core/host.ts";
import { durablePi } from "../../core/pi.ts";
import { interruptedStart, keepResult, writeOwed } from "../../core/record.ts";
import { answer, type Served } from "../../core/routes.ts";
import type { Row } from "../../core/row.ts";
import { sqlRecord } from "../../core/rows.ts";
import { NO_SUCH_ROW, RowRun } from "../../core/run.ts";
import type { Sandbox } from "../../core/sandbox.ts";
import type { ContainerSandboxOptions } from "./container.ts";
import { hostPaths, hostSandbox, killRunning } from "./host-sandbox.ts";
import { openStore } from "./store.ts";
import { HOST_SLOTS, Slots, Turns } from "./turns.ts";
import { pageGet } from "./web.ts";

/** Where a row's model calls go. */
export type LabModel = {
	/** Why the row cannot be served (`error_model: …`, `error_adapter: …`), or undefined when it can. */
	unservable(row: Row): string | undefined;
	/** The provider and id of the row's model on `models`. */
	of(row: Row): { readonly provider: string; readonly modelId: string };
	/** The `Models` row `id`'s Pi is opened with. `row` reads the row once it has started. */
	models(id: string, row: () => Row | undefined): Models;
	/** Entries the model adds to row `id`'s transcript after Pi's, such as what its own client said. */
	transcript?(id: string): unknown[];
	/** Row `id` has ended: stop whatever the model kept running for it between its turns. */
	end?(id: string): void;
};

/** The machine's containers, as `container.ts` makes them from its engine (`containersOn`). */
export type Containers = {
	/** Resolves once a container row can be run here. Rejects saying what to do. */
	ready(): Promise<void>;
	/** The most container rows at once, across every swarm. */
	readonly slots: number;
	/** The row's sandbox, in a container of its own. */
	sandbox(options: ContainerSandboxOptions): Sandbox;
	/** The row ids of every container of the lab's, running or not. */
	list(): Promise<string[]>;
	/** Stop and remove row `id`'s container, with what runs in it. Resolves as well when there is none. */
	remove(id: string): Promise<void>;
	/** End every process in row `id`'s container but its init. The container and its workspace stay. */
	end(id: string): Promise<void>;
};

export type LabOptions = {
	/** The folder the lab's store is in. */
	readonly home: string;
	/** What every request must present. */
	readonly token: string;
	readonly monthCapUsd: number;
	/** For container rows only; it stays in this process and its git gateway. */
	readonly githubToken: string | undefined;
	readonly model: LabModel;
	readonly containers: Containers;
};

/** `record`, with `ended` called once the row's end is written, and when writing it failed. */
function closing(record: RowRecord, ended: () => void): RowRecord {
	return {
		read: () => record.read(),
		open: (row, startedAt) => record.open(row, startedAt),
		spend: (of) => record.spend(of),
		close: (result, endedAt) => record.close(result, endedAt).finally(ended),
	};
}

/**
 * Open the store, which no other host may hold, see that containers can be run,
 * and take up what a host before this one left: end its rows' commands, remove the
 * containers no running row holds and no failed push left work in, and run each
 * unfinished row on to its end.
 */
export async function openLab(options: LabOptions) {
	const { model, containers, monthCapUsd } = options;
	const store = openStore(options.home);
	const runs = new Map<string, RowRun>();
	const slots = { host: new Slots("host", HOST_SLOTS), container: new Slots("container", containers.slots) };
	const turns = new Turns();
	const page = pageGet();
	const opened: Harness[] = [];
	const containerOptions = (id: string, row: Row) => ({ id, row, githubToken: options.githubToken! });

	function runFor(id: string): RowRun {
		const made = runs.get(id);
		if (made) return made;
		const kv = store.kv(id);
		const run: RowRun = new RowRun(
			{
				id,
				kv,
				pi: durablePi(async () => {
					const storage = await store.piStorage(id);
					const pi = await Harness.open(storage, {
						models: model.models(id, () => run.row()),
						registry: run.registry,
						env: () => run.env(),
						onReport: (report) => console.error(`row ${id}: ${report.kind}`, report.error),
					}, context);
					opened.push(pi);
					return { pi, storage };
				}),
				model: model.of,
				record: closing(sqlRecord(store.sql, id), () => model.end?.(id)),
				turns: { take: (command, signal) => turns.take(id, command, signal), waits: () => turns.waits(id) },
				// The server keeps this process up; there is nothing to extend.
				keepAlive: (work) => void work,
				github: (path) =>
					options.githubToken
						? githubApi(options.githubToken)(path)
						: Promise.reject(new Error("this lab was started without GITHUB_TOKEN, so it cannot ask GitHub for the row's branch")),
				page,
			},
			(row) => (row.sandbox === "host" ? hostSandbox(row, kv) : containers.sandbox(containerOptions(id, row))),
		);
		run.registry.install(hostPaths(run, kv));
		runs.set(id, run);
		return run;
	}

	async function takeUp() {
		const running = store.running();
		for (const id of running) killRunning(store.kv(id));
		const unfinished = new Set(running.filter((id) => store.kv(id).get("row") && !store.kv(id).get("result")));
		// What the dead host started in a row's container ends before the row goes on.
		// A host that cannot do that does not start.
		for (const id of unfinished) {
			if (store.kv(id).get<Row>("row")!.sandbox !== "host") await containers.end(id);
		}
		for (const id of await containers.list()) {
			// A row whose push failed left its work in its container, for someone to take out by hand.
			if (!unfinished.has(id) && !store.kv(id).get("kept")) await containers.remove(id).catch((error) => console.error(`could not remove the container of ${id}`, error));
		}
		for (const id of running) {
			const kv = store.kv(id);
			// A run made for an unfinished row takes it up by itself: one left preparing runs its commands again from the first.
			if (unfinished.has(id)) {
				runFor(id);
				continue;
			}
			// Ended and not yet recorded, or recorded `running` by a host that died before the row reached its run.
			if (!kv.get("result")) keepResult(kv, interruptedStart(undefined));
			await writeOwed(kv, sqlRecord(store.sql, id));
		}
	}

	const served: Served = {
		token: options.token,
		sql: store.sql,
		monthCapUsd,
		// A host sandbox sets nothing of its own.
		sandboxEnv: (id, row) => (row.sandbox === "host" ? {} : containers.sandbox(containerOptions(id, row)).env),
		unservable: (row) => {
			if (row.sandbox !== "host" && !options.githubToken) {
				return "error_adapter: this lab was started without GITHUB_TOKEN, which a container row needs";
			}
			return model.unservable(row);
		},
		// The store is SQLite, read and written at once, so the start's look and its write have nothing between them.
		// A row's kind is stored a moment after, so of two host rows started at once one may go uncounted.
		full: (id, row) => {
			const kind = (of?: Row) => (of?.sandbox === "host" ? "host" : "container");
			return slots[kind(row)].wait(id, store.runningSince().filter((other) => kind(store.kv(other.row).get<Row>("row")) === kind(row)));
		},
		run: (id) => {
			// Nothing is made for an id that no row has.
			const known = () => store.kv(id).get("row") !== undefined || store.kv(id).get("result") !== undefined;
			return {
				start: (row) => runFor(id).start(row),
				result: async () => (known() ? runFor(id).result() : NO_SUCH_ROW),
				transcript: async () => (known() ? [...(await runFor(id).transcript()), ...(model.transcript?.(id) ?? [])] : []),
				stop: async (reason) => (known() ? runFor(id).stop(reason) : NO_SUCH_ROW),
			};
		},
	};

	const server = createServer(async (incoming, outgoing) => {
		try {
			const method = incoming.method ?? "GET";
			const response = await answer(new Request(new URL(incoming.url ?? "/", "http://127.0.0.1"), {
				method,
				headers: { Authorization: incoming.headers.authorization ?? "" },
				body: method === "GET" || method === "HEAD" ? undefined : await text(incoming),
			}), served);
			outgoing.writeHead(response.status, { "Content-Type": response.headers.get("Content-Type") ?? "text/plain" });
			outgoing.end(await response.text());
		} catch (error) {
			console.error("could not answer a request", error);
			outgoing.destroy();
		}
	});

	try {
		await containers.ready();
		await takeUp();
	} catch (error) {
		store.close();
		throw error;
	}

	return {
		/** Serve on the loopback address only, and say where. Port 0 takes a free one. */
		listen: (port: number) =>
			new Promise<string>((listening, failed) => {
				server.once("error", failed);
				server.listen(port, "127.0.0.1", () => listening(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
			}),
		/** Stop serving and let go of the store. Rows not ended stay for the next host. */
		close: async () => {
			server.closeAllConnections();
			server.close();
			for (const pi of opened) await pi.close(context);
			store.close();
		},
	};
}

/** The folder of the lab's store: `LAB_LOCAL_HOME`, by default `~/.swarm-lab`. */
export const labHome = () => process.env.LAB_LOCAL_HOME || join(homedir(), ".swarm-lab");

/** The lab as a process: its options from the environment (`lab/README.md`, "On a machine of your own"). */
export async function serve(model: LabModel, containers: Containers): Promise<void> {
	const env = process.env as Record<string, string | undefined>;
	if (!env.LAB_LOCAL_TOKEN) throw new Error("set LAB_LOCAL_TOKEN, which every request to this lab must present");
	const home = labHome();
	const monthCapUsd = Number(env.MONTHLY_CAP_USD || 180);
	// A cap that is not a number would refuse nothing.
	if (!Number.isFinite(monthCapUsd)) throw new Error(`MONTHLY_CAP_USD is not a number: ${env.MONTHLY_CAP_USD}`);
	const lab = await openLab({
		home,
		token: env.LAB_LOCAL_TOKEN,
		monthCapUsd,
		githubToken: env.GITHUB_TOKEN,
		model,
		containers,
	});
	console.log(`lab on ${await lab.listen(Number(env.LAB_LOCAL_PORT || 8788))}, store in ${home}`);
}
