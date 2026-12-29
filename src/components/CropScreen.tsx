import { useCallback, useEffect, useRef, useState } from "react";
import {
	cropPhoto,
	findCorners,
	loadPhoto,
	rotateClockwise,
	shrink,
} from "#/lib/capture";
import {
	clampQuad,
	fullQuad,
	isConvex,
	orderCorners,
	type Point,
	type Quad,
	rotateQuadClockwise,
} from "#/lib/quad";

/** Long side of the copy shown on screen. */
const DISPLAY_SIDE = 1400;
/** How close, in screen pixels, a touch has to be to grab a corner. */
const GRAB_RADIUS = 44;
const LOUPE_SIZE = 128;
const LOUPE_ZOOM = 3;

type Loaded = {
	/** The photo, upright, at full size. Corners are in its pixels. */
	source: HTMLCanvasElement;
	display: string;
	detected: Quad;
	found: boolean;
};

export type CropResult = { photo: Blob; thumb: Blob };

export function CropScreen({
	file,
	position,
	onAccept,
	onRetake,
	onCancel,
}: {
	file: File;
	/** "1 of 3" when several photos were picked. */
	position?: string;
	onAccept: (r: CropResult) => Promise<void>;
	onRetake: () => void;
	onCancel: () => void;
}) {
	const [loaded, setLoaded] = useState<Loaded | null>(null);
	const [quad, setQuad] = useState<Quad | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<"rotating" | "saving" | null>(null);
	const [dragging, setDragging] = useState<number | null>(null);
	const svg = useRef<SVGSVGElement>(null);
	const loupe = useRef<HTMLCanvasElement>(null);
	const grab = useRef<{ corner: number; offset: Point } | null>(null);
	const stage = useRef<HTMLDivElement>(null);
	/** Room for the photo on screen, measured so the photo fits it exactly. */
	const [room, setRoom] = useState({ width: 0, height: 0 });

	const show = useCallback((source: HTMLCanvasElement) => {
		const { quad: detected, found } = findCorners(source);
		const display = shrink(source, DISPLAY_SIDE).canvas.toDataURL(
			"image/jpeg",
			0.85,
		);
		setLoaded({ source, display, detected, found });
		return detected;
	}, []);

	useEffect(() => {
		let cancelled = false;
		setLoaded(null);
		setQuad(null);
		setError(null);
		loadPhoto(file)
			.then((source) => {
				if (cancelled) return;
				setQuad(show(source));
			})
			.catch((err) => {
				if (!cancelled)
					setError(err instanceof Error ? err.message : "Couldn't open it.");
			});
		return () => {
			cancelled = true;
		};
	}, [file, show]);

	const width = loaded?.source.width ?? 1;
	const height = loaded?.source.height ?? 1;

	useEffect(() => {
		const el = stage.current;
		if (!el) return;
		const measure = () => {
			const cs = getComputedStyle(el);
			setRoom({
				width:
					el.clientWidth -
					Number.parseFloat(cs.paddingLeft) -
					Number.parseFloat(cs.paddingRight),
				height:
					el.clientHeight -
					Number.parseFloat(cs.paddingTop) -
					Number.parseFloat(cs.paddingBottom),
			});
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	// The photo's on-screen size: as large as fits, keeping its shape.
	const fit = Math.min(room.width / width, room.height / height) || 0;
	const shown = { width: width * fit, height: height * fit };

	/** Photo pixels per screen pixel, for sizing the handles. */
	function unitsPerPixel() {
		return shown.width ? width / shown.width : 1;
	}

	function toPhoto(e: React.PointerEvent): Point {
		const rect = svg.current?.getBoundingClientRect();
		if (!rect) return { x: 0, y: 0 };
		return {
			x: ((e.clientX - rect.left) / rect.width) * width,
			y: ((e.clientY - rect.top) / rect.height) * height,
		};
	}

	function drawLoupe(at: Point) {
		const c = loupe.current;
		if (!c || !loaded) return;
		const ctx = c.getContext("2d");
		if (!ctx) return;
		const dpr = window.devicePixelRatio || 1;
		c.width = LOUPE_SIZE * dpr;
		c.height = LOUPE_SIZE * dpr;
		// Show the area around the corner at LOUPE_ZOOM times its on-screen size.
		const span = (LOUPE_SIZE * unitsPerPixel()) / LOUPE_ZOOM;
		ctx.fillStyle = "#000";
		ctx.fillRect(0, 0, c.width, c.height);
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(
			loaded.source,
			at.x - span / 2,
			at.y - span / 2,
			span,
			span,
			0,
			0,
			c.width,
			c.height,
		);
		ctx.strokeStyle = "#22d3ee";
		ctx.lineWidth = 1.5 * dpr;
		ctx.beginPath();
		ctx.moveTo(c.width / 2, 0);
		ctx.lineTo(c.width / 2, c.height);
		ctx.moveTo(0, c.height / 2);
		ctx.lineTo(c.width, c.height / 2);
		ctx.stroke();
	}

	function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
		if (!quad || busy) return;
		const p = toPhoto(e);
		const reach = GRAB_RADIUS * unitsPerPixel();
		let best = -1;
		let bestD = reach;
		quad.forEach((c, i) => {
			const d = Math.hypot(c.x - p.x, c.y - p.y);
			if (d <= bestD) {
				best = i;
				bestD = d;
			}
		});
		if (best === -1) return;
		e.currentTarget.setPointerCapture(e.pointerId);
		// Keep the corner where it was relative to the finger, so it doesn't
		// jump under the fingertip.
		grab.current = {
			corner: best,
			offset: { x: quad[best].x - p.x, y: quad[best].y - p.y },
		};
		setDragging(best);
		requestAnimationFrame(() => drawLoupe(quad[best]));
	}

	function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
		const g = grab.current;
		if (!g || !quad) return;
		const p = toPhoto(e);
		const next = [...quad] as Quad;
		next[g.corner] = { x: p.x + g.offset.x, y: p.y + g.offset.y };
		const clamped = clampQuad(next, width, height);
		setQuad(clamped);
		drawLoupe(clamped[g.corner]);
	}

	function onPointerUp() {
		grab.current = null;
		setDragging(null);
	}

	async function rotate() {
		if (!loaded || !quad) return;
		setBusy("rotating");
		// Let the button show its state before the canvas work blocks.
		await new Promise((r) => setTimeout(r, 20));
		try {
			const turned = rotateClockwise(loaded.source);
			const nextQuad = rotateQuadClockwise(quad, width, height);
			const detected = rotateQuadClockwise(loaded.detected, width, height);
			loaded.source.width = loaded.source.height = 0;
			setLoaded({
				source: turned,
				display: shrink(turned, DISPLAY_SIDE).canvas.toDataURL(
					"image/jpeg",
					0.85,
				),
				detected,
				found: loaded.found,
			});
			setQuad(nextQuad);
		} finally {
			setBusy(null);
		}
	}

	async function accept() {
		if (!loaded || !quad) return;
		setBusy("saving");
		setError(null);
		await new Promise((r) => setTimeout(r, 20));
		try {
			const { photo, thumb } = await cropPhoto(loaded.source, quad);
			await onAccept({ photo, thumb });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't save it.");
			setBusy(null);
		}
	}

	const convex = quad ? isConvex(orderCorners(quad)) : false;
	const u = unitsPerPixel();
	const points = quad?.map((p) => `${p.x},${p.y}`).join(" ");
	// Put the magnifier in the corner of the screen away from the finger.
	const loupeLeft =
		dragging === null ? true : quad ? quad[dragging].x > width / 2 : true;

	return (
		<div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
			<header className="flex items-center justify-between px-4 py-3">
				<p className="text-sm">
					Fit the corners to the receipt
					{position && <span className="ml-2 text-gray-400">{position}</span>}
				</p>
				<button
					type="button"
					className="text-sm text-gray-300 underline"
					onClick={onCancel}
					disabled={busy === "saving"}
				>
					Cancel
				</button>
			</header>

			<div
				ref={stage}
				className="relative flex min-h-0 flex-1 items-center justify-center px-3 py-2"
			>
				{!loaded && !error && <p className="text-gray-400">Opening photo…</p>}
				{loaded && quad && fit > 0 && (
					<div className="relative" style={shown}>
						<img
							src={loaded.display}
							alt="Your receipt"
							className="block h-full w-full select-none"
							draggable={false}
						/>
						<svg
							ref={svg}
							viewBox={`0 0 ${width} ${height}`}
							className="absolute inset-0 h-full w-full"
							style={{ touchAction: "none" }}
							onPointerDown={onPointerDown}
							onPointerMove={onPointerMove}
							onPointerUp={onPointerUp}
							onPointerCancel={onPointerUp}
							role="application"
							aria-label="Drag the four corners onto the receipt's corners"
						>
							<defs>
								<mask id="crop-outside">
									<rect width={width} height={height} fill="white" />
									<polygon points={points} fill="black" />
								</mask>
							</defs>
							<rect
								width={width}
								height={height}
								fill="black"
								fillOpacity={0.45}
								mask="url(#crop-outside)"
							/>
							<polygon
								points={points}
								fill="none"
								stroke={convex ? "#22d3ee" : "#f87171"}
								strokeWidth={2 * u}
							/>
							{quad.map((p, i) => (
								<circle
									// biome-ignore lint/suspicious/noArrayIndexKey: corners are fixed slots
									key={i}
									cx={p.x}
									cy={p.y}
									r={(dragging === i ? 14 : 11) * u}
									fill={dragging === i ? "#22d3ee" : "white"}
									fillOpacity={0.9}
									stroke="#0e7490"
									strokeWidth={2 * u}
								/>
							))}
						</svg>
					</div>
				)}
				<canvas
					ref={loupe}
					className={`pointer-events-none absolute top-2 rounded-full border-2 border-cyan-400 ${
						dragging === null ? "hidden" : ""
					} ${loupeLeft ? "left-2" : "right-2"}`}
					style={{ width: LOUPE_SIZE, height: LOUPE_SIZE }}
				/>
			</div>

			<div className="px-4 pb-1 text-center text-xs text-gray-400">
				{error ? (
					<span className="text-red-400">{error}</span>
				) : !convex && quad ? (
					<span className="text-red-400">
						The corners cross. Drag them back into a box.
					</span>
				) : loaded && !loaded.found ? (
					"I couldn't find the receipt's edges, so drag the corners onto it."
				) : (
					"Drag a corner to move it."
				)}
			</div>

			<footer className="grid grid-cols-5 gap-2 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-xs">
				<button
					type="button"
					className="rounded bg-gray-800 px-1 py-3"
					onClick={onRetake}
					disabled={busy !== null}
				>
					Retake
				</button>
				<button
					type="button"
					className="rounded bg-gray-800 px-1 py-3"
					onClick={rotate}
					disabled={!loaded || busy !== null}
				>
					{busy === "rotating" ? "Turning…" : "Rotate 90°"}
				</button>
				<button
					type="button"
					className="rounded bg-gray-800 px-1 py-3"
					onClick={() => setQuad(fullQuad(width, height))}
					disabled={!loaded || busy !== null}
				>
					Whole photo
				</button>
				<button
					type="button"
					className="rounded bg-gray-800 px-1 py-3"
					onClick={() => loaded && setQuad(loaded.detected)}
					disabled={!loaded || busy !== null}
				>
					Reset
				</button>
				<button
					type="button"
					className="rounded bg-cyan-500 px-1 py-3 font-semibold text-black disabled:opacity-50"
					onClick={accept}
					disabled={!loaded || !convex || busy !== null}
				>
					{busy === "saving" ? "Saving…" : "Accept"}
				</button>
			</footer>
		</div>
	);
}
