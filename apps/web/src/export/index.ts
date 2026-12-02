import type { FrameRate } from "magnetcut-wasm";
import type { FastMode } from "./fast/clips";
import type { ExportFilters } from "./filters";
import type { ExportSubtitles } from "./subtitles";
import { EXPORT_MIME_TYPES } from "./mime-types";
import type {
	ExportAudioSettings,
	ExportCrop,
	ExportVideoCodec,
	ExportVideoQuality,
} from "./settings";

export const EXPORT_QUALITY_VALUES = [
	"low",
	"medium",
	"high",
	"very_high",
] as const;

export const EXPORT_FORMAT_VALUES = ["mp4", "mov", "mkv", "webm"] as const;

export type ExportFormat = (typeof EXPORT_FORMAT_VALUES)[number];
export type ExportQuality = (typeof EXPORT_QUALITY_VALUES)[number];

export interface ExportOptions {
	format: ExportFormat;
	videoCodec: ExportVideoCodec;
	quality: ExportVideoQuality;
	/** The shorter side of the picture; the project's size if none. */
	shortSide?: number;
	/** What's cut from the picture's edges, before it's scaled. */
	crop?: ExportCrop;
	fps?: FrameRate;
	/** None: no sound. */
	audio: ExportAudioSettings | null;
	/** None: no filters. */
	filters?: ExportFilters;
	/** Where the subtitle tracks go: in the picture if not said. */
	subtitles?: ExportSubtitles;
	/** In the desktop app, the file picked in its save dialog, written as it's made. */
	path?: string;
	/** The clips copied out of their files instead of drawn and encoded
	 * (`export/fast`): off if not said. */
	fastMode?: FastMode;
}

/**
 * How an export ended: made, into the file picked or in memory; cancelled;
 * or failed. What one has, the others have as undefined, so each can be
 * asked of any.
 */
export type ExportResult =
	/** Written to the file picked in the desktop app's save dialog. */
	| {
			success: true;
			path: string;
			buffer?: undefined;
			error?: undefined;
			cancelled?: undefined;
	  }
	/** Made in memory, for the browser to download. */
	| {
			success: true;
			buffer: ArrayBuffer;
			path?: undefined;
			error?: undefined;
			cancelled?: undefined;
	  }
	| {
			success: false;
			cancelled: true;
			path?: undefined;
			buffer?: undefined;
			error?: undefined;
	  }
	| {
			success: false;
			error: string;
			path?: undefined;
			buffer?: undefined;
			cancelled?: undefined;
	  };

export interface ExportState {
	isExporting: boolean;
	progress: number;
	result: ExportResult | null;
	/** When the export being made started, by Date.now(). */
	startedAt?: number;
}

export function getExportMimeType({
	format,
}: {
	format: ExportFormat;
}): string {
	return EXPORT_MIME_TYPES[format];
}

export function getExportFileExtension({
	format,
}: {
	format: ExportFormat;
}): string {
	return `.${format}`;
}

export function downloadBuffer({
	buffer,
	filename,
	mimeType,
}: {
	buffer: ArrayBuffer;
	filename: string;
	mimeType: string;
}): void {
	const blob = new Blob([buffer], { type: mimeType });
	const url = URL.createObjectURL(blob);
	const downloadLink = document.createElement("a");
	downloadLink.href = url;
	downloadLink.download = filename;
	document.body.appendChild(downloadLink);
	downloadLink.click();
	document.body.removeChild(downloadLink);
	URL.revokeObjectURL(url);
}
