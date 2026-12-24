// A stand-in outside world for src/wallet.ts: the same addresses and URLs, answered from a simulated chain.
// The wallet code under test is not changed or told. Real: the contracts, 0xbow's published tree, feeds and signed fee
// quotes. Stood in for: the user's wallet, screening of our own deposits, the indexer's rows for them, and the relayer's
// submission, which is rebuilt here from the HTTP request alone.
import { decodeEventLog, encodeFunctionData, parseAbi, toHex, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { MerkleService, PoseidonHashService } from "@0xbow/privacy-pools-v2-sdk";
import { ADDR, ASP_URL, publishRoot, readPublicData, RELAYER_URL, startingState, type PublicData } from "../src/pool.ts";
import { SimChain } from "../src/simchain.ts";
import { READ_RPC, type Provider } from "../src/wallet.ts";

const POOL = parseAbi([
  "struct Proof { uint256[2] pA; uint256[2][2] pB; uint256[2] pC; uint256[][] pubSignals; }", "struct Params { address processor; bytes data; }", "struct NoteData { bytes32 hint; bytes data; }",
  "function transact(Proof proof, Params params, NoteData[] notes)",
]);
const EVENTS = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)", "event Deposited(uint256 outputCommitment, address indexed asset, uint256 depositedValue, address indexed caller)"]);

/** The pool takes the public signals in groups: spent nullifiers, new notes, then six single values. */
const grouped = (s: bigint[], spent: number, made: number) => [s.slice(0, spent), s.slice(spent, spent + made), ...s.slice(spent + made).map((x) => [x])];

export class World {
  readonly chain: SimChain;
  /** What the relayer was asked to send. */
  readonly relayed: { from: Address; body: any }[] = [];
  /** Makes the relayer answer with this hash and send nothing. */
  lie?: Hex;
  private frozen = new Map<string, Promise<any>>();
  private labels: Hex[];
  private constructor(readonly data: PublicData, people: Record<Address, bigint>, private hasher: any, private merkle: any) {
    this.labels = [...data.approved];
    this.chain = new SimChain({ block: data.block, time: data.time }, startingState(data.relayer, people));
  }
  static async make(people: Record<Address, bigint>) {
    const hasher = await PoseidonHashService.create();
    // The fixed block comes from 0xbow's snapshot, so the wallet code must be served that same snapshot, not a newer one.
    const real = globalThis.fetch, seen = new Map<string, Promise<any>>();
    globalThis.fetch = (async (url: any, init?: RequestInit) => { const r = await real(url, init); if (r.ok && !init?.method) seen.set(String(url), r.clone().json()); return r; }) as typeof fetch;
    try {
      const world = new World(await readPublicData(), people, hasher, new MerkleService({ hashService: hasher }));
      world.frozen = seen;
      return world;
    } finally { globalThis.fetch = real; }
  }

  /** The user's wallet: signs messages for real, "sends" to the simulated chain. */
  wallet(account: PrivateKeyAccount, sent: string[] = []): Provider {
    return { request: async ({ method, params }) => {
      sent.push(method);
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [account.address];
      if (method === "eth_signTypedData_v4") { const { types: { EIP712Domain: _, ...types }, ...rest } = JSON.parse(params[1]); return account.signTypedData({ types, ...rest }); }
      if (method === "eth_sendTransaction") {
        const t = params[0];
        return (await this.chain.send({ from: account.address.toLowerCase() as Address, to: t.to, data: t.data ?? "0x", value: BigInt(t.value ?? 0) })).hash;
      }
      return this.chain.request({ method, params });
    } };
  }
  /** Sends this process's own requests here too. Returns the undo. */
  install(): () => void {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const a = await this.answer(String(input.url ?? input), init?.method ?? "GET", init?.body ? String(init.body) : undefined, real);
      return a === undefined ? real(input, init) : new Response(JSON.stringify(a), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return () => { globalThis.fetch = real; };
  }
  /** Screening approves a deposit. */
  async approve(label: Hex) { this.labels.push(this.hasher.hash([label])); await publishRoot(this.chain, await this.merkle.computeRoot(this.labels)); }

  private freeze(url: string, get: typeof fetch) {
    let p = this.frozen.get(url);
    if (!p) this.frozen.set(url, p = get(url).then((r) => r.json()));
    return p;
  }
  /** The indexer's row for each simulated deposit: the pool's commitment, and the USDT the depositor paid in that transaction. */
  private facts() {
    return this.chain.receipts.filter((r) => r.tx.to.toLowerCase() === ADDR.router.toLowerCase()).flatMap((r) => {
      const events = r.logs.flatMap((l) => { try { return [{ at: l.address.toLowerCase(), ...decodeEventLog({ abi: EVENTS, data: l.data, topics: l.topics as any }) }]; } catch { return []; } });
      const deposit = events.find((e) => e.eventName === "Deposited" && e.at === ADDR.pool.toLowerCase());
      if (!deposit) return [];
      let paid = 0n;
      for (const e of events) if (e.eventName === "Transfer" && e.at === ADDR.usdt.toLowerCase()) {
        const a = e.args as { from: Address; to: Address; value: bigint };
        if (a.from.toLowerCase() === r.tx.from) paid += a.value;
        if (a.to.toLowerCase() === r.tx.from) paid -= a.value;
      }
      const d = deposit.args as { outputCommitment: bigint; depositedValue: bigint };
      return [{ id: "999999", outputCommitment: d.outputCommitment.toString(), asset: ADDR.ppUSDT.toLowerCase(), grossUnderlying: paid.toString(), noteShares: d.depositedValue.toString() }];
    });
  }

  /** Answers a request the wallet code makes, or undefined to let it through to the real service. */
  async answer(url: string, method: string, body: string | undefined, real: typeof fetch): Promise<any | undefined> {
    const u = new URL(url);
    if (url.startsWith(READ_RPC)) {
      const q = JSON.parse(body!);
      if (q.method === "eth_simulateV1") return undefined;
      const one = async (x: any) => { try { return { jsonrpc: "2.0", id: x.id, result: x.method === "eth_getBalance" ? toHex(10n ** 18n) : await this.chain.request(x) }; } catch (e: any) { return { jsonrpc: "2.0", id: x.id, error: { code: 3, message: e.message, data: e.data } }; } };
      return Array.isArray(q) ? Promise.all(q.map(one)) : one(q);
    }
    if (url.startsWith(ASP_URL)) {
      if (u.pathname === "/association-set/leaves") return { ...(await this.freeze(url, real)), leaves: this.labels.map((l) => BigInt(l).toString()) };
      if (u.pathname === "/association-set/root") { const r = await this.freeze(url, real); return { ...r, root: BigInt(await this.merkle.computeRoot(this.labels)).toString() }; }
      if (u.pathname.endsWith("/yield-deposits")) { const r = await this.freeze(url, real); return { ...r, deposits: [...r.deposits, ...this.facts()] }; }
      // The indexer knows nothing newer than the fixed block; the wallet code must read the rest from the chain itself.
      if (u.pathname.endsWith("/note-events")) { u.searchParams.delete("since"); u.searchParams.delete("until"); const r = await this.freeze(u.href, real);
        return { ...r, events: r.events.filter((e: any) => BigInt(e.blockNumber) <= this.data.block), lastSyncedBlock: toHex(this.data.block) }; }
      return this.freeze(url, real);
    }
    if (url.startsWith(RELAYER_URL) && u.pathname === "/v1/relay/evm/56/transfer") {
      if (this.lie) return { txHash: this.lie };
      const b = JSON.parse(body!);
      this.relayed.push({ from: this.data.relayer, body: b });
      const n = (x: any) => BigInt(x), { pi_a, pi_b, pi_c, publicSignals } = b.proof;
      const proof = { pA: [n(pi_a[0]), n(pi_a[1])], pB: [[n(pi_b[0][1]), n(pi_b[0][0])], [n(pi_b[1][1]), n(pi_b[1][0])]], pC: [n(pi_c[0]), n(pi_c[1])], pubSignals: grouped(publicSignals.map(n), b.inputNullifierNumber, b.outputCommitmentNumber) };
      const data = encodeFunctionData({ abi: POOL, functionName: "transact", args: [proof as any, { processor: this.data.relayer, data: b.signedFeeCommitment.data }, b.noteData] });
      return { txHash: (await this.chain.send({ from: this.data.relayer.toLowerCase() as Address, to: ADDR.pool, data, value: 0n })).hash };
    }
    return undefined;
  }
}
