// The published models (docs/design/0.3-m0-solver.md, 6.2): our reader against AIGER's own tools, BMC against other solvers,
// and the certificate checker with invariants found by a search of the states (M0.8).
//   tsx scripts/sat/models.ts --models DIR [--only TEXT]
//     --aigtoaig COMMAND, --aigsim COMMAND    AIGER's tools, built from the pinned commit; without them our reader and
//                                             writer are compared with each other only
//     --depth N [--ands N]    BMC to step N, of the models of up to so many ANDs (20000) in the cone of their bad literal
//       --cadical COMMAND, --minisat COMMAND, --conflicts N (20000), --propagations N (100000000),
//       --seconds N (300), --out DIR    as differential.ts
//     --certify N             the certificate checker on the models of up to N latches in that cone
//       --states N            the most states to go through (2000); a model with more is left out, and said so
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parseAiger, writeAiger, type AigerFile } from "../../packages/vizlang/src/aig/aiger.js";
import { evaluate, Graph, not, valueOf } from "../../packages/vizlang/src/aig/graph.js";
import { aigOf, coneOfInfluence, type Sequential } from "../../packages/vizlang/src/aig/model.js";
import { solveWithProof } from "../../packages/vizlang/src/sat/prove.js";
import { CdclSolver } from "../../packages/vizlang/src/sat/solver.js";
import { certify, type Certificate, type Invariant } from "../../packages/vizlang/src/trusted/certificate.js";
import { gates, nodes } from "../../packages/vizlang/src/trusted/tseitin.js";
import { random } from "../../packages/vizlang/test/sat-cnf.js";
import { differential } from "./differential.js";
import { bmc } from "./families.js";
import type { Problem } from "./problem.js";
import { cadical, inScratch, minisat, ours, run, words } from "./solvers.js";

const none = new Int32Array(0);
/** The AIGER files of a folder and the folders in it. */
export function* modelFiles(dir: string, only = ""): Iterable<{ name: string; bytes: Uint8Array }> {
  for (const f of (fs.readdirSync(dir, { recursive: true }) as string[]).map((x) => x.replaceAll("\\", "/")).filter((x) => /\.(aig|aag)$/.test(x) && x.includes(only)).sort()) yield { name: f, bytes: fs.readFileSync(path.join(dir, f)) };
}
/** what one bad literal reads; before AIGER 1.9 the outputs stood for bad ones */
export function oneBad(m: Sequential): Sequential | null {
  const bad = m.bad.length > 0 ? m.bad : m.outputs;
  return bad.length === 0 ? null : coneOfInfluence({ ...m, outputs: none, bad: bad.slice(0, 1) }).model;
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
    const m = file.model, rnd = random(bytes.length), shown: AigerFile = { model: { ...m, outputs: Int32Array.of(...m.outputs, ...m.bad, ...m.constraints), bad: none, constraints: none }, text: new Uint8Array(0) }, aig = aigOf(m);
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
  gates(aig, Int32Array.from({ length: size }, (_, n) => n + 1), Int32Array.of(...m.next, ...m.constraints, m.bad[0]!), clauses);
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
  gates(aig, Int32Array.from({ length: nodes(aig) }, (_, n) => n + 1), Int32Array.of(...m.constraints, m.bad[0]!), clauses);
  for (let v = 0; v < nodes(aig); v++) s.newVar();
  for (const c of [...clauses, ...Array.from(m.constraints, (l) => [lit(l)]), [lit(m.bad[0]!)]]) s.addClause(c);
  if (s.solve() === "sat") {
    const c = ask([...r.states, Array.from(m.next, (_, i) => (s.value(1 + m.inputs + i + 1) ? 1 : 0))]);
    if (c.accepted || c.reason !== "no_proof") return { says, refused, wrong: `with a bad state: ${show(c)}` };
    refused++;
  }
  return { says, refused, wrong: null };
}

async function main(): Promise<void> {
  const v = parseArgs({ options: Object.fromEntries(["models", "only", "aigtoaig", "aigsim", "depth", "ands", "cadical", "minisat", "conflicts", "propagations", "seconds", "out", "certify", "states"].map((k) => [k, { type: "string" as const }])) }).values as Record<string, string | undefined>;
  if (!v.models) throw new Error("--models DIR is needed");
  const command = (k: string): string[] | null => (v[k] ? words(v[k]!) : null), wrong: string[] = [], start = performance.now(), lap = (): string => `${((performance.now() - start) / 1000).toFixed(0)} s`;
  if (v.depth === undefined && v.certify === undefined) await inScratch(async (dir) => {
    let n = 0, whole = 0;
    for (const { name, bytes } of modelFiles(v.models!, v.only)) {
      n++;
      if (same(writeAiger(parseAiger(bytes)), bytes)) whole++;
      const why = await readers(bytes, dir, command("aigtoaig"), command("aigsim"));
      if (why) { wrong.push(name); console.log(`WRONG ${name}: ${why}`); }
      if (n % 25 === 0) console.error(`${n} files, ${lap()}`);
    }
    console.log(`${n} files read, ${whole} of them written again byte for byte; ${v.aigtoaig ? "the text and the binary form are those of aigtoaig" : "no aigtoaig"}; ${v.aigsim ? "20 steps are those of aigsim" : "no aigsim"}; ${wrong.length} not so; ${lap()}`);
  });
  if (v.depth !== undefined) {
    const depth = Number(v.depth), most = Number(v.ands ?? 20_000);
    let left = 0, taken = 0;
    const problems = function* (): Iterable<Problem> {
      for (const { name, bytes } of modelFiles(v.models!, v.only)) {
        const m = oneBad(parseAiger(bytes).model);
        if (!m || m.ands.length / 2 > most) { left++; continue; }
        taken++;
        // the folders of some name their answer; that a model is unsafe does not say at which step
        yield bmc({ name, model: m, badAt: name.split("/").includes("safe") ? () => false : null }, depth);
      }
    };
    const { counts: c, findings } = await differential(problems(), ours, path.resolve(v.out ?? "sat-findings"), { budget: { conflicts: Number(v.conflicts ?? 20_000), propagations: Number(v.propagations ?? 100_000_000) }, seconds: Number(v.seconds ?? 300), references: [...(v.cadical ? [cadical(v.cadical)] : []), ...(v.minisat ? [minisat(v.minisat)] : [])] }, { each: (l) => console.error(l) });
    wrong.push(...findings.map((f) => f.name));
    console.log(JSON.stringify(c));
    console.log(`BMC to step ${depth}: ${taken} models of up to ${most} ANDs (${left} larger ones, or with nothing bad, left out), ${c.queries} queries: ${c.sat} sat with a model, ${c.unsat} unsat, ${c.proofs} of them with a proof and ${c.unproved} not proved again in the budget, ${c.unknown} unknown; ${c.compared} answers compared with others; ${findings.length} findings; ${lap()}`);
  }
  if (v.certify !== undefined) {
    const latches = Number(v.certify), most = Number(v.states ?? 2000), left: string[] = [];
    let safe = 0, unsafe = 0, refused = 0;
    for (const { name, bytes } of modelFiles(v.models, v.only)) {
      const m = oneBad(parseAiger(bytes).model);
      if (!m || m.next.length > latches) continue;
      const r = reached(m, most);
      if (!r) { left.push(name); continue; }
      const c = certificates(m, r), parts = name.split("/"), said = parts.includes("safe") ? "safe" : parts.includes("unsafe") ? "unsafe" : null;
      if (r.bad === null) safe++; else unsafe++;
      refused += c.refused;
      const why = c.wrong ?? (said && said !== (r.bad === null ? "safe" : "unsafe") ? `its folder says ${said}` : null);
      if (why) wrong.push(name);
      console.log(`${why ? `WRONG (${why})` : r.bad === null ? "safe, certified" : "unsafe, refused"}: ${name}: ${m.next.length} latches, ${m.inputs} inputs, ${m.ands.length / 2} ANDs in the cone, ${r.states.length} states; ${c.refused} changed sets refused; ${lap()}`);
    }
    console.log(`the certificate checker: ${safe} safe models certified, ${unsafe} unsafe ones refused, ${refused} changed sets refused; ${left.length} models with more than ${most} states left out${left.length ? `: ${left.join(", ")}` : ""}; ${wrong.length} wrong; ${lap()}`);
  }
  if (wrong.length > 0) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
