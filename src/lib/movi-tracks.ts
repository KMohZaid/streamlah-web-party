// Clean language names for movi-player's internal audio and subtitle menus
// (adapted from tg-movie-player/player/src/tracks.js).

const NAMES: Record<string, string> = {
  en: "English", eng: "English", hi: "Hindi", hin: "Hindi", te: "Telugu", tel: "Telugu",
  ta: "Tamil", tam: "Tamil", ml: "Malayalam", mal: "Malayalam", kn: "Kannada", kan: "Kannada",
  bn: "Bengali", ben: "Bengali", mr: "Marathi", mar: "Marathi", ur: "Urdu", urd: "Urdu",
  gu: "Gujarati", guj: "Gujarati", pa: "Punjabi", pan: "Punjabi", or: "Odia", ori: "Odia",
  es: "Spanish", spa: "Spanish", fr: "French", fre: "French", fra: "French",
  de: "German", ger: "German", deu: "German", it: "Italian", ita: "Italian",
  pt: "Portuguese", por: "Portuguese", ru: "Russian", rus: "Russian", ar: "Arabic", ara: "Arabic",
  ja: "Japanese", jpn: "Japanese", ko: "Korean", kor: "Korean", zh: "Chinese", chi: "Chinese", zho: "Chinese",
  tr: "Turkish", tur: "Turkish", id: "Indonesian", ind: "Indonesian", th: "Thai", tha: "Thai",
  vi: "Vietnamese", vie: "Vietnamese", nl: "Dutch", dut: "Dutch", nld: "Dutch", pl: "Polish", pol: "Polish",
  sv: "Swedish", swe: "Swedish", fa: "Persian", per: "Persian", fas: "Persian", si: "Sinhala", sin: "Sinhala",
  ne: "Nepali", nep: "Nepali", ms: "Malay", may: "Malay", msa: "Malay", he: "Hebrew", heb: "Hebrew",
};
const WORDS = [...new Set(Object.values(NAMES))];

let displayNames: Intl.DisplayNames | null = null;
try {
  displayNames = new Intl.DisplayNames(["en"], { type: "language" });
} catch {
  // ignore
}

function fromCode(code?: string): string {
  const c = String(code || "").trim().toLowerCase().split(/[-_]/)[0];
  if (!c || c === "und" || c === "unk" || c === "mul" || c === "zxx") return "";
  if (NAMES[c]) return NAMES[c];
  try {
    const n = displayNames?.of(c);
    if (n && n.toLowerCase() !== c) return n;
  } catch {
    // ignore
  }
  return "";
}

function fromTitle(title?: string): string {
  const t = String(title || "").toLowerCase();
  return WORDS.find((w) => new RegExp(`(^|[^a-z])${w.toLowerCase()}([^a-z]|$)`).test(t)) || "";
}

interface TrackLike {
  id?: string | number;
  language?: string;
  lang?: string;
  label?: string;
  title?: string;
}

function languageOf(track?: TrackLike): string {
  return fromCode(track?.language || track?.lang) || fromTitle(track?.label || track?.title);
}

function relabel(
  root: ShadowRoot | null,
  itemSel: string,
  labelSel: string,
  tracks: TrackLike[],
  fallback: string
): void {
  if (!root) return;
  const byId = new Map(tracks.map((t) => [String(t.id), t]));
  const seen = new Map<string, number>();
  let n = 0;
  root.querySelectorAll<HTMLElement>(itemSel).forEach((item) => {
    const id = item.dataset.trackId;
    if (id === "null") return;
    n++;
    const track =
      id != null ? byId.get(id) : { language: item.dataset.audioLang || item.dataset.subtitleLang };
    const labelEl = item.querySelector<HTMLElement>(labelSel);
    if (!labelEl) return;
    const forced = /\bforced\b/i.test(labelEl.textContent || "") ? " (Forced)" : "";
    const base = (languageOf(track) || `${fallback} ${n}`) + forced;
    const k = (seen.get(base) || 0) + 1;
    seen.set(base, k);
    labelEl.textContent = k > 1 ? `${base} ${k}` : base;
    labelEl.title = "";
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function attachMoviTrackNames(el: any): void {
  if (!el || el.__trackNamesWrapped) return;
  const wrap = () => {
    if (el.__trackNamesWrapped) return;
    el.__trackNamesWrapped = true;
    const audio = el.updateAudioTrackMenu;
    const subs = el.updateSubtitleTrackMenu;
    if (typeof audio === "function") {
      el.updateAudioTrackMenu = function (...a: unknown[]) {
        const r = audio.apply(this, a);
        try {
          relabel(
            this.shadowRoot,
            ".movi-audio-track-item",
            ".movi-audio-track-label",
            this.player?.getAudioTracks?.() || [],
            "Audio"
          );
        } catch {
          // ignore
        }
        return r;
      };
    }
    if (typeof subs === "function") {
      el.updateSubtitleTrackMenu = function (...a: unknown[]) {
        const r = subs.apply(this, a);
        try {
          relabel(
            this.shadowRoot,
            ".movi-subtitle-track-item",
            ".movi-subtitle-track-label",
            this.player?.getSubtitleTracks?.() || [],
            "Subtitle"
          );
        } catch {
          // ignore
        }
        return r;
      };
    }
  };
  if (typeof customElements !== "undefined" && customElements.get("movi-player")) {
    wrap();
  } else if (typeof customElements !== "undefined") {
    customElements.whenDefined("movi-player").then(wrap);
  }
}
