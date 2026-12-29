// Browser side of the OCR warm-up (see src/server/ocr-warmup.server.ts).

/**
 * Least time between warm-ups. paddleocr-app's container stops after a minute
 * idle, so a ping less than this long ago is still keeping it awake.
 */
export const WARM_UP_EVERY_MS = 50_000;

/**
 * Makes a warm-up that pings at most once per WARM_UP_EVERY_MS. It never
 * waits and never throws, so it can't slow down or break the capture screen.
 */
export function createWarmUp(
	send: () => Promise<unknown> = () =>
		fetch("/api/ocr/warm", { method: "POST", keepalive: true }),
) {
	let lastPing = Number.NEGATIVE_INFINITY;
	return (now = Date.now()) => {
		if (now - lastPing < WARM_UP_EVERY_MS) return;
		lastPing = now;
		try {
			send().catch(() => {});
		} catch {
			// A browser that can't send it just gets a normal cold start.
		}
	};
}

/** Wakes OCR when the camera or photo picker opens. */
export const warmUpOcr = createWarmUp();
