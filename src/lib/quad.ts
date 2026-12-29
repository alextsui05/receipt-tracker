// Geometry for the crop screen: four-corner boxes, perspective mapping and
// rotation. Pure functions, so they run in tests as well as the browser.

export type Point = { x: number; y: number };
/** Corners in order: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point];

/**
 * Widest the straightened photo gets: for an upright receipt, its width.
 * Capping the short side instead of the long one keeps long receipts as
 * sharp as short ones, and still works if the box was left sideways.
 */
export const MAX_OUTPUT_SHORT_SIDE = 1200;
/**
 * Tallest the straightened photo gets. paddleocr-app shrinks any image
 * whose long side is over its OCR_MAX_SIDE (4000 by default) before
 * reading it, so a longer upload would only be shrunk there instead.
 */
export const MAX_OUTPUT_LONG_SIDE = 4000;

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** A box just inside the photo's edges, used when no receipt is found. */
export function insetQuad(width: number, height: number, inset = 0.05): Quad {
	const dx = width * inset;
	const dy = height * inset;
	return [
		{ x: dx, y: dy },
		{ x: width - dx, y: dy },
		{ x: width - dx, y: height - dy },
		{ x: dx, y: height - dy },
	];
}

/** The whole photo, edge to edge. */
export function fullQuad(width: number, height: number): Quad {
	return insetQuad(width, height, 0);
}

/**
 * Puts four points in top-left, top-right, bottom-right, bottom-left order,
 * whichever order they were dragged into.
 */
export function orderCorners(points: Point[]): Quad {
	const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
	const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
	// With y pointing down, increasing angle runs clockwise on screen.
	const sorted = [...points].sort(
		(a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
	);
	let start = 0;
	for (let i = 1; i < sorted.length; i++) {
		if (sorted[i].x + sorted[i].y < sorted[start].x + sorted[start].y)
			start = i;
	}
	const q = [0, 1, 2, 3].map((i) => sorted[(start + i) % 4]);
	return q as Quad;
}

/** Signed area (positive for clockwise on screen). */
export function polygonArea(points: Point[]) {
	let a = 0;
	for (let i = 0; i < points.length; i++) {
		const p = points[i];
		const q = points[(i + 1) % points.length];
		a += p.x * q.y - q.x * p.y;
	}
	return a / 2;
}

/** True when the box has no dent or crossing, so it can be straightened. */
export function isConvex(q: Quad) {
	let sign = 0;
	for (let i = 0; i < 4; i++) {
		const a = q[i];
		const b = q[(i + 1) % 4];
		const c = q[(i + 2) % 4];
		const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
		if (Math.abs(cross) < 1e-9) return false;
		const s = Math.sign(cross);
		if (sign === 0) sign = s;
		else if (s !== sign) return false;
	}
	return true;
}

/**
 * Size of the straightened crop: the longer of each pair of opposite edges,
 * scaled down (never up) so the short side is at most `maxShort` and the
 * long side at most `maxLong`. A very long, narrow receipt hits `maxLong`
 * first and comes out narrower than `maxShort`.
 */
export function outputSize(
	q: Quad,
	maxShort = MAX_OUTPUT_SHORT_SIDE,
	maxLong = MAX_OUTPUT_LONG_SIDE,
) {
	const [tl, tr, br, bl] = q;
	let w = Math.max(dist(tl, tr), dist(bl, br));
	let h = Math.max(dist(tl, bl), dist(tr, br));
	const scale = Math.min(
		1,
		maxShort / Math.min(w, h),
		maxLong / Math.max(w, h),
	);
	w = Math.max(1, Math.round(w * scale));
	h = Math.max(1, Math.round(h * scale));
	return { width: w, height: h };
}

/** Moves each corner into the photo. */
export function clampQuad(q: Quad, width: number, height: number): Quad {
	return q.map((p) => ({
		x: Math.min(width, Math.max(0, p.x)),
		y: Math.min(height, Math.max(0, p.y)),
	})) as Quad;
}

/**
 * Below this sine of the angle between a side and its neighbour, the
 * neighbour is treated as running along the side, and the corner moves
 * straight out instead of sliding along it (which would shoot it off).
 */
const MIN_SLIDE_SINE = 0.2;

/**
 * Moves side `side` (from corner `side` to the next corner) by the part of
 * `offset` that points across it, keeping the side's angle. Each of its two
 * corners slides along its other side, the way the edge of a page moves when
 * you push it, so the neighbouring sides keep their angles too. The move is
 * cut short where a corner would leave the photo or the box would fold over.
 */
export function dragSide(
	q: Quad,
	side: number,
	offset: Point,
	width: number,
	height: number,
): Quad {
	const ia = side % 4;
	const ib = (side + 1) % 4;
	const a = q[ia];
	const b = q[ib];
	const len = dist(a, b);
	if (len < 1e-9) return q;
	const d = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
	const n = { x: -d.y, y: d.x };
	const full = offset.x * n.x + offset.y * n.y;

	/** Where corner `p` goes when the side moves `s` across, sliding toward or away from `from`. */
	const slide = (p: Point, from: Point, s: number): Point => {
		const along = { x: p.x - from.x, y: p.y - from.y };
		const l = Math.hypot(along.x, along.y);
		if (l > 1e-9) {
			// How far `along` reaches across the side, per unit length.
			const across = (along.x * n.x + along.y * n.y) / l;
			if (Math.abs(across) >= MIN_SLIDE_SINE) {
				const k = s / across;
				return { x: p.x + (along.x / l) * k, y: p.y + (along.y / l) * k };
			}
		}
		return { x: p.x + n.x * s, y: p.y + n.y * s };
	};

	const moved = (s: number): Quad => {
		const next = [...q] as Quad;
		next[ia] = slide(a, q[(side + 3) % 4], s);
		next[ib] = slide(b, q[(side + 2) % 4], s);
		return next;
	};
	const inside = (p: Point) =>
		p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height;
	const turn = Math.sign(polygonArea(q));
	// Convex and still turning the same way, so the side hasn't been pushed
	// through the one across from it.
	const ok = (r: Quad) =>
		isConvex(r) && Math.sign(polygonArea(r)) === turn && r.every(inside);

	const result = moved(full);
	if (ok(result)) return result;
	// A box that was already folded or outside can't be kept valid, so just
	// keep its corners in the photo.
	if (!ok(q)) return clampQuad(result, width, height);
	// Go as far as the move can while the box stays valid.
	let lo = 0;
	let hi = full;
	for (let i = 0; i < 30; i++) {
		const mid = (lo + hi) / 2;
		if (ok(moved(mid))) lo = mid;
		else hi = mid;
	}
	return moved(lo);
}

/** Distance from `p` to the segment from `a` to `b`. */
export function distanceToSegment(p: Point, a: Point, b: Point) {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const l2 = dx * dx + dy * dy;
	const t =
		l2 === 0
			? 0
			: Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
	return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function scaleQuad(q: Quad, s: number): Quad {
	return q.map((p) => ({ x: p.x * s, y: p.y * s })) as Quad;
}

/**
 * Where a box lands after the photo turns 90° clockwise. The photo was
 * `width` wide before turning. Corners are re-ordered for the new top-left.
 */
export function rotateQuadClockwise(q: Quad, _width: number, height: number) {
	return orderCorners(q.map((p) => ({ x: height - p.y, y: p.x })));
}

/** 3x3 homography, row-major, with the last entry fixed at 1. */
export type Homography = [
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
	number,
];

/**
 * The homography that maps the rectangle (0,0)-(width,height) onto the box,
 * so each pixel of the straightened crop can look up where it came from.
 */
export function rectToQuad(width: number, height: number, q: Quad): Homography {
	const src: Point[] = [
		{ x: 0, y: 0 },
		{ x: width, y: 0 },
		{ x: width, y: height },
		{ x: 0, y: height },
	];
	// Eight equations, eight unknowns (h0..h7, h8 = 1).
	const a: number[][] = [];
	for (let i = 0; i < 4; i++) {
		const { x, y } = src[i];
		const { x: u, y: v } = q[i];
		a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
		a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
	}
	const h = solve(a);
	return [...h, 1] as Homography;
}

export function applyHomography(h: Homography, p: Point): Point {
	const w = h[6] * p.x + h[7] * p.y + h[8];
	return {
		x: (h[0] * p.x + h[1] * p.y + h[2]) / w,
		y: (h[3] * p.x + h[4] * p.y + h[5]) / w,
	};
}

/** Gaussian elimination with partial pivoting on an augmented matrix. */
function solve(m: number[][]): number[] {
	const n = m.length;
	for (let col = 0; col < n; col++) {
		let pivot = col;
		for (let r = col + 1; r < n; r++)
			if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
		if (Math.abs(m[pivot][col]) < 1e-12)
			throw new Error("The corners don't make a box.");
		[m[col], m[pivot]] = [m[pivot], m[col]];
		for (let r = 0; r < n; r++) {
			if (r === col) continue;
			const f = m[r][col] / m[col][col];
			if (f === 0) continue;
			for (let c = col; c <= n; c++) m[r][c] -= f * m[col][c];
		}
	}
	return m.map((row, i) => row[n] / row[i]);
}

export type Pixels = {
	width: number;
	height: number;
	data: Uint8ClampedArray<ArrayBuffer>;
};

/**
 * Straightens the box into a `width` x `height` image with bilinear
 * sampling. Pixels whose source falls outside the photo come out white.
 */
export function warpPerspective(
	src: Pixels,
	q: Quad,
	width: number,
	height: number,
): Pixels {
	const h = rectToQuad(width, height, q);
	const out = new Uint8ClampedArray(width * height * 4);
	const sw = src.width;
	const sh = src.height;
	const s = src.data;
	let o = 0;
	for (let y = 0; y < height; y++) {
		const py = y + 0.5;
		// Row terms of the homography, so the inner loop only adds.
		let nx = h[0] * 0.5 + h[1] * py + h[2];
		let ny = h[3] * 0.5 + h[4] * py + h[5];
		let nw = h[6] * 0.5 + h[7] * py + h[8];
		for (let x = 0; x < width; x++) {
			const fx = nx / nw - 0.5;
			const fy = ny / nw - 0.5;
			nx += h[0];
			ny += h[3];
			nw += h[6];
			if (fx < -0.5 || fy < -0.5 || fx > sw - 0.5 || fy > sh - 0.5) {
				out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 255;
				o += 4;
				continue;
			}
			const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)));
			const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
			const x1 = Math.min(sw - 1, x0 + 1);
			const y1 = Math.min(sh - 1, y0 + 1);
			const ax = Math.min(1, Math.max(0, fx - x0));
			const ay = Math.min(1, Math.max(0, fy - y0));
			const i00 = (y0 * sw + x0) * 4;
			const i10 = (y0 * sw + x1) * 4;
			const i01 = (y1 * sw + x0) * 4;
			const i11 = (y1 * sw + x1) * 4;
			for (let c = 0; c < 3; c++) {
				const top = s[i00 + c] + (s[i10 + c] - s[i00 + c]) * ax;
				const bottom = s[i01 + c] + (s[i11 + c] - s[i01 + c]) * ax;
				out[o + c] = top + (bottom - top) * ay;
			}
			out[o + 3] = 255;
			o += 4;
		}
	}
	return { width, height, data: out };
}
