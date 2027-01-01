// Differential test of engine E4 (step 15): on random programs of its subset (generate-ints.ts), `--engine bdd` must
// give the verdict of the default engine (E2): the same result; for a violation, a failure at the same breadth-first
// level, with E2's kind and property among those E4 finds at that level, and a counterexample of the same length that
// viz run replays to the kind, property, code and message E4 reports (compare-e4.ts). On a program both engines prove, E4's
// `states` (skeletons) is at most E2's (gate G3 of docs/design/item5-proof.md). With --opaque, the programs of
// generate-opaque.ts (gate G1: opaque values). With --dates, those of generate-dates.ts (gate G2, without a clock of
// dates), which the reference explorer checks too when they have no opaque value (reference.ts: every value listed): each kind and property
// it finds at the first failing level is among E4's. With --clock, those of generate-clock.ts (gate G2, the clock of
// dates without `time`), with the reference explorer too, which computes the clocks by itself. With --edge, those of generate-ints.ts at the edges of the exact
// integers, 2^53 - 1 and -(2^53 - 1). Without any of them, the outputs of seeds 1..1000 are also compared, byte for byte,
// with those of before item 5 (gate G4, e4-golden.ts); --record writes them again instead of comparing.
//
//   tsx packages/vizlang/test/differential/run-e4.ts [--opaque | --dates | --clock | --edge] [--count N] [--from SEED] [--verbose] [--record]
import { check } from "../../src/check/oracle.js";
import { parse } from "../../src/lang/parser.js";
import { buildModel } from "../../src/lang/typecheck.js";
import { compareE4, showResult as show } from "./compare-e4.js";
import { digestOf, golden, goldenText, mergeSeeds, record, wholeRecord } from "./e4-golden.js";
import { CLOCK_FOCI, generateClock } from "./generate-clock.js";
import { FOCI, generateDates } from "./generate-dates.js";
import { generateInts } from "./generate-ints.js";
import { generateOpaque } from "./generate-opaque.js";
import { referenceCheck } from "./reference.js";
import { endOfSeeds, leftOut, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 100);
// (no program compares nothing, and must not pass)
if (!(count >= 1)) { console.log(`E4 differential test FAILED: --count is ${opt("--count")}, and a run takes at least one program`); process.exit(1); }
const from = Number(opt("--from") ?? 1);
const opaque = args.includes("--opaque");
const edge = args.includes("--edge");
const dates = args.includes("--dates");
const clock = args.includes("--clock");
if (Number(opaque) + Number(edge) + Number(dates) + Number(clock) > 1) throw new Error("--opaque, --dates, --clock and --edge do not go together");
/** the programs of the recorded outputs */
const plain = !opaque && !edge && !dates && !clock;
const recording = args.includes("--record");
// a run that records nothing would compare nothing either
if (recording && (!plain || from !== 1 || args.includes("--shard") || args.includes("--merge"))) throw new Error("--record writes the outputs of the seeds from 1, in one process: not with --opaque, --dates, --clock, --edge, --from, --shard or --merge");
// one read of the file: the digest a part reports is that of the baseline it compared with
const baseline = goldenText();
const old = !plain ? [] : recording ? golden(baseline).seeds : wholeRecord(golden(baseline).seeds);
const sh = shardOf(args, from, count, !plain ? undefined : digestOf(baseline));
const verbose = args.includes("--verbose");

const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
const digests: string[] = [];
/** the programs a cell counts by a second verdict, after which it tries no more */
const ENOUGH = 2;
/** the cells of --dates that name what replaces the date (`others` of generate-dates.ts) */
const OTHERS: Record<string, string[]> = { store: ["the date received", "the first unit", "the last unit"], send: ["another date"], argument: ["an integer one unit away"] };
for (const f of Object.keys(OTHERS)) OTHERS[f] = OTHERS[f].map((x) => `, not with ${x}`);
const loadError = (p: { service: string; component: string }): string | null => { try { buildModel(parse(p.service, "service"), parse(p.component, "component")); return null; } catch (e) { return (e as Error).message; } };
const t0 = Date.now();

for (const seed of sh.seeds) {
  const ticking = clock ? generateClock(seed) : null, dated = dates ? generateDates(seed) : ticking;
  const g = dated ?? (opaque ? generateOpaque(seed) : generateInts(seed, edge));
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
  const c = compareE4(g.service, g.component, e2, check, !(ticking ? ticking.split : "copies" in g && g.copies));
  if (c.bad) { fail(`${c.bad.why} (${c.bad.gate})`); continue; }
  if (dated) {
    const ref = dated.opaque ? null : referenceCheck(g.service, g.component);
    if (!ref || ref.result === "inconclusive") bump(ref ? "the reference explorer: beyond its budget" : "the reference explorer: not run (an opaque value)");
    else {
      const want = e2.result !== "violation" ? "proved" : e2.kind === "unreachable_goal" ? e2.kind : "violation";
      if (ref.result !== want) { fail(`the reference explorer gives ${ref.result}${ref.result === "error" ? `: ${ref.message}` : ""}, E2 and E4 ${show(e2)}`); continue; }
      const missed = ref.result === "violation" ? ref.failures.find((f) => !c.failures.some((x) => x.level === ref.level && x.kind === f.kind && x.property === f.property)) : undefined;
      if (missed && ref.result === "violation") { fail(`the reference explorer finds ${missed.kind}${missed.property ? `/${missed.property}` : ""} at level ${ref.level}, and E4 ${JSON.stringify(c.failures)}`); continue; }
      bump("the reference explorer agrees");
    }
    // a cell counts a program whose verdict depends on the focus: `never cli!Err` holds or fails by its condition, and where
    // the generator gives programs that differ in the focus only, a proof fails in one of them, or a failure is gone and
    // everything else proved (a type error or an inconclusive result says nothing of the focus). Tried until the cell
    // has `ENOUGH`
    const proof = e2.result === "proved", kind = e2.result === "violation" ? e2.kind : "", changed = "others" in dated ? dated.others?.map((o) => ({ ...o, service: g.service })) : undefined;
    const broken = (ticking ? [...ticking.loose, ...ticking.tight] : changed ?? []).map(loadError).find((x) => x !== null);
    if (broken) { fail(`a program that differs in the focus does not load: ${broken}`); continue; }
    const cell = `cell: ${dated.focus}, ${proof ? "proved" : "trapped"}`, quiet = kind === "deadlock" || kind === "obligation";
    const own = proof ? !ticking || ticking.trap || ticking.silent : quiet ? ticking?.silent : e2.result === "violation" && ((e2.property === "p0" && ticking?.trap !== false) || (kind === "runtime_error" && (dated.focus === "an external" ? e2.code === "runtime.beyond_exact" : ["send", "argument"].includes(dated.focus))));
    const cells = [cell, ...(ticking && quiet ? [`cell: ${kind}`] : []), ...(ticking?.negative ? [`cell: negative integers, ${proof ? "proved" : "trapped"}`] : [])];
    const depends = (o: { service: string; component: string }) => { const r = check(o.service, o.component); return proof ? r.result === "violation" && r.kind !== "unreachable_goal" : r.result === "proved"; };
    const wanted = (xs: string[]) => xs.some((x) => (tally.get(x) ?? 0) < ENOUGH);
    if (own && ticking) { if (wanted(cells) && (proof ? ticking.loose : ticking.tight).some(depends)) cells.forEach(bump); }
    // (one cell for each date that another engine could store or send in place of the right one)
    else if (own && changed) for (const o of changed) { const x = `${cell}, not with ${o.name}`; if (wanted([x]) && depends(o)) bump(x); }
    else if (own && dated.trap) bump(cell);
    if (ticking?.copies) bump(`cell: a copied message, ${e2.result}`);
    if (e2.result === "violation" && e2.code !== undefined) bump(`cell: ${e2.code}`);
    if (dated.named) bump(`cell: a named zone, ${e2.result}`);
    if (ticking?.two) bump(`cell: two clocks, ${e2.result}`);
    if (ticking && c.e4?.result === "violation" && e2.result === "violation") {
      const passes = c.e4.steps.filter((s) => s.act?.type === "advance").length;
      if (passes) bump(`cell: a counterexample where time passes${passes > 1 ? " twice" : ""}`);
      if (passes && c.timed) bump("cell: the times of the default engine, where time passes");
      if (JSON.stringify(c.e4.steps) === JSON.stringify(e2.steps)) bump("cell: the counterexample of the default engine, step by step");
    }
  }
  digests[seed - 1] = digestOf([c.e4, c.failures]);
  if (old[seed - 1] !== undefined && !recording) {
    if (old[seed - 1] !== digests[seed - 1]) { fail("E4's output is not the one of before item 5 (G4)"); continue; }
    bump("G4: the same output as before item 5");
  }
  if (c.counted) bump("G3: no more skeletons than E2's states");
  else if (e2.result === "proved") bump("G3 not compared: copies with ids on a requires port (open item O7)");
  bump(c.replayed ? "agree, counterexample replayed" : "agree");
}
if (recording) record({ seeds: mergeSeeds(old, digests) });
({ disagreements } = endOfSeeds(sh, { disagreements, tally }));
console.log(`E4 differential test${opaque ? ", opaque values" : dates ? ", dates" : clock ? ", the clock of dates" : edge ? ", edges of the exact integers" : ""}: ${count} random programs (seeds ${from}..${from + count - 1}) in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) console.log(`  ${k}: ${v}`);
if (disagreements) { console.log(`E4 differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
// the programs must exercise what the gate is for: pairs the default engine can finish, and proofs where the count
// bound (G3) is compared
const of = (k: string) => tally.get(k) ?? 0;
const G3 = "G3: no more skeletons than E2's states";
// (none is skipped today, and G3 is compared on every proof; the reference explorer takes no opaque value)
const none = opaque ? { 3000: 0 } : clock ? { 400: 0 } : { 1000: 0 }, run = { from, count };
const skipped = leftOut(tally, run, none) ?? leftOut(tally, run, none, /^G3 not compared/, Infinity) ?? leftOut(tally, run, dates ? { 1000: 144 } : clock ? { 400: 51 } : {}, /^the reference explorer: /, Infinity);
if (skipped) { console.log(`E4 differential test FAILED: ${skipped}`); process.exit(1); }
if (opaque && count >= 100 && of(G3) < count / 20) { console.log(`E4 differential test FAILED: the count bound (G3) was compared on ${of(G3)} proofs only`); process.exit(1); }
// and those of --edge the two checks at the edges: a range, and the argument of an external
if (edge && count >= 100) {
  const short = ["E2: proved", "E2: runtime.beyond_exact", "E2: runtime.out_of_range"].filter((k) => of(k) < count / 20);
  if (short.length) { console.log(`E4 differential test FAILED: too few of ${short.join(", ")}`); process.exit(1); }
}
// and those of --dates every cell: each operation in a proof and in a failure that depends on it, each error of a date
if ((dates && count >= 1000) || (clock && count >= 400)) {
  const cells = clock ? [...CLOCK_FOCI.flatMap((f) => [`${f}, proved`, `${f}, trapped`]), ...["a named zone", "two clocks"].flatMap((x) => [`${x}, proved`, `${x}, violation`]),
    "a counterexample where time passes", "a counterexample where time passes twice", "the counterexample of the default engine, step by step", "the times of the default engine, where time passes",
    "deadlock", "obligation", "negative integers, proved", "negative integers, trapped", "a copied message, proved", "a copied message, violation", "runtime.date_out_of_range"]
    : [...FOCI.flatMap((f) => (OTHERS[f] ?? [""]).flatMap((x) => [`${f}, proved${x}`, `${f}, trapped${x}`])), "a named zone, proved", "a named zone, violation",
    ...["date_none", "none_sent", "date_out_of_range", "calendar_out_of_range", "months_out_of_range", "beyond_exact", "out_of_range"].map((c) => `runtime.${c}`)];
  const empty = cells.filter((k) => !of(`cell: ${k}`));
  if (empty.length) { console.log(`E4 differential test FAILED: no program reached ${empty.join("; ")}`); process.exit(1); }
  if (of("the reference explorer agrees") < count / 2) { console.log(`E4 differential test FAILED: the reference explorer compared ${of("the reference explorer agrees")} programs only`); process.exit(1); }
}
console.log("E4 differential test PASSED: E4 agrees with the default engine on every program");
