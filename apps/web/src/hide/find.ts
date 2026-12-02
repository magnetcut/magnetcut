import { RegionTracker } from "magnetcut-wasm";
import type { EditorCore } from "@/core";
import { frameRateToFloat } from "@/fps/utils";
import { upsertMaskKeyframes } from "@/masks/keyframes";
import { buildEffectElement } from "@/timeline/element-utils";
import { mediaTime, TICKS_PER_SECOND } from "@/wasm";
import { matchDetections, type Detection } from "./detect";
import { detect, type DetectorKind } from "./models";
import {
	HIDE_SHAPE_NAMES,
	buildHideRegionMask,
	type HIDE_LOOKS,
} from "./region";
import {
	openFrames,
	regionToMaskParams,
	type TrackFrame,
	type TrackRegion,
} from "./track";

// Faces or plates found in a clip, each followed through it as a Hide region
// of its own (docs/HIDE.md, phase 3): the model run every other frame, its
// finds joined across frames by how much they overlap, the tracker following
// in between and wherever the model misses one.

// Frames between two detections.
const DETECT_EVERY = 2;

// Frames a face or a plate may go unseen, neither found nor followed, before
// it's ended: turned away, or behind something, for a moment.
export const LOST_FRAMES = 15;

// Frames a region stays before it's first seen and after it's last: better
// too long than a face showing.
export const HOLD_FRAMES = 5;

// A face or a plate found fewer times is taken for a false find.
export const MIN_FINDS = 3;

// Enough overlap to be the same one.
const SAME = 0.3;

// Below this, the tracker isn't sure: the track waits for a detection.
const MIN_CONFIDENCE = 0.5;

/** How much more than the box found the region covers: a face's hair and
 * ears, a plate's frame. */
const PADDING: Record<DetectorKind, number> = { faces: 1.35, plates: 1.15 };

/** A face or a plate followed through the frames. */
export interface Track<Tracker> {
	tracker: Tracker | null;
	/** Where it was on each frame it was seen on, by the frame's time. */
	positions: Map<number, TrackRegion>;
	region: TrackRegion;
	/** The frame it was last seen on. */
	lastSeen: number;
	/** How many times the model found it. */
	finds: number;
}

/** The region tracker, as the tracking sees it, on one frame: started on a
 * region of it, asked where its region went in it, freed. */
export interface Follower<Tracker> {
	start: ({ region }: { region: TrackRegion }) => Tracker;
	/** Null when it isn't sure. */
	follow: ({ tracker }: { tracker: Tracker }) => TrackRegion | null;
	free: ({ tracker }: { tracker: Tracker }) => void;
}

function toRegion({
	detection,
	padding,
}: {
	detection: Detection;
	padding: number;
}): TrackRegion {
	return {
		centerX: detection.x + detection.width / 2,
		centerY: detection.y + detection.height / 2,
		width: detection.width * padding,
		height: detection.height * padding,
	};
}

function toBox({ region }: { region: TrackRegion }): Detection {
	return {
		x: region.centerX - region.width / 2,
		y: region.centerY - region.height / 2,
		width: region.width,
		height: region.height,
		score: 1,
	};
}

function bytes({ frame }: { frame: TrackFrame }): Uint8Array {
	return new Uint8Array(
		frame.rgba.buffer,
		frame.rgba.byteOffset,
		frame.rgba.byteLength,
	);
}

function startTracker({
	frame,
	region,
}: {
	frame: TrackFrame;
	region: TrackRegion;
}): RegionTracker {
	return new RegionTracker(
		bytes({ frame }),
		frame.width,
		frame.height,
		region.centerX,
		region.centerY,
		region.width,
		region.height,
	);
}

/** The tracker's answer (centre, size, confidence) as a region, if it's sure. */
export function sureRegion({
	result,
}: {
	result: ArrayLike<number>;
}): TrackRegion | null {
	if (result.length >= 5 && result[4] >= MIN_CONFIDENCE) {
		return {
			centerX: result[0],
			centerY: result[1],
			width: result[2],
			height: result[3],
		};
	}
	return null;
}

/** Each frame's time from `start` up to `end`, in ticks. */
export function frameTimes({
	start,
	end,
	frameTicks,
}: {
	start: number;
	end: number;
	frameTicks: number;
}): number[] {
	const times: number[] = [];
	for (let time = start; time < end; time += frameTicks) {
		times.push(Math.round(time));
	}
	return times;
}

/** A track's tracker freed: it's followed no more. */
export function stopTrack<Tracker>({
	track,
	free,
}: {
	track: Track<Tracker>;
	free: Follower<Tracker>["free"];
}): void {
	if (track.tracker) free({ tracker: track.tracker });
	track.tracker = null;
}

/**
 * Frame `index` at `time`, tracked: the model's finds, where it ran (`found`;
 * null between detections), taken as the tracks they overlap enough or as new
 * ones; the others followed; those unseen for too long stopped. Updates
 * `tracks`, the new ones added at the end.
 */
export function trackFrame<Tracker>({
	tracks,
	index,
	time,
	found,
	follower,
}: {
	tracks: Track<Tracker>[];
	index: number;
	time: number;
	found: TrackRegion[] | null;
	follower: Follower<Tracker>;
}): void {
	const current = tracks.filter(
		(track) => index - track.lastSeen <= LOST_FRAMES,
	);
	const seen = new Set<Track<Tracker>>();
	if (found) {
		const { pairs, unmatched } = matchDetections({
			known: current.map((track) => toBox({ region: track.region })),
			found: found.map((region) => toBox({ region })),
			threshold: SAME,
		});
		// Found again: the tracker starts over from there.
		for (const [trackIndex, findIndex] of pairs) {
			const track = current[trackIndex];
			const region = found[findIndex];
			stopTrack({ track, free: follower.free });
			track.tracker = follower.start({ region });
			track.region = region;
			track.finds += 1;
			seen.add(track);
		}
		for (const findIndex of unmatched) {
			const region = found[findIndex];
			const track: Track<Tracker> = {
				tracker: follower.start({ region }),
				positions: new Map(),
				region,
				lastSeen: index,
				finds: 1,
			};
			tracks.push(track);
			seen.add(track);
		}
	}
	// Between detections, and where the model missed one: followed.
	for (const track of current) {
		if (seen.has(track) || !track.tracker) continue;
		const region = follower.follow({ tracker: track.tracker });
		if (region) {
			track.region = region;
			seen.add(track);
		}
	}
	for (const track of seen) {
		track.lastSeen = index;
		track.positions.set(time, track.region);
	}
	for (const track of current) {
		if (!seen.has(track) && index - track.lastSeen >= LOST_FRAMES) {
			stopTrack({ track, free: follower.free });
		}
	}
}

/** Each track found often enough to be taken for real: its places, by time,
 * in order. */
export function keptPositions<Tracker>({
	tracks,
}: {
	tracks: Track<Tracker>[];
}): Array<Array<[number, TrackRegion]>> {
	return tracks
		.filter((track) => track.finds >= MIN_FINDS && track.positions.size > 0)
		.map((track) => [...track.positions.entries()].sort(([a], [b]) => a - b));
}

/**
 * A region's time, in ticks: from a little before it's first seen to a
 * little after it's last, within the clip's `start` and `end`, a frame at
 * least.
 */
export function heldSpan({
	first,
	last,
	start,
	end,
	frameTicks,
}: {
	first: number;
	last: number;
	start: number;
	end: number;
	frameTicks: number;
}): { startTime: number; duration: number } {
	const from = Math.round(Math.max(start, first - HOLD_FRAMES * frameTicks));
	const to = Math.round(
		Math.min(end - frameTicks, last + HOLD_FRAMES * frameTicks),
	);
	return {
		startTime: from,
		duration: Math.max(frameTicks, to - from + frameTicks),
	};
}

/** The selected clip's time, or the timeline's if none is selected. */
function searchSpan({ editor }: { editor: EditorCore }): {
	start: number;
	end: number;
} {
	const selected = editor.selection.getSelectedElements()[0];
	const element = selected
		? editor.timeline
				.getTrackById({ trackId: selected.trackId })
				?.elements.find((candidate) => candidate.id === selected.elementId)
		: undefined;
	return {
		start: element?.startTime ?? 0,
		end: element
			? element.startTime + element.duration
			: editor.timeline.getTotalDuration(),
	};
}

/**
 * Finds the faces or plates in the selected clip's time (the timeline's, if
 * none is selected) and adds a Hide region for each, keyframed on every
 * frame it's found: how many it added.
 */
export async function findHideRegions({
	editor,
	kind,
	look,
	onProgress,
	isCancelled,
}: {
	editor: EditorCore;
	kind: DetectorKind;
	look: (typeof HIDE_LOOKS)[number];
	onProgress?: ({ progress }: { progress: number }) => void;
	isCancelled?: () => boolean;
}): Promise<{ added: number }> {
	// Its frames would be drawn on the export's canvas, slowing it down.
	if (editor.project.getExportState().isExporting) {
		throw new Error("An export is running: search once it has ended.");
	}
	const project = editor.project.getActiveOrNull();
	const frames = openFrames({ editor });
	if (!project || !frames) {
		return { added: 0 };
	}
	const { canvasSize, fps } = project.settings;
	const frameTicks = TICKS_PER_SECOND / frameRateToFloat(fps);
	const { start, end } = searchSpan({ editor });
	const times = frameTimes({ start, end, frameTicks });

	const tracks: Track<RegionTracker>[] = [];
	const free = ({ tracker }: { tracker: RegionTracker }) => tracker.free();
	try {
		for (const [index, time] of times.entries()) {
			if (isCancelled?.()) break;
			const frame = await frames.render({ time });
			const found =
				index % DETECT_EVERY === 0
					? (await detect({ kind, frame })).map((detection) =>
							toRegion({ detection, padding: PADDING[kind] }),
						)
					: null;
			trackFrame({
				tracks,
				index,
				time,
				found,
				follower: {
					start: ({ region }) => startTracker({ frame, region }),
					follow: ({ tracker }) =>
						sureRegion({
							result: tracker.track(
								bytes({ frame }),
								frame.width,
								frame.height,
							),
						}),
					free,
				},
			});
			onProgress?.({ progress: (index + 1) / times.length });
		}
	} finally {
		for (const track of tracks) stopTrack({ track, free });
	}

	// Each one followed long enough, as a Hide region of its own.
	const shape = kind === "faces" ? "face" : "plate";
	let added = 0;
	for (const keyed of keptPositions({ tracks })) {
		const { startTime, duration } = heldSpan({
			first: keyed[0][0],
			last: keyed[keyed.length - 1][0],
			start,
			end,
			frameTicks,
		});
		const mask = buildHideRegionMask({ shape, canvasSize });
		const effect = buildEffectElement({
			effectType: look.effectType,
			startTime: mediaTime({ ticks: startTime }),
			duration: mediaTime({ ticks: duration }),
		});
		let animations = effect.animations;
		for (const [time, region] of keyed) {
			animations = upsertMaskKeyframes({
				animations,
				mask,
				params: regionToMaskParams({ region, size: frames.size }),
				time: mediaTime({ ticks: time - startTime }),
			});
		}
		editor.timeline.insertElement({
			placement: { mode: "auto", trackType: "effect" },
			element: {
				...effect,
				name: `${look.name} ${HIDE_SHAPE_NAMES[shape].toLowerCase()} ${added + 1}`,
				params: { ...effect.params, ...look.params },
				masks: [mask],
				animations,
			},
		});
		added += 1;
	}
	return { added };
}
