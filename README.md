# Overbrim

**Pay bills from the interest. Keep the savings whole and the payment private.**

[Live page, no wallet](https://chenyiheng162-byte.github.io/overbrim/) · [80-second video](https://chenyiheng162-byte.github.io/overbrim/overbrim-demo.mp4) · Privacy Pools track, BNB Chain Privacy Hackathon

A club, a small DAO or an open-source project often keeps a reserve and pays a hosting bill or a stipend from it. Paid from a public wallet, every bill shows the whole reserve to the payee and to everyone else. Overbrim keeps the reserve as USDT in Privacy Pools v2, where 0xbow's ppUSDT wrapper lends it on Aave v3. Once the interest covers the next bill, it pays that bill privately. If a bill would dip into the savings, it refuses.

## Three minutes, no wallet

1. Open the [page](https://chenyiheng162-byte.github.io/overbrim/). You are the saver. Press **Pay the bill**: refused, because there is no interest yet.
2. Press **Wait** (the button says how many days the interest needs at the last 30 days' rate), then **Pay the bill** again: paid, and the savings are still whole. Press it once more: refused. Change the bill or the savings and try to break the rule.
3. Press **Run it, no wallet** to put the same bill through 0xbow's real contracts, with real proofs, in a simulation. Or press **Show a saved run**, which opens at once and carries its date on every step.

The page has three parts:

- **The rule, by hand.** Steps 1 and 2. This is arithmetic: the app's own rule at the real exchange rate, moved forward at the last 30 days' rate. Once the page loads, Pay, Wait and the saved run need no further download. The hands-on demo makes no proof and sends no transaction.
- **A demo on the real contracts.** It runs 0xbow's official v2 contracts at the pool's BNB Chain snapshot block through a public node's `eth_simulateV1`. The page reuses the snapshot for up to ten minutes. The proofs are real and made in your browser. The money is not, and nothing is broadcast. The video was recorded before this changed: the page in it says it runs on the current state, and its deposit counts are the ones of that day.
- **The app, with your own wallet and real money.** It uses 0xbow's own screening service and relayer.

> **We have not moved real money with it.** The wallet part is tested only against a simulated chain (see [Tests](#tests)). Start with the smallest size, about 10 USDT. Unofficial, not affiliated with 0xbow.

## Why not just withdraw the interest?

Because it points back at you. Deposit amounts are public and so is the ppUSDT exchange rate, so anyone can work out what each deposit has earned and compare that with a withdrawal. On 24 December 2026, more than 90 of the 103 ppUSDT deposits that had not left through the public exit had earned an amount that fits no other deposit within 0.1%. The page counts this again when you open it. It is an upper bound on the risk: it assumes the whole deposit is untouched and its exact interest is withdrawn.

So with Overbrim the saver never withdraws to pay a bill. The bill is paid inside the pool, to a one-time payment request, and the public sees neither the amount, the payee nor the payer.

One clue remains. When the payee cashes out, the amount becomes public, and somebody who knows that the payer uses Overbrim can rule out every deposit that has not earned that much yet. On 25 December 2026 a 5 USDT bill could have been paid from the interest of 11 of the 103 deposits, a 1 USDT bill from 27, a 50 USDT bill from none. The page counts this for your bill, and warns before you pay when fewer than five are left. Somebody who does not know that can rule out almost nobody: all 103 are larger than the bill. Like the count above, this takes every deposit as untouched.

## What a run on the real contracts does

A run takes five steps:

1. **Save.** A new throwaway key buys 5,000 ppUSDT with test USDT through `PPRouter`.
2. **Pay too early.** The bill is refused, because there is no interest yet.
3. **Wait.** Time moves forward in the simulation until Aave's own code has accrued enough.
4. **Pay.** The relayer's address submits the private transfer. The page then searches that transaction's input and logs for the saver, the payee, the bill and the savings, and checks that the savings are still whole.
5. **Cash out.** The payee finds the payment by scanning, then withdraws plain USDT.

The first run downloads about 47 MB of circuit files. On an idle Apple laptop with those files cached, the same steps took about 15 seconds from the command line. On the same laptop under heavy load, download included, the page has needed anything from 22 seconds to over six minutes. The page counts the seconds and the megabytes, and you can switch to the saved run at any time. GitHub sometimes refuses one of the files, so each is asked for again and then taken from an IPFS mirror; a host that sends nothing for 15 seconds is left for the mirror at once. The SDK's checksum is applied either way. If a network error stops the simulation, the page explains what happened and shows the saved run with its original figures and date. Bills far outside the two-year limit are flagged before any circuit download.

```sh
npm ci                        # Node 22 or newer
npm run round -- 5000 5       # the same round in a terminal: savings in ppUSDT, bill in USDT
```

## Use it with a wallet

Use one tab at a time for a given wallet. The list does not update automatically after activity in another tab. Press **Refresh** to read it again.

1. **Connect and sign.** One free signature derives your pool keys. The message is 0xbow's own reference message, so your savings are not tied to this page.
2. **Save.** Pick a size and confirm in your wallet. The first time also registers your keys. 0xbow then screens the deposit.
3. **Pay.** Paste the payee's request. Overbrim asks the relayer for a signed fee, applies the rule to that exact fee, proves the payment and hands it to the relayer. Your wallet sends nothing and is not named.
4. **Get paid.** The payee writes a request on the same page, sends you the text, and later cashes out. The secrets to collect are kept in that browser, sealed with the wallet's signature, and can be saved as a backup file.
5. **Leave.** Take everything out at any time. If screening declines a deposit, or has not finished, the public exit still works.

It refuses, before any money moves, wallets that sign the same message differently each time and wallets already registered in Privacy Pools with other keys, because their savings could get stuck. It also refuses a wallet that has too little BNB for the network fees before the first transaction, and it offers BNB Chain to a wallet that has never heard of it. It refuses a request that has already been paid, and it does not trust a relayer's "done" until the chain shows your note was spent. A transaction you cancel or replace in the wallet is not reported as done.

**Sizes.** Deposits come in standard share amounts (10, 100, 1,000, 5,000 or 10,000 ppUSDT). A round USDT amount would buy a share count that records the day's rate, which [0xbow's docs](https://docs.privacypools.com/concepts/yield-shares) ask apps to avoid. This helps only as far as others use the same sizes.

## Tests

```sh
npm test                      # 48 offline tests
npm run test:live             # needs the internet: the demo round, forged payments, and the wallet code end to end
npm run build
npm run page-check            # the built page in headless Chrome: refused, wait, paid by hand; then live with every circuit file refused once, then with every node and 0xbow's service blocked
npm run wallet-check          # the built wallet part in headless Chrome: a saver and a payee, each with a wallet
npm run newcomer-check       # the same part as a first-time visitor: a wallet that knows only Ethereum, holds nothing, or says no halfway
npm run connect-check         # an empty account against the real 0xbow service, relayer and node, read-only
```

The headless checks find Chrome themselves: `CHROME=/path/to/chrome` if you set it, otherwise the usual Linux and macOS install places and a Playwright browser cache (`~/.cache/ms-playwright/*/chrome-linux64/chrome`). Running as root adds `--no-sandbox` automatically. If no Chrome is found, or the one named by `CHROME` does not exist, the check says so and lists where it looked.

- **Forged payments.** One bit of the payment is changed in 17 places (the proof, the notes, the fee, the relayer, the sealed text). The mainnet contracts reject all 17 and accept the original.
- **The wallet part** runs unchanged against [`test/world.ts`](test/world.ts), which answers its requests from a simulated chain. The contracts, the pool tree and the relayer's signed fee are real. The wallet, screening, the indexer's rows for our deposits and the relayer's submission are stood in for. The round covers: save, refused, pay, recover on a new device, no double payment, a lying relayer, backup, cash out, and leaving without approval.

## How it uses Privacy Pools v2 (`@0xbow/privacy-pools-v2-sdk` 1.1.0)

| Step | SDK call | Mainnet contract |
|---|---|---|
| Save | `deriveKeysFromSignature`, `registerKeystore`, `prepareYieldDeposit` | Keystore, PPRouter, ppUSDT, Aave v3 |
| Ask | `generatePaymentRequest` | none, the payee needs no registration or gas |
| Pay | `prepareFulfillPaymentRequest` in the demo, `relayTransfer` with a signed quote in the app | PoolVault |
| Receive | `discoverNotes` | PoolVault events |
| Cash out | `yield.withdraw.prepareYieldWithdraw` | PPRouter, ppUSDT, Aave v3 |
| Leave without approval | `rageQuit`, then the wrapper's zap | PoolVault, PPYieldTokenZap |
| Keep and restore | `withEncryptedStorage`, `exportAccountSealed` | none |

The rule itself is small and lives in [`src/budget.ts`](src/budget.ts). ppUSDT held in the pool is a number of shares whose price rises. Overbrim keeps enough shares to be worth the original deposit at the current rate, rounded up, and only the rest can pay a bill plus the relay fee. The app takes the original deposit from 0xbow's public feed, by the label that every change note inherits, so a new device finds the same line.

## What is real in the demo and what is not

- **Real:** the contracts and their state, the verifiers, the SDK, the proofs, the pool tree and approval list from 0xbow's public service (both rebuilt and compared with the chain), the rate history, and the relayer's fee quote (the simulation uses a saved fee from 24 December 2026 if a fresh quote is unavailable).
- **Simulated:** the test USDT and gas money (a storage override for the throwaway key), every transaction, and time. Aave's rate stays where it is at that block; in reality it moves.
- **Stood in for:** 0xbow's screening. A stand-in address gets the poster role by a storage override and adds this one deposit to 0xbow's real list. The payment is sent from the real relayer's address inside the simulation; the relayer itself is only asked for a quote.

## Limits

- **No real payment yet.** Nobody has used the wallet part with real money, and Privacy Pools has no official BSC testnet deployment to try it on. It has been run in headless Chrome with a stand-in wallet, not with a real wallet extension.
- **The app keeps the rule, not a contract.** Another app with the same keys could spend the savings.
- **Each deposit has its own line.** One bill is paid from the interest of one deposit; interest is not pooled across deposits.
- **The interest is small.** At the last 30 days' rate (1.40% a year on 24 December 2026), a 5 USDT monthly bill needs about 4,370 USDT of savings. The rate moves: the 30-day figure was 2.5% in mid-November 2026. A low rate means bills wait longer.
- **"Whole" is measured in USDT by the wrapper's own rate.** It is not protection against a loss in Aave, ppUSDT or USDT.
- **Deposits are public:** the address and the amount. So are withdrawals: the payee's cash-out shows the size of the bill, unless they leave it in the pool.
- **Not hidden from everyone.** 0xbow's screening service can link a payment to its deposit. The relayer sees your network address. The public node running the simulation sees its contents.
- **The anonymity set is the pool:** 1,113 tree entries (deposits and later notes) on 24 December 2026. Paying soon after depositing narrows it, and so does a payee who cashes out a large bill (see [above](#why-not-just-withdraw-the-interest)).
- The payee needs a little BNB to cash out.

## Layout

`src/budget.ts` the rule · `src/simchain.ts` the simulated chain · `src/pool.ts` SDK calls · `src/play.ts` the hands-on part · `src/story.ts` the five steps and their checks · `src/wallet.ts` the app with a real wallet · `web/` the page · `scripts/` command line, page check, video · `test/`

## Licences

MIT for this repository. The built page includes GPL-3.0 libraries used by the SDK (see [`NOTICE.txt`](web/public/NOTICE.txt)). 0xbow's circuit files (GPL-3.0) are downloaded, not redistributed. 0xbow's contracts are called where they are deployed; none of their source is copied here. The key message comes from 0xbow's MIT-licensed sample app.

AI-assisted build.
