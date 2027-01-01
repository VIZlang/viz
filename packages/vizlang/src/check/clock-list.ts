// The clock of dates of a program without `time` as a list of events, for engine E4 (docs/design/item5-proof.md 3.4,
// Lemma 9). An event is one boundary step of the default search: at its instant, a unit of one clock ends and its next
// unit that is not empty begins. The events are sorted by instant and, at one instant, by the clocks' declaration order.
// The position of a run is the number of events taken; now(D) is a function of it, kept as affine pieces, and so is
// whether the run may start there, and take a step that is not a boundary's.
import type { DateSpec } from "../lang/dates.js";
import { Clocks } from "../lang/dates.js";
import { CalendarTable, checkTable, piecesOf } from "./calendar-table.js";

export interface ClockList {
  /** the number of events: a position is one of 0 .. count */
  count: number;
  /** the instant of event k (0 .. count - 1), in ms after the run's first possible one; then `span`, where the first
   *  range ends and nothing more happens */
  at: Float64Array;
  /** the units of each clock at each position (a range may hold more than 2^31 of them), and the same as one row of affine pieces */
  units: Float64Array[];
  now: CalendarTable[];
  /** the positions up to `hi` (from the entry before): whether they are segment starts */
  starts: { hi: number; is: boolean }[];
}

/** The events of `clocks`: at most `clocks.maxSegments()` of them, which the caller has compared with its budget. */
export function clockList(clocks: Clocks): ClockList {
  const cs = clocks.cs as readonly DateSpec[], bad = (what: string) => { throw new Error(`internal error: E4: the list of the clock of dates ${what}`); };
  const most = clocks.maxSegments(), at = new Float64Array(most + 1), units = cs.map(() => new Float64Array(most + 1));
  const { t, end } = clocks.at(0);
  let count = 0;
  units.forEach((u, i) => { u[0] = t[i]; });
  for (;;) {
    // the first clock of those whose unit ends next, as `tick` takes them (src/run/step.ts)
    let i = 0;
    for (let k = 1; k < end.length; k++) if (end[k] < end[i]) i = k;
    if (end[i] >= clocks.span) break;
    if (t[i] >= clocks.last[i] || count >= most) bad("does not end");
    const to = clocks.next(i, t[i]);
    at[count++] = end[i];
    t[i] = to.unit;
    end[i] += to.ms;
    units.forEach((u, k) => { u[count] = t[k]; });
  }
  at[count] = clocks.span;
  const starts: ClockList["starts"] = [];
  for (let p = 0; p <= count; p++) {
    const is = p === 0 || p === count || at[p - 1] < at[p];
    if (is && clocks.at(p ? at[p - 1] : 0).t.some((u, i) => u !== units[i][p])) bad(`has other units after ${p} events than the clock shows then`);
    const last = starts[starts.length - 1];
    if (last && last.is === is) last.hi = p; else starts.push({ hi: p, is });
  }
  const now = units.map((u) => {
    const out = u.subarray(0, count + 1), table = { lo: 0, hi: count, nlo: 0n, rows: [piecesOf(out, 0)] };
    checkTable(table, 0n, (p) => out[p]);
    return table;
  });
  return { count, at: at.subarray(0, count + 1), units: units.map((u) => u.subarray(0, count + 1)), now, starts };
}
