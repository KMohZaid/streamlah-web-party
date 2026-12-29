// Local browser extension manager & stream fetcher.
// Supports Stremio Addons (direct manifest/stream protocol) AND Nuvio Plugin Repositories
// (sandboxed JS scrapers), stored locally in browser localStorage.
//
// Techniques & request-policy patterns adapted from Nuvio Web:
// https://github.com/lucaboox/nuvio-web/

import { loadAddonCorsRelay } from "./storage";
import { hasCustomRequestHeaders, hasRiskyBrowserAudio, isHlsSource, isMatroskaOrLegacy } from "./playback-routing";

const ADDONS_STORAGE_KEY = "streamlah-web.addons.v1";
const PLUGINS_STORAGE_KEY = "streamlah-web.plugins.v1";
const JSON_LIMIT = 6 * 1024 * 1024;
const MAX_IN_FLIGHT_PER_HOST = 4;
const MAX_RETRIES = 2;
const COOLDOWN_BASE_MS = 2_000;
const MAX_BACKOFF_MS = 20_000;
const PLUGIN_TIMEOUT_MS = 15_000;
const PLUGIN_FETCH_TIMEOUT_MS = 10_000;

export interface AddonManifest {
  id: string;
  name: string;
  version?: string;
  description?: string;
  logo?: string;
  types?: string[];
  idPrefixes?: string[];
  resources?: Array<string | { name: string; types?: string[]; idPrefixes?: string[] }>;
  catalogs?: Array<{ id: string; type: string; name?: string }>;
  behaviorHints?: {
    configurable?: boolean;
    configurationRequired?: boolean;
  };
}

export interface InstalledAddon {
  url: string;
  name: string;
  enabled: boolean;
  sortOrder: number;
  addedAt: number;
  manifest?: AddonManifest;
  error?: string;
  viaProxy?: boolean;
}

export interface PluginManifestScraper {
  id: string;
  name: string;
  description?: string;
  version?: string;
  filename: string;
  supportedTypes?: string[];
  enabled?: boolean;
  logo?: string;
  contentLanguage?: string[];
  supportedPlatforms?: string[];
  disabledPlatforms?: string[];
}

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  author?: string;
  scrapers: PluginManifestScraper[];
}

export interface PluginRepository {
  manifestUrl: string;
  name: string;
  description?: string;
  version?: string;
  scraperCount: number;
  lastUpdated: number;
  error?: string;
}

export interface PluginScraper {
  id: string;
  repositoryUrl: string;
  name: string;
  description: string;
  version: string;
  filename: string;
  supportedTypes: string[];
  enabled: boolean;
  manifestEnabled: boolean;
  logo?: string;
  code: string;
}

export interface PluginState {
  repositories: PluginRepository[];
  scrapers: PluginScraper[];
}

export interface ExtensionStreamSubtitle {
  lang: string;
  url: string;
  headers?: Record<string, string>;
}

export interface ExtensionStream {
  id: string;
  name: string;
  title: string;
  description: string;
  url?: string;
  externalUrl?: string;
  infoHash?: string;
  fileIdx?: number;
  headers?: Record<string, string>;
  filename?: string;
  videoSize?: number;
  notWebReady?: boolean;
  addonName: string;
  addonLogo?: string;
  sourceKind: "addon" | "plugin";
  subtitles?: ExtensionStreamSubtitle[];
}

export type StreamPlayabilityTier = "fast" | "compat" | "torrent" | "external";

export interface StreamClassification {
  tier: StreamPlayabilityTier;
  tierLabel: string;
  quality?: string;
  sizeLabel?: string;
  formatLabel?: string;
  audioWarning?: string;
  needsHeaders: boolean;
}

export interface AddonFetchStatus {
  name: string;
  kind: "addon" | "plugin";
  state: "loading" | "done" | "error";
  count: number;
  error?: string;
}

// ---------------- Host limiter & cooldown (adapted from nuvio-web/src/lib/requestPolicy.ts) ----------------

function hostKey(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

const hostActive = new Map<string, number>();
const hostWaiting = new Map<string, Array<() => void>>();
const hostCooldown = new Map<string, { until: number; strikes: number }>();

async function withHostLimit<T>(url: string, work: () => Promise<T>): Promise<T> {
  const key = hostKey(url);
  const count = hostActive.get(key) ?? 0;
  if (count >= MAX_IN_FLIGHT_PER_HOST) {
    await new Promise<void>((resolve) => {
      const q = hostWaiting.get(key) ?? [];
      q.push(resolve);
      hostWaiting.set(key, q);
    });
  } else {
    hostActive.set(key, count + 1);
  }
  try {
    return await work();
  } finally {
    const q = hostWaiting.get(key);
    const next = q?.shift();
    if (q && !q.length) hostWaiting.delete(key);
    if (next) {
      next();
    } else {
      const left = (hostActive.get(key) ?? 1) - 1;
      if (left > 0) hostActive.set(key, left);
      else hostActive.delete(key);
    }
  }
}

function getCooldownMs(url: string): number {
  const st = hostCooldown.get(hostKey(url));
  return st ? Math.max(0, st.until - Date.now()) : 0;
}

function recordHostStrike(url: string, retryAfter?: string | null): void {
  const key = hostKey(url);
  const now = Date.now();
  const st = hostCooldown.get(key) ?? { until: 0, strikes: 0 };
  if (now < st.until) return;
  st.strikes += 1;
  let wait = Math.min(COOLDOWN_BASE_MS * 2 ** (st.strikes - 1), MAX_BACKOFF_MS);
  if (retryAfter) {
    const sec = Number(retryAfter);
    if (Number.isFinite(sec) && sec >= 0) wait = Math.max(wait, Math.min(sec * 1000, MAX_BACKOFF_MS));
  }
  st.until = now + wait;
  hostCooldown.set(key, st);
}

function recordHostSuccess(url: string): void {
  const key = hostKey(url);
  const st = hostCooldown.get(key);
  if (!st) return;
  st.strikes = Math.max(0, st.strikes - 1);
  if (st.strikes === 0 && st.until <= Date.now()) hostCooldown.delete(key);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export const STREAMLAH_ASSISTANT_SERVER = "https://streamlah-assistant.airroom.workers.dev";
const PACK_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

export interface StreamlahPackItem {
  url: string;
  name: string;
  kind?: string;
  plugins?: Array<{ id?: string; name?: string }>;
}

export interface StreamlahPack {
  code: string;
  name: string;
  addons: StreamlahPackItem[];
  nuvio: StreamlahPackItem[];
  skippedCounts: {
    lists: number;
    music: number;
    live: number;
    websites: number;
  };
}

/**
 * Extract a 6-character Streamlah Share Setup / Share Extensions pack code from:
 * - https://streamlah-assistant.airroom.workers.dev/pack/ABC234 (or .json)
 * - streamlah://pack?code=ABC234
 * - Full multi-line message copied from Streamlah's "Share setup" / "Share extensions"
 * - A bare 6-character pack code ("ABC 234" or "ABC234")
 * Returns null for regular Stremio/Nuvio manifest URLs.
 */
export function parseStreamlahPackCode(raw: string): string | null {
  const input = raw.trim();
  if (!input) return null;

  // 1. Explicit /pack/<CODE> URL (anywhere in input, including multi-line share messages)
  const packPathMatch = /\/pack\/([A-HJ-NP-Z2-9]{6})(?:\.json)?(?:[/?#&\s]|$)/i.exec(input);
  if (packPathMatch) return packPathMatch[1].toUpperCase();

  // 2. streamlah://pack?code=<CODE>
  const deepMatch = /streamlah:\/\/pack\?[^\s]*\bcode=([A-HJ-NP-Z2-9]{6})\b/i.exec(input);
  if (deepMatch) return deepMatch[1].toUpperCase();

  // 3. Multi-line Streamlah share message containing "Code of the set: ABC 234"
  const msgCodeMatch = /code(?:\s+of\s+the\s+set)?\s*[:\-]\s*([A-HJ-NP-Z2-9]{3}[\s-]?[A-HJ-NP-Z2-9]{3})\b/i.exec(input);
  if (msgCodeMatch) {
    const clean = msgCodeMatch[1].replace(/[\s-]/g, "").toUpperCase();
    if (PACK_CODE_RE.test(clean)) return clean;
  }

  // 4. Bare 6-char pack code (no URL scheme, no dot, no slash)
  if (!input.includes("://") && !input.includes(".") && !input.includes("/")) {
    const bare = input.replace(/[\s-]/g, "").toUpperCase();
    if (PACK_CODE_RE.test(bare)) return bare;
  }

  return null;
}

/** Fetch a shared Streamlah extension pack by its 6-character code. */
export async function fetchStreamlahPack(code: string): Promise<StreamlahPack> {
  const cleanCode = code.trim().toUpperCase();
  if (!PACK_CODE_RE.test(cleanCode)) {
    throw new Error("Invalid Streamlah share code.");
  }
  const packUrl = `${STREAMLAH_ASSISTANT_SERVER}/pack/${cleanCode}.json`;
  const proxyUrl = `/api/addon-proxy?url=${encodeURIComponent(packUrl)}`;
  const res = await fetchTextDirect(proxyUrl, 16_000);
  if (res.status === 404) {
    throw new Error("That Streamlah share code wasn't found. Double-check the link or code and try again.");
  }
  if (!res.ok) {
    throw new Error(`Could not load Streamlah shared setup (HTTP ${res.status}).`);
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(res.text) as Record<string, unknown>;
  } catch {
    throw new Error("Streamlah share pack returned unreadable JSON.");
  }

  const parseItems = (arr: unknown): StreamlahPackItem[] => {
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
      .map((x) => ({
        url: typeof x.url === "string" ? x.url.trim() : "",
        name: typeof x.name === "string" ? x.name.trim() : "",
        kind: typeof x.kind === "string" ? x.kind.trim() : undefined,
        plugins: Array.isArray(x.plugins) ? (x.plugins as Array<{ id?: string; name?: string }>) : undefined,
      }))
      .filter((x) => /^https?:\/\//i.test(x.url));
  };

  return {
    code: cleanCode,
    name: typeof raw.name === "string" ? raw.name.trim() : "",
    addons: parseItems(raw.addons),
    nuvio: parseItems(raw.nuvio),
    skippedCounts: {
      lists: Array.isArray(raw.lists) ? raw.lists.length : 0,
      music: Array.isArray(raw.music) ? raw.music.length : 0,
      live: Array.isArray(raw.live) ? raw.live.length : 0,
      websites: Array.isArray(raw.websites) ? raw.websites.length : 0,
    },
  };
}

// ---------------- URL normalization ----------------

export function normalizeExtensionUrl(raw: string): string {
  let trimmed = raw.trim();
  if (!trimmed) throw new Error("Enter an extension or addon manifest URL.");
  // Support stremio:// links copied straight from Stremio / addon pages
  if (/^stremio:\/\//i.test(trimmed)) {
    trimmed = "https://" + trimmed.slice("stremio://".length);
  } else if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = "https://" + trimmed;
  }
  const url = new URL(trimmed);
  if (url.username || url.password) {
    throw new Error("Extension URLs cannot contain embedded credentials.");
  }
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("Extensions must use HTTPS (localhost may use HTTP).");
  }
  url.hash = "";
  if (!url.pathname.toLowerCase().endsWith("/manifest.json")) {
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/manifest.json`;
  }
  return url.toString();
}

export function addonConfigureUrl(manifestUrl: string): string {
  const url = new URL(normalizeExtensionUrl(manifestUrl));
  url.search = "";
  url.hash = "";
  url.pathname = `${url.pathname.replace(/manifest\.json\/?$/i, "").replace(/\/+$/, "")}/configure`;
  return url.toString();
}

export function addonSupportsResource(
  manifest: AddonManifest | undefined,
  resource: string,
  type?: string,
  idPrefix?: string
): boolean {
  if (!manifest) return false;
  const resources = manifest.resources ?? [];
  const matched = resources.some((item) => {
    if (typeof item === "string") {
      if (item !== resource) return false;
      if (type && manifest.types?.length && !manifest.types.includes(type)) return false;
      if (idPrefix && manifest.idPrefixes?.length && !manifest.idPrefixes.some((p) => idPrefix.startsWith(p))) {
        return false;
      }
      return true;
    }
    if (item.name !== resource) return false;
    const types = item.types?.length ? item.types : manifest.types;
    if (type && types?.length && !types.includes(type)) return false;
    const prefixes = item.idPrefixes?.length ? item.idPrefixes : manifest.idPrefixes;
    if (idPrefix && prefixes?.length && !prefixes.some((p) => idPrefix.startsWith(p))) {
      return false;
    }
    return true;
  });
  return matched;
}

function buildResourceUrl(manifestUrl: string, resource: string, type: string, id: string): string {
  const url = new URL(normalizeExtensionUrl(manifestUrl));
  const base = url.pathname.replace(/manifest\.json$/i, "");
  url.pathname = `${base}${resource}/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
  return url.toString();
}

function explainFetchFailure(url: string, error: unknown): string {
  const msg = error instanceof Error ? error.message : "Request failed";
  try {
    const u = new URL(url);
    if (u.protocol === "http:" && !["localhost", "127.0.0.1", "::1"].includes(u.hostname)) {
      return "Served over HTTP. HTTPS pages require an HTTPS addon URL.";
    }
  } catch {
    // ignore
  }
  if (msg === "Failed to fetch" || /NetworkError|Load failed|CORS/i.test(msg)) {
    return "Unreachable from browser (CORS blocked or offline).";
  }
  return msg;
}

async function fetchTextDirect(
  url: string,
  timeoutMs = 14_000,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; retryAfter: string | null; text: string }> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > JSON_LIMIT) throw new Error("Response too large.");
    const text = await res.text();
    if (text.length > JSON_LIMIT) throw new Error("Response too large.");
    return {
      ok: res.ok,
      status: res.status,
      retryAfter: res.headers.get("retry-after"),
      text,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function fetchJsonSmart<T>(
  url: string,
  opts: { timeoutMs?: number; signal?: AbortSignal; allowProxyFallback?: boolean } = {}
): Promise<{ data: T; viaProxy: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  return withHostLimit(url, async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const pause = getCooldownMs(url);
      if (pause > 0) await sleep(pause, opts.signal);
      try {
        const res = await fetchTextDirect(url, timeoutMs, opts.signal);
        if (res.ok) {
          recordHostSuccess(url);
          return { data: JSON.parse(res.text) as T, viaProxy: false };
        }
        if (res.status === 429 || res.status === 503) {
          recordHostStrike(url, res.retryAfter);
          lastError = new Error(`HTTP ${res.status}`);
          continue;
        }
        throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        lastError = err;
        const isTypeErr = err instanceof TypeError;
        if (isTypeErr && opts.allowProxyFallback) {
          // Direct browser fetch hit CORS — try lightweight same-origin relay
          const proxyUrl = `/api/addon-proxy?url=${encodeURIComponent(url)}`;
          const pRes = await fetchTextDirect(proxyUrl, timeoutMs, opts.signal);
          if (!pRes.ok) throw new Error(`HTTP ${pRes.status}`);
          return { data: JSON.parse(pRes.text) as T, viaProxy: true };
        }
        if (isTypeErr) {
          recordHostStrike(url);
          continue;
        }
        throw err;
      }
    }
    throw new Error(explainFetchFailure(url, lastError));
  });
}

// ---------------- Local browser storage ----------------

export function readStoredAddons(): InstalledAddon[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(ADDONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is InstalledAddon => Boolean(x && typeof x.url === "string"))
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  } catch {
    return [];
  }
}

export function saveStoredAddons(addons: InstalledAddon[]): void {
  if (typeof window === "undefined") return;
  try {
    const ordered = addons.map((a, idx) => ({ ...a, sortOrder: idx }));
    localStorage.setItem(ADDONS_STORAGE_KEY, JSON.stringify(ordered));
  } catch {
    // ignore quota errors
  }
}

export function readStoredPlugins(): PluginState {
  if (typeof window === "undefined") return { repositories: [], scrapers: [] };
  try {
    const raw = localStorage.getItem(PLUGINS_STORAGE_KEY);
    if (!raw) return { repositories: [], scrapers: [] };
    const parsed = JSON.parse(raw) as Partial<PluginState>;
    return {
      repositories: Array.isArray(parsed.repositories) ? parsed.repositories : [],
      scrapers: Array.isArray(parsed.scrapers) ? parsed.scrapers : [],
    };
  } catch {
    return { repositories: [], scrapers: [] };
  }
}

export function saveStoredPlugins(state: PluginState): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(PLUGINS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota errors
  }
}

// ---------------- Installing Stremio Addons & Nuvio Plugin Repositories ----------------

export type InstallResult =
  | { kind: "addon"; addon: InstalledAddon }
  | { kind: "plugin-repo"; repository: PluginRepository; scrapers: PluginScraper[] };

export async function installExtensionFromUrl(rawUrl: string): Promise<InstallResult> {
  const normalized = normalizeExtensionUrl(rawUrl);
  const { data, viaProxy } = await fetchJsonSmart<Record<string, unknown>>(normalized, {
    timeoutMs: 16_000,
    allowProxyFallback: true,
  });

  if (!data || typeof data !== "object") {
    throw new Error("Invalid manifest JSON.");
  }

  // Auto-detect Nuvio JS Plugin Repository (manifest.json with scrapers[])
  if (Array.isArray(data.scrapers) && data.scrapers.length > 0) {
    const manifest = data as unknown as PluginManifest;
    const base = new URL(".", normalized);
    const settled = await Promise.allSettled(
      manifest.scrapers.map(async (item) => {
        if (!item.id?.trim() || !item.name?.trim() || !item.filename?.trim()) {
          throw new Error("Scraper missing required fields.");
        }
        const codeUrl = new URL(item.filename, base).toString();
        let code = "";
        try {
          const r = await fetchTextDirect(codeUrl, 16_000);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          code = r.text;
        } catch {
          const r = await fetchTextDirect(`/api/addon-proxy?url=${encodeURIComponent(codeUrl)}`, 16_000);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          code = r.text;
        }
        return {
          id: `${normalized.toLowerCase()}:${item.id}`,
          repositoryUrl: normalized,
          name: item.name,
          description: item.description || "",
          version: item.version || manifest.version || "1.0.0",
          filename: item.filename,
          supportedTypes: item.supportedTypes ?? ["movie", "tv"],
          enabled: item.enabled !== false,
          manifestEnabled: item.enabled !== false,
          logo: item.logo ? new URL(item.logo, base).toString() : undefined,
          code,
        } satisfies PluginScraper;
      })
    );
    const scrapers = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
    if (!scrapers.length) {
      throw new Error("No providers could be downloaded from this Nuvio plugin repository.");
    }
    return {
      kind: "plugin-repo",
      repository: {
        manifestUrl: normalized,
        name: String(manifest.name || new URL(normalized).hostname),
        description: manifest.description ? String(manifest.description) : undefined,
        version: manifest.version ? String(manifest.version) : undefined,
        scraperCount: scrapers.length,
        lastUpdated: Date.now(),
      },
      scrapers,
    };
  }

  // Standard Stremio Addon manifest
  const manifest = data as unknown as AddonManifest;
  if (!manifest.id || !manifest.name) {
    throw new Error("Manifest is missing required Stremio fields (id and name).");
  }

  return {
    kind: "addon",
    addon: {
      url: normalized,
      name: manifest.name,
      enabled: true,
      sortOrder: 0,
      addedAt: Date.now(),
      manifest,
      viaProxy,
    },
  };
}

export async function refreshAddon(addon: InstalledAddon): Promise<InstalledAddon> {
  try {
    const { data, viaProxy } = await fetchJsonSmart<AddonManifest>(addon.url, {
      timeoutMs: 14_000,
      allowProxyFallback: true,
    });
    if (!data?.id || !data?.name) throw new Error("Invalid addon manifest.");
    return {
      ...addon,
      name: data.name,
      manifest: data,
      error: undefined,
      viaProxy,
    };
  } catch (err) {
    return {
      ...addon,
      error: err instanceof Error ? err.message : "Failed to refresh manifest.",
    };
  }
}

// ---------------- Nuvio JS Plugin Sandbox Runner (adapted from nuvio-web/src/lib/plugins.ts) ----------------

let cachedCryptoSource: Promise<string> | null = null;
function loadCryptoSource(): Promise<string> {
  if (!cachedCryptoSource) {
    cachedCryptoSource = fetch("/movi/crypto-js.js")
      .then((r) => (r.ok ? r.text() : ""))
      .catch(() => "");
  }
  return cachedCryptoSource;
}

function buildPluginSandboxCode(
  token: string,
  code: string,
  cryptoSource: string,
  args: unknown[]
): string {
  return `"use strict";
const __token = ${JSON.stringify(token)};
const __args = ${JSON.stringify(args)};
const __send = (ok, value) => parent.postMessage({ source: "streamlah-plugin-sandbox", token: __token, ok, value }, "*");
globalThis.SCRAPER_SETTINGS = {};
globalThis.process = { env: {} };
const __nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async function(input, init) {
  init = init || {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ${PLUGIN_FETCH_TIMEOUT_MS});
  try {
    return await __nativeFetch(input, { ...init, credentials: "omit", referrerPolicy: "no-referrer", signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};
globalThis.Buffer = class Buffer extends Uint8Array {
  static from(value, encoding) {
    if (typeof value !== "string") return new Buffer(value);
    if (encoding === "base64") return new Buffer(Uint8Array.from(atob(value), c => c.charCodeAt(0)));
    return new Buffer(new TextEncoder().encode(value));
  }
  toString(encoding) {
    if (encoding === "base64") return btoa(String.fromCharCode(...this));
    if (encoding === "hex") return Array.from(this, b => b.toString(16).padStart(2, "0")).join("");
    return new TextDecoder().decode(this);
  }
};
function __collection(nodes) {
  const list = Array.from(nodes || []);
  return {
    length: list.length,
    get: i => i == null ? list : list[i],
    first: () => __collection(list.slice(0, 1)),
    last: () => __collection(list.slice(-1)),
    eq: i => __collection([list[i < 0 ? list.length + i : i]].filter(Boolean)),
    find: sel => __collection(list.flatMap(n => Array.from(n.querySelectorAll?.(sel) || []))),
    text: () => list.map(n => n.textContent || "").join(""),
    html: () => list[0]?.innerHTML ?? null,
    attr: name => list[0]?.getAttribute?.(name) ?? undefined,
    next: () => __collection(list.map(n => n.nextElementSibling).filter(Boolean)),
    prev: () => __collection(list.map(n => n.previousElementSibling).filter(Boolean)),
    children: sel => __collection(list.flatMap(n => Array.from(n.children || [])).filter(n => !sel || n.matches?.(sel))),
    parent: () => __collection([...new Set(list.map(n => n.parentElement).filter(Boolean))]),
    filter: cb => __collection(list.filter((n, idx) => typeof cb === "function" ? cb.call(n, idx, n) : n.matches?.(cb))),
    toArray: () => list.slice(),
    each: fn => { list.forEach((n, idx) => fn(idx, n)); return __collection(list); },
    map: fn => ({ get: () => list.map((n, idx) => fn(idx, n)) }),
  };
}
const cheerio = { load(html) {
  const doc = new DOMParser().parseFromString(String(html), "text/html");
  const $ = (sel, ctx) => {
    if (typeof sel !== "string") return __collection(sel?.length != null && !sel.nodeType ? sel : [sel]);
    const roots = ctx ? __collection(ctx).get() : [doc];
    return __collection(roots.flatMap(r => Array.from(r.querySelectorAll(sel))));
  };
  $.html = v => v ? v.outerHTML : doc.documentElement.outerHTML;
  $.root = () => __collection([doc.documentElement]);
  return $;
}};
${cryptoSource}
const CryptoJS = globalThis.CryptoJS;
async function axios(config, maybeConfig) {
  config = typeof config === "string" ? { ...(maybeConfig || {}), url: config } : { ...(config || {}) };
  const headers = { ...(config.headers || {}) };
  let body = config.data;
  if (body && typeof body === "object" && !(body instanceof FormData) && !(body instanceof URLSearchParams)) {
    body = JSON.stringify(body);
    if (!headers["Content-Type"]) headers["Content-Type"] = "application/json";
  }
  let url = String(config.url || "");
  if (config.baseURL) url = new URL(url, String(config.baseURL).replace(/\\/?$/, "/")).toString();
  if (config.params && typeof config.params === "object") {
    const u = new URL(url);
    Object.entries(config.params).forEach(([k, v]) => { if (v != null) u.searchParams.append(k, String(v)); });
    url = u.toString();
  }
  const res = await fetch(url, { method: config.method || "GET", headers, body, redirect: "follow" });
  const text = await res.text();
  let data = text;
  if (config.responseType !== "text") { try { data = JSON.parse(text); } catch {} }
  if (!res.ok) { const e = new Error("HTTP " + res.status); e.response = { status: res.status, data }; throw e; }
  return { data, status: res.status, statusText: res.statusText, headers: Object.fromEntries(res.headers.entries()), config };
}
axios.get = (u, c) => axios({ ...(c || {}), url: u, method: "GET" });
axios.post = (u, d, c) => axios({ ...(c || {}), url: u, data: d, method: "POST" });
axios.create = defaults => {
  const inst = (c, e) => axios(typeof c === "string" ? { ...(defaults || {}), ...(e || {}), url: c } : { ...(defaults || {}), ...(c || {}) });
  inst.get = (u, c) => inst({ ...(c || {}), url: u, method: "GET" });
  inst.post = (u, d, c) => inst({ ...(c || {}), url: u, data: d, method: "POST" });
  return inst;
};
axios.default = axios;
cheerio.default = cheerio;
function require(name) {
  if (["cheerio", "cheerio-without-node-native", "react-native-cheerio"].includes(name)) return cheerio;
  if (name === "crypto-js") return CryptoJS;
  if (name === "axios") return axios;
  throw new Error("Unsupported module in browser sandbox: " + name);
}
var module = { exports: {} }; var exports = module.exports;
try {
  (function() {\n${code}\n})();
  Promise.resolve().then(async () => {
    const fn = module.exports.getStreams || globalThis.getStreams;
    if (typeof fn !== "function") throw new Error("getStreams is not exported.");
    __send(true, (await fn(...__args)) || []);
  }).catch(e => __send(false, e?.message || String(e)));
} catch (e) { __send(false, e?.message || String(e)); }`;
}

async function runPluginScraper(
  scraper: PluginScraper,
  tmdbOrId: string,
  mediaType: "movie" | "series",
  season?: number,
  episode?: number,
  signal?: AbortSignal
): Promise<ExtensionStream[]> {
  if (typeof document === "undefined") return [];
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const token = crypto.randomUUID();
  const cryptoSource = await loadCryptoSource();
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

  const normType = mediaType === "series" ? "tv" : "movie";
  const source = buildPluginSandboxCode(token, scraper.code, cryptoSource, [
    tmdbOrId,
    normType,
    season,
    episode,
  ]);

  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  Object.assign(frame.style, {
    position: "fixed",
    width: "1px",
    height: "1px",
    right: "0",
    bottom: "0",
    opacity: "0",
    pointerEvents: "none",
  });
  frame.sandbox.add("allow-scripts");

  const rawResults = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
    let timer = 0;
    const cleanup = () => {
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      signal?.removeEventListener("abort", onAbort);
      frame.remove();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as { source?: string; token?: string; ok?: boolean; value?: unknown };
      if (
        ev.source === frame.contentWindow &&
        data?.source === "streamlah-plugin-sandbox-ready" &&
        data.token === token
      ) {
        frame.contentWindow?.postMessage(
          { source: "streamlah-plugin-sandbox-run", token, code: source },
          "*"
        );
        return;
      }
      if (
        ev.source !== frame.contentWindow ||
        data?.source !== "streamlah-plugin-sandbox" ||
        data.token !== token
      ) {
        return;
      }
      cleanup();
      if (data.ok) resolve(Array.isArray(data.value) ? (data.value as Array<Record<string, unknown>>) : []);
      else reject(new Error(String(data.value || "Plugin failed")));
    };
    timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`${scraper.name} timed out`));
    }, PLUGIN_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    signal?.addEventListener("abort", onAbort, { once: true });
    const hostUrl = new URL("/plugin-sandbox.html", window.location.origin);
    hostUrl.hash = encodeURIComponent(token);
    frame.src = hostUrl.toString();
    document.body.append(frame);
  });

  return rawResults.flatMap((item, idx): ExtensionStream[] => {
    const rawUrl =
      typeof item.url === "string"
        ? item.url
        : item.url && typeof item.url === "object" && typeof (item.url as { url?: unknown }).url === "string"
          ? String((item.url as { url: string }).url)
          : undefined;
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return [];
    const headers: Record<string, string> = {};
    if (item.headers && typeof item.headers === "object" && !Array.isArray(item.headers)) {
      for (const [k, v] of Object.entries(item.headers as Record<string, unknown>)) {
        if (k.toLowerCase() !== "range" && typeof v === "string" && v.trim()) {
          headers[k.trim()] = v;
        }
      }
    }
    const details = [item.quality, item.size, item.language]
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .join(" · ");
    return [
      {
        id: `plugin:${scraper.id}:${idx}:${rawUrl}`,
        name: String(item.name || scraper.name),
        title: String(item.title || ""),
        description: details,
        url: rawUrl,
        infoHash: typeof item.infoHash === "string" ? item.infoHash : undefined,
        headers: Object.keys(headers).length ? headers : undefined,
        addonName: scraper.name,
        addonLogo: scraper.logo,
        sourceKind: "plugin",
      },
    ];
  });
}

// ---------------- Progressive stream fetcher across all enabled browser extensions ----------------

function parseAddonStream(
  raw: Record<string, unknown>,
  addon: InstalledAddon,
  idx: number
): ExtensionStream {
  const hints =
    raw.behaviorHints && typeof raw.behaviorHints === "object" && !Array.isArray(raw.behaviorHints)
      ? (raw.behaviorHints as Record<string, unknown>)
      : undefined;
  const proxyReq =
    hints?.proxyHeaders &&
    typeof hints.proxyHeaders === "object" &&
    (hints.proxyHeaders as Record<string, unknown>).request &&
    typeof (hints.proxyHeaders as Record<string, unknown>).request === "object"
      ? ((hints.proxyHeaders as Record<string, unknown>).request as Record<string, unknown>)
      : undefined;

  const headers: Record<string, string> = {};
  if (proxyReq) {
    for (const [k, v] of Object.entries(proxyReq)) {
      if (typeof v === "string" && k.trim() && v.trim()) headers[k.trim()] = v;
    }
  }

  const subs: ExtensionStreamSubtitle[] = [];
  if (Array.isArray(raw.subtitles)) {
    for (const s of raw.subtitles.slice(0, 12)) {
      if (!s || typeof s !== "object") continue;
      const so = s as Record<string, unknown>;
      const su = typeof so.url === "string" ? so.url.trim() : "";
      if (!/^https?:\/\//i.test(su)) continue;
      subs.push({
        lang: String(so.lang || so.language || "Subtitle"),
        url: su,
      });
    }
  }

  const url = typeof raw.url === "string" && /^https?:\/\//i.test(raw.url.trim()) ? raw.url.trim() : undefined;
  const externalUrl =
    typeof raw.externalUrl === "string" && /^https?:\/\//i.test(raw.externalUrl.trim())
      ? raw.externalUrl.trim()
      : undefined;
  const infoHash = typeof raw.infoHash === "string" && raw.infoHash.trim() ? raw.infoHash.trim() : undefined;
  const videoSize = typeof hints?.videoSize === "number" && hints.videoSize > 0 ? hints.videoSize : undefined;
  const filename = typeof hints?.filename === "string" ? hints.filename : undefined;
  const addonName = addon.manifest?.name || addon.name;

  return {
    id: `addon:${addon.url}:${idx}:${url || infoHash || externalUrl || String(raw.title || raw.name || idx)}`,
    name: String(raw.name ?? addonName),
    title: String(raw.title ?? ""),
    description: String(raw.description ?? ""),
    url,
    externalUrl,
    infoHash,
    fileIdx: typeof raw.fileIdx === "number" ? raw.fileIdx : undefined,
    headers: Object.keys(headers).length ? headers : undefined,
    filename,
    videoSize,
    notWebReady: hints?.notWebReady === true,
    addonName,
    addonLogo: addon.manifest?.logo,
    sourceKind: "addon",
    subtitles: subs.length ? subs : undefined,
  };
}

export async function fetchAllExtensionStreams(opts: {
  type: "movie" | "series";
  streamId: string;
  baseId: string;
  tmdbId?: string;
  season?: number;
  episode?: number;
  addons: InstalledAddon[];
  plugins: PluginState;
  signal?: AbortSignal;
  onUpdate?: (statuses: AddonFetchStatus[], streams: ExtensionStream[]) => void;
}): Promise<{ statuses: AddonFetchStatus[]; streams: ExtensionStream[] }> {
  const { type, streamId, baseId, tmdbId, season, episode, addons, plugins, signal, onUpdate } = opts;
  const allowProxyFallback = loadAddonCorsRelay();

  const addonTargets = addons.filter(
    (a) => a.enabled && a.manifest && addonSupportsResource(a.manifest, "stream", type, baseId)
  );

  const normPluginType = type === "series" ? "tv" : "movie";
  const pluginTargets = tmdbId
    ? plugins.scrapers.filter(
        (s) =>
          s.enabled &&
          s.manifestEnabled &&
          s.supportedTypes
            .map((t) => (["series", "show", "other"].includes(t.toLowerCase()) ? "tv" : t.toLowerCase()))
            .includes(normPluginType)
      )
    : [];

  const statuses: AddonFetchStatus[] = [
    ...addonTargets.map((a) => ({
      name: a.manifest?.name || a.name,
      kind: "addon" as const,
      state: "loading" as const,
      count: 0,
    })),
    ...pluginTargets.map((p) => ({
      name: p.name,
      kind: "plugin" as const,
      state: "loading" as const,
      count: 0,
    })),
  ];

  const batches: ExtensionStream[][] = statuses.map(() => []);
  const emit = () => {
    if (!signal?.aborted) {
      onUpdate?.([...statuses], batches.flat());
    }
  };
  emit();

  const addonTasks = addonTargets.map(async (addon, index) => {
    try {
      const resourceUrl = buildResourceUrl(addon.url, "stream", type, streamId);
      const { data } = await fetchJsonSmart<{ streams?: Array<Record<string, unknown>> }>(resourceUrl, {
        timeoutMs: 20_000,
        signal,
        allowProxyFallback: allowProxyFallback || addon.viaProxy === true,
      });
      const list = Array.isArray(data?.streams)
        ? data.streams.map((s, idx) => parseAddonStream(s, addon, idx))
        : [];
      batches[index] = list;
      statuses[index] = {
        ...statuses[index],
        state: "done",
        count: list.length,
      };
    } catch (err) {
      statuses[index] = {
        ...statuses[index],
        state: "error",
        count: 0,
        error: err instanceof Error ? err.message : "Failed to fetch streams",
      };
    }
    emit();
  });

  const pluginOffset = addonTargets.length;
  const pluginTasks = pluginTargets.map(async (scraper, i) => {
    const slot = pluginOffset + i;
    try {
      const list = await runPluginScraper(scraper, tmdbId!, type, season, episode, signal);
      batches[slot] = list;
      statuses[slot] = {
        ...statuses[slot],
        state: "done",
        count: list.length,
      };
    } catch (err) {
      statuses[slot] = {
        ...statuses[slot],
        state: "error",
        count: 0,
        error: err instanceof Error ? err.message : "Plugin error",
      };
    }
    emit();
  });

  await Promise.all([...addonTasks, ...pluginTasks]);
  return { statuses, streams: batches.flat() };
}

// ---------------- Stream metadata extraction & browser playability classification ----------------

export function formatBytes(bytes?: number): string | undefined {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return undefined;
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2)} GB`;
  const mb = bytes / (1024 ** 2);
  return `${Math.round(mb)} MB`;
}

export function classifyStream(stream: ExtensionStream): StreamClassification {
  const combined = `${stream.name}\n${stream.title}\n${stream.description}\n${stream.filename || ""}\n${stream.url || ""}`;

  // Resolution badge
  let quality: string | undefined;
  if (/\b(2160p|4k|uhd)\b/i.test(combined)) quality = "4K";
  else if (/\b1080p\b/i.test(combined)) quality = "1080p";
  else if (/\b720p\b/i.test(combined)) quality = "720p";
  else if (/\b(480p|sd)\b/i.test(combined)) quality = "480p";

  // File size badge (either from behaviorHints.videoSize or parsed from title/description)
  let sizeLabel = formatBytes(stream.videoSize);
  if (!sizeLabel) {
    const m = /\b(\d+(?:\.\d+)?)\s*(GB|GiB|MB|MiB)\b/i.exec(combined);
    if (m) sizeLabel = `${m[1]} ${m[2].toUpperCase().replace("IB", "B")}`;
  }

  const needsHeaders = hasCustomRequestHeaders(stream.headers);

  if (!stream.url && stream.infoHash) {
    return {
      tier: "torrent",
      tierLabel: "Torrent (External)",
      quality,
      sizeLabel,
      formatLabel: "P2P",
      needsHeaders: false,
    };
  }
  if (!stream.url && stream.externalUrl) {
    return {
      tier: "external",
      tierLabel: "External Link",
      quality,
      sizeLabel,
      needsHeaders: false,
    };
  }
  if (!stream.url) {
    return {
      tier: "external",
      tierLabel: "Unavailable",
      quality,
      sizeLabel,
      needsHeaders: false,
    };
  }

  const isHls = isHlsSource(stream.url, undefined, stream.filename);
  const isMkv = isMatroskaOrLegacy(stream.url, stream.filename, combined);
  const riskyAudio = hasRiskyBrowserAudio(combined);

  let formatLabel: string | undefined;
  if (isHls) formatLabel = "HLS";
  else if (isMkv) formatLabel = "MKV";
  else if (/\.webm(?:$|[?#])/i.test(stream.url)) formatLabel = "WEBM";
  else if (/\.mp4(?:$|[?#])/i.test(stream.url) || /\.mp4\b/i.test(combined)) formatLabel = "MP4";

  if (isMkv || riskyAudio) {
    return {
      tier: "compat",
      tierLabel: isMkv ? "MKV · Compat" : "Audio · Compat",
      quality,
      sizeLabel,
      formatLabel,
      audioWarning: riskyAudio ? "Uses AC3/EAC3/DTS/TrueHD — auto-uses Movi WASM engine" : undefined,
      needsHeaders,
    };
  }

  return {
    tier: "fast",
    tierLabel: isHls ? "HLS · Fast" : "Direct · Fast",
    quality,
    sizeLabel,
    formatLabel,
    needsHeaders,
  };
}
