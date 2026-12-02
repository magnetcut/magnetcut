import type { MediaAsset } from "@/media/types";
import type { TProjectSettings } from "@/project/types";
import type { SceneTracks } from "@/timeline";
import { CanvasRenderer } from "./canvas-renderer";
import type { RootNode } from "./nodes/root-node";
import { buildScene } from "./scene-builder";

// The timeline drawn off screen, as the export draws it, for what looks at
// its frames rather than shows them: the project's thumbnail, the black bars
// Export crops, the agent's look and shots, a Hide region tracked.

export interface SceneRenderer {
	scene: RootNode;
	/** At the project's size, drawing for others: the preview holds its own
	 * frame meanwhile. */
	renderer: CanvasRenderer;
	/** Draws the frame at `time` (ticks) into `target`, scaled to its size. */
	drawFrame: ({
		time,
		target,
	}: {
		time: number;
		target: HTMLCanvasElement;
	}) => Promise<void>;
}

/** The timeline's scene, and a renderer that draws its frames off screen. */
export function createSceneRenderer({
	tracks,
	mediaAssets,
	duration,
	settings: { canvasSize, fps, background },
}: {
	tracks: SceneTracks;
	mediaAssets: MediaAsset[];
	/** The timeline's, in ticks. */
	duration: number;
	/** The project's. */
	settings: Pick<TProjectSettings, "canvasSize" | "fps" | "background">;
}): SceneRenderer {
	const scene = buildScene({
		tracks,
		mediaAssets,
		duration,
		canvasSize,
		background,
	});
	const renderer = new CanvasRenderer({ ...canvasSize, fps });
	return {
		scene,
		renderer,
		drawFrame: ({ time, target }) =>
			renderer.renderToCanvas({ node: scene, time, targetCanvas: target }),
	};
}
