import { createServerFn } from "@tanstack/react-start";
import { getDb } from "#/db";
import { listReceiptsIn } from "#/server/receipts.server";
import { requireUserId } from "#/server/session.server";

/** The signed-in user's newest receipts. */
export const listReceipts = createServerFn({ method: "GET" }).handler(
	async () => listReceiptsIn(getDb(), await requireUserId()),
);
