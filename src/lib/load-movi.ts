let loadPromise: Promise<void> | null = null;

/** Load movi-player's slim custom element bundle once on the client. */
export function ensureMoviPlayerLoaded(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (customElements.get("movi-player")) return Promise.resolve();
  if (loadPromise) return loadPromise;

  loadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-movi-bundle="1"]');
    if (existing) {
      customElements.whenDefined("movi-player").then(() => resolve());
      return;
    }
    const script = document.createElement("script");
    script.type = "module";
    script.src = "/movi/element.slim.js";
    script.dataset.moviBundle = "1";
    script.onload = () => {
      customElements.whenDefined("movi-player").then(() => resolve());
    };
    script.onerror = () => {
      loadPromise = null;
      reject(new Error("Failed to load movi-player bundle"));
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}
