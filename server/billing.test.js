// Paid memberships: Stripe Checkout, the webhook, plan changes and what members see.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, fakeStripe, signedEvent, WEBHOOK_SECRET } from "./test-helpers.js";
import { PLANS } from "../shared/plans.js";

let t, stripe, pay; // pay: the address of an app with payments switched on
before(async () => {
  t = await startApp(); // payments off, like the beta today
  stripe = fakeStripe();
  pay = t.listen({ stripe, stripeWebhookSecret: WEBHOOK_SECRET });
});
after(() => t.close());

// Delivers a webhook the way Stripe does: no session, no app header, signed body.
const deliver = async (event) => {
  const r = await fetch(`${pay}/api/billing/webhook`, { method: "POST", headers: event.headers, body: event.payload });
  return { status: r.status, body: await r.json() };
};
const outbox = (subject) => t.db.all("select to_email from outbox where subject = ?", subject);
// Signs a member up on the payments app, starts a checkout and pays for it, as Stripe would.
async function subscribe(email, plan) {
  const m = await t.member(email, pay);
  const r = await m("POST", "/api/billing/checkout", { plan });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const session = [...stripe.state.sessions.values()].at(-1);
  const sub = stripe.complete(session.id);
  assert.equal((await deliver(signedEvent(stripe, "checkout.session.completed", await stripe.checkout.sessions.retrieve(session.id)))).status, 200);
  return { m, sub, session };
}

test("payments switched off: no checkout, no limits, and the site says so", async () => {
  const m = await t.member("beta@example.com");
  const me = (await m("GET", "/api/auth/me")).body;
  assert.equal(me.billingOn, false);
  assert.equal(me.membership.plan, "free");
  assert.equal(me.membership.limitsOn, false);
  const r = await m("POST", "/api/billing/checkout", { plan: "starter" });
  assert.equal(r.status, 503);
  assert.equal(r.body.code, "billing_off");
  assert.equal((await m("POST", "/api/billing/portal", {})).status, 503);
  assert.equal((await fetch(`${t.base}/api/billing/webhook`, { method: "POST", body: "{}" })).status, 503);
  assert.equal((await t.client()("POST", "/api/billing/checkout", { plan: "starter" })).status, 401);
});

test("subscribe: checkout, webhook, plan active, welcome email once, duplicate events ignored", async () => {
  const email = "payer@example.com";
  const m = await t.member(email, pay);
  const me = (await m("GET", "/api/auth/me")).body;
  assert.equal(me.billingOn, true);
  assert.equal(me.membership.limitsOn, true, "limits switch on with payments");

  for (const plan of ["team", "enterprise", "free", "nonsense"]) {
    const r = await m("POST", "/api/billing/checkout", { plan });
    assert.equal(r.status, 400, plan);
  }
  const start = await m("POST", "/api/billing/checkout", { plan: "professional" });
  assert.equal(start.status, 200);
  assert.match(start.body.url, /^https:\/\/checkout\.stripe\.test\//);
  const session = [...stripe.state.sessions.values()].at(-1);
  const p = session.params;
  assert.equal(p.mode, "subscription");
  assert.equal(p.client_reference_id, String(m.id));
  assert.deepEqual(p.line_items, [{ price: "price_professional", quantity: 1 }]);
  assert.equal(p.consent_collection.terms_of_service, "required");
  assert.match(p.custom_text.submit.message, /renews automatically each year/);
  assert.match(p.success_url, /\/account\/membership\?checkout=success&session_id=\{CHECKOUT_SESSION_ID\}$/);
  assert.match(p.cancel_url, /\/pricing\?checkout=cancelled$/);
  assert.deepEqual(p.subscription_data.metadata, { findit_user_id: String(m.id), plan: "professional" });

  // One Stripe customer per member, reused by a second attempt.
  const customer = (await t.db.get("select stripe_customer_id from users where email = ?", email)).stripe_customer_id;
  assert.match(customer, /^cus_/);
  assert.equal((await m("POST", "/api/billing/checkout", { plan: "starter" })).status, 200);
  assert.equal([...stripe.state.customers.values()].filter((c) => c.email === email).length, 1);
  assert.equal(stripe.state.sessions.get([...stripe.state.sessions.keys()].at(-1)).customer, customer);

  // Nothing changes until Stripe says the payment went through.
  assert.equal((await m("GET", "/api/account")).body.membership.plan, "free");
  const sub = stripe.complete(session.id);
  const completed = signedEvent(stripe, "checkout.session.completed", await stripe.checkout.sessions.retrieve(session.id));
  assert.deepEqual(await deliver(completed), { status: 200, body: { received: true } });

  const acct = (await m("GET", "/api/account")).body;
  assert.equal(acct.membership.plan, "professional");
  assert.equal(acct.membership.source, "subscription");
  assert.equal(acct.membership.hasBilling, true);
  assert.equal(acct.membership.subscription.status, "active");
  assert.equal(acct.membership.subscription.renewsAt, new Date(sub.items.data[0].current_period_end * 1000).toISOString());
  assert.equal(acct.membership.subscription.endsAt, null);
  assert.equal(acct.membership.benefits.favourites, PLANS.professional.benefits.favourites);
  assert.deepEqual(await outbox("Welcome to FindIt Professional"), [{ to_email: email }]);

  // Stripe sends events more than once and in any order: none of it doubles up.
  assert.deepEqual(await deliver(completed), { status: 200, body: { received: true, duplicate: true } });
  assert.equal((await deliver(signedEvent(stripe, "customer.subscription.created", sub))).status, 200);
  assert.equal((await outbox("Welcome to FindIt Professional")).length, 1, "the welcome email goes out once");
  assert.equal((await t.db.get("select count(*)::int as n from subscriptions where user_id = ?", m.id)).n, 1);
  assert.ok(await t.db.get("select 1 as found from audit_log where action = 'subscription' and target_id = ?", email));

  // Already subscribed: changes go through the billing portal instead.
  const again = await m("POST", "/api/billing/checkout", { plan: "power" });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "already_subscribed");
  const portal = await m("POST", "/api/billing/portal", {});
  assert.equal(portal.status, 200);
  assert.equal(portal.body.url, `https://billing.stripe.test/${customer}`);
  assert.match(stripe.state.portal.at(-1).return_url, /\/account\/membership$/);
});

test("the webhook only accepts Stripe's signature, and works without the app header", async () => {
  const good = signedEvent(stripe, "customer.created", { id: "cus_x" });
  assert.equal((await deliver({ ...good, headers: { "content-type": "application/json" } })).status, 400, "no signature");
  assert.equal((await deliver(signedEvent(stripe, "customer.created", { id: "cus_x" }, { secret: "whsec_wrong" }))).status, 400, "wrong secret");
  assert.equal((await deliver({ ...good, payload: good.payload.replace("cus_x", "cus_y") })).status, 400, "changed body");
  assert.deepEqual(await deliver(good), { status: 200, body: { received: true } }, "unknown event types are acknowledged");
  assert.equal((await t.client(pay)("POST", "/api/billing/portal", {})).status, 401);
  const nobody = await t.member("no-billing@example.com", pay);
  assert.equal((await nobody("POST", "/api/billing/portal", {})).body.code, "no_billing");
});

test("upgrading lifts a limit at once; failed renewals, cancellations and late events; nothing is deleted", async () => {
  const email = "limited@example.com";
  const m = await t.member(email, pay);
  const free = PLANS.free.benefits.favourites;
  const places = (await t.db.all("select id from properties where status = 'published' order by id")).map((r) => ["properties", r.id])
    .concat((await t.db.all("select id from locators where status = 'published' order by id")).map((r) => ["locators", r.id]));
  for (const [kind, id] of places.slice(0, free)) assert.equal((await m("PUT", `/api/favourites/${kind}/${id}`)).status, 200);
  const [kind, id] = places[free];
  const blocked = await m("PUT", `/api/favourites/${kind}/${id}`);
  assert.equal(blocked.status, 402);
  assert.ok(blocked.body.upgradeTo.includes("starter"));

  assert.equal((await m("POST", "/api/billing/checkout", { plan: "starter" })).status, 200);
  const session = [...stripe.state.sessions.values()].at(-1);
  const sub = stripe.complete(session.id);
  await deliver(signedEvent(stripe, "checkout.session.completed", await stripe.checkout.sessions.retrieve(session.id)));
  assert.equal((await m("PUT", `/api/favourites/${kind}/${id}`)).status, 200, "the upgrade applies straight away");

  // A renewal fails: the plan stays while Stripe retries, with a banner, and the invoice is recorded.
  stripe.update(sub.id, { status: "past_due" });
  const failed = stripe.invoice(sub.id, { status: "open", amount: 9900 });
  assert.equal((await deliver(signedEvent(stripe, "invoice.payment_failed", failed))).status, 200);
  let mem = (await m("GET", "/api/auth/me")).body.membership;
  assert.deepEqual([mem.plan, mem.subscription.status, mem.subscription.pastDue], ["starter", "past_due", true]);
  assert.equal((await t.db.get("select status, amount_due from invoices where id = ?", failed.id)).amount_due, 9900);

  // The member pays, then cancels: the plan runs to the end of the paid year.
  stripe.update(sub.id, { status: "active" });
  const paid = stripe.invoice(sub.id, { amount: 9900 });
  await deliver(signedEvent(stripe, "invoice.paid", paid));
  const receipts = (await m("GET", "/api/account")).body.invoices;
  assert.equal(receipts[0].id, paid.id);
  assert.deepEqual([receipts[0].amount, receipts[0].status, !!receipts[0].paidAt, receipts[0].url.startsWith("https://")], [9900, "paid", true, true]);
  const stale = stripe.update(sub.id, { cancel_at_period_end: true });
  await deliver(signedEvent(stripe, "customer.subscription.updated", stale));
  mem = (await m("GET", "/api/account")).body.membership;
  assert.equal(mem.plan, "starter");
  assert.equal(mem.subscription.renewsAt, null);
  assert.equal(mem.subscription.endsAt, new Date(sub.items.data[0].current_period_end * 1000).toISOString());

  // The year ends. A late copy of an older event arrives after the cancellation: Stripe is read again,
  // so the newer state wins.
  stripe.update(sub.id, { status: "canceled", ended_at: Math.floor(Date.now() / 1000) });
  await deliver(signedEvent(stripe, "customer.subscription.deleted", { ...stale, status: "canceled" }));
  await deliver(signedEvent(stripe, "customer.subscription.updated", { ...stale, status: "active" }));
  mem = (await m("GET", "/api/account")).body.membership;
  assert.deepEqual([mem.plan, mem.source, mem.subscription.status, !!mem.subscription.endedAt], ["free", "free", "canceled", true]);

  // Back on Free: everything saved is still there, but nothing more can be added.
  const saved = (await m("GET", "/api/favourites")).body;
  assert.equal(saved.properties.length + saved.locators.length, free + 1);
  assert.equal((await m("PUT", `/api/favourites/${places[free + 1][0]}/${places[free + 1][1]}`)).status, 402);
  // …and they can subscribe again.
  assert.equal((await m("POST", "/api/billing/checkout", { plan: "power" })).status, 200);
});

test("returning from checkout reads Stripe directly, only for the member's own checkout", async () => {
  const a = await t.member("returner@example.com", pay);
  await a("POST", "/api/billing/checkout", { plan: "power" });
  const session = [...stripe.state.sessions.values()].at(-1);
  const open = await a("POST", "/api/billing/checkout/confirm", { sessionId: session.id });
  assert.deepEqual([open.status, open.body.status, open.body.membership.plan], [200, "open", "free"], "not paid yet");
  stripe.complete(session.id);
  const done = await a("POST", "/api/billing/checkout/confirm", { sessionId: session.id });
  assert.deepEqual([done.body.status, done.body.membership.plan, done.body.membership.source], ["complete", "power", "subscription"]);
  assert.equal((await outbox("Welcome to FindIt Power User")).length, 1);

  const b = await t.member("nosy@example.com", pay);
  assert.equal((await b("POST", "/api/billing/checkout/confirm", { sessionId: session.id })).status, 404);
  assert.equal((await b("POST", "/api/billing/checkout/confirm", { sessionId: "not-a-session" })).status, 400);
});

test("staff grants and subscriptions together: the best plan wins", async () => {
  const { m, sub } = await subscribe("both@example.com", "starter");
  await t.db.run("insert into plan_grants (user_id, plan, reason) values (?, 'enterprise', 'Office customer')", m.id);
  let mem = (await m("GET", "/api/account")).body.membership;
  assert.deepEqual([mem.plan, mem.source, mem.subscription.plan], ["enterprise", "grant", "starter"]);
  await t.db.run("update plan_grants set revoked_at = now() where user_id = ?", m.id);
  mem = (await m("GET", "/api/account")).body.membership;
  assert.deepEqual([mem.plan, mem.source], ["starter", "subscription"]);
  assert.ok(sub.id);
});

test("a missing Stripe price or a Stripe outage gives a clear message", async () => {
  // A new app instance, so no price is remembered from the earlier tests.
  const fresh = t.listen({ stripe, stripeWebhookSecret: WEBHOOK_SECRET });
  const m = await t.member("outage@example.com", fresh);
  const saved = stripe.priceList.splice(0);
  try {
    const r = await m("POST", "/api/billing/checkout", { plan: "starter" });
    assert.deepEqual([r.status, r.body.code], [503, "plan_unavailable"]);
  } finally { stripe.priceList.push(...saved); }
  stripe.fail.customers = true;
  try {
    const r = await (await t.member("outage2@example.com", pay))("POST", "/api/billing/checkout", { plan: "starter" });
    assert.deepEqual([r.status, r.body.code], [502, "payment_provider"]);
  } finally { stripe.fail.customers = false; }
});
