import { bindings, defineConfig, triggers } from "cf/config";

// Production address. Previews get their own address,
// `<preview-name>-receipt-tracker.alextsui05.workers.dev`, and work out their
// origin from the request instead.
const PRODUCTION_ORIGIN = "https://receipt-tracker.alextsui05.workers.dev";
// TODO(setup): an address on a domain onboarded in Cloudflare Email Service.
const EMAIL_FROM = "Receipt tracker <no-reply@atsui.click>";
// paddleocr-app on Modal. Empty would mean OCR isn't set up yet, and
// receipts show "OCR is not set up yet" instead of being read.
const OCR_API_URL = "https://alextsui05--paddleocr-app-web.us-east.modal.run";

// D1 databases. Production and Previews use separate databases so a pull
// request's migrations and test data never touch real receipts.
const D1_PRODUCTION = {
	name: "receipt-tracker",
	id: "cbff7bc8-9bce-494f-9fa0-54db3820cec3",
};
const D1_PREVIEW = {
	name: "receipt-tracker-preview",
	id: "8fb15573-d1af-429c-8f08-093a8bbe95ce",
};

// The OCR queue. Queue consumers can't run for Previews, so Previews read
// receipts in the background of the upload request instead (see
// src/server/ocr-dispatch.server.ts).
export const OCR_QUEUE = "receipt-ocr";
export const OCR_DEAD_LETTER_QUEUE = "receipt-ocr-dlq";

export default defineConfig((ctx) => ({
	worker: {
		name: "receipt-tracker",
		compatibilityDate: "2026-12-28",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "./src/server.ts",
		workersDev: true,
		previewUrls: true,
		// Previews can't have triggers, and queue consumers can't target them.
		triggers: ctx.isPreview
			? undefined
			: [
					triggers.queue({
						name: OCR_QUEUE,
						deadLetterQueue: OCR_DEAD_LETTER_QUEUE,
						// paddleocr-app runs one GPU container and reads one image at a
						// time, so the consumer takes one receipt at a time too.
						maxBatchSize: 1,
						maxConcurrency: 1,
						maxRetries: 5,
					}),
				],
		env: {
			DB: bindings.d1(ctx.isPreview ? D1_PREVIEW : D1_PRODUCTION),
			// The existing private bucket. Previews write under `preview/`.
			PHOTOS: bindings.r2({ name: "receipt-tracker" }),
			OCR_QUEUE: ctx.isPreview
				? false
				: bindings.queue<{ receiptId: string }>({ name: OCR_QUEUE }),
			EMAIL: bindings.sendEmail(),
			// Empty in Previews and local dev: Better Auth uses the request's origin.
			BETTER_AUTH_URL: bindings.text(
				ctx.isPreview || ctx.mode === "development" ? "" : PRODUCTION_ORIGIN,
			),
			EMAIL_FROM: bindings.text(EMAIL_FROM),
			OCR_API_URL: bindings.text(OCR_API_URL),
			R2_PREFIX: bindings.text(ctx.isPreview ? "preview/" : ""),
			BETTER_AUTH_SECRET: bindings.secret(),
			// Optional: Google sign-in turns on once both are set.
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
			// Optional until OCR_API_URL is set.
			OCR_API_KEY: bindings.secret(),
		},
	},
}));
