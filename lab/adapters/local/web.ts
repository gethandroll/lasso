/**
 * The `web` tool's GET on a machine of your own. The addresses a name resolves
 * to are checked in the lookup the connection itself makes, and it connects to
 * those: there is no second lookup in which a name could answer otherwise.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import ipaddr from "ipaddr.js";
import { Agent, fetch } from "undici";
import { type PageGet, Refused, requirePublic } from "../../core/web.ts";

/**
 * Whether `address` is on a network this machine is on. A home network's IPv6
 * addresses are public by their number, and what answers there may not be.
 */
const nearby = (address: string) => {
	const ip = ipaddr.process(address);
	return Object.values(networkInterfaces()).flat().some((own) => {
		if (!own?.cidr) return false;
		const [network, bits] = ipaddr.parseCIDR(own.cidr);
		return network.kind() === ip.kind() && ip.match(network, bits);
	});
};

/** Throw a `Refused` when any of `addresses` is not public, or is `nearby`. */
function check(addresses: readonly string[]): void {
	requirePublic(addresses);
	if (addresses.some(nearby)) throw new Refused("it leads to the network the lab's machine is on");
}

/** `lookup`, failing with a `Refused` when `check` refuses what it finds. */
export const publicLookup = (lookup: typeof dnsLookup): LookupFunction => (hostname, options, callback) =>
	lookup(hostname, { ...options, all: true }, (error, found: LookupAddress[]) => {
		if (error) return callback(error, "", 0);
		try {
			check(found.map(({ address }) => address));
		} catch (refused) {
			return callback(refused as Error, "", 0);
		}
		if (options.all) callback(null, found);
		else callback(null, found[0]!.address, found[0]!.family);
	});

/** The GET, straight to the site: no proxy, cookie or setting of the lab's process applies to it. */
export function pageGet(lookup: typeof dnsLookup = dnsLookup): PageGet {
	const dispatcher = new Agent({ connect: { lookup: publicLookup(lookup) } });
	return async (url, init) => {
		// An address written as numbers is connected to with no lookup.
		const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
		if (isIP(host)) check([host]);
		return (await fetch(url, { ...init, dispatcher })) as unknown as Response;
	};
}
