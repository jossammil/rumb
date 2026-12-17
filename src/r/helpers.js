// Pure helpers for rumb's in-app R console (webR + sf): safe R string and
// identifier formatting, ANSI stripping, command history navigation, and
// layer metadata summaries. Pure (no DOM): unit-tested in tests/r-console.test.js.

/** Escapes a JavaScript string as a double-quoted R string literal. */
export function rString(text) {
  return (
    '"' +
    String(text ?? "")
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t") +
    '"'
  );
}

/** Converts a layer name or id into a safe, readable R variable identifier. */
export function safeRName(label) {
  const cleaned = String(label ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!cleaned) return "layer";
  return /^[0-9]/.test(cleaned) ? "x_" + cleaned : cleaned;
}

/** Removes ANSI SGR/control sequences from webR console output. */
export function stripAnsi(text) {
  return String(text ?? "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/**
 * Pure Up/Down command history with draft preservation and deduplication
 * (ported from DENR's console-history.js).
 */
export class CommandHistory {
  constructor(initial = [], { limit = 200 } = {}) {
    this.limit = limit;
    this.entries = Array.isArray(initial) ? initial.filter((s) => typeof s === "string" && s.trim()).slice(-limit) : [];
    this.cursor = this.entries.length;
    this.draft = "";
  }

  push(command) {
    const text = String(command ?? "").trim();
    if (!text) return;
    if (this.entries[this.entries.length - 1] !== text) {
      this.entries.push(text);
      if (this.entries.length > this.limit) this.entries.shift();
    }
    this.cursor = this.entries.length;
    this.draft = "";
  }

  reset() {
    this.cursor = this.entries.length;
    this.draft = "";
  }

  clear() {
    this.entries = [];
    this.cursor = 0;
    this.draft = "";
  }

  /** Steps backward (-1) or forward (+1) through history; returns null if out of bounds. */
  step(direction, currentInput = "") {
    if (!this.entries.length) return null;
    if (direction < 0) {
      if (this.cursor === this.entries.length) this.draft = currentInput;
      if (this.cursor <= 0) return null;
      this.cursor -= 1;
      return this.entries[this.cursor];
    }
    if (direction > 0) {
      if (this.cursor >= this.entries.length) return null;
      this.cursor += 1;
      return this.cursor === this.entries.length ? this.draft : this.entries[this.cursor];
    }
    return null;
  }
}

/**
 * True when Up (-1) or Down (+1) in a multiline textarea should cycle history
 * rather than move the caret between lines.
 */
export function wantsHistory(direction, value, selectionStart, selectionEnd) {
  if (selectionStart !== selectionEnd) return false;
  const text = String(value ?? "");
  if (direction < 0) return !text.slice(0, selectionStart).includes("\n");
  if (direction > 0) return !text.slice(selectionStart).includes("\n");
  return false;
}

/**
 * Summarizes rumb's loaded vector layers for `rumb_layers()` in R.
 * Each entry has `{ id, name, r_name, features, geometry, fields }`.
 */
export function layerSummaryRows(layers) {
  const rows = [];
  for (const layer of layers || []) {
    const features = layer?.collection?.features;
    if (!Array.isArray(features) || !features.length) continue;
    const geomTypes = new Set();
    const fieldSet = new Set();
    for (const f of features) {
      if (f?.geometry?.type) geomTypes.add(f.geometry.type);
      for (const k of Object.keys(f?.properties || {})) {
        if (!k.startsWith("__rumb_")) fieldSet.add(k);
      }
    }
    rows.push({
      id: String(layer.id || ""),
      name: String(layer.name || layer.id || ""),
      r_name: safeRName(layer.name || layer.id),
      features: features.length,
      geometry: [...geomTypes].join(", ") || "None",
      fields: [...fieldSet],
    });
  }
  return rows;
}
