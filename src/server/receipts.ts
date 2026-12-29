import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getDb } from "#/db";
import { startOcr } from "#/server/ocr-dispatch.server";
import {
	listReceiptsIn,
	resetReceiptForRetryIn,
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
