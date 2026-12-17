// Pure table parser, normalizer, sorter, and filter for story table scenes
// (Plank exports, CSV/TSV uploads, map layer snapshots, or bridged R tables).
// Zero external imports (stays inside src/story/core/).

export const MAX_TABLE_COLS = 50;
export const MAX_TABLE_ROWS = 500;
export const MAX_CELL_LEN = 500;

const cleanCell = (v) => {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? v : "";
  if (typeof v === "boolean") return v;
  return String(v).slice(0, MAX_CELL_LEN);
};

/**
 * Detects whether a delimited text sample is tab-separated or comma-separated
 * by counting unquoted delimiters on the first line.
 */
function detectDelimiter(text) {
  let tabs = 0,
    commas = 0,
    inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === "\n" || ch === "\r")) break;
    else if (!inQuotes && ch === "\t") tabs++;
    else if (!inQuotes && ch === ",") commas++;
  }
  return tabs > commas ? "\t" : ",";
}

/**
 * RFC 4180 CSV/TSV parser. Returns `{ columns: string[], rows: string[][] }`.
 * Handles quoted fields, escaped quotes (`""`), and embedded newlines.
 */
export function parseDelimited(raw, delimiter) {
  if (typeof raw !== "string") return { columns: [], rows: [] };
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return { columns: [], rows: [] };
  const sep = delimiter || detectDelimiter(text);
  const grid = [];
  let row = [],
    cell = "",
    inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === "") {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      grid.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    grid.push(row);
  }
  // Drop trailing blank lines.
  while (grid.length && grid[grid.length - 1].every((c) => !c.trim())) grid.pop();
  if (!grid.length) return { columns: [], rows: [] };
  const columns = grid[0]
    .slice(0, MAX_TABLE_COLS)
    .map((c, i) => String(c || "").trim().slice(0, 120) || "Column " + (i + 1));
  const width = columns.length;
  const rows = [];
  for (let r = 1; r < grid.length && rows.length < MAX_TABLE_ROWS; r++) {
    const src = grid[r];
    if (src.every((c) => !String(c || "").trim())) continue;
    const out = new Array(width);
    for (let c = 0; c < width; c++) out[c] = cleanCell(src[c] ?? "");
    rows.push(out);
  }
  return { columns, rows };
}

/** Converts an array of plain row objects into `{ columns, rows }`. */
export function tableFromObjects(objects) {
  if (!Array.isArray(objects) || !objects.length) return { columns: [], rows: [] };
  const colSet = new Set();
  for (const obj of objects) {
    if (!obj || typeof obj !== "object") continue;
    for (const k of Object.keys(obj)) {
      if (k.startsWith("__rumb_")) continue;
      colSet.add(k);
      if (colSet.size >= MAX_TABLE_COLS) break;
    }
    if (colSet.size >= MAX_TABLE_COLS) break;
  }
  const columns = [...colSet].map((c) => String(c).slice(0, 120));
  if (!columns.length) return { columns: [], rows: [] };
  const rows = [];
  for (let i = 0; i < objects.length && rows.length < MAX_TABLE_ROWS; i++) {
    const obj = objects[i];
    if (!obj || typeof obj !== "object") continue;
    rows.push(columns.map((k) => cleanCell(obj[k])));
  }
  return { columns, rows };
}

/** Normalizes a table stage payload, or returns null when it has no columns. */
export function normalizeTable(raw) {
  if (!raw || typeof raw !== "object") return null;
  let columns = Array.isArray(raw.columns) ? raw.columns : null;
  let rows = Array.isArray(raw.rows) ? raw.rows : null;
  if (!columns && Array.isArray(raw.objects)) {
    ({ columns, rows } = tableFromObjects(raw.objects));
  } else if (!columns && typeof raw.csv === "string") {
    ({ columns, rows } = parseDelimited(raw.csv));
  }
  if (!Array.isArray(columns) || !columns.length) return null;
  const cols = columns
    .slice(0, MAX_TABLE_COLS)
    .map((c, i) => String(c ?? "").trim().slice(0, 120) || "Column " + (i + 1));
  const width = cols.length;
  const outRows = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (outRows.length >= MAX_TABLE_ROWS) break;
    if (Array.isArray(r)) {
      const cells = new Array(width);
      for (let c = 0; c < width; c++) cells[c] = cleanCell(r[c]);
      outRows.push(cells);
    } else if (r && typeof r === "object") {
      outRows.push(cols.map((k) => cleanCell(r[k])));
    }
  }
  return {
    columns: cols,
    rows: outRows,
    caption: typeof raw.caption === "string" ? raw.caption.trim().slice(0, 240) : "",
    source: typeof raw.source === "string" ? raw.source.trim().slice(0, 80) : "",
  };
}

/** Parses a table cell as a finite number when it looks numeric (handles commas, %, $). */
function numericValue(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v !== "string") return NaN;
  const s = v.trim();
  if (!s) return NaN;
  const cleaned = s.replace(/^[$€£+]/, "").replace(/%$/, "").replace(/,/g, "");
  if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(cleaned)) return NaN;
  return Number(cleaned);
}

/** Pure numeric-aware sort of `rows` by column `colIdx` (`"asc"` or `"desc"`). Empty values sort last. */
export function sortTableRows(rows, colIdx, dir = "asc") {
  if (!Array.isArray(rows) || colIdx < 0) return rows || [];
  const sign = dir === "desc" ? -1 : 1;
  return rows
    .map((row, idx) => ({ row, idx }))
    .sort((a, b) => {
      const av = a.row[colIdx];
      const bv = b.row[colIdx];
      const aEmpty = av == null || av === "";
      const bEmpty = bv == null || bv === "";
      if (aEmpty && bEmpty) return a.idx - b.idx;
      if (aEmpty) return 1;
      if (bEmpty) return -1;
      const an = numericValue(av);
      const bn = numericValue(bv);
      if (Number.isFinite(an) && Number.isFinite(bn)) {
        if (an !== bn) return (an - bn) * sign;
        return a.idx - b.idx;
      }
      const cmp = String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: "base" });
      return cmp !== 0 ? cmp * sign : a.idx - b.idx;
    })
    .map((item) => item.row);
}

/** Pure case-insensitive substring filter across all cells in each row. */
export function filterTableRows(rows, query) {
  if (!Array.isArray(rows)) return [];
  const q = String(query || "").trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((row) => row.some((cell) => String(cell ?? "").toLowerCase().includes(q)));
}
