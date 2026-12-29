export const RECEIPT_STATUSES = [
	"queued",
	"reading",
	"done",
	"failed",
] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

/** Where receipt_date came from: parsed from OCR text, set by you, or unknown. */
export const RECEIPT_DATE_SOURCES = ["parsed", "user", "none"] as const;
export type ReceiptDateSource = (typeof RECEIPT_DATE_SOURCES)[number];

/** Where merchant came from: guessed from OCR text, set by you, or unknown. */
export const RECEIPT_MERCHANT_SOURCES = ["parsed", "user", "none"] as const;
export type ReceiptMerchantSource = (typeof RECEIPT_MERCHANT_SOURCES)[number];

/** Longest store name you can type. */
export const MAX_MERCHANT_LENGTH = 100;

/** Largest photo the upload accepts. Cropped phone photos are 1 to 4 MB. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_THUMB_BYTES = 1024 * 1024;

/**
 * A receipt still queued or reading after this long counts as stuck, and
 * Try again is offered. A pending queue retry can wait up to 30 minutes
 * without touching updated_at, so pressing Try again then may read the
 * receipt twice; the newest result is the one shown.
 */
export const STUCK_AFTER_MS = 5 * 60 * 1000;

export function isStuck(
	r: { status: ReceiptStatus; updatedAt: number },
	now = Date.now(),
) {
	return (
		(r.status === "queued" || r.status === "reading") &&
		now - r.updatedAt > STUCK_AFTER_MS
	);
}
