// Writing listings and locator profiles, shared by the staff tools and the provider portal so both go
// through exactly the same checks, history and alert events.
import { newToken } from "./security.js";
import { HttpError, bad, NOW } from "./http.js";
import { PHOTO_TYPES } from "./storage.js";
import { imageType } from "./listings.js";

// Vercel functions accept request bodies up to 4.5 MB; the site shrinks photos before upload.
export const MAX_UPLOAD = 4 * 1024 * 1024;

export function createStore(db, storage) {
  const slug = (s, fallback) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || fallback;
  return {
    // A readable id from the name ("montrose-gardens"), with a short random ending if it's taken.
    uniqueId: async (table, name, fallback) => {
      let id = slug(name, fallback);
      while (await db.get(`select 1 from ${table} where id = ?`, id)) id = `${slug(name, fallback)}-${newToken().slice(0, 4).toLowerCase()}`;
      return id;
    },
    // Column names come from the parse* functions, never from the request.
    insertRow: (table, id, data, status, userId) => {
      const cols = Object.keys(data);
      const values = cols.map((c) => (data[c] === NOW ? "now()" : "?"));
      return db.run(`insert into ${table} (id, ${cols.join(",")}, status, updated_by) values (?, ${values.join(",")}, ?, ?)`,
        id, ...cols.filter((c) => data[c] !== NOW).map((c) => data[c]), status, userId);
    },
    updateRow: (table, id, data, userId) => {
      const cols = Object.keys(data);
      if (!cols.length) return null;
      return db.run(`update ${table} set ${cols.map((c) => `${c} = ${data[c] === NOW ? "now()" : "?"}`).join(",")}, updated_at = now(), updated_by = ? where id = ?`,
        ...cols.filter((c) => data[c] !== NOW).map((c) => data[c]), userId, id);
    },
    // Keeps only the columns whose value actually differs from the stored row.
    changedOnly: (existing, data) => Object.fromEntries(Object.entries(data).filter(([c, v]) => (existing[c] ?? null) !== (v ?? null))),
    fieldNames: (cols) => cols.map((c) => c.replace(/_/g, " ")).join(", "),
    // Whether a photo address is a file uploaded to FindIt's own storage (not a link to another site).
    isUploaded: (url) => (storage.ownsUrl ? storage.ownsUrl(String(url)) : /^\/uploads\/[\w.-]+$/.test(String(url))),
    // Stores an uploaded photo (JPEG, PNG or WebP, checked by its content, not its name) and returns its URL.
    savePhoto: async (body) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.alloc(0);
      const ext = imageType(buf);
      if (!ext) throw bad("Upload a JPEG, PNG or WebP image under 4 MB.");
      const name = `${newToken().slice(0, 24)}.${ext}`;
      try { return { name, url: await storage.put(name, buf, PHOTO_TYPES[ext]) }; }
      catch (e) { console.error(e); throw new HttpError(e.status || 502, e.status ? e.message : "The photo couldn't be stored. Please try again."); }
    },
  };
}
