/**
 * Wakes paddleocr-app on Modal before a receipt is uploaded. Modal stops the
 * GPU container after a minute idle, and a cold start takes about 12 seconds,
 * so starting it while the photo is being taken makes the first result come
 * back sooner. The cost is up to a minute of idle GPU time if no photo comes.
 *
 * GET /healthz is public (no API key) and answers once the model is loaded.
 * Nothing waits on the answer: any failure is logged and dropped, and the
 * upload path works the same whether or not the warm-up got through.
 */
export const WARM_UP_TIMEOUT_MS = 25_000;

export type WarmUpDeps = {
	ocrUrl: string;
	fetch?: typeof fetch;
};

export async function warmUpOcrIn(deps: WarmUpDeps): Promise<void> {
	if (!deps.ocrUrl) return;
	try {
		const res = await (deps.fetch ?? fetch)(
			`${deps.ocrUrl.replace(/\/$/, "")}/healthz`,
			{ signal: AbortSignal.timeout(WARM_UP_TIMEOUT_MS) },
		);
		await res.body?.cancel();
	} catch (err) {
		console.info("OCR warm-up didn't finish", { err: String(err) });
	}
}
