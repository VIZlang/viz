// Differential test of maps, sets, aggregates and `for` (F3): on generated programs (generate-collections.ts),
//   - the checker (src/check/keyed.ts: entries sorted, opaque values renamed, one order for a loop whose body
//     commutes) against the reference explorer (reference.ts, referenceKeyed: concrete values, every order of every
//     loop). As in run-keyed.ts, a violation must be found at the same breadth-first level, with a kind and property
//     the reference finds at that level;
//   - the commuting-loop optimization against full exploration (the checker with `everyOrder`): the same verdict,
//     state count and counterexample;
//   - each counterexample replayed by `viz run`, which must print the same steps (AT12).
//
//   tsx packages/vizlang/test/differential/run-collections.ts [--calls] [--count N] [--from SEED] [--verbose]
// `--calls`: programs whose aggregates call externals
import { check, runComponent } from "../../src/check/oracle.js";
import { generateCalls, generateCollections } from "./generate-collections.js";
import { referenceKeyed } from "./reference.js";
import { endOfSeeds, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 100);
// (no program compares nothing, and must not pass)
if (!(count >= 1)) { console.log(`collections differential test FAILED: --count is ${opt("--count")}, and a run takes at least one program`); process.exit(1); }
const from = Number(opt("--from") ?? 1);
const sh = shardOf(args, from, count);
const verbose = args.includes("--verbose"), calls = args.includes("--calls");
const MAIN_BUDGET = 200_000, REF_BUDGET = 200_000;

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
const t0 = Date.now();

for (const seed of sh.seeds) {
  const g = calls ? generateCalls(seed) : generateCollections(seed);
  const fail = (why: string) => {
    disagreements++;
    console.log(`DISAGREE seed ${seed}: ${why}`);
    if (verbose) console.log(`--- service\n${g.service}--- component\n${g.component}`);
  };
  // a check that throws is a finding of this program, and the others still run
  const checked = (everyOrder: boolean) => {
    try { return check(g.service, g.component, { maxStates: MAIN_BUDGET, everyOrder }); } catch (e) { fail(`the check${everyOrder ? " of every order" : ""} throws: ${(e as Error).message.slice(0, 200)}`); return null; }
  };
  const main = checked(false);
  if (!main) continue;
  if (main.result === "error") { fail(`does not typecheck: ${JSON.stringify(main.errors)}`); continue; }
  if (main.result === "inconclusive") { bump("skipped: checker budget exhausted"); continue; }
  const verdict = main.result === "proved" ? "proved" : `${main.kind}${main.property ? "/" + main.property : ""}`;
  bump(`checker: ${main.result === "proved" ? "proved" : `violation/${main.kind}`}`);

  // one order for a commuting loop against every order
  const every = checked(true);
  if (!every) continue;
  const strip = (x: object) => JSON.stringify({ ...x, transitions: undefined, ms: undefined });
  if (strip(main) !== strip(every)) fail(`every order gives another result: ${verdict} against ${every.result === "violation" ? `${every.kind}/${every.property ?? ""}` : every.result}`);
  else bump("one order = every order");

  const ref = referenceKeyed(g.service, g.component, { maxStates: REF_BUDGET });
  if (ref.result === "inconclusive") bump("skipped: reference budget exhausted");
  else if (ref.result === "error") fail(`the reference fails: ${ref.message}`);
  else {
    let ok: boolean;
    if (main.result === "proved") ok = ref.result === "proved";
    else if (main.kind === "unreachable_goal") ok = ref.result === "unreachable_goal";
    else {
      const level = main.steps.length - 1 - (main.kind === "deadlock" || main.kind === "obligation" ? 0 : 1);
      ok = ref.result === "violation" && ref.level === level && ref.failures.some((f) => f.kind === main.kind && f.property === main.property);
    }
    if (!ok) fail(`checker ${verdict}${main.result === "violation" ? ` after ${main.steps.length} steps` : ""}; reference ${JSON.stringify(ref)}`);
    else bump("agree with the reference");
  }
  if (main.result === "violation" && main.steps.length) {
    const r = runComponent(g.service, g.component, { trace: main.steps });
    if (r.result !== "violation" || JSON.stringify(r.steps) !== JSON.stringify(main.steps)) fail(`viz run does not reproduce the counterexample (${r.result})`);
    else {
      bump("counterexample replayed by viz run");
      if (main.steps.some((s) => (s.act as { order?: number[] } | undefined)?.order)) bump("counterexample with an order");
    }
  }
}
({ disagreements } = endOfSeeds(sh, { disagreements, tally }));
console.log(`collections differential test: ${count} random programs (seeds ${from}..${from + count - 1}) in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
const skipped = [...tally].filter(([k]) => k.startsWith("skipped")).reduce((a, [, v]) => a + v, 0);
if (disagreements) { console.log(`collections differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
if (skipped > count / 5) { console.log(`collections differential test FAILED: too many skipped (${skipped})`); process.exit(1); }
console.log("collections differential test PASSED: the checker agrees with the reference and with itself in every order");
