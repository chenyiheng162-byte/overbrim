// Drives the built page in headless Chrome: a live run on a desktop, then with every public node and 0xbow's service blocked on a phone.
// Run `npm run build` first. OUT=dir saves screenshots. ONLY=live|blocked runs one of them. CACHE=1 serves circuits from .cache.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { ASP_URL, circuitUrl } from "../src/pool.ts";
import { RPCS } from "../src/simchain.ts";
import { diskCache } from "./cache.ts";
import { CHROME, serve } from "./serve.ts";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";

const out = process.env.OUT;
if (out) mkdirSync(out, { recursive: true });
const site = await serve();
const browser = await chromium.launch({ executablePath: CHROME, args: ["--mute-audio", "--disable-gpu"] });
try {
  for (const [mode, width, want] of [["live", 1280, "live"], ["blocked", 375, "recorded"]] as const) {
    if (process.env.ONLY && process.env.ONLY !== mode) continue;
    const ctx = await browser.newContext({ viewport: { width, height: 812 } });
    const sent: string[] = [];
    if (mode === "blocked") for (const host of [...RPCS, ASP_URL]) await ctx.route((u) => u.href.startsWith(host), (r) => r.abort());
    if (process.env.CACHE) for (const c of Object.values(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)) for (const k of ["wasm", "provingKey", "verificationKey"])
      await ctx.route(circuitUrl(c[k])!, async (r) => r.fulfill({ body: Buffer.from(await diskCache(c[k], circuitUrl(c[k])!)), headers: { "access-control-allow-origin": "*" } }));
    // GitHub now and then refuses one of the circuit files. Here every file is refused once, and the run must still be live.
    else { const refused = new Set<string>(); await ctx.route((u) => u.pathname.includes("/packages/circuits/build/"), (r) => { const u = r.request().url(); if (refused.has(u)) return r.continue(); refused.add(u); return r.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "busy" }); }); }
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => { const m = r.postDataJSON?.bind(r); if (r.method() === "POST") try { sent.push(m?.()?.method ?? new URL(r.url()).pathname); } catch { sent.push("?"); } });
    await page.goto(site.url);
    await page.waitForSelector("body[data-ready]", { timeout: 60_000 });
    console.log(`${mode}: ready (${await page.getAttribute("body", "data-ready")}): ${await page.textContent("#estimate")}`);
    console.log("   ", await page.textContent("#alone"));
    const button = (await page.locator("#run").boundingBox())!;
    assert.ok(button.y + button.height < 812, `run button is below the first screen at ${button.y}`);
    if (out) await page.screenshot({ path: `${out}/${mode}-start.png`, fullPage: mode === "blocked" });
    // Bad input is explained, not run.
    await page.fill("#bill", "abc"); assert.match((await page.textContent("#estimate"))!, /plain number/);
    // A bill that hardly any real deposit could have paid is pointed out.
    await page.fill("#bill", "900"); assert.match((await page.textContent("#few"))!, /real deposits ha(s|ve) earned this much so far/);
    await page.fill("#bill", "5"); assert.match((await page.textContent("#crowd"))!, /^A 5\.00 USDT bill could have been paid from the interest of \d+ of those \d+\.$/);
    console.log("   ", await page.textContent("#crowd"));
    // Saved figures carry the day they were taken, and a warning does not outlive the bill it was about.
    const day = new Date(JSON.parse(readFileSync("web/public/recorded.json", "utf8")).time * 1000).getUTCDate();
    assert.match((await page.textContent("#alone"))!, mode === "live" ? /\(counted just now\)/ : new RegExp(`\\(counted ${day} December 2026\\)`));
    await page.fill("#bill", "900"); await page.fill("#bill", "abc"); assert.equal(await page.textContent("#few"), ""); await page.fill("#bill", "5");
    // The video link works.
    assert.equal(await page.evaluate(async () => (await fetch((document.querySelector(".links a") as HTMLAnchorElement).href)).headers.get("content-type")), "video/mp4");
    // The saved run needs no download and says that it is saved.
    await page.click("#saved"); await page.waitForSelector("body[data-done=recorded]", { timeout: 10_000 });
    assert.match((await page.textContent("#now"))!, /^This is our saved run.*Nothing in it was computed just now\.$/);
    assert.equal(await page.locator("#steps > li").count(), 5);
    if (out) await page.screenshot({ path: `${out}/${mode}-saved.png` });
    sent.length = 0;
    const t0 = Date.now();
    await page.click("#run");
    await page.waitForSelector("body[data-done]", { timeout: Number(process.env.WAIT ?? 280) * 1000 });
    console.log(`${mode}: ${await page.getAttribute("body", "data-done")} in ${((Date.now() - t0) / 1000).toFixed(1)}s. ${await page.textContent("#now")}`);
    assert.equal(await page.getAttribute("body", "data-done"), want);
    assert.equal(await page.locator("#steps > li").count(), 5);
    assert.equal(await page.locator("#steps .bad").count(), 0);
    if (mode === "live") {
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
