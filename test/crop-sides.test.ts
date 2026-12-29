import { describe, expect, it } from "vitest";
import {
	distanceToSegment,
	dragSide,
	isConvex,
	type Point,
	type Quad,
} from "#/lib/quad";

const near = (a: Point, b: Point, tol = 1e-6) => {
	expect(Math.abs(a.x - b.x)).toBeLessThan(tol);
	expect(Math.abs(a.y - b.y)).toBeLessThan(tol);
};

const box: Quad = [
	{ x: 100, y: 100 },
	{ x: 300, y: 100 },
	{ x: 300, y: 400 },
	{ x: 100, y: 400 },
];

describe("dragSide", () => {
	it("moves the top side down and leaves the other corners alone", () => {
		const r = dragSide(box, 0, { x: 0, y: 50 }, 1000, 1000);
		near(r[0], { x: 100, y: 150 });
		near(r[1], { x: 300, y: 150 });
		near(r[2], box[2]);
		near(r[3], box[3]);
	});

	it("ignores the part of the drag that runs along the side", () => {
		const r = dragSide(box, 1, { x: 40, y: 500 }, 1000, 1000);
		near(r[1], { x: 340, y: 100 });
		near(r[2], { x: 340, y: 400 });
	});

	it("slides corners along slanted neighbouring sides", () => {
		// A trapezoid narrower at the top, like a receipt shot at an angle.
		const trap: Quad = [
			{ x: 150, y: 100 },
			{ x: 250, y: 100 },
			{ x: 300, y: 400 },
			{ x: 100, y: 400 },
		];
		const r = dragSide(trap, 0, { x: 0, y: 60 }, 1000, 1000);
		// The top corners stay on the slanted sides, 60 px lower, so the top widens.
		near(r[0], { x: 140, y: 160 });
		near(r[1], { x: 260, y: 160 });
		near(r[2], trap[2]);
		near(r[3], trap[3]);
	});

	it("stops at the photo's edge", () => {
		const r = dragSide(box, 0, { x: 0, y: -500 }, 1000, 1000);
		expect(r[0].y).toBeGreaterThanOrEqual(0);
		expect(r[0].y).toBeLessThan(0.01);
		near(r[0], { x: 100, y: r[0].y });
		near(r[1], { x: 300, y: r[1].y });
	});

	it("doesn't let a side pass the one across from it", () => {
		const r = dragSide(box, 0, { x: 0, y: 900 }, 1000, 1000);
		expect(isConvex(r)).toBe(true);
		expect(r[0].y).toBeLessThan(400);
		expect(r[0].y).toBeGreaterThan(399);
	});

	it("moves a side's corners straight out when a neighbour runs along it", () => {
		// The left side almost continues the top side's line at the top-left corner.
		const q: Quad = [
			{ x: 100, y: 100 },
			{ x: 300, y: 100 },
			{ x: 300, y: 400 },
			{ x: 0, y: 115 },
		];
		const r = dragSide(q, 0, { x: 0, y: -20 }, 1000, 1000);
		near(r[0], { x: 100, y: 80 });
		near(r[1], { x: 300, y: 80 });
	});

	it("works for the left side, whose corners run bottom to top", () => {
		const r = dragSide(box, 3, { x: 30, y: 0 }, 1000, 1000);
		near(r[3], { x: 130, y: 400 });
		near(r[0], { x: 130, y: 100 });
	});
});

describe("distanceToSegment", () => {
	it("measures to the nearest point, ends included", () => {
		const a = { x: 0, y: 0 };
		const b = { x: 10, y: 0 };
		expect(distanceToSegment({ x: 5, y: 3 }, a, b)).toBeCloseTo(3);
		expect(distanceToSegment({ x: 13, y: 4 }, a, b)).toBeCloseTo(5);
	});
});
