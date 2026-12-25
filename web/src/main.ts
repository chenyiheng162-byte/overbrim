import { download, readPublicData, Round, type LoadFile, type PublicData } from "../../src/pool.ts";
import { daysUntil, depositsThatCover, depositsThatFit, earnings, FEW, savingsNeeded, SIZES, trailingApr, worth } from "../../src/budget.ts";
import { parseAmount, story, TooSlow, usd, type Step } from "../../src/story.ts";

import { walletPart } from "./wallet-ui.ts";

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const el = (tag: string, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
interface Facts { apr30: number; rate: number; relayFee: number; deposits: number; alone: number; earned: number[] }
interface Recorded extends Facts { time: number; block: number; savings: string; bill: string; steps: Step[] }
declare const __REPO__: string;

const recorded: Promise<Recorded> = fetch("./recorded.json").then((r) => r.json());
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

function estimate() {
  const line = $("estimate");
  line.className = "";
  let s: bigint, b: bigint;
  try { s = parseAmount($<HTMLSelectElement>("savings").value, 10, 100_000); b = parseAmount($<HTMLInputElement>("bill").value, 0.01, 1000); }
  catch (e) { line.textContent = (e as Error).message; line.className = "bad"; $("few").textContent = ""; return undefined; }
  if (facts) {
    const [sn, bn] = [(Number(s) / 1e18) * facts.rate, Number(b) / 1e18];
    const pct = (facts.apr30 * 100).toFixed(2);
    line.textContent = `That is ${Math.round(sn).toLocaleString("en-US")} USDT. At the last 30 days' rate (${pct}% a year${live ? "" : ", saved"}), interest covers this bill every ${daysUntil(sn, bn, facts.relayFee, facts.apr30).toLocaleString("en-US")} days. `
      + `Once a month takes ${Math.ceil(savingsNeeded(bn, facts.relayFee, facts.apr30)).toLocaleString("en-US")} USDT.`;
  }
  showCrowd(Number(b) / 1e18);
  return { s, b };
}
/** How many real deposits have earned enough to pay a bill of this size today. */
const crowd = (bill: number) => (facts ? depositsThatCover(bill + facts.relayFee, facts.earned) : undefined);
const crowdWarning = (bill: number) => {
  const n = crowd(bill);
  return n === undefined || n >= FEW ? "" : `${n === 0 ? "None" : `Only ${n}`} of the ${facts!.deposits} real deposits ${n === 1 ? "has" : "have"} earned this much so far, so a payee who cashes out at once stands out. Smaller bills hide better.`;
};
function showCrowd(bill: number) {
  $("few").textContent = crowdWarning(bill);
  if (facts) $("crowd").textContent = `A ${usd(parseAmount(String(bill), 0, 1000))} USDT bill could have been paid from the interest of ${crowd(bill)} of those ${facts.deposits}.`;
}
function showAlone() {
  if (facts) $("alone").textContent = `${facts.alone} of the ${facts.deposits} USDT savings deposits in the real pool that have not left in public have earned an amount that fits no other deposit${live ? " (counted just now)" : ` (counted ${savedOn})`}.`;
}

function drawJar(savings: string, jar?: Step["jar"]) {
  // The bill sits 70 units above the brim; interest is drawn to that scale and stops at the glass's rim.
  const h = jar ? Math.min(105, (jar.spare / jar.need) * 70) : 0;
  const over = $<SVGRectElement>("over");
  over.setAttribute("y", String(130 - h)); over.setAttribute("height", String(h));
  $("jar-s").textContent = savings ? `${savings} ppUSDT` : "";
  $("jar-o").textContent = jar && jar.spare >= 0.01 ? `+${jar.spare.toFixed(2)}` : "";
}
function addStep(s: Step) {
  const li = el("li"); li.dataset.step = s.id;
  if (s.id === "early") li.className = "refused";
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

// Circuit files, with one progress bar over all of them.
const got = new Map<string, [number, number]>();
const files = new Map<string, Promise<Uint8Array>>();
const load: LoadFile = (cid, url) => {
  let p = files.get(cid);
  if (!p) files.set(cid, p = (async () => {
    return download(cid, url, async (r) => {
      const total = Number(r.headers.get("content-length")) || 0;
      const parts: Uint8Array[] = []; let n = 0;
      for (const reader = r.body!.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); n += value.length; got.set(cid, [n, Math.max(total, n)]);
        const all = [...got.values()];
        $<HTMLProgressElement>("bar").value = all.reduce((a, x) => a + x[0], 0) / all.reduce((a, x) => a + x[1], 0);
      }
      const out = new Uint8Array(n); let at = 0;
      for (const x of parts) { out.set(x, at); at += x.length; }
      return out;
    });
  })()), p.catch(() => files.delete(cid));
  return p;
};

/** Shows the saved run, which `npm run round -- 5000 5 web/public/recorded.json` made. Says why, and that it is saved. */
async function showSaved(why: string): Promise<Step[]> {
  const r = await recorded;
  $("now").textContent = `${why} ${r.savings} ppUSDT and a ${r.bill} USDT bill, from ${new Date(r.time * 1000).toISOString().slice(0, 10)} at block ${r.block.toLocaleString("en-US")}. Nothing in it was computed just now.`;
  $("steps").replaceChildren(); r.steps.forEach(addStep);
  drawJar(Number(r.savings).toLocaleString("en-US"), r.steps.at(-1)!.jar);
  return r.steps;
}
const showVerdict = () => { $("verdict").hidden = false; $("verdict").textContent = "Bill paid. Savings whole. The public cannot tell from the payment whose savings paid it."; };
const CIRCUITS = ["deposit", "transact_1x2", "transact_1x1"];
async function run(savings: bigint, bill: bigint) {
  const [now, bar, verdict, button] = [$("now"), $<HTMLProgressElement>("bar"), $("verdict"), $<HTMLButtonElement>("run")];
  document.body.removeAttribute("data-done");
  button.disabled = $<HTMLButtonElement>("saved").disabled = true; button.textContent = "Running…";
  now.className = ""; verdict.hidden = true; bar.hidden = false; $("steps").replaceChildren(); drawJar(usd(savings, 0));
  if (innerWidth <= 760) document.querySelector(".stage")!.scrollIntoView();
  const say = (t: string) => { now.textContent = `${t}…`; };
  const done: Step[] = [];
  let mode = "live";
  try {
    say("Reading BNB Chain and 0xbow's pool snapshot");
    const d = await freshData();
    const round = new Round(d, savings * 2n, load);
    void round.circuits.preload(...CIRCUITS).then(() => { bar.hidden = true; }, () => {});
    for await (const s of story(round, savings, bill, say)) { done.push(s); addStep(s); drawJar(usd(savings, 0), s.jar); await (window as { afterStep?: (id: string) => Promise<void> }).afterStep?.(s.id); } // afterStep: set only by scripts/record.ts
    now.textContent = `Done. ${round.chain.receipts.length} transactions ran against BNB Chain block ${Number(d.block).toLocaleString("en-US")}. None was broadcast.`;
  } catch (e) {
    console.warn(e);
    now.className = "bad";
    if (e instanceof TooSlow) { now.textContent = e.message; mode = "too-slow"; }
    else {
      done.splice(0, done.length, ...await showSaved(`The live run stopped: ${(e as Error).message.slice(0, 160)}. Below is our saved run instead,`)); mode = "recorded";
    }
  }
  if (allOk(done)) showVerdict();
  bar.hidden = true; button.disabled = $<HTMLButtonElement>("saved").disabled = false; button.textContent = "Run it again";
  document.body.dataset.done = allOk(done) ? mode : mode === "too-slow" ? mode : "failed";
}

$("savings").replaceChildren(...SIZES.map((n) => new Option(`${n.toLocaleString("en-US")} ppUSDT`, String(n), n === 5000, n === 5000)));
walletPart(load, crowdWarning);
$("saved").addEventListener("click", async () => {
  $("now").className = ""; $("verdict").hidden = true;
  if (allOk(await showSaved("This is our saved run, shown at once:"))) showVerdict();
  if (innerWidth <= 760) document.querySelector(".stage")!.scrollIntoView();
  document.body.dataset.done = "recorded";
});
$("form").addEventListener("submit", (e) => { e.preventDefault(); const v = estimate(); if (v) void run(v.s, v.b); });
for (const id of ["savings", "bill"]) $(id).addEventListener("input", () => { estimate(); if (!$<HTMLButtonElement>("run").disabled && !document.body.dataset.done) drawJar(Number($<HTMLSelectElement>("savings").value).toLocaleString("en-US")); });
if (__REPO__) { const a = el("a", "Source code and README") as HTMLAnchorElement; a.href = __REPO__; $("links").append(a, "."); }
drawJar("5,000");
void (async () => {
  try {
    const d = await freshData();
    const rate = d.rates.at(-1)!.rate;
    const apr = trailingApr(d.rates, 30);
    if (!apr) throw new Error("rate history is too short");
    facts = { apr30: apr, rate: Number(rate) / 1e18, relayFee: Number(d.relayFee) / 1e18, deposits: d.deposits.length,
      alone: d.deposits.filter((x) => depositsThatFit(worth(x.shares, rate) - x.assets, d.deposits, rate) === 1).length,
      earned: earnings(d.deposits, rate) };
    live = true;
  } catch { const r = await recorded; facts = r; savedOn = new Date(r.time * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); }
  estimate(); showAlone();
  document.body.dataset.ready = live ? "live" : "saved";
})();
