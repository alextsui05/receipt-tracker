ALTER TABLE `receipts` ADD `merchant_source` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
-- Every store name so far was guessed from OCR; nobody could set one yet.
UPDATE `receipts` SET `merchant_source` = 'parsed' WHERE `merchant` IS NOT NULL;
