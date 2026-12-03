import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ExternalLink, LogOut, Plus } from "lucide-react";
import { AVAILABILITY, isStale, money } from "../shared/catalog.js";
import { EMPTY_PROPERTY, ListingFields, formBody, toForm } from "./listing-form.jsx";
import { ProvidersTab, ReviewTab } from "./staff-review.jsx";
import { BusinessTab, MembersTab, QualityTab, SystemTab } from "./staff-tools.jsx";
const LocationPicker = lazy(() => import("./map.jsx").then((m) => ({ default: m.LocationPicker })));
import { api, formatDate, daysAgo } from "./api.js";
import { Brand } from "./account.jsx";
import { Freshness, Link } from "./ui.jsx";
import "./workspace.css";
import "./account.css";

const TABS = ["Listings", "Review", "Providers", "Members", "Quality", "Locators", "Reports", "Messages", "Activity", "Business", "System"];
const ACTION_LABEL = { "granted plan": "Gave a plan", "ended plan": "Ended a plan", reactivated: "Reactivated", "signed out": "Signed out everywhere", "changed role": "Changed role", "not a duplicate": "Not a duplicate", noted: "Added a note", subscription: "Subscription", "deleted account": "Deleted account", "started checkout": "Started checkout", approved: "Approved", rejected: "Rejected", submitted: "Submitted", applied: "Applied", claimed: "Asked to manage", suspended: "Suspended", trusted: "Trusted", untrusted: "No longer trusted", created: "Created", edited: "Edited", published: "Published", hid: "Hid", removed: "Removed", availability: "Updated availability", uploaded: "Uploaded", resolved: "Resolved", dismissed: "Dismissed", reopened: "Reopened", admin: "Became admin" };

export function StaffConsole({ user, onHome, onSignOut }) {
  const [tab, setTab] = useState("Listings");
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [reportCount, setReportCount] = useState(0);
  const [messageCount, setMessageCount] = useState(0);
  const [reviewCount, setReviewCount] = useState(0);
  const [providerCount, setProviderCount] = useState(0);
  const toastTimer = useRef();
  useEffect(() => { document.title = "Staff console · FindIt HTX"; }, []);
  const refreshSummary = () => api.admin.summary().then((s) => { setSummary(s); setReportCount(s.openReports); setMessageCount(s.openMessages || 0); setReviewCount(s.pendingReviews || 0); setProviderCount(s.pendingProviders || 0); }).catch((e) => setError(e.message));
  useEffect(() => { refreshSummary(); }, []);
  const flash = (m) => { setToast(m); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(""), 3500); };
  // Runs a staff action, then refreshes the counts and shows a confirmation or the error.
  const run = async (fn, message) => {
    setError("");
    try { const r = await fn(); refreshSummary(); if (message) flash(message); return r ?? true; }
    catch (e) { setError(e.message); return null; }
  };
  const ctx = { run, flash, setError, user };
  // Business totals are for admins only.
  const tabs = TABS.filter((t) => t !== "Business" || user.role === "admin");

  return (
    <main className="staff-page">
      <header className="workspace-header">
        <Brand onHome={onHome} />
        <div className="staff-head-right"><span>{user.email}</span><Link className="workspace-back" href="/account">My account</Link><button className="workspace-back" onClick={onSignOut}><LogOut size={15} /> Sign out</button></div>
      </header>
      <section className="staff-main">
        <h1>Staff console</h1>
        {summary && (
          <div className="staff-metrics">
            <button onClick={() => setTab("Listings")}><strong>{summary.listingsPublished}</strong><span>Published listings</span></button>
            <button onClick={() => setTab("Listings")} className={summary.staleListings ? "metric-warn" : ""}><strong>{summary.staleListings}</strong><span>Need availability check</span></button>
            <button onClick={() => setTab("Listings")}><strong>{summary.listingsHidden}</strong><span>Hidden listings</span></button>
            <button onClick={() => setTab("Locators")}><strong>{summary.published}</strong><span>Published locators</span></button>
            <button onClick={() => setTab("Reports")} className={summary.openReports ? "metric-warn" : ""}><strong>{summary.openReports}</strong><span>Open reports</span></button>
            <button onClick={() => setTab("Messages")} className={summary.openMessages ? "metric-warn" : ""}><strong>{summary.openMessages}</strong><span>New messages</span></button>
            <div><strong>{summary.members}</strong><span>Members</span></div>
          </div>
        )}
        {summary && summary.emailOn === false && (
          <p className="staff-notice" role="note"><AlertTriangle size={15} /> <span><strong>Email is switched off.</strong> New accounts aren’t asked to confirm their address, password reset emails can’t be sent, and contact-form messages only appear in the Messages tab. Add an email provider (RESEND_API_KEY) to turn email on.</span></p>
        )}
        <div className="staff-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => { setTab(t); setError(""); }}>
              {t}
              {t === "Reports" && reportCount > 0 && <span className="tab-count">{reportCount}<span className="visually-hidden"> open</span></span>}
              {t === "Messages" && messageCount > 0 && <span className="tab-count">{messageCount}<span className="visually-hidden"> new</span></span>}
              {t === "Review" && reviewCount > 0 && <span className="tab-count">{reviewCount}<span className="visually-hidden"> waiting</span></span>}
              {t === "Providers" && providerCount > 0 && <span className="tab-count">{providerCount}<span className="visually-hidden"> to review</span></span>}
            </button>
          ))}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        {toast && <p className="form-ok staff-toast" role="status">{toast}</p>}
        {tab === "Listings" && <ListingsTab {...ctx} />}
        {tab === "Review" && <ReviewTab {...ctx} />}
        {tab === "Providers" && <ProvidersTab {...ctx} />}
        {tab === "Members" && <MembersTab {...ctx} />}
        {tab === "Quality" && <QualityTab {...ctx} />}
        {tab === "Business" && <BusinessTab {...ctx} />}
        {tab === "System" && <SystemTab {...ctx} />}
        {tab === "Locators" && <LocatorsTab {...ctx} />}
        {tab === "Reports" && <ReportsTab {...ctx} />}
        {tab === "Messages" && <MessagesTab {...ctx} />}
        {tab === "Activity" && <ActivityTab setError={setError} />}
      </section>
    </main>
  );
}

// Shown when a list can't be loaded, instead of leaving "Loading…" on screen forever.
function LoadFailed({ what, onRetry }) {
  return <p className="account-empty" role="alert">We couldn’t load {what}. <button type="button" className="link-button" onClick={onRetry}>Try again</button></p>;
}

/* ------------------------------------------------------------ Listings */
const needsAttention = (p) => isStale(p.availabilityCheckedAt) || !p.photos.length || !p.summary.rent || !p.floorPlans.length;

function ListingsTab({ run, setError }) {
  const [rows, setRows] = useState(null);
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState(null); // null | "new" | id
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const load = () => { setFailed(false); return api.admin.properties().then((r) => setRows(r.properties)).catch((e) => { setFailed(true); setError(e.message); }); };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (editing) return <PropertyEditor id={editing === "new" ? null : editing} run={run} onDone={() => { setEditing(null); load(); }} />;
  if (!rows) return failed ? <LoadFailed what="the listings" onRetry={() => { setError(""); load(); }} /> : <p role="status">Loading listings…</p>;
  const needle = q.trim().toLowerCase();
  const shown = rows.filter((r) => (filter === "all" || (filter === "attention" ? r.status === "published" && needsAttention(r) : r.status === filter))
    && (!needle || `${r.name} ${r.neighborhood} ${r.zip} ${r.address}`.toLowerCase().includes(needle)));
  const act = async (fn, msg) => { if (await run(fn, msg)) load(); };
  const pick = (id, on) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const bulk = async (action) => { if (await run(() => api.admin.bulk([...picked], action), action === "hide" ? "Listings hidden." : "Availability confirmed for the selected listings.")) { setPicked(new Set()); load(); } };

  return (
    <>
      {picked.size > 0 && (
        <div className="bulk-bar" role="region" aria-label="Selected listings">
          <strong>{picked.size} selected</strong>
          <button className="button button-small" onClick={() => bulk("checked")}>Mark checked today</button>
          <button className="button button-small danger-button" onClick={() => window.confirm(`Hide ${picked.size} listing${picked.size === 1 ? "" : "s"}?`) && bulk("hide")}>Hide</button>
          <button className="link-button" onClick={() => setPicked(new Set())}>Clear</button>
        </div>
      )}
      <div className="staff-toolbar">
        <div className="staff-toolbar-left">
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter listings">
            <option value="all">All listings ({rows.length})</option>
            <option value="published">Published</option>
            <option value="hidden">Hidden</option>
            <option value="attention">Needs attention</option>
          </select>
          <input type="search" placeholder="Search name, area or ZIP" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search listings" />
        </div>
        <button className="button button-dark" onClick={() => setEditing("new")}><Plus size={15} /> Add listing</button>
      </div>
      {shown.length === 0 ? <p className="account-empty">No listings match.</p> : (
        <div className="table-wrap">
          <table className="staff-table">
            <thead><tr><th><input type="checkbox" aria-label="Select all shown" checked={shown.length > 0 && shown.every((r) => picked.has(r.id))} onChange={(e) => setPicked(e.target.checked ? new Set(shown.map((r) => r.id)) : new Set())} /></th><th>Listing</th><th>Availability</th><th>Status</th><th>Source</th><th>Last updated</th><th>Actions</th></tr></thead>
            <tbody>
              {shown.map((r) => {
                const stale = isStale(r.availabilityCheckedAt);
                return (
                  <tr key={r.id}>
                    <td><input type="checkbox" aria-label={`Select ${r.name}`} checked={picked.has(r.id)} onChange={(e) => pick(r.id, e.target.checked)} /></td>
                    <td>
                      <strong>{r.name}</strong><br /><small>{[r.neighborhood, r.zip].filter(Boolean).join(" · ") || "No location"}</small>
                      <div className="row-flags">
                        {!r.photos.length && <span className="flag">No photos</span>}
                        {!r.floorPlans.length ? <span className="flag">No floor plans</span> : !r.summary.rent && <span className="flag">No prices</span>}
                        {r.summary.rent && <small>{money(r.summary.rent[0])}–{money(r.summary.rent[1])}</small>}
                      </div>
                    </td>
                    <td>
                      <select className="inline-select" value={r.availability} aria-label={`Availability for ${r.name}`}
                        onChange={(e) => act(() => api.admin.setAvailability(r.id, e.target.value), `${r.name}: availability updated.`)}>
                        {Object.entries(AVAILABILITY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                      <Freshness className="checked" checkedAt={r.availabilityCheckedAt} stale={stale} lead="Checked" none="Never checked" />
                    </td>
                    <td><span className={`pill pill-${r.status}`}>{r.status}</span></td>
                    <td>{r.source}</td>
                    <td>{formatDate(r.lastUpdated)}{r.updatedBy && <><br /><small>by {r.updatedBy}</small></>}</td>
                    <td className="row-actions">
                      <button className="row-primary" onClick={() => setEditing(r.id)}>Edit</button>
                      <button onClick={() => act(() => api.admin.setAvailability(r.id, r.availability), `${r.name}: availability confirmed.`)} title="Record that you've checked availability today">Mark checked</button>
                      {r.status === "published"
                        ? <><a className="row-link" href={`/apartments/${encodeURIComponent(r.id)}`} target="_blank" rel="noopener noreferrer">View <ExternalLink size={11} /></a><button onClick={() => act(() => api.admin.setPropertyStatus(r.id, "hidden"), "Listing hidden.")}>Hide</button></>
                        : <><a className="row-link" href={`/apartments/${encodeURIComponent(r.id)}`} target="_blank" rel="noopener noreferrer">Preview <ExternalLink size={11} /></a><button onClick={() => act(() => api.admin.setPropertyStatus(r.id, "published"), "Listing published.")}>Publish</button></>}
                      <button className="danger" onClick={() => window.confirm(`Remove ${r.name}? It will disappear from search and this list.`) && act(() => api.admin.setPropertyStatus(r.id, "removed"), "Listing removed.")}>Remove</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function PropertyEditor({ id, run, onDone }) {
  const [form, setForm] = useState(id ? null : EMPTY_PROPERTY);
  const [history, setHistory] = useState([]);
  const [locators, setLocators] = useState([]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [localError, setLocalError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [confirmAvailability, setConfirmAvailability] = useState(false);
  const publishRef = useRef(false);
  useEffect(() => {
    api.admin.locators().then((r) => setLocators(r.locators)).catch(() => {});
    if (id) api.admin.property(id).then((r) => { setForm(toForm(r.property)); setHistory(r.history); }).catch((e) => setLocalError(e.message));
  }, [id]);
  if (!form) return localError ? <p className="form-error" role="alert">{localError}</p> : <p role="status">Loading listing…</p>;

  async function save(e) {
    e.preventDefault();
    setLocalError(""); setSaveError(""); setBusy(true);
    const body = { ...formBody(form), confirmAvailability };
    try {
      await (id ? api.admin.updateProperty(id, body) : api.admin.createProperty({ ...body, publish: publishRef.current }));
    } catch (err) {
      // Shown beside the Save buttons: the form is long, and an error at the top of the page would be off screen.
      setSaveError(err.message); setBusy(false);
      return;
    }
    await run(async () => true, id ? "Listing saved." : publishRef.current ? "Listing published." : "Listing saved as hidden.");
    setBusy(false);
    onDone();
  }

  return (
    <form className="staff-form property-form" onSubmit={save}>
      <div className="form-title-row"><h2>{id ? `Edit ${form.name || "listing"}` : "Add an apartment listing"}</h2>{id && form.status && <span className={`pill pill-${form.status}`}>{form.status}</span>}</div>
      {localError && <p className="form-error" role="alert">{localError}</p>}
      <ListingFields form={form} setForm={setForm} staff editing={!!id} locators={locators}
        uploadPhoto={async (file) => (await api.admin.upload(file)).url} onUploading={setUploading}
        confirmAvailability={confirmAvailability} setConfirmAvailability={setConfirmAvailability} />
      {id && (
        <fieldset><legend>Map position</legend>
          <Suspense fallback={<p role="status">Loading the map…</p>}>
            <LocationPicker propertyId={id} location={form.location} onChange={(location) => setForm((f) => ({ ...f, location }))} />
          </Suspense>
        </fieldset>
      )}

      {/* Stays at the bottom of the window while the form is on screen, so staff can save from anywhere in it. */}
      <div className="form-save-bar">
        {saveError && <p className="form-error" role="alert">This listing wasn’t saved. {saveError}</p>}
        <div className="form-actions">
          <button type="button" className="button" onClick={onDone}>Cancel</button>
          {id ? <button className="button button-dark" type="submit" disabled={busy || uploading} aria-busy={busy}>{busy ? "Saving…" : "Save changes"}</button> : (
            <>
              <button className="button" type="submit" disabled={busy || uploading} onClick={() => { publishRef.current = false; }}>Save as hidden</button>
              <button className="button button-dark" type="submit" disabled={busy || uploading} aria-busy={busy} onClick={() => { publishRef.current = true; }}>Save and publish</button>
            </>
          )}
        </div>
      </div>

      {history.length > 0 && (
        <section className="history"><h3>Change history</h3>
          <ul>{history.map((h, i) => <li key={i}><strong>{ACTION_LABEL[h.action] || h.action}</strong>{h.detail ? ` — ${h.detail}` : ""}<small>{formatDate(h.at)} · {h.by || "Unknown"}</small></li>)}</ul>
        </section>
      )}
    </form>
  );
}

/* ------------------------------------------------------------ Locators */
const EMPTY_LOCATOR = { name: "", company: "", area: "", radius: "", years: "", response: "", tags: "", serviceAreas: "", zipCodes: "", languages: "", contactEmail: "", contactPhone: "", about: "", image: "", listingsUrl: "", source: "", featured: false };
const toLocatorForm = (l) => ({ ...EMPTY_LOCATOR, ...l, years: l.years ?? "", tags: l.tags.join(", "), serviceAreas: l.serviceAreas.join(", "), zipCodes: l.zipCodes.join(", "), languages: l.languages.join(", ") });

function LocatorsTab({ run, setError }) {
  const [rows, setRows] = useState(null);
  const [filter, setFilter] = useState("all");
  const [editing, setEditing] = useState(null); // null | {id?, form}
  const publishRef = useRef(false);
  const [failed, setFailed] = useState(false);
  const load = () => { setFailed(false); return api.admin.locators().then((r) => setRows(r.locators)).catch((e) => { setFailed(true); setError(e.message); }); };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn, msg) => { if (await run(fn, msg)) load(); };

  async function save(event) {
    event.preventDefault();
    const { id, form } = editing;
    const ok = await run(() => (id ? api.admin.update(id, form) : api.admin.create({ ...form, publish: publishRef.current })),
      id ? "Profile saved." : publishRef.current ? "Profile published." : "Profile saved as hidden.");
    if (ok) { setEditing(null); load(); }
  }
  const field = (name, label, props = {}) => (
    <label key={name}>{label}
      {props.area ? <textarea rows={3} value={editing.form[name]} onChange={(e) => setEditing({ ...editing, form: { ...editing.form, [name]: e.target.value } })} />
        : <input value={editing.form[name]} onChange={(e) => setEditing({ ...editing, form: { ...editing.form, [name]: e.target.value } })} {...props} />}
    </label>
  );

  if (editing) return (
    <form className="staff-form" onSubmit={save}>
      <h2>{editing.id ? "Edit locator profile" : "Add a locator profile"}</h2>
      <div className="form-grid">
        {field("name", "Name *", { required: true, maxLength: 120 })}
        {field("company", "Company or brokerage", { maxLength: 120 })}
        {field("area", "Main area (e.g. Houston, TX)", { maxLength: 120 })}
        {field("radius", "Travel radius (e.g. 20 mi)", { maxLength: 30 })}
        {field("years", "Years of experience", { type: "number", min: 0, max: 80 })}
        {field("response", "Typical response time", { maxLength: 80 })}
        {field("serviceAreas", "Service areas (comma separated)")}
        {field("zipCodes", "ZIP codes (comma separated)")}
        {field("tags", "Specialties (comma separated)")}
        {field("languages", "Languages (comma separated)")}
        {field("contactEmail", "Contact email", { type: "email", maxLength: 320 })}
        {field("contactPhone", "Contact phone", { type: "tel", maxLength: 40 })}
        {field("image", "Photo link (https, /assets or /uploads path)")}
        {field("listingsUrl", "Link to their listings (https)")}
        {field("source", "Where this information came from", { maxLength: 120 })}
      </div>
      {field("about", "About", { area: true })}
      <label className="check"><input type="checkbox" checked={!!editing.form.featured} onChange={(e) => setEditing({ ...editing, form: { ...editing.form, featured: e.target.checked } })} /> Featured</label>
      <div className="form-actions">
        <button type="button" className="button" onClick={() => { setEditing(null); setError(""); }}>Cancel</button>
        {editing.id ? <button className="button button-dark" type="submit">Save changes</button> : (
          <>
            <button className="button" type="submit" onClick={() => { publishRef.current = false; }}>Save as hidden</button>
            <button className="button button-dark" type="submit" onClick={() => { publishRef.current = true; }}>Save and publish</button>
          </>
        )}
      </div>
    </form>
  );
  if (!rows) return failed ? <LoadFailed what="the locator profiles" onRetry={() => { setError(""); load(); }} /> : <p role="status">Loading profiles…</p>;
  const shown = rows.filter((r) => filter === "all" || r.status === filter);
  return (
    <>
      <div className="staff-toolbar">
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter by status">
          <option value="all">All profiles ({rows.length})</option><option value="published">Published</option><option value="hidden">Hidden</option>
        </select>
        <button className="button button-dark" onClick={() => setEditing({ form: EMPTY_LOCATOR })}><Plus size={15} /> Add profile</button>
      </div>
      {shown.length === 0 ? <p className="account-empty">No profiles match this filter.</p> : (
        <div className="table-wrap">
          <table className="staff-table">
            <thead><tr><th>Locator</th><th>Status</th><th>Source</th><th>Last updated</th><th>Actions</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td><strong>{r.name}</strong><br /><small>{r.company}</small></td>
                  <td><span className={`pill pill-${r.status}`}>{r.status}</span></td>
                  <td>{r.source}</td>
                  <td>{formatDate(r.lastUpdated)}{r.updatedBy && <><br /><small>by {r.updatedBy}</small></>}</td>
                  <td className="row-actions">
                    <button className="row-primary" onClick={() => setEditing({ id: r.id, form: toLocatorForm(r) })}>Edit</button>
                    {r.status === "published"
                      ? <button onClick={() => act(() => api.admin.setStatus(r.id, "hidden"), "Profile hidden.")}>Hide</button>
                      : <button onClick={() => act(() => api.admin.setStatus(r.id, "published"), "Profile published.")}>Publish</button>}
                    <button className="danger" onClick={() => window.confirm(`Remove ${r.name}? They will disappear from the directory and this list.`) && act(() => api.admin.setStatus(r.id, "removed"), "Profile removed.")}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------------- Reports */
function ReportsTab({ run, setError }) {
  const [status, setStatus] = useState("open");
  const [reports, setReports] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = () => { setFailed(false); return api.admin.reports(status).then((r) => setReports(r.reports)).catch((e) => { setFailed(true); setError(e.message); }); };
  useEffect(() => { setReports(null); load(); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn, msg) => { if (await run(fn, msg)) load(); };
  return (
    <>
      <div className="staff-toolbar">
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Report status"><option value="open">Open</option><option value="resolved">Resolved</option><option value="dismissed">Dismissed</option></select>
      </div>
      {!reports ? (failed ? <LoadFailed what="the reports" onRetry={() => { setError(""); load(); }} /> : <p role="status">Loading reports…</p>) : reports.length === 0 ? <p className="account-empty">{status === "open" ? "No open reports. Nice work." : `No ${status} reports.`}</p> : (
        <ul className="report-list">
          {reports.map((r) => {
            const isProperty = r.targetType === "property";
            const hide = () => (isProperty ? api.admin.setPropertyStatus(r.targetId, "hidden") : api.admin.setStatus(r.targetId, "hidden"));
            return (
              <li key={r.id}>
                <div>
                  <span className="report-kind">{isProperty ? "Listing" : "Locator"}</span>{" "}
                  <strong>{r.targetName}</strong> <span className={`pill pill-${r.targetStatus}`}>{r.targetStatus}</span>
                  <p>{r.reason}{r.details ? ` — ${r.details}` : ""}</p>
                  <small>{formatDate(r.createdAt)} · {r.reporter || "Visitor"}{r.resolvedAt ? ` · closed ${formatDate(r.resolvedAt)}` : ""}</small>
                  <ReportNote report={r} run={run} />
                </div>
                <div className="row-actions">
                  {r.targetStatus === "published" && <a className="row-link" href={`/${isProperty ? "apartments" : "locators"}/${encodeURIComponent(r.targetId)}`} target="_blank" rel="noopener noreferrer">View <ExternalLink size={11} /></a>}
                  {r.targetStatus === "published" && <button onClick={() => act(hide, `${isProperty ? "Listing" : "Profile"} hidden.`)}>Hide {isProperty ? "listing" : "profile"}</button>}
                  {status === "open" ? <>
                    <button onClick={() => act(() => api.admin.setReport(r.id, "resolved"), "Report resolved.")}><Check size={12} /> Resolve</button>
                    <button onClick={() => act(() => api.admin.setReport(r.id, "dismissed"), "Report dismissed.")}>Dismiss</button>
                  </> : <button onClick={() => act(() => api.admin.setReport(r.id, "open"), "Report reopened.")}>Reopen</button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

// Staff's own follow-up note on a report.
function ReportNote({ report, run }) {
  const [note, setNote] = useState(report.staffNote || "");
  const [saved, setSaved] = useState(report.staffNote || "");
  const save = async () => { if (await run(() => api.admin.reportNote(report.id, note), "Note saved.")) setSaved(note); };
  return (
    <div className="report-note">
      <label className="visually-hidden" htmlFor={`note-${report.id}`}>Staff note</label>
      <input id={`note-${report.id}`} value={note} maxLength={1000} placeholder="Staff note (only staff see this)" onChange={(e) => setNote(e.target.value)} />
      {note !== saved && <button className="button button-small" onClick={save}>Save note</button>}
    </div>
  );
}

/* ------------------------------------------------------------ Messages */
// Everything sent through the contact form. Replying happens in the staff member's own email.
function MessagesTab({ run, setError }) {
  const [status, setStatus] = useState("open");
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = () => { setFailed(false); return api.admin.messages(status).then((r) => setRows(r.messages)).catch((e) => { setFailed(true); setError(e.message); }); };
  useEffect(() => { setRows(null); load(); }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn, msg) => { if (await run(fn, msg)) load(); };
  return (
    <>
      <div className="staff-toolbar">
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Message status"><option value="open">New</option><option value="done">Dealt with</option></select>
      </div>
      {!rows ? (failed ? <LoadFailed what="the messages" onRetry={() => { setError(""); load(); }} /> : <p role="status">Loading messages…</p>)
        : rows.length === 0 ? <p className="account-empty">{status === "open" ? "No new messages." : "No messages have been dealt with yet."}</p> : (
          <ul className="report-list">
            {rows.map((m) => (
              <li key={m.id}>
                <div>
                  <span className="report-kind">{m.topic}</span>{" "}<strong>{m.name}</strong>
                  <p className="message-body">{m.message}</p>
                  <small>{formatDate(m.createdAt)} · {m.email}{m.handledAt ? ` · dealt with ${formatDate(m.handledAt)}${m.handledBy ? ` by ${m.handledBy}` : ""}` : ""}</small>
                </div>
                <div className="row-actions">
                  <a className="row-link" href={`mailto:${m.email}?subject=${encodeURIComponent(`Re: your message to FindIt (${m.topic})`)}`}>Reply by email</a>
                  {m.handled
                    ? <button onClick={() => act(() => api.admin.setMessage(m.id, false), "Message moved back to new.")}>Move back to new</button>
                    : <button onClick={() => act(() => api.admin.setMessage(m.id, true), "Message marked as dealt with.")}><Check size={12} /> Mark dealt with</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
    </>
  );
}

/* ------------------------------------------------------------ Activity */
function ActivityTab({ setError }) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = () => { setFailed(false); return api.admin.activity().then((r) => setRows(r.activity)).catch((e) => { setFailed(true); setError(e.message); }); };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows) return failed ? <LoadFailed what="the activity log" onRetry={() => { setError(""); load(); }} /> : <p role="status">Loading activity…</p>;
  if (!rows.length) return <p className="account-empty">No staff activity yet.</p>;
  return (
    <div className="table-wrap">
      <table className="staff-table">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Record</th><th>Details</th></tr></thead>
        <tbody>{rows.map((a) => (
          <tr key={a.id}>
            <td>{formatDate(a.at)}<br /><small>{new Date(a.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</small></td>
            <td>{a.by || "Unknown"}</td>
            <td>{ACTION_LABEL[a.action] || a.action}</td>
            <td><small>{{ property: "Listing", locator: "Locator", report: "Report", photo: "Photo", account: "Account", message: "Message", provider: "Provider", submission: "Provider change", claim: "Listing request" }[a.targetType] || a.targetType}</small><br />{a.targetName}</td>
            <td><small>{a.detail}</small></td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
