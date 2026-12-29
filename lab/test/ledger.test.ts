import { describe, expect, it } from "vitest";
import { monthOf, overCap } from "../core/caps.ts";

const spend = (committedUsd: number) => ({ spentUsd: committedUsd, committedUsd, rows: 1 });

describe("overCap", () => {
	it("lets a row start when its budget fits the month", () => {
		expect(overCap(15, spend(100), 180)).toBeUndefined();
		expect(overCap(80, spend(100), 180)).toBeUndefined();
	});
	it("refuses a row whose budget would take the month over its cap", () => {
		expect(overCap(15, spend(170), 180)).toMatch(/^error_month_budget: .*\$10\.00 of \$180\.00 is left/);
	});
	it("refuses a row whose budget would take its wave over the wave's cap", () => {
		expect(overCap(15, spend(20), 180, spend(40), 50)).toMatch(/^error_wave_budget: .*\$10\.00 of \$50\.00 is left/);
		expect(overCap(10, spend(20), 180, spend(40), 50)).toBeUndefined();
	});
	it("checks no wave cap when the row names none", () => {
		expect(overCap(15, spend(20), 180, spend(4000), undefined)).toBeUndefined();
	});
});

describe("monthOf", () => {
	it("is the UTC month", () => {
		expect(monthOf(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
		expect(monthOf(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
	});
});
