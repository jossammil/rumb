// Where the R console gets R (webR's worker, R.wasm and base files) from. A
// full build carries its own copy. The published site doesn't, to stay under
// GitHub Pages' size limit: there denr, on the same origin, publishes the same
// version at ../denr/webr-<version>/, and webr.r-wasm.org is the last resort.
// Pure apart from the probe, so node --test covers it.

/** The folder webr-<version>/ has on this site when the service worker answers for it. */
export const workerFolder = (version) => `vendor/webr-${version}/`;

/**
 * The addresses to try, best first. `folder` is this build's own copy, or
 * empty; `controlled` says a service worker is in charge of the page: it finds
 * the files at denr or webr.r-wasm.org itself and keeps them for offline use
 * (public/sw.js).
 */
export function webrSources({ folder = "", version, page, controlled = false }) {
  if (folder) return [new URL(folder + "/", page).href];
  return [
    ...(controlled ? [new URL(workerFolder(version), page).href] : []),
    new URL(`../denr/webr-${version}/`, page).href,
    `https://webr.r-wasm.org/v${version}/`,
  ];
}

/** The first address that has webR's worker script (a redirect is not it); the last one is not asked. */
export async function pickSource(sources, fetcher = fetch) {
  for (const url of sources.slice(0, -1)) {
    const found = await fetcher(url + "webr-worker.js", { method: "HEAD", redirect: "error" }).then((r) => r.ok, () => false);
    if (found) return url;
  }
  return sources[sources.length - 1];
}
