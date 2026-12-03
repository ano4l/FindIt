// Provider accounts: property owners and management companies apply, staff approve them, and they
// then keep their own listings up to date from the provider portal.
//
// Review policy (decision 7 in the M2 plan, the client can change it): availability and rent updates from
// an approved provider go live at once, because the provider is the freshest source. New listings and
// everything else (name, address, description, photos, amenities, contact details, floor-plan layout) wait
// for staff review. Staff can mark a provider "trusted" so all its changes go live at once.
import express from "express";
import { HttpError, bad, notFound, clean, j, NOW, urlOk } from "../http.js";
import { PHOTO_TYPES } from "../storage.js";
import { MAX_UPLOAD } from "../store.js";
import { parseProperty, propertyOut } from "../listings.js";
import { STALE_DAYS } from "../../shared/catalog.js";
import { sendMail } from "../mailer.js";
import { emails } from "../emails.js";
import { trackJob } from "../alerts.js";

const KINDS = { owner: "Property owner", management_company: "Management company", other: "Other" };
// Staff decide these, so they're ignored when a provider sends them.
const STAFF_ONLY = ["featured", "locatorId", "source", "status", "publish"];
// How each stored column is called in the API, for showing staff what a change does.
const COLUMN_KEYS = {
  name: "name", address: "address", neighborhood: "neighborhood", city: "city", zip: "zip", description: "description",
  floor_plans: "floorPlans", amenities: "amenities", photos: "photos", parking: "parking", pets: "pets", pet_details: "petDetails",
  incentives: "incentives", lease_terms: "leaseTerms", contact_name: "contactName", contact_phone: "contactPhone",
  contact_email: "contactEmail", website_url: "websiteUrl", tour_url: "tourUrl", availability: "availability",
  availability_note: "availabilityNote",
};
// Floor plans changed only in rent, move-in date or units (same plans, same sizes): that goes live at once.
function pricesOnly(beforeJson, afterJson) {
  const a = j(beforeJson), b = j(afterJson);
  return a.length === b.length && a.every((p, i) => ["name", "beds", "baths", "sqft"].every((k) => (p[k] ?? null) === (b[i][k] ?? null)));
}
const withoutStaffFields = (body) => Object.fromEntries(Object.entries(body || {}).filter(([k]) => !STAFF_ONLY.includes(k)));

export default function providerRoutes(app, ctx) {
  const { db, needUser, needStaff, needCron, limit, audit, store, listingChanged, emailOn, origin, prod } = ctx;
  const { uniqueId, insertRow, updateRow, changedOnly, fieldNames, savePhoto, isUploaded } = store;
  const idParam = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw notFound("Not found."); return n; };

  // Email is a courtesy: the portal and the staff console always show the same information.
  const notify = async (message) => {
    if (!emailOn()) return;
    try { await sendMail(db, message); } catch (e) { console.error("[mail]", e.message); }
  };
  const membersOf = (providerId) => db.all(`select u.email, u.name, u.email_proven from provider_members m join users u on u.id = m.user_id
    where m.provider_id = ? and u.status = 'active'`, providerId);
  const notifyMembers = async (providerId, make) => { for (const u of await membersOf(providerId)) await notify({ to: u.email, ...make(u) }); };

  const providerOut = (p) => ({
    id: p.id, name: p.name, kind: p.kind, kindLabel: KINDS[p.kind], website: p.website, phone: p.phone, status: p.status,
    trusted: !!p.trusted, reviewNote: p.review_note, applicantRole: p.applicant_role, propertiesManaged: p.properties_managed,
    createdAt: p.created_at, reviewedAt: p.reviewed_at,
  });
  // The provider this account acts for: an approved one first.
  const providerFor = (userId) => db.get(`select p.* from providers p join provider_members m on m.provider_id = p.id where m.user_id = ?
    order by case p.status when 'approved' then 0 when 'pending' then 1 when 'suspended' then 2 else 3 end, p.id limit 1`, userId);
  const needProvider = async (req) => {
    const p = await providerFor(req.user.id);
    if (!p) throw new HttpError(403, "This account isn't linked to a provider. Apply for a provider account first.", "not_provider");
    if (p.status === "pending") throw new HttpError(403, "Your provider application is waiting for review. We'll let you know when it's decided.", "provider_pending");
    if (p.status === "suspended") throw new HttpError(403, "This provider account is suspended. Contact us if you think this is a mistake.", "provider_suspended");
    if (p.status !== "approved") throw new HttpError(403, "This provider application wasn't approved.", "provider_rejected");
    return p;
  };
  // Another provider's listing (or one staff look after) is simply "not found".
  const ownListing = async (provider, id) => {
    const row = await db.get("select * from properties where id = ? and provider_id = ? and status != 'removed'", id, provider.id);
    if (!row) throw notFound("That listing isn't one of yours.");
    return row;
  };
  // What a change does, field by field, from the stored row to the proposed one.
  const describeChange = (row, data) => {
    const before = propertyOut(row), after = propertyOut({ ...row, ...data });
    return Object.keys(data).filter((c) => COLUMN_KEYS[c]).map((c) => ({ field: COLUMN_KEYS[c], before: before[COLUMN_KEYS[c]], after: after[COLUMN_KEYS[c]] }));
  };
  const submissionOut = async (s) => {
    const data = j(s.data, {});
    const row = s.property_id ? await db.get("select * from properties where id = ?", s.property_id) : null;
    return {
      id: s.id, kind: s.kind, status: s.status, propertyId: s.property_id, reviewNote: s.review_note,
      createdAt: s.created_at, updatedAt: s.updated_at, reviewedAt: s.reviewed_at,
      name: data.name || row?.name || "",
      fields: Object.keys(data).filter((c) => COLUMN_KEYS[c]).map((c) => COLUMN_KEYS[c]),
      // For staff: the listing as proposed, and for an edit, what changes and whether it changed since.
      proposed: s.kind === "new" ? propertyOut({ id: "", status: "hidden", ...data }) : undefined,
      changes: s.kind === "edit" && row ? describeChange(row, data) : undefined,
      changedSince: s.kind === "edit" && row && s.base_updated_at ? row.updated_at > s.base_updated_at : false,
      current: row ? { name: row.name, status: row.status, updatedAt: row.updated_at } : null,
    };
  };

  /* ---------------------------------------------------------- Applying */
  app.post("/api/providers/apply", limit({ name: "provider-apply", windowMs: 60 * 60000, max: 10 }), needUser, async (req, res) => {
    const linked = (await db.all("select p.status from providers p join provider_members m on m.provider_id = p.id where m.user_id = ?", req.user.id)).map((r) => r.status);
    if (linked.includes("suspended")) throw new HttpError(403, "This account's provider access is suspended. Contact us if you think this is a mistake.", "provider_suspended");
    if (linked.includes("pending") || linked.includes("approved")) throw new HttpError(409, "This account already has a provider account or an application waiting for review.", "provider_exists");
    const b = req.body || {};
    const name = clean(b.name, 120), kind = clean(b.kind, 30), website = clean(b.website, 300), phone = clean(b.phone, 40);
    const role = clean(b.role, 80), managed = clean(b.propertiesManaged, 1000);
    if (name.length < 2) throw bad("Enter the company or owner name.");
    if (!KINDS[kind]) throw bad("Choose whether you're an owner or a management company.");
    if (website && !urlOk(website)) throw bad("The website must be a full https address.");
    if (!role) throw bad("Tell us your role, for example “Leasing manager”.");
    if (managed.length < 3) throw bad("List the properties you manage, so we can check them.");
    if (b.authorised !== true) throw bad("Confirm that you're authorised to list these properties.");
    const p = await db.transaction(async (tx) => {
      const row = await tx.get(`insert into providers (name, kind, website, phone, applicant_role, properties_managed)
        values (?,?,?,?,?,?) returning *`, name, kind, website, phone, role, managed);
      await tx.run("insert into provider_members (provider_id, user_id) values (?, ?)", row.id, req.user.id);
      return row;
    });
    await audit(req, "applied", "provider", p.id, name);
    const to = process.env.CONTACT_EMAIL || (!prod ? "findit-inbox@localhost" : "");
    if (to) await notify({ to, replyTo: req.user.email, ...emails.providerApplied({ providerName: name, kind: KINDS[kind], applicant: req.user.name, email: req.user.email, role, managed, siteUrl: origin(req) }) });
    res.status(201).json({ provider: providerOut(p) });
  });

  /* ------------------------------------------------------- The portal */
  // Everything the portal shows: the provider, its listings, submissions and claims.
  app.get("/api/provider", needUser, async (req, res) => {
    const p = await providerFor(req.user.id);
    if (!p) return res.json({ provider: null });
    const listings = p.status === "approved" ? await db.all("select * from properties where provider_id = ? and status != 'removed' order by name", p.id) : [];
    const pending = await db.all("select property_id, data from listing_submissions where provider_id = ? and status = 'pending' and kind = 'edit'", p.id);
    const subs = await db.all("select * from listing_submissions where provider_id = ? order by created_at desc limit 100", p.id);
    const claims = await db.all(`select c.*, pr.name as property_name from listing_claims c join properties pr on pr.id = c.property_id
      where c.provider_id = ? order by c.created_at desc limit 100`, p.id);
    res.json({
      provider: providerOut(p),
      listings: listings.map((r) => {
        const waiting = pending.find((x) => x.property_id === r.id);
        return { ...propertyOut(r), pendingFields: waiting ? Object.keys(j(waiting.data, {})).filter((c) => COLUMN_KEYS[c]).map((c) => COLUMN_KEYS[c]) : [] };
      }),
      submissions: await Promise.all(subs.map(submissionOut)),
      claims: claims.map((c) => ({ id: c.id, propertyId: c.property_id, propertyName: c.property_name, status: c.status, reviewNote: c.review_note, createdAt: c.created_at })),
      staleDays: STALE_DAYS,
    });
  });

  app.get("/api/provider/listings/:id", needUser, async (req, res) => {
    const p = await needProvider(req);
    const row = await ownListing(p, req.params.id);
    const pending = await db.get("select data, created_at from listing_submissions where property_id = ? and provider_id = ? and status = 'pending' and kind = 'edit'", row.id, p.id);
    res.json({
      property: propertyOut(row), trusted: !!p.trusted,
      pending: pending ? { fields: Object.keys(j(pending.data, {})).filter((c) => COLUMN_KEYS[c]).map((c) => COLUMN_KEYS[c]), submittedAt: pending.created_at, proposed: propertyOut({ ...row, ...j(pending.data, {}) }) } : null,
    });
  });

  // Photos must be uploaded to FindIt (or already on the listing): a link to another site could show
  // something different after staff have reviewed it.
  const needOwnPhotos = (photosJson, already = []) => {
    if (j(photosJson).some((url) => !isUploaded(url) && !already.includes(url))) throw bad("Upload photos here rather than linking to them on another site.", "photo_links");
  };
  const needPhotoRights = (data, body) => {
    if ("photos" in data && j(data.photos).length && body.photoRights !== true) throw bad("Confirm that you have the right to publish these photos.");
  };

  // A new listing: trusted providers' listings are published at once; others wait for review.
  app.post("/api/provider/listings", needUser, async (req, res) => {
    const p = await needProvider(req);
    const data = parseProperty(withoutStaffFields(req.body));
    needPhotoRights(data, req.body);
    if (data.photos) needOwnPhotos(data.photos);
    data.source = `Provider: ${p.name}`.slice(0, 120);
    if (data.availability && data.availability !== "unknown") data.availability_checked_at = NOW;
    if (p.trusted) {
      const id = await uniqueId("properties", data.name, "listing");
      await insertRow("properties", id, { ...data, provider_id: p.id }, "published", req.user.id);
      await listingChanged(null, await db.get("select * from properties where id = ?", id));
      await audit(req, "created", "property", id, `${data.name} (by provider ${p.name})`);
      return res.status(201).json({ published: true, propertyId: id });
    }
    const { availability_checked_at: _checked, ...stored } = data;
    const s = await db.get(`insert into listing_submissions (provider_id, kind, data, submitted_by) values (?, 'new', ?, ?) returning *`,
      p.id, JSON.stringify(stored), req.user.id);
    await audit(req, "submitted", "provider", p.id, `New listing: ${data.name}`);
    res.status(201).json({ published: false, submission: await submissionOut(s) });
  });

  // An edit to one of the provider's listings. Availability and prices go live now; everything else (or
  // nothing, for a trusted provider) waits for review. The request says what the provider wants each
  // field it includes to be, so afterwards the waiting change holds exactly the fields that still differ
  // from the live listing and need review:
  //   - a field sent back at its live value is taken out of the waiting change (they changed their mind);
  //   - a field that has just gone live is taken out too, so an older proposal can't overwrite it later.
  app.put("/api/provider/listings/:id", needUser, async (req, res) => {
    const p = await needProvider(req);
    const existing = await ownListing(p, req.params.id);
    const sent = parseProperty(withoutStaffFields(req.body), { partial: true });
    const changed = changedOnly(existing, sent);
    needPhotoRights(changed, req.body);
    if ("photos" in changed) needOwnPhotos(changed.photos, j(existing.photos));
    const waiting = await db.get("select * from listing_submissions where property_id = ? and provider_id = ? and status = 'pending' and kind = 'edit'", existing.id, p.id);
    const now = {}, later = {};
    for (const [c, v] of Object.entries(changed)) {
      const immediate = p.trusted || ["availability", "availability_note"].includes(c) || (c === "floor_plans" && pricesOnly(existing.floor_plans, v));
      (immediate ? now : later)[c] = v;
    }
    if ("availability" in now || "availability_note" in now || req.body.confirmAvailability) now.availability_checked_at = NOW;
    let live = existing;
    if (Object.keys(now).length) {
      const fields = Object.keys(now).filter((c) => c !== "availability_checked_at");
      if (fields.length) await updateRow("properties", existing.id, now, req.user.id);
      // Only confirming that nothing changed records the check without counting as a change to the listing.
      else await db.run("update properties set availability_checked_at = now(), updated_by = ? where id = ?", req.user.id, existing.id);
      live = await db.get("select * from properties where id = ?", existing.id);
      await listingChanged(existing, live);
      await audit(req, fields.length ? "edited" : "availability", "property", existing.id, `${fields.length ? fieldNames(fields) : "Confirmed unchanged"} (by provider ${p.name})`);
    }

    const before = waiting ? j(waiting.data, {}) : {};
    const next = { ...before };
    for (const c of Object.keys(sent)) if (!(c in later)) delete next[c];
    Object.assign(next, later);
    let submission = null;
    if (!Object.keys(next).length) {
      // Nothing is left to review: the waiting change is closed rather than left for staff to approve.
      if (waiting) await db.run("update listing_submissions set status = 'withdrawn', review_note = 'No longer needed: every field is back to the live value or already live.', updated_at = now() where id = ? and status = 'pending'", waiting.id);
    } else if (!waiting) {
      // "Changed since" is measured from the listing as it is after this request's own live changes.
      submission = await db.get(`insert into listing_submissions (provider_id, property_id, kind, data, base_updated_at, submitted_by)
        values (?, ?, 'edit', ?, ?::timestamptz, ?) returning *`, p.id, existing.id, JSON.stringify(next), live.updated_at, req.user.id);
    } else {
      // The version staff are shown only moves when what is proposed really changes. The base only moves
      // forward for the provider's own live changes, and never once someone else has changed the listing.
      const sameData = JSON.stringify(next) === JSON.stringify(before);
      const untouched = !waiting.base_updated_at || existing.updated_at <= waiting.base_updated_at;
      const base = untouched ? live.updated_at : waiting.base_updated_at;
      submission = sameData
        ? await db.get("update listing_submissions set base_updated_at = ?::timestamptz where id = ? returning *", base, waiting.id)
        : await db.get("update listing_submissions set data = ?, base_updated_at = ?::timestamptz, submitted_by = ?, updated_at = now() where id = ? and status = 'pending' returning *",
          JSON.stringify(next), base, req.user.id, waiting.id);
    }
    if (Object.keys(later).length) await audit(req, "submitted", "provider", p.id, `Changes to ${existing.name}: ${fieldNames(Object.keys(later))}`);
    res.json({
      applied: Object.keys(now).filter((c) => COLUMN_KEYS[c]).map((c) => COLUMN_KEYS[c]),
      pending: Object.keys(next).filter((c) => COLUMN_KEYS[c]).map((c) => COLUMN_KEYS[c]),
      submission: submission ? await submissionOut(submission) : null,
      property: propertyOut(live),
    });
  });

  // "Still accurate": records today as the last availability check. Nothing about the listing changes,
  // so its "last updated" time (and any waiting review) is left alone.
  app.post("/api/provider/listings/:id/confirm", needUser, async (req, res) => {
    const p = await needProvider(req);
    const row = await ownListing(p, req.params.id);
    await db.run("update properties set availability_checked_at = now(), updated_by = ? where id = ?", req.user.id, row.id);
    await audit(req, "availability", "property", row.id, `Confirmed unchanged (by provider ${p.name})`);
    res.json({ property: propertyOut(await db.get("select * from properties where id = ?", row.id)) });
  });

  // Photo uploads, with a limit per provider and address so the storage can't be used as a free host.
  app.post("/api/provider/uploads", needUser, limit({ name: "provider-upload", windowMs: 60 * 60000, max: 60 }),
    express.raw({ type: Object.values(PHOTO_TYPES), limit: MAX_UPLOAD }), async (req, res) => {
      const p = await needProvider(req);
      const { name, url } = await savePhoto(req.body);
      await audit(req, "uploaded", "photo", name, `By provider ${p.name}`);
      res.status(201).json({ url });
    });

  app.post("/api/provider/submissions/:id/withdraw", needUser, async (req, res) => {
    const p = await needProvider(req);
    const r = await db.run("update listing_submissions set status = 'withdrawn', updated_at = now() where id = ? and provider_id = ? and status = 'pending'", idParam(req.params.id), p.id);
    if (!r.changes) throw notFound("There's no waiting change with that number.");
    res.json({ ok: true });
  });

  // Listings already on FindIt that no provider manages, to ask to take over.
  app.get("/api/provider/claimable", needUser, async (req, res) => {
    await needProvider(req);
    const q = `%${clean(req.query.q, 80).toLowerCase()}%`;
    const rows = await db.all(`select id, name, neighborhood, zip, address from properties
      where provider_id is null and status = 'published' and (lower(name) like ? or lower(address) like ? or zip like ?) order by name limit 20`, q, q, q);
    res.json({ listings: rows });
  });
  app.post("/api/provider/claims", needUser, async (req, res) => {
    const p = await needProvider(req);
    const row = await db.get("select id, name, provider_id from properties where id = ? and status = 'published'", clean(req.body.propertyId, 120));
    if (!row) throw notFound("That listing isn't available.");
    if (row.provider_id) throw new HttpError(409, row.provider_id === p.id ? "You already manage this listing." : "Another provider already manages this listing. Contact us if that's wrong.", "already_managed");
    if (await db.get("select 1 as found from listing_claims where provider_id = ? and property_id = ? and status = 'pending'", p.id, row.id)) throw new HttpError(409, "You've already asked to manage this listing.", "claim_exists");
    const c = await db.get("insert into listing_claims (provider_id, property_id, message, submitted_by) values (?, ?, ?, ?) returning *", p.id, row.id, clean(req.body.message, 1000), req.user.id);
    await audit(req, "claimed", "provider", p.id, row.name);
    res.status(201).json({ claim: { id: c.id, propertyId: row.id, propertyName: row.name, status: c.status } });
  });

  /* -------------------------------------------------------- Staff side */
  app.get("/api/admin/providers", needStaff, async (req, res) => {
    const status = ["pending", "approved", "rejected", "suspended"].includes(req.query.status) ? req.query.status : null;
    const rows = await db.all(`select p.*,
        (select count(*)::int from properties pr where pr.provider_id = p.id and pr.status != 'removed') as listings,
        (select count(*)::int from listing_submissions s where s.provider_id = p.id and s.status = 'pending') as waiting
      from providers p ${status ? "where p.status = ?" : ""} order by case p.status when 'pending' then 0 else 1 end, p.created_at desc limit 300`, ...(status ? [status] : []));
    const members = await db.all("select m.provider_id, u.email, u.name, u.email_proven from provider_members m join users u on u.id = m.user_id");
    res.json({ providers: rows.map((p) => ({ ...providerOut(p), listings: p.listings, waiting: p.waiting, members: members.filter((m) => m.provider_id === p.id).map((m) => ({ email: m.email, name: m.name, emailProven: !!m.email_proven })) })) });
  });

  // Approve or reject an application, or later suspend, reinstate or (un)trust a provider.
  app.post("/api/admin/providers/:id", needStaff, async (req, res) => {
    const p = await db.get("select * from providers where id = ?", idParam(req.params.id));
    if (!p) throw notFound("Provider not found.");
    const note = req.body.note === undefined ? p.review_note : clean(req.body.note, 1000);
    const status = req.body.status === undefined ? p.status : String(req.body.status);
    if (!["pending", "approved", "rejected", "suspended"].includes(status)) throw bad("Unknown status.");
    const trusted = req.body.trusted === undefined ? !!p.trusted : !!req.body.trusted;
    await db.run("update providers set status = ?, trusted = ?, review_note = ?, reviewed_by = ?, reviewed_at = now(), updated_at = now() where id = ?",
      status, trusted, note, req.user.id, p.id);
    if (status !== p.status) {
      await audit(req, { approved: "approved", rejected: "rejected", suspended: "suspended", pending: "reopened" }[status], "provider", p.id, note || p.name);
      if (["approved", "rejected", "suspended"].includes(status)) {
        await notifyMembers(p.id, (u) => emails.providerDecision({ name: u.name, providerName: p.name, status, note, siteUrl: origin(req) }));
      }
    }
    if (trusted !== !!p.trusted) await audit(req, trusted ? "trusted" : "untrusted", "provider", p.id, p.name);
    res.json({ provider: providerOut(await db.get("select * from providers where id = ?", p.id)) });
  });

  app.get("/api/admin/submissions", needStaff, async (req, res) => {
    const status = ["pending", "approved", "rejected", "withdrawn"].includes(req.query.status) ? req.query.status : "pending";
    const rows = await db.all(`select s.*, p.name as provider_name, p.trusted from listing_submissions s join providers p on p.id = s.provider_id
      where s.status = ? order by s.created_at ${status === "pending" ? "asc" : "desc"} limit 200`, status);
    res.json({ submissions: await Promise.all(rows.map(async (s) => ({ ...(await submissionOut(s)), providerName: s.provider_name }))) });
  });

  // Approving applies the change through the same checks, history and alert events as a staff edit.
  // The reviewer sends back the version they were shown (`version`, the submission's updatedAt). The
  // decision is recorded first, and only if the submission is still waiting and still that version, so:
  //   - a change the provider saved after the reviewer opened it can't be approved unseen;
  //   - two reviewers (or a double click) can't apply the same submission twice.
  app.post("/api/admin/submissions/:id", needStaff, async (req, res) => {
    const id = idParam(req.params.id);
    const decision = req.body.decision;
    if (!["approved", "rejected"].includes(decision)) throw bad("Approve or reject the change.");
    const note = clean(req.body.note, 1000);
    if (decision === "rejected" && !note) throw bad("Add a note so the provider knows what to fix.");
    const version = clean(req.body.version, 40);
    if (!version || Number.isNaN(Date.parse(version))) throw bad("Reload the review list and try again.", "version_needed");
    const s = await db.get(`update listing_submissions set status = ?, review_note = ?, reviewed_by = ?, reviewed_at = now()
      where id = ? and status = 'pending' and date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', ?::timestamptz) returning *`,
      decision, note, req.user.id, id, version);
    if (!s) {
      const current = await db.get("select status from listing_submissions where id = ?", id);
      if (current?.status !== "pending") throw notFound("There's no waiting change with that number. Someone may have already decided it.");
      throw new HttpError(409, "The provider changed this after you opened it. The list has the new version: check it before deciding.", "submission_changed");
    }
    const provider = await db.get("select name from providers where id = ?", s.provider_id);
    // Only the columns a listing form can set are ever applied, whatever the stored row holds.
    const data = Object.fromEntries(Object.entries(j(s.data, {})).filter(([c]) => COLUMN_KEYS[c] || c === "source"));
    let propertyId = s.property_id;
    try {
      if (decision === "approved" && s.kind === "new") {
        propertyId = await uniqueId("properties", data.name || "listing", "listing");
        if (data.availability && data.availability !== "unknown") data.availability_checked_at = NOW;
        await insertRow("properties", propertyId, { ...data, provider_id: s.provider_id }, req.body.publish === false ? "hidden" : "published", req.user.id);
        await db.run("update listing_submissions set property_id = ? where id = ?", propertyId, s.id);
        await listingChanged(null, await db.get("select * from properties where id = ?", propertyId));
        await audit(req, "created", "property", propertyId, `${data.name} (from provider ${provider.name})`);
      } else if (decision === "approved") {
        const existing = await db.get("select * from properties where id = ? and status != 'removed'", s.property_id);
        if (!existing) throw notFound("That listing has been removed, so the change can't be applied. Reject it instead.");
        const changes = changedOnly(existing, data);
        if ("availability" in changes || "availability_note" in changes) changes.availability_checked_at = NOW;
        if (Object.keys(changes).length) {
          await updateRow("properties", existing.id, changes, req.user.id);
          await listingChanged(existing, await db.get("select * from properties where id = ?", existing.id));
        }
        await audit(req, "edited", "property", existing.id, `${fieldNames(Object.keys(data))} (approved from provider ${provider.name})`);
      }
    } catch (e) {
      // The change couldn't be applied, so the submission goes back to waiting.
      await db.run("update listing_submissions set status = 'pending', review_note = '', reviewed_by = null, reviewed_at = null where id = ?", s.id);
      throw e;
    }
    await audit(req, decision, "submission", s.id, `${provider.name}: ${data.name || s.property_id}${note ? ` — ${note}` : ""}`);
    await notifyMembers(s.provider_id, (u) => emails.submissionDecision({ name: u.name, listingName: data.name || s.property_id, approved: decision === "approved", note, isNew: s.kind === "new", siteUrl: origin(req) }));
    res.json({ ok: true, propertyId });
  });

  app.get("/api/admin/claims", needStaff, async (req, res) => {
    const status = ["pending", "approved", "rejected", "withdrawn"].includes(req.query.status) ? req.query.status : "pending";
    const rows = await db.all(`select c.*, p.name as provider_name, pr.name as property_name, pr.provider_id as current_provider
      from listing_claims c join providers p on p.id = c.provider_id join properties pr on pr.id = c.property_id
      where c.status = ? order by c.created_at desc limit 200`, status);
    res.json({ claims: rows.map((c) => ({ id: c.id, providerId: c.provider_id, providerName: c.provider_name, propertyId: c.property_id, propertyName: c.property_name,
      message: c.message, status: c.status, reviewNote: c.review_note, createdAt: c.created_at, alreadyManaged: !!c.current_provider })) });
  });
  // A request to manage a listing is decided once: the decision is recorded first, then the listing is handed over.
  app.post("/api/admin/claims/:id", needStaff, async (req, res) => {
    const decision = req.body.decision;
    if (!["approved", "rejected"].includes(decision)) throw bad("Approve or reject the request.");
    const note = clean(req.body.note, 1000);
    const c = await db.get("update listing_claims set status = ?, review_note = ?, reviewed_by = ?, reviewed_at = now() where id = ? and status = 'pending' returning *",
      decision, note, req.user.id, idParam(req.params.id));
    if (!c) throw notFound("There's no waiting request with that number. Someone may have already decided it.");
    const names = await db.get("select pr.name as property_name, p.name as provider_name from properties pr, providers p where pr.id = ? and p.id = ?", c.property_id, c.provider_id);
    if (decision === "approved") {
      const r = await db.run("update properties set provider_id = ?, updated_by = ? where id = ? and provider_id is null and status != 'removed'", c.provider_id, req.user.id, c.property_id);
      if (!r.changes) {
        await db.run("update listing_claims set status = 'pending', review_note = '', reviewed_by = null, reviewed_at = null where id = ?", c.id);
        throw new HttpError(409, "Another provider already manages this listing, or it has been removed.", "already_managed");
      }
      await audit(req, "edited", "property", c.property_id, `Now managed by provider ${names.provider_name}`);
    }
    await audit(req, decision, "claim", c.id, `${names.provider_name}: ${names.property_name}`);
    await notifyMembers(c.provider_id, (u) => emails.claimDecision({ name: u.name, listingName: names.property_name, approved: decision === "approved", note, siteUrl: origin(req) }));
    res.json({ ok: true });
  });

  /* ------------------------------------------- Weekly freshness reminder */
  // Mondays: each approved provider with published listings not confirmed for STALE_DAYS gets a reminder
  // with a link to the portal, where "Still accurate" takes one click.
  app.get("/api/cron/provider-nudge", needCron, async (req, res) => {
    if (!emailOn()) return res.json({ ok: true, skipped: "Email is switched off, so no reminders were sent." });
    const result = await trackJob(db, "provider-nudge", async () => {
      const rows = await db.all(`select pr.provider_id, pr.name from properties pr join providers p on p.id = pr.provider_id
        where p.status = 'approved' and pr.status = 'published'
          and (pr.availability_checked_at is null or pr.availability_checked_at < now() - make_interval(days => ?)) order by pr.name`, STALE_DAYS);
      const byProvider = new Map();
      for (const r of rows) (byProvider.get(r.provider_id) || byProvider.set(r.provider_id, []).get(r.provider_id)).push(r.name);
      let sent = 0;
      for (const [providerId, names] of byProvider) {
        const p = await db.get("select name from providers where id = ?", providerId);
        for (const u of await membersOf(providerId)) {
          try { await sendMail(db, { to: u.email, ...emails.providerNudge({ name: u.name, providerName: p.name, listings: names, days: STALE_DAYS, siteUrl: origin(req) }) }); sent++; }
          catch (e) { console.error("[mail]", e.message); }
        }
      }
      return { providers: byProvider.size, emails: sent };
    });
    res.json({ ok: true, ...result });
  });
}
