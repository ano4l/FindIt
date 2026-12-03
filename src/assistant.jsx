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

function Cards({ group }) {
  return (
    <div className="ask-cards">
      {group.listings.map((l) => (
        <a key={l.id} className="ask-card" href={`/apartments/${encodeURIComponent(l.id)}`} onClick={(e) => { e.preventDefault(); go(`/apartments/${encodeURIComponent(l.id)}`); }}>
          {l.photo ? <img src={l.photo} alt="" /> : <span className="ask-card-photo" aria-hidden="true" />}
          <span className="ask-card-text">
            <strong>{l.name}</strong>
            <span>{[l.neighborhood, l.rentFrom != null ? `from ${money(l.rentFrom)}` : "price not provided", l.beds].filter(Boolean).join(" · ")}</span>
            <span className={`ask-avail${l.stale ? " is-stale" : ""}`}>{AVAILABILITY[l.availability]}{l.availabilityCheckedAt ? `, checked ${daysAgo(l.availabilityCheckedAt)}` : ""}</span>
          </span>
        </a>
      ))}
      {group.kind === "search" && group.searchUrl && (
        <button className="link-button" onClick={() => go(group.searchUrl)}>Show {group.total > group.listings.length ? `all ${group.total} results` : "these results"} <ArrowRight size={13} /></button>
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
  const list = useRef(null);
  const input = useRef(null);

  useEffect(() => {
    if (!open || state) return;
    api.assistant.get()
      .then((r) => setState({ conversationId: r.conversation?.id || null, items: r.conversation?.display || [], remaining: r.remaining, cap: r.cap, full: !!r.conversation?.full, retentionDays: r.retentionDays }))
      .catch((e) => setError(e));
  }, [open, state]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [state?.items]);
  useEffect(() => { if (open) setTimeout(() => input.current?.focus(), 50); }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);

  // Adds to the assistant's answer in progress (the last item).
  const update = (fn) => setState((s) => { const items = [...s.items]; items[items.length - 1] = fn(items[items.length - 1]); return { ...s, items }; });
  async function send(message) {
    const q = message.trim();
    if (!q || busy) return;
    setBusy(true); setError(null); setText("");
    setState((s) => ({ ...s, items: [...s.items, { role: "user", text: q }, { role: "assistant", text: "", cards: [], pending: true }] }));
    try {
      const r = await fetch("/api/assistant/messages", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Requested-With": "findit" },
        body: JSON.stringify({ message: q, conversationId: state.conversationId || undefined }),
      });
      if (!r.ok) {
        const data = await r.json().catch(() => ({}));
        const e = new Error(data.error || "The assistant couldn't answer just now."); e.code = data.code; e.data = data;
        throw e;
      }
      await readEvents(r, (event, data) => {
        if (event === "conversation") setState((s) => ({ ...s, conversationId: data.id }));
        if (event === "text") update((m) => ({ ...m, text: m.text + data.delta }));
        if (event === "listings") update((m) => ({ ...m, cards: [...m.cards, data] }));
        if (event === "done") { update((m) => ({ ...m, pending: false })); setState((s) => ({ ...s, remaining: data.remaining, full: data.full })); }
        if (event === "error") update((m) => ({ ...m, pending: false, error: data.message }));
      });
    } catch (e) {
      // Nothing was answered: take the question back off the list and show why.
      setState((s) => ({ ...s, items: s.items.slice(0, -2) }));
      setText(q); setError(e);
    } finally { setBusy(false); }
  }
  const startOver = async () => {
    if (state?.conversationId) await api.assistant.forget(state.conversationId).catch(() => {});
    setState((s) => ({ ...s, conversationId: null, items: [], full: false })); setError(null);
  };

  return (
    <>
      {!open && <button className="ask-launcher" onClick={() => setOpen(true)}><Sparkles size={17} /> Ask FindIt</button>}
      {open && (
        <section className="ask-panel" role="dialog" aria-label="Ask FindIt">
          <header>
            <strong><Sparkles size={16} /> Ask FindIt</strong>
            <div>
              {state?.items.length > 0 && <button className="icon-button" onClick={startOver} title="New conversation" aria-label="Start a new conversation"><Plus size={16} /></button>}
              <button className="icon-button" onClick={() => setOpen(false)} aria-label="Close the assistant"><X size={16} /></button>
            </div>
          </header>
          <div className="ask-messages" ref={list} aria-live="polite">
            {!state && !error && <p className="ask-muted" role="status">One moment…</p>}
            {state && state.items.length === 0 && (
              <div className="ask-welcome">
                <p>Ask about Houston apartments on FindIt in your own words, or about how FindIt works.</p>
                {SUGGESTIONS.map((s) => <button key={s} className="ask-suggestion" onClick={() => send(s)}>{s}</button>)}
              </div>
            )}
            {state?.items.map((m, i) => (
              <div key={i} className={`ask-msg is-${m.role}`}>
                {m.text && <p>{m.text}</p>}
                {m.pending && !m.text && <p className="ask-muted">Searching FindIt…</p>}
                {m.cards?.map((g, k) => <Cards key={k} group={g} />)}
                {m.error && <p className="form-error">{m.error}</p>}
              </div>
            ))}
          </div>
          {error && (error.code === "upgrade_required" ? <UpgradePrompt error={error} /> : <p className="form-error ask-error" role="alert">{error.message}</p>)}
          {state?.full ? (
            <p className="ask-muted ask-full">This conversation is as long as it can get. <button className="link-button" onClick={startOver}>Start a new one</button></p>
          ) : (
            <form className="ask-form" onSubmit={(e) => { e.preventDefault(); send(text); }}>
              <label className="visually-hidden" htmlFor="ask-input">Your question</label>
              <textarea id="ask-input" ref={input} rows={2} maxLength={2000} value={text} placeholder="e.g. 1 bedroom in Montrose under $1,600" disabled={busy || !state}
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
