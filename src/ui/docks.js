// Draws the layout tree (ui/layout-tree.js) as docked panes with draggable
// dividers, tab strips and a ⋯ menu per pane (ported from Pocket R's
// ui/panes.js). Each panel's body is created once, in index.html or by its
// module, and is moved between panes; panels not on screen wait in a hidden
// store, so their state (and the map's canvas) is never lost. On a phone one
// panel fills the screen and a switcher along the foot picks it.
import { h, icon } from "./dom.js";
import { openMenu } from "./menu.js";
import { dragTabs, indexAt } from "./tab-drag.js";
import {
  activate,
  closable,
  closePane,
  closePanel,
  findPane,
  movePanel,
  PANELS,
  paneOf,
  panes,
  placed,
  preset,
  PRESETS,
  setCollapsed,
  setRatio,
  splitPane,
  visiblePanels,
} from "./layout-tree.js";

/**
 * root: where the layout draws; store: a hidden element for panels off
 * screen; switcher: the phone's panel switcher; panels: { id: { body,
 * onShow? } }; layout: the starting tree; onTree(tree) saves it;
 * onShow(visible, added) runs after any change; phone: a MediaQueryList.
 */
export function createDocks({ root, store, switcher, panels, tree, onTree, onShow, phone }) {
  let current = tree,
    maximized = null,
    phonePanel = "map",
    visible = new Set();
  const paneEls = new Map();
  const label = (id) => PANELS[id].label;

  const docks = {
    get tree() {
      return current;
    },
    get phone() {
      return phone.matches;
    },
    /** Replaces the layout and saves it. */
    setTree(next) {
      maximized = null;
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        current = next;
        onTree(current);
      }
      render();
    },
    applyPreset(name) {
      docks.setTree(preset(name));
    },
    /** Shows a panel: its pane's tab, unfolded; a closed panel comes back home. */
    show(panel) {
      if (!panels[panel]) return;
      if (phone.matches) {
        phonePanel = panel;
        current = activate(current, panel);
        onTree(current);
        return render();
      }
      const next = activate(current, panel);
      const host = paneOf(next, panel);
      if (maximized && maximized !== host.id) maximized = null;
      const structural = !paneOf(current, panel) || paneOf(current, panel).collapsed;
      if (next !== current) {
        current = next;
        onTree(current);
      }
      if (structural || !paneEls.has(host.id)) return render();
      fillPane(host);
      report();
    },
    /** Hides a panel: another tab of its pane shows, or the pane folds; on a phone, the map shows. */
    hide(panel) {
      const host = paneOf(current, panel);
      if (!host) return;
      if (phone.matches) {
        if (phonePanel === panel) phonePanel = "map";
        return render();
      }
      if (host.active !== panel) return;
      const other = host.panels.find((p) => p !== panel);
      if (other) docks.setTree(activate(current, other));
      else docks.setTree(closePanel(current, panel));
    },
    isVisible: (panel) => visible.has(panel),
    /** Moves keyboard focus to the next (+1) or previous (-1) visible pane. */
    cyclePane(dir = 1) {
      const list = [...root.querySelectorAll(".pane:not(.collapsed)")];
      if (!list.length) return null;
      const cur = list.findIndex((el) => el.contains(document.activeElement));
      const next = list[(cur < 0 ? (dir > 0 ? 0 : list.length - 1) : cur + dir + list.length) % list.length];
      focusPane(next);
      return next.dataset.panel || null;
    },
    /** Cycles tabs in the focused pane (or Properties sub-tabs when focused there with one tab). */
    cycleTab(dir = 1) {
      if (phone.matches) {
        const order = ["map", ...placed(current).filter((p) => p !== "map")];
        const i = order.indexOf(phonePanel);
        const next = order[(i + dir + order.length) % order.length];
        docks.show(next);
        return next;
      }
      const list = [...root.querySelectorAll(".pane:not(.collapsed)")];
      let el = list.find((p) => p.contains(document.activeElement));
      if (!el) el = list.find((p) => (findPane(current, p.dataset.pane)?.panels.length || 0) > 1) || list[0];
      if (!el) return null;
      const pane = findPane(current, el.dataset.pane);
      if (!pane) return null;
      if (pane.panels.length > 1) {
        const i = pane.panels.indexOf(pane.active);
        const next = pane.panels[(i + dir + pane.panels.length) % pane.panels.length];
        docks.show(next);
        const target = paneEls.get(pane.id);
        target?.querySelector("#tab-" + next)?.focus();
        return next;
      }
      const subtabs = [...el.querySelectorAll('.prop-tabs [role="tab"]:not([hidden])')];
      if (subtabs.length > 1) {
        const i = subtabs.findIndex((b) => b.getAttribute("aria-selected") === "true");
        const next = subtabs[(i + dir + subtabs.length) % subtabs.length];
        next.click();
        next.focus();
        return next.dataset.ptab || null;
      }
      return null;
    },
    render,
  };

  function focusPane(el) {
    if (!el) return;
    if (el.dataset.panel === "map") {
      const canvas = el.querySelector(".maplibregl-canvas");
      if (canvas) return canvas.focus();
    }
    const target =
      el.querySelector(".pane-tab.active") ||
      el.querySelector(".pane-body button:not(:disabled), .pane-body input:not([type=hidden]):not(:disabled), .pane-body select:not(:disabled), .pane-body textarea:not(:disabled)") ||
      el;
    if (target === el && !el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    target.focus();
  }

  function render() {
    for (const p of Object.values(panels)) if (p.body.parentElement !== store) store.append(p.body);
    root.replaceChildren();
    paneEls.clear();
    root.classList.toggle("phone", phone.matches);
    if (phone.matches) {
      if (!placed(current).includes(phonePanel)) phonePanel = "map";
      root.append(phoneElement());
    } else if (maximized && findPane(current, maximized)) {
      root.append(paneElement(findPane(current, maximized)));
    } else {
      maximized = null;
      root.append(nodeElement(current));
    }
    renderSwitcher();
    report();
  }

  function report() {
    const now = new Set(phone.matches ? [phonePanel] : maximized ? [findPane(current, maximized).active] : visiblePanels(current));
    const added = [...now].filter((p) => !visible.has(p));
    visible = now;
    onShow(visible, added);
  }

  function nodeElement(node) {
    if (node.kind === "pane") return paneElement(node);
    const el = h("div", { class: "split " + node.dir, "data-split": node.id });
    const a = h("div", { class: "split-child" }, nodeElement(node.a));
    const b = h("div", { class: "split-child" }, nodeElement(node.b));
    // A folded pane keeps only its tab strip; its sibling takes the rest.
    const folded = (child) => child.kind === "pane" && child.collapsed;
    const divider = h(
      "div",
      {
        class: "divider",
        role: "separator",
        tabindex: "0",
        "aria-orientation": node.dir === "row" ? "vertical" : "horizontal",
        "aria-label": "Resize panes",
        "aria-valuenow": String(Math.round(node.ratio * 100)),
        "aria-valuemin": "15",
        "aria-valuemax": "85",
      },
      h("span", { class: "grip" }),
    );
    if (folded(node.a) || folded(node.b)) {
      (folded(node.a) ? a : b).classList.add("folded");
      divider.hidden = true;
    } else {
      a.style.flexGrow = String(node.ratio);
      b.style.flexGrow = String(1 - node.ratio);
      bindDivider(divider, node, el, a, b);
    }
    el.append(a, divider, b);
    return el;
  }

  function bindDivider(divider, node, el, a, b) {
    let ratio = node.ratio;
    const apply = (r) => {
      ratio = Math.min(0.85, Math.max(0.15, r));
      a.style.flexGrow = String(ratio);
      b.style.flexGrow = String(1 - ratio);
      divider.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    };
    const commit = () => {
      current = setRatio(current, node.id, ratio);
      onTree(current);
      onShow(visible, []);
    };
    divider.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      divider.setPointerCapture(event.pointerId);
      divider.classList.add("dragging");
      const rect = el.getBoundingClientRect();
      const move = (e) => apply(node.dir === "row" ? (e.clientX - rect.left) / rect.width : (e.clientY - rect.top) / rect.height);
      const end = () => {
        divider.classList.remove("dragging");
        divider.removeEventListener("pointermove", move);
        commit();
      };
      divider.addEventListener("pointermove", move);
      divider.addEventListener("pointerup", end, { once: true });
      divider.addEventListener("pointercancel", end, { once: true });
    });
    divider.addEventListener("dblclick", () => {
      apply(0.5);
      commit();
    });
    divider.addEventListener("keydown", (event) => {
      const step = { ArrowLeft: -0.03, ArrowUp: -0.03, ArrowRight: 0.03, ArrowDown: 0.03 }[event.key];
      if (!step) return;
      event.preventDefault();
      apply(ratio + step);
      commit();
    });
  }

  function paneElement(pane) {
    const el = h(
      "section",
      { class: "pane" + (pane.collapsed ? " collapsed" : ""), "data-pane": pane.id },
      h("header", { class: "pane-head" }),
      h("div", { class: "pane-body" }),
    );
    paneEls.set(pane.id, el);
    fillPane(pane);
    return el;
  }

  /** Puts the active panel's body in its pane and draws the tab strip. */
  function fillPane(pane) {
    const el = paneEls.get(pane.id);
    if (!el) return;
    el.dataset.panel = pane.active;
    el.setAttribute("aria-label", label(pane.active));
    const head = el.querySelector(":scope > .pane-head"),
      body = el.querySelector(":scope > .pane-body");
    for (const part of [...body.children]) store.append(part);
    head.replaceChildren();
    // The map alone needs no head: it is the workspace's centre.
    const bare = pane.panels.length === 1 && pane.panels[0] === "map" && !maximized;
    head.hidden = bare;
    if (!bare) {
      const tabs = h("div", { class: "pane-tabs", role: "tablist", "aria-label": "Panels" });
      for (const id of pane.panels) {
        const on = id === pane.active && !pane.collapsed;
        tabs.append(
          h(
            "div",
            { class: "pane-tab-wrap" + (on ? " active" : ""), "data-panel": id },
            h(
              "button",
              {
                class: "pane-tab" + (on ? " active" : ""),
                type: "button",
                role: "tab",
                id: "tab-" + id,
                "aria-selected": String(on),
                title: label(id) + (PANELS[id].key ? " (" + PANELS[id].key + ")" : ""),
                onclick: () => (pane.collapsed || id !== pane.active ? docks.show(id) : null),
              },
              icon(PANELS[id].icon, 15),
              h("span", { text: label(id) }),
            ),
            closable(id) && pane.panels.length > 1
              ? h(
                  "button",
                  { class: "pane-tab-close", type: "button", "aria-label": "Close " + label(id), title: "Close " + label(id), onclick: () => docks.setTree(closePanel(current, id)) },
                  icon("close", 12),
                )
              : null,
          ),
        );
      }
      head.append(tabs);
      watchTabs(tabs);
      requestAnimationFrame(() => tabs.querySelector(".pane-tab-wrap.active")?.scrollIntoView({ block: "nearest", inline: "nearest" }));
      if (!pane.panels.includes("map"))
        head.append(
          h(
            "button",
            {
              class: "iconbtn pane-fold",
              type: "button",
              "aria-label": pane.collapsed ? "Unfold pane" : "Fold pane",
              title: pane.collapsed ? "Unfold" : "Fold to its tabs",
              "aria-expanded": String(!pane.collapsed),
              onclick: () => docks.setTree(setCollapsed(current, pane.id, !pane.collapsed)),
            },
            icon(pane.collapsed ? "up" : "fold", 15),
          ),
        );
      const more = h("button", { class: "iconbtn pane-menu", type: "button", "aria-label": "Pane options", title: "Pane options", "aria-haspopup": "menu" }, icon("more", 15));
      more.onclick = () => openMenu(more, menuItems(pane), { label: "Pane options" });
      head.append(more);
    }
    if (!pane.collapsed) {
      body.append(panels[pane.active].body);
      panels[pane.active].onShow?.();
    }
  }

  /** Tabs move along their strip or onto another pane's head, as in Pocket R. */
  function watchTabs(tabs) {
    dragTabs({
      row: tabs,
      tabSelector: ".pane-tab-wrap",
      skipSelector: ".pane-tab-close",
      idOf: (tab) => tab.dataset.panel,
      findDrop: (x, y, target) => {
        for (const [paneId, paneEl] of paneEls) {
          const head = paneEl.querySelector(":scope > .pane-head");
          if (!head?.contains(target)) continue;
          const strip = head.querySelector(".pane-tabs");
          return strip ? { paneId, row: strip, index: indexAt(strip, x, ".pane-tab-wrap") } : { paneId, body: head, index: Infinity };
        }
        return null;
      },
      onDrop: (id, drop) => {
        docks.setTree(movePanel(current, id, drop.paneId, drop.index));
        docks.show(id);
      },
    });
    tabs.addEventListener(
      "wheel",
      (event) => {
        if (tabs.scrollWidth <= tabs.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        tabs.scrollLeft += event.deltaY;
        event.preventDefault();
      },
      { passive: false },
    );
  }

  function menuItems(pane) {
    const here = new Set(pane.panels);
    const others = Object.keys(PANELS).filter((id) => !here.has(id) && id !== "map");
    const items = [];
    if (others.length) items.push({ heading: "Show here" });
    for (const id of others)
      items.push({
        label: label(id),
        icon: PANELS[id].icon,
        hint: paneOf(current, id) ? "" : "closed",
        action: () => {
          docks.setTree(movePanel(activate(current, id), id, pane.id));
          docks.show(id);
        },
      });
    items.push({ separator: true });
    const choice = pane.panels.length > 1 ? pane.active : others.find((id) => !paneOf(current, id)) || others[0];
    if (choice) {
      items.push({ label: "Split right: " + label(choice), icon: "split-right", action: () => docks.setTree(splitPane(current, pane.id, "row", choice)) });
      items.push({ label: "Split down: " + label(choice), icon: "split-down", action: () => docks.setTree(splitPane(current, pane.id, "col", choice)) });
    }
    if (!pane.panels.includes("map") && panes(current).length > 1) items.push({ label: "Close pane", icon: "close", action: () => docks.setTree(closePane(current, pane.id)) });
    if (closable(pane.active)) items.push({ label: "Close " + label(pane.active), icon: "close", action: () => docks.setTree(closePanel(current, pane.active)) });
    items.push({ separator: true });
    items.push({
      label: maximized === pane.id ? "Restore panes" : "Maximize pane",
      icon: maximized === pane.id ? "collapse" : "expand",
      action: () => {
        maximized = maximized === pane.id ? null : pane.id;
        render();
      },
    });
    items.push({ heading: "Layouts" });
    for (const [key, p] of Object.entries(PRESETS)) items.push({ label: p.label, icon: "layout", action: () => docks.applyPreset(key) });
    return items;
  }

  /** A phone shows one panel at a time, chosen in the switcher. */
  function phoneElement() {
    const el = h(
      "section",
      { class: "pane phone-pane", "data-pane": "phone", "data-panel": phonePanel, "aria-label": label(phonePanel) },
      phonePanel === "map"
        ? null
        : h(
            "header",
            { class: "pane-head" },
            h("div", { class: "pane-title" }, icon(PANELS[phonePanel].icon, 15), h("span", { text: label(phonePanel) })),
            h("button", { class: "iconbtn pane-back", type: "button", "aria-label": "Back to the map", title: "Back to the map", onclick: () => docks.show("map") }, icon("close", 15)),
          ),
      h("div", { class: "pane-body" }, panels[phonePanel].body),
    );
    panels[phonePanel].onShow?.();
    return el;
  }

  function renderSwitcher() {
    if (!switcher) return;
    switcher.hidden = !phone.matches;
    switcher.replaceChildren();
    if (!phone.matches) return;
    for (const id of ["map", ...placed(current).filter((p) => p !== "map")]) {
      const on = id === phonePanel;
      switcher.append(
        h(
          "button",
          {
            class: "switch" + (on ? " active" : ""),
            type: "button",
            "data-switch": id,
            title: label(id),
            "aria-label": label(id),
            "aria-current": on ? "page" : null,
            onclick: () => docks.show(id),
          },
          icon(PANELS[id].icon, 18),
          h("span", { text: label(id) }),
        ),
      );
    }
  }

  phone.addEventListener?.("change", () => {
    maximized = null;
    render();
  });
  return docks;
}
