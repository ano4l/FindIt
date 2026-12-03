// Sign-up, confirmation, sign-in/out, password reset and change, and "who am I".
import { hashPassword, verifyPassword, newToken, hashToken, countHit } from "../security.js";
import { HttpError, bad, clean, emailOk, passwordProblem, safePath, DAY, iso } from "../http.js";
import { emails } from "../emails.js";

export const userOut = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, emailProven: !!u.email_proven });

export default function authRoutes(app, ctx) {
  const { db, emailOn, mail, origin, cookies, setCookie, COOKIE, needUser, limit, entitlements, billingOn, anthropic } = ctx;

  const ADMIN_LOCK = "select pg_advisory_xact_lock(724002)";
  // Any staff account (for example one made with `pnpm staff`) means the site already has an owner.
  const noAdminYet = async (tx) => !(await tx.get("select 1 as found from users where role in ('staff', 'admin') limit 1"));
  const recordFirstAdmin = (tx, userId, email, detail) => tx.run(
    "insert into audit_log (user_id, action, target_type, target_id, detail) values (?,?,?,?,?)", userId, "admin", "account", email, detail);

  const startSession = async (res, userId) => {
    const t = newToken();
    await db.run("insert into sessions (token_hash, user_id, expires_at) values (?, ?, ?::timestamptz)", hashToken(t), userId, iso(14 * DAY));
    await db.run("update users set last_login_at = now() where id = ?", userId);
    setCookie(res, t, 14 * DAY);
  };
  const issueToken = async (userId, kind, ttl) => {
    await db.run("delete from tokens where user_id = ? and kind = ?", userId, kind);
    const t = newToken();
    await db.run("insert into tokens (token_hash, user_id, kind, expires_at) values (?, ?, ?, ?::timestamptz)", hashToken(t), userId, kind, iso(ttl));
    return t;
  };
  // `next` is where to go after confirming and signing in, e.g. on to paying for the plan they picked.
  const sendVerify = async (req, user, next = "") => mail({
    to: user.email,
    ...emails.verify({ name: user.name, link: `${origin(req)}/verify-email?token=${await issueToken(user.id, "verify", 2 * DAY)}${next ? `&next=${encodeURIComponent(next)}` : ""}` }),
  });
  // Marks an account's email as confirmed. While the site has no admin, the account being confirmed
  // becomes the admin; everyone after that stays a member. The lock makes confirmations that arrive
  // together take turns, so only one can be first. Returns true when this account became admin.
  // `proven` is true when the person got here through a link sent to the address (confirm or reset),
  // which is the only thing that proves they own it.
  const confirmEmail = (userId, proven = false) => db.transaction(async (tx) => {
    await tx.get(ADMIN_LOCK);
    if (proven) await tx.run("update users set email_proven = true where id = ?", userId);
    const u = await tx.get("select email, email_verified from users where id = ?", userId);
    if (!u || u.email_verified) return false;
    const first = await noAdminYet(tx);
    await tx.run(first ? "update users set email_verified = true, role = 'admin' where id = ?" : "update users set email_verified = true where id = ?", userId);
    if (first) await recordFirstAdmin(tx, userId, u.email, "First confirmed account on the site");
    return first;
  });

  const authLimit = limit({ windowMs: 15 * 60000, max: 20 });

  app.post("/api/auth/signup", authLimit, async (req, res) => {
    const name = clean(req.body.name, 80), email = clean(req.body.email, 320).toLowerCase(), password = req.body.password;
    if (name.split(/\s+/).filter(Boolean).length < 2) throw bad("Enter your full name, including at least a first and last name.");
    if (!emailOk(email)) throw bad("Please enter a valid email address.");
    const pw = passwordProblem(password); if (pw) throw bad(pw);
    const existing = await db.get("select * from users where email = ?", email);
    const next = safePath(req.body.next);
    if (!emailOn()) {
      // No email provider yet, so nobody can be sent a confirmation link: the account works straight
      // away and the person is signed in. The first account on the site becomes the admin.
      const taken = new HttpError(409, "An account with this email already exists. Sign in instead.", "account_exists");
      if (existing) throw taken;
      let made;
      try {
        made = await db.transaction(async (tx) => {
          await tx.get(ADMIN_LOCK);
          const first = await noAdminYet(tx);
          const row = await tx.get("insert into users (email, name, password_hash, role, email_verified) values (?,?,?,?,true) returning id",
            email, name, hashPassword(password), first ? "admin" : "member");
          if (first) await recordFirstAdmin(tx, row.id, email, "First account on the site");
          return { id: row.id, role: first ? "admin" : "member" };
        });
      } catch (e) { if (e.code === "23505") throw taken; throw e; } // two sign-ups with the same address at once
      await startSession(res, made.id);
      return res.status(201).json({ ok: true, firstAdmin: made.role === "admin", user: userOut({ id: made.id, email, name, role: made.role }) });
    }
    if (!existing) {
      const created = await db.get("insert into users (email, name, password_hash) values (?,?,?) returning id", email, name, hashPassword(password));
      await sendVerify(req, { id: created.id, email, name }, next);
    } else if (!existing.email_verified) {
      // Not confirmed yet, so nobody has proved they own this address: the newest sign-up replaces the
      // earlier name and password. Otherwise someone could register another person's email with a
      // password of their own and wait for the real owner to confirm it.
      await db.run("update users set name = ?, password_hash = ? where id = ?", name, hashPassword(password), existing.id);
      await sendVerify(req, { id: existing.id, email, name }, next);
    }
    else await mail({ to: email, ...emails.alreadyRegistered({ siteUrl: origin(req) }) });
    // Same answer either way so the form can't be used to discover who has an account.
    res.status(201).json({ ok: true, message: "Check your email for a link to confirm your address." });
  });

  app.post("/api/auth/verify", authLimit, async (req, res) => {
    const row = await db.get("select * from tokens where token_hash = ? and kind = 'verify' and expires_at > now()", hashToken(req.body.token));
    if (!row) throw bad("This confirmation link is invalid or has expired. Enter your email to get a new one.", "bad_token");
    const firstAdmin = await confirmEmail(row.user_id, true);
    await db.run("delete from tokens where user_id = ? and kind = 'verify'", row.user_id);
    res.json({ ok: true, firstAdmin });
  });

  app.post("/api/auth/resend", authLimit, async (req, res) => {
    if (!emailOn()) return res.json({ ok: true, message: "Email confirmation is switched off at the moment, so you can sign in straight away." });
    const u = await db.get("select * from users where email = ?", clean(req.body.email, 320).toLowerCase());
    // The page to continue to afterwards (for example, paying for the plan they picked) is kept.
    if (u && !u.email_verified) await sendVerify(req, u, safePath(req.body.next));
    res.json({ ok: true, message: "If that account needs confirming, a new link is on its way." });
  });

  app.post("/api/auth/login", authLimit, async (req, res) => {
    const email = clean(req.body.email, 320).toLowerCase();
    if ((await countHit(db, `login:${email}`, 15 * 60)) > 30) {
      throw new HttpError(429, "Too many attempts for this account. Please wait a few minutes and try again.", "too_many_attempts");
    }
    const u = await db.get("select * from users where email = ?", email);
    const ok = u ? verifyPassword(String(req.body.password ?? ""), u.password_hash) : (verifyPassword("x", hashPassword("y")), false);
    if (!ok) throw new HttpError(401, "Email or password is incorrect.", "bad_credentials");
    // Only said once the password is right, so it can't be used to find out which addresses have accounts.
    if (u.status === "suspended") throw new HttpError(403, "This account has been suspended. Contact us if you think this is a mistake.", "account_suspended");
    if (!u.email_verified) {
      if (emailOn()) throw new HttpError(403, "Please confirm your email address first. Check your inbox for the link.", "email_not_verified");
      await confirmEmail(u.id); // no email provider: there is no link to wait for
    }
    await startSession(res, u.id);
    res.json({ user: userOut(await db.get("select * from users where id = ?", u.id)) });
  });

  app.post("/api/auth/logout", async (req, res) => {
    const t = cookies(req)[COOKIE];
    if (t) await db.run("delete from sessions where token_hash = ?", hashToken(t));
    setCookie(res, "", 0);
    res.json({ ok: true });
  });

  // Who is signed in, plus their plan (for upgrade prompts and the payment-failed banner) and whether
  // online payment is switched on.
  app.get("/api/auth/me", async (req, res) => {
    // Every page load asks this, so the lookups run side by side instead of one after another.
    const [membership, provider, claude] = await Promise.all([
      req.user ? entitlements.summary(req.user) : null,
      // The provider this account acts for, if any, so the site can link to the provider portal.
      req.user ? db.get(`select p.id, p.name, p.status from providers p join provider_members m on m.provider_id = p.id
      where m.user_id = ? order by case p.status when 'approved' then 0 when 'pending' then 1 else 2 end limit 1`, req.user.id) : null,
      anthropic(),
    ]);
    res.json({
      user: req.user ? userOut(req.user) : null, membership, provider: provider || null,
      emailOn: emailOn(), billingOn: billingOn(), assistantOn: !!claude,
    });
  });

  app.post("/api/auth/forgot", authLimit, async (req, res) => {
    if (!emailOn()) throw new HttpError(503, "Password reset by email isn't switched on yet. Send us a message through the contact page and we'll help you get back in.", "email_off");
    const email = clean(req.body.email, 320).toLowerCase();
    const u = await db.get("select * from users where email = ?", email);
    // At most five reset emails an hour to one address; past that the answer is the same but nothing is sent.
    if (u && (await countHit(db, `forgot:${email}`, 60 * 60)) <= 5) await mail({
      to: u.email,
      ...emails.reset({ name: u.name, link: `${origin(req)}/reset-password?token=${await issueToken(u.id, "reset", 60 * 60000)}` }),
    });
    res.json({ ok: true, message: "If an account exists for that email, a reset link is on its way." });
  });

  app.post("/api/auth/reset", authLimit, async (req, res) => {
    const pw = passwordProblem(req.body.password); if (pw) throw bad(pw);
    const row = await db.get("select * from tokens where token_hash = ? and kind = 'reset' and expires_at > now()", hashToken(req.body.token));
    if (!row) throw bad("This reset link is invalid or has expired. Request a new one.", "bad_token");
    await db.run("update users set password_hash = ? where id = ?", hashPassword(req.body.password), row.user_id);
    await confirmEmail(row.user_id, true); // a reset link proves the address too
    await db.run("delete from tokens where user_id = ?", row.user_id);
    await db.run("delete from sessions where user_id = ?", row.user_id); // sign out everywhere
    res.json({ ok: true });
  });

  app.post("/api/account/confirm-email", limit({ name: "confirm-email", windowMs: 60 * 60000, max: 5 }), needUser, async (req, res) => {
    if (!emailOn()) throw new HttpError(503, "Email isn't switched on yet, so there's no link to send.", "email_off");
    if (req.user.email_proven) return res.json({ ok: true, message: "Your email address is already confirmed." });
    await sendVerify(req, req.user);
    res.json({ ok: true, message: `We've sent a confirmation link to ${req.user.email}.` });
  });

  app.post("/api/auth/password", authLimit, needUser, async (req, res) => {
    const current = String(req.body.currentPassword ?? "");
    if (!verifyPassword(current, req.user.password_hash)) throw new HttpError(401, "Current password is incorrect.", "bad_credentials");
    const pw = passwordProblem(req.body.password); if (pw) throw bad(pw);
    await db.run("update users set password_hash = ? where id = ?", hashPassword(req.body.password), req.user.id);
    await db.run("delete from sessions where user_id = ?", req.user.id);
    await startSession(res, req.user.id);
    res.json({ ok: true, message: "Password changed." });
  });
}
