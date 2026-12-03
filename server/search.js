// Apartment search run by the database.
//
// `searchProperties()` in listings.js searches rows already loaded into memory: fine for a handful of
// rows (alert matching, tests) but it meant every search loaded every published listing. The functions
// here do the same filtering and sorting in SQL and load only the page being shown, so search stays
// fast as the catalogue grows. server/search.test.js checks, on hundreds of random filter combinations,
// that both give the same listings in the same order; change the two together.
import { AVAILABILITY_RANK } from "../shared/catalog.js";
import { nowIso } from "./http.js";
import { propertyOut, searchProperties, searchTerms } from "./listings.js";

// One floor plan per row, with the numbers pulled out of the stored JSON.
// A value that isn't a plain number (which the site never writes) is read as "not provided". The pattern
// uses {0,1} instead of a question mark because db.js turns every question mark into a parameter.
const num = (key) => `case when e->>'${key}' ~ '^-{0,1}[0-9]+([.][0-9]+){0,1}$' then (e->>'${key}')::numeric end`;
const PLANS = `select ${num("beds")} as beds, ${num("baths")} as baths, ${num("sqft")} as sqft,
    ${num("rentMin")} as rent_min, ${num("rentMax")} as rent_max,
    coalesce(e->>'availableFrom', '') as available_from, ${num("units")} as units
  from jsonb_array_elements(p.floor_plans::jsonb) e`;
const RANK = `case p.availability ${Object.entries(AVAILABILITY_RANK).map(([k, v]) => `when '${k}' then ${v}`).join(" ")} else 9 end`;
// Timestamps are compared to the millisecond, as the in-memory search does, and ties are broken by id.
const ms = (col) => `date_trunc('milliseconds', ${col})`;
const BY_ID = `p.id collate "C"`;

// The FROM and WHERE of a search, with its parameters in the order they appear in the SQL.
function searchSql(f, today) {
  const planFilter = f.beds !== null || f.baths !== null || f.minRent !== null || f.maxRent !== null || !!f.moveIn;
  // Whether one floor plan satisfies every plan-level filter (bed, bath, rent and move-in must all match
  // the same plan).
  const plan = [], planParams = [];
  if (f.beds !== null) { if (f.beds >= 3) plan.push("fp.beds >= 3"); else { plan.push("fp.beds = ?"); planParams.push(f.beds); } }
  if (f.baths !== null) { plan.push("coalesce(fp.baths, 0) >= ?"); planParams.push(f.baths); }
  if (f.minRent !== null) { plan.push("coalesce(fp.rent_max, fp.rent_min) >= ?"); planParams.push(f.minRent); }
  if (f.maxRent !== null) { plan.push("coalesce(fp.rent_min, fp.rent_max) <= ?"); planParams.push(f.maxRent); }
  if (f.moveIn) {
    // A plan with no date of its own counts as available today when the listing is available now.
    const date = "(case when fp.available_from <> '' then fp.available_from when p.availability = 'available' then ?::text else '' end)";
    plan.push(`p.availability in ('available', 'coming_soon') and fp.units is distinct from 0 and ${date} <> '' and ${date} collate "C" <= ?::text collate "C"`);
    planParams.push(today, today, f.moveIn);
  }
  const from = `properties p cross join lateral (
    select count(*) filter (where fp.ok) as plans,
      min(coalesce(fp.rent_min, fp.rent_max)) filter (where fp.ok) as match_rent,
      min(least(fp.rent_min, fp.rent_max)) as rent_low, max(fp.sqft) as sqft_max
    from (select fp.*, (${plan.length ? plan.join(" and ") : "true"}) as ok from (${PLANS}) fp) fp
  ) m`;
  const where = ["p.status = 'published'"], whereParams = [];
  for (const term of searchTerms(f.q)) {
    where.push("position(?::text in lower(p.name || ' ' || p.address || ' ' || p.neighborhood || ' ' || p.city || ' ' || p.zip)) > 0");
    whereParams.push(term);
  }
  if (f.availability === "available") where.push("p.availability = 'available'");
  if (f.availability === "upcoming") where.push("p.availability in ('available', 'coming_soon')");
  if (f.amenities.length) { where.push("p.amenities::jsonb @> ?::jsonb"); whereParams.push(JSON.stringify(f.amenities)); }
  if (f.pets === "dogs") where.push("p.pets = 'dogs-and-cats'");
  if (f.pets === "cats") where.push("p.pets in ('dogs-and-cats', 'cats-only')");
  if (planFilter) where.push("m.plans > 0");
  const price = planFilter ? "coalesce(m.match_rent, m.rent_low)" : "m.rent_low";
  const order = {
    recommended: `p.featured desc, ${RANK}, ${ms("p.updated_at")} desc, ${BY_ID}`,
    "price-asc": `${price} asc nulls last, ${BY_ID}`,
    "price-desc": `${price} desc nulls last, ${BY_ID}`,
    updated: `${ms("p.availability_checked_at")} desc nulls last, ${BY_ID}`,
    size: `m.sqft_max desc nulls last, ${BY_ID}`,
  }[f.sort] || `p.featured desc, ${RANK}, ${ms("p.updated_at")} desc, ${BY_ID}`;
  return { from, where, params: [...planParams, ...whereParams], order };
}

// Rows from the database, shaped like the in-memory search's results (with `match` when a floor-plan
// filter is on), in the order the database returned them.
function shape(rows, f, today) {
  const byId = new Map(searchProperties(rows.map(propertyOut), f, today).map((p) => [p.id, p]));
  return rows.map((r) => byId.get(r.id) || { ...propertyOut(r), match: null });
}

/**
 * One page of search results. `limit: null` returns every match (use sparingly).
 * Returns { total, properties } with the same shape and order as searchProperties().
 */
export async function searchListings(db, f, { limit = null, offset = 0, ids = null, today = nowIso().slice(0, 10) } = {}) {
  const q = searchSql(f, today);
  const where = [...q.where], params = [...q.params];
  if (ids) {
    if (!ids.length) return { total: 0, properties: [] };
    where.push(`p.id in (${ids.map(() => "?").join(",")})`); params.push(...ids);
  }
  const page = limit === null ? "" : " limit ? offset ?";
  const rows = await db.all(`select p.*, count(*) over() as total_count from ${q.from} where ${where.join(" and ")} order by ${q.order}${page}`,
    ...params, ...(limit === null ? [] : [limit, offset]));
  let total = rows.length ? Number(rows[0].total_count) : 0;
  // A page past the end has no rows to carry the count, so ask for it.
  if (!rows.length && offset > 0) total = Number((await db.get(`select count(*) as n from ${q.from} where ${where.join(" and ")}`, ...params)).n);
  return { total, properties: shape(rows, f, today) };
}

// How many listings match, and how many of those changed after `since` (an ISO time), without loading them.
export async function countListings(db, f, { since = null, today = nowIso().slice(0, 10) } = {}) {
  const q = searchSql(f, today);
  const r = await db.get(`select count(*) as n, count(*) filter (where ${since ? `${ms("p.updated_at")} > ?::timestamptz` : "false"}) as changed
    from ${q.from} where ${q.where.join(" and ")}`, ...(since ? [since] : []), ...q.params);
  return { total: Number(r.n), changed: Number(r.changed) };
}

// For the map: matches that have a position (up to `limit`), with the totals needed to say how many don't.
export async function mapListings(db, f, { limit = 500, today = nowIso().slice(0, 10) } = {}) {
  const q = searchSql(f, today);
  const counts = await db.get(`select count(*) as n, count(*) filter (where p.lat is not null and p.lng is not null) as placed
    from ${q.from} where ${q.where.join(" and ")}`, ...q.params);
  const rows = Number(counts.placed) ? await db.all(`select p.* from ${q.from} where ${q.where.join(" and ")} and p.lat is not null and p.lng is not null
    order by ${q.order} limit ?`, ...q.params, limit) : [];
  return { total: Number(counts.n), placed: Number(counts.placed), properties: shape(rows, f, today) };
}
