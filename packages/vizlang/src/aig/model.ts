// Sequential AIGs: the model of an AIGER file, its cone of influence, and its unrolling (docs/design/0.3-m0-solver.md,
// 4.1). Untrusted, as graph.ts is.
import { Graph } from "./graph.js";

/** The leaves are the inputs, then the latches; the ANDs follow, each after its fanins. */
export interface Sequential {
  inputs: number;
  /** of each latch: its next-state literal */
  next: Int32Array;
  /** of each latch: its initial value, 0 or 1, or -1 when it is free */
  init: Int32Array;
  ands: Int32Array;
  outputs: Int32Array;
  /** literals that must never be true, in a run where the constraints were true up to and including that step */
  bad: Int32Array;
  constraints: Int32Array;
}
export const aigOf = (m: Sequential): { leaves: number; ands: Int32Array } => ({ leaves: m.inputs + m.next.length, ands: m.ands });

/** The part of a model that its bad literals and its constraints depend on, through any number of steps. The outputs are
 *  dropped. `inputs` and `latches` give the old index of each one kept, to read a trace of the part as one of the model. */
export function coneOfInfluence(m: Sequential): { model: Sequential; inputs: number[]; latches: number[] } {
  const aig = aigOf(m), latches = m.next.length, need = new Uint8Array(1 + aig.leaves + m.ands.length / 2), open: number[] = [];
  // each node once: an AND leads to its fanins, and a latch to its next state
  const reach = (l: number): void => { const n = l >> 1; if (need[n] === 0) { need[n] = 1; open.push(n); } };
  for (const l of m.bad) reach(l);
  for (const l of m.constraints) reach(l);
  while (open.length > 0) {
    const n = open.pop()!, k = 2 * (n - aig.leaves - 1);
    if (k >= 0) { reach(m.ands[k]!); reach(m.ands[k + 1]!); } else if (n > m.inputs) reach(m.next[n - 1 - m.inputs]!);
  }
  const to = new Int32Array(need.length), image = (l: number): number => to[l >> 1]! ^ (l & 1), ands: number[] = [];
  const range = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => i).filter((i) => need[from + i] !== 0);
  const keptInputs = range(1, m.inputs), keptLatches = range(1 + m.inputs, latches), leaves = keptInputs.length + keptLatches.length;
  keptInputs.forEach((i, k) => { to[1 + i] = 2 * (1 + k); });
  keptLatches.forEach((i, k) => { to[1 + m.inputs + i] = 2 * (1 + keptInputs.length + k); });
  for (let n = 1 + aig.leaves; n < need.length; n++) {
    if (need[n] === 0) continue;
    const k = 2 * (n - aig.leaves - 1);
    ands.push(image(m.ands[k]!), image(m.ands[k + 1]!));
    to[n] = 2 * (leaves + ands.length / 2);
  }
  return {
    model: {
      inputs: keptInputs.length,
      next: Int32Array.from(keptLatches, (i) => image(m.next[i]!)),
      init: Int32Array.from(keptLatches, (i) => m.init[i]!),
      ands: Int32Array.from(ands), outputs: new Int32Array(0), bad: m.bad.map(image), constraints: m.constraints.map(image),
    },
    inputs: keptInputs, latches: keptLatches,
  };
}

/** One step of an unrolling, as literals of its graph. */
export interface Frame { inputs: number[]; latches: number[]; bad: number[]; constraints: number[] }
/** Steps 0 to `depth` of a model, in one graph. A run of the model that is in bad literal b at step k exists exactly when
 *  frames[k].bad[b] can be true with the constraints of the frames 0 to k. */
export function unroll(m: Sequential, depth: number, graph = new Graph()): Frame[] {
  const aig = aigOf(m), bads = m.bad.length;
  let state = Array.from(m.init, (v) => (v === -1 ? graph.leaf() : v));
  const frames: Frame[] = [];
  for (let k = 0; k <= depth; k++) {
    const inputs = Array.from({ length: m.inputs }, () => graph.leaf());
    const next = k < depth ? [...m.next] : []; // the last step needs no successor
    const roots = graph.copy(aig, [...inputs, ...state], [...m.bad, ...m.constraints, ...next]);
    frames.push({ inputs, latches: state, bad: roots.slice(0, bads), constraints: roots.slice(bads, roots.length - next.length) });
    state = roots.slice(roots.length - next.length);
  }
  return frames;
}
