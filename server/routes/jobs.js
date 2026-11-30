// Scheduled jobs (Vercel Cron), the health check, and the development-only mail log.
import { gzipSync } from "node:zlib";
import { notFound } from "../http.js";
import { pruneExpired, exportTables, BACKUP_TABLES } from "../db.js";

export default function jobRoutes(app, ctx) {
  const { db, prod, storage } = ctx;

  // Vercel Cron sends "Authorization: Bearer $CRON_SECRET"; anything else gets a 404.
  const needCron = (req, _res, next) => {
    const secret = process.env.CRON_SECRET;
    next(!secret || req.get("authorization") !== `Bearer ${secret}` ? notFound("Not found.") : undefined);
  };
  // Daily clean-up of expired sessions, email links and rate-limit records.
  app.get("/api/cron/prune", needCron, async (_req, res) => res.json({ ok: true, removed: await pruneExpired(db) }));
  // Nightly backup: a compressed copy of the data in the private storage bucket. The file is named after
  // the day of the month, so each night replaces last month's copy and about 30 days are always kept.
  app.get("/api/cron/backup", needCron, async (_req, res) => {
    if (!storage.putBackup) return res.json({ ok: true, skipped: "Backups are kept in Supabase Storage, which isn't configured here." });
    const data = await exportTables(db);
    const body = gzipSync(JSON.stringify(data));
    const file = `findit-day-${data.exportedAt.slice(8, 10)}.json.gz`;
    await storage.putBackup(file, body);
    res.json({ ok: true, file, bytes: body.length, rows: Object.fromEntries(BACKUP_TABLES.map((t) => [t, data.tables[t].length])) });
  });

  // Dev/test only: read the mail log to find verification and reset links.
  if (!prod) app.get("/api/dev/outbox", async (_req, res) => res.json({ mail: await db.all("select * from outbox order by id desc limit 20") }));

  app.get("/api/health", async (_req, res) => { await db.get("select 1"); res.json({ ok: true, storage: storage.kind }); });
}
