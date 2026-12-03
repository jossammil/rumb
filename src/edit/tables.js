// Editable layers' tables in DuckDB. An editable layer's features (its map
// collection) are what autosave and project files keep; its table is made
// from them whenever they change (a save, an undo, a project opening) and
// dropped when the layer goes, so Data, SQL and the toolbox always read what
// the map shows. Nothing happens until the database is open.
import { report } from "../ui/dom.js";
import { fromCollection } from "./model.js";

/** Keeps the tables in step with state.layers; returns sync() for when the database opens. */
export function watchEditableTables(app) {
  const written = new Map(); // table → the collection it was made from
  let running = null,
    again = false;

  async function sync() {
    if (!app.ws.opened()) return;
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          const db = await app.ws.db();
          const wanted = new Map(app.state.layers.filter((l) => l.editable).map((l) => [l.editable.table, l]));
          for (const [table, l] of wanted) {
            if (written.get(table) === l.collection) continue;
            written.set(table, l.collection);
            await db.setEditable(table, fromCollection(l.collection), l.editable.fields);
          }
          for (const table of [...written.keys()])
            if (!wanted.has(table)) {
              written.delete(table);
              await db.dropTable(table);
            }
        } while (again);
      } catch (error) {
        report(error);
      } finally {
        running = null;
      }
      if (app.docks?.isVisible("data")) app.bench?.render("data");
    })();
    return running;
  }

  app.store.subscribe((state, keys) => {
    if (keys.has("layers")) sync();
  });
  return sync;
}
