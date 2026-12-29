// Overbrim with a real wallet, on BNB Chain mainnet, through 0xbow's own screening service and relayer.
// The tests run this file unchanged against a simulated chain (test/world.ts). It has never moved real money.
import "./shims/buffer.ts";
import { createPublicClient, createWalletClient, custom, encodeFunctionData, formatEther, http, keccak256, parseAbi, toBytes, toHex, type Address, type Hex, type Transport } from "viem";
import { bsc } from "viem/chains";
import { APP_IDENTIFIER, CryptoService, InMemoryStorageService, LocalStorageService, parsePaymentRequest, PoolSessionBuilder, serializePaymentRequest, ViemRPCInteractor } from "@0xbow/privacy-pools-v2-sdk";
import { billShares, decideShares, worth, type Decision } from "./budget.ts";
import { requestExpired } from "./story.ts";
import { ADDR, ASP_URL, Circuits, DEPLOYMENT, getJson, readTrees, RELAYER_URL, YIELD, type LoadFile } from "./pool.ts";

export interface Provider { request(a: { method: string; params?: any }): Promise<any> }

/** The public node used for reads: the only one we found that also serves eth_getLogs to browsers. */
export const READ_RPC = "https://bsc-rpc.publicnode.com";
const CHAIN = "0x38";
const bnb = (wei: bigint) => Number(formatEther(wei)).toFixed(6).replace(/\.?0+$/, "") || "0";
/** 0xbow indexes the pool from this block. */
const FIRST_BLOCK = 119_614_738n;
const ABI = parseAbi([
  "function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)",
  "function exchangeRate() view returns (uint256)", "function viewingKeys(address) view returns (bytes32)", "function redeemToUnderlying(uint256,address) returns (uint256)",
]);
const NOTE = parseAbi(["event Note(bytes32 indexed hint, bytes data)"])[0];

/**
 * What the wallet signs to derive the pool keys. Byte for byte 0xbow's reference payload (MIT, privacy-pools-v2-monorepo,
 * apps/sample/src/keystore/secretDerivationPayload.ts), so the money is not tied to this page: any app that uses the
 * reference derivation finds the same notes.
 */
export function keyRequest(address: Address) {
  return {
    domain: { name: "Standardized Secret Derivation", version: "1", verifyingContract: "0x0000000000000000000000000000000000000000", salt: keccak256(toHex(APP_IDENTIFIER)) },
    message: {
      purpose: "This signature is used to deterministically derive application-specific secrets from your master seed. It is not a transaction and will not cost any gas.",
      addressHash: keccak256(toBytes(address)),
    },
    primaryType: "SecretDerivation",
    types: {
      EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "verifyingContract", type: "address" }, { name: "salt", type: "bytes32" }],
      SecretDerivation: [{ name: "purpose", type: "string" }, { name: "addressHash", type: "bytes32" }],
    },
  } as const;
}

export type NoteState = "ready" | "screening" | "declined";
/** Money of ours in the pool that came from one deposit. `putIn` is unknown for money somebody else paid us. */
export interface Holding { commitment: Hex; label: Hex; shares: bigint; worth: bigint; state: NoteState; putIn?: bigint; spare?: bigint }
export interface Bill { tag: Hex; shares: bigint; worth: bigint; raw: string }

/** Refusals a person can act on. Everything else is a failure of some service. */
export class Refused extends Error {}

export const REPLACED = "A transaction was cancelled or replaced in your wallet, so this step was not finished. Press Refresh to see where your money is.";
/** For a cancelled or swapped-out transaction viem answers with the other one's receipt, which reads as success. Only a speed-up is still ours.
 *  Others' transactions, such as the relayer's, are left to the SDK, which looks for our note in the receipt. */
export function refuseReplaced<C extends { waitForTransactionReceipt: (a: any) => Promise<any> }>(client: C, owner: string): C {
  const wait = client.waitForTransactionReceipt.bind(client);
  client.waitForTransactionReceipt = async (a: any) => {
    let other = false;
    const receipt = await wait({ ...a, onReplaced: (r: { reason: string; replacedTransaction: { from: string } }) => { other = r.reason !== "repriced" && r.replacedTransaction.from.toLowerCase() === owner.toLowerCase(); } });
    if (other) throw new Refused(REPLACED);
    return receipt;
  };
  return client;
}

export class Account {
  private constructor(
    readonly address: Address, private readonly provider: Provider, private readonly signature: Hex,
    private readonly session: any, private readonly client: any, private readonly relayer: any, private readonly startBlock: bigint, readonly circuits: Circuits,
  ) {}

  private static async sign(provider: Provider, address: Address): Promise<Hex> {
    return provider.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify(keyRequest(address))] });
  }

  /** A wallet that has never seen BNB Chain cannot switch to it, so it is offered the chain first. */
  private static async useChain(provider: Provider) {
    const on = async () => (await provider.request({ method: "eth_chainId" })) === CHAIN;
    const change = () => provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN }] });
    if (await on()) return;
    try { await change(); } catch (e: any) {
      if (e?.code === 4001) throw e;
      await provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: CHAIN, chainName: bsc.name, nativeCurrency: bsc.nativeCurrency, rpcUrls: ["https://bsc-dataseed.bnbchain.org"], blockExplorerUrls: ["https://bscscan.com"] }] });
      if (!(await on())) await change();
    }
    if (!(await on())) throw new Refused("Switch your wallet to BNB Smart Chain, then connect again");
  }

  static async open(provider: Provider, o: { load?: LoadFile; transport?: Transport; keep?: boolean } = {}): Promise<Account> {
    const [first] = await provider.request({ method: "eth_requestAccounts" });
    if (!first) throw new Refused("The wallet shared no account");
    await Account.useChain(provider);
    const wallet = createWalletClient({ account: first, chain: bsc, transport: custom(provider) });
    const address = (await wallet.getAddresses())[0]; // checksummed
    const signature = await Account.sign(provider, address);
    const keys = new CryptoService().deriveKeysFromSignature({ signature, signerAddress: address, addressHash: keyRequest(address).message.addressHash, revocableKeyIndex: "0x0" } as never) as any;
    const client = refuseReplaced(createPublicClient({ chain: bsc, transport: o.transport ?? http(READ_RPC) }), address);
    const registered = await client.readContract({ address: ADDR.keystore, abi: ABI, functionName: "viewingKeys", args: [address] });
    if (BigInt(registered) !== 0n && BigInt(registered) !== BigInt(keys.viewingPublicKey))
      throw new Refused("This wallet is already registered in Privacy Pools with other keys, so money saved here could not be spent. Use another wallet.");
    const circuits = new Circuits(o.load);
    const details = await getJson(`${RELAYER_URL}/v1/details/evm/56`);
    const relayer = { url: RELAYER_URL, name: "0xbow", chainId: 56, chainType: "evm", status: "active", address: details.relayerAddress, processorAddress: details.contracts.relay };
    const trees = await readTrees();
    const session = await (PoolSessionBuilder.fromConfig({
      chainId: 56, rpcUrl: READ_RPC, ownerAddress: address, aspUrl: ASP_URL, deployment: DEPLOYMENT, deploymentBlock: toHex(FIRST_BLOCK),
      protocolKeys: { privateNullifyingKey: keys.privateNullifyingKey, privateRevocableKey: keys.privateRevocableKey, viewingPrivateKey: keys.viewingPrivateKey, viewingPublicKey: keys.viewingPublicKey, revocableKeyIndex: "0x0" },
      relayers: [relayer], stateLeafCacheSeed: { toBlock: trees.block, leaves: trees.leaves }, keystoreLeafCacheSeed: { toBlock: trees.block, leaves: trees.keystoreLeaves },
      walletInteractor: { type: "viem", walletClient: wallet },
    } as never) as any)
      .withRpcInteractor(new ViemRPCInteractor({ publicClient: client, minFromBlock: FIRST_BLOCK, chunkSize: 4000n } as never))
      .withCircuitArtifacts(circuits.sdk).withYieldDeployment(YIELD)
      // Notes and open payment requests stay in this browser, sealed with a key only this wallet's signature gives.
      .withEncryptedStorage({ inner: o.keep === false ? new InMemoryStorageService() : new LocalStorageService({ prefix: `overbrim-${address.toLowerCase()}` }), passphrase: Account.passphrase(signature) })
      .create();
    return new Account(address, provider, signature, session, client, relayer, trees.block, circuits);
  }
  private static passphrase = (signature: Hex) => keccak256(toBytes(`overbrim storage ${signature}`));

  private read(address: Address, functionName: any, args: any[] = []): Promise<any> { return this.client.readContract({ address, abi: ABI, functionName, args } as any); }
  rate = (): Promise<bigint> => this.read(ADDR.ppUSDT, "exchangeRate");
  wrapped = (): Promise<bigint> => this.read(ADDR.ppUSDT, "balanceOf", [this.address]);
  /** Refuse before the first transaction when the BNB would run out on the way. `gas` is a little above what we measured. */
  private async needGas(gas: bigint) {
    const [have, price] = await Promise.all([this.client.getBalance({ address: this.address }), this.client.getGasPrice()]);
    if (have === 0n) throw new Refused("The wallet has no BNB for network fees");
    if (have < gas * price) throw new Refused(`The wallet has too little BNB for network fees. It holds ${bnb(have)} BNB and this step can need about ${bnb(gas * price)}.`);
  }
  async funds() { const [bnb, usdt] = await Promise.all([this.client.getBalance({ address: this.address }), this.read(ADDR.usdt, "balanceOf", [this.address])]); return { bnb, usdt } as { bnb: bigint; usdt: bigint }; }

  private async send(tx: { to: Address; data: Hex; value?: bigint | Hex }): Promise<Hex> {
    const wallet = createWalletClient({ account: this.address, chain: bsc, transport: custom(this.provider) });
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value ?? 0) });
    const r = await this.client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`Transaction ${hash} failed`);
    return hash;
  }

  /** Everything of ours in the pool, worked out from the chain and 0xbow's public feeds. */
  async holdings(): Promise<Holding[]> {
    // The SDK marks a deposit approved only if the scanned blocks contain it. Its cursor may already be past a deposit made
    // in this tab, so while one is waiting, scan again from where the tab started.
    const { notes: known, syncCursor } = await this.session.exportAccount();
    const waiting = known.some((n: any) => n.status === "PENDING") && BigInt(syncCursor ?? 0) > this.startBlock;
    await this.session.discoverNotes(waiting ? { fromBlock: toHex(this.startBlock) } : undefined);
    const [{ notes }, rate, feed] = await Promise.all([this.session.exportAccount(), this.rate(), this.depositFacts()]);
    const ours = notes.filter((n: any) => n.isOwned && String(n.tokenId).toLowerCase() === ADDR.ppUSDT.toLowerCase());
    // A change note carries the label of the deposit it came from, so the savings line survives every payment.
    const putIn = new Map<string, bigint>();
    for (const n of ours) { const paid = feed.get(BigInt(n.commitment)); if (paid !== undefined) putIn.set(n.label, paid); }
    return ours.filter((n: any) => ["ACTIVE", "PENDING", "REJECTED"].includes(n.status) && BigInt(n.value) > 0n).map((n: any): Holding => {
      const shares = BigInt(n.value), base = putIn.get(n.label);
      return { commitment: n.commitment, label: n.label, shares, worth: worth(shares, rate), state: n.status === "ACTIVE" ? "ready" : n.status === "PENDING" ? "screening" : "declined",
        putIn: base, spare: base === undefined ? undefined : decideShares(shares, base, 1n, 0n, rate).spare };
    });
  }
  /** What each pool deposit cost, in USDT, from 0xbow's public feed. Fetched whole, so the request names nobody. */
  private async depositFacts(): Promise<Map<bigint, bigint>> {
    const all = new Map<bigint, bigint>();
    for (let since = "", i = 0; i < 50; i++) {
      const page = await getJson(`${ASP_URL}/56/public/yield-deposits${since && `?sinceId=${since}`}`);
      for (const d of page.deposits) if (d.grossUnderlying) all.set(BigInt(d.outputCommitment), BigInt(d.grossUnderlying));
      if (page.deposits.length < 1000) return all;
      since = page.lastSyncedId;
    }
    throw new Error("deposit feed did not end");
  }

  /** Keys must be on chain before anything can be spent. Up to two transactions, once per wallet. */
  private async register(say: (s: string) => void) {
    const need = await this.session.prepareRegisterKeystore();
    if (need.alreadyRegistered) return;
    say("Registering your pool keys: confirm in your wallet, once per wallet");
    await this.session.executeRegisterKeystore(need);
  }

  /** What a deposit of `shares` costs right now, with the router's small margin. */
  async cost(shares: bigint) { return ((await this.rate()) * shares) / 10n ** 18n; }

  async save(shares: bigint, say: (s: string) => void) {
    const { usdt } = await this.funds();
    const cost = await this.cost(shares);
    if (usdt < cost) throw new Refused(`This needs about ${Number(cost / 10n ** 16n) / 100} USDT and the wallet holds ${Number(usdt / 10n ** 16n) / 100}`);
    await this.needGas(1_600_000n);
    // Some wallets never sign the same message twice alike. Their owner could not get back in, so find out before any money moves.
    say("Sign once more, to prove your wallet can open these savings again");
    if ((await Account.sign(this.provider, this.address)).toLowerCase() !== this.signature.toLowerCase())
      throw new Refused("This wallet signs the same message differently each time, so it could not open the savings again. Use another wallet.");
    say("Getting the proving files");
    await this.circuits.preload("deposit"); // before anything is paid for
    await this.register(say);
    say("Building the deposit proof in this tab");
    const prep = await this.session.yield.deposit.prepareYieldDeposit({ value: shares });
    // The router's own price can be above the estimate from the rate. Stop before an approval that the deposit could not use.
    const short: bigint = prep.underlyingNeeded - usdt;
    if (short > 0n) throw new Refused(`The router asks ${Number((prep.underlyingNeeded + 10n ** 16n - 1n) / 10n ** 16n) / 100} USDT for this deposit and the wallet holds ${Number(usdt / 10n ** 16n) / 100}. No USDT was moved.`);
    for (const tx of prep.approvalTxs) { say("Confirm the USDT approval in your wallet"); await this.send(tx); }
    say("Confirm the deposit in your wallet");
    return this.send(prep.depositTx);
  }

  /** Read a payment request somebody gave us. */
  async readBill(raw: string): Promise<Bill> {
    let r: any;
    try { r = parsePaymentRequest(raw.trim()); } catch { throw new Refused("That is not a payment request. Paste the whole text, from { to }."); }
    if (String(r.tokenId).toLowerCase() !== ADDR.ppUSDT.toLowerCase()) throw new Refused("This request is for another token. Overbrim pays in ppUSDT.");
    if (requestExpired(r.expiresAt)) throw new Refused("This request has expired. Ask for a new one.");
    const shares = BigInt(r.amount);
    if (shares <= 0n) throw new Refused("This request has no amount");
    return { tag: r.tag, shares, worth: worth(shares, await this.rate()), raw: raw.trim() };
  }
  /** True if any payment on chain already carries this request's tag. The whole feed is read, so nobody learns which tag we look for. */
  private async alreadyPaid(tag: Hex): Promise<boolean> {
    const page = await getJson(`${ASP_URL}/56/public/note-events?entrypoint=${ADDR.entrypoint}`);
    const same = (h: string) => BigInt(h) === BigInt(tag);
    if (page.events.some((e: any) => same(e.hint))) return true;
    const head = await this.client.getBlockNumber({ cacheTime: 0 });
    for (let from = BigInt(page.lastSyncedBlock); from <= head; from += 4000n) {
      const logs = await this.client.getLogs({ address: ADDR.pool, event: NOTE, fromBlock: from, toBlock: from + 3999n < head ? from + 3999n : head });
      if (logs.some((l: any) => same(l.args.hint))) return true;
    }
    return false;
  }

  private async quote() {
    const q = await getJson(`${RELAYER_URL}/v1/quote/evm/56/transfer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ asset: ADDR.ppUSDT, commit: true, inputs: 1, outputs: 2 }) });
    const c = q.feeCommitment;
    if (!c || !/^\d+$/.test(c.feeAmount) || String(c.asset).toLowerCase() !== ADDR.ppUSDT.toLowerCase()) throw new Error("The relayer's quote makes no sense");
    return q;
  }
  /** Would the interest on this holding cover the bill now? */
  async check(bill: Bill, from: Holding): Promise<Decision> {
    if (from.putIn === undefined) throw new Refused("We cannot tell what this deposit cost, so we cannot tell interest from savings");
    const [q, rate] = await Promise.all([this.quote(), this.rate()]);
    return decideShares(from.shares, from.putIn, bill.shares, BigInt(q.feeCommitment.feeAmount), rate);
  }

  /** Pay privately through 0xbow's relayer. The rule is applied to the exact fee the relayer has signed. */
  async pay(bill: Bill, from: Holding, say: (s: string) => void): Promise<Hex> {
    if (from.state !== "ready") throw new Refused("0xbow has not approved this deposit yet");
    if (from.putIn === undefined) throw new Refused("We cannot tell what this deposit cost, so we cannot tell interest from savings");
    // Proving takes minutes; a request can expire between the check and now.
    const request = parsePaymentRequest(bill.raw) as any;
    if (requestExpired(request.expiresAt)) throw new Refused("This request has expired since it was checked. Ask for a new one.");
    say("Checking that this request has not been paid already");
    if (await this.alreadyPaid(bill.tag)) throw new Refused("This request has already been paid");
    say("Getting the proving files");
    await this.circuits.preload("transact_1x2"); // before the quote, which lasts a minute
    const [quote, rate] = await Promise.all([this.quote(), this.rate()]);
    const d = decideShares(from.shares, from.putIn, bill.shares, BigInt(quote.feeCommitment.feeAmount), rate);
    if (!d.ok) throw new Refused("This bill would dip into the savings");
    say("Proving the payment in this tab, then handing it to 0xbow's relayer");
    const done = await this.session.relayTransfer({ inputCommitments: [from.commitment], amount: toHex(bill.shares), tokenId: ADDR.ppUSDT,
      recipient: { noteAddressHash: request.noteAddressHashes, publicViewingKey: request.paymentPubKey, hint: request.tag }, selectedQuote: { relayerInfo: this.relayer, quote } });
    // A relayer can answer with the hash of somebody else's transaction. Believe it only if that transaction spent our note.
    if (!done.txReceipt.status || done.spentNullifiersConfirmed !== true) throw new Error("The relayer's answer is not our payment");
    return done.txReceipt.txHash;
  }

  /** Ask for money. The secrets to collect it stay in this browser; see `backup`. */
  async request(assets: bigint): Promise<string> {
    return serializePaymentRequest(await this.session.generatePaymentRequest({ amount: toHex(billShares(assets, await this.rate())), tokenId: ADDR.ppUSDT, slots: 1 }));
  }
  async backup(): Promise<string> { return JSON.stringify(await this.session.exportAccountSealed(Account.passphrase(this.signature))); }
  async restore(text: string) { await this.session.importAccountSealed(JSON.parse(text), Account.passphrase(this.signature)); }

  /** Turn a holding into USDT in this wallet. Public: address and amount. */
  async cashOut(h: Holding, say: (s: string) => void): Promise<Hex> {
    if (h.state !== "ready") throw new Refused("0xbow has not approved this deposit yet");
    await this.needGas(1_600_000n);
    await this.register(say);
    say("Building the withdrawal proof in this tab");
    const prep = await this.session.yield.withdraw.prepareYieldWithdraw({ inputCommitments: [h.commitment], amount: h.shares, amountOut: h.shares, recipient: this.address, feeAmount: 0n });
    say("Confirm the withdrawal in your wallet");
    return this.send(prep.withdrawTx);
  }
  /** The way out that needs nobody's approval: a public exit, then ppUSDT into USDT. */
  async exit(h: Holding, say: (s: string) => void): Promise<Hex> {
    await this.needGas(1_600_000n);
    await this.register(say);
    say("Building the exit proof, then confirm in your wallet");
    const left = await this.session.rageQuit({ commitment: h.commitment });
    if (!left.status) throw new Error("The public exit failed");
    return this.unwrap(h.shares, say);
  }
  /** ppUSDT in the wallet into USDT. Also the way on when a public exit was left after its first step. */
  async unwrap(shares: bigint, say: (s: string) => void): Promise<Hex> {
    await this.needGas(700_000n);
    if ((await this.read(ADDR.ppUSDT, "allowance", [this.address, ADDR.zap])) < shares) {
      say("Confirm the ppUSDT approval in your wallet");
      await this.send({ to: ADDR.ppUSDT, data: encodeFunctionData({ abi: ABI, functionName: "approve", args: [ADDR.zap, shares] }) });
    }
    say("Confirm turning ppUSDT into USDT");
    return this.send({ to: ADDR.zap, data: encodeFunctionData({ abi: ABI, functionName: "redeemToUnderlying", args: [shares, this.address] }) });
  }
}
