import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { type CropResult, CropScreen } from "#/components/CropScreen";
import { authClient } from "#/lib/auth-client";
import { isStuck, type ReceiptStatus } from "#/lib/receipt-constants";
import { listReceipts, retryReceipt } from "#/server/receipts";

export const Route = createFileRoute("/_authed/")({
	component: Home,
});

const STATUS_LABEL: Record<ReceiptStatus, string> = {
	queued: "Reading…",
	reading: "Reading…",
	done: "Read",
	failed: "Failed",
};

function Home() {
	const { session } = Route.useRouteContext();
	const router = useRouter();
	const queryClient = useQueryClient();
	const input = useRef<HTMLInputElement>(null);
	const [uploading, setUploading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [retrying, setRetrying] = useState<string | null>(null);

	async function tryAgain(receiptId: string) {
		setRetrying(receiptId);
		setError(null);
		try {
			await retryReceipt({ data: { receiptId } });
			await queryClient.invalidateQueries({ queryKey: ["receipts"] });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't try again.");
		} finally {
			setRetrying(null);
		}
	}

	const receipts = useQuery({
		queryKey: ["receipts"],
		queryFn: () => listReceipts(),
		// Poll every 3 seconds while any receipt on screen is still being read,
		// but not for ones that look stuck.
		refetchInterval: (q) =>
			q.state.data?.some(
				(r) => (r.status === "queued" || r.status === "reading") && !isStuck(r),
			)
				? 3000
				: false,
	});

	// Photos picked but not yet cropped. Each opens the crop screen in turn,
	// and only the straightened crop and its thumbnail are uploaded.
	const [pending, setPending] = useState<File[]>([]);
	const [picked, setPicked] = useState(0);

	function pick(files: FileList | null) {
		if (files?.length) {
			const list = Array.from(files);
			setPending((p) => [...list, ...p]);
			setPicked((n) => n + list.length);
		}
		if (input.current) input.current.value = "";
	}

	function next() {
		setPending((p) => {
			const rest = p.slice(1);
			if (rest.length === 0) setPicked(0);
			return rest;
		});
	}

	async function upload({ photo, thumb }: CropResult) {
		setUploading(true);
		setError(null);
		try {
			const body = new FormData();
			body.append("photo", photo, "receipt.jpg");
			body.append("thumb", thumb, "receipt.thumb.jpg");
			const res = await fetch("/api/receipts", { method: "POST", body });
			if (!res.ok) {
				const { error } = (await res.json().catch(() => ({}))) as {
					error?: string;
				};
				throw new Error(error ?? "Upload failed.");
			}
			next();
			await queryClient.invalidateQueries({ queryKey: ["receipts"] });
		} finally {
			setUploading(false);
		}
	}

	return (
		<main className="mx-auto max-w-xl p-4">
			<header className="flex items-center justify-between">
				<h1 className="text-2xl font-semibold">Receipts</h1>
				<button
					type="button"
					className="text-sm text-gray-600 underline"
					onClick={async () => {
						await authClient.signOut();
						await router.invalidate();
					}}
				>
					Sign out
				</button>
			</header>
			<p className="mt-1 text-sm text-gray-500">{session.user.email}</p>

			<label className="mt-6 block w-full cursor-pointer rounded bg-black px-3 py-3 text-center text-white">
				{uploading ? "Uploading…" : "Add receipt"}
				<input
					ref={input}
					type="file"
					accept="image/jpeg,image/png,image/webp"
					capture="environment"
					multiple
					className="hidden"
					disabled={uploading}
					onChange={(e) => pick(e.target.files)}
				/>
			</label>
			{pending.length > 0 && (
				<CropScreen
					key={`${picked}-${pending.length}`}
					file={pending[0]}
					position={
						picked > 1
							? `${picked - pending.length + 1} of ${picked}`
							: undefined
					}
					onAccept={upload}
					onCancel={next}
					onRetake={() => {
						next();
						input.current?.click();
					}}
				/>
			)}
			{error && <p className="mt-2 text-sm text-red-600">{error}</p>}

			<ul className="mt-6 divide-y">
				{receipts.data?.map((r) => (
					<li key={r.id} className="py-3">
						<div className="flex items-center gap-3">
							<img
								src={`/api/receipts/${r.id}/photo${r.hasThumb ? "?size=thumb" : ""}`}
								alt=""
								className="h-16 w-12 rounded object-cover"
								loading="lazy"
							/>
							<div className="min-w-0 flex-1">
								<p className="truncate">{r.merchant ?? "Receipt"}</p>
								<p className="text-sm text-gray-500">
									{r.receiptDate ?? new Date(r.createdAt).toLocaleDateString()}
									{r.receiptDateSource === "parsed" && " (read from receipt)"}
									{!r.receiptDate && " (uploaded)"}
								</p>
								{r.status === "failed" && r.ocrError && (
									<p className="text-sm text-red-600">{r.ocrError}</p>
								)}
								{isStuck(r) && (
									<p className="text-sm text-red-600">
										This is taking too long.
									</p>
								)}
							</div>
							{r.status === "failed" || isStuck(r) ? (
								<button
									type="button"
									className="rounded bg-gray-900 px-2 py-1 text-xs text-white"
									disabled={retrying === r.id}
									onClick={() => tryAgain(r.id)}
								>
									{retrying === r.id ? "Reading…" : "Try again"}
								</button>
							) : (
								<span className="rounded bg-gray-100 px-2 py-1 text-xs">
									{STATUS_LABEL[r.status]}
								</span>
							)}
						</div>
						{r.text && (
							<details className="mt-2 text-sm">
								<summary className="cursor-pointer text-gray-600">
									Show text
								</summary>
								<pre className="mt-1 whitespace-pre-wrap break-words font-sans text-gray-800">
									{r.text}
								</pre>
							</details>
						)}
					</li>
				))}
			</ul>
			{receipts.data?.length === 0 && (
				<p className="mt-6 text-gray-500">No receipts yet.</p>
			)}
		</main>
	);
}
