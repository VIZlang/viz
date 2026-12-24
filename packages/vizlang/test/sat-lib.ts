// What the tests of the solver share: random formulas, their answer by enumeration, a stub solver that writes a proof
// for each unsatisfiable one, and the rules of the checker's stream read from their definitions.
import type { Clauses, SolveWithProof } from "../src/sat/types.js";

/** mulberry32: the same numbers on every run */
export function rng(seed: number): (n: number) => number {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}
export const pick = <T>(rnd: (n: number) => number, a: readonly T[]): T => a[rnd(a.length)]!;

/** `m` clauses of `from` to `to` literals; a clause may repeat a literal or hold it with its complement. */
export const randomCnf = (rnd: (n: number) => number, variables: number, m: number, from = 1, to = 3): number[][] =>
  Array.from({ length: m }, () => Array.from({ length: from + rnd(to - from + 1) }, () => (1 + rnd(variables)) * (rnd(2) ? 1 : -1)));

export const variablesOf = (clauses: Clauses): number => clauses.reduce((m, c) => c.reduce((k, l) => Math.max(k, Math.abs(l)), m), 0);

/** Whether some assignment satisfies the clauses, trying each. Clauses are pairs of masks, so 2^14 are cheap. */
export function satisfiable(clauses: Clauses): boolean {
  const n = variablesOf(clauses);
  if (n > 20) throw new Error(`${n} variables are too many to enumerate`);
  const pos: number[] = [], neg: number[] = [];
  for (const c of clauses) {
    let p = 0, q = 0;
    for (const l of c) if (l > 0) p |= 1 << (l - 1); else q |= 1 << (-l - 1);
    pos.push(p); neg.push(q);
  }
  next: for (let x = 0; x < 1 << n; x++) {
    for (let i = 0; i < pos.length; i++) if ((x & pos[i]!) === 0 && (~x & neg[i]!) === 0) continue next;
    return true;
  }
  return false;
}

export type Step = { id: number; clause: number[]; hints: number[] } | { deleted: number[] };
export const stream = (steps: readonly Step[]): number[] =>
  steps.flatMap((s) => ("deleted" in s ? [2, ...s.deleted, 0] : [1, s.id, ...s.clause, 0, ...s.hints, 0]));

/** the live clauses, by id */
export type Live = Map<number, readonly number[]>;
export const liveOf = (clauses: Clauses): Live => new Map(clauses.map((c, i) => [i + 1, c]));

/** Unit propagation from `a`, which it extends: the ids used, the last one falsified if there is a conflict. */
function propagate(live: Live, a: Set<number>): { ids: number[]; conflict: boolean } {
  const ids: number[] = [];
  for (let again = true; again;) {
    again = false;
    for (const [id, c] of live) {
      if (c.some((l) => a.has(l))) continue;
      let unit = 0, open = false;
      for (const l of c) if (!a.has(-l) && l !== unit) { if (unit !== 0) open = true; unit = l; }
      if (open) continue;
      ids.push(id);
      if (unit === 0) return { ids, conflict: true };
      a.add(unit);
      again = true;
    }
  }
  return { ids, conflict: false };
}

/** The hints that make `clause` a RUP or a RAT step, or undefined if propagation finds none. */
export function justify(live: Live, clause: readonly number[]): number[] | undefined {
  const a = new Set(clause.map((l) => -l));
  const rup = propagate(live, a);
  if (rup.conflict) return rup.ids;
  if (clause.length === 0) return undefined;
  const hints = [...rup.ids], pivot = clause[0]!;
  for (const id of [...live.keys()].sort((x, y) => x - y)) {
    const d = live.get(id)!;
    if (!d.includes(-pivot)) continue;
    hints.push(-id);
    const b = new Set(a);
    let done = false;
    for (const l of d) {
      if (l === -pivot) continue;
      if (b.has(l)) { done = true; break; }
      b.add(-l);
    }
    if (done) continue;
    const group = propagate(live, b);
    if (!group.conflict) return undefined;
    hints.push(...group.ids);
  }
  return hints;
}

/** Appends a refutation of the live clauses to `steps`: a decision tree, whose leaves are RUP clauses and whose inner
 *  nodes resolve their two children. False if the clauses are satisfiable: then `model` gets the literals that the last
 *  branch assumed and propagated. */
export function refute(live: Live, nextId: number, steps: Step[], order: readonly number[], model?: Set<number>): boolean {
  const go = (decisions: number[]): boolean => {
    const a = new Set(decisions);
    let { ids: hints, conflict } = propagate(live, a);
    if (!conflict) {
      const v = order.find((x) => !a.has(x) && !a.has(-x));
      if (v === undefined) { for (const l of a) model?.add(l); return false; }
      if (!go([...decisions, v]) || !go([...decisions, -v])) return false;
      hints = propagate(live, new Set(decisions)).ids; // the clauses of the two children are live now
    }
    const clause = decisions.map((l) => -l);
    steps.push({ id: nextId, clause, hints });
    live.set(nextId++, clause);
    return true;
  };
  return go([]);
}
export const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

/** The stub solver: a refutation by enumeration, or a model. */
export const bruteForce: SolveWithProof = (clauses) => {
  const n = variablesOf(clauses), steps: Step[] = [];
  if (clauses.some((c) => c.length === 0)) return { result: "unsat", proof: new Int32Array(0) };
  if (refute(liveOf(clauses), clauses.length + 1, steps, upTo(n))) return { result: "unsat", proof: Int32Array.from(stream(steps)) };
  for (let x = 0; x < 1 << n; x++) {
    const holds = (l: number): boolean => ((x >> (Math.abs(l) - 1)) & 1) === (l > 0 ? 1 : 0);
    if (clauses.every((c) => c.some(holds))) return { result: "sat", model: Int8Array.from(upTo(n), (v) => (holds(v) ? 1 : -1)) };
  }
  return { result: "unknown" };
};

/** The stub solver for a formula whose variables mostly follow, by propagation, from those of `order` (the leaves of a
 *  circuit): it decides these first, so the others may be many. Those that do not follow, as in the fast encoding, which
 *  leaves out clauses, are decided after them. */
export const solveOn = (order: readonly number[]): SolveWithProof => (clauses) => {
  const steps: Step[] = [], model = new Set<number>(), first = new Set(order);
  if (refute(liveOf(clauses), clauses.length + 1, steps, [...order, ...upTo(variablesOf(clauses)).filter((v) => !first.has(v))], model)) return { result: "unsat", proof: Int32Array.from(stream(steps)) };
  return { result: "sat", model: Int8Array.from(upTo(variablesOf(clauses)), (v) => (model.has(v) ? 1 : -1)) };
};

/** The rules of the stream, read from their definitions over sets (docs/design/0.3-m0-proof.md, 1, 2.1 and 2.3), and
 *  not from the checker's code: whether the proof is accepted, and the step that decides. For well-formed formulas and
 *  tokens. */
export function byDefinition(clauses: Clauses, p: readonly number[]): { accepted: boolean; step: number } {
  if (clauses.some((c) => c.length === 0)) return { accepted: true, step: 0 };
  const adds = Math.floor(p.length / 4), top = variablesOf(clauses) + adds;
  const live = new Map<number, Set<number>>(clauses.map((c, i) => [i + 1, new Set(c)]));
  let last = clauses.length, step = 0, pos = 0;
  const list = (): number[] | undefined => {
    const z = p.indexOf(0, pos);
    if (z < 0) return undefined;
    const r = p.slice(pos, z);
    pos = z + 1;
    return r;
  };
  type Outcome = "conflict" | "open" | "refused";
  const follow = (a: Set<number>, hints: readonly number[]): Outcome => {
    for (const [i, h] of hints.entries()) {
      const d = live.get(h);
      if (!d || [...d].some((l) => a.has(l))) return "refused";
      const free = [...d].filter((l) => !a.has(-l));
      if (free.length === 0) return i === hints.length - 1 ? "conflict" : "refused";
      if (free.length > 1) return "refused";
      a.add(free[0]!);
    }
    return "open";
  };
  while (pos < p.length) {
    step++;
    const refused = { accepted: false, step };
    const kind = p[pos++];
    if (kind === 2) {
      const ids = list();
      if (!ids || !ids.every((j) => live.delete(j))) return refused;
      continue;
    }
    if (kind !== 1 || pos >= p.length) return refused;
    const id = p[pos++]!;
    if (id <= last || id > clauses.length + adds) return refused;
    const clause = list(), hints = clause && list();
    if (!clause || !hints) return refused;
    if (clause.some((l) => Math.abs(l) > top) || new Set(clause.map(Math.abs)).size !== clause.length) return refused;
    const a = new Set(clause.map((l) => -l));
    const cut = hints.findIndex((h) => h < 0), rest = cut < 0 ? [] : hints.slice(cut);
    const rup = follow(a, cut < 0 ? hints : hints.slice(0, cut));
    if (rup === "refused" || (rup === "conflict" && rest.length > 0)) return refused;
    if (rup === "open") {
      if (clause.length === 0) return refused;
      const pivot = clause[0]!, groups: { id: number; hints: number[] }[] = [];
      for (const h of rest) if (h < 0) groups.push({ id: -h, hints: [] }); else groups.at(-1)!.hints.push(h);
      const candidates = [...live].filter(([, d]) => d.has(-pivot)).map(([j]) => j).sort((x, y) => x - y);
      if (candidates.join() !== groups.map((g) => g.id).join()) return refused;
      for (const g of groups) {
        const others = [...live.get(g.id)!].filter((l) => l !== -pivot);
        const closed = others.some((l) => a.has(l) || (others.includes(-l) && !a.has(-l)));
        if (closed ? g.hints.length > 0 : follow(new Set([...a, ...others.map((l) => -l)]), g.hints) !== "conflict") return refused;
      }
    }
    if (clause.length === 0) return { accepted: true, step };
    live.set(id, new Set(clause));
    last = id;
  }
  return { accepted: false, step };
}

export interface Proved { clauses: number[][]; steps: Step[]; variables: number }
/** A random unsatisfiable formula with a proof that has RAT steps, definitions of new variables and deletions before its
 *  refutation; undefined when the formula drawn does not serve. */
export function randomProof(rnd: (n: number) => number, maxVariables: number): Proved | undefined {
  const n = 2 + rnd(maxVariables - 1), clauses = randomCnf(rnd, n, 2 + rnd(5 * n), rnd(4) ? 2 : 1);
  if (satisfiable(clauses)) return undefined;
  // keep few of the formulas that propagation alone refutes: in their proofs no step needs a RAT group
  if (justify(liveOf(clauses), []) && rnd(8) > 0) return undefined;
  const live = liveOf(clauses), steps: Step[] = [];
  // n + 1 is in no clause of the formula. A definition over it is not implied by propagation, so it needs its RAT groups
  let id = clauses.length + 1, top = n + 1;
  const add = (clause: number[]): boolean => {
    const hints = justify(live, clause);
    if (!hints) return false;
    steps.push({ id, clause, hints });
    live.set(id++, clause);
    return true;
  };
  const literal = (): number => (1 + rnd(n)) * (rnd(2) ? 1 : -1);
  for (let k = rnd(5); k > 0; k--) {
    const define = rnd(5) < 2, a = define ? (rnd(2) ? n + 1 : -n - 1) : literal(), b = literal();
    if (define) { // a new variable x, and x <-> a AND b
      const x = ++top;
      if (![[x, -a, -b], [-x, a], [-x, b]].every(add)) throw new Error("a definition is a RAT step");
    } else add(Math.abs(a) === Math.abs(b) ? [a] : [a, b]);
    if (rnd(4) === 0) {
      const gone = pick(rnd, [...live.keys()]), clause = live.get(gone)!;
      live.delete(gone);
      if (satisfiable([...live.values()])) live.set(gone, clause); else steps.push({ deleted: [gone] });
    }
  }
  if (!refute(live, id, steps, top > n + 1 ? [top, ...upTo(top)] : upTo(n))) throw new Error("a step lost the refutation");
  return { clauses, steps, variables: top };
}

/** Prints each check of a test, and counts them. */
export function checks(): { line: (ok: boolean, what: string) => void; end: () => void } {
  let failures = 0, passes = 0;
  return {
    line(ok, what) {
      if (ok) passes++; else failures++;
      console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
    },
    end() {
      console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
      if (failures) process.exit(1);
    },
  };
}
