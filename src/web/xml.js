// A small XML reader for service capabilities (WMS, WMTS): elements with
// their attributes, children and text, names without their namespace prefix.
// Pure, so the service modules run under node --test without a DOM; enough
// for well-formed capabilities documents, not a validating parser.

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e] ?? m),
  );
const local = (name) => name.slice(name.indexOf(":") + 1);

/** Parses XML text to its root element: { name, attrs, children, text }. */
export function parseXML(text) {
  const root = { name: "#document", attrs: {}, children: [], text: "" };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      top().text += decode(text.slice(i));
      break;
    }
    if (lt > i) top().text += decode(text.slice(i, lt));
    if (text.startsWith("<!--", lt)) {
      i = text.indexOf("-->", lt) + 3;
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt);
      top().text += text.slice(lt + 9, end);
      i = end + 3;
    } else if (text[lt + 1] === "?" || text[lt + 1] === "!") {
      // A declaration or DOCTYPE (internal subsets are not read).
      i = text.indexOf(">", lt) + 1;
    } else if (text[lt + 1] === "/") {
      const end = text.indexOf(">", lt);
      const name = local(text.slice(lt + 2, end).trim());
      // Close up to the matching element, so a stray tag cannot swallow the rest.
      for (let k = stack.length - 1; k > 0; k--)
        if (stack[k].name === name) {
          stack.length = k;
          break;
        }
      i = end + 1;
    } else {
      // A start tag: its name, then attributes, which may hold ">" in quotes.
      let j = lt + 1;
      while (j < text.length && !/[\s/>]/.test(text[j])) j++;
      const el = { name: local(text.slice(lt + 1, j)), attrs: {}, children: [], text: "" };
      const attr = /\s*([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/y;
      for (;;) {
        attr.lastIndex = j;
        const m = attr.exec(text);
        if (!m) break;
        el.attrs[local(m[1])] = decode(m[3] ?? m[4]);
        j = attr.lastIndex;
      }
      const end = text.indexOf(">", j);
      const selfClosing = text[end - 1] === "/";
      top().children.push(el);
      if (!selfClosing) stack.push(el);
      i = end + 1;
    }
    if (i <= 0) throw new Error("This is not well-formed XML.");
  }
  const el = root.children[0];
  if (!el) throw new Error("This is not XML.");
  return el;
}

/** The child elements of `el` named `name` (any namespace). */
export const children = (el, name) => (el?.children || []).filter((c) => c.name === name);
/** The first child element named `name`, or null. */
export const child = (el, name) => (el?.children || []).find((c) => c.name === name) || null;
/** The first element along a path of names ("Capability/Request/GetMap"), or null. */
export function path(el, names) {
  let at = el;
  for (const name of names.split("/")) at = child(at, name);
  return at;
}
/** The trimmed text of the element along a path, or "". */
export const textAt = (el, names) => (path(el, names)?.text || "").trim();
/** Every descendant element named `name`, in document order. */
export function descendants(el, name, out = []) {
  for (const c of el?.children || []) {
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}
