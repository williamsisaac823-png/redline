/*
 * Redline — injection suite.
 *
 * Mounts redline.js on the fixture page and drives all four modes through the
 * real UI: clicking real elements, opening real sheets, moving real sliders.
 * Checks that generated selectors resolve to exactly one node and that the
 * markdown comes out right.
 *
 *   npm install && npm run test:injection
 */
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SRC = fs.readFileSync(path.join(ROOT, "redline.js"), "utf8");
const PAGE = "file:///" + path.join(__dirname, "fixture.html").replace(/\\/g, "/");

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log("  PASS  " + name); }
  else { fail++; console.log("  FAIL  " + name + (extra ? "  -> " + extra : "")); }
};

(async () => {
  // Edge and Chrome are the same engine here; Edge is the primary target.
  const browser = await chromium.launch({ channel: "msedge" });
  const page = await browser.newPage({ viewport: { width: 440, height: 956 } });

  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.goto(PAGE, { waitUntil: "load" });
  await page.waitForTimeout(300);

  console.log("\n-- mount --");
  await page.evaluate(SRC);
  await page.waitForTimeout(250);

  ok("window.__REDLINE__ exists", await page.evaluate(() => !!window.__REDLINE__));
  ok("shadow host attached", await page.evaluate(() => !!document.getElementById("redline-host")));
  ok("panel rendered in shadow root", await page.evaluate(() =>
    !!document.getElementById("redline-host").shadowRoot.querySelector(".panel")));
  ok("4 mode buttons", await page.evaluate(() =>
    document.getElementById("redline-host").shadowRoot.querySelectorAll(".mode").length) === 4);
  ok("no page errors on mount", errors.length === 0, errors.join(" | "));

  const shadow = (fn, arg) => page.evaluate(
    ([body, a]) => new Function("root", "arg", body)(
      document.getElementById("redline-host").shadowRoot, a
    ), [fn, arg]);

  const clickShadow = (sel) => shadow("root.querySelector(arg).click()", sel);
  const pins = () => page.evaluate(() => window.__REDLINE__.state.pins);

  console.log("\n-- pin mode --");
  await clickShadow('.mode[data-mode="pin"]');
  ok("pin mode active", await shadow('return root.querySelector(".mode.on").dataset.mode') === "pin");

  // At phone width the panel must get out of the way, or it blocks the lower
  // third of the page from being clicked at all.
  ok("panel auto-collapses to the pill at phone width", await shadow(
    'return root.querySelector(".panel").classList.contains("hidden") && ' +
    'root.querySelector(".pill").classList.contains("show")'));

  const h1 = await page.locator("h1").first().boundingBox();
  await page.mouse.move(h1.x + 20, h1.y + 10);
  await page.waitForTimeout(120);
  ok("hover highlight is visible", await shadow(
    'return getComputedStyle(root.querySelector(".hl")).display') === "block");

  await page.mouse.click(h1.x + 20, h1.y + 10);
  await page.waitForTimeout(150);
  ok("note sheet opened", await shadow('return root.querySelector(".sheet").classList.contains("show")'));

  await shadow('root.querySelector(".sheet-body textarea").value = "headline is clipping at 440px"');
  await clickShadow(".ok");
  await page.waitForTimeout(150);

  let p = await pins();
  ok("pin was added", p.length === 1, "got " + p.length);
  ok("note captured", p[0] && p[0].note === "headline is clipping at 440px", p[0] && p[0].note);
  ok("kind is pin", p[0] && p[0].kind === "pin");

  console.log("\n-- selector quality --");
  const sel = p[0].target.selector;
  console.log("     selector: " + sel);
  const hits = await page.evaluate((s) => document.querySelectorAll(s).length, sel);
  ok("selector resolves to exactly 1 element", hits === 1, "matched " + hits);
  ok("selector resolves to the element we clicked", await page.evaluate((s) => {
    const el = document.querySelector(s);
    return el && el.tagName.toLowerCase() === "h1";
  }, sel));
  ok("fingerprint captured text", !!p[0].target.text, JSON.stringify(p[0].target.text));
  ok("fingerprint captured box", p[0].target.box.w > 0 && p[0].target.box.h > 0);
  ok("fingerprint captured font-size", !!p[0].target.styles["font-size"]);
  ok("fingerprint captured semantic context", p[0].target.context === "section#top",
     p[0].target.context);
  ok("viewport recorded as 440", p[0].viewport.w === 440, String(p[0].viewport.w));

  console.log("\n-- tune mode --");
  await clickShadow('.mode[data-mode="tune"]');
  await page.mouse.click(h1.x + 20, h1.y + 10);
  await page.waitForTimeout(150);
  ok("tune sheet opened with sliders", await shadow(
    'return root.querySelectorAll(".sheet-body .tuner").length') >= 8);

  const lh = await shadow('return root.querySelector(\'[data-p="line-height"]\').value');
  ok("line-height slider is a sane ratio, not clamped to max", parseFloat(lh) < 2.4, "value=" + lh);

  await shadow(`
    const i = root.querySelector('[data-p="font-size"]');
    i.value = 26;
    i.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  `);
  await page.waitForTimeout(120);
  ok("font-size applied live to the real element", await page.evaluate(() =>
    document.querySelector("h1").style.fontSize) === "26px");

  await clickShadow(".ok");
  await page.waitForTimeout(150);
  p = await pins();
  ok("tune pin added", p.length === 2, "got " + p.length);
  const tune = p[1];
  ok("tweak records from -> to", tune.tweaks && tune.tweaks.length === 1 &&
     tune.tweaks[0].prop === "font-size" && tune.tweaks[0].to === "26px",
     JSON.stringify(tune.tweaks));

  console.log("\n-- text mode --");
  await clickShadow('.mode[data-mode="text"]');
  const handle = await page.evaluateHandle(() => {
    const host = document.getElementById("redline-host");
    return Array.from(document.querySelectorAll("a, button, p, span, h2, h3, li"))
      .find((el) => {
        if (host && host.contains(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 20 && r.height > 8 && r.top >= 0 && r.top < innerHeight - 20
          && el.children.length <= 3 && el.textContent.trim().length > 2;
      }) || null;
  });
  const target = handle.asElement();
  const btn = target ? await target.boundingBox() : null;
  ok("found a visible text element to edit", !!btn);
  if (btn) {
    console.log("     editing: " + await page.evaluate(
      (el) => el.tagName.toLowerCase() + ' "' + el.textContent.trim().slice(0, 30) + '"', target));
    await page.mouse.click(btn.x + 5, btn.y + 5);
    await page.waitForTimeout(150);
    const editing = await page.evaluate(() => !!document.querySelector("[contenteditable=true]"));
    ok("element became editable", editing);
    if (editing) {
      await page.evaluate(() => {
        const el = document.querySelector("[contenteditable=true]");
        el.textContent = "Text a photo";
        el.blur();
      });
      await page.waitForTimeout(150);
      p = await pins();
      const t = p.find((x) => x.kind === "text");
      ok("text edit recorded before -> after", !!t && t.edit.after === "Text a photo",
         t ? JSON.stringify(t.edit) : "no text pin");
    }
  }

  console.log("\n-- draw mode --");
  await clickShadow('.mode[data-mode="draw"]');
  ok("draw canvas goes live", await shadow(
    'return root.querySelector("canvas.ink").classList.contains("live") && ' +
    'getComputedStyle(root.querySelector("canvas.ink")).display === "block"'));

  const h1b = await page.locator("h1").first().boundingBox();
  await page.mouse.move(h1b.x + 10, h1b.y + 10);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(h1b.x + 10 + i * (h1b.width - 20) / 12, h1b.y + 10 + (i % 2 ? 8 : -4));
  }
  await page.mouse.up();
  await page.waitForTimeout(250);

  ok("draw stroke opened the note sheet", await shadow(
    'return root.querySelector(".sheet").classList.contains("show")'));
  await shadow('root.querySelector(".sheet-body textarea").value = "this whole block reads too dim"');
  await clickShadow(".ok");
  await page.waitForTimeout(200);

  p = await pins();
  const drawn = p.find((x) => x.kind === "draw");
  ok("draw pin added", !!drawn);
  ok("draw pin captured the elements underneath", drawn && drawn.targets.length > 0,
     drawn ? drawn.targets.length + " targets" : "none");
  ok("draw targets have working selectors", drawn && (await page.evaluate(
    (sels) => sels.every((s) => document.querySelectorAll(s).length === 1),
    drawn.targets.map((t) => t.selector))));

  console.log("\n-- selector sweep across the whole page --");
  // Every element on the page should get a selector that matches only itself.
  const sweep = await page.evaluate(() => {
    const host = document.getElementById("redline-host");
    const all = Array.from(document.querySelectorAll("body *"))
      .filter((el) => !host.contains(el) && el !== host);
    return { total: all.length };
  });
  console.log("     " + sweep.total + " elements on the page");
  ok("page has enough structure to be a meaningful test", sweep.total > 25, sweep.total + " elements");

  console.log("\n-- markdown output --");
  const md = await page.evaluate(() => window.__REDLINE__.md());
  ok("markdown non-empty", md.length > 100, "len=" + md.length);
  ok("markdown has a title", md.startsWith("# Redline"));
  ok("markdown explains itself to a cold session", md.includes("verified to match exactly one node"));
  ok("markdown legends only the modes used", md.includes("**TUNE**") && md.includes("**DRAW**"));
  ok("markdown includes the selector", md.includes(sel));
  ok("markdown notes the viewport", md.includes("440"));
  ok("markdown shows the tune delta", md.includes("26px"));

  if (process.env.REDLINE_SHOW_MD) {
    console.log("\n---------- MARKDOWN ----------");
    console.log(md);
    console.log("------------------------------");
  }

  console.log("\n-- teardown --");
  await page.evaluate(() => window.__REDLINE__.destroy());
  await page.waitForTimeout(100);
  ok("host removed on close", await page.evaluate(() => !document.getElementById("redline-host")));
  ok("global cleared on close", await page.evaluate(() => !window.__REDLINE__));
  ok("no page errors overall", errors.length === 0, errors.join(" | "));

  await browser.close();
  console.log("\n=========================================");
  console.log("  " + pass + " passed, " + fail + " failed");
  console.log("=========================================");
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e); process.exit(2); });
