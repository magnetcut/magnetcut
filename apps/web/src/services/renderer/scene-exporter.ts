import EventEmitter from "eventemitter3";

import {
	AudioBufferSource,
	BufferTarget,
	canEncodeAudio,
	CanvasSource,
	EncodedAudioPacketSource,
	type EncodedPacket,
	Output,
	StreamTarget,
	TextSubtitleSource,
} from "mediabunny";
import type { FrameRate } from "magnetcut-wasm";
import { mediaTimeToSeconds } from "magnetcut-wasm";
import { TICKS_PER_SECOND } from "@/wasm";
import { frameRateToFloat } from "@/fps/utils";
import type { RootNode } from "./nodes/root-node";
import type { ExportFormat } from "@/export";
import type { ExportFile } from "@/export/disk-target";
import { createOutputFormat, getOutputTags } from "@/export/output-format";
import type { FileTags } from "@/project/file-tags";
import { getWritingApp } from "@/desktop/app-info";
import type { FilterPasses } from "@/export/filters";
import type { AudioPassthrough } from "@/export/passthrough";
import {
	FORMAT_CODECS,
	NO_CROP,
	type ExportAudioSettings,
	type ExportCrop,
	type WebVideoCodec,
} from "@/export/settings";
import { EXPORT_SAMPLE_RATE } from "@/media/audio-mix";
import { checkEncoderColour } from "@/media/encoder-colour";
import { CanvasRenderer } from "./canvas-renderer";

export type SceneExporterParams = {
	/** The project's size, which the scene is drawn at. */
	width: number;
	height: number;
	/** The size encoded, if not the project's: the picture is scaled to it. */
	outputSize?: { width: number; height: number };
	/** What's cut from the picture's edges first; needs `outputSize`. */
	crop?: ExportCrop;
	fps: FrameRate;
	format: ExportFormat;
	videoCodec: WebVideoCodec;
	/** In bits a second. */
	videoBitrate: number;
	/** Constant for a file size to keep to; otherwise the encoder's choice. */
	bitrateMode?: "constant" | "variable";
	/** The soundtrack, a window at a time (`mixTimelineAudio`), and how it's encoded. */
	audio?: AsyncGenerator<AudioBuffer, void, undefined>;
	audioSettings?: ExportAudioSettings;
	/** A source's sound copied as it is, instead of `audio`. */
	audioPassthrough?: AudioPassthrough;
	/** Where it's written as it's made; otherwise it's kept in memory. */
	file?: ExportFile;
	/** Filters on each video and on the frame (`export/filters.ts`). */
	filters?: FilterPasses;
	/** Subtitle tracks, as WebVTT (`export/subtitles.ts`). */
	subtitles?: Array<{ name: string; vtt: string }>;
	/** The project's details, written into the file. */
	tags?: FileTags;
};

/** An export in memory, or the file it was written to. */
export type ExportOutput = { buffer: ArrayBuffer } | { file: ExportFile };

// What's handed to the file at a time.
export const FILE_CHUNK_SIZE = 16 * 1024 * 1024;

/** A window of the stereo mix, as one channel. */
function downmix({ buffer }: { buffer: AudioBuffer }): AudioBuffer {
	const mono = new AudioBuffer({
		numberOfChannels: 1,
		length: buffer.length,
		sampleRate: buffer.sampleRate,
	});
	const data = mono.getChannelData(0);
	for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
		const source = buffer.getChannelData(channel);
		for (let i = 0; i < data.length; i++) {
			data[i] += source[i] / buffer.numberOfChannels;
		}
	}
	return mono;
}

/**
 * WebKit's H.264 encoder (macOS, and Safari) puts out nothing in the High and
 * Main profiles, which mediabunny asks for, so the export stopped after a few
 * frames; in real time it drops frames after each key frame. Baseline it
 * encodes, at the level mediabunny chose. (Phase 4 encodes natively.)
 */
function preferBaselineInWebKit({ config }: { config: VideoEncoderConfig }) {
	const { userAgent } = navigator;
	const isWebKit =
		/AppleWebKit/.test(userAgent) && !/Chrome|Chromium|Edg/.test(userAgent);
	if (!isWebKit) return;
	config.codec = config.codec.replace(/^avc1\.(64|4d)/, "avc1.42");
}

/**
 * The encoder for the mixed soundtrack: the codec chosen, or Opus where the
 * web view has no AAC encoder and the container takes Opus.
 */
export async function createSoundtrackSource({
	format,
	audioSettings,
}: {
	format: ExportFormat;
	audioSettings: ExportAudioSettings;
}): Promise<AudioBufferSource> {
	const bitrate = audioSettings.kbps * 1000;
	let codec = audioSettings.codec;
	if (
		codec === "aac" &&
		FORMAT_CODECS[format].audio.includes("opus") &&
		!(await canEncodeAudio("aac", {
			numberOfChannels: audioSettings.channels,
			sampleRate: EXPORT_SAMPLE_RATE,
			bitrate,
		}))
	) {
		codec = "opus";
	}
	return new AudioBufferSource({ codec, bitrate });
}

/** The soundtrack, handed to the encoder a window at a time ahead of the frames. */
export class SoundtrackFeed {
	private readonly windows: AsyncGenerator<AudioBuffer, void, undefined>;
	private readonly source: AudioBufferSource;
	private readonly isMono: boolean;
	private time = 0;
	private isDone = false;

	constructor({
		windows,
		source,
		isMono,
	}: {
		windows: AsyncGenerator<AudioBuffer, void, undefined>;
		source: AudioBufferSource;
		isMono: boolean;
	}) {
		this.windows = windows;
		this.source = source;
		this.isMono = isMono;
	}

	/** Adds windows until the soundtrack is past `time` seconds, or all in. */
	async addUntil({ time }: { time: number }) {
		while (!this.isDone && this.time <= time) {
			const next = await this.windows.next();
			if (next.done) {
				this.isDone = true;
				this.source.close();
				return;
			}
			const buffer = next.value;
			await this.source.add(this.isMono ? downmix({ buffer }) : buffer);
			this.time += buffer.duration;
		}
	}
}

/**
 * Sound copied as it is, its packets handed over as they're due, ahead of
 * the frames: a source's (`AudioPassthrough`), or Fast mode's clips'.
 */
export class EncodedPacketFeed {
	private readonly packets: AsyncGenerator<EncodedPacket, void, unknown>;
	private readonly source: EncodedAudioPacketSource;
	private readonly decoderConfig: AudioDecoderConfig;
	private time = 0;
	private isDone = false;

	constructor({
		packets,
		source,
		decoderConfig,
	}: {
		packets: AsyncGenerator<EncodedPacket, void, unknown>;
		source: EncodedAudioPacketSource;
		decoderConfig: AudioDecoderConfig;
	}) {
		this.packets = packets;
		this.source = source;
		this.decoderConfig = decoderConfig;
	}

	/** Adds packets until the sound is past `time` seconds, or all in. */
	async addUntil({ time }: { time: number }) {
		while (!this.isDone && this.time <= time) {
			const next = await this.packets.next();
			if (next.done) {
				this.isDone = true;
				this.source.close();
				return;
			}
			const packet = next.value;
			await this.source.add(packet, { decoderConfig: this.decoderConfig });
			this.time = packet.timestamp + packet.duration;
		}
	}
}

export type SceneExporterEvents = {
	progress: [progress: number];
	complete: [output: ExportOutput];
	error: [error: Error];
	cancelled: [];
};

export class SceneExporter extends EventEmitter<SceneExporterEvents> {
	private renderer: CanvasRenderer;
	private outputSize?: { width: number; height: number };
	private crop?: ExportCrop;
	private format: ExportFormat;
	private videoCodec: WebVideoCodec;
	private videoBitrate: number;
	private bitrateMode?: "constant" | "variable";
	private audio?: AsyncGenerator<AudioBuffer, void, undefined>;
	private audioSettings?: ExportAudioSettings;
	private audioPassthrough?: AudioPassthrough;
	private file?: ExportFile;
	private filters?: FilterPasses;
	private subtitles: Array<{ name: string; vtt: string }>;
	private tags?: FileTags;

	private isCancelled = false;

	constructor({
		width,
		height,
		outputSize,
		crop,
		fps,
		format,
		videoCodec,
		videoBitrate,
		bitrateMode,
		audio,
		audioSettings,
		audioPassthrough,
		file,
		filters,
		subtitles,
		tags,
	}: SceneExporterParams) {
		super();
		this.renderer = new CanvasRenderer({
			width,
			height,
			fps,
		});

		this.outputSize = outputSize;
		this.crop = crop;
		this.format = format;
		this.videoCodec = videoCodec;
		this.videoBitrate = videoBitrate;
		this.bitrateMode = bitrateMode;
		this.audio = audio;
		this.audioSettings = audioSettings;
		this.audioPassthrough = audioPassthrough;
		this.file = file;
		this.filters = filters;
		this.subtitles = subtitles ?? [];
		this.tags = tags;
	}

	cancel(): void {
		this.isCancelled = true;
	}

	async export({
		rootNode,
	}: {
		rootNode: RootNode;
	}): Promise<ExportOutput | null> {
		try {
			return await this.write({ rootNode });
		} catch (error) {
			await this.file?.discard();
			throw error;
		} finally {
			// Stops the mix where it got to, closing its files.
			await this.audio?.return(undefined);
			this.audioPassthrough?.close();
		}
	}

	private async write({
		rootNode,
	}: {
		rootNode: RootNode;
	}): Promise<ExportOutput | null> {
		const fps = this.renderer.fps;
		const fpsFloat = frameRateToFloat(fps);
		const ticksPerFrame = Math.round(
			(TICKS_PER_SECOND * fps.denominator) / fps.numerator,
		);
		const frameCount = Math.floor(rootNode.duration / ticksPerFrame);

		const writingApp = await getWritingApp();
		const outputFormat = createOutputFormat({
			format: this.format,
			isStreamed: !!this.file,
			writingApp,
		});

		const target = this.file
			? new StreamTarget(this.file.writable, {
					chunked: true,
					chunkSize: FILE_CHUNK_SIZE,
				})
			: new BufferTarget();
		// WebKit's H.264 says it's full range when it isn't (media/encoder-colour.ts).
		checkEncoderColour();
		const output = new Output({ format: outputFormat, target });
		output.setMetadataTags(
			getOutputTags({ format: this.format, writingApp, tags: this.tags }),
		);

		// The composited frame, or a copy cropped and scaled to the size encoded.
		const composited = this.renderer.getOutputCanvas();
		const crop = this.crop ?? NO_CROP;
		const source = {
			x: crop.left,
			y: crop.top,
			width: this.renderer.width - crop.left - crop.right,
			height: this.renderer.height - crop.top - crop.bottom,
		};
		const scaled = this.outputSize
			? new OffscreenCanvas(this.outputSize.width, this.outputSize.height)
			: null;
		const scaledContext = scaled?.getContext("2d") ?? null;
		if (scaledContext) scaledContext.imageSmoothingQuality = "high";
		const videoSource = new CanvasSource(scaled ?? composited, {
			codec: this.videoCodec,
			bitrate: this.videoBitrate,
			bitrateMode: this.bitrateMode,
			onEncoderConfig: (config) => preferBaselineInWebKit({ config }),
		});

		output.addVideoTrack(videoSource, { frameRate: fpsFloat });

		let audioSource: AudioBufferSource | null = null;
		const { audioSettings } = this;
		if (this.audio && audioSettings) {
			audioSource = await createSoundtrackSource({
				format: this.format,
				audioSettings,
			});
			output.addAudioTrack(audioSource);
		}

		const { audioPassthrough } = this;
		const passthroughSource = audioPassthrough
			? new EncodedAudioPacketSource(audioPassthrough.codec)
			: null;
		if (passthroughSource) output.addAudioTrack(passthroughSource);

		const subtitleSources = this.subtitles.map(({ name, vtt }) => {
			const source = new TextSubtitleSource("webvtt");
			output.addSubtitleTrack(source, { name });
			return { source, vtt };
		});

		await output.start();

		// Small, and all there is from the start.
		for (const { source, vtt } of subtitleSources) {
			await source.add(vtt);
			source.close();
		}

		const passthrough =
			audioPassthrough && passthroughSource
				? new EncodedPacketFeed({
						packets: audioPassthrough.packets(),
						source: passthroughSource,
						decoderConfig: audioPassthrough.decoderConfig,
					})
				: null;
		const soundtrack =
			audioSource && this.audio
				? new SoundtrackFeed({
						windows: this.audio,
						source: audioSource,
						isMono: audioSettings?.channels === 1,
					})
				: null;

		for (let i = 0; i < frameCount; i++) {
			if (this.isCancelled) {
				await output.cancel();
				await this.file?.discard();
				this.emit("cancelled");
				return null;
			}

			const timeTicks = i * ticksPerFrame;
			const timeSeconds = mediaTimeToSeconds({ time: timeTicks });
			await soundtrack?.addUntil({ time: timeSeconds });
			await passthrough?.addUntil({ time: timeSeconds });
			// The frame taken (a VideoFrame, made at once) as it's drawn: the
			// canvas is shared with the preview and the thumbnails.
			await this.renderer.render({
				node: rootNode,
				time: timeTicks,
				filters: this.filters,
				capture: () => {
					if (scaled && scaledContext) {
						scaledContext.drawImage(
							composited,
							source.x,
							source.y,
							source.width,
							source.height,
							0,
							0,
							scaled.width,
							scaled.height,
						);
					}
					return videoSource.add(timeSeconds, 1 / fpsFloat);
				},
			});

			this.emit("progress", i / frameCount);
		}

		if (this.isCancelled) {
			await output.cancel();
			await this.file?.discard();
			this.emit("cancelled");
			return null;
		}

		await soundtrack?.addUntil({ time: Infinity });
		await passthrough?.addUntil({ time: Infinity });
		videoSource.close();
		await output.finalize();
		this.emit("progress", 1);

		if (this.file) {
			this.emit("complete", { file: this.file });
			return { file: this.file };
		}
		const buffer = target instanceof BufferTarget ? target.buffer : null;
		if (!buffer) {
			this.emit("error", new Error("Failed to export video"));
			return null;
		}

		this.emit("complete", { buffer });
		return { buffer };
	}
}
