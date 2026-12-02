import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Section,
	SectionContent,
	SectionField,
	SectionFields,
	SectionHeader,
	SectionTitle,
} from "@/components/section";
import { useEditor } from "@/editor/use-editor";
import {
	EXPORT_FORMAT_VALUES,
	EXPORT_QUALITY_VALUES,
	type ExportFormat,
	type ExportQuality,
} from "@/export";
import {
	BUILT_IN_PRESETS,
	MIN_SHORT_SIDE,
	QUALITY_MODES,
	getPresetChoices,
	isSameExport,
	type ExportChoices,
	type QualityMode,
} from "@/export/choices";
import { useExportChoicesStore } from "@/export/choices-store";
import { FILTER_STRENGTHS, type FilterStrength } from "@/export/filters";
import { isOffered, type CodecAvailability } from "@/export/hardware";
import type { NativeCapabilities } from "@/export/native";
import type { PassthroughSound } from "@/export/passthrough";
import {
	AUDIO_BITRATES,
	AUDIO_CODEC_NAMES,
	DEFAULT_AUDIO_KBPS,
	FORMAT_CODECS,
	FORMAT_NAMES,
	FRAME_RATE_PRESETS,
	LOUDNESS_TARGETS,
	NO_CROP,
	SIZE_PRESETS,
	VIDEO_CODEC_NAMES,
	isCropped,
	isNativeOnlyCodec,
	type ExportCrop,
	type ExportVideoCodec,
} from "@/export/settings";
import {
	EXPORT_SUBTITLE_MODES,
	SUBTITLE_MODE_NAMES,
	canHoldSubtitleTracks,
} from "@/export/subtitles";
import {
	getChannelsName,
	getCodecName,
	getCopiedSound,
} from "@/export/summary";

// The export panel's Advanced mode: HandBrake's settings, a section each,
// and the presets that fill them in.

/** How a codec is to be had here in a format (`getCodecAvailability`). */
type AvailabilityOf = ({
	codec,
	format,
}: {
	codec: ExportVideoCodec;
	format: ExportFormat;
}) => CodecAvailability;

function isExportFormat(value: string): value is ExportFormat {
	return EXPORT_FORMAT_VALUES.some((formatValue) => formatValue === value);
}

function isExportQuality(value: string): value is ExportQuality {
	return EXPORT_QUALITY_VALUES.some((qualityValue) => qualityValue === value);
}

const FILTER_STRENGTH_LABELS: Record<FilterStrength, string> = {
	off: "Off",
	light: "Light",
	medium: "Medium",
	strong: "Strong",
};

function isFilterStrength(value: string): value is FilterStrength {
	return FILTER_STRENGTHS.some((strength) => strength === value);
}

function FilterStrengthSelect({
	value,
	onChange,
}: {
	value: FilterStrength;
	onChange: ({ value }: { value: FilterStrength }) => void;
}) {
	return (
		<Select
			value={value}
			onValueChange={(next) => {
				if (isFilterStrength(next)) onChange({ value: next });
			}}
		>
			<SelectTrigger variant="outline">
				<SelectValue />
			</SelectTrigger>
			<SelectContent position="popper">
				{FILTER_STRENGTHS.map((strength) => (
					<SelectItem key={strength} value={strength}>
						{FILTER_STRENGTH_LABELS[strength]}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

const QUALITY_MODE_LABELS: Record<QualityMode, string> = {
	level: "Level",
	bitrate: "Bitrate",
	size: "File size",
	constant: "Constant",
};

function isQualityMode(value: string): value is QualityMode {
	return QUALITY_MODES.some((mode) => mode === value);
}

/** Beside a codec, or a preset in it: why it can't be chosen, or that it's
 * slow. */
function getCodecNote({
	availability,
}: {
	availability: CodecAvailability;
}): string {
	switch (availability) {
		case "unavailable":
			return " (not on this computer)";
		case "software":
		case "left-out":
			return " (in software)";
		case "available":
			return "";
	}
}

/**
 * A width and height of your own, the picture's shape kept: what's typed is
 * applied on Enter or on leaving the field, as the shorter side it makes.
 */
function CustomSizeFields({
	size,
	picture,
	onShortSideChange,
}: {
	size: { width: number; height: number };
	picture: { width: number; height: number };
	onShortSideChange: ({ shortSide }: { shortSide: number }) => void;
}) {
	type Side = "width" | "height";
	const [draft, setDraft] = useState<{ side: Side; text: string } | null>(null);
	const commit = () => {
		if (!draft) return;
		setDraft(null);
		const value = Number(draft.text);
		if (!(value > 0)) return;
		const shortSide =
			(value / picture[draft.side]) * Math.min(picture.width, picture.height);
		onShortSideChange({ shortSide: Math.max(MIN_SHORT_SIDE, shortSide) });
	};
	const renderField = ({ side, label }: { side: Side; label: string }) => (
		<Input
			type="number"
			min={MIN_SHORT_SIDE}
			step={2}
			aria-label={label}
			value={draft?.side === side ? draft.text : String(size[side])}
			onChange={(event) => setDraft({ side, text: event.target.value })}
			onBlur={commit}
			onKeyDown={(event) => {
				if (event.key === "Enter") commit();
			}}
		/>
	);
	return (
		<div className="flex items-center gap-2">
			{renderField({ side: "width", label: "Width" })}
			<span className="text-muted-foreground text-sm">×</span>
			{renderField({ side: "height", label: "Height" })}
		</div>
	);
}

const CROP_SIDES: { side: keyof ExportCrop; label: string }[] = [
	{ side: "top", label: "Top" },
	{ side: "bottom", label: "Bottom" },
	{ side: "left", label: "Left" },
	{ side: "right", label: "Right" },
];

/** The crop, side by side, and a button that finds the black bars. */
function CropFields({
	crop,
	canvas,
	onCropChange,
}: {
	crop: ExportCrop;
	canvas: { width: number; height: number };
	onCropChange: ({ crop }: { crop: ExportCrop }) => void;
}) {
	const editor = useEditor();
	const [isFinding, setIsFinding] = useState(false);
	const [finding, setFinding] = useState<string | null>(null);

	const handleFind = async () => {
		setIsFinding(true);
		setFinding(null);
		try {
			const found = await editor.renderer.detectBlackBars();
			if (!found) return;
			onCropChange({ crop: found });
			setFinding(isCropped({ crop: found }) ? null : "No black bars found");
		} catch (error) {
			console.error("Couldn't look for black bars:", error);
			setFinding("Couldn't look for black bars");
		} finally {
			setIsFinding(false);
		}
	};

	const setSide = ({
		side,
		value,
	}: {
		side: keyof ExportCrop;
		value: number;
	}) => {
		const across =
			side === "top" || side === "bottom" ? canvas.height : canvas.width;
		const opposite = {
			top: "bottom",
			bottom: "top",
			left: "right",
			right: "left",
		} as const;
		// Whole pixels, leaving some picture; the size encoded is made even.
		const most = across - crop[opposite[side]] - MIN_SHORT_SIDE;
		const pixels = Math.floor(Math.max(0, Math.min(value, most)));
		onCropChange({ crop: { ...crop, [side]: pixels } });
	};

	return (
		<div className="flex flex-col gap-2">
			<div className="grid grid-cols-4 gap-2">
				{CROP_SIDES.map(({ side, label }) => (
					<div key={side} className="flex flex-col gap-1">
						<Label
							htmlFor={`crop-${side}`}
							className="text-muted-foreground text-xs"
						>
							{label}
						</Label>
						<Input
							id={`crop-${side}`}
							type="number"
							min={0}
							step={2}
							value={crop[side]}
							onChange={(event) =>
								setSide({ side, value: Number(event.target.value) || 0 })
							}
						/>
					</div>
				))}
			</div>
			<div className="flex items-center gap-2">
				<Button
					variant="outline"
					size="sm"
					disabled={isFinding}
					onClick={() => void handleFind()}
				>
					{isFinding ? "Looking for black bars…" : "Find black bars"}
				</Button>
				{isCropped({ crop }) && !isFinding && (
					<Button
						variant="ghost"
						size="sm"
						onClick={() => {
							onCropChange({ crop: NO_CROP });
							setFinding(null);
						}}
					>
						No crop
					</Button>
				)}
				{finding && (
					<span className="text-muted-foreground text-xs">{finding}</span>
				)}
			</div>
		</div>
	);
}

/** The presets, built in and your own: chosen from, saved and removed. */
function ExportPresetPicker({
	availabilityOf,
}: {
	availabilityOf: AvailabilityOf;
}) {
	const choices = useExportChoicesStore((state) => state.choices);
	const presets = useExportChoicesStore((state) => state.presets);
	const setChoices = useExportChoicesStore((state) => state.setChoices);
	const savePreset = useExportChoicesStore((state) => state.savePreset);
	const removePreset = useExportChoicesStore((state) => state.removePreset);
	// The name being typed for a new preset; none when not saving one.
	const [newName, setNewName] = useState<string | null>(null);
	const nameInput = useRef<HTMLInputElement>(null);
	const isNaming = newName !== null;
	useEffect(() => {
		if (isNaming) nameInput.current?.focus();
	}, [isNaming]);
	const allPresets = [...presets, ...BUILT_IN_PRESETS];
	const current = allPresets.find((preset) =>
		isSameExport({ a: preset.choices, b: choices }),
	);
	const ownCurrent = presets.find((preset) => preset.id === current?.id);

	const handleSave = () => {
		const name = newName?.trim();
		if (!name) return;
		savePreset({ name });
		setNewName(null);
	};

	return (
		<div className="flex flex-col gap-2 border-b px-4 py-4">
			<div className="flex gap-2">
				<Select
					value={current?.id ?? "custom"}
					onValueChange={(id) => {
						const preset = allPresets.find((candidate) => candidate.id === id);
						if (preset) {
							setChoices({ choices: getPresetChoices({ preset, choices }) });
						}
					}}
				>
					<SelectTrigger variant="outline" className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent position="popper">
						{!current && <SelectItem value="custom">Custom</SelectItem>}
						{presets.length > 0 && (
							<SelectGroup>
								<SelectLabel>Yours</SelectLabel>
								{presets.map((preset) => (
									<SelectItem key={preset.id} value={preset.id}>
										{preset.name}
									</SelectItem>
								))}
							</SelectGroup>
						)}
						<SelectGroup>
							<SelectLabel>Built in</SelectLabel>
							{BUILT_IN_PRESETS.map((preset) => {
								const availability = availabilityOf({
									codec: preset.choices.videoCodec,
									format: preset.choices.format,
								});
								return (
									<SelectItem
										key={preset.id}
										value={preset.id}
										disabled={!isOffered({ availability })}
									>
										{preset.name}
										{getCodecNote({ availability })}
									</SelectItem>
								);
							})}
						</SelectGroup>
					</SelectContent>
				</Select>
				{ownCurrent ? (
					<Button
						variant="outline"
						className="size-9 shrink-0 p-0"
						aria-label={`Remove the preset ${ownCurrent.name}`}
						onClick={() => removePreset({ id: ownCurrent.id })}
					>
						<Trash2 />
					</Button>
				) : (
					<Button
						variant="outline"
						onClick={() => setNewName(newName === null ? "" : null)}
					>
						Save
					</Button>
				)}
			</div>
			{newName !== null && (
				<form
					className="flex gap-2"
					onSubmit={(event) => {
						event.preventDefault();
						handleSave();
					}}
				>
					<Input
						ref={nameInput}
						placeholder="Preset name"
						aria-label="Preset name"
						value={newName}
						onChange={(event) => setNewName(event.target.value)}
					/>
					<Button type="submit" disabled={!newName.trim()}>
						Save
					</Button>
				</form>
			)}
		</div>
	);
}

/** The Advanced mode's settings, under the presets: format, quality, size,
 * filters and sound. */
export function ExportAdvanced({
	choices,
	setChoices,
	native,
	availabilityOf,
	onFormatChange,
	hasSubtitles,
	canKeepQuality,
	videoBitrate,
	shortSide,
	picture,
	outputSize,
	canvasSize,
	crop,
	onCropChange,
	isCustomSize,
	onCustomSizeChange,
	projectFps,
	passthrough,
}: {
	choices: ExportChoices;
	setChoices: ({ choices }: { choices: Partial<ExportChoices> }) => void;
	/** What the desktop app's own export does here: none where there's none. */
	native: NativeCapabilities | null;
	availabilityOf: AvailabilityOf;
	onFormatChange: ({ value }: { value: ExportFormat }) => void;
	/** Whether the timeline has subtitle tracks. */
	hasSubtitles: boolean;
	/** Whether the Mac's encoder keeps the constant quality chosen. */
	canKeepQuality: boolean;
	/** The bitrate the summary says, in bits a second: ProRes's own. */
	videoBitrate: number;
	/** The shorter side chosen; the picture's if none. */
	shortSide?: number;
	/** The picture's size, after any crop. */
	picture: { width: number; height: number };
	/** The size encoded. */
	outputSize: { width: number; height: number };
	/** The project's size, which the crop is in. */
	canvasSize: { width: number; height: number };
	crop: ExportCrop;
	onCropChange: ({ crop }: { crop: ExportCrop }) => void;
	/** Whether the size is your own rather than a preset's. */
	isCustomSize: boolean;
	onCustomSizeChange: ({ isCustom }: { isCustom: boolean }) => void;
	projectFps: number;
	/** The source's sound Export could copy into this container. */
	passthrough: PassthroughSound | null;
}) {
	const {
		format,
		videoCodec,
		qualityMode,
		level,
		videoKbps,
		megabytes,
		constantQuality,
		fpsLabel,
		hasAudio,
		audioPassthrough,
		audioCodec,
		audioKbps,
		channels,
		loudness,
		deinterlace,
		denoise,
		sharpen,
		subtitles,
	} = choices;
	const pictureShortSide = Math.min(picture.width, picture.height);
	// QuickTime takes them from the Mac's own export only.
	const canTrackSubtitles =
		canHoldSubtitleTracks({ format }) ||
		(!!native?.subtitleTracks && format === "mov");
	const isProRes = isNativeOnlyCodec(videoCodec);
	const qualityModes = QUALITY_MODES.filter(
		(mode) => mode !== "constant" || !!native || qualityMode === mode,
	);
	const copied = getCopiedSound({ choices, passthrough });

	return (
		<>
			<ExportPresetPicker availabilityOf={availabilityOf} />
			<Section collapsible defaultOpen={false} showTopBorder={false}>
				<SectionHeader>
					<SectionTitle>Format</SectionTitle>
				</SectionHeader>
				<SectionContent>
					<SectionFields>
						<SectionField label="Container">
							<Select
								value={format}
								onValueChange={(value) => {
									if (isExportFormat(value)) {
										onFormatChange({ value });
									}
								}}
							>
								<SelectTrigger variant="outline">
									<SelectValue />
								</SelectTrigger>
								<SelectContent position="popper">
									{EXPORT_FORMAT_VALUES.map((value) => (
										<SelectItem key={value} value={value}>
											{FORMAT_NAMES[value]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</SectionField>
						<SectionField label="Video">
							<Select
								value={videoCodec}
								onValueChange={(value) => {
									const codec = FORMAT_CODECS[format].video.find(
										(candidate) => candidate === value,
									);
									if (codec) setChoices({ choices: { videoCodec: codec } });
								}}
							>
								<SelectTrigger variant="outline">
									<SelectValue />
								</SelectTrigger>
								<SelectContent position="popper">
									{FORMAT_CODECS[format].video.map((codec) => {
										const offer = availabilityOf({ codec, format });
										return (
											<SelectItem
												key={codec}
												value={codec}
												disabled={!isOffered({ availability: offer })}
											>
												{VIDEO_CODEC_NAMES[codec]}
												{getCodecNote({ availability: offer })}
											</SelectItem>
										);
									})}
								</SelectContent>
							</Select>
						</SectionField>
						{hasSubtitles && (
							<SectionField label="Subtitles">
								<Select
									value={subtitles}
									onValueChange={(value) => {
										const mode = EXPORT_SUBTITLE_MODES.find(
											(candidate) => candidate === value,
										);
										if (mode) setChoices({ choices: { subtitles: mode } });
									}}
								>
									<SelectTrigger variant="outline">
										<SelectValue />
									</SelectTrigger>
									<SelectContent position="popper">
										{EXPORT_SUBTITLE_MODES.map((mode) => (
											<SelectItem
												key={mode}
												value={mode}
												disabled={mode !== "picture" && !canTrackSubtitles}
											>
												{SUBTITLE_MODE_NAMES[mode]}
												{mode !== "picture" && !canTrackSubtitles
													? " (not in QuickTime)"
													: ""}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</SectionField>
						)}
					</SectionFields>
				</SectionContent>
			</Section>

			<Section collapsible defaultOpen={false}>
				<SectionHeader>
					<SectionTitle>Quality</SectionTitle>
				</SectionHeader>
				<SectionContent>
					<SectionFields>
						{isProRes ? (
							<p className="text-muted-foreground text-xs">
								{`ProRes keeps its own quality: about ${Math.round(videoBitrate / 1_000_000)} Mbit/s.`}
							</p>
						) : (
							<>
								<RadioGroup
									className="flex gap-4"
									value={qualityMode}
									onValueChange={(value) => {
										if (isQualityMode(value)) {
											setChoices({ choices: { qualityMode: value } });
										}
									}}
								>
									{qualityModes.map((mode) => (
										<div key={mode} className="flex items-center space-x-2">
											<RadioGroupItem value={mode} id={`quality-${mode}`} />
											<Label htmlFor={`quality-${mode}`}>
												{QUALITY_MODE_LABELS[mode]}
											</Label>
										</div>
									))}
								</RadioGroup>
								{qualityMode === "level" && (
									<Select
										value={level}
										onValueChange={(value) => {
											if (isExportQuality(value)) {
												setChoices({ choices: { level: value } });
											}
										}}
									>
										<SelectTrigger variant="outline">
											<SelectValue />
										</SelectTrigger>
										<SelectContent position="popper">
											<SelectItem value="low">Low - Smallest file</SelectItem>
											<SelectItem value="medium">Medium</SelectItem>
											<SelectItem value="high">High - Recommended</SelectItem>
											<SelectItem value="very_high">
												Very high - Largest file
											</SelectItem>
										</SelectContent>
									</Select>
								)}
								{qualityMode === "bitrate" && (
									<SectionField label="Average bitrate (kbit/s)">
										<Input
											type="number"
											min={100}
											step={100}
											value={videoKbps}
											onChange={(event) => {
												const value = Number(event.target.value);
												if (value > 0)
													setChoices({ choices: { videoKbps: value } });
											}}
										/>
									</SectionField>
								)}
								{qualityMode === "size" && (
									<SectionField label="File size (MB)">
										<Input
											type="number"
											min={1}
											value={megabytes}
											onChange={(event) => {
												const value = Number(event.target.value);
												if (value > 0)
													setChoices({ choices: { megabytes: value } });
											}}
										/>
									</SectionField>
								)}
								{qualityMode === "constant" && (
									<SectionField label="Quality (1 to 100)">
										<Input
											type="number"
											min={1}
											max={100}
											value={constantQuality}
											onChange={(event) => {
												const value = Math.round(Number(event.target.value));
												if (value >= 1 && value <= 100) {
													setChoices({ choices: { constantQuality: value } });
												}
											}}
										/>
										<p className="text-muted-foreground text-xs">
											{canKeepQuality
												? "Kept by the Mac's encoder. Where it can't make the film (a clip with a blurred background), a bitrate like it."
												: "Kept by the Mac's encoders: AV1 on any Mac, H.264 and HEVC on Apple silicon. Here, a bitrate like it."}
										</p>
									</SectionField>
								)}
							</>
						)}
					</SectionFields>
				</SectionContent>
			</Section>

			<Section collapsible defaultOpen={false}>
				<SectionHeader>
					<SectionTitle>Size, crop and frame rate</SectionTitle>
				</SectionHeader>
				<SectionContent>
					<SectionFields>
						<SectionField label="Size">
							<Select
								value={
									isCustomSize
										? "custom"
										: shortSide && shortSide < pictureShortSide
											? String(shortSide)
											: "full"
								}
								onValueChange={(value) => {
									onCustomSizeChange({ isCustom: value === "custom" });
									if (value === "custom") return;
									setChoices({
										choices: {
											shortSide: value === "full" ? null : Number(value),
										},
									});
								}}
							>
								<SelectTrigger variant="outline">
									<SelectValue />
								</SelectTrigger>
								<SelectContent position="popper">
									<SelectItem value="full">
										{`Full size (${picture.width}×${picture.height})`}
									</SelectItem>
									{SIZE_PRESETS.filter(
										(preset) => preset.shortSide < pictureShortSide,
									).map((preset) => (
										<SelectItem
											key={preset.shortSide}
											value={String(preset.shortSide)}
										>
											{preset.label}
										</SelectItem>
									))}
									<SelectItem value="custom">Your own</SelectItem>
								</SelectContent>
							</Select>
							{isCustomSize && (
								<CustomSizeFields
									size={outputSize}
									picture={picture}
									onShortSideChange={({ shortSide: side }) =>
										setChoices({ choices: { shortSide: side } })
									}
								/>
							)}
						</SectionField>
						<SectionField label="Crop">
							<CropFields
								crop={crop}
								canvas={canvasSize}
								onCropChange={onCropChange}
							/>
						</SectionField>
						<SectionField label="Frame rate">
							<Select
								value={fpsLabel ?? "project"}
								onValueChange={(value) =>
									setChoices({
										choices: {
											fpsLabel: value === "project" ? null : value,
										},
									})
								}
							>
								<SelectTrigger variant="outline">
									<SelectValue />
								</SelectTrigger>
								<SelectContent position="popper">
									<SelectItem value="project">
										{`The project's (${+projectFps.toFixed(3)} fps)`}
									</SelectItem>
									{FRAME_RATE_PRESETS.map((preset) => (
										<SelectItem key={preset.label} value={preset.label}>
											{`${preset.label} fps`}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</SectionField>
					</SectionFields>
				</SectionContent>
			</Section>

			<Section collapsible defaultOpen={false}>
				<SectionHeader>
					<SectionTitle>Filters</SectionTitle>
				</SectionHeader>
				<SectionContent>
					<SectionFields>
						<div className="flex flex-col gap-1">
							<div className="flex items-center space-x-2">
								<Checkbox
									id="filter-deinterlace"
									checked={deinterlace}
									onCheckedChange={(checked) =>
										setChoices({ choices: { deinterlace: !!checked } })
									}
								/>
								<Label htmlFor="filter-deinterlace">Deinterlace</Label>
							</div>
							<p className="text-muted-foreground text-xs">
								{
									"For interlaced video, such as a camcorder's 1080i: keeps one field of each frame and makes the other from it."
								}
							</p>
						</div>
						<SectionField label="Denoise">
							<FilterStrengthSelect
								value={denoise}
								onChange={({ value }) =>
									setChoices({ choices: { denoise: value } })
								}
							/>
						</SectionField>
						<SectionField label="Sharpen">
							<FilterStrengthSelect
								value={sharpen}
								onChange={({ value }) =>
									setChoices({ choices: { sharpen: value } })
								}
							/>
						</SectionField>
					</SectionFields>
				</SectionContent>
			</Section>

			<Section collapsible defaultOpen={false}>
				<SectionHeader>
					<SectionTitle>Audio</SectionTitle>
				</SectionHeader>
				<SectionContent>
					<SectionFields>
						<div className="flex items-center space-x-2">
							<Checkbox
								id="include-audio"
								checked={hasAudio}
								onCheckedChange={(checked) =>
									setChoices({ choices: { hasAudio: !!checked } })
								}
							/>
							<Label htmlFor="include-audio">Include audio in export</Label>
						</div>
						{hasAudio && (
							<div className="flex flex-col gap-1">
								<div className="flex items-center space-x-2">
									<Checkbox
										id="audio-passthrough"
										checked={audioPassthrough}
										onCheckedChange={(checked) =>
											setChoices({
												choices: { audioPassthrough: !!checked },
											})
										}
									/>
									<Label htmlFor="audio-passthrough">
										{"Copy the source's sound when it can"}
									</Label>
								</div>
								{audioPassthrough && (
									<p className="text-muted-foreground text-xs">
										{copied
											? `Copies the ${getCodecName({ codec: copied.codec })} sound as it is: ${getChannelsName({ count: copied.numberOfChannels })}, ${copied.sampleRate / 1000} kHz, about ${Math.round(copied.bitrate / 1000)} kbit/s.`
											: "Only when the whole soundtrack is one file's sound, uncut, in a codec this container takes. Otherwise:"}
									</p>
								)}
							</div>
						)}
						{hasAudio && !copied && (
							<div className="grid grid-cols-3 gap-2">
								<Select
									value={audioCodec}
									onValueChange={(value) => {
										const codec = FORMAT_CODECS[format].audio.find(
											(candidate) => candidate === value,
										);
										if (!codec) return;
										setChoices({
											choices: {
												audioCodec: codec,
												audioKbps: DEFAULT_AUDIO_KBPS[codec],
											},
										});
									}}
								>
									<SelectTrigger variant="outline" className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent position="popper">
										{FORMAT_CODECS[format].audio.map((codec) => (
											<SelectItem key={codec} value={codec}>
												{AUDIO_CODEC_NAMES[codec]}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<Select
									value={String(audioKbps)}
									onValueChange={(value) =>
										setChoices({ choices: { audioKbps: Number(value) } })
									}
								>
									<SelectTrigger variant="outline" className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent position="popper">
										{AUDIO_BITRATES[audioCodec].map((kbps) => (
											<SelectItem key={kbps} value={String(kbps)}>
												{`${kbps} kbit/s`}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<Select
									value={String(channels)}
									onValueChange={(value) =>
										setChoices({ choices: { channels: value === "1" ? 1 : 2 } })
									}
								>
									<SelectTrigger variant="outline" className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent position="popper">
										<SelectItem value="2">Stereo</SelectItem>
										<SelectItem value="1">Mono</SelectItem>
									</SelectContent>
								</Select>
							</div>
						)}
						{hasAudio && (
							<SectionField label="Loudness">
								<Select
									value={loudness === null ? "off" : String(loudness)}
									onValueChange={(value) =>
										setChoices({
											choices: {
												loudness:
													LOUDNESS_TARGETS.find(
														({ lufs }) => String(lufs) === value,
													)?.lufs ?? null,
											},
										})
									}
								>
									<SelectTrigger variant="outline" className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent position="popper">
										<SelectItem value="off">As it is</SelectItem>
										{LOUDNESS_TARGETS.map(({ lufs, name }) => (
											<SelectItem key={lufs} value={String(lufs)}>
												{name}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								{loudness !== null && (
									<p className="text-muted-foreground text-xs">
										{
											"The whole mix is measured first, then turned up or down to it, the limiter keeping peaks under -1 dB. The source's sound isn't copied."
										}
									</p>
								)}
							</SectionField>
						)}
					</SectionFields>
				</SectionContent>
			</Section>
		</>
	);
}
