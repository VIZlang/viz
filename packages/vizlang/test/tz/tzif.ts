// Compiled zones (TZif) written byte by byte, for test/tz.ts and test/tz-host.ts.
import { parseLocal } from "../../src/lang/dates.js";

const at = (s: string) => parseLocal(s) as number;

export interface Src {
  version?: string; types: number[]; trans?: [string | number, number][]; footer: string; leap?: number;
  /** the name of each type and its mark of daylight saving (by default those the footer gives to its offset, and "LMT" and
   *  0 for an offset that the footer does not have) */
  named?: [string, number][];
  /** the bytes of the names in place of those of `named` */
  names?: string;
  /** the marks of standard time and of UT, one for each type */
  isstd?: number[]; isut?: number[];
  /** the counts of the version 1 block (by default one type and one character), whose data is then all 1 */
  first?: { time: number; type: number; char: number; leap: number; isstd: number; isut: number };
}
const seconds = (s: string) => { const [h, m = 0, x = 0] = s.replace(/^[+-]/, "").split(":").map(Number); return (s[0] === "-" ? 1 : -1) * ((h * 60 + m) * 60 + x) || 0; };
/** the name and the mark a footer gives to an offset */
function namedBy(footer: string, offset: number): [string, number] {
  const m = /^(\w+?|<[^>]*>)([+-]?\d[\d:]*)(?:([A-Za-z]+|<[^>]*>)([+-]?\d[\d:]*)?)?/.exec(footer);
  if (m && seconds(m[2]) === offset) return [m[1].replace(/[<>]/g, ""), 0];
  if (m?.[3] && (m[4] ? seconds(m[4]) : seconds(m[2]) + 3600) === offset) return [m[3].replace(/[<>]/g, ""), 1];
  return ["LMT", 0];
}
/** A TZif file with an empty version 1 block, as the release's compiler writes it: `types` are offsets in seconds,
 *  `trans` the instants (UTC, or s since 1970) with the index of their type */
export function tzif(s: Src): Uint8Array {
  const head = (time: number, type: number, char: number, leap: number, isstd: number, isut: number) => {
    const b = Buffer.alloc(44);
    b.write("TZif" + (s.version ?? "2"), 0, "latin1");
    [isut, isstd, leap, time, type, char].forEach((n, i) => b.writeUInt32BE(n, 20 + i * 4));
    return b;
  };
  const f = s.first ?? { time: 0, type: 1, char: 1, leap: 0, isstd: 0, isut: 0 };
  const named = s.named ?? s.types.map((o) => namedBy(s.footer, o));
  const names = Buffer.from(s.names ?? (named.map(([n]) => `${n}\0`).join("") || "LMT\0"), "latin1");
  const trans = s.trans ?? [], isstd = s.isstd ?? [], isut = s.isut ?? [];
  const out = [head(f.time, f.type, f.char, f.leap, f.isstd, f.isut), Buffer.alloc(f.time * 5 + f.type * 6 + f.char + f.leap * 8 + f.isstd + f.isut, s.first ? 1 : 0),
    head(trans.length, s.types.length, names.length, s.leap ?? 0, isstd.length, isut.length)];
  for (const [t] of trans) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(typeof t === "number" ? t : at(t) / 1000)); out.push(b); }
  out.push(Buffer.from(trans.map(([, k]) => k)));
  for (const [i, o] of s.types.entries()) {
    const b = Buffer.alloc(6);
    b.writeInt32BE(o);
    b[4] = named[i][1];
    b[5] = named.slice(0, i).reduce((n, [x]) => n + x.length + 1, 0);
    out.push(b);
  }
  out.push(names, Buffer.alloc(12 * (s.leap ?? 0)), Buffer.from(isstd), Buffer.from(isut), Buffer.from(`\n${s.footer}\n`, "latin1"));
  return Buffer.concat(out);
}
