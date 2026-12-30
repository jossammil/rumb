// Scenes that arrive from a paired tab (DENR, scratchy): what a story takes,
// the list of stories to choose from, and adding the scene. Used by rumb's
// bridge and by Story Studio.
import { HTML_MAX, IMAGE_MAX, addImageScene, addSourceScene } from "./model.js";
import { MAX_TABLE_COLS, MAX_TABLE_ROWS } from "./table.js";

/**
 * The part of an app's bridge capabilities that is about stories. A peer
 * without storyTypes takes pictures only. Sizes are in characters of the data
 * URL or HTML; a longer table is cut to the limits, not refused.
 */
export const STORY_CAPABILITIES = Object.freeze({
  story: true,
  storyTypes: Object.freeze(["image", "table", "sketch", "html"]),
  maxImageBytes: IMAGE_MAX,
  maxHtmlBytes: HTML_MAX,
  maxTableRows: MAX_TABLE_ROWS,
  maxTableCols: MAX_TABLE_COLS,
});

/** The stories a sender can choose between. */
export const storyList = (stories = []) => stories.map((s) => ({ id: s.id, title: s.title, scenes: s.scenes.length }));

const NOUNS = { table: "a table", sketch: "a sketch", html: "an output" };

function sourceStage(type, p) {
  const source = p.source || (type === "sketch" ? "Scratchy" : "DENR");
  if (type === "table") return { type, columns: p.columns, rows: p.rows, objects: p.objects, csv: p.csv, caption: p.caption || p.title || "", source };
  if (type === "sketch") return { type, src: p.src, alt: p.alt, source };
  if (type === "html") return { type, html: p.html, alt: p.alt, source };
  return null;
}

/**
 * Adds the scene `p` (a `story.add` request) as the last scene of story
 * `p.story`, or of a new story titled `p.storyTitle`. Returns { stories, story,
 * scene, index, message } without changing `stories`; throws when it can't be
 * taken.
 */
export function receiveScene(stories = [], p = {}) {
  const type = p.type || "image";
  const text = { title: p.title, narrative: p.narrative, storyTitle: p.storyTitle || "From " + (p.source || "DENR") };
  const result =
    type === "image"
      ? addImageScene(stories, p.story || "", { ...text, src: p.src, alt: p.alt, source: p.source || "DENR" })
      : addSourceScene(stories, p.story || "", { ...text, stage: sourceStage(type, p) });
  const { story, scene } = result;
  const at = story.scenes.length;
  const what = scene.title ? "“" + scene.title + "”" : NOUNS[type] || "a picture";
  return { ...result, index: at - 1, message: "Added " + what + " to “" + story.title + "” as scene " + at + "." };
}
