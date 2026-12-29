import { lookup } from "node:dns/promises";
import { type PageGet, requirePublic } from "../../core/web.ts";

/**
 * The `web` tool's GET on Cloudflare. A Worker cannot choose the address `fetch`
 * connects to, so the name is looked up first, and what it resolves to in
 * between is held by the platform: a Worker's requests leave through Cloudflare's
 * proxy, which passes only those to the public internet and, but for the flag
 * `global_fetch_strictly_public` (`wrangler.jsonc`), to its own zone's origin.
 */
export const pageGet: PageGet = async (url, init) => {
	const { hostname } = new URL(url);
	// `core/web.ts` has judged an address written as numbers.
	if (!hostname.startsWith("[") && !/^[\d.]+$/.test(hostname)) requirePublic((await lookup(hostname, { all: true })).map(({ address }) => address));
	return fetch(url, init);
};
