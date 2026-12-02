import { describe, expect, test } from "bun:test";
import type {
	SceneTracks,
	TextTrack,
	VideoElement,
	VideoTrack,
} from "@/timeline";
import { computeDropTarget } from "@/timeline/components/drop-target";
import { getTrackHeight } from "@/timeline/components/track-layout";
import { mediaTime, TICKS_PER_SECOND, ZERO_MEDIA_TIME } from "@/wasm";

const ROW = getTrackHeight({ type: "video" });
const TEXT_ROW = getTrackHeight({ type: "text" });
const SECOND = TICKS_PER_SECOND;

function videoClip({ id, startTime }: { id: string; startTime: number }) {
	return {
		id,
		type: "video",
		name: id,
		startTime: mediaTime({ ticks: startTime }),
		duration: mediaTime({ ticks: 10 * SECOND }),
		trimStart: ZERO_MEDIA_TIME,
		trimEnd: ZERO_MEDIA_TIME,
		mediaId: `media-${id}`,
		params: {},
	} satisfies VideoElement;
}

function videoTrack({
	id,
	elements = [],
}: {
	id: string;
	elements?: VideoElement[];
}): VideoTrack {
	return { id, type: "video", name: id, elements, muted: false, hidden: false };
}

function textTrack({ id }: { id: string }): TextTrack {
	return { id, type: "text", name: id, elements: [], hidden: false };
}

// A drop 4 seconds along, at this height under the ruler.
function dropAt({
	tracks,
	mouseY,
	elementType = "video",
	excludeElementId,
}: {
	tracks: SceneTracks;
	mouseY: number;
	elementType?: "video" | "image" | "text" | "audio";
	excludeElementId?: string;
}) {
	return computeDropTarget({
		elementType,
		mouseX: 200,
		mouseY,
		tracks,
		playheadTime: ZERO_MEDIA_TIME,
		isExternalDrop: false,
		elementDuration: mediaTime({ ticks: 10 * SECOND }),
		pixelsPerSecond: 50,
		zoomLevel: 1,
		excludeElementId,
	});
}

describe("computeDropTarget and an empty main track", () => {
	test("a new project's first clip goes on the main track wherever it's dropped", () => {
		const tracks: SceneTracks = {
			overlay: [],
			main: videoTrack({ id: "main" }),
			audio: [],
		};

		// On the ruler, on the row, and in the space under it.
		for (const mouseY of [-10, ROW / 2, ROW + 5, ROW + 200]) {
			for (const elementType of ["video", "image"] as const) {
				expect(dropAt({ tracks, mouseY, elementType })).toMatchObject({
					isNewTrack: false,
					trackIndex: 0,
					// The main track's first clip starts at zero.
					xPosition: ZERO_MEDIA_TIME,
				});
			}
		}
	});

	test("with a clip on the main track, a drop outside the rows makes a track above it", () => {
		const tracks: SceneTracks = {
			overlay: [],
			main: videoTrack({
				id: "main",
				elements: [videoClip({ id: "first", startTime: 0 })],
			}),
			audio: [],
		};

		for (const mouseY of [-10, ROW + 200]) {
			expect(dropAt({ tracks, mouseY })).toMatchObject({
				isNewTrack: true,
				trackIndex: 0,
				xPosition: mediaTime({ ticks: 4 * SECOND }),
			});
		}
	});

	test("the main track's only clip, dragged off the rows, stays on it", () => {
		const tracks: SceneTracks = {
			overlay: [],
			main: videoTrack({
				id: "main",
				elements: [videoClip({ id: "only", startTime: 0 })],
			}),
			audio: [],
		};

		for (const mouseY of [-10, ROW + 200]) {
			expect(
				dropAt({ tracks, mouseY, excludeElementId: "only" }),
			).toMatchObject({ isNewTrack: false, trackIndex: 0 });
		}
	});

	test("a clip alone on a track above an empty main track can be dropped under it", () => {
		const tracks: SceneTracks = {
			overlay: [
				videoTrack({
					id: "above",
					elements: [videoClip({ id: "stray", startTime: 0 })],
				}),
			],
			main: videoTrack({ id: "main" }),
			audio: [],
		};

		expect(
			dropAt({ tracks, mouseY: 2 * ROW + 200, excludeElementId: "stray" }),
		).toMatchObject({ isNewTrack: false, trackIndex: 1 });
	});

	test("above other tracks, a drop on the ruler still makes the top track", () => {
		const tracks: SceneTracks = {
			overlay: [textTrack({ id: "titles" })],
			main: videoTrack({ id: "main" }),
			audio: [],
		};

		expect(dropAt({ tracks, mouseY: -10 })).toMatchObject({
			isNewTrack: true,
			trackIndex: 0,
		});
		// Under the rows there's only the main track to take it.
		expect(dropAt({ tracks, mouseY: TEXT_ROW + ROW + 200 })).toMatchObject({
			isNewTrack: false,
			trackIndex: 1,
		});
	});

	test("what a video track doesn't take still gets a track of its own", () => {
		const tracks: SceneTracks = {
			overlay: [],
			main: videoTrack({ id: "main" }),
			audio: [],
		};

		expect(
			dropAt({ tracks, mouseY: ROW + 200, elementType: "text" }),
		).toMatchObject({ isNewTrack: true, trackIndex: 0 });
		expect(
			dropAt({ tracks, mouseY: ROW + 200, elementType: "audio" }),
		).toMatchObject({ isNewTrack: true, trackIndex: 1 });
	});
});
