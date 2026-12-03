// The "Ask FindIt" assistant: a member sends a message and the answer streams back as server-sent events.
//   conversation {id}            which conversation this is (new ones get an id first)
//   text {delta}                 the answer, as it is written
//   listings {kind, total, searchUrl, listings}   listing cards from the database, for each search or lookup
//   done {remaining}             finished; how many messages are left this month (null = no cap)
//   error {message}              something went wrong part-way
import { HttpError, bad, clean, notFound, j } from "../http.js";
import { newToken } from "../security.js";
import { isStaff } from "../../shared/catalog.js";
import { PLANS } from "../../shared/plans.js";
import { MAX_TURNS, RETENTION_DAYS, createTools, runAssistantTurn } from "../assistant.js";

const month = () => new Date().toISOString().slice(0, 7);
// While plan limits are off (the beta), members still get a modest monthly cap so costs stay bounded.
const betaCap = () => Number(process.env.ASSISTANT_BETA_MONTHLY_CAP || 30);

export default function assistantRoutes(app, ctx) {
  const { db, needUser, limit, entitlements, anthropic, publishedProperties } = ctx;
  const tools = createTools({ publishedProperties });

  // How many messages this member may still send this month (null = no cap).
  async function remaining(user) {
    const used = (await db.get("select messages from assistant_usage where user_id = ? and month = ?", user.id, month()))?.messages || 0;
    if (entitlements.applies(user)) {
      const { plan } = await entitlements.summary(user);
      const cap = PLANS[plan].benefits.assistantMessages;
      return { used, cap, left: cap === null ? null : Math.max(cap - used, 0), plan };
    }
    if (isStaff(user.role)) return { used, cap: null, left: null };
    return { used, cap: betaCap(), left: Math.max(betaCap() - used, 0) };
  }
  const conversationOut = (c) => ({ id: c.id, display: j(c.display, []), turns: c.turns, updatedAt: c.updated_at, expiresAt: c.expires_at, full: c.turns >= MAX_TURNS });

  app.get("/api/assistant", needUser, async (req, res) => {
    const latest = await db.get("select * from assistant_conversations where user_id = ? and expires_at > now() order by updated_at desc limit 1", req.user.id);
    const r = await remaining(req.user);
    res.json({ on: !!(await anthropic()), conversation: latest ? conversationOut(latest) : null, remaining: r.left, cap: r.cap, retentionDays: RETENTION_DAYS });
  });

  app.delete("/api/assistant/conversations/:id", needUser, async (req, res) => {
    await db.run("delete from assistant_conversations where id = ? and user_id = ?", clean(req.params.id, 100), req.user.id);
    res.json({ ok: true });
  });

  app.post("/api/assistant/messages", limit({ name: "assistant", windowMs: 60000, max: 8 }), needUser, async (req, res) => {
    const client = await anthropic();
    if (!client) throw new HttpError(503, "The assistant isn't switched on yet.", "assistant_off");
    const text = clean(req.body.message, 2000);
    if (!text) throw bad("Type a question first.");
    const id = clean(req.body.conversationId, 100);
    const conv = id ? await db.get("select * from assistant_conversations where id = ? and user_id = ? and expires_at > now()", id, req.user.id) : null;
    if (id && !conv) throw notFound("That conversation has ended. Start a new one.");
    if (conv && conv.turns >= MAX_TURNS) throw bad("This conversation is as long as it can get. Start a new one to keep going.", "conversation_full");
    const r = await remaining(req.user);
    if (r.left === 0) {
      if (r.plan) await entitlements.checkRoom(req.user, "assistantMessages", r.used); // throws "upgrade required"
      throw new HttpError(429, "You've used this month's assistant messages. They reset on the 1st.", "assistant_cap");
    }

    // From here on the answer streams, so problems are reported as an "error" event.
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const convId = conv?.id || newToken().slice(0, 32);
    send("conversation", { id: convId });
    try {
      const out = await runAssistantTurn({
        client, tools, send, userText: text, today: new Date().toISOString().slice(0, 10),
        history: conv ? j(conv.messages, []) : [],
      });
      const display = [...(conv ? j(conv.display, []) : []), { role: "user", text }, { role: "assistant", text: out.text, cards: out.cards }];
      await db.run(`insert into assistant_conversations (id, user_id, messages, display, turns, updated_at, expires_at)
        values (?, ?, ?, ?, 1, now(), now() + make_interval(days => ?))
        on conflict (id) do update set messages = excluded.messages, display = excluded.display, turns = assistant_conversations.turns + 1,
          updated_at = now(), expires_at = excluded.expires_at`, convId, req.user.id, JSON.stringify(out.messages), JSON.stringify(display), RETENTION_DAYS);
      await db.run(`insert into assistant_usage (user_id, month, messages, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
        values (?, ?, 1, ?, ?, ?, ?)
        on conflict (user_id, month) do update set messages = assistant_usage.messages + 1,
          input_tokens = assistant_usage.input_tokens + excluded.input_tokens, output_tokens = assistant_usage.output_tokens + excluded.output_tokens,
          cache_read_tokens = assistant_usage.cache_read_tokens + excluded.cache_read_tokens, cache_write_tokens = assistant_usage.cache_write_tokens + excluded.cache_write_tokens`,
        req.user.id, month(), out.usage.input, out.usage.output, out.usage.cacheRead, out.usage.cacheWrite);
      send("done", { remaining: r.left === null ? null : r.left - 1, full: (conv?.turns || 0) + 1 >= MAX_TURNS });
    } catch (e) {
      console.error("[assistant]", e?.status || "", e?.message || e);
      send("error", { message: "The assistant couldn't answer just now. Please try again in a moment." });
    }
    res.end();
  });
}
