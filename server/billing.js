// Paid memberships through Stripe: FindIt's copy of each member's subscriptions and invoices.
//
// Stripe is the record of who has paid. Every webhook (and a member returning from checkout) makes us
// read the subscription or invoice fresh from Stripe and store it, so events that arrive late, twice or
// out of order can never leave an old state behind. Card details never touch FindIt: people pay on
// Stripe's own checkout page and manage their card in Stripe's billing portal.
import { PLANS, planName } from "../shared/plans.js";
import { PAID_STATUSES } from "./entitlements.js";
import { HttpError } from "./http.js";
import { emails } from "./emails.js";
import { sendMail } from "./mailer.js";

const ts = (seconds) => (seconds ? new Date(seconds * 1000).toISOString() : null);
const idOf = (v) => (typeof v === "string" ? v : v?.id || null);
// Prices are found by lookup key (findit_<plan>_annual), so the same code works in test and live mode.
export const planFromLookupKey = (key) => {
  const m = /^findit_([a-z]+)_annual$/.exec(key || "");
  return m && PLANS[m[1]]?.sale === "online" ? m[1] : null;
};

// Stripe errors become a clear, retryable message; the detail goes to the server log.
export async function stripeCall(fn) {
  try { return await fn(); }
  catch (e) {
    if (e instanceof HttpError) throw e;
    console.error("[stripe]", e?.type || "", e?.message || e);
    throw new HttpError(502, "We couldn't reach our payment provider. Please try again in a few minutes.", "payment_provider");
  }
}

export function createBilling(db) {
  const priceCache = new Map(); // lookup key -> { price, at }

  const audit = (userId, action, email, detail) => db.run(
    "insert into audit_log (user_id, action, target_type, target_id, detail) values (null, ?, 'account', ?, ?)", action, email, detail.slice(0, 300));

  // The member's Stripe customer, created the first time they start a checkout. The idempotency key
  // means two checkouts started at the same moment still share one customer.
  async function customerFor(stripe, user) {
    if (user.stripe_customer_id) return user.stripe_customer_id;
    const c = await stripeCall(() => stripe.customers.create(
      { email: user.email, name: user.name, metadata: { findit_user_id: String(user.id) } },
      { idempotencyKey: `findit-customer-${user.id}` }));
    await db.run("update users set stripe_customer_id = ? where id = ? and stripe_customer_id is null", c.id, user.id);
    return (await db.get("select stripe_customer_id from users where id = ?", user.id)).stripe_customer_id;
  }

  // The live yearly price for a plan, cached for ten minutes per server instance.
  async function priceFor(stripe, lookupKey) {
    const hit = priceCache.get(lookupKey);
    if (hit && Date.now() - hit.at < 10 * 60000) return hit.price;
    const r = await stripeCall(() => stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 }));
    const price = r.data?.[0];
    if (!price) {
      console.error(`[stripe] No active price has the lookup key "${lookupKey}". Add it in the Stripe dashboard (see the README).`);
      throw new HttpError(503, "That plan can't be bought online just yet. Please contact us and we'll set it up for you.", "plan_unavailable");
    }
    priceCache.set(lookupKey, { price, at: Date.now() });
    return price;
  }

  // Which FindIt account a Stripe object belongs to: the owner of its customer first (we create every
  // customer ourselves), then the account id we put in the checkout metadata.
  async function userFor(customerId, hintId) {
    const byCustomer = customerId && await db.get("select id, email, name, stripe_customer_id from users where stripe_customer_id = ?", customerId);
    if (byCustomer) return byCustomer;
    const byHint = hintId && await db.get("select id, email, name, stripe_customer_id from users where id = ?", hintId);
    if (byHint && customerId && !byHint.stripe_customer_id) {
      await db.run("update users set stripe_customer_id = ? where id = ? and stripe_customer_id is null", customerId, byHint.id);
    }
    return byHint || null;
  }

  // Reads a subscription from Stripe and stores it. Returns what changed, or null if it isn't ours.
  async function syncSubscription(stripe, subscriptionId, { userId, origin } = {}) {
    const sub = await stripe.subscriptions.retrieve(subscriptionId);
    const item = sub.items?.data?.[0];
    const plan = planFromLookupKey(item?.price?.lookup_key) || (PLANS[sub.metadata?.plan]?.sale === "online" ? sub.metadata.plan : null);
    if (!plan) { console.warn(`[stripe] Subscription ${sub.id} isn't for a FindIt plan (price lookup key "${item?.price?.lookup_key || ""}").`); return null; }
    const user = await userFor(idOf(sub.customer), userId || Number(sub.metadata?.findit_user_id) || null);
    if (!user) { console.warn(`[stripe] Subscription ${sub.id} doesn't belong to a FindIt account.`); return null; }

    const before = await db.get("select plan, status from subscriptions where id = ?", sub.id);
    // Since Stripe's 2025 API versions the billing period lives on each subscription item.
    const periodEnd = item?.current_period_end ?? sub.current_period_end ?? null;
    await db.run(`insert into subscriptions (id, user_id, plan, status, current_period_end, cancel_at_period_end, cancel_at, canceled_at, ended_at, updated_at)
      values (?, ?, ?, ?, ?::timestamptz, ?, ?::timestamptz, ?::timestamptz, ?::timestamptz, now())
      on conflict (id) do update set user_id = excluded.user_id, plan = excluded.plan, status = excluded.status,
        current_period_end = excluded.current_period_end, cancel_at_period_end = excluded.cancel_at_period_end,
        cancel_at = excluded.cancel_at, canceled_at = excluded.canceled_at, ended_at = excluded.ended_at, updated_at = now()`,
      sub.id, user.id, plan, sub.status, ts(periodEnd), !!sub.cancel_at_period_end, ts(sub.cancel_at), ts(sub.canceled_at), ts(sub.ended_at));

    if (!before || before.plan !== plan || before.status !== sub.status) {
      await audit(user.id, "subscription", user.email, `${planName(plan)}: ${before ? `${before.status} → ` : ""}${sub.status}`);
    }
    // A welcome email the first time a subscription becomes active. The update only succeeds once,
    // so a webhook and the checkout page arriving together can't both send it.
    if (["active", "trialing"].includes(sub.status)) {
      const first = await db.get("update subscriptions set welcomed_at = now() where id = ? and welcomed_at is null returning id", sub.id);
      if (first) {
        try { await sendMail(db, { to: user.email, ...emails.planStarted({ name: user.name, planName: planName(plan), siteUrl: origin || process.env.PUBLIC_URL || "" }) }); }
        catch (e) { console.error("[mail] Couldn't send the welcome email:", e.message); }
      }
    }
    return { userId: user.id, plan, status: sub.status, paid: PAID_STATUSES.includes(sub.status) };
  }

  // Reads an invoice from Stripe and stores it, for the member's payment history and business totals.
  async function syncInvoice(stripe, invoiceId) {
    const inv = await stripe.invoices.retrieve(invoiceId);
    const user = await userFor(idOf(inv.customer));
    const subscriptionId = idOf(inv.parent?.subscription_details?.subscription) || idOf(inv.subscription);
    await db.run(`insert into invoices (id, user_id, subscription_id, amount_paid, amount_due, currency, status, paid_at, hosted_invoice_url, created_at)
      values (?, ?, ?, ?, ?, ?, ?, ?::timestamptz, ?, ?::timestamptz)
      on conflict (id) do update set user_id = excluded.user_id, subscription_id = excluded.subscription_id, amount_paid = excluded.amount_paid,
        amount_due = excluded.amount_due, currency = excluded.currency, status = excluded.status, paid_at = excluded.paid_at,
        hosted_invoice_url = excluded.hosted_invoice_url`,
      inv.id, user?.id ?? null, subscriptionId, inv.amount_paid || 0, inv.amount_due || 0, inv.currency || "usd", inv.status || "",
      ts(inv.status_transitions?.paid_at), inv.hosted_invoice_url || "", ts(inv.created) || new Date().toISOString());
    return { subscriptionId };
  }

  // One verified webhook event. Unknown event types are acknowledged and ignored.
  async function handleEvent(stripe, event, { origin } = {}) {
    const obj = event.data?.object || {};
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        if (obj.mode === "subscription" && obj.subscription) {
          return syncSubscription(stripe, idOf(obj.subscription), { userId: Number(obj.client_reference_id) || null, origin });
        }
        return null;
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      case "customer.subscription.paused":
      case "customer.subscription.resumed":
        return syncSubscription(stripe, obj.id, { origin });
      case "invoice.paid":
      case "invoice.payment_succeeded":
      case "invoice.payment_failed":
      case "invoice.finalized":
      case "invoice.voided":
      case "invoice.marked_uncollectible": {
        const { subscriptionId } = await syncInvoice(stripe, obj.id);
        // A failed renewal moves the subscription to past_due; read it again so the banner shows.
        return subscriptionId ? syncSubscription(stripe, subscriptionId, { origin }) : null;
      }
      default:
        return null;
    }
  }

  return { customerFor, priceFor, syncSubscription, syncInvoice, handleEvent };
}
