// Rule-based symbology: matching in JS, and the same answers from the
// MapLibre filter expressions the rules translate to.
import test from "node:test";
import assert from "node:assert/strict";
import { featureFilter } from "@maplibre/maplibre-gl-style-spec";
import { describeRule, matches, normalizeRules, ruleOf, toExpression } from "../src/map/rules.js";

const FEATURES = [
  { pop: 1200, type: "Fire station", name: "Central" },
  { pop: 80, type: "fire station", name: "North 2" },
  { pop: 0, type: "Police station", name: "" },
  { pop: null, type: null },
  { pop: "350", type: "EMS", name: "Northside" },
  {},
];

const RULES = [
  { field: "pop", op: ">=", value: "1000" },
  { field: "pop", op: "<", value: 100 },
  { field: "pop", op: "=", value: "350" },
  { field: "pop", op: "!=", value: "80" },
  { field: "type", op: "=", value: "EMS" },
  { field: "type", op: "!=", value: "EMS" },
  { field: "type", op: "contains", value: "STATION" },
  { field: "name", op: "starts", value: "north" },
  { field: "name", op: "empty" },
  { field: "type", op: "filled" },
  { field: "pop", op: "<=", value: "abc" },
];

test("rules match features as their words say", () => {
  const hits = (rule) => FEATURES.map((p) => (matches(rule, p) ? 1 : 0)).join("");
  assert.equal(hits(RULES[0]), "100000");
  assert.equal(hits(RULES[1]), "011000");
  assert.equal(hits(RULES[2]), "000010");
  assert.equal(hits(RULES[3]), "101010");
  assert.equal(hits(RULES[6]), "111000");
  assert.equal(hits(RULES[7]), "010010");
  assert.equal(hits(RULES[8]), "001101");
  assert.equal(hits(RULES[9]), "111010");
  assert.equal(hits(RULES[10]), "000000");
  // First match wins; "else" catches the rest.
  const list = normalizeRules([RULES[0], RULES[1], { op: "else", color: "#123456" }]);
  assert.deepEqual(FEATURES.map((p) => ruleOf(list, p)), [0, 1, 1, 2, 2, 2]);
});

test("rule expressions filter like the JS matcher", () => {
  for (const rule of RULES) {
    const filter = featureFilter(toExpression(rule), "layers[0].filter");
    for (const [i, props] of FEATURES.entries()) {
      const feature = { type: 1, properties: props, geometry: [] };
      assert.equal(filter.filter({ zoom: 10 }, feature), matches(rule, props), describeRule(rule) + " on feature " + i);
    }
  }
  // "else" is what no earlier rule matched.
  const before = [RULES[0], RULES[1]];
  const rest = featureFilter(toExpression({ op: "else" }, before), "layers[0].filter");
  assert.deepEqual(
    FEATURES.map((p) => rest.filter({ zoom: 10 }, { type: 1, properties: p, geometry: [] })),
    FEATURES.map((p) => !before.some((r) => matches(r, p))),
  );
});

test("saved rules are made safe and described", () => {
  assert.equal(normalizeRules(null), null);
  assert.equal(normalizeRules([{ op: "nope", field: "x" }, { op: "=", value: 1 }]), null);
  const [a, b] = normalizeRules([
    { field: "pop", op: ">", value: 5, color: "red", label: "  " },
    { op: "else", field: "ignored", value: "x", color: "#AABBCC", label: "Others" },
  ]);
  assert.deepEqual(a, { field: "pop", op: ">", value: 5, color: "#888888" });
  assert.deepEqual(b, { op: "else", color: "#AABBCC", label: "Others" });
  assert.equal(describeRule(a, (f) => f.toUpperCase()), "POP > 5");
  assert.equal(describeRule(b), "Others");
  assert.equal(describeRule({ field: "name", op: "empty" }), "name is empty");
  assert.equal(normalizeRules(Array.from({ length: 40 }, () => ({ op: "else" }))).length, 24);
});

test("rules join conditions with and or or, in JS and in MapLibre", () => {
  const [both, either] = normalizeRules([
    { field: "pop", op: ">=", value: 50, more: [{ field: "type", op: "contains", value: "fire" }], color: "#111111", size: 9 },
    { field: "pop", op: ">=", value: 1000, more: [{ field: "name", op: "starts", value: "north" }, { op: "else" }, { field: "" }], join: "or", color: "#222222", size: 99 },
  ]);
  assert.deepEqual(both.more, [{ field: "type", op: "contains", value: "fire" }]);
  assert.equal(both.join, "and");
  assert.equal(both.size, 9);
  assert.equal(either.more.length, 1);
  assert.equal(either.size, undefined);
  assert.equal(describeRule(both), "pop ≥ 50 and type contains fire");
  assert.equal(describeRule(either), "pop ≥ 1000 or name starts with north");
  const hits = (rule) => FEATURES.map((p) => (matches(rule, p) ? 1 : 0)).join("");
  assert.equal(hits(both), "110000");
  assert.equal(hits(either), "110010");
  for (const rule of [both, either]) {
    const filter = featureFilter(toExpression(rule), "layers[0].filter");
    for (const props of FEATURES) assert.equal(filter.filter({ zoom: 10 }, { type: 1, properties: props, geometry: [] }), matches(rule, props));
  }
  // At most four conditions; "else" has none.
  const many = normalizeRules([{ field: "a", op: "filled", more: Array.from({ length: 9 }, () => ({ field: "b", op: "empty" })) }]);
  assert.equal(many[0].more.length, 3);
  assert.equal(normalizeRules([{ op: "else", more: [{ field: "a", op: "filled" }] }])[0].more, undefined);
});
