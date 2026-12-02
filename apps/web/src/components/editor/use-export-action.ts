import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useEditor } from "@/editor/use-editor";
import {
	downloadBuffer,
	getExportFileExtension,
	getExportMimeType,
	type ExportOptions,
} from "@/export";
import {
	getRevealLabel,
	isSamePath,
	pickExportFile,
	revealExportFile,
} from "@/export/disk-target";
import { canReadDiskFiles } from "@/media/disk-file";

/**
 * An export started from the panel, in whichever mode, and anyone's
 * followed: the desktop app asks where first; what's made is saved and said,
 * and the panel closes; a failure is shown in the panel, or said where it's
 * seen if the panel is closed.
 */
export function useExportAction({
	isOpen,
	onOpenChange,
}: {
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
}): {
	isExporting: boolean;
	progress: number;
	/** When the export being made started, by Date.now(). */
	startedAt?: number;
	/** Why the last export failed, until it's forgotten: null otherwise. */
	error: string | null;
	start: ({
		options,
	}: {
		options: Omit<ExportOptions, "path">;
	}) => Promise<void>;
	cancel: () => void;
} {
	const editor = useEditor();
	// Whether it's open as an export ends: one that fails with the panel
	// closed says so where it's seen.
	const isOpenRef = useRef(isOpen);
	useEffect(() => {
		isOpenRef.current = isOpen;
	}, [isOpen]);
	const activeProject = useEditor((e) => e.project.getActive());
	const { isExporting, progress, result, startedAt } = useEditor((e) =>
		e.project.getExportState(),
	);

	const start = async ({
		options,
	}: {
		options: Omit<ExportOptions, "path">;
	}) => {
		if (!activeProject) return;
		const { format } = options;

		// The desktop app asks where first, and writes the file as it goes.
		let path: string | undefined;
		if (canReadDiskFiles()) {
			// Beside the footage, as HandBrake does.
			const assets = editor.media.getAssets();
			const footage = assets.find((asset) => asset.path);
			const picked = await pickExportFile({
				name: activeProject.metadata.name,
				extension: format,
				besidePath: footage?.path,
			});
			if (!picked) return;
			// The export reads the project's files: it can't take one's place.
			const isProjectFile = assets.some(
				(asset) => asset.path && isSamePath({ a: asset.path, b: picked }),
			);
			if (isProjectFile) {
				toast.error("That file is in this project", {
					description: "Export to another name, or another folder.",
				});
				return;
			}
			path = picked;
		}

		const result = await editor.project.export({
			options: { ...options, path },
		});
		if (result.cancelled) {
			editor.project.clearExportState();
			return;
		}
		if (!result.success) {
			// The panel shows the error; closed, it's said, and opens on it.
			if (!isOpenRef.current) {
				toast.error("The export failed", {
					description: result.error,
					action: { label: "Show", onClick: () => onOpenChange(true) },
				});
			}
			return;
		}

		if (result.path) {
			const savedPath = result.path;
			toast.success(`Exported ${savedPath.split(/[\\/]/).pop()}`, {
				action: {
					label: getRevealLabel(),
					onClick: () => {
						revealExportFile({ path: savedPath }).catch((error: unknown) =>
							console.error("Couldn't show the export:", error),
						);
					},
				},
			});
			editor.project.clearExportState();
			onOpenChange(false);
			return;
		}

		if (result.buffer) {
			downloadBuffer({
				buffer: result.buffer,
				filename: `${activeProject.metadata.name}${getExportFileExtension({ format })}`,
				mimeType: getExportMimeType({ format }),
			});
			editor.project.clearExportState();
			onOpenChange(false);
		}
	};

	return {
		isExporting,
		progress,
		startedAt,
		error:
			result && !result.success
				? result.error || "Unknown error occurred"
				: null,
		start,
		cancel: () => editor.project.cancelExport(),
	};
}
