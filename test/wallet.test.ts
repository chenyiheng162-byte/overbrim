// The real-wallet code, unchanged, against a simulated chain. Needs the internet like live.test.ts; broadcasts nothing.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { parseUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { ADDR } from "../src/pool.ts";
import { Account, Refused, type Holding } from "../src/wallet.ts";
import { diskCache } from "../scripts/cache.ts";
import { World } from "./world.ts";

const usdt = (n: string) => parseUnits(n, 18);
const quiet = () => {};
const [saver, payee, declined, newcomer, broke] = [0, 1, 2, 3, 4].map(() => privateKeyToAccount(generatePrivateKey()));
let world: World;
let undo: () => void;
before(async () => {
  world = await World.make({ [saver.address]: usdt("6000"), [payee.address]: 0n, [declined.address]: usdt("50"), [newcomer.address]: usdt("30"), [broke.address]: 0n });
  undo = world.install();
});
after(() => undo());
const open = (who: typeof saver, sent?: string[]) => Account.open(world.wallet(who, sent), { load: diskCache, keep: false });
const only = (h: Holding[]) => { assert.equal(h.length, 1); return h[0]; };

test("save, be refused, wait, pay through the relayer, get paid, take it all out", { timeout: 1_200_000 }, async () => {
  const a = await open(saver), p = await open(payee);
  await a.save(usdt("5000"), quiet);
  let h = only(await a.holdings());
  assert.equal(h.shares, usdt("5000"), "a standard share count goes in");
  assert.equal(h.state, "screening");
  const spent = usdt("6000") - (await a.funds()).usdt;
  assert.equal(h.putIn, spent, "the savings line is what the deposit cost");

  const bill = await a.readBill(await p.request(usdt("5")));
  await assert.rejects(a.pay(bill, h, quiet), /not approved/);
  await world.approve(h.label);
  h = only(await a.holdings());
  assert.equal(h.state, "ready");
  assert.equal((await a.check(bill, h)).ok, false);
  await assert.rejects(a.pay(bill, h, quiet), /dip into the savings/);
  assert.equal(world.relayed.length, 0, "a refused bill never reaches the relayer");

  world.chain.forward(40 * 86400);
  h = only(await a.holdings());
  assert.equal((await a.check(bill, h)).ok, true);
  world.lie = world.chain.receipts[0].hash;
  await assert.rejects(a.pay(bill, h, quiet), /not our payment/);
  world.lie = undefined;
  h = only(await a.holdings());
  assert.equal(h.shares, usdt("5000"), "a lying relayer changes nothing");
  assert.match(await a.pay(bill, h, quiet), /^0x[0-9a-f]{64}$/);
  assert.equal(world.relayed.length, 1);
  const told = JSON.stringify(world.relayed[0].body).toLowerCase();
  for (const who of [saver, payee]) assert.ok(!told.includes(who.address.slice(2).toLowerCase()), "the relayer is not told who pays or who is paid");

  // A new device with nothing but the wallet finds the savings and the line again.
  h = only(await (await open(saver)).holdings());
  assert.equal(h.putIn, spent);
  assert.ok(h.worth >= spent, "savings whole after the payment");
  h = only(await a.holdings());
  await assert.rejects(a.pay(bill, h, quiet), /already been paid/);

  // The payee's request secrets are in the browser, so a new device needs the backup.
  const backup = await p.backup();
  assert.ok(!backup.includes(payee.address), "the backup is sealed");
  const p2 = await open(payee);
  assert.equal((await p2.holdings()).length, 0);
  await p2.restore(backup);
  const got = only(await p2.holdings());
  assert.equal(got.shares, bill.shares);
  assert.equal(got.putIn, undefined, "money paid to us is not savings");
  await p2.cashOut(got, quiet);
  assert.ok((await p2.funds()).usdt >= usdt("5"));

  await a.cashOut(h, quiet);
  assert.ok((await a.funds()).usdt >= usdt("6000"), "all savings came back");
  assert.equal((await a.holdings()).length, 0);
});

test("a deposit 0xbow has not approved can still leave, in public", { timeout: 600_000 }, async () => {
  const d = await open(declined);
  await d.save(usdt("10"), quiet);
  const h = only(await d.holdings());
  await d.exit(h, quiet);
  assert.ok((await d.funds()).usdt > usdt("49.99"));
});

test("wallets that could lose the money are refused before any transaction", { timeout: 300_000 }, async () => {
  const w = world.wallet(declined, []), sent: string[] = [];
  let n = 0;
  const fickle = { request: async (a: any) => { sent.push(a.method); const r = await w.request(a); return a.method === "eth_signTypedData_v4" && n++ ? `${r.slice(0, 10)}${r[10] === "0" ? "1" : "0"}${r.slice(11)}` : r; } };
  const f = await Account.open(fickle, { load: diskCache, keep: false });
  await assert.rejects(f.save(usdt("10"), quiet), (e) => e instanceof Refused && /differently each time/.test(e.message));
  assert.ok(!sent.includes("eth_sendTransaction"));
  // `declined` registered keys above. A wallet that now derives others must not be allowed to deposit.
  const other = { request: async (a: any) => { const r = await w.request(a); return a.method === "eth_signTypedData_v4" ? `${r.slice(0, 10)}${r[10] === "0" ? "1" : "0"}${r.slice(11)}` : r; } };
  await assert.rejects(Account.open(other, { load: diskCache, keep: false }), /other keys/);
});
test("what is not a payable request is refused with a reason", { timeout: 300_000 }, async () => {
  const p = await open(payee), good = JSON.parse(await p.request(usdt("5")));
  await assert.rejects(p.readBill("hello"), /not a payment request/);
  await assert.rejects(p.readBill(JSON.stringify({ ...good, tokenId: ADDR.usdt })), /another token/);
  await assert.rejects(p.readBill(JSON.stringify({ ...good, expiresAt: "0x1" })), /expired/);
});

// A first-time visitor: the wallet knows only Ethereum, so switching to BNB Chain is answered with 4902 until the chain is added.
test("a wallet that has never heard of BNB Chain is offered it, and approvals match the deposit", { timeout: 600_000 }, async () => {
  const inner = world.wallet(newcomer), asked: { method: string; params?: any }[] = [];
  let chain = "0x1";
  const known = new Set(["0x1"]);
  const cold = { request: async (a: any) => {
    asked.push(a);
    if (a.method === "eth_chainId") return chain;
    if (a.method === "wallet_addEthereumChain") { known.add(a.params[0].chainId); chain = a.params[0].chainId; return null; }
    if (a.method === "wallet_switchEthereumChain") {
      if (!known.has(a.params[0].chainId)) throw Object.assign(new Error("Unrecognized chain ID. Try adding the chain using wallet_addEthereumChain first."), { code: 4902 });
      chain = a.params[0].chainId; return null;
    }
    if (a.method === "eth_sendTransaction") assert.equal(chain, "0x38", "never signs on another chain");
    return inner.request(a);
  } };
  const n = await Account.open(cold, { load: diskCache, keep: false });
  assert.equal(chain, "0x38");
  assert.ok(asked.some((a) => a.method === "wallet_addEthereumChain" && a.params[0].chainId === "0x38"));
  const size = usdt("10"), cost = await n.cost(size);
  await n.save(size, quiet);
  for (const a of asked.filter((x) => x.method === "eth_sendTransaction" && String(x.params[0].data).startsWith("0x095ea7b3"))) {
    const amount = BigInt(`0x${String(a.params[0].data).slice(34 + 40)}`);
    assert.ok(amount <= cost * 101n / 100n, "an approval is for what the deposit costs, not for everything");
  }
});

test("an empty wallet is refused before any transaction, with a reason", { timeout: 300_000 }, async () => {
  const sent: string[] = [], b = await Account.open(world.wallet(broke, sent), { load: diskCache, keep: false });
  await assert.rejects(b.save(usdt("10"), quiet), (e) => e instanceof Refused && /needs about/.test(e.message));
  assert.ok(!sent.includes("eth_sendTransaction"));
});
