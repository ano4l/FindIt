// Launch extras: robots.txt and the sitemap follow the indexing switch; browser errors reach staff.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./test-helpers.js";

let t;
before(async () => { t = await startApp(); });
after(() => { delete process.env.FINDIT_ALLOW_INDEXING; return t.close(); });

test("robots.txt and the sitemap: nothing indexed in the beta; after launch, public pages only", async () => {
  let robots = await fetch(`${t.base}/robots.txt`);
  assert.equal(robots.headers.get("content-type").split(";")[0], "text/plain");
  assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
  assert.equal((await fetch(`${t.base}/sitemap.xml`)).status, 404);

  process.env.FINDIT_ALLOW_INDEXING = "true";
  robots = await (await fetch(`${t.base}/robots.txt`)).text();
  for (const p of ["/api/", "/account", "/staff", "/provider", "/s/"]) assert.ok(robots.includes(`Disallow: ${p}`), p);
  assert.match(robots, /Sitemap: http:\/\/127\.0\.0\.1:\d+\/sitemap\.xml/);
  const map = await (await fetch(`${t.base}/sitemap.xml`)).text();
  assert.ok(map.startsWith("<?xml") && map.includes("/apartments/montrose-gardens") && map.includes("/locators/marcus-lee") && map.includes("<loc>http://127.0.0.1"));
  await t.db.run("update properties set status = 'hidden' where id = 'montrose-gardens'");
  assert.ok(!(await (await fetch(`${t.base}/sitemap.xml`)).text()).includes("montrose-gardens"), "hidden listings aren't listed");
  await t.db.run("update properties set status = 'published' where id = 'montrose-gardens'");
  delete process.env.FINDIT_ALLOW_INDEXING;
});

test("browser errors are kept for staff, without the page's query string", async () => {
  const c = t.client();
  assert.equal((await c("POST", "/api/client-errors", { message: "TypeError: x is undefined", stack: "at y (main.js:1)", path: "/reset-password?token=secret123" })).status, 200);
  assert.equal((await c("POST", "/api/client-errors", { message: "" })).status, 200, "empty reports are ignored");
  const row = await t.db.get("select message, path from client_errors order by id desc limit 1");
  assert.deepEqual(row, { message: "TypeError: x is undefined", path: "/reset-password" });
  assert.equal((await c("GET", "/api/admin/client-errors")).status, 401);
  const s = await t.staff();
  const r = (await s("GET", "/api/admin/client-errors")).body;
  assert.equal(r.lastDay, 1);
  assert.equal(r.errors[0].path, "/reset-password");
});
