// Direct same-origin pairing with DENR (R workspace) over BroadcastChannel:
// opens or joins a session room, handles incoming targets/layer requests via
// app.bridge, and lets the user send the active layer (or selection) to DENR
// as a data frame or sf object using binary Parquet+WKB or JSON.
import { BRIDGE_CAPABILITIES } from "../core/bridge.js";
import { bridgeUrl, busyText, isBridgeRoom, openBridgeChannel, parseBridgeRoom, peerName, peerTakes } from "../core/bridge-channel.js";
import { $, h, options } from "../ui/dom.js";

let session = null;

/** What the paired tab is called: DENR, or scratchy. */
const nameOf = (caps) => peerName(caps, "DENR");

/** Connects rumb to a bridge room (or returns the existing session if already in that room). */
export function connectBridge(app, room = crypto.randomUUID(), onState = () => {}) {
  if (!isBridgeRoom(room)) throw new Error("Enter a valid bridge link or session id.");
  if (session && session.room === room) {
    session.listeners.add(onState);
    onState(session.channel.connected, session.channel.peerCapabilities);
    return session;
  }
  disconnectBridge();
  const listeners = new Set([onState]);
  const notifyState = (online, caps) => {
    for (const fn of listeners) fn(online, caps);
  };
  let paired = "DENR";
  const channel = openBridgeChannel(
    room,
    "map",
    async (action, payload) => {
      if (action === "targets") return app.bridge.targets();
      if (action === "stories") return app.bridge.stories();
      if (action === "story.add") {
        const res = app.bridge.addStoryScene(payload);
        app.notify(res.message);
        return res.message;
      }
      if (action === "layer") {
        const res = await app.bridge.putLayer(payload);
        app.notify(res.message);
        return res.message;
      }
      throw new Error("Unknown map action.");
    },
    (online, caps) => {
      if (online) paired = nameOf(caps);
      app.notify(online ? "Connected to " + paired + "." : paired + " disconnected.");
      notifyState(online, caps);
    },
    { capabilities: BRIDGE_CAPABILITIES, onBusy: () => notifyState(channel.connected, channel.peerCapabilities) },
  );
  session = { room, channel, listeners };
  return session;
}

export function disconnectBridge() {
  if (!session) return;
  const old = session;
  session = null;
  old.channel.close();
}

export function activeBridge() {
  return session;
}

/** Opens the Connect to DENR dialog (pairing controls + Send to DENR form). */
export function openBridge(app) {
  if (app.viewer) return;
  const active = session || connectBridge(app);
  const dialog = $("dialog");
  const statusEl = h("p", { class: "subtle", role: "status" });
  const linkBtn = h("a", {
    class: "primary",
    href: bridgeUrl("denr", active.room),
    target: "_blank",
    rel: "noopener",
    text: "Open DENR connected",
  });
  const copyBtn = h("button", {
    class: "plain-btn",
    type: "button",
    text: "Copy pairing link",
    onclick: async () => {
      const url = bridgeUrl("denr", active.room);
      try {
        await navigator.clipboard.writeText(url);
        app.notify("Copied DENR pairing link.");
      } catch {
        window.prompt("Copy this link into your DENR tab:", url);
      }
    },
  });
  const disconnectBtn = h("button", {
    class: "plain-btn",
    type: "button",
    text: "Disconnect",
    onclick: () => {
      disconnectBridge();
      dialog.close();
      app.notify("Disconnected from DENR.");
    },
  });
  const joinInput = h("input", {
    type: "text",
    id: "bridge-room-input",
    placeholder: "Paste a link or session id from DENR…",
    autocomplete: "off",
    spellcheck: "false",
  });
  const joinBtn = h("button", {
    class: "plain-btn",
    type: "button",
    text: "Join",
    onclick: () => {
      const room = parseBridgeRoom(joinInput.value);
      if (!room) return app.notify("Paste a valid ?bridge= link or session id from DENR.", { error: true });
      connectBridge(app, room);
      openBridge(app);
    },
  });

  // Send-to-DENR form (active when paired and current layer is usable).
  const info = app.bridge.info();
  const choices = [["all", "All " + info.featureCount.toLocaleString() + " features"]];
  if (info.selectionCount) choices.unshift(["selected", info.selectionCount.toLocaleString() + " selected"]);
  const scope = h("select", { id: "bridge-scope" }, options(choices, info.selectionCount ? "selected" : "all"));

  const format = h(
    "select",
    { id: "bridge-format" },
    options(
      [
        ["table", "Data frame · attributes only"],
        ["geometry", "sf object · attributes and geometry"],
      ],
      "table",
    ),
  );
  const transport = h(
    "select",
    { id: "bridge-transport" },
    options(
      [
        ["auto", "Automatic (Parquet when ready)"],
        ["parquet", "Binary Parquet + WKB"],
        ["json", "JSON / GeoJSON"],
      ],
      "auto",
    ),
  );
  const defaultName =
    "rumb_" +
    (info.activeLayerName || "layer")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/_+$/, "");
  const nameInput = h("input", { id: "bridge-object-name", type: "text", value: defaultName, required: true });
  const sendNote = h("p", { class: "subtle", role: "status" });
  const sendBtn = h("button", { class: "primary", id: "bridge-send", type: "submit", text: "Send to DENR" });

  function syncState(online, caps) {
    const takesLayers = peerTakes(caps, "object");
    const { busy } = active.channel;
    statusEl.textContent = !online
      ? busy
        ? busyText(busy)
        : "Waiting for a DENR tab in this browser profile. Open DENR connected or paste the link into DENR."
      : takesLayers
        ? nameOf(caps) + " connected" + (caps?.parquet ? " · binary Parquet ready" : " · JSON mode")
        : nameOf(caps) + " connected. It can add scenes to your stories.";
    sendBtn.disabled = !online || !info.usable || !takesLayers;
    if (online && !takesLayers) sendNote.textContent = nameOf(caps) + " can't take layers. Connect to DENR to send one.";
    else if (!info.usable) sendNote.textContent = "Choose a loaded vector layer to send features to DENR.";
    else sendNote.textContent = "Active layer: " + info.activeLayerName + ". Existing R objects are never overwritten.";
  }

  const form = h(
    "form",
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!session?.channel.connected) return;
        if (!/^[A-Za-z][A-Za-z0-9._]*$/.test(nameInput.value)) {
          sendNote.textContent = "Use an R name starting with a letter (letters, digits, dots or underscores).";
          return;
        }
        sendBtn.disabled = true;
        sendNote.textContent = "Preparing layer and sending to DENR…";
        try {
          const payload = await app.bridge.exportLayer({
            selected: scope.value === "selected",
            format: format.value,
            transport: transport.value,
            peerParquet: !!session.channel.peerCapabilities?.parquet,
          });
          const receipt = await session.channel.request("object", { ...payload, name: nameInput.value });
          app.notify(receipt);
          dialog.close();
        } catch (err) {
          sendNote.textContent = err.message || String(err);
          sendBtn.disabled = !session?.channel.connected;
        }
      },
    },
    h("h3", { text: "Send active layer to DENR" }),
    h("label", { for: "bridge-scope", text: "Features" }),
    scope,
    h("label", { for: "bridge-format", text: "Send as" }),
    format,
    h("label", { for: "bridge-transport", text: "Transfer format" }),
    transport,
    h("label", { for: "bridge-object-name", text: "R object name" }),
    nameInput,
    sendNote,
    h("div", { class: "actions" }, sendBtn),
  );

  const onUpdate = (online, caps) => syncState(online, caps);
  active.listeners.add(onUpdate);
  syncState(active.channel.connected, active.channel.peerCapabilities);
  dialog.addEventListener("close", () => active.listeners.delete(onUpdate), { once: true });

  $("dialog-content").replaceChildren(
    h(
      "div",
      { class: "dialog-body" },
      h("h2", { text: "Connect to DENR" }),
      h("p", {
        text: "Pair this RUMB tab directly with a DENR R workspace tab on your device. Data frames and sf geometries travel in-browser over BroadcastChannel (no server).",
      }),
      statusEl,
      h("div", { class: "actions" }, linkBtn, copyBtn, disconnectBtn),
      h(
        "details",
        { class: "look" },
        h("summary", { text: "Join an existing DENR session" }),
        h("div", { class: "two-fields" }, joinInput, joinBtn),
      ),
      form,
    ),
  );
  if (!dialog.open) dialog.showModal();
}
