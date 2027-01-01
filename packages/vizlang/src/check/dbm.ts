// Difference-bound matrices for the zones of time (F5, docs/design/0.1-language.md "Why exact: zones and the region
// theorem"). A zone is a convex set of valuations of clocks x_1 … x_n, each x = now - t for a stored instant t (an
// instant in the future has a negative clock). Index 0 is the reference clock, always 0. Entry (i, j) bounds
// x_i - x_j by a constant, strict or not.
//
// A bound is one number: 2c + 1 for "<= c", 2c for "< c", Infinity for no bound. Bounds compare as numbers, and
// constants are whole milliseconds, at most 2^47. A bound is a sum of constants along a path of clocks, so with constants
// near the largest a zone of eight clocks can have one at or beyond 2^53, where the last bit, which says whether a
// bound is strict, is lost. No zone holds such a number: a sum that is kept is `exact`, or the search stops with `BeyondExact`
// (docs/design/at14-proof.md, 4.2).
//
// Each clock carries a handle: the number by which the step function's state refers to it (see src/run/step.ts,
// StepClock). Handles are kept apart from positions, so that removing or reordering clocks never touches the state.
import { ClockStop } from "../run/step.js";

export const INF = Infinity;
export const le = (c: number) => 2 * c + 1;
export const lt = (c: number) => 2 * c;
const LE0 = 1;
/** the constant of a bound */
export const bc = (b: number) => Math.floor(b / 2);
/** whether a bound is non-strict */
export const bns = (b: number) => b - 2 * Math.floor(b / 2) === 1;
function add(a: number, b: number): number {
  if (a === INF || b === INF) return INF;
  return 2 * (bc(a) + bc(b)) + (bns(a) && bns(b) ? 1 : 0);
}
/** The whole numbers below this in size are all exact, and a sum that is not comes out at least this large. */
export const EXACT = 2 ** 53;
/** A bound of a zone, or an instant of a counterexample, is beyond the exact integers: the search stops, `inconclusive`. */
export class BeyondExact extends ClockStop {
  constructor() { super("a number of the zones or of the instants is beyond the exact integers (2^53)"); }
}
/** `v`, a sum of exact numbers or no bound; throws when the sum may have lost a bit. */
export function exact(v: number): number {
  if ((v < EXACT && v > -EXACT) || v === INF) return v;
  throw new BeyondExact();
}

export class Zone {
  /** n x n bounds, row-major; n = clocks + 1 */
  m: number[];
  /** the handle of each clock; ids[0] = 0 is the reference */
  ids: number[];

  constructor(m: number[] = [LE0], ids: number[] = [0]) { this.m = m; this.ids = ids; }
  get n() { return this.ids.length; }
  copy(): Zone { return new Zone([...this.m], [...this.ids]); }
  at(i: number, j: number) { return this.m[i * this.n + j]; }
  private set(i: number, j: number, b: number) { this.m[i * this.n + j] = b; }

  /** the position of handle `h`; throws if the zone has no such clock */
  pos(h: number): number {
    const i = this.ids.indexOf(h);
    if (i <= 0) throw new Error(`internal error: no clock ${h} in the zone`);
    return i;
  }
  /** a handle not used by the zone */
  freshId(): number { return Math.max(0, ...this.ids) + 1; }

  empty(): boolean {
    for (let i = 0; i < this.n; i++) if (this.at(i, i) < LE0) return true;
    return false;
  }

  /** Closes the zone by shortest paths (Floyd-Warshall). */
  close(): this {
    const n = this.n;
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < n; i++) {
        const ik = this.at(i, k);
        if (ik === INF) continue;
        for (let j = 0; j < n; j++) {
          const v = add(ik, this.at(k, j));
          if (v < this.at(i, j)) this.set(i, j, exact(v));
        }
      }
    }
    return this;
  }

  /** x_i - x_j bounded by `b`; keeps the zone closed (it may become empty). */
  constrain(i: number, j: number, b: number): this {
    if (b >= this.at(i, j)) return this;
    this.set(i, j, b);
    const n = this.n;
    // a closed DBM with one entry lowered: every path can only improve through that entry
    for (let k = 0; k < n; k++) {
      const ki = this.at(k, i);
      if (ki === INF) continue;
      const kj = exact(add(ki, b));
      for (let l = 0; l < n; l++) {
        const v = add(kj, this.at(j, l));
        if (v < this.at(k, l)) this.set(k, l, exact(v));
      }
    }
    return this;
  }

  /** Whether x_i - x_j can satisfy bound `b` somewhere in the zone (closed, not empty). The sum is only compared, never kept,
   *  and its sign is right at any size, so nothing stops here (at14-proof.md, Lemma H). */
  allows(i: number, j: number, b: number): boolean {
    // x_i - x_j <= b is possible iff not (x_j - x_i <= -b … ) : the cycle through (i, j) with b stays non-negative
    return add(b, this.at(j, i)) >= LE0;
  }

  /** Whether the zone has a point that satisfies every bound of `piece`: bounds that are all on one difference x_i - x_j, and
   *  hold together for some value of it. The values of a difference in a zone are an interval, and intervals of which each two
   *  meet have a common point, so each bound alone decides. A piece without a point, however far it is, is so never made. */
  meets(piece: readonly (readonly [number, number, number])[]): boolean {
    for (const [i, j, b] of piece) if (!this.allows(i, j, b)) return false;
    return true;
  }

  /** A new clock with handle `h` and value in [lo, hi] (whole ms): x_h = lo..hi. */
  addClock(h: number, lo: number, hi: number): this {
    const n = this.n, n2 = n + 1;
    const m: number[] = new Array(n2 * n2);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) m[i * n2 + j] = this.at(i, j);
    // x_h - x_j <= hi + (0 - x_j) and x_j - x_h <= (x_j - 0) - lo
    for (let j = 0; j < n; j++) {
      m[n * n2 + j] = exact(add(le(hi), this.at(0, j)));
      m[j * n2 + n] = exact(add(this.at(j, 0), le(-lo)));
    }
    m[n * n2 + n] = LE0;
    this.m = m;
    this.ids = [...this.ids, h];
    return this;
  }

  /** Keeps only the clocks whose handles are in `keep`, in the order given (a closed zone stays closed). */
  restrict(keep: number[]): Zone {
    const pos = [0, ...keep.map((h) => this.pos(h))];
    const n2 = pos.length;
    const m: number[] = new Array(n2 * n2);
    for (let i = 0; i < n2; i++) for (let j = 0; j < n2; j++) m[i * n2 + j] = this.at(pos[i], pos[j]);
    return new Zone(m, [0, ...keep]);
  }

  /** Time passes: every clock grows by the same amount, without bound. */
  up(): this {
    for (let i = 1; i < this.n; i++) this.set(i, 0, INF);
    return this;
  }

  /** Classical max-constant extrapolation (Extra_M), on clocks shifted by `shift` so that they are never negative:
   *  x' = x + shift. Bounds of x' above M are forgotten, and lower bounds beyond M are weakened to "> M". */
  extrapolate(M: number, shift: number): this {
    const n = this.n;
    const sh = (i: number, j: number, b: number) => (b === INF ? INF : b + 2 * ((i === 0 ? 0 : shift) - (j === 0 ? 0 : shift)));
    const un = (i: number, j: number, b: number) => (b === INF ? INF : b - 2 * ((i === 0 ? 0 : shift) - (j === 0 ? 0 : shift)));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        let b = sh(i, j, this.at(i, j));
        const Mi = i === 0 ? 0 : M, Mj = j === 0 ? 0 : M;
        if (b !== INF && b > le(Mi)) b = INF;
        else if (b !== INF && b < lt(-Mj)) b = lt(-Mj);
        this.set(i, j, un(i, j, b));
      }
    }
    return this.close();
  }

  /** Whether every valuation of this zone is in `other` (both closed and not empty, with the same clocks in the
   *  same order): each bound is at most the other's. */
  within(other: Zone): boolean {
    if (other.n !== this.n) return false;
    for (let k = 0; k < this.m.length; k++) if (this.m[k] > other.m[k]) return false;
    return true;
  }

  /** The zone's bytes, for the store: its bounds in order (the handles are the caller's, in canonical order). */
  encode(): string {
    return this.m.map((b) => (b === INF ? "i" : String(b))).join(",");
  }
}

/** An exact look-up of the states of the search with time (item 11, docs/design/item11-timed.md, 3.2): state `id` is the
 *  record `disc[id]` and the zone `zones[id]`, in the lists of the search; here are only the ids, in an open-addressing table
 *  at most half full, with the hash of each. Records and bounds are compared in full: the hash only skips comparisons.
 *  A record's states are here once it has more than `FEW` of them: fewer are looked at one by one, which costs less. */
export class ZoneTable {
  static readonly FEW = 8;
  private ids = new Uint32Array(0); // id + 1, or 0 for none
  private hashes = new Uint32Array(0);
  size = 0;
  /** the zones that `has` compared, for the test of what the search costs */
  compared = 0;
  /** `constantHash`: for tests, every state with one hash */
  constructor(private readonly disc: readonly number[], private readonly zones: readonly Zone[], private readonly constantHash = false) {}
  private hash(d: number, m: readonly number[]): number {
    if (this.constantHash) return 7;
    let h = Math.imul(d ^ 0x811c9dc5, 0x01000193);
    for (let k = 0; k < m.length; k++) h = Math.imul(h ^ (m[k] === INF ? 0x7fffffff : m[k] | 0), 0x01000193), h ^= h >>> 15;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    return (h ^ (h >>> 13)) >>> 0;
  }
  /** Whether a state in the table has the record `d` and the bounds of `z`. */
  has(d: number, z: Zone): boolean {
    if (!this.size) return false;
    const mask = this.ids.length - 1, h = this.hash(d, z.m), m = z.m;
    for (let i = h & mask; this.ids[i] !== 0; i = (i + 1) & mask) {
      if (this.hashes[i] !== h) continue;
      this.compared++;
      const id = this.ids[i] - 1, o = this.zones[id].m;
      let k = this.disc[id] === d && o.length === m.length ? 0 : -1;
      while (k >= 0 && k < m.length) k = m[k] === o[k] ? k + 1 : -1;
      if (k >= 0) return true;
    }
    return false;
  }
  /** Adds state `id`, which is not there. */
  add(id: number): void {
    if (2 * (this.size + 1) > this.ids.length) {
      const ids = this.ids, hashes = this.hashes, n = Math.max(64, 2 * ids.length);
      this.ids = new Uint32Array(n);
      this.hashes = new Uint32Array(n);
      for (let i = 0; i < ids.length; i++) if (ids[i] !== 0) this.put(ids[i], hashes[i]);
    }
    this.put(id + 1, this.hash(this.disc[id], this.zones[id].m));
    this.size++;
  }
  private put(entry: number, h: number): void {
    const mask = this.ids.length - 1;
    let i = h & mask;
    while (this.ids[i] !== 0) i = (i + 1) & mask;
    this.ids[i] = entry;
    this.hashes[i] = h;
  }
  /** Lets go of everything. */
  release(): void { this.ids = new Uint32Array(0); this.hashes = new Uint32Array(0); this.size = 0; }
  /** For tests: the bytes it holds. */
  held(): number { return this.ids.byteLength + this.hashes.byteLength; }
}
