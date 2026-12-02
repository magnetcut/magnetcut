import {
	AudioEffectsChain,
	defaultAudioEffectSettings,
	type AudioEffectSettings,
} from "magnetcut-wasm";
import type { ParamValues } from "@/params";
import type { ElementParamDefinition } from "@/params/registry";

/*
 * A clip's sound cleaned up and shaped (docs/AUDIO-EFFECTS.md): the settings
 * are clip parameters, and the chain is the Rust crate's, run on the clip's
 * whole sound in the preview and in the export alike, so the two sound the
 * same.
 */

/**
 * Every setting's default, the Rust chain's: what it does with a setting a
 * clip hasn't got, so the inspector shows that.
 */
export const AUDIO_EFFECT_DEFAULTS = defaultAudioEffectSettings();

type Settings = typeof AUDIO_EFFECT_DEFAULTS;
type SettingOf<Value> = {
	[Key in keyof Settings]: Settings[Key] extends Value ? Key : never;
}[keyof Settings];

/** The equaliser's bands, low to high, as the chain has them. */
export const EQ_BANDS = (
	[
		{ prefix: "eqLow", kind: "lowShelf", name: "Low shelf" },
		{ prefix: "eqMid1", kind: "peak", name: "Low mids" },
		{ prefix: "eqMid2", kind: "peak", name: "Mids" },
		{ prefix: "eqMid3", kind: "peak", name: "High mids" },
		{ prefix: "eqHigh", kind: "highShelf", name: "High shelf" },
	] as const
).map((band) => ({
	...band,
	frequency: AUDIO_EFFECT_DEFAULTS[`${band.prefix}Frequency` as const],
}));

export type EqBand = (typeof EQ_BANDS)[number];

const HUM_OPTIONS = [
	{ value: "0", label: "Off" },
	{ value: "50", label: "50 Hz (Europe, most of Asia)" },
	{ value: "60", label: "60 Hz (the Americas)" },
];

function number({
	key,
	label,
	min,
	max,
	step,
	dependsOn,
	unit,
}: {
	key: SettingOf<number>;
	label: string;
	min: number;
	max: number;
	step: number;
	dependsOn?: SettingOf<boolean>;
	unit?: "percent";
}): ElementParamDefinition {
	return {
		key,
		label,
		type: "number",
		default: AUDIO_EFFECT_DEFAULTS[key],
		min,
		max,
		step,
		unit,
		keyframable: false,
		dependencies: dependsOn ? [{ param: dependsOn, equals: true }] : undefined,
	};
}

function toggle({
	key,
	label,
}: {
	key: SettingOf<boolean>;
	label: string;
}): ElementParamDefinition {
	return {
		key,
		label,
		type: "boolean",
		default: AUDIO_EFFECT_DEFAULTS[key],
		keyframable: false,
	};
}

/** The settings as clip parameters, by section, in the chain's order. */
export const AUDIO_EFFECT_SECTIONS: {
	key: string;
	title: string;
	hint?: string;
	params: ElementParamDefinition[];
}[] = [
	{
		key: "cleanup",
		title: "Clean up",
		hint: "Reduce noise is made for voices: on music it does harm.",
		params: [
			number({
				key: "noiseReduction",
				label: "Reduce noise",
				min: 0,
				max: 1,
				step: 0.01,
				unit: "percent",
			}),
			{
				key: "humFrequency",
				label: "Remove hum",
				type: "select",
				default: String(AUDIO_EFFECT_DEFAULTS.humFrequency),
				options: HUM_OPTIONS,
				keyframable: false,
			},
			number({
				key: "lowCut",
				label: "Low cut (Hz, 0 is off)",
				min: 0,
				max: 400,
				step: 1,
			}),
		],
	},
	{
		key: "eq",
		title: "Equaliser",
		params: [
			toggle({ key: "eqEnabled", label: "Equaliser" }),
			...EQ_BANDS.flatMap((band) => [
				number({
					key: `${band.prefix}Gain`,
					label: `${band.name} (dB)`,
					min: -24,
					max: 24,
					step: 0.5,
					dependsOn: "eqEnabled",
				}),
				number({
					key: `${band.prefix}Frequency`,
					label: `${band.name} (Hz)`,
					min: 20,
					max: 20000,
					step: 1,
					dependsOn: "eqEnabled",
				}),
				...(band.kind === "peak"
					? [
							number({
								key: `${band.prefix}Q`,
								label: `${band.name} width (Q)`,
								min: 0.1,
								max: 10,
								step: 0.1,
								dependsOn: "eqEnabled",
							}),
						]
					: []),
			]),
		],
	},
	{
		key: "compressor",
		title: "Compressor",
		params: [
			toggle({ key: "compressorEnabled", label: "Compressor" }),
			number({
				key: "compressorThreshold",
				label: "Threshold (dB)",
				min: -80,
				max: 0,
				step: 0.5,
				dependsOn: "compressorEnabled",
			}),
			number({
				key: "compressorRatio",
				label: "Ratio",
				min: 1,
				max: 20,
				step: 0.1,
				dependsOn: "compressorEnabled",
			}),
			number({
				key: "compressorAttack",
				label: "Attack (ms)",
				min: 0.1,
				max: 500,
				step: 0.1,
				dependsOn: "compressorEnabled",
			}),
			number({
				key: "compressorRelease",
				label: "Release (ms)",
				min: 1,
				max: 3000,
				step: 1,
				dependsOn: "compressorEnabled",
			}),
			number({
				key: "compressorMakeup",
				label: "Makeup (dB)",
				min: -30,
				max: 30,
				step: 0.5,
				dependsOn: "compressorEnabled",
			}),
		],
	},
	{
		key: "echo",
		title: "Echo",
		params: [
			toggle({ key: "echoEnabled", label: "Echo" }),
			number({
				key: "echoDelay",
				label: "Delay (ms)",
				min: 1,
				max: 2000,
				step: 1,
				dependsOn: "echoEnabled",
			}),
			number({
				key: "echoFeedback",
				label: "Feedback",
				min: 0,
				max: 0.95,
				step: 0.01,
				unit: "percent",
				dependsOn: "echoEnabled",
			}),
			number({
				key: "echoMix",
				label: "Mix",
				min: 0,
				max: 1,
				step: 0.01,
				unit: "percent",
				dependsOn: "echoEnabled",
			}),
		],
	},
	{
		key: "reverb",
		title: "Reverb",
		params: [
			toggle({ key: "reverbEnabled", label: "Reverb" }),
			...(
				[
					["reverbRoomSize", "Room size"],
					["reverbDamping", "Damping"],
					["reverbWidth", "Width"],
					["reverbMix", "Mix"],
				] as const
			).map(([key, label]) =>
				number({
					key,
					label,
					min: 0,
					max: 1,
					step: 0.01,
					unit: "percent",
					dependsOn: "reverbEnabled",
				}),
			),
		],
	},
];

export const AUDIO_EFFECT_PARAMS: ElementParamDefinition[] =
	AUDIO_EFFECT_SECTIONS.flatMap(({ params }) => params);

/** The presets above the sections: each sets every setting, Off back to none. */
export const AUDIO_EFFECT_PRESETS: {
	key: string;
	name: string;
	values: ParamValues;
}[] = [
	{ key: "off", name: "Off", values: {} },
	{
		key: "voice",
		name: "Voice",
		values: {
			noiseReduction: 0.8,
			lowCut: 80,
			eqEnabled: true,
			eqMid1Gain: -1.5,
			eqMid3Gain: 3,
			compressorEnabled: true,
			compressorThreshold: -24,
			compressorRatio: 3,
			compressorMakeup: 3,
		},
	},
	{
		key: "podcast",
		name: "Podcast",
		values: {
			noiseReduction: 0.6,
			lowCut: 90,
			eqEnabled: true,
			eqLowGain: 2,
			eqLowFrequency: 120,
			eqMid1Gain: -2.5,
			eqMid3Gain: 3,
			eqMid3Frequency: 5000,
			compressorEnabled: true,
			compressorThreshold: -20,
			compressorRatio: 4,
			compressorMakeup: 4,
		},
	},
	{
		key: "phone",
		name: "Phone call",
		values: {
			lowCut: 300,
			eqEnabled: true,
			eqMid2Gain: 6,
			eqHighGain: -24,
			eqHighFrequency: 3400,
			compressorEnabled: true,
			compressorThreshold: -30,
			compressorRatio: 6,
			compressorMakeup: 6,
		},
	},
	{
		key: "hall",
		name: "Hall",
		values: {
			reverbEnabled: true,
			reverbRoomSize: 0.85,
			reverbDamping: 0.3,
			reverbMix: 0.3,
		},
	},
];

/**
 * A clip's parameters with a preset's settings: every effect setting reset to
 * its default first. Written out, not left out: a timeline update merges a
 * patch's parameters into the clip's, so a missing one keeps its old value.
 */
export function applyAudioEffectPreset({
	params,
	preset,
}: {
	params: ParamValues;
	preset: (typeof AUDIO_EFFECT_PRESETS)[number];
}): ParamValues {
	const next: ParamValues = { ...params };
	for (const param of AUDIO_EFFECT_PARAMS) next[param.key] = param.default;
	return { ...next, ...preset.values };
}

/**
 * The chain's settings from a clip's parameters: null when every effect is
 * off, and the clip's sound is played as it is.
 */
export function readAudioEffects({
	params,
}: {
	params: ParamValues | undefined;
}): AudioEffectSettings | null {
	if (!params) return null;
	const settings: Record<string, number | boolean> = {};
	for (const param of AUDIO_EFFECT_PARAMS) {
		const value = params[param.key];
		if (param.type === "select") {
			const parsed = Number(value);
			if (Number.isFinite(parsed)) settings[param.key] = parsed;
		} else if (typeof value === "number" || typeof value === "boolean") {
			settings[param.key] = value;
		}
	}
	const isOn = (key: string) => settings[key] === true;
	const isAbove = (key: string) => {
		const value = settings[key];
		return typeof value === "number" && value > 0;
	};
	const isActive =
		isAbove("noiseReduction") ||
		isAbove("humFrequency") ||
		isAbove("lowCut") ||
		isOn("eqEnabled") ||
		isOn("compressorEnabled") ||
		isOn("echoEnabled") ||
		isOn("reverbEnabled");
	return isActive ? settings : null;
}

// Processed a second at a time, the page given a turn between.
const BLOCK_SECONDS = 1;
// Echo and reverb are cut at the clip's end: faded out over this, not clicked off.
const TAIL_FADE_SECONDS = 0.02;

const yieldToPage = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A clip's sound through the chain: as long as it was, lined up with it (the
 * chain's latency taken out), a block at a time.
 */
export async function applyAudioEffectsToBuffer({
	context,
	buffer,
	settings,
}: {
	context: BaseAudioContext;
	buffer: AudioBuffer;
	settings: AudioEffectSettings;
}): Promise<AudioBuffer> {
	const { length, numberOfChannels, sampleRate } = buffer;
	const chain = new AudioEffectsChain(settings, sampleRate, numberOfChannels);
	try {
		if (chain.isIdentity) return buffer;
		const latency = chain.latency;
		const output = context.createBuffer(numberOfChannels, length, sampleRate);
		const inputs = Array.from({ length: numberOfChannels }, (_, channel) =>
			buffer.getChannelData(channel),
		);
		const outputs = Array.from({ length: numberOfChannels }, (_, channel) =>
			output.getChannelData(channel),
		);
		const block = Math.max(1, Math.round(sampleRate * BLOCK_SECONDS));
		// Silence after the sound, as long as the latency, so its end comes out.
		const total = length + latency;
		let written = -latency;
		for (let start = 0; start < total; start += block) {
			const end = Math.min(total, start + block);
			const pieces = inputs.map((data) => {
				if (end <= length) return data.slice(start, end);
				const piece = new Float32Array(end - start);
				if (start < length) piece.set(data.subarray(start, length));
				return piece;
			});
			const processed = chain.process(pieces);
			const count = end - start;
			for (let channel = 0; channel < numberOfChannels; channel++) {
				const data = processed[channel];
				const from = Math.max(0, -written);
				const to = Math.min(count, length - written);
				if (to > from) {
					outputs[channel].set(data.subarray(from, to), written + from);
				}
			}
			written += count;
			await yieldToPage();
		}
		if (settings.echoEnabled === true || settings.reverbEnabled === true) {
			const fade = Math.min(length, Math.round(sampleRate * TAIL_FADE_SECONDS));
			for (const data of outputs) {
				for (let index = 0; index < fade; index++) {
					data[length - fade + index] *= 1 - (index + 1) / fade;
				}
			}
		}
		return output;
	} finally {
		chain.free();
	}
}
