"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Play,
  Puzzle,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  classifyStream,
  fetchAllExtensionStreams,
  type AddonFetchStatus,
  type ExtensionStream,
  type InstalledAddon,
  type PluginState,
} from "@/lib/extensions";
import { formatQuality } from "@/lib/format";
import {
  buildStreamId,
  resolvePartyMedia,
  searchCinemeta,
  type ResolvedMediaCandidate,
  type ResolvedMediaTarget,
} from "@/lib/media-resolve";
import { mediaLabel, type PartyLink, type PartyMedia } from "@/lib/streamlah-party";

interface StreamPickerModalProps {
  media: PartyMedia;
  hostLink: PartyLink | null;
  activeStreamUrl: string | null;
  usingCustomStream: boolean;
  addons: InstalledAddon[];
  plugins: PluginState;
  onSelectExtensionStream: (stream: ExtensionStream) => void;
  onUseHostStream: () => void;
  onOpenExtensions: () => void;
  onClose: () => void;
  onToast: (msg: string, warn?: boolean) => void;
}

export function StreamPickerModal({
  media,
  hostLink,
  activeStreamUrl,
  usingCustomStream,
  addons,
  plugins,
  onSelectExtensionStream,
  onUseHostStream,
  onOpenExtensions,
  onClose,
  onToast,
}: StreamPickerModalProps) {
  const [resolving, setResolving] = useState(true);
  const [target, setTarget] = useState<ResolvedMediaTarget | null>(null);
  const [candidates, setCandidates] = useState<ResolvedMediaCandidate[]>([]);
  const [statuses, setStatuses] = useState<AddonFetchStatus[]>([]);
  const [streams, setStreams] = useState<ExtensionStream[]>([]);
  const [fetching, setFetching] = useState(false);

  const [selectedAddonFilter, setSelectedAddonFilter] = useState<string>("all");
  const [webPlayableOnly, setWebPlayableOnly] = useState(true);
  const [showManualSearch, setShowManualSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState(media.title);
  const [manualTmdb, setManualTmdb] = useState("");
  const [searchingMeta, setSearchingMeta] = useState(false);

  const fetchAbortRef = useRef<AbortController | null>(null);

  const enabledExtensionCount =
    addons.filter((a) => a.enabled && a.manifest).length +
    plugins.scrapers.filter((s) => s.enabled && s.manifestEnabled).length;

  const queryStreamsForTarget = useCallback(
    async (resolved: ResolvedMediaTarget) => {
      fetchAbortRef.current?.abort();
      const ctrl = new AbortController();
      fetchAbortRef.current = ctrl;
      setFetching(true);
      setStreams([]);
      setStatuses([]);
      setSelectedAddonFilter("all");
      try {
        await fetchAllExtensionStreams({
          type: resolved.type,
          streamId: resolved.streamId,
          baseId: resolved.id,
          tmdbId: resolved.tmdbId || manualTmdb.trim() || undefined,
          season: resolved.season,
          episode: resolved.episode,
          addons,
          plugins,
          signal: ctrl.signal,
          onUpdate: (nextStatuses, nextStreams) => {
            setStatuses(nextStatuses);
            setStreams(nextStreams);
          },
        });
      } finally {
        if (!ctrl.signal.aborted) setFetching(false);
      }
    },
    [addons, plugins, manualTmdb]
  );

  // Resolve PartyMedia -> IMDb/Stremio ID on open, then immediately query enabled extensions
  useEffect(() => {
    const ctrl = new AbortController();
    setResolving(true);
    setTarget(null);
    setCandidates([]);
    setStreams([]);
    setStatuses([]);

    resolvePartyMedia(media, ctrl.signal)
      .then((resolved) => {
        if (ctrl.signal.aborted) return;
        setResolving(false);
        setTarget(resolved);
        setCandidates(resolved?.candidates || []);
        if (resolved && enabledExtensionCount > 0) {
          void queryStreamsForTarget(resolved);
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setResolving(false);
      });

    return () => {
      ctrl.abort();
      fetchAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.key, addons.length, plugins.scrapers.length]);

  const handleManualSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) return;

    const type: "movie" | "series" = media.movie ? "movie" : "series";
    const season = media.movie ? undefined : (media.season ?? 1);
    const episode = media.movie ? undefined : media.episode;

    // Direct IMDb ID input (e.g. "tt0133093")
    if (/^tt\d{6,12}$/i.test(q)) {
      const nextTarget: ResolvedMediaTarget = {
        type,
        id: q.toLowerCase(),
        streamId: buildStreamId(type, q.toLowerCase(), season, episode),
        tmdbId: manualTmdb.trim() || undefined,
        season,
        episode,
        title: media.title,
        year: media.year,
        source: "manual",
        candidates,
      };
      setTarget(nextTarget);
      setShowManualSearch(false);
      void queryStreamsForTarget(nextTarget);
      return;
    }

    setSearchingMeta(true);
    try {
      const found = await searchCinemeta(q, type);
      setCandidates(found);
      if (found.length === 0) {
        onToast("No Cinemeta matches found. Try typing an IMDb ID like tt0133093.", true);
      }
    } finally {
      setSearchingMeta(false);
    }
  };

  const selectCandidate = (cand: ResolvedMediaCandidate) => {
    const season = cand.type === "series" ? (media.season ?? 1) : undefined;
    const episode = cand.type === "series" ? media.episode : undefined;
    const nextTarget: ResolvedMediaTarget = {
      type: cand.type,
      id: cand.id,
      streamId: buildStreamId(cand.type, cand.id, season, episode),
      tmdbId: cand.tmdbId || manualTmdb.trim() || undefined,
      season,
      episode,
      title: cand.name,
      year: cand.year ? Number(cand.year) || undefined : undefined,
      source: cand.source,
      candidates,
    };
    setTarget(nextTarget);
    setShowManualSearch(false);
    void queryStreamsForTarget(nextTarget);
  };

  const addonNamesWithResults = useMemo(() => {
    const set = new Set<string>();
    for (const s of streams) set.add(s.addonName);
    return [...set];
  }, [streams]);

  const classifiedStreams = useMemo(() => {
    return streams.map((s) => ({ stream: s, meta: classifyStream(s) }));
  }, [streams]);

  const visibleStreams = useMemo(() => {
    return classifiedStreams.filter(({ stream, meta }) => {
      if (selectedAddonFilter !== "all" && stream.addonName !== selectedAddonFilter) return false;
      if (webPlayableOnly && (meta.tier === "torrent" || meta.tier === "external")) return false;
      return true;
    });
  }, [classifiedStreams, selectedAddonFilter, webPlayableOnly]);

  const hiddenNonWebCount = useMemo(() => {
    if (!webPlayableOnly) return 0;
    return classifiedStreams.filter(({ stream, meta }) => {
      if (selectedAddonFilter !== "all" && stream.addonName !== selectedAddonFilter) return false;
      return meta.tier === "torrent" || meta.tier === "external";
    }).length;
  }, [classifiedStreams, selectedAddonFilter, webPlayableOnly]);

  const handleCopyLink = async (s: ExtensionStream) => {
    const link =
      s.url ||
      s.externalUrl ||
      (s.infoHash ? `magnet:?xt=urn:btih:${s.infoHash}` : "");
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      onToast(s.infoHash && !s.url ? "Copied magnet link" : "Copied stream URL");
    } catch {
      onToast("Could not copy to clipboard", true);
    }
  };

  return (
    <div
      className="sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Choose your own stream"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet-card modal-wide stream-picker-card">
        <div className="sheet-head">
          <div className="modal-head-title">
            <Sparkles size={18} />
            <div>
              <strong>Choose a stream</strong>
              <span className="modal-sub">
                {mediaLabel(media)}
                {target ? ` · ${target.streamId}` : ""}
              </span>
            </div>
          </div>
          <div className="modal-head-actions">
            <button
              type="button"
              className="mini-btn"
              onClick={() => setShowManualSearch((v) => !v)}
              title="Change matched title or enter IMDb ID"
            >
              <Search size={13} />
              Match
            </button>
            <button type="button" className="mini-btn" onClick={onOpenExtensions}>
              <Puzzle size={13} />
              Extensions ({enabledExtensionCount})
            </button>
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {/* Manual title match / IMDb override panel */}
          {(showManualSearch || (!resolving && !target)) && (
            <div className="match-panel">
              <form className="ext-install-form" onSubmit={handleManualSearch}>
                <input
                  type="text"
                  className="field-input"
                  placeholder="Search title or enter IMDb ID (e.g. tt0133093)"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <button type="submit" className="secondary" disabled={searchingMeta}>
                  {searchingMeta ? "Searching…" : "Find"}
                </button>
              </form>
              {plugins.scrapers.length > 0 && (
                <div className="match-tmdb-row">
                  <label htmlFor="manual-tmdb">Optional TMDB ID (for Nuvio JS plugins):</label>
                  <input
                    id="manual-tmdb"
                    className="field-input compact-input"
                    type="text"
                    placeholder="e.g. 603"
                    value={manualTmdb}
                    onChange={(e) => setManualTmdb(e.target.value)}
                  />
                </div>
              )}
              {candidates.length > 0 && (
                <div className="match-candidates">
                  {candidates.slice(0, 6).map((c) => (
                    <button
                      key={`${c.type}:${c.id}`}
                      type="button"
                      className={`match-cand${target?.id === c.id ? " on" : ""}`}
                      onClick={() => selectCandidate(c)}
                    >
                      <span>{c.name}</span>
                      <small>
                        {[c.year, c.id].filter(Boolean).join(" · ")}
                      </small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Host shared stream option (always top if available) */}
          {hostLink && (
            <div className="stream-section">
              <div className="ext-section-head">
                <span>Host&apos;s Shared Stream</span>
              </div>
              <button
                type="button"
                className={`stream-row host-row${!usingCustomStream && activeStreamUrl === hostLink.url ? " active" : ""}`}
                onClick={() => {
                  onUseHostStream();
                  onClose();
                }}
              >
                <div className="stream-row-icon">
                  {!usingCustomStream ? <Check size={16} /> : <Play size={16} />}
                </div>
                <div className="stream-row-body">
                  <div className="stream-row-name">
                    {hostLink.name || "Host's shared link"}
                  </div>
                  <div className="stream-badges">
                    <span className="s-badge live">Host&apos;s link</span>
                    {hostLink.quality > 0 && <span className="s-badge">{formatQuality(hostLink.quality)}</span>}
                    {hostLink.type && <span className="s-badge">{hostLink.type.toUpperCase()}</span>}
                    {!usingCustomStream && <span className="s-badge accent">Currently playing</span>}
                  </div>
                </div>
              </button>
            </div>
          )}

          {/* No extensions installed prompt */}
          {enabledExtensionCount === 0 ? (
            <div className="ext-empty big">
              <Puzzle size={26} />
              <strong>No browser extensions installed yet</strong>
              <span>
                Add your Stremio addons (like Torrentio, Comet, MediaFusion, WebStreamr, or Nuvio Streams) to pick your own smaller or faster stream whenever the host&apos;s link buffers or isn&apos;t shared.
              </span>
              <button type="button" className="primary compact-btn" onClick={onOpenExtensions}>
                Add Browser Extensions
              </button>
            </div>
          ) : (
            <>
              {/* Live extension query status pills */}
              <div className="picker-status-bar">
                <div className="picker-status-pills">
                  {resolving ? (
                    <span className="status-pill loading">Resolving title ID…</span>
                  ) : statuses.length === 0 ? (
                    <span className="status-pill">No enabled extensions support this title type</span>
                  ) : (
                    statuses.map((st, idx) => (
                      <span
                        key={`${st.name}:${idx}`}
                        className={`status-pill ${st.state}`}
                        title={st.error || undefined}
                      >
                        {st.name}
                        {st.state === "loading"
                          ? "…"
                          : st.state === "error"
                            ? " (err)"
                            : ` (${st.count})`}
                      </span>
                    ))
                  )}
                </div>
                {target && (
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={fetching || resolving}
                    onClick={() => void queryStreamsForTarget(target)}
                  >
                    <RefreshCw size={13} className={fetching ? "spin-icon" : ""} />
                    Refresh
                  </button>
                )}
              </div>

              {/* Addon filter tabs + web-playable filter */}
              {streams.length > 0 && (
                <div className="picker-filters">
                  <div className="filter-pills">
                    <button
                      type="button"
                      className={`filter-pill${selectedAddonFilter === "all" ? " on" : ""}`}
                      onClick={() => setSelectedAddonFilter("all")}
                    >
                      All ({streams.length})
                    </button>
                    {addonNamesWithResults.map((name) => (
                      <button
                        key={name}
                        type="button"
                        className={`filter-pill${selectedAddonFilter === name ? " on" : ""}`}
                        onClick={() => setSelectedAddonFilter(name)}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <label className="web-only-check">
                    <input
                      type="checkbox"
                      checked={webPlayableOnly}
                      onChange={(e) => setWebPlayableOnly(e.target.checked)}
                    />
                    <span>Browser-playable only</span>
                  </label>
                </div>
              )}

              {/* Multi-line stream results list */}
              <div className="stream-results-list">
                {(resolving || (fetching && streams.length === 0)) && (
                  <div className="picker-loading">
                    <div className="spinner" />
                    <span>Fetching streams from your extensions…</span>
                  </div>
                )}

                {!resolving && !fetching && visibleStreams.length === 0 && (
                  <div className="ext-empty">
                    {hiddenNonWebCount > 0 ? (
                      <>
                        Found {hiddenNonWebCount} torrent/external stream{hiddenNonWebCount === 1 ? "" : "s"}, but none have direct HTTP/HLS web URLs.{" "}
                        <button
                          type="button"
                          className="inline-link-btn"
                          onClick={() => setWebPlayableOnly(false)}
                        >
                          Show all {hiddenNonWebCount}
                        </button>
                      </>
                    ) : (
                      "No streams returned by your extensions for this title. Try clicking Match above to check the title ID."
                    )}
                  </div>
                )}

                {visibleStreams.map(({ stream, meta }) => {
                  const isCurrent = Boolean(usingCustomStream && stream.url && activeStreamUrl === stream.url);
                  const playableInBrowser = Boolean(stream.url);
                  const showDescription =
                    stream.description &&
                    stream.description.trim() !== stream.title.trim() &&
                    stream.description.trim() !== stream.name.trim();

                  return (
                    <div
                      key={stream.id}
                      className={`stream-row${isCurrent ? " active" : ""}${!playableInBrowser ? " non-web" : ""}`}
                    >
                      <button
                        type="button"
                        className="stream-row-main"
                        onClick={() => {
                          if (playableInBrowser) {
                            onSelectExtensionStream(stream);
                            onClose();
                          } else if (stream.externalUrl) {
                            window.open(stream.externalUrl, "_blank", "noopener,noreferrer");
                          } else {
                            void handleCopyLink(stream);
                          }
                        }}
                      >
                        <div className="stream-row-icon">
                          {stream.addonLogo ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={stream.addonLogo} alt="" />
                          ) : isCurrent ? (
                            <Check size={16} />
                          ) : playableInBrowser ? (
                            <Play size={16} />
                          ) : (
                            <ExternalLink size={15} />
                          )}
                        </div>

                        <div className="stream-row-body">
                          {/* Multi-line primary stream title / addon label */}
                          <div className="stream-row-head">
                            <span className="stream-addon-tag">{stream.addonName}</span>
                            {isCurrent && <span className="s-badge accent">Playing</span>}
                          </div>

                          <div className="stream-row-name">{stream.name || stream.addonName}</div>

                          {/* Multi-line detailed stream info (Torrentio / Comet / MediaFusion / AIOStreams) */}
                          {stream.title && stream.title.trim() !== stream.name.trim() && (
                            <div className="stream-row-detail">{stream.title}</div>
                          )}
                          {showDescription && (
                            <div className="stream-row-detail secondary">{stream.description}</div>
                          )}
                          {!stream.title && !showDescription && stream.filename && (
                            <div className="stream-row-detail secondary">{stream.filename}</div>
                          )}

                          <div className="stream-badges">
                            <span className={`s-badge tier-${meta.tier}`}>{meta.tierLabel}</span>
                            {meta.quality && <span className="s-badge">{meta.quality}</span>}
                            {meta.sizeLabel && <span className="s-badge">{meta.sizeLabel}</span>}
                            {meta.formatLabel && <span className="s-badge">{meta.formatLabel}</span>}
                            {meta.needsHeaders && <span className="s-badge warn">Headers</span>}
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        className="icon-btn stream-copy-btn"
                        title={stream.infoHash && !stream.url ? "Copy magnet link" : "Copy stream URL"}
                        aria-label="Copy stream link"
                        onClick={() => void handleCopyLink(stream)}
                      >
                        <Copy size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
