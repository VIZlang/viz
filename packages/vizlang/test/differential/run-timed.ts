// Region-graph differential for time (F5): on random timed programs with constants up to 3 ms (generate-timed.ts),
// the checker (zones, src/check/keyed.ts and timed.ts) and the region-graph reference (regions.ts) must give the
// same verdict: the result, and for a violation its kind and property. The reference finds every violation of its
// first failing level, and the checker's must be among them; the two searches meet violations in different orders
// (the reference passes time one region at a time), so when it is not, the reference runs again looking for the
// checker's violation alone (any other is a dead end), and must find it. The checker's counterexamples are replayed by `viz run` inside the
// checker itself, and a counterexample it cannot replay is an internal error, so every violation here was replayed.
//
// With --entries, the programs keep their instants and timers in the entries of a map (F3, generate-entry-time.ts).
// The order of a map's entries changes nothing that can happen next, and the checker explores one order of each
// state (keyed.ts, canonical); the two sides number the handles of a state in the order of its entries. So with
// --entries the discrete states of both are compared with their entries sorted by key and their handles numbered
// again in that order, which keeps which instants are the same handle.
//
// With --reorder, the programs take messages out of order (generate-timed-reorder.ts): the reference lists each message of the queue
// itself, and each with its instant outside its window (takes.ts), and not those that the checker leaves out (docs/design/reorder-takes.md).
//
//   tsx packages/vizlang/test/differential/run-timed.ts [--count N] [--from SEED] [--entries | --reorder] [--verbose]
import { check } from "../../src/check/oracle.js";
import { generateTimed } from "./generate-timed.js";
import { generateEntryTime } from "./generate-entry-time.js";
import { generateTimedReorder } from "./generate-timed-reorder.js";
import { handlesOf, renameHandles } from "../../src/check/timed.js";
import type { State } from "../../src/run/step.js";
import type { Value } from "../../src/lang/typecheck.js";
import { referenceTimed } from "./regions.js";
import { canon } from "./reference.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 200);
const from = Number(opt("--from") ?? 1);
const verbose = args.includes("--verbose");
const entries = args.includes("--entries"), reorder = args.includes("--reorder");
if (entries && reorder) throw new Error("--entries and --reorder exclude each other");
/** a discrete state (canon form) with the entries of map `m` sorted by key (int keys) and its handles numbered again */
const SLOTS = { vars: [], maps: [{ name: "m", fields: ["at"], timers: ["t"] }] };
const sorted = (k: string) => {
  const s = JSON.parse(k) as State;
  if (!entries) return canon(s);
  s.v.m = [...(s.v.m as [number, Record<string, Value>][])].sort((a, b) => a[0] - b[0]);
  const live = handlesOf(s, SLOTS);
  return canon(renameHandles(s, SLOTS, new Map(live.map((h, i) => [h, i + 1]))));
};
const BUDGET = 100_000;

const OUT = "a violation whose counterexample takes a message out of order";
const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
const t0 = Date.now();
for (let seed = from; seed < from + count; seed++) {
  const g = entries ? generateEntryTime(seed) : reorder ? generateTimedReorder(seed) : generateTimed(seed);
  const fail = (why: string) => {
    disagreements++;
    console.log(`DISAGREE seed ${seed}: ${why}`);
    if (verbose) console.log(`--- service\n${g.service}--- component\n${g.component}`);
  };
  let main: ReturnType<typeof check>;
  const mine = new Set<string>();
  try { main = check(g.service, g.component, { maxStates: BUDGET, discrete: mine }); } catch (e) { fail(`the checker fails: ${(e as Error).message}`); continue; }
  if (main.result === "error") { fail(`does not typecheck: ${JSON.stringify(main.errors)}`); continue; }
  if (main.result === "inconclusive") { bump("skipped: checker budget exhausted"); continue; }
  const theirs = new Set<string>();
  const ref = referenceTimed(g.service, g.component, { maxStates: BUDGET, discrete: theirs });
  if (ref.result === "inconclusive") { bump("skipped: reference budget exhausted"); continue; }
  if (ref.result === "error") { fail(`the reference fails: ${ref.message}`); continue; }
  let ok: boolean;
  if (main.result === "proved") {
    ok = ref.result === "proved";
    // the reachable discrete states must be the same (AT14): the checker's, in the reference's form
    const a = new Set([...mine].map(sorted)), b = new Set([...theirs].map(sorted));
    const only = [...a].filter((x) => !b.has(x)), missing = [...b].filter((x) => !a.has(x));
    // (with --reorder the reference takes more: what the checker leaves out leads to nothing new, but it is stored)
    if (ok && reorder && missing.length) bump("the reference has states of what the checker leaves out");
    if (ok && (only.length || (missing.length && !reorder))) { fail(`the discrete states differ: ${only.length} only in the checker, ${missing.length} only in the reference${verbose ? `
  checker: ${only[0] ?? ""}
  reference: ${missing[0] ?? ""}` : ""}`); continue; }
    if (ok) bump(missing.length ? "every discrete state of the checker is one of the reference" : "same reachable discrete states");
  }
  else if (main.kind === "unreachable_goal") ok = ref.result === "unreachable_goal";
  else {
    ok = ref.result === "violation" && ref.failures.some((f) => f.kind === main.kind && (f.property ?? undefined) === (main.property ?? undefined));
    if (!ok && ref.result === "violation") {
      // the two searches meet violations in a different order (the reference passes time one region at a time): the
      // reference looking for the checker's violation alone must find it
      const r2 = referenceTimed(g.service, g.component, { maxStates: BUDGET, target: { kind: main.kind, ...(main.property !== undefined ? { property: main.property } : {}) } });
      ok = r2.result === "violation";
      if (ok) bump("agree: the checker's violation, looked for alone");
    }
  }
  const verdict = main.result === "proved" ? "proved" : `${main.kind}${main.property ? "/" + main.property : ""}`;
  if (!ok) { fail(`checker ${verdict}; reference ${JSON.stringify(ref)}`); continue; }
  bump(`agree: ${main.result === "proved" ? "proved" : `violation/${main.kind}`}`);
  if (reorder && main.result === "violation" && main.steps!.some((x) => (x.act as { index?: number } | undefined)?.index)) bump(OUT);
}
console.log(`timed differential test: ${count} random programs (seeds ${from}..${from + count - 1}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
const skipped = [...tally].filter(([k]) => k.startsWith("skipped")).reduce((a, [, v]) => a + v, 0);
const proved = tally.get("agree: proved") ?? 0;
const violated = [...tally].filter(([k]) => k.startsWith("agree: violation")).reduce((a, [, v]) => a + v, 0);
if (disagreements) { console.log(`timed differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
if (skipped > count / 5) { console.log(`timed differential test FAILED: too many skipped (${skipped})`); process.exit(1); }
if (proved < count / 10 || violated < count / 10) { console.log(`timed differential test FAILED: too few proofs (${proved}) or violations (${violated})`); process.exit(1); }
if (reorder && (tally.get(OUT) ?? 0) < count / 20) { console.log(`timed differential test FAILED: too few counterexamples take a message out of order (${tally.get(OUT) ?? 0})`); process.exit(1); }
console.log("timed differential test PASSED: the zone checker and the region-graph reference agree on every program");
