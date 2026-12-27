import { download, readPublicData, Round, type LoadFile, type PublicData } from "../../src/pool.ts";
import { depositsThatCover, depositsThatFit, earnings, FEW, savingsNeeded, SIZES, trailingApr, worth } from "../../src/budget.ts";
import { Play } from "../../src/play.ts";
import { failureReason, parseAmount, story, TooSlow, usd, type Step } from "../../src/story.ts";

import { walletPart } from "./wallet-ui.ts";

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const el = (tag: string, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
interface Facts { apr30: number; rate: number; relayFee: number; deposits: number; alone: number; earned: number[] }
interface Recorded extends Facts { time: number; block: number; savings: string; bill: string; steps: Step[] }
declare const __REPO__: string;

declare const __RECORDED__: Recorded;
const recorded = __RECORDED__;
let data: Promise<PublicData> | undefined;
let readAt = 0;
/** Public nodes forget old state, so a fresh block is taken when the last one is over ten minutes old. */
const freshData = () => {
  if (!data || Date.now() - readAt > 600_000) { readAt = Date.now(); data = readPublicData(); data.catch(() => { data = undefined; }); }
  return data;
};
let facts: Facts | undefined;
let live = false;
/** The day the saved figures were taken, for when they stand in for live ones. */
let savedOn = "";

let game: Play | undefined;
const nf = (n: number, digits = 0) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const plural = (n: number, what: string) => `${nf(n)} ${what}${n === 1 ? "" : "s"}`;

/** Reads the two fields. Undefined, with the reason on the page, when the bill is not a usable amount. */
function inputs() {
  try { return { s: parseAmount($<HTMLSelectElement>("savings").value, 10, 100_000), b: parseAmount($<HTMLInputElement>("bill").value, 0.01, 1000) }; }
  // No stale figures for a bill that is no longer readable: the monthly-cost
  // line and the crowd count described the old bill, so they go too.
  catch (e) {
    say((e as Error).message, "bad");
    $("few").textContent = ""; $("basis").textContent = ""; $("crowd").textContent = "";
    $("wait").textContent = "Wait"; $("cannot").textContent = "";
    return undefined;
  }
}
function say(text: string, cls = "", you = "", world = "") {
  $("said").textContent = text; $("said").className = cls;
  $("seen").hidden = !you; $("seen-you").textContent = you; $("seen-world").textContent = world;
}
/** Redraws the hands-on jar and the lines under it. `fresh` starts again at day 0. */
function table(fresh = false) {
  const v = inputs();
  if (!v || !facts) return;
  // A savings change made while the bill was unreadable never reached here, so
  // compare against the game's own savings rather than trusting the event.
  if (fresh || !game || game.shares !== v.s) { game = new Play(facts, v.s); say("Day 0. Press Pay the bill and see what happens."); }
  $("cannot").textContent = "";
  drawJar("play", usd(v.s, 0), game.jar(v.b));
  $("wait").textContent = `Wait ${plural(game.nextWait(v.b), "day")}`;
  const f = game.facts;
  $("basis").textContent = `This part is arithmetic, nothing is sent: the app's own rule at the real exchange rate, moved forward at the last 30 days' rate (${(f.apr30 * 100).toFixed(2)}% a year${live && f === facts ? "" : `, saved ${savedOn}`}). The drawing is not to scale. `
    + `Paying ${usd(v.b)} USDT every month takes about ${nf(Math.ceil(savingsNeeded(Number(v.b) / 1e18, f.relayFee, f.apr30)))} USDT of savings.`;
  showCrowd(v.b);
}
function pay() {
  const v = inputs();
  if (!v || !game) return;
  const m = game.pay(v.b), money = (shares: bigint, digits = 2) => usd(worth(shares, m.rate), digits);
  if (m.kind === "refused") {
    const more = m.daysMore === undefined ? "At this rate the interest needs more than ten years. Raise the savings or lower the bill." : `The interest covers it in ${plural(m.daysMore, "more day")}.`;
    say(`Day ${game.day}: refused.`, "refused", `Paying now would take ${money(m.decision.short)} USDT out of your savings. ${more}`, "Nothing. No transaction is made.");
  } else {
    say(`Day ${game.day}: paid from the interest.`, "paid", `The payee gets ${usd(v.b)} USDT, the relayer ${money(m.decision.fee)}. Your savings are still worth ${money(game.held)} USDT; you put in ${usd(game.principal)}.`,
      "Only that a relayer sent a private transfer. Your address, the payee, the amount and your savings are not in it. The run below checks that on the real contracts.");
  }
  table();
}
/** How many real deposits have earned enough to pay a bill of this size today. */
const crowd = (bill: number) => (facts ? depositsThatCover(bill + facts.relayFee, facts.earned) : undefined);
const crowdWarning = (bill: number) => {
  const n = crowd(bill);
  return n === undefined || n >= FEW ? "" : `${n === 0 ? "None" : `Only ${n}`} of the ${facts!.deposits} real deposits ${n === 1 ? "has" : "have"} earned this much so far, so a payee who cashes out at once stands out. Smaller bills hide better.`;
};
/** Takes the integer amount: turning it into a float and reading that back failed for bills such as 590.31. */
function showCrowd(amount: bigint) {
  const bill = Number(amount) / 1e18;
  $("few").textContent = crowdWarning(bill);
  if (facts) $("crowd").textContent = `A ${usd(amount)} USDT bill could have been paid from the interest of ${crowd(bill)} of those ${facts.deposits}.`;
}
function showAlone() {
  if (facts) $("alone").textContent = `${facts.alone} of the ${facts.deposits} USDT savings deposits in the real pool that have not left in public have earned an amount that fits no other deposit${live ? " (counted just now)" : ` (counted ${savedOn})`}.`;
}

function drawJar(where: "play" | "stage", savings: string, jar?: Step["jar"]) {
  const part = <T extends Element>(cls: string) => document.querySelector(`#${where} svg .${cls}`) as T;
  // The bill sits 70 units above the brim; interest is drawn to that scale and stops at the glass's rim.
  const h = jar ? Math.min(105, (jar.spare / jar.need) * 70) : 0;
  const over = part<SVGRectElement>("over");
  over.setAttribute("y", String(130 - h)); over.setAttribute("height", String(h));
  part("s").textContent = savings ? `${savings} ppUSDT` : "";
  part("o").textContent = jar && jar.spare >= 0.01 ? `+${nf(Math.floor(jar.spare * 100) / 100, 2)}` : "";
}
/** `saved` is the day of a saved run. It is printed on every step, so a step on its own cannot pass for a live one. */
function addStep(s: Step, saved = "") {
  const li = el("li"); li.dataset.step = s.id;
  if (s.id === "early") li.className = "refused";
  if (saved) li.append(el("span", `Saved run, ${saved}`, "stamp"));
  li.append(el("h3", s.title));
  const two = li.appendChild(el("div", "", "two"));
  for (const [who, lines] of [["What the people involved know", s.you], ["What everyone else sees", s.world]] as const) {
    const box = two.appendChild(el("div")); box.append(el("b", who), ...lines.map((t) => el("p", t)));
  }
  const ul = li.appendChild(el("ul", "", "checks"));
  for (const c of s.checks) ul.append(el("li", c.text, c.ok ? "" : "bad"));
  $("steps").append(li);
}
const allOk = (steps: Step[]) => steps.length === 5 && steps.every((s) => s.checks.every((c) => c.ok));

// Circuit files, with one progress bar over all of them. They are kept, so a run that was left and started again goes on where it was.
const got = new Map<string, [number, number]>();
const files = new Map<string, Promise<Uint8Array>>();
const load: LoadFile = (cid, url) => {
  let p = files.get(cid);
  if (!p) files.set(cid, p = download(cid, url, (n, total) => {
    got.set(cid, [n, Math.max(total, n)]);
    const all = [...got.values()];
    $<HTMLProgressElement>("bar").value = all.reduce((a, x) => a + x[0], 0) / all.reduce((a, x) => a + x[1], 0);
  })), p.catch(() => files.delete(cid));
  return p;
};
const day = (r: Recorded) => new Date(r.time * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Shows the saved run, which `npm run round -- 5000 5 web/public/recorded.json` made. Says why, and that it is saved. */
function showSaved(why: string): Step[] {
  const r = recorded;
  $("stage").hidden = false; $("stage").className = "stage old"; $("bar").hidden = $("leave").hidden = true;
  $("now").textContent = `${why} ${nf(Number(r.savings))} ppUSDT and a ${r.bill} USDT bill, from ${day(r)} at block ${r.block.toLocaleString("en-US")}. Nothing in it was computed just now.`;
  $("steps").replaceChildren(); r.steps.forEach((s) => addStep(s, day(r)));
  drawJar("stage", nf(Number(r.savings)), r.steps.at(-1)!.jar);
  return r.steps;
}
const showVerdict = () => { $("verdict").hidden = false; $("verdict").textContent = "Bill paid. Savings whole. The public cannot tell from the payment whose savings paid it."; };
const CIRCUITS = ["deposit", "transact_1x2", "transact_1x1"];
/** Goes up when a run starts or the saved run is opened. A live run that is no longer the newest stops touching the page. */
let turn = 0;
async function run(savings: bigint, bill: bigint) {
  const mine = ++turn;
  const fields = () => `${$<HTMLSelectElement>("savings").value} ${$<HTMLInputElement>("bill").value}`, asked = fields();
  const [now, bar, button] = [$("now"), $<HTMLProgressElement>("bar"), $<HTMLButtonElement>("run")];
  document.body.removeAttribute("data-done");
  button.disabled = true; button.textContent = "Running…";
  $("stage").hidden = false; $("stage").className = "stage";
  now.className = ""; $("verdict").hidden = true; bar.hidden = $("leave").hidden = false; $("steps").replaceChildren(); drawJar("stage", usd(savings, 0));
  $("stage").scrollIntoView();
  const t0 = Date.now(), seconds = () => Math.round((Date.now() - t0) / 1000);
  let doing = "Reading BNB Chain and 0xbow's pool snapshot", loading = true;
  const tell = () => {
    if (mine !== turn) return;
    const mb = [...got.values()].reduce((a, x) => a + x[0], 0) / 1e6;
    now.textContent = `${doing}… ${seconds()} s${loading && mb ? `. ${mb.toFixed(0)} of about 47 MB downloaded` : ""}`;
  };
  const clock = setInterval(tell, 1000);
  const say = (t: string) => { doing = t; tell(); };
  const done: Step[] = [];
  let mode = "live";
  try {
    tell();
    const d = await freshData();
    if (mine !== turn) return;
    const round = new Round(d, savings * 2n, load);
    void round.circuits.preload(...CIRCUITS).then(() => { loading = false; if (mine === turn) bar.hidden = true; }, () => {});
    for await (const s of story(round, savings, bill, say)) {
      if (mine !== turn) return;
      done.push(s); addStep(s); drawJar("stage", usd(savings, 0), s.jar);
      await (window as { afterStep?: (id: string) => Promise<void> }).afterStep?.(s.id); // afterStep: set only by scripts/record.ts
    }
    if (mine !== turn) return;
    clearInterval(clock);
    now.textContent = `Done in ${seconds()} s. ${round.chain.receipts.length} transactions ran against BNB Chain block ${Number(d.block).toLocaleString("en-US")}. None was broadcast.`;
  } catch (e) {
    console.warn(e);
    if (mine !== turn) return;
    clearInterval(clock);
    now.className = "bad";
    if (e instanceof TooSlow) { now.textContent = e.message; mode = "too-slow"; }
    else {
      done.splice(0, done.length, ...showSaved(`The live run stopped: ${failureReason((e as Error).message)}. Below is our saved run instead,`)); mode = "recorded";
    }
  } finally { clearInterval(clock); }
  if (allOk(done)) showVerdict();
  bar.hidden = $("leave").hidden = true; button.disabled = false; button.textContent = "Run it again";
  document.body.dataset.done = allOk(done) ? mode : mode === "too-slow" ? mode : "failed";
  if (fields() !== asked) markRunStale(); // edited while it ran, before there was a result to mark
}

$("savings").replaceChildren(...SIZES.map((n) => new Option(nf(n), String(n), n === 5000, n === 5000)));
walletPart(load, crowdWarning);
$("saved").addEventListener("click", () => {
  $("cannot").textContent = "";
  turn++; // a live run in progress is set aside; what it has downloaded is kept
  $<HTMLButtonElement>("run").disabled = false; $("run").textContent = "Run it, no wallet";
  $("now").className = ""; $("verdict").hidden = true;
  if (allOk(showSaved("This is our saved run, shown at once:"))) showVerdict();
  $("stage").scrollIntoView();
  document.body.dataset.done = "recorded";
});
$("leave").addEventListener("click", () => $("saved").click());
$("run").addEventListener("click", () => {
  const v = inputs();
  if (!v) { $("play").scrollIntoView(); return; }
  // The contracts would say so too, but only after the download and a proof. They use the rate of the day, so near two years they are left to decide.
  const hopeless = facts && new Play(facts, v.s).daysMore(v.b, 1000) === undefined;
  $("cannot").textContent = hopeless ? `Not started. The interest on ${usd(v.s, 0)} ppUSDT would need more than two years to cover a ${usd(v.b)} USDT bill, so every try would be refused. Raise the savings or lower the bill above, or open the saved run.` : "";
  if (!hopeless) void run(v.s, v.b);
});
$("form").addEventListener("submit", (e) => { e.preventDefault(); pay(); });
$("wait").addEventListener("click", () => {
  const v = inputs();
  if (!v || !game) return;
  game.wait(game.nextWait(v.b)); table();
  const j = game.jar(v.b);
  say(`Day ${game.day}. The interest is ${nf(Math.floor(j.spare * 100) / 100, 2)} USDT. The bill and the relay fee cost ${nf(Math.ceil(j.need * 100) / 100, 2)}.`);
});
/** A finished run below described the old figures once either field changes. */
function markRunStale() {
  if (!document.body.dataset.done || $("stage").hidden) return;
  const verdict = $("verdict"); verdict.hidden = false;
  verdict.textContent = "The savings or bill changed since that run, so it no longer matches the figures above. Run it again for the new figures.";
}
$("savings").addEventListener("input", () => { markRunStale(); table(true); });
$("bill").addEventListener("input", () => { markRunStale(); if (game && inputs()) say(`Day ${game.day}. The bill is now ${usd(inputs()!.b)} USDT.`); table(); });
if (__REPO__) { const a = el("a", "Source code and README") as HTMLAnchorElement; a.href = __REPO__; $("links").append(a, "."); }
drawJar("play", "5,000");
void (async () => {
  // The saved figures first, so that the page works at once; the live ones replace them, but never in the middle of a game.
  facts = recorded; savedOn = day(recorded);
  table(true); showAlone();
  for (const id of ["pay", "wait", "run", "saved", "w-connect"]) $<HTMLButtonElement>(id).disabled = false;
  try {
    const d = await freshData();
    const rate = d.rates.at(-1)!.rate;
    const apr = trailingApr(d.rates, 30);
    if (!apr) throw new Error("rate history is too short");
    facts = { apr30: apr, rate: Number(rate) / 1e18, relayFee: Number(d.relayFee) / 1e18, deposits: d.deposits.length,
      alone: d.deposits.filter((x) => depositsThatFit(worth(x.shares, rate) - x.assets, d.deposits, rate) === 1).length,
      earned: earnings(d.deposits, rate) };
    live = true;
    if (game?.day === 0 && $("seen").hidden) table(true); else table();
    showAlone();
  } catch (e) { console.warn(e); }
  document.body.dataset.ready = live ? "live" : "saved";
})();
