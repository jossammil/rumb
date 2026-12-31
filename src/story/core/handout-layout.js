// Pure pagination & geometry planner for PDF story handouts.
// Produces page dimensions and scene slot rectangles in millimetres for
// 1-up ("slides", landscape) and 2-up ("two-up", portrait) handouts.
// Pure (no DOM): unit-tested in tests/story.test.js.
import { plainText } from "./markdown.js";
import { sceneLabel, statText } from "./model.js";

export const HANDOUT_PAPERS = {
  letter: { w: 215.9, h: 279.4, label: "US Letter" },
  a4: { w: 210, h: 297, label: "A4" },
};

export const HANDOUT_MODES = {
  slides: "1 per page (Slides + Notes)",
  "two-up": "2 per page (Compact handout)",
};

/**
 * Plans the pages and slot rectangles (in mm, origin top-left) for a PDF
 * story handout.
 * → { widthMm, heightMm, pages: [{ pageNumber, totalPages, slots: [...] }] }
 */
export function planHandoutPages(story, { mode = "slides", paper = "letter", includeNotes = true } = {}) {
  const base = HANDOUT_PAPERS[paper] || HANDOUT_PAPERS.letter;
  const isSlides = mode !== "two-up";
  const widthMm = isSlides ? base.h : base.w;
  const heightMm = isSlides ? base.w : base.h;
  const margin = 14;
  const headerH = 10;
  const footerH = 8;
  const innerW = widthMm - margin * 2;
  const innerH = heightMm - margin * 2 - headerH - footerH;
  const scenes = story?.scenes || [];
  const perPage = isSlides ? 1 : 2;
  const totalPages = Math.max(1, Math.ceil(scenes.length / perPage));
  const pages = [];

  for (let p = 0; p < scenes.length; p += perPage) {
    const chunk = scenes.slice(p, p + perPage);
    const gap = 8;
    const slotH = perPage === 1 ? innerH : (innerH - gap) / 2;
    const slots = chunk.map((scene, sIdx) => {
      const sceneIndex = p + sIdx;
      const top = margin + headerH + sIdx * (slotH + gap);
      const visualW = isSlides ? innerW * 0.6 : innerW * 0.52;
      const textX = margin + visualW + 7;
      const textW = innerW - visualW - 7;
      const notesText = includeNotes && scene.notes ? plainText(scene.notes) : "";
      return {
        sceneIndex,
        scene,
        label: sceneLabel(scene, sceneIndex),
        stat: statText(scene.stage),
        narrative: plainText(scene.narrative || ""),
        notes: notesText,
        box: { x: margin, y: top, w: innerW, h: slotH },
        visual: { x: margin, y: top, w: visualW, h: slotH },
        text: { x: textX, y: top, w: textW, h: slotH },
      };
    });
    pages.push({
      pageNumber: Math.floor(p / perPage) + 1,
      totalPages,
      storyTitle: story?.title || "Story",
      storyAuthor: story?.author || "",
      slots,
    });
  }

  return { widthMm, heightMm, mode: isSlides ? "slides" : "two-up", paper: HANDOUT_PAPERS[paper] ? paper : "letter", pages };
}
