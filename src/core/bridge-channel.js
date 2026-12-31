// The pairing protocol between two tabs of the same browser: rumb, DENR, Story
// Studio and scratchy, all published on one origin. No imports and no DOM.
//
// This is the only copy to edit. The other apps vendor this file as it is:
//   denr          npm run sync-bridge   (vendor/rumb/bridge-channel.js)
//   story-studio  npm run sync-core     (src/core/bridge-channel.js)
//   scratchy      npm run sync-bridge   (srcjs/src/workspace/bridge/channel.js)
// They update on their own schedules, so a change must keep working with the
// version before it: add optional fields, and never change what one means.
//
// Two tabs share a room, a random UUID passed as ?bridge=<room>. One takes the
// side "map" (it receives layers and story scenes: rumb, Story Studio), the
// other "denr" (it sends them: DENR, scratchy). hello and ack carry each side's
// capabilities; then either side may send a request and gets one reply.
//
// A pair stays a pair. A third tab's hello makes the paired tab ask its peer
// whether it is still there: if it answers, the third tab hears `busy`, with
// both apps' names; if not (it crashed, or its tab sleeps), the third takes its
// place. A version from before `busy` ignores it.

export const BRIDGE_VERSION = 1;
export const BRIDGE_CHANNEL_PREFIX = "rumb-denr-v1-";
export const BRIDGE_MAX_FEATURES = 50000;
export const BRIDGE_MAX_JSON_BYTES = 32 * 1024 * 1024;
export const BRIDGE_MAX_PARQUET_BYTES = 128 * 1024 * 1024;

/** How long a silent peer, or a request without a reply, is waited for. */
const PATIENCE = 150000;
const HELLO_EVERY = 7000;
/** How long the peer has to answer when another tab asks for its place. */
const CHECK = 3000;

/* ---------- rooms and links ---------- */

/** True when `room` is a valid lowercase UUID pairing key. */
export const isBridgeRoom = (room) => typeof room === "string" && /^[a-f0-9-]{36}$/.test(room);

/** The room in a pasted id or ?bridge=<room> link, or null. */
export function parseBridgeRoom(input) {
  const s = String(input || "").trim();
  if (isBridgeRoom(s)) return s;
  try {
    const q = new URL(s).searchParams.get("bridge");
    if (isBridgeRoom(q)) return q;
  } catch {}
  const m = /[?&]bridge=([a-f0-9-]{36})\b/.exec(s);
  return m ? m[1] : null;
}

/** The link that opens a neighbouring app (its folder's name) in this room. */
export function bridgeUrl(app, room, base = location.href) {
  const u = new URL("../" + app + "/", base);
  u.searchParams.set("bridge", room);
  return u.href;
}

/* ---------- what the other side is and takes ---------- */

/** The peer's name for messages. One from before names were sent is `fallback`. */
export const peerName = (caps, fallback) => (typeof caps?.app === "string" && caps.app.trim().slice(0, 40)) || fallback;

/** Whether the peer answers `action`. One from before the list is asked as before. */
export const peerTakes = (caps, action) => !Array.isArray(caps?.actions) || caps.actions.includes(action);

/** What to say when the tab at the other end is paired already (see `onBusy`). */
export const busyText = ({ app, peer, same }) =>
  app + " is paired with " + (same ? "another " + peer + " tab. Disconnect that tab first." : peer + ". Disconnect " + peer + " first.");

/* ---------- transfer limits ---------- */

export function checkedRows(n) {
  if (!n) throw new Error("There are no features or rows to transfer.");
  if (n > BRIDGE_MAX_FEATURES) throw new Error("Choose a subset of up to 50,000 rows.");
}

export function checkedBytes(n, parquet = false) {
  const limit = parquet ? BRIDGE_MAX_PARQUET_BYTES : BRIDGE_MAX_JSON_BYTES;
  if (n > limit)
    throw new Error(
      "Choose fewer features or fields. One " + (parquet ? "Parquet" : "JSON") + " transfer can carry up to " + Math.round(limit / 1048576) + " MiB.",
    );
}

/** The column most likely to identify a place, or null. */
export function guessJoinKey(fields) {
  return (
    fields.find((k) => /^(geoid|fips)$/i.test(k)) ||
    fields.find((k) => /^(id|tract_id|county_id)$/i.test(k)) ||
    fields[0] ||
    null
  );
}

/* ---------- sending to stories ---------- */

/** Picture scenes a story takes: a PNG, JPEG, WebP or SVG data URL. */
const IMAGE_SRC = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

const megabytes = (n) => (n / 1048576).toFixed(1);
const wholeMegabytes = (n) => Math.floor(n / 1048576);

/** The scene kinds a peer accepts; one from before the list takes pictures. */
export const storyTypes = (caps) => (!caps?.story ? [] : Array.isArray(caps.storyTypes) ? caps.storyTypes : ["image"]);

/** The option list for the peer's stories, newest last, then "New story…". */
export const storyOptions = (list = []) => [
  ...list.map((s) => [s.id, s.title + " (" + s.scenes + " scene" + (s.scenes === 1 ? "" : "s") + ")"]),
  ["", "New story…"],
];

/**
 * The `story.add` request for a scene from `source` (the sending app's name).
 * `story` is one of the peer's story ids, or empty for a new story titled
 * `storyTitle`. `type` is image or sketch (`src`, a picture's data URL), table
 * (`columns`, `rows`) or html (`html`). Throws when the peer would not take it.
 */
export function storyScenePayload(scene = {}, caps = {}) {
  const { type = "image", source = "DENR", story, storyTitle, title, narrative, alt, src, html, columns, rows } = scene;
  const clean = (v) => String(v ?? "").trim();
  const to = peerName(caps, "RUMB");
  const request = {
    type,
    story: clean(story),
    storyTitle: clean(storyTitle) || "From " + source,
    title: clean(title),
    narrative: String(narrative ?? ""),
    source,
  };
  if (type === "table") {
    if (!columns?.length || !rows?.length) throw new Error("This table has no rows or columns to send.");
    return { ...request, columns, rows };
  }
  if (type === "html") {
    if (typeof html !== "string" || !html.trim()) throw new Error("This page is empty.");
    if (caps.maxHtmlBytes && html.length > caps.maxHtmlBytes)
      throw new Error(
        `This report is ${megabytes(html.length)} MB; ${to} takes HTML up to ${wholeMegabytes(caps.maxHtmlBytes)} MB. Render it with fewer or smaller plots, or send the plots one at a time.`,
      );
    return { ...request, alt: clean(alt), html };
  }
  if (typeof src !== "string" || !IMAGE_SRC.test(src)) throw new Error("Only a PNG, JPEG, WebP or SVG picture can go into a story.");
  if (caps.maxImageBytes && src.length > caps.maxImageBytes)
    throw new Error(
      `This ${type === "sketch" ? "drawing" : "plot"} is ${megabytes(src.length)} MB; ${to} takes pictures up to ${wholeMegabytes(caps.maxImageBytes)} MB. ` +
        (type === "sketch" ? "Take out some of its images" : "Draw it smaller") +
        " and send it again.",
    );
  return { ...request, alt: clean(alt), src };
}

/* ---------- the channel ---------- */

/**
 * Joins `room` as `side` ("map" or "denr") and pairs with the first tab on the
 * other side. `receive(action, value)` answers the peer's requests, one at a
 * time; `onChange(online, capabilities)` hears when the peer comes and goes.
 * `capabilities` is what this app tells the peer about itself: its name (`app`),
 * the `actions` it answers, and whatever those need. `onBusy(who)` hears that the
 * other side is paired with another tab (`who` for busyText), and null once that
 * is over.
 */
export function openBridgeChannel(
  room,
  side,
  receive,
  onChange = () => {},
  { Channel = globalThis.BroadcastChannel, capabilities = {}, onBusy = () => {} } = {},
) {
  if (!isBridgeRoom(room)) throw new Error("Open a fresh bridge link.");
  if (typeof Channel !== "function") throw new Error("This browser does not support BroadcastChannel.");
  const ch = new Channel(BRIDGE_CHANNEL_PREFIX + room);
  const id = crypto.randomUUID();
  const own = { version: BRIDGE_VERSION, ...capabilities };
  const fallback = side === "map" ? "DENR" : "RUMB",
    self = side === "map" ? "RUMB" : "DENR";
  let peer = null,
    peerCaps = {},
    lastSeen = 0,
    working = false,
    checking = null,
    busy = null,
    quiet = 0;
  const pending = new Map();
  // Tabs that said hello while this one was paired, by id.
  const callers = new Map();
  const post = (type, rest = {}) => ch.postMessage({ type, side, id, ...rest });
  function disconnect() {
    const was = !!peer;
    const name = peerName(peerCaps, fallback);
    peer = null;
    peerCaps = {};
    for (const wait of pending.values()) wait.reject(new Error("The " + name + " tab disconnected. Check it before sending again."));
    pending.clear();
    if (was) onChange(false, peerCaps);
  }
  function hello() {
    if (peer && Date.now() - lastSeen > PATIENCE && !pending.size && !working) disconnect();
    // The busy tab repeats itself while this one asks; silence means it has gone.
    if (busy && ++quiet > 2) hearBusy(null);
    post("hello", { to: peer, capabilities: own });
  }
  function hearBusy(who) {
    const changed = busy?.app !== who?.app || busy?.peer !== who?.peer;
    busy = who;
    quiet = 0;
    if (changed) onBusy(busy);
  }
  /** Pairs with the tab that sent `m` (a hello or an ack), or hears from it again. */
  function meet(m) {
    lastSeen = Date.now();
    if (m.capabilities && typeof m.capabilities === "object") peerCaps = m.capabilities;
    const met = !peer;
    peer = m.id;
    // Answer first: onChange may send a request at once, and the other side
    // drops one that comes before it knows its peer.
    if (m.type === "hello") post("ack", { to: peer, capabilities: own });
    if (!met) return;
    hearBusy(null);
    onChange(true, peerCaps);
  }
  /** Answers the tabs waiting for the peer's place: the first gets it if it is `free`, the others hear who has it. */
  function settle(free) {
    clearTimeout(checking);
    checking = null;
    const waiting = [...callers.values()];
    callers.clear();
    if (free && waiting.length) {
      // A peer that only slept learns that it was replaced.
      if (peer) post("bye", { to: peer });
      disconnect();
      meet(waiting.shift());
    }
    for (const m of waiting) post("busy", { to: m.id, app: own.app, peer: peerName(peerCaps, fallback) });
  }
  /** A message from a tab that is not the peer, while there is one. */
  function heardOther(m) {
    if (m.type === "bye") return callers.delete(m.id);
    // It takes this tab for its peer: two tabs answered one hello, or it slept while another took its place.
    if (m.to) return m.type === "busy" || m.type === "reply" || post("bye", { to: m.id });
    if (m.type !== "hello") return;
    callers.set(m.id, m);
    if (checking) return;
    // During a transfer the peer keeps its place: it may be too occupied to answer.
    checking = setTimeout(() => settle(!pending.size && !working), CHECK);
    post("hello", { to: peer, capabilities: own });
  }
  ch.onmessage = async ({ data: m }) => {
    if (!m || m.side !== (side === "map" ? "denr" : "map") || (m.to && m.to !== id)) return;
    if (peer && peer !== m.id) return void heardOther(m);
    if (m.type === "busy") {
      disconnect();
      const holder = peerName({ app: m.peer }, self);
      return hearBusy({ app: peerName(m, fallback), peer: holder, same: holder === peerName(own, self) });
    }
    if (peer && m.type === "bye") {
      disconnect();
      return settle(true);
    }
    if (checking) settle(false);
    if (m.type === "hello" || m.type === "ack") return meet(m);
    if (!peer) return;
    lastSeen = Date.now();
    if (m.type === "reply") {
      const wait = pending.get(m.req);
      if (wait) {
        pending.delete(m.req);
        m.error ? wait.reject(new Error(m.error)) : wait.resolve(m.value);
      }
      return;
    }
    if (m.type !== "request") return;
    const reply = (rest) => post("reply", { to: m.id, req: m.req, ...rest });
    if (working) return reply({ error: "Another transfer is running. Try again when it finishes." });
    working = true;
    try {
      reply({ value: await receive(m.action, m.value) });
    } catch (e) {
      reply({ error: e.message || String(e) });
    } finally {
      working = false;
    }
  };
  const timer = setInterval(hello, HELLO_EVERY);
  const onHide = () => close();
  function close() {
    clearInterval(timer);
    clearTimeout(checking);
    try {
      post("bye", { to: peer });
      ch.close();
    } catch {}
    disconnect();
    globalThis.removeEventListener?.("pagehide", onHide);
  }
  globalThis.addEventListener?.("pagehide", onHide);
  hello();
  return {
    room,
    close,
    get connected() {
      return !!peer;
    },
    get peerCapabilities() {
      return peerCaps;
    },
    /** Who has the other side's place, for busyText, or null. */
    get busy() {
      return busy;
    },
    request(action, value) {
      if (!peer) return Promise.reject(new Error("The other tab is disconnected. Open both in the same browser and connect them."));
      const name = peerName(peerCaps, fallback);
      const req = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(req);
          reject(new Error("The transfer timed out. Check " + name + " before sending again."));
        }, PATIENCE);
        pending.set(req, {
          resolve: (v) => (clearTimeout(timeout), resolve(v)),
          reject: (e) => (clearTimeout(timeout), reject(e)),
        });
        try {
          post("request", { to: peer, req, action, value });
        } catch (e) {
          clearTimeout(timeout);
          pending.delete(req);
          reject(e);
        }
      });
    },
  };
}
