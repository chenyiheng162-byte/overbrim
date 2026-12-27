// Drives the built page in headless Chrome: the hands-on part, then a live run on a desktop, then with every public node and 0xbow's service blocked on a phone.
// Run `npm run build` first. OUT=dir saves screenshots. ONLY=live|blocked runs one of them. CACHE=1 serves circuits from .cache.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { ASP_URL, circuitUrl } from "../src/pool.ts";
import { RPCS } from "../src/simchain.ts";
import { diskCache } from "./cache.ts";
import { launchChrome } from "./chrome.ts";
import { countVerdict, doneVerdict } from "./live-count.ts";
import { serve } from "./serve.ts";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";

const out = process.env.OUT;
if (out) mkdirSync(out, { recursive: true });
const site = await serve();
const browser = await launchChrome();
try {
  for (const [mode, width] of [["live", 1280], ["blocked", 375]] as const) {
    if (process.env.ONLY && process.env.ONLY !== mode) continue;
    const ctx = await browser.newContext({ viewport: { width, height: 812 } });
    const sent: string[] = [];
    if (mode === "blocked") for (const host of [...RPCS, ASP_URL]) await ctx.route((u) => u.href.startsWith(host), (r) => r.abort());
    if (process.env.CACHE) for (const c of Object.values(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)) for (const k of ["wasm", "provingKey", "verificationKey"])
      await ctx.route(circuitUrl(c[k])!, async (r) => r.fulfill({ body: Buffer.from(await diskCache(c[k], circuitUrl(c[k])!)), headers: { "access-control-allow-origin": "*" } }));
    // GitHub now and then refuses one of the circuit files. Here every file is refused once, and the run must still be live.
    else { const refused = new Set<string>(); await ctx.route((u) => u.pathname.includes("/packages/circuits/build/"), (r) => { const u = r.request().url(); if (refused.has(u)) return r.continue(); refused.add(u); return r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "busy" }); }); }
    const page = await ctx.newPage();
    page.setDefaultTimeout(180_000); // a busy machine is slow, not wrong
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => { const m = r.postDataJSON?.bind(r); if (r.method() === "POST") try { sent.push(m?.()?.method ?? new URL(r.url()).pathname); } catch { sent.push("?"); } });
    await page.goto(site.url);
    await page.waitForSelector("body[data-ready]", { timeout: 60_000 });
    console.log(`${mode}: ready (${await page.getAttribute("body", "data-ready")}): ${await page.textContent("#basis")}`);
    console.log("   ", await page.textContent("#alone"));
    for (const id of ["#pay", "#wait"]) { const b = (await page.locator(id).boundingBox())!; assert.ok(b.y + b.height < 812, `${id} is below the first screen at ${b.y}`); }
    if (out) await page.screenshot({ path: `${out}/${mode}-start.png`, fullPage: mode === "blocked" });
    if (mode === "blocked") {
      await page.setViewportSize({ width: 320, height: 568 });
      for (const id of ["#pay", "#wait"]) {
        const box = (await page.locator(id).boundingBox())!;
        assert.ok(box.y >= 0 && box.y + box.height < 568 && box.x >= 0 && box.x + box.width <= 320, `${id} outside the short phone screen`);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "short phone horizontal overflow");
      await page.setViewportSize({ width, height: 812 });
    }
    // Bad input is explained, not run.
    await page.fill("#bill", "abc"); assert.match((await page.textContent("#said"))!, /plain number/);
    // The reader plays the saver: refused, wait, paid, refused again. No download, no wallet.
    await page.fill("#bill", "5"); await page.selectOption("#savings", "1000"); await page.selectOption("#savings", "5000");
    const press = async (id: string, want: RegExp) => { await page.click(id); const said = `${await page.textContent("#said")} ${await page.textContent("#seen")}`; console.log("   ", said); assert.match(said, want); };
    await press("#pay", /^Day 0: refused\..*would take 5\.\d\d USDT out of your savings/);
    if (out) await page.screenshot({ path: `${out}/${mode}-refused.png` });
    // One wait is enough, whatever the rate is today: the button says how many days.
    assert.match((await page.textContent("#wait"))!, /^Wait \d+ days$/);
    await press("#wait", /^Day \d+\. The interest is/); await page.click("#pay");
    assert.match((await page.textContent("#said"))!, /^Day \d+: paid from the interest\.$/);
    if (out) await page.screenshot({ path: `${out}/${mode}-paid.png` });
    await press("#pay", /: refused\./);
    // A bill that hardly any real deposit could have paid is pointed out.
    await page.fill("#bill", "900"); assert.match((await page.textContent("#few"))!, /real deposits ha(s|ve) earned this much so far/);
    await page.fill("#bill", "5"); assert.match((await page.textContent("#crowd"))!, /^A 5\.00 USDT bill could have been paid from the interest of \d+ of those \d+\.$/);
    console.log("   ", await page.textContent("#crowd"));
    // An amount with cents that a float cannot hold exactly is still the one counted.
    await page.fill("#bill", "590.31"); assert.match((await page.textContent("#crowd"))!, /^A 590\.31 USDT bill /);
    await page.fill("#bill", "5");
    // Saved figures carry the day they were taken, and a warning does not outlive the bill it was about.
    // In live mode a saved count means this machine could not reach the public services: an
    // environment warning, not a product failure (see scripts/live-count.ts).
    const savedDay = new Date(JSON.parse(readFileSync("web/public/recorded.json", "utf8")).time * 1000)
      .toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    const counted = countVerdict(mode, (await page.textContent("#alone"))!, savedDay, !!process.env.CI);
    console.log(`${counted.degraded ? "WARNING" : "   "} ${counted.message}`);
    assert.ok(counted.ok, counted.message);
    await page.fill("#bill", "900"); await page.fill("#bill", "abc");
    assert.equal(await page.textContent("#few"), "");
    // Figures for the old bill do not stay up under an unreadable one.
    assert.equal(await page.textContent("#basis"), ""); assert.equal(await page.textContent("#crowd"), "");
    await page.fill("#bill", "5");
    // Changing the savings starts again at day 0, whatever the last result said.
    await page.selectOption("#savings", "1000");
    assert.match((await page.textContent("#said"))!, /^Day 0\./);
    assert.equal(await page.isVisible("#seen"), false);
    await page.selectOption("#savings", "5000");
    // The video link works.
    assert.equal(await page.evaluate(async () => (await fetch((document.querySelector(".links a") as HTMLAnchorElement).href)).headers.get("content-type")), "video/mp4");
    // A bill that could never be paid is turned away before anything is downloaded.
    const before = sent.length;
    await page.selectOption("#savings", "10"); await page.click("#run");
    assert.match((await page.textContent("#cannot"))!, /^Not started\. The interest on 10 ppUSDT would need more than two years/);
    assert.equal(await page.isVisible("#stage"), false); assert.equal(sent.length, before);
    if (out) await page.locator("#proof").screenshot({ path: `${out}/${mode}-cannot.png` });
    await page.selectOption("#savings", "5000"); assert.equal(await page.textContent("#cannot"), "");
    // The saved run needs no download and says that it is saved.
    await page.click("#saved"); await page.waitForSelector("body[data-done=recorded]", { timeout: 10_000 });
    assert.match((await page.textContent("#now"))!, /^This is our saved run.*Nothing in it was computed just now\.$/);
    assert.equal(await page.locator("#steps .stamp").count(), 5);
    assert.equal(await page.locator("#steps > li").count(), 5);
    // Changing a figure marks that finished run as no longer matching.
    await page.fill("#bill", "6");
    assert.match((await page.textContent("#verdict"))!, /changed since that run/);
    await page.fill("#bill", "5");
    if (out) await page.screenshot({ path: `${out}/${mode}-saved.png` });
    sent.length = 0;
    // White labels that extend past the water disappear into the white background.
    await page.selectOption("#savings", "10000");
    for (const jar of ["#play", "#stage"]) {
      const labels = await page.locator(jar + " svg .in:not(.o)").evaluateAll((nodes) =>
        nodes.map((node) => { const { x, width } = (node as SVGGraphicsElement).getBBox(); return { x, width }; }));
      assert.equal(labels.length, 2);
      for (const { x, width } of labels) assert.ok(width > 0 && x >= 70 && x + width <= 210, jar + " label runs outside the glass");
    }
    await page.selectOption("#savings", "5000");
    // A live run can be left for the saved one, and does not write over it afterwards.
    await page.click("#run");
    if (mode === "live") {
      await page.waitForTimeout(500);
      // When the network is unreachable the live run has already fallen back to
      // the saved one and the leave button is gone: that is the environment
      // case above, not a missing button. Only a live count makes it a failure.
      try { await page.click("#leave button", { timeout: 5_000 }); }
      catch (e) { if (!counted.degraded) throw e; console.log("WARNING live run already fell back to the saved run (environment)"); }
    } else await page.click("#saved");
    await page.waitForTimeout(mode === "live" ? 8000 : 1000);
    assert.match((await page.textContent("#now"))!, counted.degraded ? /saved run/ : /^This is our saved run/);
    assert.equal(await page.locator("#steps .stamp").count(), 5);
    sent.length = 0;
    const t0 = Date.now();
    await page.click("#run");
    await page.waitForSelector("body[data-done]", { timeout: Number(process.env.WAIT ?? 280) * 1000 });
    console.log(`${mode}: ${await page.getAttribute("body", "data-done")} in ${((Date.now() - t0) / 1000).toFixed(1)}s. ${await page.textContent("#now")}`);
    const done = await page.getAttribute("body", "data-done");
    const finished = doneVerdict(mode, done, counted.degraded);
    if (finished.degraded) console.log(`WARNING ${finished.message}`);
    assert.ok(finished.ok, finished.message);
    assert.equal(await page.locator("#steps > li").count(), 5);
    assert.equal(await page.locator("#steps .bad").count(), 0);
    assert.equal(await page.locator("#steps .stamp").count(), done === "recorded" ? 5 : 0);
    if (mode === "live" && done === "live") {
      // The promise on the page: nothing is broadcast.
      assert.ok(sent.includes("eth_simulateV1"));
      assert.deepEqual([...new Set(sent)].filter((m) => m !== "eth_simulateV1" && !m.includes("/v1/quote/")), []);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "horizontal overflow");
    if (out) await page.screenshot({ path: `${out}/${mode}-end.png`, fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
} finally { await browser.close(); site.close(); }
console.log("page check ok");
