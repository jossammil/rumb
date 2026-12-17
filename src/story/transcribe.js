// Browser-side captioning helpers:
// 1. Live speech-to-text during voice recording via the Web Speech API
//    (when available in the browser), producing timestamped WebVTT cues.
// 2. Audio decoding to 16 kHz mono Float32 PCM (`audioToMono16k`) for optional
//    vendored on-device Whisper transcription when `vendor/whisper/` is staged.
import { chunksToCues, formatVtt } from "./core/captions.js";

/** True when the browser exposes the Web Speech API for live dictation captions. */
export function supportsLiveSpeech() {
  return typeof globalThis !== "undefined" && !!(globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition);
}

/**
 * Starts live speech-to-text alongside a voice recording session.
 * Returns `{ stop(): string }` where `stop()` returns a formatted WebVTT string
 * of recognized phrases timed relative to when recognition started.
 */
export function startLiveCaptions({ lang = "en-US", onCue = () => {} } = {}) {
  const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  if (!SR) return null;
  const rec = new SR();
  rec.continuous = true;
  rec.interimResults = false;
  rec.lang = lang;

  const startedAt = Date.now();
  const cues = [];
  let lastEnd = 0;
  let stopped = false;

  rec.onresult = (e) => {
    const nowSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (!res.isFinal) continue;
      const text = String(res[0]?.transcript || "").trim();
      if (!text) continue;
      // Estimate phrase start from word count (~2.5 words/sec) without overlapping prior cue.
      const estDur = Math.max(1.2, Math.min(8, text.split(/\s+/).length / 2.5));
      const start = Math.max(lastEnd, +(nowSec - estDur).toFixed(2));
      const end = Math.max(start + 0.5, +nowSec.toFixed(2));
      const cue = { start, end, text };
      cues.push(cue);
      lastEnd = end;
      onCue(cue, cues);
    }
  };
  rec.onerror = () => {
    // Non-fatal: voice recording continues even if speech recognition is unavailable offline.
  };
  rec.onend = () => {
    if (!stopped) {
      try {
        rec.start();
      } catch {}
    }
  };
  try {
    rec.start();
  } catch {
    return null;
  }

  return {
    stop() {
      stopped = true;
      try {
        rec.stop();
      } catch {}
      return formatVtt(cues);
    },
    cues() {
      return cues.slice();
    },
  };
}

/**
 * Decodes an audio/video data URL or Blob into 16 kHz mono Float32 PCM
 * suitable for on-device Whisper inference.
 */
export async function audioToMono16k(source) {
  const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Ctx) throw new Error("Web Audio is unavailable in this browser.");
  const buf =
    typeof source === "string"
      ? await (await fetch(source)).arrayBuffer()
      : source instanceof Blob
        ? await source.arrayBuffer()
        : source;
  const ctx = new Ctx({ sampleRate: 16000 });
  try {
    const decoded = await ctx.decodeAudioData(buf.slice(0));
    const len = decoded.length;
    const mono = new Float32Array(len);
    const ch = decoded.numberOfChannels;
    for (let c = 0; c < ch; c++) {
      const data = decoded.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += data[i] / ch;
    }
    return mono;
  } finally {
    await ctx.close().catch(() => {});
  }
}

let whisperWorker = null;
let whisperReq = 0;

/** Returns the staged Whisper vendor folder path, or "" if not staged in this build. */
export function whisperFolder() {
  return typeof __WHISPER_FOLDER__ === "string" ? __WHISPER_FOLDER__ : "";
}

/** Checks whether the vendored Whisper manifest is reachable from this build. */
export async function isWhisperAvailable() {
  const folder = whisperFolder();
  if (!folder) return false;
  try {
    const res = await fetch(new URL(folder + "/manifest.json", document.baseURI), { method: "HEAD" });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Transcribes an audio or video data URL / Blob completely offline using the
 * vendored Whisper worker (`dist/whisper-worker.js`).
 * → { vtt: string, cues: Array<{ start, end, text }>, text: string }
 */
export async function transcribeOffline(source, { onProgress = () => {} } = {}) {
  const folder = whisperFolder();
  if (!folder) throw new Error("Offline Whisper is not staged in this build. Run `npm run vendor:whisper` and rebuild.");
  onProgress("Decoding audio to 16 kHz…", 5);
  const pcm = await audioToMono16k(source);
  if (!whisperWorker) {
    whisperWorker = new Worker(new URL("whisper-worker.js", document.baseURI), { type: "module" });
  }
  const id = ++whisperReq;
  return new Promise((resolve, reject) => {
    const onMessage = (e) => {
      const m = e.data;
      if (!m || m.id !== id) return;
      if (m.type === "progress") {
        onProgress(m.status || "Transcribing…", m.pct);
      } else if (m.type === "done") {
        cleanup();
        const cues = chunksToCues(m.chunks, m.text);
        resolve({ vtt: formatVtt(cues), cues, text: m.text || "" });
      } else if (m.type === "error") {
        cleanup();
        reject(new Error(m.error || "Offline transcription failed."));
      }
    };
    const onError = (err) => {
      cleanup();
      reject(new Error(err?.message || "Whisper worker error."));
    };
    function cleanup() {
      whisperWorker.removeEventListener("message", onMessage);
      whisperWorker.removeEventListener("error", onError);
    }
    whisperWorker.addEventListener("message", onMessage);
    whisperWorker.addEventListener("error", onError);
    whisperWorker.postMessage({ type: "transcribe", id, pcm, whisperFolder: folder }, [pcm.buffer]);
  });
}
