// viem against a scripted node: the transaction we sent is gone and another with its nonce was mined. No network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPublicClient, custom, toHex } from "viem";
import { bsc } from "viem/chains";
import { refuseReplaced, REPLACED } from "../src/wallet.ts";

const me = `0x${"11".repeat(20)}`, router = `0x${"22".repeat(20)}`;
const ours = `0x${"aa".repeat(32)}`, theirs = `0x${"bb".repeat(32)}`;
const tx = (hash: string, to: string, input: string, gasPrice = 1) => ({ hash, from: me, to, input, value: "0x0", nonce: "0x7", gas: "0x5208", gasPrice: toHex(gasPrice), type: "0x0", blockNumber: null, blockHash: null, transactionIndex: null, v: "0x0", r: "0x0", s: "0x0" });

/** Waits for `ours`, on a node that mined `mined` in its place. */
function waitFor(mined: ReturnType<typeof tx>, owner = me) {
  const client = createPublicClient({ chain: bsc, pollingInterval: 10, transport: custom({ request: async ({ method, params }: any) => {
    if (method === "eth_blockNumber") return "0x10";
    if (method === "eth_getTransactionByHash") return tx(ours, router, "0x1234");
    if (method === "eth_getBlockByNumber") return { number: "0x10", transactions: [{ ...mined, blockNumber: "0x10" }] };
    if (method === "eth_getTransactionReceipt") return params[0] === ours ? null
      : { transactionHash: theirs, status: "0x1", blockNumber: "0x10", logs: [], from: me, to: mined.to, type: "0x0", gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", transactionIndex: "0x0" };
    throw new Error(method);
  } }) });
  return refuseReplaced(client, owner).waitForTransactionReceipt({ hash: ours as `0x${string}` });
}

test("a transaction cancelled or swapped out in the wallet is not taken for done", async () => {
  await assert.rejects(waitFor(tx(theirs, me, "0x", 2)), { message: REPLACED });
  await assert.rejects(waitFor(tx(theirs, router, "0x9999", 2)), { message: REPLACED });
});

test("a transaction only sped up still counts", async () => {
  assert.equal((await waitFor(tx(theirs, router, "0x1234", 2))).status, "success");
});

test("a relayer's own replacement is left to the check for our spent note", async () => {
  assert.equal((await waitFor(tx(theirs, router, "0x9999", 2), router)).status, "success");
});
