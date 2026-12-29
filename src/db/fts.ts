// The receipts_fts FTS5 table, described for Drizzle queries only. It's created
// by migrations/0001_receipts_fts.sql and kept out of src/db/schema.ts so
// drizzle-kit doesn't try to generate it as a normal table.
import { sqliteTable, text } from "drizzle-orm/sqlite-core";

export const receiptsFts = sqliteTable("receipts_fts", {
	receiptId: text("receipt_id").notNull(),
	fullText: text("full_text").notNull(),
	merchant: text("merchant").notNull(),
	notes: text("notes").notNull(),
});
