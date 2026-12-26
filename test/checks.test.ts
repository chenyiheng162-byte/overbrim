// Offline tests for the check scripts and the page's own wording: the parts a
// judge on another machine meets first.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { chromeArgs, chromeCandidates, findChrome } from "../scripts/chrome.ts";
import { countVerdict, doneVerdict } from "../scripts/live-count.ts";
import { failureReason } from "../src/story.ts";

test("Chrome is found on Linux, in a Playwright cache, and CHROME wins", () => {
  const only = (...paths: string[]) => (p: string) => paths.includes(p);
  const noCache = () => [];
  assert.equal(findChrome({ env: {}, home: "/home/x", exists: only("/usr/bin/chromium"), list: noCache }), "/usr/bin/chromium");
  assert.equal(findChrome({ env: {}, home: "/home/x", exists: only("/usr/bin/google-chrome", "/usr/bin/chromium"), list: noCache }), "/usr/bin/google-chrome");
  // A Playwright cache, newest first.
  const cache = (dir: string) => (dir.endsWith("ms-playwright") ? ["chromium-1100", "chromium-1200", "ffmpeg-1011"] : []);
  assert.equal(
    findChrome({ env: {}, home: "/home/x", exists: only("/home/x/.cache/ms-playwright/chromium-1100/chrome-linux64/chrome",
      "/home/x/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome"), list: cache }),
    "/home/x/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome");
  assert.ok(chromeCandidates({ home: "/home/x", list: cache }).includes("/home/x/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome"));
  // CHROME wins over everything, and a CHROME pointing nowhere is named, not ignored.
  assert.equal(findChrome({ env: { CHROME: "/opt/my/chrome" }, exists: only("/opt/my/chrome", "/usr/bin/google-chrome"), list: noCache }), "/opt/my/chrome");
  assert.throws(() => findChrome({ env: { CHROME: "/nope/chrome" }, exists: only("/usr/bin/google-chrome"), list: noCache }), /CHROME=\/nope\/chrome does not exist/);
  assert.throws(() => findChrome({ env: {}, home: "/home/x", exists: () => false, list: noCache }), /no Chrome or Chromium found.*CHROME=\/path\/to\/chrome/s);
});

test("root gets --no-sandbox, other users do not", () => {
  assert.ok(chromeArgs(0).includes("--no-sandbox"));
  assert.ok(!chromeArgs(1000).includes("--no-sandbox"));
  assert.ok(!chromeArgs(undefined).includes("--no-sandbox"));
});


test("a live count that falls back to the saved figures is an environment warning, not a failure", () => {
  const saved = "92 of the 103 deposits have earned an amount that fits no other deposit (counted 25 December 2026).";
  const v = countVerdict("live", saved, "25 December 2026");
  assert.deepEqual([v.ok, v.degraded], [true, true]);
  assert.match(v.message, /live count unavailable \(environment\)/);
  assert.match(v.message, /not a product failure/i);
  const live = countVerdict("live", saved.replace("25 December 2026", "just now"), "25 December 2026");
  assert.deepEqual([live.ok, live.degraded], [true, false]);
  // No count at all is still a failure, and it says what the page said.
  const none = countVerdict("live", "", "25 December 2026");
  assert.equal(none.ok, false); assert.match(none.message, /no saved count shown/);
  // Blocked mode must show the saved count with its day.
  assert.equal(countVerdict("blocked", saved, "25 December 2026").ok, true);
  assert.equal(countVerdict("blocked", saved.replace("25 December 2026", "just now"), "25 December 2026").ok, false);
});

test("a saved run standing in for a live one is excused only when the count already fell back", () => {
  assert.deepEqual([doneVerdict("live", "live", false).ok, doneVerdict("blocked", "recorded", false).ok], [true, true]);
  const env = doneVerdict("live", "recorded", true);
  assert.deepEqual([env.ok, env.degraded], [true, true]);
  assert.match(env.message, /live run unavailable \(environment\)/);
  const product = doneVerdict("live", "recorded", false);
  assert.equal(product.ok, false); assert.match(product.message, /not explained by the network/);
  assert.equal(doneVerdict("live", "failed", true).ok, false);
  assert.equal(doneVerdict("blocked", "live", false).ok, false);
});


test("a failure is one clause, so no sentence about it ends with a double full stop", () => {
  for (const why of ["HTTP request failed.", "HTTP request failed..", "Failed to fetch", "The request timed out.", "node answered 503"])
    assert.equal(failureReason(why), "a public service did not answer", why);
  assert.equal(failureReason("Boom.."), "Boom");
  assert.equal(failureReason("  spaced out.  "), "spaced out");
  assert.equal(failureReason(""), "something went wrong");
  for (const why of ["HTTP request failed.", "Boom.", "Boom.."])
    assert.ok(!`That did not work: ${failureReason(why)}. Nothing was sent.`.includes(".."), why);
});

const page = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../web/src/style.css", import.meta.url), "utf8");

test("the first screen states the quantified bounds and the cost", () => {
  const bounds = page.match(/<p class="bounds">([\s\S]*?)<\/p>/)?.[1] ?? "";
  assert.match(bounds, /about 103 savings deposits/);
  assert.match(bounds, /only 11 had earned enough interest to pay a 5 USDT bill/);
  assert.match(bounds, /hidden from the public, not from 0xbow's screening, which can link it to its deposit/);
  assert.match(bounds, /about 4,400 USDT of savings/);
  assert.match(bounds, /25 December 2026/);
  assert.match(bounds, /last 30 days' rate \(1\.39% a year\)/);
  // It sits in the header, before the hands-on part: the first screen, not a footnote.
  assert.ok(page.indexOf('class="bounds"') < page.indexOf('id="play"'));
});

test("the wallet part carries a visible not-tested-with-real-money badge", () => {
  assert.match(page, /<p class="untested"><span class="badge">Not tested with real money<\/span>/);
  assert.match(css, /\.untested\{[^}]*border:/);
  assert.match(css, /\.badge\{[^}]*font-weight:700/);
});

test("jar labels are enlarged on small screens", () => {
  const small = css.match(/@media \(max-width:760px\)\{[^}]*#play\{[\s\S]*?\}\}/)?.[0] ?? "";
  assert.match(small, /#play figure\{max-width:185px/);
  assert.match(small, /svg text\{font-size:18px\}/);
  assert.match(small, /svg \.sub\{font-size:15px\}/);
});
