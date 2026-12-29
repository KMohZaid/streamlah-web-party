# Streamlah Web Party

Join live [Streamlah](https://github.com/Latrixz/streamlah) Watch Parties directly from any desktop or mobile web browser — with synchronized playback, real-time bidirectional chat & reactions, local browser extensions (Stremio addons & Nuvio plugin repositories), and a fast hybrid playback engine.

## Features

- **Direct Streamlah Watch Party Protocol**
  - Connects directly to Streamlah's Cloudflare Durable Object WebSocket (`wss://streamlah-party.airroom.workers.dev/v1/rooms/<code>/ws`).
  - Accepts 6-character party codes, `/p#<CODE>` links, `/party/<CODE>` routes, or `streamlah://party?code=<CODE>` deep links.
  - Full clock-offset synchronization (`ping`/`pong`), keepalive, reconnect backoff, tab `away` / `watching` reporting, stall holds, and host playback controls.
  - Shows a clean empty waiting state when nothing is playing or the host hasn't shared a stream link (and automatically switches whenever the host changes the shared stream link or episode).

- **Fast Hybrid Browser Player (Anti-Buffering)**
  - **Fast Hardware Engine (Default for MP4/WebM/HLS):** Streams directly from the CDN into native HTML5 `<video>` or an `hls.js` worker thread (zero server double-hop, native Range seeking, hardware decoding, HLS quality & audio track selection).
  - **Movi WASM/WebCodecs Engine (Auto for MKV / AC3 / EAC3 / DTS / TrueHD / DASH):** Automatically activates [`movi-player`](https://www.npmjs.com/package/movi-player) for Matroska containers, Dolby/DTS audio, or when Chromium plays a track silently.
  - **Buffering-Safe Watch Party Sync:** Matches Streamlah's `PartyFollow` guards (smooth playback-rate steering up to 3.5s drift, 6s post-seek cooldown, never hard-seeking mid-buffer).
  - **Room Subtitles:** Supports host-shared subtitles, extension subtitles, and local `.srt` / `.vtt` / `.ass` file upload with timing offset and vertical lift controls.

- **Local Browser Extensions & Multi-Line Stream Picker**
  - Add, enable/disable, reorder, refresh, export, and import **Stremio Addons** (`manifest.json` / `stremio://...`), **Nuvio Plugin Repositories**, or **Streamlah Share Extensions / Share Setup** links and 6-character codes (`https://streamlah-assistant.airroom.workers.dev/pack/<CODE>`, `streamlah://pack?code=<CODE>`, or bare codes) locally in your browser (`localStorage`) — completely optional and requires no account.
  - Addon stream requests run directly from your browser (preserving your own IP for configured debrid addons like Torrentio, Comet, MediaFusion, WebStreamr, AIOStreams, and Nuvio Streams).
  - Inside any Watch Party, click **Choose my own stream** to query your installed extensions for what's currently playing (using Streamlah's IMDb/ID metadata or automatic Cinemeta lookup) and pick a smaller or faster stream if the host's link is too large, buffering, or unshared.
  - Full **multi-line stream title and description rendering** so detailed addon results display cleanly without truncation.

- **Bidirectional Watch Party Chat & Reactions**
  - Floating chat bubble with unread badge, Messenger-style message peeks, expandable glass chat panel, fullscreen overlay support, quick phrases, `FOUNDER`/`MOD` tags, and all 8 Streamlah floating reactions (`❤️ 😂 😮 😢 👏 🔥 👍 👀`).
  - Automatic display name persistence in `localStorage` and cookies.

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:3055` (or build for production with `npm run build && npm run start`).

### Deploying to Vercel

This app is designed to run cleanly on **Vercel** with zero external database or media backend:

1. Import this GitHub repository into Vercel (Framework Preset: **Next.js**).
2. Deploy — `postinstall` automatically prepares the `movi-player` WASM assets under `public/movi/`.
3. Attach your custom domain in Vercel Project Settings → Domains.

> **Note:** Direct browser streams connect straight from the viewer's browser to the stream CDN (using zero Vercel bandwidth). Lightweight Next.js API routes (`/api/stream/*`, `/api/subtitle`, `/api/addon-proxy`) act only as SSRF-protected relays when a shared stream requires custom headers (such as `Referer`), an HLS manifest is CORS-blocked, or a subtitle needs CORS access.

## Credits & Acknowledgments

This project builds on ideas, UI patterns, protocols, and techniques from the following open-source projects and authors:

- **[tg-movie-player](https://github.com/pmdnawaz1/tg-movie-player/)** by **[pmdnawaz1](https://github.com/pmdnawaz1)** — Our watch-party web UI and player shell were heavily inspired by and adapted from pmdnawaz1's Telegram movie watch-party bot codebase, including:
  - The dark glass watch-party layout, sticky topbar with member avatars, film info card, and fullscreen shell (`body.is-full`, mobile landscape & virtual-keyboard viewport handling).
  - The floating red chat bubble, unread counter badge, Messenger-style speech-bubble peeks when chat is minimized, and expandable/maximizable glass chat window.
  - The Room Subtitles sheet (`.srt`/`.vtt`/`.ass` parsing, timing offset controls, vertical subtitle lift, and subtitle overlay above the control bar).
  - `movi-player` integration helpers: shadow-DOM guest control locking, ISO language track naming (`movi-tracks.ts`), autoplay **"Tap for sound"** recovery, `MediaSession` guest locking, and smooth playback-rate sync steering.
- **[Streamlah](https://github.com/Latrixz/streamlah)** by **[Latrixz](https://github.com/Latrixz)** — Watch Party Cloudflare Durable Object server, WebSocket protocol (`Party.kt`, `PartyClient.kt`, `PartySession.kt`, `party/room.js`), `PartyFollow` anti-seek-loop synchronization model, and Streamlah Share Setup / Share Extensions pack format (`Packs.kt`, `bot/pack.js`).
- **[Nuvio Web](https://github.com/lucaboox/nuvio-web/)** ([live demo](https://lucaboox.github.io/nuvio-web/)) by **[lucaboox](https://github.com/lucaboox)** — Browser-side Stremio addon manifest discovery & progressive stream fetching (`addons.ts`, `requestPolicy.ts`), sandboxed Nuvio JS plugin architecture (`plugins.ts`), multi-line stream card presentation, and browser playback / silent-audio diagnostics (`playback.ts`).
- **[movi-player](https://www.npmjs.com/package/movi-player)** & **[hls.js](https://github.com/video-dev/hls.js)** — WASM/WebCodecs compatibility playback and MSE HLS streaming engines.
