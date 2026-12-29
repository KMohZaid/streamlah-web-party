export interface ProxyPayload {
  u: string;
  h?: Record<string, string>;
}

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

const HOP_BY_HOP = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "accept-encoding",
]);

function toBase64Url(str: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(token: string): string {
  const padded = token.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((token.length + 3) % 4);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(padded, "base64").toString("utf8");
  }
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeProxyToken(payload: ProxyPayload): string {
  const clean: ProxyPayload = { u: payload.u };
  if (payload.h && Object.keys(payload.h).length > 0) {
    clean.h = payload.h;
  }
  return toBase64Url(JSON.stringify(clean));
}

export function decodeProxyToken(token: string | null): ProxyPayload | null {
  if (!token || token.length > 16384) return null;
  try {
    const parsed = JSON.parse(fromBase64Url(token));
    if (!parsed || typeof parsed !== "object" || typeof parsed.u !== "string") return null;
    const h: Record<string, string> = {};
    if (parsed.h && typeof parsed.h === "object" && !Array.isArray(parsed.h)) {
      for (const [k, v] of Object.entries(parsed.h).slice(0, 16)) {
        if (typeof v === "string" && k.length <= 64 && v.length <= 2000) {
          h[k] = v;
        }
      }
    }
    return { u: parsed.u, h };
  } catch {
    return null;
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function inCidr(ipInt: number, base: string, bits: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/** Reject loopback, LAN, CGNAT (including Tailscale), link-local and non-HTTP URLs. */
export function isSafeRemoteUrl(raw: string): boolean {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 4096) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".ts.net")
  ) {
    return false;
  }
  const v4 = ipv4ToInt(host);
  if (v4 !== null) {
    if (
      inCidr(v4, "0.0.0.0", 8) ||
      inCidr(v4, "10.0.0.0", 8) ||
      inCidr(v4, "100.64.0.0", 10) || // CGNAT / Tailscale
      inCidr(v4, "127.0.0.0", 8) ||
      inCidr(v4, "169.254.0.0", 16) ||
      inCidr(v4, "172.16.0.0", 12) ||
      inCidr(v4, "192.168.0.0", 16) ||
      inCidr(v4, "224.0.0.0", 4) ||
      inCidr(v4, "240.0.0.0", 4)
    ) {
      return false;
    }
    return true;
  }
  if (host.includes(":")) {
    // IPv6 loopback, link-local, unique-local, mapped IPv4
    if (
      host === "::" ||
      host === "::1" ||
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("::ffff:")
    ) {
      return false;
    }
  }
  return true;
}

export function sanitizeUpstreamHeaders(
  input?: Record<string, string>,
  range?: string | null,
  ifRange?: string | null
): Record<string, string> {
  const out: Record<string, string> = {};
  let hasUa = false;
  if (input) {
    for (const [k, v] of Object.entries(input).slice(0, 16)) {
      const low = k.toLowerCase().trim();
      if (!low || HOP_BY_HOP.has(low) || low === "authorization") continue;
      if (low === "user-agent") hasUa = true;
      out[k.trim()] = v;
    }
  }
  if (!hasUa) out["User-Agent"] = DEFAULT_UA;
  if (range) out["Range"] = range;
  if (ifRange) out["If-Range"] = ifRange;
  return out;
}

export function guessFilename(url: string, typeHint?: string): string {
  const hint = (typeHint || "").toLowerCase();
  if (hint.includes("m3u8") || hint.includes("hls")) return "playlist.m3u8";
  if (hint.includes("dash") || hint.includes("mpd")) return "manifest.mpd";
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    if (pathname.endsWith(".m3u8") || pathname.includes(".m3u8")) return "playlist.m3u8";
    if (pathname.endsWith(".mpd") || pathname.includes(".mpd")) return "manifest.mpd";
    const match = pathname.match(/\.(mp4|mkv|webm|mov|ts|m4s|m4v|avi|aac|mp3|vtt|srt|ass|key)$/);
    if (match) return `media.${match[1]}`;
  } catch {
    // fall through
  }
  if (url.toLowerCase().includes(".m3u8")) return "playlist.m3u8";
  if (url.toLowerCase().includes(".mpd")) return "manifest.mpd";
  return "media.mp4";
}

export function buildStreamProxyUrl(
  url: string,
  headers?: Record<string, string>,
  filenameOverride?: string,
  typeHint?: string
): string {
  const filename = filenameOverride || guessFilename(url, typeHint);
  const token = encodeProxyToken({ u: url, h: headers });
  return `/api/stream/${filename}?t=${encodeURIComponent(token)}`;
}

export function buildSubtitleProxyUrl(url: string, headers?: Record<string, string>): string {
  const token = encodeProxyToken({ u: url, h: headers });
  return `/api/subtitle?t=${encodeURIComponent(token)}`;
}

function wrapUri(rawUri: string, baseUrl: string, headers: Record<string, string>, forceM3u8 = false): string {
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) return rawUri;
  let resolved: string;
  try {
    resolved = new URL(trimmed, baseUrl).toString();
  } catch {
    return rawUri;
  }
  if (!isSafeRemoteUrl(resolved)) return rawUri;
  const filename = forceM3u8 ? "variant.m3u8" : guessFilename(resolved);
  return buildStreamProxyUrl(resolved, headers, filename);
}

/** Rewrite all segment, variant playlist, key, map and media URIs in an HLS M3U8 playlist to go through /api/stream. */
export function rewriteM3u8(text: string, baseUrl: string, headers: Record<string, string>): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let expectVariantPlaylist = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (trimmed.startsWith("#EXT-X-STREAM-INF")) {
        expectVariantPlaylist = true;
      }
      // Rewrite URI="..." attributes inside HLS tags (#EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, #EXT-X-I-FRAME-STREAM-INF, etc.)
      if (trimmed.includes("URI=")) {
        const isSubPlaylistTag =
          trimmed.startsWith("#EXT-X-MEDIA") || trimmed.startsWith("#EXT-X-I-FRAME-STREAM-INF");
        const rewritten = line.replace(/URI=(["'])([^"']+)\1/g, (_m, q: string, uri: string) => {
          const proxied = wrapUri(uri, baseUrl, headers, isSubPlaylistTag && !/\.(vtt|webvtt|srt)(\?|$)/i.test(uri));
          return `URI=${q}${proxied}${q}`;
        });
        out.push(rewritten);
      } else {
        out.push(line);
      }
      continue;
    }
    // Non-comment line is a media segment or variant playlist URI
    out.push(wrapUri(trimmed, baseUrl, headers, expectVariantPlaylist));
    expectVariantPlaylist = false;
  }

  return out.join("\n");
}
