import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "#/db";
import { getAuth } from "#/lib/auth";
import { findOwnedReceiptIn } from "#/server/receipts.server";

// GET /api/receipts/:id/photo, or ?size=thumb for the thumbnail. Answers 404
// for a receipt that isn't yours.
export const Route = createFileRoute("/api/receipts/$receiptId/photo")({
	server: {
		handlers: {
			GET: async ({ request, params }) => {
				const session = await getAuth().api.getSession({
					headers: request.headers,
				});
				if (!session) return new Response("Not found", { status: 404 });
				const receipt = await findOwnedReceiptIn(
					getDb(),
					session.user.id,
					params.receiptId,
				);
				if (!receipt) return new Response("Not found", { status: 404 });

				const wantThumb =
					new URL(request.url).searchParams.get("size") === "thumb";
				const key =
					wantThumb && receipt.thumbKey ? receipt.thumbKey : receipt.objectKey;
				const object = await env.PHOTOS.get(key);
				if (!object) return new Response("Not found", { status: 404 });

				const headers = new Headers();
				object.writeHttpMetadata(headers);
				headers.set("ETag", object.httpEtag);
				// Keys never change, so the browser can keep the photo.
				headers.set("Cache-Control", "private, max-age=31536000, immutable");
				return new Response(object.body, { headers });
			},
		},
	},
});
