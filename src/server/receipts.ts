import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getDb } from "#/db";
import { MAX_LINE_LENGTH, MAX_LINES } from "#/lib/line-edits";
import { MAX_MERCHANT_LENGTH } from "#/lib/receipt-constants";
import { startOcr } from "#/server/ocr-dispatch.server";
import { photoBucket } from "#/server/photos.server";
import {
	deleteReceiptIn,
	discardLineEditsIn,
	getReceiptIn,
	listReceiptsIn,
	resetReceiptForRetryIn,
	saveReceiptLinesIn,
	searchReceiptsIn,
	setReceiptMerchantIn,
} from "#/server/receipts.server";
import { requireUserId } from "#/server/session.server";

/** The signed-in user's newest receipts. */
export const listReceipts = createServerFn({ method: "GET" }).handler(
	async () => listReceiptsIn(getDb(), await requireUserId()),
);

/** Try again on a failed or stuck receipt: reads it with OCR once more. */
export const retryReceipt = createServerFn({ method: "POST" })
	.validator(z.object({ receiptId: z.string().min(1) }))
	.handler(async ({ data }) => {
		const userId = await requireUserId();
		if (!(await resetReceiptForRetryIn(getDb(), userId, data.receiptId))) {
			throw new Error("That receipt can't be read again right now.");
		}
		await startOcr(data.receiptId);
		return { ok: true };
	});

const day = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.optional();

/** Search by keywords and a date range; see searchReceiptsIn. */
export const searchReceipts = createServerFn({ method: "GET" })
	.validator(
		z.object({
			q: z.string().max(200).optional(),
			from: day,
			to: day,
		}),
	)
	.handler(async ({ data }) =>
		searchReceiptsIn(getDb(), await requireUserId(), data),
	);

const receiptId = z.object({ receiptId: z.string().min(1).max(64) });

/** One of the signed-in user's receipts with its lines, for its own page. */
export const getReceipt = createServerFn({ method: "GET" })
	.validator(receiptId)
	.handler(async ({ data }) => {
		const receipt = await getReceiptIn(
			getDb(),
			await requireUserId(),
			data.receiptId,
		);
		if (!receipt) throw notFound();
		return receipt;
	});

/** Saves your corrected lines; see saveReceiptLinesIn. */
export const saveReceiptLines = createServerFn({ method: "POST" })
	.validator(
		receiptId.extend({
			lines: z
				.array(
					z.object({
						key: z.string().max(64).optional(),
						text: z.string().max(MAX_LINE_LENGTH),
					}),
				)
				.max(MAX_LINES),
		}),
	)
	.handler(async ({ data }) => {
		const ok = await saveReceiptLinesIn(
			getDb(),
			await requireUserId(),
			data.receiptId,
			data.lines,
		);
		if (!ok) throw notFound();
		return { ok: true };
	});

/** Sets the store name; an empty one goes back to the guess. */
export const saveReceiptMerchant = createServerFn({ method: "POST" })
	.validator(
		receiptId.extend({
			merchant: z.string().max(MAX_MERCHANT_LENGTH).nullable(),
		}),
	)
	.handler(async ({ data }) => {
		const ok = await setReceiptMerchantIn(
			getDb(),
			await requireUserId(),
			data.receiptId,
			data.merchant,
		);
		if (!ok) throw notFound();
		return { ok: true };
	});

/** Goes back to the lines OCR read, dropping your corrections. */
export const discardLineEdits = createServerFn({ method: "POST" })
	.validator(receiptId)
	.handler(async ({ data }) => {
		const ok = await discardLineEditsIn(
			getDb(),
			await requireUserId(),
			data.receiptId,
		);
		if (!ok) throw notFound();
		return { ok: true };
	});

/** Deletes one of your receipts with its photos and text, for good. */
export const deleteReceipt = createServerFn({ method: "POST" })
	.validator(receiptId)
	.handler(async ({ data }) => {
		const ok = await deleteReceiptIn(
			getDb(),
			photoBucket(),
			await requireUserId(),
			data.receiptId,
		);
		if (!ok) throw notFound();
		return { ok: true };
	});
