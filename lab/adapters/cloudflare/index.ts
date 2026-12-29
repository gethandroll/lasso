import { DurableObject } from "cloudflare:workers";
import { Harness } from "@earendil-works/pi-durable";
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { gatewayModel, gatewayModels } from "../../core/gateway.ts";
import { githubApi } from "../../core/git.ts";
import { answer } from "../../core/routes.ts";
import type { Row, RowResult } from "../../core/row.ts";
import { sqlRecord } from "../../core/rows.ts";
import { RowRun } from "../../core/run.ts";
import { containerSandbox } from "./container.ts";
import { cloudflare, d1Sql } from "./serves.ts";
import { pageGet } from "./web.ts";

export { GitGateway, Passthrough } from "./gateway.ts";

/** One row on Cloudflare: Pi's loop here, its tools in this object's container. */
export class Lab extends DurableObject<Env> {
	readonly harness = new PiHarness({
		harness: async ({ storage, context, instrument }) => {
			const models = gatewayModels(this.ctx.id.name ?? "", () => this.#run.row());
			return Harness.open(storage, instrument({ models, registry: this.#run.registry, env: () => this.#run.env() }), context);
		},
	});
	readonly lifecycle = Lifecycle.install(this).use(this.harness);
	readonly #run: RowRun;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		const id = ctx.id.name ?? "";
		this.#run = new RowRun(
			{
				id,
				kv: ctx.storage.kv,
				pi: this.harness,
				model: gatewayModel,
				record: sqlRecord(d1Sql(env.DB), id),
				keepAlive: (work) => ctx.waitUntil(work),
				github: githubApi(env.GITHUB_TOKEN),
				page: pageGet,
			},
			(row) => containerSandbox(ctx, row),
		);
	}

	/** Begin the row, once the routes have opened its record. */
	start(row: Row): Promise<void> {
		return this.#run.start(row);
	}

	result(): Promise<RowResult> {
		return this.#run.result();
	}

	transcript(): Promise<unknown[]> {
		return this.#run.transcript();
	}

	stop(reason: string): Promise<RowResult> {
		return this.#run.stop(reason);
	}
}

export default {
	/** The core's routes (`core/routes.ts`), each row run by its own `Lab` object. */
	fetch: (request: Request, env: Env): Promise<Response> => answer(request, cloudflare(env, (id) => env.LAB.getByName(id))),
} satisfies ExportedHandler<Env>;
