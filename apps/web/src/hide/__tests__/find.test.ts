import { describe, expect, test } from "bun:test";
import type { EditorCore } from "@/core";
import {
	HOLD_FRAMES,
	LOST_FRAMES,
	MIN_FINDS,
	findHideRegions,
	frameTimes,
	heldSpan,
	keptPositions,
	stopTrack,
	sureRegion,
	trackFrame,
	type Follower,
	type Track,
} from "../find";
import { HIDE_LOOKS } from "../region";
import type { TrackRegion } from "../track";

/** A stand-in for the region tracker: it moves its region as told. */
interface FakeTracker {
	id: number;
	region: TrackRegion;
}

function fakeFollower({
	moveBy,
}: {
	/** How far each tracker's region moves on a frame: null, lost. */
	moveBy: number | null;
}): Follower<FakeTracker> & { started: number[]; freed: number[] } {
	const started: number[] = [];
	const freed: number[] = [];
	let next = 0;
	return {
		started,
		freed,
		start: ({ region }) => {
			next += 1;
			started.push(next);
			return { id: next, region };
		},
		follow: ({ tracker }) => {
			if (moveBy === null) return null;
			tracker.region = {
				...tracker.region,
				centerX: tracker.region.centerX + moveBy,
			};
			return tracker.region;
		},
		free: ({ tracker }) => {
			freed.push(tracker.id);
		},
	};
}

function region({ x, y = 50 }: { x: number; y?: number }): TrackRegion {
	return { centerX: x, centerY: y, width: 20, height: 20 };
}

describe("sureRegion", () => {
	test("a sure answer is a region", () => {
		expect(sureRegion({ result: [10, 20, 30, 40, 0.9] })).toEqual({
			centerX: 10,
			centerY: 20,
			width: 30,
			height: 40,
		});
	});

	test("a doubtful or short answer is none", () => {
		expect(sureRegion({ result: [10, 20, 30, 40, 0.2] })).toBeNull();
		expect(sureRegion({ result: [10, 20, 30, 40] })).toBeNull();
	});
});

describe("frameTimes", () => {
	test("each frame's time, rounded, up to the end", () => {
		expect(frameTimes({ start: 0, end: 10, frameTicks: 3.3 })).toEqual([
			0, 3, 7, 10,
		]);
		expect(frameTimes({ start: 5, end: 5, frameTicks: 1 })).toEqual([]);
	});
});

describe("heldSpan", () => {
	test("held a few frames either side", () => {
		expect(
			heldSpan({ first: 100, last: 200, start: 0, end: 1000, frameTicks: 10 }),
		).toEqual({
			startTime: 100 - HOLD_FRAMES * 10,
			duration: 200 - 100 + 2 * HOLD_FRAMES * 10 + 10,
		});
	});

	test("within the clip, a frame at least", () => {
		expect(
			heldSpan({ first: 100, last: 100, start: 90, end: 110, frameTicks: 10 }),
		).toEqual({ startTime: 90, duration: 20 });
		expect(
			heldSpan({ first: 0, last: 0, start: 0, end: 0, frameTicks: 10 }),
		).toEqual({ startTime: 0, duration: 10 });
	});
});

describe("trackFrame", () => {
	test("a find starts a track, seen on its frame", () => {
		const tracks: Track<FakeTracker>[] = [];
		const follower = fakeFollower({ moveBy: 0 });
		trackFrame({
			tracks,
			index: 0,
			time: 0,
			found: [region({ x: 50 })],
			follower,
		});
		expect(tracks).toHaveLength(1);
		expect(tracks[0].finds).toBe(1);
		expect(tracks[0].lastSeen).toBe(0);
		expect(tracks[0].tracker?.id).toBe(1);
		expect([...tracks[0].positions.keys()]).toEqual([0]);
	});

	test("followed between detections, found again where it overlaps", () => {
		const tracks: Track<FakeTracker>[] = [];
		const follower = fakeFollower({ moveBy: 2 });
		trackFrame({
			tracks,
			index: 0,
			time: 0,
			found: [region({ x: 50 })],
			follower,
		});
		trackFrame({ tracks, index: 1, time: 10, found: null, follower });
		expect(tracks[0].region.centerX).toBe(52);
		expect(tracks[0].positions.get(10)?.centerX).toBe(52);

		// Found again, a little further: the same track, its tracker restarted.
		trackFrame({
			tracks,
			index: 2,
			time: 20,
			found: [region({ x: 55 })],
			follower,
		});
		expect(tracks).toHaveLength(1);
		expect(tracks[0].finds).toBe(2);
		expect(tracks[0].region.centerX).toBe(55);
		expect(follower.freed).toEqual([1]);
		expect(tracks[0].tracker?.id).toBe(2);
		expect([...tracks[0].positions.keys()]).toEqual([0, 10, 20]);
	});

	test("a find far from every track is a new one", () => {
		const tracks: Track<FakeTracker>[] = [];
		const follower = fakeFollower({ moveBy: 0 });
		trackFrame({
			tracks,
			index: 0,
			time: 0,
			found: [region({ x: 50 })],
			follower,
		});
		trackFrame({
			tracks,
			index: 2,
			time: 20,
			found: [region({ x: 50 }), region({ x: 200 })],
			follower,
		});
		expect(tracks).toHaveLength(2);
		expect(tracks.map((track) => track.finds)).toEqual([2, 1]);
	});

	test("unseen for too long: stopped, and a find there is a new track", () => {
		const tracks: Track<FakeTracker>[] = [];
		const follower = fakeFollower({ moveBy: null });
		trackFrame({
			tracks,
			index: 0,
			time: 0,
			found: [region({ x: 50 })],
			follower,
		});
		for (let index = 1; index < LOST_FRAMES; index++) {
			trackFrame({ tracks, index, time: index * 10, found: null, follower });
		}
		expect(tracks[0].tracker).not.toBeNull();
		trackFrame({
			tracks,
			index: LOST_FRAMES,
			time: LOST_FRAMES * 10,
			found: null,
			follower,
		});
		expect(tracks[0].tracker).toBeNull();
		expect(follower.freed).toEqual([1]);
		expect([...tracks[0].positions.keys()]).toEqual([0]);

		trackFrame({
			tracks,
			index: LOST_FRAMES + 1,
			time: (LOST_FRAMES + 1) * 10,
			found: [region({ x: 50 })],
			follower,
		});
		expect(tracks).toHaveLength(2);
		expect(tracks[0].finds).toBe(1);
	});
});

describe("stopTrack", () => {
	test("frees the tracker once", () => {
		const follower = fakeFollower({ moveBy: 0 });
		const track: Track<FakeTracker> = {
			tracker: follower.start({ region: region({ x: 0 }) }),
			positions: new Map(),
			region: region({ x: 0 }),
			lastSeen: 0,
			finds: 1,
		};
		stopTrack({ track, free: follower.free });
		stopTrack({ track, free: follower.free });
		expect(track.tracker).toBeNull();
		expect(follower.freed).toEqual([1]);
	});
});

describe("keptPositions", () => {
	test("tracks found often enough, their places in time order", () => {
		const track = ({ finds }: { finds: number }): Track<FakeTracker> => ({
			tracker: null,
			positions: new Map([
				[20, region({ x: 2 })],
				[10, region({ x: 1 })],
			]),
			region: region({ x: 2 }),
			lastSeen: 2,
			finds,
		});
		const kept = keptPositions({
			tracks: [track({ finds: MIN_FINDS - 1 }), track({ finds: MIN_FINDS })],
		});
		expect(kept).toHaveLength(1);
		expect(kept[0].map(([time]) => time)).toEqual([10, 20]);
	});
});

describe("findHideRegions", () => {
	test("refuses while an export runs, before it draws a frame", async () => {
		let opened = false;
		const editor = {
			project: {
				getExportState: () => ({ isExporting: true }),
				getActiveOrNull: () => {
					opened = true;
					return null;
				},
			},
		};
		await expect(
			findHideRegions({
				// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a stand-in with only what the check reads.
				editor: editor as unknown as EditorCore,
				kind: "faces",
				look: HIDE_LOOKS[0],
			}),
		).rejects.toThrow("An export is running");
		expect(opened).toBe(false);
	});
});
