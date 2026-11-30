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

const lowestRent = (row) => propertyOut(row).summary.rent?.[0] ?? null;
const LIVE = ["available", "coming_soon"];

// Compares a listing before and after a change and records what renters would want to hear about.
// `before` is null for a brand-new listing. Only published listings produce events.
export async function recordListingEvents(db, before, after) {
  if (!after || after.status !== "published") return [];
  const kinds = [];
  if (!before || before.status !== "published") {
    // Hiding and re-publishing a listing within a month doesn't make it "new" again.
    const recent = await db.get("select 1 as found from listing_events where property_id = ? and kind = 'new' and created_at > now() - interval '30 days'", after.id);
    if (!recent) kinds.push(["new", ""]);
  } else {
    if (LIVE.includes(after.availability) && !LIVE.includes(before.availability)) kinds.push(["availability", after.availability]);
    const was = lowestRent(before), now = lowestRent(after);
    if (was != null && now != null && now < was) kinds.push(["price_drop", JSON.stringify({ from: was, to: now })]);
  }
  for (const [kind, detail] of kinds) await db.run("insert into listing_events (property_id, kind, detail) values (?, ?, ?)", after.id, kind, detail);
  return kinds.map(([k]) => k);
}

/* ---------------------------------------------------------- Signed links */
// Unsubscribe links carry the member's id and the search (0 = every alert), signed with a server secret,
// so they work without signing in but can't be made up or changed to point at someone else.
const linkSecret = () => process.env.LINK_SIGNING_SECRET || process.env.CRON_SECRET || "findit-local-development-only";
const sign = (payload) => createHmac("sha256", linkSecret()).update(payload).digest("base64url");
export function unsubscribeToken(userId, searchId = 0) {
  const payload = Buffer.from(JSON.stringify({ u: userId, s: searchId, p: "unsub" })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
export function readUnsubscribeToken(token) {
  const [payload, mac] = String(token || "").split(".");
  if (!payload || !mac) return null;
  const expected = Buffer.from(sign(payload)), given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.p === "unsub" && Number.isInteger(data.u) && Number.isInteger(data.s) ? { userId: data.u, searchId: data.s } : null;
  } catch { return null; }
}

/* ---------------------------------------------------------------- The job */
const REASONS = {
  new: () => "New on FindIt",
  availability: (d) => (d === "available" ? "Now available" : "Coming soon"),
  price_drop: (d) => { const x = j(d, {}); return x.to != null ? `Price drop: now from ${money(x.to)}${x.from != null ? ` (was ${money(x.from)})` : ""}` : "Price drop"; },
};

// Runs alerts for every member who has them on. `frequency` "daily" handles every search (so "instant"
// searches still get a daily email where hourly runs aren't set up); "instant" handles instant ones only.
export async function runAlerts(db, { entitlements, siteUrl, frequency = "daily" }) {
  // The database clock, so event times and check times always compare like with like.
  const startedAt = (await db.get("select now() as t")).t;
  const floor = new Date(new Date(startedAt).getTime() - LOOKBACK_DAYS * 86400000).toISOString();
  const searches = await db.all(`select s.*, u.email, u.name as user_name, u.role
    from saved_searches s join users u on u.id = s.user_id
    where s.alerts_on and u.status = 'active' and u.email_verified and not u.alerts_paused
      ${frequency === "instant" ? "and s.frequency = 'instant'" : ""}
    order by s.user_id, s.id`);
  const byUser = new Map();
  for (const s of searches) (byUser.get(s.user_id) || byUser.set(s.user_id, []).get(s.user_id)).push(s);

  const totals = { members: 0, emails: 0, listings: 0, skipped: 0, failed: 0 };
  for (const [userId, list] of byUser) {
    const user = { id: userId, role: list[0].role, email: list[0].email, name: list[0].user_name };
    // What the member's plan allows today: alerts at all, at which frequencies, and which searches.
    const allowedFreq = await entitlements.benefit(user, "alerts");
    const allowedIds = await entitlements.allowedIds(user, "savedSearches");
    const sections = [];
    const delivered = [];
    for (const s of list) {
      const ok = allowedFreq.length && (!allowedIds || allowedIds.has(s.id)) && (frequency === "daily" || allowedFreq.includes("instant"));
      if (!ok) { totals.skipped++; continue; }
      const since = [s.last_alert_check_at, s.created_at, floor].filter(Boolean).sort().at(-1);
      const events = await db.all(`select e.id, e.kind, e.detail, e.property_id from listing_events e
        where e.created_at > ?::timestamptz and e.created_at <= ?::timestamptz
          and not exists (select 1 from alert_deliveries d where d.saved_search_id = ? and d.event_id = e.id)
        order by e.id`, since, startedAt, s.id);
      if (!events.length) continue;
      const ids = [...new Set(events.map((e) => e.property_id))];
      const rows = await db.all(`select * from properties where status = 'published' and id in (${ids.map(() => "?").join(",")})`, ...ids);
      const matches = searchProperties(rows.map(propertyOut), filtersFromQuery(s.query));
      if (!matches.length) continue;
      const items = matches.map((p) => {
        const mine = events.filter((e) => e.property_id === p.id);
        delivered.push(...mine.map((e) => [s.id, e.id]));
        return { property: p, reasons: [...new Set(mine.map((e) => REASONS[e.kind](e.detail)))] };
      });
      sections.push({ search: s, items });
    }
    const listingCount = sections.reduce((n, sec) => n + sec.items.length, 0);
    if (listingCount) {
      const message = emails.alertDigest({
        name: user.name, siteUrl, sections, max: DIGEST_MAX,
        unsubscribeAll: `${siteUrl}/unsubscribe?token=${unsubscribeToken(user.id, 0)}`,
        unsubscribeFor: (searchId) => `${siteUrl}/unsubscribe?token=${unsubscribeToken(user.id, searchId)}`,
        oneClick: `${siteUrl}/api/email/unsubscribe?token=${unsubscribeToken(user.id, 0)}`,
        describe: (p) => ({
          rent: p.match?.rentFrom ?? p.summary.rent?.[0] ?? null,
          availability: AVAILABILITY[p.availability],
          checked: p.availabilityCheckedAt,
        }),
      });
      // One member's email failing doesn't stop the others; their searches are tried again next run.
      try { await sendMail(db, { to: user.email, ...message }); }
      catch (e) { console.error(`[alerts] Couldn't email member ${user.id}:`, e.message); totals.failed++; continue; }
      totals.members++; totals.emails++; totals.listings += listingCount;
      for (const [searchId, eventId] of delivered) {
        await db.run("insert into alert_deliveries (saved_search_id, event_id) values (?, ?) on conflict do nothing", searchId, eventId);
      }
    }
    // Checked up to the start of this run, whether or not anything matched.
    const checked = list.filter((s) => allowedFreq.length && (!allowedIds || allowedIds.has(s.id)) && (frequency === "daily" || allowedFreq.includes("instant"))).map((s) => s.id);
    if (checked.length) await db.run(`update saved_searches set last_alert_check_at = ?::timestamptz where id in (${checked.map(() => "?").join(",")})`, startedAt, ...checked);
  }
  return totals;
}

// Records a scheduled job's run in job_runs (for the staff health panel) and returns its result.
export async function trackJob(db, job, fn) {
  const run = await db.get("insert into job_runs (job) values (?) returning id", job);
  try {
    const result = await fn();
    await db.run("update job_runs set finished_at = now(), ok = true, result = ? where id = ?", JSON.stringify(result).slice(0, 2000), run.id);
    return result;
  } catch (e) {
    await db.run("update job_runs set finished_at = now(), ok = false, result = ? where id = ?", String(e?.message || e).slice(0, 2000), run.id);
    throw e;
  }
}

