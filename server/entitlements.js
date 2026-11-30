// Which plan a member is on, and whether their plan has room for one more of something.
//
// Limits only apply once payments are set up (see `limitsOn` in app.js): until people can upgrade, nobody
// is stopped. Staff and admin accounts are never limited, so they can test and support every feature.
// Going over a limit never deletes anything; the member just can't add more until they upgrade or tidy up.
import { PLANS, BENEFITS, planName, planRank, upgradesFor } from "../shared/plans.js";
import { isStaff } from "../shared/catalog.js";
import { HttpError } from "./http.js";

// The plan a member has right now: the best of their active staff grants, otherwise Free.
// (When payments arrive, an active Stripe subscription is considered here too.)
export async function currentPlan(db, userId) {
  const grants = await db.all(`select plan, expires_at from plan_grants
    where user_id = ? and revoked_at is null and (expires_at is null or expires_at > now())`, userId);
  let best = { code: "free", source: "free", expiresAt: null };
  for (const g of grants) {
    if (PLANS[g.plan] && planRank(g.plan) > planRank(best.code)) best = { code: g.plan, source: "grant", expiresAt: g.expires_at };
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
};

export function createEntitlements(db, { limitsOn }) {
  const applies = (user) => limitsOn() && !isStaff(user.role);
  const used = async (key, userId) => (await USAGE[key](db, userId)).n;

  // 402 with what the plan allows and which plans allow more, so the site can offer the right upgrade.
  const upgradeRequired = (code, key, limit) => new HttpError(402,
    limit
      ? `Your ${planName(code)} plan includes ${limit.toLocaleString("en-US")} ${BENEFITS[key].noun}. Upgrade for more, or remove one first.`
      : `The ${planName(code)} plan doesn't include ${BENEFITS[key].label.toLowerCase()}. Upgrade to get access.`,
    "upgrade_required", { feature: key, limit, plan: code, upgradeTo: upgradesFor(code, key) });

  return {
    // Throws "upgrade required" when adding one more `key` would go past the member's plan.
    async checkRoom(user, key) {
      if (!applies(user)) return;
      const { code } = await currentPlan(db, user.id);
      const limit = PLANS[code].benefits[key];
      if (limit === null) return;
      if (limit > 0 && (await used(key, user.id)) < limit) return;
      throw upgradeRequired(code, key, limit);
    },
    // A member's plan, where it comes from, what it includes and how much of it is in use.
    async summary(user) {
      const plan = await currentPlan(db, user.id);
      const usage = {};
      for (const key of Object.keys(USAGE)) usage[key] = await used(key, user.id);
      return {
        plan: plan.code, planName: planName(plan.code), source: plan.source, expiresAt: plan.expiresAt,
        limitsOn: applies(user), benefits: PLANS[plan.code].benefits, usage,
      };
    },
  };
}
