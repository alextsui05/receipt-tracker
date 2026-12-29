import { describe, expect, it } from "vitest";
import {
	convexHull,
	detectReceipt,
	largestInscribedQuad,
} from "#/lib/detect-receipt";
import {
	applyHomography,
	fullQuad,
	insetQuad,
	isConvex,
	orderCorners,
	outputSize,
	type Pixels,
	type Point,
	type Quad,
	rectToQuad,
	rotateQuadClockwise,
	warpPerspective,
} from "#/lib/quad";

const near = (a: Point, b: Point, tol = 1e-6) => {
	expect(Math.abs(a.x - b.x)).toBeLessThan(tol);
	expect(Math.abs(a.y - b.y)).toBeLessThan(tol);
};

/** A dark w x h image with a pale filled polygon. */
function picture(w: number, h: number, poly: Point[], bg = 60, fg = 235) {
	const data = new Uint8ClampedArray(w * h * 4);
	const inside = (x: number, y: number) => {
		let c = false;
		for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
			const a = poly[i];
			const b = poly[j];
			if (
				a.y > y !== b.y > y &&
				x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x
			)
				c = !c;
		}
		return c;
	};
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const v = inside(x + 0.5, y + 0.5) ? fg : bg;
			const i = (y * w + x) * 4;
			data[i] = data[i + 1] = data[i + 2] = v;
			data[i + 3] = 255;
		}
	return { width: w, height: h, data } satisfies Pixels;
}

describe("orderCorners", () => {
	it("puts corners in top-left, top-right, bottom-right, bottom-left order", () => {
		const q = orderCorners([
			{ x: 90, y: 95 },
			{ x: 10, y: 5 },
			{ x: 5, y: 100 },
			{ x: 100, y: 0 },
		]);
		expect(q).toEqual([
			{ x: 10, y: 5 },
			{ x: 100, y: 0 },
			{ x: 90, y: 95 },
			{ x: 5, y: 100 },
		]);
	});
});

describe("isConvex", () => {
	it("accepts a box and rejects crossed corners", () => {
		expect(isConvex(insetQuad(100, 200))).toBe(true);
		const [tl, tr, br, bl] = insetQuad(100, 200);
		expect(isConvex([tl, br, tr, bl])).toBe(false);
	});
});

describe("outputSize", () => {
	it("uses the longer opposite edges", () => {
		const q: Quad = [
			{ x: 0, y: 0 },
			{ x: 100, y: 10 },
			{ x: 110, y: 300 },
			{ x: 0, y: 280 },
		];
		const { width, height } = outputSize(q);
		expect(width).toBe(Math.round(Math.hypot(110, 20)));
		expect(height).toBe(Math.round(Math.hypot(10, 290)));
	});

	it("caps the width at 1200 px and keeps the shape", () => {
		const { width, height } = outputSize(fullQuad(3000, 6000));
		expect(width).toBe(1200);
		expect(height).toBe(2400);
	});

	it("caps the short side when the box is sideways", () => {
		const { width, height } = outputSize(fullQuad(6000, 3000));
		expect(width).toBe(2400);
		expect(height).toBe(1200);
	});

	it("caps a long receipt at 4000 px tall, narrower than 1200", () => {
		const { width, height } = outputSize(fullQuad(1000, 8000));
		expect(height).toBe(4000);
		expect(width).toBe(500);
	});

	it("never enlarges a small crop", () => {
		const { width, height } = outputSize(fullQuad(800, 1500));
		expect(width).toBe(800);
		expect(height).toBe(1500);
	});
});

describe("rectToQuad", () => {
	it("maps the rectangle's corners onto the box", () => {
		const q: Quad = [
			{ x: 12, y: 30 },
			{ x: 210, y: 8 },
			{ x: 240, y: 400 },
			{ x: 0, y: 380 },
		];
		const h = rectToQuad(50, 100, q);
		near(applyHomography(h, { x: 0, y: 0 }), q[0]);
		near(applyHomography(h, { x: 50, y: 0 }), q[1]);
		near(applyHomography(h, { x: 50, y: 100 }), q[2]);
		near(applyHomography(h, { x: 0, y: 100 }), q[3]);
	});
});

describe("rotateQuadClockwise", () => {
	it("moves the box with the photo and keeps corner order", () => {
		// A box in the top-left of a 100 x 50 photo ends up top-right of the
		// 50 x 100 turned photo.
		const q: Quad = [
			{ x: 10, y: 5 },
			{ x: 40, y: 5 },
			{ x: 40, y: 20 },
			{ x: 10, y: 20 },
		];
		expect(rotateQuadClockwise(q, 100, 50)).toEqual([
			{ x: 30, y: 10 },
			{ x: 45, y: 10 },
			{ x: 45, y: 40 },
			{ x: 30, y: 40 },
		]);
	});
});

describe("warpPerspective", () => {
	it("copies a straight crop pixel for pixel", () => {
		const src = picture(20, 20, [
			{ x: 5, y: 5 },
			{ x: 15, y: 5 },
			{ x: 15, y: 15 },
			{ x: 5, y: 15 },
		]);
		const out = warpPerspective(
			src,
			[
				{ x: 5, y: 5 },
				{ x: 15, y: 5 },
				{ x: 15, y: 15 },
				{ x: 5, y: 15 },
			],
			10,
			10,
		);
		expect(out.width).toBe(10);
		expect([...new Set(out.data)].sort()).toEqual([235, 255]);
	});

	it("straightens a tilted pale card into a pale rectangle", () => {
		const card: Quad = [
			{ x: 30, y: 20 },
			{ x: 150, y: 40 },
			{ x: 130, y: 260 },
			{ x: 10, y: 230 },
		];
		const src = picture(180, 280, card);
		const { width, height } = outputSize(card);
		const out = warpPerspective(src, card, width, height);
		// Sample well inside the edges: everything there is paper.
		for (const [fx, fy] of [
			[0.1, 0.1],
			[0.9, 0.1],
			[0.5, 0.5],
			[0.9, 0.9],
			[0.1, 0.9],
		]) {
			const i = (Math.floor(fy * height) * width + Math.floor(fx * width)) * 4;
			expect(out.data[i]).toBeGreaterThan(220);
		}
	});
});

describe("convexHull and largestInscribedQuad", () => {
	it("find a rectangle's corners among its edge points", () => {
		const pts: Point[] = [];
		for (let x = 0; x <= 10; x++) pts.push({ x, y: 0 }, { x, y: 20 });
		for (let y = 0; y <= 20; y++) pts.push({ x: 0, y }, { x: 10, y });
		pts.push({ x: 5, y: 10 });
		const hull = convexHull(pts);
		expect(hull).toHaveLength(4);
		expect(orderCorners(largestInscribedQuad(hull))).toEqual([
			{ x: 0, y: 0 },
			{ x: 10, y: 0 },
			{ x: 10, y: 20 },
			{ x: 0, y: 20 },
		]);
	});
});

describe("detectReceipt", () => {
	it("finds a tilted receipt on a dark table", () => {
		const receipt: Quad = [
			{ x: 150, y: 40 },
			{ x: 330, y: 70 },
			{ x: 290, y: 450 },
			{ x: 100, y: 420 },
		];
		const q = detectReceipt(picture(400, 480, receipt));
		expect(q).not.toBeNull();
		q?.forEach((p, i) => {
			expect(Math.hypot(p.x - receipt[i].x, p.y - receipt[i].y)).toBeLessThan(
				8,
			);
		});
	});

	it("finds a receipt that runs off the top and bottom of the photo", () => {
		const receipt: Quad = [
			{ x: 100, y: 0 },
			{ x: 260, y: 0 },
			{ x: 260, y: 480 },
			{ x: 100, y: 480 },
		];
		const q = detectReceipt(picture(360, 480, receipt));
		expect(q).not.toBeNull();
		expect(Math.abs((q?.[0].x ?? 0) - 100)).toBeLessThan(6);
		expect(Math.abs((q?.[1].x ?? 0) - 260)).toBeLessThan(6);
	});

	it("gives up on a photo with no receipt in it", () => {
		const flat = picture(200, 300, [], 128, 128);
		expect(detectReceipt(flat)).toBeNull();
	});

	it("gives up when the pale patch fills the frame", () => {
		const all = picture(200, 300, [
			{ x: 0, y: 0 },
			{ x: 200, y: 0 },
			{ x: 200, y: 300 },
			{ x: 0, y: 300 },
		]);
		expect(detectReceipt(all)).toBeNull();
	});

	it("gives up on a round pale patch", () => {
		const circle: Point[] = [];
		for (let a = 0; a < Math.PI * 2; a += 0.1)
			circle.push({ x: 100 + 70 * Math.cos(a), y: 150 + 70 * Math.sin(a) });
		expect(detectReceipt(picture(200, 300, circle))).toBeNull();
	});
});
