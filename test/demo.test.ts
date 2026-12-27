// Exercise the page itself with unanswered requests and no injected wallet.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import config from "../web/vite.config.ts";

class Element {
  value = "";
  disabled = true;
  textContent = "";
  dataset: Record<string, string> = {};
  children: Element[] = [];
  events: Record<string, (e: { preventDefault(): void }) => void> = {};
  addEventListener(name: string, fn: typeof this.events[string]) { this.events[name] = fn; }
  dispatch(name: string) { this.events[name]({ preventDefault() {} }); }
  append(...items: Element[]) { this.children.push(...items); }
  appendChild(item: Element) { this.append(item); return item; }
  replaceChildren(...items: Element[]) { this.children = items; }
  setAttribute() {}
  scrollIntoView() {}
}

test("Pay, Wait and the saved run work even if no request ever answers", async () => {
  const elements = new Map<string, Element>();
  const $ = (id: string) => elements.get(id) ?? elements.set(id, new Element()).get(id)!;
  $("savings").value = "5000";
  $("bill").value = "5";
  const recording = config.define?.__RECORDED__;
  Object.assign(globalThis, {
    document: { getElementById: $, querySelector: $, createElement: () => new Element(), body: $("body") },
    window: {}, Option: class {}, __REPO__: "", __RECORDED__: recording && JSON.parse(recording),
    fetch: () => new Promise(() => {}),
  });
  const page = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const controls = ["pay", "wait", "run", "saved", "w-connect"];
  for (const id of controls) assert.ok(new RegExp(`<button id="${id}"[^>]* disabled`).test(page), id);
  assert.match(page, /id="said" role="status">Loading/);
  await import("../web/src/main.ts");
  for (const id of controls) assert.equal($(id).disabled, false, id);
  $("form").dispatch("submit");
  assert.match($("said").textContent, /^Day 0: refused/);
  $("wait").dispatch("click");
  $("form").dispatch("submit");
  assert.match($("said").textContent, /paid from the interest/);
  $("saved").dispatch("click");
  assert.equal($("steps").children.length, 5);
  assert.match($("now").textContent, /^This is our saved run/);

  $("savings").value = "10000";
  $("savings").dispatch("input");
  assert.equal($("#play svg .s").textContent, "10,000");
  assert.equal($("#stage svg .s").textContent, "5,000");
  assert.equal(page.match(/<text class="in unit"[^>]*>ppUSDT<\/text>/g)?.length, 2);

  $("savings").value = "10";
  $("savings").dispatch("input");
  $("run").dispatch("click");
  assert.match($("cannot").textContent, /^Not started/);
  $("bill").value = "";
  $("bill").dispatch("input");
  assert.equal($("cannot").textContent, "");
  assert.equal($("wait").textContent, "Wait");
});
