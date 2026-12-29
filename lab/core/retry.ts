/**
 * Trying a call again that failed for a reason that passes: a push GitHub did
 * not take, a container engine not answering in time. A refusal that
 * will not change, such as a token without the scope a push needs, is not tried
 * again: the caller's `again` says which is which.
 */

/** How long to wait before each try after the first, in milliseconds: three tries in all. Tests shorten it. */
export const RETRY = { waitsMs: [2_000, 10_000] };

/** The outcome of `attempt`, tried again after each wait while `again` says the outcome may pass. */
export async function retrying<T>(attempt: () => Promise<T>, again: (outcome: T) => boolean): Promise<T> {
	let outcome = await attempt();
	for (const wait of RETRY.waitsMs) {
		if (!again(outcome)) break;
		await new Promise((resolve) => setTimeout(resolve, wait));
		outcome = await attempt();
	}
	return outcome;
}

/**
 * Why GitHub refused a push for good, from what git printed, or undefined when
 * it did not. GitHub refuses a token without the `workflow` scope a push that
 * changes `.github/workflows/`, and says which scope it lacks.
 */
export function pushRefusal(output: string): string | undefined {
	const scope = /refusing to allow a (Personal Access Token|GitHub App|OAuth App)[^\n]*?without `?(\w+)`? (scope|permission)/i.exec(output);
	if (scope) {
		return `GitHub refused the lab's token: its ${scope[1]} lacks the \`${scope[2]}\` ${scope[3].toLowerCase()} this push needs (it changes a file under .github/workflows). Give the lab's GitHub token that ${scope[3].toLowerCase()}, or keep the row off those files`;
	}
	if (/\b(403|permission to .* denied|protected branch|pre-receive hook declined|non-fast-forward|\[rejected\])/i.test(output)) {
		return "GitHub refused the push";
	}
	return undefined;
}
