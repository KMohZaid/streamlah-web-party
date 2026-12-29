import { NextRequest, NextResponse } from "next/server";
import {
  decodeProxyToken,
  guessFilename,
  isSafeRemoteUrl,
  sanitizeUpstreamHeaders,
} from "@/lib/proxy-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function extFromContentType(ct: string, url: string): string {
  const low = ct.toLowerCase();
  if (low.includes("mpegurl") || low.includes("m3u8")) return "playlist.m3u8";
  if (low.includes("dash+xml")) return "manifest.mpd";
  if (low.includes("matroska") || low.includes("mkv")) return "media.mkv";
  if (low.includes("webm")) return "media.webm";
  if (low.includes("mp2t")) return "media.ts";
  if (low.includes("quicktime")) return "media.mov";
  if (low.includes("mp4")) return "media.mp4";
  return guessFilename(url);
}

export async function GET(req: NextRequest) {
  const payload = decodeProxyToken(req.nextUrl.searchParams.get("t"));
  if (!payload || !isSafeRemoteUrl(payload.u)) {
    return NextResponse.json({ ok: false, error: "Invalid URL" }, { status: 400 });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const headers = sanitizeUpstreamHeaders(payload.h, "bytes=0-1023");
    const upstream = await fetch(payload.u, {
      method: "GET",
      headers,
      redirect: "follow",
      signal: controller.signal,
    });

    if (!isSafeRemoteUrl(upstream.url)) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json({ ok: false, error: "Blocked redirect" }, { status: 403 });
    }

    const ct = upstream.headers.get("content-type") || "";
    const lowCt = ct.toLowerCase();

    // Read only the first chunk (up to 1KB) to sniff format
    let headBytes = new Uint8Array(0);
    if (upstream.body) {
      const reader = upstream.body.getReader();
      try {
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (total < 1024) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          chunks.push(value);
          total += value.byteLength;
        }
        headBytes = new Uint8Array(Math.min(total, 1024));
        let off = 0;
        for (const c of chunks) {
          const take = Math.min(c.byteLength, headBytes.byteLength - off);
          headBytes.set(c.subarray(0, take), off);
          off += take;
          if (off >= headBytes.byteLength) break;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    }

    const headText = new TextDecoder("utf-8", { fatal: false }).decode(headBytes).trimStart();
    const isHls =
      headText.startsWith("#EXTM3U") ||
      lowCt.includes("mpegurl") ||
      upstream.url.toLowerCase().includes(".m3u8");
    const isDash =
      headText.includes("<MPD") ||
      lowCt.includes("dash+xml") ||
      upstream.url.toLowerCase().includes(".mpd");

    // Detect Matroska/EBML magic bytes: 1A 45 DF A3
    const isMkv =
      headBytes.length >= 4 &&
      headBytes[0] === 0x1a &&
      headBytes[1] === 0x45 &&
      headBytes[2] === 0xdf &&
      headBytes[3] === 0xa3;

    const filename = isHls
      ? "playlist.m3u8"
      : isDash
        ? "manifest.mpd"
        : isMkv
          ? "media.mkv"
          : extFromContentType(ct, upstream.url);

    return NextResponse.json({
      ok: upstream.ok || upstream.status === 206,
      status: upstream.status,
      kind: isHls ? "hls" : isDash ? "dash" : "progressive",
      filename,
      contentType: ct,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Probe failed" },
      { status: 502 }
    );
  } finally {
    clearTimeout(timeout);
  }
}
