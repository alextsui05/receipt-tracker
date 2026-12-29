import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import type { Db } from "#/db";
import * as schema from "#/db/schema";
import { newId } from "#/lib/ids";
import { createReceiptIn } from "#/server/receipts.server";

export function testDb(): Db {
	return drizzle(env.DB, { schema });
}

/** A user row with a unique email. */
export async function addUser(db: Db, name = "Test user") {
	const id = newId();
	const now = new Date();
	await db.insert(schema.user).values({
		id,
		name,
		email: `${id.toLowerCase()}@example.com`,
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	});
	return id;
}

export function jpeg(name = "receipt.jpg", bytes = 128) {
	return new File([new Uint8Array(bytes).fill(7)], name, {
		type: "image/jpeg",
	});
}

/** A user with one uploaded receipt, as the upload route would create it. */
export async function addReceipt(db: Db) {
	const userId = await addUser(db);
	const { id } = await createReceiptIn(db, env.PHOTOS, {
		userId,
		photo: jpeg(),
		prefix: "",
	});
	return { userId, receiptId: id };
}
