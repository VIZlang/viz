// Sharding of the differential tests (scripts/test-parallel.ts). A differential test runs its seeds from..from+count-1,
// counts what it saw (a tally, the disagreements and a few counters) and ends with checks over those totals (too many
// pairs skipped, too few proofs, …). To run its seeds on several cores without changing what it checks:
//   --shard i/k   runs the i-th of k parts of the seeds (every k-th seed, from the i-th: the costly seeds are spread) (the cases that are not seeds, such as
//                 test/exactness, in part 1 only), prints its counters as one line `SHARD-RESULT {…}` and stops
//                 before the checks over the totals; it fails at once on a disagreement, as a whole run would.
//   --merge FILE  runs no seed: it reads the counters of every part (a JSON list of them), adds them up, and the
//                 script then makes its usual checks over the sums, with the same count: the same verdict, on the
//                 same totals, as one run over all the seeds.
// Without either option nothing changes.
import fs from "node:fs";

export interface Counters { disagreements: number; tally: Record<string, number>; extra: Record<string, number> }

export interface Shard {
  mode: "all" | "shard" | "merge";
  /** the seeds this process runs */
  seeds: number[];
  /** whether it runs the cases that are not seeds (part 1, or the whole run) */
  first: boolean;
  /** with --merge: the sums of the parts */
  merged?: Counters;
}

/** The seeds of this process, from the script's own `from` and `count` and the options. */
export function shardOf(args: string[], from: number, count: number): Shard {
  const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const merge = opt("--merge");
  if (merge !== undefined) {
    const parts = JSON.parse(fs.readFileSync(merge, "utf8")) as Counters[];
    const merged: Counters = { disagreements: 0, tally: {}, extra: {} };
    for (const p of parts) {
      merged.disagreements += p.disagreements;
      for (const [k, v] of Object.entries(p.tally)) merged.tally[k] = (merged.tally[k] ?? 0) + v;
      for (const [k, v] of Object.entries(p.extra)) merged.extra[k] = (merged.extra[k] ?? 0) + v;
    }
    return { mode: "merge", seeds: [], first: false, merged };
  }
  const spec = opt("--shard");
  const all = Array.from({ length: count }, (_, j) => from + j);
  if (spec === undefined) return { mode: "all", seeds: all, first: true };
  const m = /^(\d+)\/(\d+)$/.exec(spec);
  const i = m ? Number(m[1]) : NaN, k = m ? Number(m[2]) : NaN;
  if (!(k >= 1 && i >= 1 && i <= k)) throw new Error(`--shard takes i/k with 1 <= i <= k, got '${spec}'`);
  return { mode: "shard", seeds: all.filter((_, j) => j % k === i - 1), first: i === 1 };
}

/** The end of the seeds: a part prints its counters and stops (exit code 1 on a disagreement); a merge puts the
 *  sums into the script's counters, for its checks over the totals; a whole run goes on as before. */
export function endOfSeeds(sh: Shard, c: { disagreements: number; tally: Map<string, number>; extra?: Record<string, number> }): { disagreements: number; extra: Record<string, number> } {
  if (sh.mode === "shard") {
    const out: Counters = { disagreements: c.disagreements, tally: Object.fromEntries(c.tally), extra: c.extra ?? {} };
    console.log(`SHARD-RESULT ${JSON.stringify(out)}`);
    process.exit(c.disagreements ? 1 : 0);
  }
  if (sh.mode === "merge") {
    const m = sh.merged!;
    for (const [k, v] of Object.entries(m.tally)) c.tally.set(k, v);
    return { disagreements: m.disagreements, extra: { ...(c.extra ?? {}), ...m.extra } };
  }
  return { disagreements: c.disagreements, extra: c.extra ?? {} };
}
