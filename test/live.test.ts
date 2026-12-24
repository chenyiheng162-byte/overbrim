// Needs the internet: 0xbow's public service, a public BNB Chain node and, once, 0xbow's circuit files. Broadcasts nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseUnits, type Hex } from "viem";
import { readPublicData, Round } from "../src/pool.ts";
import { SimRevert } from "../src/simchain.ts";
import { story, TooSlow, type Step } from "../src/story.ts";
import { diskCache } from "../scripts/cache.ts";

test("a full round on the official contracts, then forgeries of its payment", { timeout: 900_000 }, async () => {
  const round = new Round(await readPublicData(), parseUnits("10000", 18), diskCache);
  const steps: Step[] = [];
  for await (const s of story(round, parseUnits("5000", 18), parseUnits("5", 18), () => {})) steps.push(s);
  assert.equal(steps.length, 5);
  for (const s of steps) for (const c of s.checks) assert.ok(c.ok, `${s.title}: ${c.text}`);

  // The savings are still whole after a second month, and a third bill straight after is refused.
  round.chain.forward(40 * 86400);
  await round.pay(parseUnits("5", 18));
  assert.ok((await round.valueOf(round.note!.shares)) >= round.principal);
  await assert.rejects(round.pay(parseUnits("5", 18)), /dip into the savings/);

  // The real contracts are at work: the original payment replays, and changing one bit of anything it says does not.
  const i = round.chain.receipts.findIndex((r) => r.tx.from.toLowerCase() === round.data.relayer.toLowerCase());
  const { tx } = round.chain.receipts[i];
  await round.chain.rewind(i).call(tx);
  // Word positions in transact(): the eight proof elements, the spent note's nullifier, both new notes, the fee, its
  // token, the relayer (twice), and the sealed text of both notes. The rest is ABI offsets, lengths and padding.
  const words = [3, 4, 5, 6, 7, 8, 9, 10, 27, 29, 31, 33, 35, 38, 41, 51, 61];
  let forged = 0;
  for (const w of words) {
    const at = 10 + w * 64 + 63;
    const data = (tx.data.slice(0, at) + (parseInt(tx.data[at], 16) ^ 1).toString(16) + tx.data.slice(at + 1)) as Hex;
    await assert.rejects(round.chain.rewind(i).call({ ...tx, data }), SimRevert, `word ${w} changed but accepted`);
    forged++;
  }
  console.log(`${forged} forged payments rejected`);
});
test("savings too small for the bill are reported, not waited for", { timeout: 600_000 }, async () => {
  const round = new Round(await readPublicData(), parseUnits("40", 18), diskCache);
  await assert.rejects(async () => { for await (const _ of story(round, parseUnits("20", 18), parseUnits("50", 18), () => {})); }, TooSlow);
});
