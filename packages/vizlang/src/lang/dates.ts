// Integer dates (F5b, docs/spec.md "Dates"): the one implementation of their calendar, shared by the typechecker,
// the interpreter, the runtime and the generated code, so that all of them agree on every value.
//
// A date type `date G in A .. B zone O` counts units of G ms from A, the first unit, in the fixed offset O, or in the
// wall clock of a named zone (item 4, docs/design/item4-proof.md). A value is a unit index: 0 for A, N - 1 for B, in
// both, so that everything on values below reads labels only. Wall times in the type's offset or zone are written as "local ms": the ms since
// 1970-01-01T00:00 of that wall clock, computed with the UTC functions of Date, so no host time zone is ever read.
// The calendar is the proleptic Gregorian one (Date's), over years 0001 to 9999.

import { ordOf, ordOut, shownValue } from "./ordered.js";
/** A date type, as the checker and the runtime keep it */
export interface DateSpec {
  /** the granularity, in ms */
  g: number;
  /** the first unit, in local ms */
  a: number;
  /** the number of units: (B - A) / G + 1 */
  n: number;
  /** the offset from UTC, in minutes; absent with a named zone */
  off?: number;
  /** the named zone (item 4) */
  zone?: NamedZone;
}
/** A zone of the IANA database as a date type keeps it: its name, the release of its rules, and its table up to the end
 *  of the type's last unit */
export interface NamedZone { readonly name: string; readonly release: string; readonly table: ZoneTable }

/** A named zone as a generated module records it (item4-proof.md 5.4): its name, the release, and the SHA-256 of the rules
 *  the type's clock reads (`spanRules`), in place of the table */
export interface ZoneRef { readonly name: string; readonly release: string; readonly sha256: string }
/** Data with date types, as a generated module has it: each named zone is a `ZoneRef` */
export type InModule<T> = T extends NamedZone ? ZoneRef : T extends object ? { [K in keyof T]: InModule<T[K]> } : T;

const DAY = 86_400_000;

/** The local ms of a literal written after '@': 2026-01-01, 2026-01-01T09:30, …T09:30:15, …T09:30:15.250; or a
 *  message why it is not a date. `start`: the start of a run, which may be after the year 9999, in the last unit of a
 *  range (item4-proof.md 5.7) */
export function parseLocal(text: string, start = false): number | string {
  const m = (start ? /^(\d{4}|[1-9]\d{4,5})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/ : /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/).exec(text);
  if (!m) return `${shownValue(text)} is not a date: write 2026-01-31, or 2026-01-31T09:30 with a time`;
  const [y, mo, d, h = "0", mi = "0", s = "0", frac = "0"] = m.slice(1);
  const Y = +y, M = +mo, D = +d, H = +h, Mi = +mi, S = +s, F = +frac.padEnd(3, "0");
  if (Y < 1) return `${shownValue(text)}: the year starts at 0001`;
  if (M < 1 || M > 12) return `${shownValue(text)}: there is no month ${mo}`;
  if (D < 1 || D > daysIn(Y, M)) return `${shownValue(text)}: ${y}-${mo} has ${daysIn(Y, M)} days`;
  if (H > 23 || Mi > 59 || S > 59) return `${shownValue(text)}: the time of day is out of range`;
  const day = utc(Y, M, D);
  // (the days that a Date holds end in 275760)
  if (Number.isNaN(day)) return `${shownValue(text)} is not a date: the year is past the last one there is`;
  return day + ((H * 60 + Mi) * 60 + S) * 1000 + F;
}

/** ms since 1970-01-01 of the midnight of y-m-d (proleptic Gregorian) */
export function utc(y: number, m: number, d: number): number {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  t.setUTCHours(0, 0, 0, 0);
  return t.getTime();
}
/** the days of month m (1 to 12) of year y */
export function daysIn(y: number, m: number): number {
  return [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}
const floorDiv = (a: number, b: number) => Math.floor(a / b);

/** Whether local ms `t` falls on a unit boundary of `spec`: a whole number of units from A */
export function onBoundary(t: number, spec: Pick<DateSpec, "g" | "a">): boolean {
  return (t - spec.a) % spec.g === 0;
}
/** The unit index of local ms `t` (on a boundary) */
export function indexOf(t: number, spec: Pick<DateSpec, "g" | "a">): number {
  return (t - spec.a) / spec.g;
}
/** The local ms of unit `i` */
export function localOf(i: number, spec: Pick<DateSpec, "g" | "a">): number {
  return spec.a + i * spec.g;
}

/** Unit `i` as written in the language and in traces, after '@': the date, and the time of day when the unit is
 *  shorter than a day (with seconds and ms only when needed). */
export function format(i: number, spec: Pick<DateSpec, "g" | "a">): string {
  const t = new Date(localOf(i, spec));
  const p = (x: number, n = 2) => String(x).padStart(n, "0");
  const date = `${p(t.getUTCFullYear(), 4)}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`;
  if (spec.g % DAY === 0 && t.getUTCHours() === 0 && t.getUTCMinutes() === 0 && t.getUTCSeconds() === 0 && t.getUTCMilliseconds() === 0) return date;
  let time = `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`;
  if (spec.g % 60_000 !== 0 || t.getUTCSeconds() || t.getUTCMilliseconds()) time += `:${p(t.getUTCSeconds())}`;
  if (spec.g % 1000 !== 0 || t.getUTCMilliseconds()) time += `.${p(t.getUTCMilliseconds(), 3)}`;
  return `${date}T${time}`;
}

/** f(L), the first instant of the label `L` (local ms) of a date type, in ms since 1970-01-01 UTC: with a fixed offset,
 *  L less the offset (Lemma 4 of item4-proof.md) */
const instantOf = (L: number, s: Pick<DateSpec, "off" | "zone">): number => (s.zone ? firstInstant(L, s.zone.table) : L - s.off! * 60_000);
/** f(L_i), the first instant of unit `i`, for i from 0 to n */
export const unitStart = (i: number, s: Pick<DateSpec, "g" | "a" | "off" | "zone">): number => instantOf(localOf(i, s), s);
/** The first instant of a date type's range, and the instant after its last unit, in ms since 1970-01-01 UTC */
export const absStart = (s: Pick<DateSpec, "a" | "off" | "zone">): number => instantOf(s.a, s);
export const absEnd = (s: DateSpec): number => unitStart(s.n, s);
/** The unit of instant `t`, a whole ms of the type's span: the greatest i with f(L_i) <= t (the corollary of Lemma 1),
 *  so never an empty unit */
const unitOf = (t: number, s: DateSpec): number => (s.zone ? unitAt(t, s, s.zone.table) : floorDiv(t - absStart(s), s.g));
/** e, the last unit that is not empty (item4-proof.md 5.2 (1)): the greatest i below n with f(L_i) < f(L_n); -1 when
 *  every unit is empty. With a fixed offset, the last unit */
export function lastUnit(s: DateSpec): number {
  if (!s.zone) return s.n - 1;
  const end = absEnd(s);
  return least(s.n, (i) => unitStart(i, s) >= end) - 1;
}
/** The greatest length of a unit, in ms (5.2 (3)). A unit that no transition meets lasts G; a transition at u meets the
 *  units from the one before u to the one of u, and the empty ones between them */
export function longestUnit(s: DateSpec): number {
  if (!s.zone) return s.g;
  const from = absStart(s), end = absEnd(s), len = (i: number) => unitStart(i + 1, s) - unitStart(i, s);
  // `met`: the last unit met so far; `whole`: a unit before it was met by none, so it lasts G
  let most = 0, met = -1, whole = false;
  for (const u of s.zone.table.u) {
    if (u < from || u > end) continue;
    const i = u > from ? unitOf(u - 1, s) : 0, j = u < end ? unitOf(u, s) : s.n - 1;
    if (i > met + 1) whole = true;
    met = Math.max(met, j);
    most = Math.max(most, len(i), len(j));
  }
  return whole || met < s.n - 1 ? Math.max(most, s.g) : most;
}

// ---------------------------------------------------------------- the wall clock of a zone (item 4)
// docs/design/item4-proof.md, section 3. A zone is a table of transitions and offsets; the reader of the tz data
// (tz.ts) makes it. Nothing below reads a host time zone.

/** A zone's table, for the labels up to `end`: the offset is o[k] (whole ms) on stretch k, the instants [u[k-1], u[k]),
 *  with u[-1] = -infinity and u[u.length] = +infinity. */
export interface ZoneTable {
  /** the transitions, increasing: whole ms since 1970-01-01 UTC */
  readonly u: readonly number[];
  /** the offsets from UTC of the stretches: one more than the transitions */
  readonly o: readonly number[];
  /** p[k], the peak at the end of stretch k: the supremum of the wall times of stretches 0 to k (P_(k+1) of the
   *  document), non-decreasing; the last one is +infinity */
  readonly p: readonly number[];
  /** the greatest label (local ms) whose first instant the table gives, and the last instant it answers for: a rule
   *  without an end is listed only as far as a type needs */
  readonly end: number;
  readonly until: number;
}

/** The table of a list of transitions (increasing) and their offsets, with its peaks */
export function tableOf(u: readonly number[], o: readonly number[], end = Infinity, until = Infinity): ZoneTable {
  if (o.length !== u.length + 1) throw new RangeError("a zone has one offset more than its transitions");
  const p: number[] = [];
  let peak = -Infinity;
  for (let k = 0; k < o.length; k++) p.push((peak = Math.max(peak, k < u.length ? u[k] + o[k] : Infinity)));
  return { u, o, p, end, until };
}

/** the least k in 0 .. n - 1 with `yes(k)`, or n; `yes` is false, then true */
function least(n: number, yes: (k: number) => boolean): number {
  let lo = 0, hi = n;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (yes(mid)) hi = mid; else lo = mid + 1;
  }
  return lo;
}
/** the stretch of instant t */
function stretchAt(t: number, z: ZoneTable): number {
  if (!(t <= z.until)) throw new RangeError("an instant beyond the zone's table");
  return least(z.u.length, (k) => z.u[k] > t);
}

/** W(t), the wall clock at instant `t`, in local ms */
export function wallAt(t: number, z: ZoneTable): number { return t + z.o[stretchAt(t, z)]; }

/** Every instant at which the wall clock shows `w` (whole local ms), in order, each with its offset: one, or none in a
 *  gap, or several in an overlap. In a gap, `gap` is the transition that jumps over `w`. */
export function readings(w: number, z: ZoneTable): { at: { t: number; o: number }[]; gap?: { u: number; before: number; after: number } } {
  const at: { t: number; o: number }[] = [];
  for (let k = 0; k < z.o.length; k++) {
    const t = w - z.o[k];
    if ((k === 0 || t >= z.u[k - 1]) && (k === z.u.length || t < z.u[k])) at.push({ t, o: z.o[k] });
  }
  if (at.length) return { at };
  // no stretch shows w, so the first one that reaches it begins above it, at the jump over it (Lemma 2)
  const k = least(z.p.length, (j) => z.p[j] > w);
  return { at, gap: { u: z.u[k - 1], before: z.o[k - 1], after: z.o[k] } };
}

/** An offset in ms as an instant writes it: +02:00, or +00:09:21 with seconds, as old local mean times have */
export function offsetText(o: number): string {
  const s = Math.abs(o) / 1000, p = (x: number) => String(x).padStart(2, "0");
  return `${o < 0 ? "-" : "+"}${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}${s % 60 ? `:${p(s % 60)}` : ""}`;
}

/** M(t), the monotone wall clock: the supremum of the wall times shown up to `t`. In a repeated stretch it is the peak
 *  before it, which no instant shows. */
export function peakAt(t: number, z: ZoneTable): number {
  const k = stretchAt(t, z);
  return k > 0 ? Math.max(t + z.o[k], z.p[k - 1]) : t + z.o[k];
}

/** f(L), the first instant at which the wall clock shows the label `L` (local ms) or later (Lemma 2): the search runs
 *  over the peaks, which are sorted, not over the ends of the stretches, which need not be. */
export function firstInstant(L: number, z: ZoneTable): number {
  if (!(L <= z.end)) throw new RangeError("a label beyond the zone's table");
  const k = least(z.p.length, (j) => z.p[j] > L);
  return k > 0 ? Math.max(z.u[k - 1], L - z.o[k]) : L - z.o[k];
}

/** The unit of instant `t`: the greatest i whose label the wall clock has reached by `t` (now(D), when `t` is in the
 *  span; below 0 or from `n` on, `t` is outside it). Exact for an instant with decimals of ms: labels, transitions and
 *  offsets are whole, so the whole ms at or before `t` has reached the same labels. */
export function unitAt(t: number, spec: Pick<DateSpec, "g" | "a">, z: ZoneTable): number {
  const k = stretchAt(t, z), wall = Math.floor(t) + z.o[k];
  // in a repeated stretch, the labels reached are those below the peak
  if (k > 0 && wall < z.p[k - 1]) return Math.ceil((z.p[k - 1] - spec.a) / spec.g) - 1;
  return floorDiv(wall - spec.a, spec.g);
}

/** What the clock of a date type reads of its zone (item4-proof.md 5.6, Lemma 7): the first instant of the span, and the
 *  transitions and offsets from the stretch that holds it to the one that holds the span's end. Two tables that agree on
 *  it give every label of the range the same first instant, and the same offset at every instant of the span. */
export interface SpanRules { from: number; u: number[]; o: number[] }
export function spanRules(s: DateSpec & { zone: NamedZone }): SpanRules {
  const z = s.zone.table, from = absStart(s), a = stretchAt(from, z), b = stretchAt(absEnd(s), z);
  return { from, u: z.u.slice(a, b), o: z.o.slice(a, b + 1) };
}

/** Whether unit `i` has no instant: the clock reaches its label and the next one at once (Lemma 3) */
export function emptyUnit(i: number, spec: Pick<DateSpec, "g" | "a">, z: ZoneTable): boolean {
  return firstInstant(localOf(i, spec), z) === firstInstant(localOf(i + 1, spec), z);
}

/** The term of a clock with a named zone in the bound on the segments of [from, from + span) (5.2 (2)): the number of
 *  its labels whose first instant lies there, plus one */
export function segmentBound(spec: Pick<DateSpec, "g" | "a" | "n">, z: ZoneTable, from: number, span: number): number {
  const before = (t: number) => least(spec.n + 1, (i) => firstInstant(localOf(i, spec), z) >= t);
  return before(from + span) - before(from) + 1;
}

/** The first instant of a run: `ms` whole ms after `Clocks.from`, and `dec`, its decimals of a ms as digits ("5": half a ms;
 *  "": none), with no zero at the end. Held apart, since far into a range one number does not hold both (item4-proof.md
 *  5.7) */
export interface RunStart { ms: number; dec: string }
/** the start `ms` ms after the first instant, a number that stands for the decimal it is written as, of at most `digits`
 *  decimals */
export function startOf(ms: number, digits: number): RunStart {
  const [whole, dec = ""] = ms.toFixed(digits).split(".");
  return { ms: Number(whole), dec: dec.replace(/0+$/, "") };
}
/** the start `ticks` whole ticks of 10^-`digits` ms before the whole ms `end` */
export function startBefore(end: number, ticks: number, digits: number): RunStart {
  const scale = 10 ** digits, r = ticks % scale, ms = end - (ticks - r) / scale;
  return r ? { ms: ms - 1, dec: String(scale - r).padStart(digits, "0").replace(/0+$/, "") } : { ms, dec: "" };
}

/** The clocks of a program (F5b) read one instant. A run lives where their ranges overlap, from `from` (ms since
 *  1970-01-01 UTC) for `span` ms; instants below are ms after `from`, exact with decimals. The boundaries of all
 *  their units cut the span into segments, in each of which every now(D) is fixed: the starts of a run, one per
 *  segment. */
export class Clocks {
  readonly from: number;
  readonly span: number;
  /** the boundaries inside (0, span), sorted, with 0 and span: segment k is [b[k], b[k + 1]) */
  private b: number[] | null = null;
  /** the last unit of each clock that is not empty: no boundary step leaves it (item4-proof.md 5.2 (1)) */
  readonly last: readonly number[];
  constructor(readonly cs: (DateSpec & { name: string })[]) {
    this.from = Math.max(...cs.map(absStart));
    this.span = Math.min(...cs.map(absEnd)) - this.from;
    this.last = cs.map(lastUnit);
  }
  /** ms from `from` to the first instant of clock i's range (0 or less) */
  private base(i: number): number { return absStart(this.cs[i]) - this.from; }
  private bounds(): number[] {
    if (this.b) return this.b;
    const set = new Set<number>([0, this.span]);
    this.cs.forEach((c, i) => {
      if (c.zone) {
        // f(L_k) for each label whose first instant is after `from` (an empty unit repeats its instant)
        for (let k = least(c.n, (j) => unitStart(j, c) > this.from); k < c.n; k++) {
          const at = unitStart(k, c) - this.from;
          if (at >= this.span) break;
          set.add(at);
        }
        return;
      }
      const a = this.base(i);
      for (let k = Math.ceil(-a / c.g); a + k * c.g < this.span; k++) if (a + k * c.g > 0) set.add(a + k * c.g);
    });
    return (this.b = [...set].sort((x, y) => x - y));
  }
  get segments(): number { return this.bounds().length - 1; }
  /** at least the number of segments, without listing them: one per unit of each clock in the span, plus one (with a
   *  named zone, the labels whose first instant is in the span, 5.2 (2)) */
  maxSegments(): number { return this.cs.reduce((n, c) => n + (c.zone ? segmentBound(c, c.zone.table, this.from, this.span) : Math.ceil(this.span / c.g) + 1), 1); }
  /** segment k: its instants [lo, hi), and for each clock its unit and the end of that unit */
  segment(k: number): { lo: number; hi: number; t: number[]; end: number[] } {
    const b = this.bounds();
    return { lo: b[k], hi: b[k + 1], ...this.at(b[k]) };
  }
  /** the unit of each clock at instant `at` (in [0, span)), and the end of that unit */
  at(at: number): { t: number[]; end: number[] } {
    // boundaries are whole ms, so the whole ms at or before `at` is in the same units
    const t = this.cs.map((c, i) => (c.zone ? unitOf(this.from + Math.floor(at), c) : Math.floor((at - this.base(i)) / c.g)));
    return { t, end: this.cs.map((c, i) => (c.zone ? unitStart(t[i] + 1, c) - this.from : this.base(i) + (t[i] + 1) * c.g)) };
  }
  /** the boundary at the end of unit `t` of clock `i`, below its last one: the unit that begins there, past the empty
   *  ones, and its length in ms (5.2 (1)) */
  next(i: number, t: number): { unit: number; ms: number } {
    const c = this.cs[i], b = unitStart(t + 1, c), unit = unitOf(b, c);
    return { unit, ms: unitStart(unit + 1, c) - b };
  }
  /** the ms from the end of unit `t` of clock `i` to the end of its range */
  toEnd(i: number, t: number): number { return absEnd(this.cs[i]) - unitStart(t + 1, this.cs[i]); }
  /** The first end of a unit in the span that is no multiple of `tick` ms after `from`, with its clock: null when each is
   *  one. The ends are not listed: between two transitions of a zone (all of them with a fixed offset) they are G apart,
   *  after those that a jump of the wall clock reaches at once, so the first of each and the one after it tell of all */
  between(tick: number): { name: string; ms: number } | null {
    for (const c of this.cs) {
      const past = (t: number) => least(c.n + 1, (j) => unitStart(j, c) > t), last = past(this.from + this.span);
      for (let i = past(this.from), end = last; i < last; i = end) {
        let s = i;
        if (c.zone) {
          const { u, o, p } = c.zone.table, k = least(p.length, (j) => p[j] > localOf(i, c));
          end = Math.min(last, Math.ceil((p[k] - c.a) / c.g));
          if (k > 0) s = Math.max(i, Math.ceil((u[k - 1] + o[k] - c.a) / c.g));
        }
        for (const j of [i, s, s + 1]) {
          const ms = unitStart(Math.min(j, end - 1), c) - this.from;
          if (ms % tick !== 0) return { name: c.name, ms };
        }
      }
    }
    return null;
  }
  /** what clock `i` passes at once when `ms` whole ms pass after the end of its unit `t` (5.2 (4)): up to the unit of
   *  that instant, the last one that is not empty, or the one before the boundary that reaches a date of `dates`,
   *  whichever is first; and how much later that unit ends. Null when no boundary is passed. */
  pass(i: number, t: number, ms: number, dates: readonly number[]): { unit: number; ms: number } | null {
    const c = this.cs[i], b = unitStart(t + 1, c), to = b + ms;
    let unit = to < absEnd(c) ? unitOf(to, c) : this.last[i];
    for (const d of dates) unit = Math.min(unit, unitOf(unitStart(d, c) - 1, c));
    return unit > t ? { unit, ms: unitStart(unit + 1, c) - b } : null;
  }
  /** the offset of clock `i`'s named zone at instant `t` of its span (ms since 1970-01-01 UTC), in ms; null with a fixed
   *  offset */
  offsetAt(i: number, t: number): number | null { const z = this.cs[i].zone; return z ? wallAt(t, z.table) - t : null; }
  /** the ranges as a proof states them */
  text(): string {
    const one = (c: DateSpec & { name: string }) => `@${format(0, c)} .. @${format(c.n - 1, c)}`;
    return this.cs.length === 1 ? `runs inside ${one(this.cs[0])}, the range of ${this.cs[0].name}`
      : `runs inside the ranges of ${this.cs.map((c) => `${c.name} (${one(c)})`).join(" and ")}, where they overlap`;
  }
  /** the ranges as a proof states them, with the rules of the named zones it rests on (item4-proof.md, section 8) */
  proofText(): string {
    const zs = this.cs.flatMap((c) => (c.zone ? [c.zone] : [])), names = [...new Set(zs.map((z) => z.name))];
    return this.text() + (names.length ? `, under the rules of tz ${zs[0].release} for ${names.join(" and ")}` : "");
  }
  /** whether a clock names a zone: a start is then written with its offset, and read with one of seconds too */
  private get zoned(): boolean { return this.cs.some((c) => c.zone); }
  /** instant `at` as a trace writes a run's start: in the offset of the first clock, "@2027-01-05T13:20:00.000",
   *  with more decimals of ms when it has them; when a clock names a zone, with that offset ("…+01:00") */
  startText({ ms, dec }: RunStart): string {
    const c = this.cs[0], abs = this.from + ms, o = c.zone ? wallAt(abs, c.zone.table) - abs : c.off! * 60_000;
    const t = format(0, { g: 1, a: abs + o });
    return `@${t}${dec}${this.zoned ? offsetText(o) : ""}`;
  }
  /** a start as `startText` writes it, in the first clock's offset or with its own ("…+01:00", "…Z"): an instant
   *  of the span, or a message. Without an offset, a wall time that the first clock's zone never shows, or shows more
   *  than once, is refused (Q6) */
  parseStart(v: unknown): RunStart | string {
    const what = `'start' (the run's first instant, such as "${this.startText({ ms: 0, dec: "" })}")`;
    if (typeof v !== "string") return `${what} is a string`;
    const z = (this.zoned ? /^(.*?)(Z|[+-]\d\d:\d\d(?::\d\d)?)?$/ : /^(.*?)(Z|[+-]\d\d:\d\d)?$/).exec(v.startsWith("@") ? v.slice(1) : v);
    if (!z) return `${what}: ${shownValue(v)} is not an instant`;
    // the offset written, in ms; none: the first clock's
    const first = this.cs[0];
    let off = z[2] === undefined ? (first.zone ? null : first.off! * 60_000)
      : z[2] === "Z" ? 0 : (z[2][0] === "-" ? -1 : 1) * ((Number(z[2].slice(1, 3)) * 60 + Number(z[2].slice(4, 6))) * 60 + Number(z[2].slice(7, 9))) * 1000;
    const m = /^(.*?)(?:\.(\d{1,3})(\d*))?$/.exec(z[1]);
    if (!m) return `${what}: ${shownValue(v)} is not an instant`;
    const t = parseLocal(m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1], true);
    if (typeof t === "string") return `${what}: ${t}`;
    if (off === null) {
      const zone = first.zone!, { at: rs, gap } = readings(t, zone.table), wrote = (o: number) => `@${z[1]}${offsetText(o)}`;
      if (gap) return `${what}: the clock of ${zone.name} never shows ${v}: it goes from ${offsetText(gap.before)} to ${offsetText(gap.after)} at @${format(0, { g: 1, a: gap.u })}Z; write the offset, ${wrote(gap.before)} or ${wrote(gap.after)}`;
      if (rs.length > 1) return `${what}: the clock of ${zone.name} shows ${v} ${rs.length === 2 ? "twice" : `${rs.length} times`}: write ${rs.map((r) => wrote(r.o)).join(" or ")}`;
      off = rs[0].o;
    }
    const ms = t - off - this.from;
    if (!(ms >= 0 && ms < this.span)) return `${what} ${v} is outside ${this.text().replace(/^runs inside /, "")}`;
    return { ms, dec: (m[3] ?? "").replace(/0+$/, "") };
  }
}

/** A date from a trace or the wire: "2026-01-05" (optionally after '@'), a unit inside the range and on a boundary;
 *  else a message why not. */
export function parseUnit(v: unknown, spec: DateSpec, what: string): number | string {
  if (typeof v !== "string") return `${what} is a date, written as a string such as "${format(0, spec)}"; it is ${shownValue(v)}`;
  const t = parseLocal(v.startsWith("@") ? v.slice(1) : v);
  if (typeof t === "string") return `${what}: ${t}`;
  if (!onBoundary(t, spec)) return `${what} = ${v} is not on a unit boundary of the type`;
  const i = indexOf(t, spec);
  if (i < 0 || i >= spec.n) return `${what} = ${v} is outside the range ${format(0, spec)} .. ${format(spec.n - 1, spec)}`;
  return i;
}

/** Unit `i` on the wire (the runtime's API and the HTTP adapter): the ISO date, and the time when the unit is shorter
 *  than a day, in the type's offset, as `format` writes it */
export function toWire(i: number, spec: Pick<DateSpec, "g" | "a">): string { return format(i, spec); }

/** The values of a message with its dates as unit indices (`dir` "in", from the wire) or as wire strings ("out"),
 *  and its ordered values (F6) as "~" decimals or as numbers (or decimal strings) */
export function datesOf(fields: readonly { name: string; type: { k: string } }[], values: readonly unknown[], dir: "in" | "out"): unknown[] {
  return values.map((v, k) => {
    const t = fields[k]?.type as unknown as { k: string } & DateSpec;
    if (v === null || v === undefined) return v;
    // an ordered value (F6): a number, or a string of a decimal number beyond what a number holds
    if (t?.k === "ordered") {
      if (dir === "out") return ordOut(v as string);
      const o = ordOf(v);
      if (o === null) throw new RangeError(`field '${fields[k].name}' is a number, or a string of a decimal number such as "12.5"; it is ${shownValue(v)}`);
      return o;
    }
    if (t?.k !== "date") return v;
    if (dir === "out") return toWire(v as number, t);
    const u = parseUnit(v, t, `field '${fields[k].name}'`);
    if (typeof u === "string") throw new RangeError(u);
    return u;
  });
}

// ---------------------------------------------------------------- the calendar (G divides one day)
// Defined on the units of its domain only (`inCalendar`): there every function gives an integer, or add_months the
// error of a result beyond the years 0001 to 9999. `calendar` in check/impl.ts, the one caller, refuses any other
// operand first.

/** The last instant a Date holds, in ms from 1970-01-01T00:00 on either side */
const DATE_MAX = 8_640_000_000_000_000;
/** Whether unit `i` is in the calendar's domain (docs/design/item5-proof.md 3.3): its local ms in [-DATE_MAX + 31 days,
 *  DATE_MAX), so that the first day of its month is a Date too. A bigint is beyond 2^53 units, outside whatever G is;
 *  inside, a + i * g is below 2^53 and exact. */
export function inCalendar(i: number | bigint, spec: Pick<DateSpec, "g" | "a">): boolean {
  if (typeof i === "bigint") return false;
  const t = localOf(i, spec);
  return t >= -DATE_MAX + 31 * DAY && t < DATE_MAX;
}
/** The first and the last unit of the calendar's domain: `inCalendar` holds of the units between them, and of no other */
export function calendarRange(spec: Pick<DateSpec, "g" | "a">): { lo: number; hi: number } {
  // the numerators are exact: DATE_MAX plus the first unit's ms is below 2^53
  return { lo: Math.ceil((31 * DAY - DATE_MAX - spec.a) / spec.g), hi: Math.ceil((DATE_MAX - spec.a) / spec.g) - 1 };
}

/** `add_months(d, n)`: the same day of the month n months later, clamped to that month's last day, the time of day
 *  kept */
export function addMonths(i: number, n: number, spec: Pick<DateSpec, "g" | "a">): number {
  const t = localOf(i, spec);
  const day = floorDiv(t, DAY) * DAY, tod = t - day;
  const d = new Date(day);
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
  const y = floorDiv(total, 12), m = total - y * 12 + 1;
  if (y < 1 || y > 9999) throw new RangeError("add_months: beyond the years 0001 to 9999");
  return indexOf(utc(y, m, Math.min(d.getUTCDate(), daysIn(y, m))) + tod, spec);
}
/** `month_start(d)`: the first unit of d's month */
export function monthStart(i: number, spec: Pick<DateSpec, "g" | "a">): number {
  const d = new Date(localOf(i, spec));
  return indexOf(utc(d.getUTCFullYear(), d.getUTCMonth() + 1, 1), spec);
}
/** `day_start(d)`: the first unit of d's day */
export function dayStart(i: number, spec: Pick<DateSpec, "g" | "a">): number {
  return indexOf(floorDiv(localOf(i, spec), DAY) * DAY, spec);
}
/** `weekday(d)`: 0 for Monday … 6 for Sunday */
export function weekday(i: number, spec: Pick<DateSpec, "g" | "a">): number {
  return (new Date(localOf(i, spec)).getUTCDay() + 6) % 7;
}
