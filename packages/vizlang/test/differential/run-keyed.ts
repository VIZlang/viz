// Differential test of the 0.1 forms of F1 and F2 (keys, `per`, `max`, `key exchange`, `dedup`, `new`, `~Refused`,
// `for each`, `first`): the checker (src/check/keyed.ts: one instance, values renamed) against the reference
// explorer (reference.ts, referenceKeyed: concrete values, no renaming). For a `per` component the reference runs 1,
// 2 and 3 concrete instances (AT4, the cutoff differential): the checker's one-instance verdict must equal each. As
// in run.ts, a violation must be found at the same breadth-first level, with a kind and property the reference
// finds at that level. The states of N concrete instances are about the N-th power of one instance's, so 2 and 3
// instances run only where that power fits the budget (one instance's reference within 300 and 45 states); the
// test fails unless enough programs run with 3. Each counterexample of the checker is also replayed with `viz run`, which must print the
// same steps (AT12 for these forms).
//
//   tsx packages/vizlang/test/differential/run-keyed.ts [--count N] [--from SEED] [--verbose]
import { check, runComponent } from "../../src/check/oracle.js";
import { generateKeyed } from "./generate-keyed.js";
import { RefResult, referenceKeyed } from "./reference.js";
import { endOfSeeds, leftOut, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 200);
// (no program compares nothing, and must not pass)
if (!(count >= 1)) { console.log(`keyed differential test FAILED: --count is ${opt("--count")}, and a run takes at least one program`); process.exit(1); }
const from = Number(opt("--from") ?? 1);
const sh = shardOf(args, from, count);
const verbose = args.includes("--verbose");
const MAIN_BUDGET = 200_000, REF_BUDGET = 150_000;
/** the most states of one instance's reference for which 2 and 3 instances run */
const FITS = [Infinity, 300, 45];

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
const t0 = Date.now();

for (const seed of sh.seeds) {
  const g = generateKeyed(seed);
  const main = check(g.service, g.component, { maxStates: MAIN_BUDGET });
  const fail = (why: string) => {
    disagreements++;
    console.log(`DISAGREE seed ${seed}${g.per ? " (per)" : ""}: ${why}`);
    if (verbose) console.log(`--- service\n${g.service}--- component\n${g.component}`);
  };
  if (main.result === "error") { fail(`does not typecheck: ${JSON.stringify(main.errors)}`); continue; }
  if (main.result === "inconclusive") { bump("skipped: checker budget exhausted"); continue; }
  const verdict = main.result === "proved" ? "proved" : `${main.kind}${main.property ? "/" + main.property : ""}`;
  bump(`checker: ${main.result === "proved" ? "proved" : `violation/${main.kind}`}${g.per ? " (per)" : ""}`);
  let one = Infinity;
  for (const n of g.per ? [1, 2, 3] : [1]) {
    if (one > FITS[n - 1]) { bump(`not run with ${n} instances: too large`); continue; }
    const ref: RefResult = referenceKeyed(g.service, g.component, { instances: n, maxStates: REF_BUDGET });
    if (n === 1 && ref.result !== "error") one = ref.states;
    if (ref.result === "inconclusive") { bump(`skipped: reference budget exhausted with ${n} instance(s)`); continue; }
    if (ref.result === "error") { fail(`the reference fails: ${ref.message}`); continue; }
    let ok: boolean;
    if (main.result === "proved") ok = ref.result === "proved";
    else if (main.kind === "unreachable_goal") ok = ref.result === "unreachable_goal";
    else {
      const level = main.steps.length - 1 - (main.kind === "deadlock" || main.kind === "obligation" ? 0 : 1);
      ok = ref.result === "violation" && ref.level === level && ref.failures.some((f) => f.kind === main.kind && f.property === main.property);
    }
    if (!ok) fail(`checker ${verdict}${main.result === "violation" ? ` after ${main.steps.length} steps` : ""}; reference with ${n} instance(s) ${JSON.stringify(ref)}`);
    else bump(`agree with ${n} instance(s)`);
  }
  if (main.result === "violation" && main.steps.length) {
    const r = runComponent(g.service, g.component, { trace: main.steps });
    if (r.result !== "violation" || JSON.stringify(r.steps) !== JSON.stringify(main.steps)) fail(`viz run does not reproduce the counterexample (${r.result})`);
    else bump("counterexample replayed by viz run");
  }
}
({ disagreements } = endOfSeeds(sh, { disagreements, tally }));
console.log(`keyed differential test: ${count} random programs (seeds ${from}..${from + count - 1}) in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
// (the instances that are too many for the budget: bounded at the count of `npm test` alone, and by the floor below. Of the 36, seed 12 is not run with 2: its handler makes a `new` while it holds
// a field of the message, and since `new` avoids that field too, the reference, which renames no value, has 344 states with one instance where it had 260)
const skipped = leftOut(tally, { from, count }, { 60: 3 }) ?? leftOut(tally, { from, count }, { 60: 36 }, /^not run with/, Infinity);
if (disagreements) { console.log(`keyed differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
if (skipped) { console.log(`keyed differential test FAILED: ${skipped}`); process.exit(1); }
if ((tally.get("agree with 3 instance(s)") ?? 0) < count / 10) { console.log("keyed differential test FAILED: too few programs ran with 3 instances"); process.exit(1); }
console.log("keyed differential test PASSED: the checker agrees with the reference on every program and instance count");
