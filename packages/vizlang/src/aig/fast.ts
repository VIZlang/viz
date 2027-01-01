import { isLiteral, nodes, read, wellFormed, type Aig } from "../trusted/tseitin.js";

export interface Encoded {
  clauses: number[][];
  variables: number;
  // A literal marked in its polarity (a declared use, or a literal reached from one) -> its CNF literal, or a constant.
  of(l: number): number | boolean;
}

export function encodeFast(aig: Aig, declared: ArrayLike<number>): Encoded {
  const leaves = aig.leaves, ands = read(aig.ands), uses = read(declared);
  if (ands === undefined || uses === undefined) throw new RangeError("not an array of 32-bit integers");
  const g: Aig = { leaves, ands };
  if (!wellFormed(g)) throw new RangeError("the AIG is not well formed");
  if (!uses.every((u) => isLiteral(g, u))) throw new RangeError("a use is not a literal of the AIG");
  const size = nodes(g);
  const rep = new Int32Array(size); // node -> an equal literal, simplified
  const same = (l: number): number => rep[l >> 1]! ^ (l & 1);
  const fanin = (n: number, k: 0 | 1): number => same(g.ands[2 * (n - g.leaves - 1) + k]!);
  for (let n = 1; n < size; n++) {
    rep[n] = 2 * n;
    if (n <= g.leaves) continue;
    const a = fanin(n, 0), b = fanin(n, 1);
    if (a === 0 || b === 0 || a === (b ^ 1)) rep[n] = 0;
    else if (a === 1 || a === b) rep[n] = b;
    else if (b === 1) rep[n] = a;
  }
  const mark = new Uint8Array(size); // bit 1: used positively; bit 2: used negatively
  const use = (l: number): void => { mark[l >> 1]! |= l & 1 ? 2 : 1; };
  for (const u of uses) use(same(u));
  for (let n = size - 1; n > g.leaves; n--) {
    for (const k of [0, 1] as const) {
      if (mark[n]! & 1) use(fanin(n, k));
      if (mark[n]! & 2) use(fanin(n, k) ^ 1);
    }
  }
  const name = new Int32Array(size);
  let variables = 0;
  for (let n = 1; n < size; n++) if (mark[n] !== 0) name[n] = ++variables;
  const cnf = (l: number): number => (l & 1 ? -name[l >> 1]! : name[l >> 1]!);
  const clauses: number[][] = [];
  for (let n = g.leaves + 1; n < size; n++) {
    if (mark[n] === 0) continue;
    const x = name[n]!, a = cnf(fanin(n, 0)), b = cnf(fanin(n, 1));
    if (mark[n]! & 1) clauses.push([-x, a], [-x, b]);
    if (mark[n]! & 2) clauses.push([x, -a, -b]);
  }
  const of = (l: number): number | boolean => {
    if (!isLiteral(g, l)) throw new RangeError("not a literal of the AIG");
    const r = same(l);
    if (r <= 1) return r === 1;
    if ((mark[r >> 1]! & (r & 1 ? 2 : 1)) === 0) throw new Error("the literal is not marked in this polarity");
    return cnf(r);
  };
  return { clauses, variables, of };
}
