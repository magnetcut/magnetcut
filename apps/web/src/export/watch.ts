import type { ExportResult } from "./index";

// An export can stop without failing: an answer from the desktop app that
// never comes, a decoder that never gives its next frame. Waiting for it, the
// export would neither end nor hear it's cancelled. Whatever makes one says
// each part it gets done; when it's said nothing for long, or has been
// cancelled and doesn't stop, it's given up.

/** How an export says it's moving. */
export interface ExportPulse {
	/** Some of it is done, however little. */
	step: () => void;
	/**
	 * What's left is one piece of work that may be long and says nothing until
	 * it's done (the file finished, or copied to another disk): it's waited for.
	 */
	finishing: () => void;
	/** What to do if it's given up: end what it left open, delete its file. */
	onGivenUp: (cleanUp: () => Promise<void>) => void;
}

export const STUCK_ERROR =
	"The export got stuck, so MagnetCut stopped it. The file wasn't made: try exporting again.";

const TICK_MS = 1000;
// What one tick counts for at most: the computer slept, or the window is
// hidden and its timers are held back.
const LONGEST_TICK_MS = 60_000;
/** Without a step for this long, it's stuck: the slowest encoders take
 * seconds a frame, and the longest clips' effects a few minutes. */
export const STILL_LIMIT_MS = 15 * 60_000;
/** Cancelled, it stops at its next frame: not by then, it's stuck. */
export const CANCEL_LIMIT_MS = 15_000;

/**
 * Makes an export, watched: what `make` gives, unless it's stuck. Then it's
 * cancelled, or failed, without waiting for it; `isCancelled`, as `make` is
 * given it, says so from then on, should it move again.
 */
export async function watchExport({
	make,
	isCancelled,
	now = () => performance.now(),
	tickMs = TICK_MS,
}: {
	make: ({
		pulse,
		isCancelled,
	}: {
		pulse: ExportPulse;
		isCancelled: () => boolean;
	}) => Promise<ExportResult>;
	isCancelled: () => boolean;
	now?: () => number;
	tickMs?: number;
}): Promise<ExportResult> {
	let stillFor = 0;
	let cancelledFor = 0;
	let isFinishing = false;
	let isGivenUp = false;
	const cleanUps: Array<() => Promise<void>> = [];
	const pulse: ExportPulse = {
		step: () => {
			stillFor = 0;
		},
		finishing: () => {
			isFinishing = true;
		},
		onGivenUp: (cleanUp) => {
			cleanUps.push(cleanUp);
		},
	};

	let timer: ReturnType<typeof setInterval> | undefined;
	const givenUp = new Promise<ExportResult>((resolve) => {
		let last = now();
		timer = setInterval(() => {
			const time = now();
			const passed = Math.min(time - last, LONGEST_TICK_MS);
			last = time;
			if (isFinishing) return;
			stillFor += passed;
			cancelledFor = isCancelled() ? cancelledFor + passed : 0;
			const result: ExportResult | null =
				cancelledFor >= CANCEL_LIMIT_MS
					? { success: false, cancelled: true }
					: stillFor >= STILL_LIMIT_MS
						? { success: false, error: STUCK_ERROR }
						: null;
			if (!result) return;
			clearInterval(timer);
			isGivenUp = true;
			console.error("Export given up: it had stopped moving");
			for (const cleanUp of cleanUps) {
				cleanUp().catch((error: unknown) =>
					console.error("Couldn't clean up after an export:", error),
				);
			}
			resolve(result);
		}, tickMs);
	});
	try {
		// The race hears it if what was given up fails later.
		return await Promise.race([
			make({ pulse, isCancelled: () => isGivenUp || isCancelled() }),
			givenUp,
		]);
	} finally {
		clearInterval(timer);
	}
}
