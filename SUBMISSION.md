# Overbrim: Privacy Pools track (BNB Chain Privacy Hackathon)

**One line:** Pay bills from the interest. Keep the savings whole and the payment private.

**Links:** [code](https://github.com/chenyiheng162-byte/overbrim) · [app](https://chenyiheng162-byte.github.io/overbrim/) · [video, 80 seconds, captions only](https://chenyiheng162-byte.github.io/overbrim/overbrim-demo.mp4) (recorded before the contract demo was pinned to the pool's snapshot block: the page in it says it runs on the current state)

**Try it, no wallet.** You are the saver. Press *Pay the bill*: refused, there is no interest yet. Press *Wait* (the button says how many days the interest needs at the last 30 days' rate), then pay again: paid, savings whole. That takes seconds and is arithmetic: the app's own rule at the real exchange rate. Then press *Run it, no wallet* to put the same bill through 0xbow's real contracts with real proofs, simulated (about 47 MB, half a minute to several minutes), or *Show a saved run*, which opens at once.

**Status.** The page has the two demos above and, below them, the app itself for your own wallet on BNB Chain mainnet. The contract demo runs 0xbow's official v2 deployment at the pool's snapshot block through a public node's `eth_simulateV1`. It uses real proofs and simulated balances, and broadcasts nothing. If a fresh relayer quote is unavailable, the demo uses a saved fee. The app uses 0xbow's own screening and relayer, and is tested end to end against the same simulated mainnet. **We have not moved real money with it.** We deployed no contract, so there is no address of ours to list.

**User problem.** A club, a small DAO or an open-source project keeps a reserve and pays a hosting bill from it. From a public wallet, each payment shows the payee and everyone else the whole reserve. Withdrawing only the interest from a private pool does not fix this: more than 90 of the 103 ppUSDT deposits that had not left in public had earned an amount that fits no other deposit (24 December 2026), so the amount alone points at one of them.

**What it does.** The reserve sits in the pool as ppUSDT and earns on Aave v3. When the interest covers a bill plus the relay fee, Overbrim pays it inside the pool, to a one-time payment request. Otherwise it refuses.

| Criterion | What to look at |
|---|---|
| Real-world usefulness (30%) | One job, shown whole: save, refuse, wait, pay, cash out. The page also says how much savings a monthly bill needs at the trailing 30-day rate (about 4,370 USDT for a 5 USDT bill at 1.40% a year, 24 December 2026). |
| Privacy Pools v2 features (25%) | Yield deposit and withdrawal through PPRouter, private transfer to a payment request, the relayer's signed fee paid from the note, note discovery, screening list proofs, sealed storage and backup, public exit. |
| User experience (20%) | You press Pay and Wait yourself, and see one refusal and one payment without a wallet or a circuit download. Each step shows what the people involved know next to what everyone else sees. A saved run is one press away, even in the middle of a live one, carries its date on every step, and also appears if a network error stops the simulation. The app is on the same page. |
| Privacy design (15%) | Paying a bill never makes an interest-sized withdrawal. Deposits come in standard share sizes, as 0xbow's docs ask. It counts how many real deposits could have paid your bill from their interest (11 of 103 for 5 USDT on 25 December 2026) and warns when few could. After paying, the page searches the transaction for the saver, the payee, the bill and the savings. What stays public, and what 0xbow's screening can link, is written on the page and in the README. |
| Technical execution (10%) | 48 offline tests. Live tests cover a full round against a mainnet snapshot, rejection of 17 one-bit changes to a payment and the wallet flow, including a new device, a lying relayer, a double payment and leaving without approval. |

**Not claimed:** the rule is kept by the app, not by a contract. In the tests, the wallet, screening and the relayer's submission are stood in for. AI-assisted build.
