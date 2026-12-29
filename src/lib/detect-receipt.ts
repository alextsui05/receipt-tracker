// Finds a receipt in a small copy of the photo. Receipts are pale paper, so
// this looks for the largest pale patch that doesn't fill the frame and fits
// a four-corner box to its outline. It returns null when nothing looks like
// a receipt, and the crop screen then starts with a box just inside the
// photo's edges.

import {
	orderCorners,
	type Pixels,
	type Point,
	polygonArea,
	type Quad,
} from "#/lib/quad";

/** Long side of the copy the finder looks at. Bigger is slower, not better. */
export const DETECT_SIDE = 480;

export function detectReceipt(img: Pixels): Quad | null {
	const { width: w, height: h } = img;
	if (w < 8 || h < 8) return null;
	const gray = blur(toGray(img), w, h);
	const t = otsu(gray);
	const blob = largestPaleBlob(gray, w, h, t);
	if (!blob) return null;

	const hull = convexHull(blob.outline);
	if (hull.length < 4) return null;
	const quad = largestInscribedQuad(hull);
	const hullArea = Math.abs(polygonArea(hull));
	const quadArea = Math.abs(polygonArea(quad));
	// A receipt's outline is close to a box. A blob that a box covers badly
	// is probably glare or a pale background, not paper.
	if (hullArea === 0 || quadArea / hullArea < 0.85) return null;
	if (quadArea < w * h * 0.05) return null;
	return orderCorners(quad);
}

function toGray({ width, height, data }: Pixels) {
	const g = new Float32Array(width * height);
	for (let i = 0, p = 0; i < g.length; i++, p += 4)
		g[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
	return g;
}

/** Two passes of a 5x5 box blur, which smooths out the printing. */
function blur(src: Float32Array, w: number, h: number) {
	let a = src;
	for (let pass = 0; pass < 2; pass++) {
		a = boxBlur(a, w, h, 2, true);
		a = boxBlur(a, w, h, 2, false);
	}
	return a;
}

function boxBlur(
	src: Float32Array,
	w: number,
	h: number,
	r: number,
	horizontal: boolean,
) {
	const out = new Float32Array(src.length);
	const len = horizontal ? w : h;
	const lines = horizontal ? h : w;
	for (let line = 0; line < lines; line++) {
		const at = (i: number) => {
			const k = Math.min(len - 1, Math.max(0, i));
			return horizontal ? line * w + k : k * w + line;
		};
		let sum = 0;
		for (let i = -r; i <= r; i++) sum += src[at(i)];
		for (let i = 0; i < len; i++) {
			out[at(i)] = sum / (2 * r + 1);
			sum += src[at(i + r + 1)] - src[at(i - r)];
		}
	}
	return out;
}

/** Otsu's threshold: the gray level that best splits dark from pale. */
export function otsu(gray: Float32Array) {
	const hist = new Array<number>(256).fill(0);
	for (const v of gray) hist[Math.min(255, Math.max(0, Math.round(v)))]++;
	const total = gray.length;
	let sumAll = 0;
	for (let i = 0; i < 256; i++) sumAll += i * hist[i];
	let sumB = 0;
	let wB = 0;
	let best = 0;
	let threshold = 127;
	for (let t = 0; t < 256; t++) {
		wB += hist[t];
		if (wB === 0) continue;
		const wF = total - wB;
		if (wF === 0) break;
		sumB += t * hist[t];
		const mB = sumB / wB;
		const mF = (sumAll - sumB) / wF;
		const between = wB * wF * (mB - mF) ** 2;
		if (between > best) {
			best = between;
			threshold = t;
		}
	}
	return threshold;
}

type Blob = { area: number; outline: Point[] };

/**
 * The largest connected patch brighter than `t` that isn't the background.
 * A patch that touches all four edges, or covers nearly the whole photo, is
 * taken to be a pale table rather than the receipt.
 */
function largestPaleBlob(
	gray: Float32Array,
	w: number,
	h: number,
	t: number,
): Blob | null {
	const label = new Int32Array(w * h).fill(-1);
	const stack = new Int32Array(w * h);
	let best: { id: number; area: number } | null = null;
	let id = 0;
	for (let start = 0; start < w * h; start++) {
		if (label[start] !== -1 || gray[start] <= t) continue;
		let top = 0;
		stack[top++] = start;
		label[start] = id;
		let area = 0;
		let edges = 0;
		while (top > 0) {
			const i = stack[--top];
			area++;
			const x = i % w;
			const y = (i - x) / w;
			if (x === 0) edges |= 1;
			if (x === w - 1) edges |= 2;
			if (y === 0) edges |= 4;
			if (y === h - 1) edges |= 8;
			const push = (j: number) => {
				if (label[j] === -1 && gray[j] > t) {
					label[j] = id;
					stack[top++] = j;
				}
			};
			if (x > 0) push(i - 1);
			if (x < w - 1) push(i + 1);
			if (y > 0) push(i - w);
			if (y < h - 1) push(i + w);
		}
		const background = edges === 15 || area > w * h * 0.97;
		if (!background && area > (best?.area ?? 0)) best = { id, area };
		id++;
	}
	if (!best) return null;

	// The left and right ends of each row are enough for the outline's hull.
	const outline: Point[] = [];
	for (let y = 0; y < h; y++) {
		let min = -1;
		let max = -1;
		for (let x = 0; x < w; x++) {
			if (label[y * w + x] === best.id) {
				if (min === -1) min = x;
				max = x;
			}
		}
		if (min !== -1) {
			outline.push({ x: min, y: y + 0.5 }, { x: max + 1, y: y + 0.5 });
		}
	}
	return { area: best.area, outline };
}

/** Andrew's monotone chain. Returns the hull clockwise on screen. */
export function convexHull(points: Point[]): Point[] {
	const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
	if (p.length < 3) return p;
	const cross = (o: Point, a: Point, b: Point) =>
		(a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
	const lower: Point[] = [];
	for (const pt of p) {
		while (
			lower.length >= 2 &&
			cross(lower[lower.length - 2], lower[lower.length - 1], pt) <= 0
		)
			lower.pop();
		lower.push(pt);
	}
	const upper: Point[] = [];
	for (let i = p.length - 1; i >= 0; i--) {
		const pt = p[i];
		while (
			upper.length >= 2 &&
			cross(upper[upper.length - 2], upper[upper.length - 1], pt) <= 0
		)
			upper.pop();
		upper.push(pt);
	}
	return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Four hull corners that enclose as much of the hull as possible. Starts
 * from the corners nearest each diagonal, then moves one corner at a time
 * while that grows the box.
 */
export function largestInscribedQuad(hull: Point[]): Quad {
	const n = hull.length;
	const pick = (score: (p: Point) => number) => {
		let bi = 0;
		for (let i = 1; i < n; i++) if (score(hull[i]) < score(hull[bi])) bi = i;
		return bi;
	};
	let idx = [
		pick((p) => p.x + p.y),
		pick((p) => -(p.x - p.y)),
		pick((p) => -(p.x + p.y)),
		pick((p) => p.x - p.y),
	];
	idx = [...new Set(idx)];
	// Pad with evenly spaced vertices if two diagonals landed on one point.
	for (let k = 0; idx.length < 4 && k < n; k++) {
		const j = Math.floor((k * n) / 4);
		if (!idx.includes(j)) idx.push(j);
	}
	idx.sort((a, b) => a - b);
	const area = (ids: number[]) =>
		Math.abs(polygonArea(ids.map((i) => hull[i])));
	for (let round = 0; round < 20; round++) {
		let changed = false;
		for (let k = 0; k < 4; k++) {
			const prev = idx[(k + 3) % 4];
			const next = idx[(k + 1) % 4];
			let bestJ = idx[k];
			let bestA = area(idx);
			for (let j = (prev + 1) % n; j !== next; j = (j + 1) % n) {
				const trial = [...idx];
				trial[k] = j;
				const a = area(trial);
				if (a > bestA + 1e-9) {
					bestA = a;
					bestJ = j;
				}
			}
			if (bestJ !== idx[k]) {
				idx[k] = bestJ;
				changed = true;
			}
		}
		if (!changed) break;
	}
	return idx.map((i) => hull[i]) as Quad;
}
