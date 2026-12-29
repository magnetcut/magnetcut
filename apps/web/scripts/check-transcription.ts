/**
 * Transcribes a spoken sentence in the built app (apps/web/out), as a user
 * would, in the web view macOS has, which is the desktop app's: a sound file
 * imported, put on the timeline, Generate transcript, and the captions read.
 *
 * What the type check and the unit tests can't see: an engine
 * (src/services/onnx/engine.ts) that doesn't start, or that leaves the GPU
 * alone without a word, so a transcription takes many times longer.
 *
 * Run: bun apps/web/scripts/check-transcription.ts [folder]   (macOS, after
 * the build). The sentence is said by the system's voice; the model, Whisper
 * Tiny, is downloaded into the folder (.models by default) once, 98 MB. The
 * app asks for Small, five times its size: it finds Tiny in its cache under
 * Small's name.
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import desktop from "../../desktop/tauri.conf.json";
import {
	DEFAULT_TRANSCRIPTION_MODEL,
	TRANSCRIPTION_MODELS,
} from "../src/transcription/models";

const OUT = join(import.meta.dir, "../out");
const MODELS = resolve(process.argv[2] ?? join(import.meta.dir, "../.models"));

const VOICE = "Samantha";
const WORDS_PER_MINUTE = 150;
const SENTENCE =
	"Good morning. Today we are going to open the window and look at the garden.";
// Tiny may mishear a word: most of these is enough.
const HEARD = ["morning", "today", "going", "open", "window", "look", "garden"];
const ENOUGH = 5;

const HUGGING_FACE = "https://huggingface.co";
const TINY = `${HUGGING_FACE}/onnx-community/whisper-tiny/resolve/ff4177021cc41f7db950912b73ea4fdf7d01d8e7`;
const TINY_FILES: Record<string, string> = {
	"config.json":
		"46aeea0a406afbeb563fc8e59ca10609203df4299af6a83f73752fef369efd2d",
	"generation_config.json":
		"f5c67e5a4f7102f8cb4d058bc95da276bbc19eeec997267c3bb0f25ef68facd1",
	"preprocessor_config.json":
		"a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
	"tokenizer.json":
		"27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
	"tokenizer_config.json":
		"2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
	"onnx/encoder_model_q4.onnx":
		"45a55cedf1ff46606520f5938ed40c94bd4f6b38beb2a646eed8636225342488",
	"onnx/decoder_model_merged_q4.onnx":
		"a7573efde84f7d018d59e50e7f860c03e26623d68e23eb6037b76135367e72eb",
};

const STEP_TIMEOUT_MS = 30_000;
const TRANSCRIPTION_TIMEOUT_MS = 180_000;
const DOWNLOAD_ATTEMPTS = 4;

async function hash({ path }: { path: string }): Promise<string> {
	return new Bun.CryptoHasher("sha256")
		.update(await Bun.file(path).bytes())
		.digest("hex");
}

async function downloadModel(): Promise<void> {
	await Promise.all(
		Object.entries(TINY_FILES).map(async ([name, sha256]) => {
			const path = join(MODELS, name);
			if ((await Bun.file(path).exists()) && (await hash({ path })) === sha256)
				return;
			await mkdir(dirname(path), { recursive: true });
			for (let attempt = 1; ; attempt++) {
				try {
					const response = await fetch(`${TINY}/${name}`);
					if (!response.ok) throw new Error(`HTTP ${response.status}`);
					await Bun.write(path, await response.arrayBuffer());
					if ((await hash({ path })) !== sha256)
						throw new Error("not the file published");
					return;
				} catch (error) {
					if (attempt === DOWNLOAD_ATTEMPTS)
						throw new Error(`Couldn't download ${name}`, { cause: error });
					await Bun.sleep(attempt * 5_000);
				}
			}
		}),
	);
}

// Before anything else in a script of the app's: what a web view without
// WebGPU is like (macOS before 26, Linux).
const WITHOUT_GPU = `for (const type of ["Navigator", "WorkerNavigator"]) delete globalThis[type]?.prototype.gpu;\n`;

// Says when a worker, so the model, first gives the GPU something to do.
const REPORT_GPU = `if (globalThis.WorkerGlobalScope && globalThis.GPUQueue) {
	const { submit } = GPUQueue.prototype;
	GPUQueue.prototype.submit = function (...args) {
		GPUQueue.prototype.submit = submit;
		fetch(self.location.origin + "/check/gpu");
		return submit.apply(this, args);
	};
}\n`;

/** The desktop app's content policy, which allows a page's own inline scripts
 * by their hashes, as Tauri does. */
function contentPolicy({ html }: { html: string }): string {
	const inline = html.matchAll(
		/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g,
	);
	const hashes = [...inline].map(
		([, code]) =>
			`'sha256-${new Bun.CryptoHasher("sha256").update(code).digest("base64")}'`,
	);
	return Object.entries(desktop.app.security.csp)
		.map(([directive, sources]) =>
			[directive, sources, ...(directive === "script-src" ? hashes : [])].join(
				" ",
			),
		)
		.join("; ");
}

/** The built app, as the desktop app serves it, and this check's files. */
function serve({ speech, hasGpu }: { speech: string; hasGpu: boolean }) {
	const seen = { gpu: false };
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const path = decodeURIComponent(new URL(request.url).pathname);
			if (path === "/check/speech.wav") return new Response(Bun.file(speech));
			if (path === "/check/gpu") {
				seen.gpu = true;
				return new Response();
			}
			const model = path.replace(/^\/check\/model\//, "");
			if (Object.hasOwn(TINY_FILES, model))
				return new Response(Bun.file(join(MODELS, model)));
			if (path.includes("..")) return new Response(null, { status: 400 });
			for (const file of [path, `${path}.html`, `${path}/index.html`]) {
				const served = Bun.file(join(OUT, file));
				if (!(await served.exists())) continue;
				if (file.endsWith(".html")) {
					const html = await served.text();
					return new Response(html, {
						headers: {
							"Content-Type": "text/html",
							"Content-Security-Policy": contentPolicy({ html }),
						},
					});
				}
				if (!/\.m?js$/.test(file)) return new Response(served);
				const before = hasGpu ? REPORT_GPU : WITHOUT_GPU;
				return new Response(before + (await served.text()), {
					headers: { "Content-Type": "text/javascript" },
				});
			}
			return new Response(null, { status: 404 });
		},
	});
	return { server, seen };
}

async function waitFor<T>({
	view,
	what,
	script,
	timeout = STEP_TIMEOUT_MS,
}: {
	view: Bun.WebView;
	what: string;
	/** What it's worth in the page: waited for until it's true, or not empty. */
	script: string;
	timeout?: number;
}): Promise<T> {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		const value = await view.evaluate<T | null>(script);
		if (value) return value;
		await Bun.sleep(200);
	}
	const text = await view.evaluate<string>("document.body.innerText");
	throw new Error(`Timed out: ${what}. On screen:\n${text.slice(0, 1500)}`);
}

const click = ({
	view,
	what,
	find,
}: {
	view: Bun.WebView;
	what: string;
	/** The element, as the page finds it. */
	find: string;
}) =>
	waitFor({
		view,
		what,
		script: `(() => { const found = ${find}; found?.click(); return Boolean(found); })()`,
	});

async function transcribe({ view }: { view: Bun.WebView }): Promise<string> {
	const small = TRANSCRIPTION_MODELS.find(
		({ id }) => id === DEFAULT_TRANSCRIPTION_MODEL,
	);
	if (!small) throw new Error("The app has no default model");

	await view.evaluate(`(async () => {
		const cache = await caches.open("transformers-cache");
		for (const name of ${JSON.stringify(Object.keys(TINY_FILES))}) {
			await cache.put(
				"${HUGGING_FACE}/${small.huggingFaceId}/resolve/main/" + name,
				await fetch("/check/model/" + name),
			);
		}
	})()`);

	// Dropped on the editor, once it's there to take it.
	await waitFor({
		view,
		what: "the editor",
		script: `document.body.innerText.includes("Main scene")`,
	});
	await view.evaluate(`(async () => {
		const sound = await (await fetch("/check/speech.wav")).blob();
		const dataTransfer = new DataTransfer();
		dataTransfer.items.add(new File([sound], "speech.wav", { type: "audio/wav" }));
		document.body.dispatchEvent(
			new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }),
		);
	})()`);
	await click({
		view,
		what: "the sound in the media panel",
		find: `document.querySelector("[draggable=true] button")`,
	});
	await click({
		view,
		what: "the Captions tab",
		find: `document.querySelector("button[aria-label=Captions]")`,
	});
	await click({
		view,
		what: "Generate transcript",
		find: `[...document.querySelectorAll("button")].find((button) => button.textContent === "Generate transcript" && !button.disabled)`,
	});
	// The captions are the clips on the track above the sound's.
	const captions = await waitFor<string>({
		view,
		what: "the captions",
		timeout: TRANSCRIPTION_TIMEOUT_MS,
		script: `(() => {
			const lines = document.body.innerText.split("\\n").filter(Boolean);
			const failed = lines.find((line) => /failed|error|backend/i.test(line));
			if (failed) return failed;
			const end = lines.lastIndexOf("speech.wav");
			const ruler = lines.findLastIndex((line) => /^\\d\\d:\\d\\d/.test(line));
			return lines.slice(ruler + 1, end).join(" ");
		})()`,
	});
	return captions;
}

/** Has the sentence transcribed, in a web view as it is or without WebGPU. */
async function check({ hasGpu }: { hasGpu: boolean }): Promise<void> {
	const folder = await mkdtemp(join(tmpdir(), "magnetcut-transcription-"));
	try {
		const speech = join(folder, "speech.wav");
		await Bun.$`say -v ${VOICE} -r ${WORDS_PER_MINUTE} -o ${speech} --data-format=LEI16@16000 ${SENTENCE}`;
		const { server, seen } = serve({ speech, hasGpu });
		using _ = server;
		// Projects and media need storage on disk: there's none in memory.
		using view = new Bun.WebView({
			width: 1440,
			height: 900,
			dataStore: { directory: join(folder, "storage") },
		});
		const start = Date.now();
		await view.navigate(new URL("/editor", server.url).href);
		// A build machine may have WebGPU, but no GPU for it.
		const canUseGpu = await view.evaluate<boolean>(
			"(async () => Boolean(await navigator.gpu?.requestAdapter()))()",
		);
		const captions = await transcribe({ view });
		const heard = HEARD.filter((word) => captions.toLowerCase().includes(word));
		const where = canUseGpu ? "With a GPU" : "Without a GPU";
		if (heard.length < ENOUGH)
			throw new Error(`${where}, heard "${captions}", not "${SENTENCE}"`);
		console.log(
			`${where}: "${captions}" (${Math.round((Date.now() - start) / 1000)} s)`,
		);
		if (canUseGpu && !seen.gpu)
			throw new Error("The GPU wasn't used: transcribed by the processor");
	} finally {
		await rm(folder, { recursive: true });
	}
}

await downloadModel();
for (const hasGpu of [true, false]) await check({ hasGpu });
