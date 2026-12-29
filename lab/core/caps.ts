/**
 * The caps a row's budget is checked against before it starts: the month's and
 * its wave's. A running row counts for its whole budget, a finished one for what
 * it cost, so rows started together cannot jointly pass a cap none of them alone
 * would.
 */

export type Spend = { readonly spentUsd: number; readonly committedUsd: number; readonly rows: number };

/** The UTC month `at` falls in, as the prefix its rows' start times share: `2026-12`. */
export const monthOf = (at: Date) => at.toISOString().slice(0, 7);

/** Why a row with this budget may not start, or undefined when it may. */
export function overCap(budgetUsd: number, month: Spend, monthCapUsd: number, wave?: Spend, waveCapUsd?: number): string | undefined {
	const left = (cap: number, spend: Spend) => `$${Math.max(0, cap - spend.committedUsd).toFixed(2)} of $${cap.toFixed(2)} is left`;
	if (month.committedUsd + budgetUsd > monthCapUsd) {
		return `error_month_budget: this row's $${budgetUsd.toFixed(2)} budget does not fit the month's cap; ${left(monthCapUsd, month)}`;
	}
	if (wave && waveCapUsd !== undefined && wave.committedUsd + budgetUsd > waveCapUsd) {
		return `error_wave_budget: this row's $${budgetUsd.toFixed(2)} budget does not fit the wave's cap; ${left(waveCapUsd, wave)}`;
	}
	return undefined;
}
