// Usage: pnpm staff you@example.com 'a long password' "Full Name" [--admin]
// Adds a staff account, or resets an existing account's password and gives it staff access.
// --admin makes it an admin (use this to get back into a site whose admin login is lost). The first
// staff account on a site is always an admin, and an existing admin is never turned back into staff.
// Uses DATABASE_URL (Supabase) from the environment or .env when set, otherwise the local PGlite database.
import { migrate } from "./db.js";
import { openScriptDb } from "./cli.js";
import { hashPassword } from "./security.js";

const args = process.argv.slice(2);
const wantAdmin = args.includes("--admin");
const [email, password, name = "FindIt staff"] = args.filter((a) => a !== "--admin");
if (!email || !password || password.length < 12) {
  console.error("Usage: pnpm staff <email> <password (12+ chars)> [name] [--admin]");
  process.exit(1);
}
const db = await openScriptDb();
await migrate(db);
const e = email.toLowerCase();
const u = await db.get("select id, role from users where email = ?", e);
const hasAdmin = !!(await db.get("select 1 as found from users where role = 'admin' limit 1"));
const role = wantAdmin || !hasAdmin || u?.role === "admin" ? "admin" : "staff";
if (u) await db.run("update users set role = ?, status = 'active', email_verified = true, password_hash = ? where id = ?", role, hashPassword(password), u.id);
else await db.run("insert into users (email, name, password_hash, role, email_verified) values (?,?,?,?,true)", e, name, hashPassword(password), role);
console.log(`${role === "admin" ? "Admin" : "Staff"} account ready: ${e}`);
await db.close();
