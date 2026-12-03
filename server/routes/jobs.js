// Scheduled jobs (Vercel Cron), the health check, and the development-only mail log.
import { gzipSync } from "node:zlib";
import { pruneExpired, exportTables, BACKUP_TABLES } from "../db.js";
import { trackJob } from "../alerts.js";

export default function jobRoutes(app, ctx) {
  const { db, prod, storage, needCron, stripe, billing, origin } = ctx;

  // Daily clean-up of expired sessions, email links and rate-limit records.
  // The same run re-checks with Stripe any subscription that looks out of date (a missed webhook).
  app.get("/api/cron/prune", needCron, async (req, res) => {
    const removed = await trackJob(db, "prune", () => pruneExpired(db));
    const client = await stripe();
    const subscriptions = client ? await trackJob(db, "billing-recheck", () => billing.reconcile(client, { origin: origin(req) })).catch((e) => ({ error: String(e?.message || e) })) : undefined;
    res.json({ ok: true, removed, subscriptions });
  });
  // Nightly backup: a compressed copy of the data in the private storage bucket. The file is named after
  // the day of the month, so each night replaces last month's copy and about 30 days are always kept.
  app.get("/api/cron/backup", needCron, async (_req, res) => {
    if (!storage.putBackup) return res.json({ ok: true, skipped: "Backups are kept in Supabase Storage, which isn't configured here." });
    const result = await trackJob(db, "backup", async () => {
      const data = await exportTables(db);
      const body = gzipSync(JSON.stringify(data));
      const file = `findit-day-${data.exportedAt.slice(8, 10)}.json.gz`;
      await storage.putBackup(file, body);
      return { file, bytes: body.length, rows: Object.fromEntries(BACKUP_TABLES.map((t) => [t, data.tables[t].length])) };
    });
    res.json({ ok: true, ...result });
  });

  // Dev/test only: read the mail log to find verification and reset links.
  if (!prod) app.get("/api/dev/outbox", async (_req, res) => res.json({ mail: await db.all("select * from outbox order by id desc limit 20") }));

  app.get("/api/health", async (_req, res) => { await db.get("select 1"); res.json({ ok: true, storage: storage.kind }); });
}
