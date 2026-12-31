import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  bridgeUrl,
  busyText,
  guessJoinKey,
  isBridgeRoom,
  openBridgeChannel,
  parseBridgeRoom,
  peerName,
  peerTakes,
  storyOptions,
  storyScenePayload,
  storyTypes,
} from "../src/core/bridge-channel.js";
import { BRIDGE_CAPABILITIES } from "../src/core/bridge.js";

const ROOM = "11111111-2222-3333-4444-555555555555";
const realTimeout = setTimeout;
const soon = () => new Promise((r) => realTimeout(r, 20));

/**
 * BroadcastChannel within this test. `silence(n)` stops the nth tab opened (from
 * 0) as a crash or a sleeping tab would; `wake(n)` lets it hear what it missed.
 */
function fakeChannels() {
  const bus = new Map(),
    opened = [];
  return class FakeChannel {
    static silence = (n) => (opened[n].missed = []);
    static wake(n) {
      const { missed } = opened[n];
      opened[n].missed = null;
      for (const data of missed) opened[n].onmessage?.({ data });
    }
    static last = () => opened.length - 1;
    missed = null;
    constructor(name) {
      this.name = name;
      opened.push(this);
      if (!bus.has(name)) bus.set(name, new Set());
      bus.get(name).add(this);
    }
    postMessage(data) {
      if (this.missed) return;
      for (const peer of bus.get(this.name))
        if (peer !== this) queueMicrotask(() => (peer.missed ? peer.missed.push(data) : peer.onmessage?.({ data })));
    }
    close() {
      bus.get(this.name).delete(this);
    }
  };
}

test("the shared bridge file stands alone, so other apps can copy it", async () => {
  const source = await readFile(new URL("../src/core/bridge-channel.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\b|\bimport\(|^export .* from /m);
});

test("rooms are read from ids and links, and links open a neighbouring app", () => {
  assert.equal(isBridgeRoom(ROOM), true);
  assert.equal(isBridgeRoom("nope"), false);
  assert.equal(parseBridgeRoom(" " + ROOM + " "), ROOM);
  assert.equal(parseBridgeRoom("https://example.org/denr/?bridge=" + ROOM), ROOM);
  assert.equal(parseBridgeRoom("denr/?x=1&bridge=" + ROOM), ROOM);
  assert.equal(parseBridgeRoom("https://example.org/denr/"), null);
  assert.equal(bridgeUrl("denr", ROOM, "https://example.org/rumb/?place=x#map"), "https://example.org/denr/?bridge=" + ROOM);
  assert.equal(bridgeUrl("story-studio", ROOM, "https://example.org/denr/index.html"), "https://example.org/story-studio/?bridge=" + ROOM);
  assert.equal(guessJoinKey(["name", "GEOID", "x"]), "GEOID");
  assert.equal(guessJoinKey([]), null);
});

test("two tabs pair, learn what the other takes, and answer requests", async () => {
  const Channel = fakeChannels();
  const seen = { map: [], denr: [] };
  const map = openBridgeChannel(ROOM, "map", async (action, v) => (action === "targets" ? { ok: true, v } : null), (...a) => seen.map.push(a), {
    Channel,
    capabilities: BRIDGE_CAPABILITIES,
  });
  const denr = openBridgeChannel(ROOM, "denr", async (action, v) => "got " + action + " " + v.name, (...a) => seen.denr.push(a), {
    Channel,
    capabilities: { app: "scratchy", actions: [] },
  });
  await soon();
  assert.ok(map.connected && denr.connected);
  assert.deepEqual(denr.peerCapabilities, BRIDGE_CAPABILITIES);
  assert.deepEqual(map.peerCapabilities, { version: 1, app: "scratchy", actions: [] });
  assert.deepEqual(await denr.request("targets", 7), { ok: true, v: 7 });
  assert.equal(await map.request("object", { name: "tracts" }), "got object tracts");
  // A third tab in the room is not heard: a pair stays a pair.
  const late = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel });
  await soon();
  assert.equal(late.connected, false);
  late.close();
  denr.close();
  await soon();
  assert.equal(map.connected, false);
  assert.deepEqual(seen.map.map(([online]) => online), [true, false]);
  await assert.rejects(map.request("object"), /disconnected/);
  map.close();
});

test("a new tab takes the place of one that is gone, in seconds and not minutes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const Channel = fakeChannels();
  const seen = [];
  const map = openBridgeChannel(ROOM, "map", async (action) => "here are the " + action, (online, caps) => seen.push([online, caps.app]), { Channel });
  const first = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel, capabilities: { app: "scratchy" } });
  await soon();
  Channel.silence(1);
  const next = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel, capabilities: { app: "DENR" } });
  await soon();
  t.mock.timers.tick(2900);
  await soon();
  assert.equal(next.connected, false, "the first tab has 3 seconds to answer");
  t.mock.timers.tick(200);
  await soon();
  assert.equal(next.connected, true);
  assert.equal(await next.request("stories"), "here are the stories");
  assert.deepEqual(seen, [[true, "scratchy"], [false, undefined], [true, "DENR"]]);
  // The first wakes up: it was told, so it does not think it is still paired.
  Channel.wake(1);
  await soon();
  assert.equal(first.connected, false);
  for (const c of [map, first, next]) c.close();
});

test("a tab that is there keeps its place, and the new one hears who has it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const Channel = fakeChannels();
  const heard = [];
  let finish;
  const map = openBridgeChannel(ROOM, "map", () => new Promise((r) => (finish = r)), () => {}, { Channel, capabilities: { app: "Story Studio" } });
  const denr = openBridgeChannel(ROOM, "denr", async () => "ok", () => {}, { Channel, capabilities: { app: "DENR" } });
  await soon();
  const late = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel, capabilities: { app: "scratchy" }, onBusy: (who) => heard.push(who) });
  await soon();
  assert.equal(late.connected, false);
  assert.deepEqual(heard, [{ app: "Story Studio", peer: "DENR", same: false }]);
  assert.equal(busyText(late.busy), "Story Studio is paired with DENR. Disconnect DENR first.");
  assert.equal(await map.request("object"), "ok", "the pair still works");
  // The holder leaves: the next hello pairs, and nothing is busy any more.
  denr.close();
  await soon();
  const again = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel });
  await soon();
  assert.equal(again.connected, true);

  // A transfer keeps the place even when its tab does not answer.
  again.request("story.add", {}).catch(() => {});
  await soon();
  Channel.silence(Channel.last());
  const eager = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel });
  await soon();
  t.mock.timers.tick(3100);
  await soon();
  assert.equal(eager.connected, false);
  assert.equal(busyText(eager.busy), "Story Studio is paired with another DENR tab. Disconnect that tab first.");
  finish("done");
  for (const c of [map, late, again, eager]) c.close();
});

test("two tabs that answer one hello do not both believe they are paired", async () => {
  const Channel = fakeChannels();
  const one = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel });
  const two = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel });
  await soon();
  const map = openBridgeChannel(ROOM, "map", async () => null, () => {}, { Channel });
  await soon();
  assert.equal(map.connected, true);
  assert.equal([one, two].filter((c) => c.connected).length, 1);
  for (const c of [one, two, map]) c.close();
});

test("a request sent the moment the tabs pair is answered, whichever opened first", async () => {
  for (const first of ["map", "denr"]) {
    const Channel = fakeChannels();
    let answer;
    const open = {
      map: () => openBridgeChannel(ROOM, "map", async (action) => "here are the " + action, () => {}, { Channel }),
      denr: () => {
        const ch = openBridgeChannel(ROOM, "denr", async () => null, (online) => online && (answer = ch.request("stories")), { Channel });
        return ch;
      },
    };
    const one = open[first]();
    await soon();
    const two = open[first === "map" ? "denr" : "map"]();
    await soon();
    const got = await Promise.race([answer, soon().then(() => "no answer")]);
    answer.catch(() => {});
    one.close();
    two.close();
    assert.equal(got, "here are the stories", first + " opened first");
  }
});

test("a request fails with the peer's reason, and with its name when it leaves", async () => {
  const Channel = fakeChannels();
  let hold;
  const map = openBridgeChannel(
    ROOM,
    "map",
    (action) => (action === "wait" ? new Promise((r) => (hold = r)) : Promise.reject(new Error("No such story."))),
    () => {},
    { Channel, capabilities: { app: "Story Studio" } },
  );
  const denr = openBridgeChannel(ROOM, "denr", async () => null, () => {}, { Channel });
  await soon();
  await assert.rejects(denr.request("story.add", {}), /No such story/);
  const waiting = denr.request("wait");
  await soon();
  await assert.rejects(denr.request("stories"), /Another transfer is running/);
  map.close();
  await assert.rejects(waiting, /Story Studio tab disconnected/);
  hold();
  denr.close();
});

test("a peer from before names and actions were sent is treated as it was", () => {
  // What the published denr and rumb send today.
  const denr = { version: 1, parquet: true },
    rumb = { version: 1, parquet: true, story: true, maxImageBytes: 8 * 1048576 };
  assert.equal(peerName(denr, "DENR"), "DENR");
  assert.ok(peerTakes(denr, "object") && peerTakes(rumb, "layer"));
  assert.deepEqual(storyTypes(rumb), ["image"]);
  assert.deepEqual(storyTypes(denr), []);
  assert.deepEqual(storyTypes(), []);
  assert.deepEqual(storyTypes(BRIDGE_CAPABILITIES), ["image", "table", "sketch", "html"]);
  const studio = { app: "Story Studio", actions: ["stories", "story.add"] };
  assert.equal(peerName(studio, "RUMB"), "Story Studio");
  assert.equal(peerTakes(studio, "layer"), false);
  assert.equal(peerTakes(studio, "story.add"), true);
});

test("a story request says who sent it, and is refused before sending when it can't be taken", () => {
  const src = "data:image/png;base64,iVBORw0KGgo=";
  assert.deepEqual(storyScenePayload({ story: " story2 ", storyTitle: " ", title: " Rates ", narrative: "From **R**.\n", alt: " Bars ", src }), {
    type: "image", story: "story2", storyTitle: "From DENR", title: "Rates", narrative: "From **R**.\n", alt: "Bars", src, source: "DENR",
  });
  assert.equal(storyScenePayload({ type: "sketch", source: "scratchy", src }).storyTitle, "From scratchy");
  assert.deepEqual(storyScenePayload({ type: "table", story: "story1", title: "mtcars", alt: "not sent", columns: ["cyl"], rows: [[4]] }), {
    type: "table", story: "story1", storyTitle: "From DENR", title: "mtcars", narrative: "", source: "DENR", columns: ["cyl"], rows: [[4]],
  });
  assert.equal(storyScenePayload({ type: "html", html: "<p>Hi</p>", alt: " A page " }, { maxHtmlBytes: 100 }).alt, "A page");
  for (const bad of ["https://example.com/plot.png", "data:text/html;base64,PGI+", undefined])
    assert.throws(() => storyScenePayload({ src: bad }), /PNG, JPEG, WebP or SVG/);
  assert.throws(() => storyScenePayload({ type: "table", columns: ["cyl"], rows: [] }), /no rows or columns/);
  assert.throws(() => storyScenePayload({ type: "html", html: " " }), /empty/);
  assert.throws(() => storyScenePayload({ src }, { maxImageBytes: 10 }), /This plot is .* RUMB takes pictures up to/);
  assert.throws(() => storyScenePayload({ type: "sketch", src }, { app: "Story Studio", maxImageBytes: 10 }), /This drawing is .* Story Studio takes pictures/);
  assert.throws(
    () => storyScenePayload({ type: "html", html: "x".repeat(3 * 1048576) }, { maxHtmlBytes: 2 * 1048576 }),
    /3\.0 MB; RUMB takes HTML up to 2 MB/,
  );
});

test("the stories to choose from end with a new one", () => {
  assert.deepEqual(
    storyOptions([{ id: "story1", title: "Coast", scenes: 1 }, { id: "story2", title: "Rates", scenes: 3 }]),
    [["story1", "Coast (1 scene)"], ["story2", "Rates (3 scenes)"], ["", "New story…"]],
  );
  assert.deepEqual(storyOptions(), [["", "New story…"]]);
});
