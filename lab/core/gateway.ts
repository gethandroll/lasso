/**
 * The API credit through the AI Gateway, which holds Anthropic's key: how a row's
 * model is named there, and each of its calls labelled with the row.
 */
import { createModels, type Models, type Provider } from "@earendil-works/pi-ai/models";
import { cloudflareAIGatewayProvider } from "@earendil-works/pi-ai/providers/cloudflare-ai-gateway";
import type { Row } from "./row.ts";

/** The one upstream the gateway holds a key for. */
const UPSTREAM = "anthropic/";

/** Why the gateway cannot serve the row's model, or undefined when it can. */
export function gatewayRefusal(row: Row): string | undefined {
	return row.model.startsWith(UPSTREAM) ? undefined : `error_model: ${row.model} is not an ${UPSTREAM} model, the only kind the lab's gateway calls`;
}

/** The gateway's model for the row's `anthropic/<model>`. */
export const gatewayModel = (row: Row) => ({ provider: "cloudflare-ai-gateway", modelId: row.model.slice(UPSTREAM.length) });

/**
 * The `Models` row `id`'s Pi is opened with. The provider reads
 * CLOUDFLARE_API_KEY (the gateway's own key), CLOUDFLARE_ACCOUNT_ID and
 * CLOUDFLARE_GATEWAY_ID from the process's environment. `row` reads the row once
 * it has started.
 *
 * Each call is marked with its row, so the gateway's log and spend can be read by
 * wave, row and role. The gateway's cache is skipped: a row that is run again
 * must be answered by the model, not by an earlier reply.
 */
export function gatewayModels(id: string, row: () => Row | undefined): Models {
	const labelled = <Options extends { headers?: Record<string, string | null> }>(options: Options | undefined) => {
		const at = row();
		const metadata = { wave: at?.wave ?? "", row: id, role: at?.role ?? "", repository: at?.repository ?? "" };
		return { ...(options as Options), headers: { ...options?.headers, "cf-aig-metadata": JSON.stringify(metadata), "cf-aig-skip-cache": "true" } };
	};
	const gateway: Provider = cloudflareAIGatewayProvider();
	const models = createModels();
	models.setProvider({
		...gateway,
		stream: (model, context, options) => gateway.stream(model, context, labelled(options)),
		streamSimple: (model, context, options) => gateway.streamSimple(model, context, labelled(options)),
	});
	return models;
}
