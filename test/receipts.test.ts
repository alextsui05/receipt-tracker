import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { schema } from "#/db";
import {
	createReceiptIn,
	findOwnedReceiptIn,
	listReceiptsIn,
	UploadError,
} from "#/server/receipts.server";
import { addUser, jpeg, testDb } from "./helpers";

describe("createReceiptIn", () => {
	it("stores the photo and thumbnail in R2 and the receipt as queued", async () => {
		const db = testDb();
		const userId = await addUser(db);
		const { id } = await createReceiptIn(db, env.PHOTOS, {
			userId,
			photo: jpeg("a.jpg", 300),
			thumb: jpeg("t.jpg", 20),
			prefix: "preview/",
		});

		const [row] = await db
			.select()
			.from(schema.receipts)
			.where(eq(schema.receipts.id, id));
		expect(row.status).toBe("queued");
		expect(row.sizeBytes).toBe(300);
		expect(row.objectKey).toBe(`preview/receipts/${userId}/${id}.jpg`);
		expect(row.thumbKey).toBe(`preview/receipts/${userId}/${id}.thumb.jpg`);

		const photo = await env.PHOTOS.get(row.objectKey);
		expect(photo?.size).toBe(300);
		expect(photo?.httpMetadata?.contentType).toBe("image/jpeg");
		expect((await env.PHOTOS.head(row.thumbKey ?? ""))?.size).toBe(20);
	});

	it("rejects files that aren't images", async () => {
		const db = testDb();
		const userId = await addUser(db);
		const pdf = new File(["%PDF"], "r.pdf", { type: "application/pdf" });
		await expect(
			createReceiptIn(db, env.PHOTOS, { userId, photo: pdf, prefix: "" }),
		).rejects.toBeInstanceOf(UploadError);
	});
});

describe("listReceiptsIn and findOwnedReceiptIn", () => {
	it("only show a user their own receipts", async () => {
		const db = testDb();
		const alex = await addUser(db, "Alex");
		const other = await addUser(db, "Other");
		const mine = await createReceiptIn(db, env.PHOTOS, {
			userId: alex,
			photo: jpeg(),
			prefix: "",
		});
		await createReceiptIn(db, env.PHOTOS, {
			userId: other,
			photo: jpeg(),
			prefix: "",
		});

		const list = await listReceiptsIn(db, alex);
		expect(list.map((r) => r.id)).toEqual([mine.id]);
		expect(list[0]).toMatchObject({ status: "queued", hasThumb: false });

		expect(await findOwnedReceiptIn(db, alex, mine.id)).not.toBeNull();
		expect(await findOwnedReceiptIn(db, other, mine.id)).toBeNull();
	});
});
