// The LRAT checker (src/trusted/lrat-check.ts), milestone M0.2 of 0.3: the gates of K1 in docs/design/0.3-m0-proof.md,
// section 7. A bug in this checker can make VIZ print a wrong `proved`, so each gate also shows, by mutations of the
// checker's source, that it sees one.
//   - the listing: the code is the text that the document proves (7.5), and the import lint;
//   - G1: the same verdict at the same step as the definitions, on valid proofs, mutated ones and random streams;
//   - G2: nothing accepted has a satisfiable formula; each single step over small sets keeps satisfiability;
//   - G3: every reason is produced;
//   - G4: every mutation is found, 15 of them by a satisfiable formula that the mutant accepts;
//   - 7.4: every disjunct of every input check, one read of each cell, the attacks.
//   tsx test/sat-checker.ts
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { checkLrat, type LratReason } from "../src/trusted/lrat-check.js";
import { bruteForce, byDefinition, pick, randomCnf, randomProof, rng, satisfiable, stream, type Step } from "./sat-lib.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
type Check = typeof checkLrat;
const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "..", "src");
const read = (file: string): string => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const SOURCE = read(path.join(src, "trusted", "lrat-check.ts"));
const run = (check: Check, f: readonly (readonly number[])[], p: readonly number[]) => check(f, Int32Array.from(p));
const tokens = (text: string): number[] => text.split(/[\s,]+/).map(Number);

console.log("[the listing and the imports]");
{
  const doc = read(path.join(here, "..", "..", "..", "docs", "design", "0.3-m0-proof.md"));
  const listing = /### 2\.2 The code\n\n```ts\n([\s\S]*?)```/.exec(doc)?.[1];
  line(listing === SOURCE, "lrat-check.ts is the listing of docs/design/0.3-m0-proof.md, 2.2");
  const imports = (file: string): string[] => ts.preProcessFile(read(file), true, true).importedFiles.map((i) => i.fileName);
  line(imports(path.join(src, "trusted", "lrat-check.ts")).length === 0, "lrat-check.ts imports nothing");
  // src/trusted imports only from itself; src/sat and src/aig only from these three; the rest of the package, none of
  // them until M1
  const parts = ["sat", "aig", "trusted"];
  const wrong: string[] = [];
  let files = 0;
  for (const entry of fs.readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!entry.endsWith(".ts")) continue;
    const file = path.join(src, entry), part = entry.split(path.sep)[0]!;
    if (parts.includes(part)) files++;
    for (const name of imports(file)) {
      const to = name.startsWith(".") ? path.relative(src, path.resolve(path.dirname(file), name)).split(path.sep)[0]! : name;
      if (part === "trusted" ? to !== "trusted" : parts.includes(part) !== parts.includes(to)) wrong.push(`${entry} imports ${name}`);
    }
  }
  line(files > 1 && wrong.length === 0, `the ${files} files of src/sat, src/aig and src/trusted import nothing else, and nothing else imports them${wrong.length ? `: ${wrong.join("; ")}` : ""}`);
}

console.log("[proofs written by hand]");
{
  // eight clauses over four variables, refuted from a first clause that is RAT and not implied by the others
  const eight = [[1, 2, -3], [-1, -2, 3], [2, 3, -4], [-2, -3, 4], [-1, -3, -4], [1, 3, 4], [-1, 2, 4], [1, -2, -4]];
  const pigeons = [[1, 2], [3, 4], [5, 6], [-1, -3], [-1, -5], [-3, -5], [-2, -4], [-2, -6], [-4, -6]]; // 3 in 2 holes
  const hand: [string, number[][], string][] = [
    ["two opposite units", [[1], [-1]], "1 3 0 1 2 0"],
    ["a repeated literal in the formula", [[1, 1], [-1, -1]], "1 3 0 1 2 0"],
    ["a tautology in the formula, unused", [[1, -1], [2], [-2]], "1 4 0 2 3 0"],
    ["the four clauses over two variables", [[1, 2], [1, -2], [-1, 2], [-1, -2]], "1 5 1 0 1 2 0, 2 1 2 0, 1 6 0 5 3 4 0"],
    ["three pigeons in two holes", pigeons, "1 10 -1 0 4 5 2 3 7 9 0, 1 11 0 10 1 7 8 2 3 6 0"],
    ["a definition, 3 <-> 1 AND 2, by RAT", [[1, 2], [1, -2], [-1, 2], [-1, -2]], "1 5 3 -1 -2 0 0, 1 6 -3 1 0 -5 0, 1 7 -3 2 0 -5 0, 1 8 1 0 1 2 0, 1 9 0 8 3 4 0"],
    ["three RAT groups, each with hints", eight, "1 9 -1 0 -1 5 7 -6 2 7 -8 2 5 0, 1 10 2 0 9 1 3 6 0, 1 11 0 9 10 8 4 6 0"],
  ];
  for (const [name, f, text] of hand) {
    const p = tokens(text);
    line(run(checkLrat, f, p).accepted && byDefinition(f, p).accepted && !satisfiable(f), `${name}: accepted`);
  }
  // a RAT step keeps satisfiability and not the models: 1 is added to {2}, which does not imply it
  const added = run(checkLrat, [[2]], tokens("1 2 1 0 0"));
  line(!added.accepted && added.step === 1 && added.reason === "no_empty_clause", "a clause that is not implied: the step is taken, and nothing is accepted");
}

// ---- the inputs of G1: valid proofs, mutated ones, random streams ----

type Input = [clauses: number[][], proof: number[]];
const LITERALS = [1, -1, 2, -2, 3, -3];
const copySteps = (steps: readonly Step[]): Step[] => steps.map((s) => ("deleted" in s ? { deleted: [...s.deleted] } : { id: s.id, clause: [...s.clause], hints: [...s.hints] }));

/** One mutation of a proof (docs/design/0.3-m0-solver.md, 2.7). */
function mutateProof(rnd: (n: number) => number, clauses: number, steps: readonly Step[]): number[] {
  const t = stream(steps), i = rnd(t.length), all = copySteps(steps), s = pick(rnd, all);
  switch (rnd(12)) {
    case 0: t.splice(i, 1); return t;
    case 1: t.splice(i, 0, t[i]!); return t;
    case 2: t[i] = -t[i]!; return t;
    case 3: t[i] = pick(rnd, [0, 1, 2, 3, -1, 2 ** 31 - 1, -(2 ** 31), t[i]! + 1, t[i]! - 1]); return t;
    case 4: return t.slice(0, i); // cut
    case 5: if ("hints" in s) s.hints.splice(rnd(s.hints.length), 1); break;
    case 6: if ("hints" in s && s.hints.length > 1) { const a = rnd(s.hints.length), b = rnd(s.hints.length); [s.hints[a], s.hints[b]] = [s.hints[b]!, s.hints[a]!]; } break;
    case 7: if ("hints" in s) s.hints.splice(rnd(s.hints.length + 1), 0, (1 + rnd(clauses + all.length)) * (rnd(4) ? 1 : -1)); break; // any id, live or not
    case 8: if ("clause" in s) s.clause.splice(rnd(s.clause.length), 1); break;
    case 9: if ("clause" in s) s.clause.splice(rnd(s.clause.length + 1), 0, pick(rnd, LITERALS)); break;
    case 10: if ("id" in s) s.id += pick(rnd, [-1, 1, 5]); break;
    case 11: all.splice(rnd(all.length + 1), 0, { deleted: [1 + rnd(clauses + all.length)] }); break;
  }
  return stream(all);
}
/** One change to a formula, most often one that makes it easier to satisfy. */
function mutateFormula(rnd: (n: number) => number, clauses: number[][]): number[][] {
  const g = clauses.map((c) => [...c]);
  for (let k = 1 + rnd(3); k > 0; k--) {
    const c = pick(rnd, g);
    const how = rnd(3);
    if (how === 0) c.push(pick(rnd, LITERALS)); else if (how === 1) { const i = rnd(c.length); c[i] = -c[i]!; } else c.splice(0, c.length, 1, -1);
  }
  return g;
}
/** Short streams of steps that look right, over two variables. */
function randomStream(rnd: (n: number) => number): Input {
  const clauses = randomCnf(rnd, 2, rnd(4)), p: number[] = [];
  let id = clauses.length;
  for (let k = 1 + rnd(3); k > 0; k--) {
    if (rnd(5) === 0) { p.push(2, 1 + rnd(id + 1), 0); continue; }
    p.push(1, ++id);
    for (let q = rnd(3); q > 0; q--) p.push(pick(rnd, LITERALS));
    p.push(0);
    for (let q = rnd(5); q > 0; q--) p.push((1 + rnd(id)) * (rnd(4) ? 1 : -1));
    p.push(0);
  }
  return [clauses, p];
}

const reasons = new Set<LratReason>();
/** what the checker does otherwise than the definitions on an input, or null; `unsound` when it accepts a satisfiable formula */
function differs(check: Check, [f, p]: Input): string | null {
  const a = run(check, f, p);
  if (a.accepted && satisfiable(f)) return "unsound";
  const b = byDefinition(f, p);
  if (check === checkLrat && !a.accepted) reasons.add(a.reason);
  return a.accepted === b.accepted && a.step === b.step ? null : `${JSON.stringify(a)}, by definition ${JSON.stringify(b)}`;
}
const battery: Input[] = []; // some inputs of each sort, for the mutations of the checker

console.log("[G1 and G2: against the definitions and enumeration]");
{
  const rnd = rng(1);
  const wrong: string[] = [];
  const ask = (input: Input, keep: boolean): boolean => {
    const why = differs(checkLrat, input);
    if (why !== null) wrong.push(`${JSON.stringify(input)}: ${why}`);
    if (keep) battery.push(input);
    return run(checkLrat, ...input).accepted;
  };
  let valid = 0, refusedValid = 0, rat = 0, deletions = 0, mutants = 0, stillValid = 0, formulas = 0, easier = 0, streams = 0;
  while (valid < 600) {
    const proved = randomProof(rnd, 5);
    if (!proved) continue;
    valid++;
    const { clauses, steps } = proved, p = stream(steps), keep = valid <= 150;
    rat += steps.filter((s) => "hints" in s && s.hints.some((h) => h < 0)).length;
    deletions += steps.filter((s) => "deleted" in s).length;
    if (!ask([clauses, p], keep)) refusedValid++;
    for (let k = 0; k < 20; k++) { mutants++; if (ask([clauses, mutateProof(rnd, clauses.length, steps)], keep && k < 12)) stillValid++; }
    for (let k = 0; k < 6; k++) { const f = mutateFormula(rnd, clauses); formulas++; if (satisfiable(f)) easier++; ask([f, p], false); }
  }
  for (; streams < 20_000; streams++) ask(randomStream(rnd), streams < 1500);
  line(wrong.length === 0, `the verdict and the step of the definitions on ${valid} proofs, ${mutants} mutated ones (${stillValid} still valid), ${formulas} with a mutated formula and ${streams} random streams${wrong.length ? `: ${wrong.length} differ, first ${wrong[0]}` : ""}`);
  line(refusedValid === 0 && rat > 150 && deletions > 100, `every valid proof accepted, with ${rat} steps that have RAT groups and ${deletions} deletions`);
  line(easier > 500, `none of the ${easier} satisfiable formulas accepted`);
}
{
  // larger formulas, with the stub solver's proofs
  const rnd = rng(2);
  let unsat = 0, sat = 0, bad = 0;
  for (let k = 0; k < 120; k++) {
    const n = 8 + rnd(7), f = randomCnf(rnd, n, n * (3 + rnd(4)), 3), r = bruteForce(f);
    if (r.result === "unsat") { unsat++; if (satisfiable(f) || !checkLrat(f, r.proof).accepted) bad++; } else { sat++; if (r.result !== "sat" || !satisfiable(f)) bad++; }
  }
  line(bad === 0 && unsat > 30 && sat > 10, `random formulas of 8 to 14 variables, the stub solver against enumeration: ${unsat} refutations accepted, ${sat} satisfiable`);
}
{
  // every single step over small sets: one taken on a satisfiable formula leaves it satisfiable
  const pool = [[1], [-1], [2], [-2], [1, 2], [1, -2], [-1, 2], [-1, -2], [1, -1], [1, 1], [2, -1, -2], [-2, -2, 1]];
  const formulas: number[][][] = [];
  pool.forEach((a, i) => { formulas.push([a]); pool.slice(i + 1).forEach((b, j) => { formulas.push([a, b]); pool.slice(i + j + 2, 8).forEach((c) => formulas.push([a, b, c])); }); });
  const clauses: number[][] = [[], ...LITERALS.map((l) => [l]), ...LITERALS.flatMap((l) => LITERALS.map((k) => [l, k]))];
  const hintLists = (ids: number, length: number): number[][] => {
    const of: number[][] = [[]];
    for (let from = 0, k = 0; k < length; k++) { const to = of.length; for (; from < to; from++) for (let j = 1; j <= ids; j++) of.push([...of[from]!, j], [...of[from]!, -j]); }
    return of;
  };
  let steps = 0, taken = 0;
  const lost: string[] = [];
  for (const f of formulas) {
    if (!satisfiable(f)) continue;
    const hints = hintLists(f.length, f.length === 1 ? 3 : 2);
    for (const c of clauses) {
      const kept = c.length > 0 && satisfiable([...f, c]);
      for (const h of hints) {
        steps++;
        const r = run(checkLrat, f, [1, f.length + 1, ...c, 0, ...h, 0]);
        if (!r.accepted && r.reason !== "no_empty_clause") continue;
        taken++;
        if (!kept) lost.push(JSON.stringify([f, c, h]));
      }
    }
  }
  line(lost.length === 0 && taken > 1000, `each of the ${steps} single steps over small sets: ${taken} taken, all keep the formula satisfiable${lost.length ? `; not ${lost[0]}` : ""}`);
}

// ---- 7.4: the inputs ----

type Load = (edits: readonly (readonly [string, string])[]) => Check;
/** Allocations over 10^7 cells fail, as when memory runs out, so that no test takes gigabytes. */
const capped = <T extends object>(type: T): T => new Proxy(type, {
  construct(t, args) {
    if (typeof args[0] === "number" && args[0] > 1e7) throw new RangeError("no memory");
    return Reflect.construct(t as never, args) as object;
  },
});
const load: Load = (edits) => {
  let text = SOURCE;
  for (const [from, to] of edits) {
    const n = text.split(from).length - 1;
    if (n !== 1) throw new Error(`the text to replace occurs ${n} times: ${from}`);
    text = text.replace(from, () => to);
  }
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const exports: { checkLrat?: Check } = {};
  new Function("exports", "Int32Array", "Int8Array", js)(exports, capped(Int32Array), capped(Int8Array));
  return exports.checkLrat!;
};
const show = (f: () => ReturnType<Check>): string => {
  try { const r = f(); return r.accepted ? "accepted" : r.reason; } catch (e) { return `throws ${(e as Error).message}`; }
};

const good = (): Int32Array => Int32Array.of(1, 3, 0, 1, 2, 0); // refutes {1}, {-1}
const units = (): number[][] => [[1], [-1]];
/** the same object with another `length` */
const withLength = (x: object, length: unknown): never => new Proxy(x, { get: (t, k) => (k === "length" ? length : Reflect.get(t, k, t)) }) as never;
/** a proof whose last token is `v` */
const withToken = (v: unknown): never => new Proxy(good(), { get: (t, k) => (k === "5" ? v : Reflect.get(t, k, t)) }) as never;
const detached = (): Int32Array => { const p = good(); structuredClone(p.buffer, { transfer: [p.buffer as ArrayBuffer] }); return p; };
let shared: number[][] = [];
const sharedAs = (f: number[][]) => () => (shared = f);

interface Case { name: string; clauses: () => unknown; proof: () => unknown; want: string }
const cases: Case[] = [];
const refuse = (name: string, clauses: () => unknown, proof: () => unknown = good, want: LratReason | "accepted" = "bad_input") => { cases.push({ name, clauses, proof, want }); };
const LITERAL_CASES: [string, unknown][] = [["0", 0], ["-0", -0], ["NaN", NaN], ["1.5", 1.5], ["infinite", Infinity], ["2^30", 2 ** 30], ["-2^30", -(2 ** 30)], ["2^40", 2 ** 40], ["-2^40", -(2 ** 40)], ["a string", "1"], ["a bigint", 1n], ["missing", undefined], ["an object with valueOf", { valueOf: () => 1 }]];
for (const [name, l] of LITERAL_CASES) refuse(`a literal that is ${name}`, () => [[l], [-1]]);
refuse("a 0 inside a clause", () => [[1, 0, 2], [-1]]);
refuse("a hole as a clause", () => [, [-1]]);
refuse("a hole as a literal", () => [[, 1], [-1]]);
refuse("a clause that is a string", () => ["1", [-1]]);
refuse("a clause that is null", () => [null, [-1]]);
refuse("a clause that is like an array", () => [{ length: 1, 0: 1 }, [-1]]);
refuse("a formula that is like an array", () => ({ length: 2, 0: [1], 1: [-1] }));
refuse("a formula that is a string", () => "11");
refuse("a formula that is null", () => null);
refuse("a malformed literal after an empty clause", () => [[], [0]]);
for (const n of [NaN, -1, 1.5, "2"]) {
  refuse(`a formula of length ${n}`, () => withLength(units(), n));
  refuse(`a clause of length ${n}`, () => [withLength([1], n), [-1]]);
  refuse(`a proof of length ${n}`, units, () => withLength(good(), n));
}
refuse("a proof that is an array", units, () => [...good()]);
refuse("a proof that is missing", units, () => undefined);
for (const [name, v] of [["1.5", 1.5], ["2^32", 2 ** 32], ["missing", undefined], ["a bigint", 1n], ["a string", "0"]] as [string, unknown][]) refuse(`a token that is ${name}`, units, () => withToken(v));
refuse("a formula of 2^31 holes", () => new Array(2 ** 31));
refuse("a clause of 2^31 cells", () => [new Array(2 ** 31)], good, "too_large");
refuse("a proof of 2^31 tokens", units, () => withLength(good(), 2 ** 31), "too_large");
refuse("a formula and a proof of 2^31 cells together", units, () => withLength(good(), 2 ** 31 - 4), "too_large");
refuse("no memory for the formula", () => [new Array(2 ** 28)], good, "memory");
refuse("no memory for the cells", units, () => withLength(good(), 2 ** 27), "memory");
refuse("no memory for the variables", () => [[2 ** 30 - 1]], good, "memory");
refuse("an empty clause", () => [[1], []], good, "accepted");
refuse("an empty clause and an empty proof", () => [[]], () => new Int32Array(0), "accepted");
refuse("no clause and no proof", () => [], () => new Int32Array(0), "no_empty_clause");
refuse("a detached proof", units, detached, "no_empty_clause");
refuse("the smallest 32-bit integer as a literal", units, () => Int32Array.of(1, 3, -(2 ** 31), 0, 0), "bad_literal");
refuse("the smallest 32-bit integer as a hint", units, () => Int32Array.of(1, 3, 0, -(2 ** 31), 0), "no_conflict");
refuse("the smallest 32-bit integer as a deleted id", units, () => Int32Array.of(2, -(2 ** 31), 0), "unknown_id");
refuse("an id over the limit", units, () => Int32Array.of(1, 10, 0, 1, 2, 0), "bad_id");
// the attacks: reading one argument runs code that edits the other
refuse("a clause with an iterator of its own", () => [Object.assign([1], { [Symbol.iterator]: function* () { /* nothing */ } })], () => Int32Array.of(1, 2, 0, 1, 0), "no_conflict");
refuse("a proof whose length empties a clause", sharedAs([[1]]), () => { const f = shared; return new (class extends Int32Array { override get length() { f[0]!.length = 0; return 5; } })([1, 2, 0, 1, 0]); }, "no_conflict");
refuse("a proof whose length edits a literal", sharedAs([[1], [2]]), () => { const f = shared; return new (class extends Int32Array { override get length() { f[1]![0] = -1; return 6; } })([...good()]); }, "no_conflict");
refuse("a proof whose class edits a literal", sharedAs([[1], [2]]), () => { const f = shared; return new Proxy(good(), { getPrototypeOf(t) { f[1]![0] = -1; return Reflect.getPrototypeOf(t); }, get: (t, k) => Reflect.get(t, k, t) }); }, "no_conflict");
/** the satisfiable formula is written anew for each call: an attack edits it */
const answer = (check: Check, c: Case): string => { const f = c.clauses() as number[][]; const fresh = f === shared ? (shared = f.map((x) => [...x])) : f; return show(() => check(fresh, c.proof() as Int32Array)); };

console.log("[7.4: the inputs]");
const original = load([]);
{
  const wrong = cases.map((c) => [c, answer(original, c)] as const).filter(([c, got]) => got !== c.want);
  line(wrong.length === 0, `${cases.length} inputs, each with its reason${wrong.map(([c, got]) => `; ${c.name}: ${got}, not ${c.want}`).join("")}`);
  for (const c of cases) if (c.want !== "accepted") reasons.add(c.want as LratReason);

  // one read of each cell, and the formula before the proof
  const reads: string[] = [];
  const spy = <T extends object>(x: T, name: string): T => {
    const inner = new Map<PropertyKey, unknown>();
    return new Proxy(x, {
      getPrototypeOf(t) { reads.push(`${name}'s class`); return Reflect.getPrototypeOf(t); },
      get(t, k) {
        reads.push(`${name}.${String(k)}`);
        const v: unknown = Reflect.get(t, k, t);
        if (typeof v !== "object" || v === null) return v;
        if (!inner.has(k)) inner.set(k, spy(v, `${name}.${String(k)}`));
        return inner.get(k);
      },
    });
  };
  const r = checkLrat(spy([[1], [-1, 2], [-2]], "formula"), spy(Int32Array.of(1, 4, 0, 1, 2, 3, 0), "proof"));
  const twice = reads.filter((x, i) => reads.indexOf(x) !== i), firstOfProof = reads.findIndex((x) => x.startsWith("proof"));
  line(r.accepted && reads.length > 15 && twice.length === 0 && !reads.slice(firstOfProof).some((x) => x.startsWith("formula")), `${reads.length} reads of the arguments, none twice, the formula's before the proof's${twice.length ? `: ${twice.join(", ")}` : ""}`);
}

// ---- G4 and the mutations of 7.4 ----

console.log("[the mutations that accept a satisfiable formula]");
{
  const RAT = "1 2 1 0 0, 1 3 0 2 1 0";
  const unsound: [name: string, edits: [string, string][], clauses: number[][], proof: string, reason: LratReason][] = [
    ["a 0 is allowed inside a clause", [["l === 0 || ", ""]], [[1, 0, 2], [-1]], "1 3 0 1 2 0", "bad_input"],
    ["ids may go down", [["id <= last || ", ""]], [[1], [-2], [-2]], "1 1 1 0 1 0, 1 2 2 0 0, 1 4 0 2 3 0", "bad_id"],
    ["the clause enters F before its check", [["    let h = cEnd + 1;\n", "    start[id] = c;\n    let h = cEnd + 1;\n"]], [[1]], "1 2 0 2 0", "unknown_id"],
    ["a satisfied hint counts as falsified", [['if (v > 0) return "not_unit";', ""]], [[1], [1]], "1 3 0 1 2 0", "not_unit"],
    ["with two unassigned literals, the last is the unit", [['if (unit !== 0) return "not_unit";', ""]], [[1, 2], [-2]], "1 3 0 1 2 0", "not_unit"],
    ["no undo at the end of a step", [["    undo(0);\n", ""]], [[1]], "1 2 3 0 0, 1 3 0 2 0", "no_conflict"],
    ["no undo between RAT groups", [["        undo(base);\n", ""]], [[-1, 2], [2, 3], [2, -3], [-1, 4], [-1, -4]], "1 6 1 0 -1 2 3 -4 3 -5 0, 1 7 0 6 4 5 0", "not_unit"],
    ["a missing RAT group is skipped", [['cell[h] !== -j) return no("rat_candidates")', "cell[h] !== -j) continue"]], [[-1]], RAT, "rat_candidates"],
    ["the scan stops before the last id", [["j <= last", "j < last"]], [[2], [-1]], "1 3 1 0 0, 1 4 0 3 2 0", "rat_candidates"],
    ["the scan looks for the pivot, not its complement", [["!has(d, -pivot)", "!has(d, pivot)"]], [[-1]], RAT, "rat_candidates"],
    ["a RAT group needs no conflict", [['if (r !== "conflict") return', 'if (r !== "conflict" && r !== "open") return']], [[-1, 2], [-1, -2]], "1 3 1 0 -1 -2 0, 1 4 0 3 1 2 0", "no_conflict"],
    ["a false literal closes a RAT group", [["if (v > 0) done = true;", "if (v !== 0) done = true;"]], [[-1, 2], [-2]], "1 3 1 2 0 -1 0, 1 4 0 2 1 3 0", "no_conflict"],
    ["the empty clause may go to the RAT part", [['if (c === cEnd) return no("no_conflict");', ""]], [[1]], "1 2 0 0", "no_conflict"],
    ["the test for a repeated variable is removed (the trail overflows)", [['      if (value(l) !== 0) return no("repeated_variable");\n', ""]], [[2]], "1 2 1 1 1 1 1 1 1 1 1 1 2 0 1 0, 1 3 0 1 0", "repeated_variable"],
    ["the trail has formulaVars cells", [["trail = new Int32Array(vars)", "trail = new Int32Array(formulaVars)"]], [[2], [1, 2]], "1 3 1 3 2 0 1 0, 1 4 0 1 0", "no_conflict"],
  ];
  const table = read(path.join(here, "..", "..", "..", "docs", "design", "0.3-m0-proof.md"));
  for (const [name, edits, f, text, reason] of unsound) {
    // the formula without its malformed 0 is satisfiable: the mutant is wrong to accept
    const easy = satisfiable(f.map((c) => c.filter((l) => l !== 0))), row = `| \`${text}\` | \`${reason}\` |`;
    const mutant = show(() => run(load(edits), f, tokens(text))), checker = show(() => run(checkLrat, f, tokens(text)));
    line(easy && mutant === "accepted" && checker === reason && table.includes(row), `${name}: the mutant accepts ${JSON.stringify(f)}, and the checker answers ${checker}${table.includes(row) ? "" : " (not in the table of 7.1)"}`);
  }
  line(unsound.length === (/\| Mutation of the checker[^\n]*\n\|[-|]*\n((?:\|.*\n)*)/.exec(table)?.[1]?.trimEnd().split("\n").length ?? -1), "they are the mutations of the table of 7.1");
}

console.log("[the mutations that change the format or an input check]");
{
  battery.push([[[2]], tokens("1 2 1 0 -1 0, 1 3 0 0")]); // a group for a clause without the complement of the pivot
  const format: [name: string, edits: [string, string][]][] = [
    ["a deleted clause stays usable", [["        start[id] = 0;\n", ""]]],
    ["deleting an unknown id is ignored", [['if (live(id) === 0) return no("unknown_id");', "if (live(id) === 0) continue;"]]],
    ["hints after a conflict are ignored", [['h + 1 === to ? "conflict" : "after_conflict"', '"conflict"']]],
    ["a repeated literal counts as a second literal", [["v === 0 && l !== unit", "v === 0"]]],
    ["leftover RAT groups are ignored", [['if (h < hEnd) return no("rat_candidates");', ""]]],
    ["any token starts a deletion", [["if (cell[i] === 2)", "if (cell[i] !== 1)"]]],
    ["an unfinished last list is accepted", [["return i < end ? i : -1;", "return i;"]]],
    ["cell 0 is used for a clause", [["let cells = 1;", "let cells = 0;"], ["  at = 1;\n", "  at = 0;\n"], ["let at = 1;", "let at = 0;"]]],
  ];
  for (const [name, edits] of format) {
    const check = load(edits), hits = battery.map((x) => differs(check, x)).filter((w) => w !== null);
    line(hits.length > 0 && !hits.includes("unsound"), `${name}: differs from the definitions on ${hits.length} of ${battery.length} inputs, and accepts no satisfiable formula`);
  }

  const inputs: [string, string][] = [
    ['if (!Array.isArray(clauses)) return no("bad_input");', ""],
    ['if (!isSize(m)) return no("bad_input");', ""],
    ['if (!Array.isArray(c)) return no("bad_input");', ""],
    ['if (!isSize(n)) return no("bad_input");', ""],
    ['if (!(proof instanceof Int32Array)) return no("bad_input");', ""],
    ['if (!isSize(length)) return no("bad_input");', ""],
    ["Number.isInteger(n) && (n as number) >= 0", "(n as number) >= 0"],
    ["Number.isInteger(n) && (n as number) >= 0", "Number.isInteger(n)"],
    ["!Number.isInteger(l) || ", ""],
    ["l === 0 || ", ""],
    [" || l > MAX_VAR", ""],
    [" || l < -MAX_VAR", ""],
    ['typeof t !== "number" || ', ""],
    [" || (t | 0) !== t", ""],
    ['if (cells > MAX_CELLS) return no("too_large");', ""],
    ['if (end > MAX_CELLS) return no("too_large");', ""],
    [" || id > maxId", ""],
    ['if (Math.abs(l) > vars) return no("bad_literal");', ""],
    ["if (n === 0) empty = true;", "if (n === 0) return { accepted: true, step };"],
    ["if (empty) return { accepted: true, step };", ""],
    // the order of the reads
    ["  let formula: Int32Array;", "  void proof.length;\n  let formula: Int32Array;"],
    ["  let formula: Int32Array;", "  void (proof instanceof Int32Array);\n  let formula: Int32Array;"],
    ["for (let k = 0; k < sizes[i]!; k++) {\n      const l = parts[i]![k]!;", "for (const l of parts[i]!) {"],
  ];
  const found: string[] = [], missed: string[] = [];
  let accepted = 0;
  for (const [from, to] of inputs) {
    const check = load([[from, to]]);
    const hit = cases.map((c) => answer(check, c)).filter((got, i) => got !== cases[i]!.want);
    if (hit.length > 0) found.push(from); else missed.push(from);
    if (hit.includes("accepted")) accepted++;
  }
  line(missed.length === 0, `${found.length} mutations of the input checks and of the order of the reads: each changes an answer, and ${accepted} accept an input they must refuse${missed.length ? `; not found: ${missed.join("; ")}` : ""}`);
}

console.log("[G3: the reasons]");
{
  const all = [...SOURCE.slice(0, SOURCE.indexOf("export type LratResult")).matchAll(/"(\w+)"/g)].map((m) => m[1] as LratReason);
  const missing = all.filter((r) => !reasons.has(r));
  line(all.length === 14 && missing.length === 0, `each of the ${all.length} reasons is produced${missing.length ? `: not ${missing.join(", ")}` : ""}`);
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
if (failures) process.exit(1);
