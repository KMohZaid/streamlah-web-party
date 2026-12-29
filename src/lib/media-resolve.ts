// Resolve Streamlah PartyMedia into IMDb / Stremio / TMDB identifiers so installed
// browser extensions (Stremio addons & Nuvio plugins) can query matching streams.

import type { PartyMedia } from "./streamlah-party";

export interface ResolvedMediaCandidate {
  id: string; // e.g. "tt0133093"
  type: "movie" | "series";
  name: string;
  year?: string;
  poster?: string;
  tmdbId?: string;
  source: "party" | "cinemeta";
}

export interface ResolvedMediaTarget {
  type: "movie" | "series";
  id: string; // Base title ID (e.g. "tt0133093" or "tmdb:603")
  streamId: string; // Full Stremio stream resource ID (e.g. "tt0944947:1:1" for S1E1)
  tmdbId?: string;
  season?: number;
  episode?: number;
  title: string;
  year?: number;
  source: "party" | "cinemeta" | "manual";
  candidates: ResolvedMediaCandidate[];
}

const IMDB_RE = /\b(tt\d{6,12})\b/i;
const TMDB_PREFIX_RE = /^tmdb:(\d+)$/i;

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[(\[（【]\s*\d{4}\s*[)\]）】]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function buildStreamId(
  type: "movie" | "series",
  baseId: string,
  season?: number,
  episode?: number
): string {
  if (type === "series" && episode != null) {
    const s = season ?? 1;
    // Don't double-append if baseId already contains :s:e
    if (/:\d+:\d+$/.test(baseId)) return baseId;
    return `${baseId}:${s}:${episode}`;
  }
  return baseId;
}

/** Extract direct IDs already sent by Streamlah Watch Party (Party.kt: ids, itemUrl, imdb). */
export function extractDirectPartyTarget(media: PartyMedia): ResolvedMediaTarget | null {
  const type: "movie" | "series" = media.movie ? "movie" : "series";
  const season = media.movie ? undefined : (media.season ?? 1);
  const episode = media.movie ? undefined : media.episode;

  // 1. Explicit IMDb ID sent by Streamlah
  if (media.imdb && /^tt\d{6,12}$/i.test(media.imdb)) {
    let tmdbId: string | undefined;
    if (media.byId && media.itemUrl.includes("|")) {
      const part = media.itemUrl.split("|")[1] || "";
      const m = TMDB_PREFIX_RE.exec(part);
      if (m) tmdbId = m[1];
    }
    const id = media.imdb;
    return {
      type,
      id,
      streamId: buildStreamId(type, id, season, episode),
      tmdbId,
      season,
      episode,
      title: media.title,
      year: media.year,
      source: "party",
      candidates: [
        {
          id,
          type,
          name: media.title,
          year: media.year ? String(media.year) : undefined,
          poster: media.poster,
          tmdbId,
          source: "party",
        },
      ],
    };
  }

  // 2. Streamlah `ids: true` itemUrl like "movie|tt0133093" or "series|tmdb:1399"
  if (media.byId && media.itemUrl.includes("|")) {
    const [rawKind, rawId] = media.itemUrl.split("|");
    const kind: "movie" | "series" =
      rawKind === "movie" ? "movie" : rawKind === "series" ? "series" : type;
    const cleanId = (rawId || "").trim();
    if (cleanId) {
      const tmdbMatch = TMDB_PREFIX_RE.exec(cleanId);
      return {
        type: kind,
        id: cleanId,
        streamId: buildStreamId(kind, cleanId, season, episode),
        tmdbId: tmdbMatch?.[1],
        season,
        episode,
        title: media.title,
        year: media.year,
        source: "party",
        candidates: [
          {
            id: cleanId,
            type: kind,
            name: media.title,
            year: media.year ? String(media.year) : undefined,
            poster: media.poster,
            tmdbId: tmdbMatch?.[1],
            source: "party",
          },
        ],
      };
    }
  }

  // 3. IMDb ID embedded inside itemUrl or videoUrl
  const embedded = IMDB_RE.exec(media.itemUrl) || IMDB_RE.exec(media.videoUrl);
  if (embedded) {
    const id = embedded[1].toLowerCase();
    return {
      type,
      id,
      streamId: buildStreamId(type, id, season, episode),
      season,
      episode,
      title: media.title,
      year: media.year,
      source: "party",
      candidates: [
        {
          id,
          type,
          name: media.title,
          year: media.year ? String(media.year) : undefined,
          poster: media.poster,
          source: "party",
        },
      ],
    };
  }

  return null;
}

/** Search Cinemeta (Stremio's public CORS-enabled metadata catalog) for matching IMDb IDs. */
export async function searchCinemeta(
  query: string,
  type: "movie" | "series",
  year?: number,
  signal?: AbortSignal
): Promise<ResolvedMediaCandidate[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];
  const url = `https://v3-cinemeta.strem.io/catalog/${type}/top/search=${encodeURIComponent(cleanQuery)}.json`;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const res = await fetch(url, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { metas?: Array<Record<string, unknown>> };
    const metas = Array.isArray(data?.metas) ? data.metas : [];
    const targetNorm = normalizeTitle(cleanQuery);

    const mapped: Array<{ item: ResolvedMediaCandidate; score: number }> = [];
    for (const meta of metas.slice(0, 15)) {
      const id = String(meta.id ?? meta.imdb_id ?? "").trim();
      const name = String(meta.name ?? "").trim();
      if (!id || !name) continue;
      const releaseInfo = String(meta.releaseInfo ?? meta.year ?? "").trim();
      const yearMatch = /\d{4}/.exec(releaseInfo);
      const itemYear = yearMatch ? Number(yearMatch[0]) : undefined;

      let score = 0;
      const norm = normalizeTitle(name);
      if (norm === targetNorm) score += 100;
      else if (norm.startsWith(targetNorm) || targetNorm.startsWith(norm)) score += 60;
      else if (norm.includes(targetNorm)) score += 30;
      if (year && itemYear) {
        if (itemYear === year) score += 45;
        else if (Math.abs(itemYear - year) === 1) score += 20;
      }
      if (id.startsWith("tt")) score += 15;

      mapped.push({
        score,
        item: {
          id,
          type,
          name,
          year: yearMatch?.[0] || (releaseInfo || undefined),
          poster: typeof meta.poster === "string" ? meta.poster : undefined,
          source: "cinemeta",
        },
      });
    }

    mapped.sort((a, b) => b.score - a.score);
    return mapped.map((x) => x.item);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Resolve a Streamlah PartyMedia object into a queryable Stremio/IMDb target. */
export async function resolvePartyMedia(
  media: PartyMedia,
  signal?: AbortSignal
): Promise<ResolvedMediaTarget | null> {
  const direct = extractDirectPartyTarget(media);
  const type: "movie" | "series" = media.movie ? "movie" : "series";
  const season = media.movie ? undefined : (media.season ?? 1);
  const episode = media.movie ? undefined : media.episode;

  if (direct && direct.id.startsWith("tt")) {
    return direct;
  }

  // Search Cinemeta (either because we had no ID or only a non-IMDb ID like tmdb:)
  const candidates = await searchCinemeta(media.title, type, media.year, signal);
  if (candidates.length > 0) {
    const top = candidates[0];
    return {
      type,
      id: top.id,
      streamId: buildStreamId(type, top.id, season, episode),
      tmdbId: direct?.tmdbId,
      season,
      episode,
      title: top.name,
      year: top.year ? Number(top.year) || media.year : media.year,
      source: "cinemeta",
      candidates: direct
        ? [direct.candidates[0], ...candidates.filter((c) => c.id !== direct.id)]
        : candidates,
    };
  }

  return direct;
}
