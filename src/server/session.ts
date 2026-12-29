import { createServerFn } from "@tanstack/react-start";
import { googleEnabled } from "#/lib/auth";
import { readSession } from "#/server/session.server";

/** Session summary for route guards and the app shell. */
export const getSessionSummary = createServerFn({ method: "GET" }).handler(
	async () => {
		const session = await readSession();
		if (!session) return null;
		return {
			user: {
				id: session.user.id,
				name: session.user.name,
				email: session.user.email,
			},
		};
	},
);

/** Which sign-in methods this deployment offers. */
export const getSignInOptions = createServerFn({ method: "GET" }).handler(
	async () => ({ google: googleEnabled() }),
);
