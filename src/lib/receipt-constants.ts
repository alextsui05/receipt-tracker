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

/** Largest photo the upload accepts. Cropped phone photos are 1 to 4 MB. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_THUMB_BYTES = 1024 * 1024;
