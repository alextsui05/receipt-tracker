import { env } from "cloudflare:workers";

/** Sends a sign-in link through Cloudflare Email Service. */
export async function sendSignInLink({ to, url }: { to: string; url: string }) {
	if (import.meta.env.DEV) {
		// Local Email Service simulation doesn't deliver mail; print the link.
		console.info(`[dev] sign-in link for ${to}: ${url}`);
	}
	await env.EMAIL.send({
		from: env.EMAIL_FROM,
		to,
		subject: "Your sign-in link for Receipts",
		text: `Open this link to sign in:\n\n${url}\n\nIt expires in 10 minutes. If you didn't ask for it, you can ignore this email.`,
		html: `<p>Open this link to sign in:</p><p><a href="${url}">Sign in to Receipts</a></p><p>It expires in 10 minutes. If you didn't ask for it, you can ignore this email.</p>`,
	});
}
