// Pure WebVTT captions parser, formatter and cue lookup for narrated stories
// and video scenes. Zero external imports (stays inside src/story/core/).

export const CAPTIONS_MAX = 40000;

const TIME_RE = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})$/;

/** Parses a WebVTT timestamp ("MM:SS.mmm" or "HH:MM:SS.mmm") into seconds, or NaN. */
export function parseTimestamp(str) {
  const m = TIME_RE.exec(String(str || "").trim());
  if (!m) return NaN;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number(m[4]);
  if (min >= 60 || sec >= 60) return NaN;
  return h * 3600 + min * 60 + sec + ms / 1000;
}

/** Formats seconds as a WebVTT timestamp ("MM:SS.mmm" or "HH:MM:SS.mmm"). */
export function formatTimestamp(seconds) {
  const totalMs = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const pad2 = (n) => String(n).padStart(2, "0");
  const pad3 = (n) => String(n).padStart(3, "0");
  return (hr > 0 ? pad2(hr) + ":" : "") + `${pad2(min)}:${pad2(sec)}.${pad3(ms)}`;
}

/**
 * Parses WebVTT text into sorted cues: `[{ start, end, text }]`.
 * Strips HTML-like cue tags (`<v ...>`, `<b>`, etc.) so captions render safely as plain text.
 */
export function parseVtt(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const blocks = raw.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    let i = 0;
    while (i < lines.length && !lines[i].includes("-->")) i++;
    if (i >= lines.length) continue;
    const [left, rightPart] = lines[i].split("-->");
    const right = (rightPart || "").trim().split(/\s+/)[0];
    const start = parseTimestamp(left);
    const end = parseTimestamp(right);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const text = lines
      .slice(i + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (text) cues.push({ start, end, text });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

/** Formats cues back into a standard WebVTT string. */
export function formatVtt(cues) {
  if (!Array.isArray(cues) || !cues.length) return "";
  const parts = ["WEBVTT"];
  for (const c of cues) {
    if (!Number.isFinite(c?.start) || !Number.isFinite(c?.end) || c.end <= c.start || !c.text?.trim()) continue;
    parts.push(`${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${c.text.trim()}`);
  }
  return parts.length > 1 ? parts.join("\n\n") + "\n" : "";
}

/** Returns the caption cue active at `timeSec`, or null. */
export function activeCue(cues, timeSec) {
  if (!Array.isArray(cues) || !cues.length || !Number.isFinite(timeSec)) return null;
  for (const c of cues) {
    if (timeSec >= c.start && timeSec < c.end) return c;
  }
  return null;
}

/** Normalizes raw WebVTT text (trimmed, capped at CAPTIONS_MAX). */
export function normalizeVtt(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/\r\n?/g, "\n").slice(0, CAPTIONS_MAX).trim();
}
