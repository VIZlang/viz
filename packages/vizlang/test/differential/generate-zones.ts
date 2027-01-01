// Random programs whose date types name time zones, for gate G5 of docs/design/item4-proof.md (run-timed.ts --zones):
// a few units around a transition of a random zone of the release, taken from its explicit list or from its footer's
// rule, with the range placed so that the transition falls before it, at its first label, inside it, at its last unit
// or at its exclusive end. Every duration is a small multiple of a step that divides the units and the shift, so that
// guards and bounds fall between G and the lengths that the transition makes. A second clock, in a fixed offset or in
// another zone, reads the same instants in some.
import { type ZoneTable } from "../../src/lang/dates.js";
import { namedZone, tzRelease, zoneNames } from "../../src/lang/zones.js";
import { type DateType, gcd } from "./reference.js";
import { rng } from "./generate-timed.js";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, QUARTER = 15 * MIN;
const text = (ms: number) => { const s = new Date(ms).toISOString(); return `@${s.slice(0, 16)}`; };
const dur = (ms: number) => (ms % HOUR === 0 ? `${ms / HOUR}h` : `${ms / MIN}min`);

const names = zoneNames();
/** the table of each zone up to the end of 2199, read once: a list of its transitions and offsets */
const tables = new Map<string, ZoneTable>();
const tableOf = (z: string): ZoneTable => {
  let t = tables.get(z);
  if (!t) tables.set(z, (t = namedZone(z, { g: DAY, a: Date.UTC(1900, 0, 1), n: 109_572 })!.table));
  return t;
};
/** the transitions whose instant and offsets are whole quarters of an hour (older ones are in seconds: test/zones.ts) */
const usable = (t: ZoneTable) => t.u.flatMap((u, k) => (u > Date.UTC(1900, 0, 1) && [u, t.o[k], t.o[k + 1]].every((x) => x % QUARTER === 0) ? [k] : []));

export function generateZones(seed: number): { service: string; component: string; dates: DateType[] } {
  const rnd = rng(seed * 11 + 5);
  const below = (n: number) => Math.floor(rnd() * n), choose = <T>(xs: readonly T[]) => xs[below(xs.length)];
  let zone: string, ks: number[], t: ZoneTable;
  do { zone = choose(names); t = tableOf(zone); ks = usable(t); } while (!ks.length);
  const k = choose(ks), u = t.u[k], before = t.o[k], shift = t.o[k + 1] - before;
  // units of a day are long beside the shift, and their graph is large: a few
  const G = choose([QUARTER, 2 * QUARTER, 2 * QUARTER, HOUR, HOUR, HOUR, 2 * HOUR, 2 * HOUR, 3 * HOUR, ...(rnd() < 0.3 ? [DAY] : [])]);
  const q = Math.max(gcd(G, shift), QUARTER);
  const long = G / q > 8;
  // the wall time at the jump, and the place of its unit in the range: -1 before it, n after it
  const n = long ? 2 + below(2) : 1 + below(6), at = below(n + 2) - 1;
  const a = Math.floor((u + before) / G) * G - at * G;
  const dates: DateType[] = [];
  const type = (name: string, g: number, first: number, count: number, z: string) => (dates.push({ k: "date", name, g, a: first, n: count, ...(z === "+00:00" ? { off: 0 } : { zone: { name: z, release: tzRelease(), table: tableOf(z) } }) }), `type ${name} = date ${dur(g)} in ${text(first)} .. ${text(first + (count - 1) * g)} zone ${z}`);
  const types = [type("D", G, a, n, zone)];
  // a second clock over the same instants
  const two = !long && rnd() < 0.35;
  if (two) {
    const other = rnd() < 0.5 ? "+00:00" : choose(names), o = other === "+00:00" ? 0 : (() => { const w = tableOf(other); let j = 0; while (j < w.u.length && w.u[j] <= u) j++; return w.o[j]; })();
    // a zone whose offset is not in whole quarters gives way to UTC
    const z = o % QUARTER === 0 ? other : "+00:00", g = choose([HOUR, 2 * HOUR]), start = Math.floor((a - before + (z === "+00:00" ? 0 : o)) / g) * g;
    types.push(type("E", g, start - below(2) * g, n + 1 + below(3), z));
    if (rnd() < 0.5) types.reverse();
  }
  const j = () => below(3), c = () => dur(q * (1 + below(3)));
  // about the length of a unit, on either side of it and at it
  const near = () => { const x = G + choose([-1, 0, 0, 1, 1, 2]) * q + (shift < 0 && rnd() < 0.5 ? -shift : 0); return dur(Math.max(q, x)); };
  const win = rnd() < 0.3, lo = below(2);
  const props = [
    `after cli?Req respond cli!Resp within ${near()}`,
    `at_most 1 cli!Resp within ${near()}`,
    `after cli?Req for ${c()}: never cli!Resp`,
    `cli?Req precedes each cli!Resp within ${near()}`,
    "after cli?Req respond cli!Resp",
  ].filter(() => rnd() < 0.35);
  if (!props.length) props.push(`after cli?Req respond cli!Resp within ${near()}`);
  const service = [
    ...types,
    "contract C {",
    `  message Req${win ? `(x: D[${lo}..${lo + 1}])` : ""}`,
    "  message Resp",
    "  queue 1",
    "  protocol { initial I  I ? Req -> W  W ! Resp -> I }",
    "}",
    "service S {",
    `  tz ${tzRelease()}`,
    "  provides cli: C",
    `  time { timer lag ${rnd() < 0.6 ? "0ms" : dur(q)} }`,
    ...props.map((p, i) => `  property p${i}: ${p}`),
    "}",
    "",
  ].join("\n");
  const last = text(a + (n - 1) * G), answer = "if busy { busy = false  send cli!Resp }";
  const step = 1 + below(2), stored = rnd() < 0.4, eNow = two && rnd() < 0.8;
  /** the timer at a date, answered at once when the date is beyond the range */
  const atDate = (d: string) => `if ${d} <= ${last} { start tm at ${d} } else { ${answer} }`;
  const cond = choose([`now(D) ${choose(["==", ">=", "<"])} d + ${j()}`, `now(D) - d ${choose([">=", "<", "=="])} ${j()}`, ...(stored ? [`now ${choose([">=", "<", ">"])} t + ${near()}`] : []), ...(eNow ? [`now(E) ${choose(["==", ">="])} e + ${j()}`] : [])]);
  const guard = stored && cond.startsWith("now ") ? `t != none and ${cond}` : cond;
  const again = choose([`start tm after ${near()}`, `start tm after ${c()}`, answer]);
  const component = [
    "component W for S {",
    "  var busy: bool",
    "  var d: D",
    ...(eNow ? ["  var e: E"] : []),
    ...(stored ? ["  var t: time"] : []),
    "  timer tm",
    `  on cli?Req${win ? "(x)" : ""} { busy = true  d = ${win && rnd() < 0.5 ? "x" : "now(D)"}${eNow ? "  e = now(E)" : ""}${stored ? "  t = now" : ""}  ${choose([atDate(`d + ${step}`), atDate(`d + ${step}`), ...(win ? [atDate("x")] : []), `start tm after ${c()}`, `start tm after ${near()}`, answer])} }`,
    `  on tm { ${rnd() < 0.6 ? `if ${guard} { ${answer} } else { ${again} }` : answer} }`,
    "}",
    "",
  ].join("\n");
  return { service, component, dates };
}

/** The program with each named zone replaced by the offset it has about the first label: the same types, properties and
 *  handlers in fixed offsets, which 0.1 takes too (gate G7) */
export function inOffsets(p: { service: string; component: string; dates: DateType[] }): { service: string; component: string } {
  let service = p.service.replace(/^ {2}tz .*\n/m, "");
  for (const d of p.dates) if (d.zone) {
    const { u, o } = d.zone.table, k = u.findIndex((x, i) => x > d.a - o[i]), off = o[k < 0 ? u.length : k];
    const m = Math.abs(off) / MIN, p2 = (x: number) => String(x).padStart(2, "0");
    // by the type's name: two types may name one zone, in either order
    service = service.replace(new RegExp(`^(type ${d.name} = .*) zone .*$`, "m"), `$1 zone ${off % MIN ? "+00:00" : `${off < 0 ? "-" : "+"}${p2(Math.floor(m / 60))}:${p2(m % 60)}`}`);
  }
  return { service, component: p.component };
}
