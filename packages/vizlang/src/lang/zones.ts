// The named zones a program may use (item 4, docs/design/item4-proof.md, section 6): the vendored data of the pinned
// release (packages/vizlang/tz), by name. The one place that finds the files; tz.ts reads their bytes. A program states
// the release it was written against (`tz 2026f`, Q3), and this package has one.
import crypto from "node:crypto";
import fs from "node:fs";
import { DateSpec, NamedZone, ZoneRef, spanRules } from "./dates.js";
import { ZoneData, readTzif, zoneTableOf } from "./tz.js";

/** the vendored directory, two levels above this file in src/ and in dist/ */
const file = (name: string) => new URL(`../../tz/${name}`, import.meta.url);
interface Release { release: string; zones: Record<string, string> }
let vendored: Release | null = null;
const read = (): Release => (vendored ??= JSON.parse(fs.readFileSync(file("release.json"), "utf8")) as Release);

/** The release of the tz database this package ships */
export const tzRelease = (): string => read().release;
/** The names of its zones: the canonical ones, not the names that link to one */
export const zoneNames = (): string[] => Object.keys(read().zones);

const data = new Map<string, ZoneData>();
/** The zone `name` with the table a date type needs, or null when the release has no zone of that name. The name is looked
 *  up in the release's list, never as a path, so a host whose file names ignore case takes the same names. */
export function namedZone(name: string, spec: Pick<DateSpec, "g" | "a" | "n">): NamedZone | null {
  const { release, zones } = read();
  if (!Object.hasOwn(zones, name)) return null;
  let z = data.get(name);
  if (!z) data.set(name, (z = readTzif(fs.readFileSync(file(`zoneinfo/${name}`)))));
  return { name, release, table: zoneTableOf(z, spec) };
}

/** The zone of a date type as a generated module records it: the hash is of the JSON of [from, u, o] (`spanRules`) */
export function zoneRef(s: DateSpec & { zone: NamedZone }): ZoneRef {
  const r = spanRules(s);
  return { name: s.zone.name, release: s.zone.release, sha256: crypto.createHash("sha256").update(JSON.stringify([r.from, r.u, r.o])).digest("hex") };
}
