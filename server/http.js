// Small helpers shared by every route module: errors, input cleaning and validation.

export const DAY = 86400000;
export const iso = (ms) => new Date(Date.now() + ms).toISOString();
export const nowIso = () => new Date().toISOString();
// Marks a column to be set to the database clock (now()) in insert/update helpers.
export const NOW = Symbol("now");

// `extra` is merged into the JSON error body, e.g. the limit and plan for an "upgrade required" answer.
export class HttpError extends Error {
  constructor(status, message, code, extra) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
export const bad = (msg, code) => new HttpError(400, msg, code);
export const notFound = (msg) => new HttpError(404, msg);

export const j = (v, fallback = []) => { try { return JSON.parse(v); } catch { return fallback; } };
export const clean = (v, max) => String(v ?? "").trim().slice(0, max);
export const list = (v, max = 20, len = 60) =>
  (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => clean(x, len)).filter(Boolean).slice(0, max);

export const emailOk = (e) => {
  if (typeof e !== "string" || e.length > 254) return false;
  const parts = e.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (!/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local)) return false;
  const labels = domain.split(".");
  return labels.length >= 2 && labels.every((label) => label.length > 0 && label.length <= 63 && /^[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?$/i.test(label)) && /^[A-Z]{2,}$/i.test(labels.at(-1));
};
// A path on this site to return to after signing in or confirming an email ("" if it isn't one).
export const safePath = (p) => (typeof p === "string" && p.length <= 300 && /^\/(?![/\\])\S*$/.test(p) ? p : "");
export const urlOk = (u, allowRelative = false) => {
  if (!u) return true;
  if (allowRelative && /^\/(assets|uploads)\/[\w./-]+$/.test(u) && !u.includes("..")) return true;
  try { return new URL(u).protocol === "https:"; } catch { return false; }
};
export const passwordProblem = (p) =>
  typeof p !== "string" || p.length < 12 || !/[a-z]/.test(p) || !/[A-Z]/.test(p) || !/\d/.test(p) || !/[^A-Za-z0-9]/.test(p)
    ? "Use at least 12 characters with uppercase and lowercase letters, a number, and a symbol."
  : p.length > 200 ? "That password is too long." : null;
