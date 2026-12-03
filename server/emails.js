// The text of every email FindIt sends. Each template returns { subject, text } (and later html), so the
// wording lives in one place and routes only decide who gets what.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usd = (n) => `$${Number(n).toLocaleString("en-US")}`;
const day = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });

export const emails = {
  verify: ({ name, link }) => ({
    subject: "Confirm your FindIt email address",
    text: `Hi ${name},\n\nConfirm your email to finish creating your FindIt account:\n${link}\n\nThis link works for 48 hours. If you didn't sign up, you can ignore this email.`,
  }),
  alreadyRegistered: ({ siteUrl }) => ({
    subject: "You already have a FindIt account",
    text: `Hi,\n\nSomeone tried to sign up with this email, but you already have an account. You can sign in or reset your password at ${siteUrl}.`,
  }),
  reset: ({ name, link }) => ({
    subject: "Reset your FindIt password",
    text: `Hi ${name},\n\nChoose a new password here:\n${link}\n\nThis link works for 1 hour. If you didn't ask for this, ignore this email.`,
  }),
  planStarted: ({ name, planName, siteUrl }) => ({
    subject: `Welcome to FindIt ${planName}`,
    text: `Hi ${name},\n\nThanks for joining FindIt ${planName}. Your plan is active now.\n\nSee what it includes, download receipts or update your payment details from your account:\n${siteUrl}/account/membership\n\nYour membership renews automatically each year until you cancel. You can cancel any time from that page and keep your plan until the end of the year you've paid for.`,
  }),
  // One email a run with what changed for each of the member's saved searches. `sections` is
  // [{ search, items: [{ property, reasons }] }]; at most `max` listings are listed, the rest are linked.
  alertDigest: ({ name, siteUrl, sections, max, unsubscribeAll, unsubscribeFor, oneClick, describe }) => {
    const total = sections.reduce((n, s) => n + s.items.length, 0);
    const subject = sections.length === 1
      ? `${total} ${total === 1 ? "update" : "updates"} for “${sections[0].search.name}”`
      : `${total} updates for your saved searches on FindIt`;
    let shown = 0;
    const text = [], html = [];
    for (const sec of sections) {
      const items = sec.items.slice(0, Math.max(0, max - shown));
      shown += items.length;
      const more = sec.items.length - items.length;
      const searchUrl = `${siteUrl}/apartments${sec.search.query ? `?${sec.search.query}` : ""}`;
      text.push(`\n${sec.search.name}\n${"-".repeat(Math.min(sec.search.name.length, 60))}`);
      html.push(`<h2 style="margin:28px 0 8px;font-size:17px;color:#0d2943">${esc(sec.search.name)}</h2>`);
      for (const { property: p, reasons } of items) {
        const d = describe(p);
        const url = `${siteUrl}/apartments/${encodeURIComponent(p.id)}`;
        const line = [p.neighborhood, d.rent != null ? `from ${usd(d.rent)}/mo` : "price not provided", `${d.availability}${d.checked ? ` (checked ${day(d.checked)})` : ""}`].filter(Boolean).join(" · ");
        text.push(`\n${p.name} (${reasons.join("; ")})\n${line}\n${url}`);
        html.push(`<div style="margin:0 0 14px;padding:12px 14px;border:1px solid #e3e9e7;border-radius:10px">
<div style="font-size:12px;font-weight:700;color:#0f6f6c;text-transform:uppercase;letter-spacing:.04em">${esc(reasons.join(" · "))}</div>
<a href="${esc(url)}" style="display:block;margin:4px 0 2px;font-size:16px;font-weight:700;color:#0d2943;text-decoration:none">${esc(p.name)}</a>
<div style="font-size:14px;color:#3c525c">${esc(line)}</div></div>`);
      }
      if (more > 0) {
        text.push(`\n…and ${more} more: ${searchUrl}`);
        html.push(`<p style="margin:0 0 8px"><a href="${esc(searchUrl)}" style="color:#0f6f6c">See ${more} more for this search</a></p>`);
      }
      text.push(`\nStop alerts for this search: ${unsubscribeFor(sec.search.id)}`);
      html.push(`<p style="margin:0 0 8px;font-size:13px"><a href="${esc(unsubscribeFor(sec.search.id))}" style="color:#5a6c74">Stop alerts for this search</a></p>`);
    }
    const footer = `Availability is what the property last told us, on the date shown. Always confirm with the property before you sign.\n\nManage your alerts: ${siteUrl}/account/searches\nStop all FindIt alerts: ${unsubscribeAll}`;
    return {
      subject,
      text: `Hi ${name},\n\nHere's what changed for your saved searches on FindIt.\n${text.join("\n")}\n\n${footer}`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#26404b;line-height:1.5">
<p>Hi ${esc(name)},</p><p>Here's what changed for your saved searches on FindIt.</p>${html.join("\n")}
<p style="margin-top:28px;font-size:13px;color:#5a6c74">Availability is what the property last told us, on the date shown. Always confirm with the property before you sign.</p>
<p style="font-size:13px;color:#5a6c74"><a href="${esc(siteUrl)}/account/searches" style="color:#5a6c74">Manage your alerts</a> · <a href="${esc(unsubscribeAll)}" style="color:#5a6c74">Stop all FindIt alerts</a></p></div>`,
      // One-click unsubscribe (RFC 8058), which Gmail and Yahoo expect from senders of regular email.
      headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    };
  },
  // Providers: applications (to the FindIt team), decisions and the weekly freshness reminder.
  providerApplied: ({ providerName, kind, applicant, email, role, managed, siteUrl }) => ({
    subject: `New provider application: ${providerName}`,
    text: `${applicant} <${email}> applied for a provider account.\n\nCompany or owner: ${providerName} (${kind})\nTheir role: ${role}\nProperties they manage:\n${managed}\n\nReview it in the staff console (Providers tab): ${siteUrl}/staff`,
  }),
  providerDecision: ({ name, providerName, status, note, siteUrl }) => ({
    subject: status === "approved" ? `Your FindIt provider account for ${providerName} is approved` : status === "suspended" ? `Your FindIt provider account for ${providerName} is suspended` : `Your FindIt provider application for ${providerName}`,
    text: `Hi ${name},\n\n${status === "approved"
      ? `Your provider account for ${providerName} is approved. You can now add listings, update availability and rents, and upload photos from the provider portal:\n${siteUrl}/provider`
      : status === "suspended" ? `Your provider account for ${providerName} has been suspended, so changes can't be made from the portal for now.`
      : `We weren't able to approve the provider application for ${providerName}.`}${note ? `\n\nNote from the FindIt team: ${note}` : ""}\n\nQuestions? Reply through ${siteUrl}/contact`,
  }),
  submissionDecision: ({ name, listingName, approved, note, isNew, siteUrl }) => ({
    subject: approved ? `${isNew ? "Your new listing" : "Your changes to"} ${listingName} ${isNew ? "is live" : "are live"} on FindIt` : `Your ${isNew ? "listing" : "changes to"} ${listingName} need another look`,
    text: `Hi ${name},\n\n${approved ? `The FindIt team approved ${isNew ? `your new listing ${listingName}. It's now on FindIt.` : `your changes to ${listingName}. They're now on FindIt.`}` : `The FindIt team didn't approve ${isNew ? `the new listing ${listingName}` : `your changes to ${listingName}`}.`}${note ? `\n\nNote from the FindIt team: ${note}` : ""}\n\nSee your listings: ${siteUrl}/provider`,
  }),
  claimDecision: ({ name, listingName, approved, note, siteUrl }) => ({
    subject: approved ? `You now manage ${listingName} on FindIt` : `Your request to manage ${listingName}`,
    text: `Hi ${name},\n\n${approved ? `You can now update ${listingName} from the provider portal.` : `We couldn't confirm that you manage ${listingName}.`}${note ? `\n\nNote from the FindIt team: ${note}` : ""}\n\n${siteUrl}/provider`,
  }),
  providerNudge: ({ name, providerName, listings, days, siteUrl }) => ({
    subject: `${listings.length} ${providerName} listing${listings.length === 1 ? "" : "s"} on FindIt need${listings.length === 1 ? "s" : ""} an availability check`,
    text: `Hi ${name},\n\nRenters see when availability was last confirmed. These listings haven't been confirmed in the last ${days} days:\n\n${listings.slice(0, 30).map((l) => `- ${l}`).join("\n")}${listings.length > 30 ? `\n…and ${listings.length - 30} more` : ""}\n\nUpdate them, or press "Still accurate" if nothing has changed, in the provider portal:\n${siteUrl}/provider`,
  }),
  // Sent to the FindIt team; replying goes to the person who wrote.
  contact: ({ name, email, topic, message }) => ({
    subject: `FindIt enquiry (${topic}) from ${name}`,
    text: `From: ${name} <${email}>\nTopic: ${topic}\n\n${message}`,
  }),
};
