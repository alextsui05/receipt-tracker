import { describe, expect, it } from "vitest";
import { guessMerchant, guessReceiptDate } from "#/lib/receipt-guess";

const UPLOADED = new Date("2026-12-29T17:00:00Z");

describe("guessReceiptDate", () => {
	it.each([
		["12/27/26 14:05", "2026-12-27"],
		["Date: 12/27/2026", "2026-12-27"],
		["2026-12-27 08:15", "2026-12-27"],
		["2026/12/27", "2026-12-27"],
		["Dec 27, 2026 3:41 PM", "2026-12-27"],
		["DEC 27 26", "2026-12-27"],
		["27 Dec 2026", "2026-12-27"],
		["27-DEC-26", "2026-12-27"],
		["2026年12月27日", "2026-12-27"],
		["27/12/2026", "2026-12-27"],
		["1/5/26", "2026-01-05"],
	])("reads %s", (line, expected) => {
		expect(guessReceiptDate([line], UPLOADED)).toBe(expected);
	});

	it("takes the first date on the receipt", () => {
		expect(
			guessReceiptDate(
				["SAFEWAY", "12/20/26 09:10", "Return by 01/19/27"],
				UPLOADED,
			),
		).toBe("2026-12-20");
	});

	it("skips impossible and future dates and things that only look like dates", () => {
		expect(guessReceiptDate(["02/30/26"], UPLOADED)).toBeNull();
		expect(guessReceiptDate(["Return by 01/19/27"], UPLOADED)).toBeNull();
		expect(guessReceiptDate(["TOTAL 12.27", "4.50/2"], UPLOADED)).toBeNull();
		expect(guessReceiptDate(["Ref 123/45/6789"], UPLOADED)).toBeNull();
		expect(guessReceiptDate([], UPLOADED)).toBeNull();
	});

	it("allows a receipt dated the day after upload, for time zones", () => {
		expect(guessReceiptDate(["12/30/26"], UPLOADED)).toBe("2026-12-30");
	});
});

describe("guessMerchant", () => {
	it("takes the first line that reads like a name", () => {
		expect(
			guessMerchant(["Welcome to", "TRADER JOE'S", "123 Main St", "12/27/26"]),
		).toBe("TRADER JOE'S");
	});

	it("skips addresses, phone numbers, dates and websites", () => {
		expect(
			guessMerchant([
				"1234 El Camino Real",
				"(650) 555-0100",
				"Dec 27, 2026",
				"www.example.com",
				"Blue Bottle Coffee",
			]),
		).toBe("Blue Bottle Coffee");
	});

	it("gives up when nothing near the top looks like a name", () => {
		expect(guessMerchant(["#1234", "12/27/26", "$4.50"])).toBeNull();
		expect(guessMerchant([])).toBeNull();
	});

	it("reads CJK store names", () => {
		expect(guessMerchant(["セブン-イレブン", "2026年12月27日"])).toBe(
			"セブン-イレブン",
		);
	});
});
