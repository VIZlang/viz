// The checker with one edit of its source, for the mutation checks of a test: a copy of src/ whose file `file` has
// `from` replaced by `to` (`from` occurs exactly once; `also`: more edits, of that file or of the one named), imported as
// a module of its own.
// And the gates that must find a mutation, each on a short list of programs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { check } from "../src/check/oracle.js";
import { checkNames } from "./names.js";

type SourceFile = "check/e4.ts" | "check/bdd.ts" | "check/calendar-table.ts" | "check/clock-list.ts" | "check/encode.ts" | "check/dbm.ts" | "check/impl.ts" | "check/lines.ts" | "check/timed.ts" | "lang/typecheck.ts" | "lang/dates.ts" | "lang/zones.ts" | "gen/model.ts" | "gen/validate/index.ts" | "runtime/index.ts" | "runtime/trace.ts" | "runtime/undo.ts" | "runtime/http.ts" | "runtime/http-store.ts" | "runtime/durable/index.ts" | "runtime/frontend.ts" | "runtime/host-zone.ts" | "run/step.ts" | "run/render.ts" | "run/run.ts" | "check/keyed.ts" | "check/explore.ts" | "check/two-loops.ts" | "check/par.ts" | "check/brokers.ts" | "check/broker-orbit.ts" | "check/waiting.ts" | "runtime/http-frontend.ts" | "lang/ordered.ts" | "sat/solver.ts" | "sat/order.ts" | "runtime/wire.ts" | "openapi/index.ts" | "openapi/document.ts" | "openapi/dates.ts" | "openapi/answers.ts" | "trace/check.ts" | "trace/form.ts" | "trace/index.ts" | "trace/says.ts" | "trace/sets.ts" | "trace/witness.ts" | "check/instances.ts" | "check/standing.ts";
export interface Mutation { name: string; file: SourceFile; from: string; to: string; also?: [from: string, to: string, file?: SourceFile][]; /** the copy is searched with `--workers` */ workers?: true }

/** The mutations whose names have `only` in them, and of these part `part` of `parts`. A choice that has none finds nothing, and is an error */
export function chosen<T extends { name: string }>(mutations: readonly T[], only?: string, part = 1, parts = 1): T[] {
  const out = mutations.filter((m, k) => (!only || m.name.includes(only)) && k % parts === part - 1);
  if (!out.length) throw new Error(`no mutation is chosen${only ? ` by '${only}'` : ""}${parts !== 1 ? ` in part ${part}/${parts}` : ""}`);
  return out;
}

/** Runs `f` with the `check` of each mutant, and `load`, which imports another file of its copy ("check/encode.ts");
 *  and the directory of the copy; the copies are removed at the end. With `tz`, the copies find the vendored tz data (lang/zones.ts); without `checker`, `check` is not loaded, and is null.
 *  With `part` (a directory of src that imports nothing outside itself), a copy holds that directory only. */
export async function eachMutant(mutations: Mutation[], f: (m: Mutation, mutated: typeof check, load: (file: string) => Promise<unknown>, dir: string) => void | Promise<void>, tz = false, checker = true, part = ""): Promise<void> {
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  // every text is looked for before the first mutant runs: a stale one is told at once, with all the others, and not after an hour of runs
  const stale = mutations.flatMap((m) => {
    const now = new Map<string, string>();
    return ([[m.from, m.to], ...(m.also ?? [])] as [string, string, string?][]).flatMap(([from, to, file = m.file]) => {
      const text = now.get(file) ?? fs.readFileSync(path.join(src, file), "utf8").replace(/\r\n/g, "\n"), n = text.split(from).length - 1;
      now.set(file, text.replace(from, () => to));
      return n === 1 ? [] : [`mutation ${m.name}: the text to replace occurs ${n} times in ${file}`];
    });
  });
  if (stale.length) throw new Error(stale.join("\n"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-mutant-"));
  try {
    if (tz) fs.cpSync(path.join(src, "..", "tz"), path.join(tmp, "tz"), { recursive: true });
    for (const [i, m] of mutations.entries()) {
      const dir = path.join(tmp, `m${i}`);
      fs.cpSync(path.join(src, part), path.join(dir, part), { recursive: true });
      if (m.workers) { // they load tsx by name, and the sources as the modules of a package: a copy has neither
        const worker = path.join(dir, "check", "par-worker.mjs");
        fs.writeFileSync(worker, fs.readFileSync(worker, "utf8").replace('"tsx/esm/api"', JSON.stringify(import.meta.resolve("tsx/esm/api"))));
        fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }');
      }
      const were = new Map<string, string>();
      for (const [from, to, file = m.file] of [[m.from, m.to] as [string, string], ...(m.also ?? [])]) {
        const text = fs.readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n"), n = text.split(from).length - 1;
        if (n !== 1) throw new Error(`mutation ${m.name}: the text to replace occurs ${n} times in ${file}`);
        if (!were.has(file)) were.set(file, text);
        fs.writeFileSync(path.join(dir, file), text.replace(from, () => to));
      }
      for (const [file, was] of were) checkNames(m.name, file, was, fs.readFileSync(path.join(dir, file), "utf8"));
      const load = (file: string): Promise<unknown> => import(pathToFileURL(path.join(dir, file)).href);
      await f(m, checker ? ((await load("check/oracle.ts")) as { check: typeof check }).check : null as never, load, dir);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** a program of a gate: the seed of a random one, or the name of a directed one */
export type Program = number | string;
/** A gate that a mutation must fail: what is wrong with the mutant on one of its programs, or null. A gate without
 *  `programs` is one check, run whole. */
export interface MutantGate { programs?: () => readonly Program[]; bad: (x: Program) => string | null }
/** The gates that must find a mutation, each with the programs that do, found once and written down: the unmutated
 *  checker is run on all the programs, and a mutant on these only. None that finds it any more (a generator changed), or
 *  one that is no program of its gate (a directed program renamed), is a failure of the test: `--find` tries every program
 *  on every mutation and prints the lists to write. */
export type FoundBy<G extends string> = Partial<Record<G, Program[]>>;
export function foundBy<G extends string>(name: string, by: FoundBy<G>, gates: Record<G, MutantGate>, find = false): { ok: boolean; text: string } {
  const all = Object.keys(by) as G[];
  if (find) {
    const lists = all.map((g) => {
      if (!gates[g].programs) return `${g}: ${gates[g].bad("") ? "[]" : "NOT FOUND"}`;
      const hits: [number, Program][] = [];
      for (const x of gates[g].programs()) { const t = Date.now(); if (hits.length < 8 && gates[g].bad(x)) hits.push([Date.now() - t, x]); }
      return `${g}: ${hits.length ? JSON.stringify([hits.sort((x, y) => x[0] - y[0])[0][1]]) : "NOT FOUND"}`;
    });
    return { ok: !lists.some((x) => x.endsWith("NOT FOUND")), text: `FIND ${JSON.stringify(name)} { ${lists.join(", ")} }` };
  }
  const got = all.map((g) => {
    if (!gates[g].programs) return [g, gates[g].bad("")] as const;
    const gone = by[g]!.filter((y) => !gates[g].programs!().includes(y));
    if (gone.length) return [g, null, `no such program: ${gone.join("; ")}`] as const;
    const x = by[g]!.find((y) => gates[g].bad(y) !== null);
    return [g, x === undefined ? null : typeof x === "number" ? `random program ${x}` : x] as const;
  });
  return { ok: got.length > 0 && got.every(([, w]) => w !== null), text: `mutation "${name}" fails ${got.map(([g, w, why]) => `${g} (${w ?? why ?? "NOT FOUND"})`).join(", ")}` };
}
