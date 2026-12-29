// Browser-only helpers for the crop screen: decode the photo upright, make
// small copies, turn it, and straighten and encode the crop.

import { DETECT_SIDE, detectReceipt } from "#/lib/detect-receipt";
import {
	insetQuad,
	orderCorners,
	outputSize,
	type Quad,
	scaleQuad,
	warpPerspective,
} from "#/lib/quad";

/**
 * Largest photo kept in memory, in pixels. Safari won't draw a canvas
 * bigger than about 16.7 million pixels, and the upload is capped at
 * 1200 px wide and 4000 px tall anyway.
 */
const MAX_SOURCE_PIXELS = 16_000_000;
export const THUMB_SIDE = 400;

function canvas(width: number, height: number) {
	const c = document.createElement("canvas");
	c.width = width;
	c.height = height;
	return c;
}

function context(c: HTMLCanvasElement) {
	const ctx = c.getContext("2d", { willReadFrequently: false });
	if (!ctx) throw new Error("This browser can't edit photos.");
	return ctx;
}

/**
 * Decodes the photo into a canvas, upright. Browsers apply the photo's EXIF
 * orientation when they draw an <img>, so a phone photo taken sideways comes
 * out the way the phone showed it, and the canvas keeps no EXIF at all.
 */
export async function loadPhoto(file: Blob): Promise<HTMLCanvasElement> {
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.decoding = "async";
		img.src = url;
		try {
			await img.decode();
		} catch {
			throw new Error("This photo couldn't be opened.");
		}
		const w = img.naturalWidth;
		const h = img.naturalHeight;
		const s = Math.min(1, Math.sqrt(MAX_SOURCE_PIXELS / (w * h)));
		const c = canvas(Math.round(w * s), Math.round(h * s));
		context(c).drawImage(img, 0, 0, c.width, c.height);
		return c;
	} finally {
		URL.revokeObjectURL(url);
	}
}

/** A copy whose long side is at most `side`. */
export function shrink(src: HTMLCanvasElement, side: number) {
	const s = Math.min(1, side / Math.max(src.width, src.height));
	const c = canvas(
		Math.max(1, Math.round(src.width * s)),
		Math.max(1, Math.round(src.height * s)),
	);
	const ctx = context(c);
	ctx.imageSmoothingQuality = "high";
	ctx.drawImage(src, 0, 0, c.width, c.height);
	return { canvas: c, scale: s };
}

/** The photo turned 90° clockwise. */
export function rotateClockwise(src: HTMLCanvasElement) {
	const c = canvas(src.height, src.width);
	const ctx = context(c);
	ctx.translate(c.width, 0);
	ctx.rotate(Math.PI / 2);
	ctx.drawImage(src, 0, 0);
	return c;
}

/**
 * Looks for the receipt and returns its corners in the photo's own pixels,
 * or a box just inside the edges when it can't find one.
 */
export function findCorners(src: HTMLCanvasElement): {
	quad: Quad;
	found: boolean;
} {
	try {
		const { canvas: small, scale } = shrink(src, DETECT_SIDE);
		const px = context(small).getImageData(0, 0, small.width, small.height);
		const q = detectReceipt(px);
		if (q) return { quad: scaleQuad(q, 1 / scale), found: true };
	} catch {
		// Fall through to the inset box.
	}
	return { quad: insetQuad(src.width, src.height), found: false };
}

function toBlob(c: HTMLCanvasElement, quality: number) {
	return new Promise<Blob>((resolve, reject) =>
		c.toBlob(
			(b) => (b ? resolve(b) : reject(new Error("Couldn't save the crop."))),
			"image/jpeg",
			quality,
		),
	);
}

/**
 * Straightens the box into an upright JPEG (at most 1200 px wide and 4000 px
 * tall) and
 * a 400 px thumbnail. Only these two leave the phone.
 */
export async function cropPhoto(src: HTMLCanvasElement, corners: Quad) {
	const quad = orderCorners(corners);
	const { width, height } = outputSize(quad);
	const pixels = context(src).getImageData(0, 0, src.width, src.height);
	const warped = warpPerspective(pixels, quad, width, height);
	const out = canvas(width, height);
	context(out).putImageData(new ImageData(warped.data, width, height), 0, 0);
	let photo = await toBlob(out, 0.9);
	if (photo.size > 9 * 1024 * 1024) photo = await toBlob(out, 0.75);
	const thumb = await toBlob(shrink(out, THUMB_SIDE).canvas, 0.8);
	out.width = out.height = 0;
	return { photo, thumb, width, height };
}
