// The sweep of a broker's rules (docs/design/f9-redelivery-proof.md, section 8): is a wrong step function seen by the gates of
// test/broker-ledger.ts? sweep-rules.ts has the same mutants (sweep-mutants.ts), and its programs have no broker. Not in npm test: it takes
// many minutes. One mutant at a time, in a copy of the sources, it runs those gates on the programs that reach the mutant's place,
// until one fails or crashes. The copy is wrong as a whole, as the source would be: the search, `viz run`, and the search that forgets nothing.
//
//   tsx packages/vizlang/test/differential/sweep-broker.ts [--count N] [--part K/N] [--only TEXT] [--skip FILE] [--from FILE] [--quick] [--long N] [--gates A,B] [--class] [--all] [--unreached] [--costs] [--order SEED] [--judged FILE] [--joined A,B] [--verbose]
// (--count: how many random programs of each kind; --only: the mutants with TEXT in their name; --skip: not those that FILE names,
// one on each line; --from: only those; --quick: without the cases over 400,000 asks, --long N: over N, --gates: only the cases of these gates, so a mutant that is not caught may be by the whole run; --class: no gate, only the class, for mutants that an earlier run did not catch; --all: also those that sweep-rules.ts holds; --order: the cases in another order, back to front (0) or by that seed, to see that no verdict rests on the order)
//
// ELSEWHERE has the functions that are no rule of a broker (clocks, dates, timelines, reads, the judges of the properties): the tests that hold them are not these,
// so the mutants of them that only these programs reach are counted and not run.
//
// The gates, each on its own programs: the wanted results, and each counterexample by `viz run` (`programs`); each step of the search is one of
// `viz run` (`walks`), and each of `viz run` one of the search (`follows`), and each
// of `viz run` with none of the search's shortcuts (`alone`); the search that forgets nothing (`whole`), and with no bound
// (`bound`); the model written apart (`model`, `records`, `wide`); what is still to come (`coming`); Lemma C, played (`settled`, `saved`); layer B on whole graphs (`orbit`);
// and the messages of a queue that may be taken out of order (`queues`, of test/share.ts).
//
// Each mutant that a program of either sweep reaches has a verdict of one of the two: `--judged FILE` writes the names that a run gave one, in both, and `--joined A,B,C` runs none and fails on a mutant that is in no file, but for ELSEWHERE, which it counts.
// A mutant that is in a place that the programs of sweep-rules.ts reach, and that is not in the list of that sweep, is held there and not run here.
// One that no gate stops is looked at again: on each call that the gates make of the step function, does it say the same as the source? Its class:
//   no effect   the same on every call (of the shortest cases, up to a number of tests, LOOK, and of three at least)
//   cost        only more: actions that the source does not offer, or another form of a state kept (the search is larger, and no verdict of a
//               program here is another)
//   loss        an action that the source offers is missing: a proof could miss a run. The class that matters
//   other       a step, or what is said of a state, is another one
// A name in BROKER_ACCEPTED (sweep-accepted.ts) has its reason there. The run fails on a mutant that is not in it, and on a name of it that is
// caught, that no program reaches, or whose class is not the one it is listed under.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { corpus } from "../broker-corpus.js";
import type * as Gates from "../broker-gates.js";
import type { LedgerProgram } from "../broker-ledger-programs.js";
import type * as Step from "../../src/run/step.js";
import { ACCEPTED, BROKER_ACCEPTED, twice, type Class } from "./sweep-accepted.js";
import { counted, METHODS, TIMES, workshop } from "./sweep-mutants.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 30), verbose = args.includes("--verbose"), only = opt("--only"), LONG = Number(opt("--long") ?? (args.includes("--quick") ? 400_000 : Infinity)), gates = opt("--gates")?.split(","), LOOK = 20_000_000, SHORT = 1_000_000;
/** `--judged FILE`: the names of the mutants that this sweep gave a verdict, one on each line (sweep-broker.ts --joined reads them) */
const judged = (name: string) => { if (opt("--judged")) fs.appendFileSync(opt("--judged")!, `${name}\n`); };
const skip = new Set(opt("--skip") ? fs.readFileSync(opt("--skip")!, "utf8").split(/\r?\n/) : []);
const from = opt("--from") ? new Set(fs.readFileSync(opt("--from")!, "utf8").split(/\r?\n/)) : null;
const ELSEWHERE = new Set(["ticksOf", "ticksInMs", "whole", "toUnitEnd", "inexact", "ConcreteClock", "at", "make", "test", "require", "window", "exact", "cmp", "clockFor", "clock", "invariants", "alarms", "armedEntries", "armed", "advance", "begin", "tick", "boundary", "syncDates",
  "outOfWindow", "fire", "fireEntry", "timeout", "move", "lineClocks", "ended", "judge", "judgeTimed", "judgeOnlyIf", "termText", "amountText", "read", "readsOver", "checkReads", "readsFixedOver", "readChoicesOver", "readSent", "readError", "readLimitText", "domainSize", "everyValue", "violationNote", "entryTimersOf"]);
const elsewhere = (name: string) => ELSEWHERE.has(name.slice(0, name.indexOf(":")));
const [part, parts] = (opt("--part") ?? "1/1").split("/").map(Number);
if (![count, part, parts].every((n) => Number.isInteger(n) && n >= 1) || Number.isNaN(LONG) || part > parts) { console.log("the sweep FAILED: a count or a part it cannot take"); process.exit(1); }

const { mutants, run, at, close } = workshop(["test"]);
let bad = 0;
const t0 = Date.now(), minutes = () => `~${((Date.now() - t0) / 60_000).toFixed(1)} min`;
try {
  const G = await at("test/broker-gates.ts") as typeof Gates, { ledgerPrograms } = await at("test/broker-ledger-programs.ts") as { ledgerPrograms: LedgerProgram[] };
  const { generateBroker, generateReplies } = await at("test/broker-random.ts") as typeof import("../broker-random.js"), { load } = await at("test/broker-corpus.ts") as typeof import("../broker-corpus.js");
  const { Semantics } = await at("src/run/step.ts") as typeof Step, { check, runComponent } = await at("src/check/oracle.ts") as typeof import("../../src/check/oracle.js"), { Explorer, onGraph } = await at("test/broker-explorer.ts") as typeof import("../broker-explorer.js");
  const { referenceTimed } = await at("test/differential/regions.ts") as typeof import("./regions.js"), frontends = await at("test/differential/generate-frontend.ts") as typeof import("./generate-frontend.js");
  counted(Semantics.prototype, run);
  Error.stackTraceLimit = 0;

  // ---------------------------------------------------------------- the cases
  type Named = { name: string; svc: string; comp: string };
  const upTo = <T>(n: number, f: (k: number) => T): T[] => Array.from({ length: n }, (_x, k) => f(k + 1));
  const seeds = <T extends Named>(n: number, f: (k: number) => T) => upTo(n, f);
  const generated: Named[] = upTo(2 * count, (n) => ({ name: `a broker's program ${n}`, ...(n % 2 ? generateReplies : generateBroker)(n) }));
  const steps: Named[] = [...ledgerPrograms, ...seeds(2 * count, G.named), ...seeds(count, G.dated), ...seeds(count, G.apart), ...seeds(count, G.program), ...generated];
  const { textsOfQueues } = await at("test/new-texts.ts") as typeof import("../new-texts.js");
  const cases: { gate: string; name: string; f: () => string | null }[] = [
    ...ledgerPrograms.map((p) => ({ gate: "programs", name: p.name, f: () => G.programs(check, p) })),
    { gate: "queues", name: "random queues", f: () => textsOfQueues(3_000).firstWrong || null },
    ...upTo(count, (n) => ({ gate: "model", name: `setup ${n}`, f: () => G.model(n) })),
    ...upTo(count, (n) => ({ gate: "records", name: `program ${n}`, f: () => G.keptAcks(n) })),
    ...upTo(count, (n) => ({ gate: "settled", name: `run ${n}`, f: () => G.settled(n) })), { gate: "settled", name: "the component speaks first", f: () => G.speaksFirst() },
    ...upTo(count, (n) => ({ gate: "saved", name: `program ${n}`, f: () => G.saved(n) })), { gate: "saved", name: "two ports", f: () => G.savedTwice() },
    ...upTo(count, (n) => ({ gate: "rests", name: `program ${n}`, f: () => G.rests(n) })),
    ...[...upTo(5 * count, (n) => n), 3091].map((n) => ({ gate: "wide", name: `setup ${n}`, f: () => G.wide(n) })),
    { gate: "walks", name: "spoken", f: () => G.spoken(Semantics) }, { gate: "walks", name: "unhurried", f: () => G.unhurried(Semantics) }, { gate: "walks", name: "replayed", f: () => G.replayed(Semantics) }, { gate: "walks", name: "answers", f: () => G.answers(Semantics, runComponent) }, { gate: "walks", name: "words", f: () => G.words(Semantics) }, { gate: "walks", name: "marks", f: () => G.marks(Semantics) }, ...G.NOTES.map(([by, need]) => ({ gate: "walks", name: `notes, ${need}`, f: () => G.notes(ledgerPrograms.find((p) => p.name === by)!, need) })), { gate: "walks", name: "alike", f: () => G.alike(Semantics) }, { gate: "walks", name: "returns", f: () => G.returns(Semantics) }, { gate: "walks", name: "days", f: () => G.days(runComponent) }, { gate: "bound", name: "contracts", f: () => G.bounds(Semantics) },
    ...[...G.LETTERS, ...ledgerPrograms, ...seeds(count, G.twoPorts), ...seeds(count, G.dated)].map((p) => ({ gate: "letters", name: p.name, f: () => G.letters(Semantics, p) })),
    ...steps.flatMap((p) => [{ gate: "walks", name: p.name, f: () => G.walks(Semantics, p) }, { gate: "follows", name: p.name, f: () => G.follows(Semantics, p) }]),
    ...[...steps, ...seeds(2 * count, G.belled), ...seeds(2 * count, G.twoPorts)].map((p) => ({ gate: "alone", name: p.name, f: () => G.follows(Semantics, p, undefined, true) })),
    ...[...corpus().filter((p) => p.service.broker), ...ledgerPrograms, ...seeds(2 * count, G.twoPorts), ...generated].map((p, i) => ({ gate: "coming", name: p.name, f: () => G.coming(check, Semantics, p, undefined, 400, G.MODES[i % 2]) })),
    ...[...seeds(count, G.program), ...seeds(count, G.named), ...seeds(count, G.dated)].map((p, i) => ({ gate: "whole", name: p.name, f: () => G.twice(check, Semantics, p, G.WHOLE, 1_000, G.MODES[i % 2]).wrong })),
    ...seeds(count, G.belled).map((p, i) => ({ gate: "bound", name: p.name, f: () => G.twice(check, Semantics, p, { room: Infinity }, 1_000, G.MODES[i % 2]).wrong })),
    ...[...ledgerPrograms, ...generated].map((p) => ({ gate: "orbit", name: p.name, f: () => { const q = load(p.name, p.svc, p.comp); return q.service.time || q.component.clocks?.length || q.component.lines?.length || !q.service.ports.some((x) => x.contract.key) || !new Explorer(q).hasB ? null : onGraph(q, 60)?.bad ?? null; } })),
  ];

  // ---------------------------------------------------------------- the source
  // what the programs of the other sweep reach (with its numbers): it holds a mutant there that is not in its list
  run.hit.fill(0);
  for (const p of [...frontends.PROGRAMS, ...upTo(95, frontends.generateFrontend)]) if (referenceTimed(p.service, p.component, { maxStates: 1_000 }).result !== "proved") referenceTimed(p.service, p.component, { maxStates: 10_000, narrow: { width: 12, depth: 8 }, target: { kind: "none" } });
  const held = run.hit.slice(), listed = new Set(ACCEPTED.flatMap((x) => x.names));
  // "held there" is what that sweep says of each mutant that it reaches: caught, or in its list, else it fails. So these must be the ones that it reaches: it checks the number
  // in 11.1 of the design against its own, and this one against the same number
  const places = held.reduce((n, x) => n + x, 0), told = Number(/and (\d+) are in a place that a program reaches/.exec(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "docs", "design", "item9-proof.md"), "utf8").replace(/\s+/g, " "))?.[1]);
  if (places !== told) { bad++; console.log(`  the programs of sweep-rules.ts reach ${places} mutants here, and 11.1 of docs/design/item9-proof.md says ${told}: one that is skipped here may be held by neither`); }
  const reach = cases.map((c) => {
    if (gates && !gates.includes(c.gate)) return { hit: run.hit.slice().fill(0), n: 0, ms: 0 };
    run.hit.fill(0); run.n = 0; run.most = Infinity;
    const t = performance.now(), wrong = c.f();
    if (wrong) throw new Error(`${c.gate}, ${c.name}: the source fails: ${wrong}`);
    return { hit: run.hit.slice(), n: run.n, ms: performance.now() - t };
  });
  // the scripted runs first, and then the cases that ask least: counted, and not timed, so that the order is the same on each machine
  const FIRST = new Set(["words", "answers", "marks", "returns", "days"]), order = cases.map((_c, k) => k).sort((x, y) => Number(FIRST.has(cases[y].name)) - Number(FIRST.has(cases[x].name)) || reach[x].n - reach[y].n || x - y), turn = opt("--order"), reached = mutants.map((_m, i) => i).filter((i) => reach.some((r) => r.hit[i]));
  const more = reached.filter((i) => args.includes("--all") || !held[i] || listed.has(mutants[i].name)), own = more.filter((i) => !elsewhere(mutants[i].name)), mine = own.filter((i, k) => k % parts === part - 1 && (only === undefined || mutants[i].name.includes(only)) && !skip.has(mutants[i].name) && (!from || from.has(mutants[i].name)));
  console.log(`${mutants.length} mutants, ${reached.length} in a place that ${cases.length} cases reach (one pass ~${(reach.reduce((a, r) => a + r.ms, 0) / 1000).toFixed(1)} s), ${more.length} of them not held by sweep-rules.ts, ${more.length - own.length} of those no broker's; ${mine.length} are run here (${minutes()})`);
  const place = new Map(order.map((k, n) => [k, n])); // (the class is looked for in this order, whatever `--order` says)
  if (turn !== undefined) { order.reverse(); let r = Number(turn); if (r) for (let k = order.length - 1; k > 0; k--) { r = (Math.imul(r, 1103515245) + 12345) >>> 0; const j = r % (k + 1); [order[k], order[j]] = [order[j], order[k]]; } }
  // each mutant that a program of one of the two sweeps reaches has a verdict of one of them
  const files = opt("--joined")?.split(",");
  if (files) {
    const said = new Set(files.flatMap((f) => fs.readFileSync(f, "utf8").split(/\r?\n/))), all = mutants.flatMap((m, i) => (held[i] || reached.includes(i) ? [m] : [])), without = all.filter((m) => !said.has(m.name)), other = without.filter((m) => elsewhere(m.name));
    for (const m of without) if (!elsewhere(m.name)) { bad++; console.log(`  JUDGED BY NEITHER: ${m.line} ${m.name}`); } else if (verbose) console.log(`  not run, no broker's: ${m.line} ${m.name}`);
    for (const n of said) if (n && !all.some((m) => m.name === n)) { bad++; console.log(`  IN A FILE, and not reached: ${n}`); }
    console.log(`${all.length} mutants reached by the two sweeps: ${all.length - without.length} have a verdict, ${without.length - other.length} have none, and ${other.length} are in functions that are no broker's and were not run`);
    mine.length = 0;
  }
  if (verbose) for (const g of new Set(cases.map((c) => c.gate))) console.log(`  ${g}: ${cases.filter((c) => c.gate === g).length} cases, ${(reach.reduce((a, r, k) => a + (cases[k].gate === g ? r.ms : 0), 0) / 1000).toFixed(1)} s`);
  if (args.includes("--costs")) for (const k of [...order].reverse()) console.log(`  ${reach[k].n} asked, ${reach[k].ms.toFixed(0)} ms: ${cases[k].gate}, ${cases[k].name}`);
  if (args.includes("--unreached")) for (const [i, m] of mutants.entries()) if (!held[i] && !reach.some((r) => r.hit[i])) console.log(`  not reached by any ${m.line} ${m.name}`);

  // ---------------------------------------------------------------- the class of a mutant that no gate stops
  /** each call of the step function from outside is made twice, by the source and by the mutant `i`; the search goes on with what the source said. The mutant has an
   *  instance of its own, made by it: what the constructor makes, and what an instance keeps for later calls (`deadSeen`), is then the mutant's too, and from the first
   *  time that the mutant was in it each call is compared */
  const looked = (i: number, ks: number[]): { found: Class; where: string } => {
    const proto = Semantics.prototype as unknown as Record<string, (...a: unknown[]) => unknown>, was = new Map(METHODS.map((m) => [m, proto[m]]));
    const twins = new WeakMap<object, { of: object; hit: boolean }>();
    let depth = 0, found = "no effect" as Class, where = "", at = "";
    const rank: Class[] = ["no effect", "cost", "other", "loss"], note = (c: Class, why: string) => { if (rank.indexOf(c) > rank.indexOf(found)) { found = c; where = `${at}: ${why}`.slice(0, 420); } };
    for (const m of METHODS) proto[m] = function (this: unknown, ...a: unknown[]) {
      const f = was.get(m)!, o = a[3] as { clock?: unknown; lines?: unknown; follow?: unknown } | undefined;
      // (a clock, a choice or an answer that the caller keeps would hear the second call too)
      if (depth || rank.indexOf(found) === rank.length - 1 || (m === "step" && (o?.clock || o?.lines || o?.follow || typeof a[2] === "function"))) return f.apply(this, a);
      const call = (of: unknown) => { try { return { r: f.apply(of, a), e: undefined as unknown }; } catch (e) { return { r: undefined, e }; } };
      depth++;
      try {
        run.on = i; run.n = 0; run.hit[i] = 0;
        let twin = twins.get(this as object);
        if (!twin) {
          const { service, impl, opts } = this as Step.Semantics;
          try { twin = { of: new Semantics(service, impl, opts), hit: false }; } catch (e) { note("other", `the constructor throws ${(e as Error).message}`); twin = { of: this as object, hit: false }; }
          twins.set(this as object, twin);
        }
        const y = call(twin.of);
        if (run.hit[i]) twin.hit = true;
        if (!twin.hit) { if (y.e) throw y.e; return y.r; } // (the mutant is not in it)
        if (y.e && run.n > run.most) { run.on = -1; note("cost", "a call that does not end"); return f.apply(this, a); }
        const Y = y.e ? `throws ${(y.e as Error).message}` : JSON.stringify(y.r);
        run.on = -1;
        const x = call(this), X = x.e ? `throws ${(x.e as Error).message}` : JSON.stringify(x.r);
        if (X !== Y) {
          if (m === "enabled" && !x.e && !y.e) {
            const xs = (x.r as unknown[]).map((v) => JSON.stringify(v)), ys = (y.r as unknown[]).map((v) => JSON.stringify(v)), less = xs.filter((v) => !ys.includes(v)), more = ys.filter((v) => !xs.includes(v));
            if (less.length) note("loss", `enabled lacks ${less[0]} in ${JSON.stringify(a[0])}`); else note(more.length || xs.length < ys.length ? "cost" : "other", more.length ? `enabled has ${more[0]} in ${JSON.stringify(a[0])}` : "enabled has another order or number");
          } else {
            const [p, q] = [x.r, y.r] as (Step.StepResult | undefined)[];
            // the same step, and a waiting message is kept in another form
            const form = m === "step" && p?.k === "ok" && q?.k === "ok" && JSON.stringify([p.events, p.state.v, p.state.mon, p.state.goal, p.state.fb]) === JSON.stringify([q.events, q.state.v, q.state.mon, q.state.goal, q.state.fb]);
            note("other", `${form ? "the form of the state" : m} ${JSON.stringify(m === "step" ? a[1] : a[0])?.slice(0, 120)}: ${diff(X ?? "", Y ?? "")}`);
          }
        }
        if (x.e) throw x.e;
        return x.r;
      } finally { run.on = -1; depth--; }
    };
    try { for (const k of ks) { at = `${cases[k].gate}, ${cases[k].name}`; run.n = 0; run.most = 100 * reach[k].n + 1_000_000; try { cases[k].f(); } catch { /* the class is of what was seen before */ } if (found === "loss") break; } } finally { for (const [m, f] of was) proto[m] = f; run.on = -1; }
    return { found, where };
  };
  const diff = (x: string, y: string): string => { let k = 0; while (k < x.length && x[k] === y[k]) k++; return `${x.slice(Math.max(0, k - 30), k + 60)} | ${y.slice(Math.max(0, k - 30), k + 60)}`; };

  // ---------------------------------------------------------------- the mutants
  const end = TIMES * run.long, endCalls = TIMES * run.longCalls; // (one step of a mutant that asks more has no end)
  const reasons = new Map(BROKER_ACCEPTED.flatMap((x) => x.names.map((n) => [n, x] as const))), by = new Map<string, number>(), left = new Map<string, number>();
  if (part === 1 && only === undefined && !files) for (const n of reasons.keys()) if (!own.some((i) => mutants[i].name === n)) { bad++; console.log(`  IN THE LIST, and not run: ${n}`); }
  for (const n of twice(BROKER_ACCEPTED)) { bad++; console.log(`  TWICE IN THE LIST: ${n}`); }
  if (!mine.length && !files) { bad++; console.log("  no mutant is run: nothing here says that one is caught"); }
  const add = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const i of mine) {
    judged(mutants[i].name);
    const { name, line } = mutants[i], known = reasons.get(name), ks = order.filter((k) => reach[k].hit[i] && reach[k].n <= LONG && (!gates || gates.includes(cases[k].gate)));
    let gate = "", why = "";
    fs.writeSync(2, `> ${line} ${name}\n`); // (before it runs: when a mutant ends the process, this is its name)
    // (a mutant that runs past the limit of asks is run on, on every case that reaches it, the short ones first, for a gate that says what is wrong. The limit is no verdict, and neither is that of the states of a
    // search: with no such gate the mutant is open, or in the list, and what the limit stopped is told. No case is left out, so whether a gate catches it does not turn on the order)
    let past = "", stopped = 0, endless = "";
    run.end = end; run.endCalls = endCalls;
    const long: number[] = [];
    if (!args.includes("--class")) for (const k of (function* () { yield* ks; if (!endless) yield* long; })()) {
      if (past && reach[k].n > SHORT && !long.includes(k)) { long.push(k); continue; } // (the short ones first: most mutants that run long are caught there)
      run.on = i; run.n = 0; run.most = 10 * reach[k].n + 100_000 + 2 * end; run.endless = ""; // (and what a step without an end needs to show it)
      let w: string | null, crash = false;
      try { w = cases[k].f(); } catch (e) { w = String((e as Error).message ?? e); crash = true; }
      if (run.n > run.most || run.endless || w?.includes("(limit.state_budget)")) { past ||= `${cases[k].gate}, ${cases[k].name}`; stopped++; if (run.endless) endless ||= `${cases[k].gate}, ${cases[k].name}: ${run.endless}`; }
      else if (w) { gate = crash ? "crash" : cases[k].gate; why = `${crash ? `${cases[k].gate}, ` : ""}${cases[k].name}: ${w}`; }
      run.on = -1;
      if (gate) break;
    }
    if (endless && !gate) { gate = "one step does not end"; why = `${endless}, past ${end} asked in it, or ${endCalls} calls (the most in the source: ${end / TIMES}, ${endCalls / TIMES})`; }
    run.end = run.endCalls = Infinity;
    const look = () => { let asked = 0; return looked(i, ks.slice().sort((x, y) => place.get(x)! - place.get(y)!).filter((k, n) => (asked += reach[k].n) <= LOOK || n < 3)); };
    if (gate) {
      add(by, gate);
      if (verbose) console.log(`  caught ${line} ${name} | ${gate}: ${why.slice(0, 160)}`);
      if (known) { bad++; console.log(`  CAUGHT NOW, and still in the list: ${name}`); }
      continue;
    }
    const { found, where } = look(), limits = past && `, ${stopped} of them stopped at the limit (${past})`;
    add(left, `${found}${known ? ", in the list" : ""}${past && ", past the limit"}`);
    if (known?.class === found) { if (verbose || past) console.log(`  known ${line} ${name} | ${found}${known.proof ? `, ${known.proof}` : ""}${past && ` | ${ks.length} cases${limits}`}: ${known.why}`); continue; }
    bad++;
    console.log(`  ${known ? `ANOTHER CLASS than ${known.class}, ` : ""}${found.toUpperCase()} ${line} ${name} | ${ks.length} cases${limits}${where && `, ${where}`}`);
  }
  const text = (m: Map<string, number>) => [...m].map(([k, n]) => `${k} ${n}`).join(", ") || "none";
  console.log(`caught: ${text(by)}; not caught: ${text(left)} (${minutes()})`);
} finally { close(); }
if (opt("--joined")) { console.log(bad ? "the two sweeps together FAILED" : "the two sweeps together PASSED: each mutant that is reached has a verdict of one of them"); process.exit(bad ? 1 : 0); }
console.log(bad ? `the sweep FAILED: ${bad} line(s) above` : "the sweep PASSED: every mutant that is run is caught, or in the list with its reason");
process.exit(bad ? 1 : 0);
