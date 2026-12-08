// Feature labels: what a label says — a field, a formatted field ({rate:.1f}),
// or an inline formula ({round(rate, 1)}, {if(rate > 5, round(rate, 1), "")}) —
// optional decimal rounding and rule-based filtering ("Only label where…"),
// and how it is drawn (size, colors, halo, placement, zoom range, overlap, priority)
// as MapLibre layout, filter, and paint. Pure: tests/labels.test.js.
import { conditionsOf, matches, normalizeRules, toExpression } from "./rules.js";

/** Label settings and their defaults. */
export const LABEL_DEFAULTS = {
  text: "", // a template with {field} or {formula} parts; empty: the label field alone
  decimals: null, // null: as stored; 0..6: round numeric values to this many decimals
  where: null, // null: label every feature; else a rules.js condition object
  size: 11,
  color: null, // null: the theme's label color
  halo: null, // null: the theme's halo color
  haloWidth: 1.3,
  placement: "auto", // auto (by geometry), point (over each feature), line (along lines)
  minZoom: null, // null: the default for the geometry
  maxZoom: null,
  overlap: false, // true: draw every label even where they collide
  priority: "", // a number field: larger values win where labels collide
};

const HEX = /^#[0-9a-f]{6}$/i;
const PLACEMENTS = ["auto", "point", "line"];
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORMAT_RE = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(?:\.(\d)f?|(\d))$/i;
const KEYWORDS = new Set(["and", "or", "not", "case", "when", "then", "else", "end", "true", "false"]);

/** Normalizes a label filter condition (`where`) via rules.js; undefined when absent or invalid. */
export function normalizeLabelWhere(raw) {
  if (!raw || typeof raw !== "object" || raw.op === "else") return undefined;
  const list = normalizeRules([{ ...raw, color: "#000000" }]);
  if (!list?.length || list[0].op === "else") return undefined;
  const { color: _c, label: _l, size: _s, ...clean } = list[0];
  return clean;
}

/** Whether a feature's properties satisfy an optional `labelStyle.where` filter. */
export const matchesLabelWhere = (where, props) => (!where ? true : matches(where, props));

/** Label settings made safe; undefined when they are all defaults. */
export function normalizeLabelStyle(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const num = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
  const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
  const out = {
    text: typeof raw.text === "string" && raw.text.trim() ? raw.text.trim().slice(0, 300) : undefined,
    decimals: int(raw.decimals, 0, 6),
    where: normalizeLabelWhere(raw.where),
    size: num(raw.size, 6, 32),
    color: HEX.test(raw.color) ? raw.color : undefined,
    halo: HEX.test(raw.halo) ? raw.halo : undefined,
    haloWidth: num(raw.haloWidth, 0, 4),
    placement: PLACEMENTS.includes(raw.placement) && raw.placement !== "auto" ? raw.placement : undefined,
    minZoom: num(raw.minZoom, 0, 22),
    maxZoom: num(raw.maxZoom, 0, 22),
    overlap: raw.overlap === true ? true : undefined,
    priority: typeof raw.priority === "string" && raw.priority ? raw.priority.slice(0, 120) : undefined,
  };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return Object.keys(out).length ? out : undefined;
}

// ---- Pure formula tokenizer & parser for {...} expressions ------------------

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let val = "";
      while (i < src.length && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < src.length) {
          i++;
          val += src[i++];
        } else val += src[i++];
      }
      if (src[i] !== quote) throw new Error("Unclosed quote in label formula.");
      i++;
      tokens.push({ type: "string", value: val });
      continue;
    }
    if (ch === "[") {
      i++;
      const end = src.indexOf("]", i);
      if (end < 0) throw new Error("Unclosed [field] in label formula.");
      const name = src.slice(i, end).trim();
      if (!name) throw new Error("Empty [field] in label formula.");
      i = end + 1;
      tokens.push({ type: "field", value: name });
      continue;
    }
    const numMatch = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(src.slice(i));
    if (numMatch) {
      tokens.push({ type: "number", value: Number(numMatch[0]) });
      i += numMatch[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if ([">=", "<=", "!=", "<>", "==", "&&", "||"].includes(two)) {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }
    if ("=><+-*/%!?(),:".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    const idMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (idMatch) {
      tokens.push({ type: "ident", value: idMatch[0] });
      i += idMatch[0].length;
      continue;
    }
    throw new Error("Unexpected character “" + ch + "” in label formula.");
  }
  return tokens;
}

export function parseFormula(src) {
  const tokens = tokenize(src);
  let pos = 0;
  const peek = () => tokens[pos] || null;
  const next = () => tokens[pos++] || null;
  const isWord = (t, w) => t?.type === "ident" && t.value.toLowerCase() === w;
  const isOp = (t, v) => t?.type === "op" && t.value === v;
  const expectOp = (v) => {
    const t = next();
    if (!isOp(t, v)) throw new Error("Expected “" + v + "” in label formula.");
  };
  const expectWord = (w) => {
    const t = next();
    if (!isWord(t, w)) throw new Error("Expected “" + w.toUpperCase() + "” in label formula.");
  };

  function parseExpr() {
    const cond = parseOr();
    if (isOp(peek(), "?")) {
      next();
      const whenTrue = parseExpr();
      expectOp(":");
      const whenFalse = parseExpr();
      return { kind: "case", branches: [[cond, whenTrue]], fallback: whenFalse };
    }
    return cond;
  }

  function parseOr() {
    let left = parseAnd();
    while (isOp(peek(), "||") || isWord(peek(), "or")) {
      next();
      left = { kind: "logic", op: "or", left, right: parseAnd() };
    }
    return left;
  }

  function parseAnd() {
    let left = parseCompare();
    while (isOp(peek(), "&&") || isWord(peek(), "and")) {
      next();
      left = { kind: "logic", op: "and", left, right: parseCompare() };
    }
    return left;
  }

  function parseCompare() {
    let left = parseAdd();
    const t = peek();
    if (t?.type === "op" && ["=", "==", "!=", "<>", "<", "<=", ">", ">="].includes(t.value)) {
      next();
      const op = t.value === "==" ? "=" : t.value === "<>" ? "!=" : t.value;
      left = { kind: "cmp", op, left, right: parseAdd() };
    }
    return left;
  }

  function parseAdd() {
    let left = parseMul();
    while (isOp(peek(), "+") || isOp(peek(), "-")) {
      const op = next().value;
      left = { kind: "bin", op, left, right: parseMul() };
    }
    return left;
  }

  function parseMul() {
    let left = parseUnary();
    while (isOp(peek(), "*") || isOp(peek(), "/") || isOp(peek(), "%")) {
      const op = next().value;
      left = { kind: "bin", op, left, right: parseUnary() };
    }
    return left;
  }

  function parseUnary() {
    if (isOp(peek(), "-")) {
      next();
      return { kind: "unary", op: "-", arg: parseUnary() };
    }
    if (isOp(peek(), "+")) {
      next();
      return parseUnary();
    }
    if (isOp(peek(), "!") || isWord(peek(), "not")) {
      next();
      return { kind: "unary", op: "not", arg: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = peek();
    if (!t) throw new Error("Incomplete label formula.");
    if (isOp(t, "(")) {
      next();
      const inner = parseExpr();
      expectOp(")");
      return inner;
    }
    if (t.type === "number") {
      next();
      return { kind: "number", value: t.value };
    }
    if (t.type === "string") {
      next();
      return { kind: "string", value: t.value };
    }
    if (t.type === "field") {
      next();
      return { kind: "field", name: t.value };
    }
    if (isWord(t, "true") || isWord(t, "false")) {
      next();
      return { kind: "boolean", value: t.value.toLowerCase() === "true" };
    }
    if (isWord(t, "case")) {
      next();
      const branches = [];
      while (isWord(peek(), "when")) {
        next();
        const cond = parseExpr();
        expectWord("then");
        const val = parseExpr();
        branches.push([cond, val]);
      }
      if (!branches.length) throw new Error("CASE needs at least one WHEN … THEN.");
      let fallback = { kind: "string", value: "" };
      if (isWord(peek(), "else")) {
        next();
        fallback = parseExpr();
      }
      expectWord("end");
      return { kind: "case", branches, fallback };
    }
    if (t.type === "ident") {
      next();
      const lower = t.value.toLowerCase();
      if (isOp(peek(), "(")) {
        next();
        const args = [];
        if (!isOp(peek(), ")")) {
          args.push(parseExpr());
          while (isOp(peek(), ",")) {
            next();
            args.push(parseExpr());
          }
        }
        expectOp(")");
        return validateCall(lower, args);
      }
      if (KEYWORDS.has(lower)) throw new Error("Unexpected keyword “" + t.value + "” in label formula.");
      return { kind: "field", name: t.value };
    }
    throw new Error("Unexpected “" + t.value + "” in label formula.");
  }

  const ast = parseExpr();
  if (pos < tokens.length) throw new Error("Unexpected “" + tokens[pos].value + "” in label formula.");
  return ast;
}

const FN_SPECS = {
  if: [2, 3],
  ifelse: [2, 3],
  round: [1, 2],
  floor: [1, 1],
  ceil: [1, 1],
  abs: [1, 1],
  min: [2, 8],
  max: [2, 8],
  coalesce: [2, 8],
  concat: [1, 12],
  upper: [1, 1],
  lower: [1, 1],
};

function validateCall(fn, args) {
  const spec = FN_SPECS[fn];
  if (!spec) throw new Error("Unknown function “" + fn + "” in label formula.");
  if (args.length < spec[0] || args.length > spec[1])
    throw new Error("Function “" + fn + "” takes " + (spec[0] === spec[1] ? spec[0] : spec[0] + "–" + spec[1]) + " arguments.");
  if (fn === "if" || fn === "ifelse") {
    return {
      kind: "case",
      branches: [[args[0], args[1]]],
      fallback: args[2] || { kind: "string", value: "" },
    };
  }
  if (fn === "round" && args[1] && args[1].kind !== "number") {
    throw new Error("round(value, decimals) expects a constant number of decimals (0–6).");
  }
  return { kind: "call", fn, args };
}

function collectAstFields(node, out) {
  if (!node || typeof node !== "object") return;
  if (node.kind === "field") {
    if (!out.includes(node.name)) out.push(node.name);
    return;
  }
  if (node.kind === "case") {
    for (const [c, v] of node.branches) {
      collectAstFields(c, out);
      collectAstFields(v, out);
    }
    collectAstFields(node.fallback, out);
    return;
  }
  if (node.kind === "call") {
    for (const a of node.args) collectAstFields(a, out);
    return;
  }
  collectAstFields(node.arg, out);
  collectAstFields(node.left, out);
  collectAstFields(node.right, out);
}

/**
 * The parts of a template: text, `{ field }` references (optionally with `decimals`),
 * and `{ expr }` formula nodes, in order.
 * "{name} ({city})" → [{ field: "name" }, " (", { field: "city" }, ")"].
 * "{{" and "}}" stand for literal braces.
 */
export function templateParts(template) {
  const parts = [];
  let text = "";
  const re = /\{\{|\}\}|\{([^{}]+)\}/g;
  let at = 0,
    m;
  while ((m = re.exec(template))) {
    text += template.slice(at, m.index);
    at = re.lastIndex;
    if (m[0] === "{{") text += "{";
    else if (m[0] === "}}") text += "}";
    else {
      if (text) parts.push(text);
      text = "";
      const inner = m[1].trim();
      if (!inner) continue;
      if (IDENT_RE.test(inner) && !KEYWORDS.has(inner.toLowerCase())) {
        parts.push({ field: inner });
        continue;
      }
      const fmt = FORMAT_RE.exec(inner);
      if (fmt && !KEYWORDS.has(fmt[1].toLowerCase())) {
        parts.push({ field: fmt[1], decimals: Number(fmt[2] ?? fmt[3]) });
        continue;
      }
      try {
        parts.push({ expr: parseFormula(inner), raw: inner });
      } catch (err) {
        parts.push({ error: err.message, raw: inner });
      }
    }
  }
  text += template.slice(at);
  if (text) parts.push(text);
  return parts;
}

/** First syntax error message in a template's `{...}` formulas, or null when valid. */
export function templateError(template) {
  if (!template) return null;
  if (/\{(?![^{}]*\})/.test(template.replace(/\{\{|\}\}/g, ""))) return "Unclosed “{” in label text.";
  const bad = templateParts(template).find((p) => typeof p === "object" && p.error);
  return bad ? bad.error : null;
}

/** The fields a template names. */
export function templateFields(template) {
  const out = [];
  for (const p of templateParts(template)) {
    if (typeof p !== "object") continue;
    if (p.field && !out.includes(p.field)) out.push(p.field);
    else if (p.expr) collectAstFields(p.expr, out);
  }
  return out;
}

// ---- Rounding & evaluation helpers (JS + MapLibre Style Spec) ---------------

const roundJS = (n, d) => {
  const k = Math.max(0, Math.min(6, Math.round(d)));
  return k === 0 ? Math.round(n) : Math.round(n * 10 ** k) / 10 ** k;
};

const isEmptyVal = (v) => v == null || v === "" || (typeof v === "number" && !Number.isFinite(v));

function formatFieldJS(val, decimals) {
  if (isEmptyVal(val)) return "";
  if (decimals != null) {
    const n = typeof val === "number" ? val : Number(val);
    if (Number.isFinite(n)) return String(roundJS(n, decimals));
  }
  return String(val);
}

function evalAst(node, props, defaultDecimals = null) {
  switch (node.kind) {
    case "number":
    case "string":
    case "boolean":
      return node.value;
    case "field":
      return props?.[node.name];
    case "unary": {
      const v = evalAst(node.arg, props, defaultDecimals);
      if (node.op === "not") return !truthyJS(v);
      if (isEmptyVal(v)) return null;
      const n = Number(v);
      return Number.isFinite(n) ? -n : null;
    }
    case "logic": {
      const l = truthyJS(evalAst(node.left, props, defaultDecimals));
      return node.op === "and" ? l && truthyJS(evalAst(node.right, props, defaultDecimals)) : l || truthyJS(evalAst(node.right, props, defaultDecimals));
    }
    case "cmp": {
      const l = evalAst(node.left, props, defaultDecimals);
      const r = evalAst(node.right, props, defaultDecimals);
      if (node.op === "=" || node.op === "!=") {
        const lEmpty = isEmptyVal(l),
          rEmpty = isEmptyVal(r);
        if (lEmpty || rEmpty) {
          const bothEmpty = lEmpty && rEmpty && (node.left.kind === "string" || node.right.kind === "string");
          return node.op === "=" ? bothEmpty : !bothEmpty && !(lEmpty && node.left.kind === "field");
        }
        const ln = Number(l),
          rn = Number(r);
        const eq = Number.isFinite(ln) && Number.isFinite(rn) ? ln === rn : String(l) === String(r);
        return node.op === "=" ? eq : !eq;
      }
      if (isEmptyVal(l) || isEmptyVal(r)) return false;
      const ln = Number(l),
        rn = Number(r);
      if (!Number.isFinite(ln) || !Number.isFinite(rn)) return false;
      return node.op === "<" ? ln < rn : node.op === "<=" ? ln <= rn : node.op === ">" ? ln > rn : ln >= rn;
    }
    case "bin": {
      const l = evalAst(node.left, props, defaultDecimals);
      const r = evalAst(node.right, props, defaultDecimals);
      if (node.op === "+" && (isStringAst(node.left) || isStringAst(node.right) || typeof l === "string" || typeof r === "string")) {
        if ((typeof l === "number" || l == null) && (typeof r === "number" || r == null) && !isStringAst(node.left) && !isStringAst(node.right)) {
          if (isEmptyVal(l) || isEmptyVal(r)) return null;
          return l + r;
        }
        return formatFieldJS(l, defaultDecimals) + formatFieldJS(r, defaultDecimals);
      }
      if (isEmptyVal(l) || isEmptyVal(r)) return null;
      const ln = Number(l),
        rn = Number(r);
      if (!Number.isFinite(ln) || !Number.isFinite(rn)) return null;
      if (node.op === "+") return ln + rn;
      if (node.op === "-") return ln - rn;
      if (node.op === "*") return ln * rn;
      if (node.op === "/") return rn === 0 ? null : ln / rn;
      return rn === 0 ? null : ln % rn;
    }
    case "case": {
      for (const [cond, val] of node.branches) {
        if (truthyJS(evalAst(cond, props, defaultDecimals))) return evalAst(val, props, defaultDecimals);
      }
      return evalAst(node.fallback, props, defaultDecimals);
    }
    case "call": {
      const vals = node.args.map((a) => evalAst(a, props, defaultDecimals));
      switch (node.fn) {
        case "round": {
          if (isEmptyVal(vals[0])) return null;
          const n = Number(vals[0]);
          if (!Number.isFinite(n)) return null;
          return roundJS(n, vals[1] ?? 0);
        }
        case "floor":
        case "ceil":
        case "abs": {
          if (isEmptyVal(vals[0])) return null;
          const n = Number(vals[0]);
          return Number.isFinite(n) ? Math[node.fn](n) : null;
        }
        case "min":
        case "max": {
          if (vals.some(isEmptyVal)) return null;
          const nums = vals.map(Number);
          return nums.every(Number.isFinite) ? Math[node.fn](...nums) : null;
        }
        case "coalesce":
          for (const v of vals) if (!isEmptyVal(v)) return v;
          return "";
        case "concat":
          return vals.map((v) => formatFieldJS(v, defaultDecimals)).join("");
        case "upper":
          return formatFieldJS(vals[0], defaultDecimals).toUpperCase();
        case "lower":
          return formatFieldJS(vals[0], defaultDecimals).toLowerCase();
      }
    }
  }
  return "";
}

function truthyJS(v) {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) && v !== 0;
  return v != null && v !== "" && v !== "0" && v !== "false";
}

function isStringAst(node) {
  if (!node) return false;
  if (node.kind === "string") return true;
  if (node.kind === "call" && ["concat", "upper", "lower"].includes(node.fn)) return true;
  if (node.kind === "bin" && node.op === "+") return isStringAst(node.left) || isStringAst(node.right);
  if (node.kind === "case") return node.branches.some(([, v]) => isStringAst(v)) || isStringAst(node.fallback);
  return false;
}

// MapLibre expression builders (100% JSON-safe, zero NaN literals).
const fieldFilledML = (f) => ["all", ["has", f], ["!=", ["get", f], null], ["!=", ["to-string", ["get", f]], ""]];
const isNumericFieldML = (f) => [
  "all",
  fieldFilledML(f),
  [
    "any",
    ["==", ["typeof", ["get", f]], "number"],
    ["!=", ["to-number", ["get", f], 0], 0],
    ["==", ["to-string", ["get", f]], "0"],
  ],
];
const roundML = (numExpr, d) => {
  const k = Math.max(0, Math.min(6, Math.round(d)));
  if (k === 0) return ["round", numExpr];
  const scale = 10 ** k;
  return ["/", ["round", ["*", numExpr, scale]], scale];
};

function fieldStringML(f, decimals = null) {
  const plain = ["to-string", ["coalesce", ["get", f], ""]];
  if (decimals == null) return plain;
  return ["case", isNumericFieldML(f), ["to-string", roundML(["to-number", ["get", f], 0], decimals)], plain];
}

const joinGuards = (...guards) => {
  const flat = guards.filter(Boolean);
  if (!flat.length) return null;
  return flat.length === 1 ? flat[0] : ["all", ...flat];
};

function compileNumML(node) {
  switch (node.kind) {
    case "number":
      return { expr: node.value, guard: null };
    case "boolean":
      return { expr: node.value ? 1 : 0, guard: null };
    case "string": {
      const n = Number(node.value);
      return Number.isFinite(n) && node.value.trim() !== "" ? { expr: n, guard: null } : { expr: 0, guard: false };
    }
    case "field":
      return { expr: ["to-number", ["get", node.name], 0], guard: isNumericFieldML(node.name) };
    case "unary": {
      if (node.op === "-") {
        const inner = compileNumML(node.arg);
        return { expr: ["-", 0, inner.expr], guard: inner.guard };
      }
      return { expr: ["case", compileBoolML(node), 1, 0], guard: null };
    }
    case "bin": {
      const L = compileNumML(node.left),
        R = compileNumML(node.right);
      const nonZero = node.op === "/" || node.op === "%" ? ["!=", R.expr, 0] : null;
      const safeR = nonZero ? ["case", nonZero, R.expr, 1] : R.expr;
      return { expr: [node.op, L.expr, safeR], guard: joinGuards(L.guard, R.guard, nonZero) };
    }
    case "case": {
      const out = ["case"];
      const branchGuards = ["case"];
      let anyGuard = false;
      for (const [c, v] of node.branches) {
        const cb = compileBoolML(c);
        const vn = compileNumML(v);
        out.push(cb, vn.expr);
        if (vn.guard !== null) anyGuard = true;
        branchGuards.push(cb, vn.guard ?? true);
      }
      const fn = compileNumML(node.fallback);
      out.push(fn.expr);
      if (fn.guard !== null) anyGuard = true;
      branchGuards.push(fn.guard ?? true);
      return { expr: out, guard: anyGuard ? branchGuards : null };
    }
    case "call": {
      const args = node.args.map(compileNumML);
      const guard = joinGuards(...args.map((a) => a.guard));
      if (node.fn === "round") {
        const d = node.args[1]?.kind === "number" ? node.args[1].value : 0;
        return { expr: roundML(args[0].expr, d), guard: args[0].guard };
      }
      if (["floor", "ceil", "abs"].includes(node.fn)) return { expr: [node.fn, args[0].expr], guard: args[0].guard };
      if (node.fn === "min" || node.fn === "max") return { expr: [node.fn, ...args.map((a) => a.expr)], guard };
      if (node.fn === "coalesce") {
        const out = ["case"];
        const guards = [];
        for (const a of args) {
          const g = a.guard ?? true;
          out.push(g, a.expr);
          guards.push(g);
        }
        out.push(0);
        return { expr: out, guard: ["any", ...guards] };
      }
    }
  }
  return { expr: 0, guard: false };
}

function compileBoolML(node) {
  switch (node.kind) {
    case "boolean":
      return node.value;
    case "number":
      return node.value !== 0;
    case "string":
      return node.value !== "" && node.value !== "0" && node.value !== "false";
    case "field":
      return fieldFilledML(node.name);
    case "unary":
      if (node.op === "not") return ["!", compileBoolML(node.arg)];
      break;
    case "logic":
      return [node.op === "and" ? "all" : "any", compileBoolML(node.left), compileBoolML(node.right)];
    case "cmp": {
      if (node.op === "=" || node.op === "!=") {
        if (isStringAst(node.left) || isStringAst(node.right)) {
          const cmp = [node.op === "=" ? "==" : "!=", compileStrML(node.left, null), compileStrML(node.right, null)];
          if (node.op === "!=" && node.left.kind === "field" && !(node.right.kind === "string" && node.right.value === "")) {
            return ["all", fieldFilledML(node.left.name), cmp];
          }
          return cmp;
        }
        const L = compileNumML(node.left),
          R = compileNumML(node.right);
        const g = joinGuards(L.guard, R.guard);
        const numCmp = [node.op === "=" ? "==" : "!=", L.expr, R.expr];
        const strCmp = [node.op === "=" ? "==" : "!=", compileStrML(node.left, null), compileStrML(node.right, null)];
        const filled = joinGuards(
          node.left.kind === "field" ? fieldFilledML(node.left.name) : null,
          node.right.kind === "field" ? fieldFilledML(node.right.name) : null,
        );
        const combined = g ? ["case", g, numCmp, strCmp] : numCmp;
        return filled ? ["all", filled, combined] : combined;
      }
      const L = compileNumML(node.left),
        R = compileNumML(node.right);
      const g = joinGuards(L.guard, R.guard);
      return g === false ? false : g ? ["all", g, [node.op, L.expr, R.expr]] : [node.op, L.expr, R.expr];
    }
  }
  const s = compileStrML(node, null);
  return ["all", ["!=", s, ""], ["!=", s, "0"], ["!=", s, "false"]];
}

function compileStrML(node, defaultDecimals = null) {
  switch (node.kind) {
    case "string":
      return node.value;
    case "number":
    case "boolean":
      return String(node.value);
    case "field":
      return fieldStringML(node.name, defaultDecimals);
    case "case": {
      const out = ["case"];
      for (const [c, v] of node.branches) {
        out.push(compileBoolML(c), compileStrML(v, defaultDecimals));
      }
      out.push(compileStrML(node.fallback, defaultDecimals));
      return out;
    }
    case "call": {
      if (node.fn === "concat") return ["concat", ...node.args.map((a) => compileStrML(a, defaultDecimals))];
      if (node.fn === "upper") return ["upcase", compileStrML(node.args[0], defaultDecimals)];
      if (node.fn === "lower") return ["downcase", compileStrML(node.args[0], defaultDecimals)];
      if (node.fn === "coalesce") {
        const out = ["case"];
        for (const a of node.args) {
          const s = compileStrML(a, defaultDecimals);
          out.push(["!=", s, ""], s);
        }
        out.push("");
        return out;
      }
      break;
    }
    case "bin":
      if (node.op === "+" && (isStringAst(node.left) || isStringAst(node.right))) {
        return ["concat", compileStrML(node.left, defaultDecimals), compileStrML(node.right, defaultDecimals)];
      }
      break;
  }
  const N = compileNumML(node);
  if (N.guard === false) return "";
  return N.guard ? ["case", N.guard, ["to-string", N.expr], ""] : ["to-string", N.expr];
}

/** A label's text as a MapLibre expression: the field, or the template's parts joined. */
export function labelText(field, template, decimals = null) {
  if (!template) return field ? fieldStringML(field, decimals) : "";
  const parts = templateParts(template).map((p) => {
    if (typeof p === "string") return p;
    if (p.field) return fieldStringML(p.field, p.decimals ?? decimals);
    if (p.expr) return compileStrML(p.expr, decimals);
    return "";
  });
  if (!parts.length) return "";
  return parts.length === 1 ? parts[0] : ["concat", ...parts];
}

/** A template filled in for one feature's properties (for previews and tests). */
export function fillTemplate(template, props, decimals = null) {
  return templateParts(template)
    .map((p) => {
      if (typeof p === "string") return p;
      if (p.field) return formatFieldJS(props?.[p.field], p.decimals ?? decimals);
      if (p.expr) {
        const v = evalAst(p.expr, props, decimals);
        if (isEmptyVal(v)) return "";
        if (p.expr.kind === "field") return formatFieldJS(v, decimals);
        return String(v);
      }
      return "";
    })
    .join("");
}

/** Evaluates what a feature's final label text will be (or `""` when filtered out by `where`). */
export function previewLabel(field, raw = {}, props = {}) {
  const ls = { ...LABEL_DEFAULTS, ...raw };
  if (ls.where && !matchesLabelWhere(ls.where, props)) return "";
  if (ls.text) return fillTemplate(ls.text, props, ls.decimals);
  return field ? formatFieldJS(props?.[field], ls.decimals) : "";
}

/**
 * The MapLibre label layer's spec parts for a layer of `kind`: { minzoom,
 * maxzoom, filter?, layout, paint }. `colors` are the theme's { label, halo };
 * `opacity` may be an expression (a filter's fading).
 */
export function labelSpec(field, raw = {}, kind, colors, opacity = 1) {
  const ls = { ...LABEL_DEFAULTS, ...raw };
  const along = ls.placement === "line" || (ls.placement === "auto" && kind === "line");
  const below = !along && kind === "point" && ls.placement !== "point";
  const minzoom = ls.minZoom ?? (kind === "point" ? 8 : 5);
  return {
    minzoom,
    ...(ls.maxZoom != null && { maxzoom: Math.max(ls.maxZoom, minzoom) }),
    ...(ls.where && { filter: toExpression(ls.where) }),
    layout: {
      "text-field": labelText(field, ls.text, ls.decimals),
      "text-font": ["Arial"],
      "text-size": ls.size,
      "text-padding": 3,
      "text-max-width": 9,
      "text-optional": true,
      ...(along && { "symbol-placement": "line", "text-max-angle": 40 }),
      ...(below && { "text-offset": [0, 0.9], "text-anchor": "top" }),
      ...(ls.overlap && { "text-allow-overlap": true, "text-ignore-placement": true }),
      // MapLibre places lower sort keys first, so the larger value goes first.
      ...(ls.priority && { "symbol-sort-key": ["-", 0, ["to-number", ["get", ls.priority], 0]] }),
    },
    paint: {
      "text-color": ls.color || colors.label,
      "text-halo-color": ls.halo || colors.halo,
      "text-halo-width": ls.haloWidth,
      "text-opacity": opacity,
    },
  };
}
