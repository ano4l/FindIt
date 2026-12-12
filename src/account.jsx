import React, { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Circle, Clock, ExternalLink, Eye, EyeOff, House, ListChecks, LogOut, Search, Shield, Sparkles } from "lucide-react";
import { AVAILABILITY, isStaff, money } from "../shared/catalog.js";
import { BENEFITS, PLANS, benefitText } from "../shared/plans.js";
import { openBillingPortal, perMonth, price, startCheckout } from "./pricing.jsx";
import { api, formatDate } from "./api.js";
import { Freshness, Link, go, usePageRestored } from "./ui.jsx";
import { RecentSection, SearchesSection, ShortlistDetail, ShortlistsSection } from "./tools.jsx";
import "./workspace.css";
import "./account.css";

export function Brand({ onHome }) {
  return (
    <button className="workspace-brand" onClick={onHome} aria-label="Return to FindIt">
      <span className="workspace-brand-mark"><House size={20} strokeWidth={2.7} /></span>
      <span>FINDIT<span>.</span></span><small>HTX</small>
    </button>
  );
}

/* ------------------------------------------------------ Password field */
// The same rule the server applies when a password is set, shown as a checklist so nobody has to guess.
const PASSWORD_RULES = [
  ["12 or more characters", (v) => v.length >= 12],
  ["An uppercase letter", (v) => /[A-Z]/.test(v)],
  ["A lowercase letter", (v) => /[a-z]/.test(v)],
  ["A number", (v) => /\d/.test(v)],
  ["A symbol", (v) => /[^A-Za-z0-9]/.test(v)],
];

// A password input with a show/hide button. With `rules`, it also lists the password rules and ticks each
// one off as it is typed. The checklist is guidance only: the form and the server still enforce the rule.
function PasswordField({ label, rules = false, ...props }) {
  const [show, setShow] = useState(false);
  const [value, setValue] = useState("");
  const input = useRef(null);
  const id = useId();
  // The form clears itself after a successful change, so the checklist starts again too.
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return undefined;
    const clear = () => { setValue(""); setShow(false); };
    form.addEventListener("reset", clear);
    return () => form.removeEventListener("reset", clear);
  }, []);
  return (
    <div className="password-field">
      <div className="password-input">
        <label>{label}
          <input {...props} ref={input} type={show ? "text" : "password"} onChange={(e) => setValue(e.target.value)} aria-describedby={rules ? `${id}-rules` : undefined} />
        </label>
        <button type="button" className="password-toggle" onClick={() => setShow((v) => !v)} aria-pressed={show} aria-label={`Show ${label.toLowerCase()}`} title={show ? "Hide password" : "Show password"}>
          {show ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
      {rules && (
        <ul className="password-rules" id={`${id}-rules`} aria-label="Password requirements">
          {PASSWORD_RULES.map(([text, test]) => {
            const met = test(value);
            return (
              <li key={text} className={met ? "is-met" : ""}>
                {met ? <Check size={13} strokeWidth={3} aria-hidden="true" /> : <Circle size={13} aria-hidden="true" />}
                <span>{text}</span><span className="visually-hidden">{met ? " (done)" : " (still needed)"}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- Auth */
// view: signin | signup | forgot | reset | verify | resend | notice
export function AuthScreen({ mode, token, emailOn = true, next = null, onMode, onHome, onSignedIn }) {
  // A confirm or reset address opened without its token can't do anything, so it goes straight to the
  // screen where a new link can be requested instead of waiting forever.
  const broken = !token && (mode === "verify" || mode === "reset");
  const [view, setView] = useState(token ? (mode === "reset" ? "reset" : "verify") : mode === "verify" ? "resend" : mode === "reset" ? "forgot" : mode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(broken ? "That link is incomplete. Open it again from the email, or request a new one here." : "");
  const [notice, setNotice] = useState("");
  const [needsConfirm, setNeedsConfirm] = useState("");
  // Where they were heading (for example, on to pay for the plan they picked) stays in the address.
  const withNext = (path) => `${path}${next ? `?next=${encodeURIComponent(next)}` : ""}`;

  useEffect(() => {
    if (view !== "verify" || !token) return;
    api.verify(token)
      .then((r) => {
        window.history.replaceState(null, "", withNext("/signin"));
        setNotice(r?.firstAdmin
          ? "Your email is confirmed. This is the first account on FindIt, so it's the admin account. Sign in to open the staff console."
          : "Your email is confirmed. You can sign in now.");
        setView("signin");
      })
      // An expired or already-used link: offer a new one right here.
      .catch((e) => { window.history.replaceState(null, "", withNext("/resend-confirmation")); setError(e.message); setView("resend"); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (next) => { setError(""); setNotice(""); setNeedsConfirm(""); setView(next); onMode?.(next); };

  async function submit(event) {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true); setError(""); setNotice("");
    try {
      if (view === "signup") {
        const r = await api.signup({ name: f.name, email: f.email, password: f.password, next: next || undefined });
        // While confirmation emails are switched off the new account is signed in straight away.
        if (r.user) { onSignedIn(r.user); return; }
        setNotice(r.message); setView("notice");
      } else if (view === "signin") {
        const { user } = await api.login({ email: f.email, password: f.password });
        onSignedIn(user);
      } else if (view === "forgot") {
        const r = await api.forgot(f.email); setNotice(r.message); setView("notice");
      } else if (view === "resend") {
        const r = await api.resend(f.email, next || undefined); setNotice(r.message); setView("notice");
      } else if (view === "reset") {
        await api.reset(token, f.password);
        window.history.replaceState(null, "", withNext("/signin"));
        setNotice("Password updated. Sign in with your new password."); setView("signin");
      }
    } catch (e) {
      setError(e.message);
      if (e.code === "email_not_verified") setNeedsConfirm(f.email);
    } finally { setBusy(false); }
  }

  const copy = {
    signin: ["WELCOME BACK", "Sign in to FindIt", "Save locators and apartments, and pick up where you left off."],
    signup: ["CREATE YOUR ACCOUNT", "Join FindIt", emailOn
      ? "Free to join. We'll email you a link to confirm your address. Enter your first and last name and create a strong password."
      : "Free to join. Enter your first and last name and create a strong password."],
    forgot: ["RESET PASSWORD", "Forgot your password?", "Enter your email and we'll send you a reset link."],
    reset: ["RESET PASSWORD", "Choose a new password", "Use 12 or more characters with uppercase and lowercase letters, a number, and a symbol."],
    verify: ["ONE MOMENT", "Confirming your email", "This only takes a second."],
    resend: ["CONFIRM YOUR EMAIL", "Get a new confirmation link", "Enter the email you signed up with and we'll send a fresh link. Links work for 48 hours."],
    notice: ["CHECK YOUR EMAIL", "Check your inbox", ""],
  }[view];
  useEffect(() => { document.title = `${copy[1]} · FindIt HTX`; }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="auth-page">
      <header className="workspace-header">
        <Brand onHome={onHome} />
        <button className="workspace-back" onClick={onHome}><ArrowLeft size={15} /> Back to FindIt</button>
      </header>
      <div className="auth-layout">
        <aside className="auth-story">
          <span className="auth-kicker"><span /> HOUSTON, WITH A HUMAN TOUCH</span>
          <h1>Good moves<br /><em>start with good information.</em></h1>
          <p>Search Houston apartments, see when each listing was last checked, and save the places you like.</p>
          <div className="auth-story-photo" role="img" aria-label="Houston skyline at golden hour" />
        </aside>
        <section className="auth-card" aria-labelledby="auth-title">
          <div className="auth-eyebrow">{copy[0]}</div>
          <h2 id="auth-title">{copy[1]}</h2>
          <p className="auth-intro">{view === "notice" ? notice : copy[2]}</p>
          {error && <p className="form-error" role="alert">{error}</p>}
          {notice && view !== "notice" && <p className="form-ok" role="status">{notice}</p>}
          {needsConfirm && (
          <button className="link-button" onClick={async () => { try { const r = await api.resend(needsConfirm, next || undefined); setError(""); setNotice(r.message); setNeedsConfirm(""); } catch (e) { setError(e.message); } }}>
              Send a new confirmation link
            </button>
          )}
          {["signin", "signup", "forgot", "reset", "resend"].includes(view) && (
            <form className="auth-form" onSubmit={submit}>
              {view === "signup" && <label>Full name<input name="name" autoComplete="name" required minLength={3} maxLength={80} pattern="[^ ]+ +.+" title="Enter at least your first and last name." /></label>}
              {view !== "reset" && <label>Email address<input type="email" name="email" autoComplete="email" required maxLength={320} pattern="[^ @]+@[^ @]+[.][^ @]{2,}" title="Enter a valid email address, such as name@example.com." /></label>}
              {view !== "forgot" && view !== "resend" && (
                <PasswordField label={view === "reset" ? "New password" : "Password"} rules={view !== "signin"}
                  name="password" required minLength={view === "signin" ? 1 : 12} maxLength={200}
                  pattern={view === "signin" ? undefined : "(?=.*[a-z])(?=.*[A-Z])(?=.*\\d)(?=.*[^A-Za-z0-9]).{12,}"}
                  autoComplete={view === "signin" ? "current-password" : "new-password"}
                  title={view === "signin" ? undefined : "Use 12 or more characters with uppercase and lowercase letters, a number, and a symbol."} />
              )}
              <button className="button button-dark auth-submit" type="submit" disabled={busy} aria-busy={busy}>
                {busy ? "Please wait…" : { signin: "Sign in", signup: "Create account", forgot: "Send reset link", reset: "Save new password", resend: "Send confirmation link" }[view]}
                <ArrowRight size={16} />
              </button>
            </form>
          )}
          {view === "signin" && (emailOn
            ? <p className="auth-switch"><button onClick={() => go("forgot")}>Forgot password?</button> · <button onClick={() => go("resend")}>Didn’t get a confirmation email?</button></p>
            : <p className="auth-switch">Forgotten your password? <a href="/contact?topic=Account%20help">Send us a message</a> and we’ll help you back in.</p>)}
          {view === "reset" && <p className="auth-switch"><button onClick={() => go("forgot")}>Request a new reset link</button></p>}
          {view === "notice" && <p className="auth-switch">Nothing after a few minutes? Check your spam folder, or <button onClick={() => go("resend")}>send a new confirmation link</button>.</p>}
          {(view === "signin" || view === "signup") && (
            <p className="auth-switch">
              {view === "signup" ? "Already have an account?" : "New to FindIt?"}{" "}
              <button onClick={() => go(view === "signup" ? "signin" : "signup")}>{view === "signup" ? "Sign in" : "Create an account"}</button>
            </p>
          )}
          {(view === "forgot" || view === "notice" || view === "resend") && <p className="auth-switch"><button onClick={() => go("signin")}>Back to sign in</button></p>}
        </section>
      </div>
    </main>
  );
}

/* ------------------------------------------------------ Member account */
// The member dashboard. Each section has its own address (/account, /account/saved, …) so it can be
// linked to and the back button works. Saved searches, shortlists and alerts join as they are built.
const ACCOUNT_SECTIONS = [
  ["overview", "/account", "Overview"],
  ["saved", "/account/saved", "Saved"],
  ["searches", "/account/searches", "Searches"],
  ["shortlists", "/account/shortlists", "Shortlists"],
  ["recent", "/account/recent", "Recently viewed"],
  ["membership", "/account/membership", "Membership"],
  ["settings", "/account/settings", "Settings"],
];
// "/account/shortlists/12" is a shortlist of its own, shown under the Shortlists tab.
export const accountSection = (route) => {
  const path = route.replace(/\/+$/, "");
  if (/^\/account\/shortlists\/\d+$/.test(path)) return "shortlists";
  return ACCOUNT_SECTIONS.find(([, p]) => p === path)?.[0] || null;
};

function SavedRow({ image, title, sub, meta, children }) {
  return (
    <li>
      {image ? <img src={image} alt="" /> : <span className="saved-thumb-empty" aria-hidden="true" />}
      <div className="saved-text"><strong>{title}</strong><span>{sub}</span>{meta && <div className="saved-meta">{meta}</div>}</div>
      <div className="saved-actions">{children}</div>
    </li>
  );
}

// Where a plan comes from, in words: "Free plan", "Given by the FindIt team until Mar 1, 2027", …
function planSource(m) {
  if (m.source === "grant") return m.expiresAt ? `Given by the FindIt team until ${formatDate(m.expiresAt)}` : "Given by the FindIt team, with no end date";
  if (m.source === "subscription") return "Paid yearly by card";
  return "No payment needed";
}

// "3 of 10" with a bar, for a benefit the member's plan limits.
function UsageMeter({ label, used, limit }) {
  return (
    <div className="usage">
      <div className="usage-line"><span>{label}</span><strong>{used} of {limit}</strong></div>
      <div className="meter" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)}>
        <span style={{ width: `${Math.min(100, (used / Math.max(limit, 1)) * 100)}%` }} className={used >= limit ? "full" : ""} />
      </div>
    </div>
  );
}

function OverviewSection({ user, membership, savedCount, savedLoading, onOpen }) {
  const m = membership.data;
  return (
    <>
      <div className="account-grid">
        <section className="account-card plan-card" aria-labelledby="plan-heading">
          <span className="account-overline">Your plan</span>
          {membership.error ? <p className="form-error" role="alert">We couldn’t load your plan. {membership.error}</p>
            : !m ? <p role="status">Loading your plan…</p>
            : <>
              <h2 id="plan-heading">{m.planName}</h2>
              <p className="account-muted">{planSource(m)}</p>
              {subscriptionLine(m.subscription) && <p className={`plan-status${m.subscription.pastDue ? " is-warn" : ""}`}>{subscriptionLine(m.subscription).text}</p>}
              {!m.limitsOn && !isStaff(user.role) && <p className="plan-beta"><Sparkles size={14} /> During the beta every feature is free to use. Paid plans start at launch.</p>}
              {isStaff(user.role) && <p className="plan-beta"><Shield size={14} /> Staff accounts aren’t limited by a plan.</p>}
              <Link className="link-button" href="/account/membership">What your plan includes <ArrowRight size={13} /></Link>
            </>}
        </section>
        <section className="account-card" aria-labelledby="saved-heading">
          <span className="account-overline">Saved places</span>
          <h2 id="saved-heading">{savedLoading ? "…" : savedCount}</h2>
          {m?.limitsOn && typeof m.benefits.favourites === "number"
            ? <UsageMeter label="Saved locators and apartments" used={savedCount} limit={m.benefits.favourites} />
            : <p className="account-muted">Locators and apartments you’ve bookmarked.</p>}
          <div className="account-card-actions">
            <Link className="link-button" href="/account/saved">See saved places <ArrowRight size={13} /></Link>
            <button className="link-button" onClick={() => onOpen("/apartments")}>Search apartments</button>
          </div>
        </section>
      </div>
      <div className="account-grid account-tools">
        {[
          ["searches", Search, "Saved searches", "Reopen a search in one click and see what changed.", m?.usage?.savedSearches],
          ["shortlists", ListChecks, "Shortlists", "Group listings with notes and share them with a link.", m?.usage?.shortlists],
          ["recent", Clock, "Recently viewed", "The listings you opened lately.", null],
        ].map(([key, Icon, label, text, count]) => (
          <Link key={key} className="account-card tool-card" href={`/account/${key}`}>
            <Icon size={18} aria-hidden="true" />
            <strong>{label}{count != null ? <span className="tool-count">{count}</span> : null}</strong>
            <span className="account-muted">{text}</span>
          </Link>
        ))}
      </div>
    </>
  );
}

function SavedSection({ saved, savedError, savedLoading, onUnsave, onOpen }) {
  const { properties, locators } = saved;
  return (
    <>
      {savedError && <p className="form-error" role="alert">We couldn’t load your saved places. {savedError} <button className="link-button" onClick={() => window.location.reload()}>Try again</button></p>}
      <h2>Saved locators{savedLoading || savedError ? "" : ` (${locators.length})`}</h2>
      {savedLoading ? <p role="status">Loading your saved locators…</p> : savedError && locators.length === 0 ? null : locators.length === 0 ? (
        <div className="account-empty">
          <p>You haven't saved any locators yet. Use the bookmark on a profile to keep it here.</p>
          <button className="button button-dark" onClick={() => onOpen("/locators")}>Find a locator</button>
        </div>
      ) : (
        <ul className="saved-list">
          {locators.map((l) => (
            <SavedRow key={l.id} image={l.image} title={l.name} sub={`${l.company || "Company not provided"} · ${(l.serviceAreas || []).join(", ")}`}>
              <button className="link-button" onClick={() => onOpen(`/locators/${encodeURIComponent(l.id)}`)}>View profile</button>
              {l.listingsUrl && <a className="link-button" href={l.listingsUrl} target="_blank" rel="noopener noreferrer">Listings <ExternalLink size={12} /></a>}
              <button className="link-button danger" onClick={() => onUnsave("locators", l)}>Remove</button>
            </SavedRow>
          ))}
        </ul>
      )}
      <h2 className="account-h2-gap">Saved apartments{savedLoading || savedError ? "" : ` (${properties.length})`}</h2>
      {savedLoading ? <p role="status">Loading your saved apartments…</p> : savedError && properties.length === 0 ? null : properties.length === 0 ? (
        <div className="account-empty">
          <p>You haven't saved any apartments yet. Use the bookmark on a listing to keep it here.</p>
          <button className="button" onClick={() => onOpen("/apartments")}>Browse apartments</button>
        </div>
      ) : (
        <ul className="saved-list saved-properties">
          {properties.map((p) => (
            <SavedRow key={p.id} image={p.photos?.[0]} title={p.name}
              sub={[p.neighborhood, p.summary?.rent ? `${money(p.summary.rent[0])}+ /mo` : "Price not provided"].filter(Boolean).join(" · ")}
              meta={<><span className={`avail avail-${p.availability}`}>{AVAILABILITY[p.availability]}</span><Freshness checkedAt={p.availabilityCheckedAt} stale={p.availabilityStale} /></>}>
              <button className="link-button" onClick={() => onOpen(`/apartments/${encodeURIComponent(p.id)}`)}>View listing</button>
              <button className="link-button danger" onClick={() => onUnsave("properties", p)}>Remove</button>
            </SavedRow>
          ))}
        </ul>
      )}

    </>
  );
}

// Benefits shown on the membership page, in the order a member cares about them.
const SHOWN_BENEFITS = ["favourites", "savedSearches", "alerts", "shortlists", "shareLinks", "map", "assistantMessages"];

// The state of a member's subscription in one line, or null when there's nothing to say.
function subscriptionLine(sub) {
  if (!sub) return null;
  if (sub.pastDue) return { tone: "warn", text: `Your last payment for ${sub.planName} didn’t go through. Stripe will try again; update your card to keep your plan.` };
  if (sub.endsAt) return { tone: "", text: `${sub.planName} was cancelled and ends on ${formatDate(sub.endsAt)}. You can turn renewal back on in billing until then.` };
  if (sub.renewsAt) return { tone: "", text: `${sub.planName} renews automatically on ${formatDate(sub.renewsAt)}.` };
  if (sub.endedAt) return { tone: "", text: `Your ${sub.planName} membership ended on ${formatDate(sub.endedAt)}. Everything you saved is still here.` };
  return null;
}
const amount = (cents, currency = "usd") => (cents / 100).toLocaleString("en-US", { style: "currency", currency: currency.toUpperCase() });

// Back from Stripe Checkout: confirms the payment with the server, which reads it from Stripe directly.
function useCheckoutReturn(params, onDone) {
  const sessionId = params.get("checkout") === "success" ? params.get("session_id") : null;
  const [state, setState] = useState(sessionId ? { status: "checking" } : null);
  useEffect(() => {
    if (!sessionId) return undefined;
    let live = true, tries = 0, timer;
    const check = async () => {
      try {
        const r = await api.billing.confirm(sessionId);
        if (!live) return;
        if (r.status === "complete") {
          setState({ status: "done", planName: r.membership.planName });
          window.history.replaceState(null, "", "/account/membership");
          onDone();
          return;
        }
        // Not confirmed yet (some payments take a little while). After ten seconds say so, then keep
        // checking quietly for a few minutes so the new plan appears here without a reload.
        if (++tries === 5) { setState({ status: "slow" }); onDone(); }
        if (tries < 40) timer = setTimeout(check, tries < 5 ? 2000 : 8000);
      } catch (e) {
        if (!live) return;
        // This check failed, but the payment may have been recorded all the same: show the plan as it is now.
        setState({ status: "error", error: e.message });
        onDone();
      }
    };
    check();
    return () => { live = false; clearTimeout(timer); };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

function MembershipSection({ user, membership, invoices, billingOn, params, onPlanChange }) {
  const m = membership.data;
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const returned = useCheckoutReturn(params, onPlanChange);
  usePageRestored(() => setBusy(""));
  if (membership.error) return <p className="form-error" role="alert">We couldn’t load your plan. {membership.error}</p>;
  if (!m) return <p role="status">Loading your plan…</p>;
  const act = async (what) => {
    setBusy(what); setError("");
    const problem = what === "portal" ? await openBillingPortal() : await startCheckout(what);
    if (problem) { setError(problem); setBusy(""); }
  };
  const line = subscriptionLine(m.subscription);
  const paying = m.subscription && !m.subscription.endedAt;
  // ?plan= is the plan someone picked (on the pricing page, or an upgrade prompt) before arriving here.
  const wanted = PLANS[params.get("plan")];
  const offer = wanted && wanted.code !== "free" && wanted.code !== m.plan && !paying && !isStaff(user.role) && !returned ? wanted : null;
  // Someone already paying who picked a different plan: plans are switched in Stripe's billing page.
  const switchTo = wanted && wanted.code !== "free" && wanted.code !== m.plan && paying && !isStaff(user.role) && !returned ? wanted : null;
  const teamTopic = `/contact?topic=${encodeURIComponent("Team or Enterprise plan")}`;
  return (
    <>
      {returned?.status === "checking" && <p className="form-ok" role="status">Confirming your payment with Stripe…</p>}
      {returned?.status === "done" && <p className="form-ok" role="status">Payment received. Welcome to {returned.planName}! Stripe will email you a receipt.</p>}
      {returned?.status === "slow" && <p className="form-ok" role="status">Your payment is still being confirmed. Your new plan will show here within a few minutes; there’s no need to pay again.</p>}
      {returned?.status === "error" && <p className="form-error" role="alert">We couldn’t confirm your payment just now. {returned.error} If you were charged, your plan will appear here shortly.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}

      {offer && (
        <section className="account-card plan-offer" aria-labelledby="offer-heading">
          <span className="account-overline">You picked</span>
          <h2 id="offer-heading">{offer.name} · {price(offer.price)}/year</h2>
          {offer.sale === "contact" ? <>
            <p className="account-muted">{offer.name} is arranged with our team, who set up an account for each person and invoice once a year.</p>
            <Link className="button button-dark" href={teamTopic}>Talk to us <ArrowRight size={15} /></Link>
          </> : billingOn ? <>
            <p className="account-muted">{perMonth(offer.price)}, billed yearly. You’ll pay on Stripe’s secure checkout page and come straight back here.</p>
            <button className="button button-dark" onClick={() => act(offer.code)} disabled={!!busy} aria-busy={busy === offer.code}>{busy === offer.code ? "Opening checkout…" : "Continue to payment"} <ArrowRight size={15} /></button>
          </> : <p className="account-muted">Online payment starts at launch. Until then every feature is free to use.</p>}
        </section>
      )}

      {switchTo && (
        <section className="account-card plan-offer" aria-labelledby="switch-heading">
          <span className="account-overline">You picked</span>
          <h2 id="switch-heading">{switchTo.name} · {price(switchTo.price)}/year</h2>
          {switchTo.sale === "contact" ? <>
            <p className="account-muted">{switchTo.name} is arranged with our team. Tell us and we’ll move your membership over.</p>
            <Link className="button button-dark" href={teamTopic}>Talk to us <ArrowRight size={15} /></Link>
          </> : billingOn && m.hasBilling ? <>
            <p className="account-muted">You already have a paid membership, so there’s nothing new to buy: choose {switchTo.name} on Stripe’s billing page. Moving up starts straight away and you pay the difference for the rest of the year.</p>
            <button className="button button-dark" onClick={() => act("portal")} disabled={!!busy} aria-busy={busy === "portal"}>{busy === "portal" ? "Opening billing…" : "Switch in billing"} <ExternalLink size={13} /></button>
          </> : <p className="account-muted">Contact us and we’ll change your plan for you.</p>}
        </section>
      )}

      <section className="account-card plan-card" aria-labelledby="membership-heading">
        <span className="account-overline">Current plan</span>
        <h2 id="membership-heading">{m.planName}</h2>
        <p className="account-muted">{planSource(m)}</p>
        {line && <p className={`plan-status${line.tone ? ` is-${line.tone}` : ""}`}>{line.tone === "warn" && <AlertTriangle size={15} aria-hidden="true" />} {line.text}</p>}
        {!m.limitsOn && !isStaff(user.role) && <p className="plan-beta"><Sparkles size={14} /> During the beta every feature is free to use, whatever your plan. Paid plans and online payment start at launch.</p>}
        <div className="account-card-actions">
          {m.hasBilling && billingOn && (
            <button className={`button${m.subscription?.pastDue ? " button-dark" : ""}`} onClick={() => act("portal")} disabled={!!busy} aria-busy={busy === "portal"}>
              {busy === "portal" ? "Opening billing…" : m.subscription?.pastDue ? "Update payment" : "Manage billing"} <ExternalLink size={13} />
            </button>
          )}
          {!isStaff(user.role) && <Link className={`button${m.hasBilling && billingOn ? "" : " button-dark"}`} href="/pricing">{m.plan === "free" ? "See plans" : "Compare plans"}</Link>}
        </div>
        {m.hasBilling && billingOn && <p className="account-muted plan-footnote">Billing opens Stripe’s secure page, where you can change your card, switch plans, download receipts or cancel.</p>}
      </section>

      <h2 className="account-h2-gap">What {m.planName} includes</h2>
      <div className="table-wrap">
        <table className="staff-table plan-table">
          <tbody>
            {SHOWN_BENEFITS.map((key) => (
              <tr key={key}><th scope="row">{BENEFITS[key].label}</th><td>{benefitText(m.plan, key)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="account-muted plan-footnote">Team and Enterprise plans are arranged with the FindIt team.</p>

      {invoices.length > 0 && <>
        <h2 className="account-h2-gap">Payments</h2>
        <ul className="invoice-list">
          {invoices.map((i) => (
            <li key={i.id}>
              <span>{formatDate(i.paidAt || i.createdAt)}</span>
              <strong>{amount(i.amount || 0, i.currency)}</strong>
              <span className={`invoice-status is-${i.status}`}>{i.status === "paid" ? "Paid" : "Payment due"}</span>
              {i.url && <a className="link-button" href={i.url} target="_blank" rel="noopener noreferrer">{i.status === "paid" ? "Receipt" : "Pay now"} <ExternalLink size={12} /></a>}
            </li>
          ))}
        </ul>
      </>}

      {!["team", "enterprise"].includes(m.plan) && !isStaff(user.role) && (
        <p className="account-muted plan-footnote">Buying for a team or company? <Link className="text-link" href={teamTopic}>Ask about Team and Enterprise plans</Link>.</p>
      )}
    </>
  );
}

// Deleting an account cancels any paid membership first and can't be undone.
function DeleteAccount({ user, onDeleted }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ busy: false, error: "" });
  if (isStaff(user.role)) return null;
  async function submit(event) {
    event.preventDefault();
    setState({ busy: true, error: "" });
    try { await api.deleteAccount(new FormData(event.currentTarget).get("password")); onDeleted(); }
    catch (e) { setState({ busy: false, error: e.message }); }
  }
  return (
    <section className="account-settings danger-zone" aria-labelledby="delete-heading">
      <h2 id="delete-heading">Delete your account</h2>
      <p className="account-muted">This removes your account, saved places, searches, shortlists and share links. If you have a paid membership it is cancelled straight away, without a refund for the rest of the year. This can’t be undone.</p>
      {!open ? <button className="button danger-button" onClick={() => setOpen(true)}>Delete my account…</button> : (
        <form className="auth-form" onSubmit={submit}>
          <PasswordField label="Enter your password to confirm" name="password" autoComplete="current-password" required />
          <label className="check-label"><input type="checkbox" required /> I understand this deletes everything in my account</label>
          {state.error && <p className="form-error" role="alert">{state.error}</p>}
          <div className="account-card-actions">
            <button className="button danger-button" disabled={state.busy} aria-busy={state.busy}>{state.busy ? "Deleting…" : "Delete my account"}</button>
            <button type="button" className="link-button" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}

function SettingsSection({ user, onDeleted }) {
  const [passwordState, setPasswordState] = useState({ busy: false, error: "", message: "" });
  async function changePassword(event) {
    event.preventDefault(); const form = event.currentTarget; const values = Object.fromEntries(new FormData(form));
    if (values.password !== values.confirmPassword) { setPasswordState({ busy: false, error: "The new passwords do not match.", message: "" }); return; }
    setPasswordState({ busy: true, error: "", message: "" });
    try { const result = await api.changePassword({ currentPassword: values.currentPassword, password: values.password }); form.reset(); setPasswordState({ busy: false, error: "", message: result.message }); }
    catch (error) { setPasswordState({ busy: false, error: error.message, message: "" }); }
  }
  return (
    <>
      <section className="account-card" aria-labelledby="details-heading">
        <h2 id="details-heading">Your details</h2>
        <dl className="account-details"><dt>Name</dt><dd>{user.name}</dd><dt>Email</dt><dd>{user.email}</dd></dl>
      </section>
      <section className="account-settings" aria-labelledby="password-heading">
        <h2 id="password-heading">Change password</h2>
        <form className="auth-form" onSubmit={changePassword}>
          <PasswordField label="Current password" name="currentPassword" autoComplete="current-password" required />
          <PasswordField label="New password" rules name="password" autoComplete="new-password" minLength={12} maxLength={200} pattern="(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}" title="Use 12 or more characters with uppercase and lowercase letters, a number, and a symbol." required />
          <PasswordField label="Confirm new password" name="confirmPassword" autoComplete="new-password" minLength={12} maxLength={200} required />
          {passwordState.error && <p className="form-error" role="alert">{passwordState.error}</p>}
          {passwordState.message && <p className="form-ok" role="status">{passwordState.message}</p>}
          <button className="button button-dark" disabled={passwordState.busy} aria-busy={passwordState.busy}>{passwordState.busy ? "Saving…" : "Update password"}</button>
        </form>
      </section>
      <DeleteAccount user={user} onDeleted={onDeleted} />
    </>
  );
}

export function MemberAccount({ user, section = "overview", route = "", onDeleted = () => {}, search = "", billingOn = false, onPlanChange = () => {}, saved, savedError = "", savedLoading = false, onUnsave, onOpen, onHome, onSignOut }) {
  const [membership, setMembership] = useState({ data: null, error: "" });
  const [invoices, setInvoices] = useState([]);
  const [reload, setReload] = useState(0);
  const params = new URLSearchParams(search);
  const shortlistId = route.match(/^\/account\/shortlists\/(\d+)/)?.[1] || null;
  const title = ACCOUNT_SECTIONS.find(([key]) => key === section)?.[2] || "Overview";
  useEffect(() => { document.title = `${section === "overview" ? "My account" : title} · FindIt HTX`; }, [section, title]);
  useEffect(() => {
    let live = true;
    api.account().then((r) => { if (live) { setMembership({ data: r.membership, error: "" }); setInvoices(r.invoices || []); } })
      .catch((e) => live && setMembership({ data: null, error: e.message }));
    return () => { live = false; };
  }, [user.id, reload]);
  const planChanged = () => { setReload((n) => n + 1); onPlanChange(); };
  const savedCount = saved.properties.length + saved.locators.length;
  return (
    <main className="account-page">
      <header className="workspace-header">
        <Brand onHome={onHome} />
        <nav className="workspace-nav" aria-label="Site">
          {isStaff(user.role) && <button className="workspace-back" onClick={() => onOpen("/staff")}>Staff console</button>}
          <button className="workspace-back" onClick={() => onOpen("/apartments")}>Apartments</button>
          <button className="workspace-back" onClick={() => onOpen("/locators")}>Locators</button>
          <button className="workspace-back" onClick={onSignOut}><LogOut size={15} /> Sign out</button>
        </nav>
      </header>
      <section className="account-main">
        <h1>Hi, {user.name.split(" ")[0]}.</h1>
        <p className="account-sub">Signed in as {user.email}</p>
        <nav className="account-tabs" aria-label="Your account">
          {ACCOUNT_SECTIONS.map(([key, path, label]) => (
            <Link key={key} href={path} aria-current={key === section ? "page" : undefined}>{label}</Link>
          ))}
        </nav>
        {section === "overview" && <OverviewSection user={user} membership={membership} savedCount={savedCount} savedLoading={savedLoading} onOpen={onOpen} />}
        {section === "saved" && <SavedSection saved={saved} savedError={savedError} savedLoading={savedLoading} onUnsave={onUnsave} onOpen={onOpen} />}
        {section === "membership" && <MembershipSection user={user} membership={membership} invoices={invoices} billingOn={billingOn} params={params} onPlanChange={planChanged} />}
        {section === "searches" && <SearchesSection />}
        {section === "shortlists" && (shortlistId ? <ShortlistDetail id={shortlistId} /> : <ShortlistsSection />)}
        {section === "recent" && <RecentSection />}
        {section === "settings" && <SettingsSection user={user} onDeleted={onDeleted} />}
      </section>
    </main>
  );
}
