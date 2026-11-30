// Gives an account a plan without an online payment: Team and Enterprise customers, complimentary
// accounts, demos and testing. The account must already exist.
//
//   pnpm grant-plan someone@example.com professional                  (no end date)
//   pnpm grant-plan someone@example.com team 365 "Acme Realty, invoice 1042"
//   pnpm grant-plan someone@example.com none                          (ends their current grants)
//
// Uses DATABASE_URL (Supabase) from the environment or .env when set, otherwise the local PGlite database.
import { migrate } from "./db.js";
import { openScriptDb } from "./cli.js";
import { PLANS, PLAN_CODES, planName } from "../shared/plans.js";

const [email, code, daysArg, reason = ""] = process.argv.slice(2);
const usage = () => {
  console.error(`Usage: pnpm grant-plan <email> <${PLAN_CODES.filter((c) => c !== "free").join("|")}|none> [days] ["reason"]`);
  process.exit(1);
};
if (!email || !code || (code !== "none" && (!PLANS[code] || code === "free"))) usage();
const days = daysArg ? Number(daysArg) : null;
if (days !== null && !(Number.isInteger(days) && days > 0 && days <= 3660)) usage();

const db = await openScriptDb();
await migrate(db);
const u = await db.get("select id, email from users where email = ?", email.toLowerCase());
if (!u) {
  console.error(`No account uses ${email}. They need to sign up first.`);
  await db.close();
  process.exit(1);
}
const log = (action, detail) => db.run("insert into audit_log (user_id, action, target_type, target_id, detail) values (null, ?, 'account', ?, ?)",
  action, u.email, detail.slice(0, 300));

if (code === "none") {
  const r = await db.run("update plan_grants set revoked_at = now() where user_id = ? and revoked_at is null and (expires_at is null or expires_at > now())", u.id);
  await log("ended plan", `${r.changes} granted plan(s) ended from the command line`);
  console.log(r.changes ? `Ended ${r.changes} granted plan(s) for ${u.email}.` : `${u.email} had no granted plan.`);
} else {
  const expires = days ? new Date(Date.now() + days * 86400000).toISOString() : null;
  await db.run("insert into plan_grants (user_id, plan, reason, expires_at) values (?, ?, ?, ?::timestamptz)", u.id, code, reason.slice(0, 200), expires);
  const detail = `${planName(code)}${days ? ` for ${days} days` : ""}${reason ? `: ${reason}` : ""}`;
  await log("granted plan", detail);
  console.log(`${u.email} now has ${planName(code)}${expires ? ` until ${expires.slice(0, 10)}` : " with no end date"}.`);
}
await db.close();
