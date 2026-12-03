// The staff console's API: listings, locator profiles, photo uploads, reports, contact messages,
// the summary numbers and the activity log. Every route needs a staff account.
import express from "express";
import { newToken } from "../security.js";
import { HttpError, bad, notFound, clean, NOW } from "../http.js";
import { PHOTO_TYPES } from "../storage.js";
import { parseLocator, parseProperty, propertyOut, locatorOut, imageType } from "../listings.js";
import { AVAILABILITY, STALE_DAYS } from "../../shared/catalog.js";

// Vercel functions accept request bodies up to 4.5 MB; the staff console shrinks photos before upload.
const MAX_UPLOAD = 4 * 1024 * 1024;

export default function adminRoutes(app, ctx) {
  const { db, storage, emailOn, needStaff, audit, listingChanged } = ctx;

  const slug = (s, fallback) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || fallback;
  const uniqueId = async (table, name, fallback) => {
    let id = slug(name, fallback);
    while (await db.get(`select 1 from ${table} where id = ?`, id)) id = `${slug(name, fallback)}-${newToken().slice(0, 4).toLowerCase()}`;
    return id;
  };
  // Column names come from the parse* functions, never from the request.
  const insertRow = (table, id, data, status, userId) => {
    const cols = Object.keys(data);
    const values = cols.map((c) => (data[c] === NOW ? "now()" : "?"));
    return db.run(`insert into ${table} (id, ${cols.join(",")}, status, updated_by) values (?, ${values.join(",")}, ?, ?)`,
      id, ...cols.filter((c) => data[c] !== NOW).map((c) => data[c]), status, userId);
  };
  const updateRow = (table, id, data, userId) => {
    const cols = Object.keys(data);
    if (!cols.length) return null;
    return db.run(`update ${table} set ${cols.map((c) => `${c} = ${data[c] === NOW ? "now()" : "?"}`).join(",")}, updated_at = now(), updated_by = ? where id = ?`,
      ...cols.filter((c) => data[c] !== NOW).map((c) => data[c]), userId, id);
  };
  // Keeps only the columns whose value actually differs from the stored row.
  const changedOnly = (existing, data) => Object.fromEntries(Object.entries(data).filter(([c, v]) => (existing[c] ?? null) !== (v ?? null)));
  const fieldNames = (cols) => cols.map((c) => c.replace(/_/g, " ")).join(", ");
  const staffRows = (table, out) => async (where, ...params) =>
    (await db.all(`select t.*, u.name as updated_by_name from ${table} t left join users u on u.id = t.updated_by where ${where} order by t.updated_at desc`, ...params))
      .map((r) => ({ ...out(r), updatedBy: r.updated_by_name || "" }));
  const staffLocators = staffRows("locators", locatorOut);
  const staffProperties = staffRows("properties", propertyOut);
  const staffLocator = async (id) => (await staffLocators("t.id = ?", id))[0];
  const staffProperty = async (id) => (await staffProperties("t.id = ?", id))[0];
  const statusRoute = (path, table, targetType) => app.post(path, needStaff, async (req, res) => {
    const status = req.body.status;
    if (!["published", "hidden", "removed"].includes(status)) throw bad("Unknown status.");
    const before = table === "properties" ? await db.get("select * from properties where id = ?", req.params.id) : null;
    const r = await db.run(`update ${table} set status = ?, updated_at = now(), updated_by = ? where id = ? and status != 'removed'`, status, req.user.id, req.params.id);
    if (!r.changes) throw notFound("Record not found.");
    if (table === "properties") await listingChanged(before, await db.get("select * from properties where id = ?", req.params.id));
    // A removed locator can't be chosen again, so listings that pointed at it go back to "no locator".
    if (table === "locators" && status === "removed") await db.run("update properties set locator_id = null where locator_id = ?", req.params.id);
    await audit(req, status === "published" ? "published" : status === "hidden" ? "hid" : "removed", targetType, req.params.id);
    res.json({ ok: true });
  });

  // ---------- Locator profiles ----------
  app.get("/api/admin/locators", needStaff, async (_req, res) => res.json({ locators: await staffLocators("t.status != 'removed'") }));
  app.post("/api/admin/locators", needStaff, async (req, res) => {
    const data = parseLocator(req.body);
    const id = await uniqueId("locators", data.name, "locator");
    await insertRow("locators", id, data, req.body.publish ? "published" : "hidden", req.user.id);
    await audit(req, "created", "locator", id, data.name);
    res.status(201).json({ locator: await staffLocator(id) });
  });
  app.put("/api/admin/locators/:id", needStaff, async (req, res) => {
    const existing = await db.get("select * from locators where id = ? and status != 'removed'", req.params.id);
    if (!existing) throw notFound("Profile not found.");
    const data = changedOnly(existing, parseLocator(req.body, { partial: true }));
    if (Object.keys(data).length) {
      await updateRow("locators", req.params.id, data, req.user.id);
      await audit(req, "edited", "locator", req.params.id, fieldNames(Object.keys(data)));
    }
    res.json({ locator: await staffLocator(req.params.id) });
  });
  statusRoute("/api/admin/locators/:id/status", "locators", "locator");

  // ---------- Property listings ----------
  const locatorExists = async (id) => !!(await db.get("select 1 from locators where id = ? and status != 'removed'", id));
  // `current` is the locator already saved on the listing: leaving it as it is never blocks a save.
  const checkLocator = async (data, current = null) => {
    if (data.locator_id && data.locator_id !== current && !(await locatorExists(data.locator_id))) throw bad("The linked locator doesn't exist.");
    return data;
  };
  app.get("/api/admin/properties", needStaff, async (_req, res) => res.json({ properties: await staffProperties("t.status != 'removed'") }));
  app.get("/api/admin/properties/:id", needStaff, async (req, res) => {
    const p = await staffProperty(req.params.id);
    if (!p || p.status === "removed") throw notFound("Listing not found.");
    const history = (await db.all(`select a.action, a.detail, a.created_at, u.name from audit_log a left join users u on u.id = a.user_id
      where a.target_type = 'property' and a.target_id = ? order by a.id desc limit 20`, req.params.id))
      .map((h) => ({ action: h.action, detail: h.detail, at: h.created_at, by: h.name || "" }));
    res.json({ property: p, history });
  });
  app.post("/api/admin/properties", needStaff, async (req, res) => {
    const data = await checkLocator(parseProperty(req.body));
    // "Not confirmed" means nobody has checked yet, so only a real status counts as a check.
    if (data.availability && data.availability !== "unknown") data.availability_checked_at = NOW;
    const id = await uniqueId("properties", data.name, "listing");
    await insertRow("properties", id, data, req.body.publish ? "published" : "hidden", req.user.id);
    await listingChanged(null, await db.get("select * from properties where id = ?", id));
    await audit(req, "created", "property", id, data.name);
    res.status(201).json({ property: await staffProperty(id) });
  });
  app.put("/api/admin/properties/:id", needStaff, async (req, res) => {
    const existing = await db.get("select * from properties where id = ? and status != 'removed'", req.params.id);
    if (!existing) throw notFound("Listing not found.");
    const data = changedOnly(existing, await checkLocator(parseProperty(req.body, { partial: true }), existing.locator_id));
    const fields = Object.keys(data);
    // A new availability status or note, or an explicit "I checked today", counts as a fresh check.
    if ("availability" in data || "availability_note" in data || req.body.confirmAvailability) data.availability_checked_at = NOW;
    if (Object.keys(data).length) {
      await updateRow("properties", req.params.id, data, req.user.id);
      await listingChanged(existing, await db.get("select * from properties where id = ?", req.params.id));
      await audit(req, fields.length ? "edited" : "availability", "property", req.params.id, fields.length ? fieldNames(fields) : "Confirmed unchanged");
    }
    res.json({ property: await staffProperty(req.params.id) });
  });
  // Quick availability update; also used to confirm that unchanged availability is still correct.
  app.post("/api/admin/properties/:id/availability", needStaff, async (req, res) => {
    const availability = clean(req.body.availability, 20);
    if (!(availability in AVAILABILITY)) throw bad("Choose an availability status.");
    const existing = await db.get("select * from properties where id = ? and status != 'removed'", req.params.id);
    if (!existing) throw notFound("Listing not found.");
    // Without a new note: keep the note when only confirming the same status, clear it when the status
    // changes (a note such as "Seven homes available now" would contradict "No current availability").
    const note = req.body.note !== undefined ? clean(req.body.note, 300) : availability === existing.availability ? existing.availability_note : "";
    await db.run(`update properties set availability = ?, availability_note = ?,
      availability_checked_at = now(), updated_at = now(), updated_by = ? where id = ? and status != 'removed'`,
      availability, note, req.user.id, req.params.id);
    await listingChanged(existing, await db.get("select * from properties where id = ?", req.params.id));
    await audit(req, "availability", "property", req.params.id, AVAILABILITY[availability]);
    res.json({ property: await staffProperty(req.params.id) });
  });
  statusRoute("/api/admin/properties/:id/status", "properties", "property");

  // Photo uploads (JPEG, PNG or WebP, sent as the raw request body). The content is checked, not just the header.
  app.post("/api/admin/uploads", needStaff, express.raw({ type: Object.values(PHOTO_TYPES), limit: MAX_UPLOAD }), async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const ext = imageType(body);
    if (!ext) throw bad("Upload a JPEG, PNG or WebP image under 4 MB.");
    const name = `${newToken().slice(0, 24)}.${ext}`;
    let url;
    try { url = await storage.put(name, body, PHOTO_TYPES[ext]); }
    catch (e) { console.error(e); throw new HttpError(e.status || 502, e.status ? e.message : "The photo couldn't be stored. Please try again."); }
    await audit(req, "uploaded", "photo", name);
    res.status(201).json({ url });
  });

  // ---------- Reports ----------
  app.get("/api/admin/reports", needStaff, async (req, res) => {
    const status = ["open", "resolved", "dismissed"].includes(req.query.status) ? req.query.status : null;
    const rows = await db.all(`select r.*, l.name as locator_name, l.status as locator_status, p.name as property_name, p.status as property_status, u.email as reporter_email
      from reports r left join locators l on l.id = r.locator_id left join properties p on p.id = r.property_id left join users u on u.id = r.user_id
      ${status ? "where r.status = ?" : ""} order by r.created_at desc limit 200`, ...(status ? [status] : []));
    res.json({
      reports: rows.map((r) => {
        const property = !!r.property_id;
        return {
          id: r.id, targetType: property ? "property" : "locator", targetId: property ? r.property_id : r.locator_id,
          targetName: property ? r.property_name : r.locator_name, targetStatus: property ? r.property_status : r.locator_status,
          // Kept for older clients.
          locatorId: r.locator_id, locatorName: r.locator_name, locatorStatus: r.locator_status,
          reason: r.reason, details: r.details, status: r.status, reporter: r.reporter_email, createdAt: r.created_at, resolvedAt: r.resolved_at,
        };
      }),
    });
  });
  app.post("/api/admin/reports/:id", needStaff, async (req, res) => {
    if (!["resolved", "dismissed", "open"].includes(req.body.status)) throw bad("Unknown status.");
    const reportId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(reportId)) throw notFound("Report not found.");
    const r = await db.run(`update reports set status = ?, resolved_by = ?, resolved_at = ${req.body.status === "open" ? "null" : "now()"} where id = ?`,
      req.body.status, req.user.id, reportId);
    if (!r.changes) throw notFound("Report not found.");
    await audit(req, req.body.status === "open" ? "reopened" : req.body.status, "report", reportId);
    res.json({ ok: true });
  });

  app.get("/api/admin/summary", needStaff, async (_req, res) => {
    const c = async (sql, ...args) => (await db.get(sql, ...args)).n;
    res.json({
      listingsPublished: await c("select count(*)::int as n from properties where status='published'"),
      listingsHidden: await c("select count(*)::int as n from properties where status='hidden'"),
      staleListings: await c("select count(*)::int as n from properties where status='published' and (availability_checked_at is null or availability_checked_at < now() - make_interval(days => ?))", STALE_DAYS),
      published: await c("select count(*)::int as n from locators where status='published'"),
      hidden: await c("select count(*)::int as n from locators where status='hidden'"),
      openReports: await c("select count(*)::int as n from reports where status='open'"),
      openMessages: await c("select count(*)::int as n from contact_messages where not handled"),
      members: await c("select count(*)::int as n from users where role='member'"),
      emailOn: emailOn(),
    });
  });

  // ---------- Contact-form messages ----------
  app.get("/api/admin/messages", needStaff, async (req, res) => {
    const rows = await db.all(`select m.*, u.name as handled_by_name from contact_messages m left join users u on u.id = m.handled_by
      where m.handled = ? order by m.id desc limit 200`, req.query.status === "done");
    res.json({ messages: rows.map((m) => ({ id: m.id, name: m.name, email: m.email, topic: m.topic, message: m.message, handled: !!m.handled,
      handledBy: m.handled_by_name || "", handledAt: m.handled_at, createdAt: m.created_at })) });
  });
  app.post("/api/admin/messages/:id", needStaff, async (req, res) => {
    const id = Number.parseInt(req.params.id, 10), handled = !!req.body.handled;
    if (!Number.isInteger(id)) throw notFound("Message not found.");
    const r = handled
      ? await db.run("update contact_messages set handled = true, handled_by = ?, handled_at = now() where id = ?", req.user.id, id)
      : await db.run("update contact_messages set handled = false, handled_by = null, handled_at = null where id = ?", id);
    if (!r.changes) throw notFound("Message not found.");
    await audit(req, handled ? "resolved" : "reopened", "message", id);
    res.json({ ok: true });
  });
  app.get("/api/admin/activity", needStaff, async (_req, res) => {
    const rows = await db.all(`select a.*, u.name as user_name, p.name as property_name, l.name as locator_name
      from audit_log a left join users u on u.id = a.user_id
      left join properties p on a.target_type = 'property' and p.id = a.target_id
      left join locators l on a.target_type = 'locator' and l.id = a.target_id
      order by a.id desc limit 100`);
    res.json({ activity: rows.map((a) => ({ id: a.id, action: a.action, targetType: a.target_type, targetId: a.target_id, targetName: a.property_name || a.locator_name || a.target_id, detail: a.detail, by: a.user_name || "", at: a.created_at })) });
  });
}
