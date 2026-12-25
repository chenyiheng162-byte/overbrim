// Records a silent, captioned video of a live run of the built page. FFMPEG=/path/to/ffmpeg, OUT=dir (default docs/).
// Frames are screenshots at 5 a second. While a proof or a node is being waited for, one frame is taken every 2 s, so
// those waits are sped up ten times, and the picture says so. Circuits come from .cache, so no download is filmed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { DEFAULT_CIRCUIT_MANIFEST } from "@0xbow/privacy-pools-v2-sdk";
import { circuitUrl } from "../src/pool.ts";
import { diskCache } from "./cache.ts";
import { CHROME, serve } from "./serve.ts";
const out = process.env.OUT ?? new URL("../docs", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const site = await serve();
const browser = await chromium.launch({ executablePath: CHROME, args: ["--mute-audio", "--disable-gpu"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
for (const c of Object.values(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)) for (const k of ["wasm", "provingKey", "verificationKey"])
  await ctx.route(circuitUrl(c[k])!, async (r) => r.fulfill({ body: Buffer.from(await diskCache(c[k], circuitUrl(c[k])!)), headers: { "access-control-allow-origin": "*" } }));
const page = await ctx.newPage();
page.setDefaultTimeout(300_000); // a busy machine may take long over one frame; the video does not show it
// The page waits after each step until its captions have been filmed.
let release: () => void = () => {};
await page.exposeFunction("afterStep", () => new Promise<void>((r) => { release = r; }));
await page.goto(site.url);
await page.waitForSelector("body[data-ready=live]", { timeout: 60_000 });
await page.addStyleTag({ content: "#cap{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);width:max-content;max-width:88%;background:#0d2a30;color:#fff;font-weight:600;font-size:23px;line-height:1.35;padding:12px 22px;border-radius:10px;z-index:9;text-align:center}#fast{position:fixed;right:16px;top:16px;background:#a34f0e;color:#fff;font-weight:700;font-size:16px;padding:6px 12px;border-radius:8px;z-index:9}main{padding-bottom:140px!important}" });
const enc = spawn(process.env.FFMPEG ?? "ffmpeg", ["-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", "5", "-i", "pipe:0",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", `${out}/overbrim-demo.mp4`], { stdio: ["pipe", "ignore", "inherit"] });
let frames = 0;
const frame = async () => { enc.stdin.write(await page.screenshot({ type: "jpeg", quality: 85 })); frames++; };
const caption = (t: string) => page.evaluate((x) => { let c = document.getElementById("cap"); if (!c) { c = document.createElement("div"); c.id = "cap"; document.body.append(c); } c.textContent = x; }, t);
/** Films in video time, whatever the machine's speed. */
const hold = async (text: string, seconds: number) => { await caption(text); console.log(`${(frames / 5).toFixed(0)}s ${text}`); for (let i = 0; i < seconds * 5; i++) await frame(); };
const wait = async (sel: string, text: string) => {
  await caption(text); release();
  await page.evaluate(() => document.body.append(Object.assign(document.createElement("div"), { id: "fast", textContent: "waiting, sped up 10x" })));
  const end = Date.now() + 400_000;
  while (!(await page.locator(sel).count())) {
    if (Date.now() > end || (await page.locator("body[data-done=recorded], body[data-done=failed]").count())) throw new Error("the live run failed; nothing to film");
    const t = Date.now(); await frame(); await new Promise((r) => setTimeout(r, Math.max(0, 2000 - (Date.now() - t))));
  }
  await page.evaluate(() => document.getElementById("fast")?.remove());
};
const show = (sel: string) => page.locator(sel).evaluate((n) => scrollTo({ top: n.getBoundingClientRect().top + scrollY - 40 }));
try {
  await hold("Pay a bill from a public wallet, and the payee sees the whole reserve behind it.", 4);
  await hold("Overbrim keeps the reserve in Privacy Pools v2, earning on Aave, and pays bills only from the interest.", 5);
  await page.click("#pay"); await hold("Try it: you are the saver. Pay now, and it refuses. There is no interest yet.", 5);
  const days = (await page.textContent("#wait"))!;
  await page.click("#wait"); await hold(`${days}. The interest rises above the brim.`, 3);
  await page.click("#pay"); assert.match((await page.textContent("#said"))!, /paid from the interest/);
  await hold("Now it pays, and the savings stay whole. So far this is arithmetic at the real rate.", 5);
  await show("#proof"); await hold("Next, the same bill on 0xbow's real mainnet contracts, simulated. No wallet, test money, nothing broadcast.", 5);
  await page.click("#run"); await page.locator(".stage").evaluate((n) => scrollTo({ top: n.getBoundingClientRect().top + scrollY - 20 }));
  await wait('li[data-step="save"]', "Saving 5,000 ppUSDT, a standard size. The deposit proof is made in this tab.");
  await hold("Saved. The deposit itself is public: address and amount.", 4);
  await wait('li[data-step="early"]', "Now try to pay a 5 USDT bill straight away.");
  await show('li[data-step="early"]'); await hold("Refused. There is no interest yet, so it would come out of the savings.", 4);
  await wait('li[data-step="wait"]', "Moving time forward. Aave's own code adds the interest.");
  await show(`li[data-step="early"]`); await hold("About a month later the interest is above the brim, and covers the bill and the relay fee.", 5);
  await wait('li[data-step="pay"]', "Paying. The transfer proof is made in this tab.");
  await show('li[data-step="pay"]'); await hold("Paid. The savings are still whole.", 4);
  await hold("The transaction shows a relayer and two sealed notes: no saver, no payee, no amount.", 6);
  await wait('li[data-step="cash"]', "The payee scans for the payment and cashes out.");
  await show('li[data-step="cash"]'); await hold("The payee has plain USDT. That withdrawal is public, but it does not name the saver.", 5);
  release(); await page.waitForSelector("body[data-done=live]", { timeout: 60_000 });
  await show(".why"); await hold("Why not withdraw the interest? Because its amount points at one deposit, nearly every time.", 5);
  const [bill, could, all] = (await page.textContent("#crowd"))!.match(/[\d.]*\d/g)!;
  await show("#crowd"); await hold(`A ${Number(bill)} USDT bill paid this way could have come from the interest of ${could} of the ${all} deposits. Smaller bills hide better.`, 5);
  await show("#wallet"); await hold("The same page works with your own wallet, through 0xbow's screening and relayer.", 4);
  await hold("Tested on a simulated chain only. We have not moved real money. The app keeps the rule, not a contract.", 5);
  await hold("Overbrim. Built on the Privacy Pools v2 SDK. AI-assisted hackathon build.", 3);
} finally { enc.stdin.end(); await new Promise((r) => enc.on("close", r)); await browser.close(); site.close(); console.log(`${(frames / 5).toFixed(0)} s of video`); }
