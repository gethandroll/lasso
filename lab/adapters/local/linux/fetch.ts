/**
 * The two things a container on Linux is made from, downloaded once and kept in
 * the lab's home: gVisor (`<home>/gvisor/<release>/`) and the lab's image,
 * unpacked (`<home>/images/<hash>/`).
 *
 * Each is downloaded and unpacked in a folder named `.partial-…` beside where it
 * is kept, and renamed into place only once its checksum has passed and all of it
 * is unpacked. So a folder without that prefix is whole, and is used as it is.
 *
 * One lab uses a home at a time, and calls each function once as it starts: a
 * call removes every `.partial-…` it finds, another call's included.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createZstdDecompress } from "node:zlib";

const PARTIAL = ".partial-";

/** The gVisor the lab was tried with. Run `linux/try.ts` again before moving it. */
const GVISOR = {
	release: "20261223.0",
	url: "https://storage.googleapis.com/gvisor/releases/release/20261223.0/x86_64/gvisor.tar.zstd",
	sha512: "5b30863844c9e71f69877e3b89d3530bce56577fc76ae2bec4dbebba1fb5542e4e4fff3b229705fb79485c21b1d064c5f73ce41a6fcf65ac1105b326a508cdc0",
};

/** Where the image is released, unless the plugin's settings on this machine name another repository. */
const REPOSITORY = "gethandroll/lasso";
const ASSET = "rootfs-x86_64.tar.gz";
const WORKFLOW = "the workflow `rootfs` (.github/workflows/rootfs.yml)";

export type FetchRunscOptions = {
	/** The lab's home. */
	readonly home: string;
	/** Where the archive is and what it must hash to, for the tests. */
	readonly url?: string;
	readonly sha512?: string;
};

export type FetchImageOptions = {
	/** The lab's home. */
	readonly home: string;
	/** What the image is built from, as `imageOf` hashes it. */
	readonly hash: string;
	/** A GitHub token that reads the contents of the lab's repository. */
	readonly githubToken: string;
	/** The repository whose releases hold the image, `owner/name`. */
	readonly repository?: string;
	/** GitHub's API, for the tests. */
	readonly api?: string;
};

type Archive = {
	readonly response: Response;
	readonly algorithm: "sha256" | "sha512";
	readonly checksum: string;
	readonly decompress: NodeJS.ReadWriteStream;
};

/** `local_lab.releases` of the plugin's settings, `~/.config/lasso/settings.json`, or the public repository. */
export function releasesRepository(settings = join(homedir(), ".config/lasso/settings.json")): string {
	if (!existsSync(settings)) return REPOSITORY;
	const named: unknown = JSON.parse(readFileSync(settings, "utf8"))?.local_lab?.releases ?? REPOSITORY;
	if (typeof named !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(named)) throw new Error(`local_lab.releases in ${settings} is not a GitHub repository, owner/name`);
	return named;
}

/** The path of the pinned `runsc`, downloaded unless it is here. The programs it starts are beside it. */
export async function fetchRunsc({ home, url = GVISOR.url, sha512 = GVISOR.sha512 }: FetchRunscOptions): Promise<string> {
	const folder = join(home, "gvisor", GVISOR.release);
	if (!(await kept(folder))) {
		console.log(`swarm-lab: downloading gVisor ${GVISOR.release}`);
		const response = await get(url);
		if (!response.ok) throw new Error(`could not download gVisor: ${url} answered ${response.status}`);
		await keep(folder, { response, algorithm: "sha512", checksum: sha512, decompress: createZstdDecompress() });
	}
	return join(folder, "runsc");
}

/** The path of the lab's unpacked image, downloaded from the release `rootfs-<hash>` unless it is here. */
export async function fetchImage({ home, hash, githubToken, repository = releasesRepository(), api = "https://api.github.com" }: FetchImageOptions): Promise<string> {
	const folder = join(home, "images", hash);
	if (await kept(folder)) return folder;

	const tag = `rootfs-${hash}`;
	console.log(`swarm-lab: downloading the image ${tag}; this may take several minutes`);
	const authorization = `Bearer ${githubToken}`;
	const found = await get(`${api}/repos/${repository}/releases/tags/${tag}`, { authorization, accept: "application/vnd.github+json" });
	if (found.status === 404) {
		throw new Error(
			`${repository} has no release ${tag} that the lab's GitHub token can read (its name is \`local_lab.releases\` in ~/.config/lasso/settings.json). ${WORKFLOW} makes it when lab/Dockerfile or lab/relay/relay.mjs changes on main: wait for its run to end, or start it with \`gh workflow run rootfs.yml\``,
		);
	}
	if (!found.ok) throw new Error(`could not look up the release ${tag}: GitHub answered ${found.status}`);

	const { assets } = (await found.json()) as { assets: { name: string; url: string; digest?: string | null }[] };
	const asset = assets.find((one) => one.name === ASSET);
	const checksum = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
	if (!asset || !checksum) {
		throw new Error(`the release ${tag} has no ${ASSET} with a sha256: delete the release and run ${WORKFLOW} again`);
	}

	// GitHub sends this on to its file store, and `fetch` leaves the token out of that second request.
	const response = await get(asset.url, { authorization, accept: "application/octet-stream" });
	if (!response.ok) throw new Error(`could not download ${ASSET} of ${tag}: GitHub answered ${response.status}`);
	await keep(folder, { response, algorithm: "sha256", checksum, decompress: createGunzip() });
	return folder;
}

/** Whether `folder` is here already, once what an earlier stop left beside it is gone. */
async function kept(folder: string): Promise<boolean> {
	const beside = dirname(folder);
	// The owner's only: an image's setuid programs are unpacked as the lab's user.
	await mkdir(beside, { recursive: true, mode: 0o700 });
	for (const name of await readdir(beside)) {
		if (name.startsWith(PARTIAL)) await rm(join(beside, name), { recursive: true, force: true });
	}
	return existsSync(folder);
}

/** Download, check and unpack an archive beside `folder`, then name it `folder`. */
async function keep(folder: string, { response, algorithm, checksum, decompress }: Archive): Promise<void> {
	const partial = await mkdtemp(join(dirname(folder), PARTIAL));
	try {
		const archive = join(partial, "archive");
		const files = join(partial, "files");
		await pipeline(response.body!, createWriteStream(archive));

		const hash = createHash(algorithm);
		await pipeline(createReadStream(archive), hash);
		const got = hash.digest("hex");
		if (got !== checksum) {
			throw new Error(`refused the download for ${folder}: its ${algorithm} is ${got}, not ${checksum}`);
		}

		await mkdir(files);
		await unpack(archive, decompress, files);
		await rename(files, folder);
	} finally {
		await rm(partial, { recursive: true, force: true });
	}
}

/** Unpack a compressed tar into `folder`, with the modes it holds, such as `/tmp`'s. */
async function unpack(archive: string, decompress: NodeJS.ReadWriteStream, folder: string): Promise<void> {
	const tar = spawn("tar", ["--extract", "--preserve-permissions", "--directory", folder], { stdio: ["pipe", "ignore", "pipe"] });
	let said = "";
	tar.stderr.setEncoding("utf8").on("data", (text) => (said = (said + text).slice(-500)));
	const ended = new Promise<void>((done, failed) => {
		tar.on("error", failed);
		tar.on("close", (code) => (code === 0 ? done() : failed(new Error(`tar could not unpack into ${folder}: exit ${code}: ${said.trim()}`))));
	});
	// Both are waited for, so that nothing still writes when the folder is removed. When tar
	// fails, its input breaks off as well: tar's own reason is the one to give.
	const [unpacked, fed] = await Promise.allSettled([ended, pipeline(createReadStream(archive), decompress, tar.stdin)]);
	if (unpacked.status === "rejected") throw unpacked.reason;
	if (fed.status === "rejected") throw fed.reason;
}

/** `fetch`, whose own error says only "fetch failed". */
async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
	try {
		return await fetch(url, { headers });
	} catch (error) {
		throw new Error(`could not reach ${new URL(url).host}: ${(error as Error).cause ?? error}`);
	}
}
