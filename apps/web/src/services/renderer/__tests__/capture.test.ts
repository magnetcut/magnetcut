import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CanvasRenderer } from "../canvas-renderer";
import { wasmCompositor } from "../compositor/wasm-compositor";
import { RootNode } from "../nodes/root-node";

/*
 * Every renderer draws into the compositor's one canvas: the preview, the
 * export, thumbnails and the agent's tools. The compositor here is a stand-in
 * that remembers which renderer drew last (by its width), so these run
 * without a GPU.
 */

const FPS = { numerator: 30, denominator: 1 };

let drawn: number | null = null;
// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a stand-in: only who has it matters.
const sharedCanvas = {} as unknown as HTMLCanvasElement;
/** The frame in the canvas read, if it's the shared one. */
const frameOf = (canvas: unknown) => (canvas === sharedCanvas ? drawn : null);

const stand = {
	ensureInitialized: () => {},
	holdOutput: () => {},
	releaseOutput: () => {},
	syncTextures: () => {},
	render: ({ width }: { width: number }) => {
		drawn = width;
	},
	getCanvas: () => sharedCanvas,
};

const realOffscreenCanvas = globalThis.OffscreenCanvas;

beforeEach(() => {
	drawn = null;
	Object.assign(wasmCompositor, stand);
	// Each renderer's own scratch canvas, which none of this draws in.
	// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as above.
	globalThis.OffscreenCanvas = class {
		getContext() {
			return {};
		}
	} as unknown as typeof OffscreenCanvas;
});

afterEach(() => {
	for (const key of Object.keys(stand)) {
		Reflect.deleteProperty(wasmCompositor, key);
	}
	globalThis.OffscreenCanvas = realOffscreenCanvas;
});

const renderers = () =>
	[100, 200, 300].map(
		(width) => new CanvasRenderer({ width, height: 100, fps: FPS }),
	);
const scene = new RootNode({ duration: 1 });

describe("frames drawn into the shared canvas", () => {
	test("after an await, the canvas may hold another renderer's frame", async () => {
		const seen: Array<[number, number | null]> = [];
		await Promise.all(
			renderers().map(async (renderer) => {
				await renderer.render({ node: scene, time: 0 });
				seen.push([renderer.width, drawn]);
			}),
		);
		expect(seen.some(([width, frame]) => width !== frame)).toBe(true);
	});

	test("are captured by the renderer that drew them, before another draws", async () => {
		const seen: Array<[number, number | null]> = [];
		await Promise.all(
			renderers().map((renderer) =>
				renderer.render({
					node: scene,
					time: 0,
					capture: (canvas) => {
						seen.push([renderer.width, frameOf(canvas)]);
					},
				}),
			),
		);
		expect(seen).toHaveLength(3);
		for (const [width, frame] of seen) expect(frame).toBe(width);
	});

	test("are copied to each caller's canvas, its own frame in each", async () => {
		const copies = renderers().map((renderer) => {
			const copied: Array<number | null> = [];
			const target = {
				width: renderer.width,
				height: 100,
				getContext: () => ({
					drawImage: (source: unknown) => copied.push(frameOf(source)),
				}),
			};
			return { renderer, target, copied };
		});
		await Promise.all(
			copies.map(({ renderer, target }) =>
				renderer.renderToCanvas({
					node: scene,
					time: 0,
					// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as above.
					targetCanvas: target as unknown as HTMLCanvasElement,
				}),
			),
		);
		for (const { renderer, copied } of copies) {
			expect(copied).toEqual([renderer.width]);
		}
	});

	test("a capture's promise is waited for", async () => {
		const [renderer] = renderers();
		let isDone = false;
		await renderer.render({
			node: scene,
			time: 0,
			capture: async () => {
				await Promise.resolve();
				isDone = true;
			},
		});
		expect(isDone).toBe(true);
	});
});
