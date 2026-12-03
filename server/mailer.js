// Sends email through Resend when RESEND_API_KEY is set, or any SMTP server when SMTP_URL is set
// (e.g. smtps://user:pass@smtp.example.com). With neither, in local development messages are stored in
// the `outbox` table and printed to the console so verification and reset links can be tested; on the
// hosted site sending fails with a clear error instead.
let warned = false;
// How long one send may take. Without a limit a mail provider that stops answering would hold up
// whatever is sending (the alerts job has under a minute for everyone).
const MAIL_TIMEOUT_MS = 10000;
const within = (promise, ms) => {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("The email provider took too long to answer.")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

// True when real email can be sent. Until then the hosted site runs without confirmation emails.
export const mailProviderConfigured = () => !!(process.env.RESEND_API_KEY || process.env.SMTP_URL);

// `text` is always sent. `html` is an optional richer version of the same message, and `headers` adds
// extra email headers (for example List-Unsubscribe on alert emails). `idempotencyKey` names this
// particular email, so that sending it again by accident (a retry after a timeout) doesn't deliver it twice.
export async function sendMail(db, { to, subject, text, html, replyTo, headers, idempotencyKey }) {
  const from = process.env.MAIL_FROM || "FindIt <no-reply@findit.local>";
  const extra = { ...(html ? { html } : {}), ...(headers && Object.keys(headers).length ? { headers } : {}) };
  if (process.env.RESEND_API_KEY) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
      signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
      body: JSON.stringify({ from, to: [to], subject, text, ...extra, ...(replyTo ? { reply_to: replyTo } : {}) }),
    });
    // 409 with a key means Resend already has an email under that key: it has been, or is being, sent.
    if (r.status === 409 && idempotencyKey) return;
    if (!r.ok) throw new Error(`Resend rejected the email (${r.status}): ${(await r.text()).slice(0, 300)}`);
    return;
  }
  if (process.env.SMTP_URL) {
    const { default: nodemailer } = await import("nodemailer");
    await within(nodemailer.createTransport(process.env.SMTP_URL).sendMail({ from, to, subject, text, ...extra, ...(replyTo ? { replyTo } : {}) }), MAIL_TIMEOUT_MS);
    return;
  }
  // On the hosted site a missing provider is a set-up mistake: fail, so the person sees "we couldn't send
  // the email" instead of waiting for a message that was only written to a table nobody reads.
  if (process.env.NODE_ENV === "production" || process.env.VERCEL) {
    if (!warned) console.error("[mail] No RESEND_API_KEY or SMTP_URL is set, so no email can be sent.");
    warned = true;
    throw new Error("No email provider is configured.");
  }
  await db.run("insert into outbox (to_email, subject, body) values (?,?,?)", to, subject, text);
  if (process.env.NODE_ENV !== "test") console.log(`\n[mail] to=${to}\n[mail] ${subject}\n${text}\n`);
}
