import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { collectAudioClips } from "../audio";
import {
	createTimelineAudioBuffer,
	findPassthroughClip,
	mixTimelineAudio,
} from "../audio-mix";
import type { MediaAsset } from "../types";
import type { AudioElement, SceneTracks, VideoElement } from "@/timeline";
import { mediaTime, TICKS_PER_SECOND } from "@/wasm";

const seconds = (value: number) =>
	mediaTime({ ticks: Math.round(value * TICKS_PER_SECOND) });

const film: MediaAsset = {
	id: "film",
	name: "film.mp4",
	type: "video",
	file: new File([], "film.mp4"),
	duration: 60,
	hasAudio: true,
};

const filmClip: VideoElement = {
	id: "v",
	type: "video",
	name: "film",
	mediaId: "film",
	startTime: seconds(0),
	duration: seconds(60),
	trimStart: seconds(0),
	trimEnd: seconds(0),
	params: {},
};

// What upstream's removed sound library left in old projects: a project file
// someone sends could point it anywhere.
const libraryClip: AudioElement = {
	id: "m",
	type: "audio",
	sourceType: "library",
	sourceUrl: "https://example.invalid/music.mp3",
	name: "music",
	startTime: seconds(10),
	duration: seconds(5),
	trimStart: seconds(0),
	trimEnd: seconds(0),
	params: {},
};

function timeline({ main }: { main: VideoElement[] }): SceneTracks {
	return {
		overlay: [],
		main: {
			id: "main",
			name: "Main",
			type: "video",
			elements: main,
			muted: false,
			hidden: false,
		},
		audio: [
			{
				id: "a",
				name: "Audio",
				type: "audio",
				elements: [libraryClip],
				muted: false,
			},
		],
	};
}

describe("a library clip from an old project", () => {
	const realFetch = globalThis.fetch;
	let fetched: string[] = [];

	beforeEach(() => {
		fetched = [];
		globalThis.fetch = Object.assign(
			async (input: string | URL | Request) => {
				fetched.push(String(input));
				return new Response(new Uint8Array());
			},
			{ preconnect: realFetch.preconnect },
		);
	});

	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	test("is silent in playback, its URL never fetched", async () => {
		const clips = await collectAudioClips({
			tracks: timeline({ main: [filmClip] }),
			mediaAssets: [film],
		});
		expect(clips.map((clip) => clip.id)).toEqual(["v"]);
		expect(fetched).toEqual([]);
	});

	test("is left out of the export's mix, its URL never fetched", async () => {
		const alone = timeline({ main: [] });
		expect(
			mixTimelineAudio({
				tracks: alone,
				mediaAssets: [],
				duration: seconds(60),
			}),
		).toBeNull();
		expect(
			await createTimelineAudioBuffer({
				tracks: alone,
				mediaAssets: [],
				duration: seconds(60),
			}),
		).toBeNull();
		// Nothing else is heard: the film's sound is copied as it is.
		expect(
			findPassthroughClip({
				tracks: timeline({ main: [filmClip] }),
				mediaAssets: [film],
				duration: seconds(60),
			})?.asset.id,
		).toBe("film");
		expect(fetched).toEqual([]);
	});
});
