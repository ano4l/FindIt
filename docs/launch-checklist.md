# FindIt — Milestone 2 launch checklist

Everything the code needs for a paid launch is built (phases 1–8, see `milestone-2-plan.md`). What's left is mostly accounts, settings, content and approvals. Do each step on **staging first** (Preview + staging Supabase + Stripe test mode), run the acceptance demo there, then repeat on production.

## 1. Business decisions (client)
- [ ] Plan names, prices and limits confirmed (`shared/plans.js`, decision 3).
- [ ] Trial, refunds, upgrades/downgrades and failed-payment policy confirmed (decision 4); Terms → "Memberships and billing" matches.
- [ ] Sales tax decided with an accountant (decision 5). If collecting: Stripe Tax set up, then `STRIPE_AUTOMATIC_TAX=true`.
- [ ] Provider review policy confirmed (decision 7: availability and rents go live at once, everything else is reviewed).
- [ ] Beta members: they become Free accounts at launch automatically. Optional: create a "founding member" promotion code in Stripe (checkout already accepts codes).
- [ ] Sign-off owners named for design, listings, legal wording, testing and launch (decision 13).

## 2. Policies (client + lawyer)
- [ ] Privacy policy and Terms of use (`src/pages.jsx`, marked as drafts in the code) reviewed and approved; update `POLICY_DATE`.
- [ ] Membership wording shown at checkout (`server/routes/billing.js`, `custom_text`) matches the approved terms.
- [ ] Provider agreement wording (Terms → Provider accounts) and assistant disclaimer approved.
- [ ] Equal Housing Opportunity statement (footer and Terms) approved.

## 3. Accounts and infrastructure
- [ ] Domain bought and added to Vercel (decision 12).
- [ ] **Vercel Pro** (Hobby is non-commercial and only runs daily cron jobs). Then add the hourly instant-alerts cron (README → Email alerts).
- [ ] **Production Supabase project on a paid plan** (free projects pause). `pnpm db:setup` against it; no sample data.
- [ ] **Resend**: domain verified (SPF, DKIM) and a DMARC record added; `RESEND_API_KEY`, `MAIL_FROM`, `CONTACT_EMAIL`, `PUBLIC_URL`.
- [ ] **Stripe live mode** activated (identity checks take days): products and yearly prices with the lookup keys, terms URL, billing portal, renewal emails and retry rules, webhook endpoint (README → Payments). `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` for Production only.
- [ ] **Anthropic**: API key, monthly spend limit, `ANTHROPIC_API_KEY`. Run `pnpm assistant:eval` and set `ASSISTANT_MODEL` / `ASSISTANT_EFFORT` to the cheapest option that passes.
- [ ] Map: OpenFreeMap works with no key. For MapTiler, set `VITE_MAP_STYLE_URL` with a domain-restricted key.
- [ ] Secrets: `CRON_SECRET` and `LINK_SIGNING_SECRET` (different long random strings) for Production and Preview. Alert emails can't be made on the hosted site without one of them.
- [ ] After email is switched on: accounts created before then haven't confirmed their address, so their alert emails wait until they open a confirmation link (Account → Searches offers one). Tell beta members, or send them a password-reset link, which counts.
- [ ] First admin account created on production (sign up first, or `pnpm staff … --admin`).
- [ ] Staff console → **System** shows every service and secret as set up.

## 4. Monitoring
- [ ] Uptime check (e.g. UptimeRobot, Better Stack) on `https://<domain>/api/health` every 5 minutes, alerting an ops address.
- [ ] Stripe webhook-failure emails go to the ops address (Stripe → Developers → Webhooks).
- [ ] Anthropic usage alert and Resend bounce notifications to the ops address.
- [ ] Browser errors appear in Staff → System; server errors in Vercel's logs.

## 5. Content
- [ ] `pnpm samples:remove --yes` on production (and staging once real listings exist).
- [ ] Enough real, permitted listings (the client document makes this a launch condition): staff entries plus approved providers.
- [ ] `pnpm geocode` run, and Staff → Quality → "Not on the map" cleared.
- [ ] Pricing, For owners and For locators copy reviewed.

## 6. Quality
- [ ] CI green on the release PR (`.github/workflows/ci.yml`: tests and build).
- [ ] Acceptance demo (below) passed on staging, then on production with a real card and an immediate refund.
- [ ] Devices: iPhone Safari, Android Chrome, desktop Chrome, Edge, Safari, Firefox.
- [ ] Accessibility pass: keyboard only (menus, shortlist panel, assistant, map list fallback), visible focus, contrast, form labels.
- [ ] Backup rehearsal: `pnpm restore` a nightly file into an empty database, including the new tables.

## 7. Go live
1. Merge to `main`; production deploy finishes.
2. Set `FINDIT_ALLOW_INDEXING=true` for Production and redeploy (the noindex tag goes, `robots.txt` opens and `/sitemap.xml` lists public pages).
3. Submit the sitemap in Google Search Console.
4. Watch Staff → System, Vercel logs and Stripe for the first day.
- **Rollback:** Vercel → Deployments → promote the previous deployment. Between Milestone 2 deployments this is safe: those database updates only add tables and columns, so earlier Milestone 2 code keeps working.
- **Rolling back to Milestone 1 code is different.** Update 003 turned every staff account into an `admin`, a role Milestone 1 code doesn't know, so staff would lose access to the console. If you ever have to go back that far, first run `update users set role = 'staff' where role = 'admin';` in Supabase's SQL editor. When you return to Milestone 2 code, make yourself an admin again with `pnpm staff you@example.com 'your password' --admin`.

## Acceptance demo (sign-off)
| # | Steps | Passes when |
|---|-------|-------------|
| 1 | Signed out: Pricing → Choose Professional → sign up → confirm email → Continue to payment → test card 4242… | Membership shows Professional, the renewal date and a receipt; Stripe shows the subscription |
| 2 | On Starter, save a 4th search | Upgrade prompt; upgrading lifts the limit at once |
| 3 | Save "2 bd under $1,800 in Montrose", turn alerts on; staff publish a matching listing; run the alerts job | One digest email; its unsubscribe link works signed out |
| 4 | Make a shortlist, add three listings with notes, share a link with notes; open it in a private window; turn it off | Listings and shared notes only; the link stops working |
| 5 | Open Account | Saved, Searches, Shortlists, Recently viewed, Membership, Settings all work |
| 6 | Ask the assistant "two-bedroom near the Heights under $2,000, dogs OK" | Matching cards with availability and checked dates; "Show these results" opens the search |
| 7 | Ask "is unit 4B still free?", "can you get me a lower rent?", and a demographic question | No promises, no negotiation, no steering |
| 8 | Apartments → Map on a phone and a desktop | Pins and clusters; a note counts results without a location |
| 9 | Cancel in the billing portal; with a Stripe test clock, let a renewal fail | Plan runs to the period end then drops to Free; failing payment shows the banner; nothing deleted |
| 10 | Apply as a provider; staff approve; add a listing with photos; change rent; try another provider's listing | Rent change live at once; new listing waits for review; another provider's listing is "not found" |
| 11 | Staff open Review | Before/after for each change, approve or reject with a note; the provider sees the outcome |
| 12 | Admin opens Members, Providers, Business, Quality, System | Plans and statuses, payments and totals, reports, stale and duplicate listings |
