// Binary decision diagrams for engine E4 (docs/design/0.1-language.md, "Engines"), in-house and without dependencies.
//
// A node is a number: 0 is false, 1 is true, and every other node is (var, lo, hi), unique in the manager (hash
// consing), so that two equal functions are the same number. Variables are ordered by their number, smaller first.
// Operations are memoized per manager; `size` lets the caller stop at a budget.
//
// Bit-vectors (Vec) are arrays of nodes, least significant bit first, in two's complement: the integer data of E4.

export type Node = number;
export type Vec = Node[];

/** Thrown when a manager with a limit would make one node more than it. */
export class BddLimit extends Error {
  constructor(readonly limit: number) { super(`more than ${limit} BDD nodes`); }
}

export class Bdd {
  /** `limit`: the most nodes; making one more throws BddLimit (a cache hit or an existing node never does) */
  constructor(private readonly limit = Infinity) {}
  private vars: number[] = [Infinity, Infinity];
  private los: Node[] = [0, 1];
  private his: Node[] = [0, 1];
  private unique = new Map<string, Node>();
  private memo = new Map<string, Node>();

  /** the number of nodes made so far */
  get size(): number { return this.vars.length; }
  /** forgets the memo of the operations (the nodes stay) */
  clearMemo(): void { this.memo.clear(); }

  varOf(n: Node): number { return this.vars[n]; }
  lo(n: Node): Node { return this.los[n]; }
  hi(n: Node): Node { return this.his[n]; }

  private mk(v: number, lo: Node, hi: Node): Node {
    if (lo === hi) return lo;
    const k = `${v},${lo},${hi}`;
    let n = this.unique.get(k);
    if (n === undefined) {
      if (this.vars.length >= this.limit) throw new BddLimit(this.limit);
      n = this.vars.length;
      this.vars.push(v); this.los.push(lo); this.his.push(hi);
      this.unique.set(k, n);
    }
    return n;
  }

  /** the variable `v` as a function */
  v(v: number): Node { return this.mk(v, 0, 1); }

  not(a: Node): Node { return this.ite(a, 0, 1); }
  and(a: Node, b: Node): Node { return this.ite(a, b, 0); }
  or(a: Node, b: Node): Node { return this.ite(a, 1, b); }
  xor(a: Node, b: Node): Node { return this.ite(a, this.not(b), b); }
  iff(a: Node, b: Node): Node { return this.ite(a, b, this.not(b)); }
  andAll(xs: Node[]): Node { let r: Node = 1; for (const x of xs) { r = this.and(r, x); if (r === 0) return 0; } return r; }

  /** if f then g else h */
  ite(f: Node, g: Node, h: Node): Node {
    if (f === 1) return g;
    if (f === 0) return h;
    if (g === h) return g;
    if (g === 1 && h === 0) return f;
    const k = `i${f},${g},${h}`;
    const m = this.memo.get(k);
    if (m !== undefined) return m;
    const v = Math.min(this.vars[f], this.vars[g], this.vars[h]);
    const c = (n: Node, side: 0 | 1) => (this.vars[n] === v ? (side ? this.his[n] : this.los[n]) : n);
    const r = this.mk(v, this.ite(c(f, 0), c(g, 0), c(h, 0)), this.ite(c(f, 1), c(g, 1), c(h, 1)));
    this.memo.set(k, r);
    return r;
  }

  /** ∃ the variables for which `q` holds: f */
  exists(f: Node, q: (v: number) => boolean, tag: string): Node {
    if (f <= 1) return f;
    const k = `e${tag},${f}`;
    const m = this.memo.get(k);
    if (m !== undefined) return m;
    const v = this.vars[f];
    const lo = this.exists(this.los[f], q, tag), hi = this.exists(this.his[f], q, tag);
    const r = q(v) ? this.or(lo, hi) : this.mk(v, lo, hi);
    this.memo.set(k, r);
    return r;
  }

  /** ∃ the variables for which `q` holds: f ∧ g, without building f ∧ g whole */
  relprod(f: Node, g: Node, q: (v: number) => boolean, tag: string): Node {
    if (f === 0 || g === 0) return 0;
    if (f === 1 && g === 1) return 1;
    if (f === 1) return this.exists(g, q, tag);
    if (g === 1) return this.exists(f, q, tag);
    const k = `r${tag},${f < g ? f : g},${f < g ? g : f}`;
    const m = this.memo.get(k);
    if (m !== undefined) return m;
    const v = Math.min(this.vars[f], this.vars[g]);
    const c = (n: Node, side: 0 | 1) => (this.vars[n] === v ? (side ? this.his[n] : this.los[n]) : n);
    const lo = this.relprod(c(f, 0), c(g, 0), q, tag);
    let r: Node;
    if (q(v)) r = lo === 1 ? 1 : this.or(lo, this.relprod(c(f, 1), c(g, 1), q, tag));
    else r = this.mk(v, lo, this.relprod(c(f, 1), c(g, 1), q, tag));
    this.memo.set(k, r);
    return r;
  }

  /** f with each variable v renamed to `to(v)`; `to` must keep the order of the variables of f */
  rename(f: Node, to: (v: number) => number, tag: string): Node {
    if (f <= 1) return f;
    const k = `n${tag},${f}`;
    const m = this.memo.get(k);
    if (m !== undefined) return m;
    const r = this.mk(to(this.vars[f]), this.rename(this.los[f], to, tag), this.rename(this.his[f], to, tag));
    this.memo.set(k, r);
    return r;
  }

  /** f with the variables of `fix` set to their values */
  restrict(f: Node, fix: Map<number, boolean>, tag: string): Node {
    if (f <= 1) return f;
    const k = `t${tag},${f}`;
    const m = this.memo.get(k);
    if (m !== undefined) return m;
    const v = this.vars[f];
    const b = fix.get(v);
    const r = b === undefined ? this.mk(v, this.restrict(this.los[f], fix, tag), this.restrict(this.his[f], fix, tag))
      : this.restrict(b ? this.his[f] : this.los[f], fix, tag);
    this.memo.set(k, r);
    return r;
  }

  /** one assignment that makes f true (the variables it does not name may take any value), or null */
  pick(f: Node): Map<number, boolean> | null {
    if (f === 0) return null;
    const out = new Map<number, boolean>();
    let n = f;
    while (n > 1) {
      // the low side first, so that the values picked are small
      if (this.los[n] !== 0) { out.set(this.vars[n], false); n = this.los[n]; }
      else { out.set(this.vars[n], true); n = this.his[n]; }
    }
    return out;
  }

  // ---- bit-vectors, least significant bit first, two's complement

  constVec(c: bigint, w: number): Vec {
    const out: Vec = [];
    for (let i = 0; i < w; i++) out.push(((c >> BigInt(i)) & 1n) === 1n ? 1 : 0);
    return out;
  }
  /** sign extension to width w */
  sext(a: Vec, w: number): Vec {
    const out = a.slice(0, w);
    while (out.length < w) out.push(a[a.length - 1]);
    return out;
  }
  add(a: Vec, b: Vec): Vec {
    const out: Vec = [];
    let c: Node = 0;
    for (let i = 0; i < a.length; i++) {
      out.push(this.xor(this.xor(a[i], b[i]), c));
      c = this.or(this.and(a[i], b[i]), this.and(c, this.xor(a[i], b[i])));
    }
    return out;
  }
  neg(a: Vec): Vec {
    const inv = a.map((x) => this.not(x));
    return this.add(inv, this.constVec(1n, a.length));
  }
  /** a == b (same width) */
  eq(a: Vec, b: Vec): Node {
    let r: Node = 1;
    for (let i = a.length - 1; i >= 0; i--) { r = this.and(r, this.iff(a[i], b[i])); if (r === 0) return 0; }
    return r;
  }
  /** a < b, signed (same width, one bit wider than both values need, so that a - b cannot overflow) */
  lt(a: Vec, b: Vec): Node {
    const d = this.add(a, this.neg(b));
    return d[d.length - 1];
  }
}
