// The safety nets around the hosted database connection (server/db.js): a query that gets no answer
// fails in time instead of hanging, and the hosted function is kept awake until idle connections close.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, migrate, answered, awakeUntilQuiet, DatabaseTimeout } from "./db.js";
import { createApp } from "./app.js";

process.env.NODE_ENV = "test";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("a query that gets no answer fails in time, once, and says so", async () => {
  assert.equal(await answered(async () => "rows", 50), "rows");
  // No limit (scripts run from a computer): the work is simply returned.
  assert.equal(await answered(async () => { await sleep(30); return "slow but fine"; }, 0), "slow but fine");
  let stuck = 0;
  const started = Date.now();
  await assert.rejects(answered(() => new Promise(() => {}), 40, () => { stuck++; }), (e) => e instanceof DatabaseTimeout && e.status === 503 && e.code === "db_timeout");
  assert.ok(Date.now() - started < 5000, "it didn't wait for the query");
  assert.equal(stuck, 1);
  // A failure of the work itself is passed on as it is, and nothing is reported as stuck.
  await assert.rejects(answered(async () => { throw new Error("bad sql"); }, 40, () => { stuck++; }), /bad sql/);
  await sleep(60);
  assert.equal(stuck, 1, "the timer was cancelled when the work finished");
});

test("the hosted function is kept awake until a quiet spell after the latest query", async () => {
  // Checked by the order things happen in and by "never early", so a busy computer can't make it fail.
  const QUIET = 120;
  const handed = [];
  const stayAwake = awakeUntilQuiet((p) => handed.push(p), QUIET);
  const settled = [];
  stayAwake();
  handed[0].then(() => settled.push("first"));
  await sleep(20);
  const again = Date.now();
  stayAwake(); // another query: the wait starts again
  handed[1].then(() => settled.push("second"));
  await handed[0];
  assert.deepEqual(settled, ["first"], "the earlier wait is handed back as soon as a later one replaces it");
  await handed[1];
  assert.ok(Date.now() - again >= QUIET - 5, "the function stays awake for the whole quiet spell after the latest query");
  assert.deepEqual(settled, ["first", "second"]);
  assert.equal(handed.length, 2, "one wait per query, nothing extra");
  // Outside a request there is nothing to keep awake; that must not break the query.
  assert.doesNotThrow(awakeUntilQuiet(() => { throw new Error("no request"); }, 10));
});

test("a database timeout reaches the visitor as 'busy, try again', not as a hang or a crash", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "findit-db-test-"));
  const real = await openDb("memory");
  await migrate(real);
  const db = new Proxy(real, {
    get: (target, key) => (key !== "get" ? target[key] : async (sql, ...params) => {
      if (params[0] === "stuck-listing") throw new DatabaseTimeout(15000);
      return target.get(sql, ...params);
    }),
  });
  const server = createApp(db, { distDir: "/nonexistent", uploadsDir: join(tmp, "uploads") }).listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/properties/stuck-listing`);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "2");
    assert.deepEqual(await r.json(), { error: "FindIt is busy at the moment. Please try again.", code: "busy" });
  } finally {
    server.close(); await real.close(); rmSync(tmp, { recursive: true, force: true });
  }
});
