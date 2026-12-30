import { DurableObject } from "cloudflare:workers";

const MAX_QUEUE_LENGTH = 500;
const EMPTY_ROOM_TTL_MS = 30 * 60 * 1000;

function sanitizeTrack(raw, fallbackAddedBy = "") {
  if (!raw || raw.id == null) return null;
  const id = String(raw.id).trim();
  if (!id) return null;
  const out = {
    id,
    title: String(raw.title || "Unknown").slice(0, 240),
    artist: String(raw.artist || "").slice(0, 200),
    album: String(raw.album || "").slice(0, 200),
    duration: Number.isFinite(Number(raw.duration)) ? Math.max(0, Number(raw.duration)) : 0,
  };
  if (raw.suffix) out.suffix = String(raw.suffix).slice(0, 24);
  if (raw.coverUrl) out.coverUrl = String(raw.coverUrl).slice(0, 600);
  if (raw.streamUrl) out.streamUrl = String(raw.streamUrl).slice(0, 600);
  const addedBy = String(raw.addedBy || fallbackAddedBy || "").trim().slice(0, 40);
  if (addedBy) out.addedBy = addedBy;
  return out;
}

function sanitizeQueue(rawQueue, fallbackAddedBy = "") {
  if (!Array.isArray(rawQueue)) return [];
  const list = [];
  for (let i = 0; i < rawQueue.length && list.length < MAX_QUEUE_LENGTH; i++) {
    const clean = sanitizeTrack(rawQueue[i], fallbackAddedBy);
    if (clean) list.push(clean);
  }
  return list;
}

function sanitizeName(raw) {
  const clean = String(raw || "").trim().replace(/\s+/g, " ").slice(0, 28);
  return clean || "Listener";
}

function clampPosition(pos) {
  const n = Number(pos);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 1000) / 1000;
}

function computeLivePosition(state, nowMs) {
  if (!state) return 0;
  if (!state.isPlaying) return clampPosition(state.position);
  const elapsed = Math.max(0, (nowMs - (state.updatedAt || nowMs)) / 1000);
  const pos = clampPosition(state.position) + elapsed;
  const active = state.qIdx >= 0 && state.queue[state.qIdx] ? state.queue[state.qIdx] : null;
  if (active && active.duration > 0) {
    return Math.min(pos, active.duration);
  }
  return pos;
}

export class PartyRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.state = null;
  }

  async ensureLoaded(roomId = "") {
    if (this.state) return this.state;
    const stored = await this.ctx.storage.get("room");
    if (stored && typeof stored === "object") {
      this.state = stored;
    } else {
      this.state = {
        roomId: roomId || "ROOM",
        version: 0,
        queue: [],
        qIdx: -1,
        isPlaying: false,
        position: 0,
        updatedAt: Date.now(),
        repeatMode: "off",
      };
    }
    if (roomId && (!this.state.roomId || this.state.roomId === "ROOM")) {
      this.state.roomId = roomId;
    }
    return this.state;
  }

  async saveState() {
    if (!this.state) return;
    await this.ctx.storage.put("room", this.state);
  }

  getMembers() {
    const sockets = this.ctx.getWebSockets();
    const members = [];
    for (const ws of sockets) {
      let meta = null;
      try {
        meta = ws.deserializeAttachment();
      } catch (_) {}
      if (meta && meta.peerId) {
        members.push({
          id: meta.peerId,
          name: meta.name || "Listener",
          platform: meta.platform || "web",
          joinedAt: meta.joinedAt || 0,
        });
      }
    }
    members.sort((a, b) => a.joinedAt - b.joinedAt);
    return members;
  }

  sendJson(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch (_) {}
  }

  broadcast(payload, excludeWs = null) {
    const data = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      if (excludeWs && ws === excludeWs) continue;
      try {
        ws.send(data);
      } catch (_) {}
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const upgradeHeader = request.headers.get("Upgrade") || "";
    const pathRoom = url.pathname.split("/").filter(Boolean).pop() || "";
    const rawRoomId = url.searchParams.get("roomId") || pathRoom || "ROOM";
    const roomId = rawRoomId
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 12) || "ROOM";

    if (upgradeHeader.toLowerCase() !== "websocket") {
      const state = await this.ensureLoaded(roomId);
      return new Response(
        JSON.stringify({
          roomId: state.roomId,
          members: this.getMembers().length,
          version: state.version,
        }),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    const name = sanitizeName(url.searchParams.get("name"));
    const platform = (url.searchParams.get("platform") || "web").toLowerCase() === "ios" ? "ios" : "web";
    const isReconnect = url.searchParams.get("reconnect") === "1";
    const peerId = crypto.randomUUID().slice(0, 12);

    await this.ensureLoaded(roomId);
    await this.ctx.storage.deleteAlarm();

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      peerId,
      name,
      platform,
      joinedAt: Date.now(),
    });

    const now = Date.now();
    const members = this.getMembers();

    this.sendJson(server, {
      type: "welcome",
      peerId,
      state: this.state,
      members,
      serverTime: now,
    });

    this.broadcast(
      {
        type: "members",
        members,
        event: isReconnect ? "reconnect" : "join",
        peerId,
        peerName: name,
        serverTime: now,
      },
      server
    );

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, rawMessage) {
    let msg;
    try {
      const text = typeof rawMessage === "string" ? rawMessage : new TextDecoder().decode(rawMessage);
      msg = JSON.parse(text);
    } catch (_) {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    const now = Date.now();
    if (msg.type === "ping") {
      this.sendJson(ws, {
        type: "pong",
        clientTime: Number(msg.clientTime) || 0,
        serverTime: now,
      });
      return;
    }

    let meta = { peerId: "unknown", name: "Listener", platform: "web", joinedAt: now };
    try {
      const attached = ws.deserializeAttachment();
      if (attached) meta = attached;
    } catch (_) {}

    if (msg.type === "scrub_preview") {
      this.broadcast(
        {
          type: "scrub_preview",
          peerId: meta.peerId,
          name: meta.name,
          position: clampPosition(msg.position),
          serverTime: now,
        },
        ws
      );
      return;
    }

    if (msg.type === "set_name") {
      meta.name = sanitizeName(msg.name);
      ws.serializeAttachment(meta);
      this.broadcast({
        type: "members",
        members: this.getMembers(),
        event: "rename",
        peerId: meta.peerId,
        peerName: meta.name,
        serverTime: now,
      });
      return;
    }

    const state = await this.ensureLoaded();
    let changed = false;
    let reason = msg.reason || msg.type;

    if (msg.type === "sync_request") {
      this.sendJson(ws, {
        type: "state",
        state,
        members: this.getMembers(),
        originPeerId: "server",
        reason: "sync_existing",
        actorName: "",
        serverTime: now,
      });
      return;
    }

    if (msg.type === "sync_state" || msg.type === "set_queue") {
      // Allow seeding only if requested as seed when room is empty, or always apply explicit edits
      if (msg.seedIfEmpty && state.queue.length > 0) {
        this.sendJson(ws, {
          type: "state",
          state,
          members: this.getMembers(),
          originPeerId: "server",
          reason: "sync_existing",
          actorName: "",
          serverTime: now,
        });
        return;
      }

      if (Array.isArray(msg.queue)) {
        state.queue = sanitizeQueue(msg.queue);
      }
      if (typeof msg.qIdx === "number" && Number.isFinite(msg.qIdx)) {
        const idx = Math.trunc(msg.qIdx);
        state.qIdx = state.queue.length ? Math.max(0, Math.min(idx, state.queue.length - 1)) : -1;
      } else if (state.qIdx >= state.queue.length) {
        state.qIdx = state.queue.length - 1;
      }
      if (typeof msg.isPlaying === "boolean") {
        state.isPlaying = state.queue.length > 0 ? msg.isPlaying : false;
      }
      if (msg.position !== undefined) {
        state.position = clampPosition(msg.position);
      } else {
        state.position = computeLivePosition(state, now);
      }
      if (msg.repeatMode === "off" || msg.repeatMode === "all" || msg.repeatMode === "one") {
        state.repeatMode = msg.repeatMode;
      }
      state.updatedAt = now;
      state.version += 1;
      changed = true;
    } else if (msg.type === "play") {
      if (state.queue.length > 0) {
        if (state.qIdx < 0) state.qIdx = 0;
        state.position = msg.position !== undefined ? clampPosition(msg.position) : computeLivePosition(state, now);
        state.isPlaying = true;
        state.updatedAt = now;
        state.version += 1;
        changed = true;
      }
    } else if (msg.type === "pause") {
      state.position = msg.position !== undefined ? clampPosition(msg.position) : computeLivePosition(state, now);
      state.isPlaying = false;
      state.updatedAt = now;
      state.version += 1;
      changed = true;
    } else if (msg.type === "seek") {
      state.position = clampPosition(msg.position);
      if (typeof msg.isPlaying === "boolean") {
        state.isPlaying = msg.isPlaying;
      }
      state.updatedAt = now;
      state.version += 1;
      changed = true;
    } else if (msg.type === "track_ended") {
      // Deduplicate track_ended across peers using expectedVersion; if stale, return
      // current room state so the peer never stalls silently at EOF.
      if (
        typeof msg.expectedVersion === "number" &&
        msg.expectedVersion !== state.version
      ) {
        this.sendJson(ws, {
          type: "state",
          state,
          members: this.getMembers(),
          originPeerId: "server",
          reason: "sync_existing",
          actorName: "",
          serverTime: now,
        });
        return;
      }
      if (!state.queue.length || state.qIdx < 0) return;
      if (state.repeatMode === "one") {
        state.position = 0;
        state.isPlaying = true;
      } else if (state.qIdx < state.queue.length - 1) {
        state.qIdx += 1;
        state.position = 0;
        state.isPlaying = true;
      } else if (state.repeatMode === "all") {
        state.qIdx = 0;
        state.position = 0;
        state.isPlaying = true;
      } else {
        state.position = 0;
        state.isPlaying = false;
      }
      state.updatedAt = now;
      state.version += 1;
      reason = "track_ended";
      changed = true;
    }

    if (changed) {
      await this.saveState();
      this.broadcast({
        type: "state",
        state,
        members: this.getMembers(),
        originPeerId: meta.peerId,
        reason,
        actorName: meta.name,
        serverTime: now,
      });
    }
  }

  async handleDisconnect(ws) {
    let meta = null;
    try {
      meta = ws.deserializeAttachment();
    } catch (_) {}

    const remaining = this.getMembers().filter((m) => !meta || m.id !== meta.peerId);
    this.broadcast(
      {
        type: "members",
        members: remaining,
        event: "leave",
        peerId: meta?.peerId || "",
        peerName: meta?.name || "Listener",
        serverTime: Date.now(),
      },
      ws
    );

    if (remaining.length === 0) {
      await this.ctx.storage.setAlarm(Date.now() + EMPTY_ROOM_TTL_MS);
    }
  }

  async webSocketClose(ws, code, reason) {
    try {
      ws.close(code || 1000, reason || "Closed");
    } catch (_) {}
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    try {
      ws.close(1011, "WebSocket error");
    } catch (_) {}
    await this.handleDisconnect(ws);
  }

  async alarm() {
    if (this.ctx.getWebSockets().length === 0) {
      this.state = null;
      await this.ctx.storage.deleteAll();
    }
  }
}

function generateRoomCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    // Support /api/party/create, /api/party/:roomId, or direct /:roomId
    let action = parts[parts.length - 1] || "";

    if (request.method === "POST" && action === "create") {
      return new Response(JSON.stringify({ roomId: generateRoomCode() }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    const roomId = action.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    if (!roomId || roomId.length < 4) {
      return new Response(JSON.stringify({ error: "Invalid room code" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const stub = env.PARTY_ROOM.get(env.PARTY_ROOM.idFromName(roomId));
    return stub.fetch(request);
  },
};
