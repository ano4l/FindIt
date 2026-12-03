// A signed-in member's own things: their account and plan, saved apartments and saved locators.
import { HttpError, notFound } from "../http.js";
import { propertyOut, locatorOut } from "../listings.js";
import { verifyPassword } from "../security.js";
import { stripeCall } from "../billing.js";
import { isStaff } from "../../shared/catalog.js";
import { userOut } from "./auth.js";

export default function memberRoutes(app, ctx) {
  const { db, needUser, entitlements, publishedLocatorIds, publicProperty, limit, stripe, billing, setCookie } = ctx;

  // The account page: who you are, your plan, what it includes, how much of it you're using, and receipts.
  app.get("/api/account", needUser, async (req, res) => {
    const invoices = await db.all(`select id, amount_paid, amount_due, currency, status, paid_at, created_at, hosted_invoice_url from invoices
      where user_id = ? and status in ('paid', 'open') order by created_at desc limit 12`, req.user.id);
    res.json({
      user: userOut(req.user), membership: await entitlements.summary(req.user),
      alerts: { paused: !!req.user.alerts_paused, emailOn: ctx.emailOn() },
      invoices: invoices.map((i) => ({ id: i.id, amount: i.status === "paid" ? i.amount_paid : i.amount_due, currency: i.currency, status: i.status, paidAt: i.paid_at, createdAt: i.created_at, url: i.hosted_invoice_url })),
    });
  });

  // Deletes the member's account and everything saved in it. A paid membership is cancelled in Stripe
  // first (so nobody is charged for an account that no longer exists); if Stripe can't be reached,
  // nothing is deleted. Payment records stay, without the account, for the business's accounts.
  app.post("/api/account/delete", limit({ name: "account-delete", windowMs: 15 * 60000, max: 10 }), needUser, async (req, res) => {
    if (!verifyPassword(String(req.body.password ?? ""), req.user.password_hash)) throw new HttpError(401, "That password isn't right.", "bad_credentials");
    if (isStaff(req.user.role)) throw new HttpError(403, "Staff and admin accounts can't be deleted from here. Ask another admin to remove the account.", "staff_account");
    // Every subscription that hasn't ended for good, including ones that are paused or waiting on a payment.
    const paid = await db.all("select id from subscriptions where user_id = ? and status not in ('canceled', 'incomplete_expired')", req.user.id);
    if (paid.length) {
      const client = await stripe();
      if (!client) throw new HttpError(503, "We can't cancel your membership right now. Please contact us and we'll delete your account.", "billing_off");
      // One that Stripe says has already ended (or doesn't have) counts as cancelled.
      for (const s of paid) await stripeCall(() => billing.cancelSubscription(client, s.id));
    }
    await db.run("delete from users where id = ?", req.user.id);
    await db.run("insert into audit_log (user_id, action, target_type, target_id, detail) values (null, 'deleted account', 'account', ?, ?)",
      `user ${req.user.id}`, paid.length ? "Deleted by the member; paid membership cancelled" : "Deleted by the member");
    setCookie(res, "", 0);
    res.json({ ok: true });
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
        await entitlements.withRoom(req.user, "favourites", (tx) => tx.run(`insert into ${favTable} (user_id, ${col}) values (?,?) on conflict do nothing`, req.user.id, r.id));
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
