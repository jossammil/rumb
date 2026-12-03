// The Browser panel: the library, and web services. Paste an address (an
// ArcGIS REST service, WMS, WMTS, XYZ tiles, OGC API – Features, or a data
// file) and browse what it holds; saved connections and public services are
// listed, and nothing is asked of a server until its row is opened. A
// service's pictures are added as a raster layer; its features follow the
// map view (web/live.js) or are downloaded once and imported. Loaded the
// first time the panel shows.
import { number } from "../catalog/format.js";
import { load as loadPref, save as savePref } from "../core/storage.js";
import { $, h, icon } from "../ui/dom.js";
import * as arcgis from "../web/arcgis.js";
import { PRESETS, SERVICE_NAMES, webLayer } from "../web/layers.js";
import * as ogc from "../web/ogcapi.js";
import { classify, fetchFailure, hostOf, toURL } from "../web/urls.js";
import * as wms from "../web/wms.js";
import * as wmts from "../web/wmts.js";

/** The most features a download keeps (the map's own limit). */
export const DOWNLOAD_LIMIT = 50000;

/** Fetches from another site: no cookies, no referrer; a refused request says why. */
export async function getText(url, { signal } = {}) {
  let response;
  try {
    response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal });
  } catch (error) {
    throw new Error(fetchFailure(error, url));
  }
  if (!response.ok) throw new Error(hostOf(url) + " answered " + response.status + (response.statusText ? " " + response.statusText : "") + ".");
  return { text: await response.text(), type: response.headers.get("content-type") || "" };
}
export async function getJSON(url, opts) {
  const { text } = await getText(url, opts);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(hostOf(url) + " did not send JSON.");
  }
}

/** What an address is, asking the server when the address alone cannot tell. */
async function sniff(href) {
  const c = classify(href);
  if (c.kind !== "unknown") return c;
  const { text, type } = await getText(c.url);
  if (/json/.test(type) || /^\s*[{[]/.test(text)) {
    const json = JSON.parse(text);
    if (json.collections) return { kind: "ogcapi", url: c.url };
    if ((json.links || []).some((l) => /data|conformance/.test(l.rel))) return { kind: "ogcapi", url: c.url };
    if (json.type === "FeatureCollection") return { kind: "file", url: c.url };
    if (json.currentVersion || json.services || json.folders) return { kind: "arcgis", url: c.url };
  }
  if (/<WMS_Capabilities|<WMT_MS_Capabilities/.test(text)) return { kind: "wms", url: c.url };
  if (/<Capabilities[\s>][\s\S]*WMTS/.test(text)) return { kind: "wmts", url: c.url };
  throw new Error("rumb could not tell what kind of service " + hostOf(c.url) + " is. Paste an ArcGIS REST, WMS, WMTS, OGC API or XYZ address.");
}

/** The ArcGIS JSON for an address (with f=json). */
const arcgisJSON = (url) => getJSON(url + (url.includes("?") ? "&" : "?") + "f=json").then(arcgis.checkError);

export function createBrowser(app) {
  const mount = $("browser-panel");
  const input = h("input", {
    type: "url",
    id: "service-url",
    placeholder: "https://…/rest/services, a WMS, WMTS or OGC API address, or {z}/{x}/{y} tiles",
    "aria-label": "Web service address",
    spellcheck: false,
    autocomplete: "off",
  });
  const connections = h("ul", { class: "web-tree", id: "web-connections" });
  const presets = h("div", { id: "web-presets" });
  const saved = () => loadPref("services", []).filter((c) => c && toURL(c.url));

  /** One expandable row: `open()` returns its children (rows), loaded once. */
  function node({ label, detail, kind, actions = [], open = null, startOpen = false, attrs = {} }) {
    const li = h("li", { class: "web-node", ...attrs });
    const body = h("ul", { class: "web-tree", hidden: true });
    let loaded = false;
    const toggle = open
      ? h("button", {
          class: "web-toggle iconbtn",
          "aria-expanded": "false",
          "aria-label": "Open " + label,
          onclick: () => expand(),
        }, icon("expand", 14))
      : h("span", { class: "web-toggle-space" });
    async function expand(force) {
      const opening = force ?? body.hidden;
      body.hidden = !opening;
      toggle.setAttribute?.("aria-expanded", String(opening));
      li.classList.toggle("open", opening);
      if (!opening || loaded) return;
      loaded = true;
      body.replaceChildren(h("li", { class: "subtle web-loading", text: "Asking " + (hostOf(attrs["data-url"] || "") || "the server") + "…" }));
      try {
        const rows = await open();
        body.replaceChildren(...(rows.length ? rows : [h("li", { class: "subtle", text: "Nothing here that rumb can draw." })]));
      } catch (error) {
        loaded = false;
        body.replaceChildren(h("li", { class: "error-text web-error", text: error.message }));
      }
    }
    li.append(
      h(
        "div",
        { class: "web-row" },
        toggle,
        h("span", { class: "web-kind", text: kind || "" }),
        h("span", { class: "web-label", title: detail || label }, h("strong", { text: label }), detail && h("small", { text: detail })),
        h("span", { class: "web-actions" }, ...actions),
      ),
      body,
    );
    li.expand = expand;
    if (startOpen) queueMicrotask(() => expand(true));
    return li;
  }
  const action = (text, run, attrs = {}) =>
    h("button", {
      class: "small-btn",
      text,
      ...attrs,
      onclick: (e) => {
        e.stopPropagation();
        app.perform(e.currentTarget, run);
      },
    });

  /** Adds a web layer to the map and makes it current. */
  function addWebLayer(name, web) {
    const layer = webLayer(name, web);
    if (app.state.layers.some((l) => l.id === layer.id)) {
      app.focusLayer(layer.id, { fit: !app.state.stack.some((e) => e.id === layer.id) });
      return app.notify(layer.name + " is already in this project.");
    }
    app.store.set({ layers: [...app.state.layers, layer] });
    // The map stays where it is: a service usually covers far more than the
    // area at hand (Properties ▸ Source can zoom to its extent).
    app.focusLayer(layer.id);
    // A basemap goes to the bottom of the stack, under the data.
    if (web.basemap) {
      const { stack } = app.state;
      const entry = stack.find((e) => e.id === layer.id);
      app.store.set({ stack: [entry, ...stack.filter((e) => e !== entry)] });
      app.renderAll();
    }
    app.notify("Added " + layer.name + " from " + hostOf(web.url) + ". Its pictures come straight from that server and are not kept offline.");
  }

  /** Downloads every feature a query matches and imports them as a table and a layer. */
  async function download(name, fetchAll, label) {
    app.status("Downloading " + name + "…", "running");
    const { features, truncated } = await fetchAll((n) => app.status("Downloading " + name + ": " + number(n) + " features…", "running"));
    if (!features.length) throw new Error(name + ": the service sent no features.");
    const file = new File([JSON.stringify({ type: "FeatureCollection", features })], safeName(name) + ".geojson", { type: "application/geo+json" });
    const { importFiles } = await import("./imports.js");
    await importFiles(app, [file], { label });
    if (truncated) app.notify("Downloaded the first " + number(DOWNLOAD_LIMIT) + " features of " + name + ". Use a filter to get the rest.");
  }

  /** Asks for a download's filter, or adds features in view. */
  function featureActions(name, web, { where = true } = {}) {
    const label = SERVICE_NAMES[web.service] + " · " + hostOf(web.url);
    const fetchAll = (q) => (onPage) =>
      q.kind === "arcgis"
        ? arcgis.queryAll(getJSON, q, { where: q.where, limit: DOWNLOAD_LIMIT, onPage })
        : ogc.itemsAll(getJSON, q.items, { limit: DOWNLOAD_LIMIT, onPage });
    return [
      action("In view", async () => addWebLayer(name, { ...web, mode: "view" }), { "data-web-view": web.url, title: "Show the features in the map's view, fetched again as it moves" }),
      action(
        "Download",
        async () => {
          const filter = where && web.query.kind === "arcgis" ? await askWhere(name) : "1=1";
          if (filter == null) return;
          await download(name, fetchAll({ ...web.query, where: filter }), label);
        },
        { "data-web-download": web.url, title: "Copy the features into this project (up to " + number(DOWNLOAD_LIMIT) + "), for the table, tools and exports" },
      ),
    ];
  }

  // ---- What each kind of address lists ---------------------------------------

  async function arcgisRows(url, { basemap = false, name = null } = {}) {
    const info = arcgis.describe(await arcgisJSON(url), url);
    if (info.kind === "folder")
      return [
        ...info.folders.map((f) => node({ label: f.name, kind: "folder", open: () => arcgisRows(f.url), attrs: { "data-url": f.url } })),
        ...info.services.map((s) =>
          node({ label: s.title, detail: s.type, kind: kindTag(s.type), open: () => arcgisRows(s.url), attrs: { "data-url": s.url } }),
        ),
      ];
    if (info.kind === "image") return [rasterRow(info.title, "ArcGIS ImageServer", { service: "arcgis-image", url: info.url, title: info.title, raster: arcgis.rasterSource(info) }, { legend: info.url })];
    if (info.kind === "layer") return layerRows(info, info.url.replace(/\/\d+$/, ""), "FeatureServer");
    const rows = [];
    if (info.type === "MapServer")
      rows.push(
        rasterRow(
          name || info.title,
          info.cached ? "Whole service, cached tiles" : "Whole service, drawn by the server",
          { service: "arcgis-map", url: info.url, title: info.title, raster: arcgis.rasterSource(info), basemap },
          { legend: info.url },
        ),
      );
    const byParent = (parent) => info.layers.filter((l) => l.parent === parent);
    const layerNode = (l) =>
      l.group
        ? node({ label: l.name, kind: "group", open: async () => byParent(l.id).map(layerNode), attrs: { "data-url": l.url } })
        : node({
            label: l.name,
            detail: [l.geometry ? l.geometry + "s" : "layer", "layer " + l.id, scaleRange(l)].filter(Boolean).join(" · "),
            kind: l.geometry || "layer",
            attrs: { "data-url": l.url, "data-web-layer": l.id },
            actions: [
              info.type === "MapServer" &&
                action("Picture", async () =>
                  addWebLayer(info.title + ": " + l.name, {
                    service: "arcgis-map",
                    url: info.url,
                    title: info.title,
                    raster: arcgis.rasterSource(info, { layers: [l.id] }),
                    legend: await legendOf(info.url, [l.id]),
                  }), { title: "Add the server's drawing of this layer" }),
              ...(l.geometry ? layerFeatureActions(l, info) : []),
            ].filter(Boolean),
          });
    for (const l of byParent(-1)) rows.push(layerNode(l));
    return rows;
  }
  // A layer's feature actions need its own description (paging, formats).
  function layerFeatureActions(l, service) {
    let described = null;
    const describe = async () => (described ||= arcgis.describe(await arcgisJSON(l.url), l.url));
    const web = (d) => ({
      service: "arcgis-feature",
      url: l.url,
      title: service.title,
      geometry: d.geometry,
      query: { kind: "arcgis", url: l.url, maxRecords: d.maxRecords, paging: d.paging, geojson: d.geojson, where: "1=1" },
    });
    const name = service.title + ": " + l.name;
    return [
      action("In view", async () => addWebLayer(name, { ...web(await describe()), mode: "view" }), { "data-web-view": l.url, title: "Show the features in the map's view, fetched again as it moves" }),
      action(
        "Download",
        async () => {
          const d = await describe();
          const filter = await askWhere(name);
          if (filter == null) return;
          await download(name, (onPage) => arcgis.queryAll(getJSON, { ...d, url: l.url }, { where: filter, limit: DOWNLOAD_LIMIT, onPage }), SERVICE_NAMES["arcgis-feature"] + " · " + hostOf(l.url));
        },
        { "data-web-download": l.url, title: "Copy the features into this project (up to " + number(DOWNLOAD_LIMIT) + "), for the table, tools and exports" },
      ),
    ];
  }
  async function layerRows(info, serviceUrl) {
    if (!info.geometry) return [h("li", { class: "subtle", text: info.name + " is a table without shapes." })];
    const name = info.name;
    const web = {
      service: "arcgis-feature",
      url: info.url,
      title: name,
      geometry: info.geometry,
      query: { kind: "arcgis", url: info.url, maxRecords: info.maxRecords, paging: info.paging, geojson: info.geojson, where: "1=1" },
    };
    return [node({ label: name, detail: info.geometry + "s · " + hostOf(serviceUrl), kind: info.geometry, actions: featureActions(name, web), attrs: { "data-url": info.url } })];
  }
  async function legendOf(serviceUrl, ids = []) {
    try {
      return arcgis.legendItems(await getJSON(arcgis.legendURL(serviceUrl)), ids).slice(0, 40).map((x) => ({ label: x.label, src: x.src }));
    } catch {
      return null; // a service without a legend still draws
    }
  }
  function rasterRow(label, detail, web, { legend } = {}) {
    return node({
      label,
      detail,
      kind: "raster",
      attrs: { "data-url": web.url },
      actions: [
        action("Add", async () => addWebLayer(label, { ...web, legend: web.legend || (legend ? await legendOf(legend) : null) }), {
          "data-web-add": web.url,
          title: "Add the server's pictures to the map",
        }),
      ],
    });
  }

  async function wmsRows(url) {
    const caps = wms.parseCapabilities((await getText(wms.capabilitiesURL(url))).text, url);
    const named = caps.layers.filter((l) => l.name);
    return named.map((l) =>
      node({
        label: l.title,
        detail: l.name + (l.mercator ? "" : " · not offered in Web Mercator"),
        kind: "wms",
        attrs: { "data-url": url, "data-wms-layer": l.name },
        actions: l.mercator
          ? [
              action("Add", async () =>
                addWebLayer(l.title, {
                  service: "wms",
                  url: caps.getMap,
                  title: caps.title,
                  raster: wms.rasterSource(caps, [l.name]),
                  legend: [{ label: l.title, src: l.legend || wms.legendGraphicURL(caps, l.name) }],
                  bbox: l.bbox,
                }), { "data-web-add": l.name }),
            ]
          : [],
      }),
    );
  }
  async function wmtsRows(url) {
    const caps = wmts.parseCapabilities((await getText(wmts.capabilitiesURL(url))).text, url);
    return caps.layers.map((l) =>
      node({
        label: l.title,
        detail: l.template ? l.set.id : "no Web Mercator tiles",
        kind: "wmts",
        attrs: { "data-url": url },
        actions: l.template
          ? [action("Add", async () => addWebLayer(l.title, { service: "wmts", url, title: caps.title, raster: wmts.rasterSource(l), legend: l.legend ? [{ label: l.title, src: l.legend }] : null }), { "data-web-add": l.id })]
          : [],
      }),
    );
  }
  async function ogcRows(url) {
    let href = url;
    if (!/\/collections\/?(\?|$)/.test(new URL(url).pathname)) {
      const landing = await getJSON(url).catch(() => null);
      href = ogc.collectionsURL(url, landing);
    }
    const list = ogc.collections(await getJSON(href + (href.includes("?") ? "&" : "?") + "f=json"), href);
    return list.map((c) =>
      node({
        label: c.title,
        detail: c.id,
        kind: "features",
        attrs: { "data-url": c.items, "data-ogc-collection": c.id },
        actions: featureActions(c.title, { service: "ogcapi", url: c.items, title: c.title, query: { kind: "ogcapi", items: c.items }, bbox: c.bbox }, { where: false }),
      }),
    );
  }
  async function rowsFor(href, opts = {}) {
    const c = await sniff(href);
    if (c.kind === "arcgis") return arcgisRows(c.url, opts);
    if (c.kind === "wms") return wmsRows(c.url);
    if (c.kind === "wmts") return wmtsRows(c.url);
    if (c.kind === "ogcapi") return ogcRows(c.url);
    if (c.kind === "xyz")
      return [rasterRow(hostOf(c.url.replace(/\{[^}]+\}/g, "0")) || "Tiles", "XYZ tiles", { service: "xyz", url: c.url.replace(/\{[^}]+\}/g, "0"), title: "XYZ tiles", raster: { type: "raster", tileSize: 256, tiles: [c.url] } })];
    if (c.kind === "geotiff")
      return [
        node({
          label: decodeURIComponent(new URL(c.url).pathname.split("/").pop()),
          detail: "a GeoTIFF · " + hostOf(c.url),
          kind: "raster",
          actions: [
            action("Add", async () => (await import("../raster/import.js")).addRasterURL(app, c.url), {
              "data-web-geotiff": c.url,
              title: "Read the pixels the map needs from the server, by range requests (a cloud-optimized GeoTIFF)",
            }),
          ],
        }),
      ];
    if (c.kind === "file")
      return [
        node({
          label: decodeURIComponent(new URL(c.url).pathname.split("/").pop()),
          detail: "a data file · " + hostOf(c.url),
          kind: "file",
          actions: [action("Import", () => importURL(c.url), { "data-web-import": c.url })],
        }),
      ];
    throw new Error("rumb cannot use this address.");
  }
  async function importURL(url) {
    app.status("Downloading " + hostOf(url) + "…", "running");
    let response;
    try {
      response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
    } catch (error) {
      throw new Error(fetchFailure(error, url));
    }
    if (!response.ok) throw new Error(hostOf(url) + " answered " + response.status + ".");
    const name = decodeURIComponent(new URL(url).pathname.split("/").pop()) || "download";
    const file = new File([await response.blob()], name);
    const { importFiles } = await import("./imports.js");
    await importFiles(app, [file]);
  }

  // ---- Connections and presets -------------------------------------------------

  function connectionNode(c, { startOpen = false } = {}) {
    return node({
      label: c.name,
      detail: hostOf(c.url),
      kind: "service",
      startOpen,
      attrs: { "data-url": c.url, "data-connection": c.url },
      open: () => rowsFor(c.url, { name: presetName(c.url) }),
      actions: [
        h("button", {
          class: "iconbtn",
          title: "Forget this connection",
          "aria-label": "Forget " + c.name,
          "data-forget": c.url,
          onclick: (e) => {
            e.stopPropagation();
            savePref("services", saved().filter((x) => x.url !== c.url));
            renderConnections();
          },
        }, icon("close", 14)),
      ],
    });
  }
  function renderConnections() {
    const list = saved();
    connections.replaceChildren(...(list.length ? list.map((c) => connectionNode(c)) : [h("li", { class: "subtle", text: "Services you connect to are kept here, on this device." })]));
  }
  async function connect() {
    const text = input.value.trim();
    if (!text) return input.focus();
    const c = classify(text);
    if (c.kind === "invalid") throw new Error("That is not a web address (it should start with https://).");
    const url = c.url;
    const name = presetName(url) || hostOf(url.replace(/\{[^}]+\}/g, "0")) || url;
    if (!saved().some((x) => x.url === url)) savePref("services", [{ name, url }, ...saved()].slice(0, 30));
    input.value = "";
    renderConnections();
    connections.querySelector(`[data-connection="${CSS.escape(url)}"]`)?.expand(true);
  }
  const presetName = (url) => PRESETS.flatMap((g) => g.items).find((p) => p.url === url)?.name;

  function renderPresets() {
    presets.replaceChildren(
      ...PRESETS.map((g) =>
        h(
          "details",
          { class: "web-group" },
          h("summary", { text: g.group }),
          h(
            "ul",
            { class: "web-tree" },
            g.items.map((p) => node({ label: p.name, detail: hostOf(p.url), kind: "service", attrs: { "data-url": p.url, "data-preset": p.name }, open: () => rowsFor(p.url, { basemap: p.basemap, name: p.name }) })),
          ),
        ),
      ),
    );
  }

  mount.replaceChildren(
    h(
      "div",
      { class: "browser" },
      h("h3", { text: "Library" }),
      h("p", { class: "subtle", text: "Layers that come with rumb for " + app.catalog.region.name + "." }),
      h("button", { class: "small-btn", id: "browser-library", onclick: () => app.runCommand("add-layer") }, icon("layers", 15), "Add a layer from the library…"),
      h("h3", { text: "Web services" }),
      h(
        "form",
        {
          class: "web-connect",
          onsubmit: (e) => {
            e.preventDefault();
            app.perform(null, connect);
          },
        },
        input,
        h("button", { class: "primary", id: "service-connect", type: "submit", text: "Connect" }),
      ),
      h("p", {
        class: "subtle",
        text: "Requests go straight from this browser to the service; rumb has no server in between. Only public services work, and only those that let web pages on other sites read them.",
      }),
      connections,
      h("h3", { text: "Public services" }),
      presets,
    ),
  );
  renderConnections();
  renderPresets();

  return {
    /** Puts the cursor in the address field. */
    focus: () => input.focus(),
    /** Connects to an address (the Add a web service command, tests). */
    connect: (url) => {
      input.value = url;
      return connect();
    },
  };
}

/** A layer's scale range as "1:9M to 1:500k" (empty when it shows at every scale). */
function scaleRange({ minScale, maxScale }) {
  if (!minScale && !maxScale) return "";
  const s = (v) => "1:" + (v >= 1e6 ? +(v / 1e6).toFixed(1) + "M" : v >= 1e3 ? Math.round(v / 1e3) + "k" : Math.round(v));
  return minScale && maxScale ? s(minScale) + " to " + s(maxScale) : minScale ? "up to " + s(minScale) : "from " + s(maxScale);
}
const safeName = (name) =>
  name
    .replace(/\s*:\s*/g, " - ")
    .replace(/[^\w .-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60) || "features";
const kindTag = (type) => ({ MapServer: "map", FeatureServer: "features", ImageServer: "image" })[type] || type;

/** Asks for an ArcGIS where clause; null if cancelled. */
function askWhere(name) {
  return new Promise((resolve) => {
    const dialog = $("dialog");
    const field = h("input", { type: "text", id: "web-where", value: "1=1", spellcheck: false, "aria-label": "Filter (SQL where clause)" });
    let answer = null;
    const finish = (value) => {
      answer = value;
      dialog.close();
    };
    $("dialog-content").replaceChildren(
      h(
        "form",
        {
          class: "dialog-body",
          onsubmit: (e) => {
            e.preventDefault();
            finish(field.value.trim() || "1=1");
          },
        },
        h("h2", { text: "Download " + name }),
        h("p", { class: "subtle", text: "The server sends its features in pages; rumb keeps up to " + number(DOWNLOAD_LIMIT) + ". A filter asks for fewer, in the server's SQL: STATEFP = '28', say. 1=1 means every feature." }),
        h("label", { for: "web-where", text: "Filter" }),
        field,
        h("div", { class: "dialog-actions" }, h("button", { type: "button", class: "secondary", text: "Cancel", onclick: () => finish(null) }), h("button", { type: "submit", class: "primary", id: "web-where-ok", text: "Download" })),
      ),
    );
    dialog.addEventListener("close", () => resolve(answer), { once: true });
    dialog.showModal();
    field.select();
  });
}

