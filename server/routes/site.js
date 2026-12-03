// Site-wide extras for launch: robots.txt and the sitemap (both follow FINDIT_ALLOW_INDEXING), and
// errors reported by people's browsers.
import { clean } from "../http.js";

const PAGES = ["/", "/apartments", "/locators", "/how-it-works", "/pricing", "/for-owners", "/for-locators", "/contact", "/privacy", "/terms"];
// The page a browser error happened on, without anything secret: no query string (reset and confirm
// tokens live there) and no share-link token (which is part of the path).
export const scrubPath = (p) => String(p || "").split("?")[0].split("#")[0].replace(/^\/s\/[^/]+/, "/s/(link)");
const xml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));

export default function siteRoutes(app, ctx) {
  const { db, origin, limit, needStaff } = ctx;
  const indexing = () => process.env.FINDIT_ALLOW_INDEXING === "true";

  // During the private beta nothing may be indexed. After launch, private areas stay out.
  app.get("/robots.txt", (req, res) => {
    res.type("text/plain").setHeader("Cache-Control", "public, max-age=3600");
    res.send(indexing()
      ? ["User-agent: *", ...["/api/", "/account", "/staff", "/provider", "/s/", "/unsubscribe", "/signin", "/signup"].map((p) => `Disallow: ${p}`), `Sitemap: ${origin(req)}/sitemap.xml`, ""].join("\n")
      : "User-agent: *\nDisallow: /\n");
  });

  app.get("/sitemap.xml", async (req, res) => {
    if (!indexing()) return res.status(404).type("text/plain").send("Not found.");
    const site = origin(req);
    const listings = await db.all("select id, updated_at from properties where status = 'published' order by id");
    const locators = await db.all("select id, updated_at from locators where status = 'published' order by id");
    const url = (path, at) => `<url><loc>${xml(site + path)}</loc>${at ? `<lastmod>${at.slice(0, 10)}</lastmod>` : ""}</url>`;
    res.type("application/xml").setHeader("Cache-Control", "public, max-age=3600");
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[
      ...PAGES.map((p) => url(p)),
      ...listings.map((l) => url(`/apartments/${encodeURIComponent(l.id)}`, l.updated_at)),
      ...locators.map((l) => url(`/locators/${encodeURIComponent(l.id)}`, l.updated_at)),
    ].join("")}</urlset>\n`);
  });

  // A browser hit an error. Kept briefly for the staff System tab and written to the server log.
  app.post("/api/client-errors", limit({ name: "client-errors", windowMs: 10 * 60000, max: 20 }), async (req, res) => {
    const message = clean(req.body.message, 500);
    if (!message) return res.json({ ok: true });
    const path = scrubPath(clean(req.body.path, 300));
    console.warn(`[browser] ${path} ${message}`);
    await db.run("insert into client_errors (message, stack, path, user_agent, user_id) values (?, ?, ?, ?, ?)",
      message, clean(req.body.stack, 4000), path, clean(req.get("user-agent"), 300), req.user?.id ?? null);
    res.json({ ok: true });
  });
  app.get("/api/admin/client-errors", needStaff, async (_req, res) => {
    const rows = await db.all("select message, path, user_agent, created_at from client_errors order by id desc limit 30");
    const day = (await db.get("select count(*)::int as n from client_errors where created_at > now() - interval '1 day'")).n;
    res.json({ lastDay: day, errors: rows.map((r) => ({ message: r.message, path: r.path, userAgent: r.user_agent, at: r.created_at })) });
  });
}
