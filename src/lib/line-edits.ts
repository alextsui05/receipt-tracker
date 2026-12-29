// Turning the receipt page's edited line list back into OCR lines. Shared by
// the server (saving) and tests.
import type { OcrLine } from "#/db/schema";

export const MAX_LINES = 500;
export const MAX_LINE_LENGTH = 500;

/** A line as the page sends it back: `key` names the line it came from. */
export type LineEdit = { key?: string; text: string };

export const lineKey = (line: OcrLine) => String(line.id);

/** Ids of lines you added: "u1", "u2", … They never clash with OCR's ids. */
const ADDED = /^u(\d+)$/;

/**
 * Builds the corrected lines from `base` (the lines the page showed) and the
 * page's list, in the page's order. A line that keeps its key keeps its box on
 * the photo; if its text changed, the per-word boxes are dropped because they
 * no longer match. Lines without a known key are new and have no box. Blank
 * lines are left out, which is how a line is deleted.
 */
export function applyLineEdits(base: OcrLine[], edits: LineEdit[]): OcrLine[] {
	const byKey = new Map(base.map((l) => [lineKey(l), l]));
	let next =
		Math.max(0, ...base.map((l) => Number(ADDED.exec(lineKey(l))?.[1] ?? 0))) +
		1;
	const used = new Set<string>();
	const out: OcrLine[] = [];
	for (const edit of edits) {
		const text = edit.text.replace(/[\r\n]+/gu, " ").trim();
		if (!text) continue;
		const from =
			edit.key !== undefined && !used.has(edit.key)
				? byKey.get(edit.key)
				: undefined;
		if (from) {
			used.add(lineKey(from));
			if (from.text === text) {
				out.push(from);
			} else {
				const { words: _stale, ...rest } = from;
				out.push({ ...rest, text });
			}
		} else {
			out.push({ id: `u${next++}`, text, score: 1, polygon: [] });
		}
	}
	return out;
}

/** True when both lists have the same lines, with the same text, in order. */
export function sameLines(a: OcrLine[], b: OcrLine[]) {
	return (
		a.length === b.length &&
		a.every((l, i) => lineKey(l) === lineKey(b[i]) && l.text === b[i].text)
	);
}

export const linesText = (lines: OcrLine[]) =>
	lines.map((l) => l.text).join("\n");
