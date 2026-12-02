"use client";

import {
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import { TransitionTopIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { Check, Copy, Download, RotateCcw } from "lucide-react";
import type { ExportFormat } from "@/export";
import { useEditor } from "@/editor/use-editor";
import { getChosenOptions } from "@/export/choices";
import { useExportChoicesStore } from "@/export/choices-store";
import {
	estimateSecondsLeft,
	formatDuration,
	formatExportPercent,
} from "@/export/progress";
import {
	describeAudioPassthrough,
	type PassthroughSound,
} from "@/export/passthrough";
import {
	firstHardwareCodec,
	getCodecAvailability,
	getEncoderSpeed,
	getHardwareCodecs,
	getSoftwareCodecs,
	isOffered,
	useHardwareOnlyStore,
} from "@/export/hardware";
import {
	SIZE_PRESETS,
	VIDEO_CODEC_NAMES,
	fitAudioChoice,
	fitExportSize,
	fitVideoCodec,
	getCroppedSize,
	isCropped,
	isNativeOnlyCodec,
	NO_CROP,
	type ExportCrop,
	type ExportVideoCodec,
} from "@/export/settings";
import {
	isNativeExportRunning,
	subscribeNativeExports,
} from "@/export/native";
import { summarizeExport } from "@/export/summary";
import {
	EXPORT_PRIORITIES,
	EXPORT_PRIORITY_DESCRIPTIONS,
	EXPORT_PRIORITY_LABELS,
	isExportPriority,
	useExportPriorityStore,
} from "@/export/priority";
import { getSubtitleTracks } from "@/subtitles/track";
import { ExportAdvanced } from "./export-advanced";
import { ExportSimple } from "./export-simple";
import {
	ExportSummary,
	HardwareOnlyField,
	SegmentedChoice,
} from "./export-parts";
import {
	ExportFast,
	getFastSummary,
	useFastExportInfo,
} from "./export-fast";
import { useEncodableCodecs, useNativeCapabilities } from "./use-export-codecs";
import { useExportAction } from "./use-export-action";
import { frameRateToFloat } from "@/fps/utils";
import { TICKS_PER_SECOND } from "@/wasm";

export function ExportButton() {
	const [isExportPopoverOpen, setIsExportPopoverOpen] = useState(false);
	const editor = useEditor();
	const activeProject = useEditor((e) => e.project.getActiveOrNull());
	const hasProject = !!activeProject;
	// Anyone's export: the panel's, or an agent's.
	const { isExporting, progress } = useEditor((e) =>
		e.project.getExportState(),
	);

	// Closing the panel only hides it: an export goes on, its progress on the
	// button, until it's cancelled in the panel. What's left of one that
	// ended (its error) goes with the panel.
	const handlePopoverOpenChange = ({ open }: { open: boolean }) => {
		if (!open && !editor.project.getExportState().isExporting) {
			editor.project.clearExportState();
		}
		setIsExportPopoverOpen(open);
	};

	return (
		<Popover
			open={isExportPopoverOpen}
			onOpenChange={(open) => handlePopoverOpenChange({ open })}
		>
			{/* The app's own button, as Export inside the panel, not upstream's gradient. */}
			<PopoverTrigger asChild>
				<Button
					size="sm"
					className="relative h-8 gap-1.5 overflow-hidden rounded-sm px-3 tabular-nums"
					onClick={hasProject ? () => setIsExportPopoverOpen(true) : undefined}
					disabled={!hasProject}
					onKeyDown={(event) => {
						if (hasProject && (event.key === "Enter" || event.key === " ")) {
							event.preventDefault();
							setIsExportPopoverOpen(true);
						}
					}}
				>
					{isExporting ? (
						<>
							{`Exporting ${formatExportPercent({ progress })}`}
							<span
								aria-hidden
								className="bg-primary-foreground/50 absolute bottom-0 left-0 h-0.5"
								style={{ width: `${progress * 100}%` }}
							/>
						</>
					) : (
						<>
							<HugeiconsIcon icon={TransitionTopIcon} className="size-3.5!" />
							Export
						</>
					)}
				</Button>
			</PopoverTrigger>
			{hasProject && (
				<ExportPopover
					isOpen={isExportPopoverOpen}
					onOpenChange={setIsExportPopoverOpen}
				/>
			)}
		</Popover>
	);
}

/**
 * How much of the computer the desktop app's export takes: before it starts,
 * and while it runs, which takes a new one at its next frame.
 */
function ExportPriorityField() {
	const priority = useExportPriorityStore((state) => state.priority);
	const setPriority = useExportPriorityStore((state) => state.setPriority);
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-center justify-between gap-3">
				<Label>Priority</Label>
				<Select
					value={priority}
					onValueChange={(next) => {
						if (isExportPriority(next)) setPriority({ priority: next });
					}}
				>
					<SelectTrigger variant="outline" className="w-36">
						<SelectValue />
					</SelectTrigger>
					<SelectContent position="popper">
						{EXPORT_PRIORITIES.map((value) => (
							<SelectItem key={value} value={value}>
								{EXPORT_PRIORITY_LABELS[value]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			<p className="text-muted-foreground text-xs">
				{EXPORT_PRIORITY_DESCRIPTIONS[priority]}
			</p>
		</div>
	);
}

/** How long the export has taken, and has left at its pace: each second. */
function ExportTiming({
	progress,
	startedAt,
}: {
	progress: number;
	startedAt?: number;
}) {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	if (startedAt === undefined) return null;
	const elapsedSeconds = (now - startedAt) / 1000;
	const left = estimateSecondsLeft({ progress, elapsedSeconds });
	return (
		<p className="text-muted-foreground text-xs">
			{`${formatDuration({ seconds: elapsedSeconds })} so far · ${
				left === null
					? "working out the time left"
					: `about ${formatDuration({ seconds: left })} left`
			}`}
		</p>
	);
}

/**
 * The source's sound Export could copy into this container, if the
 * soundtrack is one file's, uncut: asked when the panel opens and when the
 * container changes.
 */
function usePassthroughInfo({
	format,
}: {
	format: ExportFormat;
}): PassthroughSound | null {
	const editor = useEditor();
	const [info, setInfo] = useState<PassthroughSound | null>(null);
	useEffect(() => {
		let isCurrent = true;
		describeAudioPassthrough({
			tracks: editor.scenes.getActiveScene().tracks,
			mediaAssets: editor.media.getAssets(),
			duration: editor.timeline.getTotalDuration(),
			format,
		})
			.then((found) => {
				if (isCurrent) setInfo(found);
			})
			.catch((error: unknown) => {
				console.error("Couldn't read the source's sound:", error);
				if (isCurrent) setInfo(null);
			});
		return () => {
			isCurrent = false;
		};
	}, [editor, format]);
	return info;
}

function ExportPopover({
	isOpen,
	onOpenChange,
}: {
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const editor = useEditor();
	const action = useExportAction({ isOpen, onOpenChange });
	const { isExporting, progress } = action;
	const activeProject = useEditor((e) => e.project.getActive());
	const choices = useExportChoicesStore((state) => state.choices);
	const setChoices = useExportChoicesStore((state) => state.setChoices);
	const {
		format,
		videoCodec,
		qualityMode,
		audioCodec,
		audioKbps,
		subtitles,
		panelMode,
	} = choices;
	const options = getChosenOptions({ choices });
	const { quality, shortSide, audio, filters, fastMode = "off" } = options;
	const sceneTracks = useEditor((e) => e.scenes.getActiveScene().tracks);
	const hasSubtitles = getSubtitleTracks({ tracks: sceneTracks }).length > 0;
	const isFast = panelMode === "fast";
	const fastInfo = useFastExportInfo({
		tracks: sceneTracks,
		mode: fastMode,
		format,
		copiesSound: !!audio?.passthrough,
	});

	// The crop is the film's, not the settings': it starts afresh each time.
	const [crop, setCrop] = useState<ExportCrop>(NO_CROP);
	const [isCustomSize, setIsCustomSize] = useState(
		shortSide !== undefined &&
			!SIZE_PRESETS.some((preset) => preset.shortSide === shortSide),
	);

	const canvasSize = activeProject.settings.canvasSize;
	const picture = getCroppedSize({ canvas: canvasSize, crop });
	const outputSize = fitExportSize({ canvas: canvasSize, shortSide, crop });
	const allEncodable = useEncodableCodecs({ ...outputSize, format });
	const native = useNativeCapabilities();
	const hardwareOnly = useHardwareOnlyStore((state) => state.hardwareOnly);
	const setHardwareOnly = useHardwareOnlyStore(
		(state) => state.setHardwareOnly,
	);
	// The codecs encoded in hardware here, in this format: none known where
	// the app's own export doesn't make it.
	const hardware = useMemo(
		() => getHardwareCodecs({ native, format }),
		[native, format],
	);
	/** How a codec is to be had here, in this format or a preset's. */
	const availabilityOf = ({
		codec,
		format: of,
	}: {
		codec: ExportVideoCodec;
		format: ExportFormat;
	}) =>
		getCodecAvailability({
			codec,
			encodable: allEncodable,
			hardware:
				of === format ? hardware : getHardwareCodecs({ native, format: of }),
			hardwareOnly,
		});
	const availability = availabilityOf({ codec: videoCodec, format });
	// This format's codecs encoded in software, which keeping to hardware
	// leaves out: the switch is shown only when there are some.
	const softwareNames = getSoftwareCodecs({
		format,
		encodable: allEncodable,
		hardware,
	}).map((codec) => VIDEO_CODEC_NAMES[codec]);
	const speed = getEncoderSpeed({ codec: videoCodec, hardware });
	const isNativeRunning = useSyncExternalStore(
		subscribeNativeExports,
		isNativeExportRunning,
		() => false,
	);
	const isProRes = isNativeOnlyCodec(videoCodec);
	// Kept by the Mac's encoders: H.264 and HEVC on Apple silicon, AV1 on any.
	const canKeepQuality =
		(!!native?.constantQuality &&
			(videoCodec === "avc" || videoCodec === "hevc")) ||
		(!!native?.videoCodecs.includes("av1") && videoCodec === "av1");
	const fps = options.fps ?? activeProject.settings.fps;
	const passthroughInfo = usePassthroughInfo({ format });
	const duration = editor.timeline.getTotalDuration() / TICKS_PER_SECOND;
	const canEncode = isOffered({ availability });
	const cantEncodeReason =
		availability === "left-out"
			? `${VIDEO_CODEC_NAMES[videoCodec]} is encoded in software here: choose another codec, or turn off Hardware-accelerated only.`
			: availability === "unavailable"
				? `This computer can't encode ${VIDEO_CODEC_NAMES[videoCodec]} at ${outputSize.width}×${outputSize.height}.`
				: null;

	const handleHardwareOnly = ({ checked }: { checked: boolean }) => {
		setHardwareOnly({ hardwareOnly: checked });
		// The Simple mode picks again by itself; Advanced keeps its codec
		// unless it's one now left out, for the first of the format's in
		// hardware.
		if (checked && panelMode === "advanced" && availability === "software") {
			const codec = firstHardwareCodec({
				format,
				encodable: allEncodable,
				hardware,
			});
			if (codec) setChoices({ choices: { videoCodec: codec } });
		}
	};

	const handleFormatChange = ({ value }: { value: ExportFormat }) => {
		const audioChoice = fitAudioChoice({
			format: value,
			codec: audioCodec,
			kbps: audioKbps,
		});
		setChoices({
			choices: {
				format: value,
				videoCodec: fitVideoCodec({ format: value, codec: videoCodec }),
				audioCodec: audioChoice.codec,
				audioKbps: audioChoice.kbps,
			},
		});
	};

	const handleExport = () =>
		action.start({
			options: {
				format,
				videoCodec,
				quality,
				shortSide,
				crop: isCropped({ crop }) ? crop : undefined,
				fps,
				audio,
				filters,
				subtitles: hasSubtitles ? subtitles : undefined,
				fastMode,
			},
		});

	const projectFps = frameRateToFloat(activeProject.settings.fps);
	const isSimple = panelMode === "simple";
	const keepsQuality = qualityMode === "constant" && canKeepQuality && !isProRes;
	const summary = summarizeExport({
		choices,
		picture,
		output: outputSize,
		fps: frameRateToFloat(fps),
		duration,
		passthrough: passthroughInfo,
		keepsQuality,
		tags: activeProject.metadata.tags ?? {},
	});

	return (
		<PopoverContent
			className="bg-background mr-4 flex max-h-(--radix-popover-content-available-height) w-[400px] flex-col overflow-y-auto p-0"
			// The panel itself, not its first control, the modes' switch, which
			// would show its focus ring each time the panel opens: Tab moves into
			// the controls from here.
			onOpenAutoFocus={(event) => {
				event.preventDefault();
				if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
			}}
		>
			{action.error !== null ? (
				<ExportError error={action.error} onRetry={handleExport} />
			) : (
				<>
					<div className="flex items-center justify-between border-b px-4 py-3">
						<h3 className="text-sm font-medium">
							{isExporting ? "Exporting" : "Export"}
						</h3>
					</div>

					<div className="flex flex-col">
						{!isExporting && (
							<>
								<div className="flex flex-col">
									<div className="px-4 pt-4">
										<SegmentedChoice
											label="How to export"
											value={panelMode}
											options={[
												{ value: "simple", label: "Simple" },
												{ value: "advanced", label: "Advanced" },
												{ value: "fast", label: "Fast" },
											]}
											onChange={({ value }) => setChoices({ choices: { panelMode: value } })}
										/>
									</div>
									{isFast ? (
										<ExportFast
											choices={choices}
											setChoices={setChoices}
											info={fastInfo}
											onFormatChange={handleFormatChange}
										/>
									) : isSimple ? (
										<ExportSimple
											choices={choices}
											setChoices={setChoices}
											native={native}
											picture={picture}
											projectFps={projectFps}
											duration={duration}
											copiedBitrate={passthroughInfo?.bitrate ?? null}
										/>
									) : (
										<ExportAdvanced
											choices={choices}
											setChoices={setChoices}
											native={native}
											availabilityOf={availabilityOf}
											onFormatChange={handleFormatChange}
											hasSubtitles={hasSubtitles}
											canKeepQuality={canKeepQuality}
											videoBitrate={summary.videoBitrate}
											shortSide={shortSide}
											picture={picture}
											outputSize={outputSize}
											canvasSize={canvasSize}
											crop={crop}
											onCropChange={({ crop: next }) => setCrop(next)}
											isCustomSize={isCustomSize}
											onCustomSizeChange={({ isCustom }) => setIsCustomSize(isCustom)}
											projectFps={projectFps}
											passthrough={passthroughInfo}
										/>
									)}
								</div>

								<div className="bg-muted/30 flex flex-col gap-4 border-t px-4 py-4">
									{isFast ? (
										<ExportSummary
											details={getFastSummary({ info: fastInfo, choices })}
										/>
									) : (
										<div className="flex flex-col gap-2">
											<ExportSummary
												title={VIDEO_CODEC_NAMES[videoCodec]}
												details={summary.details}
												size={summary.size}
												speed={speed}
											/>
											{summary.limitWarning && (
												<p className="text-xs text-amber-700 dark:text-amber-300">
													{summary.limitWarning}
												</p>
											)}
											{cantEncodeReason && (
												<p className="text-xs text-amber-700 dark:text-amber-300">
													{cantEncodeReason}
												</p>
											)}
										</div>
									)}
									{summary.tags && (
										<div className="flex flex-col gap-0.5 text-xs">
											<p className="text-muted-foreground">{summary.tags.text}</p>
											{summary.tags.warning && (
												<p className="text-amber-700 dark:text-amber-300">
													{summary.tags.warning}
												</p>
											)}
										</div>
									)}
									{!isFast && (softwareNames.length > 0 || native?.priority) && (
										<div className="flex flex-col gap-3 border-t pt-3">
											{softwareNames.length > 0 && (
												<HardwareOnlyField
													checked={hardwareOnly}
													leftOut={softwareNames}
													onChange={handleHardwareOnly}
												/>
											)}
											{native?.priority && <ExportPriorityField />}
										</div>
									)}
									<Button
										onClick={handleExport}
										className="w-full gap-2"
										disabled={isFast ? !fastInfo || !!fastInfo.problem : !canEncode}
									>
										<Download className="size-4" />
										Export
									</Button>
								</div>
							</>
						)}

						{isExporting && (
							<div className="flex flex-col gap-4 px-4 py-4">
								<div className="flex flex-col gap-2">
									<div className="flex items-baseline justify-between gap-3">
										<span className="text-3xl font-semibold tabular-nums">
											{formatExportPercent({ progress })}
										</span>
										<ExportTiming
											progress={progress}
											startedAt={action.startedAt}
										/>
									</div>
									<Progress value={progress * 100} className="w-full" />
								</div>

								{native?.priority && isNativeRunning && <ExportPriorityField />}

								<Button
									variant="outline"
									className="w-full"
									onClick={action.cancel}
								>
									Cancel export
								</Button>
							</div>
						)}
					</div>
				</>
			)}
		</PopoverContent>
	);
}

function ExportError({
	error,
	onRetry,
}: {
	error: string;
	onRetry: () => void;
}) {
	const [copied, setCopied] = useState(false);

	const handleCopy = async () => {
		await navigator.clipboard.writeText(error);
		setCopied(true);
		setTimeout(() => setCopied(false), 1000);
	};

	return (
		<div className="space-y-4 p-3">
			<div className="flex flex-col gap-1.5">
				<p className="text-destructive text-sm font-medium">Export failed</p>
				<p className="text-muted-foreground text-xs">{error}</p>
			</div>

			<div className="flex gap-2">
				<Button
					variant="outline"
					size="sm"
					className="h-8 flex-1 text-xs"
					onClick={handleCopy}
				>
					{copied ? <Check className="text-constructive" /> : <Copy />}
					Copy
				</Button>
				<Button
					variant="outline"
					size="sm"
					className="h-8 flex-1 text-xs"
					onClick={onRetry}
				>
					<RotateCcw />
					Retry
				</Button>
			</div>
		</div>
	);
}
