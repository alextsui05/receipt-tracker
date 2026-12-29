-- Date-range lists use the purchase date, or the upload day when it's unknown.
-- Queries must repeat this exact expression to use the index.
CREATE INDEX `receipts_user_search_date` ON `receipts` (`user_id`, coalesce(`receipt_date`, date(`created_at` / 1000, 'unixepoch')));
--> statement-breakpoint
-- Keyword search over the newest OCR text, merchant and notes. The trigram
-- tokenizer matches inside words, so OCR noise and CJK text still match.
-- The app rewrites a receipt's row whenever any of these change.
CREATE VIRTUAL TABLE `receipts_fts` USING fts5(
	`receipt_id` UNINDEXED,
	`full_text`,
	`merchant`,
	`notes`,
	tokenize = 'trigram'
);
