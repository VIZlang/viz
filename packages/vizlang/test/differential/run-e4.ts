// Differential test of engine E4 (step 15): on random programs of its subset (generate-ints.ts), `--engine bdd` must
// give the verdict of the default engine (E2): the same result; for a violation, a failure at the same breadth-first
// level, with E2's kind and property among those E4 finds at that level, and a counterexample of the same length that
// viz run replays. With --edge, the programs of generate-ints.ts at the edges of the exact integers, 2^53 - 1 and
// -(2^53 - 1).
//
//   tsx packages/vizlang/test/differential/run-e4.ts [--edge] [--count N] [--from SEED] [--verbose]
import { check, runComponent } from "../../src/check/oracle.js";
import { generateInts } from "./generate-ints.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 100);
const from = Number(opt("--from") ?? 1);
const edge = args.includes("--edge");
const verbose = args.includes("--verbose");

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
const t0 = Date.now();
type R = ReturnType<typeof check>;
const show = (r: R) => r.result === "violation" ? `violation ${r.kind}${r.property ? `/${r.property}` : ""} in ${r.steps.length} steps` : r.result === "error" ? `error ${r.errors.map((e) => e.message).join(" | ")}` : r.result;

for (let seed = from; seed < from + count; seed++) {
  const g = generateInts(seed, edge);
  const fail = (why: string) => {
    disagreements++;
    console.log(`DISAGREE seed ${seed}: ${why}`);
    if (verbose) console.log(g.service + "\n" + g.component);
  };
  const e2 = check(g.service, g.component);
  if (e2.result === "error") { fail(`the program does not load: ${show(e2)}`); continue; }
  if (e2.result === "inconclusive") { bump("skipped: E2 inconclusive"); continue; }
  const failures: { level: number; kind: string; property?: string }[] = [];
  let e4: R;
  try { e4 = check(g.service, g.component, { engine: "bdd", e4Failures: failures }); } catch (e) { fail(`E4 threw: ${(e as Error).message}`); continue; }
  bump(`E2: ${e2.result === "violation" ? `violation/${e2.kind}` : e2.result}`);
  if (edge && e2.result === "violation" && e2.kind === "runtime_error") bump(/beyond the exact integers/.test(e2.detail) ? "E2: beyond the exact integers" : "E2: another runtime error");
  if (e4.result !== e2.result) { fail(`E2 ${show(e2)}, E4 ${show(e4)}`); continue; }
  if (e2.result === "violation" && e4.result === "violation") {
    if (e2.kind === "unreachable_goal") { if (e4.kind !== "unreachable_goal") fail(`E2 ${show(e2)}, E4 ${show(e4)}`); else bump("agree"); continue; }
    const level = e2.steps.length - 1 - (e2.kind === "deadlock" || e2.kind === "obligation" ? 0 : 1);
    const atLevel = failures.filter((f) => f.level === level);
    if (!atLevel.some((f) => f.kind === e2.kind && f.property === e2.property)) { fail(`E2 ${show(e2)} at level ${level}; E4 found ${JSON.stringify(failures)}`); continue; }
    // the same failure has a counterexample of the same length; at one level E4 reports a check on a state first
    const e4Level = e4.steps.length - 1 - (e4.kind === "deadlock" || e4.kind === "obligation" ? 0 : 1);
    if (e4Level !== level || (e4.kind === e2.kind && e4.property === e2.property && e4.steps.length !== e2.steps.length)) { fail(`E2 ${show(e2)}, E4 ${show(e4)}: levels or lengths differ`); continue; }
    const run = runComponent(g.service, g.component, { trace: e4.steps });
    if (run.result !== "violation" || JSON.stringify(run.steps) !== JSON.stringify(e4.steps)) { fail(`viz run does not reproduce E4's counterexample (${run.result})`); continue; }
    bump("agree, counterexample replayed");
    continue;
  }
  bump("agree");
}
console.log(`E4 differential test${edge ? ", edges of the exact integers" : ""}: ${count} random programs (seeds ${from}..${from + count - 1}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
if (disagreements) { console.log(`E4 differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
// the programs of --edge must meet the two checks at the edges: a range, and the argument of an external
if (edge && count >= 100) {
  const of = (k: string) => tally.get(k) ?? 0;
  const short = ["E2: proved", "E2: beyond the exact integers", "E2: another runtime error"].filter((k) => of(k) < count / 20);
  if (short.length || of("skipped: E2 inconclusive") > count / 5) { console.log(`E4 differential test FAILED: too few of ${short.join(", ") || "the pairs were compared"}`); process.exit(1); }
}
console.log("E4 differential test PASSED: E4 agrees with the default engine on every program");
