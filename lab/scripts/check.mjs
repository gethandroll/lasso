// `pnpm run check`: run the check row (`check-row.mjs`) on the lab at LAB_URL, as
// after each start of a local lab. Exits 1 when it does not pass.
import { checkRow, labAt, onGitHub } from "./check-row.mjs";

const { LAB_URL, LAB_TOKEN } = process.env;
const missing = ["LAB_URL", "LAB_TOKEN"].filter((name) => !process.env[name]);
if (missing.length > 0) {
	console.error(`not checked: set ${missing.join(" and ")}`);
	process.exit(1);
}
const passed = await checkRow(labAt(LAB_URL, LAB_TOKEN), { id: `check-${Date.now()}`, wave: "check", base: onGitHub("main") });
process.exitCode = passed ? 0 : 1;
