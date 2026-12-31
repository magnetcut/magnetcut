import { describe, expect, test } from "bun:test";
import {
	CANCEL_LIMIT_MS,
	STILL_LIMIT_MS,
	STUCK_ERROR,
	watchExport,
	type ExportPulse,
} from "../watch";
import type { ExportResult } from "../index";

const MADE: ExportResult = { success: true, path: "/Movies/Trip.mp4" };
const never = new Promise<ExportResult>(() => {});

/** A clock that moves `step` at each look, as ticks go by at once. */
function clock({ step }: { step: number }) {
	let time = 0;
	return () => (time += step);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("an export watched", () => {
	test("gives what's made", async () => {
		const result = await watchExport({
			make: async () => MADE,
			isCancelled: () => false,
		});
		expect(result).toBe(MADE);
	});

	test("fails as the export does", async () => {
		const making = watchExport({
			make: async () => {
				throw new Error("the disk is full");
			},
			isCancelled: () => false,
		});
		await expect(making).rejects.toThrow("the disk is full");
	});

	test("fails when it's stopped moving, and cleans up", async () => {
		const cleaned: string[] = [];
		let isStopped = () => false;
		const result = await watchExport({
			make: ({ pulse, isCancelled }) => {
				isStopped = isCancelled;
				pulse.onGivenUp(async () => {
					cleaned.push("file");
					throw new Error("already gone");
				});
				pulse.onGivenUp(async () => {
					cleaned.push("session");
				});
				return never;
			},
			isCancelled: () => false,
			now: clock({ step: 60_000 }),
			tickMs: 1,
		});
		expect(result).toEqual({ success: false, error: STUCK_ERROR });
		expect(cleaned).toEqual(["file", "session"]);
		// Should it move again, it finds it's cancelled.
		expect(isStopped()).toBe(true);
	});

	test("goes on for as long as it takes while it moves", async () => {
		let pulse: ExportPulse | undefined;
		let finish = (_: ExportResult) => {};
		const steps = setInterval(() => pulse?.step(), 1);
		const making = watchExport({
			make: (given) => {
				pulse = given.pulse;
				return new Promise((resolve) => {
					finish = resolve;
				});
			},
			isCancelled: () => false,
			// Hours, in the time this takes.
			now: clock({ step: STILL_LIMIT_MS / 200 }),
			tickMs: 1,
		});
		const first = await Promise.race([making, wait(60).then(() => "going")]);
		expect(first).toBe("going");
		clearInterval(steps);
		finish(MADE);
		expect(await making).toBe(MADE);
	});

	test("waits for a file being finished", async () => {
		const making = watchExport({
			make: ({ pulse }) => {
				pulse.finishing();
				return wait(40).then(() => MADE);
			},
			isCancelled: () => true,
			now: clock({ step: 60_000 }),
			tickMs: 1,
		});
		expect(await making).toBe(MADE);
	});

	test("ends when it's cancelled and doesn't stop itself", async () => {
		let looks = 0;
		const result = await watchExport({
			make: () => never,
			isCancelled: () => {
				looks++;
				return true;
			},
			now: clock({ step: CANCEL_LIMIT_MS / 5 }),
			tickMs: 1,
		});
		expect(result).toEqual({ success: false, cancelled: true });
		// Not at once: it's given the time to stop at its next frame.
		expect(looks).toBeGreaterThanOrEqual(5);
	});

	test("isn't stuck for a computer that slept", async () => {
		// One tick, a night long, counts for a minute.
		let looks = 0;
		const making = watchExport({
			make: () => wait(40).then(() => MADE),
			isCancelled: () => false,
			now: () =>
				looks++ === 1 ? 8 * 3_600_000 : looks > 1 ? 8 * 3_600_000 : 0,
			tickMs: 1,
		});
		expect(await making).toBe(MADE);
	});
});
