import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Db } from "#/db";
import { schema } from "#/db";
import { receiptsFts } from "#/db/fts";
import { newId } from "#/lib/ids";
import {
	ftsQuery,
	likePattern,
	matchingLine,
	parseTerms,
	presetRange,
} from "#/lib/search";
import { searchReceiptsIn } from "#/server/receipts.server";
import { addUser, testDb } from "./helpers";

/** A receipt that OCR has read, as saveResult would leave it. */
async function readReceipt(
	db: Db,
	userId: string,
	{
		text,
		merchant = null,
		date = null,
		uploaded = new Date("2026-12-01T20:00:00Z"),
	}: {
		text: string;
		merchant?: string | null;
		date?: string | null;
		uploaded?: Date;
	},
) {
	const id = newId();
	await db.insert(schema.receipts).values({
		id,
		userId,
		objectKey: `receipts/${userId}/${id}.jpg`,
		contentType: "image/jpeg",
		sizeBytes: 1,
		status: "done",
		receiptDate: date,
		receiptDateSource: date ? "parsed" : "none",
		merchant,
		createdAt: uploaded,
		updatedAt: uploaded,
	});
	await db.insert(schema.ocrResults).values({
		id: newId(),
		receiptId: id,
		width: 10,
		height: 10,
		lines: [],
		fullText: text,
		createdAt: uploaded,
	});
	await db.insert(receiptsFts).values({
		receiptId: id,
		fullText: text,
		merchant: merchant ?? "",
		notes: "",
	});
	return id;
}

describe("parseTerms", () => {
	it("splits on spaces, drops quotes and repeats, and sorts out short words", () => {
		expect(parseTerms(' latte "oat"  LATTE 2 牛乳 コーヒー ')).toEqual({
			all: ["latte", "oat", "2", "牛乳", "コーヒー"],
			fts: ["latte", "oat", "コーヒー"],
			short: ["2", "牛乳"],
		});
		expect(parseTerms("   ").all).toEqual([]);
	});

	it("quotes FTS terms and escapes LIKE wildcards", () => {
		expect(ftsQuery(["#1234", "AND"])).toBe('"#1234" "AND"');
		expect(likePattern("5%_\\")).toBe("%5\\%\\_\\\\%");
	});
});

describe("matchingLine", () => {
	const text = "STARBUCKS #1234\nOAT LATTE 5.25\nTOTAL 5.25";

	it("picks the line with the most matching words and marks them", () => {
		expect(matchingLine(text, ["latte", "oat"])).toEqual([
			{ text: "OAT", hit: true },
			{ text: " ", hit: false },
			{ text: "LATTE", hit: true },
			{ text: " 5.25", hit: false },
		]);
	});

	it("is null when no line matches", () => {
		expect(matchingLine(text, ["tea"])).toBeNull();
		expect(matchingLine(null, ["tea"])).toBeNull();
	});

	it("cuts a long line to the text around the match", () => {
		const long = `${"x".repeat(200)}LATTE${"y".repeat(200)}`;
		const parts = matchingLine(long, ["latte"]) ?? [];
		expect(parts[0]).toEqual({ text: "…", hit: false });
		expect(parts.at(-1)).toEqual({ text: "…", hit: false });
		expect(parts.find((p) => p.hit)?.text).toBe("LATTE");
		expect(parts.map((p) => p.text).join("").length).toBeLessThanOrEqual(122);
	});
});

describe("presetRange", () => {
	const today = new Date(2026, 4, 31); // May 31, 2026, local time

	it("ends every preset today", () => {
		expect(presetRange("month", today)).toEqual({
			from: "2026-05-01",
			to: "2026-05-31",
		});
		expect(presetRange("year", today)).toEqual({
			from: "2026-01-01",
			to: "2026-05-31",
		});
		expect(presetRange("any", today)).toEqual({});
	});

	it("goes back three months, clamped to a shorter month", () => {
		// February 2026 has 28 days.
		expect(presetRange("3months", today).from).toBe("2026-02-28");
		expect(presetRange("3months", new Date(2026, 11, 29)).from).toBe(
			"2026-09-29",
		);
	});
});

describe("searchReceiptsIn", () => {
	it("finds part of a word in the OCR text or store, for this user only", async () => {
		const db = testDb();
		const alex = await addUser(db, "Alex");
		const other = await addUser(db, "Other");
		const coffee = await readReceipt(db, alex, {
			text: "STARBUCKS #1234\nOAT LATTE 5.25",
			merchant: "STARBUCKS #1234",
		});
		await readReceipt(db, alex, { text: "SAFEWAY\nBANANAS 1.99" });
		await readReceipt(db, other, { text: "STARBUCKS\nLATTE 4.00" });

		const hits = await searchReceiptsIn(db, alex, { q: "starbuck" });
		expect(hits.map((r) => r.id)).toEqual([coffee]);
		expect(hits[0].match?.find((p) => p.hit)?.text).toBe("STARBUCK");
		expect(hits[0].text).toContain("OAT LATTE");
	});

	it("needs every word, and treats OCR symbols as plain text", async () => {
		const db = testDb();
		const alex = await addUser(db);
		const both = await readReceipt(db, alex, { text: "OAT LATTE\n#1234 AND" });
		await readReceipt(db, alex, { text: "LATTE" });

		expect(
			(await searchReceiptsIn(db, alex, { q: "latte oat" })).map((r) => r.id),
		).toEqual([both]);
		expect(
			(await searchReceiptsIn(db, alex, { q: "#1234 AND" })).map((r) => r.id),
		).toEqual([both]);
	});

	it("matches words under 3 characters with LIKE", async () => {
		const db = testDb();
		const alex = await addUser(db);
		const milk = await readReceipt(db, alex, { text: "牛乳 198\nパン 120" });
		await readReceipt(db, alex, { text: "コーヒー 300" });

		const hits = await searchReceiptsIn(db, alex, { q: "牛乳" });
		expect(hits.map((r) => r.id)).toEqual([milk]);
		expect(hits[0].match).toEqual([
			{ text: "牛乳", hit: true },
			{ text: " 198", hit: false },
		]);
		// Short and long words together.
		expect(
			(await searchReceiptsIn(db, alex, { q: "パン 198" })).map((r) => r.id),
		).toEqual([milk]);
		// A LIKE wildcard is matched literally.
		expect(await searchReceiptsIn(db, alex, { q: "%" })).toEqual([]);
	});

	it("filters by purchase date, or the upload day when there's none", async () => {
		const db = testDb();
		const alex = await addUser(db);
		const dated = await readReceipt(db, alex, {
			text: "LATTE",
			date: "2026-11-15",
			uploaded: new Date("2026-12-20T18:00:00Z"),
		});
		const undated = await readReceipt(db, alex, {
			text: "LATTE",
			uploaded: new Date("2026-12-10T18:00:00Z"),
		});

		const november = await searchReceiptsIn(db, alex, {
			from: "2026-11-01",
			to: "2026-11-30",
		});
		expect(november.map((r) => r.id)).toEqual([dated]);

		const december = await searchReceiptsIn(db, alex, {
			q: "latte",
			from: "2026-12-01",
		});
		expect(december.map((r) => r.id)).toEqual([undated]);

		// No words: newest purchase date first.
		const all = await searchReceiptsIn(db, alex, { to: "2026-12-31" });
		expect(all.map((r) => r.id)).toEqual([undated, dated]);
		expect(all[0].match).toBeNull();
	});

	it("finds receipts not read yet by date only", async () => {
		const db = testDb();
		const alex = await addUser(db);
		const id = await readReceipt(db, alex, { text: "LATTE" });
		await db.delete(receiptsFts).where(eq(receiptsFts.receiptId, id));
		await db
			.update(schema.receipts)
			.set({ status: "queued" })
			.where(eq(schema.receipts.id, id));

		expect(await searchReceiptsIn(db, alex, { q: "latte" })).toEqual([]);
		expect(
			(await searchReceiptsIn(db, alex, { from: "2026-12-01" })).map(
				(r) => r.id,
			),
		).toEqual([id]);
	});
});
