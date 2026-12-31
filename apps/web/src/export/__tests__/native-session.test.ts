import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import {
	isNativeExportRunning,
	NativeExportSession,
	type NativeExportOptions,
} from "../native";
import { STUCK_ERROR, type ExportPulse } from "../watch";

// The desktop app: what each command answers, by name; one with none here
// answers at once, and one that gives a promise that never settles is an
// answer lost.
const never = new Promise(() => {});
let answers: Record<string, () => unknown> = {};
let calls: string[] = [];
const globals = globalThis as Record<string, unknown>;
beforeAll(() => {
	globals.window ??= globalThis;
	globals.isTauri = true;
	globals.__TAURI_INTERNALS__ = {
		invoke: async (command: string) => {
			calls.push(command);
			if (command === "native_export_start") return 7;
			return (await answers[command]?.()) ?? null;
		},
	};
});
afterAll(() => {
	delete globals.isTauri;
	delete globals.__TAURI_INTERNALS__;
});
beforeEach(() => {
	answers = {};
	calls = [];
});

const options: NativeExportOptions = {
	path: "/Movies/Trip.mp4",
	format: "mp4",
	width: 1920,
	height: 1080,
	outputWidth: 1920,
	outputHeight: 1080,
	fps: { numerator: 30, denominator: 1 },
	videoCodec: "avc",
	videoBitrate: 8_000_000,
	audio: null,
};
const timing = { ask: 5, alive: 5 };
const start = ({ pulse }: { pulse?: ExportPulse } = {}) =>
	NativeExportSession.start({ options, timing, pulse });
const frame = (session: NativeExportSession) =>
	session.frame({
		frame: {
			width: 1920,
			height: 1080,
			clear: { color: [0, 0, 0, 1] },
			items: [],
		},
		videos: [],
		released: [],
	});
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const count = (command: string) =>
	calls.filter((call) => call === command).length;

describe("a call the app doesn't answer", () => {
	test("fails once the app has nothing left to do", async () => {
		answers = {
			native_export_frame: () => never,
			native_export_state: () => ({ isIdle: true, handled: 4, ended: null }),
		};
		const session = await start();
		await expect(frame(session)).rejects.toThrow(STUCK_ERROR);
		// Asked twice: once might be as the answer was on its way.
		expect(count("native_export_state")).toBe(2);
		await session.cancel();
		expect(isNativeExportRunning()).toBe(false);
	});

	test("is waited for while the app's at work, however slowly", async () => {
		let answer = (_: unknown) => {};
		answers = {
			native_export_frame: () =>
				new Promise((resolve) => {
					answer = resolve;
				}),
			native_export_state: () => ({ isIdle: false, handled: 4, ended: null }),
		};
		const session = await start();
		let isAnswered = false;
		const answered = frame(session).then(() => {
			isAnswered = true;
		});
		await wait(60);
		expect(isAnswered).toBe(false);
		answer(null);
		await answered;
		await session.cancel();
	});

	test("is waited for while the app gets on with others", async () => {
		let handled = 0;
		answers = {
			native_export_frame: () => wait(60),
			native_export_state: () => ({
				isIdle: true,
				handled: handled++,
				ended: null,
			}),
		};
		let steps = 0;
		const session = await start({
			pulse: {
				step: () => {
					steps++;
				},
				finishing: () => {},
				onGivenUp: () => {},
			},
		});
		await frame(session);
		expect(steps).toBeGreaterThan(2);
		await session.cancel();
	});

	test("fails with the reason the export stopped", async () => {
		answers = {
			native_export_audio: () => never,
			native_export_state: () => ({
				isIdle: false,
				handled: 4,
				ended: { error: "the disk is full" },
			}),
		};
		const session = await start();
		await expect(
			session.audio({ samples: new Float32Array(2), isLast: false }),
		).rejects.toThrow("the disk is full");
		await session.cancel();
	});

	test("fails when the app answers no question either", async () => {
		answers = {
			native_export_frame: () => never,
			native_export_state: () => never,
		};
		const session = await start();
		await expect(frame(session)).rejects.toThrow(STUCK_ERROR);
		await session.cancel();
	});

	test("isn't a failure if it was to finish a film that's made", async () => {
		answers = {
			native_export_finish: () => never,
			native_export_state: () => ({
				isIdle: false,
				handled: 0,
				ended: { error: null },
			}),
		};
		const session = await start();
		await session.finish();
		expect(isNativeExportRunning()).toBe(false);
	});
});

describe("the app", () => {
	test("hears the editor is alive until the export ends", async () => {
		const session = await start();
		await wait(40);
		expect(count("native_export_alive")).toBeGreaterThan(1);
		await session.cancel();
		const heard = count("native_export_alive");
		await wait(30);
		expect(count("native_export_alive")).toBe(heard);
	});

	test("is asked nothing about calls it answers", async () => {
		const session = await start();
		await frame(session);
		await frame(session);
		await wait(30);
		expect(count("native_export_state")).toBe(0);
		await session.cancel();
	});
});
