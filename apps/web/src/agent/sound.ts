import { LoudnessMeter } from "magnetcut-wasm";

// The timeline's sound, measured for an agent (docs/AUTOMATION.md): where
// it's silent, and how loud it is as ITU-R BS.1770 measures it (integrated
// loudness, in LUFS, the measure streaming sites even sound out to), and its
// true peak.

/** A stretch of the sound, in seconds. */
export interface Stretch {
	from: number;
	to: number;
}

// The window silences are found in.
const WINDOW_SECONDS = 0.05;

/** Where the sound stays under `thresholdDb` (dBFS, of each window's RMS,
 * channels mixed) for `minSeconds` or longer. */
export function findSilences({
	channels,
	sampleRate,
	thresholdDb,
	minSeconds,
}: {
	channels: Float32Array[];
	sampleRate: number;
	thresholdDb: number;
	minSeconds: number;
}): Stretch[] {
	const length = channels[0]?.length ?? 0;
	const window = Math.max(1, Math.round(WINDOW_SECONDS * sampleRate));
	const threshold = 10 ** (thresholdDb / 20);
	const silences: Stretch[] = [];
	let start: number | null = null;
	for (let at = 0; at < length; at += window) {
		const end = Math.min(length, at + window);
		let sum = 0;
		for (const channel of channels) {
			for (let i = at; i < end; i++) sum += channel[i] * channel[i];
		}
		const rms = Math.sqrt(sum / ((end - at) * channels.length));
		if (rms < threshold) {
			start ??= at;
		} else if (start !== null) {
			silences.push({ from: start / sampleRate, to: at / sampleRate });
			start = null;
		}
	}
	if (start !== null)
		silences.push({ from: start / sampleRate, to: length / sampleRate });
	return silences.filter((stretch) => stretch.to - stretch.from >= minSeconds);
}

/** How loud the sound is, as the export measures it (the Rust crate's
 * BS.1770 meter): integrated loudness in LUFS, null when no 400 ms of it is
 * over -70 LUFS; the true peak in dBTP, null for silence. */
export function measureLoudness({
	channels,
	sampleRate,
}: {
	channels: Float32Array[];
	sampleRate: number;
}): { integrated: number | null; truePeak: number | null } {
	const meter = new LoudnessMeter(sampleRate, channels.length);
	const length = channels[0]?.length ?? 0;
	try {
		// A second at a time: the meter copies what it's given into wasm's
		// memory, where an hour's sound whole would be gigabytes.
		for (let start = 0; start < length; start += sampleRate) {
			meter.push(
				channels.map((samples) => samples.subarray(start, start + sampleRate)),
			);
		}
		const { integrated, truePeak } = meter;
		return {
			integrated: integrated ?? null,
			truePeak: Number.isFinite(truePeak) ? truePeak : null,
		};
	} finally {
		meter.free();
	}
}
