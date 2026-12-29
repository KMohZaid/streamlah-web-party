"use client";

import React, { useEffect, useState } from "react";
import { Puzzle } from "lucide-react";
import { formatPartyCode, parsePartyCode } from "@/lib/streamlah-party";

interface JoinScreenProps {
  initialCode?: string;
  savedName: string;
  extensionCount: number;
  error?: string | null;
  busy?: boolean;
  onNameChange: (name: string) => void;
  onOpenExtensions: () => void;
  onJoin: (code: string, name: string) => void;
}

export function JoinScreen({
  initialCode = "",
  savedName,
  extensionCount,
  error,
  busy = false,
  onNameChange,
  onOpenExtensions,
  onJoin,
}: JoinScreenProps) {
  const [rawCode, setRawCode] = useState(
    initialCode ? formatPartyCode(parsePartyCode(initialCode) || initialCode) : ""
  );
  const [name, setName] = useState(savedName);
  const [userEditedName, setUserEditedName] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Sync hydrated display name from localStorage/cookie once loaded, unless user already started typing
  useEffect(() => {
    if (!userEditedName && savedName) {
      setName(savedName);
    }
  }, [savedName, userEditedName]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parsePartyCode(rawCode);
    if (!parsed) {
      setLocalError("Enter a valid 6-character Streamlah party code (or paste an invite link).");
      return;
    }
    setLocalError(null);
    const finalName = name.trim() || savedName.trim() || "Web Guest";
    onNameChange(finalName);
    onJoin(parsed, finalName);
  };

  const shownError = localError || error;

  return (
    <div className="screen">
      <div className="card-screen">
        <div className="join-brand">
          <div className="join-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
              <path d="M8 5.14v14l11-7-11-7z" />
            </svg>
          </div>
          <h1>Streamlah Watch Party</h1>
        </div>
        <p>Join a live Streamlah watch party from your browser with synced playback, chat, reactions, and your own Stremio/Nuvio extensions.</p>

        <form className="join-panel" onSubmit={handleSubmit}>
          <div className="field-group">
            <label className="field-label" htmlFor="party-code">
              Party code or invite link
            </label>
            <input
              id="party-code"
              className="field-input code-input"
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              placeholder="ABC 234 or paste link"
              value={rawCode}
              onChange={(e) => {
                setLocalError(null);
                setRawCode(e.target.value);
              }}
              disabled={busy}
              autoFocus
            />
          </div>

          <div className="field-group">
            <div className="field-label-row">
              <label className="field-label" htmlFor="display-name">
                Your name
              </label>
              {name.trim() && <span className="saved-pill">Saved locally</span>}
            </div>
            <input
              id="display-name"
              className="field-input"
              type="text"
              maxLength={30}
              placeholder="Web Guest"
              value={name}
              onChange={(e) => {
                const next = e.target.value;
                setUserEditedName(true);
                setName(next);
                onNameChange(next);
              }}
              disabled={busy}
            />
          </div>

          {shownError && <div className="err-box">{shownError}</div>}

          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Joining party…" : "Join Watch Party"}
          </button>

          <button
            type="button"
            className="secondary join-ext-btn"
            onClick={onOpenExtensions}
            disabled={busy}
          >
            <Puzzle size={15} />
            <span>
              {extensionCount > 0
                ? `Manage Browser Extensions (${extensionCount})`
                : "Add Browser Extensions (Stremio / Nuvio)"}
            </span>
          </button>
        </form>

        <p className="join-hint">
          Plays the host&apos;s shared stream link automatically, or lets you pick your own stream from your local browser extensions.
        </p>
      </div>
    </div>
  );
}
