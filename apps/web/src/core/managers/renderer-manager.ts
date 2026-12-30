import type { EditorCore } from "@/core";
import type { RootNode } from "@/services/renderer/nodes/root-node";
import type { ExportOptions, ExportResult } from "@/export";
import { CanvasRenderer } from "@/services/renderer/canvas-renderer";
import {
	SceneExporter,
	type ExportOutput,
} from "@/services/renderer/scene-exporter";
import {
	NativeSceneExporter,
	findNativeSources,
	type NativeSources,
} from "@/services/renderer/native-exporter";
import { canEncodeVideo } from "mediabunny";
import { openExportFile, type ExportFile } from "@/export/disk-target";
import { DiskFile } from "@/media/disk-file";
import type { MediaAsset } from "@/media/types";
import { getPictureTracks, getSubtitleFiles } from "@/export/subtitles";
import { getSubtitleLines, getSubtitleTracks } from "@/subtitles/track";
import type { SceneTracks } from "@/timeline";
import { buildScene } from "@/services/renderer/scene-builder";
import { createCanvas } from "@/services/renderer/canvas-utils";
import { createSceneRenderer } from "@/services/renderer/scene-renderer";
import { mixTimelineAudio } from "@/media/audio-mix";
import { isNativeOnlyCodec, type ExportCrop } from "@/export/settings";
import { findFrameBars, mergeBlackBars } from "@/export/black-bars";
import {
	openAudioPassthrough,
	type AudioPassthrough,
} from "@/export/passthrough";
import {
	NOT_IN_THE_DESKTOP_APP,
	planExport,
	webViewRefusal,
	type NativeExportPlan,
	type WebExportPlan,
} from "@/export/plan";
import { exportFast } from "@/export/fast/exporter";
import { watchExport, type ExportPulse } from "@/export/watch";
import { formatTimecode } from "magnetcut-wasm";
import type { FileTags } from "@/project/file-tags";
import { downloadBlob } from "@/utils/browser";

// Frames looked at for black bars, spread across the timeline.
const BLACK_BAR_SAMPLES = 12;

type SnapshotResult =
	| { success: true; blob: Blob; filename: string }
	| { success: false; error: string };

/** The file picked in the desktop app's save dialog, opened to write an
 * export made in the web view into. */
interface ExportTarget {
	path: string;
	file: ExportFile;
}

async function openExportTarget({
	path,
	pulse,
}: {
	path?: string;
	pulse: ExportPulse;
}): Promise<ExportTarget | undefined> {
	if (!path) return undefined;
	const file = await openExportFile({ path, onStep: pulse.step });
	pulse.onGivenUp(() => file.discard());
	return { path, file };
}

/**
 * An export made in the web view, finished: its file put in place of the
 * one picked, any details still to write written in (`ExportFile.commit`);
 * or, without one, made in memory.
 */
async function finishOutput({
	output,
	target,
	tags,
	pulse,
}: {
	output: ExportOutput;
	target?: ExportTarget;
	tags?: FileTags;
	pulse: ExportPulse;
}): Promise<ExportResult> {
	if (target) {
		// Copied, from another disk: as long as that takes.
		pulse.finishing();
		await target.file.commit({ tags });
		return { success: true, path: target.path };
	}
	return "buffer" in output
		? { success: true, buffer: output.buffer }
		: { success: false, error: "Export failed to produce buffer" };
}

export class RendererManager {
	private renderTree: RootNode | null = null;
	private _isDegraded = false;
	private listeners = new Set<() => void>();

	constructor(private editor: EditorCore) {}

	get isDegraded(): boolean {
		return this._isDegraded;
	}

	setDegraded(degraded: boolean): void {
		if (this._isDegraded === degraded) return;
		this._isDegraded = degraded;
		this.notify();
	}

	setRenderTree({ renderTree }: { renderTree: RootNode | null }): void {
		this.renderTree = renderTree;
		this.notify();
	}

	getRenderTree(): RootNode | null {
		return this.renderTree;
	}

	async saveSnapshot(): Promise<{ success: boolean; error?: string }> {
		const snapshot = await this.createSnapshot();
		if (!snapshot.success) {
			return snapshot;
		}

		downloadBlob({ blob: snapshot.blob, filename: snapshot.filename });
		return { success: true };
	}

	async copySnapshot(): Promise<{ success: boolean; error?: string }> {
		if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
			return {
				success: false,
				error: "Clipboard image copy is not supported in this browser",
			};
		}

		const snapshot = await this.createSnapshot();
		if (!snapshot.success) {
			return snapshot;
		}

		try {
			await navigator.clipboard.write([
				new ClipboardItem({
					[snapshot.blob.type || "image/png"]: snapshot.blob,
				}),
			]);
			return { success: true };
		} catch (error) {
			console.error("Copy snapshot failed:", error);
			return {
				success: false,
				error: error instanceof Error ? error.message : "Unknown error",
			};
		}
	}

	private async createSnapshot(): Promise<SnapshotResult> {
		try {
			const renderTree = this.getRenderTree();
			const activeProject = this.editor.project.getActive();

			if (!renderTree || !activeProject) {
				return { success: false, error: "No project or scene to capture" };
			}

			const duration = this.editor.timeline.getTotalDuration();
			if (duration === 0) {
				return { success: false, error: "Project is empty" };
			}

			const { canvasSize, fps } = activeProject.settings;
			const renderTime = Math.min(
				this.editor.playback.getCurrentTime(),
				this.editor.timeline.getLastFrameTime(),
			);

			const renderer = new CanvasRenderer({
				width: canvasSize.width,
				height: canvasSize.height,
				fps,
			});

			const tempCanvas = document.createElement("canvas");
			tempCanvas.width = canvasSize.width;
			tempCanvas.height = canvasSize.height;

			await renderer.renderToCanvas({
				node: renderTree,
				time: renderTime,
				targetCanvas: tempCanvas,
			});

			const blob = await new Promise<Blob | null>((resolve) => {
				tempCanvas.toBlob((result) => resolve(result), "image/png");
			});

			if (!blob) {
				return { success: false, error: "Failed to create image" };
			}

			const timecode = formatTimecode({ time: renderTime, rate: fps })!.replace(/:/g, "-");
			const safeName =
				activeProject.metadata.name.replace(/[<>:"/\\|?*]/g, "-").trim() ||
				"snapshot";
			const filename = `${safeName}-${timecode}.png`;

			return { success: true, blob, filename };
		} catch (error) {
			console.error("Snapshot capture failed:", error);
			return {
				success: false,
				error: error instanceof Error ? error.message : "Unknown error",
			};
		}
	}

	/**
	 * Makes an export, whichever way it's made, watched: one that stops moving
	 * fails, and one that's cancelled ends, even when it can't be waited for.
	 */
	exportProject({
		options,
		onProgress,
		onCancel,
	}: {
		options: ExportOptions;
		onProgress?: ({ progress }: { progress: number }) => void;
		onCancel?: () => boolean;
	}): Promise<ExportResult> {
		let isOver = false;
		return watchExport({
			isCancelled: () => !!onCancel?.(),
			make: ({ pulse, isCancelled }) =>
				this.makeExport({
					options,
					pulse,
					onProgress: ({ progress }) => {
						if (isOver) return;
						pulse.step();
						onProgress?.({ progress });
					},
					onCancel: isCancelled,
				}),
		}).finally(() => {
			// One given up may move again: another's progress isn't its own.
			isOver = true;
		});
	}

	private async makeExport({
		options,
		pulse,
		onProgress,
		onCancel,
	}: {
		options: ExportOptions;
		pulse: ExportPulse;
		onProgress?: ({ progress }: { progress: number }) => void;
		onCancel?: () => boolean;
	}): Promise<ExportResult> {
		const {
			format,
			audio,
			subtitles = "picture",
			path,
			fastMode = "off",
		} = options;
		const activeProject = this.editor.project.getActiveOrNull();
		if (!activeProject) {
			return { success: false, error: "No active project" };
		}
		// The project's details, written into the file: an MP4's on disk by
		// the desktop app as it's put in place, where Apple's frameworks and
		// Android's read them (`ExportFile.commit`); else by the muxer.
		const tags = activeProject.metadata.tags;
		const committedTags = path && format === "mp4" ? tags : undefined;
		const muxedTags = committedTags ? undefined : tags;
		if (fastMode !== "off") {
			return await this.exportFast({
				mode: fastMode,
				format,
				audio,
				path,
				muxedTags,
				committedTags,
				pulse,
				onProgress,
				onCancel,
			});
		}
		// The source's sound to copy, closed in the end whichever way the
		// export goes (the web view's exporter closes it as it finishes).
		let passthrough: AudioPassthrough | null = null;

		try {
			const tracks = this.editor.scenes.getActiveScene().tracks;
			const mediaAssets = this.editor.media.getAssets();

			const duration = this.editor.timeline.getTotalDuration();
			if (duration === 0) {
				return { success: false, error: "Project is empty" };
			}

			const {
				canvasSize,
				fps: projectFps,
				background,
			} = activeProject.settings;
			passthrough = audio?.passthrough
				? await openAudioPassthrough({ tracks, mediaAssets, duration, format })
				: null;
			const subtitleTracks =
				subtitles === "picture"
					? []
					: getSubtitleTracks({ tracks }).map((track) => ({
							cues: getSubtitleLines({ track }).map(({ cue }) => cue),
						}));
			const scene = buildScene({
				tracks: getPictureTracks({ tracks, subtitles }),
				mediaAssets,
				duration,
				canvasSize,
				background,
			});
			const plan = planExport({
				options,
				canvasSize,
				projectFps,
				duration,
				passthrough,
				native: await this.askNativeExport({
					scene,
					options,
					passthrough,
					hasSubtitleTracks: subtitleTracks.length > 0,
				}),
				subtitleFiles: getSubtitleFiles({ tracks, subtitles }),
				subtitleTracks,
				tags,
			});
			if (plan.route === "native") {
				// The desktop app reads the sound to copy from its file itself.
				passthrough?.close();
				return await this.exportNatively({
					scene,
					plan,
					pulse,
					onProgress,
					onCancel,
				});
			}
			return await this.exportInWebView({
				scene,
				plan,
				options,
				timeline: { tracks, mediaAssets, duration },
				passthrough,
				muxedTags,
				committedTags,
				pulse,
				onProgress,
				onCancel,
			});
		} catch (error) {
			console.error("Export failed:", error);
			return {
				success: false,
				error: error instanceof Error ? error.message : "Unknown export error",
			};
		} finally {
			passthrough?.close();
		}
	}

	/**
	 * What the desktop app's own export makes of the scene, or why it can't:
	 * it writes only to a file picked in its save dialog, and copies sound
	 * only from a file on disk.
	 */
	private async askNativeExport({
		scene,
		options,
		passthrough,
		hasSubtitleTracks,
	}: {
		scene: RootNode;
		options: ExportOptions;
		passthrough: AudioPassthrough | null;
		hasSubtitleTracks: boolean;
	}): Promise<NativeSources> {
		const { path, format, videoCodec, audio } = options;
		if (!path) return { reason: NOT_IN_THE_DESKTOP_APP };
		const copiedFile = passthrough?.file;
		if (copiedFile && !(copiedFile instanceof DiskFile)) {
			return { reason: "the sound to copy isn't read from the disk" };
		}
		return await findNativeSources({
			rootNode: scene,
			format,
			videoCodec,
			audioCodec: passthrough?.codec ?? audio?.codec ?? null,
			copiesSound: !!passthrough,
			copiesFromNativeFormat: passthrough?.isNativeCopy,
			hasSubtitleTracks,
		});
	}

	/** A Fast mode export: the main track's clips copied (`export/fast`). */
	private async exportFast({
		mode,
		format,
		audio,
		path,
		muxedTags,
		committedTags,
		pulse,
		onProgress,
		onCancel,
	}: {
		mode: "copy" | "smart";
		format: ExportOptions["format"];
		audio: ExportOptions["audio"];
		path?: string;
		/** The details the muxer writes, and those written as it's put in
		 * place (`makeExport`). */
		muxedTags?: FileTags;
		committedTags?: FileTags;
		pulse: ExportPulse;
		onProgress?: ({ progress }: { progress: number }) => void;
		onCancel?: () => boolean;
	}): Promise<ExportResult> {
		try {
			const tracks = this.editor.scenes.getActiveScene().tracks;
			const mediaAssets = this.editor.media.getAssets();
			const target = await openExportTarget({ path, pulse });
			const output = await exportFast({
				tracks,
				mediaAssets,
				mode,
				format,
				audio,
				file: target?.file,
				tags: muxedTags,
				onProgress: (progress) => onProgress?.({ progress }),
				onStep: pulse.step,
				isCancelled: () => !!onCancel?.(),
			});
			if (!output) return { success: false, cancelled: true };
			return await finishOutput({
				output,
				target,
				tags: committedTags,
				pulse,
			});
		} catch (error) {
			console.error("Fast export failed:", error);
			return {
				success: false,
				error: error instanceof Error ? error.message : "Unknown export error",
			};
		}
	}

	/** An export made by the desktop app, natively (`NativeSceneExporter`). */
	private async exportNatively({
		scene,
		plan,
		pulse,
		onProgress,
		onCancel,
	}: {
		scene: RootNode;
		plan: NativeExportPlan;
		pulse: ExportPulse;
		onProgress?: ({ progress }: { progress: number }) => void;
		onCancel?: () => boolean;
	}): Promise<ExportResult> {
		const { options, sources, filters, loudness } = plan;
		const tracks = this.editor.scenes.getActiveScene().tracks;
		const mediaAssets = this.editor.media.getAssets();
		const duration = this.editor.timeline.getTotalDuration();
		// Mixed as the frames go; none when nothing's heard, and no sound track.
		const audio = options.audio
			? mixTimelineAudio({
					tracks,
					mediaAssets,
					duration,
					loudness,
					onStep: pulse.step,
				})
			: null;
		const exporter = new NativeSceneExporter({
			options: { ...options, audio: audio ? options.audio : null },
			sources,
			audio: audio ?? undefined,
			filters,
			pulse,
		});
		exporter.on("progress", (progress) => {
			onProgress?.({ progress });
		});
		let cancelled = false;
		const cancelInterval = setInterval(() => {
			if (onCancel?.()) {
				cancelled = true;
				exporter.cancel();
			}
		}, 100);
		try {
			const isMade = await exporter.export({ rootNode: scene });
			if (cancelled || !isMade) {
				return { success: false, cancelled: true };
			}
			return { success: true, path: options.path };
		} finally {
			clearInterval(cancelInterval);
		}
	}

	/** An export made by the web view (`SceneExporter`), unless it can't make
	 * it (`webViewRefusal`). */
	private async exportInWebView({
		scene,
		plan,
		options,
		timeline,
		passthrough,
		muxedTags,
		committedTags,
		pulse,
		onProgress,
		onCancel,
	}: {
		scene: RootNode;
		plan: WebExportPlan;
		options: ExportOptions;
		/** As the export started: what's mixed. */
		timeline: {
			tracks: SceneTracks;
			mediaAssets: MediaAsset[];
			duration: number;
		};
		/** The source's sound to copy: the exporter closes it as it finishes. */
		passthrough: AudioPassthrough | null;
		/** The details the muxer writes, and those written as it's put in
		 * place (`makeExport`). */
		muxedTags?: FileTags;
		committedTags?: FileTags;
		pulse: ExportPulse;
		onProgress?: ({ progress }: { progress: number }) => void;
		onCancel?: () => boolean;
	}): Promise<ExportResult> {
		const { format, audio, path } = options;
		const { videoCodec } = plan;
		// None for ProRes, which only the native export makes.
		const encoder = isNativeOnlyCodec(videoCodec) ? null : videoCodec;
		const canEncode =
			!!encoder &&
			(await canEncodeVideo(encoder, plan.size).catch(() => false));
		const refusal = webViewRefusal({
			format,
			videoCodec,
			hasSubtitleFiles: !!plan.settings.subtitles?.length,
			canEncode,
			reason: plan.reason,
		});
		if (refusal !== null) {
			return { success: false, error: refusal };
		}

		// Mixed as the frames go, a window ahead.
		const mix =
			audio && !passthrough
				? (mixTimelineAudio({
						...timeline,
						loudness: audio.loudness,
						onStep: pulse.step,
					}) ?? undefined)
				: undefined;
		const target = await openExportTarget({ path, pulse });
		const exporter = new SceneExporter({
			...plan.settings,
			// Refused above where there's none.
			videoCodec: encoder!,
			audio: mix,
			audioPassthrough: passthrough ?? undefined,
			file: target?.file,
			tags: muxedTags,
		});

		exporter.on("progress", (progress) => {
			onProgress?.({ progress });
		});

		let cancelled = false;
		const checkCancel = () => {
			if (onCancel?.()) {
				cancelled = true;
				exporter.cancel();
			}
		};

		const cancelInterval = setInterval(checkCancel, 100);

		try {
			const output = await exporter.export({ rootNode: scene });
			clearInterval(cancelInterval);

			if (cancelled) {
				// Finished as it was cancelled: the file picked stays as it was.
				if (output && "file" in output) await output.file.discard();
				return { success: false, cancelled: true };
			}

			if (!output) {
				return { success: false, error: "Export failed to produce buffer" };
			}

			return await finishOutput({
				output,
				target,
				tags: committedTags,
				pulse,
			});
		} finally {
			clearInterval(cancelInterval);
		}
	}

	/**
	 * Black bars around the picture, for Export's crop, from frames rendered
	 * across the timeline as they'd be exported: null if there's nothing to look at.
	 */
	async detectBlackBars(): Promise<ExportCrop | null> {
		const activeProject = this.editor.project.getActiveOrNull();
		const duration = this.editor.timeline.getTotalDuration();
		if (!activeProject || duration === 0) return null;

		const { canvasSize } = activeProject.settings;
		const frames = createSceneRenderer({
			tracks: this.editor.scenes.getActiveScene().tracks,
			mediaAssets: this.editor.media.getAssets(),
			duration,
			settings: activeProject.settings,
		});
		const target = createCanvas(canvasSize);
		const context = target.getContext("2d", { willReadFrequently: true });
		if (!context) return null;

		// One frame's pixels at a time: a dozen 4K frames would be 400 MB.
		const bars = [];
		for (let i = 0; i < BLACK_BAR_SAMPLES; i++) {
			const time = Math.floor(((i + 0.5) / BLACK_BAR_SAMPLES) * duration);
			await frames.drawFrame({ time, target });
			const frame = context.getImageData(0, 0, target.width, target.height);
			bars.push(findFrameBars({ frame }));
		}
		return mergeBlackBars({ bars, ...canvasSize });
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private notify(): void {
		this.listeners.forEach((fn) => {
			fn();
		});
	}
}
