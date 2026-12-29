// Persistent browser preferences (display name in localStorage + cookie, player prefs).

const NAME_KEY = "streamlah-web.name";
const NAME_COOKIE = "streamlah_name";
const ENGINE_PREF_KEY = "streamlah-web.engine-pref";
const CORS_RELAY_KEY = "streamlah-web.addon-cors-relay";

export type EnginePreference = "auto" | "fast" | "movi";

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const prefix = `${name}=`;
  const parts = document.cookie.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return null;
}

function writeCookie(name: string, value: string, maxAgeSec = 60 * 60 * 24 * 365): void {
  if (typeof document === "undefined") return;
  try {
    const encoded = encodeURIComponent(value);
    document.cookie = `${name}=${encoded}; Max-Age=${maxAgeSec}; Path=/; SameSite=Lax`;
  } catch {
    // ignore cookie errors
  }
}

export function loadSavedName(): string {
  if (typeof window === "undefined") return "";
  try {
    const fromLs = localStorage.getItem(NAME_KEY);
    if (fromLs && fromLs.trim()) return fromLs.trim().slice(0, 30);
  } catch {
    // fall through to cookie
  }
  const fromCookie = readCookie(NAME_COOKIE);
  if (fromCookie && fromCookie.trim()) {
    const clean = fromCookie.trim().slice(0, 30);
    try {
      localStorage.setItem(NAME_KEY, clean);
    } catch {
      // ignore
    }
    return clean;
  }
  return "";
}

export function saveDisplayName(raw: string): void {
  if (typeof window === "undefined") return;
  const clean = raw.trim().slice(0, 30);
  try {
    if (clean) localStorage.setItem(NAME_KEY, clean);
    else localStorage.removeItem(NAME_KEY);
  } catch {
    // ignore
  }
  writeCookie(NAME_COOKIE, clean, clean ? 60 * 60 * 24 * 365 : 0);
}

export function loadEnginePref(): EnginePreference {
  if (typeof window === "undefined") return "auto";
  try {
    const v = localStorage.getItem(ENGINE_PREF_KEY);
    if (v === "fast" || v === "movi" || v === "auto") return v;
  } catch {
    // ignore
  }
  return "auto";
}

export function saveEnginePref(pref: EnginePreference): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(ENGINE_PREF_KEY, pref);
  } catch {
    // ignore
  }
}

export function loadAddonCorsRelay(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(CORS_RELAY_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveAddonCorsRelay(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(CORS_RELAY_KEY, String(enabled));
  } catch {
    // ignore
  }
}
