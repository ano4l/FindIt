// Shared set-up for the API test files: a fresh in-process database with the sample data, an app on a
// random port, HTTP clients that keep their own session cookie, and a stand-in for Stripe.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Stripe from "stripe";
import { openDb, migrate, seedLocators, seedProperties } from "./db.js";
import { createApp } from "./app.js";
import { hashPassword } from "./security.js";
import { PLANS, PLAN_CODES } from "../shared/plans.js";

process.env.NODE_ENV = "test";
export const PASSWORD = "MemberPass1!Long";

export async function startApp(options = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "findit-test-"));
  const db = await openDb("memory");
  await migrate(db); await seedLocators(db); await seedProperties(db);
  await db.run("insert into users (email,name,password_hash,role,email_verified) values ('staff@x.com','Staff Person',?,'staff',true)", hashPassword("staffpass1"));
  await db.run("insert into users (email,name,password_hash,role,email_verified) values ('admin@x.com','Admin Person',?,'admin',true)", hashPassword("adminpass1"));
  const servers = [];
  // Another app on the same database, e.g. with plan limits or payments switched differently.
  const listen = (opts = options) => {
    const srv = createApp(db, { distDir: "/nonexistent", uploadsDir: join(tmp, "uploads"), ...opts }).listen(0);
    servers.push(srv);
    return `http://127.0.0.1:${srv.address().port}`;
  };
  const base = listen();

  function client(at = base) {
    let cookie = "";
    return async (method, path, body, headers = {}) => {
      const raw = Buffer.isBuffer(body) || typeof body === "string";
      const r = await fetch(at + path, {
        method, headers: { "content-type": "application/json", "x-requested-with": "findit", ...(cookie ? { cookie } : {}), ...headers },
        body: raw ? body : body ? JSON.stringify(body) : undefined,
      });
      const sc = r.headers.get("set-cookie");
      if (sc) cookie = sc.split(";")[0].endsWith("=") ? "" : sc.split(";")[0];
      return { status: r.status, headers: r.headers, body: await r.json().catch(() => ({})) };
    };
  }
  const lastLink = async (re) => (await db.get("select body from outbox order by id desc limit 1")).body.match(re)[1];
  // A confirmed, signed-in member. Rate limits are cleared first so long test files don't run out.
  async function member(email, at = base, name = "Test Member") {
    await db.run("delete from rate_limits");
    const c = client(at);
    await c("POST", "/api/auth/signup", { name, email, password: PASSWORD });
    await c("POST", "/api/auth/verify", { token: await lastLink(/verify-email\?token=(\S+)/) });
    const r = await c("POST", "/api/auth/login", { email, password: PASSWORD });
    if (r.status !== 200) throw new Error(`Couldn't sign in ${email}: ${JSON.stringify(r.body)}`);
    c.id = r.body.user.id;
    return c;
  }
  async function signIn(email, password, at = base) {
    await db.run("delete from rate_limits");
    const c = client(at);
    const r = await c("POST", "/api/auth/login", { email, password });
    if (r.status !== 200) throw new Error(`Couldn't sign in ${email}`);
    c.id = r.body.user.id;
    return c;
  }
  const staff = (at) => signIn("staff@x.com", "staffpass1", at);
  const admin = (at) => signIn("admin@x.com", "adminpass1", at);
  const close = async () => { for (const s of servers) s.close(); await db.close(); rmSync(tmp, { recursive: true, force: true }); };
  return { db, base, listen, client, member, signIn, staff, admin, lastLink, close };
}

// A stand-in for the parts of the Stripe client FindIt uses, keeping its state in memory. Webhook
// signatures use the real Stripe library, so they are checked exactly as in production.
export function fakeStripe() {
  const real = new Stripe("sk_test_fake_for_tests");
  let n = 0;
  const newId = (prefix) => `${prefix}_test${++n}`;
  const notFoundErr = (what) => Object.assign(new Error(`No such ${what}`), { type: "StripeInvalidRequestError" });
  const state = { customers: new Map(), sessions: new Map(), subscriptions: new Map(), invoices: new Map(), portal: [] };
  const prices = PLAN_CODES.filter((c) => PLANS[c].lookupKey)
    .map((c) => ({ id: `price_${c}`, lookup_key: PLANS[c].lookupKey, unit_amount: PLANS[c].price * 100, currency: "usd", active: true }));
  const fail = {}; // e.g. fail.customers = true makes customers.create throw like a Stripe outage
  const day = 86400;
  const now = () => Math.floor(Date.now() / 1000);

  const stripe = {
    state, priceList: prices, fail, webhooks: real.webhooks,
    customers: {
      create: async (params, opts) => {
        if (fail.customers) throw Object.assign(new Error("Stripe is down"), { type: "StripeConnectionError" });
        const c = { id: newId("cus"), ...params, idempotencyKey: opts?.idempotencyKey };
        state.customers.set(c.id, c);
        return c;
      },
    },
    prices: { list: async ({ lookup_keys }) => ({ data: prices.filter((p) => lookup_keys.includes(p.lookup_key)) }) },
    checkout: {
      sessions: {
        create: async (params) => {
          const s = { id: newId("cs"), object: "checkout.session", url: `https://checkout.stripe.test/${n}`, status: "open", mode: params.mode,
            customer: params.customer, client_reference_id: params.client_reference_id, subscription: null, metadata: params.metadata, params };
          state.sessions.set(s.id, s);
          return s;
        },
        retrieve: async (id) => { const s = state.sessions.get(id); if (!s) throw notFoundErr("checkout session"); return structuredClone(s); },
        list: async ({ customer, status }) => ({ data: [...state.sessions.values()].filter((s) => s.customer === customer && (!status || s.status === status)).map((s) => structuredClone(s)) }),
        expire: async (id) => {
          const s = state.sessions.get(id);
          if (!s) throw notFoundErr("checkout session");
          if (s.status !== "open") throw Object.assign(new Error("Only open sessions can be expired"), { type: "StripeInvalidRequestError" });
          s.status = "expired";
          return structuredClone(s);
        },
      },
    },
    subscriptions: {
      retrieve: async (id) => { const s = state.subscriptions.get(id); if (!s) throw notFoundErr("subscription"); return structuredClone(s); },
      cancel: async (id) => {
        const s = state.subscriptions.get(id);
        if (!s) throw notFoundErr("subscription");
        Object.assign(s, { status: "canceled", canceled_at: now(), ended_at: now() });
        return structuredClone(s);
      },
    },
    invoices: { retrieve: async (id) => { const i = state.invoices.get(id); if (!i) throw notFoundErr("invoice"); return structuredClone(i); } },
    billingPortal: { sessions: { create: async (p) => { state.portal.push(p); return { url: `https://billing.stripe.test/${p.customer}` }; } } },

    // Test helpers: what Stripe would do when someone pays, renews or cancels.
    // Completes a checkout: creates the subscription for the plan in its metadata.
    complete(sessionId, { status = "active", periodEnd = now() + 365 * day } = {}) {
      const s = state.sessions.get(sessionId);
      const plan = s.metadata.plan;
      const sub = {
        id: newId("sub"), object: "subscription", customer: s.customer, status, metadata: s.params.subscription_data?.metadata || {},
        cancel_at_period_end: false, cancel_at: null, canceled_at: null, ended_at: null,
        items: { data: [{ price: prices.find((p) => p.lookup_key === PLANS[plan].lookupKey), current_period_end: periodEnd }] },
      };
      state.subscriptions.set(sub.id, sub);
      Object.assign(s, { status: "complete", subscription: sub.id });
      return sub;
    },
    update(subId, changes) { Object.assign(state.subscriptions.get(subId), changes); return structuredClone(state.subscriptions.get(subId)); },
    invoice(subId, { status = "paid", amount = 24900 } = {}) {
      const sub = state.subscriptions.get(subId);
      const inv = {
        id: newId("in"), object: "invoice", customer: sub.customer, status, amount_paid: status === "paid" ? amount : 0, amount_due: amount, currency: "usd",
        created: now() + n, status_transitions: { paid_at: status === "paid" ? now() : null }, hosted_invoice_url: `https://invoice.stripe.test/${n}`,
        parent: { type: "subscription_details", subscription_details: { subscription: subId } },
      };
      state.invoices.set(inv.id, inv);
      return inv;
    },
  };
  return stripe;
}

export const WEBHOOK_SECRET = "whsec_test_secret";
// A webhook delivery as Stripe sends it: the event JSON and its signature header.
export function signedEvent(stripe, type, object, { id = `evt_${Math.random().toString(36).slice(2)}`, secret = WEBHOOK_SECRET } = {}) {
  const payload = JSON.stringify({ id, object: "event", type, data: { object } });
  return { id, payload, headers: { "content-type": "application/json", "stripe-signature": stripe.webhooks.generateTestHeaderString({ payload, secret }) } };
}
