// The checker with one edit of its source, for the mutation checks of a test: a copy of src/ whose file `file` has
// `from` replaced by `to` (`from` occurs exactly once), imported as a module of its own.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { check } from "../src/check/oracle.js";

export interface Mutation { name: string; file: "check/e4.ts" | "check/keyed.ts" | "check/calendar-table.ts" | "check/encode.ts" | "check/timed.ts" | "lang/typecheck.ts" | "lang/dates.ts" | "lang/zones.ts" | "gen/model.ts" | "gen/validate/index.ts" | "runtime/http.ts" | "runtime/http-frontend.ts" | "lang/ordered.ts" | "runtime/durable/index.ts" | "runtime/index.ts" | "runtime/frontend.ts" | "runtime/host-zone.ts" | "run/step.ts" | "run/render.ts" | "run/run.ts"; from: string; to: string;
  /** a second edit of the same file, made after the first (a block that moves) */
  also?: [from: string, to: string] }

/** Runs `f` with the `check` of each mutant, and `load`, which imports another file of its copy ("check/encode.ts");
 *  the copies are removed at the end. With `tz`, the copies find the vendored tz data (lang/zones.ts); without `checker`, `check` is not loaded, and is null. */
export async function eachMutant(mutations: Mutation[], f: (m: Mutation, mutated: typeof check, load: (file: string) => Promise<unknown>) => void | Promise<void>, tz = false, checker = true): Promise<void> {
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-mutant-"));
  try {
    if (tz) fs.cpSync(path.join(src, "..", "tz"), path.join(tmp, "tz"), { recursive: true });
    for (const [i, m] of mutations.entries()) {
      const dir = path.join(tmp, `m${i}`);
      fs.cpSync(src, dir, { recursive: true });
      let text = fs.readFileSync(path.join(dir, m.file), "utf8").replace(/\r\n/g, "\n");
      for (const [from, to] of [[m.from, m.to], ...(m.also ? [m.also] : [])] as [string, string][]) {
        const n = text.split(from).length - 1;
        if (n !== 1) throw new Error(`mutation ${m.name}: the text to replace occurs ${n} times in ${m.file}`);
        text = text.replace(from, () => to);
      }
      fs.writeFileSync(path.join(dir, m.file), text);
      const load = (file: string): Promise<unknown> => import(pathToFileURL(path.join(dir, file)).href);
      await f(m, checker ? ((await load("check/oracle.ts")) as { check: typeof check }).check : null as never, load);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
