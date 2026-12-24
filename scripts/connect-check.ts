// The wallet part against the real services, read-only: a throwaway empty account connects, writes a request and checks it.
// Shows that a browser may talk to 0xbow's service, the relayer and the public node directly. Any transaction is refused.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CHROME, serve } from "./serve.ts";
const me = privateKeyToAccount(generatePrivateKey());
const site = await serve();
const browser = await chromium.launch({ executablePath: CHROME, args: ["--mute-audio", "--disable-gpu"] });
try {
  const page = await browser.newPage(), failed: string[] = [];
  page.on("requestfailed", (r) => failed.push(`${r.method()} ${r.url().slice(0, 120)} ${r.failure()?.errorText}`));
  await page.exposeFunction("walletAsk", async ({ method, params }: any) => {
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [me.address];
    if (method === "eth_chainId") return "0x38";
    if (method === "eth_signTypedData_v4") { const { types: { EIP712Domain: _, ...types }, ...rest } = JSON.parse(params[1]); return me.signTypedData({ types, ...rest }); }
    throw new Error(`${method} is not allowed in this check`);
  });
  await page.addInitScript({ content: "window.ethereum = { request: (a) => window.walletAsk(a) };" });
  await page.goto(site.url);
  let n = 0;
  for (const [sel, want] of [["#w-connect", /Ready/], ["#w-ask", /Send this text/], ["#w-check", /No approved savings/], ["#w-save", /This needs about/]] as const) {
    if (sel === "#w-check") await page.fill("#w-bill", await page.inputValue("#w-request"));
    const t = Date.now();
    await page.click(sel);
    await page.waitForSelector(`body[data-wallet="${++n}"]`, { timeout: 180_000 });
    const said = (await page.textContent("#w-now"))!;
    console.log(`${sel} ${((Date.now() - t) / 1000).toFixed(1)}s: ${said.slice(0, 200)}`);
    assert.match(said, want);
  }
  assert.deepEqual(failed, []);
} finally { await browser.close(); site.close(); }
console.log("connect check ok");
process.exit(0);
