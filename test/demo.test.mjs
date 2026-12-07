// Functional test of the site in demo mode (no Supabase). Run: node test/demo.test.mjs
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";

const root = process.env.SITE_ROOT || join(process.cwd(), "dist");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = createServer((req, res) => {
  const p = join(root, req.url.split("?")[0] === "/" ? "index.html" : req.url.split("?")[0]);
  if (!existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": types[extname(p)] || "application/octet-stream" }); res.end(readFileSync(p));
});
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}/`;

const results = []; let failed = 0;
const check = (name, ok, extra = "") => { results.push(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`); if (!ok) failed++; };

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || "/opt/pw-browsers/chromium", args: ["--no-sandbox"] }).catch(() => chromium.launch({ args: ["--no-sandbox"] }));
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; page.on("pageerror", e => errors.push(String(e)));
page.on("console", m => { if (m.type() === "error" && !/jsdelivr|net::ERR|Failed to load resource/.test(m.text())) errors.push(m.text()); });
// 400ms (not the old 150ms): render() now wraps the DOM swap in a route transition (View Transitions
// API or a ~150ms fade fallback) — this buffer needs to comfortably clear that animation too.
const go = async (hash) => { await page.goto(base + hash, { waitUntil: "load" }); await page.waitForFunction(() => !document.querySelector("#app .tiny") || document.querySelector("#app .tiny").textContent !== "Loading…"); await page.waitForTimeout(400); };
const text = async (sel) => (await page.locator(sel).allTextContents()).join(" | ");

// 1. Home
await go("#/");
check("home renders hero", (await text("h1")).includes("Patient research"));
check("demo bar visible", await page.locator("#demoBar .demo").isVisible());
check("nav shows Sign in + Sign up for a guest, no avatar", await page.locator("#navSignup").isVisible() && (await text("#navSignup")) === "Sign up" && (await text("#navAuth")) === "Sign in" && !(await page.locator("#accountMenu").isVisible()));
check("home shows 4 latest writeups", await page.locator("#research .row").count() === 4);

// 2. Library as guest
await go("#/research");
check("library lists 8 published (draft hidden)", await page.locator(".ledger .row").count() === 8);
await page.click('[data-filter="Initiation"]');
await page.waitForTimeout(200);
check("type filter works", await page.locator(".ledger .row").count() === 3);
await page.click('[data-filter="All"]');
await page.fill("#searchBox", "memory"); await page.waitForTimeout(300);
check("search works", await page.locator(".ledger .row").count() === 1);

// 3. Gated note as guest
await go("#/note/industrial-distribution-compounders");
check("guest sees gate on member note", await page.locator(".gate").count() === 1);
check("guest never receives gated body text", !(await page.content()).includes("route density: revenue per delivery stop"));
// Phase 2 changed this CTA from "sign in" to "create a free account" — signup, not signin, is the
// actual account-creation path now.
check("guest gate offers account creation", (await text(".gate .btn")).toLowerCase().includes("create a free account"));
await go("#/note/kill-conditions");
check("guest reads free note in full", (await text(".prose")).includes("What a good kill condition looks like"));

// 4. Persona: member
await page.click('[data-persona="member"]'); await page.waitForTimeout(300);
await go("#/note/industrial-distribution-compounders");
check("member reads member note", (await text(".prose")).includes("route density"));
await go("#/note/gmm-pfaudler-transformation-thesis");
check("member still gated on the real subscriber writeup", await page.locator(".gate").count() === 1);
await go("#/note/regional-banks-deposit-franchises");
check("member is gated on subscriber note, with no live request CTA (paused)", await page.locator(".gate").count() === 1 && await page.locator(".gate .btn").count() === 0 && (await text(".gate")).toLowerCase().includes("isn't open yet"));
check("nav shows avatar initials, hides Sign in/Sign up, when signed in", await page.locator("#accountMenu").isVisible() && (await text("#avatarBtn")) === "DM" && !(await page.locator("#navAuth").isVisible()) && !(await page.locator("#navSignup").isVisible()));
check("account dropdown starts closed", !(await page.locator("#accountDropdown").isVisible()));
await page.click("#avatarBtn"); await page.waitForTimeout(200);
check("clicking the avatar opens the dropdown with name, email, settings, sign out", await page.locator("#accountDropdown").isVisible() && (await text("#ddName")) === "Demo Member" && (await text("#ddEmail")) === "member@example.com" && await page.locator("#ddSettings").isVisible() && await page.locator("#signoutBtn2").isVisible());
await page.click("body", { position: { x: 10, y: 10 } }); await page.waitForTimeout(200);
check("clicking outside closes the dropdown", !(await page.locator("#accountDropdown").isVisible()));
await go("#/account");
check("account page says You're signed in", (await text("#app .eyebrow")).includes("Signed in"));

// 5. Persona: subscriber
await page.click('[data-persona="subscriber"]'); await page.waitForTimeout(300);
await go("#/note/regional-banks-deposit-franchises");
check("subscriber reads subscriber note", (await text(".prose")).includes("deposit beta"));
await go("#/note/gmm-pfaudler-transformation-thesis");
check("subscriber sees the protected PDF viewer for the real writeup", await page.locator("#pdfViewer").count() === 1);
await go("#/admin");
check("subscriber cannot open admin", (await text("#app h2")).includes("Sign in with an admin account"));

// 6. Access request as guest → shows in admin
await page.click('[data-persona=""]'); await page.waitForTimeout(300);
await go("#/access?plan=subscriber");
check("access form has no plan selector (subscriber requests paused, member-only for now)", await page.locator("#f-plan").count() === 0);
await page.fill("#f-name", "Test Reader"); await page.fill("#f-email", "reader@example.org"); await page.fill("#f-note", "Financials");
await page.click("#accessSubmit"); await page.waitForTimeout(300);
check("request confirmation shown", (await text("#formMsg")).includes("Request received"));

// 7. Sign up (email + password) → account → sign out → sign in with password → forgot-password copy
const DEMO_PASSWORD = "demo-pass-1234";
await go("#/signup");
await page.fill("#su-first", "New"); await page.fill("#su-last", "Reader");
await page.fill("#su-email", "new@example.org");
await page.fill("#su-pass", DEMO_PASSWORD); await page.fill("#su-pass2", DEMO_PASSWORD);
await page.check("#su-terms");
await page.click("#signupSubmit"); await page.waitForTimeout(400);
check("signup lands on account page", (await text("#app h2")).includes("New Reader"));
await page.click("#signoutBtn"); await page.waitForTimeout(300);
check("sign out (from account page) returns to guest nav", await page.locator("#navAuth").isVisible() && !(await page.locator("#accountMenu").isVisible()));

await go("#/signin");
await page.fill("#s-email", "anyone@example.org"); await page.fill("#s-pass", "wrong-password-entirely");
await page.click("#signinSubmit"); await page.waitForTimeout(300);
check("wrong password shows generic error", (await text("#formMsg")).toLowerCase().includes("incorrect"));
await page.fill("#s-pass", DEMO_PASSWORD);
await page.click("#signinSubmit"); await page.waitForTimeout(400);
check("correct demo password signs in", await page.locator("#accountMenu").isVisible());
await page.click("#avatarBtn"); await page.waitForTimeout(200);
await page.click("#signoutBtn2"); await page.waitForTimeout(300);
check("sign out (from avatar dropdown) returns to guest nav", await page.locator("#navAuth").isVisible());

await go("#/forgot-password");
await page.fill("#fp-email", "someone@example.org");
await page.click("#forgotSubmit"); await page.waitForTimeout(300);
check("forgot-password shows check-your-email copy", (await text("#formMsg")).toLowerCase().includes("check your email"));

// 8. Admin
await page.click('[data-persona="admin"]'); await page.waitForTimeout(300);
check("admin link appears", await page.locator("#navAdmin").isVisible());
await go("#/admin");
check("overview tiles render", await page.locator(".tile").count() === 5);
check("views table lists notes", (await page.locator("table.t tbody tr").count()) >= 6);
await go("#/admin/requests");
check("new request listed", (await text("table.t")).includes("reader@example.org"));
const approve = page.locator('[data-req][data-status="approved"]').first();
await approve.click(); await page.waitForTimeout(300);
check("request approved", (await text("table.t")).includes("Approved"));
await go("#/admin/members");
check("members table renders", (await page.locator("table.t tbody tr").count()) >= 5);
await page.selectOption('[data-tier="demo-member"]', "subscriber"); await page.waitForTimeout(200);
await go("#/admin/writeups");
check("writeups list includes draft", (await text("table.t")).includes("Draft") && (await page.locator("table.t tbody tr").count()) === 9);

// 9. Create + publish a writeup
await go("#/admin/edit/new");
await page.fill("#e-title", "Test Note From Admin");
check("slug auto-fills", await page.locator("#e-slug").inputValue() === "test-note-from-admin");
await page.fill("#e-summary", "A summary."); await page.fill("#e-sector", "Energy");
await page.selectOption("#e-access", "free"); await page.selectOption("#e-status", "published");
await page.fill("#e-body", "First paragraph.\n\n## Heading\n\n- one\n- two");
await page.click("#saveBtn"); await page.waitForTimeout(400);
check("save navigates to edit url", page.url().endsWith("#/admin/edit/test-note-from-admin"));
await go("#/research");
await page.fill("#searchBox", ""); await page.waitForTimeout(300);
check("new note appears in library (9)", await page.locator(".ledger .row").count() === 9);
await go("#/note/test-note-from-admin");
check("markdown-lite renders heading and list", await page.locator(".prose h3").count() === 1 && await page.locator(".prose li").count() === 2);
await go("#/admin/writeups");
const toggle = page.locator('[data-toggle]').filter({ hasText: "Unpublish" }).first();
await toggle.click(); await page.waitForTimeout(300);
check("unpublish works", (await text('tr:has-text("Test Note From Admin") .pill')).includes("Draft"));
const del = page.locator('tr:has-text("Test Note From Admin") [data-del]'); await del.click(); await page.waitForTimeout(100); await del.click(); await page.waitForTimeout(300);
check("delete works (9 rows left)", (await page.locator("table.t tbody tr").count()) === 9 && !(await text("table.t")).includes("Test Note From Admin"));

// 10. Approving an access request surfaces it on that reader's own account page
await page.click('[data-persona=""]'); await page.waitForTimeout(300);
await go("#/access");
await page.fill("#f-name", "Approval Test"); await page.fill("#f-email", "approval-test@example.org");
await page.click("#accessSubmit"); await page.waitForTimeout(300);
await page.click('[data-persona="admin"]'); await page.waitForTimeout(300);
await go("#/admin/requests");
const approveRow = page.locator('tr:has-text("approval-test@example.org")');
await approveRow.locator('[data-status="approved"]').click(); await page.waitForTimeout(300);
check("approval-test request shows approved in admin", (await approveRow.allTextContents()).join(" ").includes("Approved"));
await page.click('[data-persona=""]'); await page.waitForTimeout(300);
await go("#/signup");
await page.fill("#su-first", "Approval"); await page.fill("#su-last", "Test");
await page.fill("#su-email", "approval-test@example.org");
await page.fill("#su-pass", DEMO_PASSWORD); await page.fill("#su-pass2", DEMO_PASSWORD);
await page.check("#su-terms");
await page.click("#signupSubmit"); await page.waitForTimeout(400);
check("approved requester sees the approval banner on their account page", (await text("#app")).includes("Access request approved"));
await page.click("#signoutBtn"); await page.waitForTimeout(300);

// 11. Mobile width, no horizontal scroll
const m = await browser.newPage({ viewport: { width: 400, height: 800 } });
for (const h of ["#/", "#/research", "#/note/kill-conditions", "#/signin", "#/admin"]) {
  await m.goto(base + h, { waitUntil: "load" }); await m.waitForTimeout(300);
  const sw = await m.evaluate(() => document.documentElement.scrollWidth);
  check(`no horizontal scroll at 400px: ${h}`, sw <= 400, `scrollWidth=${sw}`);
}
await m.click("#menuBtn"); check("mobile menu opens", await m.locator("#nav.open").isVisible());
await m.screenshot({ path: "test/phone-home.png", fullPage: false });
await page.goto(base + "#/admin", { waitUntil: "load" }); await page.waitForTimeout(400);
await page.screenshot({ path: "test/desk-admin.png", fullPage: true });

check("no page errors", errors.length === 0, errors.slice(0, 3).join(" || "));
console.log(results.join("\n"));
console.log(failed ? `\n${failed} FAILED` : "\nALL DEMO TESTS PASSED");
await browser.close(); server.close();
process.exit(failed ? 1 : 0);
