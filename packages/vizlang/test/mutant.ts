// The checker with one edit of its source, for the mutation checks of a test: a copy of src/ whose file `file` has
// `from` replaced by `to` (`from` occurs exactly once), imported as a module of its own.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { check } from "../src/check/oracle.js";

export interface Mutation { name: string; file: "check/e4.ts" | "check/impl.ts" | "lang/typecheck.ts" | "run/step.ts" | "run/render.ts" | "runtime/index.ts"; from: string; to: string }

/** Runs `f` with the `check` of each mutant, and `read`, which imports another file of its copy; the copies are removed at the end. */
export async function eachMutant(mutations: Mutation[], f: (m: Mutation, mutated: typeof check, read: (rel: string) => Promise<unknown>) => void | Promise<void>): Promise<void> {
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-mutant-"));
  try {
    for (const [i, m] of mutations.entries()) {
      const dir = path.join(tmp, `m${i}`);
      fs.cpSync(src, dir, { recursive: true });
      const text = fs.readFileSync(path.join(dir, m.file), "utf8").replace(/\r\n/g, "\n");
      const n = text.split(m.from).length - 1;
      if (n !== 1) throw new Error(`mutation ${m.name}: the text to replace occurs ${n} times in ${m.file}`);
      fs.writeFileSync(path.join(dir, m.file), text.replace(m.from, () => m.to));
      const read = (rel: string) => import(pathToFileURL(path.join(dir, rel)).href);
      await f(m, ((await read("check/oracle.ts")) as { check: typeof check }).check, read);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
