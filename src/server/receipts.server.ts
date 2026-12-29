import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import type { Db } from "#/db";
import { schema } from "#/db";
import { newId } from "#/lib/ids";
import {
	MAX_PHOTO_BYTES,
	MAX_THUMB_BYTES,
	type ReceiptDateSource,
	type ReceiptStatus,
	STUCK_AFTER_MS,
} from "#/lib/receipt-constants";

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
	/** The newest OCR result's text, or null before OCR has finished. */
	text: string | null;
	hasThumb: boolean;
	createdAt: number;
	updatedAt: number;
};

/** The user's receipts, newest upload first. */
export async function listReceiptsIn(
	db: Db,
	userId: string,
	limit = 50,
): Promise<ReceiptListItem[]> {
	const rows = await db
		.select({
			id: schema.receipts.id,
			status: schema.receipts.status,
			ocrError: schema.receipts.ocrError,
			receiptDate: schema.receipts.receiptDate,
			receiptDateSource: schema.receipts.receiptDateSource,
			merchant: schema.receipts.merchant,
			// Raw names: Drizzle leaves columns unqualified inside sql``, which
			// would make "id" mean ocr_results.id in the subquery.
			text: sql<string | null>`(
				SELECT o.full_text FROM ocr_results o
				WHERE o.receipt_id = "receipts"."id"
				ORDER BY o.created_at DESC LIMIT 1
			)`,
			thumbKey: schema.receipts.thumbKey,
			createdAt: schema.receipts.createdAt,
			updatedAt: schema.receipts.updatedAt,
		})
		.from(schema.receipts)
		.where(eq(schema.receipts.userId, userId))
		.orderBy(desc(schema.receipts.createdAt))
		.limit(limit);
	return rows.map(({ thumbKey, createdAt, updatedAt, ...r }) => ({
		...r,
		hasThumb: thumbKey !== null,
		createdAt: createdAt.getTime(),
		updatedAt: updatedAt.getTime(),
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
