// Finding a listing's position on the map from its address.
//
// Uses the US Census Bureau geocoder: free, no key, US addresses only, and (unlike Google or Mapbox's
// temporary geocoding) its results may be stored. A failed lookup never blocks saving a listing: the
// listing just shows as "not on the map" until staff place its pin by hand.
const CENSUS = "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";

// "1800 block of Yale St" isn't a real address; "1800 Yale St" is close enough for a map pin.
export const lookupAddress = ({ address, city, zip }) => {
  const street = String(address || "").replace(/\bblock of\b/i, " ").replace(/\s+/g, " ").trim();
  return street ? `${street}, ${city || "Houston"}, TX ${zip || ""}`.trim() : "";
};

// Rough box around Texas: anything outside it is a wrong match (or a wrong pin).
export const inTexas = (lat, lng) => lat >= 25.5 && lat <= 36.6 && lng >= -106.7 && lng <= -93.4;

export async function censusGeocode(oneLine, { timeoutMs = 4000 } = {}) {
  const url = `${CENSUS}?${new URLSearchParams({ address: oneLine, benchmark: "Public_AR_Current", format: "json" })}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`Census geocoder answered ${r.status}`);
  const match = (await r.json())?.result?.addressMatches?.[0];
  const lat = match?.coordinates?.y, lng = match?.coordinates?.x;
  return Number.isFinite(lat) && Number.isFinite(lng) && inTexas(lat, lng) ? { lat, lng } : null;
}

// Looks up a listing's position if its address is new or changed and staff haven't placed it by hand.
// `before` is the stored row before the change (null for a new listing).
export async function locateListing(db, before, after, geocoder = censusGeocode) {
  if (!after || after.geo_source === "manual") return null;
  const query = lookupAddress(after);
  const changed = !before || lookupAddress(before) !== query || (after.lat == null && !after.geocoded_at);
  if (!changed) return null;
  if (!query) {
    await db.run("update properties set lat = null, lng = null, geo_source = null, geocoded_at = now() where id = ? and coalesce(geo_source, '') != 'manual'", after.id);
    return null;
  }
  let found = null;
  try { found = await geocoder(query); }
  catch (e) {
    // The lookup itself failed (time-out, server error): any old position is for the old address, so it
    // goes, but nothing is recorded as "looked up", so the next save or `pnpm geocode` tries again.
    console.warn(`[geocode] ${after.id}: ${e.message}`);
    await db.run("update properties set lat = null, lng = null, geo_source = null, geocoded_at = null where id = ? and coalesce(geo_source, '') != 'manual'", after.id);
    return null;
  }
  await db.run(`update properties set lat = ?, lng = ?, geo_source = ?, geocoded_at = now() where id = ? and coalesce(geo_source, '') != 'manual'`,
    found?.lat ?? null, found?.lng ?? null, found ? "census" : null, after.id);
  return found;
}
