// Drives the built page in headless Chrome: a live run on a desktop, then with every public node blocked on a phone.
// Run `npm run build` first. OUT=dir saves screenshots. ONLY=live|blocked runs one of them. CACHE=1 serves circuits from .cache.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { circuitUrl } from "../src/pool.ts";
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
    if (mode === "blocked") for (const rpc of RPCS) await ctx.route((u) => u.href.startsWith(rpc), (r) => r.abort());
    if (process.env.CACHE) for (const c of Object.values(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)) for (const k of ["wasm", "provingKey", "verificationKey"])
      await ctx.route(circuitUrl(c[k])!, async (r) => r.fulfill({ body: Buffer.from(await diskCache(c[k], circuitUrl(c[k])!)), headers: { "access-control-allow-origin": "*" } }));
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
    if (out) await page.screenshot({ path: `${out}/${mode}-start.png` });
    // Bad input is explained, not run.
    await page.fill("#bill", "abc"); assert.match((await page.textContent("#estimate"))!, /plain number/);
    await page.fill("#bill", "5");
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
