// A signed-in member's own things: their account and plan, saved apartments and saved locators.
import { notFound } from "../http.js";
import { propertyOut, locatorOut } from "../listings.js";
import { userOut } from "./auth.js";

export default function memberRoutes(app, ctx) {
  const { db, needUser, entitlements, publishedLocatorIds, publicProperty } = ctx;

  // The account page: who you are, your plan, what it includes, how much of it you're using, and receipts.
  app.get("/api/account", needUser, async (req, res) => {
    const invoices = await db.all(`select id, amount_paid, amount_due, currency, status, paid_at, created_at, hosted_invoice_url from invoices
      where user_id = ? and status in ('paid', 'open') order by created_at desc limit 12`, req.user.id);
    res.json({
      user: userOut(req.user), membership: await entitlements.summary(req.user),
      invoices: invoices.map((i) => ({ id: i.id, amount: i.status === "paid" ? i.amount_paid : i.amount_due, currency: i.currency, status: i.status, paidAt: i.paid_at, createdAt: i.created_at, url: i.hosted_invoice_url })),
    });
  });

  app.get("/api/favourites", needUser, async (req, res) => {
    const locators = (await db.all(`select l.* from favourites f join locators l on l.id = f.locator_id
      where f.user_id = ? and l.status = 'published' order by f.created_at desc`, req.user.id)).map(locatorOut);
    const publicLocators = await publishedLocatorIds();
    const properties = (await db.all(`select p.* from property_favourites f join properties p on p.id = f.property_id
      where f.user_id = ? and p.status = 'published' order by f.created_at desc`, req.user.id)).map((p) => publicProperty(propertyOut(p), publicLocators));
    res.json({ locators, properties });
  });
  const favouriteRoutes = (kind, table, favTable, col, missing) => {
    app.put(`/api/favourites/${kind}/:id`, needUser, async (req, res) => {
      const r = await db.get(`select id from ${table} where id = ? and status = 'published'`, req.params.id);
      if (!r) throw notFound(missing);
      // Saving something already saved is harmless and never counts against the plan.
      if (!(await db.get(`select 1 as found from ${favTable} where user_id = ? and ${col} = ?`, req.user.id, r.id))) {
        await entitlements.checkRoom(req.user, "favourites");
        await db.run(`insert into ${favTable} (user_id, ${col}) values (?,?) on conflict do nothing`, req.user.id, r.id);
      }
      res.json({ ok: true });
    });
    app.delete(`/api/favourites/${kind}/:id`, needUser, async (req, res) => {
      await db.run(`delete from ${favTable} where user_id = ? and ${col} = ?`, req.user.id, req.params.id);
      res.json({ ok: true });
    });
  };
  favouriteRoutes("locators", "locators", "favourites", "locator_id", "That locator profile isn't available.");
  favouriteRoutes("properties", "properties", "property_favourites", "property_id", "That listing isn't available.");
}
