// Offline tests for the check scripts and the page's own wording: the parts a
// judge on another machine meets first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromeArgs, chromeCandidates, findChrome } from "../scripts/chrome.ts";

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
