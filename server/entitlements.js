// Which plan a member is on, and whether their plan has room for one more of something.
//
// Limits only apply once payments are set up (see `limitsOn` in app.js): until people can upgrade, nobody
// is stopped. Staff and admin accounts are never limited, so they can test and support every feature.
// Going over a limit never deletes anything; the member just can't add more until they upgrade or tidy up.
import { PLANS, BENEFITS, planName, planRank, upgradesFor } from "../shared/plans.js";
import { isStaff } from "../shared/catalog.js";
import { HttpError } from "./http.js";

// Stripe subscription statuses that keep a plan. "past_due" keeps it while Stripe retries the card;
// unpaid, canceled, incomplete, incomplete_expired and paused drop the member to Free.
export const PAID_STATUSES = ["active", "trialing", "past_due"];
// The same test in SQL, for the subscriptions table. A row whose paid period ended more than a week ago
// no longer counts even if it still says "active": Stripe always moves a running subscription into its
// next period, so a row like that means a webhook was missed (the daily re-check then corrects it).
export const PAID_SQL = "status in ('active', 'trialing', 'past_due') and (current_period_end is null or current_period_end > now() - interval '7 days')";

// The plan a member has right now: the best of their paid subscriptions and active staff grants,
// otherwise Free. A subscription wins a tie with a grant, so its renewal details are the ones shown.
export async function currentPlan(db, userId) {
  // Both lookups go out together: this runs on every page load, so each saved round trip counts.
  const [subs, grants] = await Promise.all([
    db.all(`select * from subscriptions where user_id = ? and ${PAID_SQL} order by updated_at desc`, userId),
    db.all(`select plan, expires_at from plan_grants
    where user_id = ? and revoked_at is null and (expires_at is null or expires_at > now())`, userId),
  ]);
  let best = { code: "free", source: "free", expiresAt: null, subscription: null };
  for (const s of subs) {
    if (PLANS[s.plan] && planRank(s.plan) > planRank(best.code)) best = { code: s.plan, source: "subscription", expiresAt: null, subscription: s };
  }
  for (const g of grants) {
    if (PLANS[g.plan] && planRank(g.plan) > planRank(best.code)) best = { code: g.plan, source: "grant", expiresAt: g.expires_at, subscription: null };
  }
  return best;
}

// How much of each counted benefit a member is using. Later features add their own counters here.
// Saved places that staff have since hidden or removed don't count: the member can't see them.
const USAGE = {
  favourites: (db, userId) => db.get(`select (
      (select count(*) from favourites f join locators l on l.id = f.locator_id where f.user_id = ? and l.status = 'published')
    + (select count(*) from property_favourites f join properties p on p.id = f.property_id where f.user_id = ? and p.status = 'published')
    )::int as n`, userId, userId),
  savedSearches: (db, userId) => db.get("select count(*)::int as n from saved_searches where user_id = ?", userId),
  shortlists: (db, userId) => db.get("select count(*)::int as n from shortlists where user_id = ?", userId),
};
// The table behind each counted benefit, for working out which items are within the plan.
const TABLES = { savedSearches: "saved_searches", shortlists: "shortlists" };

// A subscription as the account page shows it.
export function subscriptionOut(s) {
  if (!s) return null;
  const live = PAID_STATUSES.includes(s.status);
  return {
    plan: s.plan, planName: planName(s.plan), status: s.status,
    pastDue: s.status === "past_due",
    // Renews on this date, unless it was cancelled, in which case the plan ends then instead.
    renewsAt: live && !s.cancel_at_period_end && !s.cancel_at ? s.current_period_end : null,
    endsAt: live && (s.cancel_at_period_end || s.cancel_at) ? (s.cancel_at || s.current_period_end) : null,
    endedAt: live ? null : (s.ended_at || s.canceled_at || s.updated_at),
  };
}

export function createEntitlements(db, { limitsOn }) {
  const applies = (user) => limitsOn() && !isStaff(user.role);
  const used = async (key, userId) => (await USAGE[key](db, userId)).n;

  // 402 with what the plan allows and which plans allow more, so the site can offer the right upgrade.
  const upgradeRequired = (code, key, limit) => new HttpError(402,
    limit
      ? `Your ${planName(code)} plan includes ${limit.toLocaleString("en-US")} ${BENEFITS[key].noun}. Upgrade for more, or remove one first.`
      : `The ${planName(code)} plan doesn't include ${BENEFITS[key].label.toLowerCase()}. Upgrade to get access.`,
    "upgrade_required", { feature: key, limit, plan: code, upgradeTo: upgradesFor(code, key) });

  const planFor = async (user) => (applies(user) ? (await currentPlan(db, user.id)).code : null);

  return {
    applies,
    upgradeRequired,
    // Throws "upgrade required" when adding one more `key` would go past the member's plan.
    // `count` overrides the usage counter (for limits counted per item, e.g. listings in one shortlist).
    async checkRoom(user, key, count) {
      const code = await planFor(user);
      if (!code) return;
      const limit = PLANS[code].benefits[key];
      if (limit === null) return;
      const n = count !== undefined ? count : await used(key, user.id);
      if (limit > 0 && n < limit) return;
      throw upgradeRequired(code, key, limit);
    },
    // Runs `add(tx)` only if the member has room for one more `key`. The count and the insert happen
    // together under a lock for that member, so several requests sent at the same moment are counted one
    // after another and can't all slip under the limit. `max` is a ceiling for everyone, whatever the
    // plan, and `full` the error to throw when it's reached. Use only `tx` inside `add`.
    async withRoom(user, key, add, { max = null, full = null } = {}) {
      const code = await planFor(user);
      const limit = code ? PLANS[code].benefits[key] : null;
      return db.transaction(async (tx) => {
        await tx.get("select pg_advisory_xact_lock(724002, ?::int)", user.id);
        const n = (await USAGE[key](tx, user.id)).n;
        if (limit !== null && !(limit > 0 && n < limit)) throw upgradeRequired(code, key, limit);
        if (max !== null && n >= max) throw full;
        return add(tx);
      });
    },
    // Throws "upgrade required" when the member's plan doesn't include `key` at all.
    async checkFeature(user, key) {
      const code = await planFor(user);
      if (!code) return;
      const v = PLANS[code].benefits[key];
      if (v === true || v === null || (Array.isArray(v) ? v.length > 0 : v > 0)) return;
      throw upgradeRequired(code, key, 0);
    },
    // Throws "upgrade required" unless the member's plan has alerts at this frequency.
    async checkAlerts(user, frequency) {
      const code = await planFor(user);
      if (!code || PLANS[code].benefits.alerts.includes(frequency)) return;
      if (!PLANS[code].benefits.alerts.length) throw upgradeRequired(code, "alerts", 0);
      throw new HttpError(402, `Instant alerts aren't part of the ${planName(code)} plan. Upgrade to get them, or choose a daily email.`, "upgrade_required",
        { feature: "alerts", limit: 0, plan: code, upgradeTo: upgradesFor(code, "alerts") });
    },
    // The benefit value that applies to this member: their plan's, or "unlimited" when limits don't apply.
    async benefit(user, key) {
      const code = await planFor(user);
      return code ? PLANS[code].benefits[key] : unlimited(key);
    },
    usage: used,
    // After a downgrade a member may have more saved searches or shortlists than their plan allows. The
    // oldest ones, up to the limit, keep working; the rest are kept but read-only (no alerts, nothing
    // added) until the member upgrades or deletes some. Returns the ids that work, or null for "all".
    async allowedIds(user, key) {
      const code = await planFor(user);
      const limit = code ? PLANS[code].benefits[key] : null;
      if (limit === null) return null;
      const rows = await db.all(`select id from ${TABLES[key]} where user_id = ? order by created_at, id limit ?`, user.id, limit);
      return new Set(rows.map((r) => r.id));
    },
    // A member's plan, where it comes from, what it includes and how much of it is in use, plus their
    // most recent subscription (even an ended one, so the account page can say what happened).
    async summary(user) {
      const keys = Object.keys(USAGE);
      const [plan, ...counts] = await Promise.all([currentPlan(db, user.id), ...keys.map((key) => used(key, user.id))]);
      const usage = Object.fromEntries(keys.map((key, i) => [key, counts[i]]));
      const latest = plan.subscription || await db.get("select * from subscriptions where user_id = ? order by updated_at desc limit 1", user.id);
      return {
        plan: plan.code, planName: planName(plan.code), source: plan.source, expiresAt: plan.expiresAt,
        limitsOn: applies(user), benefits: PLANS[plan.code].benefits, usage,
        subscription: subscriptionOut(latest),
        hasBilling: !!user.stripe_customer_id,
      };
    },
  };
}

// What "no limit" means for each kind of benefit when limits are switched off.
function unlimited(key) {
  const v = PLANS.enterprise.benefits[key];
  return Array.isArray(v) ? v : typeof v === "boolean" ? true : null;
}
