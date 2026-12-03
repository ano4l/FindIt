// Thin client for the FindIt API. Same-origin; the session lives in an httpOnly cookie.
async function call(method, path, body, { raw } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: { "Content-Type": raw ? raw.type : "application/json", "X-Requested-With": "findit" },
      body: raw ? raw : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const e = new Error("Can't reach FindIt right now. Check your connection and try again.");
    e.offline = true;
    throw e;
  }
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const e = new Error(data.error || "Something went wrong. Please try again.");
    e.status = res.status;
    e.code = data.code;
    e.data = data; // e.g. the limit and the plans that allow more, for "upgrade required"
    // The session has ended (it expired, or the account was signed out somewhere else). The app listens
    // for this and shows the visitor as signed out, whichever page noticed first.
    if (res.status === 401 && data.code === "auth_required") window.dispatchEvent(new CustomEvent("findit:signed-out"));
    throw e;
  }
  return data;
}
// Adds a query string when there is one. (URLSearchParams.size is missing in Safari before 17, so this
// checks the text instead; otherwise filters would silently be dropped on older iPhones.)
export const withQuery = (path, params) => { const s = params.toString(); return s ? `${path}?${s}` : path; };
const q = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== "") p.set(k, v);
  return withQuery("", p);
};
const id = encodeURIComponent;

export const api = {
  me: () => call("GET", "/auth/me"),
  signup: (b) => call("POST", "/auth/signup", b),
  login: (b) => call("POST", "/auth/login", b),
  changePassword: (b) => call("POST", "/auth/password", b),
  contact: (b) => call("POST", "/contact", b),
  logout: () => call("POST", "/auth/logout", {}),
  verify: (token) => call("POST", "/auth/verify", { token }),
  resend: (email, next) => call("POST", "/auth/resend", { email, next }),
  confirmEmail: () => call("POST", "/account/confirm-email", {}),
  forgot: (email) => call("POST", "/auth/forgot", { email }),
  reset: (token, password) => call("POST", "/auth/reset", { token, password }),

  properties: (params) => call("GET", `/properties${q(params)}`),
  property: (pid) => call("GET", `/properties/${id(pid)}`),
  reportProperty: (pid, b) => call("POST", `/properties/${id(pid)}/report`, b),
  locators: (params) => call("GET", `/locators${q(params)}`),
  locator: (lid) => call("GET", `/locators/${id(lid)}`),
  report: (lid, b) => call("POST", `/locators/${id(lid)}/report`, b),

  account: () => call("GET", "/account"),
  deleteAccount: (password) => call("POST", "/account/delete", { password }),
  searches: {
    list: () => call("GET", "/saved-searches"),
    create: (query, name) => call("POST", "/saved-searches", { query, name }),
    update: (sid, b) => call("PATCH", `/saved-searches/${sid}`, b),
    opened: (sid) => call("POST", `/saved-searches/${sid}/opened`, {}),
    remove: (sid) => call("DELETE", `/saved-searches/${sid}`),
  },
  recent: { list: () => call("GET", "/recent"), clear: () => call("DELETE", "/recent") },
  shortlists: {
    list: () => call("GET", "/shortlists"),
    create: (name) => call("POST", "/shortlists", { name }),
    get: (sid) => call("GET", `/shortlists/${sid}`),
    rename: (sid, name) => call("PATCH", `/shortlists/${sid}`, { name }),
    remove: (sid) => call("DELETE", `/shortlists/${sid}`),
    saveItem: (sid, pid, b) => call("PUT", `/shortlists/${sid}/items/${id(pid)}`, b),
    removeItem: (sid, pid) => call("DELETE", `/shortlists/${sid}/items/${id(pid)}`),
    order: (sid, propertyIds) => call("POST", `/shortlists/${sid}/order`, { propertyIds }),
    share: (sid, b) => call("POST", `/shortlists/${sid}/links`, b),
    revoke: (sid, linkId) => call("DELETE", `/shortlists/${sid}/links/${linkId}`),
  },
  assistant: {
    get: () => call("GET", "/assistant"),
    forget: (cid) => call("DELETE", `/assistant/conversations/${id(cid)}`),
  },
  alertsPaused: (paused) => call("PATCH", "/account/alerts", { paused }),
  unsubscribe: {
    info: (token) => call("GET", `/email/unsubscribe?token=${id(token)}`),
    confirm: (token, scope) => call("POST", "/email/unsubscribe", { token, scope }),
  },
  provider: {
    apply: (b) => call("POST", "/providers/apply", b),
    get: () => call("GET", "/provider"),
    listing: (pid) => call("GET", `/provider/listings/${id(pid)}`),
    create: (b) => call("POST", "/provider/listings", b),
    update: (pid, b) => call("PUT", `/provider/listings/${id(pid)}`, b),
    confirm: (pid) => call("POST", `/provider/listings/${id(pid)}/confirm`, {}),
    upload: (file) => call("POST", "/provider/uploads", undefined, { raw: file }),
    withdraw: (sid) => call("POST", `/provider/submissions/${sid}/withdraw`, {}),
    claimable: (text) => call("GET", `/provider/claimable${q({ q: text })}`),
    claim: (b) => call("POST", "/provider/claims", b),
  },
  shared: (token) => call("GET", `/shared/${id(token)}`),
  billing: {
    checkout: (plan) => call("POST", "/billing/checkout", { plan }),
    confirm: (sessionId) => call("POST", "/billing/checkout/confirm", { sessionId }),
    portal: () => call("POST", "/billing/portal", {}),
  },
  favourites: () => call("GET", "/favourites"),
  save: (kind, fid) => call("PUT", `/favourites/${kind}/${id(fid)}`, {}),
  unsave: (kind, fid) => call("DELETE", `/favourites/${kind}/${id(fid)}`),

  admin: {
    summary: () => call("GET", "/admin/summary"),
    activity: () => call("GET", "/admin/activity"),
    locators: () => call("GET", "/admin/locators"),
    create: (b) => call("POST", "/admin/locators", b),
    update: (lid, b) => call("PUT", `/admin/locators/${id(lid)}`, b),
    setStatus: (lid, status) => call("POST", `/admin/locators/${id(lid)}/status`, { status }),
    properties: () => call("GET", "/admin/properties"),
    property: (pid) => call("GET", `/admin/properties/${id(pid)}`),
    createProperty: (b) => call("POST", "/admin/properties", b),
    updateProperty: (pid, b) => call("PUT", `/admin/properties/${id(pid)}`, b),
    setPropertyStatus: (pid, status) => call("POST", `/admin/properties/${id(pid)}/status`, { status }),
    setAvailability: (pid, availability, note) => call("POST", `/admin/properties/${id(pid)}/availability`, { availability, note }),
    upload: (file) => call("POST", "/admin/uploads", undefined, { raw: file }),
    reports: (status = "open") => call("GET", `/admin/reports?status=${status}`),
    setReport: (rid, status) => call("POST", `/admin/reports/${rid}`, { status }),
    messages: (status = "open") => call("GET", `/admin/messages?status=${status}`),
    setMessage: (mid, handled) => call("POST", `/admin/messages/${mid}`, { handled }),
    members: (text, page) => call("GET", `/admin/members${q({ q: text, page })}`),
    member: (mid) => call("GET", `/admin/members/${mid}`),
    grantPlan: (mid, b) => call("POST", `/admin/members/${mid}/grants`, b),
    revokeGrant: (mid, gid) => call("POST", `/admin/members/${mid}/grants/${gid}/revoke`, {}),
    setMemberStatus: (mid, status) => call("POST", `/admin/members/${mid}/status`, { status }),
    signOutMember: (mid) => call("POST", `/admin/members/${mid}/sign-out`, {}),
    setMemberRole: (mid, role) => call("POST", `/admin/members/${mid}/role`, { role }),
    business: () => call("GET", "/admin/business"),
    quality: () => call("GET", "/admin/quality"),
    dismissDuplicate: (a, b) => call("POST", "/admin/duplicates/dismiss", { a, b }),
    bulk: (ids, action) => call("POST", "/admin/properties/bulk", { ids, action }),
    reportNote: (rid, note) => call("POST", `/admin/reports/${rid}/note`, { note }),
    health: () => call("GET", "/admin/health"),
    clientErrors: () => call("GET", "/admin/client-errors"),
    setLocation: (pid, b) => call("POST", `/admin/properties/${id(pid)}/location`, b),
    providers: (status) => call("GET", `/admin/providers${q({ status })}`),
    updateProvider: (pid, b) => call("POST", `/admin/providers/${pid}`, b),
    submissions: (status) => call("GET", `/admin/submissions${q({ status })}`),
    reviewSubmission: (sid, b) => call("POST", `/admin/submissions/${sid}`, b),
    claims: (status) => call("GET", `/admin/claims${q({ status })}`),
    reviewClaim: (cid, b) => call("POST", `/admin/claims/${cid}`, b),
  },
};

export const formatDate = (iso) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Unknown";
// Floor plan dates are calendar days (YYYY-MM-DD), so format them without a timezone shift.
export const formatDay = (day) =>
  day ? new Date(`${day}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
export const daysAgo = (iso) => {
  if (!iso) return null;
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
};
