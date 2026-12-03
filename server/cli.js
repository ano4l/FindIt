// Shared by the command-line scripts (db:setup, db:seed, staff, backup), which read a local .env file.
// Says which database a script is about to change, and stops instead of quietly using the local
// database when Supabase is only half configured.
import { openDb, migrate, pendingMigrations } from "./db.js";

export async function openScriptDb() {
  const url = process.env.DATABASE_URL;
  if (!url && process.env.SUPABASE_URL) {
    console.error("SUPABASE_URL is set but DATABASE_URL isn't. Add the Supabase Transaction pooler connection string to .env (see .env.example).");
    process.exit(1);
  }
  const db = await openDb(url);
  console.log(url ? `Database: Postgres at ${url.split("@").pop().split(/[/?]/)[0]}` : "Database: local PGlite (DATABASE_URL isn't set)");
  return db;
}

// Makes sure the database's tables match this copy of the code before a script changes any data.
// The local database is simply brought up to date. A hosted one is never changed from here: a script run
// from a newer copy of the code would otherwise alter the live site's tables ahead of the site itself.
// Updating it is `pnpm db:setup`, on purpose.
export async function needCurrentSchema(db) {
  if (db.kind === "pglite") { await migrate(db); return; }
  const pending = await pendingMigrations(db);
  if (!pending.length) return;
  console.error(`This database is ${pending.length} update${pending.length === 1 ? "" : "s"} behind this copy of the code (${pending.join(", ")}).`);
  console.error('Nothing was changed. Run "pnpm db:setup" when you are ready to update it, then run this again.');
  await db.close();
  process.exit(1);
}
