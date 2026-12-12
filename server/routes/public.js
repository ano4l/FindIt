// What anyone can see or send without an account: the apartment catalogue, the locator directory,
// "report a problem" and the contact form.
import { sendMail } from "../mailer.js";
import { HttpError, bad, notFound, clean, emailOk } from "../http.js";
import { emails } from "../emails.js";
import { propertyOut, locatorOut, locatorBrief, propertyFilters, searchLocators, locatorChoices } from "../listings.js";
import { searchListings, mapListings } from "../search.js";
import {
  AMENITIES, AVAILABILITY, PETS, PAGE_SIZE, CONTACT_TOPICS, PROPERTY_REPORT_REASONS, LOCATOR_REPORT_REASONS,
} from "../../shared/catalog.js";

const MAP_LIMIT = 500; // pins on the map at once

export default function publicRoutes(app, ctx) {
  const { db, prod, emailOn, limit, publishedLocatorIds, publicProperty, recordView, entitlements, limitsOn } = ctx;

  app.post("/api/contact", limit({ name: "contact", windowMs: 60 * 60000, max: 5 }), async (req, res) => {
    const name = clean(req.body.name, 80), email = clean(req.body.email, 320).toLowerCase(), message = clean(req.body.message, 2000);
    const topic = CONTACT_TOPICS.includes(req.body.topic) ? req.body.topic : CONTACT_TOPICS[0];
    if (name.length < 2) throw bad("Please enter your name.");
    if (!emailOk(email)) throw bad("Please enter a valid email address.");
    if (message.length < 10) throw bad("Please enter a message of at least 10 characters.");
    // Every message is kept for staff to read in the console. Email, when it is on, is only a heads-up,
    // so a mail problem never loses a message or shows the visitor an error.
    await db.run("insert into contact_messages (name, email, topic, message) values (?,?,?,?)", name, email, topic, message);
    const to = process.env.CONTACT_EMAIL || (!prod ? "findit-inbox@localhost" : "");
    if (to && emailOn()) {
      try { await sendMail(db, { to, replyTo: email, ...emails.contact({ name, email, topic, message }) }); }
      catch (e) { console.error(e); }
    }
    res.status(201).json({ ok: true, message: "Thanks. Your message has been sent to the FindIt team. We usually reply within two working days." });
  });

  // ---------- Apartment catalogue ----------

  app.get("/api/properties", async (req, res) => {
    const filters = propertyFilters(req.query);
    // The map: every match with a position (up to 500), with just what a pin and its card need. It's a
    // paid feature once payments are on.
    if (req.query.view === "map") {
      if (limitsOn()) {
        if (!req.user) throw new HttpError(401, "Sign in to use the map.", "auth_required");
        await entitlements.checkFeature(req.user, "map");
      }
      const found = await mapListings(db, filters, { limit: MAP_LIMIT });
      return res.json({
        points: found.properties.map((p) => ({
          id: p.id, name: p.name, lat: p.location.lat, lng: p.location.lng, neighborhood: p.neighborhood,
          rentFrom: p.match?.rentFrom ?? p.summary.rent?.[0] ?? null, beds: p.summary.beds, availability: p.availability,
          checkedAt: p.availabilityCheckedAt, stale: p.availabilityStale, photo: p.photos[0] || "",
        })),
        total: found.total, missing: found.total - found.placed, capped: found.placed > MAP_LIMIT,
      });
    }
    const pageSize = Math.min(Math.max(Number.parseInt(req.query.pageSize, 10) || PAGE_SIZE, 1), 48);
    const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
    const [found, locators] = await Promise.all([searchListings(db, filters, { limit: pageSize, offset: (page - 1) * pageSize }), publishedLocatorIds()]);
    res.json({ properties: found.properties.map((p) => publicProperty(p, locators)), total: found.total, page, pageSize });
  });
  app.get("/api/properties/:id", async (req, res) => {
    const r = await db.get("select * from properties where id = ? and status = 'published'", req.params.id);
    if (!r) throw notFound("That listing isn't available.");
    const loc = r.locator_id ? await db.get("select * from locators where id = ? and status = 'published'", r.locator_id) : null;
    if (req.user) await recordView(req.user.id, r.id);
    res.json({ property: publicProperty(propertyOut(r), new Set(loc ? [loc.id] : [])), locator: loc ? locatorBrief(loc) : null });
  });
  app.get("/api/catalog", (_req, res) => res.json({
    amenities: AMENITIES, availability: AVAILABILITY, pets: PETS,
    reportReasons: { property: PROPERTY_REPORT_REASONS, locator: LOCATOR_REPORT_REASONS }, contactTopics: CONTACT_TOPICS,
  }));

  // ---------- Locator directory ----------
  app.get("/api/locators", async (req, res) => {
    const rows = (await db.all("select * from locators where status = 'published' order by featured desc, name")).map(locatorOut);
    res.json({ locators: searchLocators(rows, req.query), choices: locatorChoices(rows) });
  });
  app.get("/api/locators/:id", async (req, res) => {
    const r = await db.get("select * from locators where id = ? and status = 'published'", req.params.id);
    if (!r) throw notFound("That locator profile isn't available.");
    const properties = (await db.all("select * from properties where locator_id = ? and status = 'published' order by name", r.id)).map((p) => publicProperty(propertyOut(p), new Set([r.id])));
    res.json({ locator: locatorOut(r), properties });
  });

  // ---------- Report a problem ----------
  const reportLimit = limit({ name: "report", windowMs: 60 * 60000, max: 10 });
  const fileReport = (kind, table, reasons) => async (req, res) => {
    const r = await db.get(`select id from ${table} where id = ? and status = 'published'`, req.params.id);
    if (!r) throw notFound(kind === "property" ? "That listing isn't available." : "That locator profile isn't available.");
    const reason = clean(req.body.reason, 80);
    if (!reasons.includes(reason)) throw bad("Please choose a reason.");
    await db.run(`insert into reports (${kind === "property" ? "property_id" : "locator_id"}, user_id, reason, details) values (?,?,?,?)`,
      r.id, req.user?.id ?? null, reason, clean(req.body.details, 1000));
    res.status(201).json({ ok: true, message: "Thanks. Our team will review this and correct it if needed." });
  };
  app.post("/api/properties/:id/report", reportLimit, fileReport("property", "properties", PROPERTY_REPORT_REASONS));
  app.post("/api/locators/:id/report", reportLimit, fileReport("locator", "locators", LOCATOR_REPORT_REASONS));
  app.get("/api/report-reasons", (_req, res) => res.json({ reasons: LOCATOR_REPORT_REASONS, property: PROPERTY_REPORT_REASONS }));
}
