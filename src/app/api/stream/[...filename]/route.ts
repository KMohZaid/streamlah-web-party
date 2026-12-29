import { NextRequest, NextResponse } from "next/server";
import {
  decodeProxyToken,
  isSafeRemoteUrl,
  rewriteM3u8,
  sanitizeUpstreamHeaders,
} from "@/lib/proxy-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range, If-Range, Accept, Content-Type",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag, Last-Modified",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

async function handle(req: NextRequest, method: "GET" | "HEAD", params: Promise<{ filename: string[] }>) {
  const { filename } = await params;
  const joinedName = (filename || []).join("/").toLowerCase();
  const payload = decodeProxyToken(req.nextUrl.searchParams.get("t"));
  if (!payload || !isSafeRemoteUrl(payload.u)) {
    return NextResponse.json(
      { error: "Invalid or blocked stream URL" },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  const isLikelyM3u8Path = joinedName.endsWith(".m3u8");
  const reqRange = isLikelyM3u8Path ? null : req.headers.get("range");
  const reqIfRange = isLikelyM3u8Path ? null : req.headers.get("if-range");
  const upstreamHeaders = sanitizeUpstreamHeaders(payload.h, reqRange, reqIfRange);

  let upstream: Response;
  try {
    upstream = await fetch(payload.u, {
      method,
      headers: upstreamHeaders,
      redirect: "follow",
      signal: req.signal,
    });
  } catch (err) {
    if (req.signal.aborted) {
      return new NextResponse(null, { status: 499, headers: CORS_HEADERS });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Upstream stream fetch failed" },
      { status: 502, headers: CORS_HEADERS }
    );
  }

  if (!isSafeRemoteUrl(upstream.url)) {
    await upstream.body?.cancel().catch(() => {});
    return NextResponse.json({ error: "Blocked redirect destination" }, { status: 403, headers: CORS_HEADERS });
  }

  const ct = upstream.headers.get("content-type") || "";
  const lowCt = ct.toLowerCase();
  const isM3u8ByHint =
    joinedName.endsWith(".m3u8") ||
    lowCt.includes("mpegurl") ||
    lowCt.includes("m3u8");

  if (method === "GET" && upstream.ok && isM3u8ByHint && !reqRange) {
    const rawText = await upstream.text();
    if (rawText.trimStart().startsWith("#EXTM3U")) {
      const rewritten = rewriteM3u8(rawText, upstream.url, payload.h || {});
      return new NextResponse(rewritten, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }
    // Upstream didn't return M3U8 text despite hint; pass through text/bytes
    return new NextResponse(rawText, {
      status: upstream.status,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": ct || "application/octet-stream",
      },
    });
  }

  const resHeaders = new Headers(CORS_HEADERS);
  for (const key of [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "etag",
    "last-modified",
  ]) {
    const val = upstream.headers.get(key);
    if (val) resHeaders.set(key, val);
  }
  if (!resHeaders.has("content-type")) {
    if (joinedName.endsWith(".m3u8")) resHeaders.set("content-type", "application/vnd.apple.mpegurl");
    else if (joinedName.endsWith(".mpd")) resHeaders.set("content-type", "application/dash+xml");
    else if (joinedName.endsWith(".mkv")) resHeaders.set("content-type", "video/x-matroska");
    else if (joinedName.endsWith(".webm")) resHeaders.set("content-type", "video/webm");
    else if (joinedName.endsWith(".ts")) resHeaders.set("content-type", "video/mp2t");
    else resHeaders.set("content-type", "video/mp4");
  }
  resHeaders.set("cache-control", "no-store");

  return new NextResponse(method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: resHeaders,
  });
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ filename: string[] }> }) {
  return handle(req, "GET", ctx.params);
}

export async function HEAD(req: NextRequest, ctx: { params: Promise<{ filename: string[] }> }) {
  return handle(req, "HEAD", ctx.params);
}
