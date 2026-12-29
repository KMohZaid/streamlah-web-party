"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  ExternalLink,
  Package,
  Plus,
  Puzzle,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  addonConfigureUrl,
  fetchStreamlahPack,
  installExtensionFromUrl,
  normalizeExtensionUrl,
  parseStreamlahPackCode,
  refreshAddon,
  type InstalledAddon,
  type PluginState,
  type StreamlahPack,
} from "@/lib/extensions";
import { formatPartyCode } from "@/lib/streamlah-party";
import { loadAddonCorsRelay, saveAddonCorsRelay } from "@/lib/storage";

interface ExtensionsModalProps {
  addons: InstalledAddon[];
  plugins: PluginState;
  initialPackCode?: string;
  onAddonsChange: (next: InstalledAddon[]) => void;
  onPluginsChange: (next: PluginState) => void;
  onClose: () => void;
  onToast: (msg: string, warn?: boolean) => void;
}

interface PackCandidate {
  key: string;
  kind: "addon" | "nuvio";
  url: string;
  name: string;
  alreadyInstalled: boolean;
}

export function ExtensionsModal({
  addons,
  plugins,
  initialPackCode,
  onAddonsChange,
  onPluginsChange,
  onClose,
  onToast,
}: ExtensionsModalProps) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState("Adding…");
  const [refreshingUrl, setRefreshingUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [corsRelay, setCorsRelay] = useState(() => loadAddonCorsRelay());
  const [pendingPack, setPendingPack] = useState<StreamlahPack | null>(null);
  const [selectedPackKeys, setSelectedPackKeys] = useState<Set<string>>(new Set());
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const initialPackLoadedRef = useRef(false);

  const buildPackCandidates = (pack: StreamlahPack): PackCandidate[] => {
    const installedAddonUrls = new Set(addons.map((a) => a.url.toLowerCase()));
    const installedRepoUrls = new Set(plugins.repositories.map((r) => r.manifestUrl.toLowerCase()));
    const seen = new Set<string>();
    const out: PackCandidate[] = [];

    const push = (kind: "addon" | "nuvio", itemUrl: string, itemName: string) => {
      let normalized = itemUrl;
      try {
        normalized = normalizeExtensionUrl(itemUrl);
      } catch {
        // keep raw if normalization fails
      }
      const key = `${kind}:${normalized.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        key,
        kind,
        url: itemUrl,
        name: itemName || new URL(normalized).hostname,
        alreadyInstalled:
          kind === "addon"
            ? installedAddonUrls.has(normalized.toLowerCase())
            : installedRepoUrls.has(normalized.toLowerCase()),
      });
    };

    for (const a of pack.addons) push("addon", a.url, a.name);
    for (const n of pack.nuvio) push("nuvio", n.url, n.name);
    return out;
  };

  const openStreamlahPack = async (code: string) => {
    setBusy(true);
    setBusyLabel("Loading pack…");
    setError(null);
    setPendingPack(null);
    try {
      const pack = await fetchStreamlahPack(code);
      const candidates = buildPackCandidates(pack);
      if (candidates.length === 0) {
        const nativeTotal =
          pack.skippedCounts.lists +
          pack.skippedCounts.music +
          pack.skippedCounts.live +
          pack.skippedCounts.websites;
        const packTitle = pack.name ? ` "${pack.name}"` : "";
        setError(
          nativeTotal > 0
            ? `Streamlah pack${packTitle} (${formatPartyCode(pack.code)}) only contains native app lists (${nativeTotal} item${nativeTotal === 1 ? "" : "s"} like CloudStream/Aniyomi/Live TV) and no Stremio add-ons or Nuvio lists that can run in a browser.`
            : `Streamlah pack${packTitle} (${formatPartyCode(pack.code)}) does not contain any Stremio add-ons or Nuvio plugin lists.`
        );
        return;
      }
      setPendingPack(pack);
      setSelectedPackKeys(new Set(candidates.map((c) => c.key)));
      setUrl("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load Streamlah shared extensions.");
    } finally {
      setBusy(false);
      setBusyLabel("Adding…");
    }
  };

  // Auto-load a Streamlah pack if opened via /?pack=CODE
  useEffect(() => {
    if (!initialPackCode || initialPackLoadedRef.current) return;
    initialPackLoadedRef.current = true;
    const parsed = parseStreamlahPackCode(initialPackCode);
    if (parsed) {
      void openStreamlahPack(parsed);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPackCode]);

  const handleInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim() || busy) return;

    // Auto-detect Streamlah "Share setup" / "Share extensions" links, deep links, share messages, or 6-char codes
    const packCode = parseStreamlahPackCode(url);
    if (packCode) {
      await openStreamlahPack(packCode);
      return;
    }

    setBusy(true);
    setBusyLabel("Adding…");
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
      setBusyLabel("Adding…");
    }
  };

  const handleInstallPendingPack = async () => {
    if (!pendingPack || busy) return;
    const candidates = buildPackCandidates(pendingPack).filter((c) => selectedPackKeys.has(c.key));
    if (!candidates.length) {
      setError("Select at least one extension from the pack to install.");
      return;
    }
    setBusy(true);
    setError(null);
    let done = 0;
    let succeeded = 0;
    const failedNames: string[] = [];

    let nextAddons = [...addons];
    let nextPlugins: PluginState = {
      repositories: [...plugins.repositories],
      scrapers: [...plugins.scrapers],
    };

    try {
      setBusyLabel(`Installing 0/${candidates.length}…`);
      const results = await Promise.all(
        candidates.map(async (cand) => {
          try {
            const res = await installExtensionFromUrl(cand.url);
            return { ok: true as const, cand, res };
          } catch (err) {
            return {
              ok: false as const,
              cand,
              err: err instanceof Error ? err.message : "Failed",
            };
          } finally {
            done++;
            setBusyLabel(`Installing ${done}/${candidates.length}…`);
          }
        })
      );

      for (const item of results) {
        if (!item.ok) {
          failedNames.push(item.cand.name);
          continue;
        }
        succeeded++;
        const installed = item.res;
        if (installed.kind === "addon") {
          const addon = installed.addon;
          const exists = nextAddons.some((a) => a.url === addon.url);
          nextAddons = exists
            ? nextAddons.map((a) =>
                a.url === addon.url ? { ...addon, sortOrder: a.sortOrder } : a
              )
            : [...nextAddons, { ...addon, sortOrder: nextAddons.length }];
        } else {
          const repo = installed.repository;
          const scrapers = installed.scrapers;
          nextPlugins = {
            repositories: [
              ...nextPlugins.repositories.filter((r) => r.manifestUrl !== repo.manifestUrl),
              repo,
            ],
            scrapers: [
              ...nextPlugins.scrapers.filter((s) => s.repositoryUrl !== repo.manifestUrl),
              ...scrapers,
            ],
          };
        }
      }

      onAddonsChange(nextAddons);
      onPluginsChange(nextPlugins);

      if (succeeded > 0) {
        setPendingPack(null);
        setSelectedPackKeys(new Set());
        onToast(
          failedNames.length > 0
            ? `Installed ${succeeded} extension${succeeded === 1 ? "" : "s"} (${failedNames.length} could not load)`
            : `Installed ${succeeded} extension${succeeded === 1 ? "" : "s"} from Streamlah pack`
        );
      }
      if (failedNames.length > 0) {
        setError(`Could not load: ${failedNames.join(", ")} (offline, invalid manifest, or blocked).`);
      }
    } finally {
      setBusy(false);
      setBusyLabel("Adding…");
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
    setBusyLabel("Importing…");
    setError(null);
    try {
      const parsed = JSON.parse(await file.text()) as {
        addons?: Array<{ url?: string; enabled?: boolean }>;
        nuvio?: Array<{ url?: string }>;
        pluginRepositories?: string[];
      };
      const urls = [
        ...(Array.isArray(parsed.addons) ? parsed.addons.map((a) => a.url).filter((u): u is string => !!u) : []),
        ...(Array.isArray(parsed.nuvio) ? parsed.nuvio.map((n) => n.url).filter((u): u is string => !!u) : []),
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
      setBusyLabel("Adding…");
    }
  };

  const pendingCandidates = pendingPack ? buildPackCandidates(pendingPack) : [];
  const skippedSummary = pendingPack
    ? [
        pendingPack.skippedCounts.lists
          ? `${pendingPack.skippedCounts.lists} native app list${pendingPack.skippedCounts.lists === 1 ? "" : "s"}`
          : null,
        pendingPack.skippedCounts.music
          ? `${pendingPack.skippedCounts.music} music list${pendingPack.skippedCounts.music === 1 ? "" : "s"}`
          : null,
        pendingPack.skippedCounts.live
          ? `${pendingPack.skippedCounts.live} Live TV playlist${pendingPack.skippedCounts.live === 1 ? "" : "s"}`
          : null,
        pendingPack.skippedCounts.websites
          ? `${pendingPack.skippedCounts.websites} website${pendingPack.skippedCounts.websites === 1 ? "" : "s"}`
          : null,
      ]
        .filter(Boolean)
        .join(", ")
    : "";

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
              <span className="modal-sub">
                Optional &amp; stored locally · Stremio add-ons, Nuvio repos, or Streamlah share links
              </span>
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
              placeholder="Stremio / Nuvio manifest URL, or Streamlah Share Extensions link / code"
              value={url}
              disabled={busy}
              onChange={(e) => {
                setError(null);
                setUrl(e.target.value);
              }}
            />
            <button type="submit" className="primary compact-btn" disabled={busy || !url.trim()}>
              <Plus size={16} />
              <span>{busy ? busyLabel : "Add"}</span>
            </button>
          </form>

          {error && <div className="modal-err">{error}</div>}

          {/* Streamlah Shared Setup / Share Extensions preview & batch installer */}
          {pendingPack && (
            <div className="pack-preview">
              <div className="pack-preview-head">
                <div className="pack-preview-title">
                  <Package size={16} />
                  <div>
                    <strong>{pendingPack.name || "Streamlah Shared Extensions"}</strong>
                    <span>
                      Code {formatPartyCode(pendingPack.code)} · {pendingCandidates.length} browser-compatible extension
                      {pendingCandidates.length === 1 ? "" : "s"}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Cancel pack import"
                  onClick={() => {
                    setPendingPack(null);
                    setSelectedPackKeys(new Set());
                  }}
                >
                  <X size={15} />
                </button>
              </div>

              <div className="pack-items-list">
                {pendingCandidates.map((cand) => {
                  const checked = selectedPackKeys.has(cand.key);
                  return (
                    <label key={cand.key} className={`pack-item-row${checked ? " on" : ""}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={(e) => {
                          setSelectedPackKeys((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(cand.key);
                            else next.delete(cand.key);
                            return next;
                          });
                        }}
                      />
                      <div className="pack-item-copy">
                        <b>{cand.name}</b>
                        <span>{cand.url}</span>
                      </div>
                      <span className={`ext-tag ${cand.kind === "addon" ? "good" : ""}`}>
                        {cand.kind === "addon" ? "Stremio" : "Nuvio"}
                      </span>
                      {cand.alreadyInstalled && (
                        <span className="ext-tag">
                          <Check size={10} style={{ verticalAlign: "middle", marginRight: 2 }} />
                          Installed
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>

              {skippedSummary && (
                <div className="pack-skipped-note">
                  Skipped native-only Streamlah items ({skippedSummary}) — only Stremio add-ons and Nuvio lists can run in a web browser.
                </div>
              )}

              <div className="pack-preview-actions">
                <button
                  type="button"
                  className="primary compact-btn"
                  disabled={busy || selectedPackKeys.size === 0}
                  onClick={() => void handleInstallPendingPack()}
                >
                  {busy
                    ? busyLabel
                    : `Install ${selectedPackKeys.size} extension${selectedPackKeys.size === 1 ? "" : "s"}`}
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    setPendingPack(null);
                    setSelectedPackKeys(new Set());
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          <div className="ext-note">
            Paste a single Stremio/Nuvio <code>manifest.json</code> URL, or paste a <strong>Streamlah Share Extensions</strong> link/code (from Streamlah → Extensions → Share link or Settings → Share setup) to import all compatible add-ons at once. Requests run directly from your browser so configured add-ons stay private to this device.
          </div>

          <div className="ext-section-head">
            <span>Stremio Addons ({addons.length})</span>
            <div className="ext-backup-actions">
              <button
                type="button"
                className="mini-btn"
                onClick={handleExport}
                disabled={addons.length === 0 && plugins.repositories.length === 0}
              >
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
              No Stremio addons installed yet. Paste an addon <code>manifest.json</code>, a <code>stremio://</code> link, or a Streamlah Share Extensions link/code above.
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
