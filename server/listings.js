// Apartment listings and locator profiles: how rows are shaped for the API, how staff input is validated,
// and how searches are run. Search runs in memory over published rows (see the README's Known limits).
import { clean, list, emailOk, urlOk, bad, j, nowIso } from "./http.js";
import { AMENITIES, AVAILABILITY, AVAILABILITY_RANK, PETS, isStale, planSummary } from "../shared/catalog.js";

/* ------------------------------------------------------------ Locators */
export const locatorOut = (r) => ({
  id: r.id, name: r.name, company: r.company, area: r.area, radius: r.radius, years: r.years,
  response: r.response, tags: j(r.tags), about: r.about, image: r.image,
  serviceAreas: j(r.service_areas), zipCodes: j(r.zip_codes), languages: j(r.languages),
  contactEmail: r.contact_email || "", contactPhone: r.contact_phone || "",
  rating: r.rating, reviews: r.reviews, featured: !!r.featured, fastResponse: !!r.fast_response,
  verified: !!r.verified, listingsUrl: r.listings_url, source: r.source, status: r.status,
  lastUpdated: r.updated_at,
});
export const locatorBrief = (r) => ({ id: r.id, name: r.name, company: r.company, image: r.image, serviceAreas: j(r.service_areas) });

export function parseLocator(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => !partial || body[k] !== undefined;
  const set = (k, v) => { if (has(k)) out[k] = v; };
  if (has("name")) { const name = clean(body.name, 120); if (!name) throw bad("Name is required."); out.name = name; }
  set("company", clean(body.company, 120));
  set("area", clean(body.area, 120));
  set("radius", clean(body.radius, 30));
  if (has("years")) {
    const y = body.years === "" || body.years == null ? null : Number(body.years);
    if (y !== null && (!Number.isInteger(y) || y < 0 || y > 80)) throw bad("Years of experience must be a whole number from 0 to 80.");
    out.years = y;
  }
  set("response", clean(body.response, 80));
  if (has("contactEmail")) {
    const email = clean(body.contactEmail, 320);
    if (email && !emailOk(email)) throw bad("Enter a valid contact email address.");
    out.contact_email = email;
  }
  if (has("contactPhone")) out.contact_phone = clean(body.contactPhone, 40);
  set("about", clean(body.about, 1200));
  if (has("tags")) out.tags = JSON.stringify(list(body.tags));
  if (has("serviceAreas")) out.service_areas = JSON.stringify(list(body.serviceAreas));
  if (has("languages")) out.languages = JSON.stringify(list(body.languages, 10, 30));
  if (has("zipCodes")) {
    const zips = list(body.zipCodes, 40, 10);
    if (zips.some((z) => !/^\d{5}$/.test(z))) throw bad("ZIP codes must be 5 digits, separated by commas.");
    out.zip_codes = JSON.stringify(zips);
  }
  if (has("image")) {
    const image = clean(body.image, 500);
    if (!urlOk(image, true)) throw bad("Photo must be an https link or an uploaded photo.");
    out.image = image;
  }
  if (has("listingsUrl")) {
    const url = clean(body.listingsUrl, 500);
    if (!urlOk(url)) throw bad("The listings link must be a full https address.");
    out.listings_url = url;
  }
  if (has("source")) out.source = clean(body.source, 120) || "Not stated";
  if (has("featured")) out.featured = !!body.featured;
  if (has("fastResponse")) out.fast_response = !!body.fastResponse;
  if (has("verified")) out.verified = !!body.verified;
  return out;
}

// Splits a location search into the words that must all appear. "Houston", "TX" and "Texas" are dropped
// because every record is in the Houston area, so "Montrose, Houston" and "Houston, TX 77008" both work.
export const searchTerms = (q) => clean(q, 100).toLowerCase().split(/[\s,]+/).filter((t) => t && !["houston", "tx", "texas"].includes(t));

export function searchLocators(rows, q) {
  const terms = searchTerms(q.q);
  const area = clean(q.area, 80), specialty = clean(q.specialty, 80), filter = clean(q.filter, 40), sort = clean(q.sort, 40);
  const language = clean(q.language, 40).toLowerCase();
  let out = rows.filter((l) => {
    if (language && !l.languages.some((x) => x.toLowerCase() === language)) return false;
    const hay = `${l.name} ${l.area} ${l.company} ${l.zipCodes.join(" ")} ${l.serviceAreas.join(" ")} ${l.tags.join(" ")}`.toLowerCase();
    const queryMatch = terms.every((t) => hay.includes(t));
    const areaMatch = !area || area === "All Houston areas" || l.serviceAreas.includes(area);
    const specialtyMatch = !specialty || specialty === "All specialties" || l.tags.some((t) => t.toLowerCase() === specialty.toLowerCase());
    const filterMatch = !filter || filter === "All locators" || filter === "No fee to you" ||
      (filter === "Fast response" && l.fastResponse) ||
      (filter === "Speaks Spanish" && l.languages.includes("Spanish")) ||
      (filter === "Top rated" && Number(l.rating) >= 4.9) ||
      l.tags.some((t) => t.toLowerCase() === filter.toLowerCase());
    return queryMatch && areaMatch && specialtyMatch && filterMatch;
  });
  if (filter === "Top rated" || sort === "Highest rated") out = [...out].sort((a, b) => Number(b.rating) - Number(a.rating));
  if (sort === "Most experienced" || sort === "experience") out = [...out].sort((a, b) => (b.years ?? -1) - (a.years ?? -1));
  if (sort === "name") out = [...out].sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

// The specialties and languages that published locators actually list, for the search form's choices,
// so a visitor is never offered one that finds nobody.
export function locatorChoices(rows) {
  const sorted = (values) => [...new Map(values.filter(Boolean).map((v) => [v.toLowerCase(), v])).values()].sort((a, b) => a.localeCompare(b));
  return { specialties: sorted(rows.flatMap((l) => l.tags)), languages: sorted(rows.flatMap((l) => l.languages)) };
}

/* ---------------------------------------------------------- Properties */
export const propertyOut = (r) => {
  const floorPlans = j(r.floor_plans);
  return {
    id: r.id, name: r.name, address: r.address, neighborhood: r.neighborhood, city: r.city, zip: r.zip,
    description: r.description, floorPlans, summary: planSummary(floorPlans),
    amenities: j(r.amenities), photos: j(r.photos), parking: r.parking, pets: r.pets, petDetails: r.pet_details,
    incentives: r.incentives, leaseTerms: r.lease_terms,
    contactName: r.contact_name, contactPhone: r.contact_phone, contactEmail: r.contact_email,
    websiteUrl: r.website_url, tourUrl: r.tour_url, locatorId: r.locator_id || "",
    availability: r.availability, availabilityNote: r.availability_note, availabilityCheckedAt: r.availability_checked_at,
    availabilityStale: isStale(r.availability_checked_at),
    source: r.source, featured: !!r.featured, status: r.status, lastUpdated: r.updated_at,
    location: r.lat != null && r.lng != null ? { lat: r.lat, lng: r.lng, source: r.geo_source } : null,
  };
};

const intOrNull = (v, label, min, max) => {
  if (v === "" || v == null) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
};
const dateOk = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

function parseFloorPlans(value) {
  if (!Array.isArray(value)) throw bad("Floor plans must be a list.");
  if (value.length > 30) throw bad("A listing can have at most 30 floor plans.");
  return value.map((p, i) => {
    const n = `Floor plan ${i + 1}`;
    const beds = intOrNull(p?.beds, `${n}: bedrooms`, 0, 10);
    if (beds === null) throw bad(`${n}: enter the number of bedrooms (0 for a studio).`);
    const baths = p?.baths === "" || p?.baths == null ? null : Number(p.baths);
    if (baths !== null && (!(baths >= 0.5 && baths <= 10) || (baths * 2) % 1 !== 0)) throw bad(`${n}: bathrooms must be between 0.5 and 10, in steps of 0.5.`);
    const rentMin = intOrNull(p?.rentMin, `${n}: lowest rent`, 100, 50000);
    let rentMax = intOrNull(p?.rentMax, `${n}: highest rent`, 100, 50000);
    if (rentMin !== null && rentMax !== null && rentMax < rentMin) throw bad(`${n}: the highest rent can't be below the lowest rent.`);
    if (rentMax === null) rentMax = rentMin;
    const availableFrom = clean(p?.availableFrom, 10);
    if (availableFrom && !dateOk(availableFrom)) throw bad(`${n}: the available-from date isn't valid.`);
    return {
      name: clean(p?.name, 60) || (beds === 0 ? "Studio" : `${beds} bedroom`),
      beds, baths, sqft: intOrNull(p?.sqft, `${n}: square feet`, 100, 20000),
      rentMin: rentMin ?? null, rentMax: rentMin === null && rentMax === null ? null : rentMax,
      availableFrom, units: intOrNull(p?.units, `${n}: available units`, 0, 2000),
    };
  });
}

// The linked locator is checked against the database by the route.
export function parseProperty(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => !partial || body[k] !== undefined;
  const text = (k, col, max) => { if (has(k)) out[col] = clean(body[k], max); };
  if (has("name")) { const name = clean(body.name, 120); if (!name) throw bad("Property name is required."); out.name = name; }
  text("address", "address", 160);
  text("neighborhood", "neighborhood", 80);
  if (has("city")) out.city = clean(body.city, 80) || "Houston";
  if (has("zip")) {
    const zip = clean(body.zip, 10);
    if (zip && !/^\d{5}$/.test(zip)) throw bad("ZIP code must be 5 digits.");
    out.zip = zip;
  }
  text("description", "description", 2000);
  if (has("floorPlans")) out.floor_plans = JSON.stringify(parseFloorPlans(body.floorPlans ?? []));
  if (has("amenities")) {
    const amenities = list(body.amenities, 40, 60);
    out.amenities = JSON.stringify([...new Set(amenities)]);
  }
  if (has("photos")) {
    const photos = list(body.photos, 12, 500);
    const badPhoto = photos.find((p) => !urlOk(p, true));
    if (badPhoto) throw bad("Photos must be uploaded files or full https links.");
    out.photos = JSON.stringify(photos);
  }
  text("parking", "parking", 300);
  if (has("pets")) {
    const pets = clean(body.pets, 20) || "unknown";
    if (!(pets in PETS)) throw bad("Choose a pet policy.");
    out.pets = pets;
  }
  text("petDetails", "pet_details", 300);
  text("incentives", "incentives", 300);
  text("leaseTerms", "lease_terms", 120);
  text("contactName", "contact_name", 120);
  text("contactPhone", "contact_phone", 40);
  if (has("contactEmail")) {
    const email = clean(body.contactEmail, 320);
    if (email && !emailOk(email)) throw bad("Enter a valid contact email address.");
    out.contact_email = email;
  }
  for (const [k, col, label] of [["websiteUrl", "website_url", "Website"], ["tourUrl", "tour_url", "Tour link"]]) {
    if (!has(k)) continue;
    const url = clean(body[k], 500);
    if (!urlOk(url)) throw bad(`${label} must be a full https address.`);
    out[col] = url;
  }
  if (has("locatorId")) {
    out.locator_id = clean(body.locatorId, 80) || null;
  }
  if (has("availability")) {
    const a = clean(body.availability, 20) || "unknown";
    if (!(a in AVAILABILITY)) throw bad("Choose an availability status.");
    out.availability = a;
  }
  text("availabilityNote", "availability_note", 300);
  if (has("source")) out.source = clean(body.source, 120) || "Not stated";
  if (has("featured")) out.featured = !!body.featured;
  return out;
}

const num = (v) => (v === undefined || v === "" || v === null || Number.isNaN(Number(v)) ? null : Number(v));

// Parses search filters from a query string. Unknown values are ignored rather than rejected.
export function propertyFilters(q) {
  const date = clean(q.moveIn, 10);
  const beds = num(q.beds);
  return {
    q: clean(q.q, 100).toLowerCase().replace(/,?\s*(tx|texas)$/, "").trim(),
    beds: beds !== null && Number.isInteger(beds) && beds >= 0 ? Math.min(beds, 3) : null,
    baths: num(q.baths),
    minRent: num(q.minRent),
    maxRent: num(q.maxRent),
    moveIn: dateOk(date) ? date : "",
    availability: ["available", "upcoming"].includes(q.availability) ? q.availability : "",
    amenities: list(q.amenities, 20, 60).filter((a) => AMENITIES.includes(a)),
    pets: ["dogs", "cats"].includes(q.pets) ? q.pets : "",
    sort: ["recommended", "price-asc", "price-desc", "updated", "size"].includes(q.sort) ? q.sort : "recommended",
  };
}

export function searchProperties(rows, f, today = nowIso().slice(0, 10)) {
  const terms = searchTerms(f.q);
  const planFilter = f.beds !== null || f.baths !== null || f.minRent !== null || f.maxRent !== null || !!f.moveIn;
  const planMatches = (p, availability) => {
    if (f.beds !== null && (f.beds >= 3 ? p.beds < 3 : p.beds !== f.beds)) return false;
    if (f.baths !== null && (p.baths ?? 0) < f.baths) return false;
    const low = p.rentMin ?? p.rentMax, high = p.rentMax ?? p.rentMin;
    if (f.minRent !== null && (high == null || high < f.minRent)) return false;
    if (f.maxRent !== null && (low == null || low > f.maxRent)) return false;
    if (f.moveIn) {
      if (availability !== "available" && availability !== "coming_soon") return false;
      if (p.units === 0) return false;
      const from = p.availableFrom || (availability === "available" ? today : "");
      if (!from || from > f.moveIn) return false;
    }
    return true;
  };
  const out = [];
  for (const p of rows) {
    if (terms.length) {
      const hay = `${p.name} ${p.address} ${p.neighborhood} ${p.city} ${p.zip}`.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) continue;
    }
    if (f.availability === "available" && p.availability !== "available") continue;
    if (f.availability === "upcoming" && !["available", "coming_soon"].includes(p.availability)) continue;
    if (f.amenities.length && !f.amenities.every((a) => p.amenities.includes(a))) continue;
    if (f.pets === "dogs" && p.pets !== "dogs-and-cats") continue;
    if (f.pets === "cats" && !["dogs-and-cats", "cats-only"].includes(p.pets)) continue;
    const matching = planFilter ? p.floorPlans.filter((plan) => planMatches(plan, p.availability)) : p.floorPlans;
    if (planFilter && !matching.length) continue;
    const rents = matching.map((x) => x.rentMin ?? x.rentMax).filter((n) => n != null);
    out.push({ ...p, match: planFilter ? { plans: matching.length, rentFrom: rents.length ? Math.min(...rents) : null } : null });
  }
  const fromPrice = (p) => p.match?.rentFrom ?? p.summary.rent?.[0] ?? null;
  // Listings without the number being sorted on go last, keeping their order among themselves.
  const byNullLast = (a, b, dir) => (a == null ? (b == null ? 0 : 1) : b == null ? -1 : (a - b) * dir);
  const sorters = {
    recommended: (a, b) => (b.featured - a.featured) || (AVAILABILITY_RANK[a.availability] - AVAILABILITY_RANK[b.availability]) || b.lastUpdated.localeCompare(a.lastUpdated),
    "price-asc": (a, b) => byNullLast(fromPrice(a), fromPrice(b), 1),
    "price-desc": (a, b) => byNullLast(fromPrice(a), fromPrice(b), -1),
    updated: (a, b) => (b.availabilityCheckedAt || "").localeCompare(a.availabilityCheckedAt || ""),
    size: (a, b) => byNullLast(a.summary.sqft?.[1], b.summary.sqft?.[1], -1),
  };
  return out.sort(sorters[f.sort] || sorters.recommended);
}

/* ------------------------------------------------------ Saved searches */
// Filters from a query string such as "?beds=2&maxRent=1800", cleaned the same way as the Apartments page.
export const filtersFromQuery = (query) => propertyFilters(Object.fromEntries(new URLSearchParams(String(query ?? "").replace(/^\?/, ""))));

// One canonical way to write a search, so the same filters always give the same saved search.
export function searchQuery(f) {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  for (const k of ["beds", "baths", "minRent", "maxRent"]) if (f[k] !== null) p.set(k, String(f[k]));
  if (f.moveIn) p.set("moveIn", f.moveIn);
  if (f.availability) p.set("availability", f.availability);
  if (f.amenities.length) p.set("amenities", [...new Set(f.amenities)].sort().join(","));
  if (f.pets) p.set("pets", f.pets);
  if (f.sort !== "recommended") p.set("sort", f.sort);
  return p.toString();
}

// A readable name for a search: "2 bd · Under $1,800 · Montrose".
const usd0 = (n) => `$${Number(n).toLocaleString("en-US")}`;
export function searchName(f) {
  const parts = [];
  if (f.beds !== null) parts.push(f.beds === 0 ? "Studio" : f.beds >= 3 ? "3+ bd" : `${f.beds} bd`);
  if (f.baths !== null) parts.push(`${f.baths}+ ba`);
  if (f.minRent !== null && f.maxRent !== null) parts.push(`${usd0(f.minRent)}–${usd0(f.maxRent)}`);
  else if (f.maxRent !== null) parts.push(`Under ${usd0(f.maxRent)}`);
  else if (f.minRent !== null) parts.push(`From ${usd0(f.minRent)}`);
  if (f.q) parts.push(f.q.replace(/\b[a-z]/g, (c) => c.toUpperCase()));
  if (f.moveIn) parts.push(`Move in by ${new Date(`${f.moveIn}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`);
  if (f.availability) parts.push(f.availability === "available" ? "Available now" : "Available now or soon");
  if (f.pets) parts.push(f.pets === "dogs" ? "Dogs OK" : "Cats OK");
  if (f.amenities.length) parts.push(f.amenities.length > 2 ? `${f.amenities.slice(0, 2).join(", ")} +${f.amenities.length - 2}` : f.amenities.join(", "));
  return (parts.length ? parts.join(" · ") : "All Houston apartments").slice(0, 80);
}

/* ------------------------------------------------------------- Uploads */
export function imageType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}
