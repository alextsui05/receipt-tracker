import { env } from "cloudflare:workers";
import { getDb } from "#/db";
import { readReceiptOrFail } from "#/server/ocr.server";

export type OcrMessage = { receiptId: string };

export function ocrDeps() {
	return {
		db: getDb(),
		bucket: env.PHOTOS,
		ocrUrl: env.OCR_API_URL,
		ocrKey: env.OCR_API_KEY ?? "",
	};
}

/**
 * Starts OCR for a receipt. Production sends it to the queue. Previews have no
 * queue consumer, so they read the receipt before answering, with one try.
 * Work handed to waitUntil is cut off 30 seconds after the response, which a
 * cold start plus a full-size phone photo can pass, leaving the receipt stuck
 * on "reading"; a request has no such limit while the browser waits.
 */
export async function startOcr(receiptId: string) {
	if (env.OCR_QUEUE) {
		await env.OCR_QUEUE.send({ receiptId } satisfies OcrMessage);
		return;
	}
	const outcome = await readReceiptOrFail(
		ocrDeps(),
		receiptId,
		Number.POSITIVE_INFINITY,
	);
	console.info("Preview OCR finished", { receiptId, kind: outcome.kind });
}
