// Email alerts: the scheduled job, the unsubscribe links in every alert email, and "pause all alerts".
import express from "express";
import { bad } from "../http.js";
import { runAlerts, trackJob, readUnsubscribeToken } from "../alerts.js";

// What an unsubscribe link turns off: one saved search, or every alert for the member.
async function applyUnsubscribe(db, token, scope) {
  const t = readUnsubscribeToken(token);
  if (!t) throw bad("This unsubscribe link isn't valid. You can turn alerts off from your account instead.", "bad_token");
  const user = await db.get("select id from users where id = ?", t.userId);
  if (!user) return { done: "gone" };
  if (t.searchId && scope !== "all") {
    await db.run("update saved_searches set alerts_on = false, updated_at = now() where id = ? and user_id = ?", t.searchId, t.userId);
    return { done: "search" };
  }
  await db.run("update users set alerts_paused = true where id = ?", t.userId);
  return { done: "all" };
}

// Registered before the same-origin header check: mail apps send one-click unsubscribes (RFC 8058) as a
// plain form POST without our header. The signed token is the check instead.
export function unsubscribeEarly(app, ctx) {
  app.post("/api/email/unsubscribe", express.urlencoded({ extended: false, limit: "10kb" }), express.json({ limit: "10kb" }), async (req, res) => {
    const token = req.query.token || req.body?.token;
    res.json({ ok: true, ...(await applyUnsubscribe(ctx.db, token, req.query.scope || req.body?.scope)) });
  });
}

export default function alertRoutes(app, ctx) {
  const { db, needUser, entitlements, emailOn, origin, needCron } = ctx;

  // What an unsubscribe link would turn off, for the page that asks to confirm. Opening a link never
  // changes anything by itself, because mail scanners open links too.
  app.get("/api/email/unsubscribe", async (req, res) => {
    const t = readUnsubscribeToken(req.query.token);
    if (!t) throw bad("This unsubscribe link isn't valid. You can turn alerts off from your account instead.", "bad_token");
    const search = t.searchId ? await db.get("select name, alerts_on from saved_searches where id = ? and user_id = ?", t.searchId, t.userId) : null;
    const user = await db.get("select alerts_paused from users where id = ?", t.userId);
    res.json({ search: search ? { name: search.name, alertsOn: !!search.alerts_on } : null, paused: !!user?.alerts_paused, exists: !!user });
  });

  // Pause or resume every alert for the signed-in member. Resuming starts from now: what changed while
  // alerts were paused isn't sent as one big catch-up email.
  app.patch("/api/account/alerts", needUser, async (req, res) => {
    const paused = !!req.body.paused;
    const was = await db.get("select alerts_paused from users where id = ?", req.user.id);
    await db.run("update users set alerts_paused = ? where id = ?", paused, req.user.id);
    if (was?.alerts_paused && !paused) await db.run("update saved_searches set last_alert_check_at = now() where user_id = ? and alerts_on", req.user.id);
    res.json({ paused });
  });

  // Daily (and, on Vercel Pro, hourly with ?frequency=instant). Skipped while email is off, without
  // marking anything as checked, so members get their alerts once email is switched on.
  app.get("/api/cron/alerts", needCron, async (req, res) => {
    const frequency = req.query.frequency === "instant" ? "instant" : "daily";
    if (!emailOn()) return res.json({ ok: true, skipped: "Email is switched off, so no alerts were sent." });
    // One alerts run at a time: a second one started while the first is still going is skipped.
    const result = await trackJob(db, `alerts-${frequency}`, () => runAlerts(db, { entitlements, siteUrl: origin(req), frequency }), { alone: "alerts-" });
    res.json({ ok: true, ...result });
  });
}
