// A private copy of BNB Chain that lives in one browser tab.
//
// Every "transaction" is appended to a list and the whole list is replayed by a public node with
// eth_simulateV1 on top of one fixed mainnet block. The contracts, their storage and the EVM are the real ones;
// nothing is signed by a user's wallet, broadcast or kept by the node. Time can be moved forward between blocks,
// so Aave interest accrues by Aave's own code.
import {
  custom, keccak256, numberToHex, parseTransaction, recoverTransactionAddress, toHex,
  type Address, type Hex,
} from "viem";

export interface SimTx { from: Address; to: Address; data: Hex; value: bigint }
export interface SimLog { address: Address; topics: Hex[]; data: Hex; blockNumber: Hex; transactionHash: Hex; logIndex: Hex }
export interface SimReceipt { hash: Hex; tx: SimTx; time: number; block: bigint; gasUsed: bigint; logs: SimLog[] }
export type StateOverrides = Record<Address, { balance?: Hex; stateDiff?: Record<Hex, Hex> }>;

/** Public nodes that answer eth_simulateV1, allow browsers and keep recent state (checked 24 December 2026). */
export const RPCS = [
  "https://bsc-rpc.publicnode.com",
  "https://bsc-dataseed.bnbchain.org",
  "https://bsc-dataseed1.defibit.io",
  "https://api.zan.top/bsc-mainnet",
];

/** Thrown when the contracts themselves refuse a call. */
export class SimRevert extends Error {
  constructor(message: string, readonly data: Hex) { super(message); this.name = "SimRevert"; }
}

const MAX_GAS = 30_000_000n;
const lower = (a: string) => a.toLowerCase() as Address;

export class SimChain {
  readonly receipts: SimReceipt[] = [];
  /** Seconds since the epoch, in the simulated chain. */
  time: number;
  /** How many JSON-RPC requests went out. */
  requests = 0;
  private preferred = 0;
  private reads = new Map<string, Promise<Hex>>();

  constructor(readonly pin: { block: bigint; time: number }, private readonly overrides: StateOverrides, private readonly rpcs = RPCS) {
    this.time = pin.time + 60;
  }

  /** The same chain as it was after its first `n` transactions. */
  rewind(n: number): SimChain {
    const c = new SimChain(this.pin, this.overrides, this.rpcs);
    c.receipts.push(...this.receipts.slice(0, n));
    c.time = this.receipts[n]!.time - 1;
    return c;
  }
  get height() { return this.pin.block + BigInt(this.receipts.length); }
  forward(seconds: number) {
    if (!(seconds > 0)) throw new Error("time only moves forward");
    this.time += Math.floor(seconds);
  }

  /** One request to the first node that answers. A node's answer about the EVM (a revert) is not retried. */
  private async post(method: string, params: unknown[]): Promise<any> {
    let last: unknown;
    for (let i = 0; i < this.rpcs.length * 2; i++) {
      const n = (this.preferred + i) % this.rpcs.length;
      try {
        this.requests++;
        const r = await fetch(this.rpcs[n], {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20_000),
        });
        const j = await r.json();
        if (j.error) throw new Error(`${j.error.message ?? "node error"} (${j.error.code})`);
        if (j.result === undefined || j.result === null) throw new Error("empty answer");
        this.preferred = n;
        return j.result;
      } catch (e) {
        last = e;
        if (i >= this.rpcs.length - 1) await new Promise((r) => setTimeout(r, 800));
      }
    }
    throw new Error(`No public BNB Chain node answered: ${(last as Error)?.message ?? last}`);
  }

  private wire(tx: SimTx, gas = MAX_GAS) {
    return { from: tx.from, to: tx.to, data: tx.data, value: numberToHex(tx.value), gas: numberToHex(gas) };
  }

  /** Replays the history, then runs `tx` in one more block. */
  private async run(tx: SimTx, time: number) {
    const history = this.receipts.map((r) => ({ blockOverrides: { time: numberToHex(r.time) }, calls: [this.wire(r.tx)] }));
    const blocks: any[] = [...history, { blockOverrides: { time: numberToHex(time) }, calls: [this.wire(tx)] }];
    blocks[0] = { ...blocks[0], stateOverrides: this.overrides };
    const result = await this.post("eth_simulateV1", [{ blockStateCalls: blocks, validation: false }, numberToHex(this.pin.block)]);
    if (!Array.isArray(result) || result.length < blocks.length) throw new Error("The node returned an incomplete simulation");
    // Every earlier transaction must still succeed, otherwise the state under this call is not what we think it is.
    const tail = result.slice(-blocks.length);
    tail.slice(0, -1).forEach((b: any, i: number) => {
      if (b.calls[0].status !== "0x1") throw new Error(`Replayed transaction ${i + 1} no longer succeeds`);
    });
    return tail[tail.length - 1].calls[0] as { status: Hex; returnData: Hex; gasUsed: Hex; logs: SimLog[]; error?: { message: string; data?: Hex } };
  }

  private revert(c: { returnData: Hex; error?: { message: string; data?: Hex } }) {
    const data = c.error?.data ?? c.returnData ?? "0x";
    return new SimRevert(c.error?.message ?? "execution reverted", data);
  }

  /** A read, now or `ahead` seconds from now. */
  call(tx: SimTx, ahead = 0): Promise<Hex> {
    const time = this.time + 1 + ahead;
    const key = `${this.receipts.length}|${time}|${tx.from}|${tx.to}|${tx.value}|${tx.data}`;
    let hit = this.reads.get(key);
    if (!hit) {
      hit = this.run(tx, time).then((c) => { if (c.status !== "0x1") throw this.revert(c); return c.returnData; });
      this.reads.set(key, hit);
      hit.catch(() => this.reads.delete(key));
    }
    return hit;
  }

  private sending: Promise<unknown> = Promise.resolve();
  /** Appends a transaction. It is only kept if the contracts accept it. */
  send(tx: SimTx): Promise<SimReceipt> {
    const next = this.sending.then(async () => {
      const time = this.time + 1;
      const c = await this.run(tx, time);
      if (c.status !== "0x1") throw this.revert(c);
      const block = this.height + 1n;
      const hash = keccak256(toHex(`${block}:${tx.from}:${tx.to}:${tx.data}`));
      const logs = c.logs.map((l, i) => ({ address: l.address, topics: l.topics, data: l.data, blockNumber: numberToHex(block), transactionHash: hash, logIndex: numberToHex(i) }));
      const receipt: SimReceipt = { hash, tx, time, block, gasUsed: BigInt(c.gasUsed), logs };
      this.receipts.push(receipt);
      this.time = time;
      this.reads.clear();
      return receipt;
    });
    this.sending = next.catch(() => undefined);
    return next;
  }

  /** The JSON-RPC subset viem and the Privacy Pools SDK use. */
  readonly request = async ({ method, params = [] }: { method: string; params?: any }): Promise<any> => {
    const p = params as any[];
    const asTx = (t: any): SimTx => ({ from: lower(t.from ?? "0x0000000000000000000000000000000000000001"), to: t.to, data: t.data ?? t.input ?? "0x", value: BigInt(t.value ?? 0) });
    switch (method) {
      case "eth_chainId": return "0x38";
      case "net_version": return "56";
      case "eth_blockNumber": return numberToHex(this.height);
      case "eth_gasPrice": case "eth_maxPriorityFeePerGas": return numberToHex(50_000_000n);
      case "eth_getTransactionCount": return numberToHex(this.receipts.filter((r) => lower(r.tx.from) === lower(p[0])).length);
      case "eth_call": return this.call(asTx(p[0]));
      case "eth_estimateGas": {
        const c = await this.run(asTx(p[0]), this.time + 1);
        if (c.status !== "0x1") throw this.revert(c);
        return numberToHex((BigInt(c.gasUsed) * 13n) / 10n);
      }
      case "eth_sendRawTransaction": {
        const raw = p[0] as Hex;
        const t = parseTransaction(raw);
        if (t.chainId !== 56 || !t.to) throw new Error("not a BNB Chain call");
        const from = await recoverTransactionAddress({ serializedTransaction: raw as never });
        return (await this.send({ from: lower(from), to: t.to, data: t.data ?? "0x", value: t.value ?? 0n })).hash;
      }
      case "eth_getTransactionReceipt": {
        const r = this.receipts.find((x) => x.hash === p[0]);
        return r ? { transactionHash: r.hash, transactionIndex: "0x0", blockHash: r.hash, blockNumber: numberToHex(r.block), from: r.tx.from, to: r.tx.to,
          cumulativeGasUsed: numberToHex(r.gasUsed), gasUsed: numberToHex(r.gasUsed), effectiveGasPrice: numberToHex(50_000_000n), contractAddress: null, logsBloom: "0x", type: "0x2", status: "0x1",
          logs: r.logs.map((l) => ({ ...l, blockHash: r.hash, transactionIndex: "0x0", removed: false })) } : null;
      }
      case "eth_getTransactionByHash": {
        const r = this.receipts.find((x) => x.hash === p[0]);
        return r ? { hash: r.hash, from: r.tx.from, to: r.tx.to, input: r.tx.data, value: numberToHex(r.tx.value), blockNumber: numberToHex(r.block), blockHash: r.hash, transactionIndex: "0x0", nonce: "0x0", gas: numberToHex(r.gasUsed), gasPrice: "0x2faf080", type: "0x0", v: "0x0", r: "0x0", s: "0x0" } : null;
      }
      case "eth_getBlockByNumber": {
        const tag = p[0] as string;
        const n = /^0x/.test(tag) ? BigInt(tag) : this.height;
        const r = this.receipts.find((x) => x.block === n);
        const time = r?.time ?? (n >= this.height ? this.time : this.pin.time);
        return { number: numberToHex(n), hash: r?.hash ?? keccak256(toHex(`block ${n}`)), parentHash: keccak256(toHex(`block ${n - 1n}`)), timestamp: numberToHex(time), transactions: r ? [r.hash] : [], gasLimit: numberToHex(MAX_GAS), gasUsed: "0x0", baseFeePerGas: "0x0", difficulty: "0x0", extraData: "0x", logsBloom: "0x", miner: "0x0000000000000000000000000000000000000000", nonce: "0x0", size: "0x0", uncles: [], sha3Uncles: "0x", stateRoot: "0x", receiptsRoot: "0x", transactionsRoot: "0x", totalDifficulty: "0x0", mixHash: "0x" };
      }
      // Only simulated blocks have logs here. Mainnet history up to the fixed block comes from 0xbow's snapshot.
      case "eth_getLogs": {
        const f = p[0];
        const from = f.fromBlock && /^0x/.test(f.fromBlock) ? BigInt(f.fromBlock) : 0n;
        const to = f.toBlock && /^0x/.test(f.toBlock) ? BigInt(f.toBlock) : this.height;
        const addresses = f.address ? [f.address].flat().map(lower) : undefined;
        return this.receipts.filter((r) => r.block >= from && r.block <= to).flatMap((r) => r.logs).filter((l) =>
          (!addresses || addresses.includes(lower(l.address))) &&
          (f.topics ?? []).every((t: null | Hex | Hex[], i: number) => t === null || (Array.isArray(t) ? t.includes(l.topics[i]) : t === l.topics[i])),
        ).map((l) => ({ ...l, blockHash: l.transactionHash, transactionIndex: "0x0", removed: false }));
      }
      default: throw new Error(`${method} is not available on the simulated chain`);
    }
  };

  get transport() { return custom({ request: this.request }, { retryCount: 0 }); }
}
