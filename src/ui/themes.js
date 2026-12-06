// Appearance: applies the saved settings to <html> (data-theme, data-size,
// data-decor, data-scanlines) and runs the Appearance dialog. The CSS in
// styles/tokens.css and styles/themes.css does the rest.
import { BOOT_CHOICES, MAP_OVERLAYS, normalizeSettings, nextTheme, resolveTheme, SIZES, THEMES } from "../core/settings.js";
import { load, save } from "../core/storage.js";
import { $, h } from "./dom.js";
import { reducedMotion } from "./motion.js";

let settings = normalizeSettings(load("settings"));
// Workstation follows the system's light or dark, live.
const darkScheme = matchMedia("(prefers-color-scheme: dark)");
darkScheme.addEventListener("change", () => settings.theme === "workstation" && applySettings());
const listeners = new Set();

export const getSettings = () => settings;

/** Listen for appearance changes (the map repaints its backdrop). */
export const onSettings = (fn) => listeners.add(fn);

export function applySettings(next = settings) {
  settings = normalizeSettings(next);
  const root = document.documentElement;
  root.dataset.theme = resolveTheme(settings.theme, darkScheme.matches);
  root.dataset.size = settings.size;
  if (settings.decor) delete root.dataset.decor;
  else root.dataset.decor = "off";
  if (settings.scanlines) root.dataset.scanlines = "on";
  else delete root.dataset.scanlines;
  for (const [key] of MAP_OVERLAYS) {
    const attr = "hide" + key[0].toUpperCase() + key.slice(1);
    if (settings.overlays[key]) delete root.dataset[attr];
    else root.dataset[attr] = "1";
  }
  const theme = THEMES.find((t) => t.id === root.dataset.theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.themeColor);
  save("settings", settings);
  for (const fn of listeners) fn(settings);
  return settings;
}

export const update = (patch) => applySettings({ ...settings, ...patch });
export const cycleTheme = () => update({ theme: nextTheme(settings.theme) });

export function openAppearance() {
  const body = h("div", { class: "dialog-body" });
  function render() {
    const choice = (pressed, onclick, ...children) =>
      h("button", { "aria-pressed": String(pressed), onclick }, ...children);
    body.replaceChildren(
      h("h2", { text: "Appearance" }),
      h("p", { text: "Themes are for the conditions you work in: Night keeps night vision, Daylight reads in sun." }),
      h("h3", { text: "Theme" }),
      h(
        "div",
        { class: "choices" },
        THEMES.map((t) =>
          choice(
            settings.theme === t.id,
            () => (update({ theme: t.id }), render()),
            h("span", { class: "swatch" }, t.swatch.map((c) => h("span", { style: { background: c } }))),
            h("span", { text: t.name }),
            h("small", { text: t.note }),
          ),
        ),
      ),
      h("h3", { text: "Text size" }),
      h(
        "div",
        { class: "segmented" },
        SIZES.map(([id, label]) =>
          h("button", {
            class: settings.size === id ? "active" : "",
            text: label,
            onclick: () => (update({ size: id }), render()),
          }),
        ),
      ),
      h("h3", { text: "Details" }),
      h(
        "label",
        { class: "checkbox" },
        h("input", {
          type: "checkbox",
          checked: settings.decor,
          onchange: (e) => update({ decor: e.target.checked }),
        }),
        "Theme decoration (brackets, bands, stripes)",
      ),
      h(
        "label",
        { class: "checkbox" },
        h("input", {
          type: "checkbox",
          checked: settings.scanlines,
          onchange: (e) => update({ scanlines: e.target.checked }),
        }),
        "Scanlines",
      ),
      h(
        "label",
        { class: "checkbox" },
        h("input", {
          type: "checkbox",
          checked: settings.coords === "dms",
          onchange: (e) => update({ coords: e.target.checked ? "dms" : "dd" }),
        }),
        "Coordinates in degrees, minutes and seconds",
      ),
      h("h3", { text: "Map overlays" }),
      ...MAP_OVERLAYS.map(([key, label]) =>
        h(
          "label",
          { class: "checkbox" },
          h("input", {
            type: "checkbox",
            checked: settings.overlays[key],
            onchange: (e) => update({ overlays: { ...settings.overlays, [key]: e.target.checked } }),
          }),
          label,
        ),
      ),
      h("h3", { text: "Motion" }),
      reducedMotion()
        ? h("p", { text: "Your system asks for reduced motion, so the boot screen and animated readouts stay off." })
        : null,
      h("p", { text: "Boot screen" }),
      h(
        "div",
        { class: "segmented", "aria-label": "Boot screen" },
        BOOT_CHOICES.map(([id, label]) =>
          h("button", {
            class: settings.boot === id ? "active" : "",
            text: label,
            onclick: () => (update({ boot: id }), render()),
          }),
        ),
      ),
      h(
        "label",
        { class: "checkbox" },
        h("input", {
          type: "checkbox",
          checked: settings.readouts,
          onchange: (e) => update({ readouts: e.target.checked }),
        }),
        "Animated readouts (numbers scramble into place)",
      ),
    );
  }
  render();
  $("dialog-content").replaceChildren(body);
  $("dialog").showModal();
}
