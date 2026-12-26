// One round, told step by step. The page, the command line, the tests and the saved run all use this.
import { formatUnits, parseUnits, type Hex } from "viem";
import type { Round } from "./pool.ts";
import type { SimReceipt } from "./simchain.ts";

export interface Check { ok: boolean; text: string }
export interface Step {
  id: "save" | "early" | "wait" | "pay" | "cash";
  title: string;
  /** What the people involved know. */
  you: string[];
  /** What anyone reading BNB Chain would know. */
  world: string[];
  checks: Check[];
  /** Interest above the brim and the cost of the bill, in USDT, for the drawing. */
  jar: { spare: number; need: number };
  day: number;
}

export const usd = (n: bigint, digits = 2) => {
  // Rounded down: never show more money than there is.
  const cut = 10n ** BigInt(18 - digits);
  return Number(formatUnits((n / cut) * cut, 18)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
};
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const num = (n: bigint) => Number(formatUnits(n, 18));

/** True if `value` (an address or an amount) occurs anywhere in the transaction's input or logs. */
export function appearsIn(r: Pick<SimReceipt, "tx" | "logs">, value: Hex | bigint): boolean {
  const needle = (typeof value === "bigint" ? value.toString(16) : value.slice(2)).toLowerCase();
  if (needle.length < 8) throw new Error("too short to search for");
  return [r.tx.from, r.tx.to, r.tx.data, ...r.logs.flatMap((l) => [l.address, l.data, ...l.topics])].some((h) => h.toLowerCase().includes(needle));
}

export class TooSlow extends Error {}

/** True when a payment request's expiry (ms, decimal or hex) has passed.
 *  Checked when the bill is read and again before paying. */
export function requestExpired(expiresAt: unknown, now = Date.now()): boolean {
  return !!expiresAt && now > Number(expiresAt);
}

/** Why something failed, in one clause with no full stop of its own, so the
 *  sentence built around it never ends "..". A service that did not answer is
 *  named as such, whatever the library called it ("HTTP request failed."). */
export function failureReason(why: string): string {
  if (/HTTP request failed|Failed to fetch|Load failed|NetworkError|timed? ?out|took too long| answered \d{3}/i.test(why))
    return "a public service did not answer";
  return why.trim().slice(0, 200).replace(/[\s.]+$/, "") || "something went wrong";
}

export async function* story(round: Round, savings: bigint, bill: bigint, say: (s: string) => void): AsyncGenerator<Step> {
  const need = async () => { const d = await round.check(bill); const rate = await round.rate(); return { d, rate, jar: { spare: num((d.spare * rate) / 10n ** 18n), need: num(((d.bill + d.fee) * rate) / 10n ** 18n) } }; };

  say("Checking 0xbow's copy of the pool tree against the pool contract");
  await round.open();
  say("Building the deposit proof in this tab");
  const saved = await round.save(savings);
  say("Stand-in screening approves the deposit");
  await round.screen();
  const first = await need();
  yield {
    id: "save", day: 0, title: `Save ${usd(savings, 0)} ppUSDT`, jar: first.jar,
    you: [`${usd(round.deposited)} USDT bought ${usd(round.note!.shares, 0)} ppUSDT: 0xbow's wrapper that lends it on Aave v3 while it sits in the shielded pool. A standard size, because an odd one stands out.`],
    world: [`${short(round.saver.address)} deposited ${usd(round.deposited)} USDT into Privacy Pools. Deposits are public.`],
    checks: [{ ok: saved.receipt.logs.length > 0, text: "The pool's own verifier contract accepted the zero-knowledge proof" }],
  };

  say("Asking to pay before there is any interest");
  let refused = false;
  try { await round.pay(bill); } catch (e) { if (!/dip into the savings/.test(String(e))) throw e; refused = true; }
  yield {
    id: "early", day: 0, title: `Try to pay the ${usd(bill)} USDT bill straight away`, jar: first.jar,
    you: [`Refused. Paying now would take ${usd((first.d.short * first.rate) / 10n ** 18n)} USDT out of the savings.`],
    world: ["Nothing. No transaction was made."],
    checks: [{ ok: refused, text: "Overbrim refused before building a proof" }],
  };

  say("Asking the contracts when the interest will cover the bill");
  const days = await round.daysToCover(bill);
  if (days === undefined) throw new TooSlow("At today's rate the interest would need more than two years to cover this bill. Raise the savings or lower the bill.");
  if (days > 0) round.chain.forward(days * 86400);
  const ready = await need();
  yield {
    id: "wait", day: days, title: `${days} days later`, jar: ready.jar,
    you: [`The savings are worth ${usd(await round.valueOf(round.note!.shares), 4)} USDT. ${usd((ready.d.spare * ready.rate) / 10n ** 18n, 4)} of that is above the brim.`],
    world: ["Nothing. Interest is a change in the exchange rate, the same for everyone."],
    checks: [{ ok: ready.d.ok, text: `Interest covers the bill and the ${usd((ready.d.fee * ready.rate) / 10n ** 18n, 4)} USDT relay fee` }],
  };

  const before = round.note!.shares;
  const paid = await round.pay(bill, say);
  const left = await round.valueOf(round.note!.shares);
  const after = await need();
  const hidden = (what: string, value: Hex | bigint): Check => { const seen = appearsIn(paid.receipt, value); return { ok: !seen, text: seen ? `${what} is visible in the transaction` : `${what} appears nowhere in the transaction` }; };
  yield {
    id: "pay", day: days, title: "Pay the bill from the interest", jar: after.jar,
    you: [`The payee got ${usd(bill)} USDT worth of ppUSDT. The savings are still worth ${usd(left, 4)} USDT.`],
    world: [`${short(paid.receipt.tx.from)}, the relayer, sent a private transfer: two new sealed notes${appearsIn(paid.receipt, paid.feeShares) ? ` and its own fee of ${usd(paid.feeShares, 4)} ppUSDT` : ""}.`],
    checks: [
      { ok: left >= round.principal, text: `Savings still whole: ${usd(left, 4)} is not below ${usd(round.principal, 4)}` },
      hidden("The saver's address", round.saver.address), hidden("The payee's address", round.payee.address),
      hidden("The amount of the bill", paid.billShares), hidden("The size of the savings", before),
    ],
  };

  say("The payee scans the pool for payments");
  const found = await round.payeeNotes();
  say("The payee turns it into plain USDT");
  const cash = await round.cashOut(round.payee.address);
  yield {
    id: "cash", day: days, title: "The payee cashes out", jar: after.jar,
    you: [`The payee found the payment with their own keys and withdrew ${usd(cash.got, 4)} USDT. They could also have left it earning.`],
    world: [`${short(round.payee.address)} withdrew ${usd(cash.got, 4)} USDT from the pool. Withdrawals are public; whose deposit paid is not.`],
    checks: [
      { ok: found.length === 1 && cash.got >= bill, text: "The payee received at least the full bill" },
      { ok: !appearsIn(cash.receipt, round.saver.address), text: "The saver's address appears nowhere in the withdrawal" },
    ],
  };
}

export const parseAmount = (s: string, min: number, max: number): bigint => {
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(s.trim())) throw new Error("Enter a plain number, like 5 or 12.50");
  const n = Number(s);
  if (n < min || n > max) throw new Error(`Enter an amount from ${min.toLocaleString("en-US")} to ${max.toLocaleString("en-US")}`);
  return parseUnits(s.trim(), 18);
};
