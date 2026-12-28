// The wallet part's buttons, with a stand-in page and account. No browser and no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Account, REPLACED } from "../src/wallet.ts";
import { walletPart } from "../web/src/wallet-ui.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));
const E18 = 10n ** 18n;

/** Just enough of an element for the wallet part. */
function element(): any {
  return { value: "", textContent: "", className: "", hidden: false, disabled: false, dataset: {}, children: [],
    append(...items: any[]) { this.children.push(...items); }, replaceChildren(...items: any[]) { this.children = items; }, scrollIntoView() {} };
}

/** Opens the wallet part with a fake account whose methods are `over`, and returns the page. */
async function page(over: Record<string, unknown>) {
  const els = new Map<string, any>();
  const $ = (id: string) => els.get(id) ?? els.set(id, element()).get(id);
  Object.assign(globalThis, {
    document: { getElementById: $, createElement: element, querySelectorAll: (sel: string) => sel.includes("#w-restore") ? [$("w-restore")] : [], body: element() },
    window: { ethereum: { request: async () => null } },
    Option: class {},
  });
  const holding = { commitment: "0x1", label: "0x1", shares: 100n * E18, worth: 100n * E18, state: "ready", putIn: 90n * E18, spare: 10n * E18 };
  const account = {
    address: "0x0000000000000000000000000000000000000001",
    holdings: async () => [holding], funds: async () => ({ usdt: 0n, bnb: 0n }), wrapped: async () => 0n,
    readBill: async (raw: string) => ({ tag: "0x2", shares: E18, worth: E18, raw: raw.trim() }),
    check: async () => ({ ok: true, bill: E18, fee: 0n, spare: 10n * E18, short: 0n }),
    ...over,
  };
  const open = Account.open;
  Account.open = async () => account as never;
  walletPart((() => {}) as never, () => "");
  const press = async (id: string) => { $(id).onclick(); for (let i = 0; i < 5; i++) await tick(); };
  await press("w-connect");
  Account.open = open;
  return { $, press };
}

test("a request edited while it is being checked cannot be paid", async () => {
  let answer!: () => void;
  const held = new Promise<void>((r) => { answer = r; });
  const { $, press } = await page({ check: async () => { await held; return { ok: true, bill: E18, fee: 0n, spare: 10n * E18, short: 0n }; } });
  $("w-bill").value = "the first request";
  await press("w-check");
  $("w-bill").value = "another request";
  $("w-bill").oninput();
  answer();
  for (let i = 0; i < 5; i++) await tick();
  assert.equal($("w-pay").hidden, true);
  assert.match($("w-now").textContent, /changed while it was being checked/);
});

test("an amount edited while the request is being written does not show the old request", async () => {
  let answer!: () => void;
  const held = new Promise<void>((r) => { answer = r; });
  const { $, press } = await page({ request: async () => { await held; return "a request for 5"; } });
  $("w-made").hidden = true;
  $("w-amount").value = "5";
  await press("w-ask");
  $("w-amount").value = "50";
  $("w-amount").oninput();
  answer();
  for (let i = 0; i < 5; i++) await tick();
  assert.equal($("w-made").hidden, true);
  assert.equal($("w-request").value, "");
  assert.match($("w-now").textContent, /amount changed/);
});

test("a payment that went through is not reported as failed because the list could not be read again", async () => {
  let paid = false;
  const { $, press } = await page({
    pay: async () => { paid = true; return "0xabc"; },
    funds: async () => { if (paid) throw new Error("HTTP request failed."); return { usdt: 0n, bnb: 0n }; },
  });
  $("w-bill").value = "a request";
  await press("w-check");
  await press("w-pay");
  assert.match($("w-now").textContent, /^Paid\. The relayer's transaction is 0xabc\./);
  assert.match($("w-now").textContent, /press Refresh/);
  assert.notEqual($("w-now").className, "bad");
});

test("a restored backup is not reported as failed because the list could not be read again", async () => {
  let restored = false;
  const { $ } = await page({
    restore: async () => { restored = true; },
    funds: async () => { if (restored) throw new Error("HTTP request failed."); return { usdt: 0n, bnb: 0n }; },
  });
  $("w-restore").onchange({ target: { files: [{ text: async () => "{}" }], value: "backup.json" } });
  for (let i = 0; i < 5; i++) await tick();
  assert.equal(restored, true);
  assert.match($("w-now").textContent, /^Backup restored\..*press Refresh/);
  assert.notEqual($("w-now").className, "bad");
});

test("a pending refresh cannot race a backup restore or a second refresh", async () => {
  let reads = 0, restores = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const { $, press } = await page({
    wrapped: async () => { if (++reads > 1) await held; return 0n; },
    restore: async () => { restores++; },
  });
  await press("w-refresh");
  assert.equal($("w-restore").disabled, true);
  assert.equal($("w-list").children.length, 0);
  $("w-restore").onchange({ target: { files: [{ text: async () => "{}" }] } });
  await press("w-refresh");
  assert.deepEqual([reads, restores], [2, 0]);
  release();
  await tick();
  assert.equal($("w-restore").disabled, false);
  assert.equal($("w-list").children.length, 1);
});

test("an interrupted refresh leaves no previous balance or actions in view", async () => {
  let offline = false;
  const { $, press } = await page({
    wrapped: async () => { if (offline) throw new Error("HTTP request failed."); return 0n; },
  });
  assert.equal($("w-list").children.length, 1);
  offline = true;
  await press("w-refresh");
  assert.match($("w-now").textContent, /Press Refresh/);
  assert.equal($("w-who").textContent, "");
  assert.equal($("w-list").children.length, 0);
  $("w-bill").value = "a request";
  await press("w-check");
  assert.equal($("w-pay").hidden, true);
  assert.match($("w-now").textContent, /Press Refresh/);
});

test("finishing a payment leaves a newly pasted request intact and unchecked", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const { $, press } = await page({ pay: async () => { await held; return "0xabc"; } });
  $("w-bill").value = "first request";
  await press("w-check");
  await press("w-pay");
  $("w-bill").value = "next request";
  $("w-bill").oninput();
  release();
  await tick();
  assert.match($("w-now").textContent, /^Paid\./);
  assert.equal($("w-bill").value, "next request");
  assert.equal($("w-pay").hidden, true);
});

// 0xbow's feed can list a deposit later than the chain shows its note, so right after Save the cost is unknown.
test("a deposit of ours that the feed has not listed yet is not called a payment to us", async () => {
  const note = { commitment: "0x1", label: "0x1", shares: 10n * E18, worth: 10n * E18 };
  const { $ } = await page({ holdings: async () => [{ ...note, state: "screening" }, { ...note, commitment: "0x2", state: "ready" }] });
  const [waiting, paid] = $("w-list").children.map((li: any) => li.children[0].textContent);
  assert.doesNotMatch(waiting, /Paid to you|Savings/);
  assert.match(waiting, /^In the pool: worth 10\.0000 USDT\..*waiting for 0xbow's screening/);
  assert.match(paid, /^Paid to you: 10\.0000 USDT\./);
});

test("a cancelled transaction is said plainly, also when the SDK has wrapped it", async () => {
  const { $, press } = await page({ save: async () => { throw new Error(`Wait for receipt failed: ${REPLACED}`); } });
  await press("w-save");
  assert.equal($("w-now").textContent, REPLACED);
});
