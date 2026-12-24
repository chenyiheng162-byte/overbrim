# Overbrim

**Pay bills from the interest. Keep the savings whole and the payment private.**

[Live page, no wallet](https://chenyiheng162-byte.github.io/overbrim/) · [Demo video](https://chenyiheng162-byte.github.io/overbrim/overbrim-demo.mp4) · Privacy Pools track, BNB Chain Privacy Hackathon

A club, a small DAO or an open-source project often keeps a reserve and pays a hosting bill or a stipend from it. Paid from a public wallet, every bill shows the whole reserve to the payee and to everyone else. Overbrim keeps the reserve as USDT in Privacy Pools v2, where 0xbow's ppUSDT wrapper lends it on Aave v3. Once the interest covers the next bill, it pays that bill privately. If a bill would dip into the savings, it refuses.

> **This is a simulation of real contracts.** The page runs 0xbow's official v2 contracts on BNB Chain mainnet, at the current block, through a public node's `eth_simulateV1`. Proofs are real and made in your browser. The money is not real, and no transaction is broadcast. AI-assisted build. Unofficial, not affiliated with 0xbow.

## Why not just withdraw the interest?

Because it points back at you. Deposit amounts are public and so is the ppUSDT exchange rate, so anyone can work out what each deposit has earned and compare that with a withdrawal. On 24 December 2026, 98 of the pool's 106 ppUSDT deposits had earned an amount that fits no other deposit within 0.1%. The page counts this again when you open it. It is an upper bound on the risk: it assumes the whole deposit is untouched and its exact interest is withdrawn.

So with Overbrim the saver never withdraws. The bill is paid inside the pool, to a one-time payment request, and the public sees neither the amount, the payee nor the payer.

## Try it

Open the page and press **Run it, no wallet**. It takes five steps:

1. **Save.** A new throwaway key deposits test USDT through `PPRouter`.
2. **Pay too early.** The bill is refused, because there is no interest yet.
3. **Wait.** Time moves forward in the simulation until Aave's own code has accrued enough.
4. **Pay.** The relayer's address submits the private transfer. The page then searches that transaction's input and logs for the saver, the payee, the bill and the savings, and checks that the savings are still whole.
5. **Cash out.** The payee finds the payment by scanning, then withdraws plain USDT.

The first run downloads about 45 MB of circuit files. On an idle Apple laptop with those files cached, the same steps took about 15 seconds from the command line. If a service is down, the page says so and shows a saved run, labelled as saved.

```sh
npm ci                        # Node 22 or newer
npm run round -- 5000 5       # the same round in a terminal: savings, bill
npm test                      # 12 offline tests
npm run test:live             # full round on the current mainnet state, then forged payments
npm run build && npm run page-check   # the built page in headless Chrome: live, then with every node blocked
```

`test:live` also changes one bit of the payment in 17 places (the proof, the notes, the fee, the relayer, the sealed text). The mainnet contracts reject all 17 and accept the original.

## How it uses Privacy Pools v2 (`@0xbow/privacy-pools-v2-sdk` 1.1.0)

| Step | SDK call | Mainnet contract |
|---|---|---|
| Save | `registerKeystore`, `yield.deposit.sizeSharesForBudget`, `prepareYieldDeposit` | Keystore, PPRouter, ppUSDT, Aave v3 |
| Ask | `generatePaymentRequest` | none, the payee needs no registration or gas |
| Pay | `prepareFulfillPaymentRequest` with a relayer and its fee | PoolVault |
| Receive | `discoverNotes` | PoolVault events |
| Cash out | `yield.withdraw.prepareYieldWithdraw` | PPRouter, ppUSDT, Aave v3 |

The rule itself is small and lives in [`src/budget.ts`](src/budget.ts). ppUSDT held in the pool is a number of shares whose price rises. Overbrim keeps enough shares to be worth the original deposit at the current rate, rounded up, and only the rest can pay a bill plus the relay fee. It checks before proving, and again on the change note the proof will really create.

## What is real and what is not

- **Real:** the contracts and their state, the verifiers, the SDK, the proofs, the pool tree and approval list from 0xbow's public service (both rebuilt and compared with the chain), the rate history, and the relayer's fee quote (a saved quote is used if the relayer does not answer).
- **Simulated:** the test USDT and gas money (a storage override for the throwaway key), every transaction, and time. Aave's rate stays where it is at that block; in reality it moves.
- **Stood in for:** 0xbow's screening. A stand-in address gets the poster role by a storage override and adds this one deposit to 0xbow's real list. The payment is sent from the real relayer's address inside the simulation; the relayer itself is only asked for a quote.

## Limits

- **There is no real-wallet mode.** No payment has been made with real money, here or on a testnet. Privacy Pools has no official BSC testnet deployment.
- **The app keeps the rule, not a contract.** Another wallet with the same keys could spend the savings.
- **The interest is small.** At the last 30 days' rate (1.40% a year on 24 December 2026), a 5 USDT monthly bill needs about 4,370 USDT of savings. A low rate means bills wait.
- **"Whole" is measured in USDT by the wrapper's own rate.** It is not protection against a loss in Aave, ppUSDT or USDT.
- **Deposits are public:** the address and the amount. So are withdrawals: the payee's cash-out shows the size of the bill, unless they leave it in the pool.
- **Not hidden from everyone.** 0xbow's screening service can link a payment to its deposit. The relayer sees your network address. The public node running the simulation sees its contents.
- **The anonymity set is the pool:** 1,113 tree entries (deposits and later notes) on 24 December 2026. Paying soon after depositing narrows it.
- One savings note, one bill at a time. Keys last until the tab is closed.

## Layout

`src/budget.ts` the rule · `src/simchain.ts` the simulated chain · `src/pool.ts` SDK calls · `src/story.ts` the five steps and their checks · `web/` the page · `scripts/` command line, page check, video · `test/`

## Licences

MIT for this repository. The built page includes GPL-3.0 libraries used by the SDK (see [`NOTICE.txt`](web/public/NOTICE.txt)). 0xbow's circuit files (GPL-3.0) are downloaded, not redistributed. 0xbow's contracts are called where they are deployed; none of their source is copied here.
