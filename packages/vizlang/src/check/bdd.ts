// Binary decision diagrams for engine E4 (docs/design/0.1-language.md, "Engines"), in-house and without dependencies.
//
// A node is a number: 0 is false, 1 is true, and every other node is (var, lo, hi), unique in the manager (hash
// consing), so that two equal functions are the same number. Variables are ordered by their number, smaller first.
// `size` lets the caller stop at a budget.
//
// The nodes are in columns of 32-bit integers, and `unique` is an open-addressing table of node numbers (0: a free slot),
// at most half full. The results of the operations are in a table of the same kind, `memo`, that forgets nothing before
// `clearMemo`, and grows with what it holds:
//   (1) An entry holds its whole key (the operation, its operands, its tag), and a hit compares all of it: it is the result of
//       that very operation. A tag stands for a function of the caller up to the next `clearMemo`, which empties the table.
//   (2) So an operation computes each of its sub-problems once, and the time it takes is bounded by their number. A table that
//       forgets would be as right, and make the same nodes, but could compute a result again at every level: twice the work
//       with each variable, with no node made, so that no limit would end it (test/bdd.ts, the steps).
//   (3) The table is full at MAX_RESULTS, and the operation ends there with an error that E4 takes for a limit. That is where the
//       Map that was here before was full.
// The numbers of the nodes, their count, the steps and the places of both limits are those of the implementation before,
// with maps keyed by strings (test/bdd-reference.ts).
// A stack overflow can be thrown at any call, and E4 goes on with the manager after one: so no call stands between
// two writes that belong together (test/bdd.ts, "an error at any call").
//
// Bit-vectors (Vec) are arrays of nodes, least significant bit first, in two's complement: the integer data of E4.

export type Node = number;
export type Vec = Node[];

/** Thrown when a manager with a limit would make one node more than it. */
export class BddLimit extends Error {
  constructor(readonly limit: number) { super(`more than ${limit} BDD nodes`); }
}

/** the operations with a tag: their number is in the third number of a key, below 0; ITE has a node there */
const EXISTS = 0, RELPROD = 1, RENAME = 2, RESTRICT = 3;
/** the nodes and the results there is room for at first: a power of two */
const FIRST = 1024;
/** the most results kept at a time: what a Map holds */
const MAX_RESULTS = 1 << 24;

const hash = (a: number, b: number, c: number): number => {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77) ^ Math.imul(c, 0xc2b2ae3d);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return h ^ (h >>> 13);
};

export class Bdd {
  /** `limit`: the most nodes; making one more throws BddLimit (a known result or an existing node never does).
   *  `results`: the most results kept (for tests) */
  constructor(private readonly limit = Infinity, private readonly results = MAX_RESULTS) {
    this.vars[0] = this.vars[1] = 0x7fffffff; // after every variable
    this.los[1] = this.his[1] = 1;
  }
  private vars: Int32Array = new Int32Array(FIRST);
  private los: Int32Array = new Int32Array(FIRST);
  private his: Int32Array = new Int32Array(FIRST);
  private count = 2;
  /** the nodes there is room for */
  private room = FIRST;
  /** by the hash of (var, lo, hi) and the slots after it; twice `room` */
  private unique: Int32Array = new Int32Array(2 * FIRST);
  /** by the hash of the key and the slots after it, at most half full: four numbers an entry, the three of the key and the
   *  result. The first of a key is a node above 1, and 0 in a free slot */
  private memo: Int32Array = new Int32Array(8 * FIRST);
  private kept = 0;
  private tags = new Map<string, number>();

  /** the number of nodes made so far */
  get size(): number { return this.count; }
  /** forgets the results of the operations (the nodes stay): a tag may stand for another function from here on */
  clearMemo(): void {
    if (this.memo.length > 8 * FIRST) this.memo = new Int32Array(8 * FIRST); else this.memo.fill(0);
    this.kept = 0;
    this.tags.clear();
  }

  varOf(n: Node): number { return n <= 1 ? Infinity : this.vars[n]; }
  lo(n: Node): Node { return this.los[n]; }
  hi(n: Node): Node { return this.his[n]; }

  private mk(v: number, lo: Node, hi: Node): Node {
    if (lo === hi) return lo;
    let s = this.slot(v, lo, hi);
    const n = this.unique[s];
    if (n !== 0) return n;
    if (this.count >= this.limit) throw new BddLimit(this.limit);
    if (this.count === this.room) { this.grow(); s = this.slot(v, lo, hi); }
    const made = this.count++;
    this.vars[made] = v; this.los[made] = lo; this.his[made] = hi;
    this.unique[s] = made;
    return made;
  }
  /** the slot of `unique` that holds this node, or the free one where it goes */
  private slot(v: number, lo: Node, hi: Node): number {
    const t = this.unique, mask = t.length - 1;
    let s = hash(v, lo, hi) & mask;
    for (let n = t[s]; n !== 0; n = t[s]) {
      if (this.vars[n] === v && this.los[n] === lo && this.his[n] === hi) return s;
      s = (s + 1) & mask;
    }
    return s;
  }
  /** room for twice the nodes. An error on the way (no memory, a full stack) leaves the manager as it was: `room` is last */
  private grow(): void {
    const room = 2 * this.room;
    const wider = (a: Int32Array): Int32Array => { const b = new Int32Array(room); b.set(a); return b; };
    this.vars = wider(this.vars); this.los = wider(this.los); this.his = wider(this.his);
    const t = new Int32Array(2 * room), mask = t.length - 1;
    for (let n = 2; n < this.count; n++) {
      let s = hash(this.vars[n], this.los[n], this.his[n]) & mask;
      while (t[s] !== 0) s = (s + 1) & mask;
      t[s] = n;
    }
    this.unique = t;
    this.room = room;
  }

  /** the place in `memo` of the entry with this key, or of the free slot where it goes */
  private entry(a: number, b: number, c: number): number {
    const m = this.memo, mask = m.length - 1;
    let i = (hash(a, b, c) << 2) & mask;
    while (m[i] !== 0 && (m[i] !== a || m[i + 1] !== b || m[i + 2] !== c)) i = (i + 4) & mask;
    return i;
  }
  /** the result under this key, or -1 */
  private known(a: number, b: number, c: number): Node {
    const i = this.entry(a, b, c);
    return this.memo[i] === 0 ? -1 : this.memo[i + 3];
  }
  /** keeps the result under a key that has none */
  private keep(a: number, b: number, c: number, r: Node): Node {
    // (the words of what a full Map throws, which E4 reports)
    if (this.kept >= this.results) throw new RangeError("Map maximum size exceeded");
    if (8 * this.kept >= this.memo.length) this.widen();
    const i = this.entry(a, b, c), m = this.memo;
    m[i] = a; m[i + 1] = b; m[i + 2] = c; m[i + 3] = r;
    this.kept++;
    return r;
  }
  /** twice the slots for the results */
  private widen(): void {
    const old = this.memo, m = new Int32Array(2 * old.length), mask = m.length - 1;
    for (let k = 0; k < old.length; k += 4) {
      if (old[k] === 0) continue;
      let i = (hash(old[k], old[k + 1], old[k + 2]) << 2) & mask;
      while (m[i] !== 0) i = (i + 4) & mask;
      m[i] = old[k]; m[i + 1] = old[k + 1]; m[i + 2] = old[k + 2]; m[i + 3] = old[k + 3];
    }
    this.memo = m;
  }
  /** the third number of the keys of an operation with this tag */
  private tag(op: number, t: string): number {
    let n = this.tags.get(t);
    if (n === undefined) this.tags.set(t, n = this.tags.size);
    return -1 - op - 4 * n;
  }
  /** the first variable of the three */
  private first(f: Node, g: Node, h: Node): number {
    const a = this.vars[f], b = this.vars[g], c = this.vars[h];
    return a < b ? (a < c ? a : c) : b < c ? b : c;
  }
  /** n where variable `v`, not after n's first one, is false; and where it is true */
  private at0(n: Node, v: number): Node { return this.vars[n] === v ? this.los[n] : n; }
  private at1(n: Node, v: number): Node { return this.vars[n] === v ? this.his[n] : n; }

  // The operations below call themselves as deep as there are variables (64 places of 32 bits, now and next, are 4,096), so what a
  // program needs of the stack is the size of their frames. Each has few locals, does the rest in the functions above,
  // which have returned when it goes deeper, and calls itself with no other function in between (test/bdd.ts, the stack).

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
    let r = this.known(f, g, h);
    if (r >= 0) return r;
    const v = this.first(f, g, h);
    r = this.ite(this.at0(f, v), this.at0(g, v), this.at0(h, v));
    r = this.mk(v, r, this.ite(this.at1(f, v), this.at1(g, v), this.at1(h, v)));
    return this.keep(f, g, h, r);
  }

  /** what the operation with a tag under way was given, not passed down: these do not call one another. `under`: the third number
   *  of its keys, and `whole` that of relprod's EXISTS, for a side that is true */
  private under = 0;
  private whole = 0;
  private q: (v: number) => boolean = () => false;
  private to: (v: number) => number = (v) => v;
  private fix: Map<number, boolean> = new Map();

  /** ∃ the variables for which `q` holds: f */
  exists(f: Node, q: (v: number) => boolean, tag: string): Node {
    this.whole = this.tag(EXISTS, tag); this.q = q;
    return this.ex(f);
  }
  private ex(f: Node): Node {
    if (f <= 1) return f;
    let r = this.known(f, 0, this.whole);
    if (r >= 0) return r;
    r = this.ex(this.los[f]);
    r = this.join(this.vars[f], r, this.ex(this.his[f]));
    return this.keep(f, 0, this.whole, r);
  }
  /** the node of the two results at variable `v`, or their disjunction when `v` goes */
  private join(v: number, lo: Node, hi: Node): Node { return this.q(v) ? this.or(lo, hi) : this.mk(v, lo, hi); }

  /** ∃ the variables for which `q` holds: f ∧ g, without building f ∧ g whole */
  relprod(f: Node, g: Node, q: (v: number) => boolean, tag: string): Node {
    this.under = this.tag(RELPROD, tag); this.whole = this.tag(EXISTS, tag); this.q = q;
    return this.rel(f, g);
  }
  private rel(f: Node, g: Node): Node {
    let r = this.relKnown(f, g);
    if (r >= 0) return r;
    const v = this.first(f, g, 1);
    r = this.rel(this.at0(f, v), this.at0(g, v));
    if (r === 1 && this.q(v)) return this.relKeep(f, g, 1);
    r = this.join(v, r, this.rel(this.at1(f, v), this.at1(g, v)));
    return this.relKeep(f, g, r);
  }
  /** the result when one of the two is a constant or it is known, or -1 */
  private relKnown(f: Node, g: Node): Node {
    if (f === 0 || g === 0) return 0;
    if (f === 1) return this.ex(g);
    if (g === 1) return this.ex(f);
    return f < g ? this.known(f, g, this.under) : this.known(g, f, this.under);
  }
  private relKeep(f: Node, g: Node, r: Node): Node {
    return f < g ? this.keep(f, g, this.under, r) : this.keep(g, f, this.under, r);
  }

  /** f with each variable v renamed to `to(v)`; `to` must keep the order of the variables of f */
  rename(f: Node, to: (v: number) => number, tag: string): Node {
    this.under = this.tag(RENAME, tag); this.to = to;
    return this.ren(f);
  }
  private ren(f: Node): Node {
    if (f <= 1) return f;
    let r = this.known(f, 0, this.under);
    if (r >= 0) return r;
    r = this.ren(this.los[f]);
    r = this.mk(this.to(this.vars[f]), r, this.ren(this.his[f]));
    return this.keep(f, 0, this.under, r);
  }

  /** f with the variables of `fix` set to their values */
  restrict(f: Node, fix: Map<number, boolean>, tag: string): Node {
    this.under = this.tag(RESTRICT, tag); this.fix = fix;
    return this.res(f);
  }
  private res(f: Node): Node {
    if (f <= 1) return f;
    let r = this.known(f, 0, this.under);
    if (r >= 0) return r;
    const b = this.fix.get(this.vars[f]);
    if (b !== undefined) r = this.res(b ? this.his[f] : this.los[f]);
    else { r = this.res(this.los[f]); r = this.mk(this.vars[f], r, this.res(this.his[f])); }
    return this.keep(f, 0, this.under, r);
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
