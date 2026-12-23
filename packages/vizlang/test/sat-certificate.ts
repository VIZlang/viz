// The certificate checker (src/trusted/certificate.ts), milestone M0.8 of 0.3: the gates of K2 in
// docs/design/0.3-m0-proof.md, 7.3, 7.4 and 7.5. A bug here can make VIZ print a wrong `proved`, so the reference is an
// explicit search over the states of small models, and each gate shows by mutations that it sees such a bug.
//   - the listing, and the imports: only the two other trusted files;
//   - every set of states as an invariant: accepted exactly when the three conditions hold by enumeration, and refused at
//     the first query that does not; the reachable set accepted exactly on the safe models; the reachable set less a
//     state, or with a bad one, refused;
//   - no certificate and no provider of proofs, hostile ones too, makes an unsafe model accepted;
//   - the inputs refused, one read of each cell in the order of the proof, and every mutation found.
// The provider of the right proofs is the solver (src/sat/prove.ts). On a part of the models the stub of sat-lib.ts, which
// shares nothing with it, has to give the same verdicts. The runs on the small HWMCC models are M0.8's too, and come when
// M0.7 has the files.
//   tsx test/sat-certificate.ts
import path from "node:path";
import { evaluate, valueOf } from "../src/aig/graph.js";
import * as certificate from "../src/trusted/certificate.js";
import { solveWithProof } from "../src/sat/prove.js";
import type { Invariant, Model, Refute } from "../src/trusted/certificate.js";
import * as lratCheck from "../src/trusted/lrat-check.js";
import type * as tseitin from "../src/trusted/tseitin.js";
import { checks, pick, rng, solveOn } from "./sat-lib.js";
import { compile, importsIn, importsOf, listing, read, spy, SRC, twice, withLength, type Edit } from "./sat-mutate.js";

const { line, end } = checks();
type Rnd = (n: number) => number;
type Certify = typeof certificate.certify;
const { certify } = certificate;
const FILE = path.join(SRC, "trusted", "certificate.ts"), SOURCE = read(FILE), TSEITIN = read(path.join(SRC, "trusted", "tseitin.ts"));
/** a mutant: of certificate.ts, or of tseitin.ts below it. Both are compiled here, so that no array is too large. */
const mutant = (edits: readonly Edit[], below: readonly Edit[] = []): Certify =>
  compile<typeof certificate>(SOURCE, edits, { "./lrat-check.js": lratCheck, "./tseitin.js": compile<typeof tseitin>(TSEITIN, below) }).certify;

/** what was said of each formula: it is always the same, and the mutants ask again what certify asked */
const answered = new Map<string, Int32Array | undefined>();
/** The solver as the provider of proofs, or, with the number of leaves of a model, the stub: it has to know the variables
 *  that decide the others, which are those of the leaves. */
const provider = (leaves: number): Refute => (clauses) => {
  let key = String.fromCharCode(leaves); // a character for each literal: these formulas have few variables
  for (const c of clauses) { for (const l of c) key += String.fromCharCode(0x4000 + l); key += ";"; }
  if (!answered.has(key)) {
    const used = new Set(clauses.flat().map(Math.abs));
    const r = leaves === 0 ? solveWithProof(clauses) : solveOn(Array.from({ length: leaves }, (_, i) => i + 2).filter((v) => used.has(v)))(clauses);
    if (r.result === "unknown") throw new Error("the solver gives no answer"); // it has no limit that these formulas reach
    answered.set(key, r.result === "unsat" ? r.proof : undefined);
  }
  return answered.get(key)?.slice();
};
const PROVER = provider(0), STUB = provider;
const leavesOf = (m: Model): number => m.inputs + m.next.length;
const text = (m: Model, i?: Invariant): string => JSON.stringify([m, i], (_, v: unknown) => (v instanceof Int32Array ? [...v] : v));

console.log("[the listing]");
line(listing("### 4.3 The code") === SOURCE, "certificate.ts is the listing of docs/design/0.3-m0-proof.md, 4.3");
line(importsOf(FILE).join() === "./lrat-check.js,./tseitin.js", "it imports lrat-check.ts and tseitin.ts, and nothing else");
{
  // the other ways to run code that the file does not have, each added to it
  const ways = ['export const x = import("./" + "../aig/graph.js");', 'export const x = import(`${"."}/y.js`);', 'export const x = import("../aig/graph.js");', 'export * from "../aig/graph.js";', 'export const x = require("x");', 'import x = require("x");', 'export const x = eval("1");', 'export const x = new Function("return 1");', 'export const x = globalThis;', 'export const x = process.getBuiltinModule("fs");'];
  const unseen = ways.filter((w) => importsIn(`${SOURCE}\n${w}\n`).length !== 3);
  line(unseen.length === 0, `${ways.length} other ways to bring code in, computed ones too, are seen${unseen.length ? `; not: ${unseen.join(" ")}` : ""}`);
}

// ---- the reference: the states of a model, one by one ----

const bitsOf = (x: number, n: number): number[] => Array.from({ length: n }, (_, i) => (x >> i) & 1);
interface Facts {
  states: number;
  /** the least set with every initial state and every successor by a step under the constraints */
  reach: boolean[];
  /** states that are bad under the constraints, for some input */
  bad: boolean[];
  /** states where some constraint is false for every input */
  blocked: boolean[];
  safe: boolean;
  /** the first of the three conditions that a set of states does not meet */
  fails: (set: readonly boolean[]) => "init" | "step" | "bad" | null;
}
function facts(m: Model): Facts {
  const latches = m.next.length, states = 1 << latches, aig = { leaves: leavesOf(m), ands: m.ands };
  const successors: Set<number>[] = [], bad: boolean[] = [], blocked: boolean[] = [];
  for (let s = 0; s < states; s++) {
    const to = new Set<number>();
    let isBad = false;
    for (let x = 0; x < 1 << m.inputs; x++) {
      const v = evaluate(aig, [...bitsOf(x, m.inputs), ...bitsOf(s, latches)]);
      if (m.constraints.some((l) => valueOf(v, l) === 0)) continue;
      to.add(m.next.reduce((t, l, i) => t | (valueOf(v, l) << i), 0));
      if (valueOf(v, m.bad) === 1) isBad = true;
    }
    successors.push(to); bad.push(isBad); blocked.push(to.size === 0);
  }
  const initial = Array.from({ length: states }, (_, s) => m.init.every((v, i) => v === -1 || v === ((s >> i) & 1)));
  const reach = [...initial], open = reach.flatMap((r, s) => (r ? [s] : []));
  while (open.length > 0) for (const t of successors[open.pop()!]!) if (!reach[t]) { reach[t] = true; open.push(t); }
  return {
    states, reach, bad, blocked, safe: !reach.some((r, s) => r && bad[s]),
    fails: (set) => (initial.some((q, s) => q && !set[s]) ? "init" : set.some((q, s) => q && [...successors[s]!].some((t) => !set[t])) ? "step" : set.some((q, s) => q && bad[s]) ? "bad" : null),
  };
}
/** An invariant that is true in just these states: no excluded state, each an AND of the latches or of their complements;
 *  or, `dual`, one of the states of the set. */
function circuit(latches: number, set: readonly boolean[], dual = false): Invariant {
  const ands: number[] = [], and = (a: number, b: number): number => { ands.push(a, b); return 2 * (latches + ands.length / 2); };
  let none = 1;
  set.forEach((q, s) => { if (q === dual) none = and(none, bitsOf(s, latches).reduce((t, b, i) => and(t, 2 * (i + 1) + 1 - b), 1) ^ 1); });
  return { leaves: latches, ands: Int32Array.from(ands), output: dual ? none ^ 1 : none };
}
function randomModel(rnd: Rnd, latches: number, inputs: number, ands: number): Model {
  const leaves = inputs + latches, a: number[] = [];
  for (let k = 0; k < ands; k++) a.push(rnd(2 * (1 + leaves + k)), rnd(2 * (1 + leaves + k)));
  const literals = (n: number): Int32Array => Int32Array.from({ length: n }, () => rnd(2 * (1 + leaves + ands)));
  return { inputs, next: literals(latches), init: Int32Array.from({ length: latches }, () => rnd(3) - 1), ands: Int32Array.from(a), constraints: literals(rnd(3)), bad: literals(1)[0]! };
}

interface Asked { model: Model; invariant: Invariant; fails: string | null; safe: boolean }
const asked: Asked[] = []; // for the mutations

console.log("[every set of states as an invariant]");
{
  const rnd = rng(11), wrong: string[] = [];
  let models = 0, safe = 0, pairs = 0, accepted = 0, less = 0, more = 0, harmless = 0, stubs = 0, most = 0;
  const by = { init: 0, step: 0, bad: 0 }, still = { safe: 0, unsafe: 0 };
  const ask = (model: Model, f: Facts, set: readonly boolean[]): boolean => {
    const invariant = circuit(model.next.length, set, rnd(2) === 1), fails = f.fails(set), r = certify(model, invariant, PROVER);
    pairs++;
    if (r.accepted) accepted++; else if ("query" in r) by[r.query]++;
    if (stub) {
      stubs++;
      if (JSON.stringify(certify(model, invariant, STUB(leavesOf(model)))) !== JSON.stringify(r)) wrong.push(`${text(model, invariant)}: another verdict with the stub`);
    }
    most = Math.max(most, model.ands.length / 2 + invariant.ands.length); // the two copies of the invariant
    // the solver finds each proof there is, so the only refusal is a query that has a model
    if (r.accepted ? fails !== null || !f.safe : r.reason !== "no_proof" || r.query !== fails) wrong.push(`${text(model, invariant)}: ${JSON.stringify(r)}, and by enumeration ${fails}`);
    if (asked.length < 3000) asked.push({ model, invariant, fails, safe: f.safe });
    return r.accepted;
  };
  let stub = false;
  for (let i = 0; i < 458; i++) {
    // some with more latches, whose sets are the reachable one and those one state away from it
    const largest = i >= 450, large = largest || i % 25 === 0;
    const model = largest ? randomModel(rnd, 6 + rnd(2), 2, 40) : large ? randomModel(rnd, 4 + rnd(2), 1, 12) : randomModel(rnd, i % 10 === 5 ? 0 : 1 + rnd(3), rnd(3), rnd(7)), f = facts(model);
    stub = !largest && (i % 10 === 0 || i % 20 === 5); // some of the second have no latches
    models++;
    if (model.next.length === 0) still[f.safe ? "safe" : "unsafe"]++;
    if (f.safe) safe++;
    if (ask(model, f, f.reach) !== f.safe) wrong.push(`${text(model)}: the reachable set`);
    const changed = Array.from(f.reach, (_, s) => f.reach.map((q, t) => (t === s ? !q : q)));
    changed.forEach((set, s) => {
      if (large && s % (largest ? 40 : 5) > 0) return;
      const ok = ask(model, f, set);
      if (f.reach[s]) { less++; if (ok) wrong.push(`${text(model)}: without the reachable state ${s}`); }
      else if (f.bad[s]) { more++; if (ok) wrong.push(`${text(model)}: with the bad state ${s}`); }
      else if (f.blocked[s] && f.safe) { harmless++; if (!ok) wrong.push(`${text(model)}: with the state ${s}, where the constraints are never true`); }
    });
    if (f.states <= 4) for (let x = 0; x < 1 << f.states; x++) ask(model, f, bitsOf(x, f.states).map((b) => b === 1));
  }
  line(wrong.length === 0 && safe > 100 && models - safe > 50 && by.init > 200 && by.step > 200 && by.bad > 100 && still.safe > 5 && still.unsafe > 5 && stubs > 300 && most > 1000, `${models} models of up to 7 latches (${safe} safe; ${still.safe + still.unsafe} without latches), ${pairs} sets of states (up to ${most} ANDs): ${accepted} accepted, exactly those that meet the three conditions by enumeration; the others refused at the first query that they fail (init ${by.init}, step ${by.step}, bad ${by.bad}); the same verdicts with the stub on ${stubs} of them${wrong.length ? `; ${wrong[0]}` : ""}`);
  line(less > 300 && more > 50 && harmless > 20, `the reachable set accepted exactly on the safe models; refused without one of its states (${less}) and with a bad state (${more}); accepted with a state where the constraints are never true (${harmless})`);
}

// ---- hostile certificates and providers ----

const i32 = (...a: number[]): Int32Array => Int32Array.from(a);
type Clauses = number[][];
/** what a provider can hold on to: the caller's model and invariant, and a right prover */
interface Hold {
  model: Model; invariant: Invariant; prove: Refute; rnd: Rnd;
  /** the clauses that it was given for the queries before this one */
  earlier: Clauses[];
  /** what a provider calls when it does what its name says: not when it only could have */
  did: () => void;
}
const TINY = i32(1, 3, 0, 1, 2, 0); // refutes {1}, {-1}
/** a proof whose reading runs `code`, in one of the ways there are */
const live = (p: Int32Array, how: number, code: () => void): Int32Array => (how === 0
  ? new Proxy(p, { get(t, k) { code(); return Reflect.get(t, k, t) as unknown; } })
  : how === 1 ? new Proxy(p, { getPrototypeOf(t) { code(); return Reflect.getPrototypeOf(t); }, get: (t, k) => Reflect.get(t, k, t) as unknown })
    : Object.defineProperty(p.slice(), "length", { get() { code(); return p.length; } }));
/** makes a formula it holds unsatisfiable */
const spoil = (f: Clauses): void => { f.unshift([1]); f.push([]); for (const c of f) c.length = 0; };
const makeSafe = (m: Model): void => { m.bad = 0; m.next.fill(0); m.init.fill(0); };
/** Each has the first query that it can aim at, 0 to 2. It is asked at the queries that an attack chooses; the right prover
 *  answers the others. */
const HOSTILE: [name: string, provider: (h: Hold) => Refute, from?: number][] = [
  ["no proof, as null", (h) => () => { h.did(); return null as never; }],
  ["an array", (h) => () => { h.did(); return [...TINY] as never; }],
  ["an empty proof", (h) => () => { h.did(); return i32(); }],
  ["the proof of another formula", (h) => () => { h.did(); return TINY; }],
  ["an empty clause with no hints", (h) => (f) => { h.did(); return i32(1, f.length + 1, 0, 0); }],
  ["an empty clause with every hint", (h) => (f) => { h.did(); return i32(1, f.length + 1, 0, ...f.map((_, i) => i + 1), 0); }],
  ["the proof of the formula with a clause more", (h) => (f) => { const p = h.prove([...f, [pick(h.rnd, f)[0]! * -1]]); if (p) h.did(); return p ?? i32(); }],
  ["the proof of the formula, damaged", (h) => (f) => {
    const p = h.prove(f) ?? h.prove([...f, []]) ?? i32(1, f.length + 1, 0, 1, 0);
    if (p.length > 0) { const k = h.rnd(p.length), old = p[k]; p[k] = h.rnd(9) - 4; if (p[k] !== old) h.did(); }
    return p;
  }],
  ["random steps", (h) => (f) => { h.did(); return i32(...Array.from({ length: 1 + h.rnd(3) }, (_, k) => [1, f.length + 1 + k, ...(k === 2 || h.rnd(2) ? [] : [h.rnd(9) - 4 || 1]), 0, ...Array.from({ length: h.rnd(4) }, () => (1 + h.rnd(f.length + k)) * (h.rnd(3) ? 1 : -1)), 0]).flat()); }],
  ["its clauses emptied before it answers", (h) => (f) => { spoil(f); h.did(); return i32(); }],
  ["its clauses replaced, and their proof", (h) => (f) => { f.splice(0, f.length, [1], [-1]); h.did(); return TINY; }],
  ...[0, 1, 2].map((how): [string, (h: Hold) => Refute] => [`its clauses emptied while the proof is read (${how})`, (h) => (f) => live(TINY, how, () => { spoil(f); h.did(); })]),
  ...[0, 1, 2].map((how): [string, (h: Hold) => Refute] => [`the model and the invariant changed while the proof is read (${how})`, (h) => (f) => live(h.prove(f) ?? TINY, how, () => { makeSafe(h.model); h.invariant.output = 0; h.did(); })]),
  ["the model and the invariant changed before it answers", (h) => (f) => { makeSafe(h.model); h.invariant.ands.fill(0); h.invariant.output ^= 1; h.did(); return h.prove(f); }],
  ["other tokens at each read", (h) => () => { let last = NaN; return new Proxy(TINY, { get: (t, k) => { if (typeof k !== "string" || !/^[0-9]+$/.test(k)) return Reflect.get(t, k, t) as unknown; const v = h.rnd(5) - 1; if (last === last && v !== last) h.did(); last = v; return v; } }); }],
  ["a false length", (h) => { let n = 0; return () => new Proxy(TINY, { get: (t, k) => { if (k !== "length") return Reflect.get(t, k, t) as unknown; n = (n + 7) % 40; if (n !== t.length) h.did(); return n; } }); }],
  // the same memory for each answer, written again before it is given back
  ["memory that it keeps", (h) => { const p = new Int32Array(new SharedArrayBuffer(24)); p.set(TINY); return () => { p[4] = 1 + h.rnd(3); h.did(); return p; }; }],
  ["the clauses of an earlier query", (h) => (f) => { for (const e of h.earlier) { spoil(e); h.did(); } return h.prove(f); }, 1],
];
/** invariants that are not plain: their reading edits the caller's model, or changes from one read to the next */
const CERTIFICATES: [name: string, of: (model: Model, plain: Invariant) => Invariant][] = [
  ["a plain one", (_, i) => i],
  ["an output that makes the model safe", (m, i) => ({ leaves: i.leaves, ands: i.ands, get output() { makeSafe(m); return i.output; } })],
  ["ANDs that make the model safe", (m, i) => ({ leaves: i.leaves, output: i.output, get ands() { makeSafe(m); return i.ands; } })],
  ["leaves that make the model safe", (m, i) => ({ ands: i.ands, output: i.output, get leaves() { makeSafe(m); return i.leaves; } })],
  ["an output that is false, then true", (_, i) => { let n = 0; return { leaves: i.leaves, ands: i.ands, get output() { return n++ % 2; } }; }],
  ["an output with a value at each use", (_, i) => { let n = 0; return { leaves: i.leaves, ands: i.ands, output: { valueOf: () => n++ % 2 } as never }; }],
  ["ANDs with other cells at each read", (_, i) => { let n = 0; return { ...i, ands: new Proxy(i.ands, { get: (t, k) => (typeof k === "string" && /^[0-9]+$/.test(k) ? n++ % 4 : (Reflect.get(t, k, t) as unknown)) }) }; }],
];
const copyOf = (m: Model): Model => ({ inputs: m.inputs, next: m.next.slice(), init: m.init.slice(), ands: m.ands.slice(), constraints: m.constraints.slice(), bad: m.bad });
interface Attack { model: Model; invariant: Invariant; certificate: number; provider: number; /** the queries at which the provider is hostile, a bit for each */ at: number; seed: number }
/** for each hostile provider, how many times it did what its name says, at each query */
const deeds = HOSTILE.map(() => [0, 0, 0]);
/** whether it was accepted; a throw is no acceptance */
function attack(check: Certify, a: Attack, count = false): boolean {
  const model = copyOf(a.model), plain = { ...a.invariant, ands: a.invariant.ands.slice() };
  let query = -1;
  const h: Hold = { model, invariant: plain, prove: PROVER, rnd: rng(a.seed), earlier: [], did: () => { if (count) deeds[a.provider]![query]!++; } };
  const hostile = HOSTILE[a.provider]?.[1](h) ?? PROVER;
  const turns: Refute = (f) => {
    query++;
    const proof = ((a.at >> query) & 1) === 1 ? hostile(f) : PROVER(f);
    h.earlier.push(f);
    return proof;
  };
  try { return check(model, CERTIFICATES[a.certificate]![1](model, plain), turns).accepted; } catch { return false; }
}
const attacks: Attack[] = [];

console.log("[unsafe models, whatever the certificate and the provider]");
{
  const rnd = rng(12), wrong: string[] = [];
  let models = 0;
  while (models < 60) {
    const model = randomModel(rnd, models % 10 === 9 ? 0 : 1 + rnd(2), rnd(2), rnd(5)), f = facts(model), latches = model.next.length;
    if (f.safe) continue;
    models++;
    const random = randomModel(rnd, latches, 0, rnd(5)); // an invariant with any circuit
    const invariants: Invariant[] = [circuit(latches, f.reach), circuit(latches, f.bad.map((b) => !b), true), { leaves: latches, ands: i32(), output: rnd(2) }, { leaves: latches, ands: random.ands, output: random.bad }];
    invariants.forEach((invariant, k) => {
      // hostile at each query alone and at each set of them; the plain certificate is the one that gets to the later ones
      for (let provider = 0; provider < HOSTILE.length; provider++) for (let at = 1; at < 8; at++) attacks.push({ model, invariant, certificate: at % 2 === models % 2 ? 0 : (k + provider + models) % CERTIFICATES.length, provider, at, seed: rnd(1e9) });
      for (let c = 0; c < CERTIFICATES.length; c++) attacks.push({ model, invariant, certificate: c, provider: HOSTILE.length, at: 0, seed: 0 });
    });
  }
  for (const a of attacks) if (attack(certify, a, true)) wrong.push(`${text(a.model, a.invariant)}, ${CERTIFICATES[a.certificate]![0]}, ${HOSTILE[a.provider]?.[0] ?? "the right prover"}`);
  line(wrong.length === 0, `${models} unsafe models, ${attacks.length} attacks with ${CERTIFICATES.length} sorts of certificate and ${HOSTILE.length} hostile providers beside the right prover, each hostile at every set of the three queries: none accepted${wrong.length ? `; ${wrong.length} accepted, first ${wrong[0]}` : ""}`);
  const idle = HOSTILE.flatMap(([name, , from = 0], i) => ["init", "step", "bad"].filter((_, q) => q >= from && deeds[i]![q]! < 5).map((q) => `${name}, at ${q}`));
  line(idle.length === 0, `each of the ${HOSTILE.length} does what its name says, at each query that it can aim at (from ${Math.min(...deeds.flatMap((d, i) => d.slice(HOSTILE[i]![2] ?? 0)))} times on)${idle.length ? `; not so: ${idle.join("; ")}` : ""}`);
}
{
  // on a safe model a provider that edits what it holds changes no answer, and one that throws is let through
  const m = { inputs: 0, next: i32(2), init: i32(0), ands: i32(), constraints: i32(), bad: 2 }, inv = { leaves: 1, ands: i32(), output: 3 };
  const edit: Refute = (f) => { const p = PROVER(f); spoil(f); m.next[0] = 1; inv.output = 0; return p; };
  let thrown = "";
  try { certify({ ...m, next: i32(2) }, { leaves: 1, ands: i32(), output: 3 }, () => { throw new Error("from refute"); }); } catch (e) { thrown = (e as Error).message; }
  line(certify(m, inv, edit).accepted && m.next[0] === 1 && !certify(m, { leaves: 1, ands: i32(), output: 3 }, PROVER).accepted && thrown === "from refute", "the answer is about the model at the call: one that `refute` makes unsafe is accepted as it was, and refused when asked again (6 of the proof); an exception of `refute` passes through");
}

// ---- 7.4: the inputs ----

// the latch starts at 0 and stays; it is bad to be 1; the invariant is its complement
const model = (o: object = {}): Model => ({ inputs: 0, next: i32(2), init: i32(0), ands: i32(), constraints: i32(), bad: 2, ...o });
const invariant = (o: object = {}): Invariant => ({ leaves: 1, ands: i32(), output: 3, ...o });
const show = (f: () => certificate.Certificate): string => { try { const r = f(); return r.accepted ? "accepted" : "query" in r ? `${r.reason} in ${r.query}` : r.reason; } catch (e) { return `throws ${(e as Error).message}`; } };
interface Case { name: string; model: () => Model; invariant: () => Invariant; refute: Refute; want: string }
const cases: Case[] = [];
const refuse = (name: string, m: object | (() => Model), i: object | (() => Invariant) = {}, want = "bad_input", refute: Refute = PROVER): void => {
  cases.push({ name, model: typeof m === "function" ? (m as () => Model) : () => model(m), invariant: typeof i === "function" ? (i as () => Invariant) : () => invariant(i), refute, want });
};
const twoFaced = (first: number, then: number): unknown => { let n = 0; return { valueOf: () => (n++ > 0 ? then : first) }; };
refuse("the model as it should be", {}, {}, "accepted");
for (const v of [2, -2]) refuse(`an initial value ${v}`, { init: i32(v) });
refuse("no initial value", { init: i32() });
refuse("an initial value too many", { init: i32(0, 0) });
for (const v of [4, 99, -2]) { refuse(`a next state ${v}`, { next: i32(v) }); refuse(`a constraint ${v}`, { constraints: i32(v) }); }
for (const v of [4, 2 ** 32, -2, 0.5, NaN, "2"]) refuse(`a bad literal ${typeof v} ${v}`, { bad: v }, { output: 1 });
refuse("a bad literal that is an object", () => model({ bad: twoFaced(2, 0) }), { output: 1 });
for (const v of [4, 2 ** 32 + 3, -2, 0.5, NaN, "3"]) refuse(`an output ${typeof v} ${v}`, {}, { output: v });
refuse("an output that is an object", {}, () => invariant({ output: twoFaced(3, 1) }));
for (const v of [-1, NaN, 0.5, "0", 2 ** 30]) refuse(`inputs ${typeof v} ${v}`, { inputs: v });
refuse("inputs -1 that the other checks let through", { inputs: -1, next: i32(0), bad: 0 }, { output: 1 });
refuse("inputs that are an object", () => model({ inputs: twoFaced(0, 0) }));
for (const v of [0, 2, "1", NaN]) refuse(`leaves of the invariant ${typeof v} ${v}`, {}, { leaves: v, output: 1 });
for (const [name, ands] of [["odd", [2]], ["negative", [-2, 1]], ["later", [4, 1]], ["later, the second", [1, 4]]] as const) { refuse(`fanins of the model: ${name}`, { ands: i32(...ands) }); refuse(`fanins of the invariant: ${name}`, {}, { ands: i32(...ands) }); }
// 2^30 - 1 variables are the most: the model has 2^30 - 2 or 2^30 - 3 here, and the AND of the invariant is there twice
refuse("one variable too many, because of the second copy of the invariant", { inputs: 2 ** 30 - 4 }, { ands: i32(2, 2) });
refuse("as many variables as there may be", { inputs: 2 ** 30 - 5 }, { ands: i32(2, 2) }, "throws no memory");
const ARRAYS: [string, () => unknown][] = [
  ["missing", () => undefined], ["null", () => null], ["of length -1", () => withLength(i32(0), -1)], ["of length 0.5", () => withLength(i32(0), 0.5)], ["of length NaN", () => withLength(i32(0), NaN)], ["of length 2^31", () => withLength(i32(0), 2 ** 31)],
  ["with a bigint", () => [0n]], ["with 2^32 + 2", () => [2 ** 32 + 2]], ["with a string", () => ["0"]], ["with a hole", () => new Array(1)],
];
for (const [name, a] of ARRAYS) {
  for (const part of ["next", "init", "ands", "constraints"]) refuse(`${part} ${name}`, () => model({ [part]: a() }));
  refuse(`ANDs of the invariant ${name}`, {}, () => invariant({ ands: a() }));
}
refuse("no memory for an array", () => model({ ands: withLength(i32(), 2 ** 27) }), {}, "throws no memory");
const provided: [string, () => unknown, string][] = [["no proof", () => undefined, "no_proof in init"], ["null", () => null, "no_proof in init"], ["an array", () => [], "no_proof in init"], ["an object like an array", () => ({ length: 0 }), "no_proof in init"], ["other cells", () => new Uint32Array(6), "no_proof in init"], ["an empty proof", () => i32(), "no_empty_clause in init"],
  ["a detached proof", () => { const p = TINY.slice(); structuredClone(p.buffer, { transfer: [p.buffer] }); return p; }, "no_empty_clause in init"]];
for (const [name, p, want] of provided) refuse(`from the provider: ${name}`, {}, {}, want, p as never);
const answers = (check: Certify): string[] => cases.map((c) => show(() => check(c.model(), c.invariant(), c.refute)));

console.log("[7.4: the inputs and the order of the reads]");
/** what is wrong in the order of the reads, or null: each cell once, the model before the invariant, none after `refute` starts */
function reading(check: Certify): string | null {
  const reads: string[] = [];
  let started = -1;
  const prove = PROVER;
  const r = check(spy(reads, { inputs: 1, next: i32(6), init: i32(0), ands: i32(2, 4), constraints: i32(1), bad: 4 }, "model"), spy(reads, { leaves: 1, ands: i32(2, 2), output: 5 }, "invariant"), (f) => { if (started < 0) started = reads.length; return prove(f); });
  const second = reads.findIndex((x) => x.startsWith("invariant"));
  if (!r.accepted || reads.length < 15) return `not accepted, ${reads.length} reads`;
  if (twice(reads).length > 0) return `read twice: ${twice(reads).join(", ")}`;
  if (reads.slice(second).some((x) => x.startsWith("model"))) return "the model is read after the invariant";
  return reads.length > started ? "an argument is read after `refute` starts" : null;
}
const original = mutant([]), base = answers(original);
{
  const wrong = cases.filter((c, i) => base[i] !== c.want);
  line(wrong.length === 0, `${cases.length} inputs, each with its answer${wrong.map((c) => `; ${c.name}: ${base[cases.indexOf(c)]}, not ${c.want}`).join("")}`);
  line(reading(certify) === null, `each cell read once, the model before the invariant, nothing after \`refute\` starts${reading(certify) ? `: ${reading(certify)}` : ""}`);
}

console.log("[the mutations]");
{
  const cyclic: Asked = { model: model({ next: i32(2), init: i32(1), ands: i32(5, 1), constraints: i32(4) }), invariant: invariant({ output: 1 }), fails: "", safe: false };
  // the latch goes from 0 to 1, where it is bad, under a constraint that is true
  const steps: Asked = { model: model({ next: i32(1), constraints: i32(1) }), invariant: invariant(), fails: "step", safe: false };
  // the first group must accept an unsafe model; the second must refuse a right certificate
  const unsafe: [name: string, edits: Edit[], below?: Edit[]][] = [
    ["a free latch starts at 0", [["if (init[i] !== -1) ", ""]]],
    ["the initial value is inverted", [["init[i] === 1 ? latch(i) : -latch(i)", "init[i] === 1 ? -latch(i) : latch(i)"]]],
    ["Inv' reads the current latch", [["lit(own, next[i]!)", "latch(i)"]]],
    ["the complement of a next-state literal is lost", [["lit(own, next[i]!)", "own[next[i]! >> 1]!"]]],
    ["the two copies share their variables", [["size + count)", "size)"]]],
    ["the leaves of Inv are the model's first leaves", [["own[1 + inputs + i]!", "own[1 + i]!"]]],
    ["the query init is skipped", [['["init", q1], ', ""]]],
    ["the query step is skipped", [['["step", q2], ', ""]]],
    ["the query bad is skipped", [[', ["bad", q3]]', "]"]]],
    ["the bad literal is complemented", [["[...constraints, bad]", "[...constraints, bad ^ 1]"]]],
    ["the constant is true in init", [["const q1: number[][] = [[-1]];", "const q1: number[][] = [[1]];"]]],
    ["the constant is true in step", [["const q2: number[][] = [[-1]];", "const q2: number[][] = [[1]];"]]],
    ["the constant is true in bad", [["const q3: number[][] = [[-1]];", "const q3: number[][] = [[1]];"]]],
    ["init asks for Inv", [["q1.push([-lit(here, output)]);", "q1.push([lit(here, output)]);"]]],
    ["step asks for Inv'", [["[-lit(there, output)]", "[lit(there, output)]"]]],
    ["step takes the complement of Inv", [["q2.push([lit(here, output)],", "q2.push([-lit(here, output)],"]]],
    ["bad takes the complement of Inv", [["q3.push([lit(here, output)]);", "q3.push([-lit(here, output)]);"]]],
    ["the constraints are complemented in step", [["q2.push([lit(own, c)])", "q2.push([-lit(own, c)])"]]],
    ...["init", "step", "bad"].map((q): [string, Edit[]] => [`the provider has the clauses that are checked, at ${q} only`, [["clauses.map((c) => [...c])", `query === "${q}" ? (clauses as number[][]) : clauses.map((c) => [...c])`]]]),
    ["the provider has the clauses that are checked, and all are asked for before one is", [['  for (const [query, clauses] of [["init", q1], ["step", q2], ["bad", q3]] as const) {\n    const proof = refute(clauses.map((c) => [...c]));', '  const proofs = [q1, q2, q3].map((q) => refute(q));\n  for (const [query, clauses, k] of [["init", q1, 0], ["step", q2, 1], ["bad", q3, 2]] as const) {\n    const proof = proofs[k];']]],
    ["a model without latches is taken for safe", [["  const latches = next.length;", "  const latches = next.length;\n  if (latches === 0) return { accepted: true };"]]],
    ["a wrong sign in the third gate clause", [], [["[x, -lit(name, a),", "[x, lit(name, a),"]]],
    ["a proof that is refused is enough", [["if (!r.accepted) return", "if (false) return"], ["reason: r.reason", 'reason: "no_proof"']]],
    ["the provider has the clauses that are checked", [["clauses.map((c) => [...c])", "clauses as number[][]"]]],
    ["the provider has the literals that are checked", [["clauses.map((c) => [...c])", "[...clauses] as number[][]"]]],
    ["the invariant is read before the model", [["  const inputs = model.inputs,", "  void invariant.output;\n  const inputs = model.inputs,"]]],
    ["the model is not copied", [["next = read(model.next), init = read(model.init)", "next = model.next, init = model.init"]]],
    ["the bad literal is read last", [["bad = model.bad;", "none = 0;"], ["output = invariant.output;", "output = invariant.output, bad = model.bad;"]]],
    ["the order rule of the ANDs is removed", [], [[" || g.ands[k]! >= 2 * own", ""]]],
  ];
  const tooStrict: [name: string, edits: Edit[], below?: Edit[]][] = [
    ["the first gate clause missing", [], [["[-x, lit(name, a)], ", ""]]],
    ["the third gate clause missing", [], [[", [x, -lit(name, a), -lit(name, b)]", ""]]],
    ["the constraints missing in step", [["for (const c of constraints) q2.push([lit(own, c)]);", ""]]],
    ["the constraints missing in bad", [["for (const c of last) q3.push([lit(own, c)]);", "q3.push([lit(own, bad)]);"]]],
    ["the initial values missing", [["q1.push([init[i] === 1 ? latch(i) : -latch(i)])", "q1.push([])"], ["q1.push([])", ""]]],
    ["the gates of the model missing in step", [["  gates(M, own, step, q2);\n", ""]]],
    ["the gates of Inv' missing", [["  gates(I, there, root, q2);\n", ""]]],
    ["the gates of Inv missing in step", [["  gates(I, here, root, q2);\n", ""]]],
    ["the gates of the model missing in bad", [["  gates(M, own, last, q3);\n", ""]]],
    ["the gates of Inv missing in bad", [["  gates(I, here, root, q3);\n", ""]]],
    ["the gates of Inv missing in init", [["  gates(I, here, root, q1);\n", ""]]],
  ];
  const ask = (check: Certify, a: Asked): boolean => { try { return check(a.model, a.invariant, PROVER).accepted; } catch { return false; } };
  const missed: string[] = [];
  for (const [name, edits, below] of unsafe) {
    const check = mutant(edits, below);
    if (![cyclic, steps, ...asked].some((a) => !a.safe && ask(check, a)) && !attacks.some((a) => attack(check, a))) missed.push(name);
  }
  line(missed.length === 0 && !ask(certify, cyclic) && !ask(certify, steps), `${unsafe.length} mutations, each accepts an unsafe model${missed.length ? `; not found: ${missed.join("; ")}` : ""}`);
  missed.length = 0;
  for (const [name, edits, below] of tooStrict) { const check = mutant(edits, below); if (!asked.some((a) => a.fails === null && !ask(check, a))) missed.push(name); }
  line(missed.length === 0, `${tooStrict.length} mutations, each refuses a right certificate${missed.length ? `; not found: ${missed.join("; ")}` : ""}`);

  const inputs: Edit[] = [
    ["!Number.isInteger(inputs) || ", ""], [" || inputs < 0", ""], ["!wellFormed(M) || ", ""], ["!wellFormed(I) || ", ""], ["leaves !== latches || ", ""], [" || init.length !== latches", ""],
    ["!init.every((v) => v === 0 || v === 1 || v === -1) || ", ""], [" || !next.every((l) => isLiteral(M, l))", ""], ["!constraints.every((l) => isLiteral(M, l)) || ", ""], ["!isLiteral(M, bad) || ", ""], ["!isLiteral(I, output) ||", ""],
    ["||\n    nodes(M) + invariantAnds.length > 2 ** 30 - 1", ""], ["invariantAnds.length > 2", "invariantAnds.length / 2 > 2"], ["> 2 ** 30 - 1", ">= 2 ** 30 - 1"], ["if (!(proof instanceof Int32Array)) return", "if (!proof) return"], ["!next || ", ""], ["!init || ", ""], ["!modelAnds || ", ""], ["!constraints || ", ""], [" || !invariantAnds", ""],
  ];
  const alive = inputs.filter((e) => { const got = answers(mutant([e])); return got.every((x, i) => x === base[i]); });
  line(alive.length === 0, `${inputs.length} mutations of the input checks: each changes the answer to an input${alive.length ? `; not found: ${alive.map(([from]) => from).join("; ")}` : ""}`);
  const TWICE = "read twice", AFTER = "the model is read after the invariant", LATE = "an argument is read after `refute` starts";
  const order: [Edit[], string][] = [
    [[["  const inputs = model.inputs,", "  void invariant.output;\n  const inputs = model.inputs,"]], TWICE], [[["bad = model.bad;", "bad = model.bad + 0 * model.bad;"]], TWICE], [[["  const root = ", "  void invariant.leaves;\n  const root = "]], TWICE],
    [[["    const r = checkLrat(", "    void model.ands[0];\n    const r = checkLrat("]], TWICE], [[["init = read(model.init),", "init = read(model.init && model.init),"]], TWICE],
    // each cell once, in another order
    [[["bad = model.bad;", "none = 0;"], ["output = invariant.output;", "output = invariant.output, bad = model.bad;"]], AFTER], [[["  const inputs = model.inputs,", "  const leaves = invariant.leaves;\n  const inputs = model.inputs,"], ["const leaves = invariant.leaves, invariantAnds", "const invariantAnds"]], AFTER],
    // a part that nothing else reads
    [[["    const r = checkLrat(", "    if (query === \"bad\") void (invariant as { name?: string }).name;\n    const r = checkLrat("]], LATE],
  ];
  const unseen = order.filter(([e, want]) => !reading(mutant(e))?.startsWith(want));
  line(unseen.length === 0, `${order.length} mutations of the order and the number of the reads, each seen for what it is${unseen.map(([e]) => `; not so: ${e[0]![1]}, ${reading(mutant(e))}`).join("")}`);
}

end();
