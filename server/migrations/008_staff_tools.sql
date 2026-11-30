-- Milestone 2, Phase 6: staff tools.

-- Staff's own follow-up note on a report ("called the leasing office, waiting to hear back").
alter table reports add column staff_note text not null default '';

-- Pairs of listings that look alike but staff have confirmed are different properties, so they stop
-- showing up as possible duplicates. The ids are stored in alphabetical order.
create table duplicate_dismissals (
  property_a text not null references properties(id) on delete cascade,
  property_b text not null references properties(id) on delete cascade,
  dismissed_by integer references users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (property_a, property_b),
  check (property_a < property_b)
);
alter table duplicate_dismissals enable row level security;
