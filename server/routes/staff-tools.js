// Staff tools added in Milestone 2: members (plans, suspension, roles), business totals for admins,
// listing quality checks with bulk actions, report notes and the system health panel.
import { HttpError, bad, notFound, clean } from "../http.js";
import { hashToken } from "../security.js";
import { currentPlan, subscriptionOut, PAID_STATUSES, PAID_SQL } from "../entitlements.js";
import { PLANS, PLAN_CODES, planName, planRank } from "../../shared/plans.js";
import { STALE_DAYS, isStaff } from "../../shared/catalog.js";
import { propertyOut } from "../listings.js";
import { inTexas, locateListing } from "../geocode.js";
import { estimateCents, MODEL as ASSISTANT_MODEL } from "../assistant.js";

// "100 block of Yale Street, Suite 2" and "100 Yale St" both become "100 yale st".
const STREET_WORDS = { street: "st", avenue: "ave", road: "rd", boulevard: "blvd", drive: "dr", lane: "ln", parkway: "pkwy", court: "ct", place: "pl", freeway: "fwy", north: "n", south: "s", east: "e", west: "w" };
export const normalAddress = (a) => String(a || "").toLowerCase().replace(/block of/g, " ").replace(/(\b(suite|ste|unit|apt)\b|#).*$/, " ")
  .replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).map((w) => STREET_WORDS[w] || w).join(" ");
const normalName = (n) => String(n || "").toLowerCase().replace(/\b(the|apartments?|apts?|homes|residences|lofts?)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(); };
const yearStart = () => new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1)).toISOString();

export default function staffToolRoutes(app, ctx) {
  const { db, needStaff, audit, emailOn, billingOn, storage, entitlements, cookies, COOKIE } = ctx;
  const needAdmin = (req, _res, next) => next(req.user?.role === "admin" ? undefined : new HttpError(403, "Only admins can do this.", "admin_only"));
  const idParam = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw notFound("Not found."); return n; };
  const member = async (id) => { const u = await db.get("select * from users where id = ?", idParam(id)); if (!u) throw notFound("Member not found."); return u; };

  /* ------------------------------------------------------------ Members */
  // `viewer` is the staff member looking: only admins see the link to the member's Stripe customer.
  const memberOut = async (u, viewer) => {
    const plan = await currentPlan(db, u.id);
    const latest = await db.get("select * from subscriptions where user_id = ? order by updated_at desc limit 1", u.id);
    return {
      id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, emailVerified: !!u.email_verified,
      // False for accounts made while email was off (or confirmed without a link): nobody has proved the address.
      emailProven: !!u.email_proven,
      createdAt: u.created_at, lastLoginAt: u.last_login_at, plan: plan.code, planName: planName(plan.code), planSource: plan.source,
      planExpiresAt: plan.expiresAt, subscription: subscriptionOut(latest), stripeCustomerId: viewer?.role === "admin" ? u.stripe_customer_id || null : null,
      usage: { favourites: u.favourites ?? null, savedSearches: u.searches ?? null, shortlists: u.shortlists ?? null },
    };
  };
  app.get("/api/admin/members", needStaff, async (req, res) => {
    const q = clean(req.query.q, 100).toLowerCase();
    const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
    const like = `%${q}%`;
    const rows = await db.all(`select u.*,
        ((select count(*) from property_favourites f join properties p on p.id = f.property_id where f.user_id = u.id and p.status = 'published')
          + (select count(*) from favourites f join locators l on l.id = f.locator_id where f.user_id = u.id and l.status = 'published'))::int as favourites,
        (select count(*) from saved_searches s where s.user_id = u.id)::int as searches,
        (select count(*) from shortlists s where s.user_id = u.id)::int as shortlists
      from users u where (? = '' or lower(u.email) like ? or lower(u.name) like ?)
      order by u.created_at desc limit 51 offset ?`, q, like, like, (page - 1) * 50);
    const members = [];
    for (const row of rows.slice(0, 50)) members.push(await memberOut(row, req.user));
    res.json({ members, page, more: rows.length > 50 });
  });

  app.get("/api/admin/members/:id", needStaff, async (req, res) => {
    const found = await member(req.params.id);
    // The same counters the member's own account page uses.
    const u = { ...found, favourites: await entitlements.usage("favourites", found.id), searches: await entitlements.usage("savedSearches", found.id), shortlists: await entitlements.usage("shortlists", found.id) };
    const grants = await db.all(`select g.*, a.name as granted_by_name from plan_grants g left join users a on a.id = g.granted_by
      where g.user_id = ? order by g.created_at desc`, u.id);
    const subs = await db.all("select * from subscriptions where user_id = ? order by created_at desc", u.id);
    const invoices = req.user.role === "admin" ? await db.all("select * from invoices where user_id = ? order by created_at desc limit 20", u.id) : [];
    const providers = await db.all("select p.id, p.name, p.status from providers p join provider_members m on m.provider_id = p.id where m.user_id = ?", u.id);
    res.json({
      member: await memberOut(u, req.user),
      grants: grants.map((g) => ({ id: g.id, plan: g.plan, planName: planName(g.plan), reason: g.reason, expiresAt: g.expires_at, createdAt: g.created_at,
        grantedBy: g.granted_by_name || "", revokedAt: g.revoked_at, active: !g.revoked_at && (!g.expires_at || g.expires_at > new Date().toISOString()) })),
      subscriptions: subs.map((s) => ({ id: s.id, ...subscriptionOut(s), createdAt: s.created_at })),
      invoices: invoices.map((i) => ({ id: i.id, amount: i.status === "paid" ? i.amount_paid : i.amount_due, currency: i.currency, status: i.status, paidAt: i.paid_at, createdAt: i.created_at, url: i.hosted_invoice_url })),
      providers,
    });
  });

  // Plans given by staff (Team and Enterprise customers, complimentary accounts). Admins only.
  app.post("/api/admin/members/:id/grants", needStaff, needAdmin, async (req, res) => {
    const u = await member(req.params.id);
    const plan = clean(req.body.plan, 30);
    if (!PLANS[plan] || plan === "free") throw bad("Choose a plan to give.");
    const days = req.body.days === "" || req.body.days == null ? null : Number(req.body.days);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw bad("Days must be a whole number from 1 to 3650, or empty for no end date.");
    const reason = clean(req.body.reason, 300);
    if (!reason) throw bad("Say why, for example “Team plan, invoice 1042”.");
    await db.run(`insert into plan_grants (user_id, plan, reason, expires_at, granted_by)
      values (?, ?, ?, ${days ? "now() + make_interval(days => ?)" : "null"}, ?)`, ...[u.id, plan, reason, ...(days ? [days] : []), req.user.id]);
    await audit(req, "granted plan", "account", u.email, `${planName(plan)}${days ? ` for ${days} days` : ""}: ${reason}`);
    res.status(201).json({ member: await memberOut(u, req.user) });
  });
  app.post("/api/admin/members/:id/grants/:grantId/revoke", needStaff, needAdmin, async (req, res) => {
    const u = await member(req.params.id);
    const r = await db.run("update plan_grants set revoked_at = now(), revoked_by = ? where id = ? and user_id = ? and revoked_at is null", req.user.id, idParam(req.params.grantId), u.id);
    if (!r.changes) throw notFound("That plan isn't active.");
    await audit(req, "ended plan", "account", u.email, "");
    res.json({ member: await memberOut(u, req.user) });
  });

  // Suspend or reactivate. A suspended account can't sign in and its sessions end straight away.
  app.post("/api/admin/members/:id/status", needStaff, async (req, res) => {
    const u = await member(req.params.id);
    const status = req.body.status;
    if (!["active", "suspended"].includes(status)) throw bad("Choose active or suspended.");
    if (u.id === req.user.id) throw bad("You can't suspend your own account.");
    if (isStaff(u.role) && req.user.role !== "admin") throw new HttpError(403, "Only admins can suspend staff accounts.", "admin_only");
    await db.run("update users set status = ? where id = ?", status, u.id);
    if (status === "suspended") await db.run("delete from sessions where user_id = ?", u.id);
    await audit(req, status === "suspended" ? "suspended" : "reactivated", "account", u.email, clean(req.body.reason, 300));
    res.json({ member: await memberOut(await member(u.id), req.user) });
  });

  app.post("/api/admin/members/:id/sign-out", needStaff, async (req, res) => {
    const u = await member(req.params.id);
    const self = u.id === req.user.id;
    if (isStaff(u.role) && !self && req.user.role !== "admin") throw new HttpError(403, "Only admins can sign staff accounts out.", "admin_only");
    const r = self
      ? await db.run("delete from sessions where user_id = ? and token_hash != ?", u.id, hashToken(cookies(req)[COOKIE]))
      : await db.run("delete from sessions where user_id = ?", u.id);
    await audit(req, "signed out", "account", u.email, `${r.changes} session${r.changes === 1 ? "" : "s"}`);
    res.json({ ended: r.changes });
  });

  // Roles: member, staff, admin. Admins only; the last admin can't be demoted, and nobody changes their own.
  app.post("/api/admin/members/:id/role", needStaff, needAdmin, async (req, res) => {
    const u = await member(req.params.id);
    const role = req.body.role;
    if (!["member", "staff", "admin"].includes(role)) throw bad("Choose member, staff or admin.");
    if (u.id === req.user.id) throw bad("Ask another admin to change your own role.");
    if (u.role === "admin" && u.status === "active" && role !== "admin"
      && (await db.get("select count(*)::int as n from users where role = 'admin' and status = 'active'")).n <= 1) throw bad("The site needs at least one admin.");
    await db.run("update users set role = ? where id = ?", role, u.id);
    await audit(req, "changed role", "account", u.email, `${u.role} → ${role}`);
    res.json({ member: await memberOut(await member(u.id), req.user) });
  });

  /* ---------------------------------------------------------- Business */
  // Totals for admins: members by plan, subscriptions, revenue and alert emails. Refunds stay in Stripe.
  app.get("/api/admin/business", needStaff, needAdmin, async (_req, res) => {
    const month = monthStart(), year = yearStart();
    const n = async (sql, ...args) => (await db.get(sql, ...args)).n;
    const plans = await db.all(`select x.user_id, x.plan from (
        select user_id, plan from subscriptions where ${PAID_SQL}
        union all select user_id, plan from plan_grants where revoked_at is null and (expires_at is null or expires_at > now())
      ) x join users u on u.id = x.user_id where u.role = 'member'`);
    const best = new Map();
    for (const p of plans) if (PLANS[p.plan] && planRank(p.plan) > planRank(best.get(p.user_id) || "free")) best.set(p.user_id, p.plan);
    const members = await n("select count(*)::int as n from users where role = 'member'");
    const byPlan = Object.fromEntries(PLAN_CODES.map((c) => [c, 0]));
    for (const plan of best.values()) byPlan[plan]++;
    byPlan.free = Math.max(members - [...best.values()].length, 0);
    const revenue = await db.all(`select to_char(date_trunc('month', paid_at), 'YYYY-MM') as month, sum(amount_paid)::int as cents, count(*)::int as invoices
      from invoices where status = 'paid' and paid_at >= now() - interval '12 months' group by 1 order by 1`);
    const alertRuns = await db.all("select result from job_runs where job like 'alerts-%' and ok and started_at >= ?::timestamptz", month);
    res.json({
      members: { total: members, newThisMonth: await n("select count(*)::int as n from users where role = 'member' and created_at >= ?::timestamptz", month),
        activeLast30Days: await n("select count(*)::int as n from users where role = 'member' and last_login_at >= now() - interval '30 days'"), byPlan },
      subscriptions: {
        active: await n("select count(*)::int as n from subscriptions where status in ('active', 'trialing')"),
        pastDue: await n("select count(*)::int as n from subscriptions where status = 'past_due'"),
        cancelling: await n("select count(*)::int as n from subscriptions where status in ('active', 'trialing') and (cancel_at_period_end or cancel_at is not null)"),
        newThisMonth: await n("select count(*)::int as n from subscriptions where created_at >= ?::timestamptz", month),
        endedThisMonth: await n("select count(*)::int as n from subscriptions where status not in ('active', 'trialing', 'past_due') and coalesce(ended_at, canceled_at, updated_at) >= ?::timestamptz", month),
      },
      revenue: {
        thisMonth: await n("select coalesce(sum(amount_paid), 0)::int as n from invoices where status = 'paid' and paid_at >= ?::timestamptz", month),
        thisYear: await n("select coalesce(sum(amount_paid), 0)::int as n from invoices where status = 'paid' and paid_at >= ?::timestamptz", year),
        byMonth: revenue,
      },
      assistant: await (async () => {
        const u = await db.get(`select coalesce(sum(messages), 0)::int as messages, count(*)::int as members, coalesce(sum(input_tokens), 0)::bigint as input,
          coalesce(sum(output_tokens), 0)::bigint as output, coalesce(sum(cache_read_tokens), 0)::bigint as cache_read, coalesce(sum(cache_write_tokens), 0)::bigint as cache_write
          from assistant_usage where month = ?`, month.slice(0, 7));
        const tokens = { input: Number(u.input), output: Number(u.output), cacheRead: Number(u.cache_read), cacheWrite: Number(u.cache_write) };
        return { messages: u.messages, members: u.members, ...tokens, estimatedCents: estimateCents(tokens), model: ASSISTANT_MODEL };
      })(),
      alerts: { emailsThisMonth: alertRuns.reduce((sum, r) => { try { return sum + (JSON.parse(r.result).emails || 0); } catch { return sum; } }, 0) },
      providers: {
        approved: await n("select count(*)::int as n from providers where status = 'approved'"),
        pending: await n("select count(*)::int as n from providers where status = 'pending'"),
        listings: await n("select count(*)::int as n from properties where provider_id is not null and status = 'published'"),
      },
      paidStatuses: PAID_STATUSES,
    });
  });

  /* ------------------------------------------------------ Listing quality */
  // Possible duplicates (same address and ZIP, or same name and ZIP), listings reported twice or more,
  // and provider listings nobody has confirmed lately.
  app.get("/api/admin/quality", needStaff, async (_req, res) => {
    const rows = await db.all("select * from properties where status != 'removed' order by id");
    const dismissed = new Set((await db.all("select property_a, property_b from duplicate_dismissals")).map((d) => `${d.property_a}|${d.property_b}`));
    const groups = new Map();
    for (const r of rows) {
      const keys = new Set();
      if (normalAddress(r.address) && r.zip) keys.add(`a:${normalAddress(r.address)}|${r.zip}`);
      if (normalName(r.name) && r.zip) keys.add(`n:${normalName(r.name)}|${r.zip}`);
      for (const k of keys) (groups.get(k) || groups.set(k, []).get(k)).push(r);
    }
    const pairs = new Map();
    for (const [key, list] of groups) {
      for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) {
        const [a, b] = [list[i], list[k]].sort((x, y) => x.id.localeCompare(y.id));
        const id = `${a.id}|${b.id}`;
        if (!dismissed.has(id) && !pairs.has(id)) pairs.set(id, { a: brief(a), b: brief(b), reason: key.startsWith("a:") ? "Same address and ZIP" : "Same name and ZIP" });
      }
    }
    const reported = await db.all(`select p.*, count(r.id)::int as reports from properties p join reports r on r.property_id = p.id and r.status = 'open'
      where p.status != 'removed' group by p.id having count(r.id) >= 2 order by count(r.id) desc`);
    const providerStale = rows.filter((r) => r.provider_id && r.status === "published" && (!r.availability_checked_at || r.availability_checked_at < new Date(Date.now() - STALE_DAYS * 86400000).toISOString()));
    res.json({
      noLocation: rows.filter((r) => r.status === "published" && r.lat == null).map((r) => ({ ...brief(r), hasAddress: !!String(r.address || "").trim() })),
      duplicates: [...pairs.values()],
      reported: reported.map((r) => ({ ...brief(r), reports: r.reports })),
      providerStale: providerStale.map(brief),
    });
  });
  const brief = (r) => { const p = propertyOut(r); return { id: p.id, name: p.name, address: p.address, zip: p.zip, neighborhood: p.neighborhood, status: p.status, availabilityCheckedAt: p.availabilityCheckedAt, source: p.source }; };

  app.post("/api/admin/duplicates/dismiss", needStaff, async (req, res) => {
    const [a, b] = [clean(req.body.a, 120), clean(req.body.b, 120)].sort();
    if (!a || !b || a === b) throw bad("Choose two different listings.");
    if ((await db.get("select count(*)::int as n from properties where id in (?, ?)", a, b)).n !== 2) throw notFound("Listing not found.");
    await db.run("insert into duplicate_dismissals (property_a, property_b, dismissed_by) values (?, ?, ?) on conflict do nothing", a, b, req.user.id);
    await audit(req, "not a duplicate", "property", a, `Different from ${b}`);
    res.json({ ok: true });
  });

  // Hide several listings at once, or record that their availability was checked today.
  app.post("/api/admin/properties/bulk", needStaff, async (req, res) => {
    const ids = Array.isArray(req.body.ids) ? [...new Set(req.body.ids.map((x) => clean(x, 120)).filter(Boolean))].slice(0, 200) : [];
    const action = req.body.action;
    if (!ids.length) throw bad("Choose at least one listing.");
    if (!["hide", "checked"].includes(action)) throw bad("Unknown action.");
    let changed = 0;
    for (const id of ids) {
      const r = action === "hide"
        ? await db.run("update properties set status = 'hidden', updated_at = now(), updated_by = ? where id = ? and status = 'published'", req.user.id, id)
        : await db.run("update properties set availability_checked_at = now(), updated_by = ? where id = ? and status != 'removed'", req.user.id, id);
      if (r.changes) { changed++; await audit(req, action === "hide" ? "hid" : "availability", "property", id, action === "hide" ? "Bulk hide" : "Confirmed unchanged (bulk)"); }
    }
    res.json({ changed });
  });

  /* ------------------------------------------------------ Map positions */
  app.post("/api/admin/properties/:id/location", needStaff, async (req, res) => {
    const row = await db.get("select * from properties where id = ? and status != 'removed'", req.params.id);
    if (!row) throw notFound("Listing not found.");
    if (req.body.clear) {
      await db.run("update properties set lat = null, lng = null, geo_source = null, geocoded_at = null where id = ?", row.id);
      await locateListing(db, null, await db.get("select * from properties where id = ?", row.id), ctx.geocoder);
      await audit(req, "moved pin", "property", row.id, "Back to the address lookup");
    } else {
      const lat = Number(req.body.lat), lng = Number(req.body.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !inTexas(lat, lng)) throw bad("Place the pin in Texas.");
      await db.run("update properties set lat = ?, lng = ?, geo_source = 'manual', geocoded_at = now() where id = ?", lat, lng, row.id);
      await audit(req, "moved pin", "property", row.id, `${lat.toFixed(5)}, ${lng.toFixed(5)}`);
    }
    res.json({ location: propertyOut(await db.get("select * from properties where id = ?", row.id)).location });
  });

  /* ------------------------------------------------------- Report notes */
  app.post("/api/admin/reports/:id/note", needStaff, async (req, res) => {
    const r = await db.run("update reports set staff_note = ? where id = ?", clean(req.body.note, 1000), idParam(req.params.id));
    if (!r.changes) throw notFound("Report not found.");
    await audit(req, "noted", "report", req.params.id, clean(req.body.note, 200));
    res.json({ ok: true });
  });

  /* ------------------------------------------------------- System health */
  // The last run of each scheduled job, the last payment webhook, and which services are switched on.
  app.get("/api/admin/health", needStaff, async (_req, res) => {
    const jobs = {};
    for (const job of ["backup", "prune", "billing-recheck", "alerts-daily", "alerts-instant", "provider-nudge"]) {
      const r = await db.get("select started_at, finished_at, ok, result from job_runs where job = ? order by started_at desc limit 1", job);
      const lastOk = await db.get("select started_at from job_runs where job = ? and ok order by started_at desc limit 1", job);
      jobs[job] = r ? { at: r.started_at, ok: r.ok, finished: !!r.finished_at, result: r.result.slice(0, 300), lastOkAt: lastOk?.started_at || null } : null;
    }
    res.json({
      jobs,
      lastWebhookAt: (await db.get("select max(received_at) as t from stripe_events")).t,
      emailOn: emailOn(), billingOn: billingOn(), storage: storage.kind,
      cronSecret: !!process.env.CRON_SECRET, linkSecret: !!process.env.LINK_SIGNING_SECRET,
      webhookSecret: !!process.env.STRIPE_WEBHOOK_SECRET,
    });
  });
}
