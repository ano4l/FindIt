// The "Ask FindIt" assistant: a member sends a message and the answer streams back as server-sent events.
//   conversation {id}            which conversation this is (it exists on the server once "done" arrives)
//   text {delta}                 the answer, as it is written
//   listings {kind, total, searchUrl, listings}   listing cards from the database, for each search or lookup
//   done {remaining, full}       finished; how many messages are left this month (null = no cap)
//   error {message}              something went wrong part-way
//
// Spend is bounded four ways: a monthly cap per member (from their plan), a per-member and a per-visitor
// rate limit, a daily ceiling for the whole site, and a time limit on each answer. A message is counted
// before the model is called, so messages sent at the same moment can't slip past the cap.
import { HttpError, bad, clean, j } from "../http.js";
import { newToken, countHit } from "../security.js";
import { isStaff } from "../../shared/catalog.js";
import { PLANS } from "../../shared/plans.js";
import { MAX_TURNS, PROMPT_VERSION, RETENTION_DAYS, createTools, newUsage, runAssistantTurn } from "../assistant.js";

const month = () => new Date().toISOString().slice(0, 7);
const today = () => new Date().toISOString().slice(0, 10);
// While plan limits are off (the beta), members still get a modest monthly cap so costs stay bounded.
const betaCap = () => Number(process.env.ASSISTANT_BETA_MONTHLY_CAP || 30);
// Messages a day across the whole site. Past this the assistant pauses until tomorrow (UTC).
const dailyLimit = () => Number(process.env.ASSISTANT_DAILY_LIMIT || 2000);
const PER_MINUTE = 6; // messages a minute per member
const TIME_LIMIT_MS = 50000; // the hosting function is stopped at 60 seconds

export default function assistantRoutes(app, ctx) {
  const { db, needUser, limit, entitlements, anthropic } = ctx;
  const tools = createTools({ db });

  // The member's monthly cap (null = no cap) and, when it comes from a plan, which plan.
  async function capFor(user) {
    if (entitlements.applies(user)) {
      const { plan } = await entitlements.summary(user);
      return { cap: PLANS[plan].benefits.assistantMessages, plan };
    }
    return { cap: isStaff(user.role) ? null : betaCap(), plan: null };
  }
  const usedThisMonth = async (userId) => (await db.get("select messages from assistant_usage where user_id = ? and month = ?", userId, month()))?.messages || 0;
  // Counts one message against the member's month, unless that would pass the cap. One statement, so
  // several messages sent together are counted one after another. Returns the new count, or null.
  async function reserve(userId, cap) {
    if (cap !== null && cap <= 0) return null;
    const row = await db.get(`insert into assistant_usage (user_id, month, messages) values (?, ?, 1)
      on conflict (user_id, month) do update set messages = assistant_usage.messages + 1
      ${cap === null ? "" : "where assistant_usage.messages < ?"} returning messages`, userId, month(), ...(cap === null ? [] : [cap]));
    return row ? row.messages : null;
  }
  const reserveDaily = async () => !!(await db.get(`insert into assistant_daily (day, messages) values (?::date, 1)
    on conflict (day) do update set messages = assistant_daily.messages + 1 where assistant_daily.messages < ? returning messages`, today(), dailyLimit()));
  // Gives a counted message back when the model was never reached (nothing was spent).
  const refund = async (userId) => {
    await db.run("update assistant_usage set messages = greatest(messages - 1, 0) where user_id = ? and month = ?", userId, month());
    await db.run("update assistant_daily set messages = greatest(messages - 1, 0) where day = ?::date", today());
  };
  const conversationOut = (c) => ({ id: c.id, display: j(c.display, []), turns: c.turns, updatedAt: c.updated_at, expiresAt: c.expires_at, full: c.turns >= MAX_TURNS });

  app.get("/api/assistant", needUser, async (req, res) => {
    const latest = await db.get("select * from assistant_conversations where user_id = ? and expires_at > now() order by updated_at desc limit 1", req.user.id);
    const { cap } = await capFor(req.user);
    const used = await usedThisMonth(req.user.id);
    res.json({ on: !!(await anthropic()), conversation: latest ? conversationOut(latest) : null, remaining: cap === null ? null : Math.max(cap - used, 0), cap, retentionDays: RETENTION_DAYS });
  });

  app.delete("/api/assistant/conversations/:id", needUser, async (req, res) => {
    await db.run("delete from assistant_conversations where id = ? and user_id = ?", clean(req.params.id, 100), req.user.id);
    res.json({ ok: true });
  });

  app.post("/api/assistant/messages", limit({ name: "assistant", windowMs: 60000, max: 12 }), needUser, async (req, res) => {
    const client = await anthropic();
    if (!client) throw new HttpError(503, "The assistant isn't switched on yet.", "assistant_off");
    const text = clean(req.body.message, 2000);
    if (!text) throw bad("Type a question first.");
    if ((await countHit(db, `assistant:${req.user.id}`, 60)) > PER_MINUTE) throw new HttpError(429, "That's a lot of questions at once. Give it a minute and ask again.", "assistant_busy");
    // A conversation the server no longer has (they last a week), or never saved because its first answer
    // failed, simply starts again as a new one.
    const id = clean(req.body.conversationId, 100);
    const conv = id ? await db.get("select * from assistant_conversations where id = ? and user_id = ? and expires_at > now()", id, req.user.id) : null;
    if (conv && conv.turns >= MAX_TURNS) throw bad("This conversation is as long as it can get. Start a new one to keep going.", "conversation_full");

    const { cap, plan } = await capFor(req.user);
    const count = await reserve(req.user.id, cap);
    if (count === null) {
      if (plan) throw entitlements.upgradeRequired(plan, "assistantMessages", cap);
      throw new HttpError(429, "You've used this month's assistant messages. They reset on the 1st.", "assistant_cap");
    }
    if (!(await reserveDaily())) {
      await db.run("update assistant_usage set messages = greatest(messages - 1, 0) where user_id = ? and month = ?", req.user.id, month());
      console.error(`[assistant] The daily limit of ${dailyLimit()} messages was reached (ASSISTANT_DAILY_LIMIT).`);
      throw new HttpError(503, "The assistant has had a very busy day and is resting until tomorrow. Search still works as usual.", "assistant_daily_limit");
    }

    // From here on the answer streams, so problems are reported as an "error" event.
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    const send = (event, data) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    const convId = conv?.id || newToken().slice(0, 32);
    send("conversation", { id: convId });
    // The answer stops if the member leaves, or if it runs out of time.
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(new Error("time limit")), TIME_LIMIT_MS);
    res.on("close", () => { if (!res.writableEnded) stop.abort(new Error("member left")); });
    const usage = newUsage();
    try {
      // An older conversation is only continued while the prompt and tools are the ones it started with.
      const history = conv && conv.prompt_version === PROMPT_VERSION ? j(conv.messages, []) : [];
      const out = await runAssistantTurn({ client, tools, send, usage, signal: stop.signal, userText: text, today: today(), history });
      const display = [...(conv ? j(conv.display, []) : []), { role: "user", text }, { role: "assistant", text: out.text, cards: out.cards }];
      await db.run(`insert into assistant_conversations (id, user_id, messages, display, turns, prompt_version, updated_at, expires_at)
        values (?, ?, ?, ?, 1, ?, now(), now() + make_interval(days => ?))
        on conflict (id) do update set messages = excluded.messages, display = excluded.display, turns = assistant_conversations.turns + 1,
          prompt_version = excluded.prompt_version, updated_at = now(), expires_at = excluded.expires_at`,
        convId, req.user.id, JSON.stringify(out.messages), JSON.stringify(display), PROMPT_VERSION, RETENTION_DAYS);
      send("done", { remaining: cap === null ? null : Math.max(cap - count, 0), full: (conv?.turns || 0) + 1 >= MAX_TURNS });
    } catch (e) {
      const why = stop.signal.aborted ? String(stop.signal.reason?.message || "stopped") : "";
      if (why !== "member left") console.error("[assistant]", e?.status || "", why || e?.message || e);
      send("error", { message: why === "time limit" ? "That took too long to answer. Please try again, or ask something simpler." : "The assistant couldn't answer just now. Please try again in a moment." });
      // Nothing was spent if the model was never reached, so the message isn't counted.
      if (!usage.calls) await refund(req.user.id).catch(() => {});
    } finally {
      clearTimeout(timer);
      // What the model used is recorded whether or not the answer finished.
      if (usage.calls) {
        await db.run(`update assistant_usage set input_tokens = input_tokens + ?, output_tokens = output_tokens + ?,
          cache_read_tokens = cache_read_tokens + ?, cache_write_tokens = cache_write_tokens + ? where user_id = ? and month = ?`,
          usage.input, usage.output, usage.cacheRead, usage.cacheWrite, req.user.id, month()).catch((e) => console.error("[assistant] usage not recorded:", e.message));
      }
    }
    if (!res.writableEnded) res.end();
  });
}
