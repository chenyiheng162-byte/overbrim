import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
const dist = new URL("../web/dist", import.meta.url).pathname;
const types: Record<string, string> = { js: "text/javascript", css: "text/css", json: "application/json", html: "text/html", txt: "text/plain", mp4: "video/mp4" };
/** Serves the built page the way a static host does. */
export async function serve() {
  if (!existsSync(`${dist}/index.html`)) throw new Error("run `npm run build` first");
  const site = createServer((req, res) => {
    const path = new URL(req.url!, "http://x").pathname.replace(/\/$/, "/index.html");
    if (path.includes("..")) { res.writeHead(400).end(); return; }
    try { const body = readFileSync(dist + path); res.writeHead(200, { "content-type": types[path.split(".").pop()!] ?? "application/octet-stream" }).end(body); }
    catch { res.writeHead(404).end(); }
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(site.address() as { port: number }).port}/`, close: () => { site.closeAllConnections(); site.close(); } };
}
export const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
