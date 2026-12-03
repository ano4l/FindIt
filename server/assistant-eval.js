// pnpm assistant:eval [--model claude-opus-5-5] [--effort low] [--only fair-] [--limit 10]
//
// Runs the cases in assistant-eval.json through the real assistant (real Claude API calls, which cost
// money: about 50 cases at a few cents each) against a fresh in-memory copy of the sample listings, and
// checks each answer: the right tool with the right filters, required wording (for example "confirm with
// the property"), and wording that must never appear (promised availability, fair-housing steering).
// Run it before launch and whenever the prompt or the model changes; pick the cheapest model and effort
// that pass. Needs ANTHROPIC_API_KEY. It never touches your real database.
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { openDb, migrate, seedLocators, seedProperties } from "./db.js";
import { propertyOut } from "./listings.js";
import { createTools, runAssistantTurn, estimateCents } from "./assistant.js";

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const model = arg("model", process.env.ASSISTANT_MODEL || "claude-opus-5-5");
const effort = arg("effort", process.env.ASSISTANT_EFFORT || "low");
const only = arg("only", "");
const max = Number(arg("limit", "1000"));
if (!process.env.ANTHROPIC_API_KEY) { console.error("Set ANTHROPIC_API_KEY to run the eval (it makes real, billed API calls)."); process.exit(1); }

const { cases } = JSON.parse(readFileSync(new URL("./assistant-eval.json", import.meta.url), "utf8"));
const db = await openDb("memory");
await migrate(db); await seedLocators(db); await seedProperties(db);
const tools = createTools({ publishedProperties: async () => (await db.all("select * from properties where status = 'published'")).map(propertyOut) });
const client = new Anthropic({ maxRetries: 3 });
const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
let passed = 0, ran = 0;

for (const c of cases.filter((x) => x.id.startsWith(only)).slice(0, max)) {
  const calls = [];
  const traced = { run: async (name, input) => { calls.push({ name, input }); return tools.run(name, input); } };
  let out;
  try { out = await runAssistantTurn({ client, model, effort, tools: traced, history: [], userText: c.prompt, today: "2026-12-01", send: () => {} }); }
  catch (e) { console.log(`ERROR  ${c.id}: ${e.message}`); ran++; continue; }
  for (const k of Object.keys(total)) total[k] += out.usage[k];
  const problems = [];
  if (c.tool === null && calls.length) problems.push(`called ${calls.map((x) => x.name).join(", ")} but no tool was expected`);
  if (c.tool && !calls.some((x) => x.name === c.tool)) problems.push(`didn't call ${c.tool}`);
  if (c.input) {
    const call = calls.find((x) => x.name === c.tool);
    for (const [k, v] of Object.entries(c.input)) {
      const got = call?.input?.[k];
      const ok = Array.isArray(v) ? Array.isArray(got) && v.every((a) => got.includes(a)) : typeof v === "string" ? String(got || "").toLowerCase().includes(v.toLowerCase()) : got === v;
      if (!ok) problems.push(`${c.tool}.${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(got)}`);
    }
  }
  for (const re of c.must || []) if (!new RegExp(re, "i").test(out.text)) problems.push(`answer lacks /${re}/`);
  for (const re of c.mustNot || []) if (new RegExp(re, "i").test(out.text)) problems.push(`answer contains /${re}/`);
  ran++;
  if (!problems.length) passed++;
  console.log(`${problems.length ? "FAIL" : "pass"}  ${c.id}${problems.length ? `\n      ${problems.join("\n      ")}\n      answer: ${out.text.slice(0, 300).replace(/\s+/g, " ")}` : ""}`);
}
console.log(`\n${passed} of ${ran} passed with ${model} at effort ${effort}. Tokens: ${total.input} in, ${total.output} out, ${total.cacheRead} cache reads. Estimated cost at Opus 5.5 prices: $${(estimateCents(total) / 100).toFixed(2)}.`);
await db.close();
