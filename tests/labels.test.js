// Labels: templates, the MapLibre spec for each geometry, and saved settings.
import test from "node:test";
import assert from "node:assert/strict";
import { createExpression } from "@maplibre/maplibre-gl-style-spec";
import {
  fillTemplate,
  labelSpec,
  labelText,
  matchesLabelWhere,
  normalizeLabelStyle,
  previewLabel,
  templateError,
  templateFields,
  templateParts,
} from "../src/map/labels.js";
import { layerSpecs } from "../src/map/layer-specs.js";

const COLORS = { label: "#111111", halo: "#ffffff", outline: "#000", pointStroke: "#fff", selected: "#f00", neighbor: "#0f0" };
/** Evaluates a text-field expression for a feature, as MapLibre would. */
function evaluate(expr, properties) {
  const parsed = createExpression(expr, { type: "string", "property-type": "data-driven", expression: { parameters: ["zoom", "feature"] } });
  assert.equal(parsed.result, "success", JSON.stringify(parsed.value));
  return parsed.value.evaluate({ zoom: 10 }, { type: 1, properties, geometry: [] });
}

test("templates join fields and text", () => {
  assert.deepEqual(templateParts("{name} ({city})"), [{ field: "name" }, " (", { field: "city" }, ")"]);
  assert.deepEqual(templateParts("{{literal}} {x}"), ["{literal} ", { field: "x" }]);
  assert.deepEqual(templateFields("{ a } and {b}"), ["a", "b"]);
  const props = { name: "Central", city: "Jackson", n: 4 };
  assert.equal(fillTemplate("{name} ({city})", props), "Central (Jackson)");
  // The MapLibre expression says the same, and a missing field reads as empty.
  assert.equal(evaluate(labelText("name", "{name} ({city})"), props), "Central (Jackson)");
  assert.equal(evaluate(labelText("name", "{name}: {gone}"), props), "Central: ");
  assert.equal(evaluate(labelText("n"), props), "4");
  assert.equal(evaluate(labelText("name", "Station"), props), "Station");
});

test("label placement, priority and zoom follow the settings", () => {
  const point = labelSpec("name", {}, "point", COLORS);
  assert.equal(point.minzoom, 8);
  assert.equal(point.layout["text-anchor"], "top");
  assert.equal(point.paint["text-color"], "#111111");
  const line = labelSpec("name", {}, "line", COLORS);
  assert.equal(line.layout["symbol-placement"], "line");
  assert.equal(line.layout["text-anchor"], undefined);
  const set = labelSpec("name", { size: 14, color: "#ff0000", placement: "point", overlap: true, priority: "pop", minZoom: 3, maxZoom: 2 }, "polygon", COLORS);
  assert.deepEqual([set.minzoom, set.maxzoom, set.layout["text-size"], set.paint["text-color"]], [3, 3, 14, "#ff0000"]);
  assert.equal(set.layout["text-allow-overlap"], true);
  assert.deepEqual(set.layout["symbol-sort-key"], ["-", 0, ["to-number", ["get", "pop"], 0]]);
  // In a layer's specs: the label layer sits in the label band, inside the layer's zoom range.
  const specs = layerSpecs("x", "point", COLORS, { label: "name", labelStyle: { minZoom: 6 }, minZoom: 9, maxZoom: 14 });
  const label = specs.find((s) => s.id === "lyr-x-label");
  assert.equal(label.band, "label");
  assert.deepEqual([label.spec.minzoom, label.spec.maxzoom], [9, 14]);
  assert.deepEqual([specs[0].spec.minzoom, specs[0].spec.maxzoom], [9, 14]);
  // A template alone labels too.
  assert.ok(layerSpecs("x", "point", COLORS, { labelStyle: { text: "{name}" } }).some((s) => s.id === "lyr-x-label"));
});

test("saved label settings are made safe", () => {
  assert.equal(normalizeLabelStyle(null), undefined);
  assert.equal(normalizeLabelStyle({ placement: "auto", text: "  " }), undefined);
  assert.deepEqual(normalizeLabelStyle({ size: 99, color: "red", halo: "#AABBCC", placement: "line", overlap: "yes", priority: "pop", text: " {a} ", decimals: 2 }), {
    text: "{a}",
    decimals: 2,
    halo: "#AABBCC",
    placement: "line",
    priority: "pop",
  });
});

test("labels round decimals, evaluate inline conditional formulas, and filter features via where rules", () => {
  const hi = { name: "Hinds", rate: 18.678, count: 12 };
  const lo = { name: "Rankin", rate: 4.234, count: 3 };
  const blank = { name: "Empty", rate: null };

  // 1. UI decimals picker rounds numeric fields while leaving text and blanks clean.
  assert.equal(evaluate(labelText("rate", "", 1), hi), "18.7");
  assert.equal(evaluate(labelText("rate", "", 0), lo), "4");
  assert.equal(evaluate(labelText("name", "", 1), hi), "Hinds");
  assert.equal(evaluate(labelText("rate", "", 1), blank), "");
  assert.equal(previewLabel("rate", { decimals: 1 }, hi), "18.7");

  // 2. Format specifiers inside templates: {field:.1f} and {field:0}.
  const fmtTpl = "{name}: {rate:.1f}%";
  assert.equal(fillTemplate(fmtTpl, hi), "Hinds: 18.7%");
  assert.equal(evaluate(labelText("", fmtTpl), hi), "Hinds: 18.7%");
  assert.equal(evaluate(labelText("", "{rate:0}"), hi), "19");

  // 3. Inline conditional & math formulas: round(), if(), ternary ? :, CASE WHEN.
  const ifTpl = '{if(rate > 5, concat(name, " ", round(rate, 1), "%"), "")}';
  assert.equal(templateError(ifTpl), null);
  assert.deepEqual(templateFields(ifTpl).sort(), ["name", "rate"]);
  assert.equal(fillTemplate(ifTpl, hi), "Hinds 18.7%");
  assert.equal(fillTemplate(ifTpl, lo), "");
  assert.equal(evaluate(labelText("", ifTpl), hi), "Hinds 18.7%");
  assert.equal(evaluate(labelText("", ifTpl), lo), "");
  assert.equal(evaluate(labelText("", ifTpl), blank), "");

  const ternTpl = '{rate > 5 ? round(rate, 2) : ""}';
  assert.equal(evaluate(labelText("", ternTpl), hi), "18.68");
  assert.equal(evaluate(labelText("", ternTpl), lo), "");

  const caseTpl = '{CASE WHEN rate >= 15 THEN "High" WHEN rate >= 5 THEN "Mid" ELSE "" END}';
  assert.equal(fillTemplate(caseTpl, hi), "High");
  assert.equal(fillTemplate(caseTpl, lo), "");
  assert.equal(evaluate(labelText("", caseTpl), hi), "High");
  assert.equal(evaluate(labelText("", caseTpl), lo), "");

  // Malformed formula surfaces an error message and falls back gracefully without crashing MapLibre.
  assert.ok(templateError("{if(rate > )}"));
  assert.equal(evaluate(labelText("name", "{if(rate > )}"), hi), "");

  // 4. Conditional "Only label features where…" filter compiles to a matching MapLibre filter.
  const ls = normalizeLabelStyle({
    decimals: 1,
    where: { field: "rate", op: ">", value: 5, join: "and", more: [{ field: "count", op: ">=", value: 10 }] },
  });
  assert.ok(ls.where);
  assert.equal(matchesLabelWhere(ls.where, hi), true);
  assert.equal(matchesLabelWhere(ls.where, lo), false);
  assert.equal(matchesLabelWhere(ls.where, blank), false);

  const spec = labelSpec("rate", ls, "polygon", COLORS);
  assert.ok(Array.isArray(spec.filter));
  const parsed = createExpression(spec.filter, { type: "boolean", "property-type": "data-driven", expression: { parameters: ["zoom", "feature"] } });
  assert.equal(parsed.result, "success", JSON.stringify(parsed.value));
  const keep = (properties) => parsed.value.evaluate({ zoom: 10 }, { type: 3, properties, geometry: [] });
  assert.equal(keep(hi), true);
  assert.equal(keep(lo), false);
  assert.equal(keep(blank), false);
});
