import { defineConfig } from "drizzle-kit";

// Generates SQL migrations into ./migrations. Apply them with
// `pnpm db:migrate:local` or `pnpm db:migrate:remote` (see README).
export default defineConfig({
	dialect: "sqlite",
	schema: "./src/db/schema.ts",
	out: "./migrations",
	migrations: { prefix: "index" },
});
