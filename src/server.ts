// The Worker's entrypoint: TanStack Start serves requests, and the queue
// handler reads receipts with paddleocr-app one at a time.
import handler from "@tanstack/react-start/server-entry";
import { readReceipt } from "#/server/ocr.server";
import { type OcrMessage, ocrDeps } from "#/server/ocr-dispatch.server";

export default {
	fetch: (request) => handler.fetch(request),

	async queue(batch: MessageBatch<OcrMessage>) {
		for (const message of batch.messages) {
			const outcome = await readReceipt(
				ocrDeps(),
				message.body.receiptId,
				message.attempts,
			);
			if (outcome.kind === "retry") {
				message.retry({ delaySeconds: outcome.delaySeconds });
			} else {
				message.ack();
			}
		}
	},
} satisfies ExportedHandler<Env, OcrMessage>;
