import { eq, sql } from "drizzle-orm";
import type { Db } from "#/db";
import { schema } from "#/db";
import { receiptsFts } from "#/db/fts";
import type { OcrLine } from "#/db/schema";
import { newId } from "#/lib/ids";
import { guessesFromLines } from "#/server/receipts.server";

/** Waits between retries after a 5xx, timeout or network error. */
export const RETRY_DELAYS_SECONDS = [30, 120, 600, 1800];
/** Matches maxRetries on the queue trigger in cloudflare.config.ts. */
export const MAX_RETRIES = 5;
const OCR_TIMEOUT_MS = 120_000;

export type OcrDeps = {
	db: Db;
	bucket: R2Bucket;
	/** paddleocr-app's base URL; empty means OCR isn't set up. */
	ocrUrl: string;
	ocrKey: string;
	fetch?: typeof fetch;
};

export type OcrOutcome =
	| { kind: "done" }
	| { kind: "failed"; reason: string }
	| { kind: "retry"; delaySeconds: number }
	/** The receipt was deleted before OCR ran. */
	| { kind: "gone" };

// paddleocr-app's POST /api/ocr answer. It also sends image_id, which points
// at its own short-lived copy of the image and isn't kept. It reports ocr_ms
// only in its logs today, so ocr_ms is read if it's ever added to the body.
type OcrResponse = {
	width: number;
	height: number;
	lines: OcrLine[];
	ocr_ms?: number;
};

function isOcrResponse(body: unknown): body is OcrResponse {
	const b = body as OcrResponse | null;
	return (
		typeof b?.width === "number" &&
		typeof b.height === "number" &&
		Array.isArray(b.lines) &&
		b.lines.every((l) => typeof l?.text === "string")
	);
}

/**
 * Reads one receipt with paddleocr-app and saves the result. `attempt` counts
 * from 1. Returns what the queue should do with the message; the receipt's
 * status is already updated, except while a retry is pending.
 */
export async function readReceipt(
	deps: OcrDeps,
	receiptId: string,
	attempt: number,
): Promise<OcrOutcome> {
	const { db, bucket } = deps;
	const [receipt] = await db
		.select({ objectKey: schema.receipts.objectKey })
		.from(schema.receipts)
		.where(eq(schema.receipts.id, receiptId))
		.limit(1);
	if (!receipt) return { kind: "gone" };

	if (!deps.ocrUrl) {
		return fail(db, receiptId, "OCR is not set up yet.");
	}

	await db
		.update(schema.receipts)
		.set({
			status: "reading",
			ocrAttempts: sql`${schema.receipts.ocrAttempts} + 1`,
			ocrError: null,
			updatedAt: new Date(),
		})
		.where(eq(schema.receipts.id, receiptId));

	const object = await bucket.get(receipt.objectKey);
	if (!object) return fail(db, receiptId, "The photo is missing.");

	const form = new FormData();
	form.append(
		"file",
		new File(
			[await object.arrayBuffer()],
			receipt.objectKey.split("/").pop() ?? "receipt.jpg",
			{
				type: object.httpMetadata?.contentType ?? "image/jpeg",
			},
		),
	);

	let res: Response;
	try {
		res = await (deps.fetch ?? fetch)(
			`${deps.ocrUrl.replace(/\/$/, "")}/api/ocr`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${deps.ocrKey}`,
					"X-Request-ID": receiptId,
				},
				body: form,
				signal: AbortSignal.timeout(OCR_TIMEOUT_MS),
			},
		);
	} catch (err) {
		console.warn("OCR request failed", { receiptId, err: String(err) });
		return retryOrFail(db, receiptId, attempt, backoff(attempt));
	}

	if (res.ok) {
		const body: unknown = await res.json().catch(() => null);
		if (!isOcrResponse(body)) {
			console.error("OCR answered with an unexpected body", { receiptId });
			return fail(db, receiptId, "OCR sent back something unexpected.");
		}
		const saved = await saveResult(db, receiptId, body);
		return saved ? { kind: "done" } : { kind: "gone" };
	}
	if (res.status === 429) {
		const after = Number(res.headers.get("Retry-After"));
		return retryOrFail(
			db,
			receiptId,
			attempt,
			Number.isFinite(after) && after > 0 ? after : 60,
		);
	}
	if (res.status === 400) return fail(db, receiptId, "Not a readable image.");
	if (res.status === 413)
		return fail(db, receiptId, "The photo is too large to read.");
	if (res.status === 401 || res.status === 403) {
		console.error("OCR rejected the API key; check OCR_API_KEY", {
			receiptId,
			status: res.status,
		});
		return fail(db, receiptId, "OCR is not set up yet.");
	}
	console.warn("OCR answered with an error", { receiptId, status: res.status });
	return retryOrFail(db, receiptId, attempt, backoff(attempt));
}

/**
 * readReceipt for callers with no queue to retry a crash: an unexpected error
 * marks the receipt failed instead of leaving it on "reading".
 */
export async function readReceiptOrFail(
	deps: OcrDeps,
	receiptId: string,
	attempt: number,
): Promise<OcrOutcome> {
	try {
		return await readReceipt(deps, receiptId, attempt);
	} catch (err) {
		console.error("OCR crashed", { receiptId, err: String(err) });
		return fail(deps.db, receiptId, "Something went wrong reading this.");
	}
}

function backoff(attempt: number) {
	return RETRY_DELAYS_SECONDS[
		Math.min(attempt - 1, RETRY_DELAYS_SECONDS.length - 1)
	];
}

async function retryOrFail(
	db: Db,
	receiptId: string,
	attempt: number,
	delaySeconds: number,
): Promise<OcrOutcome> {
	// The queue sends the message to the dead-letter queue after MAX_RETRIES
	// retries, so the last attempt marks the receipt failed itself.
	if (attempt > MAX_RETRIES) {
		return fail(db, receiptId, "Couldn't reach the OCR service. Try again.");
	}
	return { kind: "retry", delaySeconds };
}

async function fail(
	db: Db,
	receiptId: string,
	reason: string,
): Promise<OcrOutcome> {
	const rows = await db
		.update(schema.receipts)
		.set({ status: "failed", ocrError: reason, updatedAt: new Date() })
		.where(eq(schema.receipts.id, receiptId))
		.returning({ id: schema.receipts.id });
	// Deleted while OCR was reading it: there's nothing left to mark.
	if (rows.length === 0) return { kind: "gone" };
	return { kind: "failed", reason };
}

async function receiptExists(db: Db, receiptId: string) {
	const [row] = await db
		.select({ id: schema.receipts.id })
		.from(schema.receipts)
		.where(eq(schema.receipts.id, receiptId))
		.limit(1);
	return row !== undefined;
}

/**
 * Saves an OCR result, guesses the purchase date and merchant where the user
 * hasn't set them, refreshes the search row and marks the receipt done.
 * Returns false, saving nothing, if the receipt was deleted while OCR read it.
 */
async function saveResult(
	db: Db,
	receiptId: string,
	body: OcrResponse,
): Promise<boolean> {
	const now = new Date();
	const fullText = body.lines.map((l) => l.text).join("\n");
	const [receipt] = await db
		.select({
			merchant: schema.receipts.merchant,
			merchantSource: schema.receipts.merchantSource,
			notes: schema.receipts.notes,
			receiptDateSource: schema.receipts.receiptDateSource,
			editedLines: schema.receipts.editedLines,
			editedText: schema.receipts.editedText,
			createdAt: schema.receipts.createdAt,
		})
		.from(schema.receipts)
		.where(eq(schema.receipts.id, receiptId));
	if (!receipt) return false;

	// Lines you corrected stay shown and searched; the new result is kept
	// underneath. Guesses come from whichever lines are shown.
	const shownLines = receipt.editedLines ?? body.lines;
	const guesses = guessesFromLines(
		shownLines.map((l) => l.text),
		receipt,
	);

	// The result row points at the receipt, so if it's deleted between the
	// read above and this batch, the batch fails as a whole and leaves no
	// search row behind.
	const statements = [
		db.insert(schema.ocrResults).values({
			id: newId(),
			receiptId,
			width: body.width,
			height: body.height,
			lines: body.lines,
			fullText,
			ocrMs: typeof body.ocr_ms === "number" ? Math.round(body.ocr_ms) : null,
			createdAt: now,
		}),
		db.delete(receiptsFts).where(eq(receiptsFts.receiptId, receiptId)),
		db.insert(receiptsFts).values({
			receiptId,
			fullText: receipt.editedText ?? fullText,
			merchant: guesses.merchant ?? "",
			notes: receipt.notes ?? "",
		}),
		db
			.update(schema.receipts)
			.set({
				status: "done",
				ocrError: null,
				...guesses,
				updatedAt: now,
			})
			.where(eq(schema.receipts.id, receiptId)),
	] as const;
	try {
		await db.batch(statements);
	} catch (err) {
		if (!(await receiptExists(db, receiptId))) return false;
		throw err;
	}
	return true;
}
