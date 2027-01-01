// An AIG: node 0 is the constant false, nodes 1..leaves are its leaves, node leaves + 1 + k is the AND of the
// literals ands[2k] and ands[2k + 1]. A literal is 2n or 2n + 1 (the complement of node n).
export interface Aig { leaves: number; ands: Int32Array }

// A private copy of an array of 32-bit integers, its length and each cell read once; undefined if it is not one.
export function read(a: ArrayLike<number>): Int32Array | undefined {
  if (typeof a !== "object" || a === null) return undefined;
  const n = a.length;
  if (!Number.isInteger(n) || n < 0 || n >= 2 ** 31) return undefined;
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const v = a[i]!;
    if (typeof v !== "number" || (v | 0) !== v) return undefined;
    out[i] = v;
  }
  return out;
}

export const nodes = (g: Aig): number => 1 + g.leaves + g.ands.length / 2;

export function wellFormed(g: Aig): boolean {
  if (!Number.isInteger(g.leaves) || g.leaves < 0 || g.ands.length % 2 !== 0) return false;
  if (nodes(g) > 2 ** 30 - 1) return false;
  for (let k = 0; k < g.ands.length; k++) {
    const own = 1 + g.leaves + (k >> 1);
    if (g.ands[k]! < 0 || g.ands[k]! >= 2 * own) return false;
  }
  return true;
}

export const isLiteral = (g: Aig, l: number): boolean => Number.isInteger(l) && l >= 0 && l < 2 * nodes(g);

// The CNF literal of the AIG literal l, when node n stands for the CNF literal name[n].
export const lit = (name: Int32Array, l: number): number => (l & 1 ? -name[l >> 1]! : name[l >> 1]!);

// The three clauses of every AND node in the cone of the roots. The caller has checked wellFormed(g) and that each
// root is a literal of g, and owns every argument.
export function gates(g: Aig, name: Int32Array, roots: Int32Array, out: number[][]): void {
  const need = new Uint8Array(nodes(g));
  for (let i = 0; i < roots.length; i++) need[roots[i]! >> 1] = 1;
  for (let n = nodes(g) - 1; n > g.leaves; n--) {
    if (need[n] === 0) continue;
    const a = g.ands[2 * (n - g.leaves - 1)]!;
    const b = g.ands[2 * (n - g.leaves - 1) + 1]!;
    need[a >> 1] = 1;
    need[b >> 1] = 1;
    const x = name[n]!;
    out.push([-x, lit(name, a)], [-x, lit(name, b)], [x, -lit(name, a), -lit(name, b)]);
  }
}

// T(G, R): the reference CNF of the constraint R. It throws if G is not well formed or R is not made of its literals.
export function reference(aig: Aig, constraint: ArrayLike<number>): number[][] {
  const leaves = aig.leaves, ands = read(aig.ands), roots = read(constraint);
  if (ands === undefined || roots === undefined) throw new RangeError("not an array of 32-bit integers");
  const g: Aig = { leaves, ands };
  if (!wellFormed(g)) throw new RangeError("the AIG is not well formed");
  if (!roots.every((r) => isLiteral(g, r))) throw new RangeError("a root is not a literal of the AIG");
  const name = Int32Array.from({ length: nodes(g) }, (_, n) => n + 1);
  const out: number[][] = [[-1]];
  gates(g, name, roots, out);
  for (const r of roots) out.push([lit(name, r)]);
  return out;
}
