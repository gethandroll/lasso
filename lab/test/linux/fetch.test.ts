/**
 * What the Linux engine downloads, from a server here that stands in for
 * gVisor's bucket, GitHub's API and the file store GitHub sends a download on to.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchImage, fetchRunsc, releasesRepository } from "../../adapters/local/linux/fetch.ts";

const HASH = "0123456789ab";
const TOKEN = "ghp_stand_in_token";
const RELEASE = `/repos/gethandroll/lasso/releases/tags/rootfs-${HASH}`;

const digest = (algorithm: string, bytes: Buffer) => createHash(algorithm).update(bytes).digest("hex");

let home: string;
let servers: Server[];
/** Every request the servers were sent, in order. */
let requests: { url: string; authorization?: string }[];

async function serve(answer: RequestListener): Promise<string> {
	const server = createServer((request, response) => {
		requests.push({ url: request.url!, authorization: request.headers.authorization });
		answer(request, response);
	});
	servers.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A tar of `files`, by path, each with its mode. */
function tar(files: Record<string, { text: string; mode: number }>): Buffer {
	const folder = mkdtempSync(join(tmpdir(), "lab-fetch-tar-"));
	try {
		for (const [path, { text, mode }] of Object.entries(files)) {
			mkdirSync(dirname(join(folder, path)), { recursive: true });
			writeFileSync(join(folder, path), text);
			chmodSync(join(folder, path), mode);
		}
		return execFileSync("tar", ["--create", "--directory", folder, ...readdirSync(folder)]);
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

/** What an earlier start, stopped halfway, left in `folder` of the home. */
function leavePartial(folder: string): void {
	mkdirSync(join(home, folder, ".partial-old/files"), { recursive: true });
	writeFileSync(join(home, folder, ".partial-old/files/runsc"), "half");
}

const inHome = (folder: string) => readdirSync(join(home, folder));

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "lab-fetch-"));
	servers = [];
	requests = [];
	vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	for (const server of servers) {
		server.closeAllConnections();
		server.close();
	}
	rmSync(home, { recursive: true, force: true });
});

describe("gVisor", () => {
	const archive = zstdCompressSync(tar({ runsc: { text: "#!/bin/sh\necho it runs\n", mode: 0o755 }, "gvisor-bin/gvisor_sentry": { text: "sentry", mode: 0o755 } }));

	it("is downloaded and unpacked once, and what an earlier start left halfway goes", async () => {
		leavePartial("gvisor");
		const url = `${await serve((_, response) => response.end(archive))}/gvisor.tar.zstd`;
		const options = { home, url, sha512: digest("sha512", archive) };

		const runsc = await fetchRunsc(options);
		expect(runsc).toBe(join(home, "gvisor/20261223.0/runsc"));
		expect(execFileSync(runsc, { encoding: "utf8" })).toBe("it runs\n");
		expect(readFileSync(join(dirname(runsc), "gvisor-bin/gvisor_sentry"), "utf8")).toBe("sentry");
		expect(inHome("gvisor")).toEqual(["20261223.0"]);
		expect(requests).toHaveLength(1);

		expect(await fetchRunsc(options)).toBe(runsc);
		expect(requests).toHaveLength(1);
	});

	it("is refused when its sha512 is not the pinned one, and leaves nothing", async () => {
		const url = await serve((_, response) => response.end(archive));
		await expect(fetchRunsc({ home, url })).rejects.toThrow(/sha512 is [0-9a-f]{128}, not 5b30863844c9e71f/);
		expect(inHome("gvisor")).toEqual([]);
	});

	it("leaves nothing when the download is cut off, refused or does not unpack", async () => {
		const cut = await serve((_, response) => {
			response.writeHead(200, { "content-length": archive.length });
			response.write(archive.subarray(0, 50), () => response.destroy());
		});
		await expect(fetchRunsc({ home, url: cut, sha512: digest("sha512", archive) })).rejects.toThrow();
		expect(inHome("gvisor")).toEqual([]);

		const gone = await serve((_, response) => response.writeHead(404).end());
		await expect(fetchRunsc({ home, url: gone })).rejects.toThrow(/answered 404/);
		expect(inHome("gvisor")).toEqual([]);

		const noTar = zstdCompressSync(Buffer.alloc(4096, "not a tar"));
		const wrong = await serve((_, response) => response.end(noTar));
		await expect(fetchRunsc({ home, url: wrong, sha512: digest("sha512", noTar) })).rejects.toThrow(/tar could not unpack/);
		expect(inHome("gvisor")).toEqual([]);
	});
});

describe("the lab's image", () => {
	const archive = gzipSync(tar({ "etc/os-release": { text: "trixie", mode: 0o644 }, "tmp/open": { text: "", mode: 0o666 } }));

	/** GitHub with one release, whose asset it says has `sha256`, and its file store on another origin. */
	async function github(sha256: string | null): Promise<string> {
		const store = await serve((_, response) => response.end(archive));
		const api = await serve((request, response) => {
			if (request.url === RELEASE) {
				const asset = { name: "rootfs-x86_64.tar.gz", url: `${api}/assets/1`, digest: sha256 && `sha256:${sha256}` };
				return response.end(JSON.stringify({ assets: [{ name: "other", url: `${api}/assets/0`, digest: null }, asset] }));
			}
			if (request.url === "/assets/1" && request.headers.accept === "application/octet-stream") {
				return response.writeHead(302, { location: `${store}/signed` }).end();
			}
			response.writeHead(404).end();
		});
		return api;
	}

	it("is downloaded with the token and unpacked once, and what an earlier start left halfway goes", async () => {
		leavePartial("images");
		const options = { home, hash: HASH, githubToken: TOKEN, api: await github(digest("sha256", archive)) };

		const image = await fetchImage(options);
		expect(image).toBe(join(home, "images", HASH));
		expect(readFileSync(join(image, "etc/os-release"), "utf8")).toBe("trixie");
		// As in the archive, whatever this process's umask.
		expect(statSync(join(image, "tmp/open")).mode & 0o777).toBe(0o666);
		expect(inHome("images")).toEqual([HASH]);
		// The token goes to GitHub and not to the store it sends the download on to.
		expect(requests).toEqual([
			{ url: RELEASE, authorization: `Bearer ${TOKEN}` },
			{ url: "/assets/1", authorization: `Bearer ${TOKEN}` },
			{ url: "/signed", authorization: undefined },
		]);

		expect(await fetchImage(options)).toBe(image);
		expect(requests).toHaveLength(3);
	});

	it("is refused when its sha256 is not the one GitHub gives, leaves nothing, and is downloaded again by the next start", async () => {
		const options = { home, hash: HASH, githubToken: TOKEN };
		await expect(fetchImage({ ...options, api: await github("0".repeat(64)) })).rejects.toThrow(/sha256 is [0-9a-f]{64}, not 0{64}/);
		expect(inHome("images")).toEqual([]);

		const image = await fetchImage({ ...options, api: await github(digest("sha256", archive)) });
		expect(existsSync(join(image, "etc/os-release"))).toBe(true);
	});

	it("is refused when GitHub gives no sha256 for it, with nothing downloaded", async () => {
		await expect(fetchImage({ home, hash: HASH, githubToken: TOKEN, api: await github(null) })).rejects.toThrow(/no rootfs-x86_64\.tar\.gz with a sha256/);
		expect(requests).toHaveLength(1);
		expect(inHome("images")).toEqual([]);
	});

	it("comes from the repository the plugin's settings name, or the public one", async () => {
		const settings = join(home, "settings.json");
		expect(releasesRepository(settings)).toBe("gethandroll/lasso");
		writeFileSync(settings, '{"name": "Sam"}');
		expect(releasesRepository(settings)).toBe("gethandroll/lasso");
		writeFileSync(settings, '{"local_lab": {"releases": "acme/lasso"}}');
		expect(releasesRepository(settings)).toBe("acme/lasso");
		writeFileSync(settings, '{"local_lab": {"releases": "lasso"}}');
		expect(() => releasesRepository(settings)).toThrow(/local_lab\.releases/);

		const api = await serve((_, response) => response.writeHead(404).end());
		await expect(fetchImage({ home, hash: HASH, githubToken: TOKEN, repository: "acme/lasso", api })).rejects.toThrow(/^acme\/lasso has no release/);
		expect(requests[0]!.url).toBe(`/repos/acme/lasso/releases/tags/rootfs-${HASH}`);
	});

	it("names the workflow when there is no release", async () => {
		const api = await serve((_, response) => response.writeHead(404).end());
		await expect(fetchImage({ home, hash: HASH, githubToken: TOKEN, api })).rejects.toThrow(
			/no release rootfs-0123456789ab .*`rootfs` \(\.github\/workflows\/rootfs\.yml\)/,
		);
		expect(inHome("images")).toEqual([]);
	});
});
