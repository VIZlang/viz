// π(U, A, B) of docs/design/item9-proof.md 6.8, Lemma O3: the regular expression of the texts that the wire takes for a date type,
// which are those that `parseUnit` (../lang/dates.ts) reads as one of its units. A unit has more than one text: an `@` may stand before
// it, the time of day may be left out at midnight, the seconds at a whole minute, the ms at a whole second, and the zeros at the end
// of the ms. The zone changes none of them: a date is read by its label.
//
// The set is a tree of blocks: years, days, hours, minutes, seconds, ms. What may follow the text of a block depends on where the
// units fall in it, so on its start modulo the unit, and on where the range cuts it; blocks with the same answer share one
// expression, and their numbers are one set of digits. So 9,999 years of days are no longer than ten.
import { utc, type DateSpec } from "../lang/dates.js";

const DAY = 86_400_000;
/** the longest expression printed: units that do not divide a day (of 13 ms, say) can need any length */
export const LONGEST = 1 << 16;
class TooLong extends Error {}
const kept = (s: string): string => { if (s.length > LONGEST) throw new TooLong(); return s; };

/** the digits (or one other character) of `cs`, in order, as one character of an expression */
function oneOf(cs: string[]): string {
  if (cs.length === 1) return cs[0];
  const runs: string[] = [];
  for (let i = 0; i < cs.length;) {
    let j = i;
    while (j + 1 < cs.length && cs[j + 1].charCodeAt(0) === cs[j].charCodeAt(0) + 1) j++;
    runs.push(j > i + 1 ? `${cs[i]}-${cs[j]}` : cs.slice(i, j + 1).join(""));
    i = j + 1;
  }
  return `[${runs.join("")}]`;
}
/** the expression of a set of words of one length, in order, each once */
function words(ws: string[]): string {
  if (ws[0] === "") return "";
  const tails = new Map<string, string[]>();
  for (const w of ws) { const t = tails.get(w[0]); if (t) t.push(w.slice(1)); else tails.set(w[0], [w.slice(1)]); }
  const same = new Map<string, { cs: string[]; tail: string[] }>();
  for (const [c, tail] of tails) { const k = tail.join(), s = same.get(k); if (s) s.cs.push(c); else same.set(k, { cs: [c], tail }); }
  return any([...same.values()].map(({ cs, tail }) => oneOf(cs) + words(tail)));
}
/** one of `alts`, or with `none` nothing */
const any = (alts: string[], none = false): string => kept(none ? (alts.length ? `(?:${alts.join("|")})?` : "") : alts.length === 1 ? alts[0] : `(?:${alts.join("|")})`);
const pad = (x: number, n = 2): string => String(x).padStart(n, "0");

/** The expression, without a flag and in the forms that every dialect reads alike but for `$` (JSON Schema's is ECMA-262's: the end
 *  of the text); null when it would be longer than `LONGEST` */
export function datePattern({ g, a, n }: Pick<DateSpec, "g" | "a" | "n">): string | null {
  const z = a + (n - 1) * g;
  /** whether a unit is in [from, to] */
  const some = (from: number, to: number): boolean => a + Math.ceil((Math.max(from, a) - a) / g) * g <= Math.min(to, z);
  /** where the block of `len` ms from `start` lies among the units, and what the range leaves of it */
  const place = (start: number, len: number): string => `${(((start - a) % g) + g) % g}|${Math.max(0, a - start)}|${Math.min(len, z - start + 1)}`;
  const memo = new Map<string, string | null>();
  const once = (what: string, start: number, len: number, make: () => string | null): string | null => {
    const k = `${what}|${place(start, len)}`;
    let x = memo.get(k);
    if (x === undefined) memo.set(k, (x = some(start, start + len - 1) ? make() : null));
    return x;
  };
  /** the blocks of a block: `mark`, the number of the block, and what follows it */
  const parts = (start: number, len: number, count: number, mark: string, then: (start: number) => string | null): string[] => {
    const by = new Map<string, string[]>();
    for (let i = 0; i < count; i++) { const x = then(start + i * len); if (x !== null) by.set(x, [...(by.get(x) ?? []), pad(i)]); }
    return [...by].map(([x, ws]) => kept(mark + words(ws) + x));
  };
  const second = (s: number): string | null => once("s", s, 1000, () => {
    const ms = Array.from({ length: 1000 }, (_x, i) => i).filter((i) => some(s + i, s + i)), alts: string[] = [];
    for (const [k, size] of [[1, 100], [2, 10], [3, 1]] as const) { const ws = ms.filter((i) => i % size === 0).map((i) => pad(i / size, k)); if (ws.length) alts.push(words(ws)); }
    return any([`\\.${any(alts)}`], some(s, s));
  });
  const minute = (s: number): string | null => once("m", s, 60_000, () => any(parts(s, 1000, 60, ":", second), some(s, s)));
  const hour = (s: number): string | null => once("h", s, 3_600_000, () => any(parts(s, 60_000, 60, ":", minute)));
  const day = (s: number): string | null => once("d", s, DAY, () => any(parts(s, 3_600_000, 24, "T", hour), some(s, s)));
  const year = (y: number): string | null => {
    const start = utc(y, 1, 1), len = (utc(y + 1, 1, 1) - start) / DAY;
    return once(`y${len}`, start, len * DAY, () => {
      const by = new Map<string, string[]>();
      for (let i = 0; i < len; i++) {
        const x = day(start + i * DAY), d = new Date(start + i * DAY);
        if (x !== null) by.set(x, [...(by.get(x) ?? []), `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`]);
      }
      return any([...by].map(([x, ws]) => words(ws) + x));
    });
  };
  try {
    const by = new Map<string, string[]>();
    for (let y = new Date(a).getUTCFullYear(); y <= new Date(z).getUTCFullYear(); y++) { const x = year(y); if (x !== null) { const ys = by.get(x); if (ys) ys.push(pad(y, 4)); else by.set(x, [pad(y, 4)]); } }
    return kept(`^@?${any([...by].map(([x, ys]) => `${words(ys)}-${x}`))}$`);
  } catch (e) { if (e instanceof TooLong) return null; throw e; }
}
