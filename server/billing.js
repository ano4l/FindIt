// Paid memberships through Stripe: FindIt's copy of each member's subscriptions and invoices.
//
// Stripe is the record of who has paid. Every webhook (and a member returning from checkout) makes us
// read the subscription or invoice fresh from Stripe and store it, so events that arrive late, twice or
// out of order can never leave an old state behind. A daily job re-reads any subscription that looks out
// of date, in case a webhook never arrived at all. Card details never touch FindIt: people pay on
// Stripe's own checkout page and manage their card in Stripe's billing portal.
import { PLANS, planName } from "../shared/plans.js";
import { PAID_STATUSES, PAID_SQL } from "./entitlements.js";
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

const online = (code) => PLANS[code]?.sale === "online";
// Subscription statuses that are over for good.
const ENDED = ["canceled", "incomplete_expired"];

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
  const knownPrices = new Map(); // price id -> plan, as already stored by this server instance

  const audit = (action, email, detail) => db.run(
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

  // Remembers which plan a price is for, the first time it's seen carrying a plan's lookup key. Prices are
  // replaced by moving the lookup key to a new price; members who keep paying the old one are then still
  // recognised by its id.
  async function rememberPrice(price, plan) {
    if (!price?.id || !plan || knownPrices.get(price.id) === plan) return;
    await db.run("insert into stripe_prices (price_id, plan) values (?, ?) on conflict (price_id) do update set plan = excluded.plan, seen_at = now()", price.id, plan);
    knownPrices.set(price.id, plan);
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
    await rememberPrice(price, planFromLookupKey(lookupKey));
    priceCache.set(lookupKey, { price, at: Date.now() });
    return price;
  }

  // Which plan a subscription is for, from the price being paid now: its lookup key, then what we
  // remembered about that price, then a "findit_plan" label on the price in Stripe. The plan written on
  // the subscription at checkout comes last: it goes out of date when the member switches plan in Stripe.
  async function planOf(q, sub) {
    const price = sub.items?.data?.[0]?.price;
    const byKey = planFromLookupKey(price?.lookup_key);
    if (byKey) return { plan: byKey, remember: price };
    const stored = price?.id ? await q.get("select plan from stripe_prices where price_id = ?", price.id) : null;
    if (online(stored?.plan)) return { plan: stored.plan };
    if (online(price?.metadata?.findit_plan)) return { plan: price.metadata.findit_plan };
    return { plan: online(sub.metadata?.plan) ? sub.metadata.plan : null };
  }

  // Which FindIt account a Stripe object belongs to: the owner of its customer, and nothing else. FindIt
  // creates every customer itself and stores its id on the account before a checkout can start. The
  // account id written in Stripe's metadata is deliberately not used: after a database restore, or with
  // one Stripe test account shared by two copies of the site, it can be somebody else's account.
  const userFor = async (q, customerId) => (customerId ? (await q.get("select id, email, name from users where stripe_customer_id = ?", customerId)) || null : null);

  // Reads a subscription from Stripe and stores it. Returns what changed, or null if it isn't ours.
  async function syncSubscription(stripe, subscriptionId, { origin } = {}) {
    const out = await db.transaction(async (tx) => {
      // One at a time per subscription, reading Stripe while holding the lock: whoever stores last also
      // read last, so two events handled at the same moment can't leave the older state behind.
      await tx.get("select pg_advisory_xact_lock(724003, hashtext(?))", String(subscriptionId));
      const sub = await stripe.subscriptions.retrieve(subscriptionId, {}, { timeout: 15000 });
      const item = sub.items?.data?.[0];
      const { plan, remember } = await planOf(tx, sub);
      if (!plan) { console.warn(`[stripe] Subscription ${sub.id} isn't for a FindIt plan (price ${item?.price?.id || "?"}, lookup key "${item?.price?.lookup_key || ""}").`); return null; }
      const user = await userFor(tx, idOf(sub.customer));
      if (!user) { console.warn(`[stripe] Subscription ${sub.id} is for Stripe customer ${idOf(sub.customer)}, which no FindIt account owns. It was left alone.`); return null; }

      const before = await tx.get("select plan, status from subscriptions where id = ?", sub.id);
      // Since Stripe's 2025 API versions the billing period lives on each subscription item.
      const periodEnd = item?.current_period_end ?? sub.current_period_end ?? null;
      await tx.run(`insert into subscriptions (id, user_id, plan, status, current_period_end, cancel_at_period_end, cancel_at, canceled_at, ended_at, updated_at)
        values (?, ?, ?, ?, ?::timestamptz, ?, ?::timestamptz, ?::timestamptz, ?::timestamptz, now())
        on conflict (id) do update set user_id = excluded.user_id, plan = excluded.plan, status = excluded.status,
          current_period_end = excluded.current_period_end, cancel_at_period_end = excluded.cancel_at_period_end,
          cancel_at = excluded.cancel_at, canceled_at = excluded.canceled_at, ended_at = excluded.ended_at, updated_at = now()`,
        sub.id, user.id, plan, sub.status, ts(periodEnd), !!sub.cancel_at_period_end, ts(sub.cancel_at), ts(sub.canceled_at), ts(sub.ended_at));
      // A second paid subscription for the same member (two checkouts both paid): flagged for staff below.
      const others = !before && PAID_STATUSES.includes(sub.status)
        ? await tx.all(`select id from subscriptions where user_id = ? and id <> ? and ${PAID_SQL}`, user.id, sub.id) : [];
      return { sub, plan, user, before, others, remember };
    });
    if (!out) return null;
    const { sub, plan, user, before, others } = out;
    await rememberPrice(out.remember, plan);

    if (!before || before.plan !== plan || before.status !== sub.status) {
      await audit("subscription", user.email, `${planName(plan)}: ${before ? `${before.status} → ` : ""}${sub.status}`);
    }
    if (others.length) {
      console.error(`[stripe] ${user.email} now has ${others.length + 1} paid subscriptions (${[sub.id, ...others.map((o) => o.id)].join(", ")}). Cancel and refund the extra one in Stripe.`);
      await audit("duplicate subscription", user.email, `Paying for ${others.length + 1} memberships at once (${[sub.id, ...others.map((o) => o.id)].join(", ")}). Cancel and refund the extra one in Stripe.`);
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
    const user = await userFor(db, idOf(inv.customer));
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
        if (obj.mode === "subscription" && obj.subscription) return syncSubscription(stripe, idOf(obj.subscription), { origin });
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

  // Closes any checkout the member started earlier and left open, so only the newest one can be paid.
  async function closeOpenCheckouts(stripe, customerId) {
    const open = await stripeCall(() => stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: 20 }));
    for (const s of open.data || []) {
      // Losing a race with the member paying or the session timing out is fine: it's no longer open.
      await stripe.checkout.sessions.expire(s.id).catch((e) => console.warn(`[stripe] Couldn't close checkout ${s.id}: ${e.message}`));
    }
  }

  // Cancels a subscription in Stripe. One that has already ended, or that this Stripe account doesn't
  // have at all, counts as done: there is nothing left to cancel.
  async function cancelSubscription(stripe, id) {
    try { await stripe.subscriptions.cancel(id); }
    catch (e) {
      if (e?.type !== "StripeInvalidRequestError") throw e;
      const now = await stripe.subscriptions.retrieve(id).catch((err) => { if (err?.type === "StripeInvalidRequestError") return null; throw err; });
      if (now && !ENDED.includes(now.status)) throw e;
    }
  }

  // A daily safety net for webhooks that never arrived: subscriptions that look out of date (their paid
  // period is over but they're still marked as running, or they've been waiting on a payment for a day)
  // are read again from Stripe. One that Stripe no longer has is marked as ended.
  async function reconcile(stripe, { origin, max = 40 } = {}) {
    const rows = await db.all(`select id from subscriptions
      where status not in ('canceled', 'incomplete_expired') and updated_at < now() - interval '20 hours'
        and (current_period_end < now() - interval '1 day' or status not in ('active', 'trialing'))
      order by updated_at limit ?`, max);
    const totals = { checked: 0, changed: 0, gone: 0, failed: 0 };
    for (const { id } of rows) {
      const before = await db.get("select plan, status from subscriptions where id = ?", id);
      try {
        const now = await syncSubscription(stripe, id, { origin });
        totals.checked++;
        if (now && (now.status !== before.status || now.plan !== before.plan)) totals.changed++;
        // Not ours after all (no account owns its customer): stop looking at it every day.
        if (!now) await db.run("update subscriptions set updated_at = now() where id = ?", id);
      } catch (e) {
        if (e?.type === "StripeInvalidRequestError") {
          await db.run("update subscriptions set status = 'canceled', ended_at = coalesce(ended_at, now()), updated_at = now() where id = ?", id);
          totals.gone++;
        } else { console.error(`[stripe] Couldn't re-check subscription ${id}:`, e?.message || e); totals.failed++; }
      }
    }
    return totals;
  }

  return { customerFor, priceFor, syncSubscription, syncInvoice, handleEvent, closeOpenCheckouts, cancelSubscription, reconcile };
}
