// The page's real-wallet part. All money logic is in src/wallet.ts; this file only shows it.
import { parseUnits } from "viem";
import { SIZES } from "../../src/budget.ts";
import type { LoadFile } from "../../src/pool.ts";
import { Account, Refused, REPLACED, type Bill, type Holding, type Provider } from "../../src/wallet.ts";
import { failureReason, parseAmount, usd } from "../../src/story.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const STATE = { ready: "ready", screening: "waiting for 0xbow's screening", declined: "declined by 0xbow's screening" };

/** `crowdWarning` says so when few real deposits could have paid a bill of this many USDT; empty otherwise. */
export function walletPart(load: LoadFile, crowdWarning: (bill: number) => string) {
  let account: Account | undefined, holdings: Holding[] | undefined, bill: Bill | undefined;
  /** Transactions the wallet has sent since the page opened, so that a later "no" is not reported as if nothing had happened. */
  let sent = 0;
  const line = $("w-now");
  const say = (t: string) => { line.className = ""; line.textContent = `${t}…`; };
  const button = (text: string, act: () => Promise<string | void>) => { const b = document.createElement("button"); b.type = "button"; b.className = "small quiet"; b.textContent = text; b.onclick = () => void busy(act); return b; };
  let working = false;
  const lock = (on: boolean) => {
    working = on;
    document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("#wallet button, #w-restore").forEach((control) => { control.disabled = on; });
  };
  /** One thing at a time. The result, or what went wrong, stays on screen. */
  async function busy(act: () => Promise<string | void>) {
    if (working) return;
    lock(true);
    const before = sent;
    try { line.textContent = (await act()) ?? ""; line.className = ""; }
    catch (e: any) {
      console.warn(e);
      line.className = "bad";
      const declined = [e?.code, e?.cause?.code, e?.cause?.cause?.code].includes(4001) || /user (rejected|denied)/i.test(String(e?.message));
      const why = String(e?.shortMessage ?? e?.message ?? e);
      // The SDK wraps what its own waits throw, so a replaced transaction is known by its sentence.
      const known = e instanceof Refused ? e.message
        : why.includes(REPLACED) ? REPLACED
        : declined ? (sent > before ? `You declined in the wallet. ${sent - before} earlier transaction${sent - before === 1 ? " was" : "s were"} already sent. Press Refresh to see where your money is.` : "You declined in the wallet. Nothing was sent.")
        : e?.code === -32002 ? "Your wallet already has a request waiting. Open the wallet, answer it, then try again."
        : "";
      const said = failureReason(why);
      line.textContent = known || `That did not work: ${said}. ${account ? "Press Refresh to see where your money is before trying again." : "Nothing was sent. Try connecting again in a minute."}`;
    } finally { lock(false); line.scrollIntoView({ block: "nearest" }); document.body.dataset.wallet = String(Number(document.body.dataset.wallet ?? 0) + 1); }
  }
  /** Money has moved by now, so a list that cannot be read again must not be reported as the action failing. */
  async function after(done: string) {
    try { await refresh(); return done; }
    catch (e) { console.warn(e); return `${done} The list could not be read again: press Refresh in a minute.`; }
  }
  async function refresh() {
    say("Reading the pool");
    bill = undefined; $("w-pay").hidden = true;
    // A partial read cannot tell us which actions are still available.
    holdings = undefined; $("w-who").textContent = ""; $("w-list").replaceChildren();
    const next = await account!.holdings();
    const { usdt, bnb } = await account!.funds();
    const loose = await account!.wrapped();
    holdings = next;
    $("w-who").textContent = `${account!.address}: ${usd(usdt)} USDT, ${usd(bnb, 4)} BNB in the wallet`;
    $("w-list").replaceChildren(...holdings.map((h) => {
      const li = document.createElement("li"), p = document.createElement("p");
      // A payment to us is spendable at once. Cost unknown and not yet approved means a deposit the feed has not listed.
      p.textContent = h.putIn === undefined ? `${h.state === "ready" ? "Paid to you:" : "In the pool: worth"} ${usd(h.worth, 4)} USDT.${h.state === "ready" ? "" : " 0xbow's feed does not say what it cost, so savings and interest are not shown."} Status: ${STATE[h.state]}.`
        : `Savings: worth ${usd(h.worth, 4)} USDT, put in ${usd(h.putIn, 4)}. Above the brim: ${usd((h.spare! * h.worth) / h.shares, 4)}. Status: ${STATE[h.state]}.`;
      li.append(p, h.state === "ready" ? button(h.putIn === undefined ? "Cash out to this wallet" : "Take all of it out", async () => { await account!.cashOut(h, say); return after("Done. The USDT is in your wallet."); })
        : button("Leave now, in public", async () => { await account!.exit(h, say); return after("Done. The USDT is in your wallet."); }));
      return li;
    }));
    if (loose > 0n) {
      const li = document.createElement("li"), p = document.createElement("p");
      p.textContent = `${usd(loose, 4)} ppUSDT is in this wallet, outside the pool.`;
      li.append(p, button("Turn it into USDT", async () => { await account!.unwrap(loose, say); return after("Done. The USDT is in your wallet."); }));
      $("w-list").append(li);
    }
    if (!holdings.length && !loose) { const li = document.createElement("li"); li.textContent = "Nothing in the pool yet."; $("w-list").append(li); }
  }

  $("w-connect").onclick = () => void busy(async () => {
    const provider = (window as { ethereum?: Provider & { on?: (e: string, f: () => void) => void } }).ethereum;
    if (!provider) throw new Refused("No wallet found in this browser. The simulation above needs none.");
    say("Choose an account, then sign the message that opens your pool keys. It costs nothing");
    const counted: Provider = { request: async (a) => { const r = await provider.request(a); if (a.method === "eth_sendTransaction") sent++; return r; } };
    account = await Account.open(counted, { load });
    // Keys belong to one account on one chain, so start over if either changes.
    provider.on?.("accountsChanged", () => location.reload()); provider.on?.("chainChanged", ((id: string) => { if (id !== "0x38") location.reload(); }) as () => void);
    $("w-connect").hidden = true; $("w-panel").hidden = false;
    await refresh();
    return "Ready.";
  });
  $("w-refresh").onclick = () => void busy(async () => { await refresh(); return "Up to date."; });
  $("w-save").onclick = () => void busy(async () => {
    const shares = parseUnits($<HTMLSelectElement>("w-size").value, 18);
    await account!.save(shares, say);
    return after("Saved. 0xbow now screens the deposit. Come back later and press Refresh.");
  });

  $("w-check").onclick = () => void busy(async () => {
    bill = undefined; $("w-pay").hidden = true;
    if (!holdings) throw new Refused("Press Refresh to read your savings before checking the bill.");
    say("Reading the request and asking the relayer for its fee");
    const b = await account!.readBill($<HTMLTextAreaElement>("w-bill").value);
    const from = best();
    if (!from) throw new Refused("No approved savings to pay from yet");
    const d = await account!.check(b, from), dollars = (n: bigint) => usd((n * from.worth) / from.shares, 4);
    if (!d.ok) throw new Refused(`Refused. The bill is ${dollars(d.bill)} USDT and the relay fee ${dollars(d.fee)}. Only ${dollars(d.spare)} is above the brim, so this would take ${dollars(d.short)} out of your savings.`);
    // The request box stays open while the relayer answers, and the pay button must be for what the box shows.
    if ($<HTMLTextAreaElement>("w-bill").value.trim() !== b.raw) throw new Refused("The request changed while it was being checked. Check the bill again.");
    bill = b; $("w-pay").hidden = false; $("w-pay").textContent = `Pay ${dollars(d.bill)} USDT privately`;
    return `The interest covers it: ${dollars(d.bill)} USDT for the bill, ${dollars(d.fee)} for the relayer. Your savings stay whole. ${crowdWarning(Number((d.bill * from.worth) / from.shares) / 1e18)}`.trim();
  });
  const best = () => holdings?.filter((h) => h.state === "ready" && h.putIn !== undefined).sort((a, b) => (a.spare! < b.spare! ? 1 : -1))[0];
  // Editing the request after a check voids that check: the pay button goes,
  // and the line that said the interest covers it must not stay up either.
  $("w-bill").oninput = () => {
    if (bill && !working) line.textContent = "The request changed, so the check no longer applies. Check the bill again.";
    bill = undefined; $("w-pay").hidden = true;
  };
  // Likewise a request written for one amount must not be copied or backed up
  // as if it were for the amount now in the field.
  $<HTMLInputElement>("w-amount").oninput = () => { $("w-made").hidden = true; $<HTMLTextAreaElement>("w-request").value = ""; };
  $("w-pay").onclick = () => void busy(async () => {
    const from = best();
    if (!bill || !from) throw new Refused("Check the bill first");
    const paying = bill;
    const hash = await account!.pay(paying, from, say);
    const input = $<HTMLTextAreaElement>("w-bill");
    if (input.value.trim() === paying.raw) input.value = "";
    return after(`Paid. The relayer's transaction is ${hash}.`);
  });

  $("w-ask").onclick = () => void busy(async () => {
    let amount: bigint;
    try { amount = parseAmount($<HTMLInputElement>("w-amount").value, 0.01, 1000); } catch (e) { throw new Refused((e as Error).message); } // a typo, not money at risk
    say("Writing the request");
    const typed = $<HTMLInputElement>("w-amount").value;
    const written = await account!.request(amount);
    if ($<HTMLInputElement>("w-amount").value !== typed) throw new Refused("The amount changed while the request was being written. Write it again.");
    $<HTMLTextAreaElement>("w-request").value = written;
    $("w-made").hidden = false;
    return "Send this text to the payer privately. Save the backup too: without it, only this browser can collect the money.";
  });
  $("w-copy").onclick = () => void busy(async () => {
    try { await navigator.clipboard.writeText($<HTMLTextAreaElement>("w-request").value); } catch { throw new Refused("This browser would not copy. Select the text above and copy it by hand."); }
    return "Copied.";
  });
  $("w-backup").onclick = () => void busy(async () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([await account!.backup()], { type: "application/json" })); a.download = "overbrim-backup.json"; a.click(); URL.revokeObjectURL(a.href);
    return "Backup saved. Only this wallet can open it.";
  });
  $<HTMLInputElement>("w-restore").onchange = (e) => void busy(async () => {
    const input = e.target as HTMLInputElement, f = input.files?.[0];
    if (!f) return;
    try { await account!.restore(await f.text()); } catch { throw new Refused("This wallet cannot open that file"); } finally { input.value = ""; }
    return after("Backup restored.");
  });
  $("w-size").replaceChildren(...SIZES.map((n) => new Option(`${n.toLocaleString("en-US")} ppUSDT`, String(n))));
}
