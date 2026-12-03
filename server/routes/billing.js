// Paid memberships: Stripe Checkout to subscribe, Stripe's billing portal to manage or cancel, and the
// webhook Stripe calls when anything changes. Team and Enterprise plans are arranged with staff instead.
import express from "express";
import { PLANS } from "../../shared/plans.js";
import { PAID_SQL } from "../entitlements.js";
import { stripeCall } from "../billing.js";
import { HttpError, bad, clean, notFound } from "../http.js";

const notSetUp = () => new HttpError(503, "Online payment isn't switched on yet. Every feature is free during the beta.", "billing_off");

// Registered before the JSON body parser and the same-origin header check: Stripe's signature covers the
// exact bytes it sent, and Stripe can't send our custom header. The signature is the check instead.
export function billingWebhook(app, ctx) {
  const { db, stripe, webhookSecret, billing, origin } = ctx;
  app.post("/api/billing/webhook", express.raw({ type: () => true, limit: "1mb" }), async (req, res) => {
    const client = await stripe();
    const secret = webhookSecret();
    if (!client || !secret) return res.status(503).json({ error: "Payments aren't set up." });
    let event;
    try { event = client.webhooks.constructEvent(req.body, req.get("stripe-signature") || "", secret); }
    catch { return res.status(400).json({ error: "Invalid signature." }); }
    if (await db.get("select 1 as found from stripe_events where id = ?", event.id)) return res.json({ received: true, duplicate: true });
    // If handling fails the event isn't recorded, so Stripe's retry gets another go.
    await billing.handleEvent(client, event, { origin: origin(req) });
    await db.run("insert into stripe_events (id, type) values (?, ?) on conflict do nothing", event.id, event.type);
    res.json({ received: true });
  });
}

export default function billingRoutes(app, ctx) {
  const { db, needUser, stripe, billing, entitlements, origin, audit, limit } = ctx;
  const needStripe = async () => { const c = await stripe(); if (!c) throw notSetUp(); return c; };
  const billingLimit = limit({ name: "billing", windowMs: 10 * 60000, max: 30 });

  // Starts a Stripe Checkout for one of the self-serve plans and returns the page to send the member to.
  app.post("/api/billing/checkout", billingLimit, needUser, async (req, res) => {
    const client = await needStripe();
    const code = clean(req.body.plan, 40);
    const plan = PLANS[code];
    if (!plan || plan.sale !== "online") throw bad("Choose Starter, Professional or Power User. Team and Enterprise plans are arranged with our team.", "plan_not_for_sale");
    const current = await db.get(`select plan from subscriptions where user_id = ? and ${PAID_SQL} limit 1`, req.user.id);
    if (current) throw new HttpError(409, "You already have a paid membership. Use “Manage billing” to change your plan.", "already_subscribed");

    const customer = await billing.customerFor(client, req.user);
    const price = await billing.priceFor(client, plan.lookupKey);
    // A checkout started earlier and left open (another tab, or the Back button) is closed first, so the
    // member can't end up paying for two memberships.
    await billing.closeOpenCheckouts(client, customer);
    const site = origin(req);
    const tax = process.env.STRIPE_AUTOMATIC_TAX === "true";
    const meta = { findit_user_id: String(req.user.id), plan: code };
    const session = await stripeCall(() => client.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: String(req.user.id),
      line_items: [{ price: price.id, quantity: 1 }],
      allow_promotion_codes: true,
      billing_address_collection: "auto",
      ...(tax ? { automatic_tax: { enabled: true }, customer_update: { address: "auto", name: "auto" } } : {}),
      // Needs a Terms of Service URL in Stripe's public business details (see the README).
      consent_collection: { terms_of_service: "required" },
      custom_text: {
        terms_of_service_acceptance: { message: `I agree to the [FindIt Terms of Use](${site}/terms), including the membership terms.` },
        submit: { message: "Your membership renews automatically each year until you cancel. Cancel any time from your FindIt account and keep your plan until the end of the year you've paid for." },
      },
      subscription_data: { metadata: meta },
      metadata: meta,
      success_url: `${site}/account/membership?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${site}/pricing?checkout=cancelled`,
    }));
    await audit(req, "started checkout", "account", req.user.email, plan.name);
    res.json({ url: session.url });
  });

  // The member is back from Stripe Checkout. Reads the result straight from Stripe, so their plan shows
  // at once even if the webhook hasn't arrived yet (or, in local development, can't arrive at all).
  app.post("/api/billing/checkout/confirm", billingLimit, needUser, async (req, res) => {
    const client = await needStripe();
    const id = clean(req.body.sessionId, 300);
    if (!/^cs_[A-Za-z0-9_]+$/.test(id)) throw bad("That checkout link isn't complete.");
    const session = await stripeCall(() => client.checkout.sessions.retrieve(id));
    if (session.client_reference_id !== String(req.user.id)) throw notFound("We couldn't find that checkout.");
    if (session.status === "complete" && session.subscription) {
      await stripeCall(() => billing.syncSubscription(client, typeof session.subscription === "string" ? session.subscription : session.subscription.id, { origin: origin(req) }));
    }
    const user = await db.get("select * from users where id = ?", req.user.id);
    res.json({ status: session.status, membership: await entitlements.summary(user) });
  });

  // Stripe's billing portal: change card, download receipts, switch plan or cancel.
  app.post("/api/billing/portal", billingLimit, needUser, async (req, res) => {
    const client = await needStripe();
    if (!req.user.stripe_customer_id) throw new HttpError(409, "There's no paid membership on this account to manage yet.", "no_billing");
    const session = await stripeCall(() => client.billingPortal.sessions.create({ customer: req.user.stripe_customer_id, return_url: `${origin(req)}/account/membership` }));
    res.json({ url: session.url });
  });
}
