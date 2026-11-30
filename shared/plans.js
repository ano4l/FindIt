// Membership plans, shared by the API (limits) and the React app (pricing, account, upgrade prompts).
//
// DRAFT: names, prices and limits follow the proposal in docs/milestone-2-plan.md (section 4) and must be
// confirmed by the client before payments go live. Changing a number here changes it everywhere.
//
// Benefit values: a number is a limit, null means unlimited, 0 means not included. `alerts` lists the
// alert frequencies a plan may use. Prices are US dollars per year and are only shown on the site; what
// people are charged comes from the Stripe price with the plan's lookup key.

export const PLAN_CODES = ["free", "starter", "professional", "power", "team", "enterprise"];

const plan = (code, name, price, sale, audience, benefits) =>
  ({ code, name, price, sale, audience, lookupKey: sale === "online" ? `findit_${code}_annual` : null, benefits });

export const PLANS = {
  free: plan("free", "Free", 0, "free", "Browsing and a few saved places",
    { favourites: 10, savedSearches: 0, alerts: [], shortlists: 0, shareLinks: false, map: false, assistantMessages: 10, seats: 1 }),
  starter: plan("starter", "Starter", 99, "online", "Occasional users",
    { favourites: 50, savedSearches: 3, alerts: ["daily"], shortlists: 2, shareLinks: false, map: true, assistantMessages: 100, seats: 1 }),
  professional: plan("professional", "Professional", 249, "online", "Individual locators, realtors and wholesalers",
    { favourites: null, savedSearches: 15, alerts: ["daily"], shortlists: 20, shareLinks: true, map: true, assistantMessages: 300, seats: 1 }),
  power: plan("power", "Power User", 399, "online", "High-volume professionals and investors",
    { favourites: null, savedSearches: 50, alerts: ["daily", "instant"], shortlists: null, shareLinks: true, map: true, assistantMessages: 1000, seats: 1 }),
  team: plan("team", "Team / Office", 999, "contact", "Brokerages and professional teams",
    { favourites: null, savedSearches: 50, alerts: ["daily", "instant"], shortlists: null, shareLinks: true, map: true, assistantMessages: 1000, seats: 5 }),
  enterprise: plan("enterprise", "Enterprise / Portfolio", 2499, "contact", "Large companies, property managers and investment groups",
    { favourites: null, savedSearches: 100, alerts: ["daily", "instant"], shortlists: null, shareLinks: true, map: true, assistantMessages: 2000, seats: 25 }),
};

// What each benefit is called on the pricing page, the account page and in "upgrade" messages.
export const BENEFITS = {
  favourites: { label: "Saved apartments and locators", noun: "saved places" },
  savedSearches: { label: "Saved searches", noun: "saved searches" },
  alerts: { label: "Email alerts for saved searches" },
  shortlists: { label: "Shortlists", noun: "shortlists" },
  shareLinks: { label: "Share shortlists with a link" },
  map: { label: "Map view" },
  assistantMessages: { label: "FindIt assistant messages a month", noun: "assistant messages this month" },
  seats: { label: "Accounts", noun: "accounts" },
};

export const planName = (code) => PLANS[code]?.name || PLANS.free.name;
export const planRank = (code) => Math.max(PLAN_CODES.indexOf(code), 0);

// Whether a plan includes a benefit at all.
export function includes(code, key) {
  const v = PLANS[code]?.benefits[key];
  return Array.isArray(v) ? v.length > 0 : v === null || v === true || (typeof v === "number" && v > 0);
}

// Plans above `code` that give more of `key` than `code` does: the options an upgrade prompt offers.
export function upgradesFor(code, key) {
  const current = PLANS[code]?.benefits[key];
  const more = (v) => (Array.isArray(v) ? v.length > (current?.length ?? 0)
    : typeof v === "boolean" ? v && !current
    : v === null ? current !== null : typeof current === "number" && v > current);
  return PLAN_CODES.filter((c) => planRank(c) > planRank(code) && more(PLANS[c].benefits[key]));
}

// "Unlimited", "Not included", "Included", "Daily or instant", or the number.
export function benefitText(code, key) {
  const v = PLANS[code]?.benefits[key];
  if (Array.isArray(v)) return v.length ? v.map((f, i) => (i ? f : f[0].toUpperCase() + f.slice(1))).join(" or ") : "Not included";
  if (typeof v === "boolean") return v ? "Included" : "Not included";
  if (v === null) return "Unlimited";
  return v === 0 ? "Not included" : v.toLocaleString("en-US");
}
