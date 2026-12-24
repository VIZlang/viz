// LRAT proofs: the text and the binary form, read and written, and the translation to the checker's stream
// (docs/design/0.3-m0-solver.md, sections 2.3, 2.6 and 5.2; docs/design/0.3-m0-proof.md, 2.7). Untrusted: a mistake
// here gives another proof, which the checker checks against the same formula. It can lose a proof, never accept a
// satisfiable formula.
//
// Everything here speaks in streams, the checker's: `1, id, literals, 0, hints, 0` adds a clause and `2, ids, 0`
// deletes. A stream read from a file has the file's own ids and variables, which may not fit in 32 bits, so it is a
// Float64Array; `toChecker` renumbers them.
import { Bytes, FormatError, Numbers, TextReader } from "./bytes.js";
import type { Clauses } from "./types.js";

const ADD = 1, DELETE = 2;
const BYTE_A = 97, BYTE_D = 100;
/** an id that no checked formula has: the checker answers `unknown_id` */
const NO_ID = 2 ** 31 - 1;
/** the id of a tautology that the proof adds, which the translation leaves out */
const LEFT_OUT = 0;
/** the largest number that the binary form holds here: the reader takes 2n + 1 exactly */
const MAX_BINARY = 2 ** 52 - 1;

// ---- reading ----

/** Reads a proof, in text or binary: a text starts with a digit or a comment, a binary one with `a` or `d`. */
export function parseLrat(bytes: Uint8Array): Float64Array {
  return bytes[0] === BYTE_A || bytes[0] === BYTE_D ? parseLratBinary(bytes) : parseLratText(bytes);
}

/** `id literals 0 hints 0` adds, and `id d ids 0` deletes (the id before `d` says nothing). */
export function parseLratText(bytes: Uint8Array): Float64Array {
  const r = new TextReader(bytes), out = new Numbers();
  const list = (): void => {
    for (;;) {
      if (!r.more()) r.fail("the proof ends inside a step");
      const n = r.int();
      out.push(n);
      if (n === 0) return;
    }
  };
  while (r.more()) {
    const id = r.int();
    if (!r.more()) r.fail("the proof ends inside a step");
    if (r.is("d")) {
      r.word();
      out.push(DELETE);
      list();
    } else {
      out.push(ADD);
      out.push(id);
      list();
      list();
    }
  }
  return out.view();
}

/** `a id literals 0 hints 0` and `d ids 0`, where a number n is 2|n|, plus 1 if it is negative, in groups of 7 bits from
 *  the low end, each but the last with its high bit set. This is what CaDiCaL writes. */
export function parseLratBinary(bytes: Uint8Array): Float64Array {
  const out = new Numbers();
  let pos = 0;
  const number = (): number => {
    const from = pos;
    let n = 0, unit = 1, b = 0;
    do {
      if (pos >= bytes.length) throw new FormatError(`byte ${pos}: the proof ends inside a step`, pos);
      b = bytes[pos++]!;
      n += (b & 127) * unit;
      unit *= 128;
      if (n > Number.MAX_SAFE_INTEGER || unit > 2 ** 63) throw new FormatError(`byte ${from}: the number is too large`, from);
    } while (b > 127);
    if (n === 1) throw new FormatError(`byte ${from}: a negative zero`, from);
    return n % 2 === 1 ? -(n - 1) / 2 : n / 2;
  };
  const list = (): void => { for (let n = number(); ; n = number()) { out.push(n); if (n === 0) return; } };
  while (pos < bytes.length) {
    const kind = bytes[pos++]!;
    if (kind === BYTE_D) { out.push(DELETE); list(); continue; }
    if (kind !== BYTE_A) throw new FormatError(`byte ${pos - 1}: a step starts with 'a' or 'd'`, pos - 1);
    out.push(ADD);
    out.push(number());
    list();
    list();
  }
  return out.view();
}

// ---- the steps of a stream ----

interface Visitor {
  /** the literals are in [c, cEnd), the hints in [cEnd + 1, hEnd) */
  add(id: number, c: number, cEnd: number, hEnd: number): void;
  delete(from: number, to: number): void;
}
/** `until`: stop after the first empty clause, where the checker stops */
function eachStep(s: ArrayLike<number>, v: Visitor, until = false): void {
  const zero = (i: number): number => {
    while (i < s.length && s[i] !== 0) i++;
    if (i >= s.length) throw new FormatError("the stream ends inside a step", s.length);
    return i;
  };
  for (let i = 0; i < s.length;) {
    if (s[i] === DELETE) {
      const end = zero(i + 1);
      v.delete(i + 1, end);
      i = end + 1;
    } else if (s[i] === ADD) {
      const c = i + 2, cEnd = zero(c), hEnd = zero(cEnd + 1);
      v.add(s[i + 1]!, c, cEnd, hEnd);
      if (until && c === cEnd) return;
      i = hEnd + 1;
    } else throw new FormatError(`a step starts with ${ADD} or ${DELETE}, not ${s[i]}`, i);
  }
}

// ---- writing ----

/** The text of a proof of a formula of `clauses` clauses. */
export function lratText(stream: ArrayLike<number>, clauses: number): Uint8Array {
  const out = new Bytes();
  let last = clauses;
  const list = (from: number, to: number): void => { for (let i = from; i < to; i++) out.text(`${stream[i]} `); out.text("0"); };
  eachStep(stream, {
    add(id, c, cEnd, hEnd) { last = id; out.text(`${id} `); list(c, cEnd); out.text(" "); list(cEnd + 1, hEnd); out.text("\n"); },
    delete(from, to) { out.text(`${last} d `); list(from, to); out.text("\n"); },
  });
  return out.take();
}

export function lratBinary(stream: ArrayLike<number>): Uint8Array {
  const out = new Bytes();
  const number = (n: number, at: number): void => {
    if (Math.abs(n) > MAX_BINARY) throw new FormatError(`${n} is too large for the binary form`, at);
    let x = 2 * Math.abs(n) + (n < 0 ? 1 : 0);
    for (; x > 127; x = Math.floor(x / 128)) out.byte((x % 128) + 128);
    out.byte(x);
  };
  const list = (from: number, to: number): void => { for (let i = from; i < to; i++) number(stream[i]!, i); out.byte(0); };
  eachStep(stream, {
    add(id, c, cEnd, hEnd) { out.byte(BYTE_A); number(id, c - 1); list(c, cEnd); list(cEnd + 1, hEnd); },
    delete(from, to) { out.byte(BYTE_D); list(from, to); },
  });
  return out.take();
}

/** The same proof without ids and hints, in the text of DRAT, for tools used in development. */
export function dratText(stream: ArrayLike<number>, clauses: Clauses): Uint8Array {
  const out = new Bytes();
  const text = new Map<number, string>(clauses.map((c, i) => [i + 1, c.map((l) => `${l} `).join("")]));
  eachStep(stream, {
    add(id, c, cEnd) {
      let t = "";
      for (let i = c; i < cEnd; i++) t += `${stream[i]} `;
      text.set(id, t);
      out.text(`${t}0\n`);
    },
    delete(from, to) {
      for (let i = from; i < to; i++) {
        const t = text.get(stream[i]!);
        if (t === undefined) throw new FormatError(`the clause ${stream[i]} is deleted and does not exist`, i);
        text.delete(stream[i]!);
        out.text(`d ${t}0\n`);
      }
    },
  });
  return out.take();
}

// ---- the translation ----

/** The checker's stream of a proof with ids and variables of its own. It numbers the added clauses from the formula's
 *  last id, and the new variables from its last variable; sorts the RAT groups; and drops the hints that do nothing (one
 *  already satisfied, and those after a conflict), which it finds by following the hints as the checker does. An added
 *  clause with a literal twice is written with it once, in its first place. A tautology that the proof adds is left out,
 *  with its deletions, its RAT groups and the hints that name it: it can be neither unit nor falsified, so it takes part
 *  in no step. Any other step that is wrong stays wrong: its hints are passed on, for the checker to refuse. It throws a
 *  FormatError where the proof is not a list of steps, or its ids do not grow. */
export function toChecker(clauses: Clauses, proof: ArrayLike<number>): Int32Array {
  const m = clauses.length;
  const out = new Numbers();
  // the clauses: literals followed by 0, and where each id starts (-1: deleted)
  const store = new Numbers(), start = new Numbers();
  start.push(-1);
  let variables = 0;
  for (const c of clauses) {
    start.push(store.length);
    for (const l of c) { store.push(l); variables = Math.max(variables, Math.abs(l)); }
    store.push(0);
  }
  const known = variables, fresh = new Map<number, number>();
  const literal = (l: number): number => {
    const v = Math.abs(l);
    if (v <= known) return l;
    let n = fresh.get(v);
    if (n === undefined) fresh.set(v, n = ++variables);
    return l < 0 ? -n : n;
  };
  // the ids of the added clauses, which grow, and the id that each one has here
  const added = new Numbers(), given = new Numbers();
  let last = m;
  /** where an id is among them, or -1 */
  const find = (id: number): number => {
    let lo = 0, hi = added.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (added.at(mid) < id) lo = mid + 1; else hi = mid; }
    return lo < added.length && added.at(lo) === id ? lo : -1;
  };
  const idOf = (id: number): number => {
    if (id >= 1 && id <= m) return id;
    const k = find(id);
    return k < 0 ? NO_ID : given.at(k);
  };
  const clauseOf = (id: number): number => (id === NO_ID ? -1 : start.at(id));

  let val = new Int8Array(known + 1);
  const trail: number[] = [];
  const value = (l: number): number => (l > 0 ? val[l]! : -val[-l]!);
  const assign = (l: number): void => { val[Math.abs(l)] = l > 0 ? 1 : -1; trail.push(Math.abs(l)); };
  const undo = (to: number): void => { while (trail.length > to) val[trail.pop()!] = 0; };
  /** follows the positive hints in [from, to), and passes on those that count; whether they reach a conflict */
  const run = (from: number, to: number): boolean => {
    for (let h = from; h < to; h++) {
      const id = idOf(proof[h]!);
      if (id === LEFT_OUT) continue;
      const c = clauseOf(id);
      let unit = 0, satisfied = false, wrong = c < 0;
      for (let p = c; c >= 0 && !satisfied && store.at(p) !== 0; p++) {
        const l = store.at(p), v = value(l);
        if (v > 0) satisfied = true;
        else if (v === 0 && l !== unit) { if (unit !== 0) wrong = true; unit = l; }
      }
      if (satisfied) continue;
      out.push(id);
      if (wrong) { for (let k = h + 1; k < to; k++) if (idOf(proof[k]!) !== LEFT_OUT) out.push(idOf(proof[k]!)); return false; }
      if (unit === 0) return true;
      assign(unit);
    }
    return false;
  };

  eachStep(proof, {
    delete(from, to) {
      const ids: number[] = [];
      for (let i = from; i < to; i++) {
        const id = idOf(proof[i]!);
        if (id === LEFT_OUT) { given.set(find(proof[i]!), NO_ID); continue; } // a second deletion is of an unknown clause
        ids.push(id);
        if (id !== NO_ID) start.set(id, -1);
      }
      if (ids.length === 0 && to > from) return;
      for (const x of [DELETE, ...ids, 0]) out.push(x);
    },
    add(id, c, cEnd, hEnd) {
      const before = added.length > 0 ? added.at(added.length - 1) : m;
      if (!(id > before)) throw new FormatError(`the id ${id} is not greater than the last one, ${before}`, c - 1);
      const clause = new Set<number>();
      let tautology = false;
      for (let i = c; i < cEnd; i++) { if (clause.has(-proof[i]!)) tautology = true; clause.add(proof[i]!); }
      if (tautology) { added.push(id); given.push(LEFT_OUT); return; }
      const at = store.length;
      out.push(ADD);
      out.push(++last);
      for (const x of clause) { const l = literal(x); store.push(l); out.push(l); }
      store.push(0);
      out.push(0);
      if (val.length <= variables) { const more = new Int8Array(2 * variables + 1); more.set(val); val = more; }
      for (let p = at; store.at(p) !== 0; p++) if (value(store.at(p)) === 0) assign(-store.at(p));

      let h = cEnd + 1;
      while (h < hEnd && proof[h]! > 0) h++;
      if (!run(cEnd + 1, h)) {
        const groups: { id: number; from: number; to: number }[] = [];
        while (h < hEnd) {
          const from = h + 1, j = idOf(-proof[h]!);
          for (h = from; h < hEnd && proof[h]! > 0;) h++;
          if (j !== LEFT_OUT) groups.push({ id: j, from, to: h });
        }
        groups.sort((a, b) => a.id - b.id);
        const base = trail.length, pivot = store.at(at);
        for (const g of groups) {
          out.push(-g.id);
          let done = false;
          const d = clauseOf(g.id);
          for (let p = d; d >= 0 && !done && store.at(p) !== 0; p++) {
            const l = store.at(p);
            if (l === -pivot) continue;
            if (value(l) > 0) done = true;
            else if (value(l) === 0) assign(-l);
          }
          if (!done) run(g.from, g.to);
          undo(base);
        }
      }
      undo(0);
      out.push(0);
      added.push(id);
      given.push(last);
      start.push(at);
    },
  }, true);
  return new Int32Array(out.view());
}
