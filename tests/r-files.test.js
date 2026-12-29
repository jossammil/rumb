import test from "node:test";
import assert from "node:assert/strict";
import { LayerFiles, geojsonBlob, mountBlob } from "../src/r/files.js";

const point = (i) => ({ type: "Feature", id: "f" + i, geometry: { type: "Point", coordinates: [i, i] }, properties: { n: i, __rumb_color: "red" } });
const collection = (n) => ({ type: "FeatureCollection", features: Array.from({ length: n }, (_, i) => point(i)) });

test("a layer becomes the same GeoJSON however it is sliced, without rumb's own fields", async () => {
  let clock = 0,
    pauses = 0;
  // Every feature takes 5 ms on this clock: a pause after every third.
  const blob = await geojsonBlob(collection(10), { slice: 12, now: () => (clock += 5), pause: async () => void pauses++ });
  const read = JSON.parse(await blob.text());
  assert.equal(read.features.length, 10);
  assert.deepEqual(read.features[9], { type: "Feature", id: "f9", geometry: { type: "Point", coordinates: [9, 9] }, properties: { n: 9 } });
  assert.ok(pauses >= 2, pauses + " pauses");
  assert.deepEqual(JSON.parse(await (await geojsonBlob(collection(1))).text()).features.length, 1);
  assert.deepEqual(JSON.parse(await (await geojsonBlob({ features: [] })).text()), { type: "FeatureCollection", features: [] });
});

/** webR's file system, as far as these use it. */
function fakeWebR() {
  const calls = [],
    mounted = new Map(),
    files = new Map();
  const FS = {
    async writeFile(path, bytes) {
      files.set(path, new TextDecoder().decode(bytes));
    },
    async unlink(path) {
      if (!files.delete(path)) throw new Error("no such file");
    },
    async mkdir(path) {
      calls.push("mkdir " + path);
    },
    async unmount(path) {
      if (!mounted.delete(path)) throw new Error("not mounted");
      calls.push("unmount " + path);
    },
    async mount(type, { packages }, path) {
      const [{ blob, metadata }] = packages;
      assert.equal(metadata.files[0].end, blob.size);
      mounted.set(path + metadata.files[0].filename, blob);
      mounted.set(path, true);
      calls.push("mount " + path);
    },
  };
  return { webR: { FS }, calls, files, read: async (path) => JSON.parse(await mounted.get(path).text()) };
}

test("mounting again replaces the file", async () => {
  const { webR, calls } = fakeWebR();
  await mountBlob(webR, "/tmp/a", "x.txt", new Blob(["one"]));
  await mountBlob(webR, "/tmp/a", "x.txt", new Blob(["two"]));
  assert.deepEqual(calls, ["mkdir /tmp/a", "mount /tmp/a", "unmount /tmp/a", "mount /tmp/a"]);
});

test("layers go to R only once a script asks for one, and again only when they change", async () => {
  const { webR, calls, files, read } = fakeWebR();
  const layer = { id: "tracts", name: "Tracts", collection: collection(3) };
  const layers = new LayerFiles(webR);
  await layers.sync([layer], "1 + 1; rumb_layers()");
  assert.equal(JSON.parse(files.get("/tmp/rumb/manifest.json"))[0].features, 3);
  assert.deepEqual(calls, []);
  await layers.sync([layer], 'x <- rumb_layer("Tracts")');
  assert.equal((await read("/tmp/rumb/tracts/layer.geojson")).features.length, 3);
  await layers.sync([layer], "nrow(x)");
  assert.deepEqual(calls, ["mkdir /tmp/rumb/tracts", "mount /tmp/rumb/tracts"]);
  // An edited layer goes again, even when this run's code doesn't name the helper.
  await layers.sync([{ ...layer, collection: collection(4) }], "my_function()");
  assert.equal((await read("/tmp/rumb/tracts/layer.geojson")).features.length, 4);
});

test("a script that reaches rumb_layer() without naming it gets the layers on its next run", async () => {
  const { webR, calls, files } = fakeWebR();
  const layers = new LayerFiles(webR),
    list = [{ id: "a", name: "A", collection: collection(1) }];
  await layers.sync(list, 'source("mine.R")');
  await layers.afterRun();
  await layers.sync(list, 'source("mine.R")');
  assert.deepEqual(calls, []);
  files.set("/tmp/rumb/layers-asked", ""); // what prelude.R leaves
  await layers.afterRun();
  assert.equal(files.has("/tmp/rumb/layers-asked"), false);
  await layers.sync(list, 'source("mine.R")');
  assert.deepEqual(calls, ["mkdir /tmp/rumb/a", "mount /tmp/rumb/a"]);
});
