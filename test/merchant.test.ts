import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Db } from "#/db";
import type { OcrLine } from "#/db/schema";
import { type OcrDeps, readReceipt } from "#/server/ocr.server";
import {
	getReceiptIn,
	listReceiptsIn,
	saveReceiptLinesIn,
	searchReceiptsIn,
	setReceiptMerchantIn,
} from "#/server/receipts.server";
import { addReceipt, addUser, testDb } from "./helpers";

const LINES: OcrLine[] = [
	{ id: 0, text: "TRADER JOES", score: 0.9, polygon: [] },
	{ id: 1, text: "12/03/2026", score: 0.9, polygon: [] },
	{ id: 2, text: "BANANAS 0.29", score: 0.9, polygon: [] },
];

function ocrDeps(db: Db, lines: OcrLine[]): OcrDeps {
	return {
		db,
		bucket: env.PHOTOS,
		ocrUrl: "https://ocr.example.com",
		ocrKey: "k",
		fetch: async () => Response.json({ width: 100, height: 200, lines }),
	};
}

async function readWith(lines = LINES) {
	const db = testDb();
	const { userId, receiptId } = await addReceipt(db);
	await readReceipt(ocrDeps(db, lines), receiptId, 1);
	return { db, userId, receiptId };
}

const ids = (rs: { id: string }[]) => rs.map((r) => r.id);

describe("editing a receipt's store name", () => {
	it("starts with the guess from OCR", async () => {
		const { db, userId, receiptId } = await readWith();
		expect(await getReceiptIn(db, userId, receiptId)).toMatchObject({
			merchant: "TRADER JOES",
			merchantSource: "parsed",
		});
	});

	it("saves the name you type, shows it in the list and searches it", async () => {
		const { db, userId, receiptId } = await readWith();
		expect(
			await setReceiptMerchantIn(
				db,
				userId,
				receiptId,
				"  Trader   Joe's  Pasadena ",
			),
		).toBe(true);
		expect(await getReceiptIn(db, userId, receiptId)).toMatchObject({
			merchant: "Trader Joe's Pasadena",
			merchantSource: "user",
		});
		const [listed] = await listReceiptsIn(db, userId);
		expect(listed.merchant).toBe("Trader Joe's Pasadena");
		expect(ids(await searchReceiptsIn(db, userId, { q: "pasadena" }))).toEqual([
			receiptId,
		]);
		// The OCR text is still searched too.
		expect(ids(await searchReceiptsIn(db, userId, { q: "bananas" }))).toEqual([
			receiptId,
		]);
	});

	it("keeps your name through line edits and OCR reading again", async () => {
		const { db, userId, receiptId } = await readWith();
		await setReceiptMerchantIn(db, userId, receiptId, "Corner Market");

		await saveReceiptLinesIn(db, userId, receiptId, [
			{ key: "0", text: "SOMETHING ELSE" },
			{ key: "2", text: "BANANAS 0.29" },
		]);
		expect((await getReceiptIn(db, userId, receiptId))?.merchant).toBe(
			"Corner Market",
		);

		await readReceipt(
			ocrDeps(db, [{ ...LINES[0], text: "OTHER STORE" }]),
			receiptId,
			1,
		);
		expect(await getReceiptIn(db, userId, receiptId)).toMatchObject({
			merchant: "Corner Market",
			merchantSource: "user",
		});
		expect(ids(await searchReceiptsIn(db, userId, { q: "corner" }))).toEqual([
			receiptId,
		]);
	});

	it("goes back to the guess from the shown lines when cleared", async () => {
		const { db, userId, receiptId } = await readWith();
		await saveReceiptLinesIn(db, userId, receiptId, [
			{ key: "0", text: "TRADER JOE'S" },
			{ key: "2", text: "BANANAS 0.29" },
		]);
		await setReceiptMerchantIn(db, userId, receiptId, "Corner Market");
		expect(await setReceiptMerchantIn(db, userId, receiptId, "   ")).toBe(true);
		expect(await getReceiptIn(db, userId, receiptId)).toMatchObject({
			merchant: "TRADER JOE'S",
			merchantSource: "parsed",
		});
		expect(await searchReceiptsIn(db, userId, { q: "corner" })).toEqual([]);

		await setReceiptMerchantIn(db, userId, receiptId, "Corner Market");
		await setReceiptMerchantIn(db, userId, receiptId, null);
		expect((await getReceiptIn(db, userId, receiptId))?.merchant).toBe(
			"TRADER JOE'S",
		);
	});

	it("updates a guessed name when you fix the line it came from", async () => {
		const { db, userId, receiptId } = await readWith();
		await saveReceiptLinesIn(db, userId, receiptId, [
			{ key: "0", text: "TRADER JOE'S" },
			{ key: "1", text: "12/03/2026" },
			{ key: "2", text: "BANANAS 0.29" },
		]);
		expect(await getReceiptIn(db, userId, receiptId)).toMatchObject({
			merchant: "TRADER JOE'S",
			merchantSource: "parsed",
		});
	});

	it("lets you name a receipt before OCR has read it", async () => {
		const db = testDb();
		const { userId, receiptId } = await addReceipt(db);
		await setReceiptMerchantIn(db, userId, receiptId, "Farmers market");
		expect(await getReceiptIn(db, userId, receiptId)).toMatchObject({
			status: "queued",
			merchant: "Farmers market",
			merchantSource: "user",
		});
		expect(ids(await searchReceiptsIn(db, userId, { q: "farmers" }))).toEqual([
			receiptId,
		]);
		// Clearing it with no text to guess from leaves no name.
		await setReceiptMerchantIn(db, userId, receiptId, "");
		expect(await getReceiptIn(db, userId, receiptId)).toMatchObject({
			merchant: null,
			merchantSource: "none",
		});
	});

	it("only changes the owner's receipt", async () => {
		const { db, userId, receiptId } = await readWith();
		const other = await addUser(db);
		expect(await setReceiptMerchantIn(db, other, receiptId, "Mine now")).toBe(
			false,
		);
		expect((await getReceiptIn(db, userId, receiptId))?.merchant).toBe(
			"TRADER JOES",
		);
	});
});
