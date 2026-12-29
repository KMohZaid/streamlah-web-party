"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Puzzle, Sparkles } from "lucide-react";
import { ChatAndReactions, type IncomingReaction } from "@/components/ChatAndReactions";
import { ExtensionsModal } from "@/components/ExtensionsModal";
import { JoinScreen } from "@/components/JoinScreen";
import { PlayerStage, type PlaybackIssueState } from "@/components/PlayerStage";
import { StreamPickerModal } from "@/components/StreamPickerModal";
import {
  readStoredAddons,
  readStoredPlugins,
  saveStoredAddons,
  saveStoredPlugins,
  type ExtensionStream,
  type InstalledAddon,
  type PluginState,
} from "@/lib/extensions";
import { faceColour, formatQuality, initial, runtime } from "@/lib/format";
import type { PlaybackEngine, StreamSourceInput } from "@/lib/playback-routing";
import {
  loadEnginePref,
  loadSavedName,
  saveDisplayName,
  saveEnginePref,
  type EnginePreference,
} from "@/lib/storage";
import {
  checkRoomExists,
  DEFAULT_PARTY_SERVER,
  formatPartyCode,
  mayControlRoom,
  mediaLabel,
  parsePartyCode,
  PARTY_PROBLEM_TEXT,
  StreamlahPartyClient,
  type PartyChat,
  type PartyLineState,
  type PartyRoom,
} from "@/lib/streamlah-party";

interface ToastItem {
  id: number;
  text: string;
  warn?: boolean;
}

interface WatchPartyAppProps {
  initialCode?: string;
  serverOverride?: string;
  initialPackCode?: string;
}

export function WatchPartyApp({ initialCode, serverOverride, initialPackCode }: WatchPartyAppProps) {
  const server = serverOverride?.trim() || DEFAULT_PARTY_SERVER;
  const [savedName, setSavedName] = useState("");
  const [phase, setPhase] = useState<"join" | "connecting" | "in-room">("join");
  const [joiningBusy, setJoiningBusy] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Local browser extensions (Stremio addons + Nuvio plugin repos)
  const [addons, setAddons] = useState<InstalledAddon[]>([]);
  const [plugins, setPlugins] = useState<PluginState>({ repositories: [], scrapers: [] });
  const [extensionsOpen, setExtensionsOpen] = useState(Boolean(initialPackCode));
  const [streamPickerOpen, setStreamPickerOpen] = useState(false);

  // Player preferences & active custom stream selection
  const [enginePref, setEnginePref] = useState<EnginePreference>("auto");
  const [activeEngineInfo, setActiveEngineInfo] = useState<{
    engine: PlaybackEngine;
    delivery: "direct" | "proxy";
    hls: boolean;
  } | null>(null);
  const [customSelection, setCustomSelection] = useState<{
    forM: number;
    stream: ExtensionStream;
  } | null>(null);
  const [hostSwitchedNotice, setHostSwitchedNotice] = useState<string | null>(null);

  // Watch party live state
  const [partyCode, setPartyCode] = useState<string>("");
  const [room, setRoom] = useState<PartyRoom | null>(null);
  const [line, setLine] = useState<PartyLineState>("connecting");
  const [chats, setChats] = useState<PartyChat[]>([]);
  const [lastIncomingChat, setLastIncomingChat] = useState<PartyChat | null>(null);
  const [lastIncomingReaction, setLastIncomingReaction] = useState<IncomingReaction | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [posterHidden, setPosterHidden] = useState(false);
  const [playbackIssue, setPlaybackIssue] = useState<PlaybackIssueState | null>(null);

  const clientRef = useRef<StreamlahPartyClient | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const reactionSeqRef = useRef(0);
  const toastSeqRef = useRef(0);
  const prevHostLinkRef = useRef<{ m: number; url: string } | null>(null);

  const pushToast = useCallback((text: string, warn = false) => {
    const id = ++toastSeqRef.current;
    setToasts((prev) => [...prev.slice(-2), { id, text, warn }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3000);
  }, []);

  // Hydrate saved name, local browser extensions, and player preferences on mount
  useEffect(() => {
    setSavedName(loadSavedName());
    setAddons(readStoredAddons());
    setPlugins(readStoredPlugins());
    setEnginePref(loadEnginePref());
  }, []);

  const handleNameChange = useCallback((next: string) => {
    setSavedName(next);
    saveDisplayName(next);
  }, []);

  const handleAddonsChange = useCallback((next: InstalledAddon[]) => {
    setAddons(next);
    saveStoredAddons(next);
  }, []);

  const handlePluginsChange = useCallback((next: PluginState) => {
    setPlugins(next);
    saveStoredPlugins(next);
  }, []);

  const handleEnginePrefChange = useCallback(
    (pref: EnginePreference) => {
      setEnginePref(pref);
      saveEnginePref(pref);
      pushToast(
        pref === "auto"
          ? "Player engine: Auto (Fast native/HLS + Movi WASM for MKV/AC3)"
          : pref === "fast"
            ? "Player engine: Fast (Native video / HLS.js)"
            : "Player engine: Compat (Movi WASM / WebCodecs)"
      );
    },
    [pushToast]
  );

  // Sync visual viewport keyboard offset for mobile chat dock
  useEffect(() => {
    const syncKeyboard = () => {
      const vv = window.visualViewport;
      let kb = vv ? Math.round(window.innerHeight - vv.height - vv.offsetTop) : 0;
      if (kb < 60) kb = 0;
      document.documentElement.style.setProperty("--kb", `${kb}px`);
    };
    window.visualViewport?.addEventListener("resize", syncKeyboard);
    window.visualViewport?.addEventListener("scroll", syncKeyboard);
    window.addEventListener("resize", syncKeyboard);
    return () => {
      window.visualViewport?.removeEventListener("resize", syncKeyboard);
      window.visualViewport?.removeEventListener("scroll", syncKeyboard);
      window.removeEventListener("resize", syncKeyboard);
    };
  }, []);

  // Report away state when browser tab is backgrounded / foregrounded
  useEffect(() => {
    const onVis = () => {
      clientRef.current?.sendAway(document.hidden);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // Automatically clear custom stream override when host moves to a different movie/episode (room.m changes),
  // and notify when host switches stream link on the same movie/episode!
  useEffect(() => {
    if (!room) {
      prevHostLinkRef.current = null;
      setCustomSelection(null);
      setHostSwitchedNotice(null);
      return;
    }

    if (customSelection && customSelection.forM !== room.m) {
      setCustomSelection(null);
      setHostSwitchedNotice(null);
    }

    const curUrl = room.link?.url || "";
    const prev = prevHostLinkRef.current;
    if (prev && prev.m === room.m && curUrl && prev.url && curUrl !== prev.url) {
      const newLabel = room.link?.name?.split("\n")[0]?.trim() || "a new stream";
      if (customSelection && customSelection.forM === room.m) {
        setHostSwitchedNotice(`Host switched to ${newLabel}`);
      } else {
        pushToast(`Host switched stream to ${newLabel}`);
      }
    }
    if (curUrl) {
      prevHostLinkRef.current = { m: room.m, url: curUrl };
    } else if (!prev || prev.m !== room.m) {
      prevHostLinkRef.current = { m: room.m, url: "" };
    }
  }, [room, customSelection, pushToast]);

  // Compute the active stream source (either the user's chosen extension stream for this room.m, or the host's shared link)
  const usingCustomStream = Boolean(customSelection && room && customSelection.forM === room.m && customSelection.stream.url);

  const activeSource: StreamSourceInput | null = useMemo(() => {
    if (!room?.media) return null;
    if (customSelection && customSelection.forM === room.m && customSelection.stream.url) {
      const s = customSelection.stream;
      return {
        id: s.id,
        url: s.url!,
        name: s.name || s.addonName,
        title: s.title,
        description: s.description,
        filename: s.filename,
        headers: s.headers,
        subs: s.subtitles,
        origin: "extension",
        addonName: s.addonName,
      };
    }
    if (room.link?.url) {
      return {
        id: `host:${room.m}:${room.link.url}`,
        url: room.link.url,
        name: room.link.name || "Host's shared stream",
        type: room.link.type,
        quality: room.link.quality,
        headers: room.link.headers,
        subs: room.link.subs,
        origin: "host",
      };
    }
    return null;
  }, [room, customSelection]);

  // Tell Streamlah server whether we are actively watching a stream so we never stall the room when no link is playing
  const hasPlayableSource = Boolean(activeSource?.url);
  useEffect(() => {
    if (phase !== "in-room" || line !== "connected") return;
    clientRef.current?.sendWatching(hasPlayableSource);
  }, [phase, line, hasPlayableSource, room?.m]);

  // Reset poster error visibility whenever media poster changes
  useEffect(() => {
    setPosterHidden(false);
  }, [room?.media?.poster]);

  // Update browser tab title
  useEffect(() => {
    if (room?.media) {
      document.title = `${mediaLabel(room.media)} · Streamlah Watch Party`;
    } else if (partyCode) {
      document.title = `Party ${formatPartyCode(partyCode)} · Streamlah Watch Party`;
    } else {
      document.title = "Streamlah Watch Party";
    }
  }, [room?.media, partyCode]);

  // Clean up WebSocket on unmount
  useEffect(() => {
    return () => {
      clientRef.current?.leave();
      clientRef.current = null;
    };
  }, []);

  const joinParty = useCallback(
    async (rawCode: string, displayName: string) => {
      const code = parsePartyCode(rawCode);
      if (!code) {
        setJoinError(PARTY_PROBLEM_TEXT.unknown);
        return;
      }
      const cleanName = displayName.trim().slice(0, 30) || "Web Guest";
      setSavedName(cleanName);
      saveDisplayName(cleanName);

      setJoiningBusy(true);
      setJoinError(null);

      const exists = await checkRoomExists(code, server);
      if (exists === false) {
        setJoiningBusy(false);
        setJoinError(PARTY_PROBLEM_TEXT.unknown);
        return;
      }
      if (exists === null) {
        setJoiningBusy(false);
        setJoinError(PARTY_PROBLEM_TEXT.offline);
        return;
      }

      clientRef.current?.leave();
      clientRef.current = null;

      setPartyCode(code);
      setRoom(null);
      setChats([]);
      setCustomSelection(null);
      setHostSwitchedNotice(null);
      setLastIncomingChat(null);
      setLastIncomingReaction(null);
      setPlaybackIssue(null);
      setPhase("connecting");
      setJoiningBusy(false);

      try {
        const url = new URL(window.location.href);
        url.searchParams.set("code", code);
        window.history.replaceState({}, "", url.toString());
      } catch {
        // ignore
      }

      const client = new StreamlahPartyClient({
        code,
        name: cleanName,
        avatar:
          Math.abs(
            cleanName.split("").reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 0)
          ) % 16,
        server,
        handlers: {
          onRoom: (nextRoom) => {
            setRoom(nextRoom);
            setPhase("in-room");
          },
          onLine: (nextLine, problem) => {
            setLine(nextLine);
            if (nextLine === "ended") {
              clientRef.current = null;
              setRoom(null);
              setCustomSelection(null);
              setPhase("join");
              setJoinError(problem ? PARTY_PROBLEM_TEXT[problem] : PARTY_PROBLEM_TEXT.over);
            }
          },
          onChatsHistory: (list) => {
            setChats([...list]);
          },
          onChat: (chat) => {
            setChats((prev) => {
              if (prev.some((x) => x.n === chat.n)) return prev;
              return [...prev, chat].slice(-80);
            });
            setLastIncomingChat(chat);
          },
          onReact: (r) => {
            setLastIncomingReaction({
              id: ++reactionSeqRef.current,
              from: r.from,
              name: r.name,
              emoji: r.e,
            });
          },
          onComing: (c) => {
            pushToast(c.joined ? `${c.name} joined the party` : `${c.name} left the party`);
          },
          onRateLimit: () => {
            pushToast("Slow down — too many messages at once", true);
          },
        },
      });

      clientRef.current = client;
      client.open();
    },
    [pushToast, server]
  );

  const handleLeave = () => {
    clientRef.current?.leave();
    clientRef.current = null;
    setRoom(null);
    setChats([]);
    setCustomSelection(null);
    setHostSwitchedNotice(null);
    setPlaybackIssue(null);
    setStreamPickerOpen(false);
    setPhase("join");
    setJoinError(null);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    document.body.classList.remove("is-full");
  };

  const handleCopyCode = async () => {
    if (!partyCode) return;
    try {
      await navigator.clipboard.writeText(partyCode);
      pushToast(`Copied party code ${formatPartyCode(partyCode)}`);
    } catch {
      pushToast(`Party code: ${formatPartyCode(partyCode)}`);
    }
  };

  const handleSendChat = useCallback(
    (text: string) => {
      const ok = clientRef.current?.sendChat(text) ?? false;
      if (!ok) pushToast("Not connected to the party", true);
      return ok;
    },
    [pushToast]
  );

  const handleSendReact = useCallback(
    (emoji: string) => {
      const ok = clientRef.current?.sendReact(emoji) ?? false;
      if (!ok) pushToast("Not connected to the party", true);
      return ok;
    },
    [pushToast]
  );

  const enabledExtensionCount =
    addons.filter((a) => a.enabled && a.manifest).length +
    plugins.scrapers.filter((s) => s.enabled && s.manifestEnabled).length;

  if (phase === "join") {
    return (
      <>
        <JoinScreen
          initialCode={initialCode || partyCode}
          savedName={savedName}
          extensionCount={enabledExtensionCount}
          error={joinError}
          busy={joiningBusy}
          onNameChange={handleNameChange}
          onOpenExtensions={() => setExtensionsOpen(true)}
          onJoin={joinParty}
        />

        <div className="toasts" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast${t.warn ? " warn" : ""}`}>
              {t.text}
            </div>
          ))}
        </div>

        {extensionsOpen && (
          <ExtensionsModal
            addons={addons}
            plugins={plugins}
            initialPackCode={initialPackCode}
            onAddonsChange={handleAddonsChange}
            onPluginsChange={handlePluginsChange}
            onClose={() => setExtensionsOpen(false)}
            onToast={pushToast}
          />
        )}
      </>
    );
  }

  if (phase === "connecting" && !room) {
    return (
      <div className="screen">
        <div className="card-screen">
          <div style={{ display: "grid", placeItems: "center" }}>
            <div className="spinner" aria-label="Joining the watch party" />
          </div>
          <h1>Joining {formatPartyCode(partyCode)}…</h1>
          <p>Connecting to Streamlah Watch Party</p>
          <button type="button" className="secondary" onClick={handleLeave}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const members = room?.members || [];
  const hostMember = members.find((m) => m.id === room?.host);
  const isHost = Boolean(room && room.you === room.host);
  const canControl = mayControlRoom(room);
  const media = room?.media || null;
  const link = room?.link || null;
  const waitingNames = members
    .filter((m) => room?.waiting.includes(m.id))
    .map((m) => (m.id === room?.you ? "you" : m.name));

  const topTitle = media ? mediaLabel(media) : "Streamlah Watch Party";
  const topSub = media
    ? [
        usingCustomStream && activeSource?.addonName
          ? `Your stream (${activeSource.addonName})`
          : media.source || null,
        !usingCustomStream && link?.quality ? formatQuality(link.quality) : null,
        room?.cut?.length ? runtime(room.cut.length) : null,
        activeSource ? (room?.playing ? "Playing" : "Paused") : "Stream link not shared",
      ]
        .filter(Boolean)
        .join(" · ")
    : "Waiting for host to play something…";

  const whoSummary = [
    members.length === 1 ? "Just you" : `${members.length} in party`,
    isHost ? "You're hosting" : hostMember ? `Host ${hostMember.name}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  // Multi-line active stream description text (supports multi-line stream names/titles/descriptions!)
  const activeStreamMultiline = activeSource
    ? [
        activeSource.name,
        activeSource.title && activeSource.title.trim() !== activeSource.name.trim()
          ? activeSource.title
          : null,
        activeSource.description &&
        activeSource.description.trim() !== activeSource.title?.trim() &&
        activeSource.description.trim() !== activeSource.name.trim()
          ? activeSource.description
          : null,
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  return (
    <div id="app">
      <header className="topbar">
        <div className="top-text">
          <h1>{topTitle}</h1>
          <div className="top-sub">{topSub}</div>
        </div>

        {line !== "connected" && (
          <span className={`conn${line === "ended" ? " bad" : ""}`}>
            {line === "lost" ? "Reconnecting…" : "Connecting…"}
          </span>
        )}

        <div className="faces" aria-hidden="true">
          {members.slice(0, 5).map((m) => (
            <span
              key={m.id}
              className={`face${m.away ? " away" : ""}`}
              title={`${m.name}${m.id === room?.host ? " (Host)" : ""}`}
              style={{ background: faceColour(m.name) }}
            >
              {initial(m.name)}
            </span>
          ))}
        </div>

        <span className="top-who">{whoSummary}</span>

        <button
          type="button"
          className="ext-top-btn"
          title="Manage local browser extensions"
          onClick={() => setExtensionsOpen(true)}
        >
          <Puzzle size={14} />
          <span className="ext-top-label">Extensions</span>
          {enabledExtensionCount > 0 && <span className="ext-top-count">{enabledExtensionCount}</span>}
        </button>

        <button
          type="button"
          className="code-pill"
          title="Copy watch party code"
          onClick={handleCopyCode}
        >
          {formatPartyCode(partyCode)}
        </button>

        <button type="button" className="leave-btn" onClick={handleLeave}>
          Leave
        </button>
      </header>

      <main>
        <PlayerStage
          client={clientRef.current}
          room={room}
          activeSource={activeSource}
          enginePref={enginePref}
          extensionCount={enabledExtensionCount}
          shellRef={shellRef}
          onToast={pushToast}
          onPlaybackIssue={setPlaybackIssue}
          onActiveEngineChange={setActiveEngineInfo}
          onOpenStreamPicker={media ? () => setStreamPickerOpen(true) : undefined}
          onOpenExtensions={() => setExtensionsOpen(true)}
        >
          <div className="toasts" aria-live="polite">
            {toasts.map((t) => (
              <div key={t.id} className={`toast${t.warn ? " warn" : ""}`}>
                {t.text}
              </div>
            ))}
          </div>

          <ChatAndReactions
            room={room}
            chats={chats}
            lastIncomingChat={lastIncomingChat}
            lastIncomingReaction={lastIncomingReaction}
            onSendChat={handleSendChat}
            onSendReact={handleSendReact}
          />
        </PlayerStage>

        <div className="below-stage">
          {playbackIssue ? (
            <div className="note">
              <span>⚠️ {playbackIssue.message}</span>
              <button type="button" className="note-btn" onClick={playbackIssue.onRetry}>
                Retry
              </button>
              <button type="button" className="note-btn" onClick={playbackIssue.onSwitchEngine}>
                Switch to {playbackIssue.engine === "fast" ? "Movi WASM" : "Fast Native/HLS"}
              </button>
              {playbackIssue.canToggleDelivery && (
                <button type="button" className="note-btn" onClick={playbackIssue.onToggleDelivery}>
                  {playbackIssue.delivery === "direct" ? "Try via relay" : "Try direct"}
                </button>
              )}
              {media && (
                <button type="button" className="note-btn accent" onClick={() => setStreamPickerOpen(true)}>
                  Pick my own stream
                </button>
              )}
            </div>
          ) : hostSwitchedNotice && usingCustomStream && link ? (
            <div className="note">
              <span>🔄 {hostSwitchedNotice}</span>
              <button
                type="button"
                className="note-btn"
                onClick={() => {
                  setCustomSelection(null);
                  setHostSwitchedNotice(null);
                  pushToast("Switched back to host's stream");
                }}
              >
                Use host&apos;s new stream
              </button>
            </div>
          ) : media && activeSource && room?.playing && waitingNames.length > 0 ? (
            <div className="note">
              ⏳ Holding for {waitingNames.join(", ")} to finish loading
            </div>
          ) : null}

          {media && (
            <section className="card film" aria-label="What's playing">
              {media.poster && !posterHidden && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  className="film-poster"
                  src={media.poster}
                  alt={media.title}
                  onError={() => setPosterHidden(true)}
                />
              )}
              <div className="film-body">
                <div className="film-head-row">
                  <div className="film-title-wrap">
                    <h2>{mediaLabel(media)}</h2>
                    <div className="sub">
                      {[
                        media.year ? String(media.year) : null,
                        media.source ? `Host source: ${media.source}` : null,
                        room?.cut?.length ? runtime(room.cut.length) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>

                  <div className="film-actions">
                    <button
                      type="button"
                      className="stream-switch-btn"
                      onClick={() => setStreamPickerOpen(true)}
                    >
                      <Sparkles size={14} />
                      <span>{activeSource ? "Choose my own stream" : "Find stream from extensions"}</span>
                    </button>
                    {usingCustomStream && link && (
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => {
                          setCustomSelection(null);
                          setHostSwitchedNotice(null);
                          pushToast("Switched back to host's stream");
                        }}
                      >
                        Use host&apos;s stream
                      </button>
                    )}
                  </div>
                </div>

                {/* Multi-line active stream title & details */}
                {activeStreamMultiline && (
                  <div className="active-stream-box">
                    <div className="active-stream-label">
                      {usingCustomStream
                        ? `Playing from ${activeSource?.addonName || "your extension"}`
                        : "Playing host's shared stream"}
                    </div>
                    <div className="active-stream-text">{activeStreamMultiline}</div>
                  </div>
                )}

                <div className="chips">
                  {activeSource ? (
                    <>
                      <span className={`chip ${usingCustomStream ? "custom" : "live"}`}>
                        {usingCustomStream ? "Custom extension stream" : "Shared stream active"}
                      </span>
                      {activeEngineInfo && (
                        <span className="chip">
                          {activeEngineInfo.engine === "fast"
                            ? activeEngineInfo.hls
                              ? "HLS Fast"
                              : "Native Fast"
                            : "Movi WASM"}{" "}
                          · {activeEngineInfo.delivery === "direct" ? "Direct" : "Relay"}
                        </span>
                      )}
                      {!usingCustomStream && link && link.quality > 0 && (
                        <span className="chip">{formatQuality(link.quality)}</span>
                      )}
                      {!usingCustomStream && link?.type && (
                        <span className="chip">{link.type.toUpperCase()}</span>
                      )}
                      {(activeSource.subs?.length || 0) > 0 && (
                        <span className="chip">
                          {activeSource.subs!.length} subtitle{activeSource.subs!.length === 1 ? "" : "s"}
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="chip warn">Waiting for host to share stream link</span>
                  )}
                  <span className="chip">
                    {canControl ? "Playback controls enabled" : "Following host"}
                  </span>
                </div>

                {/* Engine preference toggle */}
                <div className="engine-pref-bar">
                  <span className="engine-pref-label">Player engine:</span>
                  {(["auto", "fast", "movi"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={`engine-seg${enginePref === mode ? " on" : ""}`}
                      onClick={() => handleEnginePrefChange(mode)}
                    >
                      {mode === "auto"
                        ? "Auto (Recommended)"
                        : mode === "fast"
                          ? "Fast Native/HLS"
                          : "Movi WASM (MKV/AC3)"}
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}

          <section className="card members-card" aria-label="In the watch party">
            <div className="members-head">
              <h3>In the party ({members.length})</h3>
              <span className="sub" style={{ marginTop: 0 }}>
                {room?.everyone
                  ? "Everyone can control playback"
                  : room?.hostIdle
                    ? "Host idle — anyone can control"
                    : "Host controls playback"}
              </span>
            </div>
            <div className="members-grid">
              {members.map((m) => {
                const isMemberHost = m.id === room?.host;
                const isMe = m.id === room?.you;
                const isWaiting = room?.waiting.includes(m.id);
                const status = m.away
                  ? "Away"
                  : media && !m.watching
                    ? "Waiting"
                    : media && (isWaiting || !m.ready)
                      ? m.slow
                        ? "Catching up"
                        : "Loading"
                      : null;
                return (
                  <div key={m.id} className="member-pill">
                    <span
                      className={`face${m.away ? " away" : ""}`}
                      style={{ background: faceColour(m.name) }}
                    >
                      {initial(m.name)}
                    </span>
                    <span>
                      {m.name}
                      {isMe ? " (you)" : ""}
                    </span>
                    {isMemberHost && <span className="member-badge host">Host</span>}
                    {status && (
                      <span className={`member-badge ${isWaiting ? "wait" : "status"}`}>
                        {status}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </main>

      {extensionsOpen && (
        <ExtensionsModal
          addons={addons}
          plugins={plugins}
          onAddonsChange={handleAddonsChange}
          onPluginsChange={handlePluginsChange}
          onClose={() => setExtensionsOpen(false)}
          onToast={pushToast}
        />
      )}

      {streamPickerOpen && media && room && (
        <StreamPickerModal
          media={media}
          hostLink={link}
          activeStreamUrl={activeSource?.url || null}
          usingCustomStream={usingCustomStream}
          addons={addons}
          plugins={plugins}
          onSelectExtensionStream={(stream) => {
            setCustomSelection({ forM: room.m, stream });
            setHostSwitchedNotice(null);
            pushToast(`Switched to ${stream.addonName} stream`);
          }}
          onUseHostStream={() => {
            setCustomSelection(null);
            setHostSwitchedNotice(null);
            pushToast("Switched to host's shared stream");
          }}
          onOpenExtensions={() => {
            setStreamPickerOpen(false);
            setExtensionsOpen(true);
          }}
          onClose={() => setStreamPickerOpen(false)}
          onToast={pushToast}
        />
      )}
    </div>
  );
}
