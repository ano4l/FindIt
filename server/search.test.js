// The database search (server/search.js) must give exactly the same listings, in the same order, as the
// in-memory search (searchProperties in server/listings.js). This compares them on a few hundred random
// listings and several hundred random filter combinations, so a change to one that isn't made to the
// other shows up here.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./test-helpers.js";
import { AMENITIES } from "../shared/catalog.js";
import { propertyFilters, propertyOut, searchProperties } from "./listings.js";
import { searchListings, countListings, mapListings } from "./search.js";

let t;
const TODAY = "2026-12-03";
// A small repeatable random-number generator, so a failure can be reproduced.
let seed = 20261203;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const maybe = (p, v, otherwise = null) => (rnd() < p ? v : otherwise);
const HOODS = ["Montrose", "The Heights", "Midtown", "Downtown", "EaDo", "Galleria", "Katy", "Spring Branch"];
const ZIPS = ["77006", "77008", "77002", "77003", "77056", "77494", "77055"];
const AVAIL = ["available", "available", "coming_soon", "waitlist", "unavailable", "unknown"];
const PETS = ["dogs-and-cats", "cats-only", "none", "unknown"];
const day = (offset) => new Date(Date.UTC(2026, 11, 3 + offset)).toISOString().slice(0, 10);

function randomPlans() {
  return Array.from({ length: Math.floor(rnd() * 4) }, (_, i) => {
    const rentMin = maybe(0.8, 900 + Math.floor(rnd() * 30) * 100);
    return {
      name: `P${i}`, beds: Math.floor(rnd() * 5), baths: pick([1, 1, 1.5, 2, 2.5, 3]), sqft: maybe(0.7, 400 + Math.floor(rnd() * 20) * 50),
      rentMin, rentMax: maybe(0.7, (rentMin ?? 1000) + Math.floor(rnd() * 6) * 100),
      availableFrom: maybe(0.5, day(Math.floor(rnd() * 120) - 20), ""), units: maybe(0.6, Math.floor(rnd() * 4)),
    };
  });
}

before(async () => {
  t = await startApp();
  for (let i = 0; i < 220; i++) {
    const hood = pick(HOODS);
    // Times are shared between some listings on purpose, to exercise tie-breaking.
    const updated = new Date(Date.UTC(2026, 10, 1 + Math.floor(rnd() * 30), Math.floor(rnd() * 3))).toISOString();
    const checked = maybe(0.85, new Date(Date.UTC(2026, 10, 5 + Math.floor(rnd() * 25))).toISOString());
    await t.db.run(`insert into properties (id, name, address, neighborhood, city, zip, floor_plans, amenities, pets, availability,
        availability_checked_at, featured, status, updated_at, lat, lng)
      values (?,?,?,?,?,?,?,?,?,?,?::timestamptz,?,?,?::timestamptz,?,?)`,
      `rand-${String(i).padStart(3, "0")}`, `${pick(["Oak", "Bayou", "Park", "Main", "Elm"])} ${pick(["Lofts", "Flats", "Court", "Tower"])} ${i}`,
      `${100 + i} ${pick(["Yale St", "Westheimer Rd", "Main St"])}`, hood, pick(["Houston", "Houston", "Katy"]), pick(ZIPS),
      JSON.stringify(randomPlans()), JSON.stringify(AMENITIES.filter(() => rnd() < 0.25)), pick(PETS), pick(AVAIL),
      checked, rnd() < 0.15, rnd() < 0.9 ? "published" : "hidden", updated,
      maybe(0.8, 29.7 + rnd() * 0.2), maybe(0.8, -95.5 + rnd() * 0.2));
  }
});
after(() => t.close());

function randomQuery() {
  const q = {};
  if (rnd() < 0.35) q.q = pick(["montrose", "The Heights", "77006", "Houston, TX 77008", "oak lofts", "main st", "katy", "tower 1", "zzz-nowhere"]);
  if (rnd() < 0.4) q.beds = String(pick([0, 1, 2, 3]));
  if (rnd() < 0.25) q.baths = String(pick([1, 1.5, 2, 3]));
  if (rnd() < 0.3) q.minRent = String(pick([1000, 1500, 2500]));
  if (rnd() < 0.4) q.maxRent = String(pick([1200, 1800, 2500, 4000]));
  if (rnd() < 0.25) q.moveIn = day(pick([-5, 0, 14, 60, 200]));
  if (rnd() < 0.3) q.availability = pick(["available", "upcoming"]);
  if (rnd() < 0.25) q.amenities = AMENITIES.filter(() => rnd() < 0.12).join(",");
  if (rnd() < 0.25) q.pets = pick(["dogs", "cats"]);
  if (rnd() < 0.7) q.sort = pick(["recommended", "price-asc", "price-desc", "updated", "size"]);
  return q;
}
// The in-memory search over every published listing, given in id order (its tie-break).
const oracle = async (f) => {
  const rows = (await t.db.all("select * from properties where status = 'published'")).map(propertyOut).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return searchProperties(rows, f, TODAY);
};

test("database search matches the in-memory search: same listings, same order, same match details", async () => {
  let nonEmpty = 0;
  for (let i = 0; i < 400; i++) {
    const query = i === 0 ? {} : randomQuery();
    const f = propertyFilters(query);
    const expected = await oracle(f);
    const got = await searchListings(t.db, f, { today: TODAY });
    const label = JSON.stringify(query);
    assert.equal(got.total, expected.length, `total for ${label}`);
    assert.deepEqual(got.properties.map((p) => p.id), expected.map((p) => p.id), `order for ${label}`);
    assert.deepEqual(got.properties.map((p) => p.match), expected.map((p) => p.match), `match details for ${label}`);
    if (expected.length) nonEmpty++;
  }
  assert.ok(nonEmpty > 150, `enough searches had results to mean something (${nonEmpty})`);
});

test("pages, counts and the map agree with the full result", async () => {
  for (const query of [{}, { beds: "2", maxRent: "2500" }, { q: "montrose", sort: "price-asc" }, { availability: "upcoming", sort: "size" }, { q: "zzz-nowhere" }]) {
    const f = propertyFilters(query);
    const all = await oracle(f);
    // Pages stitched together are the whole list, and a page past the end still knows the total.
    const paged = [];
    for (let offset = 0; offset < all.length; offset += 7) paged.push(...(await searchListings(t.db, f, { limit: 7, offset, today: TODAY })).properties);
    assert.deepEqual(paged.map((p) => p.id), all.map((p) => p.id), JSON.stringify(query));
    const beyond = await searchListings(t.db, f, { limit: 7, offset: all.length + 50, today: TODAY });
    assert.deepEqual([beyond.total, beyond.properties.length], [all.length, 0]);

    const since = "2026-11-15T00:00:00.000Z";
    const counts = await countListings(t.db, f, { since, today: TODAY });
    assert.deepEqual(counts, { total: all.length, changed: all.filter((p) => p.lastUpdated > since).length });
    assert.deepEqual(await countListings(t.db, f, { today: TODAY }), { total: all.length, changed: 0 });

    const placed = all.filter((p) => p.location);
    const map = await mapListings(t.db, f, { limit: 25, today: TODAY });
    assert.deepEqual([map.total, map.placed], [all.length, placed.length]);
    assert.deepEqual(map.properties.map((p) => p.id), placed.slice(0, 25).map((p) => p.id));
  }
  // Restricting to particular listings (used when matching a few changed listings).
  const some = (await oracle(propertyFilters({}))).slice(3, 9).map((p) => p.id);
  const only = await searchListings(t.db, propertyFilters({}), { ids: some, today: TODAY });
  assert.deepEqual(only.properties.map((p) => p.id), some);
  assert.deepEqual(await searchListings(t.db, propertyFilters({}), { ids: [], today: TODAY }), { total: 0, properties: [] });
});

test("the database refuses broken listing JSON, and odd numbers inside floor plans can't break a search", async () => {
  await assert.rejects(t.db.run("update properties set floor_plans = 'not json' where id = 'rand-000'"), /properties_floor_plans_json/);
  await assert.rejects(t.db.run("update properties set amenities = '{\"a\":1}' where id = 'rand-000'"), /properties_amenities_json/);
  await t.db.run(`update properties set status = 'published', floor_plans = '[{"name":"Odd","beds":"two","baths":null,"rentMin":"1,500","rentMax":1600}]' where id = 'rand-000'`);
  const r = await searchListings(t.db, propertyFilters({ maxRent: "2000" }), { today: TODAY });
  assert.ok(r.properties.some((p) => p.id === "rand-000"), "the readable rent still matches");
  assert.equal((await searchListings(t.db, propertyFilters({ beds: "2" }), { today: TODAY })).properties.some((p) => p.id === "rand-000"), false);
});
