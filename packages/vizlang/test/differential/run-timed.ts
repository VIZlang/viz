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
// With --zones, the programs read clocks of dates whose types name time zones (item 4, gate G5 of
// docs/design/item4-proof.md; generate-zones.ts); the reference computes those clocks itself (reference.ts, refUnits). A
// type whose every unit is empty is refused, and the reference must find no unit either.
//
// With --frontend, the programs have request clauses, reads and senders (item 9, generate-frontend.ts).
// With --periodic, the programs have a timer that re-arms itself (generate-periodic.ts), and the checker is compared with
// itself, with and without `accelerate` (item 7, gate G1 of docs/design/item7-proof.md; differential/periodic.ts).
//
//   tsx packages/vizlang/test/differential/run-timed.ts [--count N] [--from SEED] [--entries | --periodic | --frontend | --zones] [--verbose]
import { check } from "../../src/check/oracle.js";
import { generateTimed } from "./generate-timed.js";
import { generateEntryTime } from "./generate-entry-time.js";
import { generatePeriodic } from "./generate-periodic.js";
import { generateFrontend } from "./generate-frontend.js";
import { generateZones } from "./generate-zones.js";
import { compareZones } from "./zones.js";
import { comparePeriodic } from "./periodic.js";
import { handlesOf, renameHandles } from "../../src/check/timed.js";
import type { State } from "../../src/run/step.js";
import type { Value } from "../../src/lang/typecheck.js";
import { referenceTimed } from "./regions.js";
import { canon } from "./reference.js";
import { endOfSeeds, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 200);
const from = Number(opt("--from") ?? 1);
const sh = shardOf(args, from, count);
const verbose = args.includes("--verbose");
const entries = args.includes("--entries"), periodic = args.includes("--periodic"), frontend = args.includes("--frontend"), zones = args.includes("--zones");
if (+entries + +periodic + +frontend + +zones > 1) throw new Error("--entries, --periodic, --frontend and --zones exclude each other");
/** the state with the ids of the messages of a `dedup` port numbered in the order met: the checker names them again in
 *  its canonical form, the reference keeps the ones the step function gave */
const byIds = (s: State): State => {
  const ids = new Map<number, number>();
  return JSON.parse(canon(s), (k, v) => { if (k !== "id") return v; if (!ids.has(v)) ids.set(v, ids.size + 1); return ids.get(v); }) as State;
};
/** a discrete state (canon form) with the entries of map `m` sorted by key (int keys) and its handles numbered again */
const SLOTS = { vars: [], maps: [{ name: "m", fields: ["at"], timers: ["t"] }] };
const sorted = (k: string) => {
  const s = JSON.parse(k) as State;
  if (frontend) return canon(byIds(s));
  if (!entries) return canon(s);
  s.v.m = [...(s.v.m as [number, Record<string, Value>][])].sort((a, b) => a[0] - b[0]);
  const live = handlesOf(s, SLOTS);
  return canon(renameHandles(s, SLOTS, new Map(live.map((h, i) => [h, i + 1]))));
};
const BUDGET = frontend ? 12_000 : 100_000;

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
const t0 = Date.now();
for (const seed of sh.seeds) {
  const g = periodic ? generatePeriodic(seed) : entries ? generateEntryTime(seed) : frontend ? generateFrontend(seed) : zones ? generateZones(seed) : generateTimed(seed);
  const fail = (why: string) => {
    disagreements++;
    console.log(`DISAGREE seed ${seed}: ${why}`);
    if (verbose) console.log(`--- service\n${g.service}--- component\n${g.component}`);
  };
  if (periodic) {
    const r = comparePeriodic(check, g.service, g.component, BUDGET);
    if (r.why) { fail(r.why); continue; }
    if (r.verdict === null) { bump("skipped: checker budget exhausted"); continue; }
    bump(`agree: ${r.verdict === "proved" || r.verdict === "inconclusive" ? r.verdict : `violation/${r.verdict}`}`);
    if (r.jumps) bump(`periods skipped: ${r.verdict === "proved" ? "proved" : "violation"}`);
    if (r.stepped) bump("periods explored one at a time");
    continue;
  }
  if (zones) {
    const r = compareZones(check, generateZones(seed), BUDGET);
    if (r.why !== undefined) { fail(r.why); continue; }
    for (const x of r.notes) bump(x);
    continue;
  }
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
    // (with opaque values the checker names them again, up to a renaming that the reference does not take: only the
    // verdicts are compared then)
    if (ok && frontend && [...theirs].some((x) => x.includes('"#'))) { bump("proved with opaque values (states not compared)"); mine.clear(); theirs.clear(); }
    const a = new Set([...mine].map(sorted)), b = new Set([...theirs].map(sorted));
    const only = [...a].filter((x) => !b.has(x)), missing = [...b].filter((x) => !a.has(x));
    if (ok && (only.length || missing.length)) { fail(`the discrete states differ: ${only.length} only in the checker, ${missing.length} only in the reference${verbose ? `
  checker: ${only[0] ?? ""}
  reference: ${missing[0] ?? ""}` : ""}`); continue; }
    if (ok && a.size) bump("same reachable discrete states");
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
}
({ disagreements } = endOfSeeds(sh, { disagreements, tally }));
console.log(`timed differential test: ${count} random programs (seeds ${from}..${from + count - 1}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
const skipped = [...tally].filter(([k]) => k.startsWith("skipped")).reduce((a, [, v]) => a + v, 0);
const proved = tally.get("agree: proved") ?? 0;
const violated = [...tally].filter(([k]) => k.startsWith("agree: violation")).reduce((a, [, v]) => a + v, 0);
if (disagreements) { console.log(`timed differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
if (skipped > count / 5) { console.log(`timed differential test FAILED: too many skipped (${skipped})`); process.exit(1); }
if (proved < count / 10 || violated < count / 10) { console.log(`timed differential test FAILED: too few proofs (${proved}) or violations (${violated})`); process.exit(1); }
if (periodic) {
  // the gate is about programs where periods are skipped: enough of them, with each kind of verdict
  const skips = (k: string) => tally.get(`periods skipped: ${k}`) ?? 0;
  if (skips("proved") < count / 20 || skips("violation") < count / 50) { console.log(`timed differential test FAILED: too few programs where periods are skipped (${skips("proved")} proofs, ${skips("violation")} violations)`); process.exit(1); }
  console.log("timed differential test PASSED: the checker with and without acceleration agree on every program");
  process.exit(0);
}
console.log("timed differential test PASSED: the zone checker and the region-graph reference agree on every program");
