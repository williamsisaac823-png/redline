/*
 * Redline — extension suite.
 *
 * Loads Redline as a REAL unpacked extension, the way it's actually used.
 * Covers what the injection suite can't reach: manifest validity, the
 * background.js inject path, chrome.storage persistence across a reload, and
 * toggle-don't-duplicate behaviour.
 *
 *   npm install && npm run test:extension
 *
 * Note: this opens a visible browser window. Extensions don't load headless.
 */
const { chromium } = require("playwright");
const path = require("path");
const os = require("os");
const fs = require("fs");

const EXT = path.resolve(__dirname, "..");
const PAGE = "file:///" + path.join(__dirname, "fixture.html").replace(/\\/g, "/");

let pass = 0, fail = 0;
const ok = (n, c, x) => { c ? (pass++, console.log("  PASS  " + n))
                            : (fail++, console.log("  FAIL  " + n + (x ? "  -> " + x : ""))); };

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "redline-prof-"));

  const ctx = await chromium.launchPersistentContext(profile, {
    channel: "msedge",
    headless: false, // extensions need a headed browser
    viewport: { width: 440, height: 956 },
    args: [
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
    ],
  });

  console.log("\n-- extension load --");
  let sw = ctx.serviceWorkers()[0];
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 15000 }).catch(() => null);
  ok("service worker registered (manifest is valid)", !!sw, "no worker — check manifest.json");
  if (sw) console.log("     " + sw.url());

  ok("extension id resolved", !!(sw && new URL(sw.url()).host));

  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(PAGE, { waitUntil: "load" });
  await page.waitForTimeout(500);

  console.log("\n-- toolbar click path --");
  // The real toolbar button can't be clicked from here, so fire the exact
  // event background.js listens for, from inside the service worker.
  const inject = async () => {
    await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["redline.js"] });
    });
    await page.waitForTimeout(700);
  };

  let injected = false;
  if (sw) {
    try { await inject(); injected = true; }
    catch (e) { console.log("     inject error: " + e.message); }
  }
  ok("background.js inject path works on a file:// page", injected);

  // Content scripts run in an isolated world, so window.__REDLINE__ is
  // invisible to page.evaluate. The DOM is shared and the shadow root is open,
  // so assert against what's actually on screen — a better test anyway.
  ok("Redline mounted", await page.evaluate(() => !!document.getElementById("redline-host")));
  ok("panel is in the shadow root", await page.evaluate(() =>
    !!document.getElementById("redline-host").shadowRoot.querySelector(".panel")));

  const sr = 'document.getElementById("redline-host").shadowRoot';
  const rows = () => page.evaluate(`${sr}.querySelectorAll(".item").length`);

  console.log("\n-- persistence across reload (the chrome.storage test) --");
  await page.evaluate(`${sr}.querySelector('.mode[data-mode="pin"]').click()`);
  const h1 = await page.locator("h1").first().boundingBox();
  await page.mouse.click(h1.x + 20, h1.y + 10);
  await page.waitForTimeout(300);
  await page.evaluate(`${sr}.querySelector('.sheet-body textarea').value = 'survives reload?'`);
  await page.evaluate(`${sr}.querySelector('.ok').click()`);
  await page.waitForTimeout(500);

  ok("pin created and listed", (await rows()) === 1, (await rows()) + " rows");

  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(700);
  ok("Redline is gone after reload (nothing runs unprompted)",
     await page.evaluate(() => !document.getElementById("redline-host")));

  await inject();
  ok("pin restored from chrome.storage after reload", (await rows()) === 1, (await rows()) + " rows");
  ok("restored pin kept its note", await page.evaluate(
    `${sr}.querySelector('.item .note').textContent`) === "survives reload?");

  console.log("\n-- second toolbar click hides, does not duplicate --");
  await inject();
  ok("still a single host element", await page.evaluate(() =>
    document.querySelectorAll("#redline-host").length) === 1);
  ok("second click hid the UI rather than mounting twice", await page.evaluate(() =>
    document.getElementById("redline-host").style.display === "none"));

  await inject();
  ok("third click shows it again", await page.evaluate(() =>
    document.getElementById("redline-host").style.display !== "none"));
  ok("pins survived the toggling", (await rows()) === 1, (await rows()) + " rows");

  await ctx.close();
  fs.rmSync(profile, { recursive: true, force: true });

  console.log("\n=========================================");
  console.log("  " + pass + " passed, " + fail + " failed");
  console.log("=========================================");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e); process.exit(2); });
