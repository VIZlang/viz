// Compiled zones (TZif) written byte by byte, for test/tz.ts and test/tz-host.ts.
import { parseLocal } from "../../src/lang/dates.js";

const at = (s: string) => parseLocal(s) as number;

export interface Src { version?: string; types: number[]; trans?: [string | number, number][]; footer: string; leap?: number }
/** A TZif file with an empty version 1 block, as the release's compiler writes it: `types` are offsets in seconds,
 *  `trans` the instants (UTC, or s since 1970) with the index of their type */
export function tzif(s: Src): Uint8Array {
  const head = (time: number, type: number, char: number, leap: number) => {
    const b = Buffer.alloc(44);
    b.write("TZif" + (s.version ?? "2"), 0, "latin1");
    [0, 0, leap, time, type, char].forEach((n, i) => b.writeUInt32BE(n, 20 + i * 4));
    return b;
  };
  const trans = s.trans ?? [], out = [head(0, 1, 1, 0), Buffer.alloc(7), head(trans.length, s.types.length, 4, s.leap ?? 0)];
  for (const [t] of trans) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(typeof t === "number" ? t : at(t) / 1000)); out.push(b); }
  out.push(Buffer.from(trans.map(([, k]) => k)));
  for (const o of s.types) { const b = Buffer.alloc(6); b.writeInt32BE(o); out.push(b); }
  out.push(Buffer.from("ABC\0"), Buffer.alloc(12 * (s.leap ?? 0)), Buffer.from(`\n${s.footer}\n`, "latin1"));
  return Buffer.concat(out);
}
