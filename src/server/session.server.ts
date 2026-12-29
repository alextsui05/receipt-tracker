import { getRequestHeaders } from "@tanstack/react-start/server";
import { getAuth } from "#/lib/auth";

/** Reads the current session from the request cookies. */
export async function readSession() {
	return getAuth().api.getSession({ headers: getRequestHeaders() });
}

/** For server functions: the signed-in user's id. Throws if signed out. */
export async function requireUserId(): Promise<string> {
	const session = await readSession();
	if (!session) throw new Error("Not signed in");
	return session.user.id;
}
