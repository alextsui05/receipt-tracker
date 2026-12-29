import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { magicLink } from "better-auth/plugins/magic-link";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { getDb } from "#/db";
import * as schema from "#/db/schema";
import { sendSignInLink } from "#/server/email.server";

/** Google sign-in is on once both of its secrets are set. */
export function googleEnabled() {
	return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

function createAuth() {
	return betterAuth({
		// Empty in Previews and local dev, so Better Auth uses the request's
		// origin and sign-in links point back at the address you're on.
		baseURL: env.BETTER_AUTH_URL || undefined,
		secret: env.BETTER_AUTH_SECRET,
		// D1 has no interactive transactions, so the adapter's transaction option stays off.
		database: drizzleAdapter(getDb(), { provider: "sqlite", schema }),
		emailAndPassword: { enabled: false },
		socialProviders: googleEnabled()
			? {
					google: {
						clientId: env.GOOGLE_CLIENT_ID,
						clientSecret: env.GOOGLE_CLIENT_SECRET,
					},
				}
			: {},
		plugins: [
			magicLink({
				expiresIn: 60 * 10,
				sendMagicLink: async ({ email, url }) => {
					await sendSignInLink({ to: email, url });
				},
			}),
			// Must stay last so cookies set by other plugins reach the response.
			tanstackStartCookies(),
		],
	});
}

let auth: ReturnType<typeof createAuth> | undefined;

export function getAuth() {
	auth ??= createAuth();
	return auth;
}

export type Session = ReturnType<typeof getAuth>["$Infer"]["Session"];
