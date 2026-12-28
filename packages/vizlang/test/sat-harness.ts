// The harness of the solver (scripts/sat; docs/design/0.3-m0-solver.md, 6.2 and 6.4), without programs of others: that it
// finds each sort of defect, says which it is, and makes the problem small. A harness that sees nothing would pass every
// solver, so each check of it has a solver, or a stand-in for another program, that only this check finds.
//   tsx test/sat-harness.ts
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formulas, loadText, main as baselineMain, middle, type Parts, summarize, table, unrolled, type Row } from "../../../scripts/sat/baseline.js";
import { edit, examine, noCounts, shownNothing, type Counts, type Kind, type Options } from "../../../scripts/sat/check.js";
import { differential, files, main as differentialMain, part } from "../../../scripts/sat/differential.js";
import { bmc, counter, explicit, gate, queue, randomModel, ring, shiftPair } from "../../../scripts/sat/families.js";
import { differs, instances, main as instancesMain, parseList } from "../../../scripts/sat/instances.js";
import { certificates, main as modelsMain, properties, reached, readers } from "../../../scripts/sat/models.js";
import { asOne, plain, readProblem, writeProblem, type Problem } from "../../../scripts/sat/problem.js";
import { minimize, reduce } from "../../../scripts/sat/reduce.js";
import { type Ask, stoppable, type Stoppable } from "../../../scripts/sat/session.js";
import { built, cadical, minisat, ours, run, subjectOf, type External, type Run, type Session, type Subject, type Verified } from "../../../scripts/sat/solvers.js";
import { parseAiger, writeAiger } from "../src/aig/aiger.js";
import { evaluate, valueOf } from "../src/aig/graph.js";
import { aigOf } from "../src/aig/model.js";
import { CdclSolver } from "../src/sat/solver.js";
import type { Answer, Budget } from "../src/sat/types.js";
import { random } from "./sat-cnf.js";
import { checks } from "./sat-lib.js";

const { line, end } = checks();
// (the real path: on macOS the folder is behind a link, and a process that has gone into it is told the real one)
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "viz-harness-")));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const problems = gate();
// a script as a process, on a folder without a file; it is looked at with the other command lines
const SCRIPTS = fileURLToPath(new URL("../../../scripts/sat", import.meta.url));
fs.mkdirSync(path.join(dir, "nothing"));
const started = run([process.execPath, ...process.execArgv, path.join(SCRIPTS, "differential.ts"), "--files", "nothing", "--out", "nothing"], dir, 60);

console.log("[the problems]");
{
  const wrong = [counter(3, 5), counter(4, 9), shiftPair(3, false), shiftPair(3, true), ring(4, false), ring(4, true), queue(1, false), queue(1, true)].filter((m) => explicit(m.model, 11).some((b, k) => b !== m.badAt(k)));
  line(wrong.length === 0, `the structured models are bad at the steps that they say, by a search of their states${wrong.map((m) => `; not ${m.name}`).join("")}`);
  const changed = problems.filter((p) => JSON.stringify(readProblem(new TextEncoder().encode(writeProblem(p)), "")) !== JSON.stringify(p));
  line(changed.length === 0, `${problems.length} problems are the same after they are written and read${changed.length ? `; not ${changed[0]!.name}` : ""}`);
  const most = { ...plain("most", 2 ** 30 - 1, [[2 ** 30 - 1]]) };
  line(((): boolean => { try { return JSON.stringify(readProblem(new TextEncoder().encode(writeProblem(most)), "")) === JSON.stringify(most); } catch { return false; } })(), "and so is one with the largest variable of DIMACS");
  const bad = ["1 0\np inccnf\n", "p inccnf\n1 2\n", "p inccnf\n1 0 2 0\n", "p inccnf\n1 x 0\n", "p inccnf\np inccnf\n", "p inccnf\nc known yes\n", "c variables x\np inccnf\n1 0\na 0\n", "c variables\np inccnf\n1 0\na 0\n", "c variables 1.5\np inccnf\n1 0\na 0\n", "p cnf 1 2\n1 0\n", "p inccnf\n9007199254740993 0\na 0\n", "p inccnf\n1073741824 0\na 0\n", "p inccnf\n1 0\na -1073741824 0\n", "c variables 1073741824\np inccnf\na 0\n"], taken = bad.filter((t) => { try { readProblem(new TextEncoder().encode(t), "x"); return true; } catch { return false; } });
  line(taken.length === 0, `${bad.length} malformed files are refused${taken.length ? `; not ${JSON.stringify(taken[0])}` : ""}`);
}
{
  const counts = noCounts(), found = [];
  for (const p of problems) { const f = await examine(p, ours, {}, counts); if (f) found.push(`${p.name}: ${f.kind}, ${f.detail}`); }
  line(found.length === 0 && ours.incremental && counts.sat > 80 && counts.unsat > 100 && counts.unknown === 0 && counts.proofs === counts.unsat, `the solver is right on them: ${counts.queries} queries with assumptions, ${counts.sat} sat with a model, ${counts.unsat} unsat with a core and a proof${found.length ? `; ${found[0]}` : ""}`);
}

{
  // one that takes no assumptions is asked from the start each time, and its core is all of them
  class Plain {
    private readonly s: CdclSolver;
    constructor(o?: { proof?: boolean }) { this.s = new CdclSolver(o); }
    newVar(): number { return this.s.newVar(); }
    addClause(c: readonly number[]): void { this.s.addClause(c); }
    solve(a: readonly number[] = [], b?: Budget): Answer { if (a.length > 0) throw new Error("no assumptions"); return this.s.solve([], b); }
    value(l: number): boolean | undefined { return this.s.value(l); }
    stats(): ReturnType<Session["stats"]> { return this.s.stats(); }
    takeProof(): Int32Array { return this.s.takeProof(); }
  }
  const s = subjectOf({ CdclSolver: Plain, solveWithProof: ours.prove }, "plain"), counts = noCounts(), found: string[] = [];
  for (const p of problems.slice(13, 30)) { const f = await examine(p, s, {}, counts); if (f) found.push(`${p.name}: ${f.kind}, ${f.detail}`); }
  line(found.length === 0 && !s.incremental && counts.sat > 10 && counts.unsat > 30, `so is one that takes no assumptions, a new one for each query: ${counts.queries} queries${found.length ? `; ${found[0]}` : ""}`);
}

console.log("[solvers with a defect]");
/** the solver with some of its methods replaced */
function faulty(name: string, change: (make: () => CdclSolver) => Partial<Session>, prove: Subject["prove"] = ours.prove): Subject {
  return { name, incremental: true, prove, newSolver: () => {
    const s = new CdclSolver(), own: Session = { newVar: () => s.newVar(), addClause: (c) => s.addClause(c), solve: (a, b) => s.solve(a, b), value: (l) => s.value(l), core: () => s.core(), stats: () => s.stats() };
    return { ...own, ...change(() => s) };
  } };
}
let runs = 0, twice = 0;
interface Kept { reduction: string; reduced: { clauses: number } | null; problem: string; kind: string; arguments?: string[]; seen: { arguments: string[]; again: string; detail: string }; from?: string }
const kept = (folder: string): Kept => JSON.parse(fs.readFileSync(path.join(folder, "finding.json"), "utf8")) as Kept;
const FAULTY: [Subject, Kind, clauses: number][] = [
  [faulty("\"unsat\" is \"sat\"", (s) => ({ solve: (a, b) => (s().solve(a, b) === "unknown" ? "unknown" : "sat") })), "model", 2],
  [faulty("a variable has the other value", (s) => ({ value: (l) => { const v = s().value(l); return Math.abs(l) === 3 && v !== undefined ? !v : v; } })), "model", 2],
  [faulty("a variable has no value", (s) => ({ value: (l) => (Math.abs(l) === 2 ? undefined : s().value(l)) })), "model", 1],
  [faulty("the last assumption is lost", (s) => ({ solve: (a, b) => s().solve(a?.slice(0, -1), b) })), "model", 0],
  [faulty("a clause after the first query is lost", (s) => { let asked = 0, n = 0; return { solve: (a, b) => { asked++; return s().solve(a, b); }, addClause: (c) => { if (asked === 0 || n++ !== 1) s().addClause(c); } }; }), "model", 2],
  [faulty("\"sat\" is \"unsat\" at the third query", (s) => { let n = 0; return { solve: (a, b) => { const r = s().solve(a, b); return ++n === 3 ? "unsat" : r; }, core: () => { try { return s().core(); } catch { return []; } } }; }), "core", 1],
  [faulty("a core without its first literal", (s) => ({ core: () => s().core().slice(1) })), "core", 1],
  [faulty("a core with a literal more", (s) => ({ core: () => [...s().core(), 77] })), "core", 1],
  [faulty("a core with a literal twice", (s) => ({ core: () => s().core().flatMap((l) => [l, l]) })), "core", 1],
  [faulty("no proof", () => ({}), (c) => { const r = ours.prove(c); return r.result === "unsat" ? { ...r, proof: new Int32Array(0) } : r; }), "proof", 2],
  [faulty("a proof without its last hint", () => ({}), (c) => { const r = ours.prove(c); return r.result === "unsat" ? { ...r, proof: Int32Array.of(...r.proof.slice(0, -2), 0) } : r; }), "proof", 2],
  [faulty("no answer to the clauses with the core", () => ({}), () => ({ result: "unknown" })), "proof", 1],
  [faulty("an exception at a clause of three literals after a query", (s) => { let asked = false; return { solve: (a, b) => { asked = true; return s().solve(a, b); }, addClause: (c) => { if (asked && c.length === 3) throw new RangeError("full"); s().addClause(c); } }; }), "throws", 1],
  [faulty("another word for an answer", (s) => ({ solve: (a?: readonly number[], b?: Budget) => (s().solve(a, b) === "sat" ? "yes" : "unsat") as Answer })), "throws", 0],
  [faulty("a new solver with a wrong model", () => ({}), (c) => { const r = ours.prove(c); return r.result === "unsat" ? { result: "sat", model: new Int8Array(200).fill(1) } : r; }), "model", 2],
  [faulty("an exception in each second solver", () => { const second = twice++ % 2 === 1; return second ? { stats: () => { throw new RangeError("full"); } } : {}; }), "repeat", 0],
  [faulty("no answer, without a limit", () => ({ solve: () => "unknown" })), "unknown", 0],
  [faulty("other statistics at each run", (s) => { const n = runs++; return { stats: () => ({ ...s().stats(), ticks: n }) }; }), "repeat", 0],
];
{
  // with a budget: the same answers, an "unknown" is counted, and so is an "unsat" that is not proved again
  const c = noCounts(), d = noCounts(), e = noCounts(), hard = problems.filter((p) => p.name.startsWith("pigeonhole 5")), slow: Subject = { ...ours, prove: () => ({ result: "unknown" }) };
  const found = [];
  for (const p of problems) found.push(await examine(p, ours, { budget: { conflicts: 1000 } }, c));
  for (const p of hard) found.push(await examine(p, ours, { budget: { conflicts: 1 } }, d), await examine(p, slow, { budget: { conflicts: 1000 } }, e));
  line(found.every((f) => f === null) && c.unknown === 0 && c.unproved === 0 && c.proofs === c.unsat && c.sat + c.unsat === 255 && d.unknown === 1 && e.unproved === 1 && e.proofs === 0, "with a budget the answers are the same; one that it does not reach, or an \"unsat\" that it does not prove again, is counted and is no finding");
}
let folders = 0;
/** The results of `f`, four at a time: what waits for programs, each in a folder of its own. */
async function each<T, U>(list: readonly T[], f: (x: T, dir: string) => Promise<U>): Promise<U[]> {
  const out: U[] = [];
  let next = 0;
  await Promise.all([0, 1, 2, 3].map(async () => { while (next < list.length) { const i = next++, at = path.join(dir, `p${folders++}`); fs.mkdirSync(at); out[i] = await f(list[i]!, at); } }));
  return out;
}
const silent = { log: (): void => {} };
{
  const wrong: string[] = [];
  let tests = 0, most = 0, before = 0, others = 0;
  for (const [i, [s, kind, clauses]] of FAULTY.entries()) {
    // every problem is examined; the first on which it fails, with the next, goes through the whole harness
    const kinds: (Kind | null)[] = [];
    for (const p of problems) kinds.push((await examine(p, s))?.kind ?? null);
    const at = kinds.findIndex((k) => k !== null), r = await differential(problems.slice(Math.max(at, 0), at + 2), s, path.join(dir, `f${i}`), {}, { ...silent, reductions: 1 }), first = r.findings[0];
    if (!first || kinds.some((k) => k !== null && k !== kind) || first.finding.kind !== kind) { wrong.push(`${s.name}: ${first ? kinds.join() : "not found"}`); continue; }
    if (r.findings[1]) { others++; if (!/^none: enough/.test(kept(r.findings[1].folder).reduction)) wrong.push(`${s.name}: a second finding`); }
    const json = JSON.parse(fs.readFileSync(path.join(first.folder, "finding.json"), "utf8")) as { reduced: { query: number; clauses: number; tests: number }; reduction: string; seen: { query: number; clauses: number } };
    const read = (f: string): Problem => readProblem(fs.readFileSync(path.join(first.folder, f)), "x"), small = read("reduced.icnf"), again = await examine(small, s), whole = problems.find((p) => p.name === first.name)!;
    tests += json.reduced.tests; most = Math.max(most, small.clauses.length); before += json.seen.clauses;
    if (json.reduction !== "nothing more can go" || small.clauses.length > clauses) wrong.push(`${s.name}: reduced to ${small.clauses.length} clauses, ${json.reduction}`);
    if (again?.kind !== kind) wrong.push(`${s.name}: the file does not show it again`);
    // its variables are 1 to n, unless the defect is one of a certain variable
    const used = new Set([...small.clauses, ...small.queries.map((q) => q.assumptions)].flat().map(Math.abs)).size;
    if (small.variables !== used && !s.name.startsWith("a variable has")) wrong.push(`${s.name}: ${small.variables} variables, and ${used} are used`);
    // the files: the problem as it was, and the failing query of each, with its assumptions, for another solver
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    if (!same(read("original.icnf"), whole) || json.seen.query !== first.finding.query || !same(read("query.cnf").clauses, asOne(whole, whole.queries[json.seen.query]!)) || !same(read("reduced.cnf").clauses, asOne(small, small.queries[json.reduced.query]!))) wrong.push(`${s.name}: the files are not the problem and its query`);
  }
  line(wrong.length === 0 && others > 5, `${FAULTY.length} solvers with a defect, each found and called what it is; the first problem of each is reduced, from ${before} clauses in all to at most ${most} each in ${tests} tests, and its file shows the defect again${wrong.length ? `; ${wrong.join("; ")}` : ""}`);
}

console.log("[what was seen is kept]");
/** the first formula is satisfiable, the second not */
const sat = plain("sat", 2, [[1, 2], [-1]], "sat"), unsat = plain("unsat", 2, [[1, 2], [1], [-1]], "unsat");
{
  const wrong: string[] = [], said: string[] = [], tell = { log: (l: string): void => { said.push(l); } };
  // a defect that is there once only
  let n = 0;
  const once = faulty("once", (s) => { const k = n++; return k === 1 ? { stats: () => ({ ...s().stats(), conflicts: 77 }) } : {}; }), a = path.join(dir, "once"), r = await differential([sat, unsat, sat], once, a, {}, tell), one = r.findings[0] && kept(r.findings[0].folder);
  if (r.findings.length !== 1 || r.findings[0]!.finding.kind !== "repeat" || r.counts.problems !== 3 || !one || !/^none: it was not seen again/.test(one.reduction) || one.reduced !== null || !said.some((l) => l.startsWith("FINDING repeat: sat"))) wrong.push(`once: ${JSON.stringify([r.findings, one, said])}`);
  // one that goes away while it is reduced, after 12 solvers
  n = 0;
  const some = faulty("some time", (s) => (n++ < 12 ? { value: (l) => { const v = s().value(l); return v === undefined ? v : !v; } } : {})), t = await differential([sat], some, path.join(dir, "some"), {}, silent), two = kept(t.findings[0]!.folder);
  if (two.kind !== "model" || !two.reduced || !two.reduction.includes("examined once more, it shows nothing") || !fs.existsSync(path.join(t.findings[0]!.folder, "reduced.icnf"))) wrong.push(`some time: ${JSON.stringify(two)}`);
  // when the reduction begins, the finding is on the disk, whole; and the problem that is running is there while it runs
  n = 0;
  let before: unknown = null, running = "";
  const look = path.join(dir, "look"), looks = faulty("looks", (s) => {
    if (n === 0) running = fs.readFileSync(path.join(look, "running-1.icnf"), "utf8");
    if (n++ === 1) { const f = path.join(look, "1-model"); before = [kept(f).reduction, kept(f).problem, fs.readFileSync(path.join(f, "original.icnf"), "utf8") === writeProblem(sat), fs.existsSync(path.join(f, "query.cnf"))]; }
    return { value: (l) => { const v = s().value(l); return v === undefined ? v : !v; } };
  });
  await differential([sat], looks, look, {}, silent);
  if (JSON.stringify(before) !== JSON.stringify(["not ended", "sat", true, true])) wrong.push(`before the reduction: ${JSON.stringify(before)}`);
  if (running !== writeProblem(sat) || fs.existsSync(path.join(look, "running-1.icnf"))) wrong.push("the running problem");
  // two runs in one folder: each has its own files
  await differential([unsat, { ...sat, name: "other" }], looks, look, {}, silent);
  const names = fs.readdirSync(look).sort().map((f) => `${f}: ${kept(path.join(look, f)).problem}`).join(", ");
  if (names !== "1-model: sat, 2-model: other") wrong.push(`two runs: ${names}`);
  // a problem without a query, on which the solver fails
  const none = await differential([{ ...sat, queries: [] }], faulty("no variable", () => ({ newVar: () => { throw new Error("none"); } })), path.join(dir, "none"), {}, silent);
  if (none.findings[0]?.finding.kind !== "throws") wrong.push("a problem without a query");
  line(wrong.length === 0, `a defect that is seen once, one that goes away while it is reduced, and one in a problem without a query are findings, written whole before the reduction begins; two runs in a folder have each its own${wrong.length ? `; not so: ${wrong.join("; ")}` : ""}`);

  const edits = random(9), proof = Int32Array.of(1, 4, 0, 2, 3, 0), unchanged = Array.from({ length: 2000 }, () => edit(proof, edits)).filter((e) => e.join() === proof.join()).length, c = (x: Partial<Counts>): Counts => ({ ...noCounts(), problems: 2, queries: 3, sat: 1, unsat: 1, proofs: 1, shown: 2, ...x }), two_ = [cadical("x"), minisat("y")], v = { command: ["x"] };
  const nothing = [shownNothing(noCounts(), {}), shownNothing(c({ queries: 0 }), {}), shownNothing(c({ sat: 0, unsat: 0, unknown: 3 }), {}), shownNothing(c({ comparedWith: { CaDiCaL: 2 } }), { references: two_ }), shownNothing(c({ proofs: 0 }), { verified: v }), shownNothing(c({ verified: 1 }), { verified: v, edits: 2 }), shownNothing(c({ silent: 1 }), {}), shownNothing(c({ proofs: 0, sat: 0, shown: 0 }), {})], something = [shownNothing(c({}), {}), shownNothing(c({ comparedWith: { CaDiCaL: 2, MiniSat: 1 }, verified: 1, edited: 2 }), { references: two_, verified: v, edits: 2 }), shownNothing(c({ verified: 1 }), { verified: v, edits: 0 })];
  line(unchanged === 0 && nothing.every((x) => x !== null) && new Set(nothing).size === 8 && something.every((x) => x === null), `a run without a problem, a query, an answer or evidence for one, or with nothing compared with a solver that was given or with the verified checker, shows nothing; none of 2,000 edits of a proof is the proof${unchanged ? `; ${unchanged} are` : ""}`);
}

console.log("[the other programs]");
/** What is wrong with the speed report itself: the same limit for all, answers compared, models named. */
async function speedReport(): Promise<string[]> {
  const all: string[] = [], own = (how: string): External => ({ ...standIn(how), name: "ours", stops: false }), log = (): void => {}, tries = async (f: () => Promise<unknown>): Promise<unknown> => { try { return await f(); } catch (e) { return (e as Error).message.replace(/; run .*/, ""); } }, is = (what: string, got: unknown, want: unknown): void => { if (JSON.stringify(got) !== JSON.stringify(want)) all.push(`${what}: ${JSON.stringify(got)}`); };
  const answers = async (list: External[], seconds: number, p = sat): Promise<unknown> => tries(async () => Object.values((await formulas([p], list, fresh(), seconds, log))[0]!.times).map((t) => t.answer));
  // each in a folder of its own, since they mostly wait: at the same time. "slow" takes 1.2 s: ours is stopped, the other ends after the time
  let n = 0;
  const fresh = (): string => { const at = path.join(dir, `report${n++}`); fs.mkdirSync(at); return at; };
  const m = { name: "m", bytes: writeAiger({ model: counter(2, 2).model, text: new Uint8Array(0) }) }, big = { name: "big", bytes: writeAiger({ model: queue(1, true).model, text: new Uint8Array(0) }) }, clean = { name: "clean", bytes: writeAiger({ model: { ...counter(2, 2).model, bad: new Int32Array(0) }, text: new Uint8Array(0) }) };
  const asked: number[] = [], budgets: unknown[] = [], src = ["solver", "prove"].map((f) => new URL(`../src/sat/${f}.ts`, import.meta.url).href), thread = (): Stoppable => stoppable(src);
  // the solver of the package in its thread, closed at the end; and one that notes what it is asked
  const with_ = async <T>(s: Stoppable, f: (s: Stoppable) => Promise<T>): Promise<T> => { try { return await f(s); } finally { await s.close(); } }, notes = (s: Stoppable): Stoppable => ({ ...s, ask: (q, t) => { budgets.push([q.variables !== null, q.clauses.length, q.conflicts]); return s.ask(q, t); } });
  const cost = (how: string): Promise<unknown> => tries(async () => (await formulas([{ ...unsat, queries: [{ ...unsat.queries[0]!, known: null }] }], [own(how)], fresh(), 60, log))[0]!.proof);
  const [fails, printed, costs, answers2, malformed, rest, deep, after, within, differ, late, w, other] = await Promise.all([
    answers([standIn("prints, fails"), own("honest")], 60, unsat), answers([own("honest"), { ...standIn("prints, hangs"), stops: false }], 3), cost("costs"), cost("costs, another answer"), cost("costs, malformed"),
    with_(thread(), (s) => unrolled([m], 1, 1000, s, [{ ...standIn("slow"), args: (o) => { asked.push(o.seconds); return standIn("").args(o); } }], fresh(), 9, log)), with_(notes(thread()), (s) => unrolled([m], 4, 1000, s, [], fresh(), 60, log)),
    answers([own("slow"), standIn("slow")], 1), answers([own("honest"), standIn("honest")], 60), answers([own("honest"), { ...standIn("bare"), proves: false }], 60),
    answers([own("slow bare"), standIn("slow bare")].map((x) => ({ ...x, stops: true, proves: false })), 1),
    with_(thread(), (s) => unrolled([m, big, clean], 1, counter(2, 2).model.ands.length / 2, s, [{ ...standIn("slow"), stops: false }], fresh(), 0.4, log)),
    tries(() => with_(thread(), (s) => unrolled([m], 1, 1000, s, [{ ...standIn("bare sat"), proves: false }], fresh(), 60, log))),
  ]);
  is("printed, and failed", /^CaDiCaL said "unsat" and then failed/.test(String(fails)), true);
  is("printed, and stopped", printed, 'sat: CaDiCaL: "unsat", and the known answer: "sat"');
  is("the cost of a proof", costs, { off: 2, on: 3, check: 0.5, bytes: 10 });
  is("another answer with the proof", answers2, 'unsat: ours, with its proof: "sat", and ours: "unsat"');
  is("a proof that cannot be read", /^unsat: the proof of ours cannot be read/.test(String(malformed)), true);
  is("the rest of the time", [rest.models[0]!.solvers.CaDiCaL!.answered, asked[0], asked.length, asked.every(Number.isInteger), asked[1]! < 9], [2, 9, 2, true, true]);
  is("the steps that are bad, and the limit of ours", [deep.models[0]!.sat, budgets], [[0, 1, 2, 3, 4].filter((k) => counter(2, 2).badAt(k)).length, bmc(counter(2, 2), 4).queries.map((q, i, all) => [i === 0, q.clauses - (all[i - 1]?.clauses ?? 0), 200_000])]);
  is("after the time", after, ["unknown", "unknown"]);
  is("in the time", within, ["sat", "sat"]);
  is("others that differ", differ, 'sat: CaDiCaL: "unsat", and the known answer: "sat"');
  is("after the time, and wrong", late, 'sat: ours: "unsat", and the known answer: "sat"');
  is("models", [w.models.map((x) => [x.name, x.queries, x.solvers.ours!.answered, x.solvers.CaDiCaL!.answered]), w.left.map((x) => `${x.name}: ${x.why.split(" ")[0]}`)], [[["m", 2, 2, 0]], ["big: more", "clean: nothing"]]);
  is("an answer on a model that differs", other, 'm, step 0: CaDiCaL: "sat", and ours: "unsat"');
  return all;
}
/** What is wrong with the session that can be stopped: a query that does not end, the next one after it, what stays between two. */
async function sessions(): Promise<string[]> {
  const all: string[] = [], is = (what: string, got: unknown, want: unknown): void => { if (JSON.stringify(got) !== JSON.stringify(want)) all.push(`${what}: ${JSON.stringify(got)}`); }, at = path.join(dir, "session.mjs");
  // it counts its queries: "sat" to the first, "unsat" to the next, and to one that assumes 7 no end; 8 is an exception
  fs.writeFileSync(at, `export class CdclSolver { n = 0; c = 0; newVar() {} addClause() { this.c++; } core() { return []; } solve(a) { if (a[0] === 7) for (;;); if (a[0] === 8) throw new Error("no " + this.c); return this.n++ === 0 ? "sat" : "unsat"; } }\nexport const solveWithProof = null;\n`);
  const s = stoppable([pathToFileURL(at).href]), q = (x: Partial<Ask>): Ask => ({ variables: null, clauses: [[1]], assumptions: [], conflicts: 9, ...x }), ask = async (x: Partial<Ask>, seconds = 60): Promise<string> => { try { const r = await s.ask(q(x), seconds); return `${r.answer}${r.stopped ? ", stopped" : ""}`; } catch (e) { return /no \d/.exec((e as Error).message)?.[0] ?? String(e); } };
  // a stop that does not come must fail here, and not hold the test
  const start = performance.now(), end = setInterval(() => void s.close(), 20_000);
  try {
    is("what stays between queries", [await ask({ variables: 1 }), await ask({}), await ask({ variables: 1 }), await ask({})], ["sat", "unsat", "sat", "unsat"]);
    is("a query without an end, and the next problem", [await ask({ assumptions: [7] }, 0.5), await ask({ variables: 1 }), await ask({ clauses: [[1], [1]], assumptions: [8] }), await ask({ variables: 1 })], ["unknown, stopped", "sat", "no 3", "sat"]);
    is("the time", performance.now() - start < 30_000, true);
    // through the report: the queries before it count, and those after it are not asked; ours answers 0, the other 0 and 1
    const m = { name: "m", bytes: writeAiger({ model: counter(2, 2).model, text: new Uint8Array(0) }) }, hangs: Stoppable = { close: () => s.close(), ask: (x, t) => s.ask({ ...x, assumptions: x.variables === null ? [7] : [] }, t) }, folder = path.join(dir, "sessions");
    fs.mkdirSync(folder);
    const other = { ...standIn("bare"), proves: false }, sat0: Stoppable = { ...hangs, ask: async (x, t) => { const r = await hangs.ask(x, t); return { ...r, answer: r.answer === "sat" ? "unsat" : r.answer }; } };
    const w = (await unrolled([m], 1, 1000, sat0, [other], folder, 3, () => {})).models[0]!, both = w.common.CaDiCaL!;
    is("the report", [w.solvers.ours!.answered, w.solvers.ours!.times.map((x) => x !== null), w.solvers.ours!.seconds >= 3 && w.solvers.ours!.seconds < 4, w.solvers.CaDiCaL!.answered, both.queries, both.ours === w.solvers.ours!.times[0], both.its === w.solvers.CaDiCaL!.times[0]], [1, [true, false], true, 2, 1, true, true]);
    const shown = table({ format: 3, machine: { processor: "x", processors: 1, memoryGB: 1, system: "x", node: "x", load: "x" }, seconds: 4, solvers: ["ours", "C"], incremental: true, summary: [], formulas: [], left: [], models: [{ name: "m", depth: 1, queries: 3, sat: 1, clauses: 9, solvers: { ours: { answered: 2, seconds: 5, times: [1, null, 2] }, C: { answered: 2, seconds: 7, times: [3, 1, null] } }, common: { C: { queries: 1, ours: 1, its: 3 } } }] });
    is("the table", shown.split("\n").filter((l) => l.startsWith("|")), ["| model | depth | queries | sat | clauses | ours: answered | ours (s) | C: answered | C (s) | ours and C: both answered | ours (s) | C (s) |", "|---|---|---|---|---|---|---|---|---|---|---|---|", "| m | 1 | 3 | 1 | 9 | 2 | 5.00 | 2 | 7.00 | 1 | 1.00 | 3.00 |"]);
  } finally { clearInterval(end); await s.close(); }
  return all;
}
/** a stand-in for CaDiCaL that says what `how` is */
let standIn = (_how: string): External => cadical("absent"), report: Promise<string[]>, session: Promise<string[]>, whenever: Promise<string[]>;
{
  // stand-ins for a solver and for a verified checker: they read the file as the real ones do
  const script = path.join(dir, "solver.mjs");
  fs.writeFileSync(script, `import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
const how = process.argv[2], text = fs.readFileSync("query.cnf", "utf8"), lines = text.split("\\n").filter((l) => /^-?\\d/.test(l)).map((l) => l.trim().split(" ").map(Number).slice(0, -1));
const n = Number(/^p cnf (\\d+)/m.exec(text)[1]);
let model = null;
for (let x = 0; x < 2 ** n && !model; x++) if (lines.every((c) => c.some((l) => ((x >> (Math.abs(l) - 1)) & 1) === (l > 0 ? 1 : 0)))) model = Array.from({ length: n }, (_, i) => ((x >> i) & 1 ? i + 1 : -i - 1));
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), file = process.argv.at(-1);
if (how === "crash") process.exit(3);
if (how === "crash late") { wait(400); process.exit(3); }
if (how === "gives up") { wait(1000 * Number(process.argv[process.argv.indexOf("-t") + 1])); console.log("c UNKNOWN"); process.exit(0); }
if (how === "gives up at once") { console.log("c UNKNOWN"); process.exit(0); }
if (how.startsWith("slow")) wait(1200);
// an answer before the program is stopped: by its code, while another process holds its output; as a line; as a line cut short
if (how === "held") { spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { cwd: os.tmpdir(), stdio: ["ignore", "inherit", "inherit"], detached: true }).unref(); process.exit(20); }
const lines_ = { "prints, hangs": "s UNSATISFIABLE\\n", "prints, hangs as MiniSat": "UNSATISFIABLE\\n", "cut": "s UNSATISFIABLE", "prints, fails": "s UNSATISFIABLE\\n" };
if (lines_[how]) { fs.writeSync(1, lines_[how]); if (how === "prints, fails") process.exit(3); wait(60000); }
if (how === "small" && lines.length < 3) process.exit(3);
if (how === "both signs") { console.log("v 1 -1 2 -2 0"); process.exit(10); }
if (how === "bare sat") process.exit(10);
if (how === "bare" || how === "slow bare" || how === "small") process.exit(20);
if (how.startsWith("costs")) {
  wait(1100); // over a second: it is run once
  const proof = process.argv.includes("--lrat") && process.argv.includes("--binary");
  console.log("c parse seconds: 9\\nc solve seconds: " + (proof ? 3 : 2) + (proof ? "\\nc check seconds: 0.5" : ""));
  if (proof) fs.writeFileSync("proof.lrat", how === "costs, malformed" ? "2 0 1 2 0\\n" : "4 0 2 3 0\\n");
  process.exit(proof && how === "costs, another answer" ? 10 : 20);
}
if (how === "malformed") { fs.writeFileSync("proof.lrat", "2 0 1 2 0\\n"); process.exit(20); }
if (how === "unlike at 1" && lines.at(-1).join() === "1") process.exit(model ? 20 : 10);
if (process.argv.some((x) => x.startsWith("-cpu-lim")) && file !== "model.txt") process.exit(model ? 10 : 20); // MiniSat prints no model
if (file === "model.txt") { fs.writeFileSync(file, model ? "SAT\\n" + model.join(" ") + " 0\\n" : "UNSAT\\n"); process.exit(model ? 10 : 20); }
if (how === "contradict") { console.log("s SATISFIABLE"); process.exit(20); }
if (how === "lie") { if (model) { fs.writeFileSync("proof.lrat", ""); process.exit(20); } console.log("v 1 0"); process.exit(10); }
if (!model && !lines.some((c) => c.length === 1 && lines.some((d) => d.length === 1 && d[0] === -c[0]))) process.exit(20);
if (model) { console.log("s SATISFIABLE\\nv " + (how === "model" ? model.map((l) => -l) : model).join(" ") + " 0"); process.exit(10); }
// the empty clause follows from two units, in the formulas that this one is asked
const a = lines.findIndex((c) => c.length === 1 && lines.some((d) => d.length === 1 && d[0] === -c[0])), b = lines.findIndex((c) => c.length === 1 && c[0] === -lines[a][0]);
fs.writeFileSync("proof.lrat", how === "proof" ? \`\${lines.length + 1} 0 \${a + 1} 0\\n\` : \`\${lines.length + 1} 0 \${a + 1} \${b + 1} 0\\n\`);
console.log("s UNSATISFIABLE"); process.exit(20);
`);
  const both = [sat, unsat], base = dir;
  standIn = (how) => cadical(JSON.stringify([process.execPath, script, how]));
  session = sessions();
  report = speedReport(); // it waits most of its time, so it goes on beside the checks that follow
  const with_ = (how: string): Options => ({ references: [standIn(how)], seconds: 60, dir }), kinds = async (o: Options, list: Problem[] = both): Promise<string> => {
    const out: string[] = [];
    for (const p of list) { try { out.push((await examine(p, ours, o))?.kind ?? "right"); } catch (e) { out.push(`stops: ${(e as Error).message.replace(/[^]*?(gave no answer|says SAT|no such|ENOENT)[^]*/, "$1")}`); } }
    return out.join(", ");
  };
  const cases: [string, string, string][] = [["honest", "right, right", "right answers with a model and a proof"], ["model", "reference proof, right", "a wrong model"], ["proof", "right, reference proof", "a wrong proof"], ["lie", "reference proof, reference proof", "wrong answers, seen by their evidence"], ["both signs", "reference proof, reference proof", "a model with a literal and its complement"], ["malformed", "reference proof, reference proof", "a proof that cannot be read"], ["bare", "reference proof, reference proof", "no proof"], ["gives up at once", "stops: gave no answer, stops: gave no answer", "giving up before its time"], ["crash", "stops: gave no answer, stops: gave no answer", "no answer"], ["contradict", "stops: says SAT, stops: says SAT", "an answer that its exit code contradicts"]];
  const wrong: string[] = [];
  (await each(cases, ([how], dir) => kinds({ ...with_(how), dir }))).forEach((k, i) => { if (k !== cases[i]![1]) wrong.push(`${cases[i]![2]}: ${k}`); });
  // without a model or a proof to look at, the answers are compared
  const quiet: Options = { references: [{ ...cadical(JSON.stringify([process.execPath, script, "lie"])), proves: false }], seconds: 60, dir };
  const compared = await kinds(quiet, [sat]);
  if (compared !== "reference") wrong.push(`another answer without evidence: ${compared}`);
  const absent = await kinds({ references: [cadical(JSON.stringify([path.join(dir, "absent")]))], seconds: 60, dir }, [sat]);
  if (!absent.startsWith("stops")) wrong.push(`a program that is not there: ${absent}`);
  line(wrong.length === 0, `another solver: ${cases.map((c) => c[2]).join("; ")}; another answer; a program that is not there: each told apart${wrong.length ? `; not so: ${wrong.join("; ")}` : ""}`);

  {
    // each answer is compared with every other, whether ours is there or not, at each query with its assumptions
    const not: string[] = [], is = (what: string, got: unknown, want: unknown): void => { if (JSON.stringify(got) !== JSON.stringify(want)) not.push(`${what}: ${JSON.stringify(got)}`); };
    const mute: Subject = { ...ours, newSolver: () => ({ ...faulty("", () => ({})).newSolver(), solve: () => "unknown" }) }, quietly = (how: string): External => ({ ...standIn(how), proves: false });
    type Ask = (p: Problem, s: Subject, references: External[], c?: Counts) => Promise<string>;
    const asks = (dir: string): Ask => async (p, s, references, c = noCounts()) => (await examine(p, s, { references, seconds: 60, dir, budget: { conflicts: 9 } }, c))?.kind ?? "right";
    const no = (p: Problem, known: "sat" | "unsat" | null): Problem => ({ ...p, queries: p.queries.map((q) => ({ ...q, known })) }), honest = standIn("honest"), liar = { ...quietly("bare"), name: "liar" };
    const grows: Problem = { name: "grows", variables: 2, clauses: [[1, 2]], queries: [{ clauses: 1, assumptions: [-1, -2], known: null }, { clauses: 1, assumptions: [1], known: null }] }, c = noCounts(), d = noCounts(), e = noCounts(), f = noCounts(), budgets: unknown[] = [];
    // MiniSat's model is in a file; what the run before left there is no evidence
    const mini = (how: string): External => minisat(JSON.stringify(standIn(how).command));
    await each<(ask: Ask) => Promise<void>, void>([
      async (ask) => is("the known answer, ours unknown", [await ask(no(sat, "unsat"), mute, [honest]), await ask(no(unsat, "sat"), mute, [honest]), await ask(sat, mute, [honest])], ["known", "known", "right"]),
      async (ask) => is("two others, ours unknown", [await ask(no(sat, null), mute, [honest, liar]), await ask(no(sat, null), mute, [liar, honest]), await ask(no(unsat, null), mute, [honest, liar])], ["others", "others", "right"]),
      async (ask) => is("ours, and the second other", await ask(sat, ours, [honest, liar]), "reference"),
      async (ask) => is("two queries with assumptions", [await ask(grows, ours, [quietly("honest"), minisat(JSON.stringify(standIn("honest").command))], c), await ask(grows, ours, [quietly("unlike at 1")]), await ask(sat, mute, [honest], d)], ["right", "reference", "right"]),
      async (ask) => is("the proofs of the other", [await ask(unsat, ours, [honest], e), e.referenceProofs, await ask(sat, ours, [honest], f), f.referenceProofs], ["right", 1, "right", 0]),
      async (ask) => is("files of the run before", [await ask(sat, ours, [mini("honest")]), await ask(sat, ours, [mini("bare sat")]), await ask(unsat, ours, [honest]), await ask(unsat, ours, [standIn("bare")])], ["right", "reference proof", "right", "reference proof"]),
    ], (f, dir) => f(asks(dir)));
    await examine(unsat, { ...ours, prove: (x, b) => { budgets.push(b); return ours.prove(x, b); } }, { budget: { conflicts: 7, propagations: 900 } });
    is("the budget of the second solver", budgets, [{ conflicts: 70, propagations: 9000 }]);
    is("what the programs are told", [cadical("x").args({ seconds: 7, proof: true }), cadical("x").args({ seconds: 7, proof: false }), minisat("x").args({ seconds: 7, proof: true })], [["-t", "7", "--lrat", "--binary", "query.cnf", "proof.lrat"], ["-t", "7", "query.cnf"], ["-cpu-lim=7", "query.cnf", "model.txt"]]);
    is("the counts", [c.compared, c.comparedWith, c.comparedOthers, d.compared, d.comparedOthers, d.unknown], [4, { CaDiCaL: 2, MiniSat: 2 }, 2, 0, 1, 1]);
    // the time: a program that ends itself at its limit, one that is stopped, and one that fails just before it
    const time = async ([x, seconds]: readonly [External, number], dir: string): Promise<string> => { const c = noCounts(); try { return `${(await examine(sat, ours, { references: [x], seconds, dir }, c))?.kind ?? "right"} ${c.compared} ${c.referenceUnknown}`; } catch (e) { return /gave no answer/.test((e as Error).message) ? "stops" : (e as Error).message; } };
    is("the time", await each([[standIn("gives up"), 0.4], [{ ...standIn("slow"), stops: false }, 0.3], [standIn("crash late"), 0.4]] as const, time), ["right 0 1", "right 0 1", "stops"]);
    const ends = [[0, "c UNKNOWN\n"], [0, "INDETERMINATE\n"], [1, "*** INTERRUPTED ***\n"], [3, "c UNKNOWN\nINDETERMINATE\n"], [0, ""]] as const;
    is("how they give up", [cadical("x"), minisat("x"), built()].map((x) => ends.map(([code, text]) => (x.gaveUp(code, text) ? 1 : 0)).join("")), ["10000", "01100", "00000"]);
    // a program that fails on a smaller problem ends the reduction, and not the finding or the run
    const small = await differential([plain("three", 3, [[1, 2], [-1, 3], [2, 3], [1, 3]], "sat"), unsat], ours, path.join(dir, "small"), { references: [quietly("small")], seconds: 60 }, silent), k = small.findings[0] && kept(small.findings[0].folder);
    is("a program that fails in the reduction", [small.findings.length, k?.kind, small.counts.problems, /^stopped by an exception: CaDiCaL gave no answer/.test(k?.reduction ?? "")], [1, "reference", 2, true]);
    // where one fails on the problem itself the harness stops, and the problem is left; the next run does not take its file
    const left = path.join(dir, "left"), stops: string[] = [];
    for (const p of both) try { await differential([p], ours, left, { references: [standIn("crash")], seconds: 60 }, silent); } catch { stops.push(p.name); }
    is("the problem on which it stopped", [stops, fs.readFileSync(path.join(left, "running-1.icnf"), "utf8") === writeProblem(sat), fs.readFileSync(path.join(left, "running-2.icnf"), "utf8") === writeProblem(unsat)], [["sat", "unsat"], true, true]);
    line(not.length === 0, `each answer is compared with every other and with the known one, also when ours is unknown; an end at the time limit is told from a failure; a failure while a finding is reduced ends in the finding${not.length ? `; not so: ${not.join("; ")}` : ""}`);
  }

  // an answer is one whenever it came, by the exit code or as a whole line; a cut line is none. It waits, as the report does
  whenever = (async (): Promise<string[]> => {
    const dir = path.join(base, "whenever");
    fs.mkdirSync(dir);
    const start = performance.now(), not: string[] = [], is = (what: string, got: unknown, want: unknown): void => { if (JSON.stringify(got) !== JSON.stringify(want)) not.push(`${what}: ${JSON.stringify(got)}`); };
    const late = (how: string): External => ({ ...standIn(how), stops: false }), as = async ([x, p]: readonly [External, Problem], dir: string): Promise<string> => { const c = noCounts(); try { const f = await examine(p, ours, { references: [x], seconds: 3, dir }, c); return `${f?.kind ?? "right"} ${c.compared} ${c.referenceUnknown}`; } catch (e) { return /and then failed/.test((e as Error).message) ? "stops" : (e as Error).message; } };
    const cases = [["held", { ...late("held"), proves: false }, sat, "reference 1 0"], ["a line, then stopped", late("prints, hangs"), sat, "reference 1 0"], ["the line of MiniSat", { ...minisat(JSON.stringify(standIn("prints, hangs as MiniSat").command)), stops: false }, sat, "reference 1 0"], ["the same answer", late("prints, hangs"), unsat, "right 1 0"], ["a cut line", late("cut"), sat, "right 0 1"], ["a line, then a failure", standIn("prints, fails"), sat, "reference 1 0"], ["the same answer, then a failure", standIn("prints, fails"), unsat, "stops"]] as const;
    (await Promise.all(cases.map(([, x, p], i) => { const at = path.join(dir, `${i}`); fs.mkdirSync(at); return as([x, p], at); }))).forEach((got, i) => is(cases[i]![0], got, cases[i]![3]));
    is("the end of who holds the output is not waited for", performance.now() - start < 13_000, true);
    // bad evidence does not hide that the answer differs too
    const bare = await examine(sat, ours, { references: [standIn("bare")], seconds: 60, dir });
    is("the answers beside bad evidence", [bare?.kind, /CaDiCaL says "unsat"/.test(bare?.detail ?? ""), /ours: "sat", the known answer: "sat"/.test(bare?.detail ?? "")], ["reference proof", true, true]);
    is("a time that no timer holds", await run([process.execPath, "-e", "0"], dir, 3_000_000).then(() => "ran", (e: Error) => /seconds/.test(e.message)), true);
    return not;
  })();

  const known = [await kinds({}, [{ ...sat, queries: [{ ...sat.queries[0]!, known: "unsat" }] }]), await kinds({}, [{ ...unsat, queries: [{ ...unsat.queries[0]!, known: "sat" }] }])];
  line(known.join() === "known,known", `a known answer that is wrong is reported${known.join() === "known,known" ? "" : `: ${known.join()}`}`);

  const checker = path.join(dir, "checker.mjs");
  // "right": the empty clause from its first two hints, as in the formulas here; the others say the same to every proof
  fs.writeFileSync(checker, `import fs from "node:fs";
let how = process.argv[2]; const last = fs.readFileSync("proof.lrat", "utf8").trim().split("\\n").at(-1);
if (how === "one") { const ok = /^\\d+ 0 \\d+ \\d+ 0$/.test(last); console.log(ok ? "s VERIFIED UNSAT" : "c refused"); process.exit(ok ? 0 : 1); }
if (how === "breaks" && !/^4 0 \\d+ 0$/.test(last) && !/^\\d+ 0 \\d+ \\d+ 0$/.test(last) && !/^3 0 1 0$/.test(last)) { console.log("Segmentation fault"); process.exit(139); }
if (how === "breaks") how = "right";
console.log(how === "yes" || (how === "right" && /^\\d+ 0 \\d+ \\d+ 0$/.test(last)) ? "s VERIFIED UNSAT" : "c refused");`);
  const v = (how: string): Verified => ({ command: [process.execPath, checker, how] }), counts = noCounts(), units = plain("units", 1, [[1], [-1]], "unsat");
  const starts = async (how: string): Promise<string> => { try { return `${(await differential([units], ours, path.join(dir, `v-${how}`), { verified: v(how) }, silent)).findings.length} findings`; } catch (e) { return (e as Error).message.replace("the verified checker ", ""); } };
  fs.mkdirSync(path.join(dir, "refused"));
  const [refused, begunAll, agreed] = await Promise.all([kinds({ verified: v("no"), dir: path.join(dir, "refused") }, [unsat]), each(["right", "no", "yes"], starts), examine(unsat, ours, { verified: v("yes"), dir, edits: 8 }, counts)]), begun = begunAll.join("; ");
  // one that breaks on some proofs does not refuse them; and a proof that no file can hold is told
  const breaks = async (how: string): Promise<string> => { try { const r = await differential([unsat], ours, path.join(dir, `v2-${how}`), { verified: v(how), edits: 12 }, silent); return `${r.findings.length} findings`; } catch (e) { return (e as Error).message; } };
  const stray: Subject = { ...ours, prove: (c) => { const r = ours.prove(c); return r.result === "unsat" ? { ...r, proof: Int32Array.of(...r.proof, 0) } : r; } }, unwritable = [await examine(unsat, stray), await examine(unsat, stray, { verified: v("yes"), dir })].map((f) => f && `${f.kind}: ${f.detail.slice(0, 42)}`);
  const told = [...await each(["one", "breaks"], breaks), ...unwritable];
  const right = told[0] === "0 findings" && /ends with 139/.test(told[1] ?? "") && told[2] === null && told[3] === "proof: accepted, and it cannot be written as LRAT" && counts.edited + counts.unwritten === 8 && counts.unwritten > 0;
  line(right, `one that refuses with its own exit code is taken, one that breaks on a proof is no refusal, and a proof that cannot be written is a finding or, of an edit, counted (${counts.unwritten} of 8)${right ? "" : `; ${told.join("; ")}`}`);
  line(refused === "verified" && begun === "0 findings; does not accept a right proof; accepts a wrong proof" && agreed === null && counts.verified === 1 && counts.edited > 3 && Object.keys(counts.stricter).length > 0, `a verified checker: a refusal is a finding, one that answers all proofs alike stops the harness, and where only ours refuses it is counted (${JSON.stringify(counts.stricter)})${begun.startsWith("0 f") ? "" : `; ${begun}`}`);
}

console.log("[the reduction, the pinned list and the report]");
{
  const rnd = random(31), wrong: string[] = [];
  for (let i = 0; i < 200; i++) {
    // fails with any of some sets: the result holds one of them, and nothing can go
    const n = 1 + rnd(30), sets = Array.from({ length: 1 + rnd(3) }, () => new Set(Array.from({ length: rnd(5) }, () => rnd(n)))), fails = (part: number[]): boolean => sets.some((s) => [...s].every((x) => part.includes(x)));
    const least = await minimize(Array.from({ length: n }, (_, k) => k), async (part) => fails(part));
    if (!fails(least) || least.some((x) => fails(least.filter((y) => y !== x)))) wrong.push(`${i}`);
  }
  line(wrong.length === 0, `the reduction of 200 lists: the rest still fails, and not without any one element${wrong.length ? `; not ${wrong.join()}` : ""}`);
  // one that fails with fewer clauses once its variables are few: the renumbered problem is made smaller too
  let last: Problem | null = null;
  const least = await reduce(plain("few", 9, [[9, 1], [8, 2], [7, 3]]), 0, async (p) => { const f = p.clauses.length >= (p.variables >= 5 ? 2 : 1); if (f) last = p; return f; });
  line(least && last!.clauses.length === 1 && last!.variables === 0 + new Set(last!.clauses.flat().map(Math.abs)).size, `nothing more can go from the result as it is written, with its new variables (${last!.clauses.length} clause)`);
  // when the tests are spent no candidate is built, wherever that is: after it at most one list is made, that of the last clause; and
  // the last problem that failed is kept. No part of this problem fails but the whole, and the first cut of it
  const { slice, map } = Array.prototype, eight = plain("eight", 1, Array.from({ length: 8 }, () => Array<number>(8).fill(1))), late: string[] = [];
  let needed = 0;
  for (let most = 1, ended = false; !ended && most < 1000; most++) {
    let asked = 0, made = 0, kept: Problem | null = null;
    Array.prototype.slice = function (this: unknown[], ...a) { if (asked >= most) made++; return slice.apply(this, a); };
    Array.prototype.map = function (this: unknown[], ...a: Parameters<typeof map>) { if (asked >= most) made++; return map.apply(this, a); } as typeof map;
    try { ended = await reduce(eight, 0, async (p) => { const f = asked < 2; asked++; if (f) kept = p; return f; }, most); } finally { Object.assign(Array.prototype, { slice, map }); }
    needed = asked;
    if (!ended && (asked !== most || made > 1) || (kept as Problem | null)?.clauses.length !== (most === 1 ? 8 : 3)) late.push(`${most} tests: ${asked} were made, then ${made} lists`);
  }
  line(late.length === 0 && needed > 50 && needed < 900, `a reduction whose tests are spent stops there, after each number of them up to the ${needed} that it needs, and keeps the last problem that failed${late.length ? `; not so: ${late.slice(0, 3).join("; ")}` : ""}`);
  const list = instances(), entry = `${"0".repeat(64)}\t3\tsat\tf\tn.xz\thttps://example.org/file/${"a".repeat(32)}?x`;
  const bad = [entry.replace("\t3", "\t0"), entry.replace("sat", "yes"), entry.replace("https", "http"), entry.replace("0".repeat(64), "00"), `${entry}\tx`, `${entry}\n${entry}`, `${"0".repeat(64)}\t3\tsat\tf\t../x\thttps://example.org/x`];
  const taken = bad.filter((t) => { try { parseList(t); return true; } catch { return false; } }), abc = { ...parseList(entry)[0]!, sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" }, bytes = new TextEncoder().encode("abc");
  line(list.length === 58 && list.filter((x) => x.answer === "sat").length === 34 && taken.length === 0 && differs(bytes, abc) === null && differs(bytes.slice(1), abc) === "2 bytes, not 3" && differs(new TextEncoder().encode("abd"), abc) !== null, `the list pins ${list.length} files; ${bad.length} wrong lines are refused${taken.length ? `, not ${taken[0]}` : ""}; a file of another size or with another byte is not the pinned one`);
  const time = (answer: string, seconds: number, propagations: number | null = null): Row["times"][string] => ({ answer, seconds, runs: 1, propagations, own: propagations === null ? null : seconds / 2 });
  const rows: Row[] = [{ name: "a", variables: 1, clauses: 1, known: null, times: { ours: time("sat", 8, 800), C: time("sat", 1) }, proof: null }, { name: "b", variables: 1, clauses: 1, known: null, times: { ours: time("unsat", 2, 800), C: time("unsat", 1, 50) }, proof: null }, { name: "c", variables: 1, clauses: 1, known: null, times: { ours: time("unknown", 10), C: time("unsat", 3, 900) }, proof: null }];
  const [mine, c] = summarize(rows, ["ours", "C"], 10) as [ReturnType<typeof summarize>[0], ReturnType<typeof summarize>[0]], near = (a: number | null, b: number): boolean => a !== null && Math.abs(a - b) < 1e-9;
  line(near(mine.par2, 10) && mine.unknown === 1 && near(mine.propagationsPerSecond, 800) && mine.rated === 1 && near(c.par2, 5 / 3) && c.both === 2 && near(c.ratio, 4) && near(c.propagationsPerSecond, 100) && c.rated === 1 && summarize(rows.slice(0, 1), ["ours", "C"], 10)[0]!.propagationsPerSecond === null, "the summary of a small report is the one worked out by hand: PAR-2, the ratio of times, propagations per second over the formulas where each solver tells them");
  const quick: Row[] = [{ ...rows[0]!, times: { ours: { ...time("sat", 1, 800), own: 0.09 }, C: time("sat", 1, 800) } }], ran = (s: number): Run => ({ seconds: s }) as Run;
  line(summarize(quick, ["ours", "C"], 10)[0]!.rated === 0 && middle([5, 1, 4, 2, 3].map(ran)).seconds === 3 && middle([ran(7)]).seconds === 7 && loadText(0, 0.5).includes("UNDER LOAD"), "a rate over less than a tenth of a second is none, of five runs the median counts, and load that comes during the runs is told");
  const text = table({ format: 3, machine: { processor: "x", processors: 1, memoryGB: 1, system: "x", node: "x", load: loadText(0.5, 0) }, seconds: 10, solvers: ["ours", "C"], incremental: true, summary: [mine, c], formulas: rows, models: [], left: ["left out, x: 1: y"] });
  line(text.includes("TAKEN UNDER LOAD") && text.includes("50% busy before") && !loadText(0.05, 0.1).includes("UNDER LOAD") && text.includes("| ours | 1 | 1 | 1 | 10.00 | - | - | 800 | 1 |") && text.includes("left out, x: 1: y") && text.includes("over 10"), "the table says under what load it was taken");
  {
    // more latches than a call takes arguments
    const n = 200_000, wide = { ...counter(2, 2).model, inputs: 0, next: Int32Array.from({ length: n }, (_, i) => 2 * (1 + ((i + 1) % n))), init: new Int32Array(n), ands: new Int32Array(0), bad: Int32Array.of(2), constraints: new Int32Array(0) };
    const says = async (f: () => unknown): Promise<unknown> => { try { return await f(); } catch (e) { return (e as Error).message; } };
    const got = [await says(() => { const p = bmc({ name: "wide", model: wide, badAt: null }, 1); return [p.variables, p.clauses.length, p.queries.length]; }), await says(() => reached(wide, 1)?.states.length), await says(() => readers(writeAiger({ model: { ...wide, bad: new Int32Array(0), outputs: Int32Array.of(2) }, text: new Uint8Array(0) }), dir, null, null, 1))];
    line(JSON.stringify(got) === JSON.stringify([[1, 1, 2], 1, null]), `a model of ${n} latches is taken${JSON.stringify(got) === JSON.stringify([[1, 1, 2], 1, null]) ? "" : `; not so: ${JSON.stringify(got)}`}`);
  }
  // a constraint whose cone ends after that of the bad literal: x, under not x and y
  const cone = bmc({ name: "cone", model: { ...counter(2, 2).model, inputs: 2, next: new Int32Array(0), init: new Int32Array(0), ands: Int32Array.of(4, 3), bad: Int32Array.of(2), constraints: Int32Array.of(6) }, badAt: () => false }, 0);
  line((await examine(cone, ours, { budget: { conflicts: 1000 } }, noCounts())) === null, "the clauses of a constraint are in the query, also after those of the bad literal");
  const p = bmc(counter(3, 5), 6);
  line(p.queries.map((q) => q.known).join() === "unsat,unsat,unsat,unsat,unsat,sat,sat", "a BMC problem has a query for each step");
}

console.log("[the models]");
{
  // the states found by the solver, against a search of the states and inputs one by one; then the certificate checker
  const rnd = random(41), wrong: string[] = [], bits = (x: number, n: number): number[] => Array.from({ length: n }, (_, i) => (x >> i) & 1);
  let safe = 0, unsafe = 0, refused = 0;
  const models = [counter(3, 5), counter(3, 9), shiftPair(2, false), shiftPair(2, true), ring(4, false), ring(4, true), queue(1, false), queue(1, true), ...Array.from({ length: 60 }, (_, i) => randomModel(rnd, `${i}`, 0))];
  for (const { name, model: m } of models) {
    const aig = aigOf(m), n = m.next.length, all = new Set(Array.from({ length: 1 << n }, (_, s) => s).filter((s) => m.init.every((v, i) => v < 0 || v === ((s >> i) & 1))));
    let bad = false;
    for (const s of all) for (let x = 0; x < 1 << m.inputs; x++) { // a set goes through what is added to it
      const v = evaluate(aig, [...bits(x, m.inputs), ...bits(s, n)]);
      if (m.constraints.some((l) => valueOf(v, l) === 0)) continue;
      if (valueOf(v, m.bad[0]!) === 1) bad = true;
      all.add(m.next.reduce((t, l, i) => t | (valueOf(v, l) << i), 0));
    }
    const r = reached(m, 1000)!, found = r.states.map((s) => s.reduce((t, b, i) => t | (b << i), 0));
    if (new Set(found).size !== found.length || found.length !== all.size || !found.every((s) => all.has(s)) || (r.bad !== null) !== bad) { wrong.push(`${name}: other states`); continue; }
    const c = certificates(m, r);
    if (c.wrong) wrong.push(`${name}: ${c.wrong}`);
    if (bad) unsafe++; else safe++;
    refused += c.refused;
  }
  const few = reached(counter(4, 9).model, 5);
  line(wrong.length === 0 && safe > 15 && unsafe > 15 && refused > 50 && few === null, `the states that the solver reaches are those of a search one by one, on ${models.length} models; ${safe} safe ones certified, ${unsafe} unsafe ones refused, and ${refused} sets with a state less or a bad one more${wrong.length ? `; ${wrong[0]}` : ""}`);
  // a state left out of the set that is given for the reached one, or a bad one not told
  const m = ring(4, false).model, r = reached(m, 100)!, u = reached(ring(4, true).model, 100)!;
  line(certificates(m, { ...r, states: r.states.slice(1) }).wrong !== null && certificates(m, { ...r, bad: 0 }).wrong !== null && certificates(ring(4, true).model, { ...u, bad: null }).wrong !== null, "and a wrong account of the states is seen");

  const file = writeAiger({ model: { ...counter(3, 5).model, init: Int32Array.of(0, 1, -1) }, text: new Uint8Array(0) }), tool = path.join(dir, "aig.mjs"), forms = path.join(dir, "forms.json");
  fs.writeFileSync(forms, JSON.stringify({ text: Buffer.from(writeAiger(parseAiger(file), "text")).toString("base64"), binary: Buffer.from(file).toString("base64") }));
  // a stand-in for aigtoaig gives the right forms, or one with a byte changed; aigsim is one that answers zeros
  fs.writeFileSync(tool, `import fs from "node:fs";
const [how, from, to] = process.argv.slice(2), f = JSON.parse(fs.readFileSync(${JSON.stringify(forms)}, "utf8")), b = Buffer.from(to?.endsWith(".aag") ? f.text : f.binary, "base64");
if (how === "zeros") { console.log("000 0 0 000"); process.exit(0); }
if (how === "refuses") { console.log("no"); process.exit(1); }
if (how === to) b[b.length - 2] ^= 1;
fs.writeFileSync(to, b);
`);
  const say = async (how: string, sim: string[] | null = null): Promise<string | null> => readers(file, dir, sim ? null : [process.execPath, tool, how], sim);
  // a stand-in for aigsim that runs the model: it reads the binary form itself, and prints the outputs after the latches moved
  const sim = path.join(dir, "sim.mjs");
  fs.writeFileSync(sim, `import fs from "node:fs";
const b = fs.readFileSync(process.argv.at(-2)); let at = 0;
const line = () => { let s = ""; while (b[at] !== 10) s += String.fromCharCode(b[at++]); at++; return s; }, delta = () => { let x = 0, k = 0; for (;;) { const c = b[at++]; x += (c & 127) * 2 ** k; k += 7; if (c < 128) return x; } };
const [, , I, L, O, A] = line().split(" ").map(Number), latches = Array.from({ length: L }, () => line().split(" ").map(Number)), outs = Array.from({ length: O }, () => Number(line())), v = [0], ands = [];
for (let i = 0; i < A; i++) { const l = 2 * (I + L + 1 + i), x = l - delta(); ands.push([x, x - delta()]); }
const of = (l) => v[l >> 1] ^ (l & 1);
latches.forEach(([, r], i) => { v[I + 1 + i] = r === 1 ? 1 : 0; });
for (const s of fs.readFileSync(process.argv.at(-1), "utf8").split("\\n")) {
  if (s === ".") break;
  [...s].forEach((c, i) => { v[1 + i] = Number(c); });
  ands.forEach(([x, y], i) => { v[I + L + 1 + i] = of(x) & of(y); });
  const now = v.slice(I + 1, I + L + 1).join(""), next = latches.map(([n]) => of(n));
  next.forEach((x, i) => { v[I + 1 + i] = x; });
  console.log(now + " " + s + " " + outs.map(of).join("") + " " + next.join(""));
}
`);
  const drawn = random(77), simmed = await each(Array.from({ length: 6 }, (_, i) => randomModel(drawn, `${i}`, 0).model), (m, dir) => readers(writeAiger({ model: { ...m, outputs: Int32Array.of(...m.next, 2 * m.inputs + 2, 2 * m.inputs + 3, 2, 3) }, text: new Uint8Array(0) }), dir, null, [process.execPath, sim]));
  line(simmed.every((x) => x === null), `a right run of aigsim is taken, on ${simmed.length} models${simmed.every((x) => x === null) ? "" : `; ${simmed.find((x) => x !== null)}`}`);
  const said = [await say("right"), await say("a.aag"), await say("b.aig"), await say("refuses"), await say("", [process.execPath, tool, "zeros"])];
  line(said[0] === null && said[1] === "our text of the file is not that of aigtoaig" && said[2] === "our binary form is not that of aigtoaig" && /^aigtoaig refuses/.test(said[3]!) && /^aigsim runs/.test(said[4]!), `another reader of AIGER files: another text, another binary form, a refusal and another run are each reported${said[0] === null ? "" : `; ${said.join("; ")}`}`);
}

console.log("[the command lines]");
{
  const wrong: string[] = [], is = (what: string, got: unknown, want: unknown): void => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}`); };
  const at = (f: string): string => path.join(dir, "cli", f), put = (f: string, text: string | Uint8Array): string => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), text); return at(f); };
  type Main = typeof differentialMain;
  interface Talk { said: string[]; go(main: Main, ...args: string[]): Promise<number | string> }
  const talk = (): Talk => { const t: Talk = { said: [], go: async (main, ...args) => { const said: string[] = t.said = []; try { return await main(args, (l) => said.push(l), () => {}); } catch (e) { return (e as Error).message; } } }; return t; };
  // what starts programs is asked at the end, four at a time
  const programs: ((t: Talk) => Promise<void>)[] = [];
  let said: string[] = [];
  const go: Talk["go"] = async (main, ...args) => { const t = talk(), code = await t.go(main, ...args); said = t.said; return code; }, out = ["--out", at("out")];
  const good = put("good.icnf", writeProblem(sat)), empty = path.dirname(put("empty/readme.txt", ""));
  is("a right run", [await go(differentialMain, "--replay", good, ...out), said.at(-1)?.includes("0 findings")], [0, true]);
  is("a finding", await go(differentialMain, "--replay", put("known.icnf", writeProblem({ ...sat, queries: [{ ...sat.queries[0]!, known: "unsat" }] })), ...out), 1);
  is("all unknown", [await go(differentialMain, "--replay", put("hard.icnf", writeProblem(problems.find((p) => p.name === "pigeonhole 5 in 4")!)), "--conflicts", "1", ...out), said.at(-1)], [1, "FAILED: the run shows nothing: no query was answered"]);
  is("no file", [await go(differentialMain, "--files", empty, ...out), said.at(-1)], [1, "FAILED: the run shows nothing: there was no problem"]);
  const base = counter(2, 2).model, file = (m: typeof base): Uint8Array => writeAiger({ model: m, text: new Uint8Array(0) }), models = path.dirname(at("m/x"));
  put("m/unsafe/c.aig", file(base)); put("m/none.aig", file({ ...base, bad: new Int32Array(0) })); put("m/q.aig", file(queue(1, false).model));
  // the options: a number, and one that is known
  for (const [main, name, args] of [[differentialMain, "conflicts", []], [differentialMain, "propagations", []], [differentialMain, "seconds", ["--cadical", "x"]], [differentialMain, "edits", ["--verified", "x"]], ...[["depth"], ["certify"], ["states", "--certify", "1"], ["seconds", "--depth", "0", "--cadical", "x"], ...["ands", "conflicts", "propagations"].map((k) => [k, "--depth", "0"])].map(([k, ...with_]) => [modelsMain, k!, ["--models", empty, ...with_]] as const), ...["seconds", "depth", "ands"].map((k) => [baselineMain, k, k === "seconds" ? [] : ["--models", empty]] as const)] as const) {
    for (const x of ["ten", "5m", "", "-1", "1.5", "9007199254740993", ...(name === "seconds" ? ["0", "3000000"] : [])]) is(`--${name} ${x}`, /takes a whole number|has no value/.test(String(await go(main, ...args, ...((args as readonly string[]).includes("--certify") || name === "certify" ? [] : out), `--${name}=${x}`))), true);
  }
  is("another option", typeof await go(differentialMain, "--sett", "gate"), "string");
  // one rule: an option without a value, given twice, or that the run does not use ends it (`--seconds 0` ends each run here that takes them)
  const cache = ((args: string[], log: (l: string) => void) => instancesMain(args, [], log)) as Main, stop = ["--seconds", "0"], refusals: [Main, string[], RegExp][] = [
    ...["set", "files", "cadical", "minisat", "verified", "edits", "solver", "conflicts", "propagations", "out", "replay", "part"].map((k): [Main, string[], RegExp] => [differentialMain, [`--${k}=`, ...stop], new RegExp(`--${k} has no value`)]),
    ...["only", "aigtoaig", "aigsim", "depth", "ands", "cadical", "minisat", "conflicts", "propagations", "out", "certify", "states"].map((k): [Main, string[], RegExp] => [modelsMain, ["--models", empty, `--${k}=`, ...stop], new RegExp(`--${k} has no value`)]),
    ...["files", "set", "models", "depth", "ands", "cadical", "minisat", "out", "part"].map((k): [Main, string[], RegExp] => [baselineMain, [`--${k}= `, ...stop], new RegExp(`--${k} has no value`)]),
    ...["from", "cache"].map((k): [Main, string[], RegExp] => [cache, [`--${k}=`, "--cache", at("k0")].slice(0, k === "cache" ? 1 : 3), new RegExp(`--${k} has no value`)]),
    [differentialMain, ["--cadical", "a", "--cadical", "b", ...stop], /--cadical is given twice/],
    [differentialMain, ["--replay", good, "--edits", "5"], /--edits is used only with --verified/], [differentialMain, ["--replay", good, "--seconds", "5"], /--seconds is used only with --cadical or --minisat/],
    [differentialMain, ["--replay", good, "--files", empty], /one of --set, --files and --replay/], [baselineMain, ["--set", "gate", "--files", empty, ...stop], /one of --set and --files/],
    ...["ands", "cadical", "minisat", "conflicts", "propagations", "out"].flatMap((k) => [[], ["--certify", "2"]].map((more): [Main, string[], RegExp] => [modelsMain, ["--models", models, ...more, `--${k}`, "7"], new RegExp(`--${k} is used only with --depth`)])),
    [modelsMain, ["--models", models, "--seconds", "7", "--depth", "0"], /--seconds is used only with --cadical or --minisat/],
    ...["aigtoaig", "aigsim"].flatMap((k) => ["depth", "certify"].map((mode): [Main, string[], RegExp] => [modelsMain, ["--models", models, `--${mode}`, "0", `--${k}`, "x"], new RegExp(`one of --${k} and --${mode}`)])),
    [modelsMain, ["--models", models, "--states", "5"], /--states is used only with --certify/],
    [baselineMain, ["--depth", "3", ...stop], /--depth is used only with --models/], [baselineMain, ["--ands", "3", ...stop], /--ands is used only with --models/], [baselineMain, ["--models", models, "--part", "1/2", ...stop], /--part is for the formulas/],
    [differentialMain, ["--replay", good, "--cadical", "[]"], /a command is/], [differentialMain, ["--replay", good, "--cadical", "[1]"], /a command is/],
  ];
  for (const [main, args, why] of refusals) { const got = await go(main, ...args, ...(main === cache || args.some((x) => /^--(out|certify)/.test(x)) || main === modelsMain ? [] : out)); is(args.join(" "), typeof got === "string" && why.test(got) ? true : got, true); }

  // the programs and modules that are given are the ones that are asked
  const node = (...x: string[]): string => JSON.stringify([process.execPath, ...x]), stand = (how: string): string => JSON.stringify(standIn(how).command), checks_ = (how: string): string => node(path.join(dir, "checker.mjs"), how), no = put("no.icnf", writeProblem(unsat));
  const module = (name: string, body: string): string => put(name, `export class CdclSolver { constructor(o) { this.proof = o?.proof; } newVar() {} addClause() {} core() { return []; } stats() { return {}; } takeProof() { return new Int32Array(0); } ${body} }\nexport const solveWithProof = () => ({ result: "unknown" });\n`);
  // "unsat" to all, never proved; and "sat" to all, with every variable true
  const denies = module("denies.mjs", `solve() { return this.proof ? "unknown" : "unsat"; } value() { return true; }`), agrees = module("agrees.mjs", `solve() { return "sat"; } value(l) { return l > 0; }`), open = put("open.icnf", writeProblem({ ...sat, queries: [{ ...sat.queries[0]!, known: null }] }));
  programs.push(async (t) => is("--minisat", [/MiniSat gave no answer/.test(String(await t.go(differentialMain, "--replay", good, "--minisat", stand("crash"), ...out))), /MiniSat gave no answer/.test(String(await t.go(modelsMain, "--models", models, "--depth", "0", "--ands", "1000", "--minisat", stand("crash"), ...out)))], [true, true]));
  programs.push(async (t) => is("--verified", [/does not accept a right proof/.test(String(await t.go(differentialMain, "--replay", no, "--verified", checks_("no"), ...out))), await t.go(differentialMain, "--replay", no, "--verified", checks_("right"), "--edits", "4", ...out), ((c: Counts) => [c.verified, c.edited + c.unwritten])(JSON.parse(t.said.find((l) => l.startsWith("{")) ?? "{}") as Counts)], [true, 0, [1, 4]]));
  programs.push(async (t) => is("nothing for the verified checker", [await t.go(differentialMain, "--replay", good, "--verified", checks_("right"), ...out), t.said.at(-1)], [1, "FAILED: the run shows nothing: no proof went to the verified checker"]));
  is("an answer that nothing shows", [await go(differentialMain, "--replay", open, "--solver", denies, "--conflicts", "9", ...out), said.at(-1)], [1, "FAILED: the run shows nothing: no answer has evidence or was compared with another"]);
  is("the same, with a known answer", [await go(differentialMain, "--replay", good, "--solver", denies, "--conflicts", "9", "--out", at("denied")), ((k: Kept) => [k.kind, /is shown/.test(k.seen.detail), /not proved/.test(k.seen.detail), /known answer is that of the whole/.test(k.reduction)])(kept(path.join(at("denied"), "replay", "1-known")))], [1, ["known", false, true, true]]);
  // files that cannot be read, or that ask nothing
  put("b1/a.cnf", "p cnf 1 1\n1 0\n"); put("b1/b.cnf", "p cnf 1 1\nx 0\n"); put("b2/a.cnf", "p cnf 1 1\n1 0\n"); put("b2/b.icnf", "p inccnf\n1 0\n-1 0\n");
  is("a file that cannot be read", [/b\.cnf/.test(String(await go(differentialMain, "--files", at("b1"), "--out", at("o1")))), fs.readdirSync(at("o1"))], [true, []]);
  is("a file that asks nothing", [await go(differentialMain, "--files", at("b2"), ...out), said.some((l) => l.includes("b.icnf") && l.includes("no query"))], [1, true]);

  is("the parts", ["1/3", "2/3", "3/3"].map((k) => [...part([1, 2, 3, 4].map((i) => plain(`${i}`, 1, [])), k)].map((p) => p.name).join("")), ["14", "2", "3"]);
  is("no part", ["0/3", "4/3", "x"].map((k) => { try { return [...part([], k)].length; } catch { return "refused"; } }), ["refused", "refused", "refused"]);

  // the published files: by their contents, whatever their name; a name alone gives nothing
  const cnf = "p cnf 1 1\n1 0\n", pin = (text: string, name: string, hash: string, answer = "sat"): string => `${createHash("sha256").update(text).digest("hex")}\t${text.length}\t${answer}\tfamily\t${name}\thttps://example.org/file/${hash}?x`, h = "b".repeat(32), g = "c".repeat(32), pinned = parseList(`${pin(cnf, "n.cnf.xz", h)}\n${pin("c\n", "o.cnf.xz", g)}`);
  const read = (folder: string): string => { try { return [...files(path.dirname(at(`${folder}/x`)), pinned)].map((p) => `${p.name} ${p.queries[0]!.known}`).join("; "); } catch (e) { return (e as Error).message.replace(/:.*/, ""); } };
  put(`c1/${h}.cnf`, cnf); put("c2/z.cnf", cnf); put("c2/y.cnf", "p cnf 1 0\n"); put(`c3/${h}.cnf`, "p cnf 1 2\n1 0\n-1 0\n"); put("c4/a.cnf", cnf); put("c4/n.cnf", "p cnf 1 0\n"); put(`c5/${g}.cnf.xz`, "x");
  is("pinned files", ["c1", "c2", "c3", "c4", "c5"].map(read), [`family, n.cnf.xz (${h}) sat`, `y.cnf null; family, n.cnf.xz (${h}) sat`, `${h}.cnf has the name of a pinned file, ${h}.cnf.xz, and is not that file`, `n.cnf has the name of a pinned file, ${h}.cnf.xz, and is not that file`, `${g}.cnf.xz has the name of a pinned file, ${g}.cnf.xz, and is not that file`]);
  const three = parseList(`${pin(cnf, "n.cnf.xz", h)}\n${pin("p cnf 1 2\n1 0\n-1 0\n", "u.cnf", g, "unsat")}`);
  put("c7/u.cnf", "p cnf 1 2\n1 0\n-1 0\n"); put(`c8/${h}.cnf`, "p cnf 1 2\n1 0\n-1 0\n");
  is("the answer of the list", [...files(at("c7"), three)].map((p) => `${p.name} ${p.queries[0]!.known}`), [`family, u.cnf (${g}) unsat`]);
  // a packed file goes through a program; the stand-in for xz takes away the first line
  const packed = "x\n" + cnf, xz = put("xz.mjs", `import fs from "node:fs"; fs.writeSync(1, fs.readFileSync(0, "utf8").slice(2));`);
  put(`c10/${h}.cnf.xz`, packed); put("c11/other.cnf.xz", packed); put("c12/bad.cnf.xz", packed);
  is("packed files", [[...files(at("c10"), parseList(pin(packed, "n.cnf.xz", h, "unsat")), [process.execPath, xz])].map((p) => [p.name, p.clauses, p.queries[0]!.known]), [...files(at("c11"), pinned, [process.execPath, xz])].map((p) => [p.name, p.clauses, p.queries[0]!.known]), ((): string => { try { return [...files(at("c12"), pinned, [process.execPath, "-e", "process.exit(1)"])].join(); } catch (e) { return (e as Error).message.replace(/:[^]*/, ""); } })()], [[[`family, n.cnf.xz (${h})`, [[1]], "unsat"]], [["other.cnf.xz", [[1]], null]], "bad.cnf.xz cannot be unpacked"]);
  is("the name of one and the contents of another", ((): string => { try { return [...files(at("c8"), three)].map((p) => p.name).join(); } catch (e) { return (e as Error).message.replace(/:.*/, ""); } })(), `${h}.cnf has the name of a pinned file, ${h}.cnf.xz, and is not that file`);
  is("refused before any is read", ((): string => { try { return files(at("c4"), pinned)[Symbol.iterator]().next().value!.name; } catch { return "refused"; } })(), "refused");
  is("--replay of a pinned name", /is not that file/.test(String(await go(differentialMain, "--replay", put(`c9/${instances()[0]!.hash}.cnf`, cnf), ...out))), true);
  is("and by the command", /is not that file/.test(String(await go(differentialMain, "--files", path.dirname(put(`c6/${instances().find((x) => x.answer === "unsat")!.hash}.cnf`, cnf)), ...out))), true);
  // the cache
  const take = async (from: string, cache: string): Promise<unknown> => { const r = await go(((args, log) => instancesMain(args, pinned.slice(0, 1), log)) as Main, "--from", path.dirname(at(`${from}/x`)), "--cache", at(cache)); return [typeof r === "number" ? r : /is not the pinned file/.test(r), fs.existsSync(at(`${cache}/${h}.cnf.xz`))]; };
  put("f1/n.cnf.xz", cnf); put(`f2/${h}.cnf.xz`, cnf); put("f3/n.cnf.xz", "p cnf 1 0\n"); put("f4/m", "");
  is("the cache", [await take("f1", "k1"), await take("f2", "k2"), await take("f3", "k3"), await take("f4", "k4"), await take("f4", "k1")], [[0, true], [0, true], [true, false], [1, false], [0, true]]);

  // the models: every bad literal, and what is left out
  const two = { ...base, bad: Int32Array.of(0, 1) };
  is("the bad literals", [properties("m", two).map((x) => `${x.name} ${x.model.bad.length}`), properties("m", { ...base, bad: new Int32Array(0) }).length], [["m, bad literal 1 of 2 1", "m, bad literal 2 of 2 1"], 0]);
  const ands = String(base.ands.length / 2);
  is("BMC", [await go(modelsMain, "--models", models, "--depth", "3", "--ands", ands, ...out), said.filter((l) => l.startsWith("left out")).length, said.some((l) => l.includes(": 1: q.aig")), said.some((l) => l.includes(": 1: none.aig"))], [0, 2, true, true]);
  is("certificates", [await go(modelsMain, "--models", models, "--certify", String(base.next.length)), said.some((l) => /latches: 1: q\.aig/.test(l)), said.at(-1)?.includes("0 safe models certified, 1 unsafe ones refused")], [0, true, true]);
  put("m1/any.aig", file({ ...base, init: Int32Array.of(-1, -1) }));
  is("BMC without an answer", [await go(modelsMain, "--models", at("m1"), "--depth", "0", "--propagations", "0", ...out), said.at(-1)], [1, "FAILED: the run shows nothing: no query was answered"]);
  programs.push(async (t) => is("BMC compared with nothing", [await t.go(modelsMain, "--models", models, "--only", "unsafe", "--depth", "0", "--cadical", stand("gives up"), "--seconds", "1", ...out), t.said.at(-1)], [1, "FAILED: the run shows nothing: no answer was compared with CaDiCaL's"]));
  put("m2/safe/two.aig", file(two)); put("m3/unsafe/s.aig", file(ring(4, false).model));
  is("a second bad literal", [await go(modelsMain, "--models", path.dirname(at("m2/x")), "--certify", "9"), said.some((l) => l.startsWith("WRONG (its folder says safe): safe/two.aig, bad literal 2 of 2"))], [1, true]);
  is("a safe model among the unsafe", [await go(modelsMain, "--models", path.dirname(at("m3/x")), "--certify", "9"), said.some((l) => l.startsWith("WRONG (its folder says unsafe)"))], [1, true]);
  is("no model", [await go(modelsMain, "--models", empty), await go(modelsMain, "--models", empty, "--depth", "2", ...out), await go(modelsMain, "--models", empty, "--certify", "2"), await go(modelsMain, "--models", models, "--certify", "0")], [1, 1, 1, 1]);
  programs.push(async (t) => is("the reader", [await t.go(modelsMain, "--models", models), await t.go(modelsMain, "--models", models, "--aigtoaig", JSON.stringify([process.execPath, path.join(dir, "aig.mjs"), "refuses"]))], [0, 1]));
  // these two change the folder, so one comes after the other; the others name every file by its whole path
  programs.push(async ({ go }) => {
    {
      // the command of a finding has every option, and runs from the root wherever the finding was made
      const here = process.cwd(), root = path.resolve(SCRIPTS, "../.."), limits = ["--minisat", stand("honest"), "--seconds", "50", "--verified", checks_("right"), "--edits", "3", "--conflicts", "70", "--propagations", "8000"];
      let made: unknown, args: string[] = [], again: unknown;
      try {
        process.chdir(path.dirname(good));
        made = await go(differentialMain, "--replay", "good.icnf", "--solver", "agrees.mjs", ...limits, "--out", "made");
        const k = kept(at("made/replay/1-model"));
        args = k.seen.arguments;
        process.chdir(root);
        again = [await go(differentialMain, ...args.slice(3), "--out", at("again2")), kept(at("again2/replay/1-model")).kind, path.resolve(args[4] ?? ""), args[5], path.resolve(args[6] ?? ""), k.from];
      } catch (e) { again = (e as Error).message; } finally { process.chdir(here); }
      is("the command, from the root", [made, args.slice(7), again], [1, limits, [1, "model", at("made/replay/1-model/original.icnf"), "--solver", agrees, "the root of the repository"]]);
    }
    // a finding of a model, and its command, whole, run from this folder
    const liar = JSON.stringify(standIn("both signs").command), code = await go(modelsMain, "--models", models, "--only", "unsafe", "--depth", "0", "--cadical", liar, "--seconds", "50", "--conflicts", "700", "--propagations", "80000", "--out", at("found")), k = kept(path.join(at("found"), "1-reference-proof")), args = k.seen.arguments;
    is("a finding of a model", [code, args.slice(5), k.seen.again.startsWith("npx tsx scripts/sat/differential.ts --replay ") && k.seen.again.includes(`'${liar}'`)], [1, ["--cadical", liar, "--seconds", "50", "--conflicts", "700", "--propagations", "80000"], true]);
    const before = process.cwd();
    process.chdir(path.resolve(SCRIPTS, "../.."));
    is("its command", [await go(differentialMain, ...args.slice(3), "--out", at("again")), kept(path.join(at("again"), "replay", "1-reference-proof")).kind], [1, "reference proof"]);
    process.chdir(before);
  });

  // the speed report, with a stand-in for ours: the parts, its files, and an exit code that says whether it shows anything
  const report = ((args: string[], l: (x: string) => void, e: (x: string) => void) => baselineMain(args, l, e, { program: () => ({ ...standIn("honest"), name: "ours", stops: false }), session: () => stoppable(["solver", "prove"].map((f) => new URL(`../src/sat/${f}.ts`, import.meta.url).href)), busy: async () => 0 } satisfies Parts)) as Main, F = "FAILED: the report shows nothing: ";
  put("r/a.cnf", "p cnf 1 1\n1 0\n"); put("r/b.cnf", "p cnf 1 1\n-1 0\n");
  programs.push(async (t) => is("a report", [await t.go(report, "--files", at("r"), "--part", "2/2", "--out", at("speed")), t.said, (JSON.parse(fs.readFileSync(`${at("speed")}.json`, "utf8")) as { formulas: Row[] }).formulas.map((x) => x.name), fs.readFileSync(`${at("speed")}.md`, "utf8").includes("| b.cnf | 1 | 1 | sat |")], [0, [], ["b.cnf"], true]));
  programs.push(async (t) => is("a report of models", [await t.go(report, "--models", models, "--depth", "1", "--ands", ands), t.said.length, t.said[0]?.includes("| unsafe/c.aig | 1 | 2 |")], [0, 1, true]));
  programs.push(async (t) => is("a report of nothing", [await t.go(report, "--files", empty), t.said.at(-1), await t.go(report, "--models", empty), t.said.at(-1)], [1, `${F}no formula was run`, 1, `${F}no model was run`]));
  programs.push(async (t) => is("a report without an answer", [await t.go(report, "--files", at("r"), "--part", "1/2", "--cadical", stand("gives up"), "--seconds", "1"), t.said.at(-1), await t.go(report, "--models", models, "--only-", "x")], [1, `${F}CaDiCaL answered no formula in the time`, "Unknown option '--only-'"]));

  // the last line of each script gives the exit code to the process; one is started
  const last = "process.exitCode = await main(process.argv.slice(2));";
  await each(programs, (f) => f(talk()));
  const r = await started;
  is("the process", [r.code, r.output.includes("FAILED"), ["differential", "models", "instances", "baseline"].filter((f) => !fs.readFileSync(path.join(SCRIPTS, `${f}.ts`), "utf8").trimEnd().endsWith(last))], [1, true, []]);
  line(wrong.length === 0, `the exit codes, the options, the parts, the pinned files by their contents, the bad literals and what is left out, and the command of a finding${wrong.length ? `; not so: ${wrong.join("; ")}` : ""}`);
}

console.log("[what waited beside the other checks]");
{
  const all = await report;
  line(all.length === 0, `the speed report: an answer after the time is none, of ours and of another; two that differ stop it, whenever they came; a model's queries are told as answered or not, and models left out are named${all.length ? `; not so: ${all.join("; ")}` : ""}`);
}
{
  const all = await session;
  line(all.length === 0, `our side of BMC is stopped at its time, with what it answered before kept; it keeps what it learned between queries, and times are compared over the queries that both answered${all.length ? `; not so: ${all.join("; ")}` : ""}`);
}
{
  const not = await whenever;
  line(not.length === 0, `an answer of a program is compared whenever it came, by its code or as a whole line, also if the program was stopped or failed after it; a line cut short is none${not.length ? `; not so: ${not.join("; ")}` : ""}`);
}

end();
