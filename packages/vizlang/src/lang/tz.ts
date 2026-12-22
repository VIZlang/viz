// The reader of the tz data (item 4, docs/design/item4-proof.md, sections 4 and 6): a compiled zone (TZif, RFC 9636,
// version 2 or later) as its explicit transitions and the rule of its footer, and that rule expanded as far as a date
// type needs. It is in the checker's trusted base. It reads bytes, never the host's zone: no Intl, and only the UTC
// functions of Date (through dates.ts). A file it does not understand in full is refused, never read in part. Refused with
// it is what the format forbids in the part read here: the second block of data and the footer. Two things of a file are
// not looked at, and change no table: the data of the first block (for readers of version 1), which is passed over by its
// size, and the characters and the length of the names of the types that the footer does not name, which the format only
// recommends. The footer must give the type of the last transition, its offset, its mark and its name, when there is one
// (RFC 9636, 3.3). With no transition the footer alone gives the local time of every instant (3.2): the offset is the
// footer's, the file's types are compared with nothing, and a rule that changes each year is refused, for this reader
// starts it from a transition.
import { DateSpec, ZoneTable, daysIn, localOf, tableOf, utc } from "./dates.js";

const DAY = 86_400_000;

/** A day of a rule: Jn (1 to 365, 29 February never counted), n (0 to 365), or Mm.w.d */
type RuleDay = { k: "J"; n: number } | { k: "N"; n: number } | { k: "M"; m: number; w: number; d: number };
/** One change of a rule each year: at `time` ms after the midnight of `day`, on a clock at offset `from`, to `to` */
interface Change { day: RuleDay; time: number; from: number; to: number }
/** The rule after the last explicit transition: one offset, or two changes a year, in their order in the year */
export type ZoneRule = { k: "fixed"; o: number } | { k: "yearly"; changes: readonly [Change, Change] };

/** A zone of the tz data: transitions u (ms since 1970-01-01 UTC, increasing, each changing the offset), offsets o (ms,
 *  one more than the transitions), and the rule that goes on from the instant `from`, the last one the file lists (which
 *  may keep the offset, and then is not in u) */
export interface ZoneData { readonly u: readonly number[]; readonly o: readonly number[]; readonly from: number; readonly rule: ZoneRule }

const bad = (what: string): never => { throw new RangeError(`tz data: ${what}`); };

/** Reads a TZif file; throws a RangeError that says what is wrong with it. */
export function readTzif(bytes: Uint8Array): ZoneData {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  /** the header at `at`: the version and the counts, in the order of the format */
  const header = (at: number) => {
    if (at + 44 > bytes.length) bad("the file ends inside a header");
    if (v.getUint32(at) !== 0x545a6966) bad("not a TZif file");
    const [isut, isstd, leap, time, type, char] = [20, 24, 28, 32, 36, 40].map((o) => v.getUint32(at + o));
    return { version: bytes[at + 4], isut, isstd, leap, time, type, char };
  };
  const size = (h: ReturnType<typeof header>, t: number) => h.time * t + h.time + h.type * 6 + h.char + h.leap * (t + 4) + h.isstd + h.isut;
  const h1 = header(0);
  // '2', '3' or '4'
  if (h1.version < 0x32 || h1.version > 0x34) bad("a TZif file of version 2, 3 or 4 is needed");
  const at = 44 + size(h1, 4);
  const h = header(at);
  if (h.version !== h1.version) bad("the two headers give different versions");
  if (h.leap !== 0) bad("a file with leap seconds: instants here are POSIX time");
  if (h.type === 0) bad("no local time type");
  const times = at + 44, idx = times + h.time * 8, types = idx + h.time, foot = at + 44 + size(h, 8);
  if (foot > bytes.length) bad("the file ends inside its data");

  const offs: number[] = [];
  for (let i = 0; i < h.type; i++) {
    const s = v.getInt32(types + i * 6);
    if (Math.abs(s) >= 86_400) bad(`an offset of ${s} s: an offset is less than a day`);
    if (bytes[types + i * 6 + 4] > 1 || bytes[types + i * 6 + 5] >= h.char) bad("a local time type's mark or name is out of range");
    offs.push(s * 1000);
  }
  // the names and the marks change nothing here, but a file where they are wrong is not one to read
  const names = types + h.type * 6, isstd = foot - h.isut - h.isstd, isut = foot - h.isut;
  if (h.char === 0 || bytes[names + h.char - 1] !== 0) bad("the names of the local time types do not end");
  if ((h.isstd !== 0 && h.isstd !== h.type) || (h.isut !== 0 && h.isut !== h.type)) bad("marks of standard time or of UT for some types only");
  for (let i = 0; i < h.type; i++) {
    // a type in UT is in standard time too
    const std = h.isstd ? bytes[isstd + i] : 0, ut = h.isut ? bytes[isut + i] : 0;
    if (std > 1 || ut > std) bad("the marks of standard time and of UT are out of range");
  }
  // before the first transition: type 0. Only the offset counts, so a transition that keeps it is not one here
  const u: number[] = [], o: number[] = [offs[0]];
  let last = -Infinity;
  for (let i = 0; i < h.time; i++) {
    const t = Number(v.getBigInt64(times + i * 8)) * 1000;
    // beyond what a Date holds (about 273,000 years), no calendar date is there to compare with
    if (Math.abs(t) > 8.64e15) bad("a transition beyond the calendar");
    if (t <= last) bad("transitions out of order");
    last = t;
    const k = bytes[idx + i];
    if (k >= offs.length) bad("a transition to a local time type that does not exist");
    if (offs[k] !== o[o.length - 1]) { u.push(t); o.push(offs[k]); }
  }

  if (bytes[foot] !== 10 || bytes[bytes.length - 1] !== 10 || bytes.length < foot + 2) bad("no footer");
  const { rule, typeAt } = readFooter(ascii(bytes.subarray(foot + 1, bytes.length - 1)), h.version > 0x32);
  if (rule.k === "yearly" && last === -Infinity) bad("a rule with no transition to start from");
  // no transition: the footer gives every instant
  if (rule.k === "fixed" && !h.time) return { u, o: [rule.o], from: last, rule };
  // the footer goes on from the last explicit transition (kept or not), so it gives the type in force there: its offset,
  // its mark of daylight saving and its name
  if (ruleAt(rule, last) !== o[o.length - 1]) bad("the footer does not agree with the last transition");
  const k = bytes[idx + h.time - 1], type = typeAt(last), name = names + bytes[types + k * 6 + 5];
  if (bytes[types + k * 6 + 4] !== type.dst) bad("the footer does not agree with the last transition on daylight saving");
  if (ascii(bytes.subarray(name, bytes.indexOf(0, name))) !== type.name) bad("the footer does not agree with the last transition on the name");
  return { u, o, from: last, rule };
}

const ascii = (b: Uint8Array) => String.fromCharCode(...b);
/** What a footer says of an instant beside its offset: the name in force, and 1 in daylight saving */
interface Named { name: string; dst: 0 | 1 }

/** The rule of a footer */
export const readRule = (text: string, extended: boolean): ZoneRule => readFooter(text, extended).rule;

/** Reads a footer (a POSIX TZ string; `extended` admits version 3's times of -167 to 167 hours). */
function readFooter(text: string, extended: boolean): { rule: ZoneRule; typeAt: (t: number) => Named } {
  // hours have one or two digits, and three only in the time of a change of version 3
  const hms = (h: number) => `(\\d{1,${h}})(?::(\\d{2})(?::(\\d{2}))?)?`, name = "([A-Za-z]{3,}|<[A-Za-z0-9+-]{3,}>)";
  const day = "(J\\d{1,3}|\\d{1,3}|M\\d{1,2}\\.\\d\\.\\d)", rule = `,${day}(?:/([+-]?)${hms(extended ? 3 : 2)})?`;
  const m = new RegExp(`^${name}([+-]?)${hms(2)}(?:${name}(?:([+-]?)${hms(2)})?${rule}${rule})?$`).exec(text)
    ?? bad(`the footer '${text}' is not one this reader takes`);
  const ms = (i: number, most: number) => {
    const [h, mi, s] = [m[i + 1], m[i + 2] ?? "0", m[i + 3] ?? "0"].map(Number);
    if (h > most || mi > 59 || s > 59) bad(`the footer '${text}' has a time out of range`);
    const t = ((h * 60 + mi) * 60 + s) * 1000;
    if (t > most * 3_600_000) bad(`the footer '${text}' has a time out of range`);
    return m[i] === "-" ? -t : t;
  };
  // POSIX writes an offset as what is added to local time to get UTC: west is positive
  const off = (i: number) => {
    const t = 0 - ms(i, 24);
    return Math.abs(t) < DAY ? t : bad(`the footer '${text}' has an offset of a day`);
  };
  const std = off(2), bare = (i: number) => m[i].replace(/[<>]/g, "");
  const named: [Named, Named] = [{ name: bare(1), dst: 0 }, { name: m[6] === undefined ? "" : bare(6), dst: 1 }];
  if (m[11] === undefined) return { rule: { k: "fixed", o: std }, typeAt: () => named[0] };
  const dst = m[8] === undefined ? std + 3_600_000 : off(7);
  if (Math.abs(dst) >= DAY) bad(`the footer '${text}' has an offset of a day`);
  const change = (i: number, from: number, to: number): Change => {
    const d = m[i], n = d.replace(/^[JM]/, "").split(".").map(Number);
    const rd: RuleDay = d[0] === "M" ? { k: "M", m: n[0], w: n[1], d: n[2] } : { k: d[0] === "J" ? "J" : "N", n: n[0] };
    const ok = rd.k === "M" ? rd.m >= 1 && rd.m <= 12 && rd.w >= 1 && rd.w <= 5 && rd.d <= 6 : rd.n >= (rd.k === "J" ? 1 : 0) && rd.n <= 365;
    if (!ok) bad(`the footer '${text}' has a day out of range`);
    const time = m[i + 2] === undefined ? 7_200_000 : ms(i + 1, extended ? 167 : 24);
    if (!extended && m[i + 1]) bad(`the footer '${text}' has a time with a sign, which needs version 3`);
    return { day: rd, time, from, to };
  };
  const a = change(11, std, dst), b = change(16, dst, std);
  const changes: [Change, Change] = instant(a, 2000) < instant(b, 2000) ? [a, b] : [b, a];
  const typeAt = (t: number) => named[changeAt(changes, t) === a ? 1 : 0];
  if (std === dst) return { rule: { k: "fixed", o: std }, typeAt };
  // The two changes must alternate, in this order, in every year. The calendar repeats every 400 years (a whole number
  // of weeks), so 400 years are all of them. A rule whose second change is the next year's first one, every year
  // (daylight saving all year), is one offset.
  let joined = 0;
  for (let y = 2000; y < 2400; y++) {
    const first = instant(changes[0], y), second = instant(changes[1], y), next = instant(changes[0], y + 1);
    if (!(first < second && second <= next)) bad(`the footer '${text}' has changes that do not alternate`);
    if (second === next) joined++;
  }
  if (joined === 400) return { rule: { k: "fixed", o: changes[0].to }, typeAt };
  if (joined > 0) bad(`the footer '${text}' has changes that do not alternate`);
  return { rule: { k: "yearly", changes }, typeAt };
}

/** the instant of a change in year y */
function instant(c: Change, y: number): number {
  let day: number;
  if (c.day.k === "M") {
    const first = utc(y, c.day.m, 1);
    // the first weekday d of the month, then w - 1 weeks later; week 5 is the last one
    let n = 1 + ((c.day.d - new Date(first).getUTCDay() + 7) % 7) + (c.day.w - 1) * 7;
    if (n > daysIn(y, c.day.m)) n -= 7;
    day = first + (n - 1) * DAY;
  } else {
    const skip = c.day.k === "J" ? (c.day.n >= 60 && daysIn(y, 2) === 29 ? 0 : -1) : 0;
    day = utc(y, 1, 1) + (c.day.n + skip) * DAY;
  }
  return day + c.time - c.from;
}
const yearOf = (t: number) => new Date(t).getUTCFullYear();

/** the last of a rule's changes up to instant t */
function changeAt(changes: readonly [Change, Change], t: number): Change {
  // a change lies within 9 days of its year, so the last one up to t is of t's year or of one next to it
  let last = changes[1];
  for (let y = yearOf(t) - 1; y <= yearOf(t) + 1; y++) for (const c of changes) if (instant(c, y) <= t) last = c;
  return last;
}
/** the offset a rule gives at instant t */
const ruleAt = (r: ZoneRule, t: number): number => (r.k === "fixed" ? r.o : changeAt(r.changes, t).to);

/** The table of a zone for the labels up to `end` (local ms, L_n of a type: the end of its last unit), by Lemma 6: the
 *  explicit transitions, then the footer's through the instant end - o_min and one more. The bound is that instant, not
 *  a year: the last unit of a range that ends on 9999-12-31 ends in year 10000. */
export function zoneTable(z: ZoneData, end: number): ZoneTable {
  const u = [...z.u], o = [...z.o];
  if (z.rule.k === "fixed") return tableOf(u, o);
  const until = end - Math.min(...o, z.rule.changes[0].to, z.rule.changes[1].to);
  // the changes alternate, so each one from `from` on changes the offset
  let last = z.from;
  for (let y = yearOf(z.from) - 1; last <= until; y++) {
    for (const c of z.rule.changes) {
      const t = instant(c, y);
      if (t > z.from && last <= until) { u.push(t); o.push(c.to); last = t; }
    }
  }
  return tableOf(u, o, end, until);
}

/** The table a date type needs of its zone: up to the end of its last unit */
export const zoneTableOf = (z: ZoneData, spec: Pick<DateSpec, "g" | "a" | "n">): ZoneTable => zoneTable(z, localOf(spec.n, spec));
