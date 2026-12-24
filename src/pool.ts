// The official Privacy Pools v2 SDK, pointed at the official BNB Chain deployment inside a SimChain.
import "./shims/buffer.ts";
import {
  createPublicClient, createWalletClient, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, keccak256, parseAbi, toHex,
  type Address, type Hex,
} from "viem";
import { bsc } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { x25519 } from "@noble/curves/ed25519.js";
import { DEFAULT_CIRCUIT_MANIFEST, MerkleService, PoolSessionBuilder, PoseidonHashService, ViemRPCInteractor } from "@0xbow/privacy-pools-v2-sdk";
import { SimChain, type SimReceipt } from "./simchain.ts";
import { decide, type Decision, type PublicDeposit, type RatePoint } from "./budget.ts";

/** Privacy Pools v2 production deployment on BNB Chain (docs.privacypools.com/deployments/bnb). */
export const ADDR = {
  pool: "0x0Eb42804BF897662aF851370eaeAdcDBEC1b97ed", entrypoint: "0xca1e072236D231130059eeA6Bfceb7F4e9a1F0C3",
  keystore: "0x6E463391c79b7e1A88eF26E0B023f9A6C9938a71", aspRegistry: "0x259C0BEa1d783c202509BD3b2688d23b8AEf58B0",
  accessRouter: "0x40a6bC296D87f71Ab31Ca3Bfb50513441fBD5160", router: "0x9929Ad2Edc2E0B5D59C3f5b2910812D0c8b84E16",
  zap: "0xc0FBB5D5936a6f089C1B30Ff0Fd0BEAd27b9F766", ppUSDT: "0x6C17bE9c864254CA4b2d36223f31AdE94B4d64c2",
  usdt: "0x55d398326f99059fF775485246999027B3197955",
} as const satisfies Record<string, Address>;
export const ASP_URL = "https://api-v2.0xbow.io";
export const RELAYER_URL = "https://relayer-v2-prod-149184580131.us-east1.run.app";
/** The production relayer's own address and its ppUSDT transfer fee on 24 December 2026, used when it cannot be asked. */
const RELAYER_FALLBACK = { address: "0x9e2f1B234953F46c6091636290E9035618EA3C07" as Address, fee: 23_000_000_000_000_000n };

export const ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)", "function hasRole(bytes32,address) view returns (bool)",
  "function exchangeRate() view returns (uint256)", "function previewRedeem(uint256) view returns (uint256)",
  "function updateASPRoot(uint256,bytes)", "function isKnownRoot(uint256) view returns (bool)",
  "function currentRootIndex() view returns (uint32)", "function roots(uint256) view returns (uint256)",
]);
const POSTMAN = keccak256(toHex("POSTMAN_ROLE"));
/** Stand-in for 0xbow's screening service. It exists only inside the simulated chain. */
const SANDBOX_ASP = "0x000000000000000000000000000000000a5b0a5b" as Address;

// SDK 1.1.0 ships the manifest's digests without "0x", but its config schema requires the prefix.
const MANIFEST = Object.fromEntries(Object.entries(DEFAULT_CIRCUIT_MANIFEST as Record<string, Record<string, string>>)
  .map(([name, c]) => [name, Object.fromEntries(Object.entries(c).map(([k, v]) => [k, k.endsWith("Sha256") && !v.startsWith("0x") ? `0x${v}` : v]))])) as any;
// The circuits, from 0xbow's repository at the commit the SDK was built for. The SDK checks every file against its own pins.
const CIRCUITS = "0xbow-io/privacy-pools-v2-monorepo/61fac03acd1fc306164ddc234f7fac4147d04493/packages/circuits/build";
export function circuitUrl(cid: string): string | undefined {
  for (const [name, c] of Object.entries(MANIFEST as Record<string, Record<string, string>>)) {
    if (c.verificationKey === cid) return `https://raw.githubusercontent.com/${CIRCUITS}/${name}/groth16_vkey.json`;
    if (c.wasm === cid) return `https://media.githubusercontent.com/media/${CIRCUITS}/${name}/${name}_js/${name}.wasm`;
    if (c.provingKey === cid) return `https://media.githubusercontent.com/media/${CIRCUITS}/${name}/groth16_pkey.zkey`;
  }
  return undefined;
}
export type LoadFile = (cid: string, url: string) => Promise<Uint8Array>;
const loadFromWeb: LoadFile = async (_cid, url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!r.ok) throw new Error(`Circuit download failed (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
};
const sha256 = async (b: Uint8Array) => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource)));

const getJson = async (url: string, init?: RequestInit) => {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.json();
};

/** Everything public the round needs, read once. */
export interface PublicData {
  block: bigint; time: number; leaves: Hex[]; keystoreLeaves: Hex[]; approved: Hex[];
  rates: RatePoint[]; deposits: PublicDeposit[]; relayer: Address; relayFee: bigint; relayFeeLive: boolean;
}
export async function readPublicData(): Promise<PublicData> {
  const scope = `entrypoint=${ADDR.entrypoint}`;
  const feed = async (path: string, rows: string) => {
    const all: any[] = [];
    for (let since = "", i = 0; i < 50; i++) {
      const page = await getJson(`${ASP_URL}/56/public/${path}${path.includes("?") ? "&" : "?"}${since && `sinceId=${since}`}`);
      all.push(...page[rows]);
      if (page[rows].length < 1000) return all;
      since = page.lastSyncedId;
    }
    throw new Error("rate feed did not end");
  };
  const [snap, asp, rates, facts, quote] = await Promise.all([
    getJson(`${ASP_URL}/56/public/event-snapshot/payload?${scope}`),
    getJson(`${ASP_URL}/association-set/leaves?chainId=56&${scope}`),
    feed(`ppusdc-rate-history?asset=${ADDR.ppUSDT.toLowerCase()}`, "snapshots"),
    feed("yield-deposits", "deposits"),
    getJson(`${RELAYER_URL}/v1/quote/evm/56/transfer`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ asset: ADDR.ppUSDT, amount: "20000000000000000000", commit: false }) }).catch(() => undefined),
  ]);
  const ordered = (rows: any[]): Hex[] => {
    const s = [...rows].sort((a, b) => Number(a.leafIndex) - Number(b.leafIndex));
    s.forEach((r, i) => { if (Number(r.leafIndex) !== i) throw new Error("0xbow's snapshot is missing a tree leaf"); });
    return s.map((r) => toHex(BigInt(r.leaf)));
  };
  const live = quote && /^0x[0-9a-fA-F]{40}$/.test(quote.processor) && /^\d+$/.test(quote.feeAmount);
  return {
    block: BigInt(snap.snapshotBlockNumber), time: Math.floor(Date.parse(snap.generatedAt) / 1000),
    leaves: ordered(snap.leaves), keystoreLeaves: ordered(snap.keystoreLeaves), approved: asp.leaves.map((l: string) => toHex(BigInt(l))),
    rates: rates.map((r) => ({ t: Date.parse(r.observationTimestamp) / 1000, rate: BigInt(r.exchangeRate) })).sort((a, b) => a.t - b.t),
    deposits: facts.filter((d) => d.asset?.toLowerCase() === ADDR.ppUSDT.toLowerCase() && d.grossUnderlying && d.noteShares)
      .map((d) => ({ assets: BigInt(d.grossUnderlying), shares: BigInt(d.noteShares) })),
    relayer: live ? quote.processor : RELAYER_FALLBACK.address, relayFee: live ? BigInt(quote.feeAmount) : RELAYER_FALLBACK.fee, relayFeeLive: Boolean(live),
  };
}

const mapSlot = (key: Hex, slot: bigint | Hex, type: "address" | "bytes32") =>
  keccak256(encodeAbiParameters([{ type }, { type: typeof slot === "bigint" ? "uint256" : "bytes32" }] as any, [key, slot] as any));

export interface Person { address: Address; session: any }
export interface Payment { receipt: SimReceipt; billShares: bigint; feeShares: bigint; changeShares: bigint; decision: Decision; provingMs: number }

/** One saver and one payee on a private copy of BNB Chain. */
export class Round {
  readonly chain: SimChain;
  readonly saver = privateKeyToAccount(generatePrivateKey());
  readonly payee = privateKeyToAccount(generatePrivateKey());
  principal = 0n;
  deposited = 0n;
  /** The saver's one unspent shielded note. */
  note?: { commitment: Hex; label: Hex; shares: bigint };
  private labels: Hex[];
  private root?: Hex;
  private people = new Map<Address, Person>();
  private files = new Map<string, Promise<Uint8Array>>();
  private merkle: any;
  private hasher: any;

  constructor(readonly data: PublicData, readonly funds: bigint, private readonly load: LoadFile = loadFromWeb) {
    this.labels = [...data.approved];
    const money = { balance: toHex(10n ** 18n) };
    this.chain = new SimChain({ block: data.block, time: data.time }, {
      [this.saver.address]: money, [this.payee.address]: money, [data.relayer]: money, [SANDBOX_ASP]: money,
      // Test USDT for the throwaway saver, and the postman role for the stand-in screening service. Nothing else is altered.
      [ADDR.usdt]: { stateDiff: { [mapSlot(this.saver.address, 1n, "address")]: toHex(funds, { size: 32 }) } },
      [ADDR.accessRouter]: { stateDiff: { [mapSlot(SANDBOX_ASP, mapSlot(POSTMAN, 0n, "bytes32"), "address")]: toHex(1n, { size: 32 }) } },
    });
  }

  async read(to: Address, functionName: any, args: any[] = [], ahead = 0): Promise<any> {
    const data = encodeFunctionData({ abi: ABI, functionName, args } as any);
    return decodeFunctionResult({ abi: ABI, functionName, data: await this.chain.call({ from: this.saver.address.toLowerCase() as Address, to, data, value: 0n }, ahead) } as any);
  }
  /** USDT per whole ppUSDT, 1e18-scaled, as the contracts compute it now or `ahead` seconds from now. */
  rate = (ahead = 0): Promise<bigint> => this.read(ADDR.ppUSDT, "exchangeRate", [], ahead);
  valueOf = (shares: bigint): Promise<bigint> => (shares === 0n ? Promise.resolve(0n) : this.read(ADDR.ppUSDT, "previewRedeem", [shares]));
  usdt = (who: Address): Promise<bigint> => this.read(ADDR.usdt, "balanceOf", [who]);

  /** Checks that the downloaded tree is the pool's own tree at the fixed block, and that the two overrides took. */
  async open() {
    this.hasher = await PoseidonHashService.create();
    this.merkle = new MerkleService({ hashService: this.hasher });
    const [mine, known, role, balance] = await Promise.all([
      this.merkle.computeRoot(this.data.leaves),
      this.read(ADDR.pool, "currentRootIndex").then((i) => this.read(ADDR.pool, "roots", [BigInt(i)])),
      this.read(ADDR.accessRouter, "hasRole", [POSTMAN, SANDBOX_ASP]),
      this.usdt(this.saver.address),
    ]);
    if (BigInt(mine) !== known) throw new Error("0xbow's snapshot does not match the pool's root at this block. Reload to take a newer one.");
    if (!role || balance !== this.funds) throw new Error("The node ignored the simulation's starting balances");
  }

  private artifact(name: string, kind: "wasm" | "provingKey" | "verificationKey") {
    const entry = MANIFEST[name];
    if (!entry) throw new Error(`Unknown circuit ${name}`);
    let p = this.files.get(entry[kind]);
    if (!p) {
      p = this.load(entry[kind], circuitUrl(entry[kind])!).then(async (bytes) => {
        if ((await sha256(bytes)) !== entry[`${kind}Sha256`]) throw new Error(`${name} ${kind} does not match the SDK's checksum`);
        return bytes;
      });
      this.files.set(entry[kind], p);
      p.catch(() => this.files.delete(entry[kind]));
    }
    return p;
  }
  /** Start downloads early. */
  preload(...names: string[]) {
    return Promise.all(names.flatMap((n) => (["wasm", "provingKey", "verificationKey"] as const).map((k) => this.artifact(n, k))));
  }

  async person(account: typeof this.saver): Promise<Person> {
    const known = this.people.get(account.address);
    if (known) return known;
    const secret = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
    const viewing = crypto.getRandomValues(new Uint8Array(32));
    const publicClient = createPublicClient({ chain: bsc, transport: this.chain.transport, pollingInterval: 50 });
    const provider = {
      getRoot: async () => this.root ?? (await this.merkle.computeRoot(this.labels)),
      getLeaves: async () => [...this.labels],
      getLabelStatus: async (label: Hex) => ({ label, status: this.labels.some((l) => BigInt(l) === BigInt(label)) ? "approved" : "pending" }),
      getASPPublicKey: async () => (await getJson(`${ASP_URL}/public-key`)).publicKey,
      // Notes made in this round exist only on the simulated chain, so discovery must scan that, not 0xbow's index.
      getEventSnapshot: async () => { throw new Error("not served in the simulation"); },
      getNoteEvents: async () => { throw new Error("not served in the simulation"); },
    };
    const session = await (PoolSessionBuilder.fromConfig({
      chainId: 56, rpcUrl: "http://simulated.invalid", ownerAddress: account.address,
      protocolKeys: { privateNullifyingKey: secret(), privateRevocableKey: secret(), viewingPrivateKey: toHex(viewing), revocableKeyIndex: "0x0", viewingPublicKey: toHex(x25519.getPublicKey(viewing)) },
      relayers: [{ url: RELAYER_URL, name: "0xbow", chainId: 56, chainType: "evm", status: "active", address: this.data.relayer, processorAddress: this.data.relayer }],
      deployment: { poolAddress: ADDR.pool, entrypointAddress: ADDR.entrypoint, keystoreAddress: ADDR.keystore, aspRegistryAddress: ADDR.aspRegistry },
      walletInteractor: { type: "viem", walletClient: createWalletClient({ account, chain: bsc, transport: this.chain.transport }) },
      deploymentBlock: toHex(this.data.block + 1n),
      stateLeafCacheSeed: { toBlock: this.data.block, leaves: this.data.leaves }, keystoreLeafCacheSeed: { toBlock: this.data.block, leaves: this.data.keystoreLeaves },
    } as never) as any)
      .withRpcInteractor(new ViemRPCInteractor({ publicClient, minFromBlock: this.data.block + 1n } as never))
      .withAspDataProvider(provider)
      .withCircuitArtifacts({ getWasm: (n: string) => this.artifact(n, "wasm"), getProvingKey: (n: string) => this.artifact(n, "provingKey"), getVerificationKey: (n: string) => this.artifact(n, "verificationKey") })
      .withYieldDeployment({ ppRouter: ADDR.router, zap: ADDR.zap, ppUSDC: ADDR.ppUSDT, ppUSDCDecimals: 18, underlying: ADDR.usdt, underlyingDecimals: 18, underlyingSymbol: "USDT" })
      .create();
    const p = { address: account.address, session };
    this.people.set(account.address, p);
    return p;
  }
  private get from() { return toHex(this.data.block + 1n); }
  private wallet(account: typeof this.saver) { return createWalletClient({ account, chain: bsc, transport: this.chain.transport }); }
  private async submit(account: typeof this.saver, tx: { to: Address; data: Hex; value?: bigint | Hex }) {
    const hash = await this.wallet(account).sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value ?? 0), gas: 5_000_000n, gasPrice: 50_000_000n, type: "legacy" });
    return this.chain.receipts.find((r) => r.hash === hash)!;
  }

  /** Register keys and put `budget` USDT into the pool as interest-earning ppUSDT, through 0xbow's PPRouter. */
  async save(budget: bigint) {
    const me = await this.person(this.saver);
    await me.session.registerKeystore();
    const sized = await me.session.yield.deposit.sizeSharesForBudget(budget);
    const before = await this.usdt(me.address);
    const t = performance.now();
    const prep = await me.session.yield.deposit.prepareYieldDeposit({ value: sized.shares, maxUnderlyingIn: budget });
    const provingMs = performance.now() - t;
    for (const tx of prep.approvalTxs) await this.submit(this.saver, tx);
    const receipt = await this.submit(this.saver, prep.depositTx);
    this.deposited = before - (await this.usdt(me.address));
    // The brim: what went in, less the few wei the wrapper rounds away on day one.
    const now = await this.valueOf(sized.shares);
    this.principal = now < this.deposited ? now : this.deposited;
    this.note = { commitment: prep.pendingNote.commitment, label: prep.pendingNote.label, shares: BigInt(sized.shares) };
    return { receipt, provingMs };
  }

  /** The stand-in screening service adds this one deposit to 0xbow's real list and publishes the new root. */
  async screen() {
    this.labels.push(this.hasher.hash([this.note!.label])); // the list holds label hashes
    this.root = await this.merkle.computeRoot(this.labels);
    const data = encodeFunctionData({ abi: ABI, functionName: "updateASPRoot", args: [BigInt(this.root!), toHex("simulated")] });
    const receipt = await this.chain.send({ from: SANDBOX_ASP.toLowerCase() as Address, to: ADDR.aspRegistry, data, value: 0n });
    const me = await this.person(this.saver);
    await me.session.discoverNotes({ fromBlock: this.from });
    return receipt;
  }

  /** What could be paid now (or `ahead` seconds from now), by the contracts' own exchange rate. */
  async check(billAssets: bigint, ahead = 0): Promise<Decision> {
    return decide(this.note!.shares, this.principal, billAssets, this.data.relayFee, await this.rate(ahead));
  }
  /** Whole days from now until the interest covers the bill and its fee. Asks the contracts, does not extrapolate the answer. */
  async daysToCover(billAssets: bigint, limit = 730): Promise<number | undefined> {
    const covered = async (days: number) => (await this.check(billAssets, days * 86400)).ok;
    if (!(await covered(limit))) return undefined;
    let [no, yes] = [-1, limit];
    while (yes - no > 1) { const mid = (no + yes) >> 1; if (await covered(mid)) yes = mid; else no = mid; }
    return yes;
  }

  /** Pay a bill privately from the interest. Refuses to touch the savings. */
  async pay(billAssets: bigint, say: (s: string) => void = () => {}): Promise<Payment> {
    const decision = await this.check(billAssets);
    if (!decision.ok) throw new Error("This bill would dip into the savings");
    const [me, them] = [await this.person(this.saver), await this.person(this.payee)];
    say("The payee writes a one-time payment request");
    const request = await them.session.generatePaymentRequest({ amount: toHex(decision.bill), tokenId: ADDR.ppUSDT, slots: 1 });
    say("Proving the payment in this tab");
    const t = performance.now();
    const prepared = await me.session.prepareFulfillPaymentRequest({ paymentRequest: request, inputCommitments: [this.note!.commitment],
      relayAddress: this.data.relayer, processorAddress: this.data.relayer, feeAmount: toHex(decision.fee) });
    const provingMs = performance.now() - t;
    const change = prepared.executeOptions.changePendingNotes[0];
    const kept = BigInt(change?.value ?? 0);
    // Second look, at the note the proof will really leave behind.
    if (kept < decision.keep) throw new Error("The change would be below the savings line");
    say("The relayer submits it");
    const tx = prepared.executeOptions.transactTx;
    const receipt = await this.chain.send({ from: this.data.relayer.toLowerCase() as Address, to: tx.to, data: tx.data, value: 0n });
    await me.session.discoverNotes({ fromBlock: this.from });
    this.note = { commitment: change.commitment, label: change.label, shares: kept };
    return { receipt, billShares: decision.bill, feeShares: decision.fee, changeShares: kept, decision, provingMs };
  }

  /** The payee finds the money by scanning, then turns the newest payment into plain USDT through PPRouter. */
  async payeeNotes(): Promise<{ commitment: Hex; shares: bigint }[]> {
    const them = await this.person(this.payee);
    await them.session.discoverNotes({ fromBlock: this.from });
    const account = await them.session.exportAccount();
    return account.notes.filter((n: any) => !/spent/i.test(String(n.status)) && BigInt(n.value) > 0n).map((n: any) => ({ commitment: n.commitment, shares: BigInt(n.value) }));
  }
  async cashOut(to: Address) {
    const them = await this.person(this.payee);
    const [note] = await this.payeeNotes();
    if (!note) throw new Error("No payment to cash out");
    await them.session.registerKeystore().catch((e: Error) => { if (!/already/i.test(`${e.name} ${e.message}`)) throw e; });
    const prep = await them.session.yield.withdraw.prepareYieldWithdraw({ inputCommitments: [note.commitment], amount: note.shares, amountOut: note.shares, recipient: to, feeAmount: 0n });
    const before = await this.usdt(to);
    const receipt = await this.submit(this.payee, prep.withdrawTx);
    return { receipt, got: (await this.usdt(to)) - before };
  }
}
