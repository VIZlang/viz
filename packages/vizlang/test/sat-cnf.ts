// Formulas for the tests of the SAT solver (docs/design/0.3-m0-solver.md, 6.1): random ones, small enough to enumerate,
// and structured families with a known answer. Everything comes from a seed.

export type Cnf = { vars: number; clauses: number[][] };
/** a formula with its answer; null: not known, so an answer must be shown (sat-watch.ts) */
export type Known = Cnf & { answer: "sat" | "unsat" | null };

/** mulberry32: a whole number below n */
export function random(seed: number): (n: number) => number {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

/** Up to 14 variables; clauses of one length (1 to 6) or of mixed lengths; as many as to be near the threshold, on both
 *  sides of it. Some formulas have repeated literals, tautologies, unused variables and, seldom, an empty clause. */
export function randomCnf(seed: number): Cnf {
  const rnd = random(seed), vars = 1 + rnd(14), length = rnd(8), rough = rnd(4) === 0;
  // a clause of k literals leaves out 1 of 2^k assignments, so about 2^k ln 2 clauses per variable is the threshold
  const clauses: number[][] = [];
  let weight = 0;
  const target = vars * Math.LN2 * (0.5 + rnd(100) / 100);
  while (weight < target && clauses.length < 700) {
    const k = Math.min(length === 0 || length === 7 ? 1 + rnd(5) + (rnd(3) === 0 ? 0 : 1) : length, rough ? 7 : vars), c: number[] = [];
    while (c.length < k) {
      const v = 1 + rnd(vars);
      if (!rough && c.some((l) => Math.abs(l) === v)) continue;
      c.push(rnd(2) === 0 ? v : -v);
    }
    weight += 2 ** -new Set(c).size;
    clauses.push(c);
  }
  if (rnd(150) === 0) clauses.splice(rnd(clauses.length + 1), 0, []);
  return { vars, clauses };
}

/** Whether some assignment satisfies the formula, by enumeration: bit x of a table stands for the assignment x. */
export function enumerate({ vars, clauses }: Cnf): boolean {
  const size = Math.max(1, 2 ** (vars - 5)), full = vars >= 5 ? -1 : 2 ** (2 ** vars) - 1;
  const table = (l: number): Int32Array => {
    const v = Math.abs(l) - 1, bits = new Int32Array(size);
    for (let w = 0; w < size; w++) bits[w] = v < 5 ? [0xaaaaaaaa, 0xcccccccc, 0xf0f0f0f0, 0xff00ff00, 0xffff0000][v]! : (w >> (v - 5)) & 1 ? -1 : 0;
    return l > 0 ? bits : bits.map((x) => ~x);
  };
  const tables = new Map<number, Int32Array>();
  for (let v = 1; v <= vars; v++) tables.set(v, table(v)).set(-v, table(-v));
  const models = new Int32Array(size).fill(full);
  for (const c of clauses) {
    const ts = c.map((l) => tables.get(l)!);
    for (let w = 0; w < size; w++) {
      let any = 0;
      for (const t of ts) any |= t[w]!;
      models[w] = models[w]! & any;
    }
  }
  return models.some((x) => x !== 0);
}

/** `pigeons` pigeons in `holes` holes, at most one in each. */
export function pigeonhole(pigeons: number, holes: number): Known {
  const at = (p: number, h: number): number => p * holes + h + 1, clauses: number[][] = [];
  for (let p = 0; p < pigeons; p++) clauses.push(Array.from({ length: holes }, (_, h) => at(p, h)));
  for (let h = 0; h < holes; h++) for (let p = 0; p < pigeons; p++) for (let q = 0; q < p; q++) clauses.push([-at(p, h), -at(q, h)]);
  return { vars: pigeons * holes, clauses, answer: pigeons <= holes ? "sat" : "unsat" };
}

/** The parity of n variables computed by two chains of XORs, the second in another order: the two results are asked to be
 *  equal (sat) or to differ (unsat). */
export function parity(n: number, same: boolean, seed: number): Known {
  const rnd = random(seed), clauses: number[][] = [];
  let vars = n;
  const chain = (xs: number[]): number => xs.reduce((a, b) => {
    const c = ++vars; // c = a xor b
    clauses.push([-c, a, b], [-c, -a, -b], [c, -a, b], [c, a, -b]);
    return c;
  });
  const xs = Array.from({ length: n }, (_, i) => i + 1), ys = [...xs];
  for (let i = n - 1; i > 0; i--) { const j = rnd(i + 1), y = ys[i]!; ys[i] = ys[j]!; ys[j] = y; }
  const p = chain(xs), q = chain(ys);
  clauses.push(...(same ? [[p, -q], [-p, q]] : [[p, q], [-p, -q]]));
  return { vars, clauses, answer: same ? "sat" : "unsat" };
}

/** Random 3-SAT with a fixed number of clauses. `planted`: every clause satisfies an assignment drawn first. */
export function random3(vars: number, count: number, planted: boolean, seed: number): Known {
  const rnd = random(seed), hidden = Array.from({ length: vars }, () => rnd(2) === 0), clauses: number[][] = [];
  while (clauses.length < count) {
    const c: number[] = [];
    while (c.length < 3) {
      const v = 1 + rnd(vars);
      if (!c.some((l) => Math.abs(l) === v)) c.push(rnd(2) === 0 ? v : -v);
    }
    if (!planted || c.some((l) => hidden[Math.abs(l) - 1] === l > 0)) clauses.push(c);
  }
  return { vars, clauses, answer: planted ? "sat" : null };
}

/** The clause that a model does not satisfy, or null. */
export function unsatisfied(clauses: number[][], value: (l: number) => boolean | undefined): number[] | null {
  return clauses.find((c) => !c.some((l) => value(l) === true)) ?? null;
}
