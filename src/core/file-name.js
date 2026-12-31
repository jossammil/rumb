// Names for saved files, from what the reader called the project, story or
// layer. Small and pure: the app shell loads it at start.

/**
 * A file name from an id or a title: letters, digits, dots, dashes and
 * underscores. Accented letters keep their base letter ("Río" → "Rio");
 * `fallback` is used when nothing is left.
 */
export const fileName = (id, fallback = "layer") =>
  String(id ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(0, 60)
    .replace(/-+$/, "") || fallback;
