// The hands-on part of the page: the reader is the saver, and presses Pay and Wait. Nothing is proved or sent here.
// It is the app's own rule (budget.ts) applied to the real exchange rate, moved forward at the last 30 days' rate.
import { decide, ONE, worth, type Decision } from "./budget.ts";

/** The figures the page reads from 0xbow's public service, as plain numbers. */
export interface PlayFacts { rate: number; apr30: number; relayFee: number }
export type Move = { kind: "paid" | "refused"; decision: Decision; rate: bigint; daysMore?: number };

const wei = (n: number) => BigInt(Math.round(n * 1e9)) * 10n ** 9n;

export class Play {
  day = 0;
  paid = 0;
  held: bigint;
  readonly principal: bigint;
  constructor(readonly facts: PlayFacts, readonly shares: bigint) {
    this.held = shares;
    this.principal = worth(shares, this.rateOn(0));
  }
  rateOn(day: number): bigint { return wei(this.facts.rate * (1 + (this.facts.apr30 * day) / 365)); }
  look(bill: bigint, day = this.day): Decision { return decide(this.held, this.principal, bill, wei(this.facts.relayFee), this.rateOn(day)); }
  wait(days: number) { this.day += days; }
  /** Days still to wait before this bill is allowed. Undefined when that is more than ten years. */
  daysMore(bill: bigint, limit = 3650): number | undefined {
    if (!this.look(bill, this.day + limit).ok) return undefined;
    let [no, yes] = [-1, limit];
    while (yes - no > 1) { const mid = (no + yes) >> 1; if (this.look(bill, this.day + mid).ok) yes = mid; else no = mid; }
    return yes;
  }
  /** What one press of Wait skips: just enough for this bill, whatever the rate is that day, or 30 days when the bill is covered or hopeless. */
  nextWait(bill: bigint): number { return this.daysMore(bill) || 30; }
  pay(bill: bigint): Move {
    const decision = this.look(bill), rate = this.rateOn(this.day);
    if (!decision.ok) return { kind: "refused", decision, rate, daysMore: this.daysMore(bill) };
    this.held -= decision.bill + decision.fee;
    this.paid++;
    return { kind: "paid", decision, rate };
  }
  /** Interest above the brim and the cost of the bill, in USDT, for the drawing. */
  jar(bill: bigint) {
    const d = this.look(bill), usd = (shares: bigint) => Number((shares * this.rateOn(this.day)) / ONE) / 1e18;
    return { spare: usd(d.spare), need: usd(d.bill + d.fee) };
  }
}
