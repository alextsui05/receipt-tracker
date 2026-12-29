// Guesses a receipt's purchase date and merchant from its OCR lines. Both are
// only guesses: the receipt view marks a parsed date until it's confirmed, and
// neither replaces a value the user has set.

const MONTHS: Record<string, number> = {
	jan: 1,
	feb: 2,
	mar: 3,
	apr: 4,
	may: 5,
	jun: 6,
	jul: 7,
	aug: 8,
	sep: 9,
	sept: 9,
	oct: 10,
	nov: 11,
	dec: 12,
};
const MONTH_NAME =
	"(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\.?";

type Match = { index: number; y: number; m: number; d: number };

// Each pattern turns a match into year, month and day. Numeric dates with the
// day and month both 12 or under are read month first, as US receipts print.
const PATTERNS: {
	re: RegExp;
	parse: (g: string[]) => [number, number, number];
}[] = [
	// 2026-12-27, 2026/12/27, 2026.12.27
	{
		re: /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g,
		parse: (g) => [+g[1], +g[2], +g[3]],
	},
	// 2026年12月27日
	{
		re: /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g,
		parse: (g) => [+g[1], +g[2], +g[3]],
	},
	// 12/27/26, 12-27-2026, 27/12/2026 (day first when the first part is over 12)
	{
		re: /(?<![\d/.-])(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?![\d/.-])/g,
		parse: (g) => {
			const a = +g[1];
			const b = +g[2];
			const [m, d] = a > 12 && b <= 12 ? [b, a] : [a, b];
			return [fullYear(+g[3]), m, d];
		},
	},
	// Dec 27, 2026 / DEC 27 26
	{
		re: new RegExp(
			`\\b${MONTH_NAME}\\s*(\\d{1,2})(?:st|nd|rd|th)?,?\\s*(\\d{4}|\\d{2})(?!\\d)`,
			"gi",
		),
		parse: (g) => [fullYear(+g[3]), MONTHS[g[1].toLowerCase()], +g[2]],
	},
	// 27 Dec 2026 / 27-DEC-26
	{
		re: new RegExp(
			`(?<!\\d)(\\d{1,2})[\\s-]*${MONTH_NAME}[\\s,-]*(\\d{4}|\\d{2})(?!\\d)`,
			"gi",
		),
		parse: (g) => [fullYear(+g[3]), MONTHS[g[2].toLowerCase()], +g[1]],
	},
];

function fullYear(y: number) {
	return y < 100 ? 2000 + y : y;
}

function isRealDate(y: number, m: number, d: number) {
	if (!m || m < 1 || m > 12 || d < 1 || d > 31) return false;
	const date = new Date(Date.UTC(y, m - 1, d));
	return date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function iso(y: number, m: number, d: number) {
	return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * The first date printed on the receipt, as YYYY-MM-DD, or null. Dates before
 * 2000 or more than a day after `uploadedAt` are skipped as misreads.
 */
export function guessReceiptDate(
	lines: string[],
	uploadedAt: Date,
): string | null {
	const next = new Date(uploadedAt.getTime() + 86_400_000);
	const latest = iso(
		next.getUTCFullYear(),
		next.getUTCMonth() + 1,
		next.getUTCDate(),
	);
	for (const line of lines) {
		const found: Match[] = [];
		for (const { re, parse } of PATTERNS) {
			for (const g of line.matchAll(re)) {
				const [y, m, d] = parse(g as unknown as string[]);
				if (isRealDate(y, m, d)) found.push({ index: g.index ?? 0, y, m, d });
			}
		}
		found.sort((a, b) => a.index - b.index);
		for (const f of found) {
			if (f.y < 2000) continue;
			const value = iso(f.y, f.m, f.d);
			// Both are YYYY-MM-DD, so text order is date order.
			if (value > latest) continue;
			return value;
		}
	}
	return null;
}

const SKIP_MERCHANT =
	/^(welcome|thank|receipt|customer|copy|store|tel|phone|order|sale|date|time|cashier|server|table)\b/i;

/**
 * The store's name, taken from the first few lines: the first one that is
 * mostly letters and isn't a date, phone number, address or greeting.
 */
export function guessMerchant(lines: string[]): string | null {
	for (const raw of lines.slice(0, 6)) {
		const line = raw.trim().replace(/\s+/g, " ");
		const letters = line.match(/\p{L}/gu)?.length ?? 0;
		if (letters < 2) continue;
		if (letters / line.replace(/\s/g, "").length < 0.5) continue;
		if (SKIP_MERCHANT.test(line)) continue;
		if (/^\d/.test(line)) continue; // street addresses start with a number
		if (/https?:|www\.|\.com\b|@/i.test(line)) continue;
		if (guessReceiptDate([line], new Date(8.64e15))) continue;
		return line.slice(0, 80);
	}
	return null;
}
