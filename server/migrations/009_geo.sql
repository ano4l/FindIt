-- Milestone 2, Phase 7: map browsing. Each listing's position, found from its address with the US Census
-- Bureau geocoder (free, and its results may be stored), or placed by hand by staff.
alter table properties add column lat double precision;
alter table properties add column lng double precision;
alter table properties add column geocoded_at timestamptz;   -- when the address was last looked up (even if not found)
alter table properties add column geo_source text check (geo_source in ('census', 'manual'));
create index properties_geo_idx on properties(status) where lat is not null;
