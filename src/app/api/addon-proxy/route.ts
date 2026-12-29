import { NextRequest, NextResponse } from "next/server";
import { isSafeRemoteUrl } from "@/lib/proxy-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 4 * 1024 * 1024; // 4 MB limit for addon manifests / stream JSON / plugin scripts
const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Accept, Content-Type",
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req: NextRequest) {
  const target = req.nextUrl.searchParams.get("url")?.trim() || "";
  if (!target || !isSafeRemoteUrl(target)) {
    return NextResponse.json(
      { error: "Invalid or blocked addon URL" },
      { status: 400, headers: CORS_HEADERS }
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 16_000);
  try {
    const upstream = await fetch(target, {
      method: "GET",
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "application/json, text/plain, */*",
      },
      redirect: "follow",
      signal: controller.signal,
    });

    if (!isSafeRemoteUrl(upstream.url)) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json(
        { error: "Blocked redirect destination" },
        { status: 403, headers: CORS_HEADERS }
      );
    }

    const declared = Number(upstream.headers.get("content-length") || 0);
    if (declared > MAX_BYTES) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json(
        { error: "Addon response exceeds 4 MB limit" },
        { status: 413, headers: CORS_HEADERS }
      );
    }

    const text = await upstream.text();
    if (text.length > MAX_BYTES) {
      return NextResponse.json(
        { error: "Addon response exceeds 4 MB limit" },
        { status: 413, headers: CORS_HEADERS }
      );
    }

    const ct = upstream.headers.get("content-type") || "application/json; charset=utf-8";
    return new NextResponse(text, {
      status: upstream.status,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": ct,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Addon proxy request failed" },
      { status: 502, headers: CORS_HEADERS }
    );
  } finally {
    clearTimeout(timer);
  }
}
