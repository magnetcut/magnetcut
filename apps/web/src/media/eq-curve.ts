import { eqResponse } from "magnetcut-wasm";
import type { ParamValues } from "@/params";
import { EQ_BANDS, type EqBand } from "./audio-effects";

/*
 * The equaliser's response, for the curve drawn over the frequencies: the
 * Rust chain's own (rust/crates/audio, `eq_response`), its ranges and
 * defaults with it, so the curve is what's heard.
 */

export { EQ_BANDS, type EqBand };

// The rate the curve is drawn at: the export's.
const SAMPLE_RATE = 48000;

/**
 * The equaliser's gain in dB at each frequency, from a clip's parameters: of
 * every band, or of the one with this prefix. Drawn whether it's on or not.
 */
export function getEqResponse({
	params,
	frequencies,
	only,
}: {
	params: ParamValues;
	frequencies: readonly number[];
	only?: EqBand["prefix"];
}): number[] {
	const settings: Record<string, number | boolean> = { eqEnabled: true };
	for (const { prefix } of EQ_BANDS) {
		if (only && prefix !== only) continue;
		for (const key of [`${prefix}Gain`, `${prefix}Frequency`, `${prefix}Q`]) {
			const value = params[key];
			if (typeof value === "number") settings[key] = value;
		}
	}
	return Array.from(
		eqResponse(settings, Float64Array.from(frequencies), SAMPLE_RATE),
	);
}

/** Frequencies spaced evenly on a log scale, from 20 Hz to 20 kHz. */
export function listCurveFrequencies({ count }: { count: number }): number[] {
	return Array.from(
		{ length: count },
		(_, index) => 20 * 1000 ** (index / Math.max(1, count - 1)),
	);
}
