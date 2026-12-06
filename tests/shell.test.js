import test from "node:test";
import assert from "node:assert/strict";
import { COMMANDS, MENUS, bindCommands } from "../src/core/commands.js";
import { CTRL_ALT_OF, CTRL_ONLY_OF, CTRL_SHIFT_OF, eventKey, KEY_OF, SHORTCUTS, isTyping, keyHint, shortcutFor } from "../src/core/keys.js";
import { formatPosition, nextTheme, normalizeOverlays, normalizeSettings, overlaysHidden, resolveTheme, THEMES, toggledOverlays } from "../src/core/settings.js";
import { bootWanted, moveDuration, readoutsAnimate } from "../src/ui/motion.js";
import { fullscreenActive, fullscreenSupported, isAppleTouch, isInstalledApp } from "../src/ui/fullscreen.js";
import { fuzzyScore, rankItems } from "../src/ui/palette.js";

const ids = new Set(COMMANDS.map((c) => c.id));

test("every shortcut runs a known command, and no key does two things", () => {
  assert.equal(ids.size, COMMANDS.length, "duplicate command ids");
  for (const [id] of SHORTCUTS) if (id !== "escape") assert.ok(ids.has(id), id);
  for (const id of Object.values(KEY_OF)) assert.ok(ids.has(id), id);
  for (const id of Object.values(CTRL_ALT_OF)) assert.ok(ids.has(id), id);
  for (const id of Object.values(CTRL_ONLY_OF)) assert.ok(ids.has(id), id);
  for (const id of Object.values(CTRL_SHIFT_OF)) assert.ok(ids.has(id), id);
  const keys = Object.keys(KEY_OF);
  assert.equal(new Set(keys.map((k) => k.toLowerCase())).size, keys.length, "keys differ only by case");
  // The help sheet lists every single key that does something.
  const listed = SHORTCUTS.flatMap(([, keys]) => keys.split("  or  "));
  for (const [key, id] of Object.entries(KEY_OF))
    assert.ok(listed.includes(key.toUpperCase()) || listed.includes(key) || id === "zoom-in" || id === "zoom-out", key);
  assert.equal(keyHint("export"), "Ctrl+Alt+E");
  assert.equal(keyHint("toggle-overlays"), "Ctrl+Alt+O");
  assert.equal(keyHint("next-pane"), "Ctrl+`");
});

test("the menu bar names known commands, and reaches nearly all of them", () => {
  const menuIds = new Set(MENUS.map((m) => m.id));
  assert.equal(menuIds.size, MENUS.length, "duplicate menu ids");
  const inMenus = new Set();
  for (const m of MENUS) {
    const own = m.items.filter((i) => i !== "-");
    assert.equal(new Set(own).size, own.length, "an item twice in " + m.id);
    for (const item of own) {
      if (item.startsWith("@")) assert.ok(["@panels", "@layouts", "@bookmarks"].includes(item), item);
      else assert.ok(ids.has(item), m.id + ": " + item);
      inMenus.add(item);
    }
  }
  // Commands reached another way: the menu bar itself, view switches the panels cover, focus steps.
  const elsewhere = new Set(["menubar", "view-map", "view-data", "view-sql", "layout-workstation", "layout-compare", "layout-data", "layout-minimal", "layout-print", "bookmark-add", "bookmarks"]);
  for (const c of COMMANDS) if (!elsewhere.has(c.id)) assert.ok(inMenus.has(c.id), "no menu has " + c.id);
});

test("key presses map to commands except while typing", () => {
  const press = (key, extra = {}) => shortcutFor({ key, target: { tagName: "DIV" }, ...extra });
  assert.equal(press("e"), "export");
  assert.equal(press("E"), "export");
  assert.equal(press("2"), "layout-compare");
  assert.equal(press("F10"), "menubar");
  assert.equal(press("?"), "help");
  assert.equal(press("k", { metaKey: true }), "palette");
  assert.equal(press("s", { ctrlKey: true }), "save");
  assert.equal(press("f", { ctrlKey: true, altKey: true }), "fullscreen");
  assert.equal(press("f", { metaKey: true, altKey: true }), "fullscreen");
  assert.equal(press("f", { ctrlKey: true, altKey: true, shiftKey: true }), null);
  assert.equal(shortcutFor({ key: "ƒ", code: "KeyF", ctrlKey: true, altKey: true, target: { tagName: "TEXTAREA" } }), "fullscreen");
  assert.equal(shortcutFor({ key: "ø", code: "KeyO", ctrlKey: true, altKey: true, target: { tagName: "INPUT", type: "text" } }), "toggle-overlays");
  assert.equal(shortcutFor({ key: "l", code: "KeyL", ctrlKey: true, altKey: true, target: { tagName: "TEXTAREA" } }), "layers");
  assert.equal(shortcutFor({ key: "`", code: "Backquote", ctrlKey: true, target: { tagName: "TEXTAREA" } }), "next-pane");
  assert.equal(shortcutFor({ key: "~", code: "Backquote", ctrlKey: true, shiftKey: true, target: { tagName: "TEXTAREA" } }), "prev-pane");
  assert.equal(shortcutFor({ key: "ArrowRight", ctrlKey: true, altKey: true, target: { tagName: "TEXTAREA" } }), "next-tab");
  assert.equal(shortcutFor({ key: "ArrowLeft", ctrlKey: true, altKey: true, target: { tagName: "TEXTAREA" } }), "prev-tab");
  assert.equal(shortcutFor({ key: "3", code: "Digit3", ctrlKey: true, target: { tagName: "TEXTAREA" } }), "layout-data");
  assert.equal(shortcutFor({ key: "3", code: "Digit3", metaKey: true, target: { tagName: "DIV" } }), null);
  assert.equal(shortcutFor({ key: "P", code: "KeyP", ctrlKey: true, shiftKey: true, target: { tagName: "TEXTAREA" } }), "palette");
  assert.equal(shortcutFor({ key: "K", code: "KeyK", altKey: true, shiftKey: true, target: { tagName: "TEXTAREA" } }), "help");
  assert.equal(eventKey({ key: "ƒ", code: "KeyF" }), "f");
  assert.equal(press("c", { metaKey: true }), null);
  assert.equal(press("e", { altKey: true }), null);
  assert.equal(press("e", { repeat: true }), null);
  assert.equal(shortcutFor({ key: "e", target: { tagName: "TEXTAREA" } }), null);
  assert.equal(shortcutFor({ key: "k", metaKey: true, target: { tagName: "TEXTAREA" } }), "palette");
  assert.equal(isTyping({ tagName: "INPUT", type: "checkbox" }), false);
  assert.equal(isTyping({ tagName: "INPUT", type: "search" }), true);
});

test("commands dispatch to bound handlers", () => {
  const seen = [];
  const run = bindCommands({ export: () => seen.push("export") });
  run("export");
  run("nope");
  assert.deepEqual(seen, ["export"]);
});

test("settings are normalized and themes cycle", () => {
  assert.deepEqual(normalizeSettings(null), {
    theme: "workstation",
    size: "medium",
    decor: true,
    scanlines: false,
    coords: "dd",
    boot: "first",
    readouts: true,
    gpu: "auto",
    overlays: { title: true, legend: true, controls: true, attribution: true },
  });
  assert.deepEqual(
    normalizeSettings({ theme: "hud", size: "huge", decor: false, scanlines: 1, coords: "dms", boot: "always", readouts: false, gpu: "off", overlays: { title: false, legend: false } }),
    {
      theme: "hud",
      size: "medium",
      decor: false,
      scanlines: false,
      coords: "dms",
      boot: "always",
      readouts: false,
      gpu: "off",
      overlays: { title: false, legend: false, controls: true, attribution: true },
    },
  );
  assert.equal(overlaysHidden(normalizeOverlays({})), false);
  assert.equal(overlaysHidden({ title: false, legend: false, controls: false, attribution: false }), true);
  assert.deepEqual(toggledOverlays({ title: true, legend: false, controls: true, attribution: true }), {
    title: false,
    legend: false,
    controls: false,
    attribution: false,
  });
  assert.deepEqual(toggledOverlays({ title: false, legend: false, controls: false, attribution: false }, { title: true, legend: false, controls: true, attribution: true }), {
    title: true,
    legend: false,
    controls: true,
    attribution: true,
  });
  assert.equal(normalizeSettings({ boot: "sometimes" }).boot, "first");
  assert.equal(normalizeSettings({ gpu: "yes" }).gpu, "auto");
  assert.equal(nextTheme("workstation"), THEMES[1].id);
  assert.equal(nextTheme(THEMES.at(-1).id), "workstation");
  assert.equal(normalizeSettings({ theme: "terminal" }).theme, "terminal");
  assert.equal(resolveTheme("workstation", true), "workstation-dark");
  assert.equal(resolveTheme("workstation", false), "workstation-light");
  assert.equal(resolveTheme("hud", true), "hud");
  assert.equal(new Set(THEMES.map((t) => t.id)).size, THEMES.length);
});

test("motion: the boot screen once per version, nothing when motion is reduced", () => {
  const first = normalizeSettings({});
  const base = { settings: first, version: "1.0.0-abc", reduced: false };
  assert.equal(bootWanted({ ...base, seen: null }), true);
  assert.equal(bootWanted({ ...base, seen: "1.0.0-abc" }), false);
  assert.equal(bootWanted({ ...base, seen: "1.0.0-old" }), true);
  assert.equal(bootWanted({ ...base, seen: "1.0.0-abc", settings: { ...first, boot: "always" } }), true);
  assert.equal(bootWanted({ ...base, seen: null, settings: { ...first, boot: "off" } }), false);
  assert.equal(bootWanted({ ...base, seen: null, reduced: true }), false);
  assert.equal(bootWanted({ ...base, seen: "1.0.0-abc", reduced: true, forced: true }), true);
  assert.equal(readoutsAnimate(first, false), true);
  assert.equal(readoutsAnimate(first, true), false);
  assert.equal(readoutsAnimate({ ...first, readouts: false }, false), false);
  assert.equal(moveDuration(400, false), 400);
  assert.equal(moveDuration(400, true), 0);
});

test("positions in decimal degrees and degrees-minutes-seconds", () => {
  assert.equal(formatPosition(32.3, -90.18), "32.30000 N  90.18000 W");
  assert.equal(formatPosition(32.3, -90.18, "dms"), "32°18′00″N 90°10′48″W");
  assert.equal(formatPosition(-0.5, 0.25, "dms"), "0°30′00″S 0°15′00″E");
  // 59.99″ rounds up into the next minute rather than showing 60″.
  assert.equal(formatPosition(10.99999, 0, "dms").slice(0, 10), "11°00′00″N");
});

test("palette ranking prefers substrings at word starts", () => {
  assert.equal(fuzzyScore("", "anything"), 0);
  assert.equal(fuzzyScore("xyz", "Export the map"), -1);
  assert.ok(fuzzyScore("exp", "Export the map") > fuzzyScore("exp", "Take an expert view"));
  assert.ok(fuzzyScore("etm", "Export the map") > 0);
  const items = [
    { label: "Zoom in", group: "Map" },
    { label: "Find clusters", group: "Analysis" },
    { label: "Find a feature", group: "Map" },
  ];
  assert.deepEqual(rankItems(items, "").map((x) => x.label), items.map((x) => x.label));
  assert.equal(rankItems(items, "clus")[0].label, "Find clusters");
  assert.equal(rankItems(items, "analysis")[0].label, "Find clusters");
});

test("fullscreen detection skips Apple touch Safari and tracks fullscreenElement", () => {
  const macDesktop = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 };
  const ipad = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 };
  const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", maxTouchPoints: 5 };
  assert.equal(isAppleTouch(macDesktop), false);
  assert.equal(isAppleTouch(ipad), true);
  assert.equal(isAppleTouch(iphone), true);
  assert.equal(fullscreenSupported({ fullscreenEnabled: true }, macDesktop), true);
  assert.equal(fullscreenSupported({ fullscreenEnabled: true }, ipad), false);
  assert.equal(fullscreenSupported({ fullscreenEnabled: false }, macDesktop), false);
  assert.equal(fullscreenActive({ fullscreenElement: {} }), true);
  assert.equal(fullscreenActive({ fullscreenElement: null }), false);
  assert.equal(isInstalledApp({ matchMedia: () => ({ matches: true }) }, macDesktop), true);
  assert.equal(isInstalledApp({ matchMedia: () => ({ matches: false }) }, { standalone: true }), true);
  assert.equal(isInstalledApp({ matchMedia: () => ({ matches: false }) }, macDesktop), false);
});
