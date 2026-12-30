import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Db } from "#/db";
import { schema } from "#/db";
import { receiptsFts } from "#/db/fts";
import { isStuck, STUCK_AFTER_MS } from "#/lib/receipt-constants";
import {
	MAX_RETRIES,
	type OcrDeps,
	readReceipt,
	readReceiptOrFail,
} from "#/server/ocr.server";
import {
	deleteReceiptIn,
	listReceiptsIn,
	resetReceiptForRetryIn,
} from "#/server/receipts.server";
import { addReceipt, testDb } from "./helpers";

const OCR_BODY = {
	image_id: "img-1",
	width: 800,
	height: 1200,
	lines: [
		{
			id: 0,
			text: "STARBUCKS #1234",
			score: 0.98,
			polygon: [
				[0, 0],
				[10, 0],
				[10, 5],
				[0, 5],
			],
		},
		{
			id: 1,
			text: "LATTE 5.25",
			score: 0.95,
			polygon: [
				[0, 6],
				[10, 6],
				[10, 11],
				[0, 11],
			],
		},
	],
};

function deps(db: Db, respond: (req: Request) => Response | Promise<Response>) {
	const calls: Request[] = [];
	const d: OcrDeps = {
		db,
		bucket: env.PHOTOS,
		ocrUrl: "https://ocr.example.com/",
		ocrKey: "test-key",
		fetch: async (input, init) => {
			const req = new Request(input, init);
			calls.push(req);
			return respond(req);
		},
	};
	return { deps: d, calls };
}

async function receiptRow(db: Db, id: string) {
	const [row] = await db
		.select()
		.from(schema.receipts)
		.where(eq(schema.receipts.id, id));
	return row;
}

describe("readReceipt", () => {
	it("saves the OCR lines, makes them searchable and marks the receipt done", async () => {
		const db = testDb();
		const { receiptId } = await addReceipt(db);
		const { deps: d, calls } = deps(db, () => Response.json(OCR_BODY));

		expect(await readReceipt(d, receiptId, 1)).toEqual({ kind: "done" });

		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe("https://ocr.example.com/api/ocr");
		expect(calls[0].headers.get("Authorization")).toBe("Bearer test-key");
		expect(calls[0].headers.get("X-Request-ID")).toBe(receiptId);
		const form = await calls[0].formData();
		expect((form.get("file") as File).size).toBe(128);

		const row = await receiptRow(db, receiptId);
		expect(row).toMatchObject({
			status: "done",
			ocrAttempts: 1,
			ocrError: null,
			// No date on this receipt, so search falls back to the upload date.
			receiptDate: null,
			receiptDateSource: "none",
			merchant: "STARBUCKS #1234",
		});
		const [result] = await db
			.select()
			.from(schema.ocrResults)
			.where(eq(schema.ocrResults.receiptId, receiptId));
		expect(result.fullText).toBe("STARBUCKS #1234\nLATTE 5.25");
		expect(result.lines).toHaveLength(2);

		const [listed] = await listReceiptsIn(db, row.userId);
		expect(listed.text).toBe("STARBUCKS #1234\nLATTE 5.25");

		// Trigram search matches part of a word.
		const hits = await db.all<{ receipt_id: string }>(
			sql`SELECT receipt_id FROM receipts_fts WHERE receipts_fts MATCH 'STARBUCK'`,
		);
		expect(hits.map((h) => h.receipt_id)).toContain(receiptId);
	});

	it("fails with a plain reason when OCR isn't set up", async () => {
		const db = testDb();
		const { receiptId } = await addReceipt(db);
		const { deps: d, calls } = deps(db, () => Response.json(OCR_BODY));

		const outcome = await readReceipt({ ...d, ocrUrl: "" }, receiptId, 1);
		expect(outcome).toEqual({
			kind: "failed",
			reason: "OCR is not set up yet.",
		});
		expect(calls).toHaveLength(0);
		expect(await receiptRow(db, receiptId)).toMatchObject({
			status: "failed",
			ocrError: "OCR is not set up yet.",
		});
	});

	it("waits as long as a 429 asks", async () => {
		const db = testDb();
		const { receiptId } = await addReceipt(db);
		const { deps: d } = deps(
			db,
			() =>
				new Response("slow down", {
					status: 429,
					headers: { "Retry-After": "17" },
				}),
		);
		expect(await readReceipt(d, receiptId, 1)).toEqual({
			kind: "retry",
			delaySeconds: 17,
		});
		expect((await receiptRow(db, receiptId)).status).toBe("reading");
	});

	it("backs off after a server error, then gives up after the last retry", async () => {
		const db = testDb();
		const { receiptId } = await addReceipt(db);
		const { deps: d } = deps(db, () => new Response("boom", { status: 502 }));

		expect(await readReceipt(d, receiptId, 1)).toEqual({
			kind: "retry",
			delaySeconds: 30,
		});
		expect(await readReceipt(d, receiptId, 2)).toEqual({
			kind: "retry",
			delaySeconds: 120,
		});
		const last = await readReceipt(d, receiptId, MAX_RETRIES + 1);
		expect(last.kind).toBe("failed");
		expect(await receiptRow(db, receiptId)).toMatchObject({
			status: "failed",
			ocrAttempts: 3,
		});
	});

	it("stops without retrying on a bad image or a rejected key", async () => {
		const db = testDb();
		const bad = await addReceipt(db);
		const { deps: badImage } = deps(
			db,
			() => new Response("Not a valid image", { status: 400 }),
		);
		expect(await readReceipt(badImage, bad.receiptId, 1)).toEqual({
			kind: "failed",
			reason: "Not a readable image.",
		});

		const key = await addReceipt(db);
		const { deps: badKey } = deps(
			db,
			() => new Response("no", { status: 401 }),
		);
		expect(await readReceipt(badKey, key.receiptId, 1)).toEqual({
			kind: "failed",
			reason: "OCR is not set up yet.",
		});
	});

	it("guesses the date and merchant but keeps what the user set", async () => {
		const db = testDb();
		const body = {
			...OCR_BODY,
			lines: [
				...OCR_BODY.lines,
				{ ...OCR_BODY.lines[1], id: 2, text: "12/27/26 08:41 AM" },
			],
		};
		const guessed = await addReceipt(db);
		const { deps: d } = deps(db, () => Response.json(body));
		await readReceipt(d, guessed.receiptId, 1);
		expect(await receiptRow(db, guessed.receiptId)).toMatchObject({
			receiptDate: "2026-12-27",
			receiptDateSource: "parsed",
			merchant: "STARBUCKS #1234",
		});

		const edited = await addReceipt(db);
		await db
			.update(schema.receipts)
			.set({
				receiptDate: "2026-12-01",
				receiptDateSource: "user",
				merchant: "Starbucks on Main",
				merchantSource: "user",
			})
			.where(eq(schema.receipts.id, edited.receiptId));
		await readReceipt(d, edited.receiptId, 1);
		expect(await receiptRow(db, edited.receiptId)).toMatchObject({
			receiptDate: "2026-12-01",
			receiptDateSource: "user",
			merchant: "Starbucks on Main",
		});
		const hits = await db.all<{ receipt_id: string }>(
			sql`SELECT receipt_id FROM receipts_fts WHERE receipts_fts MATCH 'Main'`,
		);
		expect(hits.map((h) => h.receipt_id)).toContain(edited.receiptId);
	});

	it("fails instead of saving an answer it doesn't understand", async () => {
		const db = testDb();
		const { receiptId } = await addReceipt(db);
		const { deps: d } = deps(db, () => Response.json({ detail: "huh" }));
		expect(await readReceipt(d, receiptId, 1)).toEqual({
			kind: "failed",
			reason: "OCR sent back something unexpected.",
		});
		const results = await db
			.select()
			.from(schema.ocrResults)
			.where(eq(schema.ocrResults.receiptId, receiptId));
		expect(results).toHaveLength(0);
	});

	it("Try again resets a failed receipt, only for its owner", async () => {
		const db = testDb();
		const { userId, receiptId } = await addReceipt(db);
		const { deps: d } = deps(db, () => new Response("x", { status: 400 }));
		await readReceipt(d, receiptId, 1);

		expect(await resetReceiptForRetryIn(db, "someone-else", receiptId)).toBe(
			false,
		);
		expect(await resetReceiptForRetryIn(db, userId, receiptId)).toBe(true);
		expect(await receiptRow(db, receiptId)).toMatchObject({
			status: "queued",
			ocrAttempts: 0,
			ocrError: null,
		});
		// A receipt that was just queued isn't stuck yet.
		expect(await resetReceiptForRetryIn(db, userId, receiptId)).toBe(false);
	});

	it("Try again also resets a receipt stuck on reading", async () => {
		const db = testDb();
		const { userId, receiptId } = await addReceipt(db);
		const longAgo = new Date(Date.now() - STUCK_AFTER_MS - 1000);
		await db
			.update(schema.receipts)
			.set({ status: "reading", updatedAt: longAgo })
			.where(eq(schema.receipts.id, receiptId));
		const [listed] = await listReceiptsIn(db, userId);
		expect(isStuck(listed)).toBe(true);

		expect(await resetReceiptForRetryIn(db, userId, receiptId)).toBe(true);
		const [after] = await listReceiptsIn(db, userId);
		expect(after.status).toBe("queued");
		expect(isStuck(after)).toBe(false);
	});

	it("marks the receipt failed if reading it crashes", async () => {
		const db = testDb();
		const { receiptId } = await addReceipt(db);
		const { deps: d } = deps(db, () => Response.json(OCR_BODY));
		const broken = {
			...d,
			bucket: {
				get: () => Promise.reject(new Error("R2 is down")),
			} as unknown as R2Bucket,
		};
		await expect(readReceipt(broken, receiptId, 1)).rejects.toThrow();
		expect(
			await readReceiptOrFail(broken, receiptId, Number.POSITIVE_INFINITY),
		).toEqual({ kind: "failed", reason: "Something went wrong reading this." });
		expect((await receiptRow(db, receiptId)).status).toBe("failed");
	});

	it("drops messages for receipts that no longer exist", async () => {
		const db = testDb();
		const { deps: d, calls } = deps(db, () => Response.json(OCR_BODY));
		expect(await readReceipt(d, "missing", 1)).toEqual({ kind: "gone" });
		expect(calls).toHaveLength(0);
	});

	it("saves nothing when the receipt is deleted while OCR reads it", async () => {
		const db = testDb();
		const { userId, receiptId } = await addReceipt(db);
		const { deps: d } = deps(db, async () => {
			await deleteReceiptIn(db, env.PHOTOS, userId, receiptId);
			return Response.json(OCR_BODY);
		});
		expect(await readReceipt(d, receiptId, 1)).toEqual({ kind: "gone" });
		expect(
			await db
				.select()
				.from(schema.ocrResults)
				.where(eq(schema.ocrResults.receiptId, receiptId)),
		).toEqual([]);
		expect(
			await db
				.select()
				.from(receiptsFts)
				.where(eq(receiptsFts.receiptId, receiptId)),
		).toEqual([]);
	});

	it("doesn't mark a deleted receipt failed", async () => {
		const db = testDb();
		const { userId, receiptId } = await addReceipt(db);
		const { deps: d } = deps(db, async () => {
			await deleteReceiptIn(db, env.PHOTOS, userId, receiptId);
			return new Response("bad", { status: 400 });
		});
		expect(await readReceipt(d, receiptId, 1)).toEqual({ kind: "gone" });
	});
});
