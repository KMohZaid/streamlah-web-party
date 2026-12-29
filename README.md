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

This project builds on ideas, protocols, and techniques from the following open-source projects:

- **[Streamlah](https://github.com/Latrixz/streamlah)** by Latrixz — Watch Party server, WebSocket protocol (`Party.kt`, `PartyClient.kt`, `PartySession.kt`, `party/room.js`), and `PartyFollow` synchronization model.
- **[Nuvio Web](https://github.com/lucaboox/nuvio-web/)** ([live demo](https://lucaboox.github.io/nuvio-web/)) by lucaboox — Browser-side Stremio addon discovery & progressive stream fetching (`addons.ts`, `requestPolicy.ts`), sandboxed Nuvio JS plugin architecture (`plugins.ts`), multi-line stream presentation, and browser playback/silent-audio diagnostics (`playback.ts`).
- **[tg-movie-player](https://github.com/pmdnawaz1/tg-movie-player/)** by pmdnawaz1 — Watch party UI layout, floating chat bubble & speech-bubble peeks, room subtitles modal, fullscreen shell, and guest playback locking.
- **[movi-player](https://www.npmjs.com/package/movi-player)** & **[hls.js](https://github.com/video-dev/hls.js)** — WASM/WebCodecs compatibility playback and MSE HLS streaming engines.
