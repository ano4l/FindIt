// A member's working tools: "Save this search", "Add to shortlist", the account sections for saved
// searches, shortlists and recently viewed, and the public page a share link opens.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowRight, ArrowUp, Bell, BellOff, Check, Copy, Link2, ListChecks, Lock, Plus, Search, Trash2, X } from "lucide-react";
import { AVAILABILITY, money } from "../shared/catalog.js";
import { api, daysAgo, formatDate } from "./api.js";
import { EmptyState, Freshness, Link, UpgradePrompt, go, usePageTitle } from "./ui.jsx";
import { PropertyCard } from "./properties.jsx";

const signInFirst = () => go(`/signin?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
const ReadOnly = () => <span className="tool-badge"><Lock size={12} /> Read-only on your plan</span>;

/* ------------------------------------------------- Save this search */
export function SaveSearchButton({ user, search }) {
  const [state, setState] = useState({ status: "idle" });
  useEffect(() => setState({ status: "idle" }), [search]);
  const save = async () => {
    if (!user) return signInFirst();
    setState({ status: "busy" });
    try {
      const r = await api.searches.create(search);
      setState({ status: "saved", name: r.search.name, existing: r.existing });
    } catch (e) { setState({ status: e.code === "upgrade_required" ? "upgrade" : "error", error: e }); }
  };
  return (
    <div className="save-search">
      {state.status === "saved" ? (
        <p className="save-search-done" role="status" title={state.name}><Check size={15} /> {state.existing ? "Already saved" : "Search saved"} · <Link href="/account/searches">View</Link></p>
      ) : (
        <button className="button button-small" onClick={save} disabled={state.status === "busy"} aria-busy={state.status === "busy"}>
          <Search size={14} /> {state.status === "busy" ? "Saving…" : "Save this search"}
        </button>
      )}
      {state.status === "error" && <p className="form-error" role="alert">{state.error.message}</p>}
      {state.status === "upgrade" && <UpgradePrompt error={state.error} onClose={() => setState({ status: "idle" })} />}
    </div>
  );
}

/* ------------------------------------------------- Add to shortlist */
// A button that opens a small panel: tick the shortlists this listing belongs in, or start a new one.
// On a listing page it's a labelled button with the panel dropping down beneath it. With `compact` (on
// search result cards) it's an icon button and the panel opens as a small dialog in the middle of the
// screen, so it isn't clipped by the card.
export function ShortlistButton({ user, property, compact = false }) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState("");
  const [name, setName] = useState("");
  const panel = useRef(null);
  const opener = useRef(null);
  // Closing puts the keyboard focus back on the button that opened the panel.
  const close = () => { setOpen(false); opener.current?.focus(); };
  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setError(null);
    api.shortlists.list().then((r) => live && setLists(r.shortlists)).catch((e) => live && setError(e));
    panel.current?.focus();
    const onKey = (e) => { if (e.key === "Escape") close(); };
    const onDown = (e) => { if (panel.current && !panel.current.contains(e.target) && !opener.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("keydown", onKey); document.addEventListener("mousedown", onDown);
    return () => { live = false; document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onDown); };
  }, [open]);
  const inList = (l) => l.propertyIds.includes(property.id);
  const toggle = async (l) => {
    const was = inList(l);
    const show = (inIt) => setLists((all) => all.map((x) => (x.id !== l.id ? x : { ...x, propertyIds: [...x.propertyIds.filter((p) => p !== property.id), ...(inIt ? [property.id] : [])] })));
    setBusy(String(l.id)); setError(null);
    show(!was); // the tick moves at once, and goes back if the change is refused
    try { if (was) await api.shortlists.removeItem(l.id, property.id); else await api.shortlists.saveItem(l.id, property.id, {}); }
    catch (e) { show(was); setError(e); } finally { setBusy(""); }
  };
  const create = async (e) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy("new"); setError(null);
    try {
      const { shortlist } = await api.shortlists.create(name.trim());
      await api.shortlists.saveItem(shortlist.id, property.id, {});
      setLists((all) => [{ ...shortlist, propertyIds: [property.id] }, ...(all || [])]);
      setName("");
    } catch (err) { setError(err); } finally { setBusy(""); }
  };
  const count = lists ? lists.filter(inList).length : 0;
  const label = count ? `In ${count} shortlist${count === 1 ? "" : "s"}` : "Add to shortlist";
  const toggleOpen = () => (user ? setOpen((v) => !v) : signInFirst());
  const body = (
    <div className={`shortlist-panel${compact ? " is-dialog" : ""}`} role="dialog" aria-modal={compact || undefined} aria-label={`Add ${property.name} to a shortlist`} tabIndex={-1} ref={panel}>
      <div className="shortlist-panel-head"><strong>Add to a shortlist</strong><button type="button" className="icon-button" onClick={close} aria-label="Close"><X size={16} /></button></div>
      {compact && <p className="account-muted shortlist-panel-what">{property.name}</p>}
      {error && (error.code === "upgrade_required" ? <UpgradePrompt error={error} /> : <p className="form-error" role="alert">{error.message}</p>)}
      {!lists && !error && <p role="status" className="account-muted">Loading your shortlists…</p>}
      {lists && lists.length > 0 && (
        <ul className="shortlist-choices">
          {lists.map((l) => (
            <li key={l.id}>
              <label>
                <input type="checkbox" checked={inList(l)} disabled={busy === String(l.id) || (l.locked && !inList(l))} onChange={() => toggle(l)} />
                <span>{l.name}</span><small>{l.propertyIds.length}<span className="visually-hidden"> listings</span></small>
              </label>
            </li>
          ))}
        </ul>
      )}
      {lists && (
        <form className="shortlist-new" onSubmit={create}>
          <label className="visually-hidden" htmlFor={`new-shortlist-${property.id}`}>New shortlist name</label>
          <input id={`new-shortlist-${property.id}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={lists.length ? "New shortlist" : "Name your first shortlist"} />
          <button className="button button-small button-dark" disabled={busy === "new" || !name.trim()}><Plus size={14} /> Create</button>
        </form>
      )}
      <Link className="link-button" href="/account/shortlists">Manage shortlists <ArrowRight size={13} /></Link>
    </div>
  );
  return (
    <div className={`shortlist-picker${compact ? " is-compact" : ""}`}>
      {compact ? (
        <button type="button" ref={opener} className={`save-button shortlist-icon${count ? " is-saved" : ""}`} onClick={toggleOpen} aria-expanded={open} aria-haspopup="dialog" aria-label={`${label}: ${property.name}`} title={label}>
          <ListChecks size={17} />
        </button>
      ) : (
        <button type="button" ref={opener} className={`button save-wide${count ? " is-saved" : ""}`} onClick={toggleOpen} aria-expanded={open} aria-haspopup="dialog">
          <ListChecks size={16} /> {label}
        </button>
      )}
      {/* The dialog is drawn at the end of the page, not inside the card: cards move on hover, which would
          drag a fixed-position dialog along with them and clip it. */}
      {open && (compact ? createPortal(<div className="shortlist-backdrop">{body}</div>, document.body) : body)}
    </div>
  );
}

/* ------------------------------------------------ Saved searches (account) */
export function SearchesSection() {
  const [state, setState] = useState({ status: "loading", items: [] });
  const [error, setError] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [confirmSent, setConfirmSent] = useState("");
  const load = () => api.searches.list().then((r) => setState({ status: "ready", items: r.searches, alerts: r.alerts })).catch((e) => setState({ status: "error", items: [], error: e.message }));
  useEffect(() => { load(); }, []);
  // Turns a search's alerts on or off, or changes how often they come. The switch moves at once; the
  // list is then read again, which puts it back if the change was refused.
  const setAlerts = async (s, patch) => {
    setError(null);
    setState((st) => ({ ...st, items: st.items.map((x) => (x.id === s.id ? { ...x, ...patch } : x)) }));
    try { await api.searches.update(s.id, patch); } catch (e) { setError(e); }
    load();
  };
  const sendConfirm = async () => {
    setError(null);
    try { setConfirmSent((await api.confirmEmail()).message); } catch (e) { setError(e); }
  };
  const pauseAll = async (paused) => {
    setError(null);
    try { await api.alertsPaused(paused); load(); } catch (e) { setError(e); }
  };
  const open = async (s) => { try { await api.searches.opened(s.id); } catch { /* still open it */ } go(`/apartments${s.query ? `?${s.query}` : ""}`); };
  const remove = async (s) => {
    if (!window.confirm(`Delete the saved search “${s.name}”?`)) return;
    try { await api.searches.remove(s.id); load(); } catch (e) { setError(e); }
  };
  const rename = async (e, s) => {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get("name");
    try { await api.searches.update(s.id, { name }); setRenaming(null); load(); } catch (err) { setError(err); }
  };
  if (state.status === "loading") return <p role="status">Loading your saved searches…</p>;
  if (state.status === "error") return <p className="form-error" role="alert">We couldn’t load your saved searches. {state.error} <button type="button" className="link-button" onClick={() => { setState({ status: "loading", items: [] }); load(); }}>Try again</button></p>;
  return (
    <>
      <div className="tool-intro">
        <h2>Saved searches{state.items.length ? ` (${state.items.length})` : ""}</h2>
        <p className="account-muted">Use “Save this search” on the Apartments page to keep a search and come back to it in one click. Turn on alerts to get an email when a new or newly available listing matches, or when a price drops.</p>
      </div>
      {state.alerts && !state.alerts.emailOn && <p className="plan-status is-warn">Alert emails start once FindIt’s email is switched on. You can set alerts up now.</p>}
      {state.alerts?.emailOn && state.alerts.emailProven === false && state.items.length > 0 && (
        <p className="plan-status is-warn" role="status">
          {confirmSent || <>Alert emails only go to an address that has been confirmed, and yours hasn’t been yet. <button type="button" className="link-button" onClick={sendConfirm}>Email me a confirmation link</button></>}
        </p>
      )}
      {state.alerts && state.items.some((s) => s.alertsOn) && (
        <div className={`alerts-bar${state.alerts.paused ? " is-paused" : ""}`}>
          <Bell size={16} aria-hidden="true" />
          <span>{state.alerts.paused ? "All alert emails are paused." : "Alert emails are on for the searches marked below."}</span>
          <button className="button button-small" onClick={() => pauseAll(!state.alerts.paused)}>{state.alerts.paused ? "Resume alerts" : "Pause all alerts"}</button>
        </div>
      )}
      {error && (error.code === "upgrade_required" ? <UpgradePrompt error={error} onClose={() => setError(null)} /> : <p className="form-error" role="alert">{error.message}</p>)}
      {state.items.length === 0 ? (
        <div className="account-empty"><p>You haven’t saved any searches yet.</p><Link className="button button-dark" href="/apartments">Search apartments</Link></div>
      ) : (
        <ul className="tool-list">
          {state.items.map((s) => (
            <li key={s.id}>
              <div className="tool-main">
                {renaming === s.id ? (
                  <form className="inline-rename" onSubmit={(e) => rename(e, s)}>
                    <label className="visually-hidden" htmlFor={`rename-${s.id}`}>Search name</label>
                    <input id={`rename-${s.id}`} name="name" defaultValue={s.name} maxLength={80} required autoFocus />
                    <button className="button button-small button-dark">Save</button>
                    <button type="button" className="link-button" onClick={() => setRenaming(null)}>Cancel</button>
                  </form>
                ) : <strong>{s.name}</strong>}
                <span className="account-muted">
                  {s.matches} listing{s.matches === 1 ? "" : "s"} match now
                  {s.updatedSince > 0 && <> · <b className="tool-new">{s.updatedSince} new or updated</b> since you last looked</>}
                </span>
                {s.locked && <ReadOnly />}
                <div className="alert-controls">
                  <label className="check-label">
                    <input type="checkbox" checked={s.alertsOn} disabled={s.locked && !s.alertsOn} onChange={(e) => setAlerts(s, { alertsOn: e.target.checked })} />
                    Email alerts
                  </label>
                  {s.alertsOn && (
                    <label className="alert-frequency">
                      <span className="visually-hidden">How often</span>
                      <select value={s.frequency} onChange={(e) => setAlerts(s, { alertsOn: true, frequency: e.target.value })}>
                        <option value="daily">Daily digest</option>
                        <option value="instant">{state.alerts?.frequencies?.includes("instant") ? "As soon as possible" : "As soon as possible (Power User)"}</option>
                      </select>
                    </label>
                  )}
                </div>
              </div>
              <div className="tool-actions">
                <button className="button button-small button-dark" onClick={() => open(s)}>Open</button>
                <button className="link-button" onClick={() => setRenaming(s.id)}>Rename</button>
                <button className="link-button danger" onClick={() => remove(s)}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/* ----------------------------------------------- Recently viewed (account) */
export function RecentSection() {
  const [state, setState] = useState({ status: "loading", items: [] });
  const load = () => api.recent.list().then((r) => setState({ status: "ready", items: r.properties })).catch((e) => setState({ status: "error", items: [], error: e.message }));
  useEffect(() => { load(); }, []);
  const clear = async () => { if (window.confirm("Clear your recently viewed listings?")) { await api.recent.clear().catch(() => {}); load(); } };
  if (state.status === "loading") return <p role="status">Loading recently viewed listings…</p>;
  if (state.status === "error") return <p className="form-error" role="alert">We couldn’t load your history. {state.error}</p>;
  return (
    <>
      <div className="tool-intro">
        <h2>Recently viewed</h2>
        <p className="account-muted">The last 50 listings you opened while signed in. Only you can see this.</p>
      </div>
      {state.items.length === 0 ? (
        <div className="account-empty"><p>Listings you open will appear here.</p><Link className="button button-dark" href="/apartments">Search apartments</Link></div>
      ) : (
        <>
          <ul className="saved-list saved-properties">
            {state.items.map((p) => (
              <li key={p.id}>
                {p.photos?.[0] ? <img src={p.photos[0]} alt="" /> : <span className="saved-thumb-empty" aria-hidden="true" />}
                <div className="saved-text">
                  <strong>{p.name}</strong>
                  <span>{[p.neighborhood, p.summary?.rent ? `${money(p.summary.rent[0])}+ /mo` : "Price not provided", `viewed ${daysAgo(p.viewedAt)}`].filter(Boolean).join(" · ")}</span>
                  <div className="saved-meta"><span className={`avail avail-${p.availability}`}>{AVAILABILITY[p.availability]}</span><Freshness checkedAt={p.availabilityCheckedAt} stale={p.availabilityStale} /></div>
                </div>
                <div className="saved-actions"><Link className="link-button" href={`/apartments/${encodeURIComponent(p.id)}`}>View listing</Link></div>
              </li>
            ))}
          </ul>
          <p><button className="link-button danger" onClick={clear}><Trash2 size={13} /> Clear history</button></p>
        </>
      )}
    </>
  );
}

/* ----------------------------------------------------- Shortlists (account) */
export function ShortlistsSection() {
  const [state, setState] = useState({ status: "loading", items: [] });
  const [error, setError] = useState(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => api.shortlists.list().then((r) => setState({ status: "ready", items: r.shortlists })).catch((e) => setState({ status: "error", items: [], error: e.message }));
  useEffect(() => { load(); }, []);
  const create = async (e) => {
    e.preventDefault();
    if (busy || !name.trim()) return; // a second press while the first is on its way would make two
    setBusy(true); setError(null);
    try { const { shortlist } = await api.shortlists.create(name.trim()); setName(""); go(`/account/shortlists/${shortlist.id}`); } catch (err) { setError(err); setBusy(false); }
  };
  if (state.status === "loading") return <p role="status">Loading your shortlists…</p>;
  if (state.status === "error") return <p className="form-error" role="alert">We couldn’t load your shortlists. {state.error} <button type="button" className="link-button" onClick={() => { setState({ status: "loading", items: [] }); load(); }}>Try again</button></p>;
  return (
    <>
      <div className="tool-intro">
        <h2>Shortlists{state.items.length ? ` (${state.items.length})` : ""}</h2>
        <p className="account-muted">Group listings for a client or a move, add notes, and share a link that works without an account.</p>
      </div>
      <form className="shortlist-new wide" onSubmit={create}>
        <label className="visually-hidden" htmlFor="new-shortlist">New shortlist name</label>
        <input id="new-shortlist" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Name a new shortlist, e.g. “The Garcia family”" />
        <button className="button button-dark" disabled={!name.trim() || busy} aria-busy={busy}><Plus size={15} /> {busy ? "Creating…" : "Create shortlist"}</button>
      </form>
      {error && (error.code === "upgrade_required" ? <UpgradePrompt error={error} onClose={() => setError(null)} /> : <p className="form-error" role="alert">{error.message}</p>)}
      {state.items.length === 0 ? (
        <div className="account-empty"><p>No shortlists yet. Create one here, or use “Add to shortlist” on any listing.</p></div>
      ) : (
        <ul className="shortlist-cards">
          {state.items.map((s) => (
            <li key={s.id}>
              <Link href={`/account/shortlists/${s.id}`} className="shortlist-card">
                <span className="shortlist-covers" aria-hidden="true">{[0, 1, 2].map((i) => (s.cover[i] ? <img key={i} src={s.cover[i]} alt="" /> : <span key={i} />))}</span>
                <strong>{s.name}</strong>
                <span className="account-muted">{s.count} listing{s.count === 1 ? "" : "s"}{s.activeLinks ? ` · shared (${s.activeLinks} link${s.activeLinks === 1 ? "" : "s"})` : ""} · updated {daysAgo(s.updatedAt)}</span>
                {s.locked && <ReadOnly />}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function NoteFields({ item, onSave, disabled }) {
  const [privateNote, setPrivate] = useState(item.privateNote);
  const [sharedNote, setShared] = useState(item.sharedNote);
  const [saved, setSaved] = useState(false);
  // Notes are stored without spaces at either end, so those don't count as a change still to be saved.
  const changed = privateNote.trim() !== (item.privateNote || "").trim() || sharedNote.trim() !== (item.sharedNote || "").trim();
  const save = async () => { if (await onSave({ privateNote, sharedNote })) { setSaved(true); setTimeout(() => setSaved(false), 2500); } };
  return (
    <div className="note-fields">
      <label>Private note <small>Only you see this</small><textarea rows={2} maxLength={1000} value={privateNote} onChange={(e) => setPrivate(e.target.value)} disabled={disabled} /></label>
      <label>Note to share <small>Shown on links that include notes</small><textarea rows={2} maxLength={1000} value={sharedNote} onChange={(e) => setShared(e.target.value)} disabled={disabled} /></label>
      {(changed || saved) && <div className="note-save">{saved ? <span className="form-ok-inline"><Check size={13} /> Saved</span> : <button className="button button-small" onClick={save} disabled={disabled}>Save notes</button>}</div>}
    </div>
  );
}

function ShareLinks({ shortlistId, links, locked, onChange }) {
  const [days, setDays] = useState("30");
  const [includeNotes, setIncludeNotes] = useState(false);
  const [made, setMade] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const create = async (e) => {
    e.preventDefault();
    if (busy) return; // each link can only be shown once, so a double press mustn't make a second one
    setBusy(true); setError(null); setCopied(false);
    try { const r = await api.shortlists.share(shortlistId, { days: Number(days), includeNotes }); setMade(r.url); onChange(); } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(made); setCopied(true); } catch { setCopied(false); } };
  const revoke = async (l) => {
    if (!window.confirm("Turn this link off? Anyone who has it will no longer be able to open the shortlist.")) return;
    try { await api.shortlists.revoke(shortlistId, l.id); onChange(); } catch (err) { setError(err); }
  };
  const active = links.filter((l) => l.active);
  return (
    <section className="account-card share-card" aria-labelledby="share-heading">
      <h2 id="share-heading"><Link2 size={17} /> Share this shortlist</h2>
      <p className="account-muted">Anyone with the link can see the listings in this shortlist without signing in. Your private notes are never shown.</p>
      {made && (
        <div className="share-made" role="status">
          <label htmlFor="share-url">Your new link. Copy it now: for security, FindIt can’t show it again.</label>
          <div className="share-url-row"><input id="share-url" readOnly value={made} onFocus={(e) => e.target.select()} /><button className="button button-small button-dark" onClick={copy}><Copy size={14} /> {copied ? "Copied" : "Copy"}</button></div>
        </div>
      )}
      {!locked && (
        <form className="share-form" onSubmit={create}>
          <label>Link works for<select value={days} onChange={(e) => setDays(e.target.value)}><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></select></label>
          <label className="check-label"><input type="checkbox" checked={includeNotes} onChange={(e) => setIncludeNotes(e.target.checked)} /> Include my notes to share</label>
          <button className="button" disabled={busy} aria-busy={busy}>{busy ? "Creating…" : "Create link"}</button>
        </form>
      )}
      {error && (error.code === "upgrade_required" ? <UpgradePrompt error={error} onClose={() => setError(null)} /> : <p className="form-error" role="alert">{error.message}</p>)}
      {links.length > 0 && (
        <ul className="link-list">
          {links.map((l) => (
            <li key={l.id}>
              <span>{l.active ? <>Works until {formatDate(l.expiresAt)}</> : l.revokedAt ? <>Turned off {formatDate(l.revokedAt)}</> : <>Expired {formatDate(l.expiresAt)}</>}{l.includeNotes ? " · with notes" : ""}</span>
              <span className="account-muted">{l.views} view{l.views === 1 ? "" : "s"}{l.lastViewedAt ? `, last ${daysAgo(l.lastViewedAt)}` : ""}</span>
              {l.active && <button className="link-button danger" onClick={() => revoke(l)}>Turn off</button>}
            </li>
          ))}
        </ul>
      )}
      {active.length === 0 && links.length > 0 && <p className="account-muted">No links are working right now.</p>}
    </section>
  );
}

export function ShortlistDetail({ id }) {
  const [state, setState] = useState({ status: "loading" });
  const [error, setError] = useState(null);
  const [renaming, setRenaming] = useState(false);
  const load = () => api.shortlists.get(id).then((r) => setState({ status: "ready", ...r })).catch((e) => setState({ status: "error", error: e.message }));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (state.shortlist) document.title = `${state.shortlist.name} · FindIt HTX`; }, [state.shortlist]);
  const run = async (fn) => { setError(null); try { await fn(); return true; } catch (e) { setError(e); return false; } };
  if (state.status === "loading") return <p role="status">Loading the shortlist…</p>;
  if (state.status === "error") return <><p className="form-error" role="alert">{state.error}</p><Link className="text-link" href="/account/shortlists">All shortlists</Link></>;
  const { shortlist, items, links } = state;
  const move = (index, delta) => run(async () => {
    const ids = items.map((i) => i.propertyId);
    const [moved] = ids.splice(index, 1); ids.splice(index + delta, 0, moved);
    await api.shortlists.order(shortlist.id, ids); await load();
  });
  const remove = (item) => run(async () => { await api.shortlists.removeItem(shortlist.id, item.propertyId); await load(); });
  const del = () => window.confirm(`Delete “${shortlist.name}”? Its share links stop working too.`) && run(async () => { await api.shortlists.remove(shortlist.id); go("/account/shortlists"); });
  const rename = (e) => { e.preventDefault(); const name = new FormData(e.currentTarget).get("name"); run(async () => { await api.shortlists.rename(shortlist.id, name); setRenaming(false); await load(); }); };
  return (
    <>
      <Link className="text-link back-link" href="/account/shortlists">← All shortlists</Link>
      <div className="shortlist-head">
        {renaming ? (
          <form className="inline-rename" onSubmit={rename}>
            <label className="visually-hidden" htmlFor="shortlist-name">Shortlist name</label>
            <input id="shortlist-name" name="name" defaultValue={shortlist.name} maxLength={80} required autoFocus />
            <button className="button button-small button-dark">Save</button>
            <button type="button" className="link-button" onClick={() => setRenaming(false)}>Cancel</button>
          </form>
        ) : <h2>{shortlist.name}</h2>}
        <div className="tool-actions">
          {!renaming && <button className="link-button" onClick={() => setRenaming(true)}>Rename</button>}
          <button className="link-button danger" onClick={del}>Delete shortlist</button>
        </div>
      </div>
      {shortlist.locked && <p className="plan-status is-warn">This shortlist is over your plan’s limit, so it’s read-only: you can view it and remove listings, but not add or share. <Link href="/pricing">Compare plans</Link></p>}
      {error && (error.code === "upgrade_required" ? <UpgradePrompt error={error} onClose={() => setError(null)} /> : <p className="form-error" role="alert">{error.message}</p>)}
      {items.length === 0 ? (
        <div className="account-empty"><p>This shortlist is empty. Open a listing and use “Add to shortlist”.</p><Link className="button button-dark" href="/apartments">Search apartments</Link></div>
      ) : (
        <ol className="shortlist-items">
          {items.map((item, index) => (
            <li key={item.propertyId}>
              <div className="shortlist-item-head">
                {item.property ? (
                  <>
                    {item.property.photos?.[0] ? <img src={item.property.photos[0]} alt="" /> : <span className="saved-thumb-empty" aria-hidden="true" />}
                    <div className="saved-text">
                      <Link href={`/apartments/${encodeURIComponent(item.propertyId)}`}><strong>{item.property.name}</strong></Link>
                      <span>{[item.property.neighborhood, item.property.summary?.rent ? `${money(item.property.summary.rent[0])}+ /mo` : "Price not provided"].join(" · ")}</span>
                      <div className="saved-meta"><span className={`avail avail-${item.property.availability}`}>{AVAILABILITY[item.property.availability]}</span><Freshness checkedAt={item.property.availabilityCheckedAt} stale={item.property.availabilityStale} /></div>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="saved-thumb-empty" aria-hidden="true" />
                    <div className="saved-text"><strong>{item.name}</strong><span>No longer listed on FindIt. It isn’t shown on share links.</span></div>
                  </>
                )}
                <div className="shortlist-item-actions">
                  <button className="icon-button" onClick={() => move(index, -1)} disabled={index === 0 || shortlist.locked} aria-label={`Move ${item.name} up`}><ArrowUp size={15} /></button>
                  <button className="icon-button" onClick={() => move(index, 1)} disabled={index === items.length - 1 || shortlist.locked} aria-label={`Move ${item.name} down`}><ArrowDown size={15} /></button>
                  <button className="icon-button danger" onClick={() => remove(item)} aria-label={`Remove ${item.name}`}><Trash2 size={15} /></button>
                </div>
              </div>
              <NoteFields item={item} disabled={shortlist.locked} onSave={(notes) => run(async () => { await api.shortlists.saveItem(shortlist.id, item.propertyId, notes); await load(); })} />
            </li>
          ))}
        </ol>
      )}
      <ShareLinks shortlistId={shortlist.id} links={links} locked={shortlist.locked} onChange={load} />
    </>
  );
}

/* --------------------------------------------- A shared shortlist (public) */
export function SharedShortlistPage({ token, isSaved, onSave }) {
  const [state, setState] = useState({ status: "loading" });
  usePageTitle(state.shortlist ? state.shortlist.name : "Shared shortlist");
  // Shared lists are private to whoever has the link, so search engines are asked not to list them.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots"; meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  useEffect(() => {
    api.shared(token).then((r) => setState({ status: "ready", ...r })).catch((e) => setState({ status: "error", error: e.message }));
  }, [token]);
  if (state.status === "loading") return <main className="page-shell route-page"><p role="status">Opening the shortlist…</p></main>;
  if (state.status === "error") {
    return (
      <main className="page-shell route-page">
        <EmptyState title="This link isn’t working" icon={<Link2 size={22} />} action={<Link className="button button-dark" href="/apartments">Search Houston apartments</Link>}>{state.error}</EmptyState>
      </main>
    );
  }
  const { shortlist, items } = state;
  const listed = items.filter((i) => i.property);
  const gone = items.length - listed.length;
  return (
    <main className="page-shell route-page shared-page">
      <div className="eyebrow">SHARED SHORTLIST</div>
      <h1>{shortlist.name}</h1>
      <p className="lede">{shortlist.sharedBy} shared {listed.length} apartment{listed.length === 1 ? "" : "s"} with you. Availability shows when each listing was last checked; always confirm with the property before you sign.</p>
      {listed.length === 0 ? <p className="account-muted">None of the listings on this shortlist are on FindIt any more.</p> : (
        <div className="shared-grid">
          {listed.map(({ property, note }) => (
            <div key={property.id} className="shared-item">
              <PropertyCard property={property} saved={isSaved(property.id)} onSave={() => onSave(property)} />
              {note && <p className="shared-note"><strong>Note from {shortlist.sharedBy}:</strong> {note}</p>}
            </div>
          ))}
        </div>
      )}
      {gone > 0 && <p className="account-muted shared-gone">{gone} listing{gone === 1 ? " on this shortlist is" : "s on this shortlist are"} no longer on FindIt.</p>}
      <section className="info-callout shared-cta">
        <h2>Looking for your own place?</h2>
        <p>FindIt shows Houston apartments with the date availability was last checked. Search for free, and save the places you like.</p>
        <Link className="button button-dark" href="/apartments">Search apartments <ArrowRight size={15} /></Link>
      </section>
      <p className="account-muted">This link works until {formatDate(shortlist.expiresAt)}.</p>
    </main>
  );
}

/* ------------------------------------------------ Unsubscribe (from an email) */
// Opening the link only shows what it would turn off; the button does it. (Mail scanners open links.)
export function UnsubscribePage({ token }) {
  usePageTitle("Email alerts");
  const [state, setState] = useState({ status: "loading" });
  useEffect(() => {
    api.unsubscribe.info(token).then((r) => setState({ status: "ready", ...r })).catch((e) => setState({ status: "error", error: e.message }));
  }, [token]);
  const confirm = async (scope) => {
    setState((x) => ({ ...x, busy: scope }));
    try { const r = await api.unsubscribe.confirm(token, scope); setState((x) => ({ ...x, busy: "", done: r.done })); }
    catch (e) { setState((x) => ({ ...x, busy: "", error: e.message })); }
  };
  let body;
  if (state.status === "loading") body = <p role="status">One moment…</p>;
  else if (state.status === "error") body = <p className="form-error" role="alert">{state.error}</p>;
  else if (state.done) {
    body = <p className="form-ok" role="status">{state.done === "search" ? `Alerts for “${state.search?.name}” are off.` : state.done === "gone" ? "That account no longer exists, so there's nothing to send." : "All FindIt alert emails are off."} You can turn them back on from your account at any time.</p>;
  } else {
    body = (
      <>
        <p className="lede">{state.search ? <>Stop emails about new and updated listings for your saved search <strong>“{state.search.name}”</strong>?</> : <>Stop all FindIt alert emails?</>}</p>
        {state.error && <p className="form-error" role="alert">{state.error}</p>}
        <div className="account-card-actions">
          {state.search && <button className="button button-dark" onClick={() => confirm("search")} disabled={!!state.busy}>Stop alerts for this search</button>}
          <button className={`button${state.search ? "" : " button-dark"}`} onClick={() => confirm("all")} disabled={!!state.busy}><BellOff size={15} /> Stop all alerts</button>
        </div>
      </>
    );
  }
  return (
    <main className="page-shell route-page info-page">
      <div className="eyebrow">EMAIL ALERTS</div>
      <h1>Unsubscribe</h1>
      {body}
      <p><Link className="text-link" href="/account/searches">Manage alerts in your account <ArrowRight size={14} /></Link></p>
    </main>
  );
}
