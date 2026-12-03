// A member's working tools: saved searches, recently viewed listings, shortlists with notes, and links
// that share a shortlist with someone who doesn't have an account (the public /s/<link> page).
import { HttpError, bad, clean, notFound, j } from "../http.js";
import { newToken, hashToken } from "../security.js";
import { propertyOut, filtersFromQuery, searchQuery, searchName } from "../listings.js";
import { countListings } from "../search.js";

const RECENT_KEPT = 50;
const MAX_SEARCHES = 200, MAX_SHORTLISTS = 500, MAX_ITEMS = 200, MAX_LINKS = 20;
const LINK_DAYS = [7, 30, 90];

export default function toolRoutes(app, ctx) {
  const { db, needUser, entitlements, limit, origin, publishedLocatorIds, publicProperty } = ctx;
  const idParam = (v) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw notFound("Not found."); return n; };
  const locked = (allowed, id) => !!allowed && !allowed.has(id);
  const readOnly = (what) => new HttpError(402, `This ${what} is over your plan's limit, so it's read-only. Upgrade, or delete some to make room.`, "upgrade_required", { feature: what === "shortlist" ? "shortlists" : "savedSearches" });

  /* ---------------------------------------------------- Saved searches */
  const searchOut = (r, counts, allowed) => ({
    id: r.id, name: r.name, query: r.query, alertsOn: !!r.alerts_on, frequency: r.frequency,
    lastOpenedAt: r.last_opened_at, createdAt: r.created_at, locked: locked(allowed, r.id),
    ...(counts ? { matches: counts.total, updatedSince: counts.changed } : {}),
  });
  const ownSearch = async (req) => {
    const r = await db.get("select * from saved_searches where id = ? and user_id = ?", idParam(req.params.id), req.user.id);
    if (!r) throw notFound("That saved search doesn't exist.");
    return r;
  };

  // Each search with how many listings match now and how many changed since the member last opened it.
  app.get("/api/saved-searches", needUser, async (req, res) => {
    const rows = await db.all("select * from saved_searches where user_id = ? order by created_at desc", req.user.id);
    const allowed = await entitlements.allowedIds(req.user, "savedSearches");
    // Three at a time: the database pool is small, and a member can have many searches.
    const counts = [];
    for (let i = 0; i < rows.length; i += 3) {
      counts.push(...await Promise.all(rows.slice(i, i + 3).map((r) => countListings(db, filtersFromQuery(r.query), { since: r.last_opened_at }))));
    }
    res.json({
      searches: rows.map((r, i) => searchOut(r, counts[i], allowed)),
      // For the alert controls: whether alerts are paused, whether email is on, and what the plan allows.
      // Alerts are only sent to an address the member has proved is theirs (by opening a link we emailed).
      alerts: { paused: !!req.user.alerts_paused, emailOn: ctx.emailOn(), emailProven: !!req.user.email_proven, frequencies: await entitlements.benefit(req.user, "alerts") },
    });
  });

  app.post("/api/saved-searches", needUser, async (req, res) => {
    const f = filtersFromQuery(req.body.query);
    const query = searchQuery(f);
    const existing = await db.get("select * from saved_searches where user_id = ? and query = ?", req.user.id, query);
    if (existing) return res.json({ search: searchOut(existing), existing: true });
    const name = clean(req.body.name, 80) || searchName(f);
    const r = await entitlements.withRoom(req.user, "savedSearches",
      (tx) => tx.get("insert into saved_searches (user_id, name, query) values (?,?,?) on conflict (user_id, query) do update set updated_at = now() returning *", req.user.id, name, query),
      { max: MAX_SEARCHES, full: bad(`You can keep up to ${MAX_SEARCHES} saved searches.`) });
    res.status(201).json({ search: searchOut(r) });
  });

  app.patch("/api/saved-searches/:id", needUser, async (req, res) => {
    const r = await ownSearch(req);
    const name = req.body.name === undefined ? r.name : clean(req.body.name, 80);
    if (!name) throw bad("Give the search a name.");
    const alertsOn = req.body.alertsOn === undefined ? !!r.alerts_on : !!req.body.alertsOn;
    const frequency = req.body.frequency === undefined ? r.frequency : String(req.body.frequency);
    if (!["daily", "instant"].includes(frequency)) throw bad("Choose daily or instant alerts.");
    if (alertsOn && (req.body.alertsOn !== undefined || req.body.frequency !== undefined)) {
      // Turning alerts on, or changing how often, needs a plan with that kind of alert.
      if (locked(await entitlements.allowedIds(req.user, "savedSearches"), r.id)) throw readOnly("saved search");
      await entitlements.checkAlerts(req.user, frequency);
    }
    // Alerts that are switched on start from now, not from whatever changed in the days before.
    const row = await db.get(`update saved_searches set name = ?, alerts_on = ?, frequency = ?, updated_at = now()
      ${alertsOn && !r.alerts_on ? ", last_alert_check_at = now()" : ""} where id = ? returning *`, name, alertsOn, frequency, r.id);
    res.json({ search: searchOut(row) });
  });

  // Opening a search resets its "changed since you last looked" count.
  app.post("/api/saved-searches/:id/opened", needUser, async (req, res) => {
    const r = await ownSearch(req);
    await db.run("update saved_searches set last_opened_at = now() where id = ?", r.id);
    res.json({ ok: true, query: r.query });
  });

  app.delete("/api/saved-searches/:id", needUser, async (req, res) => {
    const r = await ownSearch(req);
    await db.run("delete from saved_searches where id = ?", r.id);
    res.json({ ok: true });
  });

  /* --------------------------------------------------- Recently viewed */
  // Views are recorded by the listing page (GET /api/properties/:id) through ctx.recordView in app.js.
  app.get("/api/recent", needUser, async (req, res) => {
    const rows = await db.all(`select p.*, r.viewed_at as viewed_at_ from recent_views r join properties p on p.id = r.property_id
      where r.user_id = ? and p.status = 'published' order by r.viewed_at desc limit ${RECENT_KEPT}`, req.user.id);
    const locators = await publishedLocatorIds();
    res.json({ properties: rows.map((r) => ({ ...publicProperty(propertyOut(r), locators), viewedAt: r.viewed_at_ })) });
  });
  app.delete("/api/recent", needUser, async (req, res) => {
    await db.run("delete from recent_views where user_id = ?", req.user.id);
    res.json({ ok: true });
  });

  /* -------------------------------------------------------- Shortlists */
  const linkOut = (l) => ({
    id: l.id, includeNotes: !!l.include_notes, expiresAt: l.expires_at, revokedAt: l.revoked_at, views: l.views,
    lastViewedAt: l.last_viewed_at, createdAt: l.created_at, active: !l.revoked_at && l.expires_at > new Date().toISOString(),
  });
  const ownShortlist = async (req) => {
    const s = await db.get("select * from shortlists where id = ? and user_id = ?", idParam(req.params.id), req.user.id);
    if (!s) throw notFound("That shortlist doesn't exist.");
    return s;
  };
  const writable = async (req, s) => {
    if (locked(await entitlements.allowedIds(req.user, "shortlists"), s.id)) throw readOnly("shortlist");
  };
  const touch = (id) => db.run("update shortlists set updated_at = now() where id = ?", id);

  // Every shortlist with its size, the listings in it (so "Add to shortlist" can show ticks) and its links.
  app.get("/api/shortlists", needUser, async (req, res) => {
    const lists = await db.all("select * from shortlists where user_id = ? order by updated_at desc", req.user.id);
    const items = await db.all(`select i.shortlist_id, i.property_id, p.photos, p.status from shortlist_items i join shortlists s on s.id = i.shortlist_id
      join properties p on p.id = i.property_id where s.user_id = ? order by i.position, i.added_at`, req.user.id);
    const links = await db.all("select l.* from share_links l join shortlists s on s.id = l.shortlist_id where s.user_id = ? order by l.created_at desc", req.user.id);
    const allowed = await entitlements.allowedIds(req.user, "shortlists");
    res.json({
      shortlists: lists.map((s) => {
        const mine = items.filter((i) => i.shortlist_id === s.id);
        return {
          id: s.id, name: s.name, createdAt: s.created_at, updatedAt: s.updated_at, locked: locked(allowed, s.id),
          propertyIds: mine.map((i) => i.property_id), count: mine.length,
          cover: mine.filter((i) => i.status === "published").map((i) => j(i.photos)[0]).filter(Boolean).slice(0, 3),
          activeLinks: links.filter((l) => l.shortlist_id === s.id).map(linkOut).filter((l) => l.active).length,
        };
      }),
    });
  });

  app.post("/api/shortlists", needUser, async (req, res) => {
    const name = clean(req.body.name, 80);
    if (!name) throw bad("Give the shortlist a name.");
    const s = await entitlements.withRoom(req.user, "shortlists",
      (tx) => tx.get("insert into shortlists (user_id, name) values (?, ?) returning *", req.user.id, name),
      { max: MAX_SHORTLISTS, full: bad(`You can keep up to ${MAX_SHORTLISTS} shortlists.`) });
    res.status(201).json({ shortlist: { id: s.id, name: s.name, createdAt: s.created_at, updatedAt: s.updated_at, propertyIds: [], count: 0, cover: [], activeLinks: 0, locked: false } });
  });

  // One shortlist with its listings, notes and share links. Listings staff have since hidden show as
  // "no longer listed" so the member knows what happened to them.
  app.get("/api/shortlists/:id", needUser, async (req, res) => {
    const s = await ownShortlist(req);
    const rows = await db.all(`select i.private_note, i.shared_note, i.position, i.added_at, p.* from shortlist_items i
      join properties p on p.id = i.property_id where i.shortlist_id = ? order by i.position, i.added_at`, s.id);
    const links = await db.all("select * from share_links where shortlist_id = ? order by created_at desc", s.id);
    const locators = await publishedLocatorIds();
    const allowed = await entitlements.allowedIds(req.user, "shortlists");
    res.json({
      shortlist: { id: s.id, name: s.name, createdAt: s.created_at, updatedAt: s.updated_at, locked: locked(allowed, s.id) },
      items: rows.map((r) => ({
        propertyId: r.id, privateNote: r.private_note, sharedNote: r.shared_note, addedAt: r.added_at,
        property: r.status === "published" ? publicProperty(propertyOut(r), locators) : null,
        name: r.name,
      })),
      links: links.map(linkOut),
    });
  });

  app.patch("/api/shortlists/:id", needUser, async (req, res) => {
    const s = await ownShortlist(req);
    const name = clean(req.body.name, 80);
    if (!name) throw bad("Give the shortlist a name.");
    await db.run("update shortlists set name = ?, updated_at = now() where id = ?", name, s.id);
    res.json({ ok: true });
  });

  app.delete("/api/shortlists/:id", needUser, async (req, res) => {
    const s = await ownShortlist(req);
    await db.run("delete from shortlists where id = ?", s.id);
    res.json({ ok: true });
  });

  // Adds a listing (or updates its notes). Only published listings can be added.
  app.put("/api/shortlists/:id/items/:propertyId", needUser, async (req, res) => {
    const s = await ownShortlist(req);
    await writable(req, s);
    const item = await db.get("select * from shortlist_items where shortlist_id = ? and property_id = ?", s.id, req.params.propertyId);
    const privateNote = req.body.privateNote === undefined ? item?.private_note ?? "" : clean(req.body.privateNote, 1000);
    const sharedNote = req.body.sharedNote === undefined ? item?.shared_note ?? "" : clean(req.body.sharedNote, 1000);
    if (item) {
      await db.run("update shortlist_items set private_note = ?, shared_note = ? where shortlist_id = ? and property_id = ?", privateNote, sharedNote, s.id, item.property_id);
    } else {
      if (!(await db.get("select 1 as found from properties where id = ? and status = 'published'", req.params.propertyId))) throw notFound("That listing isn't available.");
      const { n, top } = await db.get("select count(*)::int as n, coalesce(max(position), -1)::int as top from shortlist_items where shortlist_id = ?", s.id);
      if (n >= MAX_ITEMS) throw bad(`A shortlist can hold up to ${MAX_ITEMS} listings.`);
      await db.run("insert into shortlist_items (shortlist_id, property_id, private_note, shared_note, position) values (?,?,?,?,?) on conflict do nothing",
        s.id, req.params.propertyId, privateNote, sharedNote, top + 1);
    }
    await touch(s.id);
    res.json({ ok: true });
  });

  // Removing always works, even on a read-only shortlist, so members can tidy up after a downgrade.
  app.delete("/api/shortlists/:id/items/:propertyId", needUser, async (req, res) => {
    const s = await ownShortlist(req);
    await db.run("delete from shortlist_items where shortlist_id = ? and property_id = ?", s.id, req.params.propertyId);
    await touch(s.id);
    res.json({ ok: true });
  });

  app.post("/api/shortlists/:id/order", needUser, async (req, res) => {
    const s = await ownShortlist(req);
    await writable(req, s);
    const ids = Array.isArray(req.body.propertyIds) ? req.body.propertyIds.map(String).slice(0, MAX_ITEMS) : [];
    await db.transaction(async (tx) => {
      for (const [i, pid] of ids.entries()) await tx.run("update shortlist_items set position = ? where shortlist_id = ? and property_id = ?", i, s.id, pid);
    });
    await touch(s.id);
    res.json({ ok: true });
  });

  // A new share link. The link is only shown now: FindIt keeps just a hash of it.
  app.post("/api/shortlists/:id/links", needUser, async (req, res) => {
    const s = await ownShortlist(req);
    await entitlements.checkFeature(req.user, "shareLinks");
    await writable(req, s);
    const days = Number(req.body.days || 30);
    if (!LINK_DAYS.includes(days)) throw bad("Choose how long the link works: 7, 30 or 90 days.");
    const active = (await db.get("select count(*)::int as n from share_links where shortlist_id = ? and revoked_at is null and expires_at > now()", s.id)).n;
    if (active >= MAX_LINKS) throw bad(`A shortlist can have up to ${MAX_LINKS} working links. Turn some off first.`);
    const token = newToken();
    const l = await db.get(`insert into share_links (shortlist_id, token_hash, include_notes, expires_at)
      values (?, ?, ?, now() + make_interval(days => ?)) returning *`, s.id, hashToken(token), !!req.body.includeNotes, days);
    res.status(201).json({ link: linkOut(l), url: `${origin(req)}/s/${token}` });
  });

  app.delete("/api/shortlists/:id/links/:linkId", needUser, async (req, res) => {
    const s = await ownShortlist(req);
    const r = await db.run("update share_links set revoked_at = coalesce(revoked_at, now()) where id = ? and shortlist_id = ?", idParam(req.params.linkId), s.id);
    if (!r.changes) throw notFound("That link doesn't exist.");
    res.json({ ok: true });
  });

  /* ------------------------------------------- A shared shortlist (public) */
  // What someone with a share link sees: the shortlist's name, the sharer's first name, the listings that
  // are still published (with freshness), placeholders for the rest, and shared notes only if the member
  // chose to include them. Private notes are never shown.
  const gone = () => notFound("This shared shortlist has expired or been turned off. Ask the person who sent it for a new link.");
  app.get("/api/shared/:token", limit({ name: "shared", windowMs: 60000, max: 60 }), async (req, res) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    const l = await db.get(`select l.*, s.name as list_name, s.user_id, u.name as owner_name, u.role as owner_role, u.status as owner_status
      from share_links l join shortlists s on s.id = l.shortlist_id join users u on u.id = s.user_id
      where l.token_hash = ?`, hashToken(String(req.params.token).slice(0, 200)));
    if (!l || l.revoked_at || l.expires_at <= new Date().toISOString() || l.owner_status !== "active") throw gone();
    // A member who has moved to a plan without sharing has their links paused, not deleted.
    try { await entitlements.checkFeature({ id: l.user_id, role: l.owner_role }, "shareLinks"); } catch { throw gone(); }
    await db.run("update share_links set views = views + 1, last_viewed_at = now() where id = ?", l.id);
    const rows = await db.all(`select i.shared_note, p.* from shortlist_items i join properties p on p.id = i.property_id
      where i.shortlist_id = ? order by i.position, i.added_at`, l.shortlist_id);
    const locators = await publishedLocatorIds();
    res.json({
      shortlist: { name: l.list_name, sharedBy: l.owner_name.split(/\s+/)[0], expiresAt: l.expires_at, includeNotes: !!l.include_notes },
      items: rows.map((r) => (r.status === "published"
        ? { property: publicProperty(propertyOut(r), locators), note: l.include_notes ? r.shared_note : "" }
        : { property: null, note: "" })),
    });
  });
}
