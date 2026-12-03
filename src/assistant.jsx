// "Ask FindIt": the assistant panel for signed-in members. Answers stream in as they're written; listing
// cards come from FindIt's own data (sent by the server alongside the text), not from the model's words.
import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Plus, Send, Sparkles, X } from "lucide-react";
import { AVAILABILITY, money } from "../shared/catalog.js";
import { api, daysAgo } from "./api.js";
import { UpgradePrompt, go } from "./ui.jsx";

const SUGGESTIONS = [
  "Two bedrooms near the Heights under $2,000, dogs OK",
  "What's available now in Midtown with a pool?",
  "How do saved search alerts work?",
];

// Reads a server-sent event stream from a fetch response, calling onEvent(name, data) for each event.
async function readEvents(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
      const event = chunk.match(/^event: (.+)$/m)?.[1];
      const data = chunk.match(/^data: (.+)$/m)?.[1];
      if (event && data) onEvent(event, JSON.parse(data));
    }
  }
}

function Cards({ group, onNavigate }) {
  const open = (e, url) => { e.preventDefault(); onNavigate(); go(url); };
  return (
    <div className="ask-cards">
      {group.listings.map((l) => (
        <a key={l.id} className="ask-card" href={`/apartments/${encodeURIComponent(l.id)}`} onClick={(e) => open(e, `/apartments/${encodeURIComponent(l.id)}`)}>
          {l.photo ? <img src={l.photo} alt="" /> : <span className="ask-card-photo" aria-hidden="true" />}
          <span className="ask-card-text">
            <strong>{l.name}</strong>
            <span>{[l.neighborhood, l.rentFrom != null ? `from ${money(l.rentFrom)}` : "price not provided", l.beds].filter(Boolean).join(" · ")}</span>
            <span className={`ask-avail${l.stale ? " is-stale" : ""}`}>{AVAILABILITY[l.availability]}{l.availabilityCheckedAt ? `, checked ${daysAgo(l.availabilityCheckedAt)}` : ""}</span>
          </span>
        </a>
      ))}
      {group.kind === "search" && group.searchUrl && (
        <button type="button" className="link-button" onClick={(e) => open(e, group.searchUrl)}>Show {group.total > group.listings.length ? `all ${group.total} results` : "these results"} <ArrowRight size={13} /></button>
      )}
    </div>
  );
}

export function AssistantLauncher() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(null); // { conversationId, items, remaining, cap, full }
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [announce, setAnnounce] = useState(""); // each finished answer, read out once by screen readers
  const list = useRef(null);
  const input = useRef(null);
  const panel = useRef(null);
  const launcher = useRef(null);
  const request = useRef(null); // the answer being streamed, so it can be cancelled
  const turn = useRef(0);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (!open || state) return undefined;
    let live = true;
    api.assistant.get()
      .then((r) => live && setState({ conversationId: r.conversation?.id || null, items: r.conversation?.display || [], remaining: r.remaining, cap: r.cap, full: !!r.conversation?.full, retentionDays: r.retentionDays }))
      .catch((e) => live && setError(e));
    return () => { live = false; };
  }, [open, state]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [state?.items]);
  // Keyboard focus follows the panel: into it when it opens (the question box once it's ready), and back
  // to the button that opened it when it closes.
  const ready = !!state;
  useEffect(() => {
    if (open) { wasOpen.current = true; (ready && !state.full ? input.current : panel.current)?.focus(); }
    else if (wasOpen.current) { wasOpen.current = false; launcher.current?.focus(); }
  }, [open, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  // Leaving the page (or signing out) stops an answer that is still being written.
  useEffect(() => () => request.current?.abort(), []);

  // Adds to the answer in progress, if it is still the last message (the member may have started over).
  const update = (id, fn) => setState((s) => {
    const last = s.items.at(-1);
    if (!last || last.turn !== id) return s;
    return { ...s, items: [...s.items.slice(0, -1), fn(last)] };
  });

  async function send(message) {
    const q = message.trim();
    if (!q || busy || !state) return;
    const id = ++turn.current;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(null); setText(""); setAnnounce("");
    setState((s) => ({ ...s, items: [...s.items, { role: "user", text: q }, { role: "assistant", text: "", cards: [], pending: true, turn: id }] }));
    let started = false, finished = false, conversationId = null, answer = "";
    try {
      const r = await fetch("/api/assistant/messages", {
        method: "POST", credentials: "same-origin", signal: controller.signal,
        headers: { "Content-Type": "application/json", "X-Requested-With": "findit" },
        body: JSON.stringify({ message: q, conversationId: state.conversationId || undefined }),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        const e = new Error(data.error || "The assistant couldn't answer just now."); e.code = data.code; e.status = r.status; e.data = data;
        throw e;
      }
      started = true;
      await readEvents(r, (event, data) => {
        if (event === "conversation") conversationId = data.id;
        if (event === "text") { answer += data.delta; update(id, (m) => ({ ...m, text: m.text + data.delta })); }
        if (event === "listings") update(id, (m) => ({ ...m, cards: [...m.cards, data] }));
        if (event === "done") {
          finished = true;
          update(id, (m) => ({ ...m, pending: false }));
          // The conversation only exists on the server once an answer has finished, so its id is kept from then.
          setState((s) => (s.items.at(-1)?.turn === id ? { ...s, conversationId: conversationId || s.conversationId, remaining: data.remaining, full: data.full } : s));
          setAnnounce(answer);
        }
        if (event === "error") { finished = true; update(id, (m) => ({ ...m, pending: false, error: data.message })); }
      });
      if (!finished) update(id, (m) => ({ ...m, pending: false, error: "The answer was cut off. Please ask again." }));
    } catch (e) {
      if (controller.signal.aborted) return; // started over, or left the page
      if (started) update(id, (m) => ({ ...m, pending: false, error: "The connection dropped before the answer finished. Please ask again." }));
      else {
        // Nothing was answered: take the question back off the list, put it back in the box and say why.
        // A conversation the server no longer has (they last 7 days) is dropped, so asking again starts a new one.
        setState((s) => ({ ...s, items: s.items.at(-1)?.turn === id ? s.items.slice(0, -2) : s.items, ...(e.status === 404 ? { conversationId: null } : {}) }));
        setText(q); setError(e);
      }
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }
  const startOver = async () => {
    request.current?.abort(); request.current = null;
    setBusy(false); setError(null); setAnnounce("");
    const old = state?.conversationId;
    setState((s) => ({ ...s, conversationId: null, items: [], full: false }));
    if (old) await api.assistant.forget(old).catch(() => {});
    input.current?.focus();
  };
  // On a phone the panel fills the screen, so following a link from an answer closes it.
  const followed = () => { if (window.matchMedia("(max-width: 560px)").matches) setOpen(false); };

  return (
    <>
      {!open && <button type="button" ref={launcher} className="ask-launcher" onClick={() => setOpen(true)}><Sparkles size={17} /> Ask FindIt</button>}
      {open && (
        <section className="ask-panel" role="dialog" aria-label="Ask FindIt" tabIndex={-1} ref={panel}>
          <header>
            <strong><Sparkles size={16} /> Ask FindIt</strong>
            <div>
              {state?.items.length > 0 && <button type="button" className="icon-button" onClick={startOver} title="New conversation" aria-label="Start a new conversation"><Plus size={16} /></button>}
              <button type="button" className="icon-button" onClick={() => setOpen(false)} aria-label="Close the assistant"><X size={16} /></button>
            </div>
          </header>
          <div className="ask-messages" ref={list}>
            {!state && !error && <p className="ask-muted" role="status">One moment…</p>}
            {state && state.items.length === 0 && (
              <div className="ask-welcome">
                <p>Ask about Houston apartments on FindIt in your own words, or about how FindIt works.</p>
                {SUGGESTIONS.map((s) => <button type="button" key={s} className="ask-suggestion" onClick={() => send(s)}>{s}</button>)}
              </div>
            )}
            {state?.items.map((m, i) => (
              <div key={i} className={`ask-msg is-${m.role}`}>
                <span className="visually-hidden">{m.role === "user" ? "You asked: " : "FindIt answered: "}</span>
                {m.text && <p>{m.text}</p>}
                {m.pending && !m.text && <p className="ask-muted">Searching FindIt…</p>}
                {m.cards?.map((g, k) => <Cards key={k} group={g} onNavigate={followed} />)}
                {m.error && <p className="form-error" role="alert">{m.error}</p>}
              </div>
            ))}
          </div>
          {/* Screen readers hear each answer once, when it is complete, not word by word as it streams. */}
          <p className="visually-hidden" role="status">{announce}</p>
          {error && (error.code === "upgrade_required" ? <UpgradePrompt error={error} /> : <p className="form-error ask-error" role="alert">{error.message}</p>)}
          {state?.full ? (
            <p className="ask-muted ask-full">This conversation is as long as it can get. <button type="button" className="link-button" onClick={startOver}>Start a new one</button></p>
          ) : (
            <form className="ask-form" onSubmit={(e) => { e.preventDefault(); send(text); }}>
              <label className="visually-hidden" htmlFor="ask-input">Your question</label>
              {/* Read-only (not disabled) while an answer streams, so the keyboard focus stays in the box. */}
              <textarea id="ask-input" ref={input} rows={2} maxLength={2000} value={text} placeholder="e.g. 1 bedroom in Montrose under $1,600" disabled={!state} readOnly={busy}
                onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }} />
              <button className="button button-dark" disabled={busy || !text.trim() || !state} aria-label="Send"><Send size={16} /></button>
            </form>
          )}
          <p className="ask-footnote">
            Answers use FindIt’s listings and can be wrong: always confirm availability and prices with the property. Chats are kept for {state?.retentionDays || 7} days.
            {state?.remaining != null && ` ${state.remaining} message${state.remaining === 1 ? "" : "s"} left this month.`}
          </p>
        </section>
      )}
    </>
  );
}
