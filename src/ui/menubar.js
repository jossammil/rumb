// The menu bar: Project, Edit, View, Layer, Select, Vector, Raster, Analysis,
// Web and Help, from core/commands.js MENUS. An ARIA menubar: F10 focuses
// it, ArrowLeft/Right move along it (and between open menus), ArrowDown,
// Enter or Space opens a menu, and hovering moves between menus once one is
// open. A menu with nothing in it is hidden. On a phone the menus fold into
// one Menu button.
import { h, icon } from "./dom.js";
import { closeMenu, openMenu } from "./menu.js";

/**
 * root: where the bar goes; menus: [{ id, label }]; items(id): the menu's
 * items for ui/menu.js, built when it opens (so checks and disabled states
 * are current).
 */
export function createMenubar({ root, menus, items }) {
  const bar = h("div", { class: "menubar", role: "menubar", "aria-label": "Menu bar" });
  const all = h(
    "button",
    {
      class: "menubar-all iconbtn",
      type: "button",
      "aria-label": "Menu",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      title: "Menu",
      onclick: () =>
        openMenu(
          all,
          shown().flatMap((m) => [{ heading: m.label }, ...items(m.id)]),
          { align: "start", label: "Menu" },
        ),
    },
    icon("list", 18),
  );
  root.append(bar, all);
  let buttons = [],
    open = -1;

  const shown = () => menus.filter((m) => items(m.id).some((i) => i && !i.separator && !i.heading));

  function render() {
    const list = shown();
    buttons = list.map((m, i) =>
      h("button", {
        class: "menubar-item",
        type: "button",
        role: "menuitem",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        tabindex: i === 0 ? "0" : "-1",
        "data-menu": m.id,
        text: m.label,
        onclick: () => (open === i ? closeMenu() : show(i)),
        onpointerenter: () => open >= 0 && open !== i && show(i),
        onkeydown: (e) => barKey(e, i),
      }),
    );
    bar.replaceChildren(...buttons);
  }

  /** Opens menu i under its button, its first item focused. */
  function show(i) {
    const list = shown();
    i = (i + buttons.length) % buttons.length;
    open = i;
    rove(i);
    openMenu(buttons[i], items(list[i].id), {
      align: "start",
      label: list[i].label,
      onKey: (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return false;
        show(i + (e.key === "ArrowRight" ? 1 : -1));
        return true;
      },
      onClose: () => {
        if (open === i) open = -1;
      },
    });
  }

  /** Only one button in the bar takes Tab; the arrows move it. */
  function rove(i) {
    buttons.forEach((b, j) => b.setAttribute("tabindex", j === i ? "0" : "-1"));
    buttons[i]?.focus();
  }

  function barKey(e, i) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (step) {
      e.preventDefault();
      rove((i + step + buttons.length) % buttons.length);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      rove(e.key === "Home" ? 0 : buttons.length - 1);
    } else if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      show(i);
    } else if (e.key === "Escape" || e.key === "F10") {
      e.preventDefault();
      buttons[i].blur();
    }
  }

  render();
  return {
    render,
    /** Focuses the first menu (F10); on a phone, opens the Menu button's list. */
    focus() {
      closeMenu();
      if (getComputedStyle(bar).display === "none") return all.click();
      rove(0);
    },
    /** Opens a menu by id, for the e2e checks and scripted tours. */
    open(id) {
      const i = shown().findIndex((m) => m.id === id);
      if (i >= 0) show(i);
    },
  };
}
