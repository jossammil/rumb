// Browser MediaRecorder helper for per-scene voice, webcam, and screen
// recording in the Story panel. Prefers MP4 (H.264/AAC) when supported
// (finite duration in Chrome and Safari/WebKit) and falls back to WebM.
// Lazily loaded only when the author clicks Record.

const AUDIO_CANDIDATES = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"];
const VIDEO_CANDIDATES = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];

/** Picks the best MediaRecorder MIME type supported by this browser (MP4 first). */
export function pickMimeType(kind = "audio") {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  const list = kind === "video" ? VIDEO_CANDIDATES : AUDIO_CANDIDATES;
  return list.find((t) => MediaRecorder.isTypeSupported(t)) || "";
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Could not read recorded media."));
    reader.readAsDataURL(blob);
  });
}

/**
 * Starts recording in `mode` ("voice" | "webcam" | "screen").
 * → { stop(): Promise<{ kind, blob, dataUrl, mimeType, duration }>, cancel(): void, stream, mimeType }
 */
export async function startRecording({ mode = "voice" } = {}) {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("This browser does not support MediaRecorder.");
  }
  const kind = mode === "voice" ? "audio" : "video";
  let stream;
  if (mode === "screen") {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("Screen recording is not available in this browser.");
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  } else {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone/camera access is not available in this browser.");
    stream = await navigator.mediaDevices.getUserMedia(
      mode === "webcam"
        ? { audio: true, video: { width: { ideal: 640 }, height: { ideal: 360 } } }
        : { audio: true },
    );
  }

  const mimeType = pickMimeType(kind);
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  const chunks = [];
  const startedAt = Date.now();
  let cancelled = false;

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopTracks = () => {
    for (const track of stream.getTracks()) track.stop();
  };

  const stopped = new Promise((resolve, reject) => {
    recorder.onerror = (e) => {
      stopTracks();
      reject(e.error || new Error("Recording failed."));
    };
    recorder.onstop = async () => {
      stopTracks();
      if (cancelled) return resolve(null);
      try {
        const type = (recorder.mimeType || mimeType || (kind === "video" ? "video/webm" : "audio/webm")).split(";")[0];
        const blob = new Blob(chunks, { type });
        const dataUrl = await blobToDataUrl(blob);
        const duration = +((Date.now() - startedAt) / 1000).toFixed(2);
        resolve({ kind, blob, dataUrl, mimeType: type, duration });
      } catch (err) {
        reject(err);
      }
    };
  });

  recorder.start(250);

  return {
    stream,
    mimeType: recorder.mimeType || mimeType,
    stop() {
      if (recorder.state !== "inactive") recorder.stop();
      return stopped;
    },
    cancel() {
      cancelled = true;
      if (recorder.state !== "inactive") recorder.stop();
      else stopTracks();
    },
  };
}
