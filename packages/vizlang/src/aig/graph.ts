// And-inverter graphs that grow (docs/design/0.3-m0-solver.md, 4.1), and their evaluator (4.2). Untrusted: a certificate
// is checked against the model as it was given, with none of this. A literal is 2n for node n and 2n + 1 for its
// complement; node 0 is the constant false, so 0 is false and 1 is true.
import type { Aig } from "../trusted/tseitin.js";

/** the checker's limit of nodes (src/trusted/tseitin.ts, `wellFormed`) */
export const MAX_NODES = 2 ** 30 - 1;

export const not = (l: number): number => l ^ 1;

/** Where the AND of a and b belongs in a table of mask + 1 cells, a power of two up to 2^31. Every bit of the two
 *  multiplications takes part, so that a large table is used whole. */
export function slot(a: number, b: number, mask: number): number {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  return (h ^ (h >>> 13)) & mask;
}

/** A graph under construction. Its leaves may come at any time; an AND comes after its fanins. No two ANDs have the same
 *  fanins, and none has one that is constant or two of the same node. */
export class Graph {
  // the fanins of each node, the larger literal first; -1 and the number of the leaf for a leaf
  private first = new Int32Array(64);
  private second = new Int32Array(64);
  private size = 1;
  /** the node of each leaf */
  private readonly leafNodes: number[] = [];
  // open addressing: the node of an AND, or 0
  private table = new Int32Array(128);
  private ands = 0;

  get nodes(): number { return this.size; }
  get leaves(): number { return this.leafNodes.length; }
  isAnd(n: number): boolean { return n > 0 && this.first[n]! >= 0; }

  private add(a: number, b: number): number {
    if (this.size >= MAX_NODES) throw new RangeError(`an AIG has at most ${MAX_NODES} nodes`);
    if (this.size === this.first.length) {
      const grow = (x: Int32Array): Int32Array<ArrayBuffer> => { const more = new Int32Array(2 * x.length); more.set(x); return more; };
      this.first = grow(this.first);
      this.second = grow(this.second);
    }
    this.first[this.size] = a;
    this.second[this.size] = b;
    return this.size++;
  }

  /** a new leaf, as a literal */
  leaf(): number {
    const n = this.add(-1, this.leafNodes.length);
    this.leafNodes.push(n);
    return 2 * n;
  }

  /** the cell of the table that has the AND of a and b, or the free one where it belongs */
  private cell(a: number, b: number): number {
    const mask = this.table.length - 1;
    let i = slot(a, b, mask);
    for (let n; (n = this.table[i]!) !== 0 && (this.first[n] !== a || this.second[n] !== b);) i = (i + 1) & mask;
    return i;
  }

  private check(l: number): void {
    if (!Number.isInteger(l) || l < 0 || l >= 2 * this.size) throw new RangeError(`${l} is not a literal of the graph`);
  }

  and(x: number, y: number): number {
    this.check(x);
    this.check(y);
    const a = Math.max(x, y), b = Math.min(x, y);
    // the only simplifications, each a boolean identity: 0 b = 0, 1 a = a, a a = a, a -a = 0
    if (b === 0 || a === not(b)) return 0;
    if (b === 1 || a === b) return a;
    let i = this.cell(a, b);
    if (this.table[i] !== 0) return 2 * this.table[i]!;
    if (2 * ++this.ands > this.table.length) {
      this.table = new Int32Array(2 * this.table.length);
      for (let n = 1; n < this.size; n++) if (this.isAnd(n)) this.table[this.cell(this.first[n]!, this.second[n]!)] = n;
      i = this.cell(a, b);
    }
    return 2 * (this.table[i] = this.add(a, b));
  }
  // the complement of a value that is not a literal can be one, so they are checked before it
  or(x: number, y: number): number { this.check(x); this.check(y); return not(this.and(not(x), not(y))); }
  xor(x: number, y: number): number { return this.and(this.or(x, y), not(this.and(x, y))); }
  /** if c then x else y */
  mux(c: number, x: number, y: number): number { this.check(c); this.check(x); this.check(y); return this.or(this.and(c, x), this.and(not(c), y)); }

  /** Copies the cone of `roots` of an AIG into this graph, with the literal `leaves[i]` in place of its leaf i + 1.
   *  Returns the literals of the roots. */
  copy(aig: Aig, leaves: ArrayLike<number>, roots: ArrayLike<number>): number[] {
    if (leaves.length !== aig.leaves) throw new RangeError(`the AIG has ${aig.leaves} leaves, and ${leaves.length} literals are given`);
    for (let i = 0; i < leaves.length; i++) this.check(leaves[i]!);
    const top = 2 * (1 + aig.leaves + aig.ands.length / 2);
    for (let i = 0; i < roots.length; i++) if (!Number.isInteger(roots[i]) || roots[i]! < 0 || roots[i]! >= top) throw new RangeError(`${roots[i]} is not a literal of the AIG`);
    const need = cone(aig, roots), to = new Int32Array(need.length);
    const image = (l: number): number => to[l >> 1]! ^ (l & 1);
    for (let n = 1; n < need.length; n++) {
      if (need[n] === 0) continue;
      const k = 2 * (n - aig.leaves - 1);
      to[n] = k < 0 ? leaves[n - 1]! : this.and(image(aig.ands[k]!), image(aig.ands[k + 1]!));
    }
    return Array.from(roots, image);
  }

  /** The cone of `roots` in the form of the encoders and of the files, with all the leaves first. */
  compact(roots: readonly number[]): { aig: Aig; roots: number[] } {
    for (const r of roots) this.check(r);
    const need = new Uint8Array(this.size), to = new Int32Array(this.size);
    for (const r of roots) need[r >> 1] = 1;
    for (let n = this.size - 1; n > 0; n--) if (need[n] !== 0 && this.isAnd(n)) need[this.first[n]! >> 1] = need[this.second[n]! >> 1] = 1;
    const image = (l: number): number => to[l >> 1]! ^ (l & 1), ands: number[] = [];
    this.leafNodes.forEach((n, i) => { to[n] = 2 * (i + 1); });
    for (let n = 1; n < this.size; n++) {
      if (need[n] === 0 || !this.isAnd(n)) continue;
      const a = image(this.first[n]!), b = image(this.second[n]!);
      ands.push(Math.max(a, b), Math.min(a, b)); // a leaf that came after an AND has another place here
      to[n] = 2 * (this.leaves + ands.length / 2);
    }
    return { aig: { leaves: this.leaves, ands: Int32Array.from(ands) }, roots: roots.map(image) };
  }
}

/** The cone of influence of some literals: 1 for each node that they depend on. */
export function cone(aig: Aig, roots: ArrayLike<number>): Uint8Array {
  const { leaves, ands } = aig, need = new Uint8Array(1 + leaves + ands.length / 2);
  for (let i = 0; i < roots.length; i++) need[roots[i]! >> 1] = 1;
  for (let n = need.length - 1; n > leaves; n--) {
    if (need[n] === 0) continue;
    need[ands[2 * (n - leaves - 1)]! >> 1] = 1;
    need[ands[2 * (n - leaves - 1) + 1]! >> 1] = 1;
  }
  return need;
}

/** The value of every node, 0 or 1, by the definition: what every encoding is tested against. */
export function evaluate(aig: Aig, leaves: ArrayLike<number | boolean>): Uint8Array {
  const value = new Uint8Array(1 + aig.leaves + aig.ands.length / 2);
  for (let i = 0; i < aig.leaves; i++) value[i + 1] = leaves[i] ? 1 : 0;
  for (let k = 0; k < aig.ands.length; k += 2) value[1 + aig.leaves + k / 2] = valueOf(value, aig.ands[k]!) & valueOf(value, aig.ands[k + 1]!);
  return value;
}
/** The value of a literal, from those of the nodes. */
export const valueOf = (values: Uint8Array, l: number): number => values[l >> 1]! ^ (l & 1);
