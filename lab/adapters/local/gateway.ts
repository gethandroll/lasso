/**
 * The local lab's model for the API credit through the AI Gateway, as every lab calls it
 * (`core/gateway.ts`), when this process was given what that needs.
 */
import { gatewayModel, gatewayModels, gatewayRefusal } from "../../core/gateway.ts";
import { unservableWithHelper } from "../../core/helper.ts";
import type { LabModel } from "./lab.ts";

/** What the provider reads from the lab's environment: the gateway's own key and where the gateway is. */
const NEEDS = ["CLOUDFLARE_API_KEY", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID"];

export const gateway: LabModel = {
	unservable: (row) => {
		const refused = unservableWithHelper(row, gatewayRefusal);
		if (refused) return refused;
		const missing = NEEDS.filter((name) => !process.env[name]);
		return missing.length ? `error_adapter: this lab was started without ${missing.join(", ")}, which a gateway row needs` : undefined;
	},
	of: gatewayModel,
	models: gatewayModels,
};
