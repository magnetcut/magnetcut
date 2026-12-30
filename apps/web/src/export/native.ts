import { invoke, isTauri } from "@tauri-apps/api/core";
import type { FileTags } from "@/project/file-tags";
import type { FrameRate } from "magnetcut-wasm";
import type { FrameDescriptor } from "@/services/renderer/compositor/types";
import type { ExportFormat } from "./index";
import { useExportPriorityStore } from "./priority";
import type { ExportCrop, ExportVideoCodec } from "./settings";
import { STUCK_ERROR, type ExportPulse } from "./watch";

// The desktop app's native export (apps/desktop/src/render/, docs/NATIVE.md):
// the system decodes and encodes (AVFoundation on macOS, Media Foundation on
// Windows, GStreamer on Linux), and the compositor draws each frame on the
// GPU. The editor sends
// frames' descriptions, its own drawings and the mix; the frames themselves
// never cross.

/** A source as the system's decoder sees it. */
export interface NativeSourceInfo {
	width: number;
	height: number;
	/** Clockwise, in degrees. */
	rotation: number;
}

/**
 * What the native export makes on this computer. On a Mac: MP4 and QuickTime;
 * H.264, HEVC, ProRes, and AV1 in software (rav1e). On Windows and Linux:
 * MP4, in the codecs the system has encoders for.
 */
export interface NativeCapabilities {
	formats: ExportFormat[];
	videoCodecs: ExportVideoCodec[];
	/**
	 * Those encoded in hardware (a media engine's or a GPU's), which are fast;
	 * the others are encoded in software (export/hardware.ts).
	 */
	hardwareCodecs: ExportVideoCodec[];
	/** H.264 and HEVC at a constant quality: on Apple silicon. */
	constantQuality: boolean;
	/** Whether a source's sound can be copied as it's stored. */
	audioCopy: boolean;
	/** Whether subtitle tracks can be written (timed text, on a Mac). */
	subtitleTracks: boolean;
	/**
	 * Whether exports take a priority, and a new one while they run (export/
	 * priority.ts): on a Mac and on Windows.
	 */
	priority: boolean;
}

let capabilities: Promise<NativeCapabilities | null> | undefined;

/** Null where there's no native export: in a browser. */
export function getNativeCapabilities(): Promise<NativeCapabilities | null> {
	capabilities ??= isTauri()
		? invoke<NativeCapabilities>("native_export_capabilities").catch(() => null)
		: Promise.resolve(null);
	return capabilities;
}

/**
 * What the native export makes of each file, by path: null for each it
 * can't decode, and null altogether where there's no native export.
 */
export async function probeNativeSources({
	paths,
}: {
	paths: string[];
}): Promise<(NativeSourceInfo | null)[] | null> {
	if (!isTauri()) return null;
	try {
		return await invoke<(NativeSourceInfo | null)[]>("native_export_probe", {
			paths,
		});
	} catch {
		// Not on this system: the app has no such command.
		return null;
	}
}

export interface NativeExportOptions {
	/** Picked in the save dialog. */
	path: string;
	format: ExportFormat;
	/** The project's size, which frames are drawn at. */
	width: number;
	height: number;
	crop?: ExportCrop;
	outputWidth: number;
	outputHeight: number;
	fps: FrameRate;
	videoCodec: ExportVideoCodec;
	/** In bits a second. */
	videoBitrate: number;
	/** A constant quality instead, from 0 to 1, where the encoder takes it. */
	videoQuality?: number;
	/** AAC from the mix: float samples, interleaved. */
	audio: { channels: number; sampleRate: number; bitrate: number } | null;
	/** Or a source's sound, copied as it is up to `end` seconds. */
	audioCopy?: { path: string; end: number };
	/** Subtitle tracks, written as timed text (tx3g), as Apple's players show. */
	subtitles?: Array<{
		cues: Array<{ start: number; end: number; text: string }>;
	}>;
	/** The project's details, written into the file. */
	tags?: FileTags;
}

/** A video's frame for the native side to decode into a texture. */
export interface NativeVideoFrame {
	textureId: string;
	path: string;
	streamKey?: string;
	/** In the source, in seconds. */
	time: number;
}

// How many exports the desktop app is making, for the export panel, which
// then offers to change their priority.
let running = 0;
const runningListeners = new Set<() => void>();

function changeRunning({ by }: { by: number }) {
	running += by;
	for (const listener of runningListeners) listener();
}

/** Whether the desktop app is making an export. */
export function isNativeExportRunning(): boolean {
	return running > 0;
}

/** Calls `listener` as exports start and stop; returns how to stop. */
export function subscribeNativeExports(listener: () => void): () => void {
	runningListeners.add(listener);
	return () => {
		runningListeners.delete(listener);
	};
}

/** Where the app has got with an export (`native_export_state`). */
interface NativeExportState {
	/** It has done all it was asked: it waits for the editor. */
	isIdle: boolean;
	/** How much it's done, which only grows. */
	handled: number;
	/** How it ended, once it has. */
	ended: { error: string | null } | null;
}

/** How often, in milliseconds, the app is asked about a call it hasn't
 * answered, and told that the editor is alive. */
export interface NativeExportTiming {
	ask: number;
	alive: number;
}

const TIMING: NativeExportTiming = { ask: 15_000, alive: 10_000 };

// How long the app has to stop an export, before the editor goes on.
const CANCEL_MS = 10_000;

/**
 * One export, made by the desktop app; each call waits while it's behind.
 *
 * An answer can get lost on its way, very rarely: the app would wait for the
 * next frame, and the editor for the answer, for ever. So while a call isn't
 * answered, the app is asked where it's got: if it has nothing to do, twice
 * in a row, there's no answer to come, and the call fails. The other way
 * round, the app hears regularly that the editor is alive, and says it
 * itself when it isn't (apps/desktop/src/render/watch.rs).
 */
export class NativeExportSession {
	private isOpen = true;
	private readonly alive: ReturnType<typeof setInterval>;

	private readonly id: number;
	private readonly pulse?: ExportPulse;
	private readonly timing: NativeExportTiming;

	private constructor({
		id,
		pulse,
		timing,
	}: {
		id: number;
		pulse?: ExportPulse;
		timing: NativeExportTiming;
	}) {
		this.id = id;
		this.pulse = pulse;
		this.timing = timing;
		changeRunning({ by: 1 });
		this.alive = setInterval(() => {
			invoke("native_export_alive", { session: id }).catch(() => {});
		}, timing.alive);
	}

	static async start({
		options,
		pulse,
		timing = TIMING,
	}: {
		options: NativeExportOptions;
		/** Told as the export moves. */
		pulse?: ExportPulse;
		timing?: NativeExportTiming;
	}): Promise<NativeExportSession> {
		const { priority } = useExportPriorityStore.getState();
		const id = await invoke<number>("native_export_start", {
			options: { ...options, priority },
		});
		const session = new NativeExportSession({ id, pulse, timing });
		pulse?.onGivenUp(() => session.cancel());
		return session;
	}

	/** Once it's finished or stopped. */
	private close() {
		if (!this.isOpen) return;
		this.isOpen = false;
		clearInterval(this.alive);
		changeRunning({ by: -1 });
	}

	/** The app's answer to `call`; or that there's none to come, thrown. */
	private answered({
		call,
		isFinish = false,
	}: {
		call: Promise<unknown>;
		isFinish?: boolean;
	}): Promise<void> {
		return new Promise((resolve, reject) => {
			let previous: NativeExportState | null = null;
			let asking = 0;
			const settle = (end: () => void) => {
				clearInterval(timer);
				end();
			};
			const hear = (state: NativeExportState) => {
				asking = 0;
				const isSame =
					previous?.handled === state.handled &&
					previous.isIdle === state.isIdle &&
					!!previous.ended === !!state.ended;
				previous = state;
				if (!isSame) this.pulse?.step();
				if (!isSame || !(state.isIdle || state.ended)) return;
				const isMade = isFinish && state.ended?.error === null;
				settle(() => {
					if (isMade) resolve();
					else reject(new Error(state.ended?.error ?? STUCK_ERROR));
				});
			};
			const timer = setInterval(() => {
				// Questions left unanswered too: nothing gets through.
				if (asking++ >= 3) settle(() => reject(new Error(STUCK_ERROR)));
				else if (asking === 1) {
					invoke<NativeExportState>("native_export_state", {
						session: this.id,
					}).then(hear, () => {
						asking = 0;
					});
				}
			}, this.timing.ask);
			call.then(
				() => {
					this.pulse?.step();
					settle(resolve);
				},
				(error: unknown) => settle(() => reject(error)),
			);
		});
	}

	/** One of the editor's drawings: RGBA, straight alpha. */
	async uploadTexture({
		id,
		width,
		height,
		pixels,
	}: {
		id: string;
		width: number;
		height: number;
		pixels: Uint8ClampedArray;
	}) {
		const bytes = new Uint8Array(
			pixels.buffer,
			pixels.byteOffset,
			pixels.byteLength,
		);
		await this.answered({
			call: invoke("native_export_texture", bytes, {
				headers: {
					session: String(this.id),
					"texture-id": id,
					width: String(width),
					height: String(height),
				},
			}),
		});
	}

	/** The next frame, and the drawings it no longer uses. */
	async frame({
		frame,
		videos,
		released,
	}: {
		frame: FrameDescriptor;
		videos: NativeVideoFrame[];
		released: string[];
	}) {
		await this.answered({
			call: invoke("native_export_frame", {
				session: this.id,
				frame,
				videos,
				released,
			}),
		});
	}

	/**
	 * The mix's next samples, and whether they're its last: the encoder
	 * holds back the end of the sound, and the frames with it, until told.
	 */
	async audio({ samples, isLast }: { samples: Float32Array; isLast: boolean }) {
		const bytes = new Uint8Array(
			samples.buffer,
			samples.byteOffset,
			samples.byteLength,
		);
		await this.answered({
			call: invoke("native_export_audio", bytes, {
				headers: { session: String(this.id), last: String(isLast) },
			}),
		});
	}

	async finish() {
		this.pulse?.finishing();
		try {
			await this.answered({
				call: invoke("native_export_finish", { session: this.id }),
				isFinish: true,
			});
		} finally {
			this.close();
		}
	}

	/** Stops, deleting what was written: waited for, but not for ever. */
	async cancel() {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				invoke("native_export_cancel", { session: this.id }),
				new Promise((resolve) => {
					timer = setTimeout(resolve, CANCEL_MS);
				}),
			]);
		} finally {
			clearTimeout(timer);
			this.close();
		}
	}
}
