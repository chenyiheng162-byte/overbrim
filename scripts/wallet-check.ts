// Clicks through the page's real-wallet part in headless Chrome: a saver and a payee, each with a wallet of their own.
// The built page is not changed. Its requests and its wallet are answered by test/world.ts, so nothing is broadcast.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import type { Page } from "playwright-core";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { parseUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { ASP_URL, circuitUrl, RELAYER_URL } from "../src/pool.ts";
import { Account, READ_RPC } from "../src/wallet.ts";
import { World } from "../test/world.ts";
import { diskCache } from "./cache.ts";
import { launchChrome } from "./chrome.ts";
import { serve } from "./serve.ts";

const out = process.env.OUT;
if (out) mkdirSync(out, { recursive: true });
const [saver, payee] = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
const real = globalThis.fetch;
const world = await World.make({ [saver.address]: parseUnits("6000", 18), [payee.address]: 0n });
const undo = world.install();
const site = await serve();
const browser = await launchChrome();
const errors: string[] = [];
async function visit(who: PrivateKeyAccount, width: number): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width, height: 812 }, acceptDownloads: true });
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  await ctx.route((u) => [READ_RPC, ASP_URL, RELAYER_URL].some((h) => u.href.startsWith(h)), async (r) => {
    const q = r.request();
    if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    try {
      const a = await world.answer(q.url(), q.method(), q.postData() ?? undefined, real);
      return a === undefined ? r.continue() : r.fulfill({ json: a, headers: cors });
    } catch (e) { return r.fulfill({ status: 500, body: String(e), headers: cors }); }
  });
  for (const c of Object.values(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)) for (const k of ["wasm", "provingKey", "verificationKey"])
    await ctx.route(circuitUrl(c[k])!, async (r) => r.fulfill({ body: Buffer.from(await diskCache(c[k], circuitUrl(c[k])!)), headers: cors }));
  const page = await ctx.newPage(), wallet = world.wallet(who);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.exposeFunction("walletAsk", async (a: any) => { try { return { ok: await wallet.request(a) }; } catch (e: any) { return { error: { message: e.message, code: e.code ?? 3, data: e.data } }; } });
  await page.addInitScript({ content: `window.ethereum = { request: async (a) => { const r = await window.walletAsk(a); if (r.error) throw Object.assign(new Error(r.error.message), r.error); return r.ok ?? null; } };` });
  await page.goto(site.url);
  return page;
}
const press = async (p: Page, sel: string) => {
  const n = Number((await p.getAttribute("body", "data-wallet")) ?? 0);
  await p.click(sel);
  await p.waitForSelector(`body[data-wallet="${n + 1}"]`, { timeout: 300_000 });
  const said = (await p.textContent("#w-now"))!;
  console.log(`  ${sel}: ${said.slice(0, 160)}`);
  return said;
};
try {
  const a = await visit(saver, 1280), b = await visit(payee, 375);
  assert.match(await press(a, "#w-connect"), /Ready/);
  await a.selectOption("#w-size", "5000");
  assert.match(await press(a, "#w-save"), /^Saved/);
  assert.match((await a.textContent("#w-list"))!, /waiting for 0xbow/);
  const [h] = await (await Account.open(world.wallet(saver), { load: diskCache, keep: false })).holdings();
  await world.approve(h.label);
  await press(a, "#w-refresh");
  assert.match((await a.textContent("#w-list"))!, /ready/);

  assert.match(await press(b, "#w-connect"), /Ready/);
  assert.match(await press(b, "#w-ask"), /Send this text/);
  const request = await b.inputValue("#w-request");
  const [file] = await Promise.all([b.waitForEvent("download"), press(b, "#w-backup")]);
  assert.equal(file.suggestedFilename(), "overbrim-backup.json");
  // A request written for 5 must not stay copyable under a different amount.
  await b.fill("#w-amount", "6");
  assert.equal(await b.isVisible("#w-made"), false);
  await b.fill("#w-amount", "5");
  await a.fill("#w-bill", request);
  assert.match(await press(a, "#w-check"), /^Refused/);
  assert.equal(await a.isVisible("#w-pay"), false);
  world.chain.forward(40 * 86400);
  await press(a, "#w-refresh");
  assert.match(await press(a, "#w-check"), /The interest covers it/);
  assert.match((await a.textContent("#w-pay"))!, /^Pay [\d.]+ USDT privately$/);
  // Anything that replaces the line with the amounts also puts the pay button away.
  await press(a, "#w-refresh");
  assert.equal(await a.isVisible("#w-pay"), false);
  assert.match(await press(a, "#w-check"), /The interest covers it/);
  // Editing the checked request voids the check and the words that went with it.
  await a.fill("#w-bill", `${request} `);
  assert.equal(await a.isVisible("#w-pay"), false);
  assert.match((await a.textContent("#w-now"))!, /check no longer applies/);
  await a.fill("#w-bill", request);
  assert.match(await press(a, "#w-check"), /The interest covers it/);
  if (out) await a.locator("#wallet").screenshot({ path: `${out}/wallet-saver.png` });
  assert.match(await press(a, "#w-pay"), /^Paid\. The relayer's transaction is 0x[0-9a-f]{64}/);

  // The request's secrets survive a reload: they are sealed in this browser.
  await b.reload();
  await press(b, "#w-connect");
  assert.match((await b.textContent("#w-list"))!, /Paid to you: 5\.0/);
  if (out) await b.locator("#wallet").screenshot({ path: `${out}/wallet-payee.png` });
  assert.match(await press(b, "#w-list button"), /^Done/);
  assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "horizontal overflow");
  assert.deepEqual(errors, []);
} finally { await browser.close(); site.close(); undo(); }
console.log("wallet check ok");
process.exit(0);
