# Milestone 2 review: findings and what was done

Four independent reviews of the Milestone 2 code (commit `6a8bc5b`) were run on 2026-12-02/03: security and access control, payments/plans/alerts/data, providers/staff tools/map/assistant, and front-end logic and accessibility. This is the combined list. **Status** is updated as each is dealt with: `fixed`, `todo`, or `noted` (left as is, with the reason).

Nothing was found that lets one account read or change another account's data, and no member-to-staff or staff-to-admin escalation.

## Payments, plans and data (B)
| # | Sev | Finding | Status |
|---|-----|---------|--------|
| B1 | High | A Stripe subscription whose customer no account owns was attached to the account whose id was in the subscription's metadata (wrong account after a restore, or with a shared Stripe test account) | fixed |
| B2 | Med | After a price is replaced by moving its lookup key, members who changed plan in the portal fell back to the plan they first bought | fixed |
| B3 | Med | Two checkouts started and both paid gave one member two subscriptions | fixed |
| B4 | Med | A subscription row stayed "paid" for ever if a webhook was missed; a stale row blocked account deletion; two events handled at once could store the older state | fixed |
| B5 | Med | Alert digests could be sent twice (overlapping runs, or a failure between sending and recording) | fixed |
| B6 | Med | Migration 003 isn't reversible by rolling back code (Milestone 1 code doesn't know `admin`); `pnpm grant-plan` and `pnpm staff` applied pending migrations | fixed |
| B7 | Med | The alerts job had no time budget and no mail timeout | fixed |
| B8 | Med | A new listing hidden when the job ran and published again later was never announced | fixed |
| B9 | Low | Alert reasons could be stale (a corrected price typo, availability since withdrawn); price drops only tracked on the cheapest plan | fixed |
| B10 | Low | Turning alerts on for an old search, or resuming after a pause, sent up to 7 days of backlog | fixed |
| B11 | Low | Plan limits were check-then-insert, so simultaneous requests could pass them | fixed |
| B12 | Low | Backups left out assistant usage, recently viewed, listing events and alert deliveries | fixed |

## Providers, staff tools, map, assistant (A)
| # | Sev | Finding | Status |
|---|-----|---------|--------|
| A1 | High | Staff approval applied whatever the submission held at click time, including changes the provider saved after staff opened it | fixed |
| A2 | Med | Putting a waiting field back to its live value didn't remove it from the waiting change | fixed |
| A3 | Med | A waiting change outlived "trusted" or a later live edit and could overwrite newer live values (including older rents) | fixed |
| A4 | Med | Two approvals of the same new-listing submission created two listings | fixed |
| A5 | Med | A reply cut off mid tool call was stored without its tool result, breaking the conversation for good; stored thinking blocks may be rejected after the prompt changes | fixed |
| A6 | Med | A failed first message left the browser with a conversation id the server didn't have | fixed |
| A7 | Med | The assistant's monthly cap was checked before the turn and counted only after success; failed turns recorded no usage; no overall time limit | fixed |
| A8 | Med | Business totals counted staff plans as members; staff's usage counts included hidden listings | fixed |
| A9 | Low | The "listing changed since this was sent" warning was wrong in both directions | fixed |
| A10 | Low | Assistant turns could end with no text after five tool rounds; invalid filter values were silently ignored | fixed |
| A11 | Low | A geocoder error was recorded as "address not found" and never retried | fixed |
| A12 | Low | The last-admin guard blocked demoting a suspended admin; plain staff could sign admins out | fixed |

## Security (S)
| # | Sev | Finding | Status |
|---|-----|---------|--------|
| S1 | Med | Sign-in rate limits were per URL spelling, so `/api/auth/LOGIN` or a trailing slash got a fresh allowance (predates M2) | fixed |
| S2 | Med | Assistant spend wasn't bounded: cap raced, per-IP limit only, free accounts each get a beta allowance | fixed |
| S3 | Med | Accounts made while email is off count as email-confirmed; staff vet providers on that address and alerts would go to it | fixed |
| S4 | Low | Unsubscribe links fell back to a built-in signing key if neither secret was set | fixed |
| S5 | Low | Provider photos could be links to any https host (the image can be swapped after review) | fixed |
| S6 | Low | Share-link tokens (`/s/<token>`) ended up in the browser-error log (also FE3) | fixed |
| S7 | Low | Plain staff could sign any account out, including admins (also A12) | fixed |
| S8 | Low | A suspended provider could apply again under a new name | fixed |
| S9 | Low | A provider could ask to manage a hidden listing | fixed |
| S10 | Low | The paid map's pin positions were included in the free list results | fixed |
| S11 | Low | A second sign-up replaces an unconfirmed account's password (predates M2, a deliberate M1 trade-off) | noted |
| S12 | Low | Responses reveal which addresses have accounts while email is off; `/forgot` timing (predates M2) | noted |

## Front end (FE)
| # | Sev | Finding | Status |
|---|-----|---------|--------|
| FE1 | High | "New conversation" while an answer streamed crashed the page | fixed |
| FE2 | Med | After a failed first answer every retry said "That conversation has ended" (also A6) | fixed |
| FE3 | Med | Share-link tokens sent to the error log (also S6) | fixed |
| FE4 | Med | Approve, Create shortlist and Create link could be fired twice | fixed |
| FE5 | Med | On phones the assistant panel hid the page it had just opened, and its button covered "Schedule a tour" | fixed |
| FE6 | Med | A stream that ended badly left "Searching…" for ever; nothing was aborted on leaving | fixed |
| FE7 | Med | The assistant and shortlist panels didn't manage keyboard focus; streaming text was re-announced | fixed |
| FE8 | Med | Returning from checkout could leave a stale plan; buttons stuck after browser Back from Stripe | fixed |
| FE9 | Med | An ended session was only handled by the bookmark button; "Sign out everywhere" on yourself broke the console | fixed |
| FE10 | Low | The chosen plan was dropped at several points (sign-in redirect, resend confirmation, existing subscribers) | fixed |
| FE11 | Low | Failed loads left dead ends in the provider portal and the newer staff tabs | fixed |
| FE12 | Low | A map failure (no WebGL) took down the whole page | fixed |
| FE13 | Low | "Log out" reported success when the request failed (predates M2) | fixed |
| FE14 | Low | "Save notes" kept coming back after saving a note that ended in a space | fixed |
| FE15 | Low | Router gaps: `#section` links, trailing slashes, malformed addresses | fixed |

## How the fixes are checked

- **API tests** (`pnpm test`, 83 tests): each finding in sections B, A and S has a test that fails without its fix. Most are in `server/review-fixes.test.js`; the rest were added to `alerts.test.js`, `providers.test.js` and `map-assistant.test.js`.
- **Browser tests** (`pnpm test:e2e`, 9 journeys): the acceptance demo's journeys, plus an ended session and an unconfirmed address. They caught one more gap while being written (the "session has ended" message wasn't shown on the sign-in screen), which is fixed.
- **Database:** migration `012` makes the database insist that floor plans and amenities are valid JSON (search now reads them in SQL); migration `013` adds `users.email_proven`, `stripe_prices`, `assistant_daily` and `assistant_conversations.prompt_version`. Both are applied by `pnpm db:setup`.

## Things to know when deploying these fixes

- **Existing accounts haven't "proven" their address.** Every account made while email was off starts with `email_proven = false`. Nothing changes for them until email is switched on; from then, alert emails wait until the member opens a confirmation link (Account → Searches offers one, and a password-reset link counts too). Staff see "Address not proven" on such accounts and on provider applications from them.
- **Reviewing a provider's change now says which version you saw.** If the provider saves again while the review is open, Approve is refused and the list reloads with the newer version.
- **Provider photos must be uploaded.** Links to pictures on other sites are refused for providers (staff can still use them).
- **Setup scripts no longer change the database as a side effect.** `pnpm staff` and `pnpm grant-plan` stop with a message if the hosted database is behind the code; run `pnpm db:setup` first.
- **New optional settings:** `ASSISTANT_DAILY_LIMIT` and `ASSISTANT_FALLBACK` (`.env.example`). `LINK_SIGNING_SECRET` or `CRON_SECRET` is now required on the hosted site for alert emails.
- **Stripe:** when replacing a price, move its lookup key or add `findit_plan` to the new price's metadata (README → Payments).

## Left as they are

- **S11, S12** predate Milestone 2 and are deliberate trade-offs while the site runs without email; both go away once email is on.
- **Sign-in limit per address** (30 tries in 15 minutes): someone hammering one address can lock its owner out for up to 15 minutes. Accepted, as the alternative is unlimited password guessing from many connections.
- **Instant alerts** still need an hourly job, which needs Vercel Pro (README → Email alerts).
