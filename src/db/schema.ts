// App tables from the receipt tracker spec. Every receipt belongs to one user,
// and every query is scoped by that user's id.
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
	RECEIPT_DATE_SOURCES,
	RECEIPT_MERCHANT_SOURCES,
	RECEIPT_STATUSES,
} from "../lib/receipt-constants";
import { user } from "./auth-schema";

export {
	RECEIPT_DATE_SOURCES,
	RECEIPT_MERCHANT_SOURCES,
	RECEIPT_STATUSES,
	type ReceiptDateSource,
	type ReceiptMerchantSource,
	type ReceiptStatus,
} from "../lib/receipt-constants";
export * from "./auth-schema";

const ts = (name: string) => integer(name, { mode: "timestamp_ms" });

export const receipts = sqliteTable(
	"receipts",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		// R2 keys of the cropped photo and its thumbnail.
		objectKey: text("object_key").notNull(),
		thumbKey: text("thumb_key"),
		contentType: text("content_type").notNull(),
		sizeBytes: integer("size_bytes").notNull(),
		status: text("status", { enum: RECEIPT_STATUSES })
			.notNull()
			.default("queued"),
		ocrAttempts: integer("ocr_attempts").notNull().default(0),
		// Plain-words reason when status is failed.
		ocrError: text("ocr_error"),
		// Purchase date as a calendar day, YYYY-MM-DD.
		receiptDate: text("receipt_date"),
		receiptDateSource: text("receipt_date_source", {
			enum: RECEIPT_DATE_SOURCES,
		})
			.notNull()
			.default("none"),
		// Store name. A name you set ("user") is kept through OCR retries and
		// line edits; a guessed one is guessed again from the shown lines.
		merchant: text("merchant"),
		merchantSource: text("merchant_source", {
			enum: RECEIPT_MERCHANT_SOURCES,
		})
			.notNull()
			.default("none"),
		notes: text("notes"),
		// Your corrected OCR lines. While set, they're shown and searched in
		// place of the newest OCR result, and reading again keeps them.
		editedLines: text("edited_lines", { mode: "json" }).$type<OcrLine[]>(),
		// editedLines' texts joined with newlines.
		editedText: text("edited_text"),
		createdAt: ts("created_at").notNull(),
		updatedAt: ts("updated_at").notNull(),
	},
	(t) => [
		// receipts_user_search_date, an expression index for date-range lists,
		// lives in migrations/0001_receipts_fts.sql: drizzle-kit can't write it.
		index("receipts_user_created").on(t.userId, t.createdAt),
	],
);

/** One OCR run. Running OCR again adds a row; the newest is shown. */
export const ocrResults = sqliteTable(
	"ocr_results",
	{
		id: text("id").primaryKey(),
		receiptId: text("receipt_id")
			.notNull()
			.references(() => receipts.id, { onDelete: "cascade" }),
		// Size of the image OCR saw; polygons are in these pixels.
		width: integer("width").notNull(),
		height: integer("height").notNull(),
		// [{ id, text, score, polygon, words? }] exactly as paddleocr-app returns.
		lines: text("lines", { mode: "json" }).$type<OcrLine[]>().notNull(),
		// Line texts joined with newlines, after any corrections.
		fullText: text("full_text").notNull(),
		ocrMs: integer("ocr_ms"),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [index("ocr_results_receipt").on(t.receiptId, t.createdAt)],
);

export type Point = [number, number];
export type OcrWord = { text: string; polygon: Point[] };
export type OcrLine = {
	id: number | string;
	text: string;
	score: number;
	polygon: Point[];
	words?: OcrWord[];
};
