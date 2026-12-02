import { invoke, isTauri } from "@tauri-apps/api/core";
import { BlobSource, StreamSource, type Source } from "mediabunny";

/** As the desktop app describes a file (apps/desktop/src/media.rs). */
export interface DiskFileInfo {
	path: string;
	name: string;
	size: number;
	lastModified: number;
	/** Its MIME type, by its extension: the editor tells media apart by it. */
	type: string;
}

/**
 * A file on this computer that the desktop app reads where it is, by the piece,
 * rather than one copied into the web view's storage (docs/NATIVE.md).
 */
export class DiskFile {
	readonly path: string;
	readonly name: string;
	readonly size: number;
	readonly lastModified: number;
	readonly type: string;

	constructor({ path, name, size, lastModified, type }: DiskFileInfo) {
		this.path = path;
		this.name = name;
		this.size = size;
		this.lastModified = lastModified;
		this.type = type;
	}

	/**
	 * Bytes `start..end`, fewer only at its end. The desktop app returns at
	 * most so much at once: the rest is asked for until it's all there.
	 */
	async read({ start, end }: { start: number; end: number }) {
		const bytes = new Uint8Array(Math.max(0, end - start));
		let length = 0;
		while (length < bytes.length) {
			const piece = new Uint8Array(
				await invoke<ArrayBuffer>("read_media_file", {
					path: this.path,
					start: start + length,
					end,
				}),
			);
			if (piece.length === 0) break;
			bytes.set(piece, length);
			length += piece.length;
		}
		return length === bytes.length ? bytes : bytes.slice(0, length);
	}

	/** All of it, in memory, as `File.arrayBuffer` would. */
	async arrayBuffer(): Promise<ArrayBuffer> {
		const bytes = await this.read({ start: 0, end: this.size });
		return bytes.buffer;
	}

	/** Its bytes in memory, for what needs a `File`: images, which are small. */
	async toFile(): Promise<File> {
		return new File([await this.arrayBuffer()], this.name, {
			type: this.type,
			lastModified: this.lastModified,
		});
	}
}

/** A media file's bytes: in the web view's storage, or where it is on disk. */
export type MediaFile = File | DiskFile;

/** An object URL for a file in memory; none for one read on disk. */
export function createObjectUrl({ file }: { file: MediaFile }) {
	return file instanceof DiskFile ? undefined : URL.createObjectURL(file);
}

/** Where mediabunny reads a media file from. */
export function createMediaSource({ file }: { file: MediaFile }): Source {
	if (!(file instanceof DiskFile)) return new BlobSource(file);
	return new StreamSource({
		getSize: () => file.size,
		read: (start, end) => file.read({ start, end }),
		prefetchProfile: "fileSystem",
	});
}

/** Whether media can stay where it is: in the desktop app. */
export const canReadDiskFiles = () => isTauri();

/** The open dialog: the files picked, which the editor may read from now on. */
export async function pickDiskFiles(): Promise<DiskFile[]> {
	const infos = await invoke<DiskFileInfo[]>("pick_media_files");
	return infos.map((info) => new DiskFile(info));
}

/** A file the editor was given before, as it is now; null if it's gone. */
export async function openDiskFile({
	path,
}: {
	path: string;
}): Promise<DiskFile | null> {
	const info = await invoke<DiskFileInfo | null>("media_file_info", { path });
	return info ? new DiskFile(info) : null;
}

/**
 * Files the editor has no more use for, as no project it keeps names them:
 * the desktop app stops keeping them for it.
 */
export function forgetDiskFiles({ paths }: { paths: string[] }): Promise<void> {
	return invoke("forget_media_files", { paths });
}

/** Shows a file the editor was given where it is, in Finder or Explorer. */
export function revealDiskFile({ path }: { path: string }): Promise<void> {
	return invoke("reveal_media_file", { path });
}

/**
 * Dropped files as files on disk, where the desktop app knows their paths (on
 * macOS, from the drag pasteboard); the others stay as they are, to be copied.
 */
export async function findDroppedDiskFiles({
	files,
}: {
	files: File[];
}): Promise<MediaFile[]> {
	if (!canReadDiskFiles() || files.length === 0) return files;
	let dropped: DiskFile[];
	try {
		const infos = await invoke<DiskFileInfo[]>("dropped_media_files");
		dropped = infos.map((info) => new DiskFile(info));
	} catch (error) {
		console.warn("Couldn't find the dropped files on disk", error);
		return files;
	}
	return files.map(
		(file) =>
			dropped.find(
				(candidate) =>
					candidate.name === file.name && candidate.size === file.size,
			) ?? file,
	);
}
