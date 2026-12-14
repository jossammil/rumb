// A scene's text in a small, safe part of Markdown: paragraphs, headings
// (#, ##, ###), lists (- or 1.), quotes (>), a rule (---), **bold**, *italic*,
// `code` and [links](https://…). It is parsed to a tree and built with
// h() and text nodes, never innerHTML, so no HTML in the text runs; links go
// only to http, https and mailto addresses. Pure apart from toNodes, which
// takes the element maker: tests/story.test.js.

/** Whether an address is one a story may link to; anything else stays plain text. */
export function safeHref(url) {
  const u = String(url || "").trim();
  return /^(https?:\/\/|mailto:)[^\s<>"]+$/i.test(u) ? u : null;
}

/** Inline text → [{ type: text|strong|em|code|link|br, … }]. */
export function parseInline(src) {
  const out = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ type: "text", text: buf });
    buf = "";
  };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let m;
    if (rest[0] === "\\" && /^\\[\\`*_[\]()#>-]/.test(rest)) {
      buf += rest[1];
      i += 2;
    } else if ((m = /^`([^`]+)`/.exec(rest))) {
      flush();
      out.push({ type: "code", text: m[1] });
      i += m[0].length;
    } else if ((m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest)) || (m = /^__(?=\S)([\s\S]*?\S)__/.exec(rest))) {
      flush();
      out.push({ type: "strong", children: parseInline(m[1]) });
      i += m[0].length;
    } else if ((m = /^\*(?=\S)([\s\S]*?\S)\*/.exec(rest)) || (m = /^_(?=\S)([\s\S]*?\S)_(?![A-Za-z0-9])/.exec(rest))) {
      flush();
      out.push({ type: "em", children: parseInline(m[1]) });
      i += m[0].length;
    } else if ((m = /^\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/.exec(rest))) {
      flush();
      const href = safeHref(m[2]);
      if (href) out.push({ type: "link", href, children: parseInline(m[1]) });
      else out.push(...parseInline(m[1]));
      i += m[0].length;
    } else if (rest[0] === "\n") {
      flush();
      out.push({ type: "br" });
      i += 1;
    } else {
      buf += rest[0];
      i += 1;
    }
  }
  flush();
  return out;
}

const LIST = /^\s{0,3}([-*+]|\d{1,3}[.)])\s+/;

/** Text → blocks: { type: p|h|ul|ol|quote|hr, … }. */
export function parseMarkdown(source) {
  const lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let para = [];
  const endPara = () => {
    if (para.length) blocks.push({ type: "p", children: parseInline(para.join("\n").trim()) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (!line.trim()) {
      endPara();
    } else if ((m = /^\s{0,3}(#{1,3})\s+(.*?)\s*#*\s*$/.exec(line))) {
      endPara();
      blocks.push({ type: "h", level: m[1].length, children: parseInline(m[2]) });
    } else if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      endPara();
      blocks.push({ type: "hr" });
    } else if (/^\s{0,3}>/.test(line)) {
      endPara();
      const quoted = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) quoted.push(lines[i++].replace(/^\s{0,3}>\s?/, ""));
      i--;
      blocks.push({ type: "quote", children: parseMarkdown(quoted.join("\n")) });
    } else if ((m = LIST.exec(line))) {
      endPara();
      const ordered = /\d/.test(m[1]);
      const items = [];
      while (i < lines.length && lines[i].trim()) {
        const lm = LIST.exec(lines[i]);
        if (lm && /\d/.test(lm[1]) === ordered) items.push(lines[i].slice(lm[0].length));
        else if (lm || !items.length) break;
        // A line under an item continues it.
        else items[items.length - 1] += "\n" + lines[i].trim();
        i++;
      }
      i--;
      blocks.push({ type: ordered ? "ol" : "ul", items: items.map(parseInline) });
    } else para.push(line);
  }
  endPara();
  return blocks;
}

/** The text alone, without Markdown marks (for titles and announcements). */
export function plainText(source) {
  const flat = (nodes) => nodes.map((n) => (n.type === "text" || n.type === "code" ? n.text : n.type === "br" ? " " : flat(n.children || []))).join("");
  const block = (b) =>
    b.type === "hr" ? "" : b.type === "quote" ? b.children.map(block).join(" ") : b.items ? b.items.map(flat).join(" ") : flat(b.children);
  return parseMarkdown(source).map(block).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

/** Blocks → DOM nodes, made with `h(tag, props, ...children)` (ui/dom.js). */
export function toNodes(blocks, h) {
  const inline = (nodes) =>
    nodes.map((n) => {
      if (n.type === "text") return n.text;
      if (n.type === "br") return h("br");
      if (n.type === "code") return h("code", { text: n.text });
      if (n.type === "strong") return h("strong", null, inline(n.children));
      if (n.type === "em") return h("em", null, inline(n.children));
      if (n.type === "link") return h("a", { href: n.href, target: "_blank", rel: "noopener noreferrer" }, inline(n.children));
      return "";
    });
  return blocks.map((b) => {
    if (b.type === "h") return h("h" + (b.level + 2), null, inline(b.children));
    if (b.type === "hr") return h("hr");
    if (b.type === "quote") return h("blockquote", null, toNodes(b.children, h));
    if (b.type === "ul" || b.type === "ol") return h(b.type, null, b.items.map((item) => h("li", null, inline(item))));
    return h("p", null, inline(b.children));
  });
}
