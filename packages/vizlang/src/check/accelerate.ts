// Acceleration of periodic timers (item 7 of 0.2, PO10): the periodic cycle, the closed form of its iterates, the search
// for the period where something else can happen (Theorem B) and the one zone of all the later periods (Theorem A). The
// definitions and the proofs are in docs/design/item7-proof.md; the names here are its names.
import type { Action, State } from "../run/step.js";
import { Zone, le } from "./dbm.js";
import { ClockOp, TimeSlots, handlesOf, splitDiagonal, storedInstants } from "./timed.js";

/** A periodic cycle at a stored state: the handle `h` of its timer's deadline there, and its period `P` (ms). */
export interface Cycle { h: number; P: number }

/** A run from a stored state: its action, its clock operations, the state it leads to and its zone before the split. */
export interface CycleRun { a: Action; ops: ClockOp[]; n: State; whole: Zone }

/** Whether a run is a periodic cycle, but for C1's comparison of the discrete parts, which is the caller's (it needs
 *  the canonical form): C2, C4, C3, and the part of C1 on the clocks.
 *
 *  `h` are the handles of the stored state (1, 2, … in canonical order). The log alone does not show a clock that
 *  moves: a handler that exchanges two time variables makes, resets and compares nothing. So the clocks are compared
 *  one by one: every canonical position of the successor holds the clock the stored state has there, and T's holds
 *  the new one. */
export function cycleOf(r: CycleRun, slots: TimeSlots, K: number[]): Cycle | null {
  if (r.a.type !== "timer" || r.ops.length !== 2) return null;
  const [due, arm] = r.ops;
  // C2: T's due guard (now >= its deadline), then one new clock at an exact offset, and nothing else
  if (due.k !== "bound" || due.a !== 0 || due.bound !== le(0)) return null;
  if (arm.k !== "make" || arm.w || arm.lo !== arm.hi) return null;
  // C4: with a period of 0 the bound of the search below is not defined
  if (!(arm.lo > 0)) return null;
  const h = due.b;
  if (!handlesOf(r.n, slots).every((x, i) => x === (i + 1 === h ? arm.h : i + 1))) return null;
  // C3: one piece of the split on G*
  let pieces = 0;
  for (const _p of splitDiagonal(r.whole, storedInstants(r.n, slots), K)) if (++pieces > 1) return null;
  return pieces === 1 ? { h, P: arm.lo } : null;
}

/** The invariants of a state, as bounds x_h <= b. */
type Inv = { h: number; b: number }[];

/** Post^j(R) by Lemma 1: every clock of `R` but T's later by d in [jP, j(P + L)], within the invariants `inv` of the
 *  other clocks, and T just armed; null if it is empty. `R` has T just armed (its clock is -P). A delay above `M` has
 *  no upper bound here: past M every clock is above every constant, so neither what can happen nor the extrapolated
 *  zone changes, and j(P + L) stays exact. */
export function iterate(R: Zone, c: Cycle, L: number, M: number, inv: Inv, j: number): Zone | null {
  const lo = j * c.P, hi = j * (c.P + L);
  if (!Number.isSafeInteger(lo)) throw new Error(`internal error: period ${j} of a timer of ${c.P} ms`);
  return later(R, c, inv, lo, hi <= M ? hi : null);
}

/** `R` with every clock but T's later by d in [lo, hi] (no upper bound for null), within the invariants `inv` of the
 *  other clocks, and T just armed; null if it is empty. */
function later(R: Zone, c: Cycle, inv: Inv, lo: number, hi: number | null): Zone | null {
  const z = R.copy().up();
  const t = z.pos(c.h);
  // T's clock is d - P after a delay d
  z.constrain(0, t, le(c.P - lo));
  if (hi !== null) z.constrain(t, 0, le(hi - c.P));
  for (const x of inv) z.constrain(z.pos(x.h), 0, le(x.b));
  if (z.empty()) return null;
  const ids = R.ids.slice(1);
  return z.restrict(ids.filter((x) => x !== c.h)).addClock(c.h, -c.P, -c.P).restrict(ids);
}

/** n0 = ceil(P / L), for a lag L > 0: from the n0-th period on, the delays [jP, j(P + L)] of consecutive periods meet. */
const firstInTail = (c: Cycle, L: number): number => Math.ceil(c.P / L);

/** Whether the tail from `R` is worth a zone: whether it starts within the constants of the program (past them the periods
 *  are one zone already, extrapolated, and the ordinary search reaches it no later), and holds more than four periods,
 *  that is, whether the invariants of the other clocks leave room for the period n0 + 4. A rule of cost: a tail left out changes no result, since the
 *  ordinary search finds its periods one by one (item7-proof.md, section 7). A tail is one more wide zone to expand, and
 *  where a second periodic timer cuts every wait short, such zones cost more than the few periods they stand for. */
export function worthATail(R: Zone, c: Cycle, L: number, k: { shift: number; M: number }, inv: Inv): boolean {
  if (firstInTail(c, L) * c.P > k.M + k.shift) return false;
  return later(R, c, inv, Math.min((firstInTail(c, L) + 4) * c.P, k.M + k.shift + 1), null) !== null;
}

/** Theorem A, for a lag L > 0: the tail of the cycle from `R`, the union of Post^j(R) for every j >= n0: the
 *  delays of those periods meet, so it is one zone, every delay d >= n0 P; null if it is empty. With no
 *  lag the delays never meet, and there is no tail (the caller's: Theorem B alone).
 *
 *  `k`: the largest constant M of the program, on clocks shifted by `shift`. A lower bound above M + shift gives the same
 *  zone once extrapolated, whatever it is, so M + shift + 1 stands for it and the constants stay exact integers. */
export function tail(R: Zone, c: Cycle, L: number, k: { shift: number; M: number }, inv: Inv): Zone | null {
  const n0 = firstInTail(c, L);
  return later(R, c, inv, Math.min(n0 * c.P, k.M + k.shift + 1), null);
}

/** What a stored state reached by a jump or a tail skips, after the firing that leads to `R`: `m` periods of the cycle, or for
 *  null those of the tail. */
export interface Skip { c: Cycle; m: number | null }

/** The zone a skip leads to from `R` (`iterate` or `tail`), null if it is empty. */
export function skipped(R: Zone, k: Skip, L: number, K: { shift: number; M: number }, inv: Inv): Zone | null {
  return k.m === null ? tail(R, k.c, L, K, inv) : iterate(R, k.c, L, K.M, inv, k.m);
}

/** The bounds of the delay of a skip, for the solver of counterexamples (Lemma 1; Theorem A for a tail). */
export function delayOf(k: Skip, L: number): { lo: number; hi: number | null } {
  return k.m === null ? { lo: firstInTail(k.c, L) * k.c.P, hi: null } : { lo: k.m * k.c.P, hi: k.m * (k.c.P + L) };
}

/** The number of periods of a skip whose delay is `d` ticks (`scale` per ms): the least j with j >= n0 (or `m`) and
 *  d <= j(P + L) (item7-proof.md, section 8). */
export function periodsOf(k: Skip, L: number, d: number, scale: number): number {
  return k.m ?? Math.max(firstInTail(k.c, L), Math.ceil(d / ((k.c.P + L) * scale)));
}

/** The least j in [lo, hi] where `p` holds, for a `p` that is monotone in j and holds at `hi`. */
function least(lo: number, hi: number, p: (j: number) => boolean): number {
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (p(mid)) hi = mid; else lo = mid + 1;
  }
  return lo;
}

/** Theorem B: the iterate that stands for the chain from `R`, a pass-through successor of the cycle: Post^m(R) for the
 *  least m >= 1 where something else can happen (`pass` is false), or null if there is none (the chain reaches only
 *  the cycle's state). Two binary searches: first e, the first empty iterate, then m among the ones before it, where
 *  "not pass-through" is monotone (Lemma 2). N periods are more than M, the largest constant: there every clock is
 *  above every constant, so what can happen at N is what can happen later, and an invariant on another clock has
 *  emptied the iterate. */
export function jump(R: Zone, c: Cycle, L: number, M: number, inv: Inv, pass: (z: Zone) => boolean): { m: number; zone: Zone } | null {
  const N = Math.floor(M / c.P) + 1;
  const at = (j: number) => iterate(R, c, L, M, inv, j);
  const last = at(N) ? N : least(1, N, (j) => !at(j)) - 1;
  if (last < 1) return null;
  const busy = (j: number) => { const z = at(j); return z !== null && !pass(z); };
  if (!busy(last)) return null;
  const m = least(1, last, busy);
  return { m, zone: at(m)! };
}

/** Whether two runs from one state are the same run: the action and every choice (external results, watches, orders).
 *  The run of a cycle has no choice on time (C2). */
export function sameRun(a: Action, ea: boolean[], b: Action, eb: boolean[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b) && ea.length === eb.length && ea.every((x, i) => x === eb[i]);
}
