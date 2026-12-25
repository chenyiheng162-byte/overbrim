// The one rule of Overbrim, as plain integer arithmetic: a bill may only be paid from what is above the brim.
// "Shares" are ppUSDT (18 decimals); "assets" are USDT (18 decimals on BNB Chain).

export const ONE = 10n ** 18n;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** Fewest shares worth at least `assets` at `rate` (USDT per whole share, 1e18-scaled). */
export const sharesFor = (assets: bigint, rate: bigint) => ceilDiv(assets * ONE, rate);
/** What `shares` are worth, rounded down. */
export const worth = (shares: bigint, rate: bigint) => (shares * rate) / ONE;

export interface Decision {
  ok: boolean;
  /** Shares that must stay so the savings are still whole. Rounded up. */
  keep: bigint;
  /** Shares above the brim. */
  spare: bigint;
  /** Shares the payee gets. */
  bill: bigint;
  /** Shares the relayer gets. */
  fee: bigint;
  /** Shares missing, when refused. */
  short: bigint;
}

/** Shares to ask for so the payee is never short. One share-wei of slack covers the wrapper's own rounding. */
export const billShares = (assets: bigint, rate: bigint) => sharesFor(assets, rate) + 1n;

/** The rule, for a bill already stated in shares, as a payment request does. */
export function decideShares(held: bigint, principal: bigint, bill: bigint, fee: bigint, rate: bigint): Decision {
  if (rate <= 0n || principal < 0n || bill <= 0n || fee < 0n || held < 0n) throw new Error("bad amounts");
  const keep = sharesFor(principal, rate) + 1n;
  const spare = held > keep ? held - keep : 0n;
  const need = bill + fee;
  return { ok: need <= spare, keep, spare, bill, fee, short: need > spare ? need - spare : 0n };
}
export function decide(held: bigint, principal: bigint, billAssets: bigint, fee: bigint, rate: bigint): Decision {
  if (rate <= 0n || billAssets <= 0n) throw new Error("bad amounts");
  return decideShares(held, principal, billShares(billAssets, rate), fee, rate);
}

/**
 * Deposit sizes on offer, in whole ppUSDT. 0xbow's docs ask apps to deposit standard share amounts: a round USDT amount
 * buys a share count that records the day's rate, and so stands out in the pool.
 */
export const SIZES = [10, 100, 1000, 5000, 10000] as const;

export interface RatePoint { t: number; rate: bigint }

/** Yearly growth of one share over the last `days` of history, as a plain fraction. Undefined if history is too short. */
export function trailingApr(points: RatePoint[], days = 30): number | undefined {
  if (points.length < 2) return undefined;
  const last = points[points.length - 1];
  const from = last.t - days * 86400;
  if (points[0].t > from) return undefined;
  let first = points[0];
  for (const p of points) { if (p.t > from) break; first = p; }
  const span = last.t - first.t;
  if (span <= 0) return undefined;
  return ((Number(last.rate) / Number(first.rate) - 1) * 365 * 86400) / span;
}

/** Savings needed for the interest to cover `bill` plus `fee` every 30 days. Dollars in, dollars out. */
export const savingsNeeded = (bill: number, fee: number, apr: number) => ((bill + fee) * 365) / 30 / apr;
/** Whole days until interest on `savings` covers one bill and its fee. */
export const daysUntil = (savings: number, bill: number, fee: number, apr: number) => Math.ceil(((bill + fee) * 365) / (savings * apr));

export interface PublicDeposit { assets: bigint; shares: bigint }
/**
 * Why Overbrim does not simply withdraw the interest. A withdrawal's amount is public and so is every deposit, so an
 * "interest only" withdrawal can be compared with what each deposit has earned. Returns how many deposits fit.
 */
export function depositsThatFit(withdrawn: bigint, deposits: PublicDeposit[], rate: bigint, tolerancePpm = 1000n): number {
  return deposits.filter((d) => {
    const earned = worth(d.shares, rate) - d.assets;
    const gap = earned > withdrawn ? earned - withdrawn : withdrawn - earned;
    return earned > 0n && gap * 1_000_000n <= withdrawn * tolerancePpm;
  }).length;
}
/**
 * How well the payee's public cash-out hides whose interest paid it. Somebody who knows the payer uses Overbrim can rule
 * out every deposit that has not earned the bill and the fee yet. Returns how many are left. All amounts in USDT.
 */
export const depositsThatCover = (cost: number, earned: number[]): number => earned.filter((e) => e >= cost).length;
/** What each deposit has earned so far, in USDT, largest first, to a hundredth. */
export const earnings = (deposits: PublicDeposit[], rate: bigint): number[] =>
  deposits.map((d) => Math.max(0, Math.floor(Number(worth(d.shares, rate) - d.assets) / 1e16) / 100)).sort((a, b) => b - a);
/** Below this many, the page warns before a bill is paid. */
export const FEW = 5;
