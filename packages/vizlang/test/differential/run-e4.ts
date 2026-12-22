// Differential test of engine E4 (step 15): on random programs of its subset (generate-ints.ts), `--engine bdd` must
// give the verdict of the default engine (E2): the same result; for a violation, a failure at the same breadth-first
// level, with E2's kind and property among those E4 finds at that level, and a counterexample of the same length that
// viz run replays. On a program both engines prove, E4's `states` (skeletons) is at most E2's (gate G3 of
// docs/design/item5-proof.md). With --opaque, the programs of generate-opaque.ts (gate G1: opaque values). With --edge,
// those of generate-ints.ts at the edges of the exact integers, 2^53 - 1 and -(2^53 - 1). Without either,
// the outputs of seeds 1..1000 are also compared, byte for byte, with those of before item 5 (gate G4, e4-golden.ts).
//
//   tsx packages/vizlang/test/differential/run-e4.ts [--opaque | --edge] [--count N] [--from SEED] [--verbose] [--record]
import { check } from "../../src/check/oracle.js";
import { compareE4, showResult as show } from "./compare-e4.js";
import { digestOf, golden, goldenText, mergeSeeds, record } from "./e4-golden.js";
import { generateInts } from "./generate-ints.js";
import { generateOpaque } from "./generate-opaque.js";
import { endOfSeeds, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 100);
const from = Number(opt("--from") ?? 1);
const opaque = args.includes("--opaque");
const edge = args.includes("--edge");
if (opaque && edge) throw new Error("--opaque and --edge do not go together");
// one read of the file: the digest a part reports is that of the baseline it compared with
const baseline = goldenText();
const old = opaque || edge ? [] : golden(baseline).seeds;
const sh = shardOf(args, from, count, opaque || edge ? undefined : digestOf(baseline));
const verbose = args.includes("--verbose");

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
const digests: string[] = [];
const t0 = Date.now();

for (const seed of sh.seeds) {
  const g = opaque ? generateOpaque(seed) : generateInts(seed, edge);
  const fail = (why: string) => {
    disagreements++;
    console.log(`DISAGREE seed ${seed}: ${why}`);
    if (verbose) console.log(g.service + "\n" + g.component);
  };
  const e2 = check(g.service, g.component);
  if (e2.result === "error") { fail(`the program does not load: ${show(e2)}`); continue; }
  if (e2.result === "inconclusive") {
    // no recorded seed may leave gate G4 in silence
    if (old[seed - 1] !== undefined) { fail("E2 is inconclusive on a seed with a recorded output of E4 (G4)"); continue; }
    bump("skipped: E2 inconclusive");
    continue;
  }
  bump(`E2: ${e2.result === "violation" ? `violation/${e2.kind}` : e2.result}`);
  if (edge && e2.result === "violation" && e2.code !== undefined) bump(`E2: ${e2.code}`);
  const c = compareE4(g.service, g.component, e2, check, !("copies" in g && g.copies));
  if (c.bad) { fail(`${c.bad.why} (${c.bad.gate})`); continue; }
  digests[seed - 1] = digestOf([c.e4, c.failures]);
  if (old[seed - 1] !== undefined && !args.includes("--record")) {
    if (old[seed - 1] !== digests[seed - 1]) { fail("E4's output is not the one of before item 5 (G4)"); continue; }
    bump("G4: the same output as before item 5");
  }
  if (c.counted) bump("G3: no more skeletons than E2's states");
  else if (e2.result === "proved") bump("G3 not compared: copies with ids on a requires port (open item O7)");
  bump(c.replayed ? "agree, counterexample replayed" : "agree");
}
if (args.includes("--record") && !opaque && !edge && from === 1 && sh.mode === "all") record({ seeds: mergeSeeds(old, digests) });
({ disagreements } = endOfSeeds(sh, { disagreements, tally }));
console.log(`E4 differential test${opaque ? ", opaque values" : edge ? ", edges of the exact integers" : ""}: ${count} random programs (seeds ${from}..${from + count - 1}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
if (disagreements) { console.log(`E4 differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
// the programs must exercise what the gate is for: proofs (G3), and pairs the default engine can finish
const of = (k: string) => tally.get(k) ?? 0;
if (opaque && count >= 100 && (of("E2: proved") < count / 20 || of("skipped: E2 inconclusive") > count / 5)) { console.log(`E4 differential test FAILED: ${of("E2: proved")} proofs and ${of("skipped: E2 inconclusive")} pairs skipped`); process.exit(1); }
// and those of --edge the two checks at the edges: a range, and the argument of an external
if (edge && count >= 100) {
  const short = ["E2: proved", "E2: runtime.beyond_exact", "E2: runtime.out_of_range"].filter((k) => of(k) < count / 20);
  if (short.length || of("skipped: E2 inconclusive") > count / 5) { console.log(`E4 differential test FAILED: too few of ${short.join(", ") || "the pairs were compared"}`); process.exit(1); }
}
console.log("E4 differential test PASSED: E4 agrees with the default engine on every program");
