// The resolved service as plain JSON data, so that generated code can carry it and the runtime can rebuild it
// without parsing the .viz files again. Maps and sets are written as tagged lists; nothing else changes.
//
// A date type of a named zone is written with the zone's name, its release and the hash of its rules (`ZoneRef`), not
// its table: the runtime computes the table from its own data and compares (docs/design/item4-proof.md 5.4).
import type { DateSpec, InModule, NamedZone } from "../lang/dates.js";
import type { RService } from "../lang/typecheck.js";
import { zoneRef } from "../lang/zones.js";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** A source position `{ line, col }`, the value of a record's `loc`: left out of the data. */
const isPos = (v: unknown): boolean =>
  v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 2
  && typeof (v as { line?: unknown }).line === "number" && typeof (v as { col?: unknown }).col === "number";
/** Sets the own key `k`, a `__proto__` key as data rather than as the prototype. */
const put = (o: object, k: string, v: unknown) => { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }); };

/** `x` with `f(type)` for the zone of each date type of a named zone in it; what holds none is kept as it is. A date
 *  type is known by its own keys (`k`, "date", and `zone`): no name of a program is a key of these records. */
export function mapZones(x: unknown, f: (type: Record<string, unknown>) => unknown): unknown {
  if (x === null || typeof x !== "object") return x;
  const list = (xs: unknown[]) => { const ys = xs.map((y) => mapZones(y, f)); return ys.some((y, i) => y !== xs[i]) ? ys : xs; };
  if (Array.isArray(x)) return list(x);
  if (x instanceof Map || x instanceof Set) {
    const xs: unknown[] = [...x], ys = list(xs);
    return ys === xs ? x : x instanceof Map ? new Map(ys as [unknown, unknown][]) : new Set(ys);
  }
  const r = x as Record<string, unknown>;
  if (r.k === "date") return r.zone === undefined ? x : { ...r, zone: f(r) };
  const ks = Object.keys(r), ys = ks.map((k) => mapZones(r[k], f));
  if (ys.every((y, i) => y === r[ks[i]])) return x;
  const out: Record<string, unknown> = {};
  ks.forEach((k, i) => put(out, k, ys[i]));
  return out;
}
/** Types of the checker as the module writes them */
export const inModule = <T>(x: T): InModule<T> => mapZones(x, (t) => zoneRef(t as unknown as DateSpec & { zone: NamedZone })) as InModule<T>;

/** Writes `x` as JSON data: a Map becomes {"$map": [[key, value]…]}, a Set {"$set": […]}. */
export function toData(x: unknown): Json {
  if (x instanceof Map) return { $map: [...x].map(([k, v]) => [toData(k), toData(v)]) };
  if (x instanceof Set) return { $set: [...x].map(toData) };
  if (Array.isArray(x)) return x.map(toData);
  if (x && typeof x === "object") {
    const o: { [k: string]: Json } = {};
    for (const [k, v] of Object.entries(x)) if (v !== undefined && !(k === "loc" && isPos(v))) put(o, k, toData(v));
    return o;
  }
  return x as Json;
}

/** The inverse of toData. */
export function fromData(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(fromData);
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    if (Array.isArray(o.$map)) return new Map((o.$map as unknown[][]).map(([k, v]) => [fromData(k), fromData(v)]));
    if (Array.isArray(o.$set)) return new Set((o.$set as unknown[]).map(fromData));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) put(out, k, fromData(v));
    return out;
  }
  return x;
}

/** The service as data. Source positions are dropped: the runtime needs the meaning, not the text. */
export const serviceToData = (s: RService): Json => toData(inModule(s));

/** Rebuilds a service from serviceToData. `portByName` shares the port objects of `ports`, as buildModel's does. */
export function serviceFromData(d: unknown): RService {
  const s = fromData(d) as RService;
  s.portByName = new Map(s.ports.map((p) => [p.name, p]));
  return s;
}
