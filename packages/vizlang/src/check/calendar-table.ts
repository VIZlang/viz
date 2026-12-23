// The calendar functions of dates as piecewise-affine tables (docs/design/item5-proof.md 3.3, Lemma 8), for engine E4:
// on the operands of an interval inside the calendar's domain, a function is x + c or a constant on each of a few
// pieces, or raises one runtime error on it. A table is computed by the calendar itself (`calendar`, impl.ts), checked
// against it at every point before it is used, and its size is known, and charged, before the first call.
import type { RuntimeCode } from "../codes/index.js";
import { DateSpec, calendarRange, inCalendar } from "../lang/dates.js";
import { RuntimeErr, calendar } from "./impl.js";

/** the value of a function at a point, or the code of the runtime error it raises there */
export type Outcome = number | RuntimeCode;
/** the operands up to `hi` (from the piece before): x + c when `add`, else c; or the error `code` */
export interface Piece { hi: number; add: boolean; c: number; code?: RuntimeCode }
/** a function on the operands [lo, hi], one row of pieces per n of [nlo, nlo + rows.length - 1]; a function of the
 *  date alone has one row, of n = 0 */
export interface CalendarTable { lo: number; hi: number; nlo: bigint; rows: Piece[][] }

/** the calendar's domain of a date type, as exact integers (`inCalendar`), checked at its ends */
export function calendarDomain(spec: DateSpec): { lo: bigint; hi: bigint } {
  const { lo, hi } = calendarRange(spec);
  if (!inCalendar(lo, spec) || inCalendar(lo - 1, spec) || !inCalendar(hi, spec) || inCalendar(hi + 1, spec)) throw new Error(`internal error: E4: the calendar's domain is not ${lo} .. ${hi}`);
  return { lo: BigInt(lo), hi: BigInt(hi) };
}

/** the outcome of a calendar function, as the interpreter computes it: an n beyond 2^53 - 1 is an exact integer there */
const EXACT = BigInt(Number.MAX_SAFE_INTEGER);
export function outcomeOf(name: string, spec: DateSpec, x: number, n: bigint): Outcome {
  let v: number;
  try { v = calendar(name, x, (n >= -EXACT && n <= EXACT ? Number(n) : n) as number, spec); } catch (e) {
    if (e instanceof RuntimeErr && e.code !== undefined && e.code !== "runtime.calendar_out_of_range") return e.code;
    throw e;
  }
  if (!Number.isSafeInteger(v)) throw new Error(`internal error: E4: '${name}' of ${x} is ${v}`);
  return v;
}

/** the calls a table makes: one per operand and n */
export const callsOf = (lo: bigint, hi: bigint, nlo: bigint, nhi: bigint): bigint => (hi - lo + 1n) * (nhi - nlo + 1n);

/** the maximal pieces of the outcomes at lo, lo + 1, … */
export function piecesOf(out: ArrayLike<Outcome>, lo: number): Piece[] {
  const pieces: Piece[] = [];
  for (let k = 0; k < out.length;) {
    const first = out[k];
    let end = k + 1;
    if (typeof first === "string") {
      while (end < out.length && out[end] === first) end++;
      pieces.push({ hi: lo + end - 1, add: false, c: 0, code: first });
    } else {
      const add = out[end] === first + 1;
      while (end < out.length && out[end] === first + (add ? end - k : 0)) end++;
      pieces.push({ hi: lo + end - 1, add, c: add ? first - (lo + k) : first });
    }
    k = end;
  }
  return pieces;
}

/** Checks a table at every point: its rows are those of [nlo, nhi], the pieces of each cut [lo, hi] in order, and the
 *  piece of each x gives the outcome of the function. A difference is a bug of this file, never a verdict. */
export function checkTable(t: CalendarTable, nhi: bigint, f: (x: number, n: bigint) => Outcome): void {
  const bad = (what: string) => { throw new Error(`internal error: E4: a calendar table ${what}`); };
  if (BigInt(t.rows.length) !== nhi - t.nlo + 1n) bad(`has ${t.rows.length} rows`);
  t.rows.forEach((row, i) => {
    const n = t.nlo + BigInt(i);
    let x = t.lo;
    for (const p of row) {
      if (p.hi < x || p.hi > t.hi) bad(`has a piece that ends at ${p.hi}`);
      for (; x <= p.hi; x++) {
        const got = p.code ?? (p.add ? x + p.c : p.c), want = f(x, n);
        if (got !== want) bad(`gives ${got} at ${x}, ${n}, where the calendar gives ${want}`);
      }
    }
    if (x !== t.hi + 1) bad(`ends at ${x - 1}, not at ${t.hi}`);
  });
}

const samePieces = (a: Piece[], b: Piece[]): boolean => a.length === b.length && a.every((p, i) => p.hi === b[i].hi && p.add === b[i].add && p.c === b[i].c && p.code === b[i].code);
/** The table of a function on [lo, hi], inside the calendar's domain, and [nlo, nhi]: one call per point. A row equal to
 *  the one before it is that row, not a copy: the numbers of months whose dates are beyond the years are millions in a
 *  table that the budget allows, and those with a date in the years 0001 to 9999 at most 119,988 for each operand. */
export function buildTable(name: string, spec: DateSpec, lo: number, hi: number, nlo: bigint, nhi: bigint): CalendarTable {
  const rows: Piece[][] = [];
  for (let n = nlo; n <= nhi; n++) {
    const out: Outcome[] = [];
    for (let x = lo; x <= hi; x++) out.push(outcomeOf(name, spec, x, n));
    const row = piecesOf(out, lo);
    checkTable({ lo, hi, nlo: n, rows: [row] }, n, (x) => out[x - lo]);
    const before = rows[rows.length - 1];
    rows.push(before && samePieces(before, row) ? before : row);
  }
  return { lo, hi, nlo, rows };
}
