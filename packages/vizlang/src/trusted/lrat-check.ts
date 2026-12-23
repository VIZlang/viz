export type LratReason =
  | "bad_input" | "too_large" | "memory" | "truncated" | "bad_step" | "bad_id" | "unknown_id" | "bad_literal"
  | "repeated_variable" | "not_unit" | "after_conflict" | "no_conflict" | "rat_candidates" | "no_empty_clause";
export type LratResult = { accepted: true; step: number } | { accepted: false; step: number; reason: LratReason };

const MAX_VAR = 2 ** 30 - 1;
const MAX_CELLS = 2 ** 31 - 1;

export function checkLrat(clauses: readonly (readonly number[])[], proof: Int32Array): LratResult {
  let step = 0;
  const no = (reason: LratReason): LratResult => ({ accepted: false, step, reason });

  // A. The snapshot. Each length and each cell of the arguments is read once, by index: first the whole formula, then
  // the proof. Reading may run code (a getter, a proxy); nothing below depends on more than the values read here.
  const isSize = (n: unknown): boolean => Number.isInteger(n) && (n as number) >= 0;
  if (!Array.isArray(clauses)) return no("bad_input");
  const m = clauses.length;
  if (!isSize(m)) return no("bad_input");
  const parts: (readonly number[])[] = [];
  const sizes: number[] = [];
  let cells = 1; // cell 0 is never the start of a clause: 0 in `start` means "not in F"
  let empty = false;
  for (let i = 0; i < m; i++) {
    const c = clauses[i]!;
    if (!Array.isArray(c)) return no("bad_input");
    const n = c.length;
    if (!isSize(n)) return no("bad_input");
    if (n === 0) empty = true;
    cells += n + 1;
    parts.push(c);
    sizes.push(n);
  }
  if (cells > MAX_CELLS) return no("too_large");
  let formula: Int32Array; // from cell 1, the literals of each clause, followed by 0
  try {
    formula = new Int32Array(cells);
  } catch {
    return no("memory");
  }
  let at = 1;
  let formulaVars = 0;
  for (let i = 0; i < m; i++) {
    for (let k = 0; k < sizes[i]!; k++) {
      const l = parts[i]![k]!;
      if (!Number.isInteger(l) || l === 0 || l > MAX_VAR || l < -MAX_VAR) return no("bad_input");
      formulaVars = Math.max(formulaVars, Math.abs(l));
      formula[at++] = l;
    }
    at++;
  }

  if (!(proof instanceof Int32Array)) return no("bad_input");
  const length = proof.length;
  if (!isSize(length)) return no("bad_input");
  const end = cells + length;
  if (end > MAX_CELLS) return no("too_large");
  const adds = Math.floor(length / 4); // an add step has at least 4 tokens, so there are at most `adds` of them
  const maxId = m + adds;
  const vars = formulaVars + adds;
  let cell: Int32Array, start: Int32Array, val: Int8Array, trail: Int32Array;
  try {
    cell = new Int32Array(end); // the formula, then the proof
    start = new Int32Array(maxId + 1); // id -> the cell of its first literal; 0: not in F
    val = new Int8Array(vars + 1); // variable -> 1 true, -1 false, 0 unassigned
    trail = new Int32Array(vars); // the assigned variables, in order
  } catch {
    return no("memory");
  }
  for (let k = 0; k < length; k++) {
    const t = proof[k]!;
    if (typeof t !== "number" || (t | 0) !== t) return no("bad_input");
    cell[cells + k] = t;
  }

  // B. The formula F: its clauses under the ids 1 .. m.
  if (empty) return { accepted: true, step };
  cell.set(formula);
  at = 1;
  for (let i = 0; i < m; i++) {
    start[i + 1] = at;
    at += sizes[i]! + 1;
  }

  // C. The assignment.
  let top = 0;
  const value = (l: number): number => (l > 0 ? val[l]! : -val[-l]!);
  const assign = (l: number): void => {
    val[Math.abs(l)] = l > 0 ? 1 : -1;
    trail[top++] = Math.abs(l);
  };
  const undo = (to: number): void => {
    while (top > to) val[trail[--top]!] = 0;
  };
  const zero = (i: number): number => {
    while (i < end && cell[i] !== 0) i++;
    return i < end ? i : -1;
  };
  const live = (id: number): number => (id >= 1 && id <= maxId ? start[id]! : 0);
  const has = (c: number, l: number): boolean => {
    for (let p = c; cell[p] !== 0; p++) if (cell[p] === l) return true;
    return false;
  };
  // Runs the positive hints in cells [from, to). "open": every hint was unit. "conflict": the last one was falsified.
  const run = (from: number, to: number): "open" | "conflict" | LratReason => {
    for (let h = from; h < to; h++) {
      const c = live(cell[h]!);
      if (c === 0) return "unknown_id";
      let unit = 0;
      for (let p = c; cell[p] !== 0; p++) {
        const l = cell[p]!;
        const v = value(l);
        if (v > 0) return "not_unit";
        if (v === 0 && l !== unit) {
          if (unit !== 0) return "not_unit";
          unit = l;
        }
      }
      if (unit === 0) return h + 1 === to ? "conflict" : "after_conflict";
      assign(unit);
    }
    return "open";
  };

  // D. The steps.
  let last = m;
  let i = cells;
  while (i < end) {
    step++;
    if (cell[i] === 2) {
      const z = zero(i + 1);
      if (z < 0) return no("truncated");
      for (let p = i + 1; p < z; p++) {
        const id = cell[p]!;
        if (live(id) === 0) return no("unknown_id");
        start[id] = 0;
      }
      i = z + 1;
      continue;
    }
    if (cell[i] !== 1) return no("bad_step");
    if (i + 1 >= end) return no("truncated");
    const id = cell[i + 1]!;
    if (id <= last || id > maxId) return no("bad_id");
    const c = i + 2; // the clause: cells [c, cEnd)
    const cEnd = zero(c);
    const hEnd = cEnd < 0 ? -1 : zero(cEnd + 1); // the hints: cells [cEnd + 1, hEnd)
    if (hEnd < 0) return no("truncated");

    for (let p = c; p < cEnd; p++) {
      const l = cell[p]!;
      if (Math.abs(l) > vars) return no("bad_literal");
      if (value(l) !== 0) return no("repeated_variable");
      assign(-l);
    }
    let h = cEnd + 1;
    while (h < hEnd && cell[h]! > 0) h++;
    const rup = run(cEnd + 1, h);
    if (rup === "conflict") {
      if (h < hEnd) return no("after_conflict");
    } else if (rup !== "open") {
      return no(rup);
    } else {
      if (c === cEnd) return no("no_conflict");
      const pivot = cell[c]!;
      const base = top;
      for (let j = 1; j <= last; j++) {
        const d = start[j]!;
        if (d === 0 || !has(d, -pivot)) continue;
        if (h >= hEnd || cell[h] !== -j) return no("rat_candidates");
        let g = h + 1;
        while (g < hEnd && cell[g]! > 0) g++;
        let done = false;
        for (let p = d; cell[p] !== 0 && !done; p++) {
          const l = cell[p]!;
          if (l === -pivot) continue;
          const v = value(l);
          if (v > 0) done = true;
          else if (v === 0) assign(-l);
        }
        if (done) {
          if (g > h + 1) return no("after_conflict");
        } else {
          const r = run(h + 1, g);
          if (r !== "conflict") return no(r === "open" ? "no_conflict" : r);
        }
        undo(base);
        h = g;
      }
      if (h < hEnd) return no("rat_candidates");
    }
    undo(0);
    if (c === cEnd) return { accepted: true, step };
    start[id] = c;
    last = id;
    i = hEnd + 1;
  }
  return no("no_empty_clause");
}
