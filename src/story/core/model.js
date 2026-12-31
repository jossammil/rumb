// Stories: scenes to present in order (a tour now; a scroll narrative and
// narrated playback later), each with what it shows (its stage), text,
// presenter notes, how it is reached and when it moves on. The format is
// rumb's own but kept apart from the app, so other apps can present it too:
// nothing in src/story/core imports from outside it except ui/dom.js
// (tests/story.test.js checks). A map stage's own snapshot belongs to the app
// that made it (rumb's is in src/story/capture.js); this module only keeps
// it. Pure: tests/story.test.js.

import { normalizeAnnotations } from "./annotations.js";
import { normalizeVtt } from "./captions.js";
import { normalizeTable } from "./table.js";

export const STORY_FORMAT = "rumb-story";
export const STORY_VERSION = 1;
export const MAX_STORIES = 20;
export const MAX_SCENES = 200;
/** How the camera reaches a scene: a flight, a glide, a cut, or a fade through the background. */
export const TRANSITIONS = {
  fly: { label: "Fly", ms: 2000 },
  ease: { label: "Glide", ms: 1200 },
  jump: { label: "Cut", ms: 0 },
  fade: { label: "Fade", ms: 600 },
};
/** When a scene moves on: on a click or key, or by itself after some seconds. */
export const ADVANCES = { click: "On click", timer: "After a time" };
/** How a story is laid out when presented or exported. */
export const LAYOUTS = {
  tour: "Tour (step by step)",
  scroll: "Scroll (sidecar)",
  narrated: "Narrated (autoplay)",
};
/** Stage types this version draws; a scene of another type (a newer rumb's) is kept as it is. */
export const STAGE_TYPES = ["map", "title", "text", "image", "video", "table", "sketch", "html"];
export const LIMITS = { title: 160, text: 20000, notes: 20000, ms: 10000, seconds: 600, alt: 1000, source: 80, statValue: 40, statLabel: 200 };
/** An HTML stage (e.g. R output) renders inside a strictly sandboxed iframe (up to 2 MB). */
export const HTML_MAX = 2 * 1024 * 1024;
/**
 * An image stage holds its picture: a PNG, JPEG, WebP or SVG data URL up to
 * this size. It is drawn by an <img>, so an SVG's scripts never run.
 */
export const IMAGE_MAX = 8 * 1024 * 1024;
const IMAGE_SRC = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

/** True when `src` is a picture an image stage can hold. */
export const isImageSource = (src) => typeof src === "string" && src.length <= IMAGE_MAX && IMAGE_SRC.test(src);

/** A video stage holds a short MP4 or WebM clip (up to 40 MB as a base64 data URL). */
export const VIDEO_MAX = 40 * 1024 * 1024;
const VIDEO_SRC = /^data:video\/(mp4|webm|quicktime)(?:;[^,]*)?;base64,[A-Za-z0-9+/]+={0,2}$/;
export const isVideoSource = (src) => typeof src === "string" && src.length <= VIDEO_MAX && VIDEO_SRC.test(src);

/** A narration audio track holds a voiceover clip (MP4, WebM, Ogg, WAV, MP3 up to 25 MB). */
export const AUDIO_MAX = 25 * 1024 * 1024;
const AUDIO_SRC = /^data:audio\/(mp4|x-m4a|m4a|mpeg|webm|ogg|wav)(?:;[^,]*)?;base64,[A-Za-z0-9+/]+={0,2}$/;
export const isAudioSource = (src) => typeof src === "string" && src.length <= AUDIO_MAX && AUDIO_SRC.test(src);
/** A thumbnail is a small JPEG or PNG data URL; anything larger is dropped. */
const THUMB_MAX = 96 * 1024;

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
const clamp = (v, lo, hi, fallback) => (finite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** A camera view { center, zoom, bearing, pitch }, rounded, or null. */
export function normalizeView(raw) {
  const c = raw?.center;
  if (!Array.isArray(c) || !finite(c[0]) || !finite(c[1]) || Math.abs(c[1]) > 90 || !finite(raw.zoom)) return null;
  return {
    center: [+c[0].toFixed(6), +c[1].toFixed(6)],
    zoom: +clamp(raw.zoom, 0, 24, 0).toFixed(3),
    bearing: finite(raw.bearing) ? +(((raw.bearing % 360) + 540) % 360 - 180).toFixed(1) : 0,
    pitch: +clamp(raw.pitch, 0, 85, 0).toFixed(1),
  };
}

/** A copy of plain JSON data (an app's snapshot), or null when it is not plain data. */
function plain(value) {
  if (value == null || typeof value !== "object") return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

const SAFE_HTTP = /^https?:\/\/[^\s<>"']+$/;

function normalizeStage(raw) {
  const type = typeof raw?.type === "string" ? raw.type : "";
  if (type === "map") {
    const view = normalizeView(raw.view);
    if (!view) return null;
    const out = { type, view, snapshot: plain(raw.snapshot), locked: !!raw.locked };
    if (typeof raw.rumbUrl === "string" && SAFE_HTTP.test(raw.rumbUrl)) out.rumbUrl = raw.rumbUrl;
    return out;
  }
  if (type === "title") return { type };
  // A slide of text. `stat` puts one big number (and what it counts) above the text; a player from
  // before it shows the title and text alone.
  if (type === "text") {
    const out = { type, align: raw.align === "center" ? "center" : "left" };
    if (raw.stat && typeof raw.stat === "object")
      out.stat = { value: text(raw.stat.value, LIMITS.statValue).trim(), label: text(raw.stat.label, LIMITS.statLabel).trim() };
    return out;
  }
  // A picture, such as a plot sent from DENR or uploaded in rumb: `source` says where it came from.
  if (type === "image") {
    if (!isImageSource(raw.src)) return null;
    return { type, src: raw.src, alt: text(raw.alt, LIMITS.alt).trim(), source: text(raw.source, LIMITS.source).trim() };
  }
  if (type === "video") {
    const asset = typeof raw.asset === "string" && /^[\w-]{1,60}$/.test(raw.asset) ? raw.asset : null;
    if (!asset && !isVideoSource(raw.src)) return null;
    return {
      type,
      ...(asset ? { asset } : { src: raw.src }),
      alt: text(raw.alt, LIMITS.alt).trim(),
      muted: !!raw.muted,
      loop: !!raw.loop,
      autoplay: !!raw.autoplay,
    };
  }
  if (type === "table") {
    const tbl = normalizeTable(raw);
    if (!tbl) return null;
    return { type, ...tbl };
  }
  if (type === "sketch") {
    if (!isImageSource(raw.src)) return null;
    return { type, src: raw.src, alt: text(raw.alt, LIMITS.alt).trim(), source: text(raw.source, LIMITS.source).trim() || "Scratchy" };
  }
  if (type === "html") {
    if (typeof raw.html !== "string" || !raw.html.trim() || raw.html.length > HTML_MAX) return null;
    return { type, html: raw.html, alt: text(raw.alt, LIMITS.alt).trim(), source: text(raw.source, LIMITS.source).trim() };
  }
  // A stage a newer version made: kept, but only as plain data.
  return type ? { ...plain(raw), type } : null;
}

function normalizeTransition(raw) {
  const kind = TRANSITIONS[raw?.kind] ? raw.kind : "fly";
  return { kind, ms: Math.round(clamp(raw?.ms, 0, LIMITS.ms, TRANSITIONS[kind].ms)) };
}

function normalizeAdvance(raw) {
  const kind = ADVANCES[raw?.kind] ? raw.kind : "click";
  return { kind, seconds: Math.round(clamp(raw?.seconds, 1, LIMITS.seconds, 8)) };
}

const thumbOf = (v) => (typeof v === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length <= THUMB_MAX ? v : null);

function normalizeNarration(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = raw.kind === "video" ? "video" : raw.kind === "audio" ? "audio" : null;
  if (!kind) return null;
  const asset = typeof raw.asset === "string" && /^[\w-]{1,60}$/.test(raw.asset) ? raw.asset : null;
  const validSrc = kind === "audio" ? isAudioSource(raw.src) : isVideoSource(raw.src);
  if (!asset && !validSrc) return null;
  const out = { kind, ...(asset ? { asset } : { src: raw.src }) };
  if (finite(raw.duration) && raw.duration >= 0) out.duration = +Math.min(3600, raw.duration).toFixed(2);
  return out;
}

/** A scene with every field valid, or null when its stage cannot be read. */
export function normalizeScene(raw) {
  const stage = normalizeStage(raw?.stage);
  const id = typeof raw?.id === "string" && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : null;
  if (!stage || !id) return null;
  const narration = normalizeNarration(raw.narration);
  const captions = normalizeVtt(raw.captions);
  return {
    id,
    title: text(raw.title, LIMITS.title).trim(),
    stage,
    narrative: text(raw.narrative, LIMITS.text),
    notes: text(raw.notes, LIMITS.notes),
    annotations: normalizeAnnotations(raw.annotations),
    ...(narration ? { narration } : {}),
    ...(captions ? { captions } : {}),
    transition: normalizeTransition(raw.transition),
    advance: normalizeAdvance(raw.advance),
    thumb: thumbOf(raw.thumb),
  };
}

/** A story with valid, uniquely named scenes, or null. */
export function normalizeStory(raw) {
  const id = typeof raw?.id === "string" && /^[\w-]{1,40}$/.test(raw.id) ? raw.id : null;
  if (!id) return null;
  const seen = new Set(),
    scenes = [];
  for (const s of Array.isArray(raw.scenes) ? raw.scenes : []) {
    const scene = normalizeScene(s);
    if (!scene || seen.has(scene.id)) continue;
    seen.add(scene.id);
    scenes.push(scene);
    if (scenes.length === MAX_SCENES) break;
  }
  return {
    id,
    title: text(raw.title, LIMITS.title).trim() || "Untitled story",
    subtitle: text(raw.subtitle, LIMITS.title).trim(),
    author: text(raw.author, LIMITS.title).trim(),
    layout: LAYOUTS[raw.layout] ? raw.layout : "tour",
    scenes,
  };
}

/** The well-formed stories of a saved list, with unique ids. */
export function normalizeStories(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(),
    out = [];
  for (const s of raw) {
    const story = normalizeStory(s);
    if (!story || seen.has(story.id)) continue;
    seen.add(story.id);
    out.push(story);
    if (out.length === MAX_STORIES) break;
  }
  return out;
}

/** `prefix` + one more than the highest number already taken, so a deleted id is never reused. */
export function freshId(prefix, taken) {
  let n = 0;
  for (const id of taken) {
    const m = id.startsWith(prefix) ? /^\d+$/.exec(id.slice(prefix.length)) : null;
    if (m) n = Math.max(n, Number(m[0]));
  }
  return prefix + (n + 1);
}

/** A new, empty story added to the list: → { stories, story }. */
export function createStory(stories, { title = "", subtitle = "", author = "", layout = "tour" } = {}) {
  if (stories.length >= MAX_STORIES) throw new Error("A project keeps up to " + MAX_STORIES + " stories.");
  const story = normalizeStory({ id: freshId("story", stories.map((s) => s.id)), title, subtitle, author, layout, scenes: [] });
  return { stories: [...stories, story], story };
}

/** A new scene (not yet in a story), its id fresh for `story`. */
export function makeScene(story, fields) {
  return normalizeScene({ ...fields, id: freshId("scene", story.scenes.map((s) => s.id)) });
}

/** The story with `scene` added after `afterId` (at the end without one). */
export function addScene(story, scene, afterId = null) {
  if (story.scenes.length >= MAX_SCENES) throw new Error("A story holds up to " + MAX_SCENES + " scenes.");
  const at = afterId ? story.scenes.findIndex((s) => s.id === afterId) + 1 : story.scenes.length;
  const scenes = [...story.scenes];
  scenes.splice(at > 0 ? at : scenes.length, 0, scene);
  return { ...story, scenes };
}

/** The story with one scene's fields changed (and checked again). */
export function updateScene(story, id, patch) {
  return { ...story, scenes: story.scenes.map((s) => (s.id === id ? normalizeScene({ ...s, ...patch, id }) || s : s)) };
}

export const removeScene = (story, id) => ({ ...story, scenes: story.scenes.filter((s) => s.id !== id) });

/** The story with a scene moved to position `to` (0-based, clamped). */
export function moveScene(story, id, to) {
  const from = story.scenes.findIndex((s) => s.id === id);
  if (from < 0) return story;
  const scenes = [...story.scenes];
  const [scene] = scenes.splice(from, 1);
  scenes.splice(Math.max(0, Math.min(scenes.length, to)), 0, scene);
  return { ...story, scenes };
}

/** A copy of a scene placed right after it. */
export function duplicateScene(story, id) {
  const scene = story.scenes.find((s) => s.id === id);
  if (!scene) return story;
  const copy = makeScene(story, { ...scene, title: scene.title ? scene.title + " (copy)" : "" });
  return addScene(story, copy, id);
}

/**
 * Adds a picture as the last scene of story `storyId`, or of a new story
 * titled `storyTitle` when `storyId` is empty: → { stories, story, scene }.
 * `fields`: title, narrative, notes, src, alt, source.
 */
export function addImageScene(stories, storyId, { title = "", narrative = "", notes = "", src, alt = "", source = "", storyTitle = "" } = {}) {
  if (!isImageSource(src)) throw new Error("Send a PNG, JPEG, WebP or SVG picture up to " + IMAGE_MAX / 1024 / 1024 + " MB.");
  let list = stories,
    story = storyId ? stories.find((s) => s.id === storyId) : null;
  if (storyId && !story) throw new Error("That story is no longer in the project. Choose another.");
  if (!story) ({ stories: list, story } = createStory(stories, { title: storyTitle }));
  const scene = makeScene(story, { title, narrative, notes, stage: { type: "image", src, alt, source }, transition: { kind: "fade" } });
  const next = addScene(story, scene);
  return { stories: list.map((s) => (s.id === next.id ? next : s)), story: next, scene };
}

/**
 * Adds a source scene (image, table, sketch, or html) as the last scene of
 * `storyId`, or of a new story titled `storyTitle` when `storyId` is empty:
 * → { stories, story, scene }.
 */
export function addSourceScene(stories, storyId, { title = "", narrative = "", notes = "", stage, storyTitle = "" } = {}) {
  const checked = normalizeStage(stage);
  if (!checked && stage?.type === "html" && stage.html?.length > HTML_MAX)
    throw new Error("Send HTML up to " + HTML_MAX / 1024 / 1024 + " MB.");
  if (!checked && stage?.type === "table") throw new Error("Send a table with at least one column.");
  if (!checked) throw new Error("Unsupported or invalid scene stage.");
  let list = stories,
    story = storyId ? stories.find((s) => s.id === storyId) : null;
  if (storyId && !story) throw new Error("That story is no longer in the project. Choose another.");
  if (!story) ({ stories: list, story } = createStory(stories, { title: storyTitle }));
  const scene = makeScene(story, { title, narrative, notes, stage: checked, transition: { kind: "fade" } });
  const next = addScene(story, scene);
  return { stories: list.map((s) => (s.id === next.id ? next : s)), story: next, scene };
}

/** The list with one story's fields changed. */
export const updateStory = (stories, id, patch) =>
  stories.map((s) => (s.id === id ? normalizeStory({ ...s, ...patch, id }) || s : s));

/** A slide's big number in words, such as "1 in 4 children", or "". */
export const statText = (stage) => (stage?.type === "text" && stage.stat ? [stage.stat.value, stage.stat.label].filter(Boolean).join(" ") : "");

/** The story without its presenter notes, for a file others will open. */
export const withoutNotes = (story) => ({ ...story, scenes: story.scenes.map((s) => (s.notes ? { ...s, notes: "" } : s)) });

/** The scene's name in lists: its title, else "Scene n". */
export const sceneLabel = (scene, index) =>
  scene.title ||
  statText(scene.stage) ||
  (scene.stage.type === "title"
    ? "Title"
    : scene.stage.type === "text"
      ? "Slide"
      : scene.stage.type === "video"
        ? "Video"
        : scene.stage.type === "table"
          ? "Table"
          : scene.stage.type === "sketch"
            ? "Sketch"
            : scene.stage.type === "html"
              ? "Output"
              : "Scene " + (index + 1));
