// Email alerts for saved searches.
//
// 1. When a published listing changes in a way a renter cares about, recordListingEvents() writes a
//    listing event: "new" (published), "availability" (now available or coming soon) or "price_drop".
// 2. The alerts job (Vercel Cron, daily; hourly for "instant" alerts on Vercel Pro) looks at the events
//    since each saved search was last checked, runs the search over the listings involved, and sends
//    each member one digest email covering all their searches. Deliveries are recorded per search and
//    event, so nothing is sent twice, and a run that stops part-way simply carries on next time.
import { createHmac, timingSafeEqual } from "node:crypto";
import { AVAILABILITY, money } from "../shared/catalog.js";
import { propertyOut, filtersFromQuery, searchProperties } from "./listings.js";
import { j } from "./http.js";
import { sendMail } from "./mailer.js";
import { emails } from "./emails.js";

export const DIGEST_MAX = 10; // listings in one email; the rest are behind "see all"
const LOOKBACK_DAYS = 7; // never alert about anything older than this, e.g. after email was switched off

const LIVE = ["available", "coming_soon"];
const planKey = (p) => `${p.name}|${p.beds}`;
const planRent = (p) => p.rentMin ?? p.rentMax ?? null;

// Compares a listing before and after a change and records what renters would want to hear about.
// `before` is null for a brand-new listing. Only published listings produce events.
export async function recordListingEvents(db, before, after) {
  if (!after) return [];
  if (after.status !== "published") {
    // Taken off the site: anything about it that no alert run has looked at yet is forgotten, so that
    // publishing it again later announces it properly (rather than it never being announced at all).
    if (before?.status === "published") {
      await db.run(`delete from listing_events where property_id = ? and created_at >
        coalesce((select max(started_at) from job_runs where job = 'alerts-daily' and ok), '-infinity'::timestamptz)`, after.id);
    }
    return [];
  }
  const kinds = [];
  if (!before || before.status !== "published") {
    // Hiding and re-publishing a listing within a month doesn't make it "new" again.
    const recent = await db.get("select 1 as found from listing_events where property_id = ? and kind = 'new' and created_at > now() - interval '30 days'", after.id);
    if (!recent) kinds.push(["new", ""]);
  } else {
    if (LIVE.includes(after.availability) && !LIVE.includes(before.availability)) kinds.push(["availability", after.availability]);
    // Price drops are tracked per floor plan, so a cheaper two-bedroom is news even when the studio is
    // still the cheapest home in the building.
    const was = new Map(j(before.floor_plans).map((p) => [planKey(p), planRent(p)]));
    const drops = j(after.floor_plans).map((p) => ({ name: p.name || "", beds: p.beds, from: was.get(planKey(p)) ?? null, to: planRent(p) }))
      .filter((d) => d.from != null && d.to != null && d.to < d.from);
    if (drops.length) kinds.push(["price_drop", JSON.stringify({ drops })]);
  }
  for (const [kind, detail] of kinds) await db.run("insert into listing_events (property_id, kind, detail) values (?, ?, ?)", after.id, kind, detail);
  return kinds.map(([k]) => k);
}

/* ---------------------------------------------------------- Signed links */
// Unsubscribe links carry the member's id and the search (0 = every alert), signed with a server secret,
// so they work without signing in but can't be made up or changed to point at someone else.
// On the hosted site a secret must be configured: without one, links can't be made or accepted (a
// built-in key would let anyone forge them). Local development has a fixed key so links can be tried.
const hosted = () => process.env.NODE_ENV === "production" || !!process.env.VERCEL;
const linkSecret = () => process.env.LINK_SIGNING_SECRET || process.env.CRON_SECRET || (hosted() ? "" : "findit-local-development-only");
const sign = (payload) => {
  const secret = linkSecret();
  if (!secret) throw new Error("LINK_SIGNING_SECRET (or CRON_SECRET) must be set to make unsubscribe links.");
  return createHmac("sha256", secret).update(payload).digest("base64url");
};
export function unsubscribeToken(userId, searchId = 0) {
  const payload = Buffer.from(JSON.stringify({ u: userId, s: searchId, p: "unsub" })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
export function readUnsubscribeToken(token) {
  const [payload, mac] = String(token || "").split(".");
  if (!payload || !mac || !linkSecret()) return null;
  const expected = Buffer.from(sign(payload)), given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.p === "unsub" && Number.isInteger(data.u) && Number.isInteger(data.s) ? { userId: data.u, searchId: data.s } : null;
  } catch { return null; }
}

/* ---------------------------------------------------------------- The job */
const bedsMatch = (f, beds) => f.beds === null || (f.beds >= 3 ? beds >= 3 : beds === f.beds);

// Why a listing is in the email, checked against the listing as it is now and against the search: an
// event only becomes a reason if it is still true (a price typo that was corrected, or availability
// that was withdrawn again, is not news) and, for a price drop, if it is on a home the search is for.
export function alertReasons(events, property, f) {
  const reasons = [];
  for (const e of events) {
    if (e.kind === "new") reasons.push("New on FindIt");
    if (e.kind === "availability" && LIVE.includes(property.availability)) reasons.push(property.availability === "available" ? "Now available" : "Coming soon");
    if (e.kind === "price_drop") {
      const detail = j(e.detail, {});
      // Events recorded before price drops were tracked per floor plan hold just the lowest rent.
      const drops = Array.isArray(detail.drops) ? detail.drops : detail.to != null ? [{ name: null, beds: null, from: detail.from, to: detail.to }] : [];
      for (const d of drops) {
        const plans = property.floorPlans.filter((p) => (d.name === null ? true : planKey(p) === planKey(d)) && (d.beds === null || bedsMatch(f, p.beds)));
        const now = Math.min(...plans.map(planRent).filter((n) => n != null));
        if (!Number.isFinite(now) || now > d.to) continue; // the plan is gone, isn't one they're looking for, or costs more again
        const what = d.beds === null ? "" : `${d.beds === 0 ? "studio" : `${d.beds} bd`} `;
        reasons.push(`Price drop: ${what}now from ${money(now)}${d.from != null ? ` (was ${money(d.from)})` : ""}`);
      }
    }
  }
  return [...new Set(reasons)];
}

// Runs alerts for every member who has them on. `frequency` "daily" handles every search (so "instant"
// searches still get a daily email where hourly runs aren't set up); "instant" handles instant ones only.
//
// Each member's matches are recorded as delivered *before* their email goes out, and un-recorded if the
// send fails, so a run that is cut short or overlaps another can't email the same change twice. The run
// stops by itself after `budgetMs` (the hosting function is ended at 60 seconds): members it didn't reach
// come first next time, because members are taken in order of who has waited longest.
export async function runAlerts(db, { entitlements, siteUrl, frequency = "daily", budgetMs = 45000 }) {
  const deadline = Date.now() + budgetMs;
  // The database clock, so event times and check times always compare like with like.
  const startedAt = (await db.get("select now() as t")).t;
  const floor = new Date(new Date(startedAt).getTime() - LOOKBACK_DAYS * 86400000).toISOString();
  // Only addresses that have been proved (through a confirmation or reset link) are emailed.
  const searches = await db.all(`select s.*, u.email, u.name as user_name, u.role
    from saved_searches s join users u on u.id = s.user_id
    where s.alerts_on and u.status = 'active' and u.email_verified and u.email_proven and not u.alerts_paused
      ${frequency === "instant" ? "and s.frequency = 'instant'" : ""}
    order by s.user_id, s.id`);
  const byUser = new Map();
  for (const s of searches) (byUser.get(s.user_id) || byUser.set(s.user_id, []).get(s.user_id)).push(s);
  const waited = (list) => list.map((s) => s.last_alert_check_at || "").sort()[0];
  const members = [...byUser.entries()].sort((a, b) => (waited(a[1]) < waited(b[1]) ? -1 : waited(a[1]) > waited(b[1]) ? 1 : a[0] - b[0]));

  const totals = { members: 0, emails: 0, listings: 0, skipped: 0, failed: 0, notReached: 0 };
  for (const [userId, list] of members) {
    if (Date.now() > deadline) { totals.notReached++; continue; }
    try {
      const user = { id: userId, role: list[0].role, email: list[0].email, name: list[0].user_name };
      // What the member's plan allows today: alerts at all, at which frequencies, and which searches.
      const allowedFreq = await entitlements.benefit(user, "alerts");
      const allowedIds = await entitlements.allowedIds(user, "savedSearches");
      const usable = list.filter((s) => allowedFreq.length && (!allowedIds || allowedIds.has(s.id)) && (frequency === "daily" || allowedFreq.includes("instant")));
      totals.skipped += list.length - usable.length;
      const sections = [];
      const delivered = [];
      for (const s of usable) {
        const since = [s.last_alert_check_at, s.created_at, floor].filter(Boolean).sort().at(-1);
        const events = await db.all(`select e.id, e.kind, e.detail, e.property_id from listing_events e
          where e.created_at > ?::timestamptz and e.created_at <= ?::timestamptz
            and not exists (select 1 from alert_deliveries d where d.saved_search_id = ? and d.event_id = e.id)
          order by e.id`, since, startedAt, s.id);
        if (!events.length) continue;
        const ids = [...new Set(events.map((e) => e.property_id))];
        const rows = await db.all(`select * from properties where status = 'published' and id in (${ids.map(() => "?").join(",")})`, ...ids);
        const f = filtersFromQuery(s.query);
        const items = [];
        for (const p of searchProperties(rows.map(propertyOut), f)) {
          const mine = events.filter((e) => e.property_id === p.id);
          // Looked at, so not looked at again, whether or not anything about it is still worth saying.
          delivered.push(...mine.map((e) => [s.id, e.id]));
          const reasons = alertReasons(mine, p, f);
          if (reasons.length) items.push({ property: p, reasons });
        }
        if (items.length) sections.push({ search: s, items });
      }
      // Claim first: record the deliveries, and only email if this run is the one that recorded them.
      let claimed = 0;
      for (let i = 0; i < delivered.length; i += 200) {
        const batch = delivered.slice(i, i + 200);
        claimed += (await db.run(`insert into alert_deliveries (saved_search_id, event_id) values ${batch.map(() => "(?, ?)").join(", ")} on conflict do nothing`, ...batch.flat())).changes;
      }
      const listingCount = sections.reduce((n, sec) => n + sec.items.length, 0);
      if (listingCount && claimed === delivered.length) {
        const message = emails.alertDigest({
          name: user.name, siteUrl, sections, max: DIGEST_MAX,
          unsubscribeAll: `${siteUrl}/unsubscribe?token=${unsubscribeToken(user.id, 0)}`,
          unsubscribeFor: (searchId) => `${siteUrl}/unsubscribe?token=${unsubscribeToken(user.id, searchId)}`,
          oneClick: `${siteUrl}/api/email/unsubscribe?token=${unsubscribeToken(user.id, 0)}`,
          describe: (p) => ({ rent: p.match?.rentFrom ?? p.summary.rent?.[0] ?? null, availability: AVAILABILITY[p.availability], checked: p.availabilityCheckedAt }),
        });
        try {
          // The key makes the email provider ignore an accidental second copy of the same digest.
          await sendMail(db, { to: user.email, ...message, idempotencyKey: `findit-alert-${user.id}-${Math.max(...delivered.map(([, eventId]) => eventId))}` });
          totals.members++; totals.emails++; totals.listings += listingCount;
        } catch (e) {
          // Not sent: give the deliveries back so the next run tries again, and leave the check time alone.
          console.error(`[alerts] Couldn't email member ${user.id}:`, e.message);
          for (const [searchId, eventId] of delivered) await db.run("delete from alert_deliveries where saved_search_id = ? and event_id = ?", searchId, eventId);
          totals.failed++;
          continue;
        }
      }
      // Checked up to the start of this run, whether or not anything matched.
      if (usable.length) await db.run(`update saved_searches set last_alert_check_at = ?::timestamptz where id in (${usable.map(() => "?").join(",")})`, startedAt, ...usable.map((s) => s.id));
    } catch (e) {
      // One member's problem doesn't stop the run for everyone after them.
      console.error(`[alerts] Member ${userId} was skipped:`, e.message);
      totals.failed++;
    }
  }
  return totals;
}

// Records a scheduled job's run in job_runs (for the staff health panel) and returns its result.
// With `alone`, the run is skipped if another run whose name starts with `alone` began in the last five
// minutes and hasn't finished: two alert runs at once could otherwise both pick up the same changes.
export async function trackJob(db, job, fn, { alone = "" } = {}) {
  const run = await db.get("insert into job_runs (job) values (?) returning id", job);
  if (alone) {
    const other = await db.get(`select id from job_runs where job like ? and finished_at is null and id < ? and started_at > now() - interval '5 minutes' limit 1`, `${alone}%`, run.id);
    if (other) {
      await db.run("delete from job_runs where id = ?", run.id);
      return { skipped: "Another run is still in progress." };
    }
  }
  try {
    const result = await fn();
    await db.run("update job_runs set finished_at = now(), ok = true, result = ? where id = ?", JSON.stringify(result).slice(0, 2000), run.id);
    return result;
  } catch (e) {
    await db.run("update job_runs set finished_at = now(), ok = false, result = ? where id = ?", String(e?.message || e).slice(0, 2000), run.id);
    throw e;
  }
}
