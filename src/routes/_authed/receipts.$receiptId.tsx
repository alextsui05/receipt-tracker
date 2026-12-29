import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { Point } from "#/db/schema";
import { MAX_LINE_LENGTH, MAX_LINES } from "#/lib/line-edits";
import { isStuck, MAX_MERCHANT_LENGTH } from "#/lib/receipt-constants";
import {
	deleteReceipt,
	discardLineEdits,
	getReceipt,
	retryReceipt,
	saveReceiptLines,
	saveReceiptMerchant,
} from "#/server/receipts";
import type { ReceiptDetail } from "#/server/receipts.server";

const receiptQuery = (receiptId: string) => ({
	queryKey: ["receipt", receiptId],
	queryFn: () => getReceipt({ data: { receiptId } }),
});

export const Route = createFileRoute("/_authed/receipts/$receiptId")({
	loader: ({ context, params }) =>
		context.queryClient.ensureQueryData(receiptQuery(params.receiptId)),
	component: ReceiptPage,
	notFoundComponent: () => (
		<main className="mx-auto max-w-xl p-4">
			<BackLink />
			<p className="mt-6 text-gray-600">This receipt isn't here.</p>
		</main>
	),
});

function BackLink() {
	return (
		<Link to="/" className="text-sm text-gray-600 underline">
			← Receipts
		</Link>
	);
}

/** A line while editing. `id` is only for React; `key` names its OCR line. */
type DraftLine = { id: number; key?: string; text: string };

let draftIds = 0;
const draftLine = (text = "", key?: string): DraftLine => ({
	id: ++draftIds,
	key,
	text,
});

function ReceiptPage() {
	const { receiptId } = Route.useParams();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const { data: r } = useQuery({
		...receiptQuery(receiptId),
		// Poll while OCR is still reading this receipt.
		refetchInterval: (q) => {
			const d = q.state.data;
			return d &&
				(d.status === "queued" || d.status === "reading") &&
				!isStuck(d)
				? 3000
				: false;
		},
	});
	const [active, setActive] = useState<string | null>(null);
	const [draft, setDraft] = useState<DraftLine[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [deleting, setDeleting] = useState(false);
	const [storeDraft, setStoreDraft] = useState<string | null>(null);
	const [storeError, setStoreError] = useState<string | null>(null);

	if (!r) return null;
	const photo = `/api/receipts/${r.id}/photo`;
	const reading =
		(r.status === "queued" || r.status === "reading") && !isStuck(r);
	const activePolygon = r.lines.find((l) => l.key === active)?.polygon ?? null;

	async function refresh() {
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: ["receipt", receiptId] }),
			queryClient.invalidateQueries({ queryKey: ["receipts"] }),
		]);
	}

	async function run(action: () => Promise<unknown>, failed: string) {
		setBusy(true);
		setError(null);
		try {
			await action();
			await refresh();
			return true;
		} catch (err) {
			setError(err instanceof Error && err.message ? err.message : failed);
			return false;
		} finally {
			setBusy(false);
		}
	}

	async function save() {
		if (!draft) return;
		const ok = await run(
			() =>
				saveReceiptLines({
					data: {
						receiptId,
						lines: draft.map(({ key, text }) => ({ key, text })),
					},
				}),
			"Couldn't save your changes.",
		);
		if (ok) {
			setDraft(null);
			setActive(null);
		}
	}

	async function saveStore(merchant: string | null) {
		setBusy(true);
		setStoreError(null);
		try {
			await saveReceiptMerchant({ data: { receiptId, merchant } });
			await refresh();
			setStoreDraft(null);
		} catch (err) {
			setStoreError(
				err instanceof Error && err.message
					? err.message
					: "Couldn't save the store name.",
			);
		} finally {
			setBusy(false);
		}
	}

	async function undoEdits() {
		if (
			!window.confirm(
				"Go back to the text OCR read? Your corrections will be lost.",
			)
		)
			return;
		await run(
			() => discardLineEdits({ data: { receiptId } }),
			"Couldn't undo your changes.",
		);
	}

	async function removeReceipt() {
		if (
			!window.confirm(
				"Delete this receipt? Its photo and text will be gone for good.",
			)
		)
			return;
		setBusy(true);
		setDeleting(true);
		setError(null);
		try {
			await deleteReceipt({ data: { receiptId } });
		} catch (err) {
			setError(
				err instanceof Error && err.message
					? err.message
					: "Couldn't delete this receipt.",
			);
			setBusy(false);
			setDeleting(false);
			return;
		}
		// Leave first, so the page doesn't refetch a receipt that's gone.
		await navigate({ to: "/" });
		queryClient.removeQueries({ queryKey: ["receipt", receiptId] });
		await queryClient.invalidateQueries({ queryKey: ["receipts"] });
	}

	const update = (id: number, text: string) =>
		setDraft((d) => d?.map((l) => (l.id === id ? { ...l, text } : l)) ?? d);
	const remove = (id: number) =>
		setDraft((d) => d?.filter((l) => l.id !== id) ?? d);
	const insertAfter = (index: number) =>
		setDraft((d) =>
			d ? [...d.slice(0, index + 1), draftLine(), ...d.slice(index + 1)] : d,
		);

	return (
		<main className="mx-auto max-w-xl p-4">
			<BackLink />
			{storeDraft !== null ? (
				<form
					className="mt-3"
					onSubmit={(e) => {
						e.preventDefault();
						saveStore(storeDraft);
					}}
				>
					<label className="block text-sm text-gray-600" htmlFor="store-name">
						Store name
					</label>
					<div className="mt-1 flex gap-2">
						<input
							id="store-name"
							type="text"
							className="min-w-0 flex-1 rounded border px-2 py-1 text-lg"
							value={storeDraft}
							maxLength={MAX_MERCHANT_LENGTH}
							placeholder="Leave empty to use the guess"
							// biome-ignore lint/a11y/noAutofocus: opened by a press of Edit
							autoFocus
							onChange={(e) => setStoreDraft(e.target.value)}
						/>
						<button
							type="submit"
							className="rounded bg-black px-3 py-1 text-sm text-white"
							disabled={busy}
						>
							{busy ? "Saving…" : "Save"}
						</button>
						<button
							type="button"
							className="rounded border px-3 py-1 text-sm"
							disabled={busy}
							onClick={() => {
								setStoreDraft(null);
								setStoreError(null);
							}}
						>
							Cancel
						</button>
					</div>
					{storeError && (
						<p className="mt-1 text-sm text-red-600">{storeError}</p>
					)}
				</form>
			) : (
				<div className="mt-3">
					<div className="flex items-baseline gap-3">
						<h1 className="min-w-0 flex-1 text-2xl font-semibold break-words">
							{r.merchant ?? "Receipt"}
						</h1>
						<button
							type="button"
							className="text-sm text-gray-600 underline"
							disabled={busy}
							onClick={() => {
								setStoreError(null);
								setStoreDraft(r.merchant ?? "");
							}}
						>
							{r.merchant ? "Edit store" : "Add store"}
						</button>
					</div>
					{r.merchantSource === "user" && (
						<p className="text-sm text-gray-500">
							Store name set by you.{" "}
							<button
								type="button"
								className="underline"
								disabled={busy}
								onClick={() => saveStore(null)}
							>
								Use the guess
							</button>
						</p>
					)}
					{storeError && (
						<p className="mt-1 text-sm text-red-600">{storeError}</p>
					)}
				</div>
			)}
			<p className="text-sm text-gray-500">
				{r.receiptDate ?? new Date(r.createdAt).toLocaleDateString()}
				{r.receiptDateSource === "parsed" && " (read from receipt)"}
				{!r.receiptDate && " (uploaded)"}
			</p>

			<div className="relative mt-4">
				<img
					src={photo}
					alt="Receipt"
					className="block w-full rounded border"
				/>
				{r.image && activePolygon && activePolygon.length > 2 && (
					<svg
						className="pointer-events-none absolute inset-0 h-full w-full"
						viewBox={`0 0 ${r.image.width} ${r.image.height}`}
						preserveAspectRatio="none"
						aria-hidden="true"
					>
						<polygon
							points={pointsAttr(activePolygon)}
							className="fill-yellow-300/40 stroke-yellow-500"
							strokeWidth={Math.max(2, r.image.width / 300)}
						/>
					</svg>
				)}
			</div>
			<a
				href={photo}
				target="_blank"
				rel="noopener"
				className="mt-2 inline-block text-sm underline"
			>
				Open full-size photo
				{r.image && ` (${r.image.width} × ${r.image.height})`}
			</a>

			{reading && <p className="mt-6 text-gray-600">Reading the text…</p>}
			{(r.status === "failed" || isStuck(r)) && (
				<div className="mt-6 flex items-center gap-3">
					<p className="flex-1 text-sm text-red-600">
						{isStuck(r)
							? "This is taking too long."
							: (r.ocrError ?? "Couldn't read this receipt.")}
					</p>
					<button
						type="button"
						className="rounded bg-gray-900 px-2 py-1 text-xs text-white"
						disabled={busy}
						onClick={() =>
							run(
								() => retryReceipt({ data: { receiptId } }),
								"Couldn't try again.",
							)
						}
					>
						Try again
					</button>
				</div>
			)}

			{!reading && (
				<section className="mt-6">
					<div className="flex items-center gap-2">
						<h2 className="flex-1 text-lg font-semibold">
							Text
							{r.edited && (
								<span className="ml-2 rounded bg-gray-100 px-2 py-0.5 align-middle text-xs font-normal">
									Edited
								</span>
							)}
						</h2>
						{!draft && (
							<>
								{r.edited && (
									<button
										type="button"
										className="text-sm text-gray-600 underline"
										disabled={busy}
										onClick={undoEdits}
									>
										Undo my edits
									</button>
								)}
								<button
									type="button"
									className="rounded bg-black px-3 py-1 text-sm text-white"
									disabled={busy}
									onClick={() => {
										setError(null);
										setDraft(
											r.lines.length > 0
												? r.lines.map((l) => draftLine(l.text, l.key))
												: [draftLine()],
										);
									}}
								>
									Edit lines
								</button>
							</>
						)}
					</div>
					{error && <p className="mt-2 text-sm text-red-600">{error}</p>}

					{draft ? (
						<LineEditor
							lines={draft}
							busy={busy}
							onFocus={(key) => setActive(key ?? null)}
							onChange={update}
							onRemove={remove}
							onInsertAfter={insertAfter}
							onAdd={() => setDraft((d) => (d ? [...d, draftLine()] : d))}
							onSave={save}
							onCancel={() => {
								setDraft(null);
								setActive(null);
								setError(null);
							}}
						/>
					) : (
						<LineList
							receipt={r}
							active={active}
							onSelect={(key) => setActive(key === active ? null : key)}
						/>
					)}
				</section>
			)}

			{!draft && (
				<div className="mt-10 border-t pt-4">
					{reading && error && (
						<p className="mb-2 text-sm text-red-600">{error}</p>
					)}
					<button
						type="button"
						className="rounded border border-red-300 px-3 py-2 text-sm text-red-700"
						disabled={busy}
						onClick={removeReceipt}
					>
						{deleting ? "Deleting…" : "Delete receipt"}
					</button>
				</div>
			)}
		</main>
	);
}

function LineList({
	receipt,
	active,
	onSelect,
}: {
	receipt: ReceiptDetail;
	active: string | null;
	onSelect: (key: string) => void;
}) {
	if (receipt.lines.length === 0) {
		return (
			<p className="mt-3 text-sm text-gray-500">
				No text yet. Use Edit lines to type it in.
			</p>
		);
	}
	return (
		<ol className="mt-3 divide-y rounded border text-sm">
			{receipt.lines.map((l) => (
				<li key={l.key}>
					<button
						type="button"
						className={`block w-full px-3 py-2 text-left break-words ${
							l.key === active ? "bg-yellow-100" : ""
						}`}
						aria-pressed={l.key === active}
						onClick={() => onSelect(l.key)}
					>
						{l.text}
					</button>
				</li>
			))}
		</ol>
	);
}

function LineEditor({
	lines,
	busy,
	onFocus,
	onChange,
	onRemove,
	onInsertAfter,
	onAdd,
	onSave,
	onCancel,
}: {
	lines: DraftLine[];
	busy: boolean;
	onFocus: (key: string | undefined) => void;
	onChange: (id: number, text: string) => void;
	onRemove: (id: number) => void;
	onInsertAfter: (index: number) => void;
	onAdd: () => void;
	onSave: () => void;
	onCancel: () => void;
}) {
	const full = lines.length >= MAX_LINES;
	return (
		<div className="mt-3">
			<p className="text-sm text-gray-500">
				Empty lines are removed when you save.
			</p>
			<ol className="mt-2 space-y-2">
				{lines.map((l, i) => (
					<li key={l.id} className="flex items-center gap-1">
						<input
							type="text"
							aria-label={`Line ${i + 1}`}
							className="min-w-0 flex-1 rounded border px-2 py-1 text-sm"
							value={l.text}
							maxLength={MAX_LINE_LENGTH}
							onFocus={() => onFocus(l.key)}
							onChange={(e) => onChange(l.id, e.target.value)}
						/>
						<button
							type="button"
							className="rounded border px-2 py-1 text-sm"
							aria-label={`Add a line after line ${i + 1}`}
							disabled={full}
							onClick={() => onInsertAfter(i)}
						>
							+
						</button>
						<button
							type="button"
							className="rounded border px-2 py-1 text-sm text-red-700"
							aria-label={`Delete line ${i + 1}`}
							onClick={() => onRemove(l.id)}
						>
							×
						</button>
					</li>
				))}
			</ol>
			<button
				type="button"
				className="mt-2 text-sm underline"
				disabled={full}
				onClick={onAdd}
			>
				Add a line at the end
			</button>
			<div className="sticky bottom-0 mt-4 flex gap-2 bg-white py-2">
				<button
					type="button"
					className="flex-1 rounded bg-black px-3 py-2 text-white"
					disabled={busy}
					onClick={onSave}
				>
					{busy ? "Saving…" : "Save"}
				</button>
				<button
					type="button"
					className="rounded border px-3 py-2"
					disabled={busy}
					onClick={onCancel}
				>
					Cancel
				</button>
			</div>
		</div>
	);
}

const pointsAttr = (polygon: Point[]) =>
	polygon.map(([x, y]) => `${x},${y}`).join(" ");
