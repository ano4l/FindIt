// Tests for fixes from the Milestone 2 review (docs/m2-review.md) that don't belong to one feature's
// test file: who a Stripe subscription belongs to, memberships that fall out of date, limits under
// simultaneous requests, sign-in rate limits, proven email addresses and staff sign-out rules.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, fakeStripe, signedEvent, WEBHOOK_SECRET, PASSWORD } from "./test-helpers.js";
import { openDb, migrate, exportTables, restoreTables, pendingMigrations, BACKUP_TABLES } from "./db.js";
import { unsubscribeToken, readUnsubscribeToken } from "./alerts.js";
import { scrubPath } from "./routes/site.js";

let t, stripe, pay; // pay: an app with payments (and so plan limits) switched on
const CRON = { headers: { authorization: "Bearer review-test-cron" } };
before(async () => {
  process.env.CRON_SECRET = "review-test-cron";
  t = await startApp();
  stripe = fakeStripe();
  pay = t.listen({ stripe, stripeWebhookSecret: WEBHOOK_SECRET });
});
after(async () => { delete process.env.CRON_SECRET; await t.close(); });

const deliver = async (event) => {
  const r = await fetch(`${pay}/api/billing/webhook`, { method: "POST", headers: event.headers, body: event.payload });
  return { status: r.status, body: await r.json() };
};
const planOf = async (m) => (await m("GET", "/api/auth/me")).body.membership.plan;
const lastSession = () => [...stripe.state.sessions.values()].at(-1);
// Signs a member up on the payments app, starts a checkout and pays for it, as Stripe would.
async function subscribe(email, plan) {
  const m = await t.member(email, pay);
  const r = await m("POST", "/api/billing/checkout", { plan });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const session = lastSession();
  const sub = stripe.complete(session.id);
  assert.equal((await deliver(signedEvent(stripe, "checkout.session.completed", await stripe.checkout.sessions.retrieve(session.id)))).status, 200);
  return { m, sub, session };
}

/* --------------------------------------------------------------- Payments */
test("a Stripe subscription belongs to whoever owns its customer, whatever its metadata says", async () => {
  const m = await t.member("bystander@example.com", pay);
  // A subscription from another copy of the site (or from before a restore): no account here owns its
  // customer, but its metadata happens to carry this member's id.
  stripe.state.subscriptions.set("sub_foreign", {
    id: "sub_foreign", object: "subscription", customer: "cus_someone_else", status: "active", metadata: { findit_user_id: String(m.id), plan: "power" },
    cancel_at_period_end: false, cancel_at: null, canceled_at: null, ended_at: null,
    items: { data: [{ price: stripe.priceList.find((p) => p.id === "price_power"), current_period_end: Math.floor(Date.now() / 1000) + 365 * 86400 }] },
  });
  assert.equal((await deliver(signedEvent(stripe, "customer.subscription.created", { id: "sub_foreign" }))).status, 200);
  assert.equal(await t.db.get("select 1 as found from subscriptions where id = 'sub_foreign'"), undefined);
  assert.equal(await planOf(m), "free");
  assert.equal((await t.db.get("select stripe_customer_id from users where id = ?", m.id)).stripe_customer_id, null, "and the customer isn't adopted");
});

test("the plan follows the price being paid, even after that price's lookup key has moved on", async () => {
  const { m, sub } = await subscribe("switcher@example.com", "starter");
  assert.equal(await planOf(m), "starter");
  const pro = stripe.priceList.find((p) => p.id === "price_professional");
  const period = sub.items.data[0].current_period_end;
  const changed = () => deliver(signedEvent(stripe, "customer.subscription.updated", { id: sub.id }));

  // Switched to Professional in Stripe's billing portal. Two events arriving together are both handled.
  stripe.update(sub.id, { items: { data: [{ price: pro, current_period_end: period }] } });
  assert.deepEqual((await Promise.all([changed(), changed()])).map((r) => r.status), [200, 200]);
  assert.equal(await planOf(m), "professional");

  // Later that price is replaced: its lookup key moves to a new price, and this member keeps paying the old one.
  stripe.update(sub.id, { items: { data: [{ price: { ...pro, lookup_key: null }, current_period_end: period }] } });
  await changed();
  assert.equal(await planOf(m), "professional", "not the Starter plan written on the subscription at checkout");

  // A price FindIt has never seen with a lookup key can be labelled in Stripe instead.
  stripe.update(sub.id, { items: { data: [{ price: { id: "price_made_by_hand", lookup_key: null, metadata: { findit_plan: "power" } }, current_period_end: period }] } });
  await changed();
  assert.equal(await planOf(m), "power");
});

test("one checkout at a time, and a second paid membership is flagged for staff", async () => {
  const email = "twice@example.com";
  const m = await t.member(email, pay);
  await m("POST", "/api/billing/checkout", { plan: "starter" });
  const first = lastSession();
  await m("POST", "/api/billing/checkout", { plan: "professional" });
  const second = lastSession();
  assert.equal(first.status, "expired", "starting again closes the checkout left open");
  assert.equal(second.status, "open");

  // If two were paid all the same (two tabs racing), staff are told so they can refund one.
  first.status = "open";
  const a = stripe.complete(first.id), b = stripe.complete(second.id);
  await deliver(signedEvent(stripe, "customer.subscription.created", { id: a.id }));
  assert.equal((await t.db.all("select 1 as found from audit_log where action = 'duplicate subscription' and target_id = ?", email)).length, 0);
  await deliver(signedEvent(stripe, "customer.subscription.created", { id: b.id }));
  await deliver(signedEvent(stripe, "customer.subscription.updated", { id: b.id })); // told once, not on every event
  const flagged = await t.db.all("select detail from audit_log where action = 'duplicate subscription' and target_id = ?", email);
  assert.equal(flagged.length, 1);
  assert.ok(flagged[0].detail.includes(a.id) && flagged[0].detail.includes(b.id), flagged[0].detail);
});

test("a missed webhook doesn't leave a membership paid for ever, or block deleting the account", async () => {
  const { m, sub } = await subscribe("missed@example.com", "starter");
  assert.equal(await planOf(m), "starter");
  // Stripe ended the subscription, but the webhook never arrived. Once the paid period is a week in the
  // past the row no longer counts, whatever it says...
  await stripe.subscriptions.cancel(sub.id);
  await t.db.run("update subscriptions set current_period_end = now() - interval '8 days', updated_at = now() - interval '2 days' where id = ?", sub.id);
  assert.equal(await planOf(m), "free");
  assert.equal((await m("POST", "/api/billing/checkout", { plan: "starter" })).status, 200, "and it doesn't stop them subscribing again");
  // ...and the daily job reads it again from Stripe and corrects it.
  assert.equal((await fetch(`${pay}/api/cron/prune`)).status, 404);
  const job = await (await fetch(`${pay}/api/cron/prune`, CRON)).json();
  assert.deepEqual([job.subscriptions.checked, job.subscriptions.changed, job.subscriptions.gone], [1, 1, 0]);
  assert.equal((await t.db.get("select status from subscriptions where id = ?", sub.id)).status, "canceled");
  assert.ok((await t.db.get("select ok from job_runs where job = 'billing-recheck' order by id desc limit 1")).ok);

  // A subscription Stripe doesn't have at all is marked as ended.
  const gone = await subscribe("gone@example.com", "starter");
  stripe.state.subscriptions.delete(gone.sub.id);
  await t.db.run("update subscriptions set current_period_end = now() - interval '3 days', updated_at = now() - interval '2 days' where id = ?", gone.sub.id);
  assert.equal((await (await fetch(`${pay}/api/cron/prune`, CRON)).json()).subscriptions.gone, 1);
  assert.equal((await t.db.get("select status from subscriptions where id = ?", gone.sub.id)).status, "canceled");

  // A stale row never stops someone deleting their account.
  const leaver = await subscribe("leaver@example.com", "starter");
  stripe.state.subscriptions.delete(leaver.sub.id);
  const deleted = await leaver.m("POST", "/api/account/delete", { password: PASSWORD });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.equal(await t.db.get("select 1 as found from users where email = 'leaver@example.com'"), undefined);
});

test("plan limits hold when requests arrive together", async () => {
  const m = await t.member("all-at-once@example.com", pay); // Free: 10 saved places
  const ids = (await m("GET", "/api/properties?pageSize=48")).body.properties.map((p) => p.id);
  assert.ok(ids.length >= 12);
  const saved = await Promise.all(ids.slice(0, 12).map((id) => m("PUT", `/api/favourites/properties/${id}`)));
  assert.deepEqual([saved.filter((r) => r.status === 200).length, saved.filter((r) => r.status === 402).length], [10, 2]);
  assert.equal((await t.db.get("select count(*)::int as n from property_favourites where user_id = ?", m.id)).n, 10);

  await t.db.run("insert into plan_grants (user_id, plan) values (?, 'starter')", m.id); // 3 saved searches, 2 shortlists
  const searches = await Promise.all(["beds=1", "beds=2", "beds=3", "pets=dogs", "maxRent=1500"].map((query) => m("POST", "/api/saved-searches", { query })));
  assert.deepEqual(searches.map((r) => r.status).sort(), [201, 201, 201, 402, 402]);
  const lists = await Promise.all(["A", "B", "C", "D"].map((name) => m("POST", "/api/shortlists", { name })));
  assert.deepEqual(lists.map((r) => r.status).sort(), [201, 201, 402, 402]);
});

test("backups cover the newer tables, and a script can tell when a database is behind the code", async () => {
  for (const table of ["stripe_prices", "assistant_usage", "recent_views", "listing_events", "alert_deliveries"]) assert.ok(BACKUP_TABLES.includes(table), table);
  // A row's references are restored before it.
  for (const [first, then] of [["listing_events", "alert_deliveries"], ["saved_searches", "alert_deliveries"], ["properties", "listing_events"], ["users", "assistant_usage"]]) {
    assert.ok(BACKUP_TABLES.indexOf(first) < BACKUP_TABLES.indexOf(then), `${first} before ${then}`);
  }
  // A round trip with rows in the new tables.
  const m = await t.member("backed-up@example.com");
  await m("GET", "/api/properties/montrose-gardens"); // a recent view
  await t.db.run("insert into assistant_usage (user_id, month, messages) values (?, '2026-12', 3)", m.id);
  const search = await t.db.get("insert into saved_searches (user_id, name, query) values (?, 'Backed up', 'beds=4') returning id", m.id);
  const event = await t.db.get("insert into listing_events (property_id, kind) values ('montrose-gardens', 'new') returning id");
  await t.db.run("insert into alert_deliveries (saved_search_id, event_id) values (?, ?)", search.id, event.id);
  const data = await exportTables(t.db);
  const copy = await openDb("memory");
  try {
    assert.ok((await pendingMigrations(copy)).length >= 13, "an empty database is behind by every update");
    await migrate(copy);
    assert.deepEqual(await pendingMigrations(copy), []);
    const counts = await restoreTables(copy, data);
    for (const table of ["assistant_usage", "recent_views", "listing_events", "alert_deliveries"]) assert.ok(counts[table] >= 1, table);
    assert.ok(await copy.get("select 1 as found from alert_deliveries where saved_search_id = ? and event_id = ?", search.id, event.id));
  } finally { await copy.close(); }
});

/* ----------------------------------------------------- Sign-in and accounts */
test("sign-in limits follow the route however its address is typed, and guard each account and inbox", async () => {
  await t.db.run("delete from rate_limits");
  const c = t.client();
  for (let i = 0; i < 20; i++) await c("POST", "/api/auth/login", { email: `nobody${i}@example.com`, password: "wrong-password" });
  for (const path of ["/api/auth/login", "/api/auth/LOGIN", "/api/auth/login/"]) {
    assert.equal((await c("POST", path, { email: "nobody@example.com", password: "wrong-password" })).status, 429, path);
  }

  // Guesses at one account from many addresses are counted against the account as well.
  await t.member("victim@example.com");
  await t.db.run("insert into rate_limits (key, window_start, hits) values ('login:victim@example.com', now(), 30) on conflict (key) do update set hits = 30, window_start = now()");
  const blocked = await t.client()("POST", "/api/auth/login", { email: "victim@example.com", password: PASSWORD });
  assert.deepEqual([blocked.status, blocked.body.code], [429, "too_many_attempts"]);

  // "Forgot password" can't be used to fill someone's inbox: five emails an hour, the same answer every time.
  await t.db.run("delete from rate_limits");
  for (let i = 0; i < 7; i++) assert.equal((await t.client()("POST", "/api/auth/forgot", { email: "victim@example.com" })).status, 200);
  assert.equal((await t.db.get("select count(*)::int as n from outbox where to_email = 'victim@example.com' and subject = 'Reset your FindIt password'")).n, 5);
});

test("an address only counts as proved once a link sent to it has been opened", async () => {
  // While email is off an account works without confirming, but nobody has proved anything.
  const email = "unproven@example.com";
  const noEmail = t.client(t.listen({ emailEnabled: false }));
  await noEmail("POST", "/api/auth/signup", { name: "Una Proven", email, password: PASSWORD });
  const signedIn = await noEmail("POST", "/api/auth/login", { email, password: PASSWORD });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  assert.equal(signedIn.body.user.emailProven, false);
  assert.equal((await noEmail("POST", "/api/account/confirm-email")).body.code, "email_off");
  const staff = await t.staff();
  const listed = (await staff("GET", "/api/admin/members?q=unproven")).body.members.find((x) => x.email === email);
  assert.equal(listed.emailProven, false, "staff can see the address isn't proved");

  // Once email is on, the member asks for a link and opens it.
  const m = await t.signIn(email, PASSWORD);
  assert.equal((await m("POST", "/api/account/confirm-email")).status, 200);
  await m("POST", "/api/auth/verify", { token: await t.lastLink(/verify-email\?token=(\S+)/) });
  assert.equal((await m("GET", "/api/auth/me")).body.user.emailProven, true);
  assert.match((await m("POST", "/api/account/confirm-email")).body.message, /already confirmed/);
});

test("signing accounts out and changing roles: admins only for staff accounts, and never your own session", async () => {
  const staff = await t.staff(), admin = await t.admin();
  const adminId = (await t.db.get("select id from users where email = 'admin@x.com'")).id;
  assert.equal((await staff("POST", `/api/admin/members/${adminId}/sign-out`)).body.code, "admin_only");
  assert.equal((await admin("GET", "/api/admin/summary")).status, 200, "the admin is still signed in");

  // "Sign out everywhere" on yourself ends your other sessions, not the one you're using.
  const elsewhere = await t.admin();
  assert.equal((await admin("POST", `/api/admin/members/${adminId}/sign-out`)).body.ended, 1);
  assert.equal((await admin("GET", "/api/admin/summary")).status, 200);
  assert.equal((await elsewhere("GET", "/api/auth/me")).body.user, null);

  // A suspended admin can be demoted even though that leaves one admin: they weren't able to act as one.
  const former = await t.member("former-admin@example.com");
  await t.db.run("update users set role = 'admin', status = 'suspended' where id = ?", former.id);
  const demoted = await admin("POST", `/api/admin/members/${former.id}/role`, { role: "member" });
  assert.equal(demoted.status, 200, JSON.stringify(demoted.body));

  // Only admins see the link to a member's Stripe customer.
  await t.db.run("update users set stripe_customer_id = 'cus_private' where id = ?", former.id);
  assert.equal((await staff("GET", `/api/admin/members/${former.id}`)).body.member.stripeCustomerId ?? null, null);
  assert.equal((await admin("GET", `/api/admin/members/${former.id}`)).body.member.stripeCustomerId, "cus_private");
});

/* ------------------------------------------------------------- Odds and ends */
test("unsubscribe links need a real secret on the hosted site; error reports never carry link tokens", () => {
  assert.equal(scrubPath("/s/abc123DEF_-x?from=email#top"), "/s/(link)");
  assert.equal(scrubPath("/reset-password?token=secret"), "/reset-password");
  assert.equal(scrubPath("/apartments/montrose-gardens"), "/apartments/montrose-gardens");

  const token = unsubscribeToken(7, 0);
  assert.deepEqual(readUnsubscribeToken(token), { userId: 7, searchId: 0 });
  const kept = { CRON_SECRET: process.env.CRON_SECRET, LINK_SIGNING_SECRET: process.env.LINK_SIGNING_SECRET, VERCEL: process.env.VERCEL };
  try {
    delete process.env.CRON_SECRET; delete process.env.LINK_SIGNING_SECRET;
    process.env.VERCEL = "1";
    assert.throws(() => unsubscribeToken(7, 0), /LINK_SIGNING_SECRET/);
    assert.equal(readUnsubscribeToken(token), null, "a link signed with the built-in development key isn't accepted");
  } finally {
    for (const [k, v] of Object.entries(kept)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("a map lookup that fails is tried again later; an address that isn't found is not", async () => {
  let mode = "down";
  const at = t.listen({ geocoder: async () => { if (mode === "down") throw new Error("The geocoder timed out"); return null; } });
  const s = await t.staff(at);
  const make = async (name) => {
    const r = await s("POST", "/api/admin/properties", { name, address: "1 Unknown Way", zip: "77002", publish: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return t.db.get("select lat, geocoded_at from properties where id = ?", r.body.property.id);
  };
  const failed = await make("Lookup Failed Lofts");
  assert.deepEqual([failed.lat, failed.geocoded_at], [null, null], "still waiting for a lookup");
  mode = "not found";
  const missing = await make("Lookup Missing Lofts");
  assert.equal(missing.lat, null);
  assert.ok(missing.geocoded_at, "looked up, and nothing was found");
});
