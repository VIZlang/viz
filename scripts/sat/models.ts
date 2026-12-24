// The published models (docs/design/0.3-m0-solver.md, 6.2): our reader against AIGER's own tools, BMC against other solvers,
// and the certificate checker with invariants found by a search of the states (M0.8).
//   tsx scripts/sat/models.ts --models DIR [--only TEXT]
//     --aigtoaig COMMAND, --aigsim COMMAND    AIGER's tools, built from the pinned commit; without them our reader and
//                                             writer are compared with each other only
//     --depth N [--ands N]    BMC to step N, of the models of up to so many ANDs (20000) in the cone of their bad literal
//       --cadical COMMAND, --minisat COMMAND, --conflicts N (20000), --propagations N (100000000),
//       --seconds N (300), --out DIR    as differential.ts
//     --certify N             the certificate checker on the models of up to N latches in that cone
//       --states N            the most states to go through (2000)
// Every bad literal of a model is looked at, each as a model of its own. What is left out is named. It ends with 1 if something is
// wrong, if nothing was looked at, and if BMC does not show what it was asked to (check.ts, shownNothing). An option of a mode that
// is not asked for is refused.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAiger, writeAiger, type AigerFile } from "../../packages/vizlang/src/aig/aiger.js";
import { evaluate, Graph, not, valueOf } from "../../packages/vizlang/src/aig/graph.js";
import { aigOf, coneOfInfluence, type Sequential } from "../../packages/vizlang/src/aig/model.js";
import { solveWithProof } from "../../packages/vizlang/src/sat/prove.js";
import { CdclSolver } from "../../packages/vizlang/src/sat/solver.js";
import { certify, type Certificate, type Invariant } from "../../packages/vizlang/src/trusted/certificate.js";
import { gates, nodes } from "../../packages/vizlang/src/trusted/tseitin.js";
import { random } from "../../packages/vizlang/test/sat-cnf.js";
import { shownNothing, type Options } from "./check.js";
import { differential, told } from "./differential.js";
import { bmc } from "./families.js";
import { leftOut, MOST_SECONDS, values, whole } from "./options.js";
import type { Problem } from "./problem.js";
import { cadical, inScratch, minisat, ours, run, words } from "./solvers.js";

const none = new Int32Array(0);
/** The AIGER files of a folder and the folders in it. */
export function* modelFiles(dir: string, only = ""): Iterable<{ name: string; bytes: Uint8Array }> {
  for (const f of (fs.readdirSync(dir, { recursive: true }) as string[]).map((x) => x.replaceAll("\\", "/")).filter((x) => /\.(aig|aag)$/.test(x) && x.includes(only)).sort()) yield { name: f, bytes: fs.readFileSync(path.join(dir, f)) };
}
/** The model once for each bad literal, with only what that one reads; before AIGER 1.9 the outputs stood for bad ones. If there are
 *  several, the name says which it is. */
export function properties(name: string, m: Sequential): { name: string; model: Sequential }[] {
  const bad = m.bad.length > 0 ? m.bad : m.outputs;
  return Array.from(bad, (b, i) => ({ name: bad.length === 1 ? name : `${name}, bad literal ${i + 1} of ${bad.length}`, model: coneOfInfluence({ ...m, outputs: none, bad: Int32Array.of(b) }).model }));
}
/** An AIGER file; an exception names it. */
export function aiger(name: string, bytes: Uint8Array): AigerFile {
  try { return parseAiger(bytes); } catch (e) { throw new Error(`${name}: ${(e as Error).message}`); }
}
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.compare(a, b) === 0;

/** What differs between our reader and AIGER's tools on a file, or null. `aigtoaig` turns our text into its binary form, and
 *  the file into its text; `aigsim` runs the model, with the bad literals and the constraints as outputs, on inputs drawn at
 *  random, and a latch without an initial value begins at 0. */
export async function readers(bytes: Uint8Array, dir: string, aigtoaig: string[] | null, aigsim: string[] | null, steps = 20): Promise<string | null> {
  const file = parseAiger(bytes), text = writeAiger(file, "text"), binary = writeAiger(file), at = (f: string): string => path.join(dir, f);
  if (!same(writeAiger(parseAiger(text), "text"), text) || !same(writeAiger(parseAiger(binary)), binary)) return "our own forms differ";
  if (aigtoaig) {
    for (const f of ["a.aag", "b.aig"]) fs.rmSync(at(f), { force: true });
    fs.writeFileSync(at("a.aig"), bytes);
    fs.writeFileSync(at("b.aag"), text);
    for (const [from, to] of [["a.aig", "a.aag"], ["b.aag", "b.aig"]] as const) {
      const r = await run([...aigtoaig, from, to], dir, 60);
      if (r.code !== 0) return `aigtoaig refuses ${from}: ${r.output.trim().slice(0, 200)}`;
    }
    if (!same(fs.readFileSync(at("a.aag")), text)) return "our text of the file is not that of aigtoaig";
    if (!same(fs.readFileSync(at("b.aig")), binary)) return "our binary form is not that of aigtoaig";
  }
  if (aigsim) {
    const m = file.model, rnd = random(bytes.length), shown: AigerFile = { model: { ...m, outputs: Int32Array.from([...m.outputs, ...m.bad, ...m.constraints]), bad: none, constraints: none }, text: new Uint8Array(0) }, aig = aigOf(m);
    fs.writeFileSync(at("c.aig"), writeAiger(shown));
    let state: number[] = Array.from(m.init, (v) => (v === 1 ? 1 : 0)), want = "", inputs = "";
    for (let k = 0; k < steps; k++) {
      const x = Array.from({ length: m.inputs }, () => rnd(2)), v = evaluate(aig, [...x, ...state]), of = (list: Int32Array): number[] => Array.from(list, (l) => valueOf(v, l)), next = of(m.next);
      inputs += `${x.join("")}\n`;
      // aigsim prints the outputs after it has moved the latches on, so an output that is itself a latch shows its next value
      const outputs = Array.from(shown.model.outputs, (l) => { const j = (l >> 1) - 1 - m.inputs; return j >= 0 && j < state.length ? next[j]! ^ (l & 1) : valueOf(v, l); });
      want += `${state.join("")} ${x.join("")} ${outputs.join("")} ${next.join("")}\n`;
      state = next;
    }
    fs.writeFileSync(at("c.stim"), `${inputs}.\n`);
    const r = await run([...aigsim, "-2", "c.aig", "c.stim"], dir, 60), got = r.output.split("\n").slice(0, steps).join("\n");
    if (r.code !== 0 || `${got}\n` !== want) return `aigsim runs the model in another way: ${r.output.length < 400 ? r.output : `step ${want.split("\n").findIndex((l, i) => l !== got.split("\n")[i])}`}`;
  }
  return null;
}

/** The states that a model can reach under its constraints, found by asking the solver for successors, or null if they are
 *  more than `most`. Nothing rests on it: the certificate checker says whether it is an invariant. */
export function reached(m: Sequential, most: number): { states: number[][]; bad: number | null } | null {
  const free = m.init.reduce((n, v) => n + (v < 0 ? 1 : 0), 0), aig = aigOf(m), size = nodes(aig), lit = (l: number): number => (l & 1 ? -1 : 1) * ((l >> 1) + 1);
  if (2 ** free > most) return null;
  const clauses: number[][] = [[-1]], solver = new CdclSolver();
  gates(aig, Int32Array.from({ length: size }, (_, n) => n + 1), Int32Array.from([...m.next, ...m.constraints, m.bad[0]!]), clauses);
  for (let v = 0; v < size; v++) solver.newVar();
  for (const c of [...clauses, ...Array.from(m.constraints, (l) => [lit(l)])]) solver.addClause(c);
  const states: number[][] = [], add = (s: number[]): void => { states.push(s); };
  for (let x = 0; x < 2 ** free; x++) { let i = 0; add(Array.from(m.init, (v) => (v < 0 ? (x >> i++) & 1 : v))); }
  // a successor that is new; `seen` is assumed, so that the question of a bad state is not limited by it
  const seen = solver.newVar(), block = (s: number[]): void => solver.addClause([-seen, ...s.map((b, i) => (b ? -1 : 1) * lit(m.next[i]!))]);
  states.forEach(block);
  let bad: number | null = null;
  for (let k = 0; k < states.length; k++) {
    const here = states[k]!.map((b, i) => (b ? 1 : -1) * (1 + m.inputs + i + 1));
    if (bad === null && solver.solve([...here, lit(m.bad[0]!)]) === "sat") bad = k;
    while (solver.solve([seen, ...here]) === "sat") {
      const s = Array.from(m.next, (l) => (solver.value(lit(l)) ? 1 : 0));
      add(s); block(s);
      if (states.length > most) return null;
    }
  }
  return { states, bad };
}
/** the set of states as a circuit over the latches */
export function invariantOf(latches: number, states: readonly number[][]): Invariant {
  const g = new Graph(), l = Array.from({ length: latches }, () => g.leaf());
  const { aig, roots } = g.compact([states.reduce((any, s) => g.or(any, s.reduce((all, b, i) => g.and(all, b ? l[i]! : not(l[i]!)), 1)), 0)]);
  return { leaves: latches, ands: aig.ands, output: roots[0]! };
}
/** What the certificate checker says of the reached states, and what is wrong with that, or null: accepted exactly when none
 *  is bad; refused without a state, for up to `changes` of them, and with a bad one. */
export function certificates(m: Sequential, r: { states: number[][]; bad: number | null }, changes = 5): { says: Certificate; refused: number; wrong: string | null } {
  const model = { ...m, bad: m.bad[0]! }, ask = (states: number[][]): Certificate => certify(model, invariantOf(m.next.length, states), (c) => { const p = solveWithProof(c); return p.result === "unsat" ? p.proof : undefined; });
  const says = ask(r.states), show = (c: Certificate): string => JSON.stringify(c);
  if (r.bad !== null) return { says, refused: 0, wrong: !says.accepted && "query" in says && says.query === "bad" && says.reason === "no_proof" ? null : `a bad state is reached, and ${show(says)}` };
  if (!says.accepted) return { says, refused: 0, wrong: `no bad state is reached, and ${show(says)}` };
  let refused = 0;
  for (let k = 0; k < Math.min(changes, r.states.length); k++) {
    const without = Math.floor((k * r.states.length) / Math.min(changes, r.states.length)), c = ask(r.states.filter((_, i) => i !== without));
    if (c.accepted || c.reason !== "no_proof") return { says, refused, wrong: `without the reached state ${without}: ${show(c)}` };
    refused++;
  }
  const s = new CdclSolver(), aig = aigOf(m), clauses: number[][] = [[-1]], lit = (l: number): number => (l & 1 ? -1 : 1) * ((l >> 1) + 1);
  gates(aig, Int32Array.from({ length: nodes(aig) }, (_, n) => n + 1), Int32Array.from([...m.constraints, m.bad[0]!]), clauses);
  for (let v = 0; v < nodes(aig); v++) s.newVar();
  for (const c of [...clauses, ...Array.from(m.constraints, (l) => [lit(l)]), [lit(m.bad[0]!)]]) s.addClause(c);
  if (s.solve() === "sat") {
    const c = ask([...r.states, Array.from(m.next, (_, i) => (s.value(1 + m.inputs + i + 1) ? 1 : 0))]);
    if (c.accepted || c.reason !== "no_proof") return { says, refused, wrong: `with a bad state: ${show(c)}` };
    refused++;
  }
  return { says, refused, wrong: null };
}

type Log = (line: string) => void;
/** Returns the exit code. */
export async function main(args: string[], log = console.log as Log, each = console.error as Log): Promise<number> {
  const v = values(args, ["models", "only", "aigtoaig", "aigsim", "depth", "ands", "cadical", "minisat", "conflicts", "propagations", "seconds", "out", "certify", "states"], {
    needs: { ...Object.fromEntries(["ands", "cadical", "minisat", "conflicts", "propagations", "out"].map((k) => [k, ["depth"]])), seconds: ["cadical", "minisat"], states: ["certify"] },
    apart: ["aigtoaig", "aigsim"].flatMap((k) => ["depth", "certify"].map((mode) => [k, mode])),
  });
  if (!v.models) throw new Error("--models DIR is needed");
  const depth = whole(v, "depth"), ands = whole(v, "ands", 20_000), latches = whole(v, "certify"), states = whole(v, "states", 2000, 1);
  const o: Options = { budget: { conflicts: whole(v, "conflicts", 20_000), propagations: whole(v, "propagations", 100_000_000) }, seconds: whole(v, "seconds", 300, 1, MOST_SECONDS), references: [...(v.cadical ? [cadical(v.cadical)] : []), ...(v.minisat ? [minisat(v.minisat)] : [])] };
  const command = (k: string): string[] | null => (v[k] ? words(v[k]!) : null), start = performance.now(), lap = (): string => `${((performance.now() - start) / 1000).toFixed(0)} s`;
  const wrong: string[] = [], empty: string[] = [];
  if (depth === undefined && latches === undefined) await inScratch(async (dir) => {
    let n = 0, whole = 0;
    for (const { name, bytes } of modelFiles(v.models!, v.only)) {
      n++;
      if (same(writeAiger(aiger(name, bytes)), bytes)) whole++;
      const why = await readers(bytes, dir, command("aigtoaig"), command("aigsim"));
      if (why) { wrong.push(name); log(`WRONG ${name}: ${why}`); }
      if (n % 25 === 0) each(`${n} files, ${lap()}`);
    }
    if (n === 0) empty.push("there was no AIGER file");
    log(`${n} files read, ${whole} of them written again byte for byte; ${v.aigtoaig ? "the text and the binary form are those of aigtoaig" : "no aigtoaig"}; ${v.aigsim ? "20 steps are those of aigsim" : "no aigsim"}; ${wrong.length} not so; ${lap()}`);
  });
  /** the models with each of their bad literals that `why` has nothing against; the others are named in `left` */
  const left: { name: string; why: string }[] = [];
  const all = function* (why: (m: Sequential) => string | null): Iterable<{ file: string; name: string; model: Sequential }> {
    for (const { name: file, bytes } of modelFiles(v.models!, v.only)) {
      const list = properties(file, aiger(file, bytes).model);
      if (list.length === 0) left.push({ name: file, why: "nothing is bad in them" });
      for (const x of list) { const not = why(x.model); if (not) left.push({ name: x.name, why: not }); else yield { file, ...x }; }
    }
  };
  if (depth !== undefined) {
    let taken = 0;
    const problems = function* (): Iterable<Problem> {
      for (const { name, model } of all((m) => (m.ands.length / 2 > ands ? `more than ${ands} ANDs` : null))) {
        taken++;
        // the folders of some name their answer; that a model is unsafe does not say at which step, or for which bad literal
        yield bmc({ name, model, badAt: name.split("/").includes("safe") ? () => false : null }, depth);
      }
    };
    const { counts: c, findings } = await differential(problems(), ours, path.resolve(v.out ?? "sat-findings"), o, { log, each });
    for (const f of findings) wrong.push(f.name);
    log(JSON.stringify(c));
    leftOut(left.splice(0)).forEach(log);
    log(`BMC to step ${depth}: ${taken} models of up to ${ands} ANDs, ${told(c, o)}; ${findings.length} findings; ${lap()}`);
    const why = findings.length > 0 ? null : shownNothing(c, o);
    if (why) empty.push(why);
  }
  if (latches !== undefined) {
    const files = new Map<string, { bad: number }>();
    let safe = 0, unsafe = 0, refused = 0;
    for (const { file, name, model: m } of all((x) => (x.next.length > latches ? `more than ${latches} latches` : null))) {
      const r = reached(m, states), seen = files.get(file) ?? { bad: 0 };
      files.set(file, seen);
      if (!r) { left.push({ name, why: `more than ${states} states` }); continue; }
      const c = certificates(m, r);
      if (r.bad === null) safe++; else { unsafe++; seen.bad++; }
      refused += c.refused;
      const why = c.wrong ?? (r.bad !== null && file.split("/").includes("safe") ? "its folder says safe" : null);
      if (why) wrong.push(name);
      log(`${why ? `WRONG (${why})` : r.bad === null ? "safe, certified" : "unsafe, refused"}: ${name}: ${m.next.length} latches, ${m.inputs} inputs, ${m.ands.length / 2} ANDs in the cone, ${r.states.length} states; ${c.refused} changed sets refused; ${lap()}`);
    }
    const partly = new Set(left.map((x) => x.name.replace(/, bad literal .*/, "")));
    for (const [file, x] of files) if (file.split("/").includes("unsafe") && x.bad === 0 && !partly.has(file)) { wrong.push(file); log(`WRONG (its folder says unsafe): ${file}`); }
    leftOut(left).forEach(log);
    log(`the certificate checker: ${safe} safe models certified, ${unsafe} unsafe ones refused, ${refused} changed sets refused; ${left.length} left out; ${wrong.length} wrong; ${lap()}`);
    if (safe + unsafe === 0) empty.push("no model was certified or refused");
  }
  for (const why of empty) log(`FAILED: the run shows nothing: ${why}`);
  return wrong.length > 0 || empty.length > 0 ? 1 : 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
