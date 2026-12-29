"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type Hls from "hls.js";
import {
  Captions,
  FastForward,
  Maximize,
  Minimize,
  Pause,
  Play,
  Rewind,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from "lucide-react";
import { clock } from "@/lib/format";
import { ensureMoviPlayerLoaded } from "@/lib/load-movi";
import { attachMoviTrackNames } from "@/lib/movi-tracks";
import {
  audioIsSilent,
  choosePlaybackEngine,
  hasCustomRequestHeaders,
  isAppleWebKit,
  isDashSource,
  isHlsSource,
  shouldUseDirectDelivery,
  type PlaybackEngine,
  type StreamSourceInput,
} from "@/lib/playback-routing";
import { buildStreamProxyUrl, buildSubtitleProxyUrl, encodeProxyToken } from "@/lib/proxy-utils";
import type { EnginePreference } from "@/lib/storage";
import {
  isRoomRunning,
  mayControlRoom,
  mediaLabel,
  type PartyRoom,
  type StreamlahPartyClient,
} from "@/lib/streamlah-party";
import { parseSubtitles, type SubtitleCue } from "@/lib/subtitles";
import type { MoviPlayerElement } from "@/types/movi";

const SUBS_ICON =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.5 10.5a2.2 2.2 0 0 0-3.2 2 2.2 2.2 0 0 0 3.2 2M17.5 10.5a2.2 2.2 0 0 0-3.2 2 2.2 2.2 0 0 0 3.2 2"/></svg>';

const LOCKED_CSS = `
  .movi-gear-btn, .movi-context-menu, .movi-context-menu-backdrop, .movi-hold-speed {
    display: none !important;
  }
  :host([data-guest]) .movi-play-pause, :host([data-guest]) .movi-center-play-pause,
  :host([data-guest]) .movi-seek-backward, :host([data-guest]) .movi-seek-forward,
  :host([data-guest]) .movi-timeline-panel {
    display: none !important;
  }
  :host([data-guest]) .movi-progress-container, :host([data-guest]) .movi-progress-bar,
  :host([data-guest]) .movi-progress-handle {
    pointer-events: none !important;
  }
  :host(:not(.movi-audio-strip)) .movi-seek-group {
    display: flex !important;
  }
  :host(:not(.movi-audio-strip)) .movi-seek-backward, :host(:not(.movi-audio-strip)) .movi-seek-forward {
    display: flex !important;
  }
  @container movi-host (max-width: 720px) {
    .movi-seek-backward, .movi-seek-forward {
      padding: 6px !important;
    }
  }
  :host(:not(.movi-audio-mode):not(.movi-pip-active)) .movi-fullscreen-btn {
    display: flex !important;
  }
  .movi-loader-mark, .movi-loader-container {
    display: none !important;
  }
`;

const SEEK_PARTS = /(^|\s)movi-(progress|timeline|seek)/;
const VOLUME_PART = /(^|\s)movi-(volume|unmute)/;
const SURFACE = /(^|\s)movi-(controls-overlay|center|canvas|video)/;
const SEEK_KEYS = /^(ArrowLeft|ArrowRight|Home|End|[jlJL0-9])$/;

// Sync tuning (aligned with Streamlah PartyFollow to prevent seek-buffer loops)
const STEER_MIN_SEC = 0.25;
const STEER_MAX_SEC = 3.5; // Gently steer speed up to 3.5s instead of flushing buffer with hard seek
const JUMP_REST_MS = 6_000; // Wait at least 6s between hard seeks
const RATE_UP_MAX = 1.08;
const RATE_DOWN_MIN = 0.92;
const LEAD_MAX_SEC = 4.0;
const SYNC_TOL_SEC = 1.1;
const DELAY_MAX = 10;
const LIFT_STEP_PX = 24;
const LIFT_MAX = 8;
const LIFT_STORAGE_KEY = "streamlah-web.sub-lift";
const VOLUME_STORAGE_KEY = "streamlah-web.volume";

interface LocalSubTrack {
  id: string;
  label: string;
  url?: string;
  headers?: Record<string, string>;
  cues?: SubtitleCue[];
}

export interface PlaybackIssueState {
  message: string;
  engine: PlaybackEngine;
  delivery: "direct" | "proxy";
  canToggleDelivery: boolean;
  onRetry: () => void;
  onToggleDelivery: () => void;
  onSwitchEngine: () => void;
  onOpenStreamPicker?: () => void;
}

interface PlayerStageProps {
  client: StreamlahPartyClient | null;
  room: PartyRoom | null;
  activeSource: StreamSourceInput | null;
  enginePref: EnginePreference;
  extensionCount: number;
  shellRef: React.RefObject<HTMLDivElement | null>;
  onToast: (msg: string, warn?: boolean) => void;
  onPlaybackIssue: (issue: PlaybackIssueState | null) => void;
  onActiveEngineChange?: (info: { engine: PlaybackEngine; delivery: "direct" | "proxy"; hls: boolean } | null) => void;
  onOpenStreamPicker?: () => void;
  onOpenExtensions?: () => void;
  children?: React.ReactNode;
}

export function PlayerStage({
  client,
  room,
  activeSource,
  enginePref,
  extensionCount,
  shellRef,
  onToast,
  onPlaybackIssue,
  onActiveEngineChange,
  onOpenStreamPicker,
  onOpenExtensions,
  children,
}: PlayerStageProps) {
  const hasPlayableSource = Boolean(room?.media && activeSource?.url);
  const canControl = mayControlRoom(room);

  const roomRef = useRef<PartyRoom | null>(room);
  roomRef.current = room;
  const clientRef = useRef<StreamlahPartyClient | null>(client);
  clientRef.current = client;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onPlaybackIssueRef = useRef(onPlaybackIssue);
  onPlaybackIssueRef.current = onPlaybackIssue;
  const onOpenStreamPickerRef = useRef(onOpenStreamPicker);
  onOpenStreamPickerRef.current = onOpenStreamPicker;

  // Source identity key — changes immediately whenever host changes link, media changes, or user picks another stream
  const sourceHeadersJson = JSON.stringify(activeSource?.headers || {});
  const sourceIdentity = activeSource
    ? `${room?.m ?? 0}|${activeSource.origin}|${activeSource.url}|${sourceHeadersJson}`
    : "";

  // Per-source engine & delivery override (reset cleanly when sourceIdentity or enginePref changes)
  const [engineOverride, setEngineOverride] = useState<PlaybackEngine | null>(null);
  const [deliveryOverride, setDeliveryOverride] = useState<"direct" | "proxy" | null>(null);
  const [probedInfo, setProbedInfo] = useState<{ forId: string; isHls: boolean; isDash: boolean; filename: string } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [moviReady, setMoviReady] = useState(false);

  // Playback UI state
  const [syncOverlay, setSyncOverlay] = useState<{ on: boolean; text: string }>({ on: false, text: "" });
  const [showSoundBtn, setShowSoundBtn] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Fast player controls state
  const [controlsVisible, setControlsVisible] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [hlsLevels, setHlsLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [activeHlsLevel, setActiveHlsLevel] = useState(-1);
  const [audioTracks, setAudioTracks] = useState<Array<{ id: number; label: string }>>([]);
  const [activeAudioTrack, setActiveAudioTrack] = useState(0);
  const [trackMenuOpen, setTrackMenuOpen] = useState(false);
  const [seekingUi, setSeekingUi] = useState<number | null>(null);

  // Subtitles state
  const [subsOpen, setSubsOpen] = useState(false);
  const [chosenSubId, setChosenSubId] = useState("");
  const [localSubs, setLocalSubs] = useState<LocalSubTrack[]>([]);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [activeCueText, setActiveCueText] = useState("");
  const [subDelay, setSubDelay] = useState(0);
  const [subLift, setSubLift] = useState(0);
  const cuesRef = useRef<SubtitleCue[]>(cues);
  cuesRef.current = cues;
  const subDelayRef = useRef(subDelay);
  subDelayRef.current = subDelay;
  const subFileInputRef = useRef<HTMLInputElement | null>(null);

  // Media element refs
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const moviRef = useRef<MoviPlayerElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset per-source state immediately whenever the source link or episode changes!
  useEffect(() => {
    setEngineOverride(null);
    setDeliveryOverride(null);
    setProbedInfo(null);
    setReloadNonce(0);
    setChosenSubId("");
    setCues([]);
    setActiveCueText("");
    setLocalSubs([]);
    setSubDelay(0);
    setHlsLevels([]);
    setActiveHlsLevel(-1);
    setAudioTracks([]);
    setActiveAudioTrack(0);
    setTrackMenuOpen(false);
    setShowSoundBtn(false);
    onPlaybackIssueRef.current(null);
  }, [sourceIdentity]);

  // Clear engine override when user toggles global engine preference
  useEffect(() => {
    setEngineOverride(null);
  }, [enginePref]);

  // Load saved subtitle lift and volume on mount
  useEffect(() => {
    try {
      const savedLift = parseInt(localStorage.getItem(LIFT_STORAGE_KEY) || "0", 10);
      if (Number.isFinite(savedLift)) setSubLift(Math.max(-2, Math.min(LIFT_MAX, savedLift)));
      const savedVol = parseFloat(localStorage.getItem(VOLUME_STORAGE_KEY) || "1");
      if (Number.isFinite(savedVol)) setVolume(Math.max(0, Math.min(1, savedVol)));
    } catch {
      // ignore
    }
  }, []);

  // Compute active engine + delivery + final URL synchronously so there's zero stale URL reuse!
  const effectiveProbed = probedInfo?.forId === sourceIdentity ? probedInfo : null;

  const activeEngine: PlaybackEngine = useMemo(() => {
    if (!activeSource) return "fast";
    if (engineOverride) return engineOverride;
    if (effectiveProbed?.isHls && enginePref !== "movi") return "fast";
    if (effectiveProbed?.isDash) return "movi";
    return choosePlaybackEngine(
      effectiveProbed ? { ...activeSource, filename: activeSource.filename || effectiveProbed.filename } : activeSource,
      enginePref
    );
  }, [activeSource, engineOverride, effectiveProbed, enginePref]);

  const activeDelivery: "direct" | "proxy" = useMemo(() => {
    if (!activeSource) return "direct";
    if (deliveryOverride) return deliveryOverride;
    return shouldUseDirectDelivery(activeSource) ? "direct" : "proxy";
  }, [activeSource, deliveryOverride]);

  const activeIsHls = useMemo(() => {
    if (!activeSource) return false;
    if (effectiveProbed) return effectiveProbed.isHls;
    return isHlsSource(activeSource.url, activeSource.type, activeSource.filename);
  }, [activeSource, effectiveProbed]);

  const resolvedUrl = useMemo(() => {
    if (!hasPlayableSource || !activeSource?.url) return "";
    if (activeDelivery === "direct") return activeSource.url;
    const filename =
      effectiveProbed?.filename ||
      (activeIsHls
        ? "playlist.m3u8"
        : isDashSource(activeSource.url, activeSource.type, activeSource.filename)
          ? "manifest.mpd"
          : activeSource.filename);
    return buildStreamProxyUrl(activeSource.url, activeSource.headers, filename, activeSource.type);
  }, [hasPlayableSource, activeSource, activeDelivery, effectiveProbed, activeIsHls]);

  // Unique playback key — guarantees a clean remount whenever host changes stream link, engine, delivery, or retry!
  const playbackKey = hasPlayableSource
    ? `${sourceIdentity}|${activeEngine}|${activeDelivery}|${activeIsHls ? "hls" : "file"}|${reloadNonce}`
    : "none";

  // Inform parent of active engine & delivery for status badges
  useEffect(() => {
    if (!hasPlayableSource) {
      onActiveEngineChange?.(null);
    } else {
      onActiveEngineChange?.({ engine: activeEngine, delivery: activeDelivery, hls: activeIsHls });
    }
  }, [hasPlayableSource, activeEngine, activeDelivery, activeIsHls, onActiveEngineChange]);

  // Load movi-player script only when Movi WASM engine is actually needed (keeps initial bundle super fast!)
  useEffect(() => {
    if (activeEngine !== "movi" || !hasPlayableSource) return;
    let live = true;
    ensureMoviPlayerLoaded()
      .then(() => {
        if (live) setMoviReady(true);
      })
      .catch(() => {
        if (live) onToastRef.current("Could not load Movi WASM engine", true);
      });
    return () => {
      live = false;
    };
  }, [activeEngine, hasPlayableSource]);

  // Sync engine mutable refs (kept out of React render loop for 500ms tick)
  const syncRef = useRef({
    opened: false,
    buffering: false,
    quietUntil: 0,
    quietAt: -1e9,
    pendingSeek: null as { to: number; at: number } | null,
    seekCostMs: 900,
    seekStartedAt: 0,
    landedAt: -1e9,
    lastJumpAt: -1e9,
    mustJump: true,
    waitingForRoom: false,
    resumeTimer: 0 as unknown as ReturnType<typeof setTimeout>,
    soundHeld: false,
    blockedTicks: 0,
    gestureAt: -1e9,
    seekGestureAt: -1e9,
    lastTapAt: -1e9,
    viewerSeekAt: 0,
    pageGoing: false,
    refusedAt: 0,
    lastReadySentAt: 0,
    stallSince: 0,
    stallPos: -1,
    waitSent: false,
    hungAt: 0,
    hungPos: -1,
    lastKickAt: -1e9,
    lastRoomExpected: null as number | null,
    lastSourceIdentity: "",
    autoFallbackTried: false,
    silentAudioNotified: false,
  });

  // Reset sync state when playbackKey changes
  useEffect(() => {
    const st = syncRef.current;
    st.opened = false;
    st.buffering = true;
    st.pendingSeek = null;
    st.mustJump = true;
    st.waitingForRoom = false;
    st.soundHeld = false;
    st.blockedTicks = 0;
    st.landedAt = -1e9;
    st.lastJumpAt = -1e9;
    st.seekStartedAt = 0;
    st.stallSince = 0;
    st.stallPos = -1;
    st.waitSent = false;
    st.hungAt = performance.now();
    st.hungPos = -1;
    st.silentAudioNotified = false;
    st.quietAt = performance.now();
    st.quietUntil = st.quietAt + 1200;
    clearTimeout(st.resumeTimer);
  }, [playbackKey]);

  // Reset autoFallbackTried only when the underlying source changes (not when escalating engine/delivery)
  useEffect(() => {
    syncRef.current.autoFallbackTried = false;
  }, [sourceIdentity]);

  // Detect big jumps from incoming room snapshots (e.g. host seeked or changed episode)
  useEffect(() => {
    const c = clientRef.current;
    const r = room;
    if (!c || !r || !hasPlayableSource) {
      syncRef.current.lastRoomExpected = null;
      syncRef.current.lastSourceIdentity = "";
      return;
    }
    const exp = c.expectedPosition();
    const prevExp = syncRef.current.lastRoomExpected;
    const sameSource = syncRef.current.lastSourceIdentity === sourceIdentity;
    if (!sameSource || prevExp === null || Math.abs(exp - prevExp) > 2.2) {
      syncRef.current.mustJump = true;
    }
    syncRef.current.lastRoomExpected = exp;
    syncRef.current.lastSourceIdentity = sourceIdentity;
  }, [room, hasPlayableSource, sourceIdentity]);

  // Apply subtitle lift & delay
  useEffect(() => {
    const px = subLift * LIFT_STEP_PX;
    document.documentElement.style.setProperty("--sub-lift", `${px}px`);
    const movi = moviRef.current;
    if (movi) {
      movi.setAttribute("subtitledelay", String(subDelay));
      const root = movi.shadowRoot;
      if (root) {
        let style = root.getElementById("streamlah-sub-lift") as HTMLStyleElement | null;
        if (!style) {
          style = document.createElement("style");
          style.id = "streamlah-sub-lift";
          root.appendChild(style);
        }
        style.textContent = `.movi-subtitle-overlay { transform: translateY(${-px}px) !important; }`;
      }
    }
  }, [subDelay, subLift, activeEngine, moviReady, playbackKey]);

  // Fullscreen helpers
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
      document.body.classList.remove("is-full");
      moviRef.current?.setHostFullscreen?.(false);
      return;
    }
    setIsFullscreen(true);
    document.body.classList.add("is-full");
    moviRef.current?.setHostFullscreen?.(true);
    shellRef.current?.requestFullscreen?.().catch(() => {
      // Pseudo-fullscreen via body.is-full still works on iOS Safari!
    });
  }, [shellRef]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullscreen(false);
        document.body.classList.remove("is-full");
        moviRef.current?.setHostFullscreen?.(false);
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    if (!hasPlayableSource && isFullscreen) {
      setIsFullscreen(false);
      document.body.classList.remove("is-full");
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
  }, [hasPlayableSource, isFullscreen]);

  // Controls visibility timer for Fast player
  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = setTimeout(() => {
      if (!videoRef.current?.paused && !trackMenuOpen) {
        setControlsVisible(false);
      }
    }, 2600);
  }, [trackMenuOpen]);

  // Helper to get active media element interface (either <video> or <movi-player>)
  const getMediaElement = useCallback((): {
    currentTime: number;
    duration: number;
    paused: boolean;
    ended: boolean;
    seeking: boolean;
    readyState: number;
    muted: boolean;
    volume: number;
    playbackRate: number;
    play: () => Promise<void> | undefined;
    pause: () => void;
    kind: PlaybackEngine;
  } | null => {
    if (activeEngine === "fast") {
      const v = videoRef.current;
      return v ? Object.assign(v, { kind: "fast" as const }) : null;
    }
    const m = moviRef.current;
    return m ? Object.assign(m, { kind: "movi" as const }) : null;
  }, [activeEngine]);

  // Helper to surface playback issue cleanly with 1-click fixes
  const reportPlaybackIssue = useCallback(
    (msg: string) => {
      const hasHeaders = hasCustomRequestHeaders(activeSource?.headers);
      onPlaybackIssueRef.current({
        message: msg,
        engine: activeEngine,
        delivery: activeDelivery,
        canToggleDelivery: !hasHeaders,
        onRetry: () => {
          onPlaybackIssueRef.current(null);
          setReloadNonce((n) => n + 1);
        },
        onToggleDelivery: () => {
          onPlaybackIssueRef.current(null);
          setDeliveryOverride((d) => {
            const cur = d ?? activeDelivery;
            return cur === "direct" ? "proxy" : "direct";
          });
        },
        onSwitchEngine: () => {
          onPlaybackIssueRef.current(null);
          setEngineOverride(activeEngine === "fast" ? "movi" : "fast");
        },
        onOpenStreamPicker: onOpenStreamPickerRef.current,
      });
    },
    [activeSource, activeEngine, activeDelivery]
  );

  // ---------------- FAST ENGINE (Hardware <video> + hls.js worker) ----------------
  useEffect(() => {
    if (!hasPlayableSource || activeEngine !== "fast" || !resolvedUrl) return;
    const video = videoRef.current;
    if (!video) return;

    let disposed = false;
    const st = syncRef.current;
    let audioCheckTimer: ReturnType<typeof setInterval> | null = null;
    let mediaRecoveryAttempts = 0;

    setSyncOverlay({ on: true, text: "Loading stream…" });
    setIsBuffering(true);
    setCurTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setHlsLevels([]);
    setAudioTracks([]);
    onPlaybackIssueRef.current(null);

    video.volume = volume;
    video.muted = muted;
    video.playsInline = true;
    video.preservesPitch = true;

    const updateBuffered = () => {
      try {
        const b = video.buffered;
        const ct = video.currentTime || 0;
        let end = 0;
        for (let i = 0; i < b.length; i++) {
          if (b.start(i) <= ct + 1 && b.end(i) > end) end = b.end(i);
        }
        if (end === 0 && b.length > 0) end = b.end(b.length - 1);
        setBufferedEnd(end);
      } catch {
        // ignore
      }
    };

    const handleFatalFastError = async (reason: string, allowProbe: boolean) => {
      if (disposed) return;

      // 1. If extensionless URL failed on plain <video>, probe first bytes once to check if it's actually HLS or MKV
      if (allowProbe && activeSource?.url && !effectiveProbed && !activeIsHls) {
        try {
          const token = encodeProxyToken({ u: activeSource.url, h: activeSource.headers });
          const res = await fetch(`/api/stream/probe?t=${encodeURIComponent(token)}`);
          const data = await res.json();
          if (disposed) return;
          if (data?.kind === "hls") {
            setProbedInfo({ forId: sourceIdentity, isHls: true, isDash: false, filename: "playlist.m3u8" });
            return;
          }
          if (data?.kind === "dash") {
            setProbedInfo({ forId: sourceIdentity, isHls: false, isDash: true, filename: "manifest.mpd" });
            return;
          }
          if (typeof data?.filename === "string" && data.filename.endsWith(".mkv")) {
            setProbedInfo({ forId: sourceIdentity, isHls: false, isDash: false, filename: "media.mkv" });
            setEngineOverride("movi");
            onToastRef.current("MKV container detected — switching to Movi compatibility engine");
            return;
          }
        } catch {
          // probe unavailable, proceed to fallback
        }
      }

      // 2. If HLS direct hit CORS/network error, automatically retry once through our manifest relay
      if (activeIsHls && activeDelivery === "direct" && !st.autoFallbackTried) {
        st.autoFallbackTried = true;
        setDeliveryOverride("proxy");
        onToastRef.current("Direct HLS blocked by CORS — switching to stream relay");
        return;
      }

      // 3. If codec/container unsupported on native <video>, automatically escalate once to Movi WASM engine!
      if (!st.autoFallbackTried) {
        st.autoFallbackTried = true;
        setEngineOverride("movi");
        onToastRef.current("Browser player couldn't decode this format — switching to Movi WASM engine");
        return;
      }

      setSyncOverlay({ on: false, text: "" });
      setIsBuffering(false);
      reportPlaybackIssue(reason);
    };

    const onLoadedMetadata = () => {
      if (disposed) return;
      st.opened = true;
      st.buffering = false;
      setDuration(Number.isFinite(video.duration) ? video.duration : 0);
      onPlaybackIssueRef.current(null);
      updateBuffered();
    };
    const onPlaying = () => {
      if (disposed) return;
      st.buffering = false;
      setIsPlaying(true);
      setIsBuffering(false);
      if (st.pendingSeek && Math.abs((video.currentTime || 0) - st.pendingSeek.to) < 3) {
        st.pendingSeek = null;
      }
      if (st.seekStartedAt) {
        const cost = performance.now() - st.seekStartedAt;
        st.seekStartedAt = 0;
        st.landedAt = performance.now();
        st.seekCostMs = Math.max(250, Math.min(5000, st.seekCostMs * 0.5 + cost * 0.5));
      }
      setSyncOverlay({ on: false, text: "" });
      bumpControls();
    };
    const onPause = () => {
      if (disposed) return;
      setIsPlaying(false);
      setControlsVisible(true);
    };
    const onWaiting = () => {
      if (disposed) return;
      st.buffering = true;
      setIsBuffering(true);
    };
    const onCanPlay = () => {
      if (disposed) return;
      st.buffering = false;
      setIsBuffering(false);
      updateBuffered();
    };
    const onProgress = () => {
      if (!disposed) updateBuffered();
    };
    const onTimeUpdate = () => {
      if (disposed) return;
      const t = video.currentTime || 0;
      setCurTime(t);
      updateBuffered();
      if (st.pendingSeek && Math.abs(t - st.pendingSeek.to) < 3) {
        st.pendingSeek = null;
      }
      const subT = t - subDelayRef.current;
      const list = cuesRef.current;
      const text = list.length
        ? list
            .filter((c) => subT >= c.start && subT <= c.end)
            .map((c) => c.text)
            .join("\n")
        : "";
      setActiveCueText((prev) => (prev === text ? prev : text));
    };
    const onDurationChange = () => {
      if (!disposed && Number.isFinite(video.duration)) setDuration(video.duration);
    };
    const onSeeked = () => {
      if (disposed) return;
      st.buffering = false;
      setIsBuffering(false);
      if (st.pendingSeek && Math.abs((video.currentTime || 0) - st.pendingSeek.to) < 3) {
        st.pendingSeek = null;
      }
      if (st.seekStartedAt) {
        const cost = performance.now() - st.seekStartedAt;
        st.seekStartedAt = 0;
        st.landedAt = performance.now();
        st.seekCostMs = Math.max(250, Math.min(5000, st.seekCostMs * 0.5 + cost * 0.5));
      }
    };
    const onVolumeChange = () => {
      if (disposed) return;
      setVolume(video.volume);
      setMuted(video.muted);
    };
    const onError = () => {
      const code = video.error?.code;
      const msg =
        code === 4
          ? "This format or codec isn't supported natively by your browser."
          : code === 2
            ? "Network error loading stream. The link may have expired or blocked direct access."
            : "Stream playback failed.";
      void handleFatalFastError(msg, true);
    };

    video.addEventListener("loadedmetadata", onLoadedMetadata);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("pause", onPause);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("progress", onProgress);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("durationchange", onDurationChange);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("volumechange", onVolumeChange);
    video.addEventListener("error", onError);

    // Chromium silent-audio watchdog (from Nuvio Web): if video plays for >2s with 0 decoded audio bytes, auto-switch to Movi WASM!
    audioCheckTimer = setInterval(() => {
      if (disposed || video.paused || video.currentTime < 2.0 || st.silentAudioNotified) return;
      if (audioIsSilent(video)) {
        st.silentAudioNotified = true;
        if (!st.autoFallbackTried && enginePref === "auto") {
          st.autoFallbackTried = true;
          onToastRef.current("Unsupported audio codec (AC3/EAC3/DTS) — switching to Movi WASM engine for sound");
          setEngineOverride("movi");
        } else {
          onToastRef.current("No browser audio decoder for this stream — try switching to Movi WASM engine", true);
        }
      }
    }, 1200);

    // Attach HLS.js or direct native <video>
    if (activeIsHls && isAppleWebKit() && video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = resolvedUrl;
      video.load();
    } else if (activeIsHls) {
      import("hls.js")
        .then(({ default: HlsClass }) => {
          if (disposed) return;
          if (!HlsClass.isSupported()) {
            video.src = resolvedUrl;
            video.load();
            return;
          }
          const hls = new HlsClass({
            enableWorker: true,
            lowLatencyMode: false,
            startFragPrefetch: true,
            maxBufferLength: 30,
            maxMaxBufferLength: 60,
            backBufferLength: 30,
            maxBufferHole: 0.5,
            fragLoadingMaxRetry: 4,
            manifestLoadingMaxRetry: 3,
            levelLoadingMaxRetry: 3,
            capLevelToPlayerSize: true,
          });
          hlsRef.current = hls;
          hls.loadSource(resolvedUrl);
          hls.attachMedia(video);

          const syncHlsMeta = () => {
            if (disposed) return;
            const lvls = hls.levels.map((l, idx) => ({
              index: idx,
              label: l.height ? `${l.height}p` : l.bitrate ? `${Math.round(l.bitrate / 1000)}k` : `Level ${idx + 1}`,
            }));
            setHlsLevels(lvls);
            setActiveHlsLevel(hls.autoLevelEnabled ? -1 : hls.currentLevel);

            const tracks = hls.audioTracks.map((t, idx) => ({
              id: idx,
              label: t.name || t.lang || `Audio ${idx + 1}`,
            }));
            setAudioTracks(tracks);
            if (hls.audioTrack >= 0) setActiveAudioTrack(hls.audioTrack);
          };

          hls.on(HlsClass.Events.MANIFEST_PARSED, syncHlsMeta);
          hls.on(HlsClass.Events.LEVEL_SWITCHED, () => {
            if (!disposed) setActiveHlsLevel(hls.autoLevelEnabled ? -1 : hls.currentLevel);
          });
          hls.on(HlsClass.Events.AUDIO_TRACKS_UPDATED, syncHlsMeta);
          hls.on(HlsClass.Events.AUDIO_TRACK_SWITCHED, (_e, data) => {
            if (!disposed) setActiveAudioTrack(data.id);
          });
          hls.on(HlsClass.Events.ERROR, (_e, data) => {
            if (!data.fatal || disposed) return;
            if (data.type === HlsClass.ErrorTypes.MEDIA_ERROR && mediaRecoveryAttempts < 2) {
              mediaRecoveryAttempts++;
              hls.recoverMediaError();
              return;
            }
            void handleFatalFastError(
              data.type === HlsClass.ErrorTypes.NETWORK_ERROR
                ? "HLS stream network/CORS error. Try relay mode or pick another stream from your extensions."
                : "HLS media decode error.",
              false
            );
          });
        })
        .catch(() => {
          void handleFatalFastError("Could not initialize HLS engine.", false);
        });
    } else {
      video.src = resolvedUrl;
      video.load();
    }

    return () => {
      disposed = true;
      if (audioCheckTimer) clearInterval(audioCheckTimer);
      video.removeEventListener("loadedmetadata", onLoadedMetadata);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("progress", onProgress);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("durationchange", onDurationChange);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("volumechange", onVolumeChange);
      video.removeEventListener("error", onError);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackKey, resolvedUrl, activeEngine, activeIsHls, activeDelivery]);

  // ---------------- MOVI WASM ENGINE (<movi-player>) ----------------
  const mediaTitleLabel = mediaLabel(room?.media || null);

  useEffect(() => {
    if (!hasPlayableSource || activeEngine !== "movi" || !moviReady || !resolvedUrl) return;
    const el = moviRef.current;
    if (!el) return;
    const st = syncRef.current;

    let lockObserver: MutationObserver | null = null;
    let lockRetries = 0;
    let lockTimer: ReturnType<typeof setTimeout> | null = null;
    const lockExtras = () => {
      el.startHoldSpeed = () => {
        el._holdSpeedTimer = null;
      };
      const root = el.shadowRoot;
      if (!root) {
        if (lockRetries++ < 50) lockTimer = setTimeout(lockExtras, 200);
        return;
      }
      lockRetries = 0;
      if (!root.getElementById("streamlah-locked")) {
        const style = document.createElement("style");
        style.id = "streamlah-locked";
        style.textContent = LOCKED_CSS;
        root.appendChild(style);
      }
      if (!lockObserver) {
        try {
          lockObserver = new MutationObserver(() => {
            if (el.shadowRoot && !el.shadowRoot.getElementById("streamlah-locked")) {
              lockExtras();
            }
          });
          lockObserver.observe(root, { childList: true });
        } catch {
          // ignore
        }
      }
    };
    lockExtras();
    el.toggleAttribute("data-guest", !mayControlRoom(roomRef.current));
    attachMoviTrackNames(el);

    try {
      el.addControl?.({
        id: "room-subs",
        label: "Room subtitles",
        icon: SUBS_ICON,
        before: "cc",
        placement: "both",
        onSelect: () => setSubsOpen(true),
      });
    } catch {
      // ignore
    }

    const onSeekPart = (e: Event) =>
      e.composedPath().some((n) => {
        const node = n as HTMLElement | SVGElement | null;
        const cls =
          typeof node?.className === "string"
            ? node.className
            : (node?.className as unknown as { baseVal?: string })?.baseVal || "";
        return SEEK_PARTS.test(cls);
      });

    const onSurface = (e: Event) => {
      const path = e.composedPath();
      for (const n of path) {
        if (n === el) break;
        const node = n as HTMLElement | SVGElement | null;
        const cls =
          typeof node?.className === "string"
            ? node.className
            : (node?.className as unknown as { baseVal?: string })?.baseVal || "";
        if (/(^|\s)movi-(controls-bar|btn|bottom|menu|settings)/.test(cls) || node?.tagName === "BUTTON" || node?.tagName === "INPUT") {
          return false;
        }
      }
      const first = path[0] as HTMLElement | SVGElement | null;
      const firstCls =
        typeof first?.className === "string"
          ? first.className
          : (first?.className as unknown as { baseVal?: string })?.baseVal || "";
      return first?.tagName === "CANVAS" || first?.tagName === "VIDEO" || SURFACE.test(firstCls);
    };

    const handleContextMenu = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const handleSurfaceClick = (e: Event) => {
      if (onSurface(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const handlePointerUp = (e: Event) => {
      const now = performance.now();
      if (onSeekPart(e)) st.seekGestureAt = now;
      else {
        st.gestureAt = now;
        if (now - st.lastTapAt < 400) st.seekGestureAt = now;
        st.lastTapAt = now;
      }
    };
    const handlePointerDown = (e: Event) => {
      if (onSeekPart(e)) st.seekGestureAt = performance.now();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (SEEK_KEYS.test(e.key)) {
        if (!mayControlRoom(roomRef.current)) e.preventDefault();
        else st.seekGestureAt = performance.now();
      } else {
        st.gestureAt = performance.now();
      }
    };

    const mine = () => {
      const t = performance.now();
      return t - st.gestureAt < 1500 && (t > st.quietUntil || st.gestureAt > st.quietAt);
    };
    const seekMine = () =>
      performance.now() - st.seekGestureAt < 2500 ||
      (st.viewerSeekAt > 0 && performance.now() - st.viewerSeekAt < 12000);
    const seekPending = () => !!st.pendingSeek && performance.now() - st.pendingSeek.at < 12000;

    const refuse = () => {
      const now = performance.now();
      if (now - st.refusedAt < 4000) return;
      st.refusedAt = now;
      const r = roomRef.current;
      const hostName = r?.members.find((m) => m.id === r.host)?.name || "the host";
      onToastRef.current(`Only ${hostName} controls playback`, true);
    };

    const onLoadedMetadata = () => {
      st.opened = true;
      st.buffering = false;
      onPlaybackIssueRef.current(null);
    };
    const onTimeUpdate = () => {
      if (st.pendingSeek && Math.abs((el.currentTime || 0) - st.pendingSeek.to) < 3) {
        st.pendingSeek = null;
      }
      const subT = (el.currentTime || 0) - subDelayRef.current;
      const list = cuesRef.current;
      const text = list.length
        ? list
            .filter((c) => subT >= c.start && subT <= c.end)
            .map((c) => c.text)
            .join("\n")
        : "";
      setActiveCueText((prev) => (prev === text ? prev : text));
    };
    const onPlaying = () => {
      st.buffering = false;
      if (st.pendingSeek && Math.abs((el.currentTime || 0) - st.pendingSeek.to) < 3) {
        st.pendingSeek = null;
      }
      if (st.seekStartedAt) {
        const cost = performance.now() - st.seekStartedAt;
        st.seekStartedAt = 0;
        st.landedAt = performance.now();
        st.seekCostMs = Math.max(300, Math.min(6000, st.seekCostMs * 0.5 + cost * 0.5));
      }
    };
    const onWaiting = () => {
      st.buffering = true;
    };
    const onSeeking = () => {
      if (performance.now() - st.seekGestureAt < 2500 && !seekPending()) {
        st.viewerSeekAt = performance.now();
      }
    };
    const onPlay = () => {
      if (st.pageGoing || seekPending() || el.seeking || !mine()) return;
      if (!mayControlRoom(roomRef.current)) return refuse();
      if (!roomRef.current?.playing) {
        clientRef.current?.sendState(el.currentTime || 0, true);
      }
    };
    const onPause = () => {
      if (st.pageGoing || seekPending() || el.seeking || !mine() || el.ended) return;
      if (!mayControlRoom(roomRef.current)) return refuse();
      if (roomRef.current?.playing) {
        clientRef.current?.sendState(el.currentTime || 0, false);
      }
    };
    const onSeeked = () => {
      st.buffering = false;
      if (seekPending() && Math.abs((el.currentTime || 0) - st.pendingSeek!.to) < 3) {
        st.pendingSeek = null;
        if (st.seekStartedAt) {
          const cost = performance.now() - st.seekStartedAt;
          st.seekStartedAt = 0;
          st.landedAt = performance.now();
          st.seekCostMs = Math.max(300, Math.min(6000, st.seekCostMs * 0.5 + cost * 0.5));
        }
        return;
      }
      if (st.pageGoing || !seekMine()) return;
      st.pendingSeek = null;
      st.viewerSeekAt = 0;
      if (!mayControlRoom(roomRef.current)) return refuse();
      const exp = clientRef.current?.expectedPosition() ?? 0;
      if (Math.abs((el.currentTime || 0) - exp) > 1.2) {
        clientRef.current?.sendState(el.currentTime || 0, roomRef.current?.playing ?? true);
      }
    };
    const onError = () => {
      // If direct WASM fetch failed CORS, try proxy once automatically
      if (activeDelivery === "direct" && !st.autoFallbackTried) {
        st.autoFallbackTried = true;
        setDeliveryOverride("proxy");
        onToastRef.current("Direct fetch blocked by CORS — switching to stream relay");
        return;
      }
      setSyncOverlay({ on: false, text: "" });
      reportPlaybackIssue(
        "Movi compatibility player could not load this stream. Try toggling Direct/Relay, switching engine, or picking another stream from your extensions."
      );
    };
    const onFsRequest = (e: Event) => {
      e.preventDefault();
      toggleFullscreen();
    };

    el.addEventListener("contextmenu", handleContextMenu, true);
    el.addEventListener("click", handleSurfaceClick, true);
    el.addEventListener("dblclick", handleSurfaceClick, true);
    el.addEventListener("pointerup", handlePointerUp, true);
    el.addEventListener("pointerdown", handlePointerDown, true);
    el.addEventListener("keydown", handleKeyDown, true);
    el.addEventListener("loadedmetadata", onLoadedMetadata);
    el.addEventListener("timeupdate", onTimeUpdate);
    el.addEventListener("playing", onPlaying);
    el.addEventListener("waiting", onWaiting);
    el.addEventListener("seeking", onSeeking);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("seeked", onSeeked);
    el.addEventListener("error", onError);
    el.addEventListener("movi-fullscreen-request", onFsRequest);

    if (mediaTitleLabel) el.setAttribute("title", mediaTitleLabel);
    el.src = resolvedUrl;
    setSyncOverlay({ on: true, text: "Loading stream…" });

    return () => {
      try {
        el.pause();
      } catch {
        // ignore
      }
      if (lockTimer) clearTimeout(lockTimer);
      lockObserver?.disconnect();
      el.removeEventListener("contextmenu", handleContextMenu, true);
      el.removeEventListener("click", handleSurfaceClick, true);
      el.removeEventListener("dblclick", handleSurfaceClick, true);
      el.removeEventListener("pointerup", handlePointerUp, true);
      el.removeEventListener("pointerdown", handlePointerDown, true);
      el.removeEventListener("keydown", handleKeyDown, true);
      el.removeEventListener("loadedmetadata", onLoadedMetadata);
      el.removeEventListener("timeupdate", onTimeUpdate);
      el.removeEventListener("playing", onPlaying);
      el.removeEventListener("waiting", onWaiting);
      el.removeEventListener("seeking", onSeeking);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("seeked", onSeeked);
      el.removeEventListener("error", onError);
      el.removeEventListener("movi-fullscreen-request", onFsRequest);
    };
  }, [hasPlayableSource, activeEngine, moviReady, resolvedUrl, playbackKey, activeDelivery, mediaTitleLabel, reportPlaybackIssue, toggleFullscreen]);

  // Keep Movi guest lock & MediaSession handlers updated when control permissions change
  useEffect(() => {
    const movi = moviRef.current;
    if (movi) movi.toggleAttribute("data-guest", !canControl);

    const ms = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
    if (!ms?.setActionHandler || !hasPlayableSource) return;
    const st = syncRef.current;
    try {
      if (!canControl) {
        const deny = () => {
          const r = roomRef.current;
          const hostName = r?.members.find((m) => m.id === r.host)?.name || "the host";
          onToastRef.current(`Only ${hostName} controls playback`, true);
        };
        ms.setActionHandler("play", deny);
        ms.setActionHandler("pause", deny);
        ms.setActionHandler("seekto", deny);
        ms.setActionHandler("seekbackward", deny);
        ms.setActionHandler("seekforward", deny);
        return;
      }
      ms.setActionHandler("play", () => {
        const el = getMediaElement();
        if (!el) return;
        st.gestureAt = performance.now();
        el.play()?.catch?.(() => {});
        clientRef.current?.sendState(el.currentTime || 0, true);
      });
      ms.setActionHandler("pause", () => {
        const el = getMediaElement();
        if (!el) return;
        st.gestureAt = performance.now();
        el.pause();
        clientRef.current?.sendState(el.currentTime || 0, false);
      });
      ms.setActionHandler("seekto", (d) => {
        const el = getMediaElement();
        const t = Number(d?.seekTime);
        if (!el || !Number.isFinite(t)) return;
        st.seekGestureAt = performance.now();
        el.currentTime = Math.max(0, t);
        clientRef.current?.sendState(Math.max(0, t), roomRef.current?.playing ?? true);
      });
      ms.setActionHandler("seekbackward", (d) => {
        const el = getMediaElement();
        if (!el) return;
        const next = Math.max(0, (el.currentTime || 0) - (Number(d?.seekOffset) || 10));
        st.seekGestureAt = performance.now();
        el.currentTime = next;
        clientRef.current?.sendState(next, roomRef.current?.playing ?? true);
      });
      ms.setActionHandler("seekforward", (d) => {
        const el = getMediaElement();
        if (!el) return;
        const next = (el.currentTime || 0) + (Number(d?.seekOffset) || 10);
        st.seekGestureAt = performance.now();
        el.currentTime = next;
        clientRef.current?.sendState(next, roomRef.current?.playing ?? true);
      });
    } catch {
      // ignore unsupported MediaSession actions
    }
  }, [canControl, hasPlayableSource, getMediaElement, playbackKey]);

  // ---------------- SHARED WATCH PARTY SYNC LOOP (Buffering-Safe!) ----------------
  useEffect(() => {
    if (!hasPlayableSource || !resolvedUrl) {
      setSyncOverlay({ on: false, text: "" });
      setShowSoundBtn(false);
      return;
    }

    const st = syncRef.current;

    const quiet = () => {
      st.quietAt = performance.now();
      st.quietUntil = st.quietAt + 900;
    };
    const seekPending = () => !!st.pendingSeek && performance.now() - st.pendingSeek.at < 12_000;
    const expected = () => clientRef.current?.expectedPosition() ?? 0;
    const shouldPlay = () => isRoomRunning(roomRef.current);
    const controlAllowed = () => mayControlRoom(roomRef.current);

    const setRate = (el: NonNullable<ReturnType<typeof getMediaElement>>, r: number) => {
      const want = Math.max(RATE_DOWN_MIN, Math.min(RATE_UP_MAX, r));
      try {
        if (Math.abs((el.playbackRate || 1) - want) > 0.005) el.playbackRate = want;
      } catch {
        // ignore
      }
    };

    const steerRate = (el: NonNullable<ReturnType<typeof getMediaElement>>, behind: number) => {
      if (Math.abs(behind) <= STEER_MIN_SEC) setRate(el, 1);
      else setRate(el, 1 + behind * 0.06);
    };

    const aim = () => expected() + (shouldPlay() ? Math.min(LEAD_MAX_SEC, st.seekCostMs / 1000) : 0);

    const noSound = (err?: { name?: string }) => {
      if (err?.name !== "NotAllowedError") return;
      st.soundHeld = true;
      setShowSoundBtn(true);
    };

    const soundBlocked = () => {
      const el = getMediaElement();
      if (!el) return false;
      if (st.soundHeld) return true;
      if (el.kind === "movi") {
        const m = moviRef.current;
        if (!m) return false;
        if (!m._userChoseMute && (m._autoMutedForAutoplay || m.muted)) return true;
        try {
          return !m.muted && !!m.player?.isAudioBlockedSuspended?.();
        } catch {
          return false;
        }
      }
      return false;
    };

    const updateSyncOverlay = () => {
      const r = roomRef.current;
      const el = getMediaElement();
      if (!r?.media || !el) {
        setSyncOverlay({ on: false, text: "" });
        return;
      }
      const positionable = st.opened || (el.readyState || 0) >= 1;
      if (!positionable) {
        setSyncOverlay({ on: true, text: "Loading stream…" });
        return;
      }
      const otherWaiting = r.waiting.filter((id) => id !== r.you);
      if (r.playing && otherWaiting.length > 0) {
        const names = r.members
          .filter((m) => otherWaiting.includes(m.id))
          .map((m) => m.name)
          .join(", ");
        setSyncOverlay({ on: true, text: names ? `Waiting for ${names}…` : "Waiting for everyone…" });
        return;
      }
      if (seekPending()) {
        setSyncOverlay({ on: true, text: "Syncing position…" });
        return;
      }
      if (st.buffering && shouldPlay()) {
        setSyncOverlay({ on: true, text: "Buffering…" });
        return;
      }
      const behind = expected() - (el.currentTime || 0);
      if (!controlAllowed() && Math.abs(behind) > SYNC_TOL_SEC && !st.waitingForRoom && Math.abs(behind) > STEER_MAX_SEC) {
        setSyncOverlay({ on: true, text: "Catching up to everyone…" });
        return;
      }
      setSyncOverlay({ on: false, text: "" });
    };

    const seekTo = (el: NonNullable<ReturnType<typeof getMediaElement>>, t: number) => {
      const clamped = Math.max(0, t);
      if (seekPending() && Math.abs(st.pendingSeek!.to - clamped) < 0.85) return;
      setRate(el, 1);
      quiet();
      const now = performance.now();
      st.pendingSeek = { to: clamped, at: now };
      st.seekStartedAt = now;
      st.lastJumpAt = now;
      updateSyncOverlay();
      try {
        el.currentTime = clamped;
      } catch {
        // ignore
      }
    };

    const maybeReportReady = (el: NonNullable<ReturnType<typeof getMediaElement>>) => {
      const r = roomRef.current;
      const c = clientRef.current;
      const positionable = st.opened || (el.readyState || 0) >= 1;
      if (!r || !c || !positionable || seekPending() || st.buffering) return;
      const me = r.members.find((m) => m.id === r.you);
      const behind = Math.abs(expected() - (el.currentTime || 0));
      if (behind < 3.0 && (!me?.ready || r.waiting.includes(r.you))) {
        const now = performance.now();
        if (now - st.lastReadySentAt > 1200) {
          st.lastReadySentAt = now;
          st.waitSent = false;
          c.sendReady();
        }
      }
    };

    const follow = () => {
      const r = roomRef.current;
      const el = getMediaElement();
      if (!r?.media || !el) {
        updateSyncOverlay();
        return;
      }
      const positionable = st.opened || (el.readyState || 0) >= 1;
      if (!positionable) {
        updateSyncOverlay();
        return;
      }

      const now = performance.now();
      const target = expected();
      const pos = el.currentTime || 0;
      const behind = target - pos;

      // Don't fight a controlling user who just pressed play/pause/seek
      if (controlAllowed() && (now - st.gestureAt < 2500 || now - st.seekGestureAt < 2500)) {
        setRate(el, 1);
        updateSyncOverlay();
        return;
      }

      if (!shouldPlay()) {
        setRate(el, 1);
        if (!el.paused) {
          quiet();
          el.pause();
        }
        if (Math.abs(behind) > 1.5 && !seekPending() && now - st.lastJumpAt > 2500) {
          seekTo(el, target);
        }
        st.mustJump = false;
        st.waitingForRoom = false;
        maybeReportReady(el);
        updateSyncOverlay();
        return;
      }

      // Initial jump or explicit host seek jump
      if (st.mustJump && Math.abs(behind) > 1.2) {
        st.waitingForRoom = false;
        seekTo(el, aim());
        st.mustJump = false;
        updateSyncOverlay();
        return;
      }
      st.mustJump = false;

      // CRITICAL ANTI-BUFFER-LOOP GUARD (matching Streamlah PartyFollow):
      // Never hard-seek while the player is actively buffering or seeking! Let it finish loading its chunks.
      const activelyBuffering = st.buffering || el.seeking || (el.kind === "fast" && (el.readyState || 0) < 3);
      if (activelyBuffering) {
        setRate(el, 1);
        if (el.paused && !st.soundHeld) {
          quiet();
          el.play()?.catch?.(noSound);
        }
        updateSyncOverlay();
        return;
      }

      // Slightly ahead of the room right after landing a seek -> hold cleanly until room catches up
      if (behind < -0.5 && behind > -12.0 && now - st.landedAt < 20_000 && !seekPending()) {
        st.waitingForRoom = true;
        if (!el.paused) {
          quiet();
          el.pause();
        }
        clearTimeout(st.resumeTimer);
        st.resumeTimer = setTimeout(follow, Math.max(60, (-behind - 0.05) * 1000));
        updateSyncOverlay();
        return;
      }
      if (st.waitingForRoom) st.landedAt = -1e9;
      st.waitingForRoom = false;

      if (!seekPending()) {
        if (Math.abs(behind) <= STEER_MAX_SEC) steerRate(el, behind);
        else setRate(el, 1);
      }

      if (el.paused && !st.soundHeld) {
        quiet();
        el.play()?.catch?.(noSound);
      }

      // Hard seek ONLY if drift exceeds 3.5s AND rest cooldown (6s) has passed
      const resting = now - st.lastJumpAt < JUMP_REST_MS;
      if (Math.abs(behind) > STEER_MAX_SEC && !seekPending() && !resting) {
        seekTo(el, aim());
      } else {
        maybeReportReady(el);
      }
      updateSyncOverlay();
    };

    // Unlock sound on user gesture
    const unlockSound = (e: Event) => {
      if (!st.soundHeld && st.blockedTicks < 2) return;
      const el = getMediaElement();
      if (!el) return;
      st.pendingSeek = null;
      st.mustJump = true;

      if (el.kind === "movi" && moviRef.current) {
        const m = moviRef.current;
        const onVol = e.composedPath?.().some((n) => {
          const node = n as HTMLElement | SVGElement | null;
          const cls =
            typeof node?.className === "string"
              ? node.className
              : (node?.className as unknown as { baseVal?: string })?.baseVal || "";
          return VOLUME_PART.test(cls);
        });
        if (!onVol && !m._userChoseMute) {
          try {
            m._userHasUnmuted = true;
            m._autoMutedForAutoplay = false;
            m.muted = false;
            m._userChoseMute = false;
          } catch {
            // ignore
          }
        }
        try {
          m.player?.audioRenderer?.audioContext?.resume?.();
        } catch {
          // ignore
        }
      } else if (videoRef.current) {
        videoRef.current.muted = false;
        setMuted(false);
      }

      if (st.soundHeld && shouldPlay()) {
        st.soundHeld = false;
        quiet();
        el.play()?.catch?.(noSound);
      }
      st.blockedTicks = 0;
      setShowSoundBtn(false);
      updateSyncOverlay();
    };

    const onPageHide = () => {
      st.pageGoing = true;
    };
    const onPageShow = () => {
      st.pageGoing = false;
    };

    window.addEventListener("pagehide", onPageHide, true);
    window.addEventListener("pageshow", onPageShow);
    for (const evt of ["pointerup", "touchend", "click", "keydown"] as const) {
      document.addEventListener(evt, unlockSound, true);
    }

    const syncInterval = setInterval(() => {
      follow();

      // Stall hold (Streamlah 4s rule: if stalled >4s while already ready, tell room to hold)
      const r = roomRef.current;
      const c = clientRef.current;
      const el = getMediaElement();
      const me = r?.members.find((m) => m.id === r.you);
      const t = el?.currentTime || 0;
      const positionable = st.opened || ((el?.readyState || 0) >= 1);
      if (r && c && el && me?.ready && isRoomRunning(r) && positionable && !el.paused && !el.seeking && !st.soundHeld) {
        if (st.stallPos >= 0 && Math.abs(t - st.stallPos) < 0.08) {
          if (!st.stallSince) st.stallSince = performance.now();
          else if (!st.waitSent && !r.waiting.includes(r.you) && performance.now() - st.stallSince >= 4000) {
            st.waitSent = true;
            c.sendWait();
          }
        } else {
          st.stallPos = t;
          st.stallSince = 0;
          if (st.waitSent) {
            st.waitSent = false;
            c.sendReady();
          }
        }
      } else {
        st.stallPos = -1;
        st.stallSince = 0;
      }
    }, 500);

    const healthInterval = setInterval(() => {
      const blocked = Boolean(hasPlayableSource && shouldPlay() && soundBlocked());
      st.blockedTicks = blocked ? st.blockedTicks + 1 : 0;
      setShowSoundBtn(st.soundHeld || st.blockedTicks >= 2);

      const el = getMediaElement();
      const t = el?.currentTime || 0;
      if (!el || !shouldPlay() || st.soundHeld || Math.abs(t - st.hungPos) > 0.1) {
        st.hungPos = t;
        st.hungAt = performance.now();
        return;
      }
      const now = performance.now();
      if (now - st.hungAt >= 16_000 && now - st.lastKickAt >= 30_000 && st.opened) {
        st.lastKickAt = now;
        st.hungAt = now;
        st.pendingSeek = null;
        seekTo(el, aim());
      }
    }, 1000);

    return () => {
      clearInterval(syncInterval);
      clearInterval(healthInterval);
      clearTimeout(st.resumeTimer);
      window.removeEventListener("pagehide", onPageHide, true);
      window.removeEventListener("pageshow", onPageShow);
      for (const evt of ["pointerup", "touchend", "click", "keydown"] as const) {
        document.removeEventListener(evt, unlockSound, true);
      }
    };
  }, [hasPlayableSource, resolvedUrl, playbackKey, getMediaElement]);

  // ---------------- Fast player transport actions ----------------
  const refuseGuestAction = useCallback(() => {
    const r = roomRef.current;
    const hostName = r?.members.find((m) => m.id === r.host)?.name || "the host";
    onToastRef.current(`Only ${hostName} controls playback`, true);
  }, []);

  const handleFastPlayPause = useCallback(() => {
    bumpControls();
    if (!mayControlRoom(roomRef.current)) {
      refuseGuestAction();
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    syncRef.current.gestureAt = performance.now();
    if (v.paused) {
      v.play().catch(() => {});
      clientRef.current?.sendState(v.currentTime || 0, true);
    } else {
      v.pause();
      clientRef.current?.sendState(v.currentTime || 0, false);
    }
  }, [bumpControls, refuseGuestAction]);

  const handleFastSeekTo = useCallback(
    (seconds: number) => {
      bumpControls();
      if (!mayControlRoom(roomRef.current)) {
        refuseGuestAction();
        return;
      }
      const v = videoRef.current;
      if (!v) return;
      const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : seconds;
      const clamped = Math.max(0, Math.min(max, seconds));
      syncRef.current.seekGestureAt = performance.now();
      syncRef.current.pendingSeek = null;
      v.currentTime = clamped;
      setCurTime(clamped);
      clientRef.current?.sendState(clamped, roomRef.current?.playing ?? !v.paused);
    },
    [bumpControls, refuseGuestAction]
  );

  const handleFastSkip = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      handleFastSeekTo((v.currentTime || 0) + delta);
    },
    [handleFastSeekTo]
  );

  const handleVolumeChange = useCallback((nextVol: number) => {
    const v = videoRef.current;
    const clamped = Math.max(0, Math.min(1, nextVol));
    setVolume(clamped);
    if (clamped > 0 && muted) setMuted(false);
    if (v) {
      v.volume = clamped;
      if (clamped > 0) v.muted = false;
    }
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
    } catch {
      // ignore
    }
  }, [muted]);

  const handleToggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  }, []);

  // Keyboard shortcuts for Fast player (space/k play-pause, arrows seek when allowed, m mute, f fullscreen)
  useEffect(() => {
    if (!hasPlayableSource || activeEngine !== "fast") return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === " " || e.key.toLowerCase() === "k") {
        e.preventDefault();
        handleFastPlayPause();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleFastSkip(-10);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleFastSkip(10);
      } else if (e.key.toLowerCase() === "m") {
        handleToggleMute();
      } else if (e.key.toLowerCase() === "f") {
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasPlayableSource, activeEngine, handleFastPlayPause, handleFastSkip, handleToggleMute, toggleFullscreen]);

  // ---------------- Room Subtitles (host-shared + extension + local upload) ----------------
  const roomSubsList: LocalSubTrack[] = useMemo(() => {
    const counts = new Map<string, number>();
    const combinedRaw = [
      ...(activeSource?.subs || []),
      ...(activeSource?.origin === "extension" && room?.link?.subs ? room.link.subs : []),
    ];
    const seenUrls = new Set<string>();
    const remote: LocalSubTrack[] = [];
    for (const s of combinedRaw) {
      if (!s.url || seenUrls.has(s.url)) continue;
      seenUrls.add(s.url);
      const base = s.lang || "Subtitle";
      const n = (counts.get(base) || 0) + 1;
      counts.set(base, n);
      remote.push({
        id: `remote:${remote.length}`,
        label: n > 1 ? `${base} ${n}` : base,
        url: s.url,
        headers: s.headers,
      });
    }
    return [...remote, ...localSubs];
  }, [activeSource, room?.link?.subs, localSubs]);

  const pickSubtitle = useCallback(
    async (track: LocalSubTrack | null) => {
      if (!track) {
        setChosenSubId("");
        setCues([]);
        setActiveCueText("");
        setSubsOpen(false);
        return;
      }
      if (track.cues) {
        setChosenSubId(track.id);
        setCues(track.cues);
        setSubsOpen(false);
        return;
      }
      if (!track.url) return;
      try {
        // Try direct fetch first if no headers (faster & zero server hop on Vercel), then fall back to /api/subtitle
        let text = "";
        let format: string | undefined;
        const needsHdr = hasCustomRequestHeaders(track.headers);
        if (!needsHdr) {
          try {
            const directRes = await fetch(track.url, { credentials: "omit", referrerPolicy: "no-referrer" });
            if (directRes.ok) {
              text = await directRes.text();
              const low = track.url.toLowerCase();
              format =
                low.includes(".ass") || low.includes(".ssa") || /^\[Script Info\]/m.test(text)
                  ? "ass"
                  : low.includes(".vtt") || text.trimStart().startsWith("WEBVTT")
                    ? "vtt"
                    : "srt";
            }
          } catch {
            // fall through to proxy
          }
        }
        if (!text) {
          const res = await fetch(buildSubtitleProxyUrl(track.url, track.headers));
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "Subtitle load failed");
          text = data.text || "";
          format = data.format;
        }
        const parsed = parseSubtitles(text, format);
        if (!parsed.length) {
          onToast("That subtitle track is empty or unreadable", true);
          return;
        }
        setChosenSubId(track.id);
        setCues(parsed);
        setSubsOpen(false);
      } catch {
        onToast("Could not load that subtitle track", true);
      }
    },
    [onToast]
  );

  const handleLocalSubFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    const ext = file.name.split(".").pop()?.toLowerCase();
    const parsed = parseSubtitles(text, ext === "ass" || ext === "ssa" ? "ass" : ext);
    if (!parsed.length) {
      onToast("Could not parse subtitles from that file", true);
      return;
    }
    const id = `local:${Date.now()}`;
    const track: LocalSubTrack = { id, label: file.name, cues: parsed };
    setLocalSubs((prev) => [...prev, track]);
    setChosenSubId(id);
    setCues(parsed);
    setSubsOpen(false);
  };

  const adjustDelay = (step: number) => {
    setSubDelay((d) =>
      step === 0 ? 0 : Math.max(-DELAY_MAX, Math.min(DELAY_MAX, Math.round((d + step) * 100) / 100))
    );
  };

  const adjustLift = (step: number) => {
    setSubLift((l) => {
      const next = step === 0 ? 0 : Math.max(-2, Math.min(LIFT_MAX, l + step));
      try {
        localStorage.setItem(LIFT_STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const displayTime = seekingUi !== null ? seekingUi : curTime;
  const pct = duration > 0 ? Math.min(100, (displayTime / duration) * 100) : 0;
  const bufPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  return (
    <div id="shell" ref={shellRef} className="shell">
      {!hasPlayableSource ? (
        <div className="empty-stage" role="status">
          <div className="empty-stage-icon" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="24"
              height="24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="2" y="4" width="20" height="14" rx="3" />
              <path d="M8 21h8M12 18v3" />
            </svg>
          </div>
          <strong>Waiting for host to play something</strong>
          {room?.media ? (
            <>
              <span>
                The host is playing <b>{mediaLabel(room.media)}</b>, but hasn&apos;t shared a stream link yet.
                Ask the host to enable <b>Share my stream link</b> in Streamlah, or pick a stream from your own browser extensions.
              </span>
              <div className="empty-stage-actions">
                {onOpenStreamPicker && (
                  <button type="button" className="primary compact-btn" onClick={onOpenStreamPicker}>
                    {extensionCount > 0
                      ? `Find my own stream (${extensionCount} ext)`
                      : "Find my own stream"}
                  </button>
                )}
                {extensionCount === 0 && onOpenExtensions && (
                  <button type="button" className="secondary" onClick={onOpenExtensions}>
                    Add extensions
                  </button>
                )}
              </div>
            </>
          ) : (
            <span>
              Nothing is playing in this watch party yet. Once the host starts a video and shares their stream link, the player will appear here.
            </span>
          )}
        </div>
      ) : activeEngine === "fast" ? (
        <div
          className={`fast-player${controlsVisible || !isPlaying ? " controls-on" : ""}`}
          onMouseMove={bumpControls}
          onTouchStart={bumpControls}
          onMouseLeave={() => {
            if (isPlaying && !trackMenuOpen) setControlsVisible(false);
          }}
        >
          <video
            key={playbackKey}
            ref={videoRef}
            className="fast-video"
            playsInline
            preload="auto"
            onClick={() => {
              if (trackMenuOpen) {
                setTrackMenuOpen(false);
                return;
              }
              bumpControls();
            }}
            onDoubleClick={toggleFullscreen}
          />

          {/* Top subtle badge inside Fast player */}
          <div className="fast-top-bar">
            <span className="fast-title-pill">{mediaTitleLabel || "Streamlah Watch Party"}</span>
            <div className="fast-top-badges">
              <button
                type="button"
                className="engine-pill"
                title="Switch to Movi WASM compatibility engine (MKV / AC3 / DTS / multi-audio)"
                onClick={() => {
                  onPlaybackIssueRef.current(null);
                  setEngineOverride("movi");
                  onToast("Switched to Movi WASM engine");
                }}
              >
                {activeIsHls ? "HLS Fast" : "Native Fast"} · {activeDelivery === "direct" ? "Direct" : "Relay"}
              </button>
            </div>
          </div>

          {/* Bottom OTT control bar */}
          <div className="fast-controls" onClick={(e) => e.stopPropagation()}>
            <div className={`fast-progress-wrap${!canControl ? " locked" : ""}`}>
              <div className="fast-progress-track">
                <div className="fast-progress-buf" style={{ width: `${bufPct}%` }} />
                <div className="fast-progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <input
                type="range"
                className="fast-progress-range"
                min={0}
                max={duration > 0 ? duration : 100}
                step={0.5}
                value={displayTime}
                disabled={!canControl || duration <= 0}
                aria-label="Seek timeline"
                onChange={(e) => setSeekingUi(Number(e.target.value))}
                onPointerUp={(e) => {
                  const val = Number((e.target as HTMLInputElement).value);
                  setSeekingUi(null);
                  handleFastSeekTo(val);
                }}
                onKeyUp={(e) => {
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    const val = Number((e.target as HTMLInputElement).value);
                    setSeekingUi(null);
                    handleFastSeekTo(val);
                  }
                }}
              />
            </div>

            <div className="fast-bar-row">
              <div className="fast-bar-left">
                {canControl && (
                  <>
                    <button
                      type="button"
                      className="ctl-btn"
                      aria-label={isPlaying ? "Pause" : "Play"}
                      onClick={handleFastPlayPause}
                    >
                      {isPlaying ? <Pause size={18} /> : <Play size={18} />}
                    </button>
                    <button
                      type="button"
                      className="ctl-btn"
                      aria-label="Back 10 seconds"
                      title="Back 10s"
                      onClick={() => handleFastSkip(-10)}
                    >
                      <Rewind size={17} />
                    </button>
                    <button
                      type="button"
                      className="ctl-btn"
                      aria-label="Forward 10 seconds"
                      title="Forward 10s"
                      onClick={() => handleFastSkip(10)}
                    >
                      <FastForward size={17} />
                    </button>
                  </>
                )}

                <div className="fast-vol-group">
                  <button
                    type="button"
                    className="ctl-btn"
                    aria-label={muted || volume === 0 ? "Unmute" : "Mute"}
                    onClick={handleToggleMute}
                  >
                    {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                  </button>
                  <input
                    type="range"
                    className="fast-vol-slider"
                    min={0}
                    max={1}
                    step={0.05}
                    value={muted ? 0 : volume}
                    aria-label="Volume"
                    onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  />
                </div>

                <span className="fast-time">
                  {clock(displayTime)}
                  {duration > 0 ? ` / ${clock(duration)}` : ""}
                </span>
              </div>

              <div className="fast-bar-right">
                {(hlsLevels.length > 1 || audioTracks.length > 1) && (
                  <div className="fast-menu-anchor">
                    <button
                      type="button"
                      className={`ctl-btn${trackMenuOpen ? " active" : ""}`}
                      aria-label="Quality and audio tracks"
                      title="Quality & Audio"
                      onClick={() => setTrackMenuOpen((v) => !v)}
                    >
                      <SlidersHorizontal size={17} />
                    </button>
                    {trackMenuOpen && (
                      <div className="fast-popover" role="menu">
                        {hlsLevels.length > 1 && (
                          <div className="fast-popover-sec">
                            <div className="fast-popover-title">Quality</div>
                            <button
                              type="button"
                              className={`fast-popover-item${activeHlsLevel === -1 ? " on" : ""}`}
                              onClick={() => {
                                if (hlsRef.current) hlsRef.current.currentLevel = -1;
                                setActiveHlsLevel(-1);
                                setTrackMenuOpen(false);
                              }}
                            >
                              Auto
                            </button>
                            {hlsLevels.map((lvl) => (
                              <button
                                key={lvl.index}
                                type="button"
                                className={`fast-popover-item${activeHlsLevel === lvl.index ? " on" : ""}`}
                                onClick={() => {
                                  if (hlsRef.current) hlsRef.current.nextLevel = lvl.index;
                                  setActiveHlsLevel(lvl.index);
                                  setTrackMenuOpen(false);
                                }}
                              >
                                {lvl.label}
                              </button>
                            ))}
                          </div>
                        )}
                        {audioTracks.length > 1 && (
                          <div className="fast-popover-sec">
                            <div className="fast-popover-title">Audio</div>
                            {audioTracks.map((tr) => (
                              <button
                                key={tr.id}
                                type="button"
                                className={`fast-popover-item${activeAudioTrack === tr.id ? " on" : ""}`}
                                onClick={() => {
                                  if (hlsRef.current) hlsRef.current.audioTrack = tr.id;
                                  setActiveAudioTrack(tr.id);
                                  setTrackMenuOpen(false);
                                }}
                              >
                                {tr.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  className={`ctl-btn${chosenSubId ? " active" : ""}`}
                  aria-label="Room subtitles"
                  title="Subtitles"
                  onClick={() => setSubsOpen(true)}
                >
                  <Captions size={18} />
                </button>

                <button
                  type="button"
                  className="ctl-btn"
                  aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                  title="Fullscreen"
                  onClick={toggleFullscreen}
                >
                  {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
                </button>
              </div>
            </div>
          </div>

          {isBuffering && !syncOverlay.on && (
            <div className="fast-mini-spinner" aria-hidden="true">
              <div className="spinner" />
            </div>
          )}
        </div>
      ) : (
        <movi-player
          key={playbackKey}
          ref={moviRef}
          id="player"
          engine="wasm native"
          controls=""
          preload="auto"
          buffersize="20"
          playsinline=""
          noerrorscreen=""
          nohotkeys=""
          fastseek="buttons"
          doubletap="false"
          disablepictureinpicture=""
          disableremoteplayback=""
          persist="volume audiolang subtitlelang"
          persistkey="streamlah-party"
          wasmurl="/movi/movi.wasm"
          controlslist="nohdr nosettings nopip nospeed noloop noaspect noambient nosnapshot norotate nocrop nostats nostableaudio noshortcuts"
        />
      )}

      {/* Room subtitles line */}
      {hasPlayableSource && activeCueText && (
        <div className="subline">
          {activeCueText.split("\n").map((line, i) => (
            <span key={i}>{line}</span>
          ))}
        </div>
      )}

      {/* Autoplay unlock button */}
      {hasPlayableSource && showSoundBtn && (
        <button
          type="button"
          className="sound-btn"
          onClick={() => {
            const el = getMediaElement();
            if (el) {
              try {
                el.muted = false;
                setMuted(false);
                moviRef.current?.player?.audioRenderer?.audioContext?.resume?.();
                if (isRoomRunning(roomRef.current)) el.play()?.catch?.(() => {});
              } catch {
                // ignore
              }
            }
            syncRef.current.soundHeld = false;
            syncRef.current.blockedTicks = 0;
            setShowSoundBtn(false);
          }}
        >
          🔊 Tap for sound
        </button>
      )}

      {/* Sync / Loading overlay */}
      {hasPlayableSource && syncOverlay.on && (
        <div className="overlay syncing" role="status">
          <div className="spinner" aria-hidden="true" />
          <strong>{syncOverlay.text}</strong>
        </div>
      )}

      {/* Room subtitles modal */}
      {hasPlayableSource && subsOpen && (
        <div
          className="sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Room subtitles"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSubsOpen(false);
          }}
        >
          <div className="sheet-card">
            <div className="sheet-head">
              <strong>Room subtitles</strong>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close subtitles"
                onClick={() => setSubsOpen(false)}
              >
                ✕
              </button>
            </div>

            <div className="subs-adjust" aria-label="Adjust subtitles">
              <div className="adj-row">
                <span className="adj-name">Timing</span>
                <button type="button" className="adj-btn" onClick={() => adjustDelay(-0.25)}>
                  −
                </button>
                <button type="button" className="adj-val" title="Tap to reset" onClick={() => adjustDelay(0)}>
                  {subDelay > 0 ? `+${subDelay.toFixed(2)}s` : `${subDelay.toFixed(2)}s`}
                </button>
                <button type="button" className="adj-btn" onClick={() => adjustDelay(0.25)}>
                  +
                </button>
              </div>
              <div className="adj-row">
                <span className="adj-name">Position</span>
                <button type="button" className="adj-btn" onClick={() => adjustLift(-1)}>
                  ↓
                </button>
                <button type="button" className="adj-val" title="Tap to reset" onClick={() => adjustLift(0)}>
                  {subLift > 0 ? `+${subLift}` : String(subLift)}
                </button>
                <button type="button" className="adj-btn" onClick={() => adjustLift(1)}>
                  ↑
                </button>
              </div>
            </div>

            <div className="subs-list">
              <button
                type="button"
                className={`subs-row${chosenSubId === "" ? " on" : ""}`}
                onClick={() => pickSubtitle(null)}
              >
                <span className="tick">{chosenSubId === "" ? "✓" : ""}</span>
                <span>Off</span>
              </button>
              {roomSubsList.length === 0 ? (
                <div className="subs-note">No external subtitles shared with this stream.</div>
              ) : (
                roomSubsList.map((track) => (
                  <button
                    key={track.id}
                    type="button"
                    className={`subs-row${chosenSubId === track.id ? " on" : ""}`}
                    onClick={() => pickSubtitle(track)}
                  >
                    <span className="tick">{chosenSubId === track.id ? "✓" : ""}</span>
                    <span>{track.label}</span>
                  </button>
                ))
              )}
            </div>

            <div className="sheet-foot">
              <button
                type="button"
                className="subs-add"
                onClick={() => subFileInputRef.current?.click()}
              >
                Load a subtitle file (.srt, .vtt, .ass)…
              </button>
              <input
                ref={subFileInputRef}
                type="file"
                accept=".srt,.vtt,.ass,.ssa"
                hidden
                onChange={handleLocalSubFile}
              />
              <p>
                Subtitles shared by the host or extension appear here. Embedded tracks inside MKV files appear under Movi&apos;s CC menu.
              </p>
            </div>
          </div>
        </div>
      )}

      {children}
    </div>
  );
}
