// Formatters and deterministic color helpers (adapted from tg-movie-player/player/src/ui.js).

export function clock(sec: number): string {
  const s0 = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s0 / 3600);
  const m = Math.floor((s0 % 3600) / 60);
  const s = s0 % 60;
  return (h ? `${h}:${String(m).padStart(2, "0")}` : String(m)) + ":" + String(s).padStart(2, "0");
}

export function runtime(sec: number | null | undefined): string {
  const s = Math.round(sec || 0);
  if (!s) return "";
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

function hashStr(name: string): number {
  let h = 0;
  for (const ch of String(name || "?")) {
    h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  }
  return h;
}

export const faceColour = (name: string) => `hsl(${hashStr(name) % 360} 55% 42%)`;
export const nameColour = (name: string) => `hsl(${hashStr(name) % 360} 75% 72%)`;
export const initial = (name: string) => (String(name || "?").trim()[0] || "?").toUpperCase();

export function formatQuality(quality?: number): string {
  if (!quality || quality <= 0) return "";
  if (quality >= 2160) return "4K";
  return `${quality}p`;
}

export function formatFrameName(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}
