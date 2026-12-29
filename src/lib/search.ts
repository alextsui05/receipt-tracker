// Turning a search box into FTS5 terms, and finding the line to show for a
// result. Shared by the server (query) and the page (date presets).

/** The trigram tokenizer only indexes runs of 3 or more characters. */
export const MIN_FTS_TERM = 3;
export const MAX_TERMS = 8;

export type SearchTerms = {
	/** Every term, as typed (quotes removed). */
	all: string[];
	/** Terms of 3+ characters, matched through the FTS index. */
	fts: string[];
	/** Shorter terms, matched with LIKE. */
	short: string[];
};

/** Splits the search box on spaces. Each term must appear (AND). */
export function parseTerms(q: string): SearchTerms {
	const seen = new Set<string>();
	const all: string[] = [];
	for (const raw of q.replaceAll('"', " ").split(/\s+/u)) {
		const t = raw.trim();
		const key = t.toLowerCase();
		if (!t || seen.has(key)) continue;
		seen.add(key);
		all.push(t);
		if (all.length === MAX_TERMS) break;
	}
	const len = (t: string) => Array.from(t).length;
	return {
		all,
		fts: all.filter((t) => len(t) >= MIN_FTS_TERM),
		short: all.filter((t) => len(t) < MIN_FTS_TERM),
	};
}

/**
 * An FTS5 MATCH expression: each term as a quoted string, so OCR text like
 * "#1234" or "AND" is never read as query syntax. Space between terms is AND.
 */
export function ftsQuery(terms: string[]) {
	return terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(" ");
}

/** A LIKE pattern for a term, with \ as the escape character. */
export function likePattern(term: string) {
	return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export type MatchPart = { text: string; hit: boolean };

const CONTEXT = 40;

/**
 * The OCR line with the most matching terms, split into plain and matched
 * parts. A long line is cut to the text around its first match. Null when no
 * line matches (for example when only the store name matched).
 */
export function matchingLine(
	text: string | null,
	terms: string[],
): MatchPart[] | null {
	if (!text || terms.length === 0) return null;
	const pattern = new RegExp(
		[...terms]
			.sort((a, b) => b.length - a.length)
			.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
			.join("|"),
		"giu",
	);

	let best: { line: string; count: number } | null = null;
	for (const line of text.split("\n")) {
		const found = new Set(
			Array.from(line.matchAll(pattern), (m) => m[0].toLowerCase()),
		);
		if (found.size > 0 && (!best || found.size > best.count)) {
			best = { line, count: found.size };
		}
	}
	if (!best) return null;

	let line = best.line;
	let prefix = "";
	let suffix = "";
	const first = line.search(pattern);
	if (line.length > CONTEXT * 2 + 20) {
		const start = Math.max(0, first - CONTEXT);
		const end = Math.min(line.length, first + CONTEXT * 2);
		if (start > 0) prefix = "…";
		if (end < line.length) suffix = "…";
		line = line.slice(start, end);
	}

	const parts: MatchPart[] = [];
	let at = 0;
	for (const m of line.matchAll(pattern)) {
		const i = m.index ?? 0;
		if (i > at) parts.push({ text: line.slice(at, i), hit: false });
		parts.push({ text: m[0], hit: true });
		at = i + m[0].length;
	}
	if (at < line.length) parts.push({ text: line.slice(at), hit: false });
	if (prefix) parts.unshift({ text: prefix, hit: false });
	if (suffix) parts.push({ text: suffix, hit: false });
	return parts;
}

export type DatePreset = "any" | "month" | "3months" | "year" | "custom";

/** A calendar day in the browser's own time zone, as YYYY-MM-DD. */
export function localDay(d: Date) {
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** From and to days for a preset, ending today. Custom and any give none. */
export function presetRange(
	preset: DatePreset,
	today = new Date(),
): { from?: string; to?: string } {
	const y = today.getFullYear();
	const m = today.getMonth();
	switch (preset) {
		case "month":
			return { from: localDay(new Date(y, m, 1)), to: localDay(today) };
		case "3months": {
			// Same day three months back, clamped to that month's last day.
			const last = new Date(y, m - 2, 0).getDate();
			const from = new Date(y, m - 3, Math.min(today.getDate(), last));
			return { from: localDay(from), to: localDay(today) };
		}
		case "year":
			return { from: localDay(new Date(y, 0, 1)), to: localDay(today) };
		default:
			return {};
	}
}
