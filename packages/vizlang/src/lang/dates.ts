// Integer dates (F5b, docs/spec.md "Dates"): the one implementation of their calendar, shared by the typechecker,
// the interpreter, the runtime and the generated code, so that all of them agree on every value.
//
// A date type `date G in A .. B zone O` counts units of G ms from A, the first unit, in the fixed offset O. A value is
// a unit index: 0 for A, N - 1 for B. Wall times in the type's offset are written as "local ms": the ms since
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
  /** the offset from UTC, in minutes */
  off: number;
}

const DAY = 86_400_000;

/** The local ms of a literal written after '@': 2026-01-01, 2026-01-01T09:30, …T09:30:15, …T09:30:15.250; or a
 *  message why it is not a date. */
export function parseLocal(text: string): number | string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(text);
  if (!m) return `'${text}' is not a date: write 2026-01-31, or 2026-01-31T09:30 with a time`;
  const [y, mo, d, h = "0", mi = "0", s = "0", frac = "0"] = m.slice(1);
  const Y = +y, M = +mo, D = +d, H = +h, Mi = +mi, S = +s, F = +frac.padEnd(3, "0");
  if (Y < 1) return `'${text}': the year starts at 0001`;
  if (M < 1 || M > 12) return `'${text}': there is no month ${mo}`;
  if (D < 1 || D > daysIn(Y, M)) return `'${text}': ${y}-${mo} has ${daysIn(Y, M)} days`;
  if (H > 23 || Mi > 59 || S > 59) return `'${text}': the time of day is out of range`;
  return utc(Y, M, D) + ((H * 60 + Mi) * 60 + S) * 1000 + F;
}

/** ms since 1970-01-01 of the midnight of y-m-d (proleptic Gregorian) */
function utc(y: number, m: number, d: number): number {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  t.setUTCHours(0, 0, 0, 0);
  return t.getTime();
}
function daysIn(y: number, m: number): number {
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

/** The first instant of a date type's range, and the instant after its last unit, in ms since 1970-01-01 UTC */
export const absStart = (s: Pick<DateSpec, "a" | "off">): number => s.a - s.off * 60_000;
export const absEnd = (s: DateSpec): number => absStart(s) + s.n * s.g;

/** The clocks of a program (F5b) read one instant. A run lives where their ranges overlap, from `from` (ms since
 *  1970-01-01 UTC) for `span` ms; instants below are ms after `from`, exact with decimals. The boundaries of all
 *  their units cut the span into segments, in each of which every now(D) is fixed: the starts of a run, one per
 *  segment. */
export class Clocks {
  readonly from: number;
  readonly span: number;
  /** the boundaries inside (0, span), sorted, with 0 and span: segment k is [b[k], b[k + 1]) */
  private b: number[] | null = null;
  constructor(readonly cs: (DateSpec & { name: string })[]) {
    this.from = Math.max(...cs.map(absStart));
    this.span = Math.min(...cs.map(absEnd)) - this.from;
  }
  /** ms from `from` to the first instant of clock i's range (0 or less) */
  private base(i: number): number { return absStart(this.cs[i]) - this.from; }
  private bounds(): number[] {
    if (this.b) return this.b;
    const set = new Set<number>([0, this.span]);
    this.cs.forEach((c, i) => {
      const a = this.base(i);
      for (let k = Math.ceil(-a / c.g); a + k * c.g < this.span; k++) if (a + k * c.g > 0) set.add(a + k * c.g);
    });
    return (this.b = [...set].sort((x, y) => x - y));
  }
  get segments(): number { return this.bounds().length - 1; }
  /** at least the number of segments, without listing them: one per unit of each clock in the span, plus one */
  maxSegments(): number { return this.cs.reduce((n, c) => n + Math.ceil(this.span / c.g) + 1, 1); }
  /** segment k: its instants [lo, hi), and for each clock its unit and the end of that unit */
  segment(k: number): { lo: number; hi: number; t: number[]; end: number[] } {
    const b = this.bounds();
    return { lo: b[k], hi: b[k + 1], ...this.at(b[k]) };
  }
  /** the unit of each clock at instant `at` (in [0, span)), and the end of that unit */
  at(at: number): { t: number[]; end: number[] } {
    const t = this.cs.map((c, i) => Math.floor((at - this.base(i)) / c.g));
    return { t, end: this.cs.map((c, i) => this.base(i) + (t[i] + 1) * c.g) };
  }
  /** the ranges as a proof states them */
  text(): string {
    const one = (c: DateSpec & { name: string }) => `@${format(0, c)} .. @${format(c.n - 1, c)}`;
    return this.cs.length === 1 ? `runs inside ${one(this.cs[0])}, the range of ${this.cs[0].name}`
      : `runs inside the ranges of ${this.cs.map((c) => `${c.name} (${one(c)})`).join(" and ")}, where they overlap`;
  }
  /** instant `at` as a trace writes a run's start: in the offset of the first clock, "@2027-01-05T13:20:00.000",
   *  with more decimals of ms when it has them */
  startText(at: number): string {
    const whole = Math.floor(at);
    const t = format(0, { g: 1, a: this.from + whole + this.cs[0].off * 60_000 });
    // the decimals below 1 ms, in fixed-point form ("0.000000100" -> "0000001")
    const frac = (at - whole).toFixed(9).slice(2).replace(/0+$/, "");
    return `@${t}${frac}`;
  }
  /** a start as `startText` writes it, in the first clock's offset or with its own ("…+01:00", "…Z"): an instant
   *  of the span, or a message */
  parseStart(v: unknown): number | string {
    const what = `'start' (the run's first instant, such as "${this.startText(0)}")`;
    if (typeof v !== "string") return `${what} is a string`;
    const z = /^(.*?)(Z|[+-]\d\d:\d\d)?$/.exec(v.startsWith("@") ? v.slice(1) : v);
    if (!z) return `${what}: '${v}' is not an instant`;
    const off = z[2] === undefined ? this.cs[0].off : z[2] === "Z" ? 0 : (z[2][0] === "-" ? -1 : 1) * (Number(z[2].slice(1, 3)) * 60 + Number(z[2].slice(4, 6)));
    const m = /^(.*?)(?:\.(\d{1,3})(\d*))?$/.exec(z[1]);
    if (!m) return `${what}: '${v}' is not an instant`;
    const t = parseLocal(m[2] !== undefined ? `${m[1]}.${m[2]}` : m[1]);
    if (typeof t === "string") return `${what}: ${t}`;
    const at = (t - off * 60_000 - this.from) + (m[3] ? Number(`0.${m[3]}`) : 0);
    if (!(at >= 0 && at < this.span)) return `${what} ${v} is outside ${this.text().replace(/^runs inside /, "")}`;
    return at;
  }
}

/** A date from a trace or the wire: "2026-01-05" (optionally after '@'), a unit inside the range and on a boundary;
 *  else a message why not. */
export function parseUnit(v: unknown, spec: DateSpec, what: string): number | string {
  if (typeof v !== "string") return `${what} is a date, written as a string such as "${format(0, spec)}"; it is ${JSON.stringify(v)}`;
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
