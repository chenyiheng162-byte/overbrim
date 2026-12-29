import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { daysUntil, decide, depositsThatCover, depositsThatFit, earnings, ONE, savingsNeeded, sharesFor, trailingApr, worth } from "../src/budget.ts";
import { download } from "../src/pool.ts";
import { SimChain, SimRevert, type SimTx } from "../src/simchain.ts";
import { Play } from "../src/play.ts";
import { appearsIn, parseAmount, usd } from "../src/story.ts";
import { Account, Refused } from "../src/wallet.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const rand = (max: bigint) => { let n = 0n; for (let i = 0; i < 4; i++) n = (n << 32n) | BigInt(Math.floor(Math.random() * 2 ** 32)); return n % max; };

test("an allowed bill never leaves the savings short, and the payee is never short-changed", () => {
  let [yes, no] = [0, 0];
  for (let i = 0; i < 20_000; i++) {
    const rate = ONE + rand(ONE / 2n), principal = rand(10n ** 24n) + 1n;
    const held = sharesFor(principal, rate) + rand(principal / 50n + 2n);
    const bill = rand(principal / 50n + 2n) + 1n, fee = rand(10n ** 17n);
    const d = decide(held, principal, bill, fee, rate);
    if (!d.ok) { no++; assert.ok(d.short > 0n); continue; }
    yes++;
    assert.ok(worth(held - d.bill - d.fee, rate) >= principal);
    assert.ok(worth(d.bill, rate) >= bill);
  }
  assert.ok(yes > 1000 && no > 1000, `both outcomes exercised: ${yes}/${no}`);
});
test("the limit is exact to one share-wei", () => {
  const rate = (ONE * 101n) / 100n, principal = 5000n * ONE, bill = 5n * ONE, fee = ONE / 50n;
  const keep = sharesFor(principal, rate) + 1n, cost = sharesFor(bill, rate) + 1n + fee;
  assert.equal(decide(keep + cost, principal, bill, fee, rate).ok, true);
  const d = decide(keep + cost - 1n, principal, bill, fee, rate);
  assert.deepEqual([d.ok, d.short], [false, 1n]);
});
test("nonsense amounts are errors, not decisions", () => {
  for (const a of [[1n, 1n, 0n, 0n, ONE], [1n, 1n, 1n, -1n, ONE], [1n, 1n, 1n, 0n, 0n], [-1n, 1n, 1n, 0n, ONE]] as const)
    assert.throws(() => decide(...(a as [bigint, bigint, bigint, bigint, bigint])));
  for (const s of ["", "-5", "1e9", "5,000", "0x10", "1.1234567", "NaN"]) assert.throws(() => parseAmount(s, 0, 1e9), s);
  assert.throws(() => parseAmount("5", 10, 100));
  assert.equal(parseAmount(" 12.50 ", 0, 100), 125n * 10n ** 17n);
});
test("displayed money is rounded down", () => assert.equal(usd(4999_999n * 10n ** 15n), "4,999.99"));
test("rate history", () => {
  const day = 86400, at = (d: number, r: bigint) => ({ t: d * day, rate: r });
  assert.equal(trailingApr([at(0, ONE), at(10, ONE)], 30), undefined);
  assert.ok(Math.abs(trailingApr([at(0, ONE), at(10, ONE), at(40, (ONE * 101n) / 100n)], 30)! - 0.01 * 365 / 30) < 1e-9);
  assert.equal(daysUntil(5000, 4.98, 0.02, 0.0365), 10);
  assert.ok(Math.abs(savingsNeeded(5, 0, 0.0365) - 5000 / 3) < 1e-6);
});
test("an interest-only withdrawal is matched to the deposits it fits", () => {
  const rate = (ONE * 11n) / 10n, d = (n: bigint) => ({ assets: n * ONE, shares: n * ONE });
  const all = [d(100n), d(100n), d(250n)];
  assert.equal(depositsThatFit(10n * ONE, all, rate), 2);
  assert.equal(depositsThatFit(25n * ONE, all, rate), 1);
  assert.equal(depositsThatFit(17n * ONE, all, rate), 0);
});
test("searching a transaction for something that must not be there", () => {
  const tx = { from: "0x01", to: "0x02", data: "0xAAdeadbeef99", value: 0n } as unknown as SimTx;
  assert.equal(appearsIn({ tx, logs: [] }, "0xDEADBEEF"), true);
  assert.equal(appearsIn({ tx, logs: [] }, 0xdeadbeefn), true);
  assert.equal(appearsIn({ tx, logs: [] }, "0xdeadbeee"), false);
  assert.throws(() => appearsIn({ tx, logs: [] }, 5n), /too short/);
});

// The simulated chain, against a scripted node.
const A = "0x00000000000000000000000000000000000000aa" as const, B = "0x00000000000000000000000000000000000000bb" as const;
const tx = (data: `0x${string}`): SimTx => ({ from: A, to: B, data, value: 0n });
const okCall = { status: "0x1", returnData: "0x01", gasUsed: "0x5208", logs: [] };
function node(answer: (blocks: any[], n: number) => any) {
  const seen: any[] = [];
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    const { params } = JSON.parse(String(init.body)); seen.push(params);
    return new Response(JSON.stringify(answer(params[0].blockStateCalls, seen.length)));
  }) as typeof fetch;
  return seen;
}
test("history is replayed on the fixed block, in order, with time moved forward", async () => {
  const seen = node((b) => ({ result: b.map(() => ({ calls: [okCall] })) }));
  const c = new SimChain({ block: 100n, time: 1000 }, {}, ["http://a"]);
  await c.send(tx("0x01")); c.forward(86400); await c.send(tx("0x02")); await c.call(tx("0x03"), 500);
  const [sim, block] = seen.at(-1);
  assert.equal(block, "0x64");
  assert.deepEqual(sim.blockStateCalls.map((b: any) => b.calls[0].data), ["0x01", "0x02", "0x03"]);
  const times = sim.blockStateCalls.map((b: any) => Number(b.blockOverrides.time));
  assert.ok(times[1] - times[0] > 86400 && times[2] - times[1] > 500);
  assert.equal(c.rewind(1).receipts.length, 1);
});
test("a refused transaction is not kept, and a refusal is not retried on another node", async () => {
  const seen = node((b) => ({ result: b.map(() => ({ calls: [{ ...okCall, status: "0x0", error: { message: "no", data: "0x1234" } }] })) }));
  const c = new SimChain({ block: 1n, time: 1 }, {}, ["http://a", "http://b"]);
  await assert.rejects(c.send(tx("0x01")), (e: SimRevert) => e instanceof SimRevert && e.data === "0x1234");
  assert.deepEqual([c.receipts.length, seen.length], [0, 1]);
});
test("a silent node is skipped, and history that no longer replays is an error", async () => {
  node((b, n) => (n === 1 ? { error: { code: 1, message: "busy" } } : { result: b.map(() => ({ calls: [okCall] })) }));
  const c = new SimChain({ block: 1n, time: 1 }, {}, ["http://a", "http://b"]);
  await c.send(tx("0x01"));
  node((b) => ({ result: b.map((_, i) => ({ calls: [i ? okCall : { ...okCall, status: "0x0" }] })) }));
  await assert.rejects(c.call(tx("0x02")), /no longer succeeds/);
});
test("methods the simulation does not model are refused, not faked", async () => {
  await assert.rejects(new SimChain({ block: 1n, time: 1 }, {}).request({ method: "eth_getProof" }), /not available/);
});
test("the page's saved run is a complete, passing round", () => {
  const r = JSON.parse(readFileSync(new URL("../web/public/recorded.json", import.meta.url), "utf8"));
  assert.deepEqual(r.steps.map((s: any) => s.id), ["save", "early", "wait", "pay", "cash"]);
  assert.ok(r.steps.every((s: any) => s.checks.length && s.checks.every((c: any) => c.ok)));
});

test("a circuit file is fetched again, then from the mirror, when GitHub refuses", async () => {
  const asked: string[] = [];
  const serve = (good: (host: string, n: number) => boolean) => { asked.length = 0; globalThis.fetch = (async (u: string) => { const { host } = new URL(u); asked.push(host); return good(host, asked.length) ? new Response("file") : new Response("no", { status: 503 }); }) as typeof fetch; };
  const get = () => download("Qm", "https://github.test/a", undefined, 0).then((b) => new TextDecoder().decode(b));
  serve((_h, n) => n === 2);
  assert.equal(await get(), "file"); assert.deepEqual(asked, ["github.test", "github.test"]);
  serve((h) => h !== "github.test");
  assert.equal(await get(), "file"); assert.deepEqual(asked, ["github.test", "github.test", "gateway.pinata.cloud"]);
  serve(() => false);
  await assert.rejects(get(), /503 from github\.test/); assert.equal(asked.length, 4);
});
test("a circuit download that goes silent moves to the mirror", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (u: string) => { const { host } = new URL(u); asked.push(host); return host === "github.test" ? new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(3)); } })) : new Response("file"); }) as typeof fetch;
  const seen: number[] = [];
  assert.equal(new TextDecoder().decode(await download("Qm", "https://github.test/a", (n) => seen.push(n), 0, 20)), "file");
  assert.deepEqual([asked, seen], [["github.test", "gateway.pinata.cloud"], [3, 4]]);
});
test("a host that never answers is left for the mirror, and a file that waits its turn is not", async () => {
  const asked: string[] = [];
  globalThis.fetch = ((u: string) => { const { host } = new URL(u); asked.push(host); return host === "silent.test" ? new Promise(() => {}) : Promise.resolve(new Response("file")); }) as typeof fetch;
  await download("Qm", "https://silent.test/a", () => {}, 0, 20);
  assert.deepEqual(asked, ["silent.test", "gateway.pinata.cloud"]);
  // One host sends the first file for 300 ms and only then the second one. Neither is asked for elsewhere.
  asked.length = 0;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  globalThis.fetch = (async (u: string) => {
    asked.push(u);
    return new Response(new ReadableStream({ async start(c) { for (let i = 0; i < 6; i++) { await sleep(50); if (u.endsWith("/a")) c.enqueue(new Uint8Array(1)); } c.enqueue(new Uint8Array(1)); c.close(); } }));
  }) as typeof fetch;
  const [a, b] = await Promise.all([download("Qa", "https://busy.test/a", () => {}, 0, 200), download("Qb", "https://busy.test/b", () => {}, 0, 200)]);
  assert.deepEqual([a.length, b.length, asked.length], [7, 1, 2]);
});
test("one wait is enough for the hands-on part at any rate", () => {
  for (const apr30 of [0.004, 0.0121, 0.0139, 0.025]) {
    const bill = 5n * ONE, p = new Play({ rate: 1.0064, apr30, relayFee: 0.0228 }, 5000n * ONE);
    assert.equal(p.pay(bill).kind, "refused");
    p.wait(p.nextWait(bill));
    assert.equal(p.pay(bill).kind, "paid", `at ${apr30}`); assert.equal(p.pay(bill).kind, "refused", `at ${apr30}`);
  }
});
test("the hands-on part refuses, says how long to wait, pays then, and refuses the next bill", () => {
  const bill = 5n * ONE, p = new Play({ rate: 1.0064, apr30: 0.0139, relayFee: 0.0228 }, 5000n * ONE);
  const no = p.pay(bill);
  assert.equal(no.kind, "refused"); assert.equal(p.held, 5000n * ONE);
  p.wait(no.daysMore! - 1); assert.equal(p.pay(bill).kind, "refused");
  p.wait(1); assert.equal(p.pay(bill).kind, "paid");
  assert.ok(worth(p.held, p.rateOn(p.day)) >= p.principal);
  assert.equal(p.pay(bill).kind, "refused"); assert.equal(p.paid, 1);
  assert.equal(new Play({ rate: 1, apr30: 0.0139, relayFee: 0.02 }, 10n * ONE).pay(bill).daysMore, undefined);
});
test("the deposits that could have paid a bill are counted from their interest, not their size", () => {
  const rate = (11n * ONE) / 10n;
  const earned = earnings([{ assets: 100n * ONE, shares: 100n * ONE }, { assets: 1100n * ONE, shares: 1000n * ONE }, { assets: 20n * ONE, shares: 20n * ONE }], rate);
  assert.deepEqual(earned, [10, 2, 0]);
  assert.deepEqual([1, 2, 5, 11].map((c) => depositsThatCover(c, earned)), [2, 2, 1, 0]);
});

test("the lockfile installs from the public npm registry, not a regional mirror", () => {
  const lock = readFileSync(new URL("../package-lock.json", import.meta.url), "utf8");
  assert.deepEqual([...new Set([...lock.matchAll(/"resolved": "https:\/\/([^/"]+)/g)].map((m) => m[1]))], ["registry.npmjs.org"]);
});

test("the command-line round answers a mistyped amount with one line, not a stack trace", () => {
  const r = spawnSync(process.execPath, ["--import", "tsx", "scripts/round.ts", "abc", "5"], { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim(), "round failed: Enter a plain number, like 5 or 12.50");
});

test("a deposit the router prices above the wallet's USDT stops before any approval", async () => {
  const sent: unknown[] = [];
  const stub = Object.assign(Object.create(Account.prototype), {
    signature: "0x01", provider: { request: async () => "0x01" }, circuits: { preload: async () => {} },
    funds: async () => ({ usdt: 10n * 10n ** 18n, bnb: 1n }), cost: async () => 10n * 10n ** 18n,
    needGas: async () => {}, register: async () => {}, send: async (tx: unknown) => { sent.push(tx); return "0x"; },
    session: { yield: { deposit: { prepareYieldDeposit: async () => ({ underlyingNeeded: 10n * 10n ** 18n + 1n, approvalTxs: [{}], depositTx: {} }) } } },
  });
  await assert.rejects(stub.save(10n ** 19n, () => {}), (e) => e instanceof Refused && /router asks 10\.01 USDT.*holds 10\. No USDT/.test(e.message));
  assert.equal(sent.length, 0);
});

test("an address in a failed run's message cannot widen a phone page", () => {
  const css = readFileSync(new URL("../web/src/style.css", import.meta.url), "utf8");
  assert.match(css, /^#now\{[^}]*overflow-wrap:anywhere/m);
});
