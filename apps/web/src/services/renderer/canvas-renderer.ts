import type { FrameRate } from "magnetcut-wasm";
import type { AnyBaseNode } from "./nodes/base-node";
import { createCanvasSurface } from "./canvas-utils";
import type { FilterPasses } from "@/export/filters";
import { buildFrameDescriptor } from "./compositor/frame-descriptor";
import { wasmCompositor } from "./compositor/wasm-compositor";
import { resolveRenderTree } from "./resolve";
import {
	measureSpanAsync,
	measureSpanSync,
	onRenderPerfFrameComplete,
} from "@/diagnostics/render-perf";

export type CanvasRendererParams = {
	width: number;
	height: number;
	fps: FrameRate;
	/** The preview's: what it draws is shown, also after frames drawn for others. */
	isPreview?: boolean;
};

export class CanvasRenderer {
	canvas: OffscreenCanvas;
	context: OffscreenCanvasRenderingContext2D;
	width: number;
	height: number;
	fps: FrameRate;
	readonly isPreview: boolean;

	constructor({ width, height, fps, isPreview = false }: CanvasRendererParams) {
		this.width = width;
		this.height = height;
		this.fps = fps;
		this.isPreview = isPreview;

		const surface = createCanvasSurface({ width, height });
		this.canvas = surface.canvas;
		this.context = surface.context;
	}

	getOutputCanvas(): HTMLCanvasElement {
		wasmCompositor.ensureInitialized({
			width: this.width,
			height: this.height,
		});
		return wasmCompositor.getCanvas();
	}

	/** Shown over the output canvas while it holds frames drawn for others. */
	getHoldCover(): HTMLCanvasElement {
		return wasmCompositor.getHoldCover();
	}

	/** Whether the preview should draw its frame again: frames drawn for others have stopped. */
	shouldRedrawHeld(): boolean {
		return wasmCompositor.isHoldSettled();
	}

	setSize({ width, height }: { width: number; height: number }) {
		this.width = width;
		this.height = height;

		const surface = createCanvasSurface({ width, height });
		this.canvas = surface.canvas;
		this.context = surface.context;
	}

	/**
	 * Draws the scene at `time` into the compositor's canvas, which every
	 * renderer shares. What reads the frame does it in `capture`, in the same
	 * step as the drawing: after an await, another renderer (the preview, a
	 * thumbnail) may have drawn over it. A promise it returns is waited for.
	 */
	async render({
		node,
		time,
		filters,
		isForOthers = false,
		capture,
	}: {
		node: AnyBaseNode;
		time: number;
		/** Export's, on each video and on the frame. */
		filters?: FilterPasses;
		/** Not to be seen in the preview, which holds its own frame meanwhile. */
		isForOthers?: boolean;
		capture?: (canvas: HTMLCanvasElement) => void | Promise<void>;
	}): Promise<void> {
		await measureSpanAsync({
			name: "resolve",
			fn: () => resolveRenderTree({ node, renderer: this, time }),
		});
		const { frame, textures } = await measureSpanAsync({
			name: "buildFrame",
			fn: () => buildFrameDescriptor({ node, renderer: this, filters }),
		});
		// From here to the frame drawn and captured, nothing waits: the
		// preview's canvas is hidden, or shown again, along with what's drawn
		// into it, and no other renderer draws in between.
		if (isForOthers) wasmCompositor.holdOutput();
		wasmCompositor.ensureInitialized({
			width: this.width,
			height: this.height,
		});
		measureSpanSync({
			name: "syncTextures",
			fn: () => wasmCompositor.syncTextures(textures),
		});
		measureSpanSync({
			name: "renderFrame",
			fn: () => wasmCompositor.render(frame),
		});
		const captured = capture?.(wasmCompositor.getCanvas());
		if (this.isPreview) wasmCompositor.releaseOutput();
		await captured;
	}

	async renderToCanvas({
		node,
		time,
		targetCanvas,
	}: {
		node: AnyBaseNode;
		time: number;
		targetCanvas: HTMLCanvasElement;
	}) {
		const ctx = targetCanvas.getContext("2d");
		if (!ctx) {
			throw new Error("Failed to get target canvas context");
		}

		await this.render({
			node,
			time,
			isForOthers: true,
			capture: (canvas) =>
				measureSpanSync({
					name: "drawImage",
					fn: () =>
						ctx.drawImage(
							canvas,
							0,
							0,
							targetCanvas.width,
							targetCanvas.height,
						),
				}),
		});
		onRenderPerfFrameComplete();
	}
}
