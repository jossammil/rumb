// Text for print: what the PDF's standard fonts (Helvetica, Times) can
// encode, and wrapping lines to a width. The standard fonts carry the
// WinAnsi (Windows-1252) characters only, so others are swapped for a
// near equivalent ("≥" → ">=", "ő" → "o") and anything left becomes "?",
// reported so pre-flight can list it. Pure: tests/print.test.js.

// Windows-1252's printable characters from 0x80 to 0x9F; ASCII and Latin-1 cover the rest.
const CP1252 = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

/** Whether the standard PDF fonts can draw a character. */
export function winAnsi(ch) {
  const c = ch.codePointAt(0);
  return (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || CP1252.has(ch);
}

const SWAP = {
  "≥": ">=",
  "≤": "<=",
  "≠": "!=",
  "≈": "~",
  "−": "-",
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "―": "—",
  "→": "->",
  "←": "<-",
  "↑": "^",
  "′": "'",
  "″": '"',
  "∞": "inf",
  // Letters with no decomposition to strip.
  Ł: "L",
  ł: "l",
  Đ: "D",
  đ: "d",
  Ħ: "H",
  ħ: "h",
  ı: "i",
  Ŧ: "T",
  ŧ: "t",
  "√": "sqrt",
  "✓": "v",
  "\u2009": " ",
  "\u200a": " ",
  "\u202f": " ",
  "\u2002": " ",
  "\u2003": " ",
  "\u2007": " ",
  "\u200b": "",
  "\t": " ",
};

/**
 * Text the standard fonts can draw, and the characters that had to become
 * "?": { text, lost: [characters] }. Line breaks are kept.
 */
export function printable(text) {
  const lost = [];
  let out = "";
  for (const ch of String(text ?? "")) {
    if (ch === "\n" || winAnsi(ch)) out += ch;
    else if (ch in SWAP) out += SWAP[ch];
    else {
      // Accented letters outside Latin-1 lose their marks: "ő" → "o".
      const bare = ch.normalize("NFKD").replace(/\p{M}/gu, "");
      if (bare && [...bare].every(winAnsi)) out += bare;
      else {
        out += "?";
        if (!lost.includes(ch)) lost.push(ch);
      }
    }
  }
  return { text: out, lost };
}

/**
 * Lines of text no wider than width, broken at spaces (a word longer than a
 * line is broken where it must). measure(text) gives a width in the same
 * units. Line breaks in the text start new lines.
 */
export function wrapText(text, width, measure) {
  const lines = [];
  for (const para of String(text ?? "").split("\n")) {
    const words = para.split(/ +/).filter((w, i, a) => w || a.length === 1);
    let line = "";
    for (const word of words) {
      const next = line ? line + " " + word : word;
      if (!line || measure(next) <= width) {
        line = next;
        if (measure(line) > width) {
          // One word wider than the line: break it by characters.
          const chars = [...line];
          let part = "";
          for (const c of chars) {
            if (part && measure(part + c) > width) {
              lines.push(part);
              part = c;
            } else part += c;
          }
          line = part;
        }
      } else {
        lines.push(line);
        line = "";
        const again = wrapText(word, width, measure);
        line = again.pop() ?? "";
        lines.push(...again);
      }
    }
    lines.push(line);
  }
  return lines;
}
