-- Milestone 2, Phase 7: the FindIt assistant.

-- Conversations are kept on the server (not in the browser) because the model's turns, including its
-- thinking blocks, must be sent back exactly as they were returned. `messages` is the full API history;
-- `display` is what the chat panel shows (text and listing cards). Deleted 7 days after the last message.
create table assistant_conversations (
  id text primary key,
  user_id integer not null references users(id) on delete cascade,
  messages text not null default '[]',
  display text not null default '[]',
  turns integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days'
);
create index assistant_conversations_user_idx on assistant_conversations(user_id, updated_at desc);
create index assistant_conversations_expires_idx on assistant_conversations(expires_at);
alter table assistant_conversations enable row level security;

-- Messages and tokens per member per month: the monthly cap, and the cost staff see.
create table assistant_usage (
  user_id integer not null references users(id) on delete cascade,
  month text not null,                         -- 'YYYY-MM'
  messages integer not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  primary key (user_id, month)
);
alter table assistant_usage enable row level security;
