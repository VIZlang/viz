// Engine E4 on the clock of dates (item 5 of 0.2, milestone M3; docs/design/item5-proof.md 3.4, Lemmas 9 and 10): the
// list of events against a walk of every instant, directed programs, wide ranges (gate G5) and the mutations of section 9
// on the clock, each of which must fail a gate. The random programs of gate G2 are run by
// test/differential/run-e4.ts --clock; here a few of them are what the mutations are tried on.
//   tsx test/e4-clock.ts
import { type ClockList, clockList } from "../src/check/clock-list.js";
import { check, runComponent } from "../src/check/oracle.js";
import { Clocks } from "../src/lang/dates.js";
import { tzRelease } from "../src/lang/zones.js";
import { type E4Result, compareE4, showResult } from "./differential/compare-e4.js";
import { CLOCK_FOCI, generateClock } from "./differential/generate-clock.js";
import { rng } from "./differential/generate-timed.js";
import { generateZones } from "./differential/generate-zones.js";
import { type DateType, refEvents } from "./differential/reference.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

/** the list of a program's clocks compared with the walk of every instant: the units at each position, and the starts */
const listBad = (make: typeof clockList, all: DateType[][]): string | null => {
  for (const [n, types] of all.entries()) {
    let l: ClockList;
    try { l = make(new Clocks(types)); } catch (e) { return `list ${n}: ${(e as Error).message}`; }
    const ref = refEvents(types);
    if (l.count !== ref.units.length - 1) return `list ${n}: ${l.count} events, and the walk finds ${ref.units.length - 1}`;
    for (let p = 0; p <= l.count; p++) {
      const units = l.units.map((u) => u[p]), start = l.starts.find((x) => x.hi >= p)!.is;
      const now = l.now.map((t) => { const x = t.rows[0].find((y) => y.hi >= p)!; return x.add ? p + x.c : x.c; });
      if (`${units}` !== `${ref.units[p]}` || `${now}` !== `${units}` || start !== ref.starts[p]) return `list ${n}, position ${p}: units ${units}, now ${now}, start ${start}; the walk: ${ref.units[p]}, ${ref.starts[p]}`;
    }
  }
  return null;
};
const lists: DateType[][] = [];
{
  const rnd = rng(20_273), int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1)), pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)];
  // two or three clocks in fixed offsets, whose ranges begin and end anywhere, then clocks around a zone's transition
  for (let k = 0; k < 400; k++) {
    const ds = Array.from({ length: int(1, 3) }, (_, i): DateType => {
      const g = pick([30 * MIN, HOUR, 2 * HOUR, 6 * HOUR]), off = pick([0, 0, 60, -30, 330]);
      return { k: "date", name: `D${i}`, g, a: Date.UTC(2027, 0, 1, 12) + Math.floor((off * MIN + int(-6, 4) * HOUR) / g) * g, n: int(1, 14), off };
    });
    const from = Math.max(...ds.map((d) => d.a - d.off! * MIN)), to = Math.min(...ds.map((d) => d.a - d.off! * MIN + d.n * d.g));
    if (from < to) lists.push(ds);
  }
  for (let seed = 1; seed <= 400; seed++) {
    const ds = generateZones(seed).dates;
    let span = 0;
    try { span = new Clocks(ds).span; } catch { /* no overlap */ }
    if (span > 0) lists.push(ds);
  }
}
console.log("[the list of events]");
{
  const bad = listBad(clockList, lists), refs = lists.map(refEvents);
  const joint = refs.filter((r) => r.starts.includes(false)).length, zones = lists.filter((x) => x.some((d) => d.zone)).length;
  const empty = lists.filter((ds, i) => ds.some((d, c) => d.zone && refs[i].units.some((u, p) => p > 0 && u[c] > refs[i].units[p - 1][c] + 1))).length;
  line(!bad && lists.length > 500 && joint > 100 && zones > 200 && empty > 10, bad ?? `${lists.length} lists as the walk of every instant finds them: ${joint} with two boundaries at one instant, ${zones} with a named zone, ${empty} that pass an empty unit`);
}

/** a client that sends Req, answered by Ok or Err */
const svc = (types: string, req: string, more: { ok?: string; props?: string; zone?: true } = {}) => `${types}contract C {
  message Req(${req})
  message Ok${more.ok ? `(${more.ok})` : ""}
  message Err
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Err -> I }
}
service S {
${more.zone ? `  tz ${tzRelease()}\n` : ""}  provides cli: C
  property safe: ${more.props ?? "never cli!Err"}
}
`;
const comp = (vars: string, body: string) => `component I for S {\n${vars ? `  var ${vars.split("; ").join("\n  var ")}\n` : ""}  on cli?Req(d) { ${body} }\n}\n`;
const trap = (cond: string, stores = "") => `if ${cond} { send cli!Err } else { ${stores}  send cli!Ok }`;
const DAYS = "type Day = date 1d in @2027-01-29 .. @2027-02-02 zone +00:00\n", HALVES = "type H = date 12h in @2027-01-30T00:00 .. @2027-02-05T12:00 zone +00:00\n";
const PARIS = "type P = date 1h in @2027-03-28T00:00 .. @2027-03-28T05:00 zone Europe/Paris\n", ONE = "type Day = date 1d in @2027-01-29 .. @2027-01-29 zone +00:00\n";
const FAR = "type M = date 1min in @0001-01-01T00:00 .. @9999-12-31T23:59 zone +00:00\ntype Q = date 5min in @9000-01-01T00:00 .. @9000-01-01T00:20 zone +00:00\n";
const wideMin = (zone: string) => `type Min = date 1min in @2027-01-01T00:00 .. @2036-12-31T23:59 zone ${zone}\n`;

interface Directed { name: string; svc: string; comp: string; want: string; start?: string; range?: true;
  /** E2 finds no other counterexample: E4's is the same, step by step */
  same?: true;
  /** E2 cannot list it: only the replay is compared */
  wide?: true }
const DIRECTED: Directed[] = [
  { name: "a failure only in the last unit", svc: svc(DAYS, "d: Day"), comp: comp("", trap("now(Day) == @2027-02-02 and d == @2027-01-31")), want: "violation property/safe in 3 steps", start: "@2027-02-02T23:59:59.999", same: true },
  { name: "a failure only in the first unit", svc: svc(DAYS, "d: Day"), comp: comp("", trap("now(Day) == @2027-01-29 and d == @2027-01-31")), want: "violation property/safe in 3 steps", start: "@2027-01-29T23:59:59.999", same: true },
  { name: "a range of one unit", svc: svc(ONE, "d: Day[0..3]"), comp: comp("a: Day", trap("d != now(Day)", "a = now(Day)")), want: "proved", range: true },
  { name: "no unit after the last one", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", trap("now(Day) > @2027-02-02 or a != none and now(Day) < a", "a = now(Day)")), want: "proved", range: true },
  { name: "four units later", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", trap("a != none and now(Day) - a == 4", "a = now(Day)")), want: "violation property/safe in 10 steps", start: "@2027-01-29T23:59:59.999" },
  { name: "both ends of a window", svc: svc(DAYS, "d: Day[-1..2]"), comp: comp("", trap("d < now(Day) - 1 or d > now(Day) + 2")), want: "proved", range: true },
  { name: "the first unit of a window", svc: svc(DAYS, "d: Day[-1..2]"), comp: comp("", trap("d == now(Day) - 1 and d == @2027-02-01")), want: "violation property/safe in 3 steps", same: true },
  { name: "the last unit of a window", svc: svc(DAYS, "d: Day[-1..2]"), comp: comp("", trap("d == now(Day) + 2 and d == @2027-01-31")), want: "violation property/safe in 3 steps", same: true },
  { name: "two clocks: the state between two boundaries is a step", svc: svc(DAYS + HALVES, "d: Day"), comp: comp("a: Day; h: H", trap("h != none and now(H) - h == 2 and now(Day) - a == 1", "a = now(Day)  h = now(H)")), want: "violation property/safe in 8 steps" },
  { name: "no step between two boundaries of one instant", svc: svc(DAYS + HALVES, "d: Day"), comp: comp("", trap("now(H) == @2027-01-31T00:00 and now(Day) != @2027-01-31 or now(H) == @2027-01-31T12:00 and now(Day) != @2027-01-31")), want: "proved", range: true },
  { name: "nothing at the end of the first range that ends", svc: svc(DAYS + HALVES, "d: Day"), comp: comp("", trap("now(H) == @2027-02-03T00:00 or now(Day) < @2027-01-30")), want: "proved", range: true },
  { name: "nothing at the end of the first range that ends, the longer clock first", svc: svc(HALVES + DAYS, "d: Day"), comp: comp("h: H; a: Day", trap("now(H) == @2027-02-03T00:00", "a = now(Day)")), want: "proved", range: true },
  { name: "an hour that is never shown", svc: svc(PARIS, "d: P", { zone: true }), comp: comp("a: P", trap("now(P) == @2027-03-28T02:00 or a != none and now(P) == a + 1 and a == @2027-03-28T01:00", "a = now(P)")), want: "proved", range: true },
  { name: "one step past the hour that is never shown", svc: svc(PARIS, "d: P", { zone: true }), comp: comp("a: P", trap("a != none and now(P) - a == 2", "a = now(P)")), want: "violation property/safe in 7 steps" },
  { name: "now(D) sent beyond the range of a field", svc: svc(DAYS, "d: Day", { ok: "x: Day" }), comp: comp("", "send cli!Ok(now(Day) + 1)"), want: "violation runtime_error in 3 steps", start: "@2027-02-02T23:59:59.999", same: true },
  { name: "two date types, one read in a window only", svc: svc(DAYS + "type E = date 1d in @2027-01-31 .. @2027-02-04 zone +00:00\n", "d: E[0..0]"), comp: comp("", trap("now(Day) == @2027-02-02 and d == @2027-02-02")), want: "violation property/safe in 3 steps", same: true },
  { name: "units beyond 2^31, in a range that another clock cuts short", svc: svc(FAR, "d: Q[0..1]"), comp: comp("m: M", trap("m != none and now(M) < m or now(M) >= @9000-01-01T00:25", "m = now(M)")), want: "proved", range: true },
  { name: "a failure at a unit beyond 2^31", svc: svc(FAR, "d: Q[0..1]"), comp: comp("", trap("d == now(Q) and now(M) == @9000-01-01T00:05")), want: "violation property/safe in 3 steps", start: "@9000-01-01T00:05:59.999", same: true },
  // gate G5: ranges that E2 cannot list
  { name: "ten years of minutes: a window, a running time and the start of a month", svc: svc(wideMin("+00:00"), "d: Min[0..60]"), comp: comp("a: Min", trap("d < now(Min) or d - now(Min) > 60 or a != none and now(Min) < a or month_start(d) > d", "a = now(Min)")), want: "proved", range: true, wide: true },
  { name: "ten years of minutes in Paris: the last minute", svc: svc(wideMin("Europe/Paris"), "d: Min[0..60]", { zone: true }), comp: comp("", trap("now(Min) == @2036-12-31T23:59 and d == now(Min)")), want: "violation property/safe in 3 steps", start: "@2036-12-31T23:59:59.999+01:00", wide: true },
  { name: "a year of hours and days", svc: svc("type H = date 1h in @2027-01-01T00:00 .. @2027-12-31T23:00 zone +00:00\ntype Day = date 1d in @2027-01-01 .. @2027-12-31 zone +00:00\n", "d: H[0..24]"), comp: comp("a: Day", trap("a != none and now(Day) < a or now(H) - day_start(now(H)) > 23", "a = now(Day)")), want: "proved", range: true, wide: true },
];
const RANGE = /^runs inside /;
const directedBad = (d: Directed, e4: E4Result, e2: E4Result | null): string | null => {
  if (!showResult(e4).startsWith(d.want)) return `E4 ${showResult(e4)}${e4.result === "inconclusive" ? `: ${e4.reason}` : ""}, expected ${d.want}`;
  const start = e4.result === "violation" ? (e4.steps[0] as { start?: string }).start : undefined;
  if (d.start && start !== d.start) return `it starts at ${start}, expected ${d.start}`;
  const range = (r: E4Result) => (r as { range?: string }).range;
  if (d.range && !(RANGE.test(range(e4) ?? "") && (!e2 || range(e4) === range(e2)))) return `the range of the proof is ${range(e4)}`;
  if (d.same && !(e2?.result === "violation" && e4.result === "violation" && JSON.stringify(e2.steps) === JSON.stringify(e4.steps))) return "the counterexample is not E2's";
  if (e4.result === "violation" && d.wide) { const r = runComponent(d.svc, d.comp, { trace: e4.steps }); if (r.result !== "violation" || JSON.stringify(r.steps) !== JSON.stringify(e4.steps)) return "viz run does not reproduce it"; }
  return null;
};
const e2s = DIRECTED.map((d) => (d.wide ? null : check(d.svc, d.comp)));
const wrongOf = (checker: typeof check, first = false): string[] => {
  const bad: string[] = [];
  for (const [i, d] of DIRECTED.entries()) {
    if (first && (bad.length || d.wide)) break;
    try {
      const why = (e2s[i] ? compareE4(d.svc, d.comp, e2s[i]!, checker).bad?.why : null) ?? directedBad(d, checker(d.svc, d.comp, { engine: "bdd" }), e2s[i]);
      if (why) bad.push(`${d.name}: ${why}`);
    } catch (e) { bad.push(`${d.name}: ${(e as Error).message}`); }
  }
  return bad;
};
console.log("[directed programs, and wide ranges: G5]");
{
  const bad = wrongOf(check);
  for (const d of DIRECTED) { const why = bad.find((x) => x.startsWith(`${d.name}: `)); line(!why, why ?? `${d.name}: ${d.want}${d.wide ? "" : ", as E2"}`); }
}
/** the budget of the list, which is the default search's */
const budgetBad = (checker: typeof check): string | null => {
  const s = svc(DAYS, "d: Day"), c = comp("", trap("now(Day) > @2027-02-02")), most = new Clocks([{ k: "date", name: "Day", g: DAY, a: Date.UTC(2027, 0, 29), n: 5, off: 0 } as DateType]).maxSegments();
  const [e4, e2, fits] = [checker(s, c, { engine: "bdd", maxStates: most - 1 }), check(s, c, { maxStates: most - 1 }), checker(s, c, { engine: "bdd", maxStates: most })];
  if (fits.result !== "proved") return `${most} stretches of ${most}: ${showResult(fits)}`;
  return e4.result === "inconclusive" && e2.result === "inconclusive" && e4.code === "limit.date_stretches" && e4.reason === e2.reason ? null : `${most} stretches of ${most - 1}: ${showResult(e4)}`;
};
{ const bad = budgetBad(check); line(!bad, bad ?? "more stretches than the state budget: E2's limit, before the list is made"); }

console.log("[the mutations of section 9 on the clock of dates]");
{
  type Gate = "G2" | "directed" | "list" | "budget" | "check" | "wide";
  const E = "check/e4.ts" as const, L = "check/clock-list.ts" as const;
  const MUTATIONS: (Mutation & { gates: Gate[] })[] = [
    { name: "a start in the first segment only", file: E, from: "if (p === \"$s\") return isStart(j, true);", to: "if (p === \"$s\") return bdd.eq(placeSym(j, true).v, cstVec(0n, placeSym(j, true).v.length));", gates: ["G2", "directed"] },
    { name: "another step between two boundaries of one instant", file: E, from: "set = bdd.and(set, kept(started, j, () => isStart(j, false)));", to: "", gates: ["G2", "directed"] },
    { name: "no boundary step to the last unit", file: E, from: "cstVec(BigInt(list.count), x.v.length))));", to: "cstVec(BigInt(list.count - 1), x.v.length))));", gates: ["G2", "directed"] },
    { name: "two events in one step", file: E, from: "bdd.add(x.v, cstVec(1n, x.v.length))", to: "bdd.add(x.v, cstVec(2n, x.v.length))", gates: ["G2", "directed"] },
    { name: "the first search does not pass the time", file: E, from: "if (more !== 0 && timeless) yield own(", to: "if (timeless) { } else if (false as boolean) yield own(", gates: ["G2", "directed"] },
    { name: "the first search trusted at a failure's level", file: E, from: "if (failures.length && timeless) return null;", to: "", gates: ["G2", "directed"] },
    { name: "a window one unit longer above", file: E, from: "this.cst(BigInt(w.hi))", to: "this.cst(BigInt(w.hi) + 1n)", gates: ["G2", "directed"] },
    { name: "a window one unit longer below", file: E, from: "this.cst(BigInt(w.lo))", to: "this.cst(BigInt(w.lo) - 1n)", gates: ["G2", "directed"] },
    { name: "a window not looked at", file: E, from: "&& !this.sym.inWindow(m.a[k], f.type)", to: "&& false", gates: ["G2", "directed"] },
    { name: "now(D) of the other clock", file: E, from: "(y) => y.name === type)", to: "(y, i) => y.name === type || i === 0)", gates: ["G2", "directed"] },
    { name: "now(D) a unit late", file: E, from: "cs = row.map((p) => BigInt(p.c));", to: "cs = row.map((p) => BigInt(p.c) - 1n);", gates: ["G2", "directed"] },
    { name: "the start at the segment's end", file: E, from: "steps[1].act.type !== \"boundary\" ? 1 : 0", to: "steps[1].act.type !== \"boundary\" ? 0 : 0", gates: ["G2", "directed"] },
    { name: "the start two ms before the segment's end", file: E, from: "steps[1].act.type !== \"boundary\" ? 1 : 0", to: "steps[1].act.type !== \"boundary\" ? 2 : 0", gates: ["directed"] },
    { name: "a boundary left out of the trace", file: E, from: "return ms > 0 ? [", to: "return ms > 1 ? [", gates: ["G2", "directed"] },
    { name: "a proof without its range", file: E, from: "...(clocks ? { range: clocks.proofText() } : {}),", to: "", gates: ["directed"] },
    { name: "the budget of the list skipped", file: E, from: "if (long) return { ...long, ...ms() };", to: "", gates: ["budget"] },
    { name: "a boundary at the end of the first range", file: L, from: "if (end[i] >= clocks.span) break;", to: "if (end[i] > clocks.span || t[i] >= clocks.last[i]) break;", gates: ["G2", "directed", "list"] },
    { name: "two clocks at one instant in the other order", file: L, from: "if (end[k] < end[i]) i = k;", to: "if (end[k] <= end[i]) i = k;", gates: ["list"] },
    { name: "an empty unit an event of its own", file: L, from: "t[i] = to.unit;", to: "t[i] = t[i] + 1;", gates: ["check", "list"] },
    { name: "units kept in 32 bits", file: L, from: "units = cs.map(() => new Float64Array(most + 1));", to: "units = cs.map(() => new Int32Array(most + 1) as unknown as Float64Array);", gates: ["wide"] },
    { name: "a segment start inside a group", file: L, from: "at[p - 1] < at[p];", to: "at[p - 1] <= at[p];", gates: ["check", "list"] },
  ];
  const FARS = [{ k: "date", name: "M", g: MIN, a: Date.UTC(2000, 0, 1) - 730_119 * DAY, n: 3_652_059 * 1440, off: 0 }, { k: "date", name: "Q", g: 5 * MIN, a: Date.UTC(9000, 0, 1), n: 5, off: 0 }] as DateType[];
  const SEEDS = CLOCK_FOCI.length * 14;
  const programs = Array.from({ length: SEEDS }, (_, i) => generateClock(i + 1)).map((g) => ({ g, e2: check(g.service, g.component) }));
  await eachMutant(MUTATIONS, async (m, mutated, load) => {
    const make = m.file === L ? ((await load(L)) as { clockList: typeof clockList }).clockList : clockList;
    const fails: Record<Gate, () => string | null> = {
      G2: () => { const p = programs.find(({ g, e2 }) => compareE4(g.service, g.component, e2, mutated, !g.copies).bad); return p ? `random program ${p.g.seed}` : null; },
      directed: () => wrongOf(mutated, true)[0]?.replace(/: .*/s, "") ?? null,
      list: () => listBad(make, lists)?.replace(/:.*/s, "") ?? null,
      budget: () => budgetBad(mutated),
      wide: () => { try { make(new Clocks(FARS)); return null; } catch (e) { return /internal error/.test((e as Error).message) ? "its own check" : null; } },
      // a list made wrong is never used: its own check stops it
      check: () => { const w = listBad(make, lists); return w && /internal error: E4: the list of the clock of dates/.test(w) ? "its own check" : null; },
    };
    const got = (m as (typeof MUTATIONS)[number]).gates.map((x) => [x, fails[x]()] as const);
    line(got.every(([, w]) => w !== null), `mutation "${m.name}" fails ${got.map(([x, w]) => `${x} (${w ?? "NOT FOUND"})`).join(", ")}`);
  }, true);
}

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
