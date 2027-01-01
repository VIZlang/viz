// The extrapolation of zones and the split that goes before it (docs/design/at14-proof.md): the operator as it is coded
// (`Zone.extrapolate` in src/check/dbm.ts), with `splitDiagonal` and `normalize` of src/check/timed.ts, against the lemmas
// of the proof.
//
//   tsx packages/vizlang/test/extrapolation.ts [--find]
//
// Every zone of two clocks, and of three, with constants up to a small bound; then random ones of three to five clocks. What
// is decided about a zone is decided here, from its bounds and never by the code under test: for the small zones on every
// point of a grid that is fine enough, for the others by a search for a negative cycle of its own. Then the relation of
// section 2 through each operation of a step (Lemma 1), whole programs, and mutations, each found by the checks named.
import { check } from "../src/check/oracle.js";
import { Zone } from "../src/check/dbm.js";
import { normalize, splitDiagonal, timeConstants } from "../src/check/timed.js";
import { parse } from "../src/lang/parser.js";
import { buildModel } from "../src/lang/typecheck.js";
import type { State } from "../src/run/step.js";
import { rng } from "./differential/generate-timed.js";
import { referenceTimed } from "./differential/regions.js";
import { type FoundBy, type Mutation, type MutantGate, eachMutant, foundBy } from "./mutant.js";

const find = process.argv.includes("--find");
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const INF = Infinity;

/** What is tested: the code of the checker, or of a mutant. */
interface Code { Zone: typeof Zone; splitDiagonal: typeof splitDiagonal; normalize: typeof normalize }
const own: Code = { Zone, splitDiagonal, normalize };

// ---- bounds and matrices, written again from section 4.1 of the proof. A matrix `m` of N = n + 1 rows bounds x_i - x_j by
// m[i * N + j]: 2c + 1 for "at most c", 2c for "less than c". Its clocks are shifted: none is negative

const constant = (b: number) => Math.floor(b / 2);
const weak = (b: number) => b - 2 * Math.floor(b / 2) === 1;
const plus = (a: number, b: number) => (a === INF || b === INF ? INF : 2 * (constant(a) + constant(b)) + (weak(a) && weak(b) ? 1 : 0));
/** the closure by shortest paths, or null for the empty zone */
function closure(m: readonly number[], N: number): number[] | null {
  const c = [...m];
  for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) c[i * N + j] = Math.min(c[i * N + j], plus(c[i * N + k], c[k * N + j]));
  for (let i = 0; i < N; i++) if (c[i * N + i] < 1) return null;
  return c;
}
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, k) => x === b[k]);
/** Extra_M as section 4.3 defines it, closed. */
function extra(p: readonly number[], N: number, M: number): number[] {
  const e = p.map((b, at) => {
    const i = Math.floor(at / N), j = at % N, Mi = i ? M : 0, Mj = j ? M : 0;
    return i === j ? b : b > 2 * Mi + 1 ? INF : b < -2 * Mj ? -2 * Mj : b;
  });
  return closure(e, N) ?? [];
}
/** Whether the bounds of the matrices together have a valuation: no cycle of negative weight (Lemma C), by relaxation of
 *  whole numbers, a strict bound "< c" as c T - 1 with T above the number of edges of a cycle. */
function meet(N: number, ...ms: (readonly number[])[]): boolean {
  const T = N + 1, d = new Array<number>(N).fill(0);
  for (let round = 0; round <= N; round++) {
    let moved = false;
    for (const m of ms) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const b = m[i * N + j];
      if (b === INF) continue;
      const w = d[j] + constant(b) * T - (weak(b) ? 0 : 1);
      if (w < d[i]) { if (i === j) return false; d[i] = w; moved = true; }
    }
    if (!moved) return true;
  }
  return false;
}
/** the zone of the code with the bounds of `m`, on the clocks less `s`, with the handles 1 … n */
const zoneOf = (code: Code, m: readonly number[], N: number, s: number): Zone =>
  new code.Zone(m.map((b, at) => (b === INF ? INF : b - 2 * s * ((at >= N ? 1 : 0) - (at % N ? 1 : 0)))), Array.from({ length: N }, (_, i) => i));
/** and back: the bounds of `z` on the clocks and `s` */
const boundsOf = (z: Zone, s: number): number[] => { const N = z.n; return z.m.map((b, at) => (b === INF ? INF : b + 2 * s * ((at >= N ? 1 : 0) - (at % N ? 1 : 0)))); };
const text = (m: readonly number[], N: number): string => {
  const out: string[] = [];
  m.forEach((b, at) => { const i = Math.floor(at / N), j = at % N; if (i !== j && b !== INF) out.push(`x${i} - x${j} ${weak(b) ? "<=" : "<"} ${constant(b)}`.replace("x0 - ", "-").replace(" - x0", "")); });
  return out.join(", ");
};

/** Every closed matrix, not empty, of n clocks that are never negative, with whole constants up to C in size. */
function* closed(n: number, C: number): Generator<number[]> {
  const N = n + 1, m = new Array<number>(N * N).fill(INF);
  for (let i = 0; i < N; i++) m[i * N + i] = 1;
  const upto = (lo: number, hi: number) => { const r: number[] = []; for (let c = lo; c <= hi; c++) r.push(2 * c, 2 * c + 1); return r; };
  const low = upto(-C, 0), high = [...upto(0, C), INF], diff = [...upto(-C, C), INF], cells: [number, number][] = [];
  for (let k = 1; k <= n; k++) for (let j = 0; j < k; j++) cells.push([k, j], [j, k]);
  // the triangles that each cell completes
  const triangles = cells.map((_c, x) => {
    const set = new Set(cells.slice(0, x + 1).map(([i, j]) => i * N + j)), last = cells[x][0] * N + cells[x][1], out: number[][] = [];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      const need = [i * N + j, j * N + k, ...(i === k ? [] : [i * N + k])];
      if (i !== j && j !== k && need.includes(last) && need.every((q) => set.has(q))) out.push([i * N + k, i * N + j, j * N + k]);
    }
    return out;
  });
  function* go(x: number): Generator<number[]> {
    if (x === cells.length) { yield [...m]; return; }
    const [i, j] = cells[x], at = i * N + j;
    for (const b of i === 0 ? low : j === 0 ? high : diff) {
      m[at] = b;
      if (triangles[x].every(([p, q, r]) => m[p] <= plus(m[q], m[r]))) yield* go(x + 1);
    }
  }
  yield* go(0);
}

// ---- the relation of section 2, on points

/** The region up to M of a valuation in ticks, `G` to the unit: for each clock whether it is beyond M, its whole part, whether it
 *  is a whole number, and the order of the fractional parts. */
function regionOf(v: readonly number[], G: number, M: number): string {
  const fr = v.map((t) => t % G), up = v.map((t) => t > M * G);
  const order = [...new Set(fr.filter((_f, i) => !up[i]))].sort((a, b) => a - b).filter((f) => f > 0);
  return v.map((t, i) => (up[i] ? "b" : `${Math.floor(t / G)}.${fr[i] === 0 ? 0 : order.indexOf(fr[i]) + 1}`)).join(" ");
}
/** The truth of each atom x - y <= c and x - y < c of the pairs of `vs`, for c in K. */
const atomsOf = (v: readonly number[], G: number, vs: readonly number[], K: readonly number[]): string =>
  vs.flatMap((x) => vs.flatMap((y) => (x === y ? [] : K.map((c) => (v[x - 1] - v[y - 1] < c * G ? 0 : v[x - 1] - v[y - 1] === c * G ? 1 : 2))))).join("");

/** The points of a grid of n clocks from 0 to H, G = n + 1 ticks to the unit, as bits: those of each bound, and the class of each
 *  point. A zone and a region with constants up to C that have a common valuation have one on this grid with H = nC + 1: the
 *  fractional parts of n clocks are at most n and only their order counts, and the least solution has no clock above the sum
 *  of n bounds, less than a unit more for the strict ones. */
class Grid {
  readonly G: number;
  readonly points: number[][] = [];
  readonly words: number;
  private readonly masks = new Map<number, Uint32Array>();
  constructor(readonly n: number, C: number) {
    this.G = n + 1;
    const side = (n * C + 1) * this.G + 1;
    for (let k = 0; k < side ** n; k++) this.points.push(Array.from({ length: n }, (_, i) => Math.floor(k / side ** i) % side));
    this.words = Math.ceil(this.points.length / 32);
  }
  private mask(i: number, j: number, b: number): Uint32Array {
    const key = (b + 4096) * 64 + i * 8 + j;
    let r = this.masks.get(key);
    if (!r) {
      this.masks.set(key, (r = new Uint32Array(this.words)));
      const most = constant(b) * this.G - (weak(b) ? 0 : 1);
      this.points.forEach((v, k) => { if ((i ? v[i - 1] : 0) - (j ? v[j - 1] : 0) <= most) r![k >> 5] |= 1 << (k & 31); });
    }
    return r;
  }
  /** the points of a matrix */
  of(m: readonly number[]): Uint32Array {
    const N = this.n + 1, r = new Uint32Array(this.words).fill(-1);
    if (this.points.length % 32) r[this.words - 1] = 2 ** (this.points.length % 32) - 1;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (m[i * N + j] !== INF) { const q = this.mask(i, j, m[i * N + j]); for (let w = 0; w < r.length; w++) r[w] &= q[w]; }
    return r;
  }
  /** a number for the class of each point */
  classes(f: (v: number[]) => string): Uint32Array {
    const ids = new Map<string, number>();
    return Uint32Array.from(this.points, (v) => { const k = f(v); let i = ids.get(k); if (i === undefined) ids.set(k, (i = ids.size)); return i; });
  }
}
/** Whether every point of `e` has the class of a point of `p`, all of which it holds: "" or what is wrong. */
class Inside {
  private stamp: Uint32Array;
  private turn = 0;
  /** the points of `e` that are not in `p` */
  beyond = 0;
  constructor(private readonly grid: Grid, private readonly cls: Uint32Array) { this.stamp = new Uint32Array(grid.points.length); }
  wrong(p: Uint32Array, e: Uint32Array): string {
    this.turn++;
    for (let w = 0; w < p.length; w++) {
      if ((p[w] & ~e[w]) !== 0) return "it does not hold the zone";
      for (let x = p[w]; x !== 0; x &= x - 1) this.stamp[this.cls[(w << 5) + 31 - Math.clz32(x & -x)]] = this.turn;
    }
    for (let w = 0; w < p.length; w++) for (let x = e[w] & ~p[w]; x !== 0; x &= x - 1) {
      const k = (w << 5) + 31 - Math.clz32(x & -x);
      this.beyond++;
      if (this.stamp[this.cls[k]] !== this.turn) return `it holds (${this.grid.points[k].map((t) => `${t}/${this.grid.G}`).join(", ")}), of a class that the zone does not meet`;
    }
    return "";
  }
}

// ---- the checks. Each gives "" or what is wrong, and stops at the first; `counts` are what the test prints

const counts = { zones: 0, beyond: 0, pairs: 0, pieces: 0, cut: 0, points: 0, asked: 0 };
/** the clocks 1 … n: those of `vs` held by the variables a, b, …, the others by timers, as `normalize` reads a state */
const stateOf = (n: number, vs: readonly number[]): { s: State; slots: { vars: string[]; maps: [] } } => {
  const names = vs.map((h) => String.fromCharCode(96 + h));
  return { s: { v: Object.fromEntries(vs.map((h, i) => [names[i], h])), tm: Array.from({ length: n }, (_, i) => i + 1).filter((h) => !vs.includes(h)) } as unknown as State, slots: { vars: names, maps: [] } };
};

/** Section 4.3: the coded operator is Extra_M, closed, with the shift; and Lemma F: every region of its result meets the zone. */
function smallZones(code: Code, n: number, C: number, Ms: readonly number[], shifts: readonly number[], every = 1): string {
  const N = n + 1, grid = new Grid(n, Math.max(C, ...Ms));
  const tests = Ms.map((M) => ({ M, inside: new Inside(grid, grid.classes((v) => regionOf(v, grid.G, M))) }));
  let k = 0;
  for (const p of closed(n, C)) {
    if (k++ % every) continue;
    counts.zones++;
    const points = grid.of(p);
    for (const { M, inside } of tests) for (const s of shifts) {
      const e = boundsOf(zoneOf(code, p, N, s).extrapolate(M, s), s);
      const bad = inside.wrong(points, grid.of(e)) || (closure(e, N) && same(closure(e, N)!, e) ? "" : "it is not closed") || (same(e, extra(p, N, M)) ? "" : "it is not the zone of the definition");
      if (bad) return `M = ${M}, shift ${s}, the zone ${text(p, N)}; extrapolated ${text(e, N)}: ${bad}`;
    }
  }
  for (const { inside } of tests) counts.beyond += inside.beyond;
  return "";
}

/** Lemma G: of two zones, one inside the other, the extrapolations are one inside the other; every pair. `within` says so. */
function monotone(code: Code, n: number, C: number, M: number): string {
  const N = n + 1, all = [...closed(n, C)].map((p) => ({ p, z: zoneOf(code, p, N, 0), e: zoneOf(code, p, N, 0).extrapolate(M, 0) }));
  for (const a of all) for (const b of all) {
    let inside = true;
    for (let k = 0; inside && k < a.p.length; k++) inside = a.p[k] <= b.p[k];
    if (a.z.within(b.z) !== inside) return `within: ${text(a.p, N)} in ${text(b.p, N)}`;
    if (!inside) continue;
    counts.pairs++;
    if (!a.e.within(b.e) || a.e.m.some((x, k) => x > b.e.m[k])) return `M = ${M}: ${text(a.p, N)} is in ${text(b.p, N)}, and extrapolated ${text(a.e.m, N)} is not in ${text(b.e.m, N)}`;
  }
  return "";
}

/** Lemma 2: the pieces of the split are the zone, each once; each stored zone holds its piece and nothing outside its closure for
 *  both parts of the relation. `vs`: the clocks that variables hold. */
function split(code: Code, n: number, C: number, M: number, K: readonly number[], vs: readonly number[], s: number, every = 1): string {
  const N = n + 1, grid = new Grid(n, Math.max(C, M, ...K)), { s: state, slots } = stateOf(n, vs), order = [...vs, ...Array.from({ length: n }, (_, i) => i + 1).filter((h) => !vs.includes(h))];
  const inside = new Inside(grid, grid.classes((v) => `${regionOf(v, grid.G, M)} ${atomsOf(v, grid.G, vs, K)}`));
  // the stored zone has its clocks in the order of the state
  const back = Array.from({ length: N }, (_, i) => (i ? order.indexOf(i) + 1 : 0));
  let k = 0;
  for (const p of closed(n, C)) {
    if (k++ % every) continue;
    const whole = grid.of(p), seen = new Uint32Array(grid.words);
    for (const piece of code.splitDiagonal(zoneOf(code, p, N, s), [...vs], [...K])) {
      counts.pieces++;
      const own = grid.of(boundsOf(piece.zone, s)), z = code.normalize(state, piece.zone, slots, { shift: s, M }, false, piece.atoms).zone, b = boundsOf(z, s);
      const e = Array.from({ length: N * N }, (_, at) => b[back[Math.floor(at / N)] * N + back[at % N]]), was = inside.beyond;
      let bad = own.some((x, w) => (x & seen[w]) !== 0) ? "two pieces have a common point" : own.every((x) => x === 0) ? "a piece is empty" : "";
      own.forEach((x, w) => (seen[w] |= x));
      bad ||= inside.wrong(own, grid.of(e)) || (closure(e, N) && same(closure(e, N)!, e) ? "" : "it is not closed");
      if (bad) return `M = ${M}, constants ${K.join(" ")}, shift ${s}, the piece ${text(boundsOf(piece.zone, s), N)} of ${text(p, N)}; stored ${text(e, N)}: ${bad}`;
      if (inside.beyond > was) counts.cut++;
      // where M is at least every constant of K, the extrapolation keeps the bounds of the piece: the intersection changes nothing
      if (M >= Math.max(...K) && !same(code.normalize(state, piece.zone, slots, { shift: s, M }, false).zone.m, z.m)) return `M = ${M}, constants ${K.join(" ")}: the intersection changes the extrapolation of ${text(boundsOf(piece.zone, s), N)}`;
    }
    if (seen.some((x, w) => x !== whole[w])) return `constants ${K.join(" ")}: the pieces of ${text(p, N)} are not the zone`;
  }
  return "";
}

/** a random closed zone of n clocks that is not empty, with constants up to C; its bounds, shifted */
function randomZone(rnd: () => number, n: number, C: number): number[] {
  const N = n + 1, int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  for (;;) {
    const m = new Array<number>(N * N).fill(INF);
    // around a point, so that most draws are not empty
    const at = [0, ...Array.from({ length: n }, () => int(0, C))], tight = rnd();
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      if (i === j) m[i * N + j] = 1;
      else if (i === 0) m[j] = Math.min(1, 2 * int(-at[j], 0) + int(0, 1));
      else if (rnd() < 0.35 + 0.5 * tight) m[i * N + j] = 2 * (at[i] - at[j] + int(0, rnd() < tight ? 1 : C)) + int(0, 1);
    }
    const c = closure(m, N);
    if (c) return c;
  }
}
/** a random valuation of the closed matrix `m`, in ticks, `G` to the unit; clocks at most `most` units where they may be */
function draw(rnd: () => number, m: readonly number[], N: number, G: number, most: number): number[] | null {
  const v: number[] = [], todo = Array.from({ length: N - 1 }, (_, i) => i + 1), set: [number, number][] = [[0, 0]];
  while (todo.length) {
    const x = todo.splice(Math.floor(rnd() * todo.length), 1)[0];
    let lo = 0, hi = most * G;
    for (const [y, t] of set) {
      const up = m[x * N + y], down = m[y * N + x];
      if (up !== INF) hi = Math.min(hi, t + constant(up) * G - (weak(up) ? 0 : 1));
      if (down !== INF) lo = Math.max(lo, t - constant(down) * G + (weak(down) ? 0 : 1));
    }
    hi = Math.max(hi, Math.min(lo + G, ...set.map(([y, t]) => (m[x * N + y] === INF ? INF : t + constant(m[x * N + y]) * G - (weak(m[x * N + y]) ? 0 : 1)))));
    if (lo > hi) return null; // two strict bounds leave no tick between them
    // often at an end, where a wrong bound shows
    const r = rnd(), t = r < 0.2 ? lo : r < 0.4 ? hi : lo + Math.floor(rnd() * (hi - lo + 1));
    v[x - 1] = t;
    set.push([x, t]);
  }
  return v;
}
const holds = (m: readonly number[], N: number, v: readonly number[], G: number): boolean => m.every((b, at) => {
  const d = (at >= N ? v[Math.floor(at / N) - 1] : 0) - (at % N ? v[(at % N) - 1] : 0);
  return b === INF || (weak(b) ? d <= constant(b) * G : d < constant(b) * G);
});
/** the region up to M of `v` as bounds: the least whole bounds of its clocks up to M, and "above M" for the others */
function regionBounds(v: readonly number[], G: number, M: number): number[] {
  const N = v.length + 1, w = [0, ...v], L = w.map((t) => t <= M * G), r = new Array<number>(N * N).fill(INF);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const d = w[i] - w[j];
    if (i === j) r[i * N + j] = 1;
    else if (L[i] && L[j]) r[i * N + j] = d % G === 0 ? 2 * (d / G) + 1 : 2 * Math.ceil(d / G);
    else if (i === 0) r[j] = -2 * M;
  }
  return r;
}
/** the atoms of `v` as bounds: each difference of two clocks of `vs` between the constants of K */
function atomBounds(v: readonly number[], G: number, vs: readonly number[], K: readonly number[]): number[] {
  const N = v.length + 1, r = new Array<number>(N * N).fill(INF);
  for (const x of vs) for (const y of vs) {
    if (x === y) continue;
    const d = v[x - 1] - v[y - 1], above = K.filter((c) => d <= c * G).sort((a, b) => a - b)[0];
    if (above !== undefined) r[x * N + y] = 2 * above + (d === above * G ? 1 : 0);
  }
  return r;
}

/** Lemmas F, G and 2 on random zones of n clocks. The valuation is drawn from what the code gives. */
function randomZones(code: Code, seed: number, zones: number, n: number): string {
  const rnd = rng(seed), int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), N = n + 1, G = 840;
  for (let k = 0; k < zones; k++) {
    const C = int(1, 9), p = randomZone(rnd, n, C), M = int(0, C + 1), s = int(0, 3), what = () => `random zone ${k} of ${n} clocks, M = ${M}, ${text(p, N)}`;
    const z = zoneOf(code, p, N, s).extrapolate(M, s), e = boundsOf(z, s);
    if (!same(e, extra(p, N, M))) return `${what()}: the result ${text(e, N)} is not the zone of the definition`;
    for (let q = 0; q < 12; q++) {
      const v = draw(rnd, e, N, G, 2 * C + 2);
      if (!v) continue;
      counts.points++;
      if (!holds(e, N, v, G)) throw new Error("the test draws a valuation outside its zone");
      if (!holds(p, N, v, G)) counts.asked++;
      if (!meet(N, p, regionBounds(v, G, M))) return `${what()}: extrapolated it holds (${v.map((t) => (t / G).toFixed(3)).join(", ")}), of a region that the zone does not meet`;
    }
    // a zone around it
    const up = p.map((b, at) => (Math.floor(at / N) === at % N || b === INF || rnd() < 0.5 ? b : at < N ? Math.min(1, b + int(0, 4)) : rnd() < 0.3 ? INF : b + int(0, 6))), q = closure(up, N)!;
    counts.pairs++;
    if (!z.within(zoneOf(code, q, N, s).extrapolate(M, s))) return `${what()}: it is in ${text(q, N)}, and not so extrapolated`;
    // the split, with the constants of G* and all the clocks but the last in variables
    const c = int(0, 3), K = [...new Set([-c, c, ...(rnd() < 0.5 ? [0] : [])])].sort((a, b) => a - b), vs = Array.from({ length: n - 1 }, (_, i) => i + 1), { s: state, slots } = stateOf(n, vs);
    let pieces = 0;
    for (const piece of code.splitDiagonal(zoneOf(code, p, N, s), vs, K)) {
      if (++pieces > 12) break;
      const own = boundsOf(piece.zone, s), b = boundsOf(code.normalize(state, piece.zone, slots, { shift: s, M }, false, piece.atoms).zone, s);
      counts.pieces++;
      if (own.some((x, at) => x > b[at])) return `${what()}: the stored zone does not hold its piece ${text(own, N)}`;
      for (let r = 0; r < 4; r++) {
        const v = draw(rnd, b, N, G, 2 * C + 2);
        if (!v) continue;
        counts.points++;
        if (!holds(own, N, v, G)) counts.asked++;
        if (!meet(N, own, regionBounds(v, G, M), atomBounds(v, G, vs, K))) return `${what()}, constants ${K.join(" ")}, the piece ${text(own, N)}: stored it holds (${v.map((t) => (t / G).toFixed(3)).join(", ")}), equivalent to nothing in the piece`;
      }
    }
  }
  return "";
}

/** The operations of a step on zones (Lemma E): each gives the valuations that the operation gives, on every zone of n clocks (or
 *  one in `every`) with constants up to C: the closed zone of the bounds written down here. */
function operations(code: Code, n: number, C: number, every = 1): string {
  const N = n + 1, own = Array.from({ length: n }, (_, i) => i + 1), turned = [...own.slice(1), 1];
  let at0 = 0;
  for (const p of closed(n, C)) {
    if (at0++ % every) continue;
    const z = () => zoneOf(code, p, N, 0), wrong = (what: string, got: readonly number[], want: readonly number[] | null) => (want && same(got, want) ? "" : `${what} of ${text(p, N)} gives ${text(got, Math.sqrt(got.length))}`);
    // time passes: the upper bounds of the clocks go
    const up = p.map((b, at) => (at >= N && at % N === 0 ? INF : b));
    let bad = wrong("the delay", z().up().m, closure(up, N));
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let c = -C - 1; c <= C + 1; c++) for (const b of [2 * c, 2 * c + 1]) {
      const m = [...p];
      m[i * N + j] = Math.min(m[i * N + j], b);
      const want = closure(m, N), got = z().constrain(i, j, b);
      if (got.empty() !== (want === null) || z().allows(i, j, b) !== (want !== null)) bad ||= `the guard x${i} - x${j} ${text([1, b, INF, 1], 2)} of ${text(p, N)}: whether it can hold`;
      else if (want) bad ||= wrong(`a guard on x${i} - x${j}`, got.m, want);
    }
    // a piece: two bounds on one difference, one from each side, that hold together
    for (let i = 0; i < N; i++) for (let j = 0; j < i; j++) for (let b = -2 * C; b <= 2 * C + 1; b++) for (let d = -2 * C; d <= 2 * C + 1; d++) {
      if (plus(b, d) < 1) continue;
      const m = [...p];
      m[i * N + j] = Math.min(m[i * N + j], b);
      m[j * N + i] = Math.min(m[j * N + i], d);
      if (z().meets([[i, j, b], [j, i, d]]) !== (closure(m, N) !== null)) bad ||= `the piece of x${i} - x${j} ${text([1, b, d, 1], 2)} of ${text(p, N)}: whether the zone has a point of it`;
    }
    for (const [lo, hi] of [[0, 0], [1, 1], [0, 2], [1, 3]]) {
      const m: number[] = [];
      for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) m.push(i < N && j < N ? p[i * N + j] : i === j ? 1 : i === N && j === 0 ? 2 * hi + 1 : i === 0 && j === N ? -2 * lo + 1 : INF);
      const got = z().addClock(N, lo, hi);
      bad ||= wrong(`a new clock in [${lo}, ${hi}]`, got.m, closure(m, N + 1)) || wrong("the zone without the new clock", got.restrict(own).m, p) || wrong("the zone with its clocks in another order, and back", z().restrict(turned).restrict(own).m, p);
      // without one of its own clocks: the bounds between the others stay
      bad ||= wrong("the zone without its first clock", z().restrict(own.slice(1)).m, p.filter((_b, at) => Math.floor(at / N) !== 1 && at % N !== 1));
    }
    if (bad) return bad;
  }
  return "";
}

/** Lemma 1 on points of two clocks: for the points of one class, the classes that each operation leads to are the same. The points
 *  are thirds, and the operation may use the twelfths between them. `R`: the largest reset, `D`: the largest constant of K. */
function bisimulation(M: number, R: number, K: readonly number[], delays: number): string {
  const G = 12, side = (M + 3) * 3, seen = new Map<string, { v: number[]; to: string }>(), vs = [1, 2];
  const cls = (v: number[]) => `${regionOf(v, G, M)} ${atomsOf(v, G, vs.slice(0, v.length), K)}`;
  for (let a = 0; a <= side; a++) for (let b = 0; b <= side; b++) {
    const v = [4 * a, 4 * b], to: string[] = [];
    // every reset of the second clock to a value of a window with whole bounds: the classes for each window
    for (let c1 = 0; c1 <= R; c1++) for (let c2 = c1; c2 <= R; c2++) {
      const got = new Set<string>();
      for (let t = c1 * G; t <= c2 * G; t++) got.add(cls([v[0], t]));
      to.push(`[${c1}, ${c2}] ${[...got].sort().join("; ")}`);
    }
    const later = new Set<string>();
    for (let t = 0; t <= delays * G; t++) later.add(cls([v[0] + t, v[1] + t]));
    to.push(`delay ${[...later].sort().join("; ")}`);
    const key = cls(v), was = seen.get(key);
    if (!was) seen.set(key, { v, to: to.join(" | ") });
    else if (was.to !== to.join(" | ")) return `(${was.v.map((t) => `${t / 4}/3`).join(", ")}) and (${v.map((t) => `${t / 4}/3`).join(", ")}) are equivalent, and a step tells them apart`;
  }
  return "";
}

// ---- the run

console.log("[the operator, and every region of its result: Lemma F]");
{
  const at = (what: string, bad: string) => { line(bad === "", `${what}: ${bad || `${counts.zones} zones, ${counts.beyond} points beyond the zone, each of a region that the zone meets`}`); counts.zones = counts.beyond = 0; };
  at("every zone of two clocks with constants up to 4, M from 0 to 4, shifts 0 and 3", smallZones(own, 2, 4, [0, 1, 2, 3, 4], [0, 3]));
  at("every zone of three clocks with constants up to 1, M 0 and 1", smallZones(own, 3, 1, [0, 1], [0]));
  at("one zone in 401 of three clocks with constants up to 2, M 0 to 2, shift 1", smallZones(own, 3, 2, [0, 1, 2], [1], 401));
}
console.log("[monotony: Lemma G]");
{
  let bad = "";
  for (const M of [0, 1, 2]) bad ||= monotone(own, 2, 2, M);
  line(bad === "" && counts.pairs > 100_000, bad || `every two zones of two clocks with constants up to 2, M 0 to 2: ${counts.pairs} pairs one inside the other, and so extrapolated`);
  counts.pairs = 0;
}
console.log("[the split and the intersection: Lemma 2]");
{
  let bad = "";
  for (const [M, K] of [[1, [0]], [1, [-1, 1]], [2, [-1, 0, 1]], [0, [-2, 2]], [2, [-3, 3]]] as [number, number[]][]) bad ||= split(own, 2, 3, M, K, [1, 2], 1);
  for (const [M, K] of [[0, [0]], [1, [-1, 1]]] as [number, number[]][]) bad ||= split(own, 3, 1, M, K, [1, 3], 0, 5);
  line(bad === "" && counts.cut > 10_000, bad || `two and three clocks: ${counts.pieces} pieces, that are their zones; ${counts.cut} stored zones larger than their piece, all inside its closure for both parts of the relation`);
  counts.pieces = counts.cut = 0;
}
console.log("[random zones of three to five clocks: Lemmas F, G and 2]");
for (const n of [3, 4, 5]) {
  const bad = randomZones(own, 100 + n, 6000, n);
  line(bad === "" && counts.asked > 1000, bad || `${n} clocks: 6,000 zones, ${counts.pieces} pieces, ${counts.points} valuations, ${counts.asked} of them outside the zone or the piece, each equivalent to one inside`);
  counts.pieces = counts.points = counts.asked = counts.pairs = 0;
}
console.log("[the operations of a step: Lemma E]");
{
  const bad = operations(own, 2, 2) || operations(own, 3, 1, 23);
  line(bad === "", bad || "every zone of two clocks with constants up to 2, and one in 23 of three with constants up to 1: the delay, every guard, new clocks and the restriction give the bounds written here");
}
console.log("[the relation through a step: Lemma 1]");
{
  let bad = "";
  for (const [R, K] of [[0, [0]], [1, [-1, 1]], [2, [-1, 0, 1]], [1, [-2, 2]]] as [number, number[]][]) bad ||= bisimulation(R + Math.max(...K), R, K, 3 * R + 6);
  line(bad === "", bad || "two clocks, M = R + D: equivalent points lead to the same classes, for every window of a reset and every delay");
  // M >= R + D is needed, and for resets only
  line(bisimulation(2, 1, [-2, 2], 9) !== "" && bisimulation(3, 2, [-2, 2], 9) !== "", "with M = R + D - 1 they do not");
}

// ---- programs

/** How the program below holds its three instants and the duration it compares them with. */
interface Drift {
  /** what it does at the end, Bad or Good; with `last`, when this field of a message comes, `w`, at the instant of the last period */
  end: string; last?: string;
  types?: string; vars?: string; first?: string; second?: string; third?: string;
  /** the period of the timers, in ms */
  P?: number;
}
const T3 = ["t1", "t2", "t3"].map((t) => `  var ${t}: time`).join("\n"), IN_MAP = "  var m: map K -> { t1: time, t2: time, t3: time } max 1", ONE = "type K = int[0..0]\n";
const when = (bad: string, among = "t3 != none") => `if ${among} and ${bad} { send cli!Bad } else { send cli!Good }`;
/** the forms of a comparison of two stored instants: each place that the instants and the duration may come from, and each operator */
const forms: Record<string, Drift> = {
  "t2 < t1 + 1ms": { end: when("t2 < t1 + 1ms and now > t3 + 1ms") },
  "t1 + 1ms > t2": { end: when("t1 + 1ms > t2 and now > t3 + 1ms") },
  "t2 > t1 + 1ms": { end: when("t2 > t1 + 1ms and now < t3 + 1ms") },
  "t2 <= t1 + 1ms": { end: when("t2 <= t1 + 1ms and now > t3 + 1ms") },
  "t2 >= t1 + 1ms": { end: when("t2 >= t1 + 1ms and now < t3 + 1ms") },
  "t2 == t1 + 1ms": { end: when("t2 == t1 + 1ms and now > t3 + 1ms") },
  "t2 != t1 + 1ms": { end: when("t2 != t1 + 1ms and now == t3 + 1ms") },
  "a duration on each side": { P: 3, end: when("t2 - 1ms < t1 + 1ms and now > t3 + 2ms") },
  "the duration in a variable": { types: "type W = duration { 1ms }", vars: `${T3}\n  var w: W`, end: when("t2 < t1 + w and now > t3 + 1ms") },
  "the second value of a duration type": { P: 3, types: "type W = duration { 1ms, 2ms }", vars: `${T3}\n  var w: W`, first: "t1 = now  w = 2ms", end: when("t2 < t1 + w and now > t3 + 2ms") },
  "the duration in a map": { types: `${ONE}type W = duration { 1ms }`, vars: `${T3}\n  var d: map K -> { w: W } max 1`, first: "t1 = now  d[0] = { w: 1ms }", end: `if 0 in d { ${when("t2 < t1 + d[0].w and now > t3 + 1ms")} }` },
  "the duration in a message": { types: "type W = duration { 1ms }", vars: `${T3}\n  var t4: time`, last: "W", end: when("t2 < t1 + w and now > t3 + 1ms", "t3 != none and t4 != none and now <= t4") },
  "the instants in a map": { types: ONE, vars: IN_MAP, first: "m[0] = { t1: now, t2: none, t3: none }", second: "m[0].t2 = now", third: "m[0].t3 = now", end: when("m[0].t2 < m[0].t1 + 1ms and now > m[0].t3 + 1ms", "m[0].t3 != none") },
  "a variable and the field of an entry": { types: ONE, vars: "  var t1: time\n  var t3: time\n  var m: map K -> { t: time } max 1", second: "m[0] = { t: now }", end: `if 0 in m { ${when("m[0].t < t1 + 1ms and now > t3 + 1ms")} } else { send cli!Good }` },
  "one instant in two variables": { vars: `${T3}\n  var t4: time`, second: "t2 = now  t4 = t2", end: when("t4 < t1 + 1ms and now > t3 + 1ms") },
  "an instant in each entry": { types: "type K = int[0..2]", vars: "  var m: map K -> { t: time } max 3", first: "m[0] = { t: now }", second: "m[1] = { t: now }", third: "m[2] = { t: now }", end: `if 2 in m { ${when("m[1].t < m[0].t + 1ms", "now > m[2].t + 1ms")} } else { send cli!Good }` },
  "the entry of an 'exists'": { types: ONE, vars: IN_MAP, first: "m[0] = { t1: now, t2: none, t3: none }", second: "m[0].t2 = now", third: "m[0].t3 = now", end: when("m[x].t2 < m[x].t1 + 1ms and now > m[x].t3 + 1ms)", "exists x in m: (m[x].t3 != none") },
  "the entry of a 'for'": { types: ONE, vars: `${IN_MAP}\n  var hit: bool`, first: "m[0] = { t1: now, t2: none, t3: none }", second: "m[0].t2 = now", third: "m[0].t3 = now",
    end: "for x in m { if m[x].t3 != none and m[x].t2 < m[x].t1 + 1ms and now > m[x].t3 + 1ms { hit = true } }  if hit { send cli!Bad } else { send cli!Good }" },
};
const FORMS = Object.keys(forms);
/** Two timers of the same period, the second started `t2 - t1` after the first; each counts N of its periods. At the last one of each the
 *  difference is `now - t3`: Bad says that it was below 1 ms and is above (or another two that do not agree). */
const drift = (N: number, claim: string, f: Drift = forms[FORMS[0]]): [string, string] => [`
${f.types ?? ""}
contract C {
  message First
  message Second
  ${f.last ? `message Last(w: ${f.last})` : ""}
  message Good
  message Bad
  protocol { initial S0  S0 ? First -> S1  S1 ? Second -> S2  ${f.last ? "S2 ? Last -> S3  S3 ! Good -> F  S3 ! Bad -> F" : "S2 ! Good -> F  S2 ! Bad -> F"} }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  ${claim}
}
`, `
component W for S {
  timer a
  timer b
${f.vars ?? T3}
  var n: int[0..${N}]
  var k: int[0..${N}]
  on cli?First { ${f.first ?? "t1 = now"}  start a after ${f.P ?? 2}ms }
  on cli?Second { ${f.second ?? "t2 = now"}  start b after ${f.P ?? 2}ms }
  on a { n = n + 1  if n == ${N} { ${f.third ?? "t3 = now"} } else { start a after ${f.P ?? 2}ms } }
  on b { k = k + 1  if k < ${N} { start b after ${f.P ?? 2}ms } else { ${f.last ? "t4 = now" : f.end} } }
  ${f.last ? `on cli?Last(w) { ${f.end} }` : ""}
}
`];
/** `u` is 6 ms old when `y` is made as `now + 2ms`. A Tick is answered No or Bad only while `y` is 2 ms ahead, so at that same instant:
 *  then `t`, made as `now - 2ms`, is 4 ms after `u` and not more, compared with the largest constant there is, 4 ms. Shifted by 2 ms
 *  the clock of `u` is 8 ms and that of `y` 0: M = R + D = 8 keeps both, and M = 6 forgets that `u` is no older. */
const largest = (goal: string): [string, string] => [`
contract C {
  message Go
  message Tick
  message No
  message Bad
  protocol { initial S0  S0 ? Go -> S1  S1 ? Tick -> S2  S2 ! No -> F  S2 ! Bad -> F }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  ${goal}
}
`, `
component W for S {
  timer a
  var t: time
  var u: time
  var y: time
  var n: int[0..3]
  on cli?Go { u = now  start a after 2ms }
  on a { n = n + 1  if n < 3 { start a after 2ms } else { y = now + 2ms } }
  on cli?Tick {
    if y != none and now + 2ms <= y { t = now - 2ms }
    if t != none and t - 2ms > u + 2ms { send cli!Bad } else { send cli!No }
  }
}
`];
/** The same where `t` is a parameter, so the program's only comparison of two instants is with it: `u` is 4 ms old, and `t` is now, so not
 *  more than 4 ms after it. A window starts at the arrival or later, so the clock of `t` is at most 2 ms, shifted, and that of `u` is 6 ms:
 *  M = 3 B = 6 would do, without the constants of this comparison, and M = 5 forgets that `u` is no older. */
const late = (goal: string): [string, string] => [largest(goal)[0].replace("message Tick", "message Tick(t: time[0ms..0ms])"), `
component W for S {
  timer a
  var u: time
  var y: time
  var n: int[0..2]
  on cli?Go { u = now  start a after 2ms }
  on a { n = n + 1  if n < 2 { start a after 2ms } else { y = now + 2ms } }
  on cli?Tick(t) { if y != none and now + 2ms <= y and t - 2ms > u + 2ms { send cli!Bad } else { send cli!No } }
}
`];
/** A random program whose comparisons of two instants are all of a parameter with a stored one. */
const withParam = (seed: number): [string, string] => {
  const r = rng(seed), int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1)), of = <T>(x: T[]): T => x[int(0, x.length - 1)];
  const B = int(1, 3), N = int(1, 4), lo = int(0, B), hi = int(lo, B), op = () => of(["<", "<=", ">", ">=", "==", "!="]), c = () => int(1, B), off = () => (r() < 0.3 ? "" : ` ${of(["+", "-"])} ${c()}ms`);
  const near = `now${off()} ${op()} v`, pair = () => `t${off()} ${op()} ${of(["u", "v"])}${off()}`;
  return [largest(never)[0].replace("message Tick", `message Tick(t: time[${lo}ms..${hi}ms])`).replace("lag 0ms", `lag ${int(0, 1)}ms`).replace("No -> F", `No -> ${of(["S1", "F"])}`), `
component W for S {
  timer a
  var u: time
  var v: time
  var n: int[0..${N}]
  on cli?Go { u = now${off()}  v = now${off()}  start a after ${c()}ms }
  on a { if n < ${N} { n = n + 1  start a after ${c()}ms } else { v = now${off()} } }
  on cli?Tick(t) { if ${near} and ${pair()}${r() < 0.3 ? ` and ${pair()}` : ""} { send cli!Bad } else { ${r() < 0.3 ? "v = t  " : ""}send cli!No } }
}
`];
};
/** A state with a timeout of 5 ms, and the next with one of 1 ms: the second counts from when its state is entered. Entered 3 ms after the
 *  first or later, and counted from there, its bound would be past. */
const waits: [string, string] = [`
contract Front {
  message Go
  message Ok
  message Bad
  protocol { initial S0  S0 ? Go -> S1  S1 ! Ok -> F  S1 ! Bad -> F }
}
contract Peer {
  key exchange
  message Ask
  message Yes
  message Done
  message Slow
  message Late
  protocol { initial I  I ? Ask -> A  A ! Yes -> B  A after 5ms ! Slow -> F  B ! Done -> F  B after 1ms ! Late -> F }
}
service S {
  provides cli: Front
  requires peer: Peer
  time { timer lag 0ms }
  property p: never cli!Bad
}
`, `
component W for S {
  var t: time
  var far: bool
  on cli?Go { t = now  send peer!Ask }
  on peer?Yes { if now >= t + 3ms { far = true } }
  on peer?Done { send cli!Ok }
  on peer?Slow { send cli!Ok }
  on peer?Late { if far { send cli!Bad } else { send cli!Ok } }
}
`], NO_TIME = "internal error: a state of the search has no instant within the bounds of its timers and timeouts";
type R = ReturnType<typeof check>;
const show = (f: () => R): string => { try { const r = f(); return r.result === "error" ? r.errors[0].message : `${r.result}${r.result === "violation" ? `/${r.kind}` : ""}`; } catch (e) { return (e as Error).message; } };
const goal = "goal bad: reach cli!Bad", never = "property unreachable: never cli!Bad";

console.log("[a program that needs the split]");
{
  const p = drift(5, goal), q = drift(5, never), plain = { noSplit: true } as Parameters<typeof check>[2];
  const got = [show(() => check(...p)), show(() => check(...p, plain)), referenceTimed(...p).result, show(() => check(...q)), show(() => check(...q, plain)), referenceTimed(...q).result], none = "violation/unreachable_goal";
  line(got[0] === none && got[2] === "unreachable_goal" && got[3] === "proved" && got[5] === "proved", `two timers of 2 ms, five periods each (10 ms, M = 8): the checker and the region graph find that Bad has no run (${got[0]}, ${got[3]})`);
  line(got[1] === "proved" && /no concrete instants/.test(got[4]), `without the split the search says that the goal is reached (${got[1]}), and finds a violation that no instants realize (${got[4]})`);
  line(show(() => check(...drift(4, goal), plain)) === none, "with four periods, 8 ms, the search without the split is right too");
  const wrong = FORMS.map((x) => {
    const p = drift(5, goal, forms[x]), got = [show(() => check(...p)), show(() => check(...p, plain)), referenceTimed(...p).result, show(() => check(...drift(5, never, forms[x])))];
    return got.join() === [none, "proved", "unreachable_goal", "proved"].join() ? "" : `${x}: ${got.join(", ")}`;
  }).filter((x) => x);
  line(wrong.length === 0, `each of the ${FORMS.length} forms of the comparison needs the split, and has it: with it Bad has no run, and without it the goal is reached${wrong.length ? `; not so: ${wrong.join("; ")}` : ""}`);
  const l = largest(goal);
  line(show(() => check(...l)) === none && referenceTimed(...l).result === "unreachable_goal", "a reset beside a clock at R + D, compared with D: right, in the checker and in the region graph (a mutation below takes M = 3 B)");
  const q2 = late(goal);
  line(show(() => check(...q2)) === none && referenceTimed(...q2).result === "unreachable_goal", "a parameter beside a clock at 3 B, compared with the largest constant: right, in the checker and in the region graph (a mutation below takes M = 3 B - 1)");
  line(show(() => check(...waits)) === "violation/property" && referenceTimed(...waits).result === "violation", "a timeout that counts from when its state is entered: the late one is found");
}

console.log("[mutations]");
type Gate = "Lemma F" | "Lemma F, three clocks" | "Lemma G" | "Lemma 2" | "random" | "operations" | "forms" | "largest" | "late" | "waits";
const DBM = "check/dbm.ts", TIMED = "check/timed.ts";
const SPLIT_MAPS = "  for (const m of slots.maps) for (const [, rec] of s.v[m.name] as MapValue) for (const f of m.fields) see(rec[f]);\n", OPERATORS = '["==", "!=", "<", "<=", ">", ">="].includes(o.op as string)';
const mutations: (Mutation & { by: FoundBy<Gate> })[] = [
  { name: "an upper bound equal to M is forgotten too", file: DBM, from: "b > le(Mi)) b = INF", to: "b > lt(Mi)) b = INF", by: { "Lemma F": [], random: [] } },
  { name: "an upper bound above M becomes M", file: DBM, from: "b > le(Mi)) b = INF", to: "b > le(Mi)) b = le(Mi)", by: { "Lemma F": [], "Lemma 2": [], random: [] } },
  { name: "a lower bound beyond M becomes \"at least M\"", file: DBM, from: "b < lt(-Mj)) b = lt(-Mj)", to: "b < lt(-Mj)) b = le(-Mj)", by: { "Lemma F": [], random: [] } },
  { name: "a lower bound beyond M is forgotten", file: DBM, from: "b < lt(-Mj)) b = lt(-Mj)", to: "b < lt(-Mj)) b = INF", by: { "Lemma F": [], "Lemma G": [], random: [] } },
  { name: "a lower bound from M on becomes M + 1", file: DBM, from: "b < lt(-Mj)) b = lt(-Mj)", to: "b < lt(-Mj)) b = lt(-Mj - 1)", by: { "Lemma F": [], "Lemma 2": [], random: [] } },
  { name: "the differences of two clocks have the bound 0 of the zero clock", file: DBM, from: "const Mi = i === 0 ? 0 : M,", to: "const Mi = i === 0 || j !== 0 ? 0 : M,", by: { "Lemma F": [], random: [] } },
  { name: "the bounds are not shifted back", file: DBM, from: "b - 2 * ((i === 0 ? 0 : shift) - (j === 0 ? 0 : shift))", to: "b", by: { "Lemma F": [], random: [] } },
  { name: "the clocks are not shifted", file: DBM, from: "b + 2 * ((i === 0 ? 0 : shift) - (j === 0 ? 0 : shift))", to: "b", also: [["b - 2 * ((i === 0 ? 0 : shift) - (j === 0 ? 0 : shift))", "b"]], by: { "Lemma F": [], random: [] } },
  { name: "the result is not closed", file: DBM, from: "    return this.close();\n  }\n\n  /** Whether every valuation of this zone is in `other`", to: "    return this;\n  }\n\n  /** Whether every valuation of this zone is in `other`", by: { "Lemma F": [], "Lemma 2": [], random: [] } },
  { name: "the closure leaves out the last clock", file: DBM, from: "    for (let k = 0; k < n; k++) {\n      for (let i = 0; i < n; i++) {\n        const ik", to: "    for (let k = 0; k < n - 1; k++) {\n      for (let i = 0; i < n; i++) {\n        const ik", by: { "Lemma F": [], "Lemma 2": [], random: [] } },
  { name: "a guard keeps the bounds between the other clocks", file: DBM, from: "        if (v < this.at(k, l)) this.set(k, l, exact(v));", to: "        if (v < this.at(k, l) && (k === i || l === j)) this.set(k, l, exact(v));", by: { random: [], operations: [] } },
  { name: "a new clock is beside the zero clock alone", file: DBM, from: "exact(add(le(hi), this.at(0, j)))", to: "j === 0 ? le(hi) : INF", by: { operations: [] } },
  { name: "the zone is not split", file: TIMED, from: "  if (!K.length) { yield { zone: z, atoms: [] }; return; }", to: "  { yield { zone: z, atoms: [] }; return; }", by: { "Lemma 2": [], forms: ["t2 < t1 + 1ms"] } },
  { name: "the piece is not intersected again", file: TIMED, from: "  for (const [a, b, bd] of atoms) if (live.includes(a)", to: "  for (const [a, b, bd] of [] as Atom[]) if (live.includes(a)", by: { "Lemma 2": [], random: [] } },
  { name: "the pieces where a difference is a constant are left out", file: TIMED, from: "      if (up !== null) out.push([[hi, hj, le(up)], [hj, hi, le(-up)]]);\n", to: "", by: { "Lemma 2": [] } },
  { name: "the constant of the extrapolation is 3 B with comparisons of two instants", file: TIMED, from: "M: (K.length ? 4 : 3) * big + lag", to: "M: 3 * big + lag", by: { largest: [] } },
  { name: "the constant is below 3 B", file: TIMED, from: "M: (K.length ? 4 : 3) * big + lag", to: "M: 3 * big - 1 + lag", by: { late: [] } },
  { name: "a timeout counts from when the state before was entered", file: "run/step.ts", from: "if (this.cto[i].has(to)) c.te = this.clock.make(0);", to: "if (this.cto[i].has(to)) c.te ??= this.clock.make(0);", by: { waits: [] } },
  { name: "a piece is decided by its first bound", file: DBM, from: "    for (const [i, j, b] of piece) if (!this.allows(i, j, b)) return false;\n    return true;", to: "    return !piece.length || this.allows(...(piece[0] as [number, number, number]));", by: { operations: [] } },
  // what the split is given: the instants, and the constants of the comparisons
  { name: "the instants of map entries are not split", file: TIMED, from: SPLIT_MAPS, to: "", by: { forms: ["the instants in a map"] } },
  { name: "those of the first entry only are", file: TIMED, from: SPLIT_MAPS, to: SPLIT_MAPS.replace("s.v[m.name] as MapValue", "(s.v[m.name] as MapValue).slice(0, 1)"), by: { forms: ["an instant in each entry"] } },
  { name: "a comparison gives a constant and not its opposite", file: TIMED, from: "{ out.add(x2 - x1); out.add(x1 - x2); }", to: "out.add(x2 - x1);", by: { forms: ["t1 + 1ms > t2"] } },
  { name: "it gives the opposite only", file: TIMED, from: "{ out.add(x2 - x1); out.add(x1 - x2); }", to: "out.add(x1 - x2);", by: { forms: ["t2 < t1 + 1ms"] } },
  { name: "an offset is added where it is taken away", file: TIMED, from: 'b + (e.op === "+" ? x : -x)', to: "b + x", by: { forms: ["a duration on each side"] } },
  { name: "the values of a duration type give no constant", file: TIMED, from: 'dt?.k === "duration" ? dt.values : []', to: "[]", by: { forms: ["the duration in a map"] } },
  { name: "the first value only does", file: TIMED, from: 'dt?.k === "duration" ? dt.values : []', to: 'dt?.k === "duration" ? dt.values.slice(0, 1) : []', by: { forms: ["the second value of a duration type"] } },
  { name: "a duration in a variable gives none", file: TIMED, from: 'e.r.k === "id" ? typeOf(e.r.name) : fieldType(e.r)', to: "fieldType(e.r)", by: { forms: ["the duration in a variable"] } },
  { name: "a duration in a map gives none", file: TIMED, from: 'e.r.k === "id" ? typeOf(e.r.name) : fieldType(e.r)', to: 'e.r.k === "id" ? typeOf(e.r.name) : undefined', by: { forms: ["the duration in a map"] } },
  { name: "a duration in a message gives none", file: TIMED, from: "params.get(name) ?? varType.get(name)", to: "varType.get(name)", by: { forms: ["the duration in a message"] } },
  { name: "a comparison of a variable with a field gives none", file: TIMED, from: "if (a && b) for (const x1 of a)", to: 'const of = (e: Expr): string => (e.k === "bin" ? of(e.l) : e.k);\n        if (a && b && of(o.l as Expr) === of(o.r as Expr)) for (const x1 of a)', by: { forms: ["a variable and the field of an entry"] } },
  { name: "an instant that two variables hold is not split", file: TIMED, from: 'if (typeof h === "number" && !out.includes(h)) out.push(h); };\n  for (const v of slots.vars) see(s.v[v]);', to: 'if (typeof h === "number") { const i = out.indexOf(h); if (i < 0) out.push(h); else out.splice(i, 1); } };\n  for (const v of slots.vars) see(s.v[v]);', by: { forms: ["one instant in two variables"] } },
  { name: "a comparison of instants of a map gives none", file: TIMED, from: 'return t?.k === "map" && t.fields.find((f) => f.name === e.field)?.type.k === "time" ? [0] : null;', to: "return null;", by: { forms: ["the instants in a map"] } },
  ...[["agg", "the entry of an 'exists'"], ["for", "the entry of a 'for'"]].map(([k, form]): (typeof mutations)[number] => ({ name: `one inside '${k}' gives none`, file: TIMED, from: '      if (o.k === "bin" && ["==", "!=",', to: `      if (o.k === "${k}") return;\n      if (o.k === "bin" && ["==", "!=",`, by: { forms: [form] } })),
  ...["==", "!=", "<", "<=", ">", ">="].map((op): (typeof mutations)[number] => ({ name: `'${op}' gives none`, file: TIMED, from: OPERATORS, to: OPERATORS.replace(`"${op}"`, '"?"'), by: { forms: [`t2 ${op} t1 + 1ms`] } })),
];
{
  const run = (name: string, code: Code, mutated: typeof check, by: FoundBy<Gate>) => {
    const guard = (f: () => string) => ({ bad: () => { try { return f() || null; } catch (e) { return (e as Error).message; } } });
    const gates: Record<Gate, MutantGate> = {
      "Lemma F": guard(() => smallZones(code, 2, 3, [0, 1, 2], [2])),
      "Lemma F, three clocks": guard(() => smallZones(code, 3, 1, [0], [0], 7)),
      "Lemma G": guard(() => monotone(code, 2, 2, 1)),
      "Lemma 2": guard(() => split(code, 2, 2, 1, [-1, 1], [1, 2], 0) || split(code, 2, 3, 0, [-1, 1], [1, 2], 1)),
      random: guard(() => randomZones(code, 7, 1500, 4)),
      operations: guard(() => operations(code, 2, 1) || operations(code, 3, 1, 401)),
      forms: { programs: () => FORMS, bad: (x) => { const r = show(() => mutated(...drift(5, goal, forms[x]))); return r === "violation/unreachable_goal" ? null : `the goal that no run reaches: ${r}`; } },
      late: guard(() => { const r = show(() => mutated(...late(goal))); return r === "violation/unreachable_goal" ? "" : `the goal that no run reaches: ${r}`; }),
      // (without the look at the zone in `elapse`, the search would say `proved`)
      waits: guard(() => { const r = show(() => mutated(...waits)); return r === NO_TIME ? r : ""; }),
      largest: guard(() => { const r = show(() => mutated(...largest(goal))); return r === "violation/unreachable_goal" ? "" : `the goal that no run reaches: ${r}`; }),
    };
    return foundBy(name, by, gates, find);
  };
  // the code as it is passes every gate that a mutation must fail
  const all: FoundBy<Gate> = { "Lemma F": [], "Lemma F, three clocks": [], "Lemma G": [], "Lemma 2": [], random: [], operations: [], forms: [...FORMS], largest: [], late: [], waits: [] };
  const clean = (Object.keys(all) as Gate[]).filter((g) => run("none", own, check, { [g]: [] }).ok);
  line(clean.length === 0, `the code as it is passes the ${Object.keys(all).length} gates${clean.length ? `; not so: ${clean.join(", ")}` : ""}`);
  await eachMutant(mutations, async (m, mutated, load) => {
    const z = (await load("check/dbm.ts")) as { Zone: typeof Zone }, t = (await load("check/timed.ts")) as Pick<Code, "splitDiagonal" | "normalize">;
    const r = run(m.name, { Zone: z.Zone, splitDiagonal: t.splitDiagonal, normalize: t.normalize }, mutated, find ? all : (m as (typeof mutations)[number]).by);
    line(r.ok, r.text);
  });
  // what only costs: without the constants of the comparisons with a parameter, no result changes
  await eachMutant([{ name: "a comparison with a parameter gives no constant", file: TIMED, from: 'if (e.k === "id") return typeOf(e.name)?.k === "time"', to: 'if (e.k === "id") return varType.get(e.name)?.k === "time"' }], async (m, without, load) => {
    const t = (await load("check/timed.ts")) as { timeConstants: typeof timeConstants };
    const of = (p: [string, string]) => { const x = buildModel(parse(p[0], "service"), parse(p[1], "component")); return [timeConstants(x.service, x.component!).K.length > 0, t.timeConstants(x.service, x.component!).K.length > 0]; };
    let proved = 0, found = 0, bad = "";
    for (let seed = 0; seed <= 300 && !bad; seed++) {
      const p = seed ? withParam(seed) : late(never), a = show(() => check(...p)), b = show(() => without(...p));
      if (a !== b || !/^(proved|violation\/property)$/.test(a) || of(p).join() !== "true,false") bad = `program ${seed}: ${a}; without them: ${b}`;
      else if (a === "proved") proved++; else found++;
    }
    line(!bad && proved > 50 && found > 50, bad || `${m.name}, and the search needs none: ${proved} programs proved and ${found} violations, with them and without`);
  });
}

console.log(`${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
