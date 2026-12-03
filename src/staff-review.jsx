// Staff console tabs for providers: applications and provider accounts, and the review queue for
// provider changes and requests to manage existing listings.
import React, { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { AVAILABILITY, PETS, money } from "../shared/catalog.js";
import { api, formatDate } from "./api.js";

const FIELD_LABELS = {
  name: "Name", address: "Address", neighborhood: "Neighborhood", city: "City", zip: "ZIP", description: "Description",
  floorPlans: "Floor plans", amenities: "Amenities", photos: "Photos", parking: "Parking", pets: "Pet policy", petDetails: "Pet details",
  incentives: "Incentive", leaseTerms: "Lease terms", contactName: "Contact name", contactPhone: "Phone", contactEmail: "Email",
  websiteUrl: "Website", tourUrl: "Tour link", availability: "Availability", availabilityNote: "Availability note",
};
const planLine = (p) => [p.name || "Plan", p.beds === 0 ? "Studio" : `${p.beds} bd`, `${p.baths} ba`, p.sqft ? `${p.sqft} sq ft` : "",
  p.rentMin != null ? `${money(p.rentMin)}${p.rentMax != null && p.rentMax !== p.rentMin ? `–${money(p.rentMax)}` : ""}` : "rent not provided",
  p.availableFrom ? `from ${p.availableFrom}` : "", p.units != null ? `${p.units} units` : ""].filter(Boolean).join(" · ");

// One field's value, readable.
function Value({ field, value }) {
  if (value == null || value === "" || (Array.isArray(value) && !value.length)) return <span className="muted">Not provided</span>;
  if (field === "floorPlans") return <ul className="diff-list">{value.map((p, i) => <li key={i}>{planLine(p)}</li>)}</ul>;
  if (field === "photos") return <span className="diff-photos">{value.map((src, i) => <img key={src + i} src={src} alt={`Photo ${i + 1}`} />)}</span>;
  if (field === "amenities") return value.join(", ");
  if (field === "pets") return PETS[value] || value;
  if (field === "availability") return AVAILABILITY[value] || value;
  if (/url$/i.test(field)) return <a href={value} target="_blank" rel="noopener noreferrer">{value} <ExternalLink size={11} /></a>;
  return String(value);
}

function SubmissionCard({ s, run, onDone }) {
  const [note, setNote] = useState("");
  const [publish, setPublish] = useState(true);
  const decide = (decision) => run(() => api.admin.reviewSubmission(s.id, { decision, note, publish }), decision === "approved" ? "Change approved and applied." : "Change rejected; the provider has been told.").then((ok) => ok && onDone());
  const pending = s.status === "pending";
  return (
    <article className="review-card">
      <header>
        <div>
          <span className="review-kind">{s.kind === "new" ? "New listing" : "Changes"}</span>
          <h3>{s.kind === "new" ? s.name : <>{s.current?.name || s.name}{s.propertyId && <a className="row-link" href={`/apartments/${encodeURIComponent(s.propertyId)}`} target="_blank" rel="noopener noreferrer"> View <ExternalLink size={11} /></a>}</>}</h3>
          <p className="muted small">From {s.providerName} · sent {formatDate(s.updatedAt || s.createdAt)}{!pending && ` · ${s.status}${s.reviewNote ? `: ${s.reviewNote}` : ""}`}</p>
        </div>
      </header>
      {pending && s.changedSince && <p className="staff-notice"><AlertTriangle size={15} /> <span>The listing has changed since this was sent. Check the “Now” column is still what you expect before approving.</span></p>}
      {s.kind === "new" && s.proposed && (
        <table className="staff-table diff-table">
          <tbody>
            {Object.keys(FIELD_LABELS).filter((k) => s.fields.includes(k) || k === "name").map((k) => (
              <tr key={k}><th scope="row">{FIELD_LABELS[k]}</th><td><Value field={k} value={s.proposed[k]} /></td></tr>
            ))}
          </tbody>
        </table>
      )}
      {s.kind === "edit" && s.changes && (
        <table className="staff-table diff-table">
          <thead><tr><th>Field</th><th>Now</th><th>Proposed</th></tr></thead>
          <tbody>
            {s.changes.map((c) => <tr key={c.field}><th scope="row">{FIELD_LABELS[c.field] || c.field}</th><td><Value field={c.field} value={c.before} /></td><td className="diff-new"><Value field={c.field} value={c.after} /></td></tr>)}
          </tbody>
        </table>
      )}
      {pending && (
        <div className="review-actions">
          <label>Note to the provider <small>(needed to reject)</small><textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          {s.kind === "new" && <label className="check"><input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} /> Publish straight away</label>}
          <div className="form-actions">
            <button className="button" onClick={() => decide("rejected")} disabled={!note.trim()}>Reject</button>
            <button className="button button-dark" onClick={() => decide("approved")}>Approve</button>
          </div>
        </div>
      )}
    </article>
  );
}

export function ReviewTab({ run, setError }) {
  const [status, setStatus] = useState("pending");
  const [subs, setSubs] = useState(null);
  const [claims, setClaims] = useState(null);
  const [notes, setNotes] = useState({});
  const load = () => {
    api.admin.submissions(status).then((r) => setSubs(r.submissions)).catch((e) => setError(e.message));
    api.admin.claims(status).then((r) => setClaims(r.claims)).catch((e) => setError(e.message));
  };
  useEffect(() => { load(); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  const decideClaim = (c, decision) => run(() => api.admin.reviewClaim(c.id, { decision, note: notes[c.id] || "" }), decision === "approved" ? "The provider now manages that listing." : "Request turned down.").then((ok) => ok && load());
  return (
    <>
      <div className="staff-toolbar">
        <div className="staff-toolbar-left">
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Show">
            <option value="pending">Waiting for review</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="withdrawn">Withdrawn</option>
          </select>
        </div>
      </div>
      <h2 className="staff-h2">Listing changes from providers</h2>
      {!subs ? <p role="status">Loading…</p> : subs.length === 0 ? <p className="account-empty">Nothing {status === "pending" ? "waiting" : "here"}.</p>
        : <div className="review-list">{subs.map((s) => <SubmissionCard key={s.id} s={s} run={run} onDone={load} />)}</div>}
      <h2 className="staff-h2">Requests to manage a listing</h2>
      {!claims ? <p role="status">Loading…</p> : claims.length === 0 ? <p className="account-empty">Nothing {status === "pending" ? "waiting" : "here"}.</p> : (
        <div className="review-list">
          {claims.map((c) => (
            <article key={c.id} className="review-card">
              <header><div>
                <span className="review-kind">Manage listing</span>
                <h3>{c.propertyName} <a className="row-link" href={`/apartments/${encodeURIComponent(c.propertyId)}`} target="_blank" rel="noopener noreferrer">View <ExternalLink size={11} /></a></h3>
                <p className="muted small">{c.providerName} asked on {formatDate(c.createdAt)}{c.status !== "pending" && ` · ${c.status}${c.reviewNote ? `: ${c.reviewNote}` : ""}`}</p>
              </div></header>
              {c.message && <p className="review-message">“{c.message}”</p>}
              {c.alreadyManaged && c.status === "pending" && <p className="staff-notice"><AlertTriangle size={15} /> <span>Another provider already manages this listing.</span></p>}
              {c.status === "pending" && (
                <div className="review-actions">
                  <label>Note to the provider<textarea rows={2} maxLength={1000} value={notes[c.id] || ""} onChange={(e) => setNotes((n) => ({ ...n, [c.id]: e.target.value }))} /></label>
                  <div className="form-actions">
                    <button className="button" onClick={() => decideClaim(c, "rejected")}>Turn down</button>
                    <button className="button button-dark" onClick={() => decideClaim(c, "approved")} disabled={c.alreadyManaged}>Approve</button>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </>
  );
}

export function ProvidersTab({ run, setError }) {
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState(null);
  const [notes, setNotes] = useState({});
  const load = () => api.admin.providers(status).then((r) => setRows(r.providers)).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (p, body, message) => run(() => api.admin.updateProvider(p.id, { note: notes[p.id] ?? p.reviewNote, ...body }), message).then((ok) => ok && load());
  return (
    <>
      <div className="staff-toolbar">
        <div className="staff-toolbar-left">
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Show providers">
            <option value="">All providers</option><option value="pending">Applications</option><option value="approved">Approved</option><option value="suspended">Suspended</option><option value="rejected">Rejected</option>
          </select>
        </div>
      </div>
      {!rows ? <p role="status">Loading providers…</p> : rows.length === 0 ? <p className="account-empty">No providers yet. Owners and managers apply from the “For owners &amp; managers” page.</p> : (
        <div className="review-list">
          {rows.map((p) => (
            <article key={p.id} className="review-card">
              <header>
                <div>
                  <span className={`pill pill-${p.status === "approved" ? "published" : p.status === "pending" ? "hidden" : "removed"}`}>{p.status}</span>{p.trusted && <span className="pill pill-published">trusted</span>}
                  <h3>{p.name}</h3>
                  <p className="muted small">{p.kindLabel} · applied {formatDate(p.createdAt)} · {p.listings} listing{p.listings === 1 ? "" : "s"}{p.waiting ? ` · ${p.waiting} waiting for review` : ""}</p>
                </div>
              </header>
              <dl className="provider-facts">
                <dt>People</dt><dd>{p.members.map((m) => <span key={m.email}>{m.name} <a href={`mailto:${m.email}`}>{m.email}</a></span>)}</dd>
                <dt>Their role</dt><dd>{p.applicantRole || "Not given"}</dd>
                <dt>Properties they manage</dt><dd className="pre">{p.propertiesManaged || "Not given"}</dd>
                <dt>Website</dt><dd>{p.website ? <a href={p.website} target="_blank" rel="noopener noreferrer">{p.website} <ExternalLink size={11} /></a> : "Not given"}</dd>
                <dt>Phone</dt><dd>{p.phone || "Not given"}</dd>
              </dl>
              <div className="review-actions">
                <label>Note to the provider<textarea rows={2} maxLength={1000} value={notes[p.id] ?? p.reviewNote} onChange={(e) => setNotes((n) => ({ ...n, [p.id]: e.target.value }))} /></label>
                <div className="form-actions">
                  {p.status === "pending" && <>
                    <button className="button" onClick={() => update(p, { status: "rejected" }, "Application turned down; they've been told.")}>Turn down</button>
                    <button className="button button-dark" onClick={() => update(p, { status: "approved" }, "Provider approved; they've been told.")}>Approve</button>
                  </>}
                  {p.status === "approved" && <>
                    <button className="button" onClick={() => update(p, { trusted: !p.trusted }, p.trusted ? "Their changes will be reviewed again." : "Their changes now go live without review.")}>{p.trusted ? "Stop trusting" : "Trust (skip review)"}</button>
                    <button className="button danger-button" onClick={() => window.confirm(`Suspend ${p.name}? They won't be able to change their listings; the listings stay up.`) && update(p, { status: "suspended" }, "Provider suspended.")}>Suspend</button>
                  </>}
                  {["suspended", "rejected"].includes(p.status) && <button className="button" onClick={() => update(p, { status: "approved" }, "Provider approved.")}>Approve</button>}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
