-- Fixes from the Milestone 2 review (docs/m2-review.md).

-- Whether the person has proved they own the address, by opening a confirmation or reset link. While the
-- site runs without email, accounts work without confirming (email_verified is set so they can sign in),
-- but nobody has proved anything: alert emails and provider vetting look at this column instead.
alter table users add column email_proven boolean not null default false;

-- Which plan each Stripe price is for, remembered the first time the price is seen with its lookup key.
-- A price that is later replaced (its lookup key moved to a new price) is still recognised for the
-- members who keep paying it.
create table stripe_prices (
  price_id text primary key,
  plan text not null,
  seen_at timestamptz not null default now()
);
alter table stripe_prices enable row level security;

-- Assistant messages per day across the whole site, for a daily ceiling on spend.
create table assistant_daily (
  day date primary key,
  messages integer not null default 0
);
alter table assistant_daily enable row level security;

-- The prompt, tools and model a stored assistant conversation was started with. A conversation is only
-- continued while they are unchanged; otherwise it starts afresh (see PROMPT_VERSION in server/assistant.js).
alter table assistant_conversations add column prompt_version text not null default '';
