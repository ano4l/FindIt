// pnpm samples:remove: before launch, takes the fictional sample listings and locator profiles (source
// "Sample data") off the site. They're marked "removed", like removing them in the staff console, so
// nothing that refers to them breaks. Add --yes to do it; without it, it only says what it would remove.
import { openScriptDb } from "./cli.js";

const yes = process.argv.includes("--yes");
const db = await openScriptDb();
const listings = await db.all("select id, name, status from properties where source = 'Sample data' and status != 'removed' order by id");
const locators = await db.all("select id, name, status from locators where source = 'Sample data' and status != 'removed' order by id");
for (const r of listings) console.log(`listing  ${r.id} (${r.status})`);
for (const r of locators) console.log(`locator  ${r.id} (${r.status})`);
if (!listings.length && !locators.length) console.log("No sample listings or locators left.");
else if (!yes) console.log(`\nWould remove ${listings.length} sample listings and ${locators.length} sample locator profiles. Run again with --yes to do it.`);
else {
  await db.transaction(async (tx) => {
    await tx.run("update properties set status = 'removed', updated_at = now() where source = 'Sample data' and status != 'removed'");
    await tx.run("update properties set locator_id = null where locator_id in (select id from locators where source = 'Sample data')");
    await tx.run("update locators set status = 'removed', updated_at = now() where source = 'Sample data' and status != 'removed'");
    await tx.run("insert into audit_log (user_id, action, target_type, target_id, detail) values (null, 'removed', 'property', 'samples', ?)",
      `Removed ${listings.length} sample listings and ${locators.length} sample locators (pnpm samples:remove)`);
  });
  console.log(`Removed ${listings.length} sample listings and ${locators.length} sample locator profiles.`);
}
await db.close();
