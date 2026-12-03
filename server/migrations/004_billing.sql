-- Milestone 2, Phase 2: paid memberships through Stripe.
--
-- Stripe is the record of who has paid. These tables are FindIt's copy, refreshed from Stripe on every
-- webhook (and when a member returns from checkout), so the site can work out a member's plan without
-- asking Stripe on every page.

-- The member's Stripe customer, created the first time they start a checkout.
alter table users add column stripe_customer_id text unique;

-- One row per Stripe subscription (a member who cancels and later subscribes again has two).
-- `plan` comes from the Stripe price's lookup key (findit_<plan>_annual).
create table subscriptions (
  id text primary key,                       -- Stripe subscription id (sub_…)
  user_id integer not null references users(id) on delete cascade,
  plan text not null,
  status text not null,                      -- Stripe's status: active, trialing, past_due, canceled, unpaid, …
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  cancel_at timestamptz,
  canceled_at timestamptz,
  ended_at timestamptz,
  welcomed_at timestamptz,                   -- when the welcome email went out (sent once)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index subscriptions_user_idx on subscriptions(user_id);
alter table subscriptions enable row level security;

-- Webhook events already handled, so a resent event is not processed twice. Cleared after 90 days.
create table stripe_events (
  id text primary key,                       -- Stripe event id (evt_…)
  type text not null,
  received_at timestamptz not null default now()
);
alter table stripe_events enable row level security;

-- Invoices, for the payment history and the business totals staff see. Amounts are in cents.
create table invoices (
  id text primary key,                       -- Stripe invoice id (in_…)
  user_id integer references users(id) on delete set null,
  subscription_id text,
  amount_paid integer not null default 0,
  amount_due integer not null default 0,
  currency text not null default 'usd',
  status text not null default '',
  paid_at timestamptz,
  hosted_invoice_url text not null default '',
  created_at timestamptz not null default now()
);
create index invoices_user_idx on invoices(user_id);
create index invoices_paid_idx on invoices(paid_at);
alter table invoices enable row level security;
