// OGC API – Features: a landing page's or /collections address's feature
// collections, and their items as GeoJSON, paged through "next" links. Pure:
// network access is passed in (`get(url) → JSON`).

import { withParams } from "./urls.js";

const GEOJSON = /geo\+json|application\/json/;

/** A link's href by relation (and a JSON media type when several match). */
export function linkTo(links, rel) {
  const all = (links || []).filter((l) => l.rel === rel);
  return (all.find((l) => GEOJSON.test(l.type || "")) || all.find((l) => !l.type) || all[0])?.href || null;
}

/** The /collections address for a landing page, a /collections address or one collection's. */
export function collectionsURL(href, landing = null) {
  if (landing) {
    const data = linkTo(landing.links, "data") || linkTo(landing.links, "http://www.opengis.net/def/rel/ogc/1.0/data");
    if (data) return data;
  }
  const url = new URL(href);
  url.search = "";
  const m = url.pathname.match(/^(.*\/collections)(\/[^/]+)?\/?$/);
  url.pathname = m ? m[1] : url.pathname.replace(/\/?$/, "/collections");
  return url.href;
}

/** Feature collections from a /collections response: [{ id, title, description, bbox, items }]. */
export function collections(json, href) {
  const base = collectionsURL(href);
  return (json.collections || [])
    .filter((c) => (c.itemType ? c.itemType === "feature" : !!linkTo(c.links, "items")))
    .map((c) => ({
      id: c.id,
      title: c.title || c.id,
      description: c.description || "",
      bbox: c.extent?.spatial?.bbox?.[0] || null,
      items: linkTo(c.links, "items") || base + "/" + encodeURIComponent(c.id) + "/items",
    }));
}

/** An items URL for a view ([west, south, east, north]) and page size. */
export const itemsURL = (items, { bbox = null, limit = 1000 } = {}) =>
  withParams(items, { f: "json", limit, bbox: bbox ? bbox.map((v) => +v.toFixed(6)).join(",") : null });

/**
 * Every item, following "next" links up to `limit` features. Resolves to
 * { features, truncated }.
 */
export async function itemsAll(get, items, { bbox = null, limit = 50000, page = 1000, onPage = () => {}, signal } = {}) {
  const features = [];
  let next = itemsURL(items, { bbox, limit: Math.min(page, limit) });
  const seen = new Set();
  while (next && !seen.has(next) && !signal?.aborted) {
    seen.add(next);
    const json = await get(next);
    if (json?.type !== "FeatureCollection") throw new Error("The server did not send GeoJSON features.");
    features.push(...(json.features || []));
    onPage(features.length);
    if (features.length >= limit) return { features: features.slice(0, limit), truncated: !!linkTo(json.links, "next") || features.length > limit };
    next = linkTo(json.links, "next");
  }
  return { features, truncated: false };
}
