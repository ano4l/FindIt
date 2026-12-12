// The main journeys through FindIt, clicked through in a real browser. They follow the Milestone 2
// acceptance demo (docs/launch-checklist.md): pay for a plan, hit a limit and upgrade, save a search and
// get an alert, share a shortlist, run a provider through review, ask the assistant, and use the map.
import { test, expect, request as playwrightRequest } from "@playwright/test";

const H = { "x-requested-with": "findit" };
const PASSWORD = "E2e-Member-Pass1!";
let n = 0;
const uniqueEmail = (who) => `${who}-${Date.now()}-${++n}@e2e.test`;

// The newest email to an address whose subject matches, from the development outbox.
async function mail(request, to, subject) {
  for (let i = 0; i < 20; i++) {
    const { mail: all } = await (await request.get("/api/dev/outbox")).json();
    const found = all.find((m) => m.to_email === to && subject.test(m.subject));
    if (found) return found;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No email to ${to} matching ${subject}`);
}
// A request context signed in as the admin, for setting things up quickly.
async function adminApi(baseURL) {
  const api = await playwrightRequest.newContext({ baseURL, extraHTTPHeaders: H });
  expect((await api.post("/api/auth/login", { data: { email: "admin@e2e.test", password: "AdminPass1!Long" } })).ok()).toBeTruthy();
  return api;
}
// Creates a confirmed member and signs this browser in as them. `plan` gives them that plan (as staff would).
async function signInNewMember(page, baseURL, { name = "Morgan Member", plan = null } = {}) {
  const email = uniqueEmail(name.split(" ")[0].toLowerCase());
  const api = page.request;
  expect((await api.post("/api/auth/signup", { headers: H, data: { name, email, password: PASSWORD } })).ok()).toBeTruthy();
  const token = (await mail(api, email, /Confirm your FindIt email/)).body.match(/verify-email\?token=([^&\s]+)/)[1];
  await api.post("/api/auth/verify", { headers: H, data: { token } });
  expect((await api.post("/api/auth/login", { headers: H, data: { email, password: PASSWORD } })).ok()).toBeTruthy();
  if (plan) {
    const admin = await adminApi(baseURL);
    const { members } = await (await admin.get(`/api/admin/members?q=${encodeURIComponent(email)}`)).json();
    expect((await admin.post(`/api/admin/members/${members[0].id}/grants`, { data: { plan, reason: "Browser test" } })).ok()).toBeTruthy();
    await admin.dispose();
  }
  return email;
}

test.beforeEach(async ({ request }) => { await request.post("/__e2e/reset-limits"); });

test("choose a plan, sign up, confirm the email, pay, and see the plan with its receipt", async ({ page }) => {
  const email = uniqueEmail("payer");
  await page.goto("/pricing");
  await page.getByRole("link", { name: /Choose Professional/ }).click();
  await expect(page).toHaveURL(/\/signup\?next=/);
  await page.getByLabel("Full name").fill("Pat Payer");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();

  const link = (await mail(page.request, email, /Confirm your FindIt email/)).body.match(/http\S+verify-email\S+/)[0];
  await page.goto(link);
  await expect(page.getByText(/Your email is confirmed/)).toBeVisible();
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();

  // Straight on to the plan they picked, then to (stand-in) Stripe and back.
  await expect(page).toHaveURL(/\/account\/membership\?plan=professional/);
  await expect(page.getByRole("heading", { name: /Professional · \$249\/year/ })).toBeVisible();
  await page.getByRole("button", { name: /Continue to payment/ }).click();
  await expect(page.getByText(/Payment received\. Welcome to Professional/)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Professional", exact: true })).toBeVisible();
  await expect(page.getByText(/Professional renews automatically on/)).toBeVisible();
  await expect(page.getByText("$249.00")).toBeVisible();
  await expect(page.getByRole("button", { name: /Manage billing/ })).toBeVisible();
  expect((await mail(page.request, email, /Welcome to FindIt Professional/)).body).toContain("/account/membership");
});

test("a plan limit offers an upgrade, and upgrading lifts it; then an alert email arrives and can be stopped", async ({ page, baseURL, browser }) => {
  const email = await signInNewMember(page, baseURL, { name: "Lee Limit" });
  await page.goto("/apartments?beds=2");
  await page.getByRole("button", { name: "Save this search" }).click();
  await expect(page.getByText(/The Free plan doesn.t include saved searches/)).toBeVisible();

  // Upgrade from the prompt, pay, and the same action now works.
  await page.getByRole("link", { name: "Upgrade", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Starter · \$99\/year/ })).toBeVisible();
  await page.getByRole("button", { name: /Continue to payment/ }).click();
  await expect(page.getByText(/Payment received\. Welcome to Starter/)).toBeVisible();
  await page.goto("/apartments?beds=2");
  await page.getByRole("button", { name: "Save this search" }).click();
  await expect(page.getByText("Search saved")).toBeVisible();

  // Turn alerts on for it.
  await page.goto("/account/searches");
  await expect(page.getByText("2 bd", { exact: true })).toBeVisible();
  await page.getByLabel("Email alerts").check();
  await expect(page.getByText(/Alert emails are on/)).toBeVisible();

  // Staff publish a matching listing; the daily job runs; one digest arrives.
  const admin = await adminApi(baseURL);
  const name = `Alert Arms ${Date.now()}`;
  const made = await admin.post("/api/admin/properties", { data: { name, neighborhood: "Montrose", zip: "77006", availability: "available", publish: true, source: "Browser test",
    floorPlans: [{ name: "B1", beds: 2, baths: 2, rentMin: 1700, rentMax: 1800, units: 2 }] } });
  expect(made.ok()).toBeTruthy();
  const ran = await (await admin.get("/api/cron/alerts", { headers: { authorization: "Bearer e2e-cron-secret" } })).json();
  expect(ran.emails).toBeGreaterThanOrEqual(1);
  const digest = await mail(page.request, email, /update for/);
  expect(digest.body).toContain(name);
  expect(digest.body).toContain("New on FindIt");
  await admin.dispose();

  // The unsubscribe link works without signing in, and only acts when the button is pressed.
  const stop = digest.body.match(/Stop alerts for this search: (\S+)/)[1];
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(stop);
  await expect(visitor.getByText(/Stop emails about new and updated listings/)).toBeVisible();
  await visitor.getByRole("button", { name: "Stop alerts for this search" }).click();
  await expect(visitor.getByText(/are off/)).toBeVisible();
  await visitor.context().close();
  await page.reload();
  await expect(page.getByLabel("Email alerts")).not.toBeChecked();
});

test("add to a shortlist, write a note, share a link that works signed out, then turn it off", async ({ page, baseURL, browser }) => {
  await signInNewMember(page, baseURL, { name: "Sasha Sharer", plan: "professional" });
  page.on("dialog", (d) => d.accept());
  await page.goto("/apartments/montrose-gardens");
  await page.getByRole("button", { name: "Add to shortlist" }).click();
  await page.getByLabel("New shortlist name").fill("The Garcia family");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("button", { name: "In 1 shortlist" })).toBeVisible();

  // The same button on a search result card.
  await page.goto("/apartments?q=heights");
  await page.getByRole("button", { name: /Add to shortlist: Yale Street Lofts/ }).click();
  await page.getByRole("dialog").getByLabel("The Garcia family").check();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto("/account/shortlists");
  await page.getByRole("link", { name: /The Garcia family/ }).click();
  await expect(page.getByRole("link", { name: "Montrose Gardens" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Yale Street Lofts" })).toBeVisible();
  await page.getByLabel(/Private note/).first().fill("Commission agreed at 50%");
  await page.getByLabel(/Note to share/).first().fill("Great light, close to the park");
  await page.getByRole("button", { name: "Save notes" }).first().click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await page.getByLabel("Include my notes to share").check();
  await page.getByRole("button", { name: "Create link" }).click();
  const url = await page.locator("#share-url").inputValue();
  expect(url).toMatch(/\/s\/[\w-]{30,}$/);

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(url);
  await expect(visitor.getByRole("heading", { name: "The Garcia family" })).toBeVisible();
  await expect(visitor.getByText(/Sasha shared 2 apartments with you/)).toBeVisible();
  await expect(visitor.getByText("Great light, close to the park")).toBeVisible();
  await expect(visitor.getByText("Commission agreed")).toHaveCount(0);

  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText(/Turned off/)).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: /This link isn.t working/ })).toBeVisible();
  await visitor.context().close();
});

test("a provider applies, staff approve, the provider adds a listing, staff review it, and it goes public", async ({ page, baseURL, browser }) => {
  await signInNewMember(page, baseURL, { name: "Priya Provider" });
  const company = `Bayou Homes ${Date.now()}`;
  const listing = `Bayou Court ${Date.now()}`;
  await page.goto("/for-owners");
  await page.getByRole("link", { name: /Apply for a provider account/ }).click();
  await page.getByLabel("Company or owner name").fill(company);
  await page.getByLabel("Your role").fill("Leasing manager");
  await page.getByLabel("Which properties do you manage?").fill("Bayou Court, 100 Bayou St");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: /Send application/ }).click();
  await expect(page.getByText(/Thanks for applying/)).toBeVisible();

  // Staff approve the application in the console.
  const staff = await (await browser.newContext()).newPage();
  staff.on("dialog", (d) => d.accept());
  await staff.request.post("/api/auth/login", { headers: H, data: { email: "admin@e2e.test", password: "AdminPass1!Long" } });
  await staff.goto("/staff");
  await staff.getByRole("tab", { name: /Providers/ }).click();
  const application = staff.locator(".review-card", { hasText: company });
  await application.getByRole("button", { name: "Approve" }).click();
  await expect(staff.getByText(/Provider approved/)).toBeVisible();

  // The provider adds a listing; it waits for review.
  await page.reload();
  await page.getByRole("link", { name: "Add a listing" }).click();
  await page.getByLabel("Property name *").fill(listing);
  await page.getByLabel("Neighborhood").fill("Montrose");
  await page.getByLabel("ZIP code").fill("77006");
  await page.getByLabel("Plan 1 lowest rent").fill("1500");
  await page.getByLabel("Plan 1 highest rent").fill("1650");
  await page.getByRole("button", { name: "Send for review" }).click();
  await expect(page.getByText(/was sent to FindIt for review/)).toBeVisible();
  expect((await (await page.request.get(`/api/properties?q=${encodeURIComponent(listing)}`)).json()).total).toBe(0);

  // Staff see what's proposed and approve it.
  await staff.getByRole("tab", { name: /Review/ }).click();
  const change = staff.locator(".review-card", { hasText: listing });
  await expect(change.getByText("New listing")).toBeVisible();
  await change.getByRole("button", { name: "Approve" }).click();
  await expect(staff.getByText(/Change approved and applied/)).toBeVisible();
  await staff.context().close();

  // It's public, with the provider as its source; an availability change by the provider is live at once.
  await page.goto(`/apartments?q=${encodeURIComponent(listing)}`);
  await page.getByRole("link", { name: listing, exact: true }).first().click();
  await expect(page.getByRole("heading", { name: listing })).toBeVisible();
  await expect(page.getByText(`Provider: ${company}`)).toBeVisible();
  await page.goto("/provider");
  await page.getByLabel(`Availability for ${listing}`).selectOption("coming_soon");
  await expect.poll(async () => (await (await page.request.get(`/api/properties?q=${encodeURIComponent(listing)}`)).json()).properties[0]?.availability).toBe("coming_soon");
});

test("the assistant answers with listing cards from FindIt, and the map shows pins for members whose plan includes it", async ({ page, baseURL }) => {
  await signInNewMember(page, baseURL, { name: "Ari Asker", plan: "starter" });
  await page.goto("/");
  await page.getByRole("button", { name: "Ask FindIt" }).click();
  const panel = page.getByRole("dialog", { name: "Ask FindIt" });
  await panel.getByLabel("Your question").fill("Anything in Montrose?");
  await panel.getByLabel("Your question").press("Enter");
  await expect(panel.getByText(/I found \d+ on FindIt/).first()).toBeVisible();
  await expect(panel.getByRole("link", { name: /Montrose Gardens/ })).toBeVisible();
  await expect(panel.getByText(/checked/).first()).toBeVisible();
  await panel.getByRole("button", { name: /Show (these|all \d+) results/ }).click();
  await expect(page).toHaveURL(/\/apartments\?q=montrose/);

  await page.getByRole("button", { name: "Close the assistant" }).click();
  await page.getByRole("button", { name: "Map" }).click();
  await expect(page).toHaveURL(/view=map/);
  await expect(page.getByText(/\d+ of \d+ apartments? shown on the map/)).toBeVisible();
});

test("the map is a paid feature: a Free member is offered an upgrade instead", async ({ page, baseURL }) => {
  await signInNewMember(page, baseURL, { name: "Frankie Free" });
  await page.goto("/apartments?view=map");
  await expect(page.getByText(/The Free plan doesn.t include map view/)).toBeVisible();
  await page.getByRole("button", { name: "List" }).click();
  await expect(page.getByText(/\d+ apartments found/)).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });
  test("pages fit the screen and the main controls are reachable", async ({ page }) => {
    for (const path of ["/", "/pricing", "/apartments", "/apartments/montrose-gardens", "/for-owners", "/terms"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      expect(scroll, `${path} scrolls sideways`).toBeLessThanOrEqual(client);
    }
    await page.goto("/apartments");
    await page.getByRole("button", { name: /Filters/ }).click();
    await expect(page.getByRole("group", { name: "Bedrooms" })).toBeVisible();
  });
});

test("a session that has ended sends the member to sign in again, and back to where they were", async ({ page, baseURL, context }) => {
  const email = await signInNewMember(page, baseURL, { name: "Sam Session", plan: "professional" });
  await page.goto("/account/shortlists");
  await page.getByLabel("New shortlist name").fill("Before the session ended");
  // The session ends somewhere else (signed out on another device, or it ran out).
  await context.clearCookies();
  await page.getByRole("button", { name: /Create shortlist/ }).click();
  await expect(page.getByText("Your session has ended. Please sign in again.")).toBeVisible();
  await expect(page).toHaveURL(/next=%2Faccount%2Fshortlists/);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/account\/shortlists$/);
});

test("alerts wait for an address nobody has confirmed: the member can ask for a link, and staff see the flag", async ({ page, baseURL, browser }) => {
  const email = await signInNewMember(page, baseURL, { name: "Una Unproven", plan: "starter" });
  // As if the account was made while confirmation emails were switched off.
  expect((await page.request.post("/__e2e/unprove", { data: { email } })).ok()).toBeTruthy();
  await page.goto("/apartments?beds=1");
  await page.getByRole("button", { name: "Save this search" }).click();
  await expect(page.getByText("Search saved")).toBeVisible();

  const staff = await (await browser.newContext()).newPage();
  await staff.request.post("/api/auth/login", { headers: H, data: { email: "admin@e2e.test", password: "AdminPass1!Long" } });
  await staff.goto("/staff");
  await staff.getByRole("tab", { name: /Members/ }).click();
  await staff.getByLabel("Search members").fill(email);
  await staff.getByRole("button", { name: "Search" }).click();
  await expect(staff.locator("tr", { hasText: email }).getByText("Address not proven")).toBeVisible();
  await staff.context().close();

  await page.goto("/account/searches");
  await expect(page.getByText(/Alert emails only go to an address that has been confirmed/)).toBeVisible();
  await page.getByRole("button", { name: "Email me a confirmation link" }).click();
  await expect(page.getByText(`We've sent a confirmation link to ${email}.`)).toBeVisible();
  const links = (await (await page.request.get("/api/dev/outbox")).json()).mail.filter((m) => m.to_email === email && /Confirm your FindIt email/.test(m.subject));
  expect(links.length).toBe(2);
  // Either order of the outbox: the link that still works is the one just sent.
  for (const m of links) await page.request.post("/api/auth/verify", { headers: H, data: { token: m.body.match(/verify-email\?token=([^&\s]+)/)[1] } });
  await page.reload();
  await expect(page.getByLabel("Email alerts")).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me a confirmation link" })).toHaveCount(0);
});
