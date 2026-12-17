import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CommandHistory, layerSummaryRows, rString, safeRName, stripAnsi, wantsHistory } from "../src/r/helpers.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("rString escapes quotes, backslashes, and control characters", () => {
  assert.equal(rString("counties"), '"counties"');
  assert.equal(rString('a"b\\c\nd\te'), '"a\\"b\\\\c\\nd\\te"');
  assert.equal(rString(null), '""');
});

test("safeRName produces valid R identifiers from layer labels", () => {
  assert.equal(safeRName("MS Counties (2025)"), "ms_counties_2025");
  assert.equal(safeRName("2025 Tracts"), "x_2025_tracts");
  assert.equal(safeRName("   "), "layer");
});

test("stripAnsi removes ANSI color escapes", () => {
  assert.equal(stripAnsi("\x1b[32mOK\x1b[0m plain"), "OK plain");
});

test("CommandHistory navigates Up/Down and preserves drafts", () => {
  const h = new CommandHistory(["a <- 1", "b <- 2"]);
  assert.equal(h.step(-1, "draft"), "b <- 2");
  assert.equal(h.step(-1, "b <- 2"), "a <- 1");
  assert.equal(h.step(-1, "a <- 1"), null);
  assert.equal(h.step(1, "a <- 1"), "b <- 2");
  assert.equal(h.step(1, "b <- 2"), "draft");
  assert.equal(h.step(1, "draft"), null);

  h.push("b <- 2"); // consecutive duplicate ignored
  assert.deepEqual(h.entries, ["a <- 1", "b <- 2"]);
  h.push("c <- 3");
  assert.deepEqual(h.entries, ["a <- 1", "b <- 2", "c <- 3"]);
});

test("wantsHistory distinguishes single-line vs multiline caret positions", () => {
  assert.equal(wantsHistory(-1, "a <- 1", 3, 3), true);
  assert.equal(wantsHistory(1, "a <- 1", 3, 3), true);
  assert.equal(wantsHistory(-1, "line1\nline2", 8, 8), false);
  assert.equal(wantsHistory(1, "line1\nline2", 8, 8), true);
  assert.equal(wantsHistory(-1, "line1\nline2", 2, 2), true);
  assert.equal(wantsHistory(1, "line1\nline2", 2, 2), false);
});

test("layerSummaryRows filters internal __rumb_* fields and summarizes geometry", () => {
  const rows = layerSummaryRows([
    {
      id: "counties",
      name: "MS Counties",
      collection: {
        type: "FeatureCollection",
        features: [
          { type: "Feature", geometry: { type: "Polygon", coordinates: [] }, properties: { geoid: "28001", __rumb_color: "#fff" } },
          { type: "Feature", geometry: { type: "MultiPolygon", coordinates: [] }, properties: { geoid: "28003", pop: 100 } },
        ],
      },
    },
    { id: "empty", name: "Empty", collection: { type: "FeatureCollection", features: [] } },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "counties");
  assert.equal(rows[0].r_name, "ms_counties");
  assert.equal(rows[0].features, 2);
  assert.equal(rows[0].geometry, "Polygon, MultiPolygon");
  assert.deepEqual(rows[0].fields, ["geoid", "pop"]);
});

test("prelude.R defines all four rumb R helpers", () => {
  const prelude = readFileSync(path.join(root, "src/r/prelude.R"), "utf8");
  for (const fn of ["rumb_layers <- function", "rumb_layer <- function", "rumb_add_layer <- function", "rumb_add_plot <- function"]) {
    assert.ok(prelude.includes(fn), `prelude.R missing ${fn}`);
  }
});
