// pnpm geocode: finds map positions for listings that don't have one yet (for example listings added
// before the map existed). Pins staff placed by hand are left alone. One lookup a second, to be polite to
// the free Census geocoder. Safe to run again: listings already looked up are skipped unless you add --retry.
import { openScriptDb } from "./cli.js";
import { locateListing } from "./geocode.js";

const retry = process.argv.includes("--retry");
const db = await openScriptDb();
const rows = await db.all(`select * from properties where status != 'removed' and lat is null and coalesce(geo_source, '') != 'manual'
  ${retry ? "" : "and geocoded_at is null"} order by id`);
let found = 0;
for (const row of rows) {
  const r = await locateListing(db, null, { ...row, geocoded_at: null });
  console.log(`${r ? "placed   " : "not found"}  ${row.id}`);
  if (r) found++;
  await new Promise((done) => setTimeout(done, 1000));
}
console.log(`Done: ${found} of ${rows.length} listing${rows.length === 1 ? "" : "s"} placed on the map.`);
await db.close();
