import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the Workers runtime (Miniflare) with a local D1 database
// and R2 bucket. The setup file applies the migrations before each test file.
export default defineConfig(async () => {
	const migrations = await readD1Migrations(
		path.join(import.meta.dirname, "migrations"),
	);
	return {
		resolve: { tsconfigPaths: true },
		plugins: [
			cloudflareTest({
				// Bindings are set here rather than read from cloudflare.config.ts,
				// so tests need no secrets, queues or Email Service binding.
				config: false,
				miniflare: {
					compatibilityDate: "2026-12-28",
					compatibilityFlags: ["nodejs_compat"],
					d1Databases: ["DB"],
					r2Buckets: ["PHOTOS"],
					bindings: { TEST_MIGRATIONS: migrations },
				},
			}),
		],
		test: {
			include: ["test/**/*.test.ts"],
			setupFiles: ["./test/apply-migrations.ts"],
		},
	};
});
