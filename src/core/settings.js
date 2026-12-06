// Appearance preferences and the themes they choose from. normalizeSettings
// turns whatever was stored (or nothing) into a complete, valid set.

/** Themes, in the order T cycles through them. `swatch` previews them in Appearance. */
export const THEMES = [
  {
    id: "workstation",
    name: "Workstation",
    note: "Light or dark, following your system",
    swatch: ["#ffffff", "#1a66c9", "#24272b", "#e8590c"],
    themeColor: "#f3f4f6",
  },
  {
    id: "workstation-light",
    name: "Workstation · Light",
    note: "Plain and quiet, for long work",
    swatch: ["#ffffff", "#f3f4f6", "#1a66c9", "#e8590c"],
    themeColor: "#f3f4f6",
  },
  {
    id: "workstation-dark",
    name: "Workstation · Dark",
    note: "The same, dimmed",
    swatch: ["#1e2124", "#24272b", "#4c9aff", "#ff922b"],
    themeColor: "#1e2124",
  },
  {
    id: "terminal",
    name: "Field Terminal",
    note: "Amber and phosphor on black",
    swatch: ["#050505", "#ffb000", "#33ff99", "#ece6d6"],
    themeColor: "#050505",
  },
  {
    id: "terminal-night",
    name: "Terminal · Night",
    note: "Dim red, keeps night vision",
    swatch: ["#030000", "#c8342a", "#9a3027", "#c4443a"],
    themeColor: "#030000",
  },
  {
    id: "terminal-day",
    name: "Terminal · Daylight",
    note: "High contrast for sunlight",
    swatch: ["#f7f3e8", "#000000", "#a34f00", "#00703c"],
    themeColor: "#f7f3e8",
  },
  {
    id: "hud",
    name: "Tactical HUD",
    note: "Cyan and magenta, bracketed",
    swatch: ["#070c16", "#22e5ff", "#ff2bd6", "#d7f3ff"],
    themeColor: "#070c16",
  },
  {
    id: "fieldkit",
    name: "Rugged Field Kit",
    note: "Olive, charcoal, safety orange",
    swatch: ["#171a14", "#4b5320", "#ff6a13", "#e8e3d0"],
    themeColor: "#171a14",
  },
  {
    id: "starship",
    name: "Starship",
    note: "Plank's console theme",
    swatch: ["#000000", "#ff9900", "#cc99cc", "#9999ff"],
    themeColor: "#000000",
  },
];

export const SIZES = [
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
];

/** When the boot screen shows: once per app version, every load, or never. */
export const BOOT_CHOICES = [
  ["first", "After updates"],
  ["always", "Every load"],
  ["off", "Never"],
];

/** Floating boxes drawn over the main map canvas that the reader can hide. */
export const MAP_OVERLAYS = [
  ["title", "Map title"],
  ["legend", "Legend"],
  ["controls", "Zoom and scale"],
  ["attribution", "Attribution"],
];

export function normalizeOverlays(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  return {
    title: o.title !== false,
    legend: o.legend !== false,
    controls: o.controls !== false,
    attribution: o.attribution !== false,
  };
}

/** True when every map overlay box is hidden. */
export const overlaysHidden = (overlays) => {
  const o = normalizeOverlays(overlays);
  return MAP_OVERLAYS.every(([k]) => !o[k]);
};

/**
 * Toggles all map overlays off when any are visible, or restores `previous`
 * (defaulting to all visible) when all are hidden.
 */
export function toggledOverlays(current, previous = null) {
  const cur = normalizeOverlays(current);
  if (!overlaysHidden(cur)) return { title: false, legend: false, controls: false, attribution: false };
  const prev = normalizeOverlays(previous);
  return overlaysHidden(prev) ? { title: true, legend: true, controls: true, attribution: true } : prev;
}

export function normalizeSettings(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  return {
    // New visitors start in Workstation; a theme someone chose stays theirs.
    theme: THEMES.some((t) => t.id === s.theme) ? s.theme : "workstation",
    size: SIZES.some(([id]) => id === s.size) ? s.size : "medium",
    decor: s.decor !== false,
    scanlines: s.scanlines === true,
    coords: s.coords === "dms" ? "dms" : "dd",
    boot: BOOT_CHOICES.some(([id]) => id === s.boot) ? s.boot : "first",
    readouts: s.readouts !== false,
    // Permutation tests on the GPU where WebGPU is available and the job is
    // large; "always" (set from the console, for tests) uses any adapter.
    gpu: s.gpu === "off" || s.gpu === "always" ? s.gpu : "auto",
    overlays: normalizeOverlays(s.overlays),
  };
}

/** The theme the page draws: Workstation follows the system's light or dark. */
export const resolveTheme = (id, dark) => (id === "workstation" ? (dark ? "workstation-dark" : "workstation-light") : id);

/** The theme after `id`, wrapping around. */
export const nextTheme = (id) =>
  THEMES[(THEMES.findIndex((t) => t.id === id) + 1) % THEMES.length].id;

/** 32.3001, -90.1834 → "32.30010 N  90.18340 W" or "32°18′00″N 90°11′00″W". */
export function formatPosition(lat, lng, style = "dd") {
  const hemi = (v, pos, neg) => (v >= 0 ? pos : neg);
  if (style === "dms") {
    const dms = (v) => {
      const a = Math.abs(v),
        d = Math.floor(a),
        mFloat = (a - d) * 60,
        m = Math.floor(mFloat),
        sec = Math.round((mFloat - m) * 60);
      // 59.6″ rounds to 60″: carry it into the minutes (and degrees).
      const [dd, mm, ss] =
        sec === 60 ? (m === 59 ? [d + 1, 0, 0] : [d, m + 1, 0]) : [d, m, sec];
      return `${dd}°${String(mm).padStart(2, "0")}′${String(ss).padStart(2, "0")}″`;
    };
    return dms(lat) + hemi(lat, "N", "S") + " " + dms(lng) + hemi(lng, "E", "W");
  }
  return (
    Math.abs(lat).toFixed(5) + " " + hemi(lat, "N", "S") + "  " + Math.abs(lng).toFixed(5) + " " + hemi(lng, "E", "W")
  );
}
