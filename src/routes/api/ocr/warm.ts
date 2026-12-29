import { env, waitUntil } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { getAuth } from "#/lib/auth";
import { warmUpOcrIn } from "#/server/ocr-warmup.server";

// POST /api/ocr/warm starts paddleocr-app's container and answers at once with
// 204. Only signed-in people can wake the GPU through the app. The browser
// calls this route rather than Modal itself: paddleocr-app sends no CORS
// headers, and the Modal address stays in cloudflare.config.ts.
export const Route = createFileRoute("/api/ocr/warm")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const session = await getAuth().api.getSession({
					headers: request.headers,
				});
				if (!session) return new Response(null, { status: 401 });
				// A cold start takes about 12 seconds, inside the 30 seconds that
				// waitUntil allows after the response.
				waitUntil(warmUpOcrIn({ ocrUrl: env.OCR_API_URL }));
				return new Response(null, { status: 204 });
			},
		},
	},
});
