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
// With --frontend, the programs have request clauses, reads and senders (item 9, generate-frontend.ts). Both searches
// take their steps from src/run/step.ts, so a wrong rule there would be the same in both: every action the reference is
// offered and every step it takes is held against the rules of the design, written again in frontend-rules.ts. The run
// fails when no program reaches one of the cells of its table (each rule, and each form of property that reads a sender,
// by each kind of port: docs/design/item9-proof.md, 11.1).
// With --periodic, the programs have a timer that re-arms itself (generate-periodic.ts), and the checker is compared with
// itself, with and without `accelerate` (item 7, gate G1 of docs/design/item7-proof.md; differential/periodic.ts),
// and one program in four with small budgets too (its Proposition D).
//
// With --reorder, the programs take messages out of order (generate-timed-reorder.ts): the reference lists each message of the queue
// itself, and each with its instant outside its window (takes.ts), and not those that the checker leaves out (docs/design/reorder-takes.md).
//
//   tsx packages/vizlang/test/differential/run-timed.ts [--count N] [--from SEED] [--entries | --periodic | --frontend | --zones | --reorder] [--verbose]
import { check } from "../../src/check/oracle.js";
import { generateTimed } from "./generate-timed.js";
import { generateEntryTime } from "./generate-entry-time.js";
import { BESIDE as BESIDES, generateInTurn, generatePeriodic } from "./generate-periodic.js";
import { PROGRAMS, generateFrontend } from "./generate-frontend.js";
import { generateZones } from "./generate-zones.js";
import { generateTimedReorder } from "./generate-timed-reorder.js";
import { compareZones } from "./zones.js";
import { compareBudgets, comparePeriodic } from "./periodic.js";
import { handlesOf, renameHandles } from "../../src/check/timed.js";
import type { State } from "../../src/run/step.js";
import type { Value } from "../../src/lang/typecheck.js";
import { Beside } from "./beside.js";
import { type Inspect, referenceTimed } from "./regions.js";
import { canon } from "./reference.js";
import { BACKEND_CELLS, BACKEND_RANDOM, CELLS, COPY_CELLS, comparable, rulesOf } from "./frontend-rules.js";
import { parse } from "../../src/lang/parser.js";
import { buildModel } from "../../src/lang/typecheck.js";
import { endOfSeeds, leftOut, shardOf } from "./shard.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 200);
// no program is no test: every check below would pass
if (!(count >= 1)) { console.log(`timed differential test FAILED: --count is ${opt("--count")}, and a run takes at least one program`); process.exit(1); }
const from = Number(opt("--from") ?? 1);
const sh = shardOf(args, from, count);
const verbose = args.includes("--verbose");
const entries = args.includes("--entries"), periodic = args.includes("--periodic"), frontend = args.includes("--frontend"), zones = args.includes("--zones"), reorder = args.includes("--reorder");
if (+entries + +periodic + +frontend + +zones + +reorder > 1) throw new Error("--entries, --periodic, --frontend, --zones and --reorder exclude each other");
/** a discrete state (canon form) with the entries of map `m` sorted by key (int keys) and its handles numbered again */
const SLOTS = { vars: [], maps: [{ name: "m", fields: ["at"], timers: ["t"] }] };
const sorted = (k: string) => {
  const s = JSON.parse(k) as State;
  if (!entries) return canon(s);
  s.v.m = [...(s.v.m as [number, Record<string, Value>][])].sort((a, b) => a[0] - b[0]);
  const live = handlesOf(s, SLOTS);
  return canon(renameHandles(s, SLOTS, new Map(live.map((h, i) => [h, i + 1]))));
};
const BUDGET = frontend ? 12_000 : 100_000;

/** the port of a program of generate-frontend.ts */
const kindOf = (g: { service: string; component: string }) => (/ max \d/.test(g.service) ? "keyed" : / per id/.test(g.component) ? "per" : "plain");

/** the forms of generate-periodic.ts that came after the proof of Theorem A */
const FORMS: [string, RegExp][] = [["a period in a variable", /start hb after per /], ["a period in an entry of a map", /start hb after m\[0\]\.per /], ["a request clause", / request Req /]];
const SAVED = "a small budget that stops the accelerated search alone: the other's result";
const TURN = "two skips, one after the other, whose counterexample is built by the pairs";
const OUT = "a violation whose counterexample takes a message out of order";
const tally = new Map<string, number>();
const bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let disagreements = 0;
/** the cells of the table that each program reaches, counted once every search of it has ended */
const reached: Set<string>[] = [];
const t0 = Date.now();
// a search throws once for each choice of a step, and only the messages of its errors are read: no stacks
if (frontend) Error.stackTraceLimit = 0;
/** The reference; with --frontend, the module that `viz gen` writes runs beside the interpreter on every run of a handler
 *  and every read of the search (beside.ts), and a difference is a disagreement */
let besides = 0;
const reference = (service: string, component: string, opts: NonNullable<Parameters<typeof referenceTimed>[2]>) => {
  if (!frontend) return referenceTimed(service, component, opts);
  let module: Beside | undefined;
  const r = referenceTimed(service, component, { ...opts, module: (s, c) => (module = new Beside(s, c)) });
  if (module?.differs) throw new Error(module.differs);
  besides += module?.runs ?? 0;
  return r;
};
const BESIDE = "the module agrees with the interpreter on every run";
const HAND = "agree: written by hand", ALONE = "written by hand: the verdict of the checker alone";
const byHand = new Set<string>();
if (frontend && sh.first) for (const p of PROGRAMS) {
  // the programs for the rules that no random one needs: both searches give the verdict written beside each, but for
  // those that say that the reference cannot (`alone`), and the rules hold on every step, and past the first violation or the budget on a part of each level
  const inspect: Inspect = (service, first, domain, component, impl) => rulesOf(p.service, service, first, domain, component, impl, byHand);
  const said = (r: { result: string; kind?: string; property?: string }) => (r.result === "violation" ? `${r.kind}${r.property ? `/${r.property}` : ""}` : r.result);
  let why = "";
  try {
    const main = check(p.service, p.component, { maxStates: BUDGET }), ref = reference(p.service, p.component, { maxStates: p.states ?? 1_000, inspect });
    if (ref.result !== "proved") reference(p.service, p.component, { maxStates: 1_000, inspect, narrow: { width: 12, depth: 8 }, target: { kind: "none" } });
    let theirs = ref.result === "violation" ? said({ result: "violation", ...ref.failures![0] }) : ref.result;
    // the reference may meet another violation first, as below: it looks for that of the checker alone
    if (ref.result === "violation" && theirs !== p.verdict && main.result === "violation") {
      const alone = reference(p.service, p.component, { maxStates: p.states ?? 1_000, inspect, target: { kind: main.kind!, ...(main.property !== undefined ? { property: main.property } : {}) } });
      if (alone.result === "violation") theirs = said(main);
    }
    if (said(main) !== p.verdict || theirs !== (p.alone ? "inconclusive" : p.verdict)) why = `the checker says ${said(main)}, the reference ${theirs}, and it is ${p.verdict}${p.alone ? ", which the reference does not reach" : ""}`;
  } catch (e) { why = (e as Error).message; }
  if (!why) { bump(p.alone ? ALONE : HAND); continue; }
  disagreements++;
  console.log(`DISAGREE '${p.what}': ${why}`);
}
for (const seed of sh.seeds) {
  const g = periodic ? generatePeriodic(seed, true) : entries ? generateEntryTime(seed) : frontend ? generateFrontend(seed) : zones ? generateZones(seed) : reorder ? generateTimedReorder(seed) : generateTimed(seed);
  const fail = (why: string) => {
    disagreements++;
    console.log(`DISAGREE seed ${seed}: ${why}`);
    if (verbose) console.log(`--- service\n${g.service}--- component\n${g.component}`);
  };
  if (periodic) {
    // and one seed in four with what a period can do beside its timer: the next one is then the same only up to names and
    // the order of the entries, and the expansion of a counterexample has to write it anew (section 8)
    if (seed % 4 === 0) {
      const b = generatePeriodic(seed, true, true);
      if (b.beside.length) {
        const r = comparePeriodic(check, b.service, b.component, 2_000);
        if (r.why) {
          fail(`with ${b.beside.join(", ")}: ${r.why}`);
          if (verbose) console.log(`--- service\n${b.service}--- component\n${b.component}`);
        } else if (r.verdict === null) bump("beside the timer: skipped, checker budget exhausted");
        else for (const what of b.beside) {
          bump(`beside the timer, ${what}: compared`);
          if (r.periods) bump(`beside the timer, ${what}: its own counterexample has periods skipped`);
        }
      }
    }
    // and one in eight with two timers whose periods are skipped one after the other, over entries of equal text
    if (seed % 8 === 1) {
      const t = generateInTurn(seed), r = comparePeriodic(check, t.service, t.component, 2_000);
      if (r.why || r.verdict !== "property") {
        fail(`with two timers in turn: ${r.why ?? r.verdict}`);
        if (verbose) console.log(`--- service\n${t.service}--- component\n${t.component}`);
      } else {
        bump("two timers in turn: compared");
        if (r.pairs && r.jumps > 1) bump(TURN);
      }
    }
    const r = comparePeriodic(check, g.service, g.component, BUDGET);
    if (r.why) { fail(r.why); continue; }
    if (r.verdict === null) { bump("skipped: checker budget exhausted"); continue; }
    bump(`agree: ${r.verdict === "proved" || r.verdict === "inconclusive" ? r.verdict : `violation/${r.verdict}`}`);
    if (r.jumps) bump(`periods skipped: ${r.verdict === "proved" ? "proved" : "violation"}`);
    if (r.tails) bump(`later periods as one zone: ${r.verdict === "proved" ? "proved" : "violation"}`);
    if (r.periods) bump("its own counterexample has periods skipped");
    if (r.stepped) bump("periods explored one at a time");
    // one program in four also with small budgets (Proposition D, section 8 of the document)
    if (seed % 4 === 0) {
      const b = compareBudgets(check, g.service, g.component);
      if (b.why) { fail(b.why); continue; }
      if (b.saved) bump(SAVED);
      if (b.both) bump("a small budget that stops both searches");
    }
    if (r.jumps || r.tails) for (const [what, has] of FORMS) if (has.test(g.service + g.component)) bump(`accelerated, with ${what}`);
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
  const theirs = new Set<string>(), over = main.result === "inconclusive";
  let ref: ReturnType<typeof referenceTimed>;
  const before = besides;
  const cells = new Set<string>();
  reached.push(cells);
  const inspect: Inspect = (service, first, domain, component, impl) => rulesOf(g.service, service, first, domain, component, impl, cells);
  try {
    ref = over ? { result: "inconclusive", states: 0 } : reference(g.service, g.component, { maxStates: BUDGET, discrete: theirs, ...(frontend ? { inspect } : {}) });
    // a program too large to search, or whose first violation comes at once, is held to the rules alone past that point,
    // on part of each level
    const large = ref.result === "inconclusive", soon = ref.result === "violation" && ref.states < 50;
    if (frontend && (large || soon)) reference(g.service, g.component, { maxStates: 10 * BUDGET, inspect, narrow: large ? { width: 40, depth: 14 } : { width: 12, depth: 8 }, target: { kind: "none" } });
  } catch (e) { fail((e as Error).message); continue; }
  if (besides > before) bump(BESIDE);
  if (main.result === "inconclusive") { bump("skipped: checker budget exhausted"); continue; }
  if (ref.result === "inconclusive") { bump("skipped: reference budget exhausted"); continue; }
  if (ref.result === "error") { fail(`the reference fails: ${ref.message}`); continue; }
  let ok: boolean;
  if (main.result === "proved") {
    ok = ref.result === "proved";
    // the reachable discrete states must be the same (AT14): the checker's, in the reference's form
    // (with --frontend, up to the names of the opaque values and of the messages: the checker names them again, the
    // reference keeps the ones the step function gave)
    let form = sorted;
    if (frontend) {
      const { service, component } = buildModel(parse(g.service, "service"), parse(g.component, "component"));
      const f = comparable(service, component!.vars, component!.per?.type ?? null);
      form = (k) => f(JSON.parse(k) as State);
      if (ok) bump(`proved: ${kindOf(g)}`);
      if (ok && [...theirs].some((x) => x.includes('"#'))) bump("proved with opaque values");
    }
    const a = new Set([...mine].map(form)), b = new Set([...theirs].map(form));
    const only = [...a].filter((x) => !b.has(x)), missing = [...b].filter((x) => !a.has(x));
    // (with --reorder the reference takes more: what the checker leaves out leads to nothing new, but it is stored)
    if (ok && reorder && missing.length) bump("the reference has states of what the checker leaves out");
    if (ok && (only.length || (missing.length && !reorder))) { fail(`the discrete states differ: ${only.length} only in the checker, ${missing.length} only in the reference${verbose ? `
  checker: ${only[0] ?? ""}
  reference: ${missing[0] ?? ""}` : ""}`); continue; }
    if (ok && a.size) bump(missing.length ? "every discrete state of the checker is one of the reference" : "same reachable discrete states");
  }
  else if (main.kind === "unreachable_goal") ok = ref.result === "unreachable_goal";
  else {
    ok = ref.result === "violation" && ref.failures.some((f) => f.kind === main.kind && (f.property ?? undefined) === (main.property ?? undefined));
    if (!ok && ref.result === "violation") {
      // the two searches meet violations in a different order (the reference passes time one region at a time): the
      // reference looking for the checker's violation alone must find it
      // (and what it visits past the first search's violations is held to the rules too)
      let r2: ReturnType<typeof referenceTimed>;
      try {
        r2 = reference(g.service, g.component, { maxStates: BUDGET, target: { kind: main.kind, ...(main.property !== undefined ? { property: main.property } : {}) }, ...(frontend ? { inspect } : {}) });
      } catch (e) { fail((e as Error).message); continue; }
      ok = r2.result === "violation";
      if (ok) bump("agree: the checker's violation, looked for alone");
    }
  }
  const verdict = main.result === "proved" ? "proved" : `${main.kind}${main.property ? "/" + main.property : ""}`;
  if (!ok) { fail(`checker ${verdict}; reference ${JSON.stringify(ref)}`); continue; }
  bump(`agree: ${main.result === "proved" ? "proved" : `violation/${main.kind}`}`);
  if (reorder && main.result === "violation" && main.steps!.some((x) => (x.act as { index?: number } | undefined)?.index)) bump(OUT);
}
for (const cells of reached) for (const c of cells) bump(`rule ${c}`);
for (const c of byHand) if (BACKEND_CELLS.includes(c) || COPY_CELLS.includes(c)) bump(`by hand: ${c}`);
({ disagreements } = endOfSeeds(sh, { disagreements, tally }));
console.log(`timed differential test: ${count} random programs (seeds ${from}..${from + count - 1}) in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
for (const [k, v] of [...tally].sort()) if (verbose || !/^(rule|by hand:) /.test(k)) console.log(`  ${k}: ${v}`);
const run = { from, count }, skipped = leftOut(tally, run, entries ? { 300: 5 } : frontend ? { 150: 16 } : zones ? { 200: 2 } : periodic ? { 3000: 0 } : reorder ? {} : { 1000: 0 }) ?? leftOut(tally, run, { 3000: 49 }, /^beside the timer: skipped/, Infinity);
const proved = tally.get("agree: proved") ?? 0;
const violated = [...tally].filter(([k]) => k.startsWith("agree: violation")).reduce((a, [, v]) => a + v, 0);
if (disagreements) { console.log(`timed differential test FAILED: ${disagreements} disagreement(s)`); process.exit(1); }
if (skipped) { console.log(`timed differential test FAILED: ${skipped}`); process.exit(1); }
if (proved < count / 10 || violated < count / 10) { console.log(`timed differential test FAILED: too few proofs (${proved}) or violations (${violated})`); process.exit(1); }
if (frontend) {
  const both = tally.get(HAND) ?? 0, alone = tally.get(ALONE) ?? 0;
  if (both + alone !== PROGRAMS.length || alone > 3) { console.log(`timed differential test FAILED: of the ${PROGRAMS.length} programs written by hand, ${both} were compared, and ${alone} have the checker's verdict alone (at most 3 may)`); process.exit(1); }
  const missed = BACKEND_CELLS.filter((c) => !tally.get(`by hand: ${c}`));
  if (missed.length) { console.log(`timed differential test FAILED: no program has these faults on a backend's port: ${missed.join("; ")}`); process.exit(1); }
  console.log(`  the programs written by hand reach the ${BACKEND_CELLS.length} cells of the faults on a backend's port`);
  const uncopied = COPY_CELLS.filter((c) => !tally.get(`by hand: ${c}`));
  if (uncopied.length) { console.log(`timed differential test FAILED: no program written by hand reaches: ${uncopied.join("; ")}`); process.exit(1); }
  if ((tally.get(BESIDE) ?? 0) !== count) { console.log(`timed differential test FAILED: the module ran beside the interpreter in ${tally.get(BESIDE) ?? 0} of ${count} programs`); process.exit(1); }
  // each rule on each kind of port, and each form of property that reads a sender (the table of G9-1): a rule no program
  // needs is not held. The table takes 150 programs: a run of fewer does not hold it, and says so
  const least = Math.floor(count / 150), unmet = BACKEND_RANDOM.filter((c) => !tally.get(`rule ${c}`));
  if (least && unmet.length) { console.log(`timed differential test FAILED: no random program has these faults on a backend's port: ${unmet.join("; ")}`); process.exit(1); }
  if (least) console.log(`  the random programs reach the ${BACKEND_RANDOM.length} of them that are of an exchange with no idempotent message`);
  const empty = CELLS.filter((c) => (tally.get(`rule ${c}`) ?? 0) < Math.max(least, 1));
  if (least && empty.length) { console.log(`timed differential test FAILED: no program reaches ${empty.length} of ${CELLS.length} cells of the table of rules: ${empty.join("; ")}`); process.exit(1); }
  if (!least) console.log(`  the random programs are NOT held to reach the ${BACKEND_RANDOM.length} cells of an exchange with no idempotent message: these miss ${unmet.length}`);
  if (!least) console.log(`  the ${CELLS.length} cells of the table of rules are NOT held by a run of fewer than 150 programs: this one reaches ${CELLS.length - empty.length} of them`);
  else console.log(`  the ${CELLS.length} cells of the table of rules are reached, the least by ${Math.min(...CELLS.map((c) => tally.get(`rule ${c}`) ?? 0))} program(s)`);
  // proofs of keyed programs, and with opaque values, whose states are compared by the type of their place
  const keyed = tally.get("proved: keyed") ?? 0, opaque = tally.get("proved with opaque values") ?? 0;
  if (keyed < Math.floor(count / 50) || opaque < Math.floor(count / 20)) { console.log(`timed differential test FAILED: too few proofs of keyed programs (${keyed}) or with opaque values (${opaque})`); process.exit(1); }
}
if (reorder && (tally.get(OUT) ?? 0) < count / 20) { console.log(`timed differential test FAILED: too few counterexamples take a message out of order (${tally.get(OUT) ?? 0})`); process.exit(1); }
if (zones) {
  // the gate is about units that a transition empties or makes longer, compared: enough of each, or the programs are
  // those of fixed offsets
  const empty = tally.get("with an empty unit") ?? 0, longer = tally.get("with a unit longer than G") ?? 0;
  if (empty < count / 20 || longer < count / 10) { console.log(`timed differential test FAILED: too few programs compared where a unit is empty (${empty}) or longer than G (${longer})`); process.exit(1); }
}
if (periodic) {
  // the gate is about programs where periods are skipped, or taken as one zone: enough of each, with each kind of verdict and
  // with each form. The least counts are a part of what 3,000 programs have: a run of fewer does not hold them, and says so
  const short: string[] = [], n = (k: string) => tally.get(k) ?? 0;
  const least = (what: string, has: number, part: number) => { if (has < Math.floor(count / part)) short.push(`${what}: ${has}, and not ${Math.floor(count / part)}`); };
  for (const what of ["periods skipped", "later periods as one zone"]) { least(`${what}, proofs`, n(`${what}: proved`), 20); least(`${what}, violations`, n(`${what}: violation`), 50); }
  least("a budget that stops the accelerated search alone", n(SAVED), 500);
  least("counterexamples of the accelerated search with periods skipped", n("its own counterexample has periods skipped"), 50);
  for (const [what] of FORMS) least(`accelerated, with ${what}`, n(`accelerated, with ${what}`), 50);
  // (the rarest of these forms has some 7 in 3,000)
  for (const what of BESIDES) least(`counterexamples with periods skipped and ${what} beside the timer`, n(`beside the timer, ${what}: its own counterexample has periods skipped`), 3000);
  least(TURN, n(TURN), 50);
  if (short.length && count >= 3000) { console.log(`timed differential test FAILED: too few programs: ${short.join("; ")}`); process.exit(1); }
  if (count < 3000) console.log(`  the least counts of programs are NOT held by a run of fewer than 3,000: this one is short of ${short.length ? short.join("; ") : "none"}`);
  console.log("timed differential test PASSED: the checker with and without acceleration agree on every program");
  process.exit(0);
}
console.log("timed differential test PASSED: the zone checker and the region-graph reference agree on every program");
