// Rule-based symbology: an ordered list of rules, each a field test (and up
// to MAX_CONDITIONS - 1 more, joined by "and" or "or") with a color, a legend
// label and, for points, a size; a feature takes the first rule it matches,
// and "else" catches the rest. Rules color features in JS like every other
// symbology (panels/style.js), and also translate to MapLibre filter
// expressions (labels and other per-rule layers). Pure: tests/rules.test.js.

/** Operators: label, whether they take a value. */
export const OPS = {
  "=": { label: "=", value: true },
  "!=": { label: "≠", value: true },
  "<": { label: "<", value: true },
  "<=": { label: "≤", value: true },
  ">": { label: ">", value: true },
  ">=": { label: "≥", value: true },
  contains: { label: "contains", value: true },
  starts: { label: "starts with", value: true },
  empty: { label: "is empty", value: false },
  filled: { label: "is not empty", value: false },
  else: { label: "everything else", value: false },
};

const HEX = /^#[0-9a-f]{6}$/i;
const MAX_RULES = 24;
export const MAX_CONDITIONS = 4;
export const JOINS = { and: "and", or: "or" };
/** Point radii a rule may set. */
export const RULE_SIZE = { min: 1, max: 40 };

/** A number for numeric operators when the text is one, else the text. */
const valueOf = (v) => (typeof v === "number" ? v : v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : v);

/** One condition made safe ({ field, op, value }), or null. */
function condition(c) {
  if (!c || !OPS[c.op] || c.op === "else" || typeof c.field !== "string" || !c.field) return null;
  return {
    field: c.field.slice(0, 120),
    op: c.op,
    ...(OPS[c.op].value && { value: typeof c.value === "number" ? c.value : String(c.value ?? "").slice(0, 120) }),
  };
}

/**
 * Rules made safe: known operators, a field (except "else"), more conditions
 * and how they join, a color, a label, a size. Null when none.
 */
export function normalizeRules(rules) {
  if (!Array.isArray(rules)) return null;
  const out = [];
  for (const r of rules.slice(0, MAX_RULES)) {
    if (!r || !OPS[r.op]) continue;
    const first = r.op === "else" ? { op: "else" } : condition(r);
    if (!first) continue;
    const more = r.op === "else" || !Array.isArray(r.more) ? [] : r.more.map(condition).filter(Boolean).slice(0, MAX_CONDITIONS - 1);
    out.push({
      ...first,
      ...(more.length && { more, join: r.join === "or" ? "or" : "and" }),
      color: HEX.test(r.color) ? r.color : "#888888",
      ...(typeof r.label === "string" && r.label.trim() && { label: r.label.trim().slice(0, 80) }),
      ...(Number.isFinite(r.size) && r.size >= RULE_SIZE.min && r.size <= RULE_SIZE.max && { size: r.size }),
    });
  }
  return out.length ? out : null;
}

/** A rule's conditions: its own test, then the ones it adds. */
export const conditionsOf = (rule) => (rule.op === "else" ? [] : [rule, ...(rule.more || [])]);

const empty = (v) => v == null || v === "" || (typeof v === "number" && !Number.isFinite(v));

/** Whether a feature's properties pass a rule: all its conditions, or any of them for "or". */
export function matches(rule, props) {
  if (rule.op === "else") return true;
  if (rule.more?.length) {
    const tests = conditionsOf(rule);
    return rule.join === "or" ? tests.some((c) => test(c, props)) : tests.every((c) => test(c, props));
  }
  return test(rule, props);
}

/** Whether a feature's properties pass one condition. */
function test(rule, props) {
  const v = props?.[rule.field];
  if (rule.op === "empty") return empty(v);
  if (rule.op === "filled") return !empty(v);
  if (empty(v)) return false;
  const want = valueOf(rule.value);
  switch (rule.op) {
    case "=":
      return typeof want === "number" && typeof v === "number" ? v === want : String(v) === String(rule.value);
    case "!=":
      return typeof want === "number" && typeof v === "number" ? v !== want : String(v) !== String(rule.value);
    case "contains":
      return String(v).toLowerCase().includes(String(rule.value).toLowerCase());
    case "starts":
      return String(v).toLowerCase().startsWith(String(rule.value).toLowerCase());
  }
  const n = typeof v === "number" ? v : Number(v);
  if (typeof want !== "number" || !Number.isFinite(n)) return false;
  return rule.op === "<" ? n < want : rule.op === "<=" ? n <= want : rule.op === ">" ? n > want : n >= want;
}

/** The index of the first rule a feature matches, or -1. */
export const ruleOf = (rules, props) => rules.findIndex((r) => matches(r, props));

/** A rule as words: "population ≥ 1000", "type is empty and pop > 5", "everything else". */
export function describeRule(rule, label = (f) => f) {
  if (rule.label) return rule.label;
  if (rule.op === "else") return "Everything else";
  const words = (c) => label(c.field) + " " + OPS[c.op].label + (OPS[c.op].value ? " " + c.value : "");
  return conditionsOf(rule).map(words).join(rule.join === "or" ? " or " : " and ");
}

/**
 * A MapLibre filter expression for a rule. Text tests compare as strings and
 * number tests as numbers, as matches() does; "else" is the negation of the
 * rules before it (pass them as `before`).
 */
export function toExpression(rule, before = []) {
  if (rule.op === "else") return before.length ? ["!", ["any", ...before.map((r) => toExpression(r))]] : true;
  if (rule.more?.length) return [rule.join === "or" ? "any" : "all", ...conditionsOf(rule).map((c) => conditionExpression(c))];
  return conditionExpression(rule);
}

/** The filter expression for one condition. */
function conditionExpression(rule) {
  const get = ["get", rule.field];
  const isEmpty = ["any", ["!", ["has", rule.field]], ["==", get, null], ["==", ["to-string", get], ""]];
  if (rule.op === "empty") return isEmpty;
  if (rule.op === "filled") return ["!", isEmpty];
  const want = valueOf(rule.value);
  const text = ["downcase", ["to-string", get]];
  const filled = (test) => ["all", ["!", isEmpty], test];
  switch (rule.op) {
    case "=":
    case "!=": {
      const same =
        typeof want === "number"
          ? ["any", ["==", ["to-number", get, NaN], want], ["==", ["to-string", get], String(rule.value)]]
          : ["==", ["to-string", get], String(rule.value)];
      return filled(rule.op === "=" ? same : ["!", same]);
    }
    case "contains":
      return filled(["in", String(rule.value).toLowerCase(), text]);
    case "starts":
      return filled(["==", ["index-of", String(rule.value).toLowerCase(), text], 0]);
  }
  if (typeof want !== "number") return false;
  return filled([rule.op, ["to-number", get, NaN], want]);
}
