// The FindIt API: shared middleware and the context every route module receives. The routes themselves
// live in server/routes/ (auth, public catalogue, member tools, staff tools, scheduled jobs).
import express from "express";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashToken, rateLimit } from "./security.js";
import { sendMail, mailProviderConfigured } from "./mailer.js";
import { createStorage } from "./storage.js";
import { createEntitlements } from "./entitlements.js";
import { createBilling } from "./billing.js";
import { createStore } from "./store.js";
import { HttpError, clean, notFound } from "./http.js";
import { isStaff } from "../shared/catalog.js";
import authRoutes from "./routes/auth.js";
import publicRoutes from "./routes/public.js";
import memberRoutes from "./routes/member.js";
import adminRoutes from "./routes/admin.js";
import jobRoutes from "./routes/jobs.js";
import billingRoutes, { billingWebhook } from "./routes/billing.js";
import toolRoutes from "./routes/tools.js";
import alertRoutes, { unsubscribeEarly } from "./routes/alerts.js";
import providerRoutes from "./routes/providers.js";
import staffToolRoutes from "./routes/staff-tools.js";
import assistantRoutes from "./routes/assistant.js";
import siteRoutes from "./routes/site.js";
import { recordListingEvents } from "./alerts.js";
import { censusGeocode, locateListing } from "./geocode.js";

// Kept here as well so older imports keep working.
export { propertyFilters, searchProperties } from "./listings.js";

const here = dirname(fileURLToPath(import.meta.url));
const COOKIE = "findit_session";
const CSP = "default-src 'self'; img-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://tiles.openfreemap.org https://api.maptiler.com; worker-src 'self' blob:; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

export function createApp(db, {
  distDir = resolve(here, "../dist"),
  uploadsDir = process.env.FINDIT_UPLOADS || resolve(here, "data/uploads"),
  storage = createStorage({ uploadsDir }),
  emailEnabled, // tests can force email on or off; normally it follows the configuration (see emailOn)
  planLimits, // tests can force plan limits on or off; normally they follow the configuration (see limitsOn)
  stripe: stripeClient, // tests pass a stand-in Stripe client; normally it is made from STRIPE_SECRET_KEY
  stripeWebhookSecret, // tests pass their own; normally STRIPE_WEBHOOK_SECRET
  // Finds map positions from addresses. Tests never call the real geocoder unless they pass one.
  geocoder = process.env.NODE_ENV === "test" ? async () => null : censusGeocode,
  anthropic: anthropicClient, // tests pass a stand-in; normally made from ANTHROPIC_API_KEY
} = {}) {
  const app = express();
  // Vercel always counts as production, so the development-only helpers can never be exposed there.
  const prod = process.env.NODE_ENV === "production" || !!process.env.VERCEL;
  app.set("trust proxy", 1);
  app.disable("x-powered-by");

  const cookies = (req) => {
    const out = {};
    for (const part of (req.headers.cookie || "").split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (!k) continue;
      try { out[k] = decodeURIComponent(v.join("=")); } catch { /* ignore malformed cookie */ }
    }
    return out;
  };
  const setCookie = (res, value, maxAgeMs) =>
    res.setHeader("Set-Cookie", `${COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}${prod ? "; Secure" : ""}`);

  const signInError = () => new HttpError(401, "Please sign in to continue.", "auth_required");
  // Plan limits switch on together with payments (STRIPE_SECRET_KEY): nobody is held back by a limit
  // before they're able to upgrade.
  const billingOn = () => !!(stripeClient || process.env.STRIPE_SECRET_KEY);
  const limitsOn = () => (planLimits !== undefined ? planLimits : billingOn());
  // The Stripe client, made on first use so the site starts quickly and works without payments.
  let stripeMade;
  const stripe = async () => {
    if (stripeClient) return stripeClient;
    if (!process.env.STRIPE_SECRET_KEY) return null;
    if (!stripeMade) {
      const { default: Stripe } = await import("stripe");
      stripeMade = new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, timeout: 20000, appInfo: { name: "FindIt HTX" } });
    }
    return stripeMade;
  };
  // The Claude API client for the assistant, made on first use. Without ANTHROPIC_API_KEY the assistant is off.
  let anthropicMade;
  const anthropic = async () => {
    if (anthropicClient) return anthropicClient;
    if (!process.env.ANTHROPIC_API_KEY) return null;
    if (!anthropicMade) {
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      anthropicMade = new Anthropic({ maxRetries: 2, timeout: 55000 });
    }
    return anthropicMade;
  };
  const ctx = {
    anthropic,
    entitlements: createEntitlements(db, { limitsOn }),
    billing: createBilling(db), billingOn, stripe,
    store: createStore(db, storage),
    webhookSecret: () => stripeWebhookSecret || process.env.STRIPE_WEBHOOK_SECRET || "",
    db, prod, storage, COOKIE, cookies, setCookie,
    needUser: (req, _res, next) => next(req.user ? undefined : signInError()),
    needStaff: (req, _res, next) => next(!req.user ? signInError() : !isStaff(req.user.role) ? new HttpError(403, "Staff access only.") : undefined),
    limit: (opts) => rateLimit(db, opts),
    // Vercel Cron sends "Authorization: Bearer $CRON_SECRET"; anything else gets a 404.
    needCron: (req, _res, next) => {
      const secret = process.env.CRON_SECRET;
      next(!secret || req.get("authorization") !== `Bearer ${secret}` ? notFound("Not found.") : undefined);
    },
    // A listing was created or changed: record what renters would want an alert about, and find its
    // place on the map if its address is new.
    listingChanged: async (before, after) => {
      await recordListingEvents(db, before, after);
      await locateListing(db, before, after, geocoder);
    },
    limitsOn, geocoder,
    // Whether confirmation and reset emails can reach people. On the hosted site this is off until an email
    // provider is configured (RESEND_API_KEY or SMTP_URL): accounts then work without confirming an address
    // and password reset by email is unavailable. Local development counts as on, because emails are
    // written to the outbox where their links can be read.
    emailOn: () => (emailEnabled !== undefined ? emailEnabled : mailProviderConfigured() || !prod),
    // Email failures become a clear, retryable error instead of a generic 500.
    mail: async (message) => {
      try { await sendMail(db, message); }
      catch (e) { console.error(e); throw new HttpError(502, "We couldn't send the email just now. Please try again in a few minutes.", "mail_failed"); }
    },
    origin: (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, ""),
    audit: (req, action, targetType, targetId, detail = "") =>
      db.run("insert into audit_log (user_id, action, target_type, target_id, detail) values (?,?,?,?,?)",
        req.user?.id ?? null, action, targetType, String(targetId), clean(detail, 300)),
    // A signed-in member opened a listing: remember it for "Recently viewed" (the latest 50 are kept).
    recordView: async (userId, propertyId) => {
      await db.run(`insert into recent_views (user_id, property_id) values (?, ?)
        on conflict (user_id, property_id) do update set viewed_at = now()`, userId, propertyId);
      await db.run(`delete from recent_views where user_id = ? and property_id not in
        (select property_id from recent_views where user_id = ? order by viewed_at desc limit 50)`, userId, userId);
    },
    publishedLocatorIds: async () => new Set((await db.all("select id from locators where status = 'published'")).map((r) => r.id)),
    // Drops staff-only fields, and the linked locator unless that profile is public too.
    // Also drops the map position, which only the (plan-gated) map view returns.
    publicProperty: (p, locators) => { const { status, location, ...rest } = p; return { ...rest, locatorId: locators.has(p.locatorId) ? p.locatorId : "" }; },
  };

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (prod) {
      res.setHeader("Strict-Transport-Security", "max-age=15552000");
      res.setHeader("Content-Security-Policy", CSP);
    }
    if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
    next();
  });

  // Stripe's webhook needs the exact bytes Stripe sent, so it comes before the JSON parser and the header check.
  billingWebhook(app, ctx);
  // One-click unsubscribe from mail apps: a plain form POST without our header, authorised by its signed link.
  unsubscribeEarly(app, ctx);
  app.use(express.json({ limit: "100kb" }));

  // Mutations must come from our own front end (custom header cannot be sent cross-site without CORS approval).
  app.use("/api", (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    if (req.get("x-requested-with") !== "findit") return res.status(403).json({ error: "Request blocked." });
    next();
  });

  app.use(async (req, _res, next) => {
    const t = cookies(req)[COOKIE];
    req.user = null;
    if (t && req.path.startsWith("/api/")) {
      req.user = (await db.get(`select u.* from sessions s join users u on u.id = s.user_id
        where s.token_hash = ? and s.expires_at > now() and u.status = 'active'`, hashToken(t))) || null;
    }
    next();
  });

  for (const routes of [authRoutes, publicRoutes, memberRoutes, toolRoutes, alertRoutes, billingRoutes, providerRoutes, adminRoutes, staffToolRoutes, assistantRoutes, siteRoutes, jobRoutes]) routes(app, ctx);
  app.use("/api", (_req, res) => res.status(404).json({ error: "Not found." }));

  // Uploaded photos in local development. Served with a locked-down CSP so a file can never run as a page.
  if (storage.kind === "local") {
    app.use("/uploads", (_req, res, next) => { res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"); next(); },
      express.static(storage.dir, { index: false, dotfiles: "deny", maxAge: "30d", immutable: true, fallthrough: false }));
  }

  // Built front end when the API serves it itself (not on Vercel, where the CDN serves dist/).
  if (distDir && existsSync(distDir)) {
    app.use(express.static(distDir, { index: false, maxAge: "1h" }));
    app.get(/^(?!\/api|\/uploads).*/, (_req, res) => res.sendFile(resolve(distDir, "index.html")));
  }

  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid request." });
    if (err.type === "entity.too.large") return res.status(413).json({ error: "That file or request is too large." });
    if (err.status === 404 || err.statusCode === 404) return res.status(404).json({ error: "Not found." });
    // The database didn't answer in time (server/db.js). Its connections have been replaced, so trying again works.
    if (err.code === "db_timeout") { console.error(err.message); return res.status(503).set("Retry-After", "2").json({ error: "FindIt is busy at the moment. Please try again.", code: "busy" }); }
    console.error(err);
    res.status(500).json({ error: "Something went wrong on our side. Please try again." });
  });
  return app;
}
