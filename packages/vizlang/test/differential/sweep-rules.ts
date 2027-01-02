// The sweep of the second writing of the rules (docs/design/item9-proof.md, 11.1): is a wrong step function seen by
// frontend-rules.ts? Not in npm test: it takes minutes. It writes one copy of src/run/step.ts that has every mutant of a
// fixed set of operators, each behind a switch, and runs the searches of the reference, held to the rules, on the programs
// of run-timed.ts --frontend that reach its place, one mutant at a time, until a rule (or a crash) stops one.
//
//   tsx packages/vizlang/test/differential/sweep-rules.ts [--count N] [--part K/N] [--only TEXT] [--skip FILE] [--states N] [--judged FILE] [--unreached] [--verbose]
// (--only: the mutants with TEXT in their name; --skip: not those that FILE names, one on each line; two processes take
// --part 1/2 and --part 2/2)
//
// The operators are those of sweep-mutants.ts. A
// place no program reaches is counted, and its mutants are not run ("not reached": also a condition that has one value in
// every program, so that its mutant is the source); nor are those of COPIES, the functions that copy a
// state or freeze it, which test/share.ts and test/clone.ts compare with a plain copy (the rules hold only that no step
// changes its state; 11.1 has the reason of each).
//
// A mutant that runs past ten times what the source asks is run on, for a rule that says what is wrong; the limit is no verdict. With no such rule its steps are counted, each by itself: one that asks
// more than a hundred times the most that a step of the source asks on any program here has no end, and the mutant is caught ("one step does not end"). Else it is open, as any other.
//
// A mutant that nothing stops is listed as one of two. "a gap": on some program its search is another one (another list of
// actions, another answer on a state, or another step), and no rule says so. "no effect": every search is the same, step
// by step, so the mutant is equivalent to the source on these programs. A name in ACCEPTED (sweep-accepted.ts) has its
// reason there: a proof that it is equivalent for every program that the rules read, or what is not held. The run fails on
// a mutant that is not in it, on a name of it that is caught now, on one that no program reaches, on a proof whose mutant
// has another search on some program (unless the reason is that only names differ: `renames`), when no mutant is run, and
// when the numbers of 11.1 are not those of the run.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Inspect, referenceTimed as Reference } from "./regions.js";
import type { rulesOf as Rules } from "./frontend-rules.js";
import type { PROGRAMS as Programs, generateFrontend as Generate } from "./generate-frontend.js";
import { ACCEPTED, twice } from "./sweep-accepted.js";
import { counted, TIMES, workshop } from "./sweep-mutants.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 95), maxStates = Number(opt("--states") ?? 1_000), verbose = args.includes("--verbose"), only = opt("--only");
const skip = new Set(opt("--skip") ? fs.readFileSync(opt("--skip")!, "utf8").split(/\r?\n/) : []);
const [part, parts] = (opt("--part") ?? "1/1").split("/").map(Number);
if (![count, maxStates, part, parts].every((n) => Number.isInteger(n) && n >= 1) || part > parts) { console.log("the sweep FAILED: a count or a part it cannot take"); process.exit(1); }
/** `--judged FILE`: the names of the mutants that this sweep gave a verdict, one on each line (sweep-broker.ts --joined reads them) */
const judged = (name: string) => { if (opt("--judged")) fs.appendFileSync(opt("--judged")!, `${name}\n`); };
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// ---------------------------------------------------------------- the runs
const { mutants, run, at, close } = workshop(["test/differential"]);
let bad = 0;
const t0 = Date.now();
try {
  const { referenceTimed } = await at("test/differential/regions.ts") as { referenceTimed: typeof Reference }, { rulesOf, BACKEND_RANDOM } = await at("test/differential/frontend-rules.ts") as { rulesOf: typeof Rules; BACKEND_RANDOM: string[] };
  const { PROGRAMS, generateFrontend } = await at("test/differential/generate-frontend.ts") as { PROGRAMS: typeof Programs; generateFrontend: typeof Generate };
  counted((await at("src/run/step.ts") as typeof import("../../src/run/step.js")).Semantics.prototype, run);
  Error.stackTraceLimit = 0;
  const programs = [...PROGRAMS.map((p) => ({ ...p })), ...Array.from({ length: count }, (_, k) => ({ what: `seed ${k + 1}`, ...generateFrontend(k + 1) }))];
  /** one search with the rules: why it stopped, or "", and with `print` a print of all that the step function said; with
   *  "names", each thing said is printed beside the state it is of, and the identities and opaque values of the two are
   *  numbered as they come, so that two prints are equal when only these names differ */
  const search = (p: { service: string; component: string }, print: boolean | "names", cells?: Set<string>): { why: string; print: string } => {
    const h = crypto.createHash("sha1");
    const say = (...x: unknown[]) => {
      if (!print) return;
      const names = new Map<string, number>(), text = JSON.stringify(x);
      h.update(print === true ? text : text.replace(/"id":\d+|#\d+/g, (n) => { if (!names.has(n)) names.set(n, names.size); return `${n[0]}${names.get(n)}`; }));
    };
    const of = (s: unknown) => (print === "names" ? [s] : []);
    const inspect: Inspect = (service, first, domain, component, impl) => {
      const rules = rulesOf(p.service, service, first, domain, component, impl, cells);
      say(first);
      return {
        named: (types) => { say(types); return rules.named(types); },
        checked: (s, said) => { say(...of(s), said); return rules.checked(s, said); },
        bounds: (s, i, a) => { say(...of(s), i.map((x) => [x.h, x.b]), a); return rules.bounds(s, i, a); },
        listed: (s, as) => { say(...of(s), as); return rules.listed(s, as); },
        overdue: (s, w, said) => { say(...of(s), said); return rules.overdue(s, w, said); },
        stepped: (s, a, r, t) => {
          say(...of(s), ...of(a), r);
          return rules.stepped(s, a, r, t);
        },
      };
    };
    run.n = 0;
    try {
      const r = referenceTimed(p.service, p.component, { maxStates, inspect });
      say(r);
      if (r.result === "error") throw new Error(r.message);
      if (r.result !== "proved") say(referenceTimed(p.service, p.component, { maxStates: 10 * maxStates, inspect, narrow: { width: 12, depth: 8 }, target: { kind: "none" } }));
    } catch (e) { return { why: (e as Error).message || String(e), print: "" }; }
    return { why: "", print: h.digest("hex") };
  };
  /** the print of a program up to its names, without a mutant: made when a mutant that only renames asks for it */
  const named = new Map<number, string>();
  const cells = new Set<string>();
  const start = performance.now();
  const reach = programs.map((p, k) => {
    run.hit.fill(0);
    run.most = Infinity;
    const { why, print } = search(p, true, k < PROGRAMS.length ? undefined : cells);
    if (why) throw new Error(`${p.what}: ${why}`);
    return { print, hit: run.hit.slice(), n: run.n };
  });
  const pass = performance.now() - start, end = TIMES * run.long, endCalls = TIMES * run.longCalls;
  // the searches that ask least first: most mutants are seen in the first one that reaches them (counted, and not timed: the same order on each machine)
  const order = programs.map((_, k) => k).sort((x, y) => reach[x].n - reach[y].n || x - y);
  const reached = mutants.map((_, i) => i).filter((i) => reach.some((r) => r.hit[i]));
  const mine = reached.filter((i, k) => k % parts === part - 1 && (only === undefined || mutants[i].name.includes(only)) && !skip.has(mutants[i].name));
  console.log(`${mutants.length} mutants, ${reached.length} in a place that ${programs.length} programs reach (one pass ~${(pass / 1000).toFixed(1)} s); ${mine.length} are run here`);
  if (args.includes("--unreached")) for (const [i, m] of mutants.entries()) if (!reach.some((r) => r.hit[i])) console.log(`  not reached ${m.line} ${m.name}`);
  // 11.1 of the design gives the numbers of a run with no options: each one is counted here
  if (count === 95 && maxStates === 1_000) {
    const listed = (kind: "proof" | "open") => ACCEPTED.reduce((n, x) => n + (kind in x ? x.names.length : 0), 0);
    const says = `As of this version it makes ${mutants.length} mutants, and ${reached.length} are in a place that a program reaches: all are caught but ${listed("proof")} that have a proof and ${listed("open")} that are not held.`;
    if (!fs.readFileSync(path.join(pkgDir, "..", "..", "docs", "design", "item9-proof.md"), "utf8").replace(/\s+/g, " ").includes(says)) { bad++; console.log(`  11.1 of docs/design/item9-proof.md does not say: ${says}`); }
  }
  // (the random programs alone, with these budgets, have the faults on the way to a backend)
  const missed = count >= 95 ? BACKEND_RANDOM.filter((c) => !cells.has(c)) : [];
  if (missed.length) { bad++; console.log(`  no random program has these faults on a backend's port: ${missed.join("; ")}`); }
  const tally = { limit: 0, rule: 0, crash: 0, endless: 0, gap: 0, none: 0, proof: 0, open: 0 };
  const reasons = new Map(ACCEPTED.flatMap((x) => x.names.map((n) => [n, "proof" in x ? { kind: "proof" as const, why: x.proof, renames: x.renames } : { kind: "open" as const, why: x.open }] as const)));
  // a name of the list that is no mutant, or whose place no program reaches, has no reason to be there
  if (part === 1) for (const n of reasons.keys()) if (!reached.some((i) => mutants[i].name === n)) { bad++; console.log(`  IN THE LIST, and not run: ${n}`); }
  for (const n of twice(ACCEPTED)) { bad++; console.log(`  TWICE IN THE LIST: ${n}`); }
  if (!mine.length) { bad++; console.log("  no mutant is run: nothing here says that one is caught"); }
  for (const i of mine) {
    const { name, line } = mutants[i], known = reasons.get(name), renames = known?.kind === "proof" && known.renames, seeds = order.filter((k) => reach[k].hit[i]);
    run.on = i;
    let why = "", by = "", differs = "", past = "", endless = "";
    run.end = end; run.endCalls = endCalls;
    for (const k of seeds) {
      run.most = 10 * reach[k].n + 100_000 + 2 * end; run.endless = ""; // (and what a step without an end needs to show it)
      const r = search(programs[k], !differs && (renames ? "names" : true));
      // (the limit is no verdict: the mutant is run on, for a rule that says what is wrong)
      if (run.n > run.most || run.endless) { past ||= programs[k].what; if (run.endless) endless ||= `${programs[k].what}: one step does not end: ${run.endless}`; continue; }
      if (r.why) { why = r.why; by = programs[k].what; break; }
      if (differs) continue;
      if (renames && !named.has(k)) { run.on = -1; named.set(k, search(programs[k], "names").print); run.on = i; }
      if (r.print !== (renames ? named.get(k) : reach[k].print)) differs = programs[k].what;
    }
    if (endless && !why) {
      run.on = -1; run.end = run.endCalls = Infinity; tally.endless++; judged(name);
      if (verbose) console.log(`  caught ${line} ${name} | ${endless}, past ${end} asked in it, or ${endCalls} calls (the most in the source: ${end / TIMES}, ${endCalls / TIMES})`);
      if (known) { bad++; console.log(`  CAUGHT NOW, and still in the list: ${name}`); }
      continue;
    }
    run.on = -1; run.end = run.endCalls = Infinity;
    judged(name);
    if (why) {
      tally[why.includes("a rule of the design is broken") ? "rule" : "crash"]++;
      if (verbose) console.log(`  caught ${line} ${name} | ${by}: ${why.slice(0, 160)}`);
      if (reasons.has(name)) { bad++; console.log(`  CAUGHT NOW, and still in the list: ${name}`); }
      continue;
    }
    if (past) { tally.limit++; console.log(`  no rule, and the limit on ${past}: ${line} ${name}`); differs ||= past; }
    // a proof says that the search is the same one (`renames`: up to the names in it): it is false when a program's is another
    if (known?.kind === "proof" && differs) { bad++; console.log(`  THE PROOF IS FALSE: ${name}: another search on ${differs}, and the list says: ${known.why}`); }
    tally[known ? known.kind : differs ? "gap" : "none"]++;
    if (known) { if (verbose) console.log(`  known ${line} ${name} | ${known.kind}: ${known.why}`); continue; }
    bad++;
    console.log(`  ${differs ? "A GAP" : "NO EFFECT"} ${line} ${name}${differs ? ` | ${differs}` : ` (${seeds.length} programs)`}`);
  }
  console.log(`caught by a rule: ${tally.rule}; by a crash of the search: ${tally.crash}; a step does not end: ${tally.endless}; in the list, with a proof: ${tally.proof}, as not held: ${tally.open}; a gap: ${tally.gap}; stopped at the limit and seen by no rule: ${tally.limit}; no effect: ${tally.none} (~${((Date.now() - t0) / 60_000).toFixed(1)} min)`);
} finally { close(); }
console.log(bad ? `the sweep FAILED: ${bad} line(s) above, of a mutant with no rule and no reason, a list that is not right, or a number of 11.1` : "the sweep PASSED: every mutant that is run is caught, or in the list with its reason");
process.exit(bad ? 1 : 0);
