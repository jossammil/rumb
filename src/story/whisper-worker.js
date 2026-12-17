// Dedicated Web Worker for 100% offline on-device Whisper transcription.
// Loads vendored quantized whisper-tiny.en weights and ONNX Runtime Web WASM
// from dist/vendor/whisper-tiny-en-v1/ with remote model fetching disabled.
import { env, pipeline } from "@huggingface/transformers";

let transcriber = null;
let loadedFolder = "";

async function ensureTranscriber(whisperFolder, postProgress) {
  if (transcriber && loadedFolder === whisperFolder) return transcriber;
  const base = new URL("./" + whisperFolder.replace(/^\/+|\/+$/g, "") + "/", self.location.href).href;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = base + "models/";
  env.useBrowserCache = false;
  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.wasmPaths = base + "ort/";
    env.backends.onnx.wasm.numThreads = 1;
  }
  postProgress("Loading on-device Whisper model…", 10);
  transcriber = await pipeline("automatic-speech-recognition", "onnx-community/whisper-tiny.en", {
    dtype: { encoder_model: "q8", decoder_model_merged: "q8" },
    device: "wasm",
    progress_callback: (info) => {
      if (info?.status === "progress" && Number.isFinite(info.progress)) {
        postProgress(`Loading ${info.file || "Whisper"}…`, Math.round(info.progress));
      }
    },
  });
  loadedFolder = whisperFolder;
  return transcriber;
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || msg.type !== "transcribe") return;
  const { id, pcm, whisperFolder } = msg;
  const postProgress = (status, pct = null) => self.postMessage({ type: "progress", id, status, pct });
  try {
    if (!whisperFolder) throw new Error("Offline Whisper weights are not staged in this build.");
    const asr = await ensureTranscriber(whisperFolder, postProgress);
    postProgress("Transcribing audio offline…", 60);
    const out = await asr(pcm, {
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    self.postMessage({
      type: "done",
      id,
      text: out?.text || "",
      chunks: Array.isArray(out?.chunks) ? out.chunks : [],
    });
  } catch (err) {
    self.postMessage({ type: "error", id, error: err?.message || String(err) });
  }
};
