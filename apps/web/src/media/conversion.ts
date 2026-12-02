import {
	ALL_FORMATS,
	BufferTarget,
	Conversion,
	Input,
	Output,
	StreamTarget,
	type ConversionOptions,
} from "mediabunny";
import type { ExportFormat } from "@/export";
import { adoptSavedFile, openFolderFile } from "@/export/disk-target";
import { EXPORT_MIME_TYPES } from "@/export/mime-types";
import { createOutputFormat } from "@/export/output-format";
import { createMediaSource, type MediaFile } from "@/media/disk-file";
import { checkEncoderColour } from "@/media/encoder-colour";
import { FILE_CHUNK_SIZE } from "@/services/renderer/scene-exporter";

// A media file converted by mediabunny, for Conform (export/fast/convert.ts)
// and for proxies (media/proxy.ts): what's converted is theirs to choose,
// where it goes and how it's cancelled the same for both.

/** What's converted, and how: the tracks and the part. */
export type ConversionChoices = Pick<
	ConversionOptions,
	"video" | "audio" | "trim"
>;

/**
 * Converts `file` into a file `name`: written to `folder` in the desktop app
 * and given to the editor, or kept in memory in a browser. Cancelled with
 * `signal`, leaving nothing behind.
 */
export async function convertMediaFile({
	file,
	name,
	format,
	folder,
	choose,
	signal,
	onProgress,
	fileName,
	nothingToConvert,
	emptyMessage,
}: {
	file: MediaFile;
	name: string;
	format: ExportFormat;
	/** The desktop app's folder to write in; none in a browser. */
	folder: string | null;
	/** The conversion's choices, made once the file is open. */
	choose: ({ input }: { input: Input }) => Promise<ConversionChoices>;
	signal?: AbortSignal;
	onProgress?: (progress: number) => void;
	/** The file's name, for what's said when it fails. */
	fileName: string;
	/** Why it can't be converted, where mediabunny gives no reason. */
	nothingToConvert: string;
	/** What's said when it comes out empty. */
	emptyMessage: string;
}): Promise<MediaFile> {
	const input = new Input({
		source: createMediaSource({ file }),
		formats: ALL_FORMATS,
	});
	const opened = folder ? await openFolderFile({ folder, name }) : null;
	// mediabunny closes its stream when it's done and when it's cancelled: the
	// file is kept only once the conversion has finished.
	const writer = opened?.file.writable.getWriter();
	const destination = writer
		? new StreamTarget(
				new WritableStream({
					write: (chunk) => writer.write(chunk),
				}),
				{ chunked: true, chunkSize: FILE_CHUNK_SIZE },
			)
		: new BufferTarget();
	try {
		// WebKit's H.264 says it's full range when it isn't (media/encoder-colour.ts).
		checkEncoderColour();
		const output = new Output({
			format: createOutputFormat({ format, isStreamed: !!writer }),
			target: destination,
		});
		const conversion = await Conversion.init({
			input,
			output,
			...(await choose({ input })),
			showWarnings: false,
		});
		if (!conversion.isValid) {
			const reasons = conversion.discardedTracks.map(({ reason }) => reason);
			throw new Error(
				`"${fileName}" can't be converted here (${reasons.join(", ") || nothingToConvert}).`,
			);
		}
		const cancel = () => void conversion.cancel();
		signal?.addEventListener("abort", cancel, { once: true });
		conversion.onProgress = (progress) => onProgress?.(progress);
		try {
			await conversion.execute();
		} finally {
			signal?.removeEventListener("abort", cancel);
		}
		if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");

		if (writer && opened) {
			await writer.close();
			return await adoptSavedFile({ path: opened.path });
		}
		const buffer =
			destination instanceof BufferTarget ? destination.buffer : null;
		if (!buffer) throw new Error(emptyMessage);
		return new File([buffer], name, { type: EXPORT_MIME_TYPES[format] });
	} catch (error) {
		writer?.releaseLock();
		await opened?.file.discard();
		throw error;
	} finally {
		input.dispose();
	}
}
