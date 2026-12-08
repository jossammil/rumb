// Quoting for SQL text that rumb writes for DuckDB.

/** A string literal: O'Brien → 'O''Brien'. */
export const sqlString = (value) => "'" + String(value).replaceAll("'", "''") + "'";

/** An identifier: my "col" → "my ""col""". */
export const ident = (value) => '"' + String(value).replaceAll('"', '""') + '"';

/** Local base tables in a DuckDB SELECT AST, excluding names supplied by CTEs. */
export function queryTables(ast) {
  const tables = new Set();
  function visit(node, inherited) {
    if (!node || typeof node !== "object") return;
    const entries = node.cte_map?.map;
    const scope = entries?.length ? new Set(inherited) : inherited;
    for (const { key, value } of entries || []) {
      visit(value, scope);
      scope.add(key.toLowerCase());
    }
    if (node.type === "BASE_TABLE") {
      const name = node.table_name.toLowerCase();
      const schema = node.schema_name?.toLowerCase();
      const catalog = node.catalog_name?.toLowerCase();
      if ((!catalog || catalog === "temp" || catalog === "memory") &&
          (!schema || schema === "main" || schema === "temp") &&
          (schema || catalog || !scope.has(name))) tables.add(name);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "cte_map") continue;
      const recursive = node.type === "RECURSIVE_CTE_NODE" && key === "right" && node.ctename;
      visit(child, recursive ? new Set([...scope, node.ctename.toLowerCase()]) : scope);
    }
  }
  visit(ast, new Set());
  return [...tables];
}
