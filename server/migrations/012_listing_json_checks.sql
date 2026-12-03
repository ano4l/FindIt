-- Search now reads floor plans and amenities inside the database (server/search.js), so one listing with
-- broken JSON in those columns would break search for everyone. The site has always written valid JSON
-- arrays here; this makes the database insist on it.

-- True when the text is a JSON array.
create or replace function findit_json_array(value text) returns boolean
language plpgsql immutable as $$
begin
  return jsonb_typeof(value::jsonb) = 'array';
exception when others then
  return false;
end
$$;

-- Repair anything that isn't (none is expected), then add the checks.
update properties set floor_plans = '[]' where not findit_json_array(floor_plans);
update properties set amenities = '[]' where not findit_json_array(amenities);
update properties set photos = '[]' where not findit_json_array(photos);

alter table properties add constraint properties_floor_plans_json check (findit_json_array(floor_plans));
alter table properties add constraint properties_amenities_json check (findit_json_array(amenities));
alter table properties add constraint properties_photos_json check (findit_json_array(photos));
