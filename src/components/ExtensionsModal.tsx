"use client";

import React, { useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Download,
  ExternalLink,
  Plus,
  Puzzle,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  addonConfigureUrl,
  installExtensionFromUrl,
  refreshAddon,
  type InstalledAddon,
  type PluginState,
} from "@/lib/extensions";
import { loadAddonCorsRelay, saveAddonCorsRelay } from "@/lib/storage";

interface ExtensionsModalProps {
  addons: InstalledAddon[];
  plugins: PluginState;
  onAddonsChange: (next: InstalledAddon[]) => void;
  onPluginsChange: (next: PluginState) => void;
  onClose: () => void;
  onToast: (msg: string, warn?: boolean) => void;
}

export function ExtensionsModal({
  addons,
  plugins,
  onAddonsChange,
  onPluginsChange,
  onClose,
  onToast,
}: ExtensionsModalProps) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshingUrl, setRefreshingUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [corsRelay, setCorsRelay] = useState(() => loadAddonCorsRelay());
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const handleInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await installExtensionFromUrl(url);
      if (result.kind === "addon") {
        const exists = addons.some((a) => a.url === result.addon.url);
        const next = exists
          ? addons.map((a) => (a.url === result.addon.url ? { ...result.addon, sortOrder: a.sortOrder } : a))
          : [...addons, { ...result.addon, sortOrder: addons.length }];
        onAddonsChange(next);
        onToast(exists ? `Updated ${result.addon.name}` : `Installed ${result.addon.name}`);
      } else {
        const nextRepos = [
          ...plugins.repositories.filter((r) => r.manifestUrl !== result.repository.manifestUrl),
          result.repository,
        ];
        const nextScrapers = [
          ...plugins.scrapers.filter((s) => s.repositoryUrl !== result.repository.manifestUrl),
          ...result.scrapers,
        ];
        onPluginsChange({ repositories: nextRepos, scrapers: nextScrapers });
        onToast(`Installed ${result.repository.name} (${result.scrapers.length} providers)`);
      }
      setUrl("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not install extension.");
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshAddon = async (addon: InstalledAddon) => {
    setRefreshingUrl(addon.url);
    setError(null);
    try {
      const updated = await refreshAddon(addon);
      onAddonsChange(addons.map((a) => (a.url === addon.url ? updated : a)));
      if (updated.error) {
        onToast(`${updated.name}: ${updated.error}`, true);
      } else {
        onToast(`Refreshed ${updated.name}`);
      }
    } finally {
      setRefreshingUrl("");
    }
  };

  const moveAddon = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= addons.length) return;
    const copy = [...addons];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    onAddonsChange(copy.map((a, i) => ({ ...a, sortOrder: i })));
  };

  const toggleAddon = (targetUrl: string, enabled: boolean) => {
    onAddonsChange(addons.map((a) => (a.url === targetUrl ? { ...a, enabled } : a)));
  };

  const removeAddon = (targetUrl: string) => {
    onAddonsChange(addons.filter((a) => a.url !== targetUrl));
  };

  const handleRefreshRepo = async (manifestUrl: string) => {
    setRefreshingUrl(manifestUrl);
    setError(null);
    try {
      const res = await installExtensionFromUrl(manifestUrl);
      if (res.kind !== "plugin-repo") throw new Error("URL is no longer a Nuvio plugin repository.");
      const prevEnabled = new Map(plugins.scrapers.map((s) => [s.id, s.enabled]));
      const mergedScrapers = res.scrapers.map((s) => ({
        ...s,
        enabled: s.manifestEnabled && (prevEnabled.get(s.id) ?? s.enabled),
      }));
      onPluginsChange({
        repositories: plugins.repositories.map((r) => (r.manifestUrl === manifestUrl ? res.repository : r)),
        scrapers: [
          ...plugins.scrapers.filter((s) => s.repositoryUrl !== manifestUrl),
          ...mergedScrapers,
        ],
      });
      onToast(`Refreshed ${res.repository.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh repository.");
    } finally {
      setRefreshingUrl("");
    }
  };

  const removeRepo = (manifestUrl: string) => {
    onPluginsChange({
      repositories: plugins.repositories.filter((r) => r.manifestUrl !== manifestUrl),
      scrapers: plugins.scrapers.filter((s) => s.repositoryUrl !== manifestUrl),
    });
  };

  const toggleScraper = (scraperId: string, enabled: boolean) => {
    onPluginsChange({
      ...plugins,
      scrapers: plugins.scrapers.map((s) => (s.id === scraperId ? { ...s, enabled } : s)),
    });
  };

  const handleExport = () => {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      addons: addons.map(({ url: u, name, enabled, sortOrder }) => ({ url: u, name, enabled, sortOrder })),
      pluginRepositories: plugins.repositories.map((r) => r.manifestUrl),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const dl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = dl;
    a.download = "streamlah-web-extensions.json";
    a.click();
    URL.revokeObjectURL(dl);
    onToast("Exported extensions backup");
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = JSON.parse(await file.text()) as {
        addons?: Array<{ url?: string; enabled?: boolean }>;
        pluginRepositories?: string[];
      };
      const urls = [
        ...(Array.isArray(parsed.addons) ? parsed.addons.map((a) => a.url).filter((u): u is string => !!u) : []),
        ...(Array.isArray(parsed.pluginRepositories) ? parsed.pluginRepositories : []),
      ];
      if (!urls.length) throw new Error("No extension URLs found in backup file.");
      let nextAddons = [...addons];
      let nextPlugins: PluginState = {
        repositories: [...plugins.repositories],
        scrapers: [...plugins.scrapers],
      };
      let installed = 0;
      for (const u of urls) {
        try {
          const res = await installExtensionFromUrl(u);
          if (res.kind === "addon") {
            const exists = nextAddons.some((a) => a.url === res.addon.url);
            nextAddons = exists
              ? nextAddons.map((a) => (a.url === res.addon.url ? { ...res.addon, sortOrder: a.sortOrder } : a))
              : [...nextAddons, { ...res.addon, sortOrder: nextAddons.length }];
            installed++;
          } else {
            nextPlugins = {
              repositories: [
                ...nextPlugins.repositories.filter((r) => r.manifestUrl !== res.repository.manifestUrl),
                res.repository,
              ],
              scrapers: [
                ...nextPlugins.scrapers.filter((s) => s.repositoryUrl !== res.repository.manifestUrl),
                ...res.scrapers,
              ],
            };
            installed++;
          }
        } catch {
          // continue importing remaining entries
        }
      }
      onAddonsChange(nextAddons);
      onPluginsChange(nextPlugins);
      onToast(`Imported ${installed} extension${installed === 1 ? "" : "s"}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import backup JSON.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="sheet"
      role="dialog"
      aria-modal="true"
      aria-label="Manage Browser Extensions"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet-card modal-wide">
        <div className="sheet-head">
          <div className="modal-head-title">
            <Puzzle size={18} />
            <div>
              <strong>Browser Extensions</strong>
              <span className="modal-sub">Stored locally in this browser · Stremio addons &amp; Nuvio plugin repos</span>
            </div>
          </div>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <form className="ext-install-form" onSubmit={handleInstall}>
            <input
              type="text"
              className="field-input"
              placeholder="Paste Stremio addon or Nuvio plugin manifest URL (https://.../manifest.json)"
              value={url}
              disabled={busy}
              onChange={(e) => {
                setError(null);
                setUrl(e.target.value);
              }}
            />
            <button type="submit" className="primary compact-btn" disabled={busy || !url.trim()}>
              <Plus size={16} />
              <span>{busy ? "Adding…" : "Add"}</span>
            </button>
          </form>

          {error && <div className="modal-err">{error}</div>}

          <div className="ext-note">
            Requests run directly from your browser (like Nuvio Web), so configured addons (Torrentio, Comet, MediaFusion, WebStreamr, AIOStreams, Nuvio Streams) keep your browser IP and stay private to this device.
          </div>

          <div className="ext-section-head">
            <span>Stremio Addons ({addons.length})</span>
            <div className="ext-backup-actions">
              <button type="button" className="mini-btn" onClick={handleExport} disabled={addons.length === 0 && plugins.repositories.length === 0}>
                <Download size={13} />
                Export
              </button>
              <button type="button" className="mini-btn" onClick={() => importInputRef.current?.click()} disabled={busy}>
                <Upload size={13} />
                Import
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={handleImport}
              />
            </div>
          </div>

          {addons.length === 0 ? (
            <div className="ext-empty">
              No Stremio addons installed yet. Paste any addon&apos;s <code>manifest.json</code> or <code>stremio://</code> install URL above.
            </div>
          ) : (
            <div className="ext-list">
              {addons.map((addon, idx) => {
                const resources = (addon.manifest?.resources || []).map((r) =>
                  typeof r === "string" ? r : r.name
                );
                const configurable = addon.manifest?.behaviorHints?.configurable;
                return (
                  <article key={addon.url} className={`ext-card${addon.enabled ? "" : " off"}`}>
                    <div className="ext-card-top">
                      <div className="ext-logo">
                        {addon.manifest?.logo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={addon.manifest.logo} alt="" />
                        ) : (
                          <span>{(addon.name || "A").slice(0, 1).toUpperCase()}</span>
                        )}
                      </div>
                      <div className="ext-card-info">
                        <strong>{addon.manifest?.name || addon.name}</strong>
                        <div className="ext-meta">
                          {addon.manifest?.version && <span>v{addon.manifest.version}</span>}
                          {resources.includes("stream") && <span className="ext-tag good">Streams</span>}
                          {resources.includes("subtitles") && <span className="ext-tag">Subtitles</span>}
                          {addon.viaProxy && <span className="ext-tag warn">CORS relay</span>}
                        </div>
                      </div>
                      <div className="ext-card-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          title="Move up"
                          disabled={idx === 0}
                          onClick={() => moveAddon(idx, -1)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title="Move down"
                          disabled={idx === addons.length - 1}
                          onClick={() => moveAddon(idx, 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                        {configurable && (
                          <a
                            href={addonConfigureUrl(addon.url)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="icon-btn"
                            title="Open addon configuration"
                          >
                            <ExternalLink size={14} />
                          </a>
                        )}
                        <button
                          type="button"
                          className="icon-btn"
                          title="Refresh manifest"
                          disabled={refreshingUrl === addon.url}
                          onClick={() => handleRefreshAddon(addon)}
                        >
                          <RefreshCw size={14} className={refreshingUrl === addon.url ? "spin-icon" : ""} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          title="Remove addon"
                          onClick={() => removeAddon(addon.url)}
                        >
                          <Trash2 size={14} />
                        </button>
                        <label className="toggle-switch" title={addon.enabled ? "Disable addon" : "Enable addon"}>
                          <input
                            type="checkbox"
                            checked={addon.enabled}
                            onChange={(e) => toggleAddon(addon.url, e.target.checked)}
                          />
                          <span className="toggle-slider" />
                        </label>
                      </div>
                    </div>
                    {addon.manifest?.description && (
                      <p className="ext-desc">{addon.manifest.description}</p>
                    )}
                    {addon.error && <div className="ext-error">{addon.error}</div>}
                  </article>
                );
              })}
            </div>
          )}

          {plugins.repositories.length > 0 && (
            <>
              <div className="ext-section-head" style={{ marginTop: 14 }}>
                <span>Nuvio Plugin Repositories ({plugins.repositories.length})</span>
              </div>
              <div className="ext-list">
                {plugins.repositories.map((repo) => {
                  const scrapers = plugins.scrapers.filter((s) => s.repositoryUrl === repo.manifestUrl);
                  return (
                    <article key={repo.manifestUrl} className="ext-card">
                      <div className="ext-card-top">
                        <div className="ext-logo">
                          <Puzzle size={16} />
                        </div>
                        <div className="ext-card-info">
                          <strong>{repo.name}</strong>
                          <div className="ext-meta">
                            {repo.version && <span>v{repo.version}</span>}
                            <span>
                              {scrapers.length} provider{scrapers.length === 1 ? "" : "s"}
                            </span>
                          </div>
                        </div>
                        <div className="ext-card-actions">
                          <button
                            type="button"
                            className="icon-btn"
                            title="Refresh plugin repository"
                            disabled={refreshingUrl === repo.manifestUrl}
                            onClick={() => handleRefreshRepo(repo.manifestUrl)}
                          >
                            <RefreshCw size={14} className={refreshingUrl === repo.manifestUrl ? "spin-icon" : ""} />
                          </button>
                          <button
                            type="button"
                            className="icon-btn danger"
                            title="Remove plugin repository"
                            onClick={() => removeRepo(repo.manifestUrl)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                      {repo.description && <p className="ext-desc">{repo.description}</p>}
                      <div className="plugin-scrapers">
                        {scrapers.map((s) => (
                          <div key={s.id} className={`plugin-row${s.enabled ? "" : " off"}`}>
                            <div className="plugin-row-text">
                              <b>{s.name}</b>
                              {s.description && <span>{s.description}</span>}
                            </div>
                            <label className="toggle-switch">
                              <input
                                type="checkbox"
                                checked={s.enabled}
                                disabled={!s.manifestEnabled}
                                onChange={(e) => toggleScraper(s.id, e.target.checked)}
                              />
                              <span className="toggle-slider" />
                            </label>
                          </div>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}

          <div className="ext-pref-row">
            <div className="ext-pref-copy">
              <strong>CORS relay fallback for streams</strong>
              <span>
                Only enable if an addon blocks direct browser fetch. Leave off for IP-locked debrid addons so they see your own IP.
              </span>
            </div>
            <label className="toggle-switch">
              <input
                type="checkbox"
                checked={corsRelay}
                onChange={(e) => {
                  const next = e.target.checked;
                  setCorsRelay(next);
                  saveAddonCorsRelay(next);
                }}
              />
              <span className="toggle-slider" />
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
