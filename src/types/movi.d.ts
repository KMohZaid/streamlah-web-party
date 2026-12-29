import type { DetailedHTMLProps, HTMLAttributes } from "react";

export interface MoviPlayerElement extends HTMLElement {
  src: string;
  currentTime: number;
  duration: number;
  paused: boolean;
  ended: boolean;
  seeking: boolean;
  readyState: number;
  muted: boolean;
  volume: number;
  playbackRate: number;
  error: MediaError | null;
  play: () => Promise<void> | undefined;
  pause: () => void;
  setHostFullscreen?: (active: boolean) => void;
  addControl?: (spec: {
    id: string;
    label: string;
    icon: string;
    before?: string;
    placement?: string;
    onSelect: () => void;
  }) => void;
  startHoldSpeed?: () => void;
  _holdSpeedTimer?: unknown;
  _userChoseMute?: boolean;
  _userHasUnmuted?: boolean;
  _autoMutedForAutoplay?: boolean;
  player?: {
    isAudioBlockedSuspended?: () => boolean;
    audioRenderer?: { audioContext?: AudioContext };
    getAudioTracks?: () => Array<{ id?: string | number; language?: string; label?: string; title?: string }>;
    getSubtitleTracks?: () => Array<{ id?: string | number; language?: string; label?: string; title?: string }>;
    selectSubtitleTrack?: (id: number | null) => Promise<void>;
    trackManager?: { getActiveSubtitleTrack?: () => { id?: number } | null };
  };
}

declare module "react" {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "movi-player": DetailedHTMLProps<
        HTMLAttributes<MoviPlayerElement> & {
          src?: string;
          engine?: string;
          fallback?: string;
          controls?: boolean | "";
          preload?: string;
          buffersize?: string | number;
          playsinline?: boolean | "";
          noerrorscreen?: boolean | "";
          nohotkeys?: boolean | "";
          fastseek?: string;
          doubletap?: string;
          disablepictureinpicture?: boolean | "";
          disableremoteplayback?: boolean | "";
          persist?: string;
          persistkey?: string;
          controlslist?: string;
          wasmurl?: string;
          subtitledelay?: string | number;
          crossorigin?: string;
        },
        MoviPlayerElement
      >;
    }
  }
}
