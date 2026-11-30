// Staff tools: members, plans given by staff, suspension, roles, business totals, quality checks, health.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, PASSWORD } from "./test-helpers.js";
import { normalAddress } from "./routes/staff-tools.js";

let t;
before(async () => { t = await startApp(); });
after(() => t.close());

test("members: search, plan and usage; staff see them, members don't", async () => {
  const m = await t.member("findable@example.com", undefined, "Findable Person");
  await m("PUT", "/api/favourites/properties/montrose-gardens");
  await m("POST", "/api/saved-searches", { query: "beds=2" });
  assert.equal((await m("GET", "/api/admin/members")).status, 403);
  const s = await t.staff();
  const found = (await s("GET", "/api/admin/members?q=findable")).body.members;
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].email, found[0].plan, found[0].usage.favourites, found[0].usage.savedSearches], ["findable@example.com", "free", 1, 1]);
  assert.ok(found[0].createdAt && found[0].lastLoginAt);
  const detail = (await s("GET", `/api/admin/members/${m.id}`)).body;
  assert.deepEqual([detail.grants, detail.subscriptions, detail.invoices], [[], [], []]);
  assert.deepEqual(detail.member.usage, { favourites: 1, savedSearches: 1, shortlists: 0 });
  assert.equal((await s("GET", "/api/admin/members/999999")).status, 404);
});

test("plans given by staff: admins only, with a reason, ending works", async () => {
  const m = await t.member("granted@example.com");
  const staff = await t.staff();
  assert.equal((await staff("POST", `/api/admin/members/${m.id}/grants`, { plan: "team", reason: "Office" })).body.code, "admin_only");
  const admin = await t.admin();
  assert.equal((await admin("POST", `/api/admin/members/${m.id}/grants`, { plan: "team" })).status, 400, "a reason is required");
  assert.equal((await admin("POST", `/api/admin/members/${m.id}/grants`, { plan: "free", reason: "x" })).status, 400);
  assert.equal((await admin("POST", `/api/admin/members/${m.id}/grants`, { plan: "team", reason: "x", days: 0 })).status, 400);
  const r = await admin("POST", `/api/admin/members/${m.id}/grants`, { plan: "team", reason: "Team plan, invoice 1042", days: 365 });
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.member.plan, r.body.member.planSource], ["team", "grant"]);
  assert.ok(r.body.member.planExpiresAt);
  assert.equal((await m("GET", "/api/account")).body.membership.plan, "team");
  const grant = (await admin("GET", `/api/admin/members/${m.id}`)).body.grants[0];
  assert.deepEqual([grant.active, grant.grantedBy, grant.reason], [true, "Admin Person", "Team plan, invoice 1042"]);
  const ended = await admin("POST", `/api/admin/members/${m.id}/grants/${grant.id}/revoke`);
  assert.equal(ended.body.member.plan, "free");
  assert.equal((await admin("POST", `/api/admin/members/${m.id}/grants/${grant.id}/revoke`)).status, 404);
  assert.ok(await t.db.get("select 1 as found from audit_log where action = 'granted plan' and target_id = 'granted@example.com'"));
});

test("suspending, signing out everywhere and changing roles", async () => {
  const email = "suspendable@example.com";
  const m = await t.member(email);
  const staff = await t.staff();
  const admin = await t.admin();
  const r = await staff("POST", `/api/admin/members/${m.id}/status`, { status: "suspended", reason: "Spam" });
  assert.equal(r.body.member.status, "suspended");
  assert.equal((await m("GET", "/api/auth/me")).body.user, null, "their session ended");
  assert.equal((await t.client()("POST", "/api/auth/login", { email, password: PASSWORD })).body.code, "account_suspended");
  await staff("POST", `/api/admin/members/${m.id}/status`, { status: "active" });
  const back = await t.signIn(email, PASSWORD);
  assert.equal((await staff("POST", `/api/admin/members/${m.id}/sign-out`)).body.ended, 1);
  assert.equal((await back("GET", "/api/auth/me")).body.user, null);

  // Staff can't suspend staff, or themselves; only admins change roles; never the last admin.
  const staffId = (await t.db.get("select id from users where email = 'staff@x.com'")).id;
  const adminId = (await t.db.get("select id from users where email = 'admin@x.com'")).id;
  assert.equal((await staff("POST", `/api/admin/members/${adminId}/status`, { status: "suspended" })).body.code, "admin_only");
  assert.equal((await staff("POST", `/api/admin/members/${staffId}/status`, { status: "suspended" })).status, 400);
  assert.equal((await staff("POST", `/api/admin/members/${m.id}/role`, { role: "staff" })).body.code, "admin_only");
  assert.equal((await admin("POST", `/api/admin/members/${m.id}/role`, { role: "owner" })).status, 400);
  assert.equal((await admin("POST", `/api/admin/members/${m.id}/role`, { role: "staff" })).body.member.role, "staff");
  assert.equal((await (await t.signIn(email, PASSWORD))("GET", "/api/admin/summary")).status, 200, "the new staff member opens the console");
  assert.equal((await admin("POST", `/api/admin/members/${adminId}/role`, { role: "member" })).status, 400, "not your own role");
  await t.db.run("update users set role = 'admin' where id = ?", m.id);
  const other = await t.signIn(email, PASSWORD);
  assert.equal((await other("POST", `/api/admin/members/${adminId}/role`, { role: "member" })).status, 200, "another admin can");
  assert.equal((await admin("GET", "/api/admin/business")).status, 403, "and that admin is now a member");
  assert.equal((await other("POST", `/api/admin/members/${m.id}/role`, { role: "member" })).status, 400);
  await t.db.run("update users set role = 'admin' where id = ?", adminId);
});

test("business totals: admins only; members by plan, subscriptions and revenue", async () => {
  const staff = await t.staff();
  assert.equal((await staff("GET", "/api/admin/business")).status, 403);
  const admin = await t.admin();
  const paid = await t.member("paying@example.com");
  await t.db.run(`insert into subscriptions (id, user_id, plan, status, current_period_end) values ('sub_biz1', ?, 'professional', 'active', now() + interval '1 year')`, paid.id);
  await t.db.run(`insert into invoices (id, user_id, subscription_id, amount_paid, amount_due, status, paid_at) values ('in_biz1', ?, 'sub_biz1', 24900, 24900, 'paid', now())`, paid.id);
  const b = (await admin("GET", "/api/admin/business")).body;
  assert.ok(b.members.total >= 1);
  assert.ok(b.members.byPlan.professional >= 1);
  assert.equal(Object.values(b.members.byPlan).reduce((a, c) => a + c, 0) >= b.members.total, true);
  assert.ok(b.subscriptions.active >= 1 && b.subscriptions.newThisMonth >= 1);
  assert.ok(b.revenue.thisMonth >= 24900 && b.revenue.thisYear >= 24900);
  assert.ok(b.revenue.byMonth.at(-1).cents >= 24900);
});

test("quality: possible duplicates, dismissing them, reported listings, bulk actions, report notes", async () => {
  assert.equal(normalAddress("100 block of Yale Street, Suite 2"), "100 yale st");
  assert.equal(normalAddress("100 Yale St."), "100 yale st");
  const s = await t.staff();
  const one = (await s("POST", "/api/admin/properties", { name: "Twin Oaks", address: "500 Main Street", zip: "77002", publish: true })).body.property.id;
  const two = (await s("POST", "/api/admin/properties", { name: "Twin Oaks Apartments", address: "500 Main St", zip: "77002", publish: true })).body.property.id;
  let q = (await s("GET", "/api/admin/quality")).body;
  const pair = q.duplicates.find((d) => [d.a.id, d.b.id].sort().join() === [one, two].sort().join());
  assert.ok(pair, "same address and ZIP is flagged");
  assert.equal((await s("POST", "/api/admin/duplicates/dismiss", { a: two, b: one })).status, 200);
  q = (await s("GET", "/api/admin/quality")).body;
  assert.ok(!q.duplicates.some((d) => [d.a.id, d.b.id].includes(one) && [d.a.id, d.b.id].includes(two)), "dismissed pairs stay quiet");

  for (let i = 0; i < 2; i++) await t.client()("POST", `/api/properties/${one}/report`, { reason: "Wrong price or availability", details: `Report ${i}` });
  q = (await s("GET", "/api/admin/quality")).body;
  assert.equal(q.reported.find((r) => r.id === one)?.reports, 2);

  const report = (await s("GET", "/api/admin/reports?status=open")).body.reports.find((r) => r.targetId === one);
  assert.equal((await s("POST", `/api/admin/reports/${report.id}/note`, { note: "Called the office" })).status, 200);
  assert.equal((await s("GET", "/api/admin/reports?status=open")).body.reports.find((r) => r.id === report.id).staffNote, "Called the office");

  await t.db.run("update properties set availability_checked_at = now() - interval '60 days' where id in (?, ?)", one, two);
  assert.equal((await s("POST", "/api/admin/properties/bulk", { ids: [one, two], action: "checked" })).body.changed, 2);
  assert.equal((await t.client()("GET", `/api/properties/${one}`)).body.property.availabilityStale, false);
  assert.equal((await s("POST", "/api/admin/properties/bulk", { ids: [one, two], action: "hide" })).body.changed, 2);
  assert.equal((await t.client()("GET", `/api/properties/${two}`)).status, 404);
  assert.equal((await s("POST", "/api/admin/properties/bulk", { ids: [], action: "hide" })).status, 400);
  assert.equal((await (await t.member("bulk-nope@example.com"))("POST", "/api/admin/properties/bulk", { ids: [one], action: "hide" })).status, 403);
});

test("health: the last run of each job, the last webhook, and what's switched on", async () => {
  await t.db.run("insert into job_runs (job, finished_at, ok, result) values ('backup', now(), true, '{\"file\":\"x\"}')");
  await t.db.run("insert into job_runs (job, finished_at, ok, result) values ('alerts-daily', now(), false, 'Resend rejected the email')");
  const h = (await (await t.staff())("GET", "/api/admin/health")).body;
  assert.equal(h.jobs.backup.ok, true);
  assert.equal(h.jobs["alerts-daily"].ok, false);
  assert.match(h.jobs["alerts-daily"].result, /Resend/);
  assert.equal(h.jobs.prune, null);
  assert.equal(typeof h.emailOn, "boolean");
  assert.equal(h.billingOn, false);
});
