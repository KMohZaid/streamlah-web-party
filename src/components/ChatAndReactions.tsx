"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  MAX_CHAT_LENGTH,
  PARTY_PHRASES,
  PARTY_REACTIONS,
  type PartyChat,
  type PartyRoom,
} from "@/lib/streamlah-party";
import { formatFrameName, nameColour } from "@/lib/format";

export interface IncomingReaction {
  id: number;
  from: string;
  name: string;
  emoji: string;
}

interface FloatingReaction extends IncomingReaction {
  leftPct: number;
}

interface PeekItem {
  id: number;
  name: string;
  text: string;
}

interface ChatAndReactionsProps {
  room: PartyRoom | null;
  chats: PartyChat[];
  lastIncomingChat: PartyChat | null;
  lastIncomingReaction: IncomingReaction | null;
  onSendChat: (text: string) => boolean;
  onSendReact: (emoji: string) => boolean;
}

const FLOAT_POSITIONS = [50, 18, 78, 34, 66, 12, 86, 44, 24, 72];
const PEEK_MS = 6000;
const PEEK_MAX = 3;

export function ChatAndReactions({
  room,
  chats,
  lastIncomingChat,
  lastIncomingReaction,
  onSendChat,
  onSendReact,
}: ChatAndReactionsProps) {
  const [open, setOpen] = useState(false);
  const [maxed, setMaxed] = useState(false);
  const [reactTrayOpen, setReactTrayOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [peeks, setPeeks] = useState<PeekItem[]>([]);
  const [floating, setFloating] = useState<FloatingReaction[]>([]);
  const [draft, setDraft] = useState("");

  const listRef = useRef<HTMLOListElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const stickRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const peekTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const floatTimersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  // Clean up timers on unmount
  useEffect(() => {
    const pt = peekTimersRef.current;
    const ft = floatTimersRef.current;
    return () => {
      pt.forEach((t) => clearTimeout(t));
      ft.forEach((t) => clearTimeout(t));
    };
  }, []);

  // Close chat / reaction tray on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (openRef.current) setOpen(false);
        else setReactTrayOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Auto-scroll chat list to bottom when stuck
  useEffect(() => {
    if (!open || !stickRef.current) return;
    const el = listRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }, [chats, open, maxed]);

  // Handle newly arrived live chat messages (unread badge + speech-bubble peeks when closed)
  useEffect(() => {
    if (!lastIncomingChat) return;
    const isMine = room?.you && lastIncomingChat.from === room.you;
    if (openRef.current || isMine) return;

    setUnread((u) => u + 1);
    const peekText =
      lastIncomingChat.k === "frame"
        ? `unlocked the ${formatFrameName(lastIncomingChat.x)} frame`
        : lastIncomingChat.x;
    const id = lastIncomingChat.n;

    setPeeks((prev) => {
      const next = [...prev.filter((p) => p.id !== id), { id, name: lastIncomingChat.name, text: peekText }];
      return next.slice(-PEEK_MAX);
    });

    const oldTimer = peekTimersRef.current.get(id);
    if (oldTimer) clearTimeout(oldTimer);
    const timer = setTimeout(() => {
      peekTimersRef.current.delete(id);
      setPeeks((prev) => prev.filter((p) => p.id !== id));
    }, PEEK_MS);
    peekTimersRef.current.set(id, timer);
  }, [lastIncomingChat, room?.you]);

  // Handle incoming reactions from Streamlah WebSocket
  useEffect(() => {
    if (!lastIncomingReaction) return;
    const r = lastIncomingReaction;
    const item: FloatingReaction = {
      ...r,
      leftPct: FLOAT_POSITIONS[r.id % FLOAT_POSITIONS.length],
    };
    setFloating((prev) => [...prev.slice(-14), item]);

    const timer = setTimeout(() => {
      floatTimersRef.current.delete(r.id);
      setFloating((prev) => prev.filter((x) => x.id !== r.id));
    }, 3500);
    floatTimersRef.current.set(r.id, timer);
  }, [lastIncomingReaction]);

  const openChat = () => {
    setOpen(true);
    setReactTrayOpen(false);
    setUnread(0);
    setPeeks([]);
    peekTimersRef.current.forEach((t) => clearTimeout(t));
    peekTimersRef.current.clear();
    stickRef.current = true;
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
      if (window.matchMedia("(pointer: fine)").matches) {
        inputRef.current?.focus();
      }
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    const ok = onSendChat(text);
    if (ok) {
      setDraft("");
      stickRef.current = true;
      if (window.matchMedia("(pointer: fine)").matches && document.activeElement !== inputRef.current) {
        inputRef.current?.focus();
      }
    }
  };

  const members = room?.members || [];
  const memberNames = members.map((m) => (m.id === room?.you ? `${m.name} (you)` : m.name));
  const whoText =
    members.length <= 1
      ? members[0]
        ? `${members[0].name} in party`
        : "Connecting…"
      : `${members.length} in party · ${memberNames.slice(0, 4).join(", ")}${
          memberNames.length > 4 ? ` +${memberNames.length - 4}` : ""
        }`;

  return (
    <>
      {/* Floating reactions layer over the stage */}
      <div className="floating-reactions" aria-hidden="true">
        {floating.map((item) => (
          <div
            key={item.id}
            className="floating-react"
            style={{ left: `${item.leftPct}%` }}
          >
            <span className="emoji">{item.emoji}</span>
            {item.name && <span className="who">{item.name}</span>}
          </div>
        ))}
      </div>

      {/* Speech-bubble peeks while chat is closed */}
      {!open && peeks.length > 0 && (
        <div className="chat-peeks" aria-live="polite">
          {peeks.map((p) => (
            <button key={p.id} type="button" className="chat-peek" onClick={openChat}>
              <b style={{ color: nameColour(p.name) }}>{p.name}</b>
              <span>{p.text}</span>
            </button>
          ))}
        </div>
      )}

      {/* Floating reaction trigger + chat bubble dock */}
      {!open && (
        <div className="fab-dock">
          {reactTrayOpen && (
            <div className="react-tray" role="toolbar" aria-label="Send reaction">
              {PARTY_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="react-btn"
                  aria-label={`React ${emoji}`}
                  onClick={() => onSendReact(emoji)}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            className="react-fab"
            aria-label={reactTrayOpen ? "Close reactions" : "Send a reaction"}
            title="Reactions"
            onClick={() => setReactTrayOpen((v) => !v)}
          >
            {reactTrayOpen ? "✕" : "🔥"}
          </button>

          <button
            type="button"
            className="chat-bubble"
            aria-label={unread ? `Open chat, ${unread} unread` : "Open chat"}
            title="Chat"
            onClick={openChat}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20.5 11.6a8.1 8.1 0 0 1-11.9 7.2L3.5 20l1.3-4.6a8.1 8.1 0 1 1 15.7-3.8z" />
            </svg>
            {unread > 0 && <span className="chat-unread">{unread > 99 ? "99+" : unread}</span>}
          </button>
        </div>
      )}

      {/* Floating chat panel (exact tg-movie-player style + Streamlah reactions & phrases) */}
      {open && (
        <section
          className={`chat-win${maxed ? " maxed" : ""}`}
          role="dialog"
          aria-label="Watch party chat"
        >
          <header className="chat-head">
            <div className="chat-title">
              <strong>Chat</strong>
              <span>{whoText}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label={maxed ? "Restore chat size" : "Maximise chat"}
              title={maxed ? "Restore" : "Maximise"}
              onClick={() => setMaxed((v) => !v)}
            >
              {maxed ? (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 10h-6V4M14 10l7-7M4 14h6v6M10 14l-7 7" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
                </svg>
              )}
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Minimise chat"
              title="Minimise"
              onClick={() => setOpen(false)}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 12h12" />
              </svg>
            </button>
          </header>

          <ol
            ref={listRef}
            className="chat-list"
            onScroll={(e) => {
              const l = e.currentTarget;
              stickRef.current = l.scrollHeight - l.scrollTop - l.clientHeight < 60;
            }}
          >
            {chats.length === 0 ? (
              <li className="chat-empty">
                No messages yet. Say hi — messages and reactions go live to everyone in the Streamlah watch party.
              </li>
            ) : (
              <>
                <li className="chat-spacer" aria-hidden="true" />
                {chats.map((c) => {
                  const isMine = room?.you === c.from;
                  if (c.k === "frame") {
                    return (
                      <li key={c.n} className="chat-frame-note">
                        {isMine ? "You" : c.name} unlocked the {formatFrameName(c.x)} frame
                      </li>
                    );
                  }
                  const team = c.look?.f === "founder" ? "founder" : c.look?.f === "moderator" ? "mod" : null;
                  return (
                    <li key={c.n}>
                      <b style={{ color: nameColour(c.name) }}>{isMine ? `${c.name} (you)` : c.name}</b>
                      {team && (
                        <span className={`team-tag ${team}`}>
                          {team === "founder" ? "FOUNDER" : "MOD"}
                        </span>
                      )}{" "}
                      {c.x}
                    </li>
                  );
                })}
              </>
            )}
          </ol>

          {/* Streamlah 8-emoji reactions strip */}
          <div className="chat-reactions-bar" role="toolbar" aria-label="Party reactions">
            {PARTY_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="react-btn"
                aria-label={`React ${emoji}`}
                onClick={() => onSendReact(emoji)}
              >
                {emoji}
              </button>
            ))}
          </div>

          {/* Quick phrases */}
          <div className="chat-phrases" aria-label="Quick phrases">
            {PARTY_PHRASES.map((phrase) => (
              <button
                key={phrase}
                type="button"
                className="phrase-pill"
                onClick={() => onSendChat(phrase)}
              >
                {phrase}
              </button>
            ))}
          </div>

          <form className="chat-form" autoComplete="off" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              maxLength={MAX_CHAT_LENGTH}
              enterKeyHint="send"
              placeholder="Message the watch party"
              aria-label="Message the watch party"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button
              type="submit"
              className="send"
              aria-label="Send"
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
            >
              <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
                <path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" />
              </svg>
            </button>
          </form>
        </section>
      )}
    </>
  );
}
