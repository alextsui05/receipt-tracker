import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { getDb } from "#/db";
import { getAuth } from "#/lib/auth";
import { startOcr } from "#/server/ocr-dispatch.server";
import { createReceiptIn, UploadError } from "#/server/receipts.server";

// POST /api/receipts with multipart fields `photo` and an optional `thumb`.
export const Route = createFileRoute("/api/receipts/")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const session = await getAuth().api.getSession({
					headers: request.headers,
				});
				if (!session)
					return Response.json({ error: "Sign in first." }, { status: 401 });

				const form = await request.formData().catch(() => null);
				const photo = form?.get("photo");
				const thumb = form?.get("thumb");
				if (!(photo instanceof File)) {
					return Response.json({ error: "Add a photo." }, { status: 400 });
				}
				try {
					const { id } = await createReceiptIn(getDb(), env.PHOTOS, {
						userId: session.user.id,
						photo,
						thumb: thumb instanceof File ? thumb : null,
						prefix: env.R2_PREFIX,
					});
					await startOcr(id);
					return Response.json({ id }, { status: 201 });
				} catch (err) {
					if (err instanceof UploadError) {
						return Response.json({ error: err.message }, { status: 400 });
					}
					throw err;
				}
			},
		},
	},
});
