// The site for the browser tests (pnpm test:e2e): the real API and the built front end on a throwaway
// in-memory database with the sample listings, and stand-ins for the outside services, so the tests need
// no keys and touch nothing real.
//   Stripe      -> the in-memory stand-in from server/test-helpers.js, with a "checkout" page that pays at once
//   Claude      -> a scripted client that runs one real listing search and sums it up
//   Geocoder    -> always the middle of Houston
//   Email       -> the development outbox (read through /api/dev/outbox)
import express from "express";
import { openDb, migrate, seedLocators, seedProperties } from "../server/db.js";
import { createApp } from "../server/app.js";
import { hashPassword } from "../server/security.js";
import { fakeStripe, signedEvent, WEBHOOK_SECRET } from "../server/test-helpers.js";

const PORT = Number(process.env.E2E_PORT || 3100);
const SITE = `http://localhost:${PORT}`;
process.env.CRON_SECRET = "e2e-cron-secret";
process.env.LINK_SIGNING_SECRET = "e2e-link-secret";
process.env.PUBLIC_URL = SITE;

const db = await openDb("memory");
await migrate(db); await seedLocators(db); await seedProperties(db);
// An admin exists from the start, so the first person to sign up in a test is an ordinary member.
await db.run("insert into users (email, name, password_hash, role, email_verified) values ('admin@e2e.test', 'Ada Admin', ?, 'admin', true)", hashPassword("AdminPass1!Long"));

const stripe = fakeStripe();
const createSession = stripe.checkout.sessions.create;
stripe.checkout.sessions.create = async (params) => {
  const s = await createSession(params);
  stripe.state.sessions.get(s.id).url = s.url = `${SITE}/__e2e/checkout/${s.id}`;
  return s;
};
stripe.billingPortal.sessions.create = async (p) => ({ url: `${SITE}/__e2e/portal/${p.customer}` });
const webhook = async (type, object) => {
  const e = signedEvent(stripe, type, object);
  await fetch(`${SITE}/api/billing/webhook`, { method: "POST", headers: e.headers, body: e.payload });
};

// Stand-in Claude: first asks for a search of the area named in the question, then sums up what came back.
const AREAS = ["montrose", "heights", "midtown", "downtown", "galleria"];
const scripted = (params) => {
  const last = params.messages.at(-1);
  const result = Array.isArray(last.content) && last.content[0]?.type === "tool_result" ? JSON.parse(last.content[0].content) : null;
  if (!result) {
    const question = last.content[0].text.toLowerCase();
    const text = "Let me search FindIt.";
    return { text, stop_reason: "tool_use", content: [{ type: "text", text }, { type: "tool_use", id: `toolu_${Date.now()}`, name: "search_listings", input: { area: AREAS.find((a) => question.includes(a)) || "houston" } }] };
  }
  const text = result.total ? `I found ${result.total} on FindIt. ${result.listings[0].name} is ${result.listings[0].availability.toLowerCase()}, last checked ${result.listings[0].availability_checked}. Please confirm with the property.` : "Nothing matches that yet.";
  return { text, stop_reason: "end_turn", content: [{ type: "text", text }] };
};
const stream = (params) => {
  const reply = scripted(params), handlers = {};
  return {
    on(event, cb) { (handlers[event] ||= []).push(cb); return this; },
    abort() {},
    async finalMessage() { for (const cb of handlers.text || []) cb(reply.text); return { content: reply.content, stop_reason: reply.stop_reason, usage: { input_tokens: 500, output_tokens: 40 } }; },
  };
};
const anthropic = { messages: { stream }, beta: { messages: { stream } } };

const site = express();
// "Stripe Checkout": pays straight away, tells FindIt through the webhook, and sends the member back.
site.get("/__e2e/checkout/:id", async (req, res) => {
  const s = stripe.state.sessions.get(req.params.id);
  if (!s) return res.status(404).send("No such checkout.");
  const sub = stripe.complete(s.id);
  await webhook("checkout.session.completed", await stripe.checkout.sessions.retrieve(s.id));
  await webhook("invoice.paid", stripe.invoice(sub.id));
  res.redirect(s.params.success_url.replace("{CHECKOUT_SESSION_ID}", s.id));
});
// "Billing portal": one link per thing a member (or Stripe) might do.
site.get("/__e2e/portal/:customer{/:action}", async (req, res) => {
  const sub = [...stripe.state.subscriptions.values()].filter((x) => x.customer === req.params.customer).at(-1);
  const action = req.params.action;
  if (sub && action === "fail") { stripe.update(sub.id, { status: "past_due" }); await webhook("invoice.payment_failed", stripe.invoice(sub.id, { status: "open" })); }
  if (sub && action === "cancel") await webhook("customer.subscription.updated", stripe.update(sub.id, { cancel_at_period_end: true }));
  if (sub && action === "end") await webhook("customer.subscription.deleted", stripe.update(sub.id, { status: "canceled", ended_at: Math.floor(Date.now() / 1000) }));
  if (action) return res.redirect(`${SITE}/account/membership`);
  res.send(`<h1>Test billing portal</h1>${["fail", "cancel", "end"].map((a) => `<p><a href="/__e2e/portal/${req.params.customer}/${a}">${a}</a></p>`).join("")}<p><a href="/account/membership">Back to FindIt</a></p>`);
});
// Tests call this before each journey so the sign-in rate limit never gets in the way.
site.post("/__e2e/reset-limits", async (_req, res) => { await db.run("delete from rate_limits"); res.json({ ok: true }); });

// Makes an account look as if it was created while confirmation emails were off: confirmed, never proven.
site.post("/__e2e/unprove", express.json(), async (req, res) => { await db.run("update users set email_proven = false where email = ?", String(req.body?.email || "")); res.json({ ok: true }); });

site.use(createApp(db, { stripe, stripeWebhookSecret: WEBHOOK_SECRET, anthropic, geocoder: async () => ({ lat: 29.7604, lng: -95.3698 }) }));
site.listen(PORT, () => console.log(`FindIt test site on ${SITE}`));
