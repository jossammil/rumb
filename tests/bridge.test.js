import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  BRIDGE_CAPABILITIES,
  bridgeFields,
  createBridge,
  decodeBridgeParquet,
  guessJoinKey,
  isBridgeRoom,
  isUsableLayer,
  joinBridgeTable,
  openBridgeChannel,
  uniqueLayerName,
  validateBridgeGeometry,
} from "../src/core/bridge.js";
import { readObjects } from "../src/data/parquet.js";
import { fromWKB, toWKB } from "../src/data/writers.js";

test("fromWKB round-trips every GeoJSON geometry type from toWKB and handles EWKB SRID", () => {
  const cases = [
    { type: "Point", coordinates: [-90.18, 32.3] },
    { type: "LineString", coordinates: [[-90.2, 32.3], [-90.1, 32.4]] },
    {
      type: "Polygon",
      coordinates: [
        [[-90.2, 32.2], [-90.0, 32.2], [-90.0, 32.4], [-90.2, 32.4], [-90.2, 32.2]],
        [[-90.15, 32.25], [-90.05, 32.25], [-90.05, 32.35], [-90.15, 32.35], [-90.15, 32.25]],
      ],
    },
    { type: "MultiPoint", coordinates: [[-90.2, 32.2], [-89.9, 32.5]] },
    { type: "MultiLineString", coordinates: [[[-90.2, 32.2], [-90.1, 32.3]], [[-89.9, 32.4], [-89.8, 32.5]]] },
    {
      type: "MultiPolygon",
      coordinates: [
        [[[-90.2, 32.2], [-90.1, 32.2], [-90.1, 32.3], [-90.2, 32.3], [-90.2, 32.2]]],
        [[[-89.9, 32.4], [-89.8, 32.4], [-89.8, 32.5], [-89.9, 32.5], [-89.9, 32.4]]],
      ],
    },
    { type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [-90, 32] }] },
  ];
  for (const g of cases) assert.deepEqual(fromWKB(toWKB(g)), g, g.type);

  // EWKB point with SRID 4326 flag (0x20000001).
  const ewkb = new Uint8Array(1 + 4 + 4 + 16);
  const v = new DataView(ewkb.buffer);
  v.setUint8(0, 1);
  v.setUint32(1, 0x20000001, true);
  v.setUint32(5, 4326, true);
  v.setFloat64(9, -90.5, true);
  v.setFloat64(17, 32.5, true);
  assert.deepEqual(fromWKB(ewkb), { type: "Point", coordinates: [-90.5, 32.5] });
});

test("bridge helpers validate rooms, layers, fields, join keys and unique names", () => {
  assert.equal(isBridgeRoom("11111111-2222-3333-4444-555555555555"), true);
  assert.equal(isBridgeRoom("not-a-room"), false);
  assert.equal(isUsableLayer({ collection: { features: [{}] } }), true);
  assert.equal(isUsableLayer({ collection: { features: [{}] }, raster: {} }), false);
  assert.equal(isUsableLayer({ collection: { features: [{}] }, meta: { tiled: true } }), false);
  assert.deepEqual(bridgeFields([{ properties: { GEOID: "01", __rumb_color: "#fff", rate: 2 } }]), ["GEOID", "rate"]);
  assert.equal(guessJoinKey(["name", "FIPS", "val"]), "FIPS");
  assert.equal(uniqueLayerName("tracts", ["tracts", "tracts (2)"]), "tracts (3)");
});

test("joinBridgeTable preserves leading zeros and rejects blank, duplicate or unmatched keys", () => {
  const target = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", id: "01001", properties: { GEOID: "01001" }, geometry: { type: "Point", coordinates: [0, 0] } },
      { type: "Feature", id: "01003", properties: { GEOID: "01003" }, geometry: { type: "Point", coordinates: [1, 1] } },
    ],
  };
  const joined = joinBridgeTable([{ GEOID: "01001", gap: 4.2 }], "GEOID", target, "GEOID");
  assert.equal(joined.length, 1);
  assert.equal(joined[0].id, "01001");
  assert.equal(joined[0].properties.gap, 4.2);
  assert.throws(() => joinBridgeTable([{ GEOID: "", gap: 1 }], "GEOID", target, "GEOID"), /blank/i);
  assert.throws(() => joinBridgeTable([{ GEOID: "01001" }, { GEOID: "01001" }], "GEOID", target, "GEOID"), /Duplicate/);
  assert.throws(() => joinBridgeTable([{ GEOID: "99999" }], "GEOID", target, "GEOID"), /unmatched/);
});

test("validateBridgeGeometry and decodeBridgeParquet handle WKB and tables cleanly", async () => {
  const wkbPt = toWKB({ type: "Point", coordinates: [-90.1, 32.3] });
  const fakeRead = async () => [{ GEOID: "28049", score: 12.5, geometry: wkbPt }];
  const fc = await decodeBridgeParquet(new Uint8Array([1, 2, 3]), "geometry", { readObjects: fakeRead });
  assert.equal(fc.type, "FeatureCollection");
  assert.equal(fc.features.length, 1);
  assert.deepEqual(fc.features[0].geometry, { type: "Point", coordinates: [-90.1, 32.3] });
  assert.equal(fc.features[0].properties.score, 12.5);
  assert.equal("geometry" in fc.features[0].properties, false);
  const valid = validateBridgeGeometry(fc);
  assert.equal(valid[0].id, "28049");

  const tableRows = await decodeBridgeParquet(new Uint8Array([1, 2, 3]), "table", { readObjects: async () => [{ GEOID: "28049", v: 1 }] });
  assert.deepEqual(tableRows, [{ GEOID: "28049", v: 1 }]);
  await assert.rejects(
    () => decodeBridgeParquet(new Uint8Array([1, 2, 3]), "geometry", { readObjects: async () => [{ GEOID: "28049" }] }),
    /WKB geometry/,
  );
});

test("openBridgeChannel pairs peers, negotiates capabilities and routes requests", async () => {
  const bus = new Map();
  class FakeChannel {
    constructor(name) {
      this.name = name;
      if (!bus.has(name)) bus.set(name, new Set());
      bus.get(name).add(this);
    }
    postMessage(data) {
      for (const peer of bus.get(this.name) || []) {
        if (peer !== this) queueMicrotask(() => peer.onmessage?.({ data }));
      }
    }
    close() {
      bus.get(this.name)?.delete(this);
    }
  }
  const room = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  let mapOnline = false,
    denrOnline = false;
  const mapCh = openBridgeChannel(
    room,
    "map",
    async (action, v) => (action === "targets" ? { ok: true, v } : null),
    (on) => (mapOnline = on),
    { Channel: FakeChannel },
  );
  const denrCh = openBridgeChannel(
    room,
    "denr",
    async (action, v) => "got " + action + " " + v.name,
    (on) => (denrOnline = on),
    { Channel: FakeChannel },
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mapOnline, true);
  assert.equal(denrOnline, true);
  assert.equal(mapCh.peerCapabilities.parquet, BRIDGE_CAPABILITIES.parquet);
  assert.deepEqual(await denrCh.request("targets", 7), { ok: true, v: 7 });
  assert.equal(await mapCh.request("object", { name: "tracts" }), "got object tracts");
  mapCh.close();
  denrCh.close();
});

test("the scene kinds rumb offers over the bridge are ones it can add", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const sample = {
    image: { src: png },
    table: { columns: ["a"], rows: [[1]] },
    sketch: { src: png },
    html: { html: "<p>Hi</p>" },
  };
  const app = { state: { stories: [] }, store: { subscribe() {}, set: (patch) => Object.assign(app.state, patch) } };
  const bridge = createBridge(app);
  assert.deepEqual([...BRIDGE_CAPABILITIES.storyTypes], Object.keys(sample));
  for (const type of BRIDGE_CAPABILITIES.storyTypes) bridge.addStoryScene({ type, story: app.state.stories[0]?.id, title: type, ...sample[type] });
  assert.deepEqual(app.state.stories[0].scenes.map((s) => s.stage.type), Object.keys(sample));
  assert.throws(() => bridge.addStoryScene({ type: "html", html: "x".repeat(BRIDGE_CAPABILITIES.maxHtmlBytes + 1) }), /up to 2 MB/);
  assert.throws(() => bridge.addStoryScene({ type: "table", columns: [] }), /at least one column/);
});

test("decodeBridgeParquet decodes real Snappy Parquet table via hyparquet", async () => {
  const bytes = new Uint8Array(await readFile(new URL("../public/data/ms/tables/tracts-acs.parquet", import.meta.url)));
  const rows = await decodeBridgeParquet(bytes, "table", { readObjects });
  assert.equal(rows.length, 878);
  assert.equal(typeof rows[0].GEOID, "string");
});
