import React, { useState } from "react";
import { ArrowRight, Check, ChevronDown, Minus } from "lucide-react";
import { BENEFITS, PLANS, PLAN_CODES, benefitText } from "../shared/plans.js";
import { isStaff } from "../shared/catalog.js";
import { api } from "./api.js";
import { Link, usePageRestored, usePageTitle } from "./ui.jsx";

// The plans people can buy online, in the order the cards show them, and the ones arranged with staff.
const SELF_SERVE = PLAN_CODES.filter((c) => PLANS[c].sale !== "contact");
const CONTACT = PLAN_CODES.filter((c) => PLANS[c].sale === "contact");
// The comparison table rows, in the order a member cares about them.
const ROWS = ["favourites", "savedSearches", "alerts", "shortlists", "shareLinks", "map", "assistantMessages", "seats"];
const HIGHLIGHTS = {
  free: ["Search every listing with all filters", "Save up to 10 apartments and locators", "Try the assistant"],
  starter: ["Saved searches with daily email alerts", "Shortlists for your own search", "Map view of results"],
  professional: ["Unlimited saved places", "20 shortlists you can share with clients", "15 saved searches with alerts"],
  power: ["Unlimited shortlists and sharing", "50 saved searches, daily or instant alerts", "1,000 assistant messages a month"],
};

export const perMonth = (yearly) => `about $${Math.round(yearly / 12)} a month`;
export const price = (yearly) => `$${yearly.toLocaleString("en-US")}`;
// Where "Choose <plan>" goes for someone who isn't signed in: create an account, then straight on to payment.
export const joinPath = (code) => `/signup?next=${encodeURIComponent(`/account/membership?plan=${code}`)}`;

// Sends a signed-in member to Stripe Checkout for a plan. Returns an error message, or nothing while
// the browser moves on to Stripe.
export async function startCheckout(code) {
  try { const { url } = await api.billing.checkout(code); window.location.assign(url); return ""; }
  catch (e) { return e.message; }
}
export async function openBillingPortal() {
  try { const { url } = await api.billing.portal(); window.location.assign(url); return ""; }
  catch (e) { return e.message; }
}

function PlanButton({ code, user, membership, billingOn, busy, onChoose }) {
  const plan = PLANS[code];
  const current = membership?.plan === code;
  const paying = membership?.subscription && !membership.subscription.endedAt;
  if (code === "free") {
    return user ? <span className="plan-current">{current ? "Your plan" : "Included with every account"}</span>
      : <Link className="button" href="/signup">Create a free account</Link>;
  }
  if (current) return <span className="plan-current"><Check size={15} /> Your plan</span>;
  if (!billingOn) return <span className="plan-current muted">Available at launch</span>;
  if (!user) return <Link className="button button-dark" href={joinPath(code)}>Choose {plan.name} <ArrowRight size={15} /></Link>;
  if (isStaff(user.role)) return <span className="plan-current muted">Staff accounts have every feature</span>;
  if (paying) return <button className="button" onClick={() => onChoose("portal")} disabled={busy}>Switch in billing</button>;
  return <button className="button button-dark" onClick={() => onChoose(code)} disabled={busy} aria-busy={busy === code}>{busy === code ? "Opening checkout…" : `Choose ${plan.name}`} <ArrowRight size={15} /></button>;
}

export function PricingPage({ user, membership, billingOn, search }) {
  usePageTitle("Pricing");
  const params = new URLSearchParams(search);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  usePageRestored(() => setBusy(""));
  const choose = async (code) => {
    setBusy(code); setError("");
    const problem = code === "portal" ? await openBillingPortal() : await startCheckout(code);
    if (problem) { setError(problem); setBusy(""); }
  };
  return (
    <main className="page-shell route-page info-page pricing-page">
      <div className="eyebrow">PRICING</div>
      <h1>Plans for every kind of apartment search</h1>
      <p className="lede">Search and listing pages are free for everyone. Membership adds the tools for working through a search: saved searches and alerts, shortlists you can share, the map and the assistant. Plans are billed once a year and you can cancel at any time.</p>
      {!billingOn && <p className="info-callout pricing-note"><strong>Free during the private beta.</strong> Every feature is open to every account while we test. Online payment starts at launch; the prices below are our proposed launch prices and may still change.</p>}
      {params.get("checkout") === "cancelled" && <p className="form-ok" role="status">Checkout was cancelled and you haven’t been charged. Pick a plan whenever you’re ready.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}

      <div className="plan-grid">
        {SELF_SERVE.map((code) => {
          const plan = PLANS[code];
          return (
            <section key={code} className={`plan-option${code === "professional" ? " is-featured" : ""}${membership?.plan === code ? " is-current" : ""}`} aria-labelledby={`plan-${code}`}>
              {code === "professional" && <span className="price-tag">For working professionals</span>}
              <h2 id={`plan-${code}`}>{plan.name}</h2>
              <p className="plan-audience">{plan.audience}</p>
              <p className="plan-price">{plan.price ? <>{price(plan.price)}<small> /year</small></> : "$0"}</p>
              <p className="plan-month">{plan.price ? perMonth(plan.price) : "No card needed"}</p>
              <ul className="check-points">{HIGHLIGHTS[code].map((h) => <li key={h}><Check size={15} /> {h}</li>)}</ul>
              <PlanButton code={code} user={user} membership={membership} billingOn={billingOn} busy={busy} onChoose={choose} />
            </section>
          );
        })}
      </div>

      <div className="plan-contact">
        {CONTACT.map((code) => (
          <section key={code} aria-labelledby={`plan-${code}`}>
            <h2 id={`plan-${code}`}>{PLANS[code].name}</h2>
            <p className="plan-audience">{PLANS[code].audience}. Up to {PLANS[code].benefits.seats} accounts, each with the full Power User toolkit.</p>
            <p className="plan-price small">{price(PLANS[code].price)}<small> /year</small></p>
            {membership?.plan === code ? <span className="plan-current"><Check size={15} /> Your plan</span>
              : <Link className="button" href={`/contact?topic=${encodeURIComponent("Team or Enterprise plan")}`}>Talk to us <ArrowRight size={15} /></Link>}
          </section>
        ))}
      </div>

      <h2 className="info-subhead">Compare plans</h2>
      <div className="table-wrap plan-compare-wrap">
        <table className="plan-compare">
          <caption className="visually-hidden">What each plan includes</caption>
          <thead><tr><th scope="col"><span className="visually-hidden">Feature</span></th>{PLAN_CODES.map((c) => <th key={c} scope="col">{PLANS[c].name}<small>{PLANS[c].price ? `${price(PLANS[c].price)}/yr` : "Free"}</small></th>)}</tr></thead>
          <tbody>
            {ROWS.map((key) => (
              <tr key={key}>
                <th scope="row">{BENEFITS[key].label}</th>
                {PLAN_CODES.map((c) => {
                  const text = benefitText(c, key);
                  return <td key={c}>{text === "Not included" ? <><Minus size={15} aria-hidden="true" /><span className="visually-hidden">Not included</span></> : text === "Included" ? <><Check size={15} aria-hidden="true" /><span className="visually-hidden">Included</span></> : text}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="info-subhead">Questions</h2>
      <div className="faq-list info-faq">
        {[
          ["How does billing work?", "Plans are paid once a year by card through Stripe, our payment provider. FindIt never sees or stores your card number. Your membership renews automatically each year until you cancel."],
          ["Can I cancel?", "Yes, any time, from Membership in your account. You keep your plan until the end of the year you’ve paid for, then move to the Free plan. Nothing you’ve saved is deleted."],
          ["Can I change plans?", "Yes. Moving up takes effect straight away and you pay the difference for the rest of the year. Moving down takes effect at your next renewal."],
          ["What happens if I go over a limit?", "Nothing is lost. You can still see and remove everything; you just can’t add more until you upgrade or tidy up."],
          ["How do Team and Enterprise plans work?", "Talk to us and we’ll set up an account for each person on your team and invoice you once a year. Shared team workspaces are on the way."],
        ].map(([q, a]) => <details key={q}><summary>{q}<ChevronDown className="faq-chevron" size={18} aria-hidden="true" /></summary><p>{a}</p></details>)}
      </div>
      <p><Link className="text-link" href="/contact?topic=Billing%20and%20membership">Questions about pricing? Contact us <ArrowRight size={14} /></Link></p>
    </main>
  );
}
