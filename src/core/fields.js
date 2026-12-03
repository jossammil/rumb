// A layer's field settings, kept on its stack entry: aliases, fields hidden
// from popups and tables, and the fields a popup lists. Pure.

/** A layer's field settings on its stack entry: { alias: { field: text }, hidden: [field], popup: [field] }. */
export function normalizeFieldConfig(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const str = (v) => typeof v === "string" && v.length > 0 && v.length <= 120;
  const alias = Object.fromEntries(
    Object.entries(raw.alias || {})
      .filter(([k, v]) => str(k) && str(v))
      .slice(0, 200),
  );
  const list = (v) => (Array.isArray(v) ? [...new Set(v.filter(str))].slice(0, 200) : []);
  const out = { alias, hidden: list(raw.hidden), popup: list(raw.popup) };
  return Object.keys(alias).length || out.hidden.length || out.popup.length ? out : undefined;
}
