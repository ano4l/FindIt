import React, { useEffect, useState } from "react";
import { ArrowRight, Bookmark, Building2, Check, ChevronDown, Compass, Flag, Handshake, MapPin, Search, ShieldCheck, Users } from "lucide-react";
import { CONTACT_TOPICS, NEIGHBORHOODS } from "../shared/catalog.js";
import { api } from "./api.js";
import { Link, usePageTitle } from "./ui.jsx";
import { FeaturedApartments } from "./properties.jsx";
import { LocatorCard, LocatorSearchForm } from "./locators.jsx";

/* --------------------------------------------------------------- Home */
// Most visitors come to FindIt to find an apartment locator, so the page leads with the locator search
// and directory; the apartment catalogue follows for renters who'd rather look on their own.
export function HomePage({ isSaved, onSave, isLocatorSaved, onSaveLocator }) {
  usePageTitle("");
  const [locators, setLocators] = useState({ status: "loading", items: [], choices: null });
  useEffect(() => { api.locators({}).then((r) => setLocators({ status: "ready", items: r.locators.slice(0, 6), choices: r.choices || null })).catch(() => setLocators({ status: "error", items: [], choices: null })); }, []);
  return (
    <main>
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-image" /><div className="hero-overlay" />
        <div className="hero-content page-shell"><div className="hero-copy">
          <div className="eyebrow eyebrow-light">HOUSTON APARTMENT LOCATORS · PRIVATE BETA</div>
          <h1 id="hero-title">Find a Houston apartment locator.<br /><em>Local help, usually free.</em></h1>
          <p>Tell us where you want to live. Compare locators by the neighborhoods they cover, their specialties and the languages they speak, then get in touch directly.</p>
        </div></div>
      </section>
      <section className="search-wrap page-shell" aria-label="Find a locator"><LocatorSearchForm choices={locators.choices} /></section>
      <section className="trust-band"><div className="page-shell trust-inner"><div className="trust-points">
        <div><MapPin /><span><strong>Matched to your area</strong><small>Search by neighborhood, ZIP code and specialty</small></span></div>
        <div><Handshake /><span><strong>Usually free to renters</strong><small>Locators are typically paid by the property</small></span></div>
        <div><ShieldCheck /><span><strong>Clear, dated profiles</strong><small>Each shows its source and last update</small></span></div>
      </div></div></section>

      <section className="directory page-shell">
        <div className="section-heading"><div><div className="eyebrow">MEET YOUR LOCAL EXPERTS</div><h2>Locators who know <em>Houston.</em></h2></div>
          <Link className="text-link" href="/locators">All locators <ArrowRight size={14} /></Link></div>
        {locators.status === "error" ? <p className="empty-state" role="alert">The locator directory is unavailable right now.</p>
          : locators.items.length ? <div className="locator-grid">{locators.items.map((l) => <LocatorCard key={l.id} locator={l} saved={isLocatorSaved(l.id)} onSave={onSaveLocator} />)}</div>
          : <p className="empty-state">{locators.status === "loading" ? "Loading locators…" : "No locators are listed yet."}</p>}
        <div className="neighborhood-links" aria-label="Find a locator by neighborhood">
          <span>Find a locator in:</span>
          {NEIGHBORHOODS.map((n) => <Link key={n} className="chip" href={`/locators?q=${encodeURIComponent(n)}`}>{n}</Link>)}
        </div>
      </section>

      <section className="how-strip"><div className="page-shell">
        <div className="eyebrow">HOW FINDIT WORKS</div>
        <div className="how-grid">
          <div><Search /><h3>Search your area</h3><p>Enter a neighborhood, city or ZIP code, and narrow the list by specialty or language.</p></div>
          <div><Users /><h3>Compare locators</h3><p>See the areas each one covers, their specialties, experience and typical response time.</p></div>
          <div><Handshake /><h3>Get in touch</h3><p>Contact a locator directly, or ask us to put you in touch. They’ll line up apartments that fit.</p></div>
          <div><Bookmark /><h3>Save favourites</h3><p>Create a free account to keep the locators and apartments you like.</p></div>
        </div>
      </div></section>

      <section className="directory page-shell">
        <div className="section-heading"><div><div className="eyebrow">PREFER TO LOOK ON YOUR OWN?</div><h2>Browse Houston <em>apartments.</em></h2></div>
          <Link className="text-link" href="/apartments">Browse all apartments <ArrowRight size={14} /></Link></div>
        <FeaturedApartments isSaved={isSaved} onSave={onSave} />
        <div className="partner-band">
          <div><Users /><div><strong>Apartment locator or realtor?</strong><p>Be found by renters in the areas you know.</p></div><Link className="button" href="/for-locators">For locators</Link></div>
          <div><Building2 /><div><strong>Own or manage apartments?</strong><p>Get your availability in front of Houston renters.</p></div><Link className="button" href="/for-owners">For owners &amp; managers</Link></div>
        </div>
      </section>
    </main>
  );
}

/* --------------------------------------------------------- Info pages */
function InfoPage({ eyebrow = "FINDIT HTX", title, intro, children }) {
  usePageTitle(title);
  return (
    <main className="page-shell route-page info-page">
      <div className="eyebrow">{eyebrow}</div>
      <h1>{title}</h1>
      {intro && <p className="lede">{intro}</p>}
      {children}
    </main>
  );
}
// Each question opens and closes on its own; <details> gives keyboard and screen-reader support for free.
const Faq = ({ items }) => <div className="faq-list info-faq">{items.map(([q, a]) => <details key={q}><summary>{q}<ChevronDown className="faq-chevron" size={18} aria-hidden="true" /></summary><p>{a}</p></details>)}</div>;

export function HowItWorksPage() {
  return (
    <InfoPage eyebrow="HOW IT WORKS" title="How FindIt works" intro="FindIt helps Houston renters find an apartment locator who knows the areas they’re considering, and shows the apartments those locators can help with. Every profile and listing says where its information came from and how current it is.">
      <ol className="steps-list">
        <li><Search /><div><h2>1. Search for a locator</h2><p>Enter the neighborhood, city or ZIP code you’re considering. Narrow the list by specialty, such as relocation, luxury or student housing, or by the languages a locator speaks.</p></div></li>
        <li><Users /><div><h2>2. Compare profiles</h2><p>Each profile shows the areas and ZIP codes a locator covers, their specialties, languages, experience and typical response time, with its source and when it was last updated. If a detail hasn’t been provided, we say so instead of guessing.</p></div></li>
        <li><Handshake /><div><h2>3. Get in touch</h2><p>Call or email the locator directly, or ask our team to put you in touch. A locator compares buildings, specials and move-in dates for you, and can set up tours.</p></div></li>
        <li><Building2 /><div><h2>4. Browse apartments too</h2><p>Prefer to look yourself? Search apartments by rent, bedrooms, move-in date, pets and amenities. Every listing shows its availability, where the information came from and when it was last checked; listings that haven’t been checked in {14} days are flagged.</p></div></li>
        <li><Bookmark /><div><h2>5. Save your favourites</h2><p>Create a free account to keep the locators and apartments you like and come back to them on any device.</p></div></li>
        <li><Flag /><div><h2>Spot something wrong?</h2><p>Use “Report a problem” on any profile or listing. Our team reviews every report and corrects or hides inaccurate information.</p></div></li>
      </ol>
      <h2 className="info-subhead">Questions</h2>
      <Faq items={[
        ["What’s an apartment locator?", "A licensed professional who helps renters find apartments. Locators know which buildings have openings and current specials, and they can arrange tours for you."],
        ["Do I pay the locator?", "Usually not. Most locators are paid a commission by the apartment community when you sign a lease. Ask the locator to confirm before you start."],
        ["Is FindIt free?", "For renters, yes: finding a locator, browsing apartments and saving a few favourites are free. Paid memberships add tools for frequent users and professionals, such as saved searches, email alerts and shortlists."],
        ["Does FindIt guarantee an apartment is available?", "No. Availability changes quickly. We show the status we were given and when it was last checked, and we flag listings that may be out of date. Always confirm with the property or your locator."],
        ["Can I apply, sign a lease or pay rent on FindIt?", "No. FindIt helps you find a locator and discover apartments. Applications, leases and payments are handled directly by the property."],
        ["Which areas do you cover?", "Houston and nearby cities, including The Heights, Montrose, Midtown, Downtown, the Galleria, the Medical Center, The Woodlands, Katy and Sugar Land."],
      ]} />
      <p><Link className="button button-dark" href="/locators">Find a locator <ArrowRight size={15} /></Link></p>
    </InfoPage>
  );
}

export function ForOwnersPage() {
  return (
    <InfoPage eyebrow="FOR OWNERS & MANAGERS" title="Put your availability in front of Houston renters" intro="FindIt lists rental apartments with clear, current information. Property owners and management companies can keep their own listings up to date with a free provider account.">
      <p><Link className="button button-dark" href="/providers/apply">Apply for a provider account <ArrowRight size={15} /></Link></p>
      <div className="info-columns">
        <section><h2>What we list</h2><ul className="check-points">
          <li><Check size={15} /> Floor plans with beds, baths, size and rent ranges</li>
          <li><Check size={15} /> Availability status and move-in dates</li>
          <li><Check size={15} /> Photos, amenities, parking and pet policy</li>
          <li><Check size={15} /> Current incentives and lease terms</li>
          <li><Check size={15} /> Your leasing contact details and tour link</li>
        </ul></section>
        <section><h2>How to get listed</h2><ol className="numbered">
          <li>Apply for a provider account and tell us which properties you manage.</li>
          <li>We check the application, usually within two working days.</li>
          <li>Add your listings, or ask to manage ones already on FindIt. We check new listings before they’re published.</li>
          <li>Update availability and rents whenever they change — they go live at once, and renters see the date.</li>
        </ol></section>
      </div>
      <section className="info-callout"><h2>Accuracy matters</h2><p>Every listing shows when its availability was last checked and where the information came from. Listings that go unchecked for two weeks are flagged to renters and to our team. Renters can report problems, and we follow up on every report.</p></section>
      <p className="muted">Provider accounts are free. You need the owner’s permission to list a property and its photos. Prefer us to handle it? Send the details and we’ll prepare the listing with you.</p>
      <p><Link className="button" href="/contact?topic=List%20or%20update%20a%20property">Contact us about a listing <ArrowRight size={15} /></Link></p>
    </InfoPage>
  );
}

export function ForLocatorsPage() {
  return (
    <InfoPage eyebrow="FOR LOCATORS & REALTORS" title="Be found by renters in the areas you know" intro="Finding a locator is the main reason renters come to FindIt. Your profile appears in the directory, in searches for the areas, specialties and languages you cover, and on the apartments you work with.">
      <div className="info-columns">
        <section><h2>Your profile includes</h2><ul className="check-points">
          <li><Check size={15} /> Service areas, ZIP codes and specialties</li>
          <li><Check size={15} /> Languages, experience and typical response time</li>
          <li><Check size={15} /> Contact details and a link to your own listings</li>
          <li><Check size={15} /> A “Prefer expert help?” link on apartments you work with</li>
        </ul></section>
        <section><h2>How it works in the beta</h2><p>Our team creates and maintains locator profiles from information you provide and approve. Renters can save your profile and report anything that looks wrong; every profile shows its source and last-updated date.</p>
          <p className="muted">Self-service profile editing is planned for a later release.</p></section>
      </div>
      <p><Link className="button button-dark" href="/contact?topic=Locator%20profile">Ask about a locator profile <ArrowRight size={15} /></Link></p>
    </InfoPage>
  );
}

export function ContactPage({ search }) {
  const query = new URLSearchParams(search);
  const initialTopic = query.get("topic");
  // From "Ask FindIt to put you in touch" on a locator profile: the message starts with who it's about.
  const aboutLocator = (query.get("locator") || "").trim().slice(0, 80);
  const [state, setState] = useState({ busy: false, error: "", message: "" });
  async function submit(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    setState({ busy: true, error: "", message: "" });
    try { const r = await api.contact(data); form.reset(); setState({ busy: false, error: "", message: r.message }); }
    catch (error) { setState({ busy: false, error: error.message, message: "" }); }
  }
  return (
    <InfoPage eyebrow="CONTACT" title="Contact FindIt" intro="Want help finding a locator, or have a question about your account, a listing, or getting your property or locator profile on FindIt? Send our team a message. To correct a specific listing, you can also use “Report a problem” on that page.">
      <form className="contact-form" onSubmit={submit}>
        <label>Your name<input name="name" autoComplete="name" minLength="2" maxLength="80" required /></label>
        <label>Email address<input name="email" type="email" autoComplete="email" maxLength="320" required /></label>
        <label>Topic<select name="topic" defaultValue={CONTACT_TOPICS.includes(initialTopic) ? initialTopic : CONTACT_TOPICS[0]}>{CONTACT_TOPICS.map((t) => <option key={t}>{t}</option>)}</select></label>
        <label>How can we help?<textarea name="message" rows="5" minLength="10" maxLength="2000" required defaultValue={aboutLocator ? `I’d like to get in touch with ${aboutLocator} about finding an apartment. ` : ""} /></label>
        {state.error && <p className="form-error" role="alert">{state.error}</p>}
        {state.message && <p className="form-ok" role="status">{state.message}</p>}
        <button className="button button-dark" disabled={state.busy} aria-busy={state.busy}>{state.busy ? "Sending…" : "Send message"} <ArrowRight size={15} /></button>
      </form>
    </InfoPage>
  );
}

// DRAFT POLICIES: written to match how the site works, for the FindIt business and its lawyer to review
// and approve before the public launch (see docs/launch-checklist.md). Update POLICY_DATE when they change.
const POLICY_DATE = "December 1, 2026";

export function PrivacyPage() {
  return (
    <InfoPage eyebrow="PRIVACY" title="Privacy policy" intro={`How FindIt HTX handles your information. Last updated ${POLICY_DATE}.`}>
      <div className="prose">
        <h2>What we keep</h2>
        <p><strong>Your account:</strong> your name, email address, a secure hash of your password (never the password itself), your plan, and when you last signed in.</p>
        <p><strong>What you save:</strong> saved apartments and locators, saved searches and their alert settings, shortlists with your notes, share links you create and how often they were opened, and the last 50 listings you opened while signed in.</p>
        <p><strong>Assistant chats:</strong> your messages to the FindIt assistant and its answers, kept for 7 days after your last message so a conversation can continue, then deleted. We also count messages each month for plan limits.</p>
        <p><strong>Payments:</strong> card details go straight to Stripe, our payment provider; FindIt never sees or stores your card number. We keep your Stripe customer reference, your subscription’s status and renewal date, and the amounts of your invoices.</p>
        <p><strong>Provider accounts:</strong> company details, your role, the properties you say you manage, and the listings, photos and changes you send us.</p>
        <p><strong>Other things you send us:</strong> reports about listings (with your account email if you were signed in) and contact-form messages.</p>
        <p><strong>Technical records:</strong> to stop abuse we briefly record network addresses with request counts; these are cleared within a day. Our hosting provider keeps standard server logs.</p>
        <h2>How we use it</h2>
        <p>To run your account and the features you use: saving, searches and alerts, shortlists and sharing, the map, the assistant, billing, and the provider portal. To keep listings accurate, respond to reports and messages, and protect the site. We don’t sell your information and we don’t use advertising trackers.</p>
        <h2>Who processes it for us</h2>
        <p>Service providers that run parts of FindIt, each only for that purpose: <strong>Vercel</strong> (hosting), <strong>Supabase</strong> (database, photo and backup storage), <strong>Stripe</strong> (payments and receipts), <strong>Resend</strong> (email), <strong>Anthropic</strong> (the assistant: your messages and the listing information it looks up are sent to Anthropic’s Claude service to write an answer), and the map tile provider (<strong>OpenFreeMap</strong> or <strong>MapTiler</strong>), which sees your network address when your browser loads map images. Listing addresses (not your information) are sent to the <strong>US Census Bureau</strong> geocoder to place listings on the map.</p>
        <h2>Sharing you choose</h2>
        <p>A shortlist share link shows that shortlist’s listings, your first name and, if you choose, your notes for sharing, to anyone who has the link, until it expires or you turn it off. Private notes are never shared. When you contact a property or locator, you do so directly; we don’t pass your details to them.</p>
        <h2>How long we keep it</h2>
        <p>Sign-in sessions last up to 14 days. Assistant chats are deleted 7 days after your last message. Recently viewed keeps your last 50 listings. When you delete your account, your account and everything saved in it are deleted straight away; daily backups that may still contain it are replaced within about 30 days. Payment records are kept as long as the law requires for tax and accounting.</p>
        <h2>Your choices</h2>
        <p>Change your details and password, or delete your account, under Account → Settings. Turn email alerts off for one search or all of them from any alert email or under Account → Searches. Clear your recently viewed list at any time. To ask what we hold about you, or for anything else, <Link className="text-link" href="/contact?topic=Account%20help">contact us</Link>.</p>
        <h2>Security</h2>
        <p>Passwords are stored as salted hashes; sign-in, email and share-link tokens are stored only as hashes and expire. Connections are encrypted. Staff access is limited to staff accounts, and staff actions are logged.</p>
        <h2>Children</h2>
        <p>FindIt is for adults looking for housing and isn’t meant for anyone under 18.</p>
        <h2>Changes</h2>
        <p>If we change this policy in a way that matters, we’ll say so on the site and, for account holders, by email.</p>
      </div>
    </InfoPage>
  );
}

export function TermsPage() {
  return (
    <InfoPage eyebrow="TERMS" title="Terms of use" intro={`The terms for using FindIt HTX, including paid memberships and provider accounts. Last updated ${POLICY_DATE}.`}>
      <div className="prose">
        <h2>What FindIt is</h2>
        <p>FindIt helps people find rental apartments and apartment locators in the Houston area. FindIt doesn’t take rental applications, sign leases, collect rent or deposits, or act as anyone’s agent.</p>
        <h2>Listing information</h2>
        <p>Listing details come from properties, providers and partners, and are checked by our team. Prices, availability and incentives change often and may be incomplete or out of date. Each listing shows its source and when its availability was last checked. Always confirm details directly with the property before you visit, apply or pay anything.</p>
        <h2>Your account</h2>
        <p>Keep your password private; you’re responsible for what happens under your account. One person per account. We may suspend accounts that break these terms or put others at risk.</p>
        <h2 id="membership">Memberships and billing</h2>
        <p>Paid plans are billed once a year, in advance, by card through Stripe, and <strong>renew automatically</strong> each year until you cancel. You can cancel at any time under Account → Membership → Manage billing; your plan stays active until the end of the year you’ve paid for, then your account moves to the Free plan. Moving to a higher plan takes effect straight away and is charged for the rest of your current year; moving to a lower plan takes effect at your next renewal. If a renewal payment fails we’ll try again for a short time while your plan continues; if it still fails, the account moves to the Free plan. Payments aren’t refundable except where the law requires, though we may refund at our discretion. Prices may change, with at least 30 days’ notice before your next renewal. Team and Enterprise plans are arranged and invoiced directly with our team.</p>
        <p>If your plan changes, nothing you’ve saved is deleted. Anything over your new plan’s limits stays visible but read-only (for example, alerts for extra saved searches pause) until you upgrade or remove some.</p>
        <h2>Shortlists and share links</h2>
        <p>Anyone with a share link can see that shortlist until the link expires or you turn it off, so share links only with people you choose. Notes you add for sharing are visible through links that include notes; private notes never are.</p>
        <h2>The FindIt assistant</h2>
        <p>The assistant is automated. It searches FindIt’s listings and can make mistakes; it can’t check whether a unit is still available, negotiate on your behalf, or give legal or financial advice. Confirm anything important with the property. Don’t share sensitive personal information in chats. Monthly message limits depend on your plan.</p>
        <h2>Email alerts</h2>
        <p>Alerts are sent for saved searches you turn them on for, at most daily (or more often on plans that include it). Every alert email has a link to stop it.</p>
        <h2 id="providers">Provider accounts</h2>
        <p>Property owners and management companies may apply for a free provider account. By using one you confirm that you’re authorised to list and update each property; that what you publish is accurate and kept current; that you have the right to publish every photo and description you upload and that FindIt may display them; and that your listings comply with fair housing law. Availability and rent changes may go live straight away; other changes are reviewed first. We may edit, hide or remove listings and suspend provider accounts, for example after reports of inaccurate information.</p>
        <h2 id="fair-housing">Fair housing</h2>
        <p>FindIt supports the federal Fair Housing Act and Texas fair housing law. We don’t permit listings, searches, messages or other use of FindIt that discriminates, or shows a preference, based on race, color, religion, sex, disability, familial status or national origin. <strong>Equal Housing Opportunity.</strong></p>
        <h2>Using FindIt fairly</h2>
        <p>Don’t copy or scrape listings in bulk, interfere with the site, try to reach other people’s accounts, post false reports, or use FindIt to send spam or harass anyone.</p>
        <h2>Third-party sites</h2>
        <p>Links to property websites, tour booking pages and locators’ own listings open sites we don’t control.</p>
        <h2>Reporting problems</h2>
        <p>If something looks wrong, use “Report a problem” on the listing. Our team reviews every report and may correct, hide or remove information. For photo or content takedown requests, <Link className="text-link" href="/contact?topic=Report%20a%20correction">contact us</Link>.</p>
        <h2>Our responsibility</h2>
        <p>FindIt is provided as it is. To the extent the law allows, we aren’t responsible for decisions made using listing information, for the conduct of properties, providers or locators, or for losses from the site being unavailable.</p>
        <h2>Changes and contact</h2>
        <p>We may update these terms; we’ll give notice on the site and, for account holders, by email before significant changes take effect. These terms are governed by the laws of Texas. Questions: <Link className="text-link" href="/contact">contact us</Link>.</p>
      </div>
    </InfoPage>
  );
}

export function NotFoundPage() {
  usePageTitle("Page not found");
  return (
    <main className="page-shell route-page empty-state">
      <span className="empty-icon" aria-hidden="true"><Compass size={22} /></span>
      <h1>We couldn’t find that page</h1>
      <p>Check the address, or start a new apartment search.</p>
      <Link className="button button-dark" href="/apartments">Search apartments</Link>
    </main>
  );
}
