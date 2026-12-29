/**
 * Why a release may not start, given the rows as `GET /rows` lists them, or
 * undefined when it may. A deploy restarts the Worker under a running row.
 *
 * @param {readonly { id: string, status: string }[]} rows
 */
export function releaseRefusal(rows) {
	const running = rows.filter((row) => row.status === "running").map((row) => row.id);
	if (running.length === 0) return undefined;
	return `not released: running now: ${running.join(", ")}. Wait for them to end; GET /rows/<id> brings an ended row's record up to date.`;
}
