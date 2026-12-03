// A small popover menu anchored to a button or a point (ported from Pocket
// R's ui/menu.js). Items: { label, icon, action, checked, disabled, hint,
// keys } or { heading } or { separator: true }. Arrow keys move, Enter runs,
// Esc closes and gives focus back; ArrowLeft/Right are left to the caller
// (the menu bar uses them to move between menus).
import { h, icon } from "./dom.js";

let open = null;

export const isMenuOpen = () => !!open;

export function closeMenu({ focus = false } = {}) {
  if (!open) return;
  const { el, anchor, outside, key, onClose } = open;
  open = null;
  el.remove();
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("keydown", key, true);
  anchor?.setAttribute?.("aria-expanded", "false");
  if (focus) anchor?.focus?.();
  onClose?.();
}

/**
 * Opens a menu below `anchor` (an element, or { x, y } for a context menu).
 * `onKey(event)` sees keys the menu does not use; `onClose` runs once.
 */
export function openMenu(anchor, items, { align = "end", label, onKey, onClose } = {}) {
  if (open && open.anchor === anchor) return closeMenu();
  closeMenu();
  const el = h("div", { class: "menu", role: "menu", "aria-label": label || null });
  for (const item of items) {
    if (!item) continue;
    if (item.separator) {
      if (el.lastElementChild && !el.lastElementChild.classList.contains("menu-sep")) el.append(h("div", { class: "menu-sep", role: "separator" }));
      continue;
    }
    if (item.heading) {
      el.append(h("div", { class: "menu-heading", text: item.heading }));
      continue;
    }
    const checkable = item.checked !== undefined;
    el.append(
      h(
        "button",
        {
          class: "menu-item",
          type: "button",
          role: checkable ? "menuitemcheckbox" : "menuitem",
          "aria-checked": checkable ? String(!!item.checked) : null,
          disabled: !!item.disabled,
          "data-command": item.command || null,
          onclick: () => {
            closeMenu();
            item.action?.();
          },
        },
        item.iconEl ? item.iconEl() : item.icon ? icon(item.icon, 16) : h("span", { class: "menu-gap" }),
        h("span", { class: "menu-label", text: item.label }),
        item.hint ? h("span", { class: "menu-hint", text: item.hint }) : null,
        item.keys ? h("kbd", { class: "menu-keys", text: item.keys }) : null,
      ),
    );
  }
  if (el.lastElementChild?.classList.contains("menu-sep")) el.lastElementChild.remove();
  document.body.append(el);
  const point = anchor instanceof Element ? null : anchor;
  const r = point ? { left: point.x, right: point.x, top: point.y, bottom: point.y } : anchor.getBoundingClientRect();
  const width = el.offsetWidth,
    height = el.offsetHeight;
  let x = align === "end" && !point ? r.right - width : r.left;
  x = Math.max(8, Math.min(x, innerWidth - width - 8));
  let y = r.bottom + (point ? 0 : 4);
  if (y + height > innerHeight - 8) y = Math.max(8, r.top - height - 4);
  el.style.left = x + "px";
  el.style.top = y + "px";
  if (!point) anchor.setAttribute("aria-expanded", "true");
  const buttons = () => [...el.querySelectorAll(".menu-item:not(:disabled)")];
  const outside = (event) => {
    if (!el.contains(event.target) && !(anchor instanceof Element && anchor.contains(event.target))) closeMenu();
  };
  const key = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return closeMenu({ focus: true });
    }
    const list = buttons(),
      at = list.indexOf(document.activeElement);
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move) {
      event.preventDefault();
      event.stopPropagation();
      list[(at + move + list.length) % list.length]?.focus();
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      list[event.key === "Home" ? 0 : list.length - 1]?.focus();
      return;
    }
    if (event.key === "Tab") return closeMenu();
    if (onKey?.(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", key, true);
  open = { el, anchor, outside, key, onClose };
  buttons()[0]?.focus({ preventScroll: true });
  return el;
}
