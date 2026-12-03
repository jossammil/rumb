// The Log panel: every message rumb showed (notices and errors), newest
// first, with the time. The status bar counts the ones not yet seen.
import { $, h } from "../ui/dom.js";

const KEEP = 200;

export function createLog(app) {
  const list = $("log-list");
  const empty = h("li", { class: "log-empty", text: "Messages show here: what rumb did, and anything that went wrong." });
  list.append(empty);
  function add(text, error = false) {
    empty.remove();
    const now = new Date();
    list.prepend(
      h(
        "li",
        { class: error ? "error" : null },
        h("time", { datetime: now.toISOString(), text: now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }) }),
        h("span", { text }),
      ),
    );
    while (list.children.length > KEEP) list.lastElementChild.remove();
    if (app.docks.isVisible("log")) app.statusbar.seen();
    else app.statusbar.message(error);
  }
  addEventListener("rumb:message", (e) => add(e.detail.text, e.detail.error));
  return { add };
}
