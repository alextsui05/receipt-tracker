import { and, desc, eq, inArray, lt, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "#/db";
import { schema } from "#/db";
import { receiptsFts } from "#/db/fts";
import type { OcrLine, Point } from "#/db/schema";
import { newId } from "#/lib/ids";
import {
	applyLineEdits,
	type LineEdit,
	lineKey,
	linesText,
	sameLines,
} from "#/lib/line-edits";
import {
	MAX_PHOTO_BYTES,
	MAX_THUMB_BYTES,
	type ReceiptDateSource,
	type ReceiptMerchantSource,
	type ReceiptStatus,
	STUCK_AFTER_MS,
} from "#/lib/receipt-constants";
import { guessMerchant, guessReceiptDate } from "#/lib/receipt-guess";
import {
	ftsQuery,
	likePattern,
	type MatchPart,
	matchingLine,
	parseTerms,
} from "#/lib/search";

const IMAGE_TYPES: Record<string, string> = {
	"image/jpeg": "jpg",
	"image/png": "png",
	"image/webp": "webp",
};

export class UploadError extends Error {}

export type NewReceiptInput = {
	userId: string;
	photo: File;
	thumb?: File | null;
	/** Key prefix inside the bucket: "" in production, "preview/" in Previews. */
	prefix: string;
};

/**
 * Stores the photo (and thumbnail) in R2 and inserts the receipt as queued.
 * The caller starts OCR afterwards.
 */
export async function createReceiptIn(
	db: Db,
	bucket: R2Bucket,
	{ userId, photo, thumb, prefix }: NewReceiptInput,
) {
	const ext = IMAGE_TYPES[photo.type];
	if (!ext) throw new UploadError("Photos must be JPEG, PNG or WebP.");
	if (photo.size === 0) throw new UploadError("The photo is empty.");
	if (photo.size > MAX_PHOTO_BYTES)
		throw new UploadError("The photo is larger than 10 MB.");
	if (thumb && (!IMAGE_TYPES[thumb.type] || thumb.size > MAX_THUMB_BYTES))
		throw new UploadError("The thumbnail must be an image under 1 MB.");

	const id = newId();
	const base = `${prefix}receipts/${userId}/${id}`;
	const objectKey = `${base}.${ext}`;
	const thumbKey = thumb ? `${base}.thumb.${IMAGE_TYPES[thumb.type]}` : null;

	await bucket.put(objectKey, photo.stream(), {
		httpMetadata: { contentType: photo.type },
	});
	if (thumb && thumbKey) {
		await bucket.put(thumbKey, thumb.stream(), {
			httpMetadata: { contentType: thumb.type },
		});
	}

	const now = new Date();
	await db.insert(schema.receipts).values({
		id,
		userId,
		objectKey,
		thumbKey,
		contentType: photo.type,
		sizeBytes: photo.size,
		status: "queued",
		createdAt: now,
		updatedAt: now,
	});
	return { id };
}

export type ReceiptListItem = {
	id: string;
	status: ReceiptStatus;
	ocrError: string | null;
	receiptDate: string | null;
	receiptDateSource: ReceiptDateSource;
	merchant: string | null;
	/** "user" when you set the store name yourself. */
	merchantSource: ReceiptMerchantSource;
	/** Your corrected text, else the newest OCR text; null before OCR. */
	text: string | null;
	hasThumb: boolean;
	createdAt: number;
	updatedAt: number;
};

// Your corrected text, else the newest OCR text. Raw names: Drizzle leaves
// columns unqualified inside sql``, which would make "id" mean
// ocr_results.id in the subquery.
const shownText = sql<string | null>`coalesce("receipts"."edited_text", (
	SELECT o.full_text FROM ocr_results o
	WHERE o.receipt_id = "receipts"."id"
	ORDER BY o.created_at DESC LIMIT 1
))`;

/**
 * The purchase date, or the upload day (UTC) when it's unknown. This must stay
 * the exact expression of the receipts_user_search_date index.
 */
const searchDate = sql<string>`coalesce("receipts"."receipt_date", date("receipts"."created_at" / 1000, 'unixepoch'))`;

const listColumns = {
	id: schema.receipts.id,
	status: schema.receipts.status,
	ocrError: schema.receipts.ocrError,
	receiptDate: schema.receipts.receiptDate,
	receiptDateSource: schema.receipts.receiptDateSource,
	merchant: schema.receipts.merchant,
	merchantSource: schema.receipts.merchantSource,
	text: shownText,
	thumbKey: schema.receipts.thumbKey,
	createdAt: schema.receipts.createdAt,
	updatedAt: schema.receipts.updatedAt,
};

type ListRow = Omit<ReceiptListItem, "hasThumb" | "createdAt" | "updatedAt"> & {
	thumbKey: string | null;
	createdAt: Date;
	updatedAt: Date;
};

function toListItem({
	thumbKey,
	createdAt,
	updatedAt,
	...r
}: ListRow): ReceiptListItem {
	return {
		...r,
		hasThumb: thumbKey !== null,
		createdAt: createdAt.getTime(),
		updatedAt: updatedAt.getTime(),
	};
}

/** The user's receipts, newest upload first. */
export async function listReceiptsIn(
	db: Db,
	userId: string,
	limit = 50,
): Promise<ReceiptListItem[]> {
	const rows = await db
		.select(listColumns)
		.from(schema.receipts)
		.where(eq(schema.receipts.userId, userId))
		.orderBy(desc(schema.receipts.createdAt))
		.limit(limit);
	return rows.map(toListItem);
}

export type SearchInput = {
	/** Words from the search box; every word must appear. */
	q?: string;
	/** First and last day to include, YYYY-MM-DD. Either may be left out. */
	from?: string;
	to?: string;
};

export type SearchResult = ReceiptListItem & {
	/** The OCR line that matched, split into plain and matched parts. */
	match: MatchPart[] | null;
};

export const SEARCH_LIMIT = 50;

/**
 * Receipts matching every keyword (in the OCR text, store or notes) within
 * the date range. With keywords, best matches come first; without, the newest
 * purchase date does. Receipts not read yet have no text, so only a date
 * search finds them.
 */
export async function searchReceiptsIn(
	db: Db,
	userId: string,
	{ q = "", from, to }: SearchInput,
	limit = SEARCH_LIMIT,
): Promise<SearchResult[]> {
	const terms = parseTerms(q);
	const where: SQL[] = [eq(schema.receipts.userId, userId)];
	if (from) where.push(sql`${searchDate} >= ${from}`);
	if (to) where.push(sql`${searchDate} <= ${to}`);

	if (terms.all.length === 0) {
		const rows = await db
			.select(listColumns)
			.from(schema.receipts)
			.where(and(...where))
			.orderBy(desc(searchDate), desc(schema.receipts.createdAt))
			.limit(limit);
		return rows.map((r) => ({ ...toListItem(r), match: null }));
	}

	if (terms.fts.length > 0) {
		where.push(sql`"receipts_fts" MATCH ${ftsQuery(terms.fts)}`);
	}
	// Words under 3 characters aren't in the trigram index, so they're
	// matched with LIKE over the same columns.
	for (const t of terms.short) {
		where.push(
			sql`("receipts_fts"."full_text" || ' ' || "receipts_fts"."merchant" || ' ' || "receipts_fts"."notes") LIKE ${likePattern(t)} ESCAPE '\\'`,
		);
	}
	const order =
		terms.fts.length > 0
			? [sql`bm25("receipts_fts")`, desc(schema.receipts.createdAt)]
			: [desc(searchDate), desc(schema.receipts.createdAt)];

	const rows = await db
		.select(listColumns)
		.from(receiptsFts)
		.innerJoin(schema.receipts, eq(schema.receipts.id, receiptsFts.receiptId))
		.where(and(...where))
		.orderBy(...order)
		.limit(limit);
	return rows.map((r) => ({
		...toListItem(r),
		match: matchingLine(r.text, terms.all),
	}));
}

/** A receipt's R2 keys, only if it belongs to the user. */
export async function findOwnedReceiptIn(
	db: Db,
	userId: string,
	receiptId: string,
) {
	const [row] = await db
		.select({
			objectKey: schema.receipts.objectKey,
			thumbKey: schema.receipts.thumbKey,
		})
		.from(schema.receipts)
		.where(
			and(
				eq(schema.receipts.id, receiptId),
				eq(schema.receipts.userId, userId),
			),
		)
		.limit(1);
	return row ?? null;
}

/**
 * Puts a failed or stuck receipt back in line for OCR, with its tries reset.
 * Stuck means still queued or reading after STUCK_AFTER_MS. Returns false if
 * the receipt isn't the user's or is neither. The caller starts OCR.
 */
export async function resetReceiptForRetryIn(
	db: Db,
	userId: string,
	receiptId: string,
	now = new Date(),
) {
	const stuckBefore = new Date(now.getTime() - STUCK_AFTER_MS);
	const rows = await db
		.update(schema.receipts)
		.set({
			status: "queued",
			ocrAttempts: 0,
			ocrError: null,
			updatedAt: now,
		})
		.where(
			and(
				eq(schema.receipts.id, receiptId),
				eq(schema.receipts.userId, userId),
				or(
					eq(schema.receipts.status, "failed"),
					and(
						inArray(schema.receipts.status, ["queued", "reading"]),
						lt(schema.receipts.updatedAt, stuckBefore),
					),
				),
			),
		)
		.returning({ id: schema.receipts.id });
	return rows.length > 0;
}

async function newestOcrIn(db: Db, receiptId: string) {
	const [row] = await db
		.select({
			width: schema.ocrResults.width,
			height: schema.ocrResults.height,
			lines: schema.ocrResults.lines,
			fullText: schema.ocrResults.fullText,
			createdAt: schema.ocrResults.createdAt,
		})
		.from(schema.ocrResults)
		.where(eq(schema.ocrResults.receiptId, receiptId))
		.orderBy(desc(schema.ocrResults.createdAt))
		.limit(1);
	return row ?? null;
}

export type ReceiptLine = {
	/** Sent back with an edit so the line keeps its box on the photo. */
	key: string;
	text: string;
	/** Corners on the photo, in ReceiptDetail.image pixels; empty if none. */
	polygon: Point[];
};

export type ReceiptDetail = Omit<ReceiptListItem, "text"> & {
	notes: string | null;
	/** Size of the photo OCR read, which its line boxes are measured in. */
	image: { width: number; height: number } | null;
	/** Your corrected lines if you've edited them, else the newest OCR lines. */
	lines: ReceiptLine[];
	edited: boolean;
	/** When OCR last read this receipt, or null if it never has. */
	readAt: number | null;
};

const toReceiptLine = (l: OcrLine): ReceiptLine => ({
	key: lineKey(l),
	text: l.text,
	polygon: Array.isArray(l.polygon) ? l.polygon : [],
});

/** One receipt with its lines, only if it belongs to the user. */
export async function getReceiptIn(
	db: Db,
	userId: string,
	receiptId: string,
): Promise<ReceiptDetail | null> {
	const [row] = await db
		.select({
			...listColumns,
			notes: schema.receipts.notes,
			editedLines: schema.receipts.editedLines,
		})
		.from(schema.receipts)
		.where(
			and(
				eq(schema.receipts.id, receiptId),
				eq(schema.receipts.userId, userId),
			),
		)
		.limit(1);
	if (!row) return null;
	const { notes, editedLines, ...item } = row;
	const ocr = await newestOcrIn(db, receiptId);
	const { text: _shown, ...listItem } = toListItem(item);
	return {
		...listItem,
		notes,
		image: ocr ? { width: ocr.width, height: ocr.height } : null,
		lines: (editedLines ?? ocr?.lines ?? []).map(toReceiptLine),
		edited: editedLines !== null,
		readAt: ocr ? ocr.createdAt.getTime() : null,
	};
}

/** The store guessed from the shown lines, unless you set it yourself. */
function merchantGuess(
	texts: string[],
	receipt: { merchant: string | null; merchantSource: ReceiptMerchantSource },
) {
	if (receipt.merchantSource === "user") {
		return { merchant: receipt.merchant, merchantSource: "user" as const };
	}
	const merchant = guessMerchant(texts);
	return {
		merchant,
		merchantSource: merchant ? ("parsed" as const) : ("none" as const),
	};
}

/**
 * The purchase date and store guessed again from the shown lines, except the
 * ones you set yourself, so an edit is never lost. The same rules as a new
 * OCR result.
 */
export function guessesFromLines(
	texts: string[],
	receipt: {
		merchant: string | null;
		merchantSource: ReceiptMerchantSource;
		receiptDateSource: ReceiptDateSource;
		createdAt: Date;
	},
) {
	const merchant = merchantGuess(texts, receipt);
	if (receipt.receiptDateSource === "user") return merchant;
	const receiptDate = guessReceiptDate(texts, receipt.createdAt);
	return {
		...merchant,
		receiptDate,
		receiptDateSource: receiptDate ? ("parsed" as const) : ("none" as const),
	};
}

/**
 * Rewrites a receipt's search row from its store, notes and shown text (your
 * corrected text, else the newest OCR text). Returns the statements so
 * callers can run them in their own batch.
 */
function searchRowStatements(
	db: Db,
	receiptId: string,
	row: { merchant: string | null; notes: string | null; text: string },
) {
	return [
		db.delete(receiptsFts).where(eq(receiptsFts.receiptId, receiptId)),
		db.insert(receiptsFts).values({
			receiptId,
			fullText: row.text,
			merchant: row.merchant ?? "",
			notes: row.notes ?? "",
		}),
	] as const;
}

/**
 * Saves your corrections to a receipt's lines. `edits` is the whole list as
 * the page shows it after editing (see applyLineEdits). Lines that come out
 * the same as the newest OCR result clear your edits instead. Returns false
 * if the receipt isn't the user's.
 */
export async function saveReceiptLinesIn(
	db: Db,
	userId: string,
	receiptId: string,
	edits: LineEdit[],
	now = new Date(),
) {
	const [receipt] = await db
		.select({
			merchant: schema.receipts.merchant,
			merchantSource: schema.receipts.merchantSource,
			notes: schema.receipts.notes,
			editedLines: schema.receipts.editedLines,
			receiptDateSource: schema.receipts.receiptDateSource,
			createdAt: schema.receipts.createdAt,
		})
		.from(schema.receipts)
		.where(
			and(
				eq(schema.receipts.id, receiptId),
				eq(schema.receipts.userId, userId),
			),
		)
		.limit(1);
	if (!receipt) return false;

	const ocr = await newestOcrIn(db, receiptId);
	const base = receipt.editedLines ?? ocr?.lines ?? [];
	const lines = applyLineEdits(base, edits);
	const backToOcr = ocr !== null && sameLines(lines, ocr.lines);
	const editedLines = backToOcr ? null : lines;
	const editedText = editedLines ? linesText(editedLines) : null;
	const guesses = guessesFromLines(
		lines.map((l) => l.text),
		receipt,
	);

	await db.batch([
		db
			.update(schema.receipts)
			.set({ editedLines, editedText, ...guesses, updatedAt: now })
			.where(eq(schema.receipts.id, receiptId)),
		...searchRowStatements(db, receiptId, {
			notes: receipt.notes,
			merchant: guesses.merchant,
			text: editedText ?? ocr?.fullText ?? "",
		}),
	]);
	return true;
}

/**
 * Sets the store name you typed, kept through OCR retries and line edits.
 * An empty name goes back to the one guessed from the shown lines. Returns
 * false if the receipt isn't the user's.
 */
export async function setReceiptMerchantIn(
	db: Db,
	userId: string,
	receiptId: string,
	name: string | null,
	now = new Date(),
) {
	const [receipt] = await db
		.select({
			notes: schema.receipts.notes,
			editedLines: schema.receipts.editedLines,
			editedText: schema.receipts.editedText,
		})
		.from(schema.receipts)
		.where(
			and(
				eq(schema.receipts.id, receiptId),
				eq(schema.receipts.userId, userId),
			),
		)
		.limit(1);
	if (!receipt) return false;

	const ocr = await newestOcrIn(db, receiptId);
	const typed = name?.trim().replace(/\s+/g, " ") || null;
	const shown = receipt.editedLines ?? ocr?.lines ?? [];
	const store = typed
		? { merchant: typed, merchantSource: "user" as const }
		: merchantGuess(
				shown.map((l) => l.text),
				{ merchant: null, merchantSource: "none" },
			);

	await db.batch([
		db
			.update(schema.receipts)
			.set({ ...store, updatedAt: now })
			.where(eq(schema.receipts.id, receiptId)),
		...searchRowStatements(db, receiptId, {
			notes: receipt.notes,
			merchant: store.merchant,
			text: receipt.editedText ?? ocr?.fullText ?? "",
		}),
	]);
	return true;
}

/**
 * Drops your corrections, so the newest OCR lines show and are searched
 * again. Returns false if the receipt isn't the user's.
 */
export async function discardLineEditsIn(
	db: Db,
	userId: string,
	receiptId: string,
	now = new Date(),
) {
	const [receipt] = await db
		.select({
			merchant: schema.receipts.merchant,
			merchantSource: schema.receipts.merchantSource,
			notes: schema.receipts.notes,
			receiptDateSource: schema.receipts.receiptDateSource,
			createdAt: schema.receipts.createdAt,
		})
		.from(schema.receipts)
		.where(
			and(
				eq(schema.receipts.id, receiptId),
				eq(schema.receipts.userId, userId),
			),
		)
		.limit(1);
	if (!receipt) return false;
	const ocr = await newestOcrIn(db, receiptId);
	const guesses = guessesFromLines(
		(ocr?.lines ?? []).map((l) => l.text),
		receipt,
	);
	await db.batch([
		db
			.update(schema.receipts)
			.set({
				editedLines: null,
				editedText: null,
				...guesses,
				updatedAt: now,
			})
			.where(eq(schema.receipts.id, receiptId)),
		...searchRowStatements(db, receiptId, {
			notes: receipt.notes,
			merchant: guesses.merchant,
			text: ocr?.fullText ?? "",
		}),
	]);
	return true;
}

/**
 * Deletes one of the user's receipts: its OCR results, search row and
 * receipt row in one batch, then its photo and thumbnail in R2. Returns false
 * if the receipt isn't the user's, and then touches nothing.
 *
 * An OCR job still waiting in the queue finds the receipt gone and stops.
 * One that's already reading can't save its result, because the receipt row
 * it would point to no longer exists (see readReceipt).
 */
export async function deleteReceiptIn(
	db: Db,
	bucket: R2Bucket,
	userId: string,
	receiptId: string,
) {
	const owned = await findOwnedReceiptIn(db, userId, receiptId);
	if (!owned) return false;

	const [, , deleted] = await db.batch([
		db.delete(receiptsFts).where(eq(receiptsFts.receiptId, receiptId)),
		db
			.delete(schema.ocrResults)
			.where(eq(schema.ocrResults.receiptId, receiptId)),
		db
			.delete(schema.receipts)
			.where(
				and(
					eq(schema.receipts.id, receiptId),
					eq(schema.receipts.userId, userId),
				),
			)
			.returning({ id: schema.receipts.id }),
	]);
	if (deleted.length === 0) return false;

	const keys = [owned.objectKey, owned.thumbKey].filter(
		(k): k is string => k !== null,
	);
	try {
		await bucket.delete(keys);
	} catch (err) {
		// The receipt is already gone from the app; a leftover file is only
		// storage, so don't fail the delete over it.
		console.error("Couldn't delete a receipt's photos", {
			receiptId,
			err: String(err),
		});
	}
	return true;
}
