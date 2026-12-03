import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}
export function verifyPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}
// Random tokens go to the user; only the SHA-256 hash is stored.
export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (t) => createHash("sha256").update(String(t)).digest("hex");

// Counts one more use of `key` in its time window (stored in the database, so it holds across serverless
// instances) and returns how many there have been so far.
export async function countHit(db, key, secs) {
  const row = await db.get(`insert into rate_limits (key, window_start, hits) values (?, now(), 1)
    on conflict (key) do update set
      hits = case when rate_limits.window_start < now() - make_interval(secs => ?) then 1 else rate_limits.hits + 1 end,
      window_start = case when rate_limits.window_start < now() - make_interval(secs => ?) then now() else rate_limits.window_start end
    returning hits`, String(key).slice(0, 400), secs, secs);
  return row.hits;
}

// Fixed-window rate limit per visitor address.
// `name` groups routes into one bucket (e.g. every report endpoint shares "report"). Without it the bucket
// is the route itself (its pattern), not the address as typed: "/api/auth/LOGIN" and "/api/auth/login/"
// reach the same route, so they share one allowance.
export function rateLimit(db, { name, windowMs, max }) {
  const secs = windowMs / 1000;
  return async (req, res, next) => {
    const bucket = name || (req.route?.path ? String(req.route.path) : req.path.toLowerCase().replace(/\/+$/, ""));
    const hits = await countHit(db, `${req.ip}:${bucket}`, secs);
    const row = { hits };
    if (row.hits > max) {
      res.setHeader("Retry-After", Math.ceil(secs));
      return res.status(429).json({ error: "Too many attempts. Please wait a few minutes and try again." });
    }
    next();
  };
}
