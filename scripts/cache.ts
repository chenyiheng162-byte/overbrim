import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LoadFile } from "../src/pool.ts";
const dir = join(import.meta.dirname, "../.cache");
/** Keeps the public circuit files between runs. The caller still checks each file's hash. */
export const diskCache: LoadFile = async (cid, url) => {
  const file = join(dir, cid);
  if (!existsSync(file)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`circuit download failed: ${r.status}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${file}.${process.pid}`, new Uint8Array(await r.arrayBuffer()));
    renameSync(`${file}.${process.pid}`, file);
  }
  return new Uint8Array(readFileSync(file));
};
