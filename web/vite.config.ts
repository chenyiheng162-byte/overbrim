import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  base: "./",
  // Include the small saved round in the page bundle so the first clicks never wait on another request.
  define: { __RECORDED__: readFileSync(path("./public/recorded.json"), "utf8"),
    global: "globalThis", "process.env.NODE_DEBUG": "false", __REPO__: JSON.stringify("https://github.com/chenyiheng162-byte/overbrim") },
  resolve: { alias: { assert: path("../src/shims/assert.ts"), events: path("../node_modules/events/events.js") } },
  build: { target: "es2022", chunkSizeWarningLimit: 5000 },
});
