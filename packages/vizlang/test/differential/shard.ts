// Sharding of the differential tests (scripts/test-parallel.ts). A differential test runs its seeds from..from+count-1,
// counts what it saw (a tally, the disagreements and a few counters) and ends with checks over those totals (too many
// pairs skipped, too few proofs, …). To run its seeds on several cores without changing what it checks:
//   --shard i/k   runs the i-th of k parts of the seeds (every k-th seed, from the i-th: the costly seeds are spread) (the cases that are not seeds, such as
//                 test/exactness, in part 1 only), prints its counters as one line `SHARD-RESULT {…}` and stops
//                 before the checks over the totals; it fails at once on a disagreement, as a whole run would.
//   --merge FILE  runs no seed: it reads the counters of every part (a JSON list of them), adds them up, and the
//                 script then makes its usual checks over the sums, with the same count: the same verdict, on the
//                 same totals, as one run over all the seeds.
// Without either option nothing changes. A whole run and a merge end with one more check: the test took every seed of
// from..from+count-1, once. A seed may still be skipped by the test itself (a budget of the reference explorer): the
// test counts those, and limits them.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The checker and the differential tests as one digest: the .ts files of packages/vizlang/src and test/differential, read
 *  when the part starts (the modules it runs are loaded then). A merge accepts only parts of the same code, its own:
 *  a part made by another checkout, or before a change to the source, is refused. Computed in shard and merge modes
 *  only: a whole run reads nothing more than before. */
let digest: string | undefined;
const sourceDigest = (): string => (digest ??= (() => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const h = createHash("sha256");
  const walk = (d: string, name: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const f = path.join(d, e.name), n = `${name}/${e.name}`;
      if (e.isDirectory()) walk(f, n);
      // the TypeScript sources only: a result file (a merge's own JSON, a part's output) may be written there
      else if (e.isFile() && e.name.endsWith(".ts")) { h.update(n + "\0"); h.update(fs.readFileSync(f)); h.update("\0"); }
    }
  };
  walk(path.join(here, "..", "..", "src"), "src");
  walk(here, "test/differential");
  return h.digest("hex");
})());

export interface Counters {
  /** the run a part belongs to: the script, its arguments but --shard, and the part (a merge accepts only a whole
   *  set of parts of its own run) */
  run: { script: string; args: string[]; i: number; k: number; source: string; fixtures?: string };
  seeds: Ran; disagreements: number; tally: Record<string, number>; extra: Record<string, number>;
}

/** The seeds a process has run: how many, and whether the n-th was, for every n, the n-th of its own part. With the
 *  parts 1..k once each, all `own`, no seed is run twice and none is outside the range: `count` seeds are all of them. */
interface Ran { n: number; own: boolean }

export interface Shard {
  mode: "all" | "shard" | "merge";
  /** the seeds this process runs, made one at a time (a large range is never held in memory) */
  seeds: Iterable<number>;
  /** whether it runs the cases that are not seeds (part 1, or the whole run) */
  first: boolean;
  /** the seeds run so far, and the number of the whole run, which the end of a whole run or of a merge compares */
  ran: Ran;
  count: number;
  /** with --merge: the sums of the parts */
  merged?: Counters;
  /** with --shard: the run this part belongs to */
  run?: Counters["run"];
}

/** The arguments of a run, without an option and its value: what identifies the run (seeds, --entries, …), in a
 *  form that does not depend on their order (`--from 5 --count 9` is `--count 9 --from 5`). */
const without = (args: string[], name: string) => {
  const i = args.indexOf(name);
  const rest = i < 0 ? args : [...args.slice(0, i), ...args.slice(i + 2)];
  const items: string[] = [], seen = new Set<string>();
  for (let j = 0; j < rest.length; j++) {
    const name = rest[j];
    if (name.startsWith("--")) {
      // an option given twice is refused: sorted, two runs with the same options in another order would look alike
      if (seen.has(name)) throw new Error(`${name} is given twice`);
      seen.add(name);
    }
    let v = rest[j + 1];
    if (name.startsWith("--") && v !== undefined && !v.startsWith("--")) {
      // a module is named by its absolute path: the same text from another directory is another checker
      if (name === "--checker") v = path.resolve(v);
      items.push(`${name} ${v}`);
      j++;
    } else items.push(name);
  }
  return items.sort();
};
const scriptName = () => (process.argv[1] ?? "").replace(/\\/g, "/").split("/").pop() ?? "";

/** The seeds of this process, from the script's own `from` and `count` and the options. */
export function shardOf(args: string[], from: number, count: number, fixtures?: string): Shard {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(from + count)) throw new Error(`the seeds ${from}..${from + count - 1} are not whole numbers of the exact range`);
  // an option present without its value is an error, not the option absent
  const opt = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${name} takes a value`);
    return v;
  };
  const merge = opt("--merge");
  const spec = opt("--shard");
  if (merge !== undefined && spec !== undefined) throw new Error("--shard and --merge do not go together");
  if (merge !== undefined) {
    const parts = JSON.parse(fs.readFileSync(merge, "utf8")) as Counters[];
    // the parts of this very run, each of 1..k once: a merge certifies nothing less than a whole run
    const own = without(args, "--merge"), script = scriptName();
    const k = parts[0]?.run?.k;
    const ok = typeof k === "number" && parts.length === k &&
      parts.every((p) => p.run && p.run.script === script && p.run.k === k && JSON.stringify(p.run.args) === JSON.stringify(own)) &&
      new Set(parts.map((p) => p.run.i)).size === k && parts.every((p) => Number.isInteger(p.run.i) && p.run.i >= 1 && p.run.i <= k);
    if (!ok) throw new Error(`--merge: the parts in ${merge} are not the k parts, each once, of '${script} ${own.join(" ")}'`);
    // the parts tested the fixtures as they are now (part 1 runs the cases that are not seeds)
    if (parts.some((p) => p.run.fixtures !== fixtures)) throw new Error(`--merge: the parts in ${merge} tested other fixtures than those on disk now`);
    // and ran the checker and the tests as they are now
    if (parts.some((p) => p.run.source !== sourceDigest())) throw new Error(`--merge: the parts in ${merge} ran another checker or other tests than those on disk now (packages/vizlang/src, test/differential)`);
    const merged: Counters = { run: { script, args: own, i: 0, k, source: sourceDigest(), ...(fixtures !== undefined ? { fixtures } : {}) }, seeds: { n: 0, own: true }, disagreements: 0, tally: {}, extra: {} };
    for (const p of parts) {
      merged.seeds = { n: merged.seeds.n + p.seeds.n, own: merged.seeds.own && p.seeds.own === true };
      merged.disagreements += p.disagreements;
      for (const [k, v] of Object.entries(p.tally)) merged.tally[k] = (merged.tally[k] ?? 0) + v;
      for (const [k, v] of Object.entries(p.extra)) merged.extra[k] = (merged.extra[k] ?? 0) + v;
    }
    return { mode: "merge", seeds: [], first: false, ran: merged.seeds, count, merged };
  }
  /** every k-th seed of from..from+count-1, from the i-th */
  const every = (i: number, k: number): Iterable<number> => ({ *[Symbol.iterator]() { for (let o = i - 1; o < count; o += k) yield from + o; } });
  /** the seeds as the test takes them: each is counted once the test is done with it */
  const ran: Ran = { n: 0, own: true };
  const counted = (i: number, k: number): Iterable<number> => ({ *[Symbol.iterator]() {
    for (const seed of every(i, k)) {
      yield seed;
      if (seed !== from + (i - 1) + ran.n * k || seed >= from + count) ran.own = false;
      ran.n++;
    }
  } });
  if (spec === undefined) return { mode: "all", seeds: counted(1, 1), first: true, ran, count };
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  const i = m ? Number(m[1]) : NaN, k = m ? Number(m[2]) : NaN;
  if (!(k >= 1 && i >= 1 && i <= k)) throw new Error(`--shard takes i/k with 1 <= i <= k, got '${spec}'`);
  return { mode: "shard", seeds: counted(i, k), first: i === 1, ran, count, run: { script: scriptName(), args: without(args, "--shard"), i, k, source: sourceDigest(), ...(fixtures !== undefined ? { fixtures } : {}) } };
}

/** The end of the seeds: a part prints its counters and stops (exit code 1 on a disagreement); a merge puts the
 *  sums into the script's counters, for its checks over the totals; a whole run goes on as before. A whole run or a
 *  merge whose seeds are not all those of --count fails here. */
export function endOfSeeds(sh: Shard, c: { disagreements: number; tally: Map<string, number>; extra?: Record<string, number> }): { disagreements: number; extra: Record<string, number> } {
  if (sh.mode === "shard") {
    const out: Counters = { run: sh.run!, seeds: sh.ran, disagreements: c.disagreements, tally: Object.fromEntries(c.tally), extra: c.extra ?? {} };
    console.log(`SHARD-RESULT ${JSON.stringify(out)}`);
    process.exit(c.disagreements ? 1 : 0);
  }
  if (sh.ran.n !== sh.count || !sh.ran.own) {
    console.log(`differential test FAILED: ${sh.ran.n} seeds were run${sh.ran.n === sh.count ? ", but not each of the" : ", not the"} ${sh.count} of --count`);
    process.exit(1);
  }
  if (sh.mode === "merge") {
    const m = sh.merged!;
    for (const [k, v] of Object.entries(m.tally)) c.tally.set(k, v);
    return { disagreements: m.disagreements, extra: { ...(c.extra ?? {}), ...m.extra } };
  }
  return { disagreements: c.disagreements, extra: c.extra ?? {} };
}

/** What a run left out of its comparison, by the lines of its tally that `of` picks: why the run fails for it, or null. `today`: how many that is today at each count of `npm test`, with the
 *  seeds from 1. The seeds are fixed, so more there is a change of a generator, of the checker or of a budget. At any other count the part `share` of the programs may be left out */
export function leftOut(tally: ReadonlyMap<string, number>, run: { from: number; count: number }, today: { readonly [count: number]: number | undefined }, of = /^skipped/, share = 1 / 5): string | null {
  const its = [...tally].filter(([k]) => of.test(k)), n = its.reduce((a, [, v]) => a + v, 0), known = run.from === 1 ? today[run.count] : undefined, most = known ?? run.count * share;
  return n > most ? `${n} left out, and ${known === undefined ? `at most ${Math.floor(most)} may be` : `${known} are recorded`}: ${its.map(([k, v]) => `${k}: ${v}`).join("; ")}` : null;
}
