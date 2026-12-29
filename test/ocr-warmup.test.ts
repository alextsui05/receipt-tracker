import { describe, expect, it, vi } from "vitest";
import { createWarmUp, WARM_UP_EVERY_MS } from "#/lib/ocr-warmup";
import { warmUpOcrIn } from "#/server/ocr-warmup.server";

describe("warmUpOcrIn", () => {
	it("calls paddleocr-app's public health check, with no API key", async () => {
		const fetch = vi.fn(async () => new Response("{}"));
		await warmUpOcrIn({ ocrUrl: "https://ocr.example/", fetch });
		expect(fetch).toHaveBeenCalledTimes(1);
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://ocr.example/healthz");
		expect(init.headers).toBeUndefined();
		expect(init.signal).toBeInstanceOf(AbortSignal);
	});

	it("does nothing when OCR isn't set up", async () => {
		const fetch = vi.fn(async () => new Response("{}"));
		await warmUpOcrIn({ ocrUrl: "", fetch });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("swallows network errors and error answers", async () => {
		await expect(
			warmUpOcrIn({
				ocrUrl: "https://ocr.example",
				fetch: async () => {
					throw new Error("offline");
				},
			}),
		).resolves.toBeUndefined();
		await expect(
			warmUpOcrIn({
				ocrUrl: "https://ocr.example",
				fetch: async () => new Response("loading", { status: 503 }),
			}),
		).resolves.toBeUndefined();
	});
});

describe("createWarmUp", () => {
	it("pings once, then not again until the container could have stopped", () => {
		const send = vi.fn(async () => {});
		const warmUp = createWarmUp(send);
		warmUp(1_000);
		warmUp(1_000 + 10);
		warmUp(1_000 + WARM_UP_EVERY_MS - 1);
		expect(send).toHaveBeenCalledTimes(1);
		warmUp(1_000 + WARM_UP_EVERY_MS);
		expect(send).toHaveBeenCalledTimes(2);
	});

	it("never throws, whether sending fails now or later", async () => {
		const later = createWarmUp(() => Promise.reject(new Error("offline")));
		expect(() => later(0)).not.toThrow();
		const now = createWarmUp(() => {
			throw new Error("no fetch");
		});
		expect(() => now(0)).not.toThrow();
		// Let the rejected promise settle; an unhandled rejection fails the run.
		await new Promise((r) => setTimeout(r, 0));
	});

	it("returns before the request finishes", () => {
		let finish = () => {};
		const send = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const warmUp = createWarmUp(send);
		expect(warmUp(0)).toBeUndefined();
		expect(send).toHaveBeenCalledTimes(1);
		finish();
	});
});
