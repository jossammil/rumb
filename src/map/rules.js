// Rule-based symbology: an ordered list of rules, each a field test with a
// color and a legend label; a feature takes the first rule it matches, and
// "else" catches the rest. Rules color features in JS like every other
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

/** A number for numeric operators when the text is one, else the text. */
const valueOf = (v) => (typeof v === "number" ? v : v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : v);

/** Rules made safe: known operators, a field (except "else"), a color, a label. Null when none. */
export function normalizeRules(rules) {
  if (!Array.isArray(rules)) return null;
  const out = [];
  for (const r of rules.slice(0, MAX_RULES)) {
    if (!r || !OPS[r.op]) continue;
    if (r.op !== "else" && (typeof r.field !== "string" || !r.field)) continue;
    out.push({
      ...(r.op !== "else" && { field: r.field.slice(0, 120) }),
      op: r.op,
      ...(OPS[r.op].value && { value: typeof r.value === "number" ? r.value : String(r.value ?? "").slice(0, 120) }),
      color: HEX.test(r.color) ? r.color : "#888888",
      ...(typeof r.label === "string" && r.label.trim() && { label: r.label.trim().slice(0, 80) }),
    });
  }
  return out.length ? out : null;
}

const empty = (v) => v == null || v === "" || (typeof v === "number" && !Number.isFinite(v));

/** Whether a feature's properties pass a rule. */
export function matches(rule, props) {
  if (rule.op === "else") return true;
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

/** A rule as words: "population ≥ 1000", "type is empty", "everything else". */
export function describeRule(rule, label = (f) => f) {
  if (rule.label) return rule.label;
  if (rule.op === "else") return "Everything else";
  const op = OPS[rule.op].label;
  return label(rule.field) + " " + op + (OPS[rule.op].value ? " " + rule.value : "");
}

/**
 * A MapLibre filter expression for a rule. Text tests compare as strings and
 * number tests as numbers, as matches() does; "else" is the negation of the
 * rules before it (pass them as `before`).
 */
export function toExpression(rule, before = []) {
  if (rule.op === "else") return before.length ? ["!", ["any", ...before.map((r) => toExpression(r))]] : true;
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
