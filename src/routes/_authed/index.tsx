import {
	keepPreviousData,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { type CropResult, CropScreen } from "#/components/CropScreen";
import { authClient } from "#/lib/auth-client";
import { warmUpOcr } from "#/lib/ocr-warmup";
import { isStuck, type ReceiptStatus } from "#/lib/receipt-constants";
import { type DatePreset, type MatchPart, presetRange } from "#/lib/search";
import { listReceipts, retryReceipt, searchReceipts } from "#/server/receipts";

export const Route = createFileRoute("/_authed/")({
	component: Home,
});

const PRESETS: { id: DatePreset; label: string }[] = [
	{ id: "any", label: "Any time" },
	{ id: "month", label: "This month" },
	{ id: "3months", label: "Last 3 months" },
	{ id: "year", label: "This year" },
	{ id: "custom", label: "Custom" },
];

/** The search box's value, settled after the typing stops for a moment. */
function useSettled(value: string, ms = 300) {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const t = setTimeout(() => setSettled(value), ms);
		return () => clearTimeout(t);
	}, [value, ms]);
	return settled;
}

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

	// Search: keywords plus a date range. With neither, the plain list shows.
	const [query, setQuery] = useState("");
	const q = useSettled(query.trim());
	const [preset, setPreset] = useState<DatePreset>("any");
	const [customFrom, setCustomFrom] = useState("");
	const [customTo, setCustomTo] = useState("");
	const range =
		preset === "custom"
			? { from: customFrom || undefined, to: customTo || undefined }
			: presetRange(preset);
	const searching =
		q !== "" || range.from !== undefined || range.to !== undefined;

	const receipts = useQuery({
		queryKey: ["receipts", searching ? { q, ...range } : "all"],
		queryFn: () =>
			searching
				? searchReceipts({ data: { q: q || undefined, ...range } })
				: listReceipts().then((rows) =>
						rows.map((r) => ({ ...r, match: null as MatchPart[] | null })),
					),
		placeholderData: keepPreviousData,
		// Poll every 3 seconds while any receipt on screen is still being read,
		// but not for ones that look stuck.
		refetchInterval: (current) =>
			current.state.data?.some(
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
					// Opening the camera wakes OCR, so it's ready by the time the
					// crop is accepted. Retake clicks this input too.
					onClick={() => warmUpOcr()}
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

			<search className="mt-6 block">
				<input
					type="search"
					enterKeyHint="search"
					placeholder="Search words on receipts or store names"
					aria-label="Search receipts"
					className="w-full rounded border px-3 py-2"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
				<div className="mt-2 flex flex-wrap gap-2">
					{PRESETS.map((p) => (
						<button
							key={p.id}
							type="button"
							aria-pressed={preset === p.id}
							className={`rounded-full border px-3 py-1 text-sm ${
								preset === p.id ? "border-black bg-black text-white" : ""
							}`}
							onClick={() => setPreset(p.id)}
						>
							{p.label}
						</button>
					))}
				</div>
				{preset === "custom" && (
					<div className="mt-2 flex items-center gap-2 text-sm">
						<input
							type="date"
							aria-label="From"
							className="min-w-0 flex-1 rounded border px-2 py-1"
							value={customFrom}
							max={customTo || undefined}
							onChange={(e) => setCustomFrom(e.target.value)}
						/>
						<span>to</span>
						<input
							type="date"
							aria-label="To"
							className="min-w-0 flex-1 rounded border px-2 py-1"
							value={customTo}
							min={customFrom || undefined}
							onChange={(e) => setCustomTo(e.target.value)}
						/>
					</div>
				)}
			</search>
			{searching && receipts.data && (
				<p className="mt-3 text-sm text-gray-500">
					{receipts.data.length === 0
						? "No receipts match."
						: `${receipts.data.length}${receipts.data.length >= 50 ? "+" : ""} ${
								receipts.data.length === 1 ? "receipt" : "receipts"
							}`}
				</p>
			)}

			<ul className="mt-3 divide-y">
				{receipts.data?.map((r) => (
					<li key={r.id} className="py-3">
						<div className="flex items-center gap-3">
							<Link
								to="/receipts/$receiptId"
								params={{ receiptId: r.id }}
								className="flex min-w-0 flex-1 items-center gap-3"
							>
								<img
									src={`/api/receipts/${r.id}/photo${r.hasThumb ? "?size=thumb" : ""}`}
									alt=""
									className="h-16 w-12 shrink-0 rounded object-cover"
									loading="lazy"
								/>
								<div className="min-w-0 flex-1">
									<p className="truncate">{r.merchant ?? "Receipt"}</p>
									<p className="text-sm text-gray-500">
										{r.receiptDate ??
											new Date(r.createdAt).toLocaleDateString()}
										{r.receiptDateSource === "parsed" && " (read from receipt)"}
										{!r.receiptDate && " (uploaded)"}
									</p>
									{r.match && <MatchLine parts={r.match} />}
									{r.status === "failed" && r.ocrError && (
										<p className="text-sm text-red-600">{r.ocrError}</p>
									)}
									{isStuck(r) && (
										<p className="text-sm text-red-600">
											This is taking too long.
										</p>
									)}
								</div>
							</Link>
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
			{!searching && receipts.data?.length === 0 && (
				<p className="mt-6 text-gray-500">No receipts yet.</p>
			)}
		</main>
	);
}

/** The OCR line that matched a search, with the matched words marked. */
function MatchLine({ parts }: { parts: MatchPart[] }) {
	return (
		<p className="mt-1 truncate text-sm text-gray-700">
			{parts.map((p, i) =>
				p.hit ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: parts never reorder
					<mark key={i} className="rounded bg-yellow-200 px-0.5">
						{p.text}
					</mark>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: parts never reorder
					<span key={i}>{p.text}</span>
				),
			)}
		</p>
	);
}
