import { expect, test } from "bun:test";
import app from "../../../../package.json";

const transformers = await Bun.file(
	new URL("../package.json", import.meta.resolve("@huggingface/transformers")),
).json();

// transformers.js runs its own ONNX Runtime with the engine files of the app's
// (../engine.ts). Of two versions, it may start and still leave the GPU alone.
test("ONNX Runtime is the version transformers.js needs", () => {
	expect(app.dependencies["onnxruntime-web"]).toBe(
		transformers.dependencies["onnxruntime-web"],
	);
});

test("transformers.js is pinned, as an update of it alone would part them", () => {
	expect(app.dependencies["@huggingface/transformers"]).toBe(
		transformers.version,
	);
});
