// The provider side of FindIt: applying for a provider account, and the portal where approved owners and
// management companies keep their listings up to date.
import React, { useEffect, useState } from "react";
import { ArrowRight, Building2, Check, Clock, ExternalLink, Plus, Search } from "lucide-react";
import { AVAILABILITY, isStale, money } from "../shared/catalog.js";
import { api, daysAgo, formatDate } from "./api.js";
import { Freshness, Link, Loading, go, usePageTitle } from "./ui.jsx";
import { EMPTY_PROPERTY, ListingFields, formBody, toForm } from "./listing-form.jsx";

const FIELD_NAMES = {
  name: "name", address: "address", neighborhood: "neighborhood", city: "city", zip: "ZIP", description: "description", floorPlans: "floor plans",
  amenities: "amenities", photos: "photos", parking: "parking", pets: "pet policy", petDetails: "pet details", incentives: "incentive",
  leaseTerms: "lease terms", contactName: "contact name", contactPhone: "phone", contactEmail: "email", websiteUrl: "website", tourUrl: "tour link",
  availability: "availability", availabilityNote: "availability note",
};
const fieldList = (keys) => keys.map((k) => FIELD_NAMES[k] || k).join(", ");

/* ------------------------------------------------------------ Apply */
export function ProviderApplyPage({ user }) {
  usePageTitle("Apply for a provider account");
  const [state, setState] = useState({ busy: false, error: "" });
  const [existing, setExisting] = useState(undefined);
  useEffect(() => { if (user) api.provider.get().then((r) => setExisting(r.provider)).catch(() => setExisting(null)); }, [user]);
  async function submit(e) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    setState({ busy: true, error: "" });
    try { await api.provider.apply({ ...f, authorised: f.authorised === "on" }); go("/provider"); }
    catch (err) { setState({ busy: false, error: err.message }); }
  }
  return (
    <main className="page-shell route-page info-page">
      <div className="eyebrow">FOR OWNERS &amp; MANAGERS</div>
      <h1>Apply for a provider account</h1>
      <p className="lede">Property owners and management companies can keep their own FindIt listings up to date: availability and rents go live straight away, and new listings and other changes are checked by our team before they’re published. Provider accounts are free.</p>
      {!user ? (
        <div className="info-callout"><p>First, sign in or create a FindIt account for yourself. You’ll come straight back here.</p>
          <div className="account-card-actions"><Link className="button button-dark" href={`/signup?next=${encodeURIComponent("/providers/apply")}`}>Create an account</Link><Link className="button" href={`/signin?next=${encodeURIComponent("/providers/apply")}`}>Sign in</Link></div>
        </div>
      ) : existing === undefined ? <p role="status">One moment…</p> : existing && ["pending", "approved"].includes(existing.status) ? (
        <div className="info-callout"><p>{existing.status === "approved" ? `You already manage listings for ${existing.name}.` : `Your application for ${existing.name} is waiting for review.`}</p><Link className="button button-dark" href="/provider">Open the provider portal</Link></div>
      ) : (
        <form className="contact-form provider-apply" onSubmit={submit}>
          <label>Company or owner name<input name="name" required minLength={2} maxLength={120} autoComplete="organization" /></label>
          <label>You are<select name="kind" defaultValue="management_company"><option value="management_company">A management company</option><option value="owner">The property owner</option><option value="other">Something else</option></select></label>
          <label>Your role<input name="role" required maxLength={80} placeholder="e.g. Leasing manager" autoComplete="organization-title" /></label>
          <label>Company website (optional)<input name="website" type="url" maxLength={300} pattern="https://.+" title="A link starting with https://" placeholder="https://…" /></label>
          <label>Office phone (optional)<input name="phone" type="tel" maxLength={40} /></label>
          <label>Which properties do you manage?<textarea name="propertiesManaged" rows={4} required minLength={3} maxLength={1000} placeholder="Names and addresses, one per line" /></label>
          <label className="check-label"><input type="checkbox" name="authorised" required /> I’m authorised to list and update these properties, and the details I give will be accurate.</label>
          {state.error && <p className="form-error" role="alert">{state.error}</p>}
          <button className="button button-dark" disabled={state.busy} aria-busy={state.busy}>{state.busy ? "Sending…" : "Send application"} <ArrowRight size={15} /></button>
          <p className="muted small">We check every application, usually within two working days, and email you when it’s decided. Signed in as {user.email}.</p>
        </form>
      )}
    </main>
  );
}

/* ----------------------------------------------------------- Portal */
const TABS = [["listings", "My listings"], ["add", "Add a listing"], ["claim", "Manage an existing listing"], ["changes", "Changes & requests"]];

export function ProviderPortal() {
  usePageTitle("Provider portal");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("listings");
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState("");
  const load = () => { setError(""); return api.provider.get().then(setData).catch((e) => setError(e.message)); };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A failed first load can be tried again; a failed refresh later keeps the portal on screen.
  if (!data) return <main className="page-shell route-page"><Loading what="the provider portal" error={error} onRetry={load} /></main>;
  const p = data.provider;
  if (!p || p.status !== "approved") {
    return (
      <main className="page-shell route-page info-page">
        <div className="eyebrow">PROVIDER PORTAL</div>
        <h1>{p ? p.name : "Provider portal"}</h1>
        {!p && <><p className="lede">This account isn’t linked to a property owner or management company yet.</p><Link className="button button-dark" href="/providers/apply">Apply for a provider account</Link></>}
        {p?.status === "pending" && <p className="lede"><Clock size={18} /> Thanks for applying. Our team is checking your application and will email you when it’s decided, usually within two working days.</p>}
        {p?.status === "rejected" && <><p className="lede">We weren’t able to approve this application.{p.reviewNote && <> Note from our team: “{p.reviewNote}”</>}</p><Link className="button" href="/providers/apply">Apply again</Link> <Link className="button" href="/contact?topic=List%20or%20update%20a%20property">Contact us</Link></>}
        {p?.status === "suspended" && <p className="lede">This provider account is suspended, so listings can’t be changed from here.{p.reviewNote && <> Note from our team: “{p.reviewNote}”</>} <Link href="/contact">Contact us</Link> if you think this is a mistake.</p>}
      </main>
    );
  }
  const done = (message) => { setNotice(message); setEditing(null); setTab("listings"); load(); window.scrollTo(0, 0); };
  const waiting = data.submissions.filter((s) => s.status === "pending").length + data.claims.filter((c) => c.status === "pending").length;
  return (
    <main className="page-shell route-page provider-portal">
      <div className="eyebrow">PROVIDER PORTAL</div>
      <h1>{p.name}</h1>
      <p className="account-muted">{p.trusted ? "Your changes go live straight away." : "Availability and rents go live straight away; new listings and other changes are checked by FindIt first."}</p>
      {notice && <p className="form-ok" role="status">{notice}</p>}
      {error && <p className="form-error" role="alert">We couldn’t refresh this page. {error} <button type="button" className="link-button" onClick={load}>Try again</button></p>}
      {editing ? <ListingEditor id={editing} trusted={p.trusted} onCancel={() => setEditing(null)} onDone={done} /> : (
        <>
          <nav className="account-tabs" aria-label="Provider portal">
            {TABS.map(([key, label]) => <a key={key} href={`#${key}`} aria-current={tab === key ? "page" : undefined} onClick={(e) => { e.preventDefault(); setTab(key); setNotice(""); }}>{label}{key === "changes" && waiting > 0 ? ` (${waiting})` : ""}</a>)}
          </nav>
          {tab === "listings" && <ListingsList listings={data.listings} staleDays={data.staleDays} onEdit={setEditing} onChanged={load} onAdd={() => setTab("add")} />}
          {tab === "add" && <NewListing trusted={p.trusted} onDone={done} />}
          {tab === "claim" && <ClaimListing onDone={() => { setNotice("Request sent. We’ll check it and let you know."); setTab("changes"); load(); }} />}
          {tab === "changes" && <Changes data={data} onChanged={load} />}
        </>
      )}
    </main>
  );
}

function ListingsList({ listings, staleDays, onEdit, onChanged, onAdd }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const act = async (id, fn) => { setBusy(id); setError(""); try { await fn(); await onChanged(); } catch (e) { setError(e.message); } finally { setBusy(""); } };
  if (!listings.length) return <div className="account-empty"><p>You don’t manage any listings on FindIt yet. Add one, or ask to manage a listing that’s already here.</p><button className="button button-dark" onClick={onAdd}><Plus size={15} /> Add a listing</button></div>;
  const stale = listings.filter((l) => l.status === "published" && isStale(l.availabilityCheckedAt)).length;
  return (
    <>
      {stale > 0 && <p className="plan-status is-warn">{stale} listing{stale === 1 ? " hasn’t" : "s haven’t"} been confirmed in the last {staleDays} days. Renters see this. Update {stale === 1 ? "it" : "them"}, or press “Still accurate”.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <ul className="tool-list provider-listings">
        {listings.map((l) => (
          <li key={l.id}>
            <div className="tool-main">
              <strong>{l.name} {l.status !== "published" && <span className={`pill pill-${l.status}`}>{l.status}</span>}</strong>
              <span className="account-muted">{[l.neighborhood, l.summary?.rent ? `${money(l.summary.rent[0])}–${money(l.summary.rent[1])}` : "No rents yet"].filter(Boolean).join(" · ")}</span>
              <Freshness checkedAt={l.availabilityCheckedAt} stale={l.availabilityStale} />
              {l.pendingFields.length > 0 && <span className="tool-badge"><Clock size={12} /> Waiting for review: {fieldList(l.pendingFields)}</span>}
            </div>
            <div className="tool-actions">
              <label className="visually-hidden" htmlFor={`avail-${l.id}`}>Availability for {l.name}</label>
              <select id={`avail-${l.id}`} className="inline-select" value={l.availability} disabled={busy === l.id} onChange={(e) => act(l.id, () => api.provider.update(l.id, { availability: e.target.value }))}>
                {Object.entries(AVAILABILITY).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
              <button className="button button-small" disabled={busy === l.id} onClick={() => act(l.id, () => api.provider.confirm(l.id))}><Check size={14} /> Still accurate</button>
              <button className="button button-small button-dark" onClick={() => onEdit(l.id)}>Edit</button>
              {l.status === "published" && <a className="link-button" href={`/apartments/${encodeURIComponent(l.id)}`} target="_blank" rel="noopener noreferrer">View <ExternalLink size={12} /></a>}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function ListingEditor({ id, trusted, onCancel, onDone }) {
  const [form, setForm] = useState(null);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [confirmAvailability, setConfirmAvailability] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError("");
    // The form starts from the listing with any waiting changes already in it, so they aren't lost.
    api.provider.listing(id).then((r) => { setForm({ ...toForm(r.pending?.proposed || r.property), photoRights: false }); setPending(r.pending); }).catch((e) => setError(e.message));
  }, [id, attempt]);
  if (!form) return <><Loading what="the listing" error={error} onRetry={() => setAttempt((n) => n + 1)} /><button type="button" className="link-button" onClick={onCancel}>← Back to my listings</button></>;
  async function save(e) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await api.provider.update(id, { ...formBody(form), confirmAvailability });
      const parts = [];
      if (r.applied.length) parts.push(`Live now: ${fieldList(r.applied)}.`);
      if (r.pending.length) parts.push(`Sent to FindIt for review: ${fieldList(r.pending)}. We’ll email you when it’s checked.`);
      onDone(parts.join(" ") || "No changes to save.");
    } catch (err) { setError(err.message); setBusy(false); }
  }
  return (
    <form className="staff-form property-form" onSubmit={save}>
      <div className="form-title-row"><h2>Edit {form.name}</h2></div>
      {pending && <p className="plan-status">Some changes are waiting for review (sent {formatDate(pending.submittedAt)}): {fieldList(pending.fields)}. They’re included below; saving again updates them.</p>}
      <ListingFields form={form} setForm={setForm} editing waiting={pending?.fields || []} uploadPhoto={async (file) => (await api.provider.upload(file)).url} onUploading={setUploading}
        confirmAvailability={confirmAvailability} setConfirmAvailability={setConfirmAvailability} />
      <div className="form-save-bar">
        {error && <p className="form-error" role="alert">Not saved. {error}</p>}
        <div className="form-actions">
          <button type="button" className="button" onClick={onCancel}>Cancel</button>
          <button className="button button-dark" disabled={busy || uploading} aria-busy={busy}>{busy ? "Saving…" : trusted ? "Save changes" : "Save"}</button>
        </div>
      </div>
    </form>
  );
}

function NewListing({ trusted, onDone }) {
  const [form, setForm] = useState({ ...EMPTY_PROPERTY, photoRights: false });
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  async function save(e) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await api.provider.create(formBody(form));
      onDone(r.published ? `${form.name} is now on FindIt.` : `${form.name} was sent to FindIt for review. We’ll email you when it’s published.`);
    } catch (err) { setError(err.message); setBusy(false); }
  }
  return (
    <form className="staff-form property-form" onSubmit={save}>
      <div className="form-title-row"><h2>Add a listing</h2></div>
      {!trusted && <p className="account-muted">New listings are checked by the FindIt team before they’re published, usually within two working days.</p>}
      <ListingFields form={form} setForm={setForm} uploadPhoto={async (file) => (await api.provider.upload(file)).url} onUploading={setUploading} />
      <div className="form-save-bar">
        {error && <p className="form-error" role="alert">Not sent. {error}</p>}
        <div className="form-actions">
          <button className="button button-dark" disabled={busy || uploading} aria-busy={busy}>{busy ? "Sending…" : trusted ? "Publish listing" : "Send for review"}</button>
        </div>
      </div>
    </form>
  );
}

function ClaimListing({ onDone }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const search = async (e) => { e.preventDefault(); setError(""); try { setResults((await api.provider.claimable(q)).listings); } catch (err) { setError(err.message); } };
  const claim = async (l) => { setError(""); try { await api.provider.claim({ propertyId: l.id, message }); onDone(); } catch (err) { setError(err.message); } };
  return (
    <section className="account-card">
      <h2><Building2 size={18} /> Manage a listing that’s already on FindIt</h2>
      <p className="account-muted">Find the property, tell us how you’re connected to it, and our team will confirm and hand it over to you.</p>
      <form className="shortlist-new wide" onSubmit={search}>
        <label className="visually-hidden" htmlFor="claim-q">Property name, address or ZIP</label>
        <input id="claim-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Property name, address or ZIP" />
        <button className="button button-dark"><Search size={15} /> Find</button>
      </form>
      <label className="claim-message">Message for our team (optional)<textarea rows={2} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. We took over management in January." /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {results && (results.length === 0 ? <p className="account-muted">No unmanaged listings match. If yours isn’t on FindIt yet, add it instead.</p> : (
        <ul className="tool-list">
          {results.map((l) => (
            <li key={l.id}>
              <div className="tool-main"><strong>{l.name}</strong><span className="account-muted">{[l.address, l.neighborhood, l.zip].filter(Boolean).join(" · ")}</span></div>
              <div className="tool-actions"><button className="button button-small button-dark" onClick={() => claim(l)}>Ask to manage</button></div>
            </li>
          ))}
        </ul>
      ))}
    </section>
  );
}

function Changes({ data, onChanged }) {
  const [error, setError] = useState("");
  const withdraw = async (s) => { if (!window.confirm("Withdraw this change? It won’t be reviewed.")) return; try { await api.provider.withdraw(s.id); onChanged(); } catch (e) { setError(e.message); } };
  const label = { pending: "Waiting for review", approved: "Approved", rejected: "Not approved", withdrawn: "Withdrawn" };
  return (
    <>
      {error && <p className="form-error" role="alert">{error}</p>}
      <h2>Listing changes</h2>
      {data.submissions.length === 0 ? <p className="account-muted">Nothing sent for review yet.</p> : (
        <ul className="tool-list">
          {data.submissions.map((s) => (
            <li key={s.id}>
              <div className="tool-main">
                <strong>{s.kind === "new" ? `New listing: ${s.name}` : `Changes to ${s.name}`}</strong>
                <span className="account-muted">{s.kind === "edit" && `${fieldList(s.fields)} · `}sent {daysAgo(s.updatedAt || s.createdAt)}</span>
                <span className={`status-chip is-${s.status}`}>{label[s.status]}</span>
                {s.reviewNote && <span className="review-note">Note from FindIt: {s.reviewNote}</span>}
              </div>
              {s.status === "pending" && <div className="tool-actions"><button className="link-button danger" onClick={() => withdraw(s)}>Withdraw</button></div>}
            </li>
          ))}
        </ul>
      )}
      <h2 className="account-h2-gap">Requests to manage a listing</h2>
      {data.claims.length === 0 ? <p className="account-muted">None yet.</p> : (
        <ul className="tool-list">
          {data.claims.map((c) => (
            <li key={c.id}><div className="tool-main"><strong>{c.propertyName}</strong><span className={`status-chip is-${c.status}`}>{label[c.status]}</span>{c.reviewNote && <span className="review-note">Note from FindIt: {c.reviewNote}</span>}</div></li>
          ))}
        </ul>
      )}
    </>
  );
}
