// Provider accounts: applying, approval, the portal, review before publishing, claims and authorisation.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./test-helpers.js";

let t;
before(async () => { process.env.CRON_SECRET = "provider-test-cron"; t = await startApp(); });
after(async () => { delete process.env.CRON_SECRET; await t.close(); });

const APPLICATION = { name: "Bayou Property Group", kind: "management_company", website: "https://bayou.example", phone: "713-555-0100",
  role: "Leasing manager", propertiesManaged: "Bayou Lofts, Bayou Flats", authorised: true };
const plan = (rent, extra = {}) => ({ name: "A1", beds: 1, baths: 1, sqft: 700, rentMin: rent, rentMax: rent + 100, units: 2, ...extra });
const LISTING = { name: "Bayou Lofts", address: "100 block of Bayou St", neighborhood: "Montrose", zip: "77006", description: "Lofts by the bayou.",
  floorPlans: [plan(1500)], availability: "available", amenities: ["Pool"] };
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ff3f0300050001ffa2b1b2ba0000000049454e44ae426082", "hex");
const mailTo = (email, like) => t.db.all("select subject, body from outbox where to_email = ? and subject like ? order by id", email, like);

// A provider that staff have approved, with its signed-in member.
async function approvedProvider(email, name = APPLICATION.name, extra = {}) {
  const m = await t.member(email);
  const applied = await m("POST", "/api/providers/apply", { ...APPLICATION, name });
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  const s = await t.staff();
  await s("POST", `/api/admin/providers/${applied.body.provider.id}`, { status: "approved", ...extra });
  return { m, id: applied.body.provider.id };
}

test("applying: checks, one application at a time, pending can't use the portal, staff decide", async () => {
  assert.equal((await t.client()("POST", "/api/providers/apply", APPLICATION)).status, 401);
  const email = "applicant@example.com";
  const m = await t.member(email);
  for (const bad of [{ name: "" }, { kind: "landlord" }, { website: "http://x.example" }, { role: "" }, { propertiesManaged: "" }, { authorised: false }]) {
    assert.equal((await m("POST", "/api/providers/apply", { ...APPLICATION, ...bad })).status, 400, JSON.stringify(bad));
  }
  const applied = await m("POST", "/api/providers/apply", APPLICATION);
  assert.equal(applied.status, 201);
  assert.equal(applied.body.provider.status, "pending");
  assert.equal((await m("POST", "/api/providers/apply", APPLICATION)).body.code, "provider_exists");
  assert.equal((await mailTo("findit-inbox@localhost", "New provider application%")).length, 1, "staff are told");
  assert.equal((await m("GET", "/api/provider")).body.provider.status, "pending");
  assert.equal((await m("GET", "/api/auth/me")).body.provider.status, "pending");
  assert.equal((await m("POST", "/api/provider/listings", LISTING)).body.code, "provider_pending");

  assert.equal((await m("GET", "/api/admin/providers")).status, 403, "members can't see the staff list");
  const s = await t.staff();
  const list = (await s("GET", "/api/admin/providers?status=pending")).body.providers;
  const mine = list.find((p) => p.id === applied.body.provider.id);
  assert.deepEqual(mine.members.map((x) => x.email), [email]);
  assert.equal((await s("GET", "/api/admin/summary")).body.pendingProviders >= 1, true);
  await s("POST", `/api/admin/providers/${mine.id}`, { status: "rejected", note: "We couldn't verify the company." });
  assert.equal((await m("POST", "/api/provider/listings", LISTING)).body.code, "provider_rejected");
  assert.match((await mailTo(email, "Your FindIt provider application%"))[0].body, /couldn't verify/);
  // After a rejection they can apply again.
  assert.equal((await m("POST", "/api/providers/apply", { ...APPLICATION, name: "Bayou Property Group LLC" })).status, 201);
});

test("new listings wait for review; approving publishes them with the provider as the source", async () => {
  const email = "provider-new@example.com";
  const { m } = await approvedProvider(email, "Heights Homes");
  assert.equal((await mailTo(email, "%is approved")).length, 1);
  const photo = (await m("POST", "/api/provider/uploads", PNG, { "content-type": "image/png" })).body.url;
  assert.equal((await m("POST", "/api/provider/listings", { ...LISTING, photos: [photo] })).status, 400, "photo rights must be confirmed");
  // Photos are uploaded here, not linked from somewhere else (where the picture could be swapped after review).
  assert.equal((await m("POST", "/api/provider/listings", { ...LISTING, photos: ["https://img.example/a.jpg"], photoRights: true })).body.code, "photo_links");
  const sent = await m("POST", "/api/provider/listings", { ...LISTING, name: "Heights Homes Flats", photos: [photo], photoRights: true, featured: true, source: "Made up", locatorId: "marcus-lee" });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.published, false);
  assert.equal((await t.client()("GET", "/api/properties?q=heights homes")).body.total, 0, "not public until approved");

  const s = await t.staff();
  const queue = (await s("GET", "/api/admin/submissions")).body.submissions;
  const sub = queue.find((x) => x.id === sent.body.submission.id);
  assert.equal(sub.kind, "new");
  assert.equal(sub.providerName, "Heights Homes");
  assert.equal(sub.proposed.name, "Heights Homes Flats");
  assert.equal(sub.proposed.featured, false, "staff-only fields are ignored");
  assert.equal(sub.proposed.locatorId, "");
  assert.equal((await s("POST", `/api/admin/submissions/${sub.id}`, { decision: "rejected", version: sub.updatedAt })).status, 400, "a rejection needs a note");
  assert.equal((await s("POST", `/api/admin/submissions/${sub.id}`, { decision: "approved" })).body.code, "version_needed", "the reviewer says which version they saw");
  // Two reviewers (or a double click) deciding at the same moment: the listing is created once.
  const both = await Promise.all([1, 2].map(() => s("POST", `/api/admin/submissions/${sub.id}`, { decision: "approved", version: sub.updatedAt })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 404]);
  const ok = both.find((r) => r.status === 200);
  assert.equal((await t.db.get("select count(*)::int as n from properties where name = 'Heights Homes Flats'")).n, 1);
  assert.deepEqual(JSON.parse((await t.db.get("select photos from properties where id = ?", ok.body.propertyId)).photos), [photo]);
  const live = (await t.client()("GET", `/api/properties/${ok.body.propertyId}`)).body.property;
  assert.equal(live.source, "Provider: Heights Homes");
  assert.equal(live.featured, false);
  assert.equal((await t.db.get("select kind from listing_events where property_id = ?", ok.body.propertyId)).kind, "new", "alerts hear about it");
  assert.equal((await mailTo(email, "Your new listing%")).length, 1);
  const portal = (await m("GET", "/api/provider")).body;
  assert.deepEqual(portal.listings.map((l) => l.id), [ok.body.propertyId]);
  assert.equal(portal.submissions[0].status, "approved");
});

test("edits: availability and prices go live now, everything else waits; staff see before/after", async () => {
  const { m, id: providerId } = await approvedProvider("provider-edit@example.com", "Midtown Living");
  const s = await t.staff();
  // A listing this provider manages (set up by staff).
  const made = await s("POST", "/api/admin/properties", { ...LISTING, name: "Midtown Living Tower", publish: true });
  const pid = made.body.property.id;
  await t.db.run("update properties set provider_id = ? where id = ?", providerId, pid);

  const r = await m("PUT", `/api/provider/listings/${pid}`, {
    availability: "coming_soon", availabilityNote: "Two homes from March", floorPlans: [plan(1400)],
    name: "Midtown Living Tower II", description: "New description",
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.applied.sort(), ["availability", "availabilityNote", "floorPlans"]);
  assert.deepEqual(r.body.pending.sort(), ["description", "name"]);
  const pub = (await t.client()("GET", `/api/properties/${pid}`)).body.property;
  assert.deepEqual([pub.availability, pub.floorPlans[0].rentMin, pub.name], ["coming_soon", 1400, "Midtown Living Tower"]);
  assert.ok(await t.db.get("select 1 as found from listing_events where property_id = ? and kind = 'price_drop'", pid), "a price drop from a provider still alerts");
  // The provider's own live changes in the same save don't make the waiting change look out of date.
  assert.equal((await s("GET", "/api/admin/submissions")).body.submissions.find((x) => x.propertyId === pid).changedSince, false);

  // A floor-plan layout change isn't a price change, so it waits; a second edit joins the waiting one.
  const again = await m("PUT", `/api/provider/listings/${pid}`, { floorPlans: [plan(1400), plan(2100, { name: "B1", beds: 2 })] });
  assert.deepEqual(again.body.pending.sort(), ["description", "floorPlans", "name"], "everything now waiting, not just this save");
  assert.equal((await t.db.get("select count(*)::int as n from listing_submissions where property_id = ? and status = 'pending'", pid)).n, 1);
  const detail = (await m("GET", `/api/provider/listings/${pid}`)).body;
  assert.deepEqual(detail.pending.fields.sort(), ["description", "floorPlans", "name"]);

  // Staff edit the listing meanwhile, then review: the change shows field by field, marked as out of date.
  await s("PUT", `/api/admin/properties/${pid}`, { incentives: "One month free" });
  const sub = (await s("GET", "/api/admin/submissions")).body.submissions.find((x) => x.propertyId === pid);
  assert.equal(sub.changedSince, true);
  const name = sub.changes.find((c) => c.field === "name");
  assert.deepEqual([name.before, name.after], ["Midtown Living Tower", "Midtown Living Tower II"]);
  assert.equal(sub.changes.find((c) => c.field === "floorPlans").after.length, 2);
  // The provider saves something else while staff have the review open: staff must look again first.
  await m("PUT", `/api/provider/listings/${pid}`, { description: "Newer description" });
  const stale = await s("POST", `/api/admin/submissions/${sub.id}`, { decision: "approved", version: sub.updatedAt });
  assert.deepEqual([stale.status, stale.body.code], [409, "submission_changed"]);
  assert.equal((await t.client()("GET", `/api/properties/${pid}`)).body.property.name, "Midtown Living Tower", "nothing was applied");
  await m("PUT", `/api/provider/listings/${pid}`, { description: "New description" });
  const seen = (await s("GET", "/api/admin/submissions")).body.submissions.find((x) => x.id === sub.id);
  assert.equal((await s("POST", `/api/admin/submissions/${sub.id}`, { decision: "approved", version: seen.updatedAt })).status, 200);
  const after = (await t.client()("GET", `/api/properties/${pid}`)).body.property;
  assert.deepEqual([after.name, after.description, after.floorPlans.length, after.incentives], ["Midtown Living Tower II", "New description", 2, "One month free"]);
  const history = (await s("GET", `/api/admin/properties/${pid}`)).body.history.map((h) => h.detail).join(" | ");
  assert.match(history, /by provider Midtown Living/);
  assert.match(history, /approved from provider Midtown Living/);

  // "Still accurate" records a check; withdrawing a waiting change.
  await t.db.run("update properties set availability_checked_at = now() - interval '30 days' where id = ?", pid);
  const confirmed = await m("POST", `/api/provider/listings/${pid}/confirm`);
  assert.equal(confirmed.body.property.availabilityStale, false);
  const w = await m("PUT", `/api/provider/listings/${pid}`, { parking: "Garage" });
  assert.equal((await m("POST", `/api/provider/submissions/${w.body.submission.id}/withdraw`)).status, 200);
  assert.equal((await s("GET", "/api/admin/submissions")).body.submissions.some((x) => x.id === w.body.submission.id), false);
});

test("providers can only touch their own listings; suspended providers are locked out", async () => {
  const a = await approvedProvider("provider-a@example.com", "Provider A");
  const b = await approvedProvider("provider-b@example.com", "Provider B");
  const s = await t.staff();
  const own = (await s("POST", "/api/admin/properties", { ...LISTING, name: "A Place", publish: true })).body.property.id;
  await t.db.run("update properties set provider_id = ? where id = ?", a.id, own);
  const staffOwned = "yale-street-lofts";

  for (const target of [own, staffOwned]) {
    assert.equal((await b.m("GET", `/api/provider/listings/${target}`)).status, 404);
    assert.equal((await b.m("PUT", `/api/provider/listings/${target}`, { availability: "unavailable" })).status, 404);
    assert.equal((await b.m("POST", `/api/provider/listings/${target}/confirm`)).status, 404);
  }
  const sub = (await a.m("PUT", `/api/provider/listings/${own}`, { description: "Mine" })).body.submission;
  assert.equal((await b.m("POST", `/api/provider/submissions/${sub.id}/withdraw`)).status, 404);
  assert.equal((await t.client()("GET", `/api/properties/${own}`)).body.property.availability, "available");
  const member = await t.member("not-a-provider@example.com");
  assert.equal((await member("GET", "/api/provider")).body.provider, null);
  assert.equal((await member("PUT", `/api/provider/listings/${own}`, {})).body.code, "not_provider");
  for (const path of ["/api/admin/submissions", "/api/admin/claims"]) assert.equal((await a.m("GET", path)).status, 403);

  await s("POST", `/api/admin/providers/${a.id}`, { status: "suspended", note: "Paused while we check" });
  assert.equal((await a.m("PUT", `/api/provider/listings/${own}`, { availability: "unavailable" })).body.code, "provider_suspended");
  assert.equal((await t.client()("GET", `/api/properties/${own}`)).status, 200, "their listings stay up");
});

test("trusted providers skip review; uploads; claiming an existing listing", async () => {
  const { m, id } = await approvedProvider("provider-trusted@example.com", "Trusted Homes", { trusted: true });
  const created = await m("POST", "/api/provider/listings", { ...LISTING, name: "Trusted Flats" });
  assert.equal(created.body.published, true);
  assert.equal((await t.client()("GET", `/api/properties/${created.body.propertyId}`)).status, 200);
  const edit = await m("PUT", `/api/provider/listings/${created.body.propertyId}`, { name: "Trusted Flats East", description: "Updated" });
  assert.deepEqual([edit.body.pending, edit.body.property.name], [[], "Trusted Flats East"]);

  // Photo upload: providers only, images only.
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ff3f0300050001ffa2b1b2ba0000000049454e44ae426082", "hex");
  const up = await m("POST", "/api/provider/uploads", png, { "content-type": "image/png" });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.match(up.body.url, /^\/uploads\/[\w-]+\.png$/);
  assert.equal((await m("POST", "/api/provider/uploads", Buffer.from("not an image"), { "content-type": "image/png" })).status, 400);
  assert.equal((await (await t.member("upload-nobody@example.com"))("POST", "/api/provider/uploads", png, { "content-type": "image/png" })).status, 403);

  // Claim a listing staff look after.
  const found = (await m("GET", "/api/provider/claimable?q=montrose gardens")).body.listings;
  assert.deepEqual(found.map((l) => l.id), ["montrose-gardens"]);
  const claim = await m("POST", "/api/provider/claims", { propertyId: "montrose-gardens", message: "We manage this property." });
  assert.equal(claim.status, 201);
  assert.equal((await m("POST", "/api/provider/claims", { propertyId: "montrose-gardens" })).body.code, "claim_exists");
  const other = await approvedProvider("provider-claim2@example.com", "Other Claimant");
  const rival = await other.m("POST", "/api/provider/claims", { propertyId: "montrose-gardens" });
  const s = await t.staff();
  assert.equal((await s("POST", `/api/admin/claims/${claim.body.claim.id}`, { decision: "approved" })).status, 200);
  assert.equal((await t.db.get("select provider_id from properties where id = 'montrose-gardens'")).provider_id, id);
  assert.equal((await s("POST", `/api/admin/claims/${rival.body.claim.id}`, { decision: "approved" })).body.code, "already_managed");
  assert.equal((await m("GET", "/api/provider/listings/montrose-gardens")).status, 200);
  assert.equal((await other.m("POST", "/api/provider/claims", { propertyId: "montrose-gardens" })).body.code, "already_managed");
});

test("weekly reminder: providers hear about listings that haven't been confirmed lately", async () => {
  const email = "provider-nudge@example.com";
  const { id } = await approvedProvider(email, "Sleepy Rentals");
  const s = await t.staff();
  const pid = (await s("POST", "/api/admin/properties", { ...LISTING, name: "Sleepy Courts", publish: true })).body.property.id;
  await t.db.run("update properties set provider_id = ?, availability_checked_at = now() - interval '40 days' where id = ?", id, pid);
  const r = await (await fetch(`${t.base}/api/cron/provider-nudge`, { headers: { authorization: "Bearer provider-test-cron" } })).json();
  assert.ok(r.emails >= 1);
  const mail = await mailTo(email, "%need%availability check");
  assert.equal(mail.length, 1);
  assert.ok(mail[0].body.includes("Sleepy Courts") && mail[0].body.includes("/provider"));
});

test("a waiting change follows the provider's latest wishes and can't undo newer live values", async () => {
  const { m, id: providerId } = await approvedProvider("provider-waiting@example.com", "Waiting Game Homes");
  const s = await t.staff();
  const pid = (await s("POST", "/api/admin/properties", { ...LISTING, name: "Waiting Game Court", parking: "Street", publish: true })).body.property.id;
  await t.db.run("update properties set provider_id = ? where id = ?", providerId, pid);
  const waiting = async () => (await m("GET", `/api/provider/listings/${pid}`)).body.pending;

  // Two fields waiting; one is put back to what the listing already says, so only the other still waits.
  await m("PUT", `/api/provider/listings/${pid}`, { parking: "Garage", description: "Fresh paint throughout." });
  assert.deepEqual((await waiting()).fields.sort(), ["description", "parking"]);
  const back = await m("PUT", `/api/provider/listings/${pid}`, { parking: "Street" });
  assert.deepEqual(back.body.pending, ["description"]);

  // A new layout waits; then the provider only changes the rent, which goes live at once. The waiting
  // layout (with the older rent in it) is dropped rather than left to overwrite the new rent on approval.
  await m("PUT", `/api/provider/listings/${pid}`, { floorPlans: [plan(1500), plan(2200, { name: "B1", beds: 2 })] });
  assert.deepEqual((await waiting()).fields.sort(), ["description", "floorPlans"]);
  const cheaper = await m("PUT", `/api/provider/listings/${pid}`, { floorPlans: [plan(1350)] });
  assert.deepEqual([cheaper.body.applied, cheaper.body.pending], [["floorPlans"], ["description"]]);
  const sub = (await s("GET", "/api/admin/submissions")).body.submissions.find((x) => x.propertyId === pid);
  assert.equal(sub.changedSince, false, "the provider's own live change isn't someone else's edit");
  assert.equal((await s("POST", `/api/admin/submissions/${sub.id}`, { decision: "approved", version: sub.updatedAt })).status, 200);
  const live = (await t.client()("GET", `/api/properties/${pid}`)).body.property;
  assert.deepEqual([live.floorPlans.length, live.floorPlans[0].rentMin, live.description], [1, 1350, "Fresh paint throughout."]);

  // Putting the last waiting field back closes the review altogether.
  const one = await m("PUT", `/api/provider/listings/${pid}`, { parking: "Garage" });
  const none = await m("PUT", `/api/provider/listings/${pid}`, { parking: "Street" });
  assert.deepEqual([none.body.pending, none.body.submission], [[], null]);
  assert.equal((await t.db.get("select status from listing_submissions where id = ?", one.body.submission.id)).status, "withdrawn");
  assert.equal(await waiting(), null);
});

test("suspended providers can't start again under a new name, and hidden listings can't be claimed", async () => {
  const { m, id } = await approvedProvider("provider-again@example.com", "Second Chances LLC");
  const s = await t.staff();
  await s("POST", `/api/admin/providers/${id}`, { status: "suspended", note: "Listings didn't check out" });
  const again = await m("POST", "/api/providers/apply", { ...APPLICATION, name: "Totally Different Homes" });
  assert.deepEqual([again.status, again.body.code], [403, "provider_suspended"]);

  const other = await approvedProvider("provider-claimer@example.com", "Claim Everything Inc");
  await t.db.run("update properties set status = 'hidden' where id = 'midtown-commons'");
  try {
    assert.equal((await other.m("POST", "/api/provider/claims", { propertyId: "midtown-commons" })).status, 404);
    assert.equal((await other.m("GET", "/api/provider/claimable?q=midtown commons")).body.listings.some((l) => l.id === "midtown-commons"), false);
  } finally { await t.db.run("update properties set status = 'published' where id = 'midtown-commons'"); }
});
