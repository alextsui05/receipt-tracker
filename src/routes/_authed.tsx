import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { getSessionSummary } from "#/server/session";

export const Route = createFileRoute("/_authed")({
	beforeLoad: async ({ location }) => {
		const session = await getSessionSummary();
		if (!session) {
			throw redirect({ to: "/sign-in", search: { redirect: location.href } });
		}
		return { session };
	},
	component: () => <Outlet />,
});
