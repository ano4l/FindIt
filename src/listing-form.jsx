// The apartment listing form, shared by the staff console and the provider portal. Staff see a few
// extra fields (linked locator, source, featured); providers confirm they may use the photos instead.
import React, { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2, Upload } from "lucide-react";
import { AMENITIES, AVAILABILITY, PETS } from "../shared/catalog.js";
import { formatDate, daysAgo } from "./api.js";

// Resizes to at most 2,000 px and re-encodes as JPEG, so uploads stay under the server's 4 MB limit
// (Vercel caps request bodies at 4.5 MB) and location metadata embedded by phones is dropped.
export async function preparePhoto(file) {
  if (!file.type.startsWith("image/")) throw new Error("choose an image file.");
  if (file.size > 30 * 1024 * 1024) throw new Error("the original is larger than 30 MB.");
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error("this image format can't be read in this browser. Use a JPEG, PNG or WebP."); }
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale), h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // transparent PNGs get a white background
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  for (const quality of [0.85, 0.7, 0.55]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= 3.8 * 1024 * 1024) return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.jpg`, { type: "image/jpeg" });
  }
  throw new Error("the photo is still too large after resizing.");
}

export const EMPTY_PLAN = { name: "", beds: "1", baths: "1", sqft: "", rentMin: "", rentMax: "", availableFrom: "", units: "" };
export const EMPTY_PROPERTY = {
  name: "", address: "", neighborhood: "", city: "Houston", zip: "", description: "", floorPlans: [{ ...EMPTY_PLAN }], amenities: [], photos: [],
  parking: "", pets: "unknown", petDetails: "", incentives: "", leaseTerms: "", contactName: "", contactPhone: "", contactEmail: "",
  websiteUrl: "", tourUrl: "", locatorId: "", availability: "unknown", availabilityNote: "", source: "", featured: false,
};
export const untouchedPlan = (p) => p.beds === EMPTY_PLAN.beds && p.baths === EMPTY_PLAN.baths
  && ["name", "sqft", "rentMin", "rentMax", "availableFrom", "units"].every((k) => !String(p[k] ?? "").trim());
const str = (v) => (v == null ? "" : String(v));
export const toForm = (p) => ({ ...EMPTY_PROPERTY, ...p, floorPlans: p.floorPlans.map((x) => Object.fromEntries(Object.entries({ ...EMPTY_PLAN, ...x }).map(([k, v]) => [k, str(v)]))) });
// What gets sent: the starter floor-plan row is dropped if nothing was typed into it, so a listing never
// shows "1 bd · 1 ba" that nobody entered.
export const formBody = (form) => ({ ...form, floorPlans: form.floorPlans.filter((p) => !untouchedPlan(p)) });

const NEIGHBORHOODS = ["The Heights", "Montrose", "Midtown", "Downtown", "EaDo", "Museum District", "Galleria", "Rice Village", "Medical Center", "Memorial", "Energy Corridor", "The Woodlands"];

/**
 * The fields of a listing.
 * - `staff`: show the staff-only fields (linked locator, source, featured, "I checked today").
 * - `uploadPhoto(file)`: uploads a prepared photo and resolves to its URL.
 * - `waiting`: field names with a change waiting for staff review (shown as a note on that section).
 */
export function ListingFields({ form, setForm, staff = false, editing = false, locators = [], uploadPhoto, onUploading, confirmAvailability, setConfirmAvailability, waiting = [] }) {
  const [uploading, setUploading] = useState(false);
  const [photoUrl, setPhotoUrl] = useState("");
  const [photoError, setPhotoError] = useState("");
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const input = (k, label, props = {}) => <label>{label}<input value={form[k] ?? ""} onChange={(e) => set(k, e.target.value)} {...props} /></label>;
  const setPlan = (i, k, v) => set("floorPlans", form.floorPlans.map((p, n) => (n === i ? { ...p, [k]: v } : p)));
  const movePhoto = (i, d) => { const ps = [...form.photos]; [ps[i], ps[i + d]] = [ps[i + d], ps[i]]; set("photos", ps); };
  const waits = (...keys) => keys.some((k) => waiting.includes(k)) && <p className="waiting-note">A change here is waiting for FindIt review.</p>;

  async function upload(files) {
    setPhotoError(""); setUploading(true); onUploading?.(true);
    const urls = [];
    for (const file of files) {
      if (form.photos.length + urls.length >= 12) { setPhotoError("A listing can have up to 12 photos."); break; }
      try { urls.push(await uploadPhoto(await preparePhoto(file))); } catch (e) { setPhotoError(`${file.name}: ${e.message}`); }
    }
    setForm((f) => ({ ...f, photos: [...f.photos, ...urls] }));
    setUploading(false); onUploading?.(false);
  }
  const addPhotoLink = () => {
    const url = photoUrl.trim();
    if (!url.startsWith("https://")) return;
    if (form.photos.length >= 12) { setPhotoError("A listing can have up to 12 photos."); return; }
    set("photos", [...form.photos, url]); setPhotoUrl("");
  };

  return (
    <>
      <fieldset><legend>Property</legend>
        {waits("name", "address", "neighborhood", "city", "zip", "description")}
        <div className="form-grid">
          {input("name", "Property name *", { required: true, maxLength: 120 })}
          {input("address", "Street address", { maxLength: 160, placeholder: "e.g. 1800 Yale St" })}
          {input("neighborhood", "Neighborhood", { maxLength: 80, list: "listing-neighborhoods" })}
          {input("city", "City", { maxLength: 80 })}
          {input("zip", "ZIP code", { maxLength: 5, pattern: "\\d{5}", title: "5 digits" })}
          {staff && <label>Linked locator<select value={form.locatorId} onChange={(e) => set("locatorId", e.target.value)}><option value="">None</option>{locators.map((l) => <option key={l.id} value={l.id}>{l.name}{l.status !== "published" ? ` (${l.status})` : ""}</option>)}</select></label>}
        </div>
        <label>Description<textarea rows={3} maxLength={2000} value={form.description} onChange={(e) => set("description", e.target.value)} /></label>
      </fieldset>

      <fieldset><legend>Availability</legend>
        {!staff && <p className="muted small">Availability and rents you change here go live straight away.</p>}
        <div className="form-grid">
          <label>Status<select value={form.availability} onChange={(e) => set("availability", e.target.value)}>{Object.entries(AVAILABILITY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          {input("availabilityNote", "Note shown to renters", { maxLength: 300, placeholder: "e.g. Two homes left; more from March" })}
          {staff && input("source", "Where this information came from", { maxLength: 120, placeholder: "e.g. Leasing office call" })}
        </div>
        {editing && setConfirmAvailability && <label className="check"><input type="checkbox" checked={!!confirmAvailability} onChange={(e) => setConfirmAvailability(e.target.checked)} /> I checked availability today (records today as the last check even if nothing changed)</label>}
        {editing && form.availabilityCheckedAt && <p className="muted small">Last checked {formatDate(form.availabilityCheckedAt)} ({daysAgo(form.availabilityCheckedAt)}). Changing the status or note records a new check automatically.</p>}
      </fieldset>

      <fieldset><legend>Floor plans</legend>
        {waits("floorPlans")}
        <div className="plan-rows">
          <div className="plan-row plan-head" aria-hidden="true"><span>Name</span><span>Beds</span><span>Baths</span><span>Sq ft</span><span>Rent from</span><span>Rent to</span><span>Available from</span><span>Units</span><span /></div>
          {form.floorPlans.map((p, i) => (
            <div className="plan-row" key={i}>
              <input aria-label={`Plan ${i + 1} name`} value={p.name} onChange={(e) => setPlan(i, "name", e.target.value)} placeholder="A1" maxLength={60} />
              <select aria-label={`Plan ${i + 1} bedrooms`} value={p.beds} onChange={(e) => setPlan(i, "beds", e.target.value)}>{[0, 1, 2, 3, 4, 5].map((b) => <option key={b} value={b}>{b === 0 ? "Studio" : b}</option>)}</select>
              <input aria-label={`Plan ${i + 1} bathrooms`} type="number" min="0.5" max="10" step="0.5" value={p.baths} onChange={(e) => setPlan(i, "baths", e.target.value)} />
              <input aria-label={`Plan ${i + 1} square feet`} type="number" min="100" max="20000" value={p.sqft} onChange={(e) => setPlan(i, "sqft", e.target.value)} />
              <input aria-label={`Plan ${i + 1} lowest rent`} type="number" min="100" max="50000" step="1" value={p.rentMin} onChange={(e) => setPlan(i, "rentMin", e.target.value)} placeholder="$" />
              <input aria-label={`Plan ${i + 1} highest rent`} type="number" min="100" max="50000" step="1" value={p.rentMax} onChange={(e) => setPlan(i, "rentMax", e.target.value)} placeholder="$" />
              <input aria-label={`Plan ${i + 1} available from`} type="date" value={p.availableFrom} onChange={(e) => setPlan(i, "availableFrom", e.target.value)} />
              <input aria-label={`Plan ${i + 1} available units`} type="number" min="0" max="2000" value={p.units} onChange={(e) => setPlan(i, "units", e.target.value)} />
              <button type="button" className="icon-button" aria-label={`Remove plan ${i + 1}`} onClick={() => set("floorPlans", form.floorPlans.filter((_, n) => n !== i))}><Trash2 size={15} /></button>
            </div>
          ))}
        </div>
        <button type="button" className="button" onClick={() => set("floorPlans", [...form.floorPlans, { ...EMPTY_PLAN }])}><Plus size={14} /> Add floor plan</button>
        <p className="muted small">Leave rent, size, date or units blank if unknown — renters will see “Not provided”, or “Ask the property” for availability. Units “0” means none available in that plan. A row left completely empty isn’t saved.{!staff && " Changing only rents, dates or units goes live at once; adding, removing or resizing plans waits for review."}</p>
      </fieldset>

      <fieldset><legend>Photos ({form.photos.length}/12)</legend>
        {waits("photos")}
        {photoError && <p className="form-error" role="alert">{photoError}</p>}
        {form.photos.length > 0 && (
          <ul className="photo-manager">
            {form.photos.map((src, i) => (
              <li key={src + i}>
                <img src={src} alt={`Photo ${i + 1}`} />
                {i === 0 && <span className="cover-tag">Cover</span>}
                <div className="photo-tools">
                  <button type="button" disabled={i === 0} onClick={() => movePhoto(i, -1)} aria-label="Move photo earlier"><ArrowUp size={13} /></button>
                  <button type="button" disabled={i === form.photos.length - 1} onClick={() => movePhoto(i, 1)} aria-label="Move photo later"><ArrowDown size={13} /></button>
                  <button type="button" onClick={() => set("photos", form.photos.filter((_, n) => n !== i))} aria-label="Remove photo"><Trash2 size={13} /></button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="photo-add">
          <label className="button upload-button"><Upload size={14} /> {uploading ? "Uploading…" : "Upload photos"}
            <input type="file" accept="image/*" multiple disabled={uploading} onChange={(e) => { upload([...e.target.files]); e.target.value = ""; }} />
          </label>
          {/* Staff can also link to a photo that is already online. Providers upload theirs, so the picture
              staff reviewed can't be swapped for another one afterwards. */}
          {staff && <>
            <span className="muted small">or add a link:</span>
            {/* Enter adds the link instead of submitting (and closing) the whole listing form. */}
            <input type="url" placeholder="https://…" value={photoUrl} onChange={(e) => setPhotoUrl(e.target.value)} aria-label="Photo link"
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addPhotoLink(); } }} />
            <button type="button" className="button" disabled={!photoUrl.trim().startsWith("https://")} onClick={addPhotoLink}>Add link</button>
          </>}
        </div>
        {staff
          ? <p className="muted small">Only use photos you have permission to publish. Photos are resized to 2,000 px and saved as JPEG, which also removes location data from phone photos.</p>
          : <label className="check"><input type="checkbox" checked={!!form.photoRights} onChange={(e) => set("photoRights", e.target.checked)} /> I have the right to publish these photos on FindIt (required when adding photos).</label>}
      </fieldset>

      <fieldset><legend>Amenities</legend>
        {waits("amenities")}
        <div className="amenity-checks">{AMENITIES.map((a) => (
          <label key={a} className="check"><input type="checkbox" checked={form.amenities.includes(a)} onChange={(e) => set("amenities", e.target.checked ? [...form.amenities, a] : form.amenities.filter((x) => x !== a))} /> {a}</label>
        ))}</div>
      </fieldset>

      <fieldset><legend>Policies &amp; incentives</legend>
        {waits("pets", "petDetails", "parking", "leaseTerms", "incentives")}
        <div className="form-grid">
          <label>Pet policy<select value={form.pets} onChange={(e) => set("pets", e.target.value)}>{Object.entries(PETS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          {input("petDetails", "Pet details (fees, limits)", { maxLength: 300 })}
          {input("parking", "Parking", { maxLength: 300, placeholder: "e.g. Garage, one space included" })}
          {input("leaseTerms", "Lease terms", { maxLength: 120, placeholder: "e.g. 6–15 months" })}
          {input("incentives", "Current incentive", { maxLength: 300, placeholder: "e.g. 6 weeks free on 13-month leases" })}
        </div>
      </fieldset>

      <fieldset><legend>Contact &amp; tours</legend>
        {waits("contactName", "contactPhone", "contactEmail", "websiteUrl", "tourUrl")}
        <div className="form-grid">
          {input("contactName", "Contact name", { maxLength: 120 })}
          {input("contactPhone", "Phone", { type: "tel", maxLength: 40 })}
          {input("contactEmail", "Email", { type: "email", maxLength: 320 })}
          {input("websiteUrl", "Website (https)", { type: "url", maxLength: 500, pattern: "https://.+", title: "A link starting with https://", placeholder: "https://…" })}
          {input("tourUrl", "Tour booking link (https)", { type: "url", maxLength: 500, pattern: "https://.+", title: "A link starting with https://", placeholder: "https://…" })}
        </div>
        {staff && <label className="check"><input type="checkbox" checked={!!form.featured} onChange={(e) => set("featured", e.target.checked)} /> Featured (shown first in recommended results)</label>}
      </fieldset>
      <datalist id="listing-neighborhoods">{NEIGHBORHOODS.map((n) => <option key={n} value={n} />)}</datalist>
    </>
  );
}
