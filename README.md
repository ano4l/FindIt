# FindIt HTX

A directory of Houston apartment locators, which is what most visitors come for, plus a rental-apartment search for renters who would rather look on their own. This is the **Milestone 1 private beta**: a React front end and a Node/Express API, hosted on **Vercel**, with **Supabase** (Postgres and photo storage) and **Resend** (email).

## Run locally

Requires Node.js 22+ and pnpm (`corepack pnpm …` works if pnpm isn't installed). No database or accounts are needed locally: the API uses PGlite, an in-process Postgres stored in `server/data/pglite`, and keeps photos in `server/data/uploads`.

```sh
pnpm install
pnpm dev:server     # API on http://localhost:3001 (creates the database, loads sample listings and locators)
pnpm dev            # React app on http://localhost:5173 (proxies /api and /uploads to the API)
```

**The first account becomes the admin** (which opens the staff console): the first to confirm its email, or simply the first to sign up while email is switched off (see *Running without email*). Everyone after that is a regular member. On a new database, register yourself before sharing the address with anyone else. `pnpm staff you@example.com 'a-long-password' "Your Name"` adds a staff account; add `--admin` to make it an admin, for example to get back in if you lose the admin login. (The first staff account on a site is always an admin.)

`pnpm grant-plan someone@example.com professional 365 "reason"` gives an account a membership plan without an online payment (Team and Enterprise customers, complimentary accounts, demos); leave out the number of days for no end date, and use `none` instead of a plan to end their granted plans.

Without `RESEND_API_KEY`, confirmation and password-reset emails are printed in the API console and listed at `/api/dev/outbox` (development only). Copy the link from there.

Set `DATABASE_URL` (and the `SUPABASE_*` variables) to run the same commands against Supabase instead.

Run the tests: `pnpm test` (in-process Postgres). `TEST_DATABASE_URL=postgres://…` runs them against an empty real Postgres instead (never a database with data you want: the tests delete rows).

Browser tests: `pnpm test:e2e` builds the site and clicks through the main journeys in a real browser (pay for a plan, hit a limit and upgrade, get an alert email and unsubscribe, share a shortlist, a provider's listing going through staff review, the assistant, the map, an ended session, and the phone layout). They run against a throwaway in-memory site with stand-ins for Stripe, Claude, email and the geocoder (`e2e/server.js`), so they need no keys and touch nothing real. The first time, either download Playwright's browser with `pnpm exec playwright install chromium`, or use a browser you already have by setting `PW_CHANNEL` to `msedge` or `chrome` (PowerShell: `$env:PW_CHANNEL='msedge'; pnpm test:e2e`).

## Deploying: Supabase + Vercel + Resend

Use **two Supabase projects**, one for production and one for staging/preview deployments, so test deployments never touch real data.

1. **Supabase** (for each project). FindIt keeps its own accounts and talks to Supabase only from the server, so it doesn't use `@supabase/supabase-js` or the *publishable* key that Supabase's framework quickstarts show.
   - *Connect* (top of the dashboard) → *Transaction pooler* connection string (port 6543), with your database password filled in → `DATABASE_URL`.
   - Project URL → `SUPABASE_URL`, and *Project Settings → API Keys* → a secret key (`sb_secret_…`) or the legacy `service_role` key → `SUPABASE_SERVICE_ROLE_KEY`. Both stay server-side.
   - Put those three in a `.env` file in the project folder (gitignored; copy the names from `.env.example`). `pnpm db:setup`, `pnpm db:seed`, `pnpm staff` and `pnpm backup` read it and print which database they're changing; `pnpm dev:server` and `pnpm test` ignore it and stay on the local database. Then:
     ```sh
     pnpm db:setup     # creates the tables (row-level security on), the public "listing-photos" bucket and the private "findit-backups" bucket
     pnpm db:seed      # optional: the 12 sample listings and 6 sample locators (staging/demo only)
     ```
     Once the site is deployed, sign up on it straight away: the first confirmed account becomes the admin (see above).
   Run `pnpm db:setup` again whenever a new file appears in `server/migrations/`.
2. **Resend** (needs a domain you own; skip it until you have one, see *Running without email*): add and verify your sending domain (DNS records), create an API key → `RESEND_API_KEY`, and set `MAIL_FROM` to an address on that domain.
3. **Stripe** (paid memberships; skip it until you're ready to take payments, see *Payments* below).
4. **Vercel**: import the repository and add the variables from `.env.example` for Production and Preview (Preview pointing at the staging Supabase project). The minimum is `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `CRON_SECRET`.
   - `CRON_SECRET` is any long random string you make up; Vercel sends it with the nightly jobs. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
   - `PUBLIC_URL` is the site's own address (for example `https://your-project.vercel.app`, no trailing slash). It is only used for the links inside emails, so it isn't needed while email is off. Leave it unset on Preview so links point at the preview itself.

### Running without email

Until an email provider is configured (`RESEND_API_KEY`, or `SMTP_URL`), the hosted site runs with email switched off:
- Signing up creates the account and signs the person in straight away; no confirmation email is sent. The first account to sign up is the admin.
- "Forgot password" can't send a link. People are pointed to the contact form, and you can set a new password for them with `pnpm set-password someone@example.com 'a-new-long-password'`.
- Contact-form messages are not emailed; they wait in the staff console's **Messages** tab (they are kept there when email is on, too).
- The staff console shows a notice so this isn't forgotten.

Add `RESEND_API_KEY` (plus `MAIL_FROM`, `CONTACT_EMAIL` and `PUBLIC_URL`) and redeploy to turn email on. Accounts created while it was off keep working and are treated as confirmed. Supabase's own email service is not a way around this: without a custom domain it only delivers to the project's team members.

### Payments (Stripe)

Members pay on Stripe's own checkout page and manage their card, receipts and cancellation in Stripe's billing portal, so card details never touch FindIt. Until `STRIPE_SECRET_KEY` is set, the Pricing page says plans start at launch, and **plan limits are off**: setting the key switches both on. Do everything in Stripe's test mode first (test keys on Preview/staging), then repeat it in live mode for Production.

1. **Plans.** Stripe → Product catalogue: one product per self-serve plan (Starter, Professional, Power User), each with a **yearly recurring price**. Give each price a **lookup key**: `findit_starter_annual`, `findit_professional_annual`, `findit_power_annual`. FindIt finds prices by lookup key, so the same code works in test and live mode and a price can be replaced without a deploy (move the lookup key to the new price). Team and Enterprise aren't sold online: staff give them with `pnpm grant-plan` and invoice from Stripe.
2. **Terms.** Settings → Business → Public details: add a Terms of service URL (`https://<your site>/terms`). Checkout asks members to accept the terms and fails without it.
3. **Billing portal.** Settings → Billing → Customer portal: allow updating the payment method, viewing invoices, cancelling *at the end of the billing period*, and switching between the three prices (prorate upgrades; apply downgrades at the end of the period).
4. **Renewals and failed payments.** Settings → Billing → Subscriptions and emails: turn on receipts, failed-payment emails and upcoming-renewal reminders; under retries, choose to **cancel the subscription** if all retries fail (the member then drops to Free; nothing they saved is deleted).
5. **Webhook.** Developers → Webhooks → Add endpoint `https://<your site>/api/billing/webhook` with these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.paid`, `invoice.payment_failed`, `invoice.finalized`, `invoice.voided`, `invoice.marked_uncollectible`. Copy its signing secret.
6. **Vercel variables:** `STRIPE_SECRET_KEY` (the secret key, `sk_test_…` on Preview, `sk_live_…` on Production) and `STRIPE_WEBHOOK_SECRET` (`whsec_…` from step 5, one per environment). Set `STRIPE_AUTOMATIC_TAX=true` only once Stripe Tax is set up (sales tax is a decision for the business and its accountant).

How it fits together: every webhook makes FindIt read the subscription or invoice fresh from Stripe and store it (tables `subscriptions` and `invoices`), so repeated or out-of-order events can't leave a wrong state. When a member returns from checkout the page asks Stripe directly too, so their plan shows at once even before the webhook arrives. A member's plan is the best of their active subscription (`active`, `trialing`, or `past_due` while Stripe retries a card) and any plan staff have granted.

Safeguards worth knowing about:
- A subscription belongs to the account that owns its Stripe customer. Ids carried in Stripe metadata are never used to decide whose it is.
- The plan comes from the price: its lookup key, then the prices FindIt has already seen (table `stripe_prices`), then `findit_plan` in the price's metadata. When you replace a price, move the lookup key to it **or** add metadata `findit_plan` = `starter`, `professional` or `power` to the new price, so members who switch to it in the portal get the right plan.
- Starting a checkout closes any other checkout the member left open, so two can't both be paid. If a member still ends up with two paid subscriptions, it is recorded once in the staff activity log ("duplicate subscription") so one can be refunded.
- Once a day (with the clean-up job) FindIt re-reads from Stripe every subscription that looks out of date, so a missed webhook corrects itself. A subscription whose paid period ended more than 7 days ago no longer counts as paid, whatever its stored status says.
- Plan limits are counted and enforced in one step, so two requests sent at the same moment can't both slip under a limit.

**Trying payments locally:** set `STRIPE_SECRET_KEY` (a test key) in the shell before `pnpm dev:server`. Returning from checkout already updates the plan; to receive webhooks too, run the Stripe CLI with `stripe listen --forward-to localhost:3001/api/billing/webhook` and set the `whsec_…` it prints as `STRIPE_WEBHOOK_SECRET`. Use Stripe's test cards (4242 4242 4242 4242) and test clocks to try renewals and failed payments.

### Email alerts

Members on a plan with alerts can turn them on for any saved search. When staff publish a listing, mark it available or coming soon, or lower its lowest rent, FindIt records a listing event. A daily job (`/api/cron/alerts`, 13:00 UTC, about 7am in Houston) sends each member one digest email covering all their searches (at most 10 listings, then "see all"), and never sends the same change twice.
- Needs email switched on (`RESEND_API_KEY`). While email is off the job is skipped and nothing is marked as sent; alerts never cover changes older than 7 days.
- Alerts only go to an address its owner has confirmed by opening a link. Accounts created while email was off haven't done that: they see a notice under Account → Searches with "Email me a confirmation link", and staff see "Address not proven" beside the account.
- Turning alerts on for a search (or resuming after a pause) starts from that moment; older changes aren't sent as a backlog. Each reason in the email is checked against the listing as it is when the email goes out, so a corrected typo or a listing since withdrawn isn't announced.
- Only one alerts run works at a time, each run stops after about 45 seconds and picks up next time (longest-waiting members first), and every email carries an idempotency key, so a retry after a failure can't send the same digest twice.
- Every alert email has a "stop alerts for this search" link, a "stop all alerts" link and one-click unsubscribe headers (`List-Unsubscribe`), which Gmail and Yahoo require. The links are signed with `LINK_SIGNING_SECRET` (any long random string; falls back to `CRON_SECRET`). On the hosted site one of the two must be set: there is no built-in key, and without one alert emails can't be made. Members can also pause all alerts under Account → Searches.
- "Instant" alerts (Power User and above) need an hourly run, which needs **Vercel Pro** (Hobby only allows daily cron jobs and rejects a deployment that asks for more). On Pro, add `{ "path": "/api/cron/alerts?frequency=instant", "schedule": "0 * * * *" }` to `crons` in `vercel.json`. Until then instant searches are included in the daily email.
- Set up SPF, DKIM (from Resend) and a DMARC record for the sending domain before alerts go to real members.

### Map

The Apartments page has a **List | Map** toggle (`?view=map`, so map searches can be shared). The map is a paid feature once plan limits are on (Starter and above). Positions come from the **US Census Bureau geocoder** (free, no key, results may be stored) whenever a listing is created or its address changes; if an address isn't found the listing simply isn't on the map, shows under staff **Quality → Not on the map**, and staff can drag its pin in the listing editor (a hand-placed pin is never overwritten). `pnpm geocode` looks up every listing that has no position yet (one a second; add `--retry` to try ones that failed). Tiles come from OpenFreeMap unless `VITE_MAP_STYLE_URL` is set. MapLibre is loaded only when the map is opened.

### Assistant

"Ask FindIt" appears for signed-in members once `ANTHROPIC_API_KEY` is set. It answers from FindIt's own published listings through two read-only tools (search, and one listing's details) on the Claude Messages API, streaming its answer; the listing cards in the chat are built from the database, not from the model's words. The system prompt covers availability (always with its checked date, never promised), no negotiation or legal advice, fair housing, and treating listing text as data. Conversations are stored on the server and deleted 7 days after the last message (the daily clean-up does this); each member has a monthly message cap from their plan (`ASSISTANT_BETA_MONTHLY_CAP`, default 30, while plan limits are off). Set a monthly spend limit in the Anthropic console as well.
- **Choosing the model:** `pnpm assistant:eval` runs 50 checks (searches, help questions, availability promises, negotiation, fair-housing and prompt-injection cases) against the sample listings, with real API calls (roughly a couple of dollars a run). Compare `--model claude-opus-5-5 --effort low` with cheaper options such as `--model claude-sonnet-5-5` or `--model claude-haiku-5-5`, then set `ASSISTANT_MODEL` and `ASSISTANT_EFFORT`. Re-run it whenever the prompt or model changes.
- The API function may run for up to 60 seconds (`vercel.json`), enough for a streamed answer.
- **Spend limits:** besides each member's monthly cap, one member can have only one answer in progress and six a minute, a message counts towards the cap as soon as Claude is called (even if the answer then fails), and the whole site stops answering for the day after `ASSISTANT_DAILY_LIMIT` messages (default 2,000; the server log says when it is hit). Set a monthly spend limit in the Anthropic console too.
- **Declined answers:** if the model declines a question, the API retries it once on a second model (the Claude API's "fallbacks" option, a beta) before FindIt gives its fixed polite answer. If the API turns the option down, FindIt carries on without it; `ASSISTANT_FALLBACK=off` switches it off.

How it runs on Vercel:
- The built React app is served from Vercel's CDN; `vercel.json` sends `/api/*` to the Express app in `api/index.js` and every other path to the app shell. Security headers and the Content-Security-Policy are set in `vercel.json`.
- Four Vercel Cron jobs, all protected by `CRON_SECRET`: daily, `/api/cron/backup` saves a copy of the data (see *Backups*), `/api/cron/prune` clears expired sessions, email links, old rate-limit records, old listing events and old share links and then re-checks out-of-date subscriptions with Stripe, and `/api/cron/alerts` sends alert emails (see *Email alerts*); weekly, `/api/cron/provider-nudge` reminds providers whose listings haven't been confirmed lately. Each run is recorded in `job_runs` and shown under Staff → System.
- Private beta: every page carries a "noindex" tag, so search engines don't list the site. When it is ready to be found publicly, set `FINDIT_ALLOW_INDEXING=true` for Production in Vercel and redeploy.
- Database connections on Vercel: a function is paused between requests, and a connection left open across a pause can be dead when it wakes (the next query then never gets an answer). So hosted connections close after 5 idle seconds, the function is kept awake just long enough for that (`waitUntil` from `@vercel/functions`), and any query with no answer in 15 seconds (`DB_QUERY_TIMEOUT_MS`) fails with "busy, try again" and fresh connections instead of hanging. Keep the Vercel function's region next to the database's: every query is a round trip between the two.
- Photos are resized in the browser (max 2,000 px, JPEG) before upload, because Vercel caps request bodies at 4.5 MB; the API checks each file is a real image and stores it in Supabase Storage.

## What Milestone 1 includes

**Website and pages**
- Home (led by the locator search and directory), Find a locator (directory) and profiles, Apartments (search) and listing pages, How it works, For owners & managers, For locators, Pricing (beta, no payments), Contact (with topics), Privacy and Terms. All pages work on phones.
- Clear loading, empty, “not provided” and error states throughout.

**Accounts**
- Sign up with email confirmation (and a way to get a fresh link if it expires or never arrives), sign in/out, forgot/reset password, change password.
- Roles: visitor, member, staff, admin. The first account to confirm its email becomes the admin; later accounts are members. Staff and admins both use the staff console.

**Locator directory** (the main part of the site)
- Search by neighborhood, city or ZIP code, specialty and language; the specialty and language choices list only what published locators offer. When nobody lists the place searched for by name, the directory says so and shows the locators who match the other choices instead of an empty page.
- Each profile: company, main area and travel radius, areas and ZIP codes served, specialties, languages, experience, typical response time, contact details, a link to their own listings, the apartments they work with on FindIt, its source and last-updated date.
- Getting in touch comes first on a profile: Email and Call buttons, or, when a profile has no contact details, “Ask FindIt to put you in touch”, which opens the contact form with the topic “Help finding a locator” and the locator named (it arrives in the staff console’s Messages).
- Apartment pages point to the linked locator, or to a locator search for the listing’s neighborhood.

**Apartment catalogue**
- Each listing: name, address, neighborhood, ZIP, description, floor plans (beds, baths, size, rent range, available-from date, units), amenities, photos, parking, pet policy, incentives, lease terms, contact details, tour link and an optional linked locator.
- Availability status (available / coming soon / waitlist / none / not confirmed), a note, **when it was last checked**, the **source**, and the last-updated date. Listings unchecked for 14 days are flagged to renters and staff.
- Missing details are labelled “Not provided” rather than hidden or guessed.

**Search**
- Location (name, neighborhood, city or ZIP, in any combination such as “Montrose, Houston” or “Houston, TX 77008”), bedrooms, bathrooms, min/max rent, move-in date, availability, pets and amenities. Bed, bath, price and move-in filters must all match the *same* floor plan.
- Sort by recommended, price (using the cheapest matching plan), recently checked or size. Paged results, removable filter chips, shareable URLs.

**Members**
- Save locators and apartments to their account (bookmark on cards and pages).
- Report a problem on any listing or locator profile (signed in or not).

**Staff console**
- Listings: add, edit, preview before publishing, publish, hide, remove; quick availability change and “Mark checked”; floor-plan editor; photo upload or https links, reorder and set the cover; “needs attention” filter (stale availability, no photos, no prices).
- Locator profiles: add, edit, publish, hide, remove.
- Reports for listings and locators: open / resolved / dismissed, hide the record from the report.
- Messages: everything sent through the contact form, with a reply-by-email link and a "dealt with" list.
- Change history per listing and an activity log of staff actions (who, what, when; only fields that actually changed).

**Foundation**
- scrypt password hashes; hashed session/reset/verify tokens that expire; httpOnly cookies; rate limits stored in the database (shared by every serverless instance); same-origin header check on writes; security headers and CSP.
- Row-level security is enabled on every table with no policies, so Supabase's public API keys can't read any data; the API connects directly as the database owner.
- Numbered SQL migrations in `server/migrations/`, tracked in `schema_migrations`.
- Backups: see below.

## Milestone 2 so far

The plan is in [`docs/milestone-2-plan.md`](docs/milestone-2-plan.md). Phase 1 (foundations) adds:

- **Membership plans** in `shared/plans.js`: Free plus the five proposed annual plans, with draft prices and limits that the client still has to confirm. A member's plan is the best of the plans staff have granted them (`pnpm grant-plan`), otherwise Free; Stripe subscriptions join this in Phase 2.
- **Plan limits switch on with payments.** Until `STRIPE_SECRET_KEY` is set, nobody is limited, so beta members aren't held back before they can upgrade. Once it is set, going over a limit returns "upgrade required" (HTTP 402) with the limit and the plans that allow more. Today only saved places (favourites) are limited; later features add their own limits. Staff and admin accounts are never limited, and hitting a limit never deletes anything.
- **Paid memberships (Phase 2)** through Stripe Checkout and the Stripe billing portal (see *Payments*): a five-plan Pricing page with a comparison table, "Choose a plan" carried through sign-up and email confirmation to payment, renewal and cancellation dates and receipts under Membership, a banner on every page while a renewal payment is failing, and a welcome email when a plan starts.
- **Account dashboard** at `/account` with Overview, Saved, Searches, Shortlists, Recently viewed, Membership and Settings sections.
- **Member tools (Phase 3):** "Save this search" on the Apartments page (named from the filters, with "N new or updated since you last looked"); recently viewed listings (the latest 50); shortlists with a private note and a note to share per listing, reordering, and **share links** (`/s/<link>`) that work without an account for 7, 30 or 90 days, can include the shared notes, count views and can be turned off. Only a hash of each link is stored, so a link is shown once when it is made. Listings staff hide drop out of share links. Members can **delete their account** in Settings; a paid membership is cancelled in Stripe first. After a downgrade, saved searches and shortlists over the new limit stay but become read-only.
- **Admin role** and **suspended accounts** (a suspended account can't sign in and its sessions stop working; staff tools for this arrive in Phase 6). Sign-in times are recorded.
- **Provider accounts (Phase 5):** owners and management companies apply at `/providers/apply` (from "For owners & managers"); staff approve or turn them down in the staff console's **Providers** tab, and can later suspend them or mark them *trusted*. Approved providers use the **provider portal** at `/provider`: their listings with a quick availability switch and "Still accurate", the full listing form (shared with the staff console), photo uploads (with a "right to publish" tick), adding new listings, and asking to manage a listing already on FindIt. **Review policy:** availability and rent changes go live at once; new listings and other changes wait in the staff **Review** tab, which shows each change field by field (now vs proposed) and warns if the listing changed since. Approving applies it through the same checks, history and alerts as a staff edit. A provider can only see and change its own listings. Providers get an email on each decision and a weekly reminder (`/api/cron/provider-nudge`, Mondays) about listings not confirmed in 14 days.
- **Staff tools (Phase 6):** new staff console tabs. **Members:** search accounts, see plan, subscription, sign-ins and usage; suspend or reactivate, sign out everywhere; admins give or end plans (with a reason and optional end date) and change roles (never their own, never the last admin). **Quality:** possible duplicate listings (same address and ZIP, or same name and ZIP) with "not a duplicate", listings reported twice or more, provider listings not confirmed lately. **Business** (admins only): members by plan, subscriptions, revenue by month from Stripe invoices, alert emails sent, provider numbers. **System:** whether email, payments, storage and secrets are set up, the last payment webhook, and the last run of each scheduled job. The Listings tab gains bulk "mark checked" and "hide"; reports gain a staff note.
- The API is split into modules under `server/routes/`; email wording lives in `server/emails.js`, and the mailer can send HTML and extra headers (needed for alert emails).

## Backups

- **Every night** (08:00 UTC) the site saves a compressed copy of its data — accounts, granted plans, subscriptions and invoices, listings, locators, favourites, reports, contact messages and the staff activity log — to the private `findit-backups` bucket in Supabase Storage. Files are named `findit-day-01.json.gz` to `findit-day-31.json.gz` after the day of the month, so each night replaces last month's file and roughly the last 30 days are always there. This works on every Supabase plan and needs `CRON_SECRET` to be set in Vercel. (Vercel only runs cron jobs on the Production deployment.)
- **On demand:** `pnpm backup` writes the same export to `server/backups/` on your computer, e.g. before a risky change.
- **Restoring:** download a file from the bucket (Supabase → Storage → findit-backups), point `.env` at an empty database, run `pnpm db:setup`, then `pnpm restore path/to/findit-day-17.json.gz`. It refuses to run against a database that already has data.
- A backup made before the admin role existed (before migration `003`) restores its staff as plain staff with no admin. After restoring one, run `pnpm staff you@example.com 'a-long-password' --admin`.
- Backup files contain email addresses and password hashes: keep them private. Photos live in the `listing-photos` bucket and aren't part of the backup. Paid Supabase plans also take their own daily database backups.

## Sample content

The 12 apartment listings and 6 locator profiles are fictional and labelled “Sample listing” / “Sample profile” everywhere. Listing photos are illustrations in `public/assets/properties/`. Replace them with real, approved listings (and permission to use the details and photos) before showing the site publicly; staff can hide or remove samples from the console. `pnpm db:seed` only adds them to an empty database.

## Known limits

- Automated tests cover the API (`pnpm test`) and the main journeys in a browser (`pnpm test:e2e`). The browser tests run on your computer; CI doesn't run them yet.
- Search (filters, sorting and paging) runs in the database (`server/search.js`) and loads only the page being shown. Words typed into the search box are matched by reading the name and address of each published listing, which is fine for thousands of listings; add a text index before tens of thousands. `server/search.test.js` checks the database search against the in-memory one (still used for alert matching) on hundreds of random filter combinations, so change the two together.
- Signing in is limited per address (30 tries in 15 minutes) as well as per connection, so someone hammering one account can lock its owner out for up to 15 minutes. That is the accepted trade-off against password guessing.
- A provider's photos must be uploaded to FindIt (links to pictures elsewhere are refused, because the picture could be swapped after review); staff can still use links.
- `pnpm staff`, `pnpm grant-plan` and the other scripts refuse to run against a hosted database whose structure is behind the code (run `pnpm db:setup` first), rather than changing it as a side effect.
- Free Supabase projects pause after a period of inactivity; use a paid plan for anything client-facing.
- CI (`.github/workflows/ci.yml`) runs the API tests and the build on every pull request.
- Launch steps (accounts, keys, policies, content, go-live) are in [`docs/launch-checklist.md`](docs/launch-checklist.md); support how-tos in [`docs/runbook.md`](docs/runbook.md).
- `pnpm samples:remove --yes` takes the sample listings and locators off a site before launch.
