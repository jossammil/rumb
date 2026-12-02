// Dragging a pane's tabs along its strip or onto another pane's head (ported
// from Pocket R's ui/tab-drag.js). Pointer events, so it works with a mouse,
// a trackpad and touch: with a mouse the drag starts after a few pixels, with
// a finger after a short press, so a tab strip still scrolls.
import { h } from "./dom.js";

const MOVE_START = 6,
  PRESS_MS = 350,
  TOUCH_SLOP = 8;

/**
 * row: the element holding the tabs; tabSelector: one tab; skipSelector:
 * parts that never start a drag (close buttons); idOf(tab); findDrop(x, y,
 * el) → { row, index } (a bar between tabs) or { body } (a tinted area) or
 * null; onDrop(id, drop).
 */
export function dragTabs({ row, tabSelector, skipSelector, idOf, findDrop, onDrop }) {
  row.addEventListener("pointerdown", (event) => {
    const tab = event.target.closest(tabSelector);
    if (!tab || !row.contains(tab) || (skipSelector && event.target.closest(skipSelector)) || event.button > 0) return;
    start(event, tab);
  });

  function start(down, tab) {
    const id = idOf(tab);
    const touch = down.pointerType === "touch";
    let dragging = false,
      ghost = null,
      drop = null,
      timer = 0;
    const blockScroll = (e) => dragging && e.preventDefault();
    const begin = () => {
      dragging = true;
      try {
        tab.setPointerCapture(down.pointerId);
      } catch {
        // The pointer may already be gone.
      }
      tab.classList.add("dragging");
      const rect = tab.getBoundingClientRect();
      ghost = tab.cloneNode(true);
      ghost.classList.add("tab-ghost");
      Object.assign(ghost.style, { width: rect.width + "px", height: rect.height + "px" });
      document.body.append(ghost);
      place(down.clientX, down.clientY);
    };
    const place = (x, y) => {
      ghost.style.transform = "translate(" + (x - 20) + "px, " + (y - 14) + "px)";
      drop = findDrop(x, y, document.elementFromPoint(x, y));
      paint(drop, tabSelector);
    };
    const finish = () => {
      clearTimeout(timer);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", cancel);
      row.removeEventListener("touchmove", blockScroll);
      paint(null);
      ghost?.remove();
      tab.classList.remove("dragging");
    };
    const move = (e) => {
      if (e.pointerId !== down.pointerId) return;
      const dx = e.clientX - down.clientX,
        dy = e.clientY - down.clientY;
      if (!dragging) {
        if (touch) {
          if (Math.hypot(dx, dy) > TOUCH_SLOP) finish();
          return;
        }
        if (Math.hypot(dx, dy) < MOVE_START) return;
        begin();
      }
      e.preventDefault();
      place(e.clientX, e.clientY);
    };
    const up = (e) => {
      if (e.pointerId !== down.pointerId) return;
      const target = dragging ? drop : null,
        was = dragging;
      finish();
      if (!was || !target) return;
      // The click that follows a drag must not also switch tabs.
      tab.addEventListener(
        "click",
        (stop) => {
          stop.stopPropagation();
          stop.preventDefault();
        },
        { capture: true, once: true },
      );
      onDrop(id, target);
    };
    const cancel = (e) => e.pointerId === down.pointerId && finish();
    addEventListener("pointermove", move, { passive: false });
    addEventListener("pointerup", up);
    addEventListener("pointercancel", cancel);
    row.addEventListener("touchmove", blockScroll, { passive: false });
    if (touch) timer = setTimeout(begin, PRESS_MS);
  }
}

/** Where a drop at x lands in a tab row: the index of the tab it goes before. */
export function indexAt(row, x, selector) {
  const tabs = [...row.querySelectorAll(selector + ":not(.tab-ghost)")];
  for (let i = 0; i < tabs.length; i++) {
    const r = tabs[i].getBoundingClientRect();
    if (x < r.left + r.width / 2) return i;
  }
  return tabs.length;
}

let marker = null,
  lit = null;
/** Shows where a drop would land: a bar between tabs, or a tinted area. */
function paint(drop, selector) {
  lit?.classList.remove("tab-drop-target");
  lit = null;
  if (!drop) return marker?.remove();
  if (drop.body) {
    marker?.remove();
    lit = drop.body;
    lit.classList.add("tab-drop-target");
    return;
  }
  marker ||= h("div", { class: "tab-drop-marker" });
  const tabs = [...drop.row.querySelectorAll(selector + ":not(.tab-ghost)")];
  const rowRect = drop.row.getBoundingClientRect();
  const ref = tabs[drop.index] || tabs.at(-1);
  const r = ref?.getBoundingClientRect();
  const x = !r ? rowRect.left + 4 : tabs[drop.index] ? r.left - 2 : r.right + 1;
  Object.assign(marker.style, { left: x + "px", top: rowRect.top + 4 + "px", height: rowRect.height - 8 + "px" });
  if (!marker.isConnected) document.body.append(marker);
}
