/**
 * Inside a container with no network: the HTTP proxy its commands name, on the
 * loopback address, carried out over the socket the host publishes. The host can
 * only dial in, so it keeps idle connections here; each client takes one. The
 * relay says it has taken one with a byte, and the host answers with a byte once
 * it is ready to read the client. Everything else is the host's to decide.
 *
 * Apple's published socket now and then loses a connection that is written to the
 * moment it opens, and both ends would wait for good. So a
 * connection is used only once it has been open a little. And until the host has
 * answered, nothing of the client's has been sent, so a client whose connection
 * stays silent or closes even so is given another.
 *
 * node relay.mjs <socket> <port>
 */
import { rmSync } from "node:fs";
import net from "node:net";

const [path, port] = process.argv.slice(2);
/** How long a connection is left alone after it opens. */
const SETTLE_MS = 200;
/**
 * How long the host has to answer on the first connection a client takes. It answers at once unless the Mac is very
 * busy, so each connection after that is given twice as long, up to a most.
 */
const READY_MS = 2000;
const MOST_READY_MS = 8000;
/** The host's connections nothing has taken yet, and the clients waiting for one. */
const idle = [];
const waiting = [];
const drop = (list, item) => list.includes(item) && list.splice(list.indexOf(item), 1);

/** Give `client` a connection to the host, or have it wait for the next one. */
function take(client, wait = READY_MS) {
	client.wait = wait;
	const host = idle.shift();
	if (host) join(client, host);
	else waiting.push(client);
}

function join(client, host) {
	const left = () => host.end();
	const lost = (wait) => {
		clearTimeout(timer);
		client.off("close", left);
		host.off("close", closed).destroy();
		if (!client.destroyed) take(client, wait);
	};
	const closed = () => lost(client.wait);
	const timer = setTimeout(() => lost(Math.min(2 * client.wait, MOST_READY_MS)), client.wait);
	host.on("close", closed);
	client.on("close", left);
	host.once("data", () => {
		clearTimeout(timer);
		host.off("close", closed).on("close", () => client.end());
		client.pipe(host);
		host.pipe(client);
	});
	host.write("\n");
}

rmSync(path, { force: true });
net
	.createServer((host) => {
		host.on("error", () => {});
		host.on("close", () => drop(idle, host));
		setTimeout(() => {
			if (host.destroyed) return;
			const client = waiting.shift();
			if (client) join(client, host);
			else idle.push(host);
		}, SETTLE_MS);
	})
	.listen(path);
net
	.createServer((client) => {
		client.on("error", () => {});
		client.on("close", () => drop(waiting, client));
		take(client);
	})
	// Port 0 takes a free one, so it says which it has.
	.listen(Number(port), "127.0.0.1", function () {
		console.log(`relay on ${this.address().port}`);
	});
