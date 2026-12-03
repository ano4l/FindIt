// Email alerts: listing events, the digest job, plan rules, and unsubscribe links.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./test-helpers.js";
import { unsubscribeToken, readUnsubscribeToken, runAlerts as runAlertsJob } from "./alerts.js";
import { createEntitlements } from "./entitlements.js";
import { emails } from "./emails.js";

let t, url; // url: an app with plan limits on, as once payments are live
const CRON = { authorization: "Bearer alerts-test-cron" };
before(async () => {
  process.env.CRON_SECRET = "alerts-test-cron";
  t = await startApp();
  url = t.listen({ planLimits: true });
});
after(async () => { delete process.env.CRON_SECRET; await t.close(); });

const runAlerts = async (query = "") => (await fetch(`${url}/api/cron/alerts${query}`, { headers: CRON })).json();
const digests = (email) => t.db.all("select subject, body from outbox where to_email = ? and subject not like 'Confirm%' order by id", email);
const plan = (beds, rent) => ({ name: `P${beds}`, beds, baths: 1, rentMin: rent, rentMax: rent + 100, units: 1 });
let n = 0;
async function newListing(s, fields = {}) {
  const r = await s("POST", "/api/admin/properties", {
    name: `Alert Test Homes ${++n}`, neighborhood: "Montrose", zip: "77006", floorPlans: [plan(2, 1700)],
    availability: "available", publish: true, source: "Test", ...fields,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.property;
}
async function alertMember(email, query, { grant = "starter", frequency } = {}) {
  const m = await t.member(email, url);
  if (grant) await t.db.run("insert into plan_grants (user_id, plan) values (?, ?)", m.id, grant);
  const s = (await m("POST", "/api/saved-searches", { query })).body.search;
  const on = await m("PATCH", `/api/saved-searches/${s.id}`, { alertsOn: true, ...(frequency ? { frequency } : {}) });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  return { m, search: s };
}

test("listing events: published, available again and price drops are recorded; other edits aren't", async () => {
  const s = await t.staff(url);
  const kinds = async (id) => (await t.db.all("select kind from listing_events where property_id = ? order by id", id)).map((r) => r.kind);
  const hidden = await newListing(s, { publish: false });
  assert.deepEqual(await kinds(hidden.id), [], "hidden listings make no events");
  await s("POST", `/api/admin/properties/${hidden.id}/status`, { status: "published" });
  assert.deepEqual(await kinds(hidden.id), ["new"]);
  await s("PUT", `/api/admin/properties/${hidden.id}`, { incentives: "Free parking" });
  await s("POST", `/api/admin/properties/${hidden.id}/availability`, { availability: "waitlist" });
  assert.deepEqual(await kinds(hidden.id), ["new"]);
  await s("POST", `/api/admin/properties/${hidden.id}/availability`, { availability: "available" });
  await s("PUT", `/api/admin/properties/${hidden.id}`, { floorPlans: [plan(2, 1500)] });
  await s("PUT", `/api/admin/properties/${hidden.id}`, { floorPlans: [plan(2, 1600)] }); // a rise isn't news
  assert.deepEqual(await kinds(hidden.id), ["new", "availability", "price_drop"]);
  assert.deepEqual(JSON.parse((await t.db.get("select detail from listing_events where property_id = ? and kind = 'price_drop'", hidden.id)).detail),
    { drops: [{ name: "P2", beds: 2, from: 1700, to: 1500 }] });
  // Hidden before any alert run has looked at it: nothing was announced, so publishing it again is news.
  await s("POST", `/api/admin/properties/${hidden.id}/status`, { status: "hidden" });
  assert.deepEqual(await kinds(hidden.id), []);
  await s("POST", `/api/admin/properties/${hidden.id}/status`, { status: "published" });
  assert.deepEqual(await kinds(hidden.id), ["new"]);
  // Once a run has looked at it, hiding it and publishing it again soon after isn't "new" a second time.
  await runAlerts();
  await s("POST", `/api/admin/properties/${hidden.id}/status`, { status: "hidden" });
  await s("POST", `/api/admin/properties/${hidden.id}/status`, { status: "published" });
  assert.deepEqual(await kinds(hidden.id), ["new"]);
});

test("the alerts job: one digest per member, matching listings only, never twice, with unsubscribe links", async () => {
  const email = "alerts@example.com";
  const { search } = await alertMember(email, "beds=2&maxRent=2000&q=montrose");
  const s = await t.staff(url);
  assert.equal((await fetch(`${url}/api/cron/alerts`)).status, 404, "needs the cron secret");
  await runAlerts(); // nothing has happened since the search was saved

  const match = await newListing(s);
  await newListing(s, { floorPlans: [plan(1, 1200)] }); // 1 bedroom: no match
  await newListing(s, { neighborhood: "Katy", zip: "77494" }); // elsewhere: no match
  const r = await runAlerts();
  assert.equal(r.emails, 1);
  let mail = await digests(email);
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /1 update for “2 bd · Under \$2,000 · Montrose”/);
  assert.ok(mail[0].body.includes(match.name) && mail[0].body.includes("New on FindIt"));
  assert.ok(mail[0].body.includes(`/apartments/${match.id}`));
  assert.ok(!mail[0].body.includes("Katy"));
  assert.match(mail[0].body, /Stop alerts for this search: \S+\/unsubscribe\?token=\S+/);
  assert.match(mail[0].body, /Stop all FindIt alerts: \S+\/unsubscribe\?token=\S+/);

  // Running again sends nothing new; a price drop on the same listing is news again.
  assert.equal((await runAlerts()).emails, 0);
  await s("PUT", `/api/admin/properties/${match.id}`, { floorPlans: [plan(2, 1550)] });
  await runAlerts();
  mail = await digests(email);
  assert.equal(mail.length, 2);
  assert.match(mail[1].body, /Price drop: 2 bd now from \$1,550 \(was \$1,700\)/);
  assert.ok(await t.db.get("select 1 as found from alert_deliveries where saved_search_id = ?", search.id));
  assert.ok((await t.db.get("select ok, result from job_runs where job = 'alerts-daily' order by id desc limit 1")).ok);
});

test("alerts follow the plan, the pause switch and the frequency", async () => {
  const s = await t.staff(url);
  const { m: paused } = await alertMember("paused@example.com", "q=montrose");
  assert.equal((await paused("PATCH", "/api/account/alerts", { paused: true })).body.paused, true);
  assert.equal((await paused("GET", "/api/account")).body.alerts.paused, true);
  const { m: downgraded } = await alertMember("downgraded@example.com", "q=montrose");
  await t.db.run("update plan_grants set revoked_at = now() where user_id = ?", downgraded.id); // now on Free
  const { m: instant } = await alertMember("instant@example.com", "q=montrose", { grant: "power", frequency: "instant" });
  const { m: daily } = await alertMember("daily@example.com", "q=montrose");

  // Free and Starter can't choose instant alerts.
  const free = await t.member("free-alerts@example.com", url);
  await t.db.run("insert into plan_grants (user_id, plan) values (?, 'starter')", free.id);
  const fs = (await free("POST", "/api/saved-searches", { query: "q=heights" })).body.search;
  assert.equal((await free("PATCH", `/api/saved-searches/${fs.id}`, { alertsOn: true, frequency: "instant" })).status, 402);

  await newListing(s);
  const hourly = await runAlerts("?frequency=instant");
  assert.equal(hourly.emails, 1, "the hourly run only handles instant searches");
  assert.equal((await digests("instant@example.com")).length, 1);
  assert.equal((await digests("daily@example.com")).length, 0);
  await runAlerts();
  assert.equal((await digests("daily@example.com")).length, 1);
  assert.equal((await digests("instant@example.com")).length, 1, "the daily run doesn't repeat what the hourly run sent");
  assert.equal((await digests("paused@example.com")).length, 0);
  assert.equal((await digests("downgraded@example.com")).length, 0, "Free has no alerts");
  assert.ok(daily && instant);
});

test("unsubscribe links: signed per member, one search or all, one-click POST without the app header", async () => {
  const email = "unsub@example.com";
  const { m, search } = await alertMember(email, "beds=2");
  const other = (await m("POST", "/api/saved-searches", { query: "beds=1" })).body.search;
  await m("PATCH", `/api/saved-searches/${other.id}`, { alertsOn: true });

  const token = unsubscribeToken(m.id, search.id);
  assert.deepEqual(readUnsubscribeToken(token), { userId: m.id, searchId: search.id });
  const [payload, mac] = token.split(".");
  const forged = `${Buffer.from(JSON.stringify({ u: m.id + 1, s: 0, p: "unsub" })).toString("base64url")}.${mac}`;
  assert.equal(readUnsubscribeToken(forged), null, "changing the member breaks the signature");
  assert.equal(readUnsubscribeToken(`${payload}.x${mac}`), null);

  // Opening the link only describes it.
  const visitor = t.client(url);
  const info = await visitor("GET", `/api/email/unsubscribe?token=${encodeURIComponent(token)}`);
  assert.deepEqual(info.body.search, { name: search.name, alertsOn: true });
  assert.equal((await visitor("GET", "/api/email/unsubscribe?token=nonsense")).status, 400);
  assert.equal((await t.db.get("select alerts_on from saved_searches where id = ?", search.id)).alerts_on, true);

  // One-click from a mail app: a form POST with no session and no app header.
  const r = await fetch(`${url}/api/email/unsubscribe?token=${encodeURIComponent(token)}`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click",
  });
  assert.equal(r.status, 200);
  assert.equal((await t.db.get("select alerts_on from saved_searches where id = ?", search.id)).alerts_on, false);
  assert.equal((await t.db.get("select alerts_on from saved_searches where id = ?", other.id)).alerts_on, true, "other searches keep their alerts");
  const bad = await fetch(`${url}/api/email/unsubscribe?token=${encodeURIComponent(forged)}`, { method: "POST" });
  assert.equal(bad.status, 400);

  // "Stop all" pauses every alert for that member only.
  await visitor("POST", "/api/email/unsubscribe", { token: unsubscribeToken(m.id, 0) });
  assert.equal((await t.db.get("select alerts_paused from users where id = ?", m.id)).alerts_paused, true);
  assert.equal((await t.db.get("select count(*)::int as n from users where alerts_paused")).n >= 1, true);
});

test("the digest email: capped at ten listings, HTML escaped, one-click unsubscribe headers", () => {
  const items = Array.from({ length: 12 }, (_, i) => ({
    property: { id: `p${i}`, name: i === 0 ? "<script>alert(1)</script> Lofts" : `Place ${i}`, neighborhood: "Midtown" }, reasons: ["New on FindIt"],
  }));
  const mail = emails.alertDigest({
    name: "Sam", siteUrl: "https://findit.example", max: 10,
    sections: [{ search: { id: 4, name: "Midtown", query: "q=midtown" }, items }],
    unsubscribeAll: "https://findit.example/unsubscribe?token=all", unsubscribeFor: (id) => `https://findit.example/unsubscribe?token=s${id}`,
    oneClick: "https://findit.example/api/email/unsubscribe?token=all",
    describe: () => ({ rent: 1500, availability: "Available now", checked: new Date().toISOString() }),
  });
  assert.equal(mail.subject, "12 updates for “Midtown”");
  assert.ok(mail.text.includes("Place 9") && !mail.text.includes("Place 10"));
  assert.match(mail.text, /and 2 more: https:\/\/findit\.example\/apartments\?q=midtown/);
  assert.ok(!mail.html.includes("<script>") && mail.html.includes("&lt;script&gt;"));
  assert.deepEqual(mail.headers, { "List-Unsubscribe": "<https://findit.example/api/email/unsubscribe?token=all>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
});

test("alerts say only what is still true, and only about homes the search is for", async () => {
  const s = await t.staff(url);
  const two = "two-bed@example.com", studio = "studio@example.com";
  await alertMember(two, "beds=2&q=midtown");
  await alertMember(studio, "beds=0&q=midtown");
  const home = await newListing(s, { neighborhood: "Midtown", zip: "77002", floorPlans: [plan(0, 1000), plan(2, 1700)] });
  await runAlerts();
  assert.equal((await digests(two)).length, 1, "both hear about the new listing");
  assert.equal((await digests(studio)).length, 1);

  // The two-bedroom gets cheaper while the studio stays the cheapest home in the building.
  await s("PUT", `/api/admin/properties/${home.id}`, { floorPlans: [plan(0, 1000), plan(2, 1600)] });
  await runAlerts();
  assert.match((await digests(two))[1].body, /Price drop: 2 bd now from \$1,600 \(was \$1,700\)/);
  assert.equal((await digests(studio)).length, 1, "a search for studios isn't told about the two-bedroom");

  // A price typed wrongly and corrected before the next run is not a price drop.
  await s("PUT", `/api/admin/properties/${home.id}`, { floorPlans: [plan(0, 1000), plan(2, 160)] }).then((r) => assert.equal(r.status, 200, JSON.stringify(r.body)));
  await s("PUT", `/api/admin/properties/${home.id}`, { floorPlans: [plan(0, 1000), plan(2, 1600)] });
  // Availability that came and went again isn't news either.
  await s("POST", `/api/admin/properties/${home.id}/availability`, { availability: "waitlist" });
  await s("POST", `/api/admin/properties/${home.id}/availability`, { availability: "available" });
  await s("POST", `/api/admin/properties/${home.id}/availability`, { availability: "waitlist" });
  const r = await runAlerts();
  assert.equal(r.emails, 0, JSON.stringify(r));
  assert.equal((await digests(two)).length, 2);
  // Those changes have been looked at, so they don't come back on a later run.
  await s("POST", `/api/admin/properties/${home.id}/availability`, { availability: "available" });
  await runAlerts();
  const last = (await digests(two)).at(-1).body;
  assert.ok(last.includes("Now available") && !last.includes("Price drop"), last);
});

test("alerts start from when they were switched on or resumed, and only go to proven addresses", async () => {
  const s = await t.staff(url);
  // A search saved a while ago, with alerts off: switching them on doesn't send what already happened.
  const late = await t.member("late@example.com", url);
  await t.db.run("insert into plan_grants (user_id, plan) values (?, 'starter')", late.id);
  const search = (await late("POST", "/api/saved-searches", { query: "q=river+oaks" })).body.search;
  await newListing(s, { neighborhood: "River Oaks", zip: "77019" });
  await late("PATCH", `/api/saved-searches/${search.id}`, { alertsOn: true });
  assert.equal((await runAlerts()).emails, 0);
  // Nor does resuming after a pause send what changed while paused.
  await late("PATCH", "/api/account/alerts", { paused: true });
  await newListing(s, { neighborhood: "River Oaks", zip: "77019" });
  await late("PATCH", "/api/account/alerts", { paused: false });
  assert.equal((await runAlerts()).emails, 0);
  await newListing(s, { neighborhood: "River Oaks", zip: "77019" });
  assert.equal((await runAlerts()).emails, 1);
  assert.equal((await digests("late@example.com")).length, 1);

  // An address nobody has proved they own (an account made while email was off) is never emailed.
  await t.db.run("update users set email_proven = false where id = ?", late.id);
  assert.equal((await late("GET", "/api/saved-searches")).body.alerts.emailProven, false);
  await newListing(s, { neighborhood: "River Oaks", zip: "77019" });
  assert.equal((await runAlerts()).emails, 0);
  assert.equal((await digests("late@example.com")).length, 1);
  // Once proved, they hear about what they missed.
  await t.db.run("update users set email_proven = true where id = ?", late.id);
  assert.equal((await runAlerts()).emails, 1);
});

test("the alerts job never sends twice: one run at a time, a failed send is retried, and it stops in time", async () => {
  const s = await t.staff(url);
  const email = "careful@example.com";
  const { search } = await alertMember(email, "q=eado");
  await newListing(s, { neighborhood: "EaDo", zip: "77003" });

  // Another run is still going: this one steps aside and changes nothing.
  const going = await t.db.get("insert into job_runs (job) values ('alerts-instant') returning id");
  const skipped = await runAlerts();
  assert.match(skipped.skipped, /still in progress/);
  assert.equal((await digests(email)).length, 0);
  await t.db.run("update job_runs set finished_at = now(), ok = true where id = ?", going.id);

  // Out of time before it starts: nobody is emailed, and nobody is marked as checked.
  const entitlements = createEntitlements(t.db, { limitsOn: () => true });
  const late = await runAlertsJob(t.db, { entitlements, siteUrl: url, budgetMs: -1 });
  assert.equal(late.emails, 0);
  assert.ok(late.notReached >= 1);

  // The email provider fails: the member's changes are handed back, so the next run sends them, once.
  const realFetch = globalThis.fetch;
  const sent = [];
  let failing = true;
  process.env.RESEND_API_KEY = "re_test_key";
  globalThis.fetch = async (input, init) => {
    if (!String(input).startsWith("https://api.resend.com/")) return realFetch(input, init);
    sent.push({ key: init.headers["Idempotency-Key"], body: JSON.parse(init.body) });
    return failing ? new Response("down", { status: 500 }) : new Response("{}", { status: 200 });
  };
  try {
    const failed = await runAlerts();
    assert.equal(failed.emails, 0);
    assert.equal(failed.failed, 1);
    assert.equal((await t.db.get("select count(*)::int as n from alert_deliveries where saved_search_id = ?", search.id)).n, 0, "nothing is recorded as sent");
    failing = false;
    assert.equal((await runAlerts()).emails, 1);
    assert.equal((await runAlerts()).emails, 0);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
  }
  const mine = sent.filter((m) => m.body.to[0] === email);
  assert.equal(mine.length, 2, "one failed attempt and one that went through");
  assert.ok(mine[0].key && mine[0].key === mine[1].key, "the retry carries the same key, so the provider can drop a duplicate");
});
