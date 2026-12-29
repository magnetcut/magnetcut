// ONNX Runtime's engine, from the app's own copy (transcription, and finding
// faces and plates). There are two: one that uses the GPU, and a plain one for
// a web view without WebGPU (macOS before 26, Linux), where the first doesn't
// start. By absolute URLs: a worker made from a blob: URL has no other base.
const bundled = (url: URL) => new URL(url.href, self.location.origin).href;

export function getOnnxEngine(): { mjs: string; wasm: string } {
	if ("gpu" in navigator) {
		return {
			mjs: bundled(
				new URL(
					"../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs",
					import.meta.url,
				),
			),
			wasm: bundled(
				new URL(
					"../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm",
					import.meta.url,
				),
			),
		};
	}
	return {
		mjs: bundled(
			new URL(
				"../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
				import.meta.url,
			),
		),
		wasm: bundled(
			new URL(
				"../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
				import.meta.url,
			),
		),
	};
}
