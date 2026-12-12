import React, { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, CloudOff, ExternalLink, Mail, MapPin, Phone, Search } from "lucide-react";
import { LOCATOR_HELP_TOPIC, LOCATOR_REPORT_REASONS, NEIGHBORHOODS } from "../shared/catalog.js";
import { api, formatDate, withQuery } from "./api.js";
import { EmptyState, Link, Photo, ReportForm, SaveButton, breakableEmail, go, usePageTitle } from "./ui.jsx";
import { PropertyCard } from "./properties.jsx";

// Used until the directory says which specialties its locators list (GET /api/locators → choices).
const SPECIALTIES = ["Luxury", "High-rises", "Relocation", "Student housing", "Corporate", "Pet friendly", "First-time renters", "New construction", "Medical professionals", "Families", "Short-term"];
// A value from the address stays selectable even if no locator lists it any more.
const withCurrent = (list, current) => (current && !list.some((x) => x.toLowerCase() === current.toLowerCase()) ? [current, ...list] : list);

// The main search on the site: on the home page and at the top of the directory.
export function LocatorSearchForm({ initial = "", initialSpecialty = "", initialLanguage = "", choices = null }) {
  const [q, setQ] = useState(initial); const [specialty, setSpecialty] = useState(initialSpecialty); const [language, setLanguage] = useState(initialLanguage);
  useEffect(() => { setQ(initial); setSpecialty(initialSpecialty); setLanguage(initialLanguage); }, [initial, initialSpecialty, initialLanguage]);
  const specialties = withCurrent(choices?.specialties?.length ? choices.specialties : SPECIALTIES, specialty);
  const languages = withCurrent(choices?.languages || [], language);
  return (
    <form className="search-panel locator-search-panel" role="search" aria-label="Find a locator" onSubmit={(e) => {
      e.preventDefault();
      const p = new URLSearchParams(window.location.pathname === "/locators" ? window.location.search : "");
      q.trim() ? p.set("q", q.trim()) : p.delete("q");
      specialty ? p.set("specialty", specialty) : p.delete("specialty");
      language ? p.set("language", language) : p.delete("language");
      go(withQuery("/locators", p));
    }}>
      <label className="search-field location-field"><span className="field-label">Where do you want to live?</span>
        <span className="input-wrap"><MapPin size={17} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="The Heights, Katy or 77380" list="locator-area-list" /></span>
      </label>
      <datalist id="locator-area-list">{NEIGHBORHOODS.map((n) => <option key={n} value={n} />)}</datalist>
      <label className="search-field"><span className="field-label">Specialty</span>
        <span className="select-wrap"><select value={specialty} onChange={(e) => setSpecialty(e.target.value)}><option value="">All specialties</option>{specialties.map((s) => <option key={s}>{s}</option>)}</select></span>
      </label>
      <label className="search-field"><span className="field-label">Language</span>
        <span className="select-wrap"><select value={language} onChange={(e) => setLanguage(e.target.value)}><option value="">Any language</option>{languages.map((s) => <option key={s}>{s}</option>)}</select></span>
      </label>
      <button className="button button-dark search-button" type="submit"><Search size={17} /> Find locators</button>
    </form>
  );
}

export function LocatorCard({ locator, saved, onSave }) {
  const href = `/locators/${encodeURIComponent(locator.id)}`;
  return (
    <article className="locator-card">
      <div className="card-photo-wrap">
        <Photo src={locator.image} alt={locator.name ? `${locator.name}` : "Locator"} className="card-photo" />
        <SaveButton saved={saved} onClick={() => onSave(locator)} label={locator.name} />
      </div>
      <div className="card-body">
        {locator.source === "Sample data" && <span className="sample-note">Sample profile</span>}
        <h3>{locator.name || "Name not provided"}</h3>
        <p className="company-name">{locator.company || "Company not provided"}</p>
        <div className="card-location"><MapPin size={14} /><span>{locator.serviceAreas?.slice(0, 3).join(", ") || locator.area || "Area not provided"}</span></div>
        <div className="tag-row">{(locator.tags || []).slice(0, 3).map((t) => <span className="tag" key={t}>{t}</span>)}</div>
        <p className="card-bio">{locator.about || "About information not provided."}</p>
        <Link className="button card-cta" href={href}>View profile <ArrowRight size={15} /></Link>
      </div>
    </article>
  );
}

export function LocatorsPage({ search, isSaved, onSave }) {
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const q = params.get("q") || "", specialty = params.get("specialty") || "", language = params.get("language") || "", sort = params.get("sort") || "";
  // `wider`: when nobody lists the place searched for by name, the locators who match everything else,
  // so a renter is never left at a dead end.
  const [state, setState] = useState({ status: "loading", items: [], wider: [], choices: null, error: "" });
  usePageTitle(q ? `Apartment locators for ${q}` : "Houston apartment locators");
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, status: "loading" }));
    (async () => {
      const r = await api.locators({ q, specialty, language, sort });
      const wider = !r.locators.length && q ? (await api.locators({ specialty, language, sort })).locators : [];
      if (live) setState({ status: "ready", items: r.locators, wider, choices: r.choices || null, error: "" });
    })().catch((e) => live && setState((s) => ({ ...s, status: "error", items: [], wider: [], error: e.message })));
    return () => { live = false; };
  }, [q, specialty, language, sort]);
  const count = state.items.length;
  return (
    <main className="directory page-shell route-page">
      <div className="section-heading"><div><div className="eyebrow">MEET YOUR LOCAL EXPERTS</div><h1>{q ? <>Apartment locators for <em>{q}</em></> : "Houston apartment locators"}</h1>
        <p className="lede">Locators know which buildings have openings, current specials and the trade-offs between neighborhoods. They’re usually paid by the property, so their help is typically free to renters.</p></div></div>
      <LocatorSearchForm initial={q} initialSpecialty={specialty} initialLanguage={language} choices={state.choices} />
      <div className="results-bar">
        <p className="results-count">{state.status === "ready" ? `${count} locator${count === 1 ? "" : "s"}${q && !count ? ` list “${q}”` : ""}` : ""}</p>
        <label className="sort-inline"><span>Sort by</span>
          <select value={sort} onChange={(e) => { const p = new URLSearchParams(search); e.target.value ? p.set("sort", e.target.value) : p.delete("sort"); go(withQuery("/locators", p), { keepScroll: true }); }}>
            <option value="">Recommended</option><option value="name">Name</option><option value="experience">Most experienced</option>
          </select>
        </label>
      </div>
      {state.status === "loading" ? <p role="status">Loading locators…</p>
        : state.status === "error" ? <EmptyState icon={<CloudOff size={22} />} title="Directory unavailable" action={<button className="button" onClick={() => window.location.reload()}>Try again</button>}>{state.error}</EmptyState>
        : count ? <div className="locator-grid">{state.items.map((l) => <LocatorCard key={l.id} locator={l} saved={isSaved(l.id)} onSave={onSave} />)}</div>
        : state.wider.length ? <>
          <p className="wider-note" role="status">No locator lists <strong>{q}</strong> by name yet. These Houston-area locators may still cover it, so it’s worth asking.</p>
          <div className="locator-grid">{state.wider.map((l) => <LocatorCard key={l.id} locator={l} saved={isSaved(l.id)} onSave={onSave} />)}</div>
        </>
        : <EmptyState title="No locators found" action={<Link className="button button-dark" href="/locators">Clear search</Link>}>Try a different neighborhood, ZIP code, specialty or language.</EmptyState>}
      <p className="directory-aside">Prefer to look on your own first? <Link className="text-link" href={q ? `/apartments?q=${encodeURIComponent(q)}` : "/apartments"}>Browse apartments{q ? ` in ${q}` : ""} <ArrowRight size={14} /></Link></p>
    </main>
  );
}

export function LocatorProfilePage({ id, isSaved, onSave, isPropertySaved, onSaveProperty }) {
  const [state, setState] = useState({ status: "loading" });
  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    api.locator(id).then((r) => live && setState({ status: "ready", ...r }))
      .catch((e) => live && setState({ status: e.status === 404 ? "missing" : "error", error: e.message }));
    return () => { live = false; };
  }, [id]);
  usePageTitle(state.locator?.name || "Locator profile");
  if (state.status === "loading") return <main className="page-shell route-page"><p role="status">Loading profile…</p></main>;
  if (state.status !== "ready") return (
    <main className="page-shell route-page">
      <EmptyState icon={state.status === "error" ? <CloudOff size={22} /> : undefined} title="This profile isn’t available" action={<Link className="button button-dark" href="/locators">Back to the directory</Link>}>
        {state.status === "error" ? state.error : "It may have been removed or the link may be incorrect."}
      </EmptyState>
    </main>
  );
  const { locator: profile, properties = [] } = state;
  const row = (label, value) => <p className="profile-row"><strong>{label}:</strong> <span>{value || "Not provided"}</span></p>;
  const firstName = (profile.name || "").split(" ")[0] || "this locator";
  const tel = (profile.contactPhone || "").replace(/[^\d+]/g, "");
  return (
    <main className="page-shell route-page">
      <article className="profile-page">
        <Link href="/locators" className="text-link back-link"><ArrowLeft size={14} /> Back to locators</Link>
        <div className="profile-page-grid">
          <Photo src={profile.image} alt={profile.name || "Locator profile"} className="profile-page-photo" />
          <div>
            <div className="eyebrow">HOUSTON APARTMENT LOCATOR</div>
            <div className="profile-title-row"><h1>{profile.name || "Name not provided"}</h1><SaveButton saved={isSaved(profile.id)} onClick={() => onSave(profile)} label={profile.name} className="button save-wide" /></div>
            {profile.source === "Sample data" && <p className="sample-banner">Sample profile for the FindIt beta. This is not a real person.</p>}
            <p className="company-name">{profile.company || "Company not provided"}</p>
            <p className="profile-about">{profile.about || "About information not provided."}</p>
            {/* Getting in touch is the point of the page, so it comes first. Without contact details on the
                profile, FindIt's team passes the message on (it arrives in the staff console's Messages). */}
            <div className="profile-actions">
              {profile.contactEmail && <a className="button button-dark" href={`mailto:${profile.contactEmail}?subject=${encodeURIComponent("Apartment search (via FindIt)")}`}><Mail size={15} /> Email {firstName}</a>}
              {tel && <a className={`button ${profile.contactEmail ? "" : "button-dark"}`} href={`tel:${tel}`}><Phone size={15} /> Call {profile.contactPhone}</a>}
              {!profile.contactEmail && !tel && <Link className="button button-dark" href={`/contact?topic=${encodeURIComponent(LOCATOR_HELP_TOPIC)}&locator=${encodeURIComponent(profile.name || "")}`}>Ask FindIt to put you in touch <ArrowRight size={15} /></Link>}
            </div>
            {row("Main area", profile.area)}
            {row("Travels", profile.radius)}
            {row("Areas served", profile.serviceAreas?.join(", "))}
            {row("ZIP codes", profile.zipCodes?.join(", "))}
            {row("Specialties", profile.tags?.join(", "))}
            {row("Languages", profile.languages?.join(", "))}
            {row("Experience", profile.years != null ? `${profile.years} year${profile.years === 1 ? "" : "s"}` : "")}
            {row("Typical response", profile.response)}
            <p className="profile-row profile-contact"><strong>Contact:</strong> <span>{profile.contactEmail || profile.contactPhone ? <>{profile.contactEmail && <a href={`mailto:${profile.contactEmail}`}>{breakableEmail(profile.contactEmail)}</a>}{profile.contactEmail && profile.contactPhone ? " · " : ""}{profile.contactPhone && <a href={`tel:${profile.contactPhone.replace(/[^\d+]/g, "")}`}>{profile.contactPhone}</a>}</> : "Not provided"}</span></p>
            <p className="provenance">Source: <strong>{profile.source || "Not stated"}</strong> · Last updated {formatDate(profile.lastUpdated)}</p>
            {profile.listingsUrl ? <a className="button" href={profile.listingsUrl} target="_blank" rel="noopener noreferrer">View their listings <ExternalLink size={15} /></a> : <p>Listings link: Not provided</p>}
            <ReportForm reasons={LOCATOR_REPORT_REASONS} onSubmit={(b) => api.report(profile.id, b)} label="Report a problem with this profile" />
          </div>
        </div>
        {properties.length > 0 && (
          <section className="profile-listings-section">
            <h2>Apartments {firstName} works with on FindIt</h2>
            <div className="prop-grid">{properties.map((p) => <PropertyCard key={p.id} property={p} saved={isPropertySaved(p.id)} onSave={onSaveProperty} />)}</div>
          </section>
        )}
      </article>
    </main>
  );
}
