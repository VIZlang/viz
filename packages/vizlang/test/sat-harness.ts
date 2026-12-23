// The harness of the solver (scripts/sat; docs/design/0.3-m0-solver.md, 6.2 and 6.4), without programs of others: that it
// finds each sort of defect, says which it is, and makes the problem small. A harness that sees nothing would pass every
// solver, so each check of it has a solver, or a stand-in for another program, that only this check finds.
//   tsx test/sat-harness.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadText, summarize, table, type Row } from "../../../scripts/sat/baseline.js";
import { examine, noCounts, type Kind, type Options } from "../../../scripts/sat/check.js";
import { differential } from "../../../scripts/sat/differential.js";
import { bmc, counter, explicit, gate, queue, randomModel, ring, shiftPair } from "../../../scripts/sat/families.js";
import { differs, instances, parseList } from "../../../scripts/sat/instances.js";
import { certificates, reached, readers } from "../../../scripts/sat/models.js";
import { plain, readProblem, writeProblem, type Problem } from "../../../scripts/sat/problem.js";
import { minimize } from "../../../scripts/sat/reduce.js";
import { cadical, ours, type Session, type Subject, type Verified } from "../../../scripts/sat/solvers.js";
import { parseAiger, writeAiger } from "../src/aig/aiger.js";
import { evaluate, valueOf } from "../src/aig/graph.js";
import { aigOf } from "../src/aig/model.js";
import { CdclSolver } from "../src/sat/solver.js";
import type { Answer, Budget } from "../src/sat/types.js";
import { random } from "./sat-cnf.js";
import { checks } from "./sat-lib.js";

const { line, end } = checks();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-harness-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const problems = gate();

console.log("[the problems]");
{
  const wrong = [counter(3, 5), counter(4, 9), shiftPair(3, false), shiftPair(3, true), ring(4, false), ring(4, true), queue(1, false), queue(1, true)].filter((m) => explicit(m.model, 11).some((b, k) => b !== m.badAt(k)));
  line(wrong.length === 0, `the structured models are bad at the steps that they say, by a search of their states${wrong.map((m) => `; not ${m.name}`).join("")}`);
  const changed = problems.filter((p) => JSON.stringify(readProblem(new TextEncoder().encode(writeProblem(p)), "")) !== JSON.stringify(p));
  line(changed.length === 0, `${problems.length} problems are the same after they are written and read${changed.length ? `; not ${changed[0]!.name}` : ""}`);
  const bad = ["1 0\np inccnf\n", "p inccnf\n1 2\n", "p inccnf\n1 0 2 0\n", "p inccnf\n1 x 0\n", "p inccnf\np inccnf\n", "p inccnf\nc known yes\n", "p cnf 1 2\n1 0\n"], taken = bad.filter((t) => { try { readProblem(new TextEncoder().encode(t), "x"); return true; } catch { return false; } });
  line(taken.length === 0, `${bad.length} malformed files are refused${taken.length ? `; not ${JSON.stringify(taken[0])}` : ""}`);
}
{
  const counts = noCounts(), found = [];
  for (const p of problems) { const f = await examine(p, ours, {}, counts); if (f) found.push(`${p.name}: ${f.kind}, ${f.detail}`); }
  line(found.length === 0 && ours.incremental && counts.sat > 80 && counts.unsat > 100 && counts.unknown === 0 && counts.proofs === counts.unsat, `the solver is right on them: ${counts.queries} queries with assumptions, ${counts.sat} sat with a model, ${counts.unsat} unsat with a core and a proof${found.length ? `; ${found[0]}` : ""}`);
}

console.log("[solvers with a defect]");
/** the solver with some of its methods replaced */
function faulty(name: string, change: (make: () => CdclSolver) => Partial<Session>, prove: Subject["prove"] = ours.prove): Subject {
  return { name, incremental: true, prove, newSolver: () => {
    const s = new CdclSolver(), own: Session = { newVar: () => s.newVar(), addClause: (c) => s.addClause(c), solve: (a, b) => s.solve(a, b), value: (l) => s.value(l), core: () => s.core(), stats: () => s.stats() };
    return { ...own, ...change(() => s) };
  } };
}
let runs = 0;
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
const silent = { log: (): void => {} };
{
  const wrong: string[] = [];
  let tests = 0, most = 0, before = 0;
  for (const [i, [s, kind, clauses]] of FAULTY.entries()) {
    const out = path.join(dir, `f${i}`), r = await differential(problems, s, out, {}, { ...silent, reductions: 1 }), first = r.findings[0];
    if (!first || r.findings.some((f) => f.finding.kind !== kind)) { wrong.push(`${s.name}: ${first ? r.findings.map((f) => f.finding.kind).join() : "not found"}`); continue; }
    const json = JSON.parse(fs.readFileSync(path.join(first.folder, "finding.json"), "utf8")) as { reduced: { clauses: number; tests: number; least: boolean }; first: { clauses: number } };
    const small = readProblem(fs.readFileSync(path.join(first.folder, "query.icnf")), "x"), again = await examine(small, s);
    tests += json.reduced.tests; most = Math.max(most, small.clauses.length); before += json.first.clauses;
    if (!json.reduced.least || small.clauses.length > clauses) wrong.push(`${s.name}: reduced to ${small.clauses.length} clauses, ${JSON.stringify(json.reduced)}`);
    if (again?.kind !== kind) wrong.push(`${s.name}: the file does not show it again`);
    if (!fs.existsSync(path.join(first.folder, "query.cnf")) || !fs.existsSync(path.join(first.folder, "original.icnf"))) wrong.push(`${s.name}: a file is missing`);
  }
  line(wrong.length === 0, `${FAULTY.length} solvers with a defect, each found and called what it is; the first problem of each is reduced, from ${before} clauses in all to at most ${most} each in ${tests} tests, and its file shows the defect again${wrong.length ? `; ${wrong.join("; ")}` : ""}`);
}

console.log("[the other programs]");
{
  // stand-ins for a solver and for a verified checker: they read the file as the real ones do
  const script = path.join(dir, "solver.mjs");
  fs.writeFileSync(script, `import fs from "node:fs";
const how = process.argv[2], text = fs.readFileSync("query.cnf", "utf8"), lines = text.split("\\n").filter((l) => /^-?\\d/.test(l)).map((l) => l.trim().split(" ").map(Number).slice(0, -1));
const n = Number(/^p cnf (\\d+)/m.exec(text)[1]);
let model = null;
for (let x = 0; x < 2 ** n && !model; x++) if (lines.every((c) => c.some((l) => ((x >> (Math.abs(l) - 1)) & 1) === (l > 0 ? 1 : 0)))) model = Array.from({ length: n }, (_, i) => ((x >> i) & 1 ? i + 1 : -i - 1));
if (how === "crash") process.exit(3);
if (how === "contradict") { console.log("s SATISFIABLE"); process.exit(20); }
if (how === "lie") { if (model) { fs.writeFileSync("proof.lrat", ""); process.exit(20); } console.log("v 1 0"); process.exit(10); }
if (model) { console.log("s SATISFIABLE\\nv " + (how === "model" ? model.map((l) => -l) : model).join(" ") + " 0"); process.exit(10); }
// the empty clause follows from two units, in the formulas that this one is asked
const a = lines.findIndex((c) => c.length === 1 && lines.some((d) => d.length === 1 && d[0] === -c[0])), b = lines.findIndex((c) => c.length === 1 && c[0] === -lines[a][0]);
fs.writeFileSync("proof.lrat", how === "proof" ? \`\${lines.length + 1} 0 \${a + 1} 0\\n\` : \`\${lines.length + 1} 0 \${a + 1} \${b + 1} 0\\n\`);
console.log("s UNSATISFIABLE"); process.exit(20);
`);
  const sat = plain("sat", 2, [[1, 2], [-1]], "sat"), unsat = plain("unsat", 2, [[1, 2], [1], [-1]], "unsat"), both = [sat, unsat];
  const with_ = (how: string): Options => ({ references: [cadical(JSON.stringify([process.execPath, script, how]))], seconds: 60, dir }), kinds = async (o: Options, list: Problem[] = both): Promise<string> => {
    const out: string[] = [];
    for (const p of list) { try { out.push((await examine(p, ours, o))?.kind ?? "right"); } catch (e) { out.push(`stops: ${(e as Error).message.replace(/[^]*?(gave no answer|says SAT|no such|ENOENT)[^]*/, "$1")}`); } }
    return out.join(", ");
  };
  const cases: [string, string, string][] = [["honest", "right, right", "right answers with a model and a proof"], ["model", "reference proof, right", "a wrong model"], ["proof", "right, reference proof", "a wrong proof"], ["lie", "reference proof, reference proof", "wrong answers, seen by their evidence"], ["crash", "stops: gave no answer, stops: gave no answer", "no answer"], ["contradict", "stops: says SAT, stops: says SAT", "an answer that its exit code contradicts"]];
  const wrong: string[] = [];
  for (const [how, want, name] of cases) { const k = await kinds(with_(how)); if (k !== want) wrong.push(`${name}: ${k}`); }
  // without a model or a proof to look at, the answers are compared
  const quiet: Options = { references: [{ ...cadical(JSON.stringify([process.execPath, script, "lie"])), proves: false }], seconds: 60, dir };
  const compared = await kinds(quiet, [sat]);
  if (compared !== "reference") wrong.push(`another answer without evidence: ${compared}`);
  const absent = await kinds({ references: [cadical(JSON.stringify([path.join(dir, "absent")]))], seconds: 60, dir }, [sat]);
  if (!absent.startsWith("stops")) wrong.push(`a program that is not there: ${absent}`);
  line(wrong.length === 0, `another solver: ${cases.map((c) => c[2]).join("; ")}; another answer; a program that is not there: each told apart${wrong.length ? `; not so: ${wrong.join("; ")}` : ""}`);

  const known = [await kinds({}, [{ ...sat, queries: [{ ...sat.queries[0]!, known: "unsat" }] }]), await kinds({}, [{ ...unsat, queries: [{ ...unsat.queries[0]!, known: "sat" }] }])];
  line(known.join() === "known,known", `a known answer that is wrong is reported${known.join() === "known,known" ? "" : `: ${known.join()}`}`);

  const checker = path.join(dir, "checker.mjs");
  // "right": the empty clause from its first two hints, as in the formulas here; the others say the same to every proof
  fs.writeFileSync(checker, `import fs from "node:fs";
const how = process.argv[2], last = fs.readFileSync("proof.lrat", "utf8").trim().split("\\n").at(-1);
console.log(how === "yes" || (how === "right" && /^\\d+ 0 \\d+ \\d+ 0$/.test(last)) ? "s VERIFIED UNSAT" : "c refused");`);
  const v = (how: string): Verified => ({ command: [process.execPath, checker, how] }), counts = noCounts(), units = plain("units", 1, [[1], [-1]], "unsat");
  const starts = async (how: string): Promise<string> => { try { return `${(await differential([units], ours, path.join(dir, "v"), { verified: v(how) }, silent)).findings.length} findings`; } catch (e) { return (e as Error).message.replace("the verified checker ", ""); } };
  const refused = await kinds({ verified: v("no"), dir }, [unsat]), begun = [await starts("right"), await starts("no"), await starts("yes")].join("; "), agreed = await examine(unsat, ours, { verified: v("yes"), dir, edits: 8 }, counts);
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
  const list = instances(), entry = `${"0".repeat(64)}\t3\tsat\tf\tn.xz\thttps://example.org/file/${"a".repeat(32)}?x`;
  const bad = [entry.replace("\t3", "\t0"), entry.replace("sat", "yes"), entry.replace("https", "http"), entry.replace("0".repeat(64), "00"), `${entry}\tx`, `${entry}\n${entry}`, `${"0".repeat(64)}\t3\tsat\tf\t../x\thttps://example.org/x`];
  const taken = bad.filter((t) => { try { parseList(t); return true; } catch { return false; } }), abc = { ...parseList(entry)[0]!, sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" }, bytes = new TextEncoder().encode("abc");
  line(list.length === 58 && list.filter((x) => x.answer === "sat").length === 34 && taken.length === 0 && differs(bytes, abc) === null && differs(bytes.slice(1), abc) === "2 bytes, not 3" && differs(new TextEncoder().encode("abd"), abc) !== null, `the list pins ${list.length} files; ${bad.length} wrong lines are refused${taken.length ? `, not ${taken[0]}` : ""}; a file of another size or with another byte is not the pinned one`);
  const time = (answer: string, seconds: number, propagations: number | null = null): Row["times"][string] => ({ answer, seconds, runs: 1, propagations, own: propagations === null ? null : seconds / 2 });
  const rows: Row[] = [{ name: "a", variables: 1, clauses: 1, known: null, times: { ours: time("sat", 8, 800), C: time("sat", 1) }, proof: null }, { name: "b", variables: 1, clauses: 1, known: null, times: { ours: time("unsat", 2, 800), C: time("unsat", 1) }, proof: null }, { name: "c", variables: 1, clauses: 1, known: null, times: { ours: time("unknown", 10), C: time("unsat", 3) }, proof: null }];
  const [mine, c] = summarize(rows, ["ours", "C"], 10) as [ReturnType<typeof summarize>[0], ReturnType<typeof summarize>[0]], near = (a: number | null, b: number): boolean => a !== null && Math.abs(a - b) < 1e-9;
  line(near(mine.par2, 10) && mine.unknown === 1 && near(mine.propagationsPerSecond, 400) && near(c.par2, 5 / 3) && c.both === 2 && near(c.ratio, 4) && c.propagationsPerSecond === null, "the summary of a small report is the one worked out by hand: PAR-2, the ratio of times, propagations per second");
  const text = table({ format: 1, machine: { processor: "x", processors: 1, memoryGB: 1, system: "x", node: "x", load: loadText(0.5, 0) }, seconds: 10, solvers: ["ours", "C"], incremental: true, summary: [mine, c], formulas: rows, models: [] });
  line(text.includes("TAKEN UNDER LOAD") && text.includes("50% busy before") && !loadText(0.05, 0.1).includes("UNDER LOAD") && text.includes("| ours | 1 | 1 | 1 | 10.00 | - | - | 400 |") && text.includes("over 10"), "the table says under what load it was taken");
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
  const said = [await say("right"), await say("a.aag"), await say("b.aig"), await say("refuses"), await say("", [process.execPath, tool, "zeros"])];
  line(said[0] === null && said[1] === "our text of the file is not that of aigtoaig" && said[2] === "our binary form is not that of aigtoaig" && /^aigtoaig refuses/.test(said[3]!) && /^aigsim runs/.test(said[4]!), `another reader of AIGER files: another text, another binary form, a refusal and another run are each reported${said[0] === null ? "" : `; ${said.join("; ")}`}`);
}

end();
