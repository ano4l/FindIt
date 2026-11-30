// Email alerts: listing events, the digest job, plan rules, and unsubscribe links.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./test-helpers.js";
import { unsubscribeToken, readUnsubscribeToken } from "./alerts.js";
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
  assert.deepEqual(JSON.parse((await t.db.get("select detail from listing_events where property_id = ? and kind = 'price_drop'", hidden.id)).detail), { from: 1700, to: 1500 });
  // Hidden and published again soon after isn't "new" a second time.
  await s("POST", `/api/admin/properties/${hidden.id}/status`, { status: "hidden" });
  await s("POST", `/api/admin/properties/${hidden.id}/status`, { status: "published" });
  assert.equal((await kinds(hidden.id)).filter((k) => k === "new").length, 1);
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
  assert.match(mail[1].body, /Price drop: now from \$1,550 \(was \$1,700\)/);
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
