// Finding a Chrome for the headless checks, on whatever machine runs them.
// CHROME=/path/to/chrome wins. Otherwise the usual install places are tried,
// including a Playwright browser cache, so the checks run on Linux and in
// containers as well as on the author's Mac.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { chromium, type Browser } from "playwright-core";

export interface ChromeSearch {
  env?: Record<string, string | undefined>;
  home?: string;
  exists?: (path: string) => boolean;
  list?: (dir: string) => string[];
}

const SYSTEM = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/local/bin/google-chrome",
  "/usr/local/bin/chromium",
  "/opt/google/chrome/chrome",
  "/snap/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];

/** Every place a Chrome might be, in the order they are tried. */
export function chromeCandidates(s: ChromeSearch = {}): string[] {
  const home = s.home ?? homedir();
  const list = s.list ?? ((dir: string) => { try { return readdirSync(dir); } catch { return []; } });
  const cached: string[] = [];
  for (const root of [`${home}/.cache/ms-playwright`, `${home}/Library/Caches/ms-playwright`])
    for (const dir of list(root).filter((d) => d.startsWith("chromium")).sort().reverse())
      cached.push(
        `${root}/${dir}/chrome-linux64/chrome`,
        `${root}/${dir}/chrome-linux/chrome`,
        `${root}/${dir}/chrome-mac/Chromium.app/Contents/MacOS/Chromium`,
      );
  return [...SYSTEM, ...cached];
}

/** The Chrome to use. A CHROME that points nowhere is an error, not a silent fallback. */
export function findChrome(s: ChromeSearch = {}): string {
  const env = s.env ?? process.env;
  const exists = s.exists ?? existsSync;
  if (env.CHROME) {
    if (exists(env.CHROME)) return env.CHROME;
    throw new Error(`CHROME=${env.CHROME} does not exist. Point CHROME at a Chrome or Chromium executable, or unset it to auto-detect.`);
  }
  const tried = chromeCandidates(s);
  const found = tried.find((p) => exists(p));
  if (!found) throw new Error(`no Chrome or Chromium found. Tried:\n  ${tried.join("\n  ")}\nInstall one, or run with CHROME=/path/to/chrome.`);
  return found;
}

/** Launch flags. Root (containers, CI sandboxes) needs --no-sandbox or Chrome refuses to start. */
export function chromeArgs(uid: number | undefined): string[] {
  return ["--mute-audio", "--disable-gpu", ...(uid === 0 ? ["--no-sandbox"] : [])];
}

/** Launches headless Chrome; a failure says which binary and carries Chrome's own output. */
export async function launchChrome(): Promise<Browser> {
  const executablePath = findChrome();
  try {
    return await chromium.launch({ executablePath, args: chromeArgs(process.getuid?.()) });
  } catch (e) {
    throw new Error(`Chrome failed to start (${executablePath}, args: ${chromeArgs(process.getuid?.()).join(" ")}). ` +
      `Set CHROME=/path/to/chrome to use another browser.\n${(e as Error).message}`);
  }
}
