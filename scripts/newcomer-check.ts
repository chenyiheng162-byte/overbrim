// The page's real-wallet part as a first-time visitor meets it: a wallet that only knows Ethereum, holds nothing,
// has approved nothing and may say no. The built page is answered by test/world.ts, so nothing is broadcast.
import assert from "node:assert/strict";
import { chromium, type Page } from "playwright-core";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { parseUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ASP_URL, circuitUrl, RELAYER_URL } from "../src/pool.ts";
import { READ_RPC } from "../src/wallet.ts";
import { World } from "../test/world.ts";
import { diskCache } from "./cache.ts";
import { CHROME, serve } from "./serve.ts";

const usdt = (n: string) => parseUnits(n, 18);
const [broke, noGas, saver] = [0, 1, 2].map(() => privateKeyToAccount(generatePrivateKey()));
const real = globalThis.fetch;
const world = await World.make({ [broke.address]: 0n, [noGas.address]: usdt("100"), [saver.address]: usdt("200") });
const undo = world.install();
const site = await serve();
const browser = await chromium.launch({ executablePath: CHROME, args: ["--mute-audio", "--disable-gpu"] });
const failures: string[] = [];
const expect = (what: string, ok: boolean, saw: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}\n       saw: ${saw.slice(0, 230)}`); if (!ok) failures.push(what); };

// What a first visitor lacks: the chain, USDT, BNB, patience with a second prompt.
interface Opts { bnb?: bigint; refuse?: (method: string, sent: number) => boolean; rpcDown?: boolean; chain?: string }
async function visit(who: typeof broke | undefined, o: Opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  const log: string[] = [];
  await ctx.route((u) => [READ_RPC, ASP_URL, RELAYER_URL].some((h) => u.href.startsWith(h)), async (r) => {
    const q = r.request();
    if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    if (o.rpcDown && q.url().startsWith(READ_RPC)) return r.fulfill({ status: 503, body: "down", headers: cors });
    try {
      let a = await world.answer(q.url(), q.method(), q.postData() ?? undefined, real);
      if (q.url().startsWith(READ_RPC) && o.bnb !== undefined) {
        const asked = [JSON.parse(q.postData()!)].flat(), bal = `0x${o.bnb.toString(16)}`;
        const fix = (x: any) => (asked.find((y) => y.id === x.id)?.method === "eth_getBalance" ? { ...x, result: bal } : x);
        a = Array.isArray(a) ? a.map(fix) : a && fix(a);
      }
      return a === undefined ? r.continue() : r.fulfill({ json: a, headers: cors });
    } catch (e) { return r.fulfill({ status: 500, body: String(e), headers: cors }); }
  });
  for (const c of Object.values(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)) for (const k of ["wasm", "provingKey", "verificationKey"])
    await ctx.route(circuitUrl(c[k])!, async (r) => r.fulfill({ body: Buffer.from(await diskCache(c[k], circuitUrl(c[k])!)), headers: cors }));
  const page = await ctx.newPage();
  if (who) {
    const wallet = world.wallet(who), known = new Set(["0x1"]);
    let chain = o.chain ?? "0x1", sent = 0;
    if (o.chain) known.add(o.chain);
    await page.exposeFunction("walletAsk", async ({ method, params }: any) => {
      log.push(method);
      try {
        if (o.refuse?.(method, sent)) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
        if (method === "eth_chainId") return { ok: chain };
        if (method === "wallet_addEthereumChain") { known.add(params[0].chainId); chain = params[0].chainId; return { ok: null }; }
        if (method === "wallet_switchEthereumChain") {
          if (!known.has(params[0].chainId)) throw Object.assign(new Error(`Unrecognized chain ID "${params[0].chainId}". Try adding the chain using wallet_addEthereumChain first.`), { code: 4902 });
          chain = params[0].chainId; return { ok: null };
        }
        if (method === "eth_sendTransaction" && chain !== "0x38") throw new Error("sent on the wrong chain");
        const ok = await wallet.request({ method, params });
        if (method === "eth_sendTransaction") sent++;
        return { ok };
      } catch (e: any) { return { error: { message: e.message, code: e.code ?? 3, data: e.data } }; }
    });
    await page.addInitScript({ content: `window.ethereum = { request: async (a) => { const r = await window.walletAsk(a); if (r.error) throw Object.assign(new Error(r.error.message), r.error); return r.ok ?? null; } };` });
  }
  await page.goto(site.url);
  return { page, log, sent: () => log.filter((m) => m === "eth_sendTransaction").length };
}
const press = async (p: Page, sel: string) => {
  const n = Number((await p.getAttribute("body", "data-wallet")) ?? 0);
  await p.click(sel);
  await p.waitForSelector(`body[data-wallet="${n + 1}"]`, { timeout: 300_000 });
  return (await p.textContent("#w-now"))!;
};
const wide = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

try {
  { const v = await visit(undefined); const said = await press(v.page, "#w-connect");
    expect("no wallet: says so", /No wallet found/.test(said), said); }
  { const v = await visit(broke, { rpcDown: true, chain: "0x38" }); const said = await press(v.page, "#w-connect");
    expect("node down before connecting: does not point at the hidden Refresh button", !/Refresh/.test(said), said); }
  { const v = await visit(broke, { bnb: 0n }); const said = await press(v.page, "#w-connect");
    expect("wallet without BNB Chain: the page adds it and connects", /Ready/.test(said), said);
    if (/Ready/.test(said)) {
      const s = await press(v.page, "#w-save");
      expect("empty wallet saves: plain reason, one signature, nothing sent", /needs about/.test(s) && v.sent() === 0, s);
      expect("375 px wide, connected", await wide(v.page), "scrollWidth");
      await v.page.fill("#w-amount", "abc");
      const a = await press(v.page, "#w-ask");
      expect("payee types a bad amount: only says what to type", /plain number/.test(a) && !/money|did not work/.test(a), a);
    } }
  { const v = await visit(noGas, { bnb: 1_000_000_000n, chain: "0x38" }); await press(v.page, "#w-connect");
    const said = await press(v.page, "#w-save");
    expect("USDT but only dust BNB: refused before any transaction", /BNB/.test(said) && v.sent() === 0, `${said} [sent ${v.sent()}]`); }
  { const v = await visit(saver, { chain: "0x38", refuse: (m, sent) => m === "eth_sendTransaction" && sent === 2 }); await press(v.page, "#w-connect");
    const said = await press(v.page, "#w-save");
    expect("declines after two transactions went out: does not claim nothing was sent", v.sent() === 3 && !/Nothing was sent/.test(said), `${said} [asked ${v.sent()}]`); }
  { let no = false; const v = await visit(saver, { chain: "0x38", refuse: (m) => no && m === "eth_sendTransaction" }); await press(v.page, "#w-connect");
    const s = await press(v.page, "#w-save");
    expect("saves", /^Saved/.test(s), s);
    // decline the step after the public exit itself
    const before = v.sent();
    const watch = setInterval(() => { if (v.sent() > before) no = true; }, 5);
    const said = await press(v.page, "#w-list button");
    clearInterval(watch); no = false;
    await press(v.page, "#w-refresh");
    const list = (await v.page.textContent("#w-list"))!;
    expect("declines after the public exit: the page still offers to turn the ppUSDT into USDT", /ppUSDT/.test(list), `${said} | list: ${list}`);
    if (/ppUSDT/.test(list)) { const d = await press(v.page, "#w-list button"); expect("and it does", /^Done/.test(d), d); }
    expect("375 px wide, after all", await wide(v.page), "scrollWidth"); }
  console.log("gas used per transaction:", world.chain.receipts.map((r: any) => Number(r.gasUsed)).join(" "));
} finally { await browser.close(); site.close(); undo(); }
assert.deepEqual(failures, []);
console.log("newcomer check ok");
process.exit(0);
