import type { FrameRate } from "magnetcut-wasm";
import { frameRateToFloat } from "@/fps/utils";
import { EXPORT_SAMPLE_RATE } from "@/media/audio-mix";
import { DiskFile } from "@/media/disk-file";
import type { FileTags } from "@/project/file-tags";
import type { NativeSources } from "@/services/renderer/native-exporter";
import type { SceneExporterParams } from "@/services/renderer/scene-exporter";
import { TICKS_PER_SECOND } from "@/wasm";
import type { ExportFormat, ExportOptions } from "./index";
import { buildFilterPasses, hasFilters, type FilterPasses } from "./filters";
import type { NativeExportOptions, NativeSourceInfo } from "./native";
import type { AudioPassthrough } from "./passthrough";
import { canHoldSubtitleTracks } from "./subtitles";
import {
	VIDEO_CODEC_NAMES,
	fitExportSize,
	getVideoBitrate,
	isCropped,
	isNativeOnlyCodec,
	type ExportVideoCodec,
} from "./settings";

// Which export makes the film, once the source's sound to copy is open and
// the desktop app's own export has said what it makes of it: the native one
// where it can, otherwise the web view's, unless that can't either. Fast
// mode's (export/fast) is chosen before any of this.

/** Why the desktop app's own export doesn't make it in a browser. */
export const NOT_IN_THE_DESKTOP_APP = "it's only in the desktop app";

/** The web view's export as `SceneExporter` takes it, but for what's opened
 * as it starts (the mix, the sound copied, the file), its codec, which the
 * web view may have no encoder for (`webViewRefusal`), and the details. */
export type WebExportSettings = Omit<
	SceneExporterParams,
	"videoCodec" | "audio" | "audioPassthrough" | "file" | "tags"
>;

/** Made by the desktop app (`NativeSceneExporter`). */
export interface NativeExportPlan {
	route: "native";
	sources: Map<string, NativeSourceInfo>;
	options: NativeExportOptions;
	filters?: FilterPasses;
	/** The mix's loudness target, in LUFS; none leaves it. */
	loudness: number | null;
}

/** Made by the web view (`SceneExporter`), if it can (`webViewRefusal`). */
export interface WebExportPlan {
	route: "web";
	/** Why the desktop app's own export can't make it. */
	reason: string;
	videoCodec: ExportVideoCodec;
	/** The size encoded. */
	size: { width: number; height: number };
	settings: WebExportSettings;
}

export type ExportPlan = NativeExportPlan | WebExportPlan;

/**
 * How the film is made: its size, bitrate and sound, and by which export.
 * The native one makes it where it has the scene's sources (`native`) and
 * there's a file to write to; otherwise the web view's.
 */
export function planExport({
	options,
	canvasSize,
	projectFps,
	duration,
	passthrough,
	native,
	subtitleFiles,
	subtitleTracks,
	tags,
}: {
	options: ExportOptions;
	/** The project's size, which frames are drawn at. */
	canvasSize: { width: number; height: number };
	projectFps: FrameRate;
	/** The timeline's, in ticks. */
	duration: number;
	/** The source's sound to copy (`openAudioPassthrough`): none if it's
	 * mixed. */
	passthrough: Pick<AudioPassthrough, "file" | "end" | "bitrate"> | null;
	/** What the desktop app's own export makes of the scene, or why it
	 * can't (`findNativeSources`). */
	native: NativeSources;
	/** The subtitle tracks, as WebVTT for the web view's export
	 * (`getSubtitleFiles`), as cues for the native one. */
	subtitleFiles: Array<{ name: string; vtt: string }>;
	subtitleTracks: NonNullable<NativeExportOptions["subtitles"]>;
	/** The project's details, written into the file. */
	tags?: FileTags;
}): ExportPlan {
	const { format, videoCodec, quality, shortSide, crop, audio, filters, path } =
		options;
	const fps = options.fps ?? projectFps;
	const hasCrop = isCropped({ crop });
	const size = fitExportSize({
		canvas: canvasSize,
		shortSide,
		crop: hasCrop ? crop : undefined,
	});
	const isScaled =
		hasCrop ||
		size.width !== canvasSize.width ||
		size.height !== canvasSize.height;
	const filterPasses =
		filters && hasFilters({ filters })
			? buildFilterPasses({ filters })
			: undefined;
	const audioBitrate = passthrough
		? passthrough.bitrate
		: audio
			? audio.kbps * 1000
			: 0;
	const videoBitrate = getVideoBitrate({
		quality,
		codec: videoCodec,
		...size,
		fps: frameRateToFloat(fps),
		duration: duration / TICKS_PER_SECOND,
		audioBitrate,
	});

	if (path && "sources" in native) {
		// It copies the sound from the file on disk itself.
		const copiedFile = passthrough?.file;
		const audioCopy =
			passthrough && copiedFile instanceof DiskFile
				? { path: copiedFile.path, end: passthrough.end }
				: undefined;
		return {
			route: "native",
			sources: native.sources,
			filters: filterPasses,
			loudness: audio?.loudness ?? null,
			options: {
				path,
				format,
				width: canvasSize.width,
				height: canvasSize.height,
				crop: hasCrop ? crop : undefined,
				outputWidth: size.width,
				outputHeight: size.height,
				fps,
				videoCodec,
				videoBitrate,
				videoQuality:
					quality.mode === "constant" ? quality.quality / 100 : undefined,
				audio:
					audio && !audioCopy
						? {
								channels: audio.channels,
								sampleRate: EXPORT_SAMPLE_RATE,
								bitrate: audio.kbps * 1000,
							}
						: null,
				audioCopy,
				subtitles: subtitleTracks,
				tags,
			},
		};
	}

	return {
		route: "web",
		reason: "reason" in native ? native.reason : NOT_IN_THE_DESKTOP_APP,
		videoCodec,
		size,
		settings: {
			width: canvasSize.width,
			height: canvasSize.height,
			outputSize: isScaled ? size : undefined,
			crop: hasCrop ? crop : undefined,
			fps,
			format,
			videoBitrate,
			// A file size is kept to only at a constant bitrate.
			bitrateMode: quality.mode === "size" ? "constant" : undefined,
			audioSettings: audio ?? undefined,
			filters: filterPasses,
			subtitles: subtitleFiles,
		},
	};
}

/**
 * Why the web view's export can't make the film the desktop app's can't
 * (`reason`), or null if it can: subtitle tracks in a QuickTime file, a
 * codec only the native export makes, or one it has no encoder for here.
 */
export function webViewRefusal({
	format,
	videoCodec,
	hasSubtitleFiles,
	canEncode,
	reason,
}: {
	format: ExportFormat;
	videoCodec: ExportVideoCodec;
	/** Whether subtitle tracks go into the file. */
	hasSubtitleFiles: boolean;
	/** Whether the web view has an encoder for the codec at the size
	 * encoded: never for one only the native export makes. */
	canEncode: boolean;
	reason: string;
}): string | null {
	if (hasSubtitleFiles && !canHoldSubtitleTracks({ format })) {
		return `Only the Mac's own export puts subtitle tracks in a QuickTime file, and it can't make this film: ${reason}. Choose MP4, MKV or WebM, or put the subtitles in the picture.`;
	}
	if (isNativeOnlyCodec(videoCodec)) {
		return `${VIDEO_CODEC_NAMES[videoCodec]} is made only by the app's own export, which can't make this film: ${reason}.`;
	}
	// AV1 on a Mac, or HEVC where the web view has no encoder for it: only
	// the native export may encode them.
	if (!canEncode) {
		return `${VIDEO_CODEC_NAMES[videoCodec]} can't be encoded here, and the app's own export can't make this film: ${reason}.`;
	}
	return null;
}
