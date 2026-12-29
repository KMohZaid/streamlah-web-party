// Browser playback analysis & engine routing.
// Adapted from Nuvio Web's playback diagnostics (https://github.com/lucaboox/nuvio-web/).

import type { EnginePreference } from "./storage";

const HLS_RE = /\.m3u8(?:$|[?#&])|\/hls\/|format=m3u8/i;
const DASH_RE = /\.mpd(?:$|[?#&])/i;
const MKV_RE = /\.(mkv|m2ts|avi|wmv|flv|ogv|mpg|mpeg|vob|divx)(?:$|[?#\s])/i;
const MP4_WEBM_RE = /\.(mp4|m4v|mov|webm)(?:$|[?#\s])/i;
const RISKY_AUDIO_RE = /\b(truehd|dts(?:-?hd)?|dts-?x|e-?ac-?3|eac3|ac-?3|ddp|dd\+|atmos|flac)\b/i;

export type PlaybackEngine = "fast" | "movi";

export interface StreamSourceInput {
  id: string;
  url: string;
  name: string;
  title?: string;
  description?: string;
  type?: string;
  quality?: number;
  filename?: string;
  headers?: Record<string, string>;
  subs?: Array<{ lang: string; url: string; headers?: Record<string, string> }>;
  origin: "host" | "extension";
  addonName?: string;
}

export function isAppleWebKit(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent) ||
    /iPad|iPhone|iPod/.test(navigator.userAgent)
  );
}

export function isHlsSource(url: string, typeHint?: string, filename?: string): boolean {
  const hint = (typeHint || "").toLowerCase();
  if (hint.includes("m3u8") || hint.includes("hls")) return true;
  return HLS_RE.test(url) || (filename ? /\.m3u8$/i.test(filename) : false);
}

export function isDashSource(url: string, typeHint?: string, filename?: string): boolean {
  const hint = (typeHint || "").toLowerCase();
  if (hint.includes("dash") || hint.includes("mpd")) return true;
  return DASH_RE.test(url) || (filename ? /\.mpd$/i.test(filename) : false);
}

export function isMatroskaOrLegacy(url: string, filename?: string, metaText?: string): boolean {
  const combined = `${filename || ""} ${url} ${metaText || ""}`;
  return MKV_RE.test(combined);
}

export function hasRiskyBrowserAudio(text: string): boolean {
  return RISKY_AUDIO_RE.test(text);
}

export function hasCustomRequestHeaders(headers?: Record<string, string>): boolean {
  if (!headers) return false;
  return Object.keys(headers).some((k) => {
    const low = k.toLowerCase().trim();
    return low !== "" && low !== "range" && low !== "accept";
  });
}

export function isMixedContent(url: string): boolean {
  if (typeof location === "undefined") return false;
  return location.protocol === "https:" && /^http:\/\//i.test(url);
}

/**
 * Pick the fastest reliable playback engine for a stream:
 * - "fast": Native hardware <video> + hls.js worker (instant startup, instant Range seek, zero WASM overhead).
 * - "movi": movi-player WASM/WebCodecs pipeline (handles MKV, AC3/EAC3/DTS/TrueHD, DASH, multi-track embedded audio/subs).
 */
export function choosePlaybackEngine(
  source: StreamSourceInput,
  pref: EnginePreference
): PlaybackEngine {
  if (pref === "fast") return "fast";
  if (pref === "movi") return "movi";

  if (isDashSource(source.url, source.type, source.filename)) {
    return "movi";
  }

  // HLS always performs best on hls.js / Safari native HLS
  if (isHlsSource(source.url, source.type, source.filename)) {
    return "fast";
  }

  const descriptor = `${source.name || ""} ${source.title || ""} ${source.description || ""} ${source.filename || ""}`;
  const isMkv = isMatroskaOrLegacy(source.url, source.filename, descriptor);
  const riskyAudio = hasRiskyBrowserAudio(descriptor);

  // Safari/iOS cannot open .mkv natively at all; Chromium opens .mkv video but silently drops AC3/EAC3/DTS/TrueHD
  if (isMkv) {
    if (isAppleWebKit() || riskyAudio) return "movi";
    // Even plain MKV is safer in movi WASM if audio codec is unknown, unless filename is explicitly MP4/WebM
    if (!MP4_WEBM_RE.test(source.url)) return "movi";
  }

  // MP4/WebM with explicitly flagged TrueHD/DTS/AC3/EAC3 audio -> movi decodes audio reliably
  if (riskyAudio && !isAppleWebKit()) {
    return "movi";
  }

  // Default: fast hardware <video> (instant startup, low latency seek)
  return "fast";
}

/**
 * Decide whether the browser should connect directly to the stream URL (zero proxy hop!)
 * or use our lightweight relay (only when custom headers or HTTPS mixed-content require it).
 */
export function shouldUseDirectDelivery(source: StreamSourceInput): boolean {
  if (hasCustomRequestHeaders(source.headers)) return false;
  if (isMixedContent(source.url)) return false;
  return true;
}

/**
 * Detect silent audio on Chromium where video decodes fine but AC3/EAC3/DTS audio is silently rejected.
 * Technique from Nuvio Web (https://github.com/lucaboox/nuvio-web/).
 */
export function audioIsSilent(element: HTMLVideoElement): boolean {
  const media = element as HTMLVideoElement & {
    webkitAudioDecodedByteCount?: number;
    webkitVideoDecodedByteCount?: number;
  };
  if (typeof media.webkitAudioDecodedByteCount !== "number") return false;
  return (
    (media.webkitVideoDecodedByteCount ?? 0) > 0 &&
    media.webkitAudioDecodedByteCount === 0
  );
}
