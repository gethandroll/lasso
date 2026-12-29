/** The one rule both adapters' git gateways hold a push to while the lab pushes. */
import { describe, expect, it } from "vitest";
import { COMMANDS_MAX, pushAllowed } from "../core/git.ts";

const line = (text: string) => `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
const [zero, one, two, three] = ["0", "1", "2", "3"].map((digit) => digit.repeat(40)) as [string, string, string, string];
const body = (...commands: string[]) => new TextEncoder().encode(`${commands.map(line).join("")}0000PACK`);
const branch = "swarm/row";
const ref = `refs/heads/${branch}`;
/** Whether the whole of `bytes` may pass as a push of `commit`. */
const whole = (bytes: Uint8Array, commit = two, encoding?: string) => pushAllowed(encoding, bytes, branch, commit, true);

describe("a push while the window is open", () => {
	it("passes one update of the row's branch to the commit the lab read as head", () => {
		expect(whole(body(`${one} ${two} ${ref}\0 report-status side-band-64k\n`))).toBe(true);
		expect(whole(body(`${zero} ${two} ${ref}\0 report-status`), two.toUpperCase())).toBe(true);
		expect(whole(body(`${one} ${two} ${ref}`), two, "identity")).toBe(true);
	});

	it("passes git's probe before a large push, which carries no command", () => {
		expect(whole(new TextEncoder().encode("0000"))).toBe(true);
	});

	it("refuses a body with no command that does not end at its flush", () => {
		expect(whole(new TextEncoder().encode("0000PACK"))).toBe(false);
		expect(whole(new TextEncoder().encode(`0000${line(`${one} ${three} refs/heads/main`)}0000`))).toBe(false);
		expect(pushAllowed(undefined, new TextEncoder().encode("0000x"), branch, two, false)).toBe(false);
		// Until the body ends, more may follow the flush.
		expect(pushAllowed(undefined, new TextEncoder().encode("0000"), branch, two, false)).toBeUndefined();
	});

	it("refuses another commit to the row's branch", () => {
		expect(whole(body(`${one} ${three} ${ref}\0 report-status`))).toBe(false);
	});

	it("refuses another ref", () => {
		expect(whole(body(`${one} ${two} refs/heads/main\0 report-status`))).toBe(false);
		expect(whole(body(`${one} ${two} refs/heads/swarm/row2\0 report-status`))).toBe(false);
		expect(whole(body(`${one} ${two} refs/tags/swarm/row\0 report-status`))).toBe(false);
	});

	it("refuses a deletion", () => {
		expect(whole(body(`${one} ${zero} ${ref}\0 delete-refs`), zero)).toBe(false);
		expect(whole(body(`${one} ${zero} ${ref}\0 delete-refs`))).toBe(false);
	});

	it("refuses two commands, even when one is the lab's", () => {
		expect(whole(body(`${one} ${two} ${ref}\0 report-status`, `${one} ${two} refs/heads/main`))).toBe(false);
		expect(whole(body(`${one} ${two} ${ref}\0 report-status`, `${one} ${two} ${ref}`))).toBe(false);
	});

	it("refuses a body in an encoding it does not read", () => {
		expect(whole(body(`${one} ${two} ${ref}\0 report-status`), two, "gzip")).toBe(false);
		expect(whole(body(`${one} ${two} ${ref}\0 report-status`), two, "deflate")).toBe(false);
	});

	it("refuses what is not a push's commands", () => {
		expect(whole(new TextEncoder().encode("not a pkt-line"))).toBe(false);
		expect(whole(body(`push-cert\0 report-status`))).toBe(false);
		expect(whole(body(`shallow ${one}`, `${one} ${two} ${ref}`))).toBe(false);
	});

	it("refuses a body that ends before its commands do", () => {
		const commands = body(`${one} ${two} ${ref}\0 report-status`);
		expect(whole(commands.subarray(0, 2))).toBe(false);
		expect(whole(commands.subarray(0, 40))).toBe(false);
	});

	it("waits for the rest of the commands, up to a limit", () => {
		const commands = body(`${one} ${two} ${ref}\0 report-status`);
		const part = (bytes: Uint8Array) => pushAllowed(undefined, bytes, branch, two, false);
		expect(part(commands.subarray(0, 2))).toBeUndefined();
		expect(part(commands.subarray(0, 40))).toBeUndefined();
		// Before the flush, a second command could still follow.
		expect(part(commands.subarray(0, commands.indexOf(0x50) - 4))).toBeUndefined();
		const long = new TextEncoder().encode(line(`${one} ${two} ${ref}\0 ${"x".repeat(60000)}`).repeat(3));
		expect(part(long.subarray(0, 1000))).toBeUndefined();
		// The second command would end past the limit: refused before it does.
		expect(part(long.subarray(0, COMMANDS_MAX))).toBe(false);
	});
});
