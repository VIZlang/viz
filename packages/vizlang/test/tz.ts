// The tz data and the wall clock of a named zone (item 4, milestone M1; docs/design/item4-proof.md, section 9):
// the reader of compiled zones (TZif), the gates G1 (the table against the release's own zdump) and G2 (the
// properties of f, M and now(D)), their mutations, and the build script (scripts/tz.ts). G4 is test/tz-host.ts.
//   npx tsx test/tz.ts [--data DIR LISTING]
// G1 and G2 run on small zones written here byte by byte, and on every zone of the vendored release
// (packages/vizlang/tz). --data runs both on another directory of compiled zones and its listing (a text file of
// zdump -i -c 2101), a check by hand of the reader that stands for no gate.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import type * as DatesT from "../src/lang/dates.js";
import * as dates from "../src/lang/dates.js";
import type * as TzT from "../src/lang/tz.js";
import * as tz from "../src/lang/tz.js";
import { PLACES, build, differences, filesUnder, sha, write, zonesOf } from "../../../scripts/tz.js";
import { tzif, type Src } from "./tz/tzif.js";
import { checkNames } from "./names.js";
import type { Pin, Run, Vendored } from "../../../scripts/tz.js";

type Table = DatesT.ZoneTable;
type Spec = { g: number; a: number; n: number };
interface Mod { dates: typeof DatesT; tz: typeof TzT }
const CODE: Mod = { dates, tz };

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const args = process.argv.slice(2);
/** the vendored data is part of the repository: without it the gates have not run */
const missing = (msg: string) => line(false, `${msg}: the vendored tz data is not there`);

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (s: string) => dates.parseLocal(s) as number;

/** a generator of random numbers that gives the same ones in every run (mulberry32) */
function random(seed: number): (n: number) => number {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

// ---------------------------------------------------------------- compiled zones, byte by byte

const ZONES: Record<string, Src> = {
  // a mean time in seconds, one explicit pair, then the footer's rule
  "Test/North": { types: [561, 3600, 7200], trans: [["1911-03-10T23:50:39", 1], ["1996-03-31T01:00", 2], ["1996-10-27T01:00", 1]], footer: "CET-1CEST,M3.5.0,M10.5.0/3" },
  // a shift of 30 minutes, in the south; the last explicit transition keeps the offset
  "Test/South": { types: [37800, 39600, 37800], trans: [["2008-04-05T15:00", 1], ["2009-04-04T15:00", 0], ["2009-05-01T00:00", 2]], footer: "<+1030>-10:30<+11>-11,M10.1.0,M4.1.0" },
  // an offset in seconds, then one offset for ever
  "Test/Seconds": { types: [-11707, -10800], trans: [["1914-01-01T03:15:07", 1]], footer: "<-03>3" },
  // a negative saving: the winter is the exception
  "Test/Negative": { types: [3600, 0], trans: [["1995-10-22T01:00", 1], ["1996-03-31T01:00", 0]], footer: "IST-1GMT0,M10.5.0,M3.5.0/1" },
  // version 3: a change before the midnight of its day, and one 50 hours after it
  "Test/Before": { version: "3", types: [-7200, -3600], trans: [["2024-03-31T01:00", 1], ["2024-10-29T03:00", 0]], footer: "<-02>2<-01>,M3.5.0/-1,M10.5.0/50" },
  // days counted in the year, with and without 29 February, and a time with seconds
  "Test/Days": { types: [-10800, -7200], trans: [["2023-03-01T03:00", 1]], footer: "AAA3BBB,J60/0,300/2:30:15" },
};
/** Two zones that are not in the listing: glibc's zdump reads times with glibc's own code, which takes the changes of a
 *  UTC year, and so misses a change made in the last or the first hours of one. Daylight saving all year, as RFC 9636
 *  (section 3.3.1) writes it; and a clock that goes back an hour at the midnight that starts each year. */
const ALL_YEAR = tzif({ version: "3", types: [-10800, -14400], trans: [["2006-01-01T03:00", 1]], footer: "XXX3EDT4,0/0,J365/23" });
const NEW_YEAR = tzif({ types: [0, 3600], trans: [["2020-06-07T00:00", 1]], footer: "AAA0BBB,M6.1.0/0,J1/0" });
const synthetic = Object.entries(ZONES).map(([name, s]) => ({ name, bytes: tzif(s) }));
const unlisted = [...synthetic, { name: "Test/NewYear", bytes: NEW_YEAR }];

/** What zdump (glibc 2.39) prints for the zones above: `zdump -i -c 2028` */
const LISTING = fs.readFileSync(new URL("./tz/synthetic.txt", import.meta.url), "utf8");

// ---------------------------------------------------------------- G1

/** The listing of `zdump -i`: for each zone, its first offset, then its transitions with the offset after each */
function parseListing(text: string): Map<string, { first: number; trans: [number, number][] }> {
  const out = new Map<string, { first: number; trans: [number, number][] }>();
  let cur: { first: number; trans: [number, number][] } | null = null, off = 0;
  const offset = (s: string) => {
    const m = /^([+-])(\d\d)(\d\d)?(\d\d)?$/.exec(s);
    if (!m) throw new Error(`the listing has an offset '${s}'`);
    return (m[1] === "-" ? -1 : 1) * ((Number(m[2]) * 60 + Number(m[3] ?? 0)) * 60 + Number(m[4] ?? 0)) * 1000 + 0;
  };
  for (const l of text.split("\n")) {
    if (l === "") continue;
    const z = /^TZ="(.*)"$/.exec(l);
    if (z) { cur = null; if (out.has(z[1])) throw new Error(`the listing has ${z[1]} twice`); out.set(z[1], (cur = { first: NaN, trans: [] })); continue; }
    if (!cur) throw new Error("the listing has a line before its first zone");
    const [day, time, o] = l.split("\t");
    off = offset(o);
    if (day === "-") { cur.first = off; continue; }
    const [h, mi = "00", s = "00"] = time.split(":");
    // the wall time just after the transition, on the new offset
    const t = at(`${day}T${h}:${mi}:${s}`) - off;
    const before = cur.trans.length ? cur.trans[cur.trans.length - 1][1] : cur.first;
    // a line whose offset stays (only the name or the daylight saving mark changes) is no transition here
    if (off !== before) cur.trans.push([t, off]);
  }
  return out;
}

const iso = (t: number) => new Date(t).toISOString();
/** G1: the transitions and offsets computed for every zone, before the year `before`, are the listing's */
function g1(mod: Mod, zones: { name: string; bytes: Uint8Array }[], listing: string, before: number): string[] {
  const out: string[] = [], want = parseListing(listing), cut = dates.utc(before, 1, 1);
  if (want.size !== zones.length) out.push(`the listing has ${want.size} zones, not ${zones.length}`);
  for (const { name, bytes } of zones) {
    const w = want.get(name);
    if (!w) { out.push(`${name} is not in the listing`); continue; }
    try {
      const t = mod.tz.zoneTable(mod.tz.readTzif(bytes), cut + 2 * DAY);
      if (t.o[0] !== w.first) out.push(`${name} starts at offset ${t.o[0]}, not ${w.first}`);
      const have = t.u.map((u, k) => [u, t.o[k + 1]] as const).filter(([u]) => u < cut);
      const n = Math.max(have.length, w.trans.length);
      for (let k = 0; k < n; k++) {
        const [a, b] = [have[k], w.trans[k]];
        if (a && b && a[0] === b[0] && a[1] === b[1]) continue;
        const show = (x: readonly [number, number] | undefined) => (x ? `${iso(x[0])} to ${x[1]}` : "none");
        out.push(`${name}, transition ${k + 1}: ${show(a)}, zdump has ${show(b)}`);
        break;
      }
    } catch (e) { out.push(`${name} is refused: ${(e as Error).message}`); }
  }
  return out;
}

// ---------------------------------------------------------------- G2
// The reference is the definitions of section 3, on a table that goes on for years after the one under test: every
// stretch is scanned, and nothing is searched by halves. The part of the table after the zone's last explicit
// transition comes from a second reader of the footer (`changesOf`), which shares no code with lang/tz.ts: G1 stops at
// 2100, and a type may end in 9999.

/** Every change of a footer's rule from 1890 to the year 10,006, in order, with the offset after it (ms); none for a
 *  footer of one offset. It goes from one 1 January to the next by the length of the year, and finds a day by walking
 *  the month or the year. */
const changesOf = (() => {
  const known = new Map<string, [number, number][]>();
  return (footer: string): [number, number][] => {
    let out = known.get(footer);
    if (out) return out;
    known.set(footer, (out = []));
    const [names, ...days] = footer.split(",");
    if (!days.length) return out;
    const secs = (s: string) => { const [h, m = 0, x = 0] = s.replace(/^[+-]/, "").split(":").map(Number); return (s.startsWith("-") ? -1 : 1) * (h * 3600 + m * 60 + x); };
    const [west, eastOfIt] = names.replace(/<[^>]*>|[A-Za-z]+/g, " ").trim().split(/ +/);
    const std = -secs(west), dst = eastOfIt === undefined ? std + 3600 : -secs(eastOfIt);
    /** the day of a rule as a day of the year (0 is 1 January), for a year whose 1 January is weekday `first` */
    const dayOf = (rule: string, leap: boolean, first: number): number => {
      if (rule[0] === "J") return Number(rule.slice(1)) - 1 + (leap && Number(rule.slice(1)) > 59 ? 1 : 0);
      if (rule[0] !== "M") return Number(rule);
      const [m, w, wd] = rule.slice(1).split(".").map(Number), lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      let from = 0;
      for (let k = 1; k < m; k++) from += lengths[k - 1];
      let found = -1;
      for (let d = 0, seen = 0; d < lengths[m - 1]; d++) if ((first + from + d) % 7 === wd && ++seen <= w) found = from + d;
      return found;
    };
    const all: { t: number; o: number; ends: boolean }[] = [];
    // 1 January 1890 was a Wednesday, 29,219 days before 1970
    for (let y = 1890, day = -29_219, weekday = 3; y <= 10_006; y++) {
      const leap = y % 400 === 0 || (y % 4 === 0 && y % 100 !== 0);
      for (const [k, rule] of days.entries()) {
        const [d, time = "2"] = rule.split("/");
        all.push({ t: ((day + dayOf(d, leap, weekday)) * 86_400 + secs(time) - (k ? dst : std)) * 1000, o: (k ? std : dst) * 1000, ends: k === 1 });
      }
      day += leap ? 366 : 365; weekday = (weekday + (leap ? 2 : 1)) % 7;
    }
    // at one instant, an end and then a start: daylight saving goes on
    all.sort((a, b) => a.t - b.t || (a.ends ? -1 : 1));
    for (const [i, c] of all.entries()) if (all[i + 1]?.t !== c.t && c.o !== out.at(-1)?.[1]) out.push([c.t, c.o]);
    return out;
  };
})();
const footerOf = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1").split("\n").at(-2)!;
/** the reference's table of a zone: its explicit transitions, then the footer's up to the instant `until` */
function tableRef(z: TzT.ZoneData, footer: string, until: number): Table {
  const u = [...z.u], o = [...z.o];
  for (const [t, off] of changesOf(footer)) if (t > z.from && t <= until && off !== o[o.length - 1]) { u.push(t); o.push(off); }
  return dates.tableOf(u, o);
}

/** the k-th transition, and the k-th stretch's end */
const start = (z: Table, k: number) => (k > 0 ? z.u[k - 1] : -Infinity), stop = (z: Table, k: number) => (k < z.u.length ? z.u[k] : Infinity);
function fRef(L: number, z: Table): number {
  for (let k = 0; ; k++) if (stop(z, k) + z.o[k] > L) return Math.max(start(z, k), L - z.o[k]);
}
/** the peak before each stretch, P_k: the greatest end of the stretches before k */
function peaksRef(z: Table): number[] {
  const p = [-Infinity];
  z.u.forEach((u, j) => p.push(Math.max(p[j], u + z.o[j])));
  return p;
}
const stretchRef = (t: number, z: Table) => { let k = 0; while (k < z.u.length && z.u[k] <= t) k++; return k; };

interface Tally { spans: number; instants: number; empty: number; long: number; differ: number }
/** Every property of G2 on one type: `z` is the table under test, `ref` the reference's. The first failure, or "". */
function properties(mod: Mod, spec: Spec, z: Table, ref: Table, rnd: (n: number) => number, tally: Tally): string {
  const D = mod.dates, label = (i: number) => spec.a + i * spec.g;
  const what = `G = ${spec.g} ms, ${spec.n} units from local ${iso(spec.a)}`;
  tally.spans++;
  // the units looked at: all of them, or runs of them at the ends and at random places
  const units = new Set<number>();
  const some = (from: number) => { for (let i = Math.max(0, from); i < Math.min(spec.n, from + 12); i++) units.add(i); };
  if (spec.n <= 100) for (let i = 0; i < spec.n; i++) units.add(i);
  else { some(0); some(spec.n - 12); for (let j = 0; j < 6; j++) some(rnd(spec.n)); }
  const peaks = peaksRef(ref);
  const f0 = fRef(label(0), ref), fn = fRef(label(spec.n), ref);
  const instants = new Set<number>();
  const near = (t: number) => { for (const d of [-1, -0.5, -0.25, -(2 ** -30), 0, 0.25, 0.5, 1]) if (t + d >= f0 && t + d < fn) instants.add(t + d); };
  let prev = -Infinity;
  for (const i of [...units].sort((x, y) => x - y)) {
    const L = label(i), f = D.firstInstant(L, z), next = D.firstInstant(L + spec.g, z);
    if (f !== fRef(L, ref)) return `${what}: f(L_${i}) = ${f}, the scan of every stretch gives ${fRef(L, ref)}`;
    if (next !== fRef(L + spec.g, ref)) return `${what}: f(L_${i + 1}) = ${next}, the scan of every stretch gives ${fRef(L + spec.g, ref)}`;
    if (f < prev || next < f) return `${what}: f decreases at label ${i}`;
    prev = f;
    // Lemma 3, its four forms
    const k = stretchRef(f, ref), byWall = f + ref.o[k] >= L + spec.g;
    const byGap = ref.u.some((u, j) => peaks[j + 1] <= L && L + spec.g <= u + ref.o[j + 1]);
    const empty = D.emptyUnit(i, spec, z);
    if (empty !== (f === next) || empty !== byWall || empty !== byGap) return `${what}: unit ${i} is ${empty ? "" : "not "}empty, but f gives ${f === next}, W ${byWall}, the gaps ${byGap}`;
    if (empty) tally.empty++;
    else if (D.unitAt(f, spec, z) !== i) return `${what}: now(D) at f(L_${i}) is ${D.unitAt(f, spec, z)}`;
    if (next - f > spec.g) tally.long++;
    near(f); near(next);
    if (next > f) instants.add(f + rnd(next - f));
  }
  for (const u of ref.u) if (u >= f0 && u < fn) near(u);
  // the instants of the span, in order
  let m = -Infinity, unit = -Infinity;
  for (const t of [...instants].sort((x, y) => x - y)) {
    tally.instants++;
    const k = stretchRef(t, ref), whole = Math.floor(t) + ref.o[k], peak = peaks[k], i = D.unitAt(t, spec, z);
    // the units partition the span: t is in [f(L_i), f(L_(i+1))), of one unit of the type
    if (!(i >= 0 && i < spec.n && fRef(label(i), ref) <= t && t < fRef(label(i + 1), ref))) return `${what}: now(D) at ${t} is ${i}`;
    if (i < unit) return `${what}: now(D) goes back at ${t}`;
    unit = i;
    const W = D.wallAt(t, z), M = D.peakAt(t, z);
    if (W !== t + ref.o[k]) return `${what}: W(${t}) = ${W}`;
    if (M !== Math.max(W, peak)) return `${what}: M(${t}) = ${M}, not ${Math.max(W, peak)}`;
    if (M < m) return `${what}: M goes back at ${t}`;
    m = M;
    // Lemma 5: the unit of the wall clock is the unit of t, except in a repeated stretch with a label among its wall times
    const same = Math.floor((whole - spec.a) / spec.g) === i, repeated = whole < peak;
    if (!repeated && !(same && M === W)) return `${what}: outside every repeated stretch, the wall clock and now(D) differ at ${t}`;
    if (repeated) {
      const low = start(ref, k) + ref.o[k], first = Math.floor((low - spec.a) / spec.g) + 1;
      const inside = label(first) < peak; // a label in (u_k + o_k, P_k)
      if (!inside && !same) return `${what}: no label is repeated, but the wall clock and now(D) differ at ${t}`;
      if (inside && t === start(ref, k)) {
        if (same) return `${what}: a label is repeated, but the wall clock and now(D) agree at ${t}`;
        tally.differ++;
      }
    }
  }
  // outside the span, a unit below 0 or from n on
  if (!(D.unitAt(f0 - 1, spec, z) < 0) || !(D.unitAt(fn, spec, z) >= spec.n)) return `${what}: now(D) outside the span is ${D.unitAt(f0 - 1, spec, z)} before it and ${D.unitAt(fn, spec, z)} after it`;
  // the bound on the segments, against their number, for the whole span and for a part of it
  if (spec.n <= 5000 && fn > f0) {
    const bounds: number[] = [];
    for (let i = 0; i <= spec.n; i++) bounds.push(fRef(label(i), ref));
    const cut = f0 + rnd(fn - f0);
    for (const [lo, hi] of [[f0, fn], [f0, cut], [cut, fn]]) {
      const segments = lo === hi ? 0 : 1 + new Set(bounds.filter((b) => b > lo && b < hi)).size;
      const bound = D.segmentBound(spec, z, lo, hi - lo) + 1;
      if (bound < segments) return `${what}: ${segments} segments, above the bound ${bound}`;
      // the clock's term is the number of its labels whose first instant lies there, plus one
      const labels = bounds.filter((b) => b >= lo && b < hi).length;
      if (bound !== labels + 2) return `${what}: the bound on the segments is ${bound}, with ${labels} labels in the span`;
    }
  }
  return "";
}

const GS = [1, SEC, MIN, 15 * MIN, 30 * MIN, HOUR, DAY, 7 * DAY];
interface Zone { name: string; data?: TzT.ZoneData; footer?: string; table?: Table }
/** Random types around random transitions of a zone, some of whose ranges end in a gap */
function g2Zone(mod: Mod, zone: Zone, rounds: number, rnd: (n: number) => number, tally: Tally): string {
  const YEARS = 5 * 366 * DAY;
  const tables = (spec: Spec): [Table, Table] => zone.table ? [mod.dates.tableOf(zone.table.u, zone.table.o), zone.table]
    : [mod.tz.zoneTableOf(zone.data!, spec), tableRef(zone.data!, zone.footer!, spec.a + spec.n * spec.g + YEARS)];
  const known = zone.table ?? tableRef(zone.data!, zone.footer!, at("2110-01-01"));
  const tryOne = (spec: Spec): string => {
    try {
      const [z, ref] = tables(spec), r = properties(mod, spec, z, ref, rnd, tally);
      return r && `${zone.name}: ${r}`;
    } catch (e) { return `${zone.name}: ${(e as Error).message}`; }
  };
  for (const g of GS) {
    for (let r = 0; r < rounds; r++) {
      const n = 1 + rnd(40);
      let near = at("2027-01-01") + rnd(3 * 365) * DAY; // a zone with no transition
      if (known.u.length) {
        const k = rnd(known.u.length), jump = Math.abs(known.o[k + 1] - known.o[k]);
        // a wall time of the jump's, on its edges or inside it, whole minutes or not
        near = known.u[k] + Math.min(known.o[k], known.o[k + 1]) + [0, jump, jump / 2, rnd(jump), rnd(Math.ceil(jump / MIN)) * MIN][rnd(5)];
      }
      // that wall time as one of the labels, the exclusive end included (a range that ends in a gap)
      const bad = tryOne({ g, a: near - (r % 3 === 0 ? n : rnd(n + 1)) * g, n });
      if (bad) return bad;
    }
  }
  if (zone.table) return "";
  // the ends of the literals' range, and all of it
  for (const spec of [
    { g: DAY, a: at("9999-12-31") - 30 * DAY, n: 31 }, { g: DAY, a: at("0001-01-01"), n: 31 }, { g: 7 * DAY, a: at("9999-12-31") - 63 * DAY, n: 10 },
    { g: HOUR, a: at("9999-12-31"), n: 24 },
  ]) { const bad = tryOne(spec); if (bad) return bad; }
  return "";
}

const T0 = at("2027-03-01");
/** Tables that no zone of the release need have: a transition inside the repeated stretch of an earlier one */
const TABLES: Zone[] = [
  { name: "the example of Lemma 3", table: dates.tableOf([0, HOUR], [2 * HOUR, -2 * HOUR, 2 * HOUR]) },
  { name: "back, and back again before the peak", table: dates.tableOf([T0, T0 + 20 * MIN], [2 * HOUR, HOUR, 0]) },
  { name: "back, and forward before the peak", table: dates.tableOf([T0, T0 + 20 * MIN], [2 * HOUR, HOUR, 90 * MIN]) },
  { name: "back, and forward above the peak", table: dates.tableOf([T0, T0 + 20 * MIN], [2 * HOUR, HOUR, 4 * HOUR]) },
  { name: "back three times, then forward", table: dates.tableOf([T0, T0 + HOUR, T0 + 2 * HOUR, T0 + 9 * HOUR], [3 * HOUR, 2 * HOUR, HOUR + 7 * SEC, 0, 5 * HOUR]) },
  { name: "three shifts forward", table: dates.tableOf([T0 + 100 * HOUR, T0 + 200 * HOUR, T0 + 300 * HOUR], [0, HOUR, 2 * HOUR, 3 * HOUR]) },
  { name: "back across midnight", table: dates.tableOf([T0 + 30 * MIN], [0, -HOUR]) },
  { name: "one offset", table: dates.tableOf([], [-3 * HOUR]) },
];

/** The cases the document names, each on its own table */
function named(mod: Mod): string {
  const D = mod.dates, H = HOUR;
  const lemma3 = D.tableOf([0, H], [2 * H, -2 * H, 2 * H]);
  if (D.firstInstant(H, lemma3) !== -H) return `f by halves on ends that are not sorted: f(1h) = ${D.firstInstant(H, lemma3)}, not ${-H}`;
  if (D.firstInstant(2 * H, lemma3) !== H || D.firstInstant(3 * H, lemma3) !== H) return "the example of Lemma 3: f(2h) and f(3h) are not 1h";
  if (!D.emptyUnit(2, { g: H, a: 0 }, lemma3)) return "the example of Lemma 3: the unit [2h, 3h) is not empty";
  if (D.peakAt(0, lemma3) !== 2 * H || D.peakAt(H / 2, lemma3) !== 2 * H) return "the example of Lemma 3: M is not 2h on the repeated stretch";
  if (D.unitAt(H / 2, { g: H, a: 0 }, lemma3) !== 1) return "the example of Lemma 3: the repeated stretch is not of the unit [1h, 2h)";
  // 5.2 (2): labels off the hours of three shifts forward, 3,900 segments
  const shifts = D.tableOf([T0 + 100 * H, T0 + 200 * H, T0 + 300 * H], [0, H, 2 * H, 3 * H]);
  const spec = { g: H, a: T0 + 30 * MIN, n: 3900 }, f0 = D.firstInstant(spec.a, shifts), span = D.firstInstant(spec.a + spec.n * H, shifts) - f0;
  const segments = new Set(Array.from({ length: spec.n }, (_, i) => D.firstInstant(spec.a + i * H, shifts))).size;
  if (segments !== 3900) return `the three shifts forward give ${segments} segments, not 3,900`;
  if (D.segmentBound(spec, shifts, f0, span) + 1 < segments) return `the bound on the segments is ${D.segmentBound(spec, shifts, f0, span) + 1}, below their number ${segments}`;
  // an instant with decimals just before a boundary: adding the offset in floating point would round it up to it
  const plus = D.tableOf([], [H]);
  if (D.unitAt(-(2 ** -40), { g: H, a: 0 }, plus) !== 0) return "an instant just before a boundary is of the unit after it";
  // the examples of section 3, Europe/Paris in 2027
  const paris = D.tableOf([at("2027-03-28T01:00"), at("2027-10-31T01:00")], [H, 2 * H, H]);
  const len = (g: number, l: string) => D.firstInstant(at(l) + g, paris) - D.firstInstant(at(l), paris);
  for (const [g, l, want] of [
    [DAY, "2027-03-28", 23 * H], [DAY, "2027-10-31", 25 * H], [H, "2027-03-28T01:00", H], [H, "2027-03-28T02:00", 0], [H, "2027-03-28T03:00", H],
    [H, "2027-10-31T02:00", 2 * H], [MIN * 30, "2027-03-28T02:00", 0], [MIN * 30, "2027-03-28T02:30", 0], [MIN * 30, "2027-10-31T02:00", MIN * 30],
    [MIN * 30, "2027-10-31T02:30", MIN * 90], [2 * H, "2027-03-28T02:00", H],
  ] as const) if (len(g, l) !== want) return `the unit of ${g} ms at ${l} lasts ${len(g, l)} ms, not ${want}`;
  // a midnight reached twice: the day before lasts 24 hours, the later one 25
  const midnight = D.tableOf([at("2027-03-10T00:30")], [0, -H]);
  const day = (d: string) => D.firstInstant(at(d) + DAY, midnight) - D.firstInstant(at(d), midnight);
  if (day("2027-03-09") !== DAY || day("2027-03-10") !== 25 * H) return `across a repeated midnight the days last ${day("2027-03-09")} and ${day("2027-03-10")} ms`;
  // with a fixed offset, every function is 0.1's (Lemma 4)
  for (const off of [0, -180, 330, 14 * 60]) for (const g of [HOUR, DAY, 90 * MIN]) {
    const s = { g, a: at("2027-01-01"), n: 100, off, name: "D" }, z = D.tableOf([], [off * MIN]), c = new D.Clocks([s]);
    if (D.firstInstant(s.a, z) !== D.absStart(s) || D.firstInstant(s.a + s.n * g, z) !== D.absEnd(s)) return "a fixed offset: the span is not 0.1's";
    if (D.segmentBound(s, z, c.from, c.span) + 1 !== c.maxSegments()) return "a fixed offset: the bound on the segments is not 0.1's";
    for (let k = 0; k < c.segments; k++) {
      const x = c.segment(k);
      for (const t of [x.lo, x.lo + 0.5, x.hi - 0.5]) if (D.unitAt(c.from + t, s, z) !== c.at(t).t[0]) return `a fixed offset: now(D) at ${t} is not 0.1's`;
      if (D.firstInstant(s.a + (x.t[0] + 1) * g, z) !== c.from + x.end[0]) return "a fixed offset: the end of a unit is not 0.1's";
    }
  }
  return "";
}

const newTally = (): Tally => ({ spans: 0, instants: 0, empty: 0, long: 0, differ: 0 });
/** G2 on the tables above and on zones: the failures (`most` of them at most); `cases`: with the cases of `named` too */
function g2(mod: Mod, zones: { name: string; bytes: Uint8Array }[], tables: Zone[], rounds: number, tally: Tally, most = 5, cases = true): string[] {
  const out: string[] = [];
  const add = (s: string) => { if (s) out.push(s); return out.length >= most; };
  if (tables.length && cases) { try { add(named(mod)); } catch (e) { add((e as Error).message); } }
  // each zone has its own random numbers, so a zone's types do not depend on the zones before it
  const all: Zone[] = [...tables, ...zones.map(({ name, bytes }) => ({ name, data: tz.readTzif(bytes), footer: footerOf(bytes) }))];
  for (const z of all) if (add(g2Zone(mod, z, rounds, random([...z.name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)), tally))) break;
  return out;
}
const count = (t: Tally) => `${t.spans} types, ${t.instants} instants, ${t.empty} empty units, ${t.long} longer than G, ${t.differ} repeated labels`;
const all = (bad: string[]) => (bad.length ? `: ${bad.slice(0, 5).join("; ")}` : "");

// ---------------------------------------------------------------- the mutations of section 9 on M1's code

/** `by`: what the gate's failure says. For G1, a difference from the listing, unless the reader refuses the zone; for
 *  G2, the property that fails, without the cases of `named` (by default f): so every property is seen to fail.
 *  `cases`: those cases must fail too, on a table that no random type reaches */
interface Mutant { name: string; file: "dates.ts" | "tz.ts"; from: string; to: string; gate: ("G1" | "G2")[]; by?: RegExp; cases?: true }
const MUTANTS: Mutant[] = [
  { name: "a transition moved by 1 ms", file: "tz.ts", from: "Number(v.getBigInt64(times + i * 8)) * 1000", to: "Number(v.getBigInt64(times + i * 8)) * 1000 + (i === 1 ? 1 : 0)", gate: ["G1"] },
  { name: "the footer's rule dropped", file: "tz.ts", from: 'if (z.rule.k === "fixed") return', to: "if (z.rule) return", gate: ["G1", "G2"] },
  { name: "the sign of an offset flipped", file: "tz.ts", from: "offs.push(s * 1000);", to: "offs.push(i === 0 ? -s * 1000 : s * 1000);", gate: ["G1"] },
  { name: "the sign of the footer's offsets flipped", file: "tz.ts", from: "const t = 0 - ms(i, 24);", to: "const t = ms(i, 24);", gate: ["G1"], by: /is refused: .*does not agree with the last transition/ },
  { name: "the offset after some of the footer's transitions wrong by a minute, their instants right", file: "tz.ts", from: "u.push(t); o.push(c.to); last = t;", to: "u.push(t); o.push(y % 8 === 0 ? c.to + 60_000 : c.to); last = t;", gate: ["G1"], by: /zdump has/ },
  { name: "the footer's transitions of the odd years after 2101 dropped", file: "tz.ts", from: "if (t > z.from && last <= until) {", to: "if (t > z.from && last <= until && y > 2101 && y % 2) last = t; else if (t > z.from && last <= until) {", gate: ["G2"] },
  { name: "the footer's transitions after 2101 an hour late", file: "tz.ts", from: "return day + c.time - c.from;", to: "return day + c.time - c.from + (y > 2101 ? 3_600_000 : 0);", gate: ["G2"] },
  { name: "offsets in seconds rounded to minutes", file: "tz.ts", from: "offs.push(s * 1000);", to: "offs.push(Math.round(s / 60) * 60_000);", gate: ["G1"] },
  { name: "week 5 not taken as the last one", file: "tz.ts", from: "if (n > daysIn(y, c.day.m)) n -= 7;", to: "", gate: ["G1"], by: /is refused: .*does not agree with the last transition/ },
  { name: "29 February counted by a day Jn", file: "tz.ts", from: "c.day.n >= 60 && daysIn(y, 2) === 29", to: "false", gate: ["G1"] },
  { name: "the rule started again before the last explicit transition", file: "tz.ts", from: "if (t > z.from && last <= until)", to: "if (last <= until)", gate: ["G1"] },
  { name: "the footer expanded through the year of the last unit, not the instant end - o_min", file: "tz.ts", from: "last <= until; y++)", to: "y <= yearOf(end - 1); y++)", gate: ["G2"] },
  { name: "M replaced by W: now(D)", file: "dates.ts", from: "if (k > 0 && wall < z.p[k - 1]) return", to: "if (false) return", gate: ["G2"], by: /now\(D\) at/ },
  { name: "M replaced by W: M", file: "dates.ts", from: "return k > 0 ? Math.max(t + z.o[k], z.p[k - 1]) : t + z.o[k];", to: "return t + z.o[k];", gate: ["G2"], by: /M\(.*\) = / },
  { name: "M as a maximum over whole ms", file: "dates.ts", from: "Math.max(t + z.o[k], z.p[k - 1])", to: "Math.max(t + z.o[k], z.p[k - 1] - 1)", gate: ["G2"], by: /M\(.*\) = / },
  { name: "a unit at the supremum M, reached or not", file: "dates.ts", from: "Math.ceil((z.p[k - 1] - spec.a) / spec.g) - 1", to: "Math.floor((z.p[k - 1] - spec.a) / spec.g)", gate: ["G2"], by: /now\(D\) at/ },
  { name: "the first instant of a label in a gap put after the gap's size", file: "dates.ts", from: "return k > 0 ? Math.max(z.u[k - 1], L - z.o[k]) : L - z.o[k];", to: "return k > 0 && L - z.o[k] < z.u[k - 1] ? z.u[k - 1] + z.o[k] - z.o[k - 1] : L - z.o[k];", gate: ["G2"] },
  { name: "a unit empty iff M takes no value in its label interval", file: "dates.ts", from: "return firstInstant(localOf(i, spec), z) === firstInstant(localOf(i + 1, spec), z);", to: "return firstInstant(localOf(i, spec), z) === firstInstant(localOf(i + 1, spec), z) && !z.u.some((u, k) => u + z.o[k + 1] < z.p[k] && z.p[k] >= localOf(i, spec) && z.p[k] < localOf(i + 1, spec));", gate: ["G2"], by: /is not empty, but f gives true/ },
  { name: "f searched over the ends of the stretches, which are not sorted", file: "dates.ts", from: "least(z.p.length, (j) => z.p[j] > L)", to: "least(z.p.length, (j) => (j < z.u.length ? z.u[j] + z.o[j] : Infinity) > L)", gate: ["G2"] },
  { name: "the bound on the segments kept at span / G + 1", file: "dates.ts", from: "return before(from + span) - before(from) + 1;", to: "return Math.ceil(span / spec.g) + 1;", gate: ["G2"], by: /the bound on the segments is/, cases: true },
  { name: "a bound on the segments of every label, whatever the span", file: "dates.ts", from: "return before(from + span) - before(from) + 1;", to: "return spec.n + 2;", gate: ["G2"], by: /the bound on the segments is/ },
  { name: "an instant before the span taken into the first unit", file: "dates.ts", from: "return floorDiv(wall - spec.a, spec.g);", to: "return Math.max(0, floorDiv(wall - spec.a, spec.g));", gate: ["G2"], by: /now\(D\) outside the span/ },
  { name: "the offset added to an instant with decimals", file: "dates.ts", from: "wall = Math.floor(t) + z.o[k]", to: "wall = t + z.o[k]", gate: ["G2"], by: /now\(D\) at/ },
];
/** A check of the reader taken away or made weaker, and the case of a file refused that must then be read, or be refused
 *  for another reason */
const UNCHECKED: [name: string, from: string, to: string, found: string][] = [
  ["marks of standard time for some types only", "(h.isstd !== 0 && h.isstd !== h.type) || ", "", "marks of standard time for some types only"],
  ["marks of UT for some types only", " || (h.isut !== 0 && h.isut !== h.type)", "", "marks of UT for some types only"],
  ["a mark of standard time above 1", "std > 1 || ut > std", "ut > std", "a mark of standard time that is not one"],
  ["a type in UT and not in standard time", "std > 1 || ut > std", "std > 1", "marks of UT without those of standard time"],
  ["the mark of daylight saving of the last type", "if (bytes[types + k * 6 + 4] !== type.dst) bad", "if (false) bad", "a last transition to the footer's offset, in daylight saving"],
  ["the name of the last type", "!== type.name) bad", '=== "") bad', "a last transition to the footer's offset, under another name"],
  ["the type of a rule whose two offsets are equal", 'if (std === dst) return { rule: { k: "fixed", o: std }, typeAt };', 'if (std === dst) return { rule: { k: "fixed", o: std }, typeAt: () => named[0] };', "two equal offsets, and a last transition in daylight saving to standard time"],
  ["three digits of hours in an offset", "([+-]?)${hms(2)}(?:${name}", "([+-]?)${hms(3)}(?:${name}", "three digits of hours in an offset"],
  ["three digits of hours in a daylight offset", "(?:([+-]?)${hms(2)})?${rule}", "(?:([+-]?)${hms(3)})?${rule}", "three digits of hours in a daylight offset"],
  ["three digits of hours in a time of version 2", "hms(extended ? 3 : 2)", "hms(3)", "three digits of hours in a time of version 2"],
  ["second 60", "mi > 59 || s > 59", "mi > 59", "second 60"],
  ["month 0", "rd.m >= 1 && ", "", "month 0"],
  ["a second change after the next year's first one", "first < second && second <= next", "first < second", "a second change after the next year's first one, in some years"],
];
const lang = fileURLToPath(new URL("../src/lang/", import.meta.url));
/** the modules, with a mutation applied to a copy of them */
async function mutated(m: Pick<Mutant, "name" | "file" | "from" | "to">, dir: string): Promise<Mod> {
  for (const f of ["dates.ts", "tz.ts", "ordered.ts"]) {
    let text = fs.readFileSync(path.join(lang, f), "utf8");
    if (f === m.file) {
      if (text.split(m.from).length !== 2) throw new Error(`the mutation '${m.name}': its text is not once in ${f}`);
      const was = text;
      text = was.replace(m.from, () => m.to);
      checkNames(m.name, f, was, text);
    }
    fs.writeFileSync(path.join(dir, f), text);
  }
  const load = (f: string) => import(pathToFileURL(path.join(dir, f)).href);
  return { dates: await load("dates.ts") as typeof DatesT, tz: await load("tz.ts") as typeof TzT };
}

// ---------------------------------------------------------------- the run

/** what a reader says of the files it must refuse: a line for each one it reads, or refuses for another reason */
let unrefused: (reader: Pick<typeof tz, "readTzif">) => string[];

console.log("[the reader of compiled zones]");
{
  const ok: Src = ZONES["Test/North"], good = tzif(ok);
  const cut = (n: number) => good.subarray(0, good.length - n);
  const set = (i: number, b: number) => { const c = Uint8Array.from(good); c[i] = b; return c; };
  const second = 44 + 7;
  /** a rule whose two offsets are equal, and a last transition in its daylight saving to a type of this name and mark */
  const equal = (name: string, dst: number) => tzif({ types: [561, 0, 0], named: [["LMT", 0], ["AAA", 0], [name, dst]], trans: [["1990-01-01T00:00", 1], ["2000-07-01T00:00", 2]], footer: "AAA0BBB0,M3.5.0,M10.5.0" });
  const cases: [string, Uint8Array, RegExp][] = [
    ["an empty file", new Uint8Array(), /ends inside a header/],
    ["another format", set(0, 0x55), /not a TZif file/],
    ["version 1", set(4, 0), /version 2, 3 or 4/],
    ["a version to come", set(4, 0x35), /version 2, 3 or 4/],
    ["two versions", set(second + 4, 0x33), /different versions/],
    ["a second header that is not one", set(second, 0), /not a TZif file/],
    ["a file cut in its data", good.subarray(0, second + 60), /ends inside its data/],
    ["a file cut in its footer", cut(1), /no footer/],
    ["leap seconds", tzif({ ...ok, leap: 1 }), /leap seconds/],
    ["no local time type", tzif({ types: [], footer: "UTC0" }), /no local time type/],
    ["a type that does not exist", tzif({ ...ok, trans: [["1911-03-10T23:50:39", 3]] }), /does not exist/],
    ["transitions out of order", tzif({ ...ok, trans: [["1996-10-27T01:00", 1], ["1996-03-31T01:00", 2]] }), /out of order/],
    ["two transitions at one instant", tzif({ ...ok, trans: [["1996-10-27T01:00", 2], ["1996-10-27T01:00", 1]] }), /out of order/],
    ["a transition beyond the calendar", tzif({ ...ok, trans: [[-(2 ** 59), 1]] }), /beyond the calendar/],
    ["an offset of a day", tzif({ types: [86400], footer: "UTC0" }), /less than a day/],
    ["no rule after the last transition", tzif({ ...ok, footer: "" }), /not one this reader takes/],
    ["a footer that is not of the last transition", tzif({ ...ok, footer: "EET-2" }), /does not agree/],
    ["a last transition to the footer's offset, in daylight saving", tzif({ ...ok, named: [["LMT", 0], ["CET", 1], ["CEST", 1]] }), /last transition on daylight saving/],
    ["a last transition to the footer's offset, under another name", tzif({ ...ok, named: [["LMT", 0], ["MEZ", 0], ["CEST", 1]] }), /last transition on the name/],
    ["a last transition into daylight saving that has no mark", tzif({ ...ok, trans: ok.trans!.slice(0, 2), named: [["LMT", 0], ["CET", 0], ["CEST", 0]] }), /last transition on daylight saving/],
    ["two equal offsets, and a last transition in daylight saving to standard time", equal("AAA", 0), /last transition on daylight saving/],
    ["a rule with no transition before it", tzif({ types: [3600], footer: "CET-1CEST,M3.5.0,M10.5.0/3" }), /no transition to start from/],
    ["daylight saving without its days", tzif({ ...ok, footer: "CET-1CEST" }), /not one this reader takes/],
    ["month 13", tzif({ ...ok, footer: "CET-1CEST,M13.5.0,M10.5.0/3" }), /day out of range/],
    ["week 0", tzif({ ...ok, footer: "CET-1CEST,M3.0.0,M10.5.0/3" }), /day out of range/],
    ["day J0", tzif({ ...ok, footer: "CET-1CEST,J0,M10.5.0/3" }), /day out of range/],
    ["day 366", tzif({ ...ok, footer: "CET-1CEST,366,M10.5.0/3" }), /day out of range/],
    ["month 0", tzif({ ...ok, footer: "CET-1CEST,M0.5.0,M10.5.0/3" }), /day out of range/],
    ["second 60", tzif({ ...ok, footer: "CET-1CEST,M3.5.0/2:00:60,M10.5.0/3" }), /time out of range/],
    ["three digits of hours in an offset", tzif({ ...ok, footer: "CET-001CEST,M3.5.0,M10.5.0/3" }), /not one this reader takes/],
    ["three digits of hours in an offset of version 3", tzif({ ...ok, version: "3", footer: "CET-001CEST,M3.5.0,M10.5.0/3" }), /not one this reader takes/],
    ["three digits of hours in a daylight offset", tzif({ ...ok, footer: "CET-1CEST-002,M3.5.0,M10.5.0/3" }), /not one this reader takes/],
    ["three digits of hours in a time of version 2", tzif({ ...ok, footer: "CET-1CEST,M3.5.0/002,M10.5.0/3" }), /not one this reader takes/],
    ["minute 60", tzif({ ...ok, footer: "CET-1CEST,M3.5.0/2:60,M10.5.0/3" }), /time out of range/],
    ["version 3's time in version 2", tzif({ ...ok, footer: "CET-1CEST,M3.5.0/-1,M10.5.0/3" }), /needs version 3/],
    ["version 3's hours in version 2", tzif({ ...ok, footer: "CET-1CEST,M3.5.0/26,M10.5.0/3" }), /time out of range/],
    ["168 hours", tzif({ ...ok, version: "3", footer: "CET-1CEST,M3.5.0/168,M10.5.0/3" }), /time out of range/],
    ["week 6", tzif({ ...ok, footer: "CET-1CEST,M3.6.0,M10.5.0/3" }), /day out of range/],
    ["weekday 7", tzif({ ...ok, footer: "CET-1CEST,M3.5.7,M10.5.0/3" }), /day out of range/],
    ["24:30 in version 2", tzif({ ...ok, footer: "CET-1CEST,M3.5.0/24:30,M10.5.0/3" }), /time out of range/],
    ["a sign before a time in version 2", tzif({ ...ok, footer: "CET-1CEST,M3.5.0/+2,M10.5.0/3" }), /needs version 3/],
    ["a standard offset of a day", tzif({ types: [0], footer: "AAA24" }), /offset of a day/],
    ["a daylight offset of a day", tzif({ ...ok, footer: "AAA23:30BBB24,M3.5.0,M10.5.0" }), /offset of a day/],
    ["a daylight offset of a day, one hour from the standard one", tzif({ ...ok, footer: "AAA-23:30BBB,M3.5.0,M10.5.0" }), /offset of a day/],
    ["an offset of a day to the west", tzif({ types: [-86400], footer: "UTC0" }), /less than a day/],
    ["a yearly rule that is not of the last transition", tzif({ ...ok, trans: ok.trans!.slice(0, 2), footer: "EET-2EEST,M3.5.0/3,M10.5.0/4" }), /does not agree/],
    ["no newline before the footer", set(good.length - ok.footer.length - 2, 0x20), /no footer/],
    ["a daylight saving mark that is not one", set(second + 44 + 3 * 9 + 4, 7), /a local time type's mark or name/],
    ["a name beyond the names", set(second + 44 + 3 * 9 + 5, 200), /a local time type's mark or name/],
    ["a name without its end", set(good.length - ok.footer.length - 3, 0x41), /names/],
    ["no names", tzif({ ...ok, names: "" }), /mark or name/],
    ["marks of standard time for some types only", tzif({ ...ok, isstd: [1], isut: [0, 0, 0] }), /for some types only/],
    ["marks of UT for some types only", tzif({ ...ok, isstd: [1, 1, 1], isut: [0] }), /for some types only/],
    ["marks of UT for more types than there are", tzif({ ...ok, isstd: [1, 1, 1], isut: [0, 0, 0, 0] }), /for some types only/],
    ["marks of UT without those of standard time", tzif({ ...ok, isut: [0, 1, 0] }), /marks of standard time and of UT are out of range/],
    ["a mark of standard time that is not one", tzif({ ...ok, isstd: [0, 9, 0] }), /marks of standard time and of UT are out of range/],
    ["changes that meet in some years only", tzif({ ...ok, version: "3", footer: "XXX3EDT4,0/0,364/23" }), /do not alternate/],
    ["a second change after the next year's first one, in some years", tzif({ ...ok, version: "3", footer: "XXX3EDT4,0/0,J365/100" }), /do not alternate/],
    ["changes in another order in some years", tzif({ ...ok, footer: "CET-1CEST,M3.5.0,87" }), /do not alternate/],
    ["both changes at one instant", tzif({ ...ok, footer: "CET-1CEST,J60/2,J60/3" }), /do not alternate/],
  ];
  unrefused = (reader) => cases.flatMap(([what, bytes, re]) => {
    try { reader.readTzif(bytes); return [`${what}: read`]; } catch (e) { return e instanceof RangeError && re.test(e.message) ? [] : [`${what}: ${(e as Error).message}`]; }
  });
  const wrong = unrefused(tz);
  line(!wrong.length, `a file it does not understand in full is refused (${cases.length} cases)${all(wrong)}`);
  // what the format allows and the release's compiler does not write: a block of version 1 with data, which is passed
  // over, marks of standard time and of UT, version 4
  const north = JSON.stringify(tz.readTzif(good));
  const read = ([what, bytes]: [string, Uint8Array]) => { try { return JSON.stringify(tz.readTzif(bytes)) === north ? [] : [`${what}: another table`]; } catch (e) { return [`${what}: ${(e as Error).message}`]; } };
  const same = ([
    ["a block of version 1 with transitions, types, leap seconds and marks", tzif({ ...ok, first: { time: 3, type: 2, char: 8, leap: 2, isstd: 2, isut: 2 } })],
    ["marks of standard time and of UT", tzif({ ...ok, isstd: [1, 0, 1], isut: [1, 0, 0] })],
    ["version 4", tzif({ ...ok, version: "4" })],
    ["names of an earlier type that the format only advises against", tzif({ ...ok, named: [["a b", 0], ["CET", 0], ["CEST", 1]] })],
    ["another type for the first years, in daylight saving", tzif({ ...ok, named: [["X", 1], ["CET", 0], ["CEST", 1]] })],
  ] as [string, Uint8Array][]).flatMap(read);
  line(!same.length, `the other forms of a file give the same table${all(same)}`);
  const days = tz.zoneTable(tz.readTzif(tzif({ types: [0], trans: [["2026-12-01T00:00", 0]], footer: "AAA0BBB,J59/0,J60/0" })), at("2029-01-01"));
  line(days.u.slice(0, 4).map(iso).join() === ["2027-02-28T00:00", "2027-02-28T23:00", "2028-02-28T00:00", "2028-02-29T23:00"].map((d) => iso(at(d))).join(),
    "day J59 is 28 February and J60 is 1 March, in every year");
  // with no transition the footer gives the local time of every instant, and its type is compared with nothing (RFC 9636,
  // 3.2 and 3.3)
  for (const [what, types, named] of [["another name", [0], ["GMT", 0]], ["a mark of daylight saving", [0], ["UTC", 1]], ["another offset", [3600], ["CET", 0]]] as [string, number[], [string, number]][]) {
    let got = "";
    try { const x = tz.readTzif(tzif({ types, named: [named], footer: "UTC0" })); got = JSON.stringify([x.u, x.o, x.rule]); } catch (e) { got = (e as Error).message; }
    line(got === '[[],[0],{"k":"fixed","o":0}]', `a file with no transition is read from its footer, whatever its type says: ${what}${got.startsWith("[") ? "" : ` (${got})`}`);
  }
  const one = tz.readRule("AAA3BBB3,M3.5.0,M10.5.0", false);
  line(one.k === "fixed" && one.o === -3 * HOUR, "a rule whose two offsets are equal is one offset");
  const last = tz.readTzif(equal("BBB", 1));
  line(last.rule.k === "fixed" && last.rule.o === 0 && last.u.length === 1, "a rule whose two offsets are equal still names the type in daylight saving");
  const z = tz.readTzif(ALL_YEAR);
  line(z.rule.k === "fixed" && z.rule.o === -4 * HOUR, "a rule of daylight saving all year is one offset");
  const y = tz.zoneTable(tz.readTzif(NEW_YEAR), at("2022-01-01"));
  line(y.u.slice(0, 4).map(iso).join() === ["2020-06-07T00:00", "2020-12-31T23:00", "2021-06-06T00:00", "2021-12-31T23:00"].map((d) => iso(at(d))).join(),
    "a change at the local midnight of 1 January is made at its instant, in the year before in UTC");
  const never = tz.zoneTable(tz.readTzif(good), at("2030-01-01"));
  const throws = (f: () => unknown) => { try { f(); return false; } catch (e) { return e instanceof RangeError; } };
  line(throws(() => dates.firstInstant(at("2031-01-01"), never)) && throws(() => dates.unitAt(at("2031-01-01"), { g: DAY, a: 0 }, never)),
    "a table is not read beyond the end it was made for");
  line(never.u[never.u.length - 1] > never.until && never.u[never.u.length - 2] <= never.until, "the footer is expanded through end - o_min and one transition more");
}

const other = args.indexOf("--data");
const release = fs.existsSync(PLACES.release) ? JSON.parse(fs.readFileSync(PLACES.release, "utf8")) as Vendored : null;
const names = filesUnder(PLACES.zoneinfo);
{ // Node 20.0 ignores the option `recursive` of readdirSync, and package.json admits it
  const list = fs.readdirSync;
  let old: string[];
  try {
    fs.readdirSync = ((d: string, o?: object) => (list as (d: string, o?: object) => unknown)(d, o && { ...o, recursive: undefined })) as typeof fs.readdirSync;
    old = filesUnder(PLACES.zoneinfo);
  } finally { fs.readdirSync = list; }
  line(names.length > 100 && names.some((n) => n.includes("/")) && JSON.stringify(old) === JSON.stringify(names), `the files of the zones are listed without the option 'recursive' of Node 20.1 (${old.length} of ${names.length})`);
}
const vendored = names.map((name) => ({ name, bytes: fs.readFileSync(path.join(PLACES.zoneinfo, ...name.split("/"))) as Uint8Array }));
const listed = fs.existsSync(PLACES.listing) ? gunzipSync(fs.readFileSync(PLACES.listing)) : null;
/** any of the three files there: from then on the others must be */
const have = release !== null || names.length > 0 || listed !== null;

console.log("[the vendored release]");
if (!have) missing("its files against release.json and the pinned release");
else {
  const pin = JSON.parse(fs.readFileSync(new URL("../../../scripts/tz-release.json", import.meta.url), "utf8")) as Pin;
  const bad: string[] = [];
  if (!release) bad.push("release.json is missing");
  else {
    if (release.release !== pin.release) bad.push(`release.json is of ${release.release}, the pinned release is ${pin.release}`);
    if (JSON.stringify(release.archives.map((a) => a.sha512)) !== JSON.stringify(pin.archives.map((a) => a.sha512))) bad.push("release.json names other archives");
    if (Object.keys(release.zones).join() !== names.join()) bad.push("the files are not the zones of release.json");
    for (const z of vendored) if (sha("sha256", z.bytes) !== release.zones[z.name]) bad.push(`${z.name} has another SHA-256`);
    if (!listed || sha("sha256", listed) !== release.listing.sha256) bad.push("the listing is missing or has another SHA-256");
  }
  line(!bad.length, `its files are those of release.json (${names.length} zones of ${pin.release})${all(bad)}`);
}

console.log("[G1: the table against zdump]");
{
  const bad = g1(CODE, synthetic, LISTING, 2028);
  line(!bad.length, `the zones written here (${synthetic.length})${all(bad)}`);
  if (!have) missing("G1 on every canonical zone of the release, to 2100");
  else {
    const r = listed ? g1(CODE, vendored, listed.toString("utf8"), 2101) : ["there is no listing"];
    line(!r.length, `every canonical zone of the release, to 2100 (${vendored.length})${all(r)}`);
  }
}

console.log("[G2: f, M and now(D)]");
{
  const t = newTally(), bad = g2(CODE, unlisted, TABLES, 60, t);
  line(!bad.length, `the tables and the zones written here: ${count(t)}${all(bad)}`);
  line(t.empty > 0 && t.long > 0 && t.differ > 0, "they reach empty units, units longer than G and repeated labels");
  if (!have) missing("G2 on every zone of the release");
  else {
    const v = newTally(), r = g2(CODE, vendored, [], 3, v);
    line(!r.length && vendored.length > 0, `every zone of the release (${vendored.length}): ${count(v)}${all(r)}`);
  }
}

if (other >= 0) {
  console.log("[another set of compiled zones: a check by hand, not a gate]");
  const [dir, file] = [args[other + 1], args[other + 2]], listing = fs.readFileSync(file, "utf8");
  const zones = [...parseListing(listing).keys()].map((name) => ({ name, bytes: fs.readFileSync(path.join(dir, ...name.split("/"))) as Uint8Array }));
  const a = g1(CODE, zones, listing, 2101), t = newTally(), b = g2(CODE, zones, [], 3, t);
  line(!a.length, `G1's comparison, to 2100 (${zones.length} zones)${all(a)}`);
  line(!b.length, `G2's properties: ${count(t)}${all(b)}`);
}

console.log("[the mutations: each must fail the gate it names]");
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-tz-test-"));
  try {
    fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}\n');
    for (const [i, m] of MUTANTS.entries()) {
      const dir = path.join(tmp, `m${i}`);
      fs.mkdirSync(dir);
      const mod = await mutated(m, dir);
      const found = m.gate.map((g) => [g, (g === "G1" ? g1(mod, synthetic, LISTING, 2028) : g2(mod, unlisted, TABLES, 20, newTally(), 1, false))[0], g === "G1" ? m.by ?? /, zdump has |starts at offset/ : m.by ?? /f\(L_/] as const);
      if (args.includes("--verbose")) for (const [g, f] of found) console.log(`       ${g}: ${f}`);
      const missed = found.filter(([, f, by]) => !f || !by.test(f)).map(([g, f]) => `${g} ${f ? `fails otherwise (${f})` : "did not fail"}`);
      if (m.cases && !named(mod)) missed.push("the cases of G2 did not fail");
      line(!missed.length, `${m.name}: ${missed.length ? missed.join(" and ") : `${m.gate.join(" and ")} fail${m.gate.length > 1 ? "" : "s"}`}`);
    }
    for (const [i, [name, from, to, found]] of UNCHECKED.entries()) {
      const dir = path.join(tmp, `u${i}`);
      fs.mkdirSync(dir);
      const f = unrefused((await mutated({ name, file: "tz.ts", from, to }, dir)).tz);
      line(f.some((x) => x.startsWith(`${found}: `)), `not refused any more: ${name}${f.length ? " (its case fails)" : ", and no case fails"}`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

console.log("[the build script]");
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-tz-test-"));
  try {
    const archive = Buffer.from("an archive"), dir = path.join(tmp, "archives"), at = (n: string) => path.join(tmp, "at", n);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "a.tar.gz"), archive);
    const pin: Pin = { release: "2000a", archives: [{ file: "a.tar.gz", url: "", bytes: archive.length, sha512: sha("sha512", archive) }] };
    const places = { zoneinfo: at("zoneinfo"), release: at("release.json"), listing: at("listing.gz") };
    // the commands of the release, played: tar writes its sources, zic its compiled zones, zdump its listing
    const zones = ["Test/North", "Test/South"], cmds: string[] = [];
    const sources: Record<string, string> = { version: "2000a\n", europe: "# Zone Test/Comment 0 - A\nRule P 1996 max - Mar lastSun 1:00u 1:00 S\nZone\tTest/North\t1:00 P CE%sT\n\t\t\t2:00 - EET\nLink Test/North Test/Alias\n", australasia: "Zone Test/South 10:30 S X%sT\n" };
    const played = (over: Partial<{ version: string; europe: string; zone: Uint8Array; listed: string }> = {}): Run => (cmd, a, cwd) => {
      cmds.push([cmd, ...a].join(" "));
      if (cmd === "tar") for (const f of ["africa", "antarctica", "asia", "australasia", "europe", "northamerica", "southamerica", "etcetera", "factory", "version"])
        fs.writeFileSync(path.join(cwd, f), f === "version" ? over.version ?? sources.version : f === "europe" ? over.europe ?? sources.europe : over.europe === "" ? "" : sources[f] ?? "");
      if (cmd === "./zic") { fs.mkdirSync(path.join(cwd, "out", "Test"), { recursive: true }); for (const n of zones) fs.writeFileSync(path.join(cwd, "out", ...n.split("/")), over.zone ?? tzif(ZONES[n])); }
      return Buffer.from(cmd === "./zdump" ? a.slice(3).map((f) => `TZ="${over.listed ?? f}"\n-\t-\t+00\tABC\n`).join("\n") : "");
    };
    const b = build(pin, dir, played());
    line([...b.zones.keys()].join() === zones.join() && zonesOf(sources.europe).join() === "Test/North", "the canonical zones are the Zone lines of the main files, not the links");
    line(cmds.join("; ").replace(/\S*\/out\//g, "OUT/") === `tar -xzf a.tar.gz; make zic zdump; ./zic -b slim -d out africa antarctica asia australasia europe northamerica southamerica etcetera factory; ./zdump -i -c 2101 ${zones.map((z) => `OUT/${z}`).join(" ")}`,
      "it builds with the release's own zic and zdump");
    line(b.listing.toString() === zones.map((z) => `TZ="${z}"\n-\t-\t+00\tABC\n`).join("\n"), "the listing names the zones, not the directory it was made in");
    write(b, places);
    line(differences(build(pin, dir, played()), places).length === 0, "what it writes, it finds the same when it builds it again");
    const throws = (f: () => unknown, re: RegExp) => { try { f(); return false; } catch (e) { return re.test((e as Error).message); } };
    line(throws(() => build({ ...pin, archives: [{ ...pin.archives[0], sha512: sha("sha512", Buffer.from("another")) }] }, dir, played()), /SHA-512 differs/)
      && throws(() => build({ ...pin, archives: [{ ...pin.archives[0], bytes: 9 }] }, dir, played()), /has 10 bytes/), "an archive that is not the pinned one is refused");
    line(throws(() => build(pin, dir, played({ version: "2000b\n" })), /a.tar.gz is of release 2000b/), "an archive of another release is refused");
    {
      // two archives, as a release has: each one is of the pinned release, whichever is unpacked last
      fs.writeFileSync(path.join(dir, "b.tar.gz"), archive);
      const two: Pin = { ...pin, archives: [pin.archives[0], { ...pin.archives[0], file: "b.tar.gz" }] };
      const versions = (first: string, last: string): Run => (cmd, a, cwd) => {
        const out = played()(cmd, a, cwd);
        const v = a[1] === "a.tar.gz" ? first : last;
        if (cmd === "tar") { if (v) fs.writeFileSync(path.join(cwd, "version"), v); else fs.rmSync(path.join(cwd, "version")); }
        return out;
      };
      const refused = (f: string, l: string, re: RegExp) => throws(() => build(two, dir, versions(f, l)), re);
      line(build(two, dir, versions("2000a\n", "2000a\n")).zones.size === 2 && refused("1999z\n", "2000a\n", /a.tar.gz is of release 1999z/)
        && refused("2000a\n", "1999z\n", /b.tar.gz is of release 1999z/) && refused("2000a\n", "", /b.tar.gz does not say its release/), "each of two archives must be of the pinned release");
    }
    {
      const sourced = (europe: string) => throws(() => build(pin, dir, played({ europe })), /has no zone|is there twice/);
      line(sourced("") && sourced(sources.europe + "Zone Test/South 1 - A\n"), "a release with no zone, or with a zone twice, is refused");
    }
    {
      // run by a path that goes through a link, the script does its work: here it prints its usage and exits with 2
      const real = path.join(tmp, "real"), link = path.join(tmp, "link");
      fs.mkdirSync(real);
      fs.writeFileSync(path.join(real, "package.json"), '{"type":"module"}\n');
      fs.copyFileSync(new URL("../../../scripts/tz.ts", import.meta.url), path.join(real, "tz.ts"));
      fs.symlinkSync(real, link, "junction");
      const tsx = fileURLToPath(new URL("../../../node_modules/tsx/dist/cli.mjs", import.meta.url));
      const by = (d: string, name = "tz.ts") => { const r = spawnSync(process.execPath, [tsx, path.join(d, name)], { encoding: "utf8" }); return r.status === 2 && r.stderr.includes("usage:"); };
      const ran = [by(real), by(link), by(real, "tz")];
      fs.unlinkSync(link);
      line(ran.every(Boolean), `the script run through a link, or without its extension, does what it does by its own path (${ran.join(", ")})`);
    }
    line(throws(() => build(pin, dir, played({ listed: "UTC" })), /did not list/), "a listing of other zones is refused");
    line(differences(build(pin, dir, played({ zone: tzif(ZONES["Test/Days"]) })), places).length === 3, "--check finds a compiler that gives other files");
    const north = path.join(places.zoneinfo, "Test", "North"), text = fs.readFileSync(places.release, "utf8");
    const finds = (edit: () => void, re: RegExp) => { edit(); const d = differences(b, places); write(b, places); return d.length === 1 && re.test(d[0]); };
    line(finds(() => fs.appendFileSync(north, "x"), /Test\/North is not what/) && finds(() => fs.rmSync(north), /Test\/North is missing/)
      && finds(() => fs.writeFileSync(path.join(places.zoneinfo, "Test", "More"), ""), /Test\/More is not a canonical zone/)
      && finds(() => fs.writeFileSync(places.release, text.replace("2000a", "2000c")), /release.json differs/)
      && finds(() => fs.rmSync(places.listing), /listing is missing/) && finds(() => fs.writeFileSync(places.listing, gzipSync("another listing")), /listing differs/), "--check finds a file edited, removed or added");
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

console.log(failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`);
process.exit(failures ? 1 : 0);
