// The map (positions, geocoding, plan rules) and the assistant (tool loop, streaming, caps), with a
// stand-in geocoder and a stand-in Claude client: no network calls.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./test-helpers.js";
import { REFUSAL_TEXT, SYSTEM_PROMPT, createTools } from "./assistant.js";

let t, geo, lookups;
before(async () => {
  t = await startApp();
  lookups = [];
  // Stand-in Census geocoder: knows one address.
  geo = t.listen({ geocoder: async (q) => { lookups.push(q); return q.startsWith("500 Main St") ? { lat: 29.7589, lng: -95.3677 } : null; } });
});
after(() => t.close());

/* ------------------------------------------------------------------- Map */
test("map: matching listings with positions, a count of those without, plan rules once limits are on", async () => {
  const c = t.client();
  const all = (await c("GET", "/api/properties?view=map")).body;
  assert.equal(all.points.length, 12, "the sample listings have positions");
  assert.equal(all.missing, 0);
  assert.deepEqual(Object.keys(all.points[0]).sort(), ["availability", "beds", "checkedAt", "id", "lat", "lng", "name", "neighborhood", "photo", "rentFrom", "stale"]);
  const montrose = (await c("GET", "/api/properties?view=map&q=montrose")).body;
  assert.deepEqual(montrose.points.map((p) => p.id), ["montrose-gardens"]);
  await t.db.run("update properties set lat = null, lng = null where id = 'midtown-commons'");
  const mid = (await c("GET", "/api/properties?view=map&q=77006")).body;
  assert.deepEqual([mid.points.length, mid.total, mid.missing], [1, 2, 1]);
  assert.equal((await c("GET", "/api/properties/montrose-gardens")).body.property.location.source, "manual");

  const limited = t.listen({ planLimits: true });
  assert.equal((await t.client(limited)("GET", "/api/properties?view=map")).status, 401);
  const free = await t.member("map-free@example.com", limited);
  const r = await free("GET", "/api/properties?view=map");
  assert.deepEqual([r.status, r.body.feature], [402, "map"]);
  assert.ok(r.body.upgradeTo.includes("starter"));
  assert.equal((await free("GET", "/api/properties")).status, 200, "the list is always free");
  await t.db.run("insert into plan_grants (user_id, plan) values (?, 'starter')", free.id);
  assert.equal((await free("GET", "/api/properties?view=map")).status, 200);
});

test("geocoding: on create and address change only; staff pins stick; failures just leave it off the map", async () => {
  const s = await t.staff(geo);
  lookups.length = 0;
  const made = (await s("POST", "/api/admin/properties", { name: "Geo Tower", address: "500 Main Street", zip: "77002", publish: true })).body.property;
  assert.deepEqual(lookups, ["500 Main Street, Houston, TX 77002"]);
  let p = (await s("GET", `/api/admin/properties/${made.id}`)).body.property;
  assert.deepEqual(p.location, { lat: 29.7589, lng: -95.3677, source: "census" });

  await s("PUT", `/api/admin/properties/${made.id}`, { incentives: "One month free" });
  assert.equal(lookups.length, 1, "other edits don't look the address up again");
  await s("PUT", `/api/admin/properties/${made.id}`, { address: "900 Nowhere Rd" });
  assert.equal(lookups.length, 2);
  assert.equal((await s("GET", `/api/admin/properties/${made.id}`)).body.property.location, null, "not found: off the map");
  assert.ok((await s("GET", "/api/admin/quality")).body.noLocation.some((x) => x.id === made.id));

  assert.equal((await s("POST", `/api/admin/properties/${made.id}/location`, { lat: 40.7, lng: -74 })).status, 400, "pins must be in Texas");
  const pinned = await s("POST", `/api/admin/properties/${made.id}/location`, { lat: 29.75, lng: -95.36 });
  assert.deepEqual(pinned.body.location, { lat: 29.75, lng: -95.36, source: "manual" });
  await s("PUT", `/api/admin/properties/${made.id}`, { address: "500 Main St" });
  assert.equal((await s("GET", `/api/admin/properties/${made.id}`)).body.property.location.source, "manual", "a hand-placed pin isn't overwritten");
  const back = await s("POST", `/api/admin/properties/${made.id}/location`, { clear: true });
  assert.deepEqual(back.body.location, { lat: 29.7589, lng: -95.3677, source: "census" });
  assert.equal((await (await t.member("pin-nope@example.com"))("POST", `/api/admin/properties/${made.id}/location`, { lat: 29.7, lng: -95.3 })).status, 403);
});

/* -------------------------------------------------------------- Assistant */
// A stand-in for the Claude client: each call to messages.stream() plays the next scripted reply.
function fakeClaude(script) {
  const calls = [];
  return {
    calls,
    messages: {
      stream(params) {
        calls.push(structuredClone(params));
        const step = script.shift();
        const handlers = {};
        return {
          on(event, cb) { (handlers[event] ||= []).push(cb); return this; },
          async finalMessage() {
            if (step instanceof Error) throw step;
            for (const text of step.texts || []) for (const cb of handlers.text || []) cb(text);
            return { content: step.content, stop_reason: step.stop_reason, usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 } };
          },
        };
      },
    },
  };
}
const thinking = { type: "thinking", thinking: "", signature: "sig-abc" };
const toolTurn = (input, id = "toolu_1") => ({ texts: ["Let me look."], stop_reason: "tool_use", content: [thinking, { type: "text", text: "Let me look." }, { type: "tool_use", id, name: "search_listings", input }] });
const answer = (text) => ({ texts: [text], stop_reason: "end_turn", content: [thinking, { type: "text", text }] });

// Sends a message and reads the server-sent events.
async function ask(at, cookie, body) {
  const r = await fetch(`${at}/api/assistant/messages`, { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "findit", cookie }, body: JSON.stringify(body) });
  if (!r.headers.get("content-type")?.startsWith("text/event-stream")) return { status: r.status, body: await r.json() };
  const events = (await r.text()).split("\n\n").filter(Boolean).map((chunk) => {
    const [, event] = chunk.match(/^event: (.+)$/m); const [, data] = chunk.match(/^data: (.+)$/m);
    return { event, data: JSON.parse(data) };
  });
  return { status: r.status, events, text: events.filter((e) => e.event === "text").map((e) => e.data.delta).join("") };
}
async function signedIn(email, at) {
  await t.member(email, at);
  const r = await fetch(`${at}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", "x-requested-with": "findit" }, body: JSON.stringify({ email, password: "MemberPass1!Long" }) });
  return r.headers.get("set-cookie").split(";")[0];
}

test("assistant: a search turn streams text and listing cards from the database, and keeps the history exactly", async () => {
  const claude = fakeClaude([toolTurn({ area: "montrose", max_rent: 2000 }), answer("Montrose Gardens is available, last checked recently.")]);
  const at = t.listen({ anthropic: claude });
  const cookie = await signedIn("asker@example.com", at);
  const r = await ask(at, cookie, { message: "Something in Montrose under $2,000?" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.events.map((e) => e.event), ["conversation", "text", "listings", "text", "text", "done"]);
  assert.equal(r.text, "Let me look.\n\nMontrose Gardens is available, last checked recently.");
  const cards = r.events.find((e) => e.event === "listings").data;
  assert.equal(cards.kind, "search");
  assert.equal(cards.searchUrl, "/apartments?q=montrose&maxRent=2000");
  assert.deepEqual(cards.listings.map((l) => l.id), ["montrose-gardens"]);
  const row = await t.db.get("select * from properties where id = 'montrose-gardens'");
  assert.ok(cards.listings[0].rentFrom > 0 && cards.listings[0].availability === row.availability, "card values come from the listing");

  // What was sent: the cached system prompt, the tools, low effort, and no forced tool choice.
  const first = claude.calls[0];
  assert.equal(first.model, "claude-opus-5-5");
  assert.deepEqual(first.output_config, { effort: "low" });
  assert.equal(first.system[0].text, SYSTEM_PROMPT);
  assert.deepEqual(first.system[0].cache_control, { type: "ephemeral" });
  assert.deepEqual(first.tools.map((x) => [x.name, x.eager_input_streaming]), [["search_listings", true], ["get_listing", true]]);
  assert.equal(first.tool_choice, undefined);
  assert.ok(!SYSTEM_PROMPT.includes(new Date().toISOString().slice(0, 10)), "no dates in the cached prompt");
  assert.match(first.messages[0].content[1].text, /Today's date: \d{4}-\d\d-\d\d/);
  const toolResult = claude.calls[1].messages[2].content[0];
  assert.equal(toolResult.type, "tool_result");
  assert.equal(JSON.parse(toolResult.content).listings[0].id, "montrose-gardens");

  // The next message continues the same conversation, with the model's blocks sent back unchanged.
  const convId = r.events[0].data.id;
  claude.calls.length = 0;
  const claude2 = [answer("Yes, it allows dogs.")];
  const at2 = t.listen({ anthropic: fakeClaude(claude2) });
  const again = await ask(at2, cookie, { message: "Does it allow dogs?", conversationId: convId });
  assert.equal(again.status, 200);
  const stored = JSON.parse((await t.db.get("select messages, display, turns from assistant_conversations where id = ?", convId)).messages);
  assert.deepEqual(stored[1].content[0], thinking, "thinking blocks are kept exactly");
  assert.equal(stored.length, 6);
  const conv = await t.db.get("select display, turns from assistant_conversations where id = ?", convId);
  assert.equal(conv.turns, 2);
  assert.deepEqual(JSON.parse(conv.display).map((d) => d.role), ["user", "assistant", "user", "assistant"]);
  const usage = await t.db.get("select messages, cache_read_tokens from assistant_usage where user_id = (select id from users where email = 'asker@example.com')");
  assert.deepEqual([usage.messages, Number(usage.cache_read_tokens)], [2, 6000]);

  // Someone else can't continue or delete it.
  const other = await signedIn("other-asker@example.com", at);
  assert.equal((await ask(at, other, { message: "Hi", conversationId: convId })).status, 404);
  const resume = await fetch(`${at}/api/assistant`, { headers: { cookie } }).then((x) => x.json());
  assert.equal(resume.conversation.id, convId);
  assert.equal((await fetch(`${at}/api/assistant`, { headers: { cookie: other } }).then((x) => x.json())).conversation, null);
});

test("assistant: bad tool input, refusals, failures, caps, and switched off", async () => {
  // A tool input that doesn't fit the schema goes back to the model as an error, and nothing is searched.
  const claude = fakeClaude([toolTurn({ area: 42, colour: "red" }), answer("Could you tell me the area?")]);
  const at = t.listen({ anthropic: claude });
  const cookie = await signedIn("edge@example.com", at);
  const bad = await ask(at, cookie, { message: "Find me something" });
  assert.equal(bad.events.some((e) => e.event === "listings"), false);
  const result = claude.calls[1].messages[2].content[0];
  assert.equal(result.is_error, true);
  assert.ok(JSON.parse(result.content).INVALID_JSON);

  // A refusal: the member gets a plain answer and the refused turn isn't kept.
  const refusing = t.listen({ anthropic: fakeClaude([{ texts: [], stop_reason: "refusal", content: [] }]) });
  const refused = await ask(refusing, cookie, { message: "Which area has the fewest immigrants?" });
  assert.equal(refused.text, REFUSAL_TEXT);
  const convId = refused.events[0].data.id;
  const stored = JSON.parse((await t.db.get("select messages from assistant_conversations where id = ?", convId)).messages);
  assert.deepEqual(stored.at(-1), { role: "assistant", content: [{ type: "text", text: REFUSAL_TEXT }] });

  // The model being unreachable ends with an error event, and the message isn't counted.
  const down = t.listen({ anthropic: fakeClaude([new Error("socket hang up"), new Error("socket hang up")]) });
  const before = (await t.db.get("select messages from assistant_usage where user_id = (select id from users where email = 'edge@example.com')")).messages;
  const failed = await ask(down, cookie, { message: "Hello?" });
  assert.equal(failed.events.at(-1).event, "error");
  assert.equal((await t.db.get("select messages from assistant_usage where user_id = (select id from users where email = 'edge@example.com')")).messages, before);

  // Caps: a beta cap while plan limits are off, the plan's cap once they're on.
  process.env.ASSISTANT_BETA_MONTHLY_CAP = String(before);
  try {
    const capped = await ask(t.listen({ anthropic: fakeClaude([]) }), cookie, { message: "One more" });
    assert.deepEqual([capped.status, capped.body.code], [429, "assistant_cap"]);
  } finally { delete process.env.ASSISTANT_BETA_MONTHLY_CAP; }
  const limited = t.listen({ anthropic: fakeClaude([]), planLimits: true });
  const lc = await signedIn("assistant-free@example.com", limited);
  await t.db.run("insert into assistant_usage (user_id, month, messages) values ((select id from users where email = 'assistant-free@example.com'), ?, 10)", new Date().toISOString().slice(0, 7));
  const free = await ask(limited, lc, { message: "Hi" });
  assert.deepEqual([free.status, free.body.code, free.body.feature], [402, "upgrade_required", "assistantMessages"]);

  // Without ANTHROPIC_API_KEY the assistant is off.
  const off = await ask(t.base, cookie, { message: "Hi" });
  assert.deepEqual([off.status, off.body.code], [503, "assistant_off"]);
  assert.equal((await fetch(`${t.base}/api/auth/me`, { headers: { cookie } }).then((x) => x.json())).assistantOn, false);
  assert.equal((await ask(at, "", { message: "Hi" })).status, 401);
});

test("assistant tools give the same results as the Apartments page", async () => {
  const tools = createTools({ publishedProperties: async () => (await t.db.all("select * from properties where status = 'published'")).map((await import("./listings.js")).propertyOut) });
  const r = await tools.run("search_listings", { beds: 2, max_rent: 2500, amenities: ["Pool"] });
  const page = (await t.client()("GET", "/api/properties?beds=2&maxRent=2500&amenities=Pool&pageSize=48")).body;
  assert.deepEqual(JSON.parse(r.content).listings.map((l) => l.id), page.properties.slice(0, 8).map((p) => p.id));
  assert.equal(JSON.parse(r.content).total, page.total);
  const one = await tools.run("get_listing", { id: "yale-street-lofts" });
  assert.equal(JSON.parse(one.content).name, "Yale Street Lofts");
  assert.equal(JSON.parse((await tools.run("get_listing", { id: "nope" })).content).error, "No published listing has that id.");
  await t.db.run("update properties set status = 'hidden' where id = 'yale-street-lofts'");
  assert.ok(JSON.parse((await tools.run("get_listing", { id: "yale-street-lofts" })).content).error, "hidden listings can't be read");
  await t.db.run("update properties set status = 'published' where id = 'yale-street-lofts'");
});
