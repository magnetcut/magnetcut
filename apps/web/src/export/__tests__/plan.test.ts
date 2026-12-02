import { describe, expect, test } from "bun:test";
import { DiskFile } from "@/media/disk-file";
import { TICKS_PER_SECOND } from "@/wasm";
import type { ExportOptions } from "../index";
import { NOT_IN_THE_DESKTOP_APP, planExport, webViewRefusal } from "../plan";
import { getVideoBitrate } from "../settings";

const CANVAS = { width: 1920, height: 1080 };
const FPS = { numerator: 30, denominator: 1 };
// A minute.
const DURATION = 60 * TICKS_PER_SECOND;
const SOURCES = new Map([
	["/films/a.mov", { width: 1920, height: 1080, rotation: 0 }],
]);

const options: ExportOptions = {
	format: "mp4",
	videoCodec: "avc",
	quality: { mode: "bitrate", kbps: 8000 },
	audio: { codec: "aac", kbps: 192, channels: 2 },
};

function plan({
	choices = {},
	native = { reason: "it can't decode a.webm" },
	passthrough = null,
}: {
	choices?: Partial<ExportOptions>;
	native?: Parameters<typeof planExport>[0]["native"];
	passthrough?: Parameters<typeof planExport>[0]["passthrough"];
}) {
	return planExport({
		options: { ...options, ...choices },
		canvasSize: CANVAS,
		projectFps: FPS,
		duration: DURATION,
		passthrough,
		native,
		subtitleFiles: [],
		subtitleTracks: [],
		tags: { title: "Film" },
	});
}

const diskFile = new DiskFile({
	path: "/films/a.mov",
	name: "a.mov",
	size: 1000,
	lastModified: 0,
	type: "video/quicktime",
});

describe("planExport", () => {
	test("the desktop app's own export, where it has the sources and a file to write", () => {
		const made = plan({
			choices: { path: "/out/Film.mp4" },
			native: { sources: SOURCES },
		});
		expect(made.route).toBe("native");
		if (made.route !== "native") return;
		expect(made.sources).toBe(SOURCES);
		expect(made.options).toEqual({
			path: "/out/Film.mp4",
			format: "mp4",
			width: 1920,
			height: 1080,
			crop: undefined,
			outputWidth: 1920,
			outputHeight: 1080,
			fps: FPS,
			videoCodec: "avc",
			videoBitrate: 8_000_000,
			videoQuality: undefined,
			audio: { channels: 2, sampleRate: 44100, bitrate: 192_000 },
			audioCopy: undefined,
			subtitles: [],
			tags: { title: "Film" },
		});
		expect(made.loudness).toBeNull();
		expect(made.filters).toBeUndefined();
	});

	test("the native export copies the sound from its file on disk, and encodes none", () => {
		const made = plan({
			choices: { path: "/out/Film.mp4" },
			native: { sources: SOURCES },
			passthrough: { file: diskFile, end: 42, bitrate: 256_000 },
		});
		if (made.route !== "native") throw new Error("not native");
		expect(made.options.audioCopy).toEqual({ path: "/films/a.mov", end: 42 });
		expect(made.options.audio).toBeNull();
	});

	test("a constant quality, a crop and filters go to the native export", () => {
		const made = plan({
			choices: {
				path: "/out/Film.mp4",
				quality: { mode: "constant", quality: 80 },
				crop: { top: 140, bottom: 140, left: 0, right: 0 },
				filters: { deinterlace: true, denoise: "off", sharpen: "off" },
				audio: { codec: "aac", kbps: 192, channels: 2, loudness: -14 },
			},
			native: { sources: SOURCES },
		});
		if (made.route !== "native") throw new Error("not native");
		expect(made.options.videoQuality).toBe(0.8);
		expect(made.options.crop).toEqual({
			top: 140,
			bottom: 140,
			left: 0,
			right: 0,
		});
		expect([made.options.outputWidth, made.options.outputHeight]).toEqual([
			1920, 800,
		]);
		expect(made.filters?.source.length).toBe(1);
		expect(made.loudness).toBe(-14);
	});

	test("the web view's export otherwise, saying why the native one can't", () => {
		const made = plan({ choices: { path: "/out/Film.mp4" } });
		expect(made.route).toBe("web");
		if (made.route !== "web") return;
		expect(made.reason).toBe("it can't decode a.webm");
		expect(made.videoCodec).toBe("avc");
		expect(made.size).toEqual(CANVAS);
		expect(made.settings).toEqual({
			width: 1920,
			height: 1080,
			outputSize: undefined,
			crop: undefined,
			fps: FPS,
			format: "mp4",
			videoBitrate: 8_000_000,
			bitrateMode: undefined,
			audioSettings: options.audio ?? undefined,
			filters: undefined,
			subtitles: [],
		});
	});

	test("in a browser, the web view's, whatever the native export has", () => {
		const made = plan({ native: { sources: SOURCES } });
		expect(made.route).toBe("web");
		if (made.route !== "web") return;
		expect(made.reason).toBe(NOT_IN_THE_DESKTOP_APP);
	});

	test("the web view scales to a smaller size, at the frame rate chosen", () => {
		const fps = { numerator: 25, denominator: 1 };
		const made = plan({ choices: { shortSide: 720, fps } });
		if (made.route !== "web") throw new Error("not web");
		expect(made.size).toEqual({ width: 1280, height: 720 });
		expect(made.settings.outputSize).toEqual({ width: 1280, height: 720 });
		expect(made.settings.fps).toBe(fps);
	});

	test("a file size is kept to at a constant bitrate, the sound copied making room", () => {
		const quality = { mode: "size", megabytes: 25 } as const;
		const made = plan({
			choices: { quality },
			passthrough: { file: diskFile, end: 60, bitrate: 320_000 },
		});
		if (made.route !== "web") throw new Error("not web");
		expect(made.settings.bitrateMode).toBe("constant");
		expect(made.settings.videoBitrate).toBe(
			getVideoBitrate({
				quality,
				codec: "avc",
				...CANVAS,
				fps: 30,
				duration: 60,
				audioBitrate: 320_000,
			}),
		);
	});
});

describe("webViewRefusal", () => {
	const choice = {
		format: "mp4",
		videoCodec: "avc",
		hasSubtitleFiles: false,
		canEncode: true,
		reason: "it can't decode a.webm",
	} as const;

	test("none when the web view can make it", () => {
		expect(webViewRefusal(choice)).toBeNull();
		expect(webViewRefusal({ ...choice, hasSubtitleFiles: true })).toBeNull();
	});

	test("subtitle tracks in a QuickTime file, before anything else", () => {
		expect(
			webViewRefusal({
				...choice,
				format: "mov",
				videoCodec: "prores",
				hasSubtitleFiles: true,
				canEncode: false,
			}),
		).toBe(
			"Only the Mac's own export puts subtitle tracks in a QuickTime file, and it can't make this film: it can't decode a.webm. Choose MP4, MKV or WebM, or put the subtitles in the picture.",
		);
	});

	test("a codec only the native export makes", () => {
		expect(
			webViewRefusal({
				...choice,
				format: "mov",
				videoCodec: "prores",
				canEncode: false,
			}),
		).toBe(
			"ProRes 422 is made only by the app's own export, which can't make this film: it can't decode a.webm.",
		);
	});

	test("a codec the web view has no encoder for here", () => {
		expect(
			webViewRefusal({ ...choice, videoCodec: "av1", canEncode: false }),
		).toBe(
			"AV1 can't be encoded here, and the app's own export can't make this film: it can't decode a.webm.",
		);
	});
});
