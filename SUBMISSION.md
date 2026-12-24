# Overbrim: Privacy Pools track (BNB Chain Privacy Hackathon)

**One line:** Pay bills from the interest. Keep the savings whole and the payment private.

**Links:** [code](https://github.com/chenyiheng162-byte/overbrim) · [app](https://chenyiheng162-byte.github.io/overbrim/) · [video, 75 seconds, captions only](https://chenyiheng162-byte.github.io/overbrim/overbrim-demo.mp4)

**Status: a simulation on real contracts.** The page runs 0xbow's official v2 deployment on BNB Chain mainnet, at the current block, through a public node's `eth_simulateV1`. The proofs are real and the mainnet verifiers check them. The money is test money, no transaction is broadcast, and there is no real-wallet mode. We deployed no contract, so there is no address of ours to list.

**User problem.** A club, a small DAO or an open-source project keeps a reserve and pays a hosting bill from it. From a public wallet, each payment shows the payee and everyone else the whole reserve. Withdrawing only the interest from a private pool does not fix this: 98 of the pool's 106 ppUSDT deposits had earned an amount that fits no other deposit (24 December 2026), so the amount alone points at one of them.

**What it does.** The reserve sits in the pool as ppUSDT and earns on Aave v3. When the interest covers a bill plus the relay fee, Overbrim pays it inside the pool, to a one-time payment request. Otherwise it refuses.

| Criterion | What to look at |
|---|---|
| Real-world usefulness (30%) | One job, shown whole: save, refuse, wait, pay, cash out. The page also says how much savings a monthly bill needs at the current rate (about 4,370 USDT for a 5 USDT bill at 1.40% a year). |
| Privacy Pools v2 features (25%) | Yield deposit and withdrawal through PPRouter, private transfer to a payment request, relayer fee paid from the note, note discovery, screening list proofs. |
| User experience (20%) | One button, no wallet. Each step shows what the people involved know next to what everyone else sees. If a service is down, a saved run is shown and labelled. |
| Privacy design (15%) | The saver never makes an interest-sized withdrawal. After paying, the page searches the transaction for the saver, the payee, the bill and the savings. What stays public, and what 0xbow's screening can link, is written on the page and in the README. |
| Technical execution (10%) | 12 offline tests. A live test runs the full round on current mainnet state and checks that 17 one-bit changes to the payment are all rejected. |

**Not claimed:** the rule is kept by the app, not by a contract. Screening and the relayer's submission are stood in for inside the simulation. AI-assisted build.
