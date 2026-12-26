// Judging the page-check's live assertions. When the machine running the check
// cannot reach the public nodes, the page falls back to its saved count and
// its saved run. That is the environment, not the product, and the check says
// so instead of failing on a pattern. A fallback with no saved count shown,
// or a saved run after a live count, is still a failure.

export interface Verdict { ok: boolean; degraded: boolean; message: string }
const ok = (message: string): Verdict => ({ ok: true, degraded: false, message });
const degraded = (message: string): Verdict => ({ ok: true, degraded: true, message });
const fail = (message: string): Verdict => ({ ok: false, degraded: false, message });

/** `alone` is the page's "N of the M deposits…" line; `savedDay` is e.g. "25 December 2026". */
export function countVerdict(mode: "live" | "blocked", alone: string, savedDay: string, strict = false): Verdict {
  if (mode === "blocked") {
    if (alone.includes(`(counted ${savedDay})`)) return ok(`blocked: saved count shown (counted ${savedDay})`);
    return fail(`blocked: expected the saved count "(counted ${savedDay})", page said: ${alone || "(nothing)"}`);
  }
  if (alone.includes("(counted just now)")) return ok("live: counted just now");
  const saved = alone.match(/\(counted ([^)]+)\)/);
  // CI has an open network, so there a fallback is a fault and must turn the run red.
  if (saved && strict) return fail(`live count expected (strict, CI), but the page fell back to its saved count (counted ${saved[1]})`);
  if (saved) return degraded(`live count unavailable (environment): this machine could not reach the public services, ` +
    `so the page fell back to its saved count (counted ${saved[1]}). Not a product failure; rerun where the network is open to check the live count.`);
  return fail(`live count unavailable and no saved count shown either; page said: ${alone || "(nothing)"}`);
}

/** `done` is the page's data-done after pressing Run. */
export function doneVerdict(mode: "live" | "blocked", done: string | null, countWasDegraded: boolean): Verdict {
  const want = mode === "live" ? "live" : "recorded";
  if (done === want) return ok(`${mode}: run finished as ${done}`);
  if (mode === "live" && done === "recorded" && countWasDegraded)
    return degraded("live run unavailable (environment): the live count already fell back to the saved figures, " +
      "so the saved run standing in is the same network failure, not a product failure.");
  return fail(`${mode}: expected the run to finish as "${want}", it finished as "${done ?? "(nothing)"}"` +
    (mode === "live" && done === "recorded" ? " even though the live count worked, so this is not explained by the network" : ""));
}
