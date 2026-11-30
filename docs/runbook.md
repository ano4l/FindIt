# FindIt — staff runbook

Short answers for common support jobs. "Console" means the staff console at `/staff`.

**A member wants a refund.** Refunds happen in Stripe: Console → Members → open the member → "Open in Stripe" (admins) → the payment → Refund. To end their plan as well, cancel the subscription in Stripe (immediately). FindIt updates itself from Stripe's webhook.

**Give someone a plan without payment** (Team/Enterprise customers, complimentary accounts, demos). Admins: Console → Members → open the member → "Give plan" with a reason and, if it should end, a number of days. Or on the command line: `pnpm grant-plan someone@example.com team 365 "invoice 1042"`. End it with "End" (or `pnpm grant-plan someone@example.com none`). For a Team plan, give the plan to each person's account (up to the plan's seats).

**A member wants to cancel.** They can do it themselves: Account → Membership → Manage billing. Their plan lasts to the end of the paid year. To cancel for them, use the Stripe dashboard.

**A payment keeps failing.** The member sees a banner and Stripe retries. If retries run out, Stripe cancels and the member drops to Free (nothing is deleted).

**Suspend an account** (abuse, chargeback, spam). Console → Members → open → Suspend. They're signed out at once and can't sign in. Reactivate the same way. Staff accounts can only be suspended by an admin.

**Someone is locked out.** With email on, they use "Forgot password". With email off: `pnpm set-password someone@example.com 'a-new-long-password'`, then tell them through a channel you trust. "Sign out everywhere" on their member page ends all their sessions.

**A provider disputes a listing, or two providers claim the same property.** Console → Review shows requests to manage listings. Check with the owner before approving. To move a listing to another provider, ask the current one to confirm, then change `provider_id` (or remove it and let the right provider claim it). Suspending a provider stops their changes; their listings stay up until you hide them.

**A photo or content takedown request.** Hide the listing at once (Listings → Hide), then edit it to remove the photo or text and publish again. Note what happened in the report's staff note or the listing history.

**A listing looks wrong.** Reports arrive in Console → Reports. Fix it, or hide it, then resolve the report. Console → Quality shows listings reported twice or more, possible duplicates and listings not on the map.

**Alerts didn't go out.** Console → System shows the last run of each job. A failed run shows its error; Vercel's function logs have more. Alerts are skipped while email is off.

**Restore a backup.** Download a file from Supabase → Storage → `findit-backups`, point `.env` at an empty database, `pnpm db:setup`, then `pnpm restore path/to/findit-day-17.json.gz` (README → Backups). Photos aren't in the backup; they stay in the `listing-photos` bucket.

**Rotate a secret** (a key may have leaked). Make a new key at the provider (Stripe, Resend, Anthropic, Supabase), put it in Vercel → Settings → Environment Variables, redeploy, then delete the old key. Changing `LINK_SIGNING_SECRET` makes old unsubscribe links stop working (new emails carry new ones).

**The site is down.** Check Vercel's status and deployments (roll back by promoting the previous deployment), then Supabase's status. `/api/health` answers when the database is reachable.
