import { env, waitUntil } from "cloudflare:workers";
import { getDb } from "#/db";
import { type OcrOutcome, readReceipt } from "#/server/ocr.server";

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
 * Starts OCR for a new receipt. Production sends it to the queue. Previews
 * have no queue consumer, so they read the receipt after the response is
 * sent, with one try.
 */
export async function startOcr(receiptId: string) {
	if (env.OCR_QUEUE) {
		await env.OCR_QUEUE.send({ receiptId } satisfies OcrMessage);
		return;
	}
	waitUntil(
		readReceipt(ocrDeps(), receiptId, Number.POSITIVE_INFINITY).then(
			(outcome: OcrOutcome) => {
				console.info("Preview OCR finished", { receiptId, kind: outcome.kind });
			},
		),
	);
}
