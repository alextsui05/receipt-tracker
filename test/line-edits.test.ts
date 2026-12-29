import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Db } from "#/db";
import type { OcrLine } from "#/db/schema";
import { applyLineEdits, sameLines } from "#/lib/line-edits";
import { type OcrDeps, readReceipt } from "#/server/ocr.server";
import {
	discardLineEditsIn,
	getReceiptIn,
	saveReceiptLinesIn,
	searchReceiptsIn,
} from "#/server/receipts.server";
import { addReceipt, addUser, testDb } from "./helpers";

const box = (y: number): OcrLine["polygon"] => [
	[0, y],
	[10, y],
	[10, y + 5],
	[0, y + 5],
];

const OCR_LINES: OcrLine[] = [
	{
		id: 0,
		text: "TRADER JOES",
		score: 0.9,
		polygon: box(0),
		words: [{ text: "TRADER", polygon: box(0) }],
	},
	{ id: 1, text: "12/03/2026", score: 0.9, polygon: box(6) },
	{ id: 2, text: "BANANSA 0.29", score: 0.6, polygon: box(12) },
];

describe("applyLineEdits", () => {
	it("keeps boxes for lines it knows, drops stale word boxes and blank lines", () => {
		const out = applyLineEdits(OCR_LINES, [
			{ key: "0", text: "TRADER JOE'S" },
			{ key: "2", text: " BANANAS 0.29 " },
			{ text: "TOTAL 0.29" },
			{ key: "1", text: "   " },
		]);
		expect(out).toEqual([
			{ id: 0, text: "TRADER JOE'S", score: 0.9, polygon: box(0) },
			{ id: 2, text: "BANANAS 0.29", score: 0.6, polygon: box(12) },
			{ id: "u1", text: "TOTAL 0.29", score: 1, polygon: [] },
		]);
	});

	it("leaves an unchanged line exactly as OCR read it", () => {
		const out = applyLineEdits(OCR_LINES, [{ key: "0", text: "TRADER JOES" }]);
		expect(out).toEqual([OCR_LINES[0]]);
	});

	it("gives added lines new ids and never reuses a key twice", () => {
		const base: OcrLine[] = [
			{ id: "u3", text: "added before", score: 1, polygon: [] },
		];
		const out = applyLineEdits(base, [
			{ key: "u3", text: "added before" },
			{ key: "u3", text: "copy" },
			{ key: "nope", text: "new" },
		]);
		expect(out.map((l) => l.id)).toEqual(["u3", "u4", "u5"]);
	});

	it("turns line breaks inside a line into spaces", () => {
		expect(applyLineEdits([], [{ text: "a\nb" }])[0].text).toBe("a b");
	});

	it("compares lines by id and text", () => {
		expect(sameLines(OCR_LINES, [...OCR_LINES])).toBe(true);
		expect(sameLines(OCR_LINES, OCR_LINES.slice(1))).toBe(false);
	});
});

function ocrDeps(db: Db, lines: OcrLine[]): OcrDeps {
	return {
		db,
		bucket: env.PHOTOS,
		ocrUrl: "https://ocr.example.com",
		ocrKey: "k",
		fetch: async () => Response.json({ width: 100, height: 200, lines }),
	};
}

async function readReceiptWith(lines: OcrLine[]) {
	const db = testDb();
	const { userId, receiptId } = await addReceipt(db);
	expect(await readReceipt(ocrDeps(db, lines), receiptId, 1)).toEqual({
		kind: "done",
	});
	return { db, userId, receiptId };
}

const keep = (r: { lines: { key: string; text: string }[] }) =>
	r.lines.map(({ key, text }) => ({ key, text }));

describe("receipt page lines", () => {
	it("shows the newest OCR lines with their boxes and the photo size", async () => {
		const { db, userId, receiptId } = await readReceiptWith(OCR_LINES);
		const r = await getReceiptIn(db, userId, receiptId);
		expect(r).toMatchObject({
			status: "done",
			merchant: "TRADER JOES",
			receiptDate: "2026-12-03",
			image: { width: 100, height: 200 },
			edited: false,
		});
		expect(r?.lines[2]).toEqual({
			key: "2",
			text: "BANANSA 0.29",
			polygon: box(12),
		});
	});

	it("only opens for the receipt's owner", async () => {
		const { db, receiptId } = await readReceiptWith(OCR_LINES);
		const other = await addUser(db);
		expect(await getReceiptIn(db, other, receiptId)).toBeNull();
		expect(
			await saveReceiptLinesIn(db, other, receiptId, [{ text: "x" }]),
		).toBe(false);
		expect(await discardLineEditsIn(db, other, receiptId)).toBe(false);
	});

	it("saves corrections, searches them and keeps them when OCR reads again", async () => {
		const { db, userId, receiptId } = await readReceiptWith(OCR_LINES);
		const before = await getReceiptIn(db, userId, receiptId);
		if (!before) throw new Error("missing");
		const lines = keep(before);
		lines[2].text = "BANANAS 0.29";
		lines.push({ key: "", text: "TOTAL 0.29" });
		expect(await saveReceiptLinesIn(db, userId, receiptId, lines)).toBe(true);

		const after = await getReceiptIn(db, userId, receiptId);
		expect(after?.edited).toBe(true);
		expect(after?.lines.map((l) => l.text)).toEqual([
			"TRADER JOES",
			"12/03/2026",
			"BANANAS 0.29",
			"TOTAL 0.29",
		]);
		expect(after?.lines[2].polygon).toEqual(box(12));
		expect(after?.lines[3].polygon).toEqual([]);

		const found = await searchReceiptsIn(db, userId, { q: "bananas" });
		expect(found.map((r) => r.id)).toEqual([receiptId]);
		expect(found[0].match).toEqual([
			{ text: "BANANAS", hit: true },
			{ text: " 0.29", hit: false },
		]);
		expect(await searchReceiptsIn(db, userId, { q: "banansa" })).toEqual([]);

		// Reading again adds a new OCR result but your lines stay.
		await readReceipt(ocrDeps(db, OCR_LINES), receiptId, 1);
		const reread = await getReceiptIn(db, userId, receiptId);
		expect(reread?.edited).toBe(true);
		expect(reread?.lines.map((l) => l.text)).toContain("BANANAS 0.29");
		expect(
			(await searchReceiptsIn(db, userId, { q: "bananas" })).map((r) => r.id),
		).toEqual([receiptId]);
	});

	it("guesses the date again from a corrected date line", async () => {
		const { db, userId, receiptId } = await readReceiptWith(OCR_LINES);
		const r = await getReceiptIn(db, userId, receiptId);
		if (!r) throw new Error("missing");
		const lines = keep(r);
		lines[1].text = "12/08/2026";
		await saveReceiptLinesIn(db, userId, receiptId, lines);
		expect((await getReceiptIn(db, userId, receiptId))?.receiptDate).toBe(
			"2026-12-08",
		);
	});

	it("goes back to the OCR text when you undo, or when your lines match it", async () => {
		const { db, userId, receiptId } = await readReceiptWith(OCR_LINES);
		const r = await getReceiptIn(db, userId, receiptId);
		if (!r) throw new Error("missing");
		const original = keep(r);

		await saveReceiptLinesIn(db, userId, receiptId, [
			...original,
			{ text: "extra line" },
		]);
		expect((await getReceiptIn(db, userId, receiptId))?.edited).toBe(true);
		expect(await discardLineEditsIn(db, userId, receiptId)).toBe(true);
		const undone = await getReceiptIn(db, userId, receiptId);
		expect(undone?.edited).toBe(false);
		expect(undone?.lines.map((l) => l.text)).not.toContain("extra line");
		expect(await searchReceiptsIn(db, userId, { q: "extra" })).toEqual([]);

		// Saving the OCR lines unchanged leaves the receipt unedited.
		await saveReceiptLinesIn(db, userId, receiptId, original);
		expect((await getReceiptIn(db, userId, receiptId))?.edited).toBe(false);
	});

	it("lets you type lines for a receipt OCR couldn't read", async () => {
		const db = testDb();
		const { userId, receiptId } = await addReceipt(db);
		await saveReceiptLinesIn(db, userId, receiptId, [
			{ text: "Corner Store" },
			{ text: "Milk 3.49" },
		]);
		const r = await getReceiptIn(db, userId, receiptId);
		expect(r?.image).toBeNull();
		expect(r?.lines.map((l) => l.key)).toEqual(["u1", "u2"]);
		expect(r?.merchant).toBe("Corner Store");
		expect(
			(await searchReceiptsIn(db, userId, { q: "milk" })).map((x) => x.id),
		).toEqual([receiptId]);
	});
});
