// Streamlah Watch Party WebSocket client — faithful to streamlah/party/worker.js,
// streamlah/party/room.js, Party.kt, PartyClient.kt, and PartySession.kt.

export const DEFAULT_PARTY_SERVER = "https://streamlah-party.airroom.workers.dev";
export const PARTY_REACTIONS = ["❤️", "😂", "😮", "😢", "👏", "🔥", "👍", "👀"] as const;
export const PARTY_PHRASES = [
  "Haha",
  "Wow!",
  "Pause please",
  "Brb",
  "I'm back",
  "So good",
  "Nooo",
  "I love this",
] as const;
export const MAX_CHAT_LENGTH = 120;

const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const SECRET_CHARS = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SECRETS_STORAGE_KEY = "streamlah-web.party-secrets";
const BACK_GRACE_MS = 5_000;

export interface PartyLook {
  f: string | null;
  p: string | null;
}

export interface PartyMedia {
  key: string;
  title: string;
  source: string;
  itemUrl: string;
  videoUrl: string;
  year?: number;
  poster?: string;
  movie?: boolean;
  season?: number;
  episode?: number;
  episodeName?: string;
  repo?: string;
  plugin?: string;
  byId?: boolean;
  imdb?: string;
}

export interface PartyCut {
  stream: string;
  length: number;
}

export interface PartySubtitle {
  lang: string;
  url: string;
  headers: Record<string, string>;
}

export interface PartyLink {
  m: number;
  name: string;
  url: string;
  type: string;
  quality: number;
  headers: Record<string, string>;
  subs: PartySubtitle[];
}

export interface PartyMember {
  id: string;
  name: string;
  avatar: number;
  look: PartyLook | null;
  ready: boolean;
  away: boolean;
  slow: boolean;
  watching: boolean;
}

export interface PartyRoom {
  seq: number;
  you: string;
  host: string | null;
  everyone: boolean;
  hostIdle: boolean;
  media: PartyMedia | null;
  cut: PartyCut | null;
  link: PartyLink | null;
  m: number;
  playing: boolean;
  pos: number;
  at: number;
  waiting: string[];
  members: PartyMember[];
}

export interface PartyChat {
  n: number;
  from: string;
  name: string;
  avatar: number;
  look: PartyLook | null;
  x: string;
  at: number;
  k?: string;
}

export interface PartyReactionEvent {
  from: string;
  name: string;
  e: string;
}

export interface PartyComingEvent {
  id: string;
  name: string;
  avatar: number;
  joined: boolean;
}

export type PartyLineState = "connecting" | "connected" | "lost" | "ended";

export type PartyProblem =
  | "unknown"
  | "full"
  | "over"
  | "replaced"
  | "offline"
  | "removed";

export const PARTY_PROBLEM_TEXT: Record<PartyProblem, string> = {
  unknown: "That party code wasn't found. Check it and try again.",
  full: "That watch party is full (max 10 people).",
  over: "The watch party has ended.",
  replaced: "You joined this watch party from another tab or device.",
  offline: "Could not reach the Streamlah watch party server. Try again.",
  removed: "The host removed you from this watch party.",
};

/** Extract a valid 6-character Streamlah party code from raw text, URLs, or deep links. */
export function parsePartyCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (cleaned.includes("/p#")) cleaned = cleaned.split("/p#").pop() || "";
  else if (cleaned.includes("/party/")) cleaned = cleaned.split("/party/").pop() || "";
  else if (cleaned.includes("code=")) cleaned = cleaned.split("code=").pop() || "";
  cleaned = cleaned.split(/[?&#]/)[0].replace(/\/+$/, "").toUpperCase().replace(/[\s-]/g, "");
  return CODE_RE.test(cleaned) ? cleaned : null;
}

export function formatPartyCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

export function mediaLabel(media: PartyMedia | null): string {
  if (!media) return "";
  if (media.movie) return media.title;
  const ep =
    media.episode != null
      ? (media.season ?? 1) > 1
        ? `S${media.season} E${media.episode}`
        : `E${media.episode}`
      : media.episodeName?.trim() || "";
  return ep ? `${media.title} · ${ep}` : media.title;
}

export function mayControlRoom(room: PartyRoom | null): boolean {
  if (!room) return false;
  return room.you === room.host || room.everyone || room.hostIdle;
}

export function isRoomRunning(room: PartyRoom | null): boolean {
  if (!room) return false;
  return room.playing && room.waiting.length === 0;
}

export function generateSecret(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += SECRET_CHARS[b % SECRET_CHARS.length];
  return out;
}

export function getSecretForRoom(code: string): string {
  try {
    const raw = localStorage.getItem(SECRETS_STORAGE_KEY);
    const parsed: Record<string, string> = raw ? JSON.parse(raw) : {};
    if (typeof parsed[code] === "string" && parsed[code].length >= 16) {
      return parsed[code];
    }
    const secret = generateSecret();
    const entries = Object.entries(parsed).filter(([k]) => k !== code).slice(-29);
    entries.push([code, secret]);
    localStorage.setItem(SECRETS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
    return secret;
  } catch {
    return generateSecret();
  }
}

export async function checkRoomExists(
  code: string,
  server = DEFAULT_PARTY_SERVER
): Promise<boolean | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(`${server.replace(/\/+$/, "")}/v1/rooms/${code}`, {
      method: "GET",
      signal: controller.signal,
    });
    if (res.status === 200) return true;
    if (res.status === 404) return false;
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function parseHeaders(v: unknown): Record<string, string> {
  const o = asRecord(v);
  if (!o) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(o).slice(0, 16)) {
    if (typeof val === "string") out[k] = val;
  }
  return out;
}

function parseLook(v: unknown): PartyLook | null {
  const o = asRecord(v);
  if (!o) return null;
  return {
    f: asString(o.f),
    p: asString(o.p),
  };
}

function parseMedia(v: unknown): PartyMedia | null {
  const o = asRecord(v);
  if (!o) return null;
  const title = asString(o.title);
  if (!title) return null;
  const poster = asString(o.poster);
  const itemUrl = asString(o.itemUrl) || "";
  const repo = asString(o.repo);
  const plugin = asString(o.plugin);
  const imdb = asString(o.imdb);
  const byId = o.ids === true && /^[a-z]{2,12}\|[^\s/|]{1,200}$/.test(itemUrl);
  return {
    key: asString(o.key) || title.toLowerCase(),
    title,
    source: asString(o.source) || "",
    itemUrl,
    videoUrl: asString(o.videoUrl) || "",
    year: asNumber(o.year) ?? undefined,
    poster: poster && /^https?:\/\//.test(poster) ? poster : undefined,
    movie: o.movie === true,
    season: asNumber(o.season) ?? undefined,
    episode: asNumber(o.episode) ?? undefined,
    episodeName: asString(o.episodeName) ?? undefined,
    repo: repo && /^https?:\/\//.test(repo) ? repo : undefined,
    plugin: plugin && plugin.trim() ? plugin.trim() : undefined,
    byId,
    imdb: imdb && /^tt\d{1,12}$/.test(imdb) ? imdb : undefined,
  };
}

function parseLink(v: unknown, m: number): PartyLink | null {
  const o = asRecord(v);
  if (!o) return null;
  if (asNumber(o.m) !== m) return null;
  const url = asString(o.url);
  if (!url || !/^https?:\/\//.test(url)) return null;
  const subs: PartySubtitle[] = [];
  if (Array.isArray(o.subs)) {
    for (const item of o.subs.slice(0, 12)) {
      const subObj = asRecord(item);
      if (!subObj) continue;
      const subUrl = asString(subObj.url);
      if (!subUrl || !/^https?:\/\//.test(subUrl)) continue;
      subs.push({
        lang: asString(subObj.lang) || "Subtitle",
        url: subUrl,
        headers: parseHeaders(subObj.headers),
      });
    }
  }
  return {
    m,
    name: asString(o.name) || "",
    url,
    type: asString(o.type) || "",
    quality: asNumber(o.quality) ?? 0,
    headers: parseHeaders(o.headers),
    subs,
  };
}

function parseRoom(o: Record<string, unknown>): PartyRoom | null {
  const you = asString(o.you);
  const pos = asNumber(o.pos);
  const at = asNumber(o.at);
  if (!you || pos === null || at === null) return null;
  const m = asNumber(o.m) ?? 0;
  const cutObj = asRecord(o.cut);
  const cutLen = cutObj ? asNumber(cutObj.length) : null;
  const members: PartyMember[] = [];
  if (Array.isArray(o.members)) {
    for (const item of o.members) {
      const p = asRecord(item);
      if (!p) continue;
      const id = asString(p.id);
      if (!id) continue;
      members.push({
        id,
        name: asString(p.name) || "Guest",
        avatar: asNumber(p.avatar) ?? 0,
        look: parseLook(p.look),
        ready: p.ready === true,
        away: p.away === true,
        slow: p.slow === true,
        watching: p.watching !== false,
      });
    }
  }
  return {
    seq: asNumber(o.seq) ?? 0,
    you,
    host: asString(o.host),
    everyone: o.everyone === true,
    hostIdle: o.hostIdle === true,
    media: parseMedia(o.media),
    cut: cutObj && cutLen && cutLen > 0 ? { stream: asString(cutObj.stream) || "", length: cutLen } : null,
    link: parseLink(o.link, m),
    m,
    playing: o.playing === true,
    pos,
    at,
    waiting: Array.isArray(o.waiting) ? o.waiting.filter((x): x is string => typeof x === "string") : [],
    members,
  };
}

function parseChat(v: unknown): PartyChat | null {
  const o = asRecord(v);
  if (!o) return null;
  const n = asNumber(o.n);
  const from = asString(o.from);
  const x = asString(o.x);
  if (n === null || !from || !x) return null;
  return {
    n,
    from,
    name: asString(o.name) || "Guest",
    avatar: asNumber(o.avatar) ?? 0,
    look: parseLook(o.look),
    x,
    at: asNumber(o.at) ?? Date.now(),
    k: asString(o.k) ?? undefined,
  };
}

export interface PartyClientHandlers {
  onRoom?: (room: PartyRoom) => void;
  onLine?: (line: PartyLineState, problem: PartyProblem | null) => void;
  onChatsHistory?: (chats: PartyChat[]) => void;
  onChat?: (chat: PartyChat) => void;
  onReact?: (react: PartyReactionEvent) => void;
  onComing?: (coming: PartyComingEvent) => void;
  onRateLimit?: () => void;
}

export class StreamlahPartyClient {
  readonly code: string;
  readonly name: string;
  readonly avatar: number;
  readonly secret: string;
  readonly server: string;
  readonly hostKey?: string;

  room: PartyRoom | null = null;
  line: PartyLineState = "connecting";
  problem: PartyProblem | null = null;
  chats: PartyChat[] = [];

  private handlers: PartyClientHandlers;
  private ws: WebSocket | null = null;
  private closed = false;
  private attempts = 0;
  private lostAt: number | null = null;
  private beatTimer: ReturnType<typeof setInterval> | null = null;
  private pingBurstTimers: Array<ReturnType<typeof setTimeout>> = [];
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private leavingTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // Clock offset: serverNow = Date.now() + offset (same algorithm as PartyClient.kt)
  private offset = 0;
  private bestTrip = Number.MAX_SAFE_INTEGER / 2;
  private beatCount = 0;
  private lastWatchingSent: boolean | null = null;
  private lastAwaySent: boolean | null = null;

  constructor(opts: {
    code: string;
    name: string;
    avatar?: number;
    secret?: string;
    hostKey?: string;
    server?: string;
    handlers?: PartyClientHandlers;
  }) {
    this.code = opts.code.toUpperCase();
    this.name = opts.name.trim().slice(0, 30) || "Web Guest";
    this.avatar = opts.avatar ?? 0;
    this.secret = opts.secret || getSecretForRoom(this.code);
    this.hostKey = opts.hostKey;
    this.server = (opts.server || DEFAULT_PARTY_SERVER).replace(/\/+$/, "");
    this.handlers = opts.handlers || {};
  }

  get serverNow(): number {
    return Date.now() + this.offset;
  }

  expectedPosition(): number {
    const r = this.room;
    if (!r) return 0;
    if (!isRoomRunning(r)) return r.pos;
    return r.pos + Math.max(0, this.serverNow - r.at) / 1000;
  }

  open(): void {
    if (this.closed) return;
    this.setLine("connecting");
    this.clearTimers();

    const wsUrl = `${this.server.replace(/^http/, "ws")}/v1/rooms/${this.code}/ws`;
    const sock = new WebSocket(wsUrl);
    this.ws = sock;

    sock.onopen = () => {
      if (this.ws !== sock || this.closed) return;
      this.sendRaw({
        t: "hello",
        secret: this.secret,
        name: this.name,
        avatar: this.avatar,
        look: { f: null, p: null },
        ...(this.hostKey ? { hostKey: this.hostKey } : {}),
      });

      // Re-apply watching/away status on reconnect
      this.lastAwaySent = null;
      this.lastWatchingSent = null;

      // 4 quick clock-sync pings spaced 250ms apart (matches PartyClient.kt)
      for (let i = 0; i < 4; i++) {
        const t = setTimeout(() => {
          if (this.ws === sock && sock.readyState === WebSocket.OPEN) {
            this.sendPing();
          }
        }, i * 250);
        this.pingBurstTimers.push(t);
      }

      // 15s keepalive: "." (zero-wake DO auto-response) and clock ping every 8th beat
      this.beatCount = 0;
      this.beatTimer = setInterval(() => {
        if (this.ws !== sock || sock.readyState !== WebSocket.OPEN) return;
        if (this.beatCount++ % 8 === 7) this.sendPing();
        else sock.send(".");
      }, 15_000);
    };

    sock.onmessage = (ev) => {
      if (this.ws !== sock || this.closed) return;
      if (typeof ev.data !== "string" || ev.data === ".") return;
      let msg: Record<string, unknown>;
      try {
        const parsed = JSON.parse(ev.data);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
        msg = parsed as Record<string, unknown>;
      } catch {
        return;
      }
      this.handleMessage(msg);
    };

    sock.onclose = (ev) => {
      if (this.ws !== sock) return;
      this.ws = null;
      this.clearTimers();
      if (this.closed) return;
      switch (ev.code) {
        case 4001:
          this.end("full");
          break;
        case 4002:
          this.end("replaced");
          break;
        case 4003:
          this.end("over");
          break;
        case 4005:
          this.end("removed");
          break;
        default:
          this.scheduleRetry();
          break;
      }
    };

    sock.onerror = () => {
      // onclose will follow and trigger retry/end
    };
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const type = asString(msg.t);
    switch (type) {
      case "room": {
        const next = parseRoom(msg);
        if (!next) return;
        const prev = this.room;
        this.attempts = 0;
        this.lostAt = null;
        this.room = next;
        if (this.line !== "connected") this.setLine("connected");
        this.diffMembers(prev, next);
        this.handlers.onRoom?.(next);
        break;
      }
      case "pong": {
        const sent = asNumber(msg.c);
        const serverAt = asNumber(msg.s);
        if (sent === null || serverAt === null) return;
        const trip = Date.now() - sent;
        if (trip <= this.bestTrip + 5) {
          this.bestTrip = trip;
          this.offset = serverAt - (sent + trip / 2);
        } else {
          this.bestTrip += 20;
        }
        break;
      }
      case "chats": {
        const list = Array.isArray(msg.list)
          ? msg.list.map(parseChat).filter((c): c is PartyChat => c !== null)
          : [];
        this.mergeChats(list);
        this.handlers.onChatsHistory?.(this.chats);
        break;
      }
      case "chat": {
        const chat = parseChat(msg);
        if (!chat) return;
        if (this.chats.some((c) => c.n === chat.n)) return;
        this.mergeChats([chat]);
        this.handlers.onChat?.(chat);
        break;
      }
      case "react": {
        const from = asString(msg.from);
        const e = asString(msg.e);
        if (!from || !e) return;
        if (!(PARTY_REACTIONS as readonly string[]).includes(e)) return;
        const sender = this.room?.members.find((m) => m.id === from);
        this.handlers.onReact?.({
          from,
          name: sender?.name || "Someone",
          e,
        });
        break;
      }
      case "error": {
        const code = asString(msg.code);
        if (code === "removed") this.end("removed");
        else if (code === "full") this.end("full");
        else if (code === "fast") this.handlers.onRateLimit?.();
        break;
      }
    }
  }

  private mergeChats(incoming: PartyChat[]): void {
    const byN = new Map<number, PartyChat>();
    for (const c of this.chats) byN.set(c.n, c);
    for (const c of incoming) byN.set(c.n, c);
    this.chats = [...byN.values()].sort((a, b) => a.n - b.n).slice(-80);
  }

  private diffMembers(was: PartyRoom | null, now: PartyRoom): void {
    if (!was) return;
    const before = new Map(was.members.map((m) => [m.id, m]));
    const after = new Map(now.members.map((m) => [m.id, m]));
    for (const [id, m] of after) {
      if (!before.has(id) && id !== now.you) {
        const pendingLeave = this.leavingTimers.get(id);
        if (pendingLeave) {
          clearTimeout(pendingLeave);
          this.leavingTimers.delete(id);
        } else {
          this.handlers.onComing?.({ id, name: m.name, avatar: m.avatar, joined: true });
        }
      }
    }
    for (const [id, m] of before) {
      if (!after.has(id) && id !== now.you && !this.leavingTimers.has(id)) {
        const timer = setTimeout(() => {
          this.leavingTimers.delete(id);
          if (!this.room?.members.some((x) => x.id === id)) {
            this.handlers.onComing?.({ id, name: m.name, avatar: m.avatar, joined: false });
          }
        }, BACK_GRACE_MS);
        this.leavingTimers.set(id, timer);
      }
    }
  }

  private scheduleRetry(): void {
    const since = this.lostAt ?? (this.lostAt = Date.now());
    if (Date.now() - since > 180_000) {
      this.end("offline");
      return;
    }
    this.setLine("lost");
    const waitSec = Math.min(15, 1 << Math.min(this.attempts++, 4));
    this.retryTimer = setTimeout(async () => {
      if (this.closed) return;
      const exists = await checkRoomExists(this.code, this.server);
      if (this.closed) return;
      if (exists === false) {
        this.end("over");
      } else {
        this.open();
      }
    }, waitSec * 1000);
  }

  private end(problem: PartyProblem): void {
    this.problem = problem;
    this.closed = true;
    this.clearTimers();
    const s = this.ws;
    this.ws = null;
    try {
      s?.close();
    } catch {
      // ignore
    }
    this.setLine("ended");
  }

  private setLine(next: PartyLineState): void {
    this.line = next;
    this.handlers.onLine?.(next, this.problem);
  }

  private clearTimers(): void {
    if (this.beatTimer) clearInterval(this.beatTimer);
    this.beatTimer = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    for (const t of this.pingBurstTimers) clearTimeout(t);
    this.pingBurstTimers = [];
  }

  private sendRaw(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private sendPing(): void {
    this.sendRaw({ t: "ping", c: Date.now() });
  }

  sendChat(text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const clipped = [...trimmed].slice(0, MAX_CHAT_LENGTH).join("");
    return this.sendRaw({ t: "chat", x: clipped });
  }

  sendReact(emoji: string): boolean {
    if (!(PARTY_REACTIONS as readonly string[]).includes(emoji)) return false;
    return this.sendRaw({ t: "react", e: emoji });
  }

  sendState(pos: number, playing: boolean): boolean {
    const m = this.room?.m ?? 0;
    const cleanPos = Math.max(0, pos);
    const ok = this.sendRaw({ t: "state", m, pos: cleanPos, playing });
    if (ok && this.room) {
      // Optimistic local clock update (matches PartySession.kt tellRoom)
      this.room = {
        ...this.room,
        pos: cleanPos,
        playing,
        at: this.serverNow,
      };
    }
    return ok;
  }

  sendReady(): boolean {
    if (!this.room) return false;
    return this.sendRaw({ t: "ready", m: this.room.m });
  }

  sendWait(): boolean {
    if (!this.room) return false;
    return this.sendRaw({ t: "wait", m: this.room.m });
  }

  sendAway(on: boolean): void {
    if (this.lastAwaySent === on) return;
    if (this.sendRaw({ t: "away", on })) {
      this.lastAwaySent = on;
    }
  }

  sendWatching(on: boolean): void {
    if (this.lastWatchingSent === on) return;
    if (this.sendRaw({ t: "watching", on })) {
      this.lastWatchingSent = on;
    }
  }

  leave(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    for (const t of this.leavingTimers.values()) clearTimeout(t);
    this.leavingTimers.clear();
    const s = this.ws;
    this.ws = null;
    if (s && s.readyState === WebSocket.OPEN) {
      try {
        s.send(JSON.stringify({ t: "bye" }));
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          s.close(1000, "bye");
        } catch {
          // ignore
        }
      }, 250);
    } else {
      try {
        s?.close();
      } catch {
        // ignore
      }
    }
  }
}
