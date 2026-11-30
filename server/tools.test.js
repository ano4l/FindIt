// Member tools: saved searches, recently viewed, shortlists, share links, and deleting an account.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, fakeStripe, signedEvent, WEBHOOK_SECRET, PASSWORD } from "./test-helpers.js";
import { PLANS } from "../shared/plans.js";

let t, limited, stripe; // limited: an app with plan limits on (as once payments are live)
before(async () => {
  t = await startApp();
  stripe = fakeStripe();
  limited = t.listen({ stripe, stripeWebhookSecret: WEBHOOK_SECRET });
});
after(() => t.close());
const grant = (userId, plan) => t.db.run("insert into plan_grants (user_id, plan) values (?, ?)", userId, plan);
const published = async (n = 3) => (await t.db.all("select id from properties where status = 'published' order by id limit ?", n)).map((r) => r.id);

test("saved searches: canonical, named from the filters, counts and 'changed since', ownership", async () => {
  const m = await t.member("searcher@example.com");
  const first = await m("POST", "/api/saved-searches", { query: "?maxRent=1800&beds=2&q=Montrose&sort=recommended&junk=1" });
  assert.equal(first.status, 201);
  assert.equal(first.body.search.query, "q=montrose&beds=2&maxRent=1800", "filters are cleaned and written one way");
  assert.equal(first.body.search.name, "2 bd · Under $1,800 · Montrose");
  // The same search in a different order isn't saved twice.
  const again = await m("POST", "/api/saved-searches", { query: "q=MONTROSE&maxRent=1800&beds=2" });
  assert.deepEqual([again.status, again.body.existing, again.body.search.id], [200, true, first.body.search.id]);
  const named = await m("POST", "/api/saved-searches", { query: "amenities=Pool,Fitness center,EV charging&pets=dogs&availability=available", name: "Dog-friendly with a pool" });
  assert.equal(named.body.search.name, "Dog-friendly with a pool");
  const all = await m("POST", "/api/saved-searches", { query: "" });
  assert.equal(all.body.search.name, "All Houston apartments");

  let list = (await m("GET", "/api/saved-searches")).body.searches;
  assert.equal(list.length, 3);
  const everything = list.find((s) => s.id === all.body.search.id);
  assert.equal(everything.matches, 12);
  assert.equal(everything.updatedSince, 0);
  // A listing changes after the member last looked.
  await t.db.run("update saved_searches set last_opened_at = now() - interval '1 day' where id = ?", everything.id);
  await t.db.run("update properties set updated_at = now() where id = ?", (await published(1))[0]);
  list = (await m("GET", "/api/saved-searches")).body.searches;
  assert.equal(list.find((s) => s.id === everything.id).updatedSince, 1);
  const opened = await m("POST", `/api/saved-searches/${everything.id}/opened`);
  assert.equal(opened.body.query, "");
  assert.equal((await m("GET", "/api/saved-searches")).body.searches.find((s) => s.id === everything.id).updatedSince, 0);

  assert.equal((await m("PATCH", `/api/saved-searches/${everything.id}`, { name: "Everything" })).body.search.name, "Everything");
  assert.equal((await m("PATCH", `/api/saved-searches/${everything.id}`, { name: "  " })).status, 400);

  // Someone else can't see, change or delete them.
  const other = await t.member("other-searcher@example.com");
  assert.equal((await other("GET", "/api/saved-searches")).body.searches.length, 0);
  assert.equal((await other("PATCH", `/api/saved-searches/${everything.id}`, { name: "Mine now" })).status, 404);
  assert.equal((await other("DELETE", `/api/saved-searches/${everything.id}`)).status, 404);
  assert.equal((await other("POST", `/api/saved-searches/${everything.id}/opened`)).status, 404);
  assert.equal((await m("DELETE", `/api/saved-searches/${everything.id}`)).status, 200);
  assert.equal((await m("GET", "/api/saved-searches")).body.searches.length, 2);
  assert.equal((await t.client()("GET", "/api/saved-searches")).status, 401);
});

test("saved searches and alerts follow the plan once limits are on; a downgrade makes extras read-only", async () => {
  const m = await t.member("search-limits@example.com", limited);
  const free = await m("POST", "/api/saved-searches", { query: "beds=1" });
  assert.deepEqual([free.status, free.body.code, free.body.feature], [402, "upgrade_required", "savedSearches"]);
  await grant(m.id, "starter");
  const ids = [];
  for (const q of ["beds=1", "beds=2", "beds=3"]) ids.push((await m("POST", "/api/saved-searches", { query: q })).body.search.id);
  assert.equal((await m("POST", "/api/saved-searches", { query: "beds=0" })).status, 402, `Starter keeps ${PLANS.starter.benefits.savedSearches}`);

  // Starter has daily alerts but not instant ones.
  assert.equal((await m("PATCH", `/api/saved-searches/${ids[0]}`, { alertsOn: true })).body.search.alertsOn, true);
  const instant = await m("PATCH", `/api/saved-searches/${ids[0]}`, { alertsOn: true, frequency: "instant" });
  assert.deepEqual([instant.status, instant.body.feature], [402, "alerts"]);
  assert.ok(instant.body.upgradeTo.includes("power"));

  // Back to Free: everything is kept, nothing more can be added, and alerts can't be turned on again.
  await t.db.run("update plan_grants set revoked_at = now() where user_id = ?", m.id);
  const list = (await m("GET", "/api/saved-searches")).body.searches;
  assert.equal(list.length, 3);
  assert.ok(list.every((s) => s.locked));
  assert.equal((await m("PATCH", `/api/saved-searches/${ids[1]}`, { alertsOn: true })).status, 402);
  assert.equal((await m("PATCH", `/api/saved-searches/${ids[1]}`, { name: "Renamed" })).status, 200, "renaming still works");
  assert.equal((await m("DELETE", `/api/saved-searches/${ids[2]}`)).status, 200, "and so does deleting");
});

test("recently viewed: recorded for signed-in members, newest first, hidden listings left out, can be cleared", async () => {
  const m = await t.member("viewer@example.com");
  const [a, b, c] = await published(3);
  for (const id of [a, b, c, a]) assert.equal((await m("GET", `/api/properties/${id}`)).status, 200);
  await t.client()("GET", `/api/properties/${b}`); // signed out: nothing recorded
  let recent = (await m("GET", "/api/recent")).body.properties;
  assert.deepEqual(recent.map((p) => p.id), [a, c, b]);
  assert.ok(recent[0].viewedAt && recent[0].status === undefined);
  await t.db.run("update properties set status = 'hidden' where id = ?", c);
  recent = (await m("GET", "/api/recent")).body.properties;
  assert.deepEqual(recent.map((p) => p.id), [a, b]);
  await t.db.run("update properties set status = 'published' where id = ?", c);
  // Only the latest 50 are kept.
  const uid = m.id;
  const extra = await t.db.all("select id from properties order by id");
  for (let i = 0; i < 60; i++) await t.db.run("insert into recent_views (user_id, property_id, viewed_at) values (?, ?, now() - make_interval(mins => ?)) on conflict do nothing", uid, extra[i % extra.length].id, i);
  await m("GET", `/api/properties/${a}`);
  assert.ok((await t.db.get("select count(*)::int as n from recent_views where user_id = ?", uid)).n <= 50);
  assert.equal((await m("DELETE", "/api/recent")).status, 200);
  assert.equal((await m("GET", "/api/recent")).body.properties.length, 0);
});

test("shortlists: notes, order, hidden listings, ownership", async () => {
  const m = await t.member("shortlister@example.com");
  const created = await m("POST", "/api/shortlists", { name: "Jordan's move" });
  assert.equal(created.status, 201);
  const id = created.body.shortlist.id;
  assert.equal((await m("POST", "/api/shortlists", { name: " " })).status, 400);
  const [a, b, c] = await published(3);
  assert.equal((await m("PUT", `/api/shortlists/${id}/items/${a}`, { privateNote: "Ask about parking", sharedNote: "Great light" })).status, 200);
  assert.equal((await m("PUT", `/api/shortlists/${id}/items/${b}`, {})).status, 200);
  assert.equal((await m("PUT", `/api/shortlists/${id}/items/${c}`, {})).status, 200);
  assert.equal((await m("PUT", `/api/shortlists/${id}/items/no-such-listing`, {})).status, 404);
  assert.equal((await m("PUT", `/api/shortlists/${id}/items/${b}`, { sharedNote: "Close to the park" })).status, 200, "notes can be edited");
  assert.equal((await m("POST", `/api/shortlists/${id}/order`, { propertyIds: [c, a, b] })).status, 200);

  let detail = (await m("GET", `/api/shortlists/${id}`)).body;
  assert.deepEqual(detail.items.map((i) => i.propertyId), [c, a, b]);
  assert.deepEqual([detail.items[1].privateNote, detail.items[1].sharedNote, detail.items[2].sharedNote], ["Ask about parking", "Great light", "Close to the park"]);
  assert.ok(detail.items[0].property.name);
  const list = (await m("GET", "/api/shortlists")).body.shortlists;
  assert.deepEqual([list[0].count, list[0].propertyIds.sort()], [3, [a, b, c].sort()]);

  // A listing staff hide shows as "no longer listed" rather than disappearing.
  await t.db.run("update properties set status = 'hidden' where id = ?", a);
  detail = (await m("GET", `/api/shortlists/${id}`)).body;
  assert.equal(detail.items[1].property, null);
  assert.ok(detail.items[1].name);
  await t.db.run("update properties set status = 'published' where id = ?", a);

  const other = await t.member("snoop@example.com");
  assert.equal((await other("GET", `/api/shortlists/${id}`)).status, 404);
  assert.equal((await other("PUT", `/api/shortlists/${id}/items/${a}`, {})).status, 404);
  assert.equal((await other("DELETE", `/api/shortlists/${id}/items/${a}`)).status, 404);
  assert.equal((await other("POST", `/api/shortlists/${id}/links`, { days: 7 })).status, 404);
  assert.equal((await other("DELETE", `/api/shortlists/${id}`)).status, 404);
  assert.equal((await m("DELETE", `/api/shortlists/${id}/items/${b}`)).status, 200);
  assert.equal((await m("PATCH", `/api/shortlists/${id}`, { name: "Jordan" })).status, 200);
  assert.equal((await m("DELETE", `/api/shortlists/${id}`)).status, 200);
  assert.equal((await m("GET", "/api/shortlists")).body.shortlists.length, 0);
});

test("share links: signed-out view, notes only when included, expiry and revoking, hidden listings never leak", async () => {
  const m = await t.member("Sharer@example.com", undefined, "Riley Sharer");
  const id = (await m("POST", "/api/shortlists", { name: "For the Garcias" })).body.shortlist.id;
  const [a, b] = await published(2);
  await m("PUT", `/api/shortlists/${id}/items/${a}`, { privateNote: "Commission 50%", sharedNote: "Walk to the park" });
  await m("PUT", `/api/shortlists/${id}/items/${b}`, { privateNote: "Owner is slow to reply" });

  assert.equal((await m("POST", `/api/shortlists/${id}/links`, { days: 12 })).status, 400);
  const plain = await m("POST", `/api/shortlists/${id}/links`, { days: 7 });
  assert.equal(plain.status, 201);
  assert.match(plain.body.url, /\/s\/[\w-]{40,}$/);
  const token = plain.body.url.split("/s/")[1];
  assert.equal(await t.db.get("select 1 as found from share_links where token_hash = ?", token), undefined, "only a hash of the link is stored");

  const visitor = t.client();
  let shared = await visitor("GET", `/api/shared/${token}`);
  assert.equal(shared.status, 200);
  assert.equal(shared.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.deepEqual([shared.body.shortlist.name, shared.body.shortlist.sharedBy], ["For the Garcias", "Riley"]);
  assert.equal(shared.body.items.length, 2);
  assert.ok(shared.body.items.every((i) => i.note === ""), "notes are left out unless included");
  assert.ok(!JSON.stringify(shared.body).includes("Commission"), "private notes are never shared");
  assert.equal(shared.body.items[0].property.status, undefined);

  const withNotes = await m("POST", `/api/shortlists/${id}/links`, { days: 30, includeNotes: true });
  const noteToken = withNotes.body.url.split("/s/")[1];
  shared = await visitor("GET", `/api/shared/${noteToken}`);
  assert.equal(shared.body.items[0].note, "Walk to the park");
  assert.ok(!JSON.stringify(shared.body).includes("Owner is slow"));

  // A listing hidden by staff becomes a placeholder: nothing about it is shown.
  await t.db.run("update properties set status = 'hidden' where id = ?", b);
  shared = await visitor("GET", `/api/shared/${token}`);
  assert.deepEqual(shared.body.items[1], { property: null, note: "" });
  await t.db.run("update properties set status = 'published' where id = ?", b);

  // Views are counted; revoked and expired links stop working.
  const links = (await m("GET", `/api/shortlists/${id}`)).body.links;
  assert.equal(links.find((l) => l.id === plain.body.link.id).views, 2);
  assert.equal((await m("DELETE", `/api/shortlists/${id}/links/${plain.body.link.id}`)).status, 200);
  assert.equal((await visitor("GET", `/api/shared/${token}`)).status, 404);
  await t.db.run("update share_links set expires_at = now() - interval '1 minute' where id = ?", withNotes.body.link.id);
  assert.equal((await visitor("GET", `/api/shared/${noteToken}`)).status, 404);
  assert.equal((await visitor("GET", "/api/shared/not-a-real-link")).status, 404);
  assert.equal((await m("GET", `/api/shortlists/${id}`)).body.links.filter((l) => l.active).length, 0);
});

test("shortlists and sharing follow the plan once limits are on", async () => {
  const m = await t.member("list-limits@example.com", limited);
  assert.equal((await m("POST", "/api/shortlists", { name: "Free" })).status, 402);
  await grant(m.id, "starter");
  const one = (await m("POST", "/api/shortlists", { name: "One" })).body.shortlist.id;
  const two = (await m("POST", "/api/shortlists", { name: "Two" })).body.shortlist.id;
  assert.equal((await m("POST", "/api/shortlists", { name: "Three" })).status, 402);
  const [a] = await published(1);
  await m("PUT", `/api/shortlists/${one}/items/${a}`, {});
  const noShare = await m("POST", `/api/shortlists/${one}/links`, { days: 7 });
  assert.deepEqual([noShare.status, noShare.body.feature], [402, "shareLinks"], "Starter can't share");
  await grant(m.id, "professional");
  const link = await m("POST", `/api/shortlists/${one}/links`, { days: 7 });
  assert.equal(link.status, 201);
  const token = link.body.url.split("/s/")[1];
  assert.equal((await t.client(limited)("GET", `/api/shared/${token}`)).status, 200);

  // Down to Starter: links pause (not deleted); down to Free: shortlists are read-only but can be emptied.
  await t.db.run("update plan_grants set revoked_at = now() where user_id = ? and plan = 'professional'", m.id);
  assert.equal((await t.client(limited)("GET", `/api/shared/${token}`)).status, 404);
  await t.db.run("update plan_grants set revoked_at = now() where user_id = ?", m.id);
  const lists = (await m("GET", "/api/shortlists")).body.shortlists;
  assert.ok(lists.every((s) => s.locked));
  assert.equal((await m("PUT", `/api/shortlists/${two}/items/${a}`, {})).status, 402);
  assert.equal((await m("DELETE", `/api/shortlists/${one}/items/${a}`)).status, 200);
  await grant(m.id, "professional");
  assert.equal((await t.client(limited)("GET", `/api/shared/${token}`)).status, 200, "the link works again after upgrading");
});

test("deleting an account: password needed, paid membership cancelled first, everything saved removed", async () => {
  const email = "leaver@example.com";
  const m = await t.member(email, limited);
  await grant(m.id, "professional");
  const [a] = await published(1);
  await m("PUT", `/api/favourites/properties/${a}`);
  const sl = (await m("POST", "/api/shortlists", { name: "Mine" })).body.shortlist.id;
  await m("PUT", `/api/shortlists/${sl}/items/${a}`, {});
  await m("POST", "/api/saved-searches", { query: "beds=2" });
  // A paid subscription through Stripe.
  await m("POST", "/api/billing/checkout", { plan: "starter" });
  const session = [...stripe.state.sessions.values()].at(-1);
  const sub = stripe.complete(session.id);
  const e = signedEvent(stripe, "checkout.session.completed", await stripe.checkout.sessions.retrieve(session.id));
  await fetch(`${limited}/api/billing/webhook`, { method: "POST", headers: e.headers, body: e.payload });
  stripe.invoice(sub.id);
  await fetch(`${limited}/api/billing/webhook`, (() => { const ev = signedEvent(stripe, "invoice.paid", [...stripe.state.invoices.values()].at(-1)); return { method: "POST", headers: ev.headers, body: ev.payload }; })());

  assert.equal((await m("POST", "/api/account/delete", { password: "wrong" })).status, 401);
  const staffer = await t.staff();
  assert.equal((await staffer("POST", "/api/account/delete", { password: "staffpass1" })).body.code, "staff_account");

  const done = await m("POST", "/api/account/delete", { password: PASSWORD });
  assert.equal(done.status, 200);
  assert.equal(stripe.state.subscriptions.get(sub.id).status, "canceled", "the subscription is cancelled in Stripe");
  assert.equal(await t.db.get("select 1 as found from users where email = ?", email), undefined);
  for (const table of ["property_favourites", "shortlists", "saved_searches", "plan_grants", "subscriptions", "sessions"]) {
    assert.equal((await t.db.get(`select count(*)::int as n from ${table} where user_id = ?`, m.id)).n, 0, table);
  }
  assert.equal((await t.db.get("select count(*)::int as n from invoices where subscription_id = ? and user_id is null", sub.id)).n, 1, "payment records stay for the accounts");
  assert.equal((await m("GET", "/api/auth/me")).body.user, null);
  assert.ok(await t.db.get("select 1 as found from audit_log where action = 'deleted account' and target_id = ?", `user ${m.id}`));
});
