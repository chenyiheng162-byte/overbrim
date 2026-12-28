// The whole round from the command line, against BNB Chain's current state. Broadcasts nothing.
//   npm run round -- 5000 5              savings in ppUSDT, bill in USDT
//   npm run round -- 5000 5 file.json    also save it as the page's fallback
import { writeFileSync } from "node:fs";
import { depositsThatFit, earnings, trailingApr, worth } from "../src/budget.ts";
import { readPublicData, Round } from "../src/pool.ts";
import { parseAmount, story, type Step } from "../src/story.ts";
import { diskCache } from "./cache.ts";
// A mistyped amount or a service out of reach gets one line, not a stack trace.
process.on("uncaughtException", (e: any) => {
  console.error(`round failed: ${e?.shortMessage ?? e?.message ?? e}${e?.cause?.message ? ` (${e.cause.message})` : ""}`);
  process.exit(1);
});
const [savings, bill] = [parseAmount(process.argv[2] ?? "5000", 10, 1e6), parseAmount(process.argv[3] ?? "5", 0.01, 1e5)];
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`;
const data = await readPublicData();
const rate = data.rates.at(-1)!.rate;
const alone = data.deposits.filter((d) => depositsThatFit(worth(d.shares, rate) - d.assets, data.deposits, rate) === 1).length;
const facts = { block: Number(data.block), time: data.time, apr30: trailingApr(data.rates, 30)!, rate: Number(rate) / 1e18, relayFee: Number(data.relayFee) / 1e18, deposits: data.deposits.length, alone, earned: earnings(data.deposits, rate) };
console.log(at(), facts);
const round = new Round(data, savings * 2n, diskCache);
const steps: Step[] = [];
for await (const s of story(round, savings, bill, (m) => console.log(at(), " ", m))) {
  steps.push(s);
  console.log(at(), `== ${s.title}\n         knows:  ${s.you.join(" ")}\n         public: ${s.world.join(" ")}`);
  for (const c of s.checks) console.log(`         ${c.ok ? "ok  " : "FAIL"} ${c.text}`);
}
console.log(at(), `${round.chain.receipts.length} simulated transactions, ${round.chain.requests} RPC requests, gas ${round.chain.receipts.map((r) => r.gasUsed).join(" ")}`);
if (process.argv[4]) writeFileSync(process.argv[4], `${JSON.stringify({ ...facts, savings: process.argv[2], bill: process.argv[3], steps }, null, 1)}\n`);
process.exit(steps.every((s) => s.checks.every((c) => c.ok)) ? 0 : 1);
