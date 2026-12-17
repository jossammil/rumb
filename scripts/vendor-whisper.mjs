// Stages quantized onnx-community/whisper-tiny.en model weights and the
// matching ONNX Runtime Web WASM binaries into .cache/vendor/whisper-tiny-en-v1/,
// which scripts/build.mjs copies into dist/vendor/ when present.
// Run on its own with `npm run vendor:whisper`.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const WHISPER_FOLDER = "whisper-tiny-en-v1";
const MODEL_ID = "onnx-community/whisper-tiny.en";
const MODEL_BASE = `https://huggingface.co/${MODEL_ID}/resolve/main/`;

const MODEL_FILES = [
  "config.json",
  "generation_config.json",
  "preprocessor_config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "onnx/encoder_model_quantized.onnx",
  "onnx/decoder_model_merged_quantized.onnx",
];

const ORT_FILES = [
  "ort-wasm-simd-threaded.jsep.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
];

const hash = (b) => createHash("sha256").update(b).digest("hex");

const target = join(here, "../.cache/vendor", WHISPER_FOLDER);
const modelDir = join(target, "models", MODEL_ID);
const ortDir = join(target, "ort");
const ortSrc = join(here, "../node_modules/onnxruntime-web/dist");

await mkdir(join(modelDir, "onnx"), { recursive: true });
await mkdir(ortDir, { recursive: true });

// 1. Copy matching ONNX Runtime Web WASM binaries from node_modules.
for (const file of ORT_FILES) {
  const src = join(ortSrc, file);
  const exists = await stat(src).then(() => true, () => false);
  if (exists) await copyFile(src, join(ortDir, file));
}

// 2. Download (or reuse cached) quantized Whisper model files.
const checksums = {};
let totalBytes = 0;
for (const rel of MODEL_FILES) {
  const dest = join(modelDir, rel);
  const existing = await readFile(dest).catch(() => null);
  if (existing && existing.byteLength > 0) {
    checksums[rel] = hash(existing);
    totalBytes += existing.byteLength;
    continue;
  }
  console.log(`Downloading ${MODEL_ID}/${rel}…`);
  const res = await fetch(MODEL_BASE + rel, { redirect: "follow" });
  if (!res.ok) throw new Error(`Cannot fetch ${rel}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const tmp = dest + "." + process.pid + ".tmp";
  await writeFile(tmp, bytes);
  await rename(tmp, dest);
  checksums[rel] = hash(bytes);
  totalBytes += bytes.byteLength;
}

const manifest = {
  folder: WHISPER_FOLDER,
  model: MODEL_ID,
  dtype: { encoder_model: "q8", decoder_model_merged: "q8" },
  files: checksums,
  totalBytes,
};
await writeFile(join(target, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(
  `Whisper (${MODEL_ID}) staged in .cache/vendor/${WHISPER_FOLDER}/ (${(totalBytes / 1048576).toFixed(1)} MB across ${MODEL_FILES.length} files).`,
);
