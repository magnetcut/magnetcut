/*
 * WAV files, 16-bit PCM: what a recording is written as while it's made, its
 * sizes filled in as it grows, so what's on disk plays even if the app stops.
 */

export const WAV_HEADER_BYTES = 44;

/** The 44 bytes before the samples, for `dataBytes` of them. */
export function buildWavHeader({
	sampleRate,
	channels,
	dataBytes,
}: {
	sampleRate: number;
	channels: number;
	dataBytes: number;
}): Uint8Array<ArrayBuffer> {
	const header = new Uint8Array(WAV_HEADER_BYTES);
	const view = new DataView(header.buffer);
	const text = ({ at, value }: { at: number; value: string }) => {
		for (let index = 0; index < value.length; index++) {
			header[at + index] = value.charCodeAt(index);
		}
	};
	text({ at: 0, value: "RIFF" });
	view.setUint32(4, 36 + dataBytes, true);
	text({ at: 8, value: "WAVE" });
	text({ at: 12, value: "fmt " });
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, channels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * channels * 2, true);
	view.setUint16(32, channels * 2, true);
	view.setUint16(34, 16, true);
	text({ at: 36, value: "data" });
	view.setUint32(40, dataBytes, true);
	return header;
}

/** Samples from -1 to 1 as 16-bit PCM, the channels interleaved. */
export function floatsToPcm16({
	channels,
}: {
	channels: Float32Array[];
}): Uint8Array<ArrayBuffer> {
	const length = channels[0]?.length ?? 0;
	const bytes = new Uint8Array(length * channels.length * 2);
	const view = new DataView(bytes.buffer);
	let offset = 0;
	for (let index = 0; index < length; index++) {
		for (const channel of channels) {
			const sample = Math.max(-1, Math.min(1, channel[index] ?? 0));
			view.setInt16(
				offset,
				Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff),
				true,
			);
			offset += 2;
		}
	}
	return bytes;
}
