// Staff console tabs added in Milestone 2: Members, Quality, Business (admins) and System health.
import React, { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Search, XCircle } from "lucide-react";
import { PLANS, PLAN_CODES, planName } from "../shared/plans.js";
import { api, daysAgo, formatDate } from "./api.js";
import { Loading } from "./ui.jsx";

const usd = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const SUB_STATUS = { active: "Active", trialing: "Trial", past_due: "Payment failing", canceled: "Cancelled", unpaid: "Unpaid", incomplete: "Incomplete", incomplete_expired: "Expired", paused: "Paused" };

/* ------------------------------------------------------------- Members */
export function MembersTab({ user, run, setError }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState("");
  const [open, setOpen] = useState(null);
  const load = () => { setFailed(""); return api.admin.members(query).then((r) => setRows(r.members)).catch((e) => setFailed(e.message)); };
  useEffect(() => { setRows(null); load(); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  if (open) return <MemberDetail id={open} user={user} run={run} setError={setError} onBack={() => { setOpen(null); load(); }} />;
  return (
    <>
      <form className="staff-toolbar" onSubmit={(e) => { e.preventDefault(); setQuery(q.trim()); }}>
        <div className="staff-toolbar-left">
          <input type="search" placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search members" />
          <button className="button"><Search size={14} /> Search</button>
        </div>
      </form>
      {!rows ? <Loading what="members" error={failed} onRetry={load} /> : rows.length === 0 ? <p className="account-empty">No accounts match.</p> : (
        <div className="table-wrap">
          <table className="staff-table">
            <thead><tr><th>Account</th><th>Plan</th><th>Joined</th><th>Last sign-in</th><th>Using</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <td><strong>{m.name}</strong><br /><small>{m.email}</small><div className="row-flags">
                    {m.role !== "member" && <span className="pill pill-published">{m.role}</span>}
                    {m.status === "suspended" && <span className="pill pill-removed">suspended</span>}
                    {!m.emailVerified ? <span className="flag">Email not confirmed</span>
                      : m.emailProven === false && <span className="flag" title="This account was made while confirmation emails were off, so nobody has shown the address is theirs.">Address not proven</span>}
                  </div></td>
                  <td>{m.planName}<br /><small>{m.planSource === "subscription" ? SUB_STATUS[m.subscription?.status] || "Paid" : m.planSource === "grant" ? `Given${m.planExpiresAt ? ` until ${formatDate(m.planExpiresAt)}` : ""}` : ""}</small></td>
                  <td>{formatDate(m.createdAt)}</td>
                  <td>{m.lastLoginAt ? daysAgo(m.lastLoginAt) : "Never"}</td>
                  <td><small>{m.usage.favourites} saved · {m.usage.savedSearches} searches · {m.usage.shortlists} shortlists</small></td>
                  <td className="row-actions"><button className="row-primary" onClick={() => setOpen(m.id)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function MemberDetail({ id, user, run, setError, onBack }) {
  const [d, setD] = useState(null);
  const [grant, setGrant] = useState({ plan: "team", days: "365", reason: "" });
  const [failed, setFailed] = useState("");
  const load = () => { setFailed(""); return api.admin.member(id).then(setD).catch((e) => setFailed(e.message)); };
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return <><button className="link-button" onClick={onBack}>← All members</button><Loading what="the account" error={failed} onRetry={load} /></>;
  const m = d.member;
  const admin = user.role === "admin";
  const self = m.id === user.id;
  const act = async (fn, message) => { if (await run(fn, message)) load(); };
  return (
    <section className="member-detail">
      <button className="link-button" onClick={onBack}>← All members</button>
      <h2>{m.name} <small>{m.email}</small></h2>
      <dl className="provider-facts">
        <dt>Role</dt><dd>{m.role}{m.status === "suspended" && " (suspended)"}</dd>
        <dt>Plan</dt><dd>{m.planName} · {m.planSource === "subscription" ? "paid" : m.planSource === "grant" ? "given by staff" : "free"}</dd>
        <dt>Joined</dt><dd>{formatDate(m.createdAt)}{!m.emailVerified ? " · email not confirmed" : m.emailProven === false ? " · address not proven (no confirmation link has been opened)" : ""}</dd>
        <dt>Last sign-in</dt><dd>{m.lastLoginAt ? `${formatDate(m.lastLoginAt)} (${daysAgo(m.lastLoginAt)})` : "Never"}</dd>
        <dt>Using</dt><dd>{m.usage.favourites ?? "–"} saved places · {m.usage.savedSearches ?? "–"} saved searches · {m.usage.shortlists ?? "–"} shortlists</dd>
        {d.providers.length > 0 && <><dt>Provider</dt><dd>{d.providers.map((p) => `${p.name} (${p.status})`).join(", ")}</dd></>}
        {admin && m.stripeCustomerId && <><dt>Stripe</dt><dd><a href={`https://dashboard.stripe.com/customers/${m.stripeCustomerId}`} target="_blank" rel="noopener noreferrer">Open in Stripe <ExternalLink size={11} /></a> <small>(refunds and invoices are handled there)</small></dd></>}
      </dl>

      <div className="account-card-actions">
        {!self && (m.status === "active"
          ? <button className="button danger-button" onClick={() => window.confirm(`Suspend ${m.email}? They'll be signed out and can't sign in until reactivated.`) && act(() => api.admin.setMemberStatus(m.id, "suspended"), "Account suspended.")}>Suspend</button>
          : <button className="button" onClick={() => act(() => api.admin.setMemberStatus(m.id, "active"), "Account reactivated.")}>Reactivate</button>)}
        <button className="button" onClick={() => (!self || window.confirm("This signs you out on this device too, and you’ll need to sign in again. Continue?")) && act(() => api.admin.signOutMember(m.id), "Signed out everywhere.")}>Sign out everywhere</button>
        {admin && !self && (
          <label className="inline-label">Role
            <select value={m.role} onChange={(e) => window.confirm(`Make ${m.email} ${e.target.value === "admin" ? "an admin" : `a ${e.target.value}`}?`) && act(() => api.admin.setMemberRole(m.id, e.target.value), "Role changed.")}>
              <option value="member">Member</option><option value="staff">Staff</option><option value="admin">Admin</option>
            </select>
          </label>
        )}
      </div>

      <h3 className="staff-h2">Plans given by staff</h3>
      {d.grants.length === 0 ? <p className="muted">None.</p> : (
        <ul className="link-list">
          {d.grants.map((g) => (
            <li key={g.id}>
              <span>{g.planName} · {g.reason || "No reason given"}</span>
              <span className="account-muted">{g.active ? (g.expiresAt ? `until ${formatDate(g.expiresAt)}` : "no end date") : g.revokedAt ? `ended ${formatDate(g.revokedAt)}` : `expired ${formatDate(g.expiresAt)}`}{g.grantedBy ? ` · by ${g.grantedBy}` : ""}</span>
              {admin && g.active && <button className="link-button danger" onClick={() => act(() => api.admin.revokeGrant(m.id, g.id), "Plan ended.")}>End</button>}
            </li>
          ))}
        </ul>
      )}
      {admin ? (
        <form className="grant-form" onSubmit={(e) => { e.preventDefault(); act(() => api.admin.grantPlan(m.id, grant), "Plan given."); setGrant((g) => ({ ...g, reason: "" })); }}>
          <label>Plan<select value={grant.plan} onChange={(e) => setGrant({ ...grant, plan: e.target.value })}>{PLAN_CODES.filter((c) => c !== "free").map((c) => <option key={c} value={c}>{PLANS[c].name}</option>)}</select></label>
          <label>For (days)<input type="number" min="1" max="3650" value={grant.days} onChange={(e) => setGrant({ ...grant, days: e.target.value })} placeholder="No end" /></label>
          <label className="grow">Reason<input value={grant.reason} required maxLength={300} onChange={(e) => setGrant({ ...grant, reason: e.target.value })} placeholder="e.g. Team plan, invoice 1042" /></label>
          <button className="button button-dark">Give plan</button>
        </form>
      ) : <p className="muted small">Only admins can give or end plans.</p>}

      {d.subscriptions.length > 0 && <>
        <h3 className="staff-h2">Subscriptions</h3>
        <ul className="link-list">{d.subscriptions.map((s) => <li key={s.id}><span>{s.planName} · {SUB_STATUS[s.status] || s.status}</span><span className="account-muted">{s.renewsAt ? `renews ${formatDate(s.renewsAt)}` : s.endsAt ? `ends ${formatDate(s.endsAt)}` : s.endedAt ? `ended ${formatDate(s.endedAt)}` : ""} · started {formatDate(s.createdAt)}</span></li>)}</ul>
      </>}
      {d.invoices.length > 0 && <>
        <h3 className="staff-h2">Payments</h3>
        <ul className="link-list">{d.invoices.map((i) => <li key={i.id}><span>{usd(i.amount)} · {i.status}</span><span className="account-muted">{formatDate(i.paidAt || i.createdAt)}</span>{i.url && <a className="link-button" href={i.url} target="_blank" rel="noopener noreferrer">Invoice <ExternalLink size={11} /></a>}</li>)}</ul>
      </>}
    </section>
  );
}

/* ------------------------------------------------------------- Quality */
export function QualityTab({ run, setError }) {
  const [q, setQ] = useState(null);
  const [failed, setFailed] = useState("");
  const load = () => { setFailed(""); return api.admin.quality().then(setQ).catch((e) => setFailed(e.message)); };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!q) return <Loading what="the listing checks" error={failed} onRetry={load} />;
  const act = async (fn, message) => { if (await run(fn, message)) load(); };
  const view = (id) => <a className="row-link" href={`/apartments/${encodeURIComponent(id)}`} target="_blank" rel="noopener noreferrer">View <ExternalLink size={11} /></a>;
  return (
    <>
      <p className="muted">Listing problems the console can spot. The Listings tab’s “Needs attention” filter also shows stale availability, no photos and no prices.</p>
      <h2 className="staff-h2">Not on the map ({q.noLocation.length})</h2>
      {q.noLocation.length === 0 ? <p className="account-empty">Every published listing has a map position.</p> : (
        <ul className="link-list">{q.noLocation.map((r) => <li key={r.id}><span><strong>{r.name}</strong> {view(r.id)}</span><span className="account-muted">{r.hasAddress ? `The address “${r.address}” wasn’t found. Open the listing in the Listings tab and drag its pin.` : "No street address. Add one, or place the pin by hand."}</span></li>)}</ul>
      )}
      <h2 className="staff-h2">Possible duplicates ({q.duplicates.length})</h2>
      {q.duplicates.length === 0 ? <p className="account-empty">None found.</p> : (
        <ul className="link-list">
          {q.duplicates.map((d) => (
            <li key={`${d.a.id}|${d.b.id}`}>
              <span><strong>{d.a.name}</strong> {view(d.a.id)} and <strong>{d.b.name}</strong> {view(d.b.id)}</span>
              <span className="account-muted">{d.reason}: {d.a.address || d.a.name}, {d.a.zip}</span>
              <button className="link-button" onClick={() => act(() => api.admin.dismissDuplicate(d.a.id, d.b.id), "Marked as different listings.")}>Not a duplicate</button>
              <button className="link-button danger" onClick={() => window.confirm(`Hide ${d.b.name}?`) && act(() => api.admin.bulk([d.b.id], "hide"), "Listing hidden.")}>Hide the second</button>
            </li>
          ))}
        </ul>
      )}
      <h2 className="staff-h2">Reported two or more times ({q.reported.length})</h2>
      {q.reported.length === 0 ? <p className="account-empty">None.</p> : (
        <ul className="link-list">{q.reported.map((r) => <li key={r.id}><span><strong>{r.name}</strong> {view(r.id)}</span><span className="account-muted">{r.reports} open reports — see the Reports tab</span>
          {r.status === "published" && <button className="link-button danger" onClick={() => act(() => api.admin.bulk([r.id], "hide"), "Listing hidden.")}>Hide</button>}</li>)}</ul>
      )}
      <h2 className="staff-h2">Provider listings not confirmed lately ({q.providerStale.length})</h2>
      {q.providerStale.length === 0 ? <p className="account-empty">None. Providers get a reminder every Monday.</p> : (
        <>
          <ul className="link-list">{q.providerStale.map((r) => <li key={r.id}><span><strong>{r.name}</strong> {view(r.id)}</span><span className="account-muted">{r.source} · {r.availabilityCheckedAt ? `checked ${daysAgo(r.availabilityCheckedAt)}` : "never checked"}</span></li>)}</ul>
          <p><button className="button" onClick={() => window.confirm("Hide all of these until the provider confirms them?") && act(() => api.admin.bulk(q.providerStale.map((r) => r.id), "hide"), "Listings hidden.")}>Hide all of these</button></p>
        </>
      )}
    </>
  );
}

/* ------------------------------------------------------------ Business */
export function BusinessTab() {
  const [b, setB] = useState(null);
  const [failed, setFailed] = useState("");
  const load = () => { setFailed(""); return api.admin.business().then(setB).catch((e) => setFailed(e.message)); };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!b) return <Loading what="the totals" error={failed} onRetry={load} />;
  return (
    <>
      <div className="staff-metrics">
        <div><strong>{b.members.total}</strong><span>Members</span></div>
        <div><strong>{b.members.newThisMonth}</strong><span>Joined this month</span></div>
        <div><strong>{b.members.activeLast30Days}</strong><span>Signed in, last 30 days</span></div>
        <div><strong>{b.subscriptions.active}</strong><span>Paying subscriptions</span></div>
        <div className={b.subscriptions.pastDue ? "metric-warn" : ""}><strong>{b.subscriptions.pastDue}</strong><span>Payment failing</span></div>
        <div><strong>{usd(b.revenue.thisMonth)}</strong><span>Revenue this month</span></div>
        <div><strong>{usd(b.revenue.thisYear)}</strong><span>Revenue this year</span></div>
      </div>
      <div className="business-grid">
        <section>
          <h2 className="staff-h2">Members by plan</h2>
          <table className="staff-table plan-table"><tbody>{PLAN_CODES.map((c) => <tr key={c}><th scope="row">{planName(c)}</th><td>{b.members.byPlan[c] || 0}</td></tr>)}</tbody></table>
        </section>
        <section>
          <h2 className="staff-h2">Subscriptions this month</h2>
          <table className="staff-table plan-table"><tbody>
            <tr><th scope="row">New</th><td>{b.subscriptions.newThisMonth}</td></tr>
            <tr><th scope="row">Ended</th><td>{b.subscriptions.endedThisMonth}</td></tr>
            <tr><th scope="row">Cancelling at renewal</th><td>{b.subscriptions.cancelling}</td></tr>
            <tr><th scope="row">Alert emails sent</th><td>{b.alerts.emailsThisMonth}</td></tr>
          </tbody></table>
        </section>
        <section>
          <h2 className="staff-h2">Revenue by month</h2>
          {b.revenue.byMonth.length === 0 ? <p className="muted">No payments yet.</p> : (
            <table className="staff-table plan-table"><tbody>{b.revenue.byMonth.map((r) => <tr key={r.month}><th scope="row">{new Date(`${r.month}-15`).toLocaleDateString("en-US", { month: "short", year: "numeric" })}</th><td>{usd(r.cents)} <small>({r.invoices} payment{r.invoices === 1 ? "" : "s"})</small></td></tr>)}</tbody></table>
          )}
        </section>
        {b.assistant && (
          <section>
            <h2 className="staff-h2">Assistant this month</h2>
            <table className="staff-table plan-table"><tbody>
              <tr><th scope="row">Messages</th><td>{b.assistant.messages}</td></tr>
              <tr><th scope="row">Members using it</th><td>{b.assistant.members}</td></tr>
              <tr><th scope="row">Estimated cost</th><td>{usd(b.assistant.estimatedCents)} <small>({b.assistant.model}; the Anthropic console has the real bill)</small></td></tr>
            </tbody></table>
          </section>
        )}
        <section>
          <h2 className="staff-h2">Providers</h2>
          <table className="staff-table plan-table"><tbody>
            <tr><th scope="row">Approved</th><td>{b.providers.approved}</td></tr>
            <tr><th scope="row">Waiting for approval</th><td>{b.providers.pending}</td></tr>
            <tr><th scope="row">Published provider listings</th><td>{b.providers.listings}</td></tr>
          </tbody></table>
        </section>
      </div>
      <p className="muted small">Revenue is what Stripe has collected (before Stripe’s fees and any refunds). Refunds, disputes and tax reports are in the Stripe dashboard.</p>
    </>
  );
}

/* -------------------------------------------------------------- System */
const JOB_NAMES = { backup: "Nightly backup", prune: "Daily clean-up", "billing-recheck": "Daily check of memberships with Stripe", "alerts-daily": "Daily alert emails", "alerts-instant": "Hourly alert emails", "provider-nudge": "Weekly provider reminder" };
export function SystemTab() {
  const [h, setH] = useState(null);
  const [errs, setErrs] = useState(null);
  const [failed, setFailed] = useState("");
  const load = () => {
    setFailed("");
    api.admin.health().then(setH).catch((e) => setFailed(e.message));
    api.admin.clientErrors().then(setErrs).catch(() => setErrs({ errors: [], lastDay: 0 }));
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!h) return <Loading what="the system checks" error={failed} onRetry={load} />;
  const Status = ({ ok, children }) => <span className={`health ${ok ? "is-ok" : "is-bad"}`}>{ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />} {children}</span>;
  return (
    <>
      <h2 className="staff-h2">Services</h2>
      <ul className="health-list">
        <li><Status ok={h.emailOn}>Email {h.emailOn ? "on" : "off"}</Status></li>
        <li><Status ok={h.billingOn}>Payments {h.billingOn ? "on" : "off (plan limits off too)"}</Status></li>
        <li><Status ok={!h.billingOn || h.webhookSecret}>Stripe webhook secret {h.webhookSecret ? "set" : "not set"}</Status></li>
        <li><Status ok={h.storage === "supabase"}>Photo and backup storage: {h.storage === "supabase" ? "Supabase" : "this computer (development)"}</Status></li>
        <li><Status ok={h.cronSecret}>Scheduled jobs {h.cronSecret ? "allowed (CRON_SECRET set)" : "can't run: CRON_SECRET isn't set"}</Status></li>
        <li><Status ok={h.linkSecret}>Unsubscribe link secret {h.linkSecret ? "set" : "not set (using CRON_SECRET)"}</Status></li>
        <li><Status ok={!h.billingOn || !!h.lastWebhookAt}>Last payment webhook: {h.lastWebhookAt ? `${formatDate(h.lastWebhookAt)} (${daysAgo(h.lastWebhookAt)})` : "none received"}</Status></li>
      </ul>
      <h2 className="staff-h2">Scheduled jobs</h2>
      <div className="table-wrap">
        <table className="staff-table">
          <thead><tr><th>Job</th><th>Last run</th><th>Result</th></tr></thead>
          <tbody>
            {Object.entries(JOB_NAMES).map(([key, label]) => {
              const j = h.jobs[key];
              return (
                <tr key={key}>
                  <td>{label}</td>
                  <td>{j ? `${formatDate(j.at)} (${daysAgo(j.at)})` : "Never"}</td>
                  <td>{!j ? <span className="muted">{key === "alerts-instant" ? "Needs Vercel Pro (see README)" : "No run recorded yet"}</span>
                    : j.ok ? <Status ok>OK</Status>
                    : <><Status ok={false}>{j.finished ? "Failed" : "Didn’t finish"}</Status><br /><small>{j.result}</small>{j.lastOkAt && <><br /><small>Last OK {formatDate(j.lastOkAt)}</small></>}</>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {Object.values(h.jobs).some((j) => j && !j.ok) && <p className="staff-notice"><AlertTriangle size={15} /> <span>A job failed on its last run. Vercel’s function logs have the details.</span></p>}
      <h2 className="staff-h2">Errors in visitors’ browsers {errs && <small className="muted">({errs.lastDay} in the last 24 hours)</small>}</h2>
      {!errs ? <p role="status">Loading…</p> : errs.errors.length === 0 ? <p className="account-empty">None reported.</p> : (
        <ul className="link-list">{errs.errors.slice(0, 15).map((e, i) => <li key={i}><span>{e.message}</span><span className="account-muted">{e.path} · {daysAgo(e.at)} · {e.userAgent.slice(0, 60)}</span></li>)}</ul>
      )}
    </>
  );
}
