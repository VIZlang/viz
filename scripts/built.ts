// The checker the benchmarks measure: the built JavaScript of packages/vizlang/dist, as `viz` runs it. Through tsx,
// the TypeScript sources run about 1.6 times slower (tsx wraps every function to keep its name), so a benchmark of
// src/ would understate the checker. The build must be current: a source file newer than the build stops the run.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "packages", "vizlang");
const built = path.join(pkg, "dist", "check", "oracle.js");
if (!fs.existsSync(built)) throw new Error("the benchmarks measure the build: run npm run build first");
const newest = (d: string): number => fs.readdirSync(d, { withFileTypes: true })
  .reduce((m, e) => Math.max(m, e.isDirectory() ? newest(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).mtimeMs), 0);
if (newest(path.join(pkg, "src")) > fs.statSync(built).mtimeMs) throw new Error("packages/vizlang/src is newer than its build: run npm run build first");

export const { check } = (await import(new URL("../packages/vizlang/dist/check/oracle.js", import.meta.url).href)) as typeof import("../packages/vizlang/src/check/oracle.js");
// what the parallel searches of this thread did (searches started, pools lost and why), from the same build
export const { parStats } = (await import(new URL("../packages/vizlang/dist/check/par.js", import.meta.url).href)) as typeof import("../packages/vizlang/src/check/par.js");
