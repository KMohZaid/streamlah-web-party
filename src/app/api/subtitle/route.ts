import { NextRequest, NextResponse } from "next/server";
import { decodeProxyToken, isSafeRemoteUrl, sanitizeUpstreamHeaders } from "@/lib/proxy-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const payload = decodeProxyToken(req.nextUrl.searchParams.get("t"));
  if (!payload || !isSafeRemoteUrl(payload.u)) {
    return NextResponse.json({ error: "Invalid subtitle URL" }, { status: 400 });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const headers = sanitizeUpstreamHeaders(payload.h);
    const upstream = await fetch(payload.u, {
      method: "GET",
      headers,
      redirect: "follow",
      signal: controller.signal,
    });
    if (!isSafeRemoteUrl(upstream.url)) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json({ error: "Blocked redirect" }, { status: 403 });
    }
    if (!upstream.ok) {
      return NextResponse.json({ error: `Upstream returned ${upstream.status}` }, { status: 502 });
    }
    const text = await upstream.text();
    const lowUrl = upstream.url.toLowerCase();
    const format =
      lowUrl.includes(".ass") || lowUrl.includes(".ssa") || /^\[Script Info\]/m.test(text)
        ? "ass"
        : lowUrl.includes(".vtt") || text.trimStart().startsWith("WEBVTT")
          ? "vtt"
          : "srt";
    return NextResponse.json({ text, format });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not load subtitle" },
      { status: 502 }
    );
  } finally {
    clearTimeout(timeout);
  }
}
