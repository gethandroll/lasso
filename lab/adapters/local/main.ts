/** The lab on a machine of your own: `node lab/adapters/local/main.ts`. See `lab/README.md`, "On a machine of your own". */
import { containersOn, type Engine } from "./container.ts";
import { gateway } from "./gateway.ts";
import { labHome, serve } from "./lab.ts";
import { gvisor } from "./linux/index.ts";
import { apple } from "./mac/index.ts";
import { byCredentials, claudeBridge } from "./subscription.ts";

/** What runs containers on this machine. */
function engine(): Engine {
	switch (process.platform) {
		case "darwin":
			return apple;
		case "linux":
			return gvisor({ home: labHome(), githubToken: process.env.GITHUB_TOKEN ?? "" });
		default:
			throw new Error(`this lab runs its containers with Apple's \`container\` on macOS and with gVisor on Linux, and this machine is ${process.platform}: the lab is not started`);
	}
}

const containers = containersOn(engine());
await serve(byCredentials(gateway, await claudeBridge({ home: labHome() })), containers);
