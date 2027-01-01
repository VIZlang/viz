// Engine E4 on the clock of dates (item 5 of 0.2, milestone M3; docs/design/item5-proof.md 3.4, Lemmas 9 and 10): the
// list of events against a walk of every instant, directed programs, wide ranges (gate G5) and the mutations of section 9
// on the clock, each of which must fail a gate. The random programs of gate G2 are run by
// test/differential/run-e4.ts --clock; here the ones that find a mutation, which is tried on these and no other. With
// --find, those programs are found again and printed, for a change of a generator.
//   tsx test/e4-clock.ts [--find]
import { type ClockList, clockList } from "../src/check/clock-list.js";
import { check, runComponent } from "../src/check/oracle.js";
import { Clocks } from "../src/lang/dates.js";
import { tzRelease } from "../src/lang/zones.js";
import { type E4Result, compareE4, showResult } from "./differential/compare-e4.js";
import { E2_CUTS, cutBad, cutText, cutsOfE2, generateCuts } from "./differential/generate-cuts.js";
import { CLOCK_FOCI, generateClock } from "./differential/generate-clock.js";
import { rng } from "./differential/generate-timed.js";
import { generateZones } from "./differential/generate-zones.js";
import { type DateType, refEvents } from "./differential/reference.js";
import { type FoundBy, type Mutation, type MutantGate, eachMutant, foundBy } from "./mutant.js";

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
const svc = (types: string, req: string, more: { ok?: string; props?: string; zone?: true; initial?: string; external?: string; backend?: string } = {}) => `${types}${more.backend ? `contract B {
  message Ask
  message Yes(${more.backend})
  queue 1
  protocol { initial R  R ? Ask -> A  A ! Yes -> R }
}
` : ""}contract C {
  message Req(${req})
  message Ok${more.ok ? `(${more.ok})` : ""}
  message Err
  queue 1
  protocol { initial ${more.initial ?? "I"}  I ? Req -> W  W ! Ok -> I  W ! Err -> I }
}
service S {
${more.zone ? `  tz ${tzRelease()}\n` : ""}  provides cli: C
${more.backend ? "  requires be: B\n" : ""}${more.external ? `  external ${more.external}: bool\n` : ""}  property safe: ${more.props ?? "never cli!Err"}
}
`;
const comp = (vars: string, body: string, params = "d", more = "") => `component I for S {\n${vars ? `  var ${vars.split("; ").join("\n  var ")}\n` : ""}  on cli?Req(${params}) { ${body} }\n${more}}\n`;
/** a call that a run cannot list: 13 results of an external */
const MANY = "if ok() { } ".repeat(13), OK = { external: "ok()" };
const trap = (cond: string, stores = "") => `if ${cond} { send cli!Err } else { ${stores}  send cli!Ok }`;
const DAYS = "type Day = date 1d in @2027-01-29 .. @2027-02-02 zone +00:00\n", HALVES = "type H = date 12h in @2027-01-30T00:00 .. @2027-02-05T12:00 zone +00:00\n";
const PARIS = "type P = date 1h in @2027-03-28T00:00 .. @2027-03-28T05:00 zone Europe/Paris\n", ONE = "type Day = date 1d in @2027-01-29 .. @2027-01-29 zone +00:00\n";
const FAR = "type M = date 1min in @0001-01-01T00:00 .. @9999-12-31T23:59 zone +00:00\ntype Q = date 5min in @9000-01-01T00:00 .. @9000-01-01T00:20 zone +00:00\n";
const THIRTY = "type M = date 1min in @2000-01-01T00:00 .. @2029-12-31T23:59 zone +00:00\ntype N = int[0..1]\n";
const unlisted = (one: string) => `if m == none { m = @2000-01-01T00:00  send cli!Ok } else { if n == 1 { ${one} } else { if ok() { if month_start(m) == m { }  send cli!Ok } else { ${MANY} send cli!Ok } } }`;
const DAY_CUT = comp("a: Min", `if d < now(Min) { send cli!Err } else { a = now(Min)  if d == now(Min) { send cli!Ok } else { ${MANY} send cli!Ok } }`);
const wideMin = (zone: string) => `type Min = date 1min in @2027-01-01T00:00 .. @2036-12-31T23:59 zone ${zone}\n`;

interface Directed { name: string; svc: string; comp: string; want: string; start?: string; range?: true;
  /** E2 finds no other counterexample: E4's is the same, step by step */
  same?: true;
  /** E2 is inconclusive on it with WIDE states: only the replay is compared */
  wide?: true;
  /** the external whose call is the cut that E4 names, and the port of the message if it is not the client's */
  cut?: string; port?: string }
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
  // failures of a state: the one before the run starts, which has no action, and later ones
  { name: "a deadlock before the run starts", svc: svc(DAYS, "d: Day", { initial: "W" }), comp: comp("", trap("d == now(Day)")), want: "violation deadlock in 1 steps", start: "@2027-01-29T00:00:00.000", same: true },
  { name: "a deadlock before the run starts, in a named zone", svc: svc(PARIS, "d: P[0..1]", { zone: true, initial: "W" }), comp: comp("", trap("d == now(P)")), want: "violation deadlock in 1 steps", start: "@2027-03-28T00:00:00.000+01:00", same: true },
  { name: "a deadlock in the first state", svc: svc(DAYS, "d: Day"), comp: comp("", "if now(Day) == @2027-01-31 { } else { send cli!Ok }"), want: "violation deadlock in 3 steps", same: true },
  { name: "a deadlock two units later", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "if a != none and now(Day) - a == 2 { } else { a = now(Day)  send cli!Ok }"), want: "violation deadlock in 8 steps" },
  { name: "an obligation two units later", svc: svc(DAYS, "d: Day", { props: "after cli?Req respond cli!Ok" }), comp: comp("a: Day", trap("a != none and now(Day) - a == 2", "a = now(Day)")), want: "violation obligation/safe" },
  // forms beside the clock
  { name: "negative integers, a failure", svc: svc(`${DAYS}type N = int[-2..0]\n`, "d: Day, n: N"), comp: comp("a: Day", trap("a != none and now(Day) - a == 2 and n == -2", "a = now(Day)"), "d, n"), want: "violation property/safe in 8 steps" },
  { name: "negative integers, a proof", svc: svc(`${DAYS}type N = int[-2..0]\n`, "d: Day[0..1], n: N"), comp: comp("a: Day; m: N = 0", trap("a != none and now(Day) < a or d < now(Day) or m < -2", "a = now(Day)  m = n"), "d, n"), want: "proved", range: true },
  { name: "a second window, a proof", svc: svc(DAYS, "d: Day[0..1], e: Day[-1..0]"), comp: comp("", trap("e > now(Day) or e > d"), "d, e"), want: "proved", range: true },
  { name: "a second window, a failure", svc: svc(DAYS, "d: Day[0..1], e: Day[-1..0]"), comp: comp("", trap("e < now(Day) and d > now(Day)"), "d, e"), want: "violation property/safe in 3 steps", same: true },
  { name: "a window on a requires port that keeps an answer waiting", svc: svc(DAYS, "d: Day", { backend: "r: Day[0..1]" }), comp: comp("", "send be!Ask", "d", "  on be?Yes(r) { send cli!Ok }\n"), want: "violation deadlock" },
  { name: "a failure beyond a window on a requires port", svc: svc(DAYS, "d: Day", { backend: "r: Day[0..1]" }), comp: comp("a: Day", "a = now(Day)  send be!Ask", "d", `  on be?Yes(r) { ${trap("r - a == 3")} }\n`), want: "violation deadlock" },
  { name: "a window on a requires port that admits every answer", svc: svc(ONE.replace("29 zone", "31 zone"), "d: Day", { backend: "r: Day[-2..2]" }), comp: comp("a: Day", "a = now(Day)  send be!Ask", "d", `  on be?Yes(r) { ${trap("r > now(Day) + 2 or now(Day) < a")} }\n`), want: "proved", range: true },
  { name: "now(D) as the argument of an external: 2^53 at the last unit", svc: svc(DAYS, "d: Day", { external: "chk(x: Day)" }), comp: comp("", `if chk(now(Day) + ${Number.MAX_SAFE_INTEGER - 3}) { }  send cli!Ok`), want: "violation runtime_error in 3 steps", start: "@2027-02-02T23:59:59.999", same: true },
  { name: "an external asked before now(D) is compared", svc: svc(DAYS, "d: Day", { external: "chk(x: Day)" }), comp: comp("a: Day", `if chk(now(Day)) { ${trap("a != none and now(Day) - a == 1", "a = now(Day)")} } else { send cli!Ok }`), want: "violation property/safe in 7 steps" },
  // a cut is of one action at one state (rule 5.3): the states of other units go on
  { name: "a cut in the later units, a failure in the first ones", svc: svc(DAYS, "d: Day", OK), comp: comp("", `if now(Day) > @2027-01-30 { ${MANY} send cli!Ok } else { send cli!Err }`), want: "violation property/safe in 3 steps" },
  { name: "a cut in the first units, a failure in the later ones", svc: svc(DAYS, "d: Day", OK), comp: comp("", `if now(Day) <= @2027-01-30 { ${MANY} send cli!Ok } else { send cli!Err }`), want: "violation property/safe in 3 steps" },
  { name: "a failure one unit later, a cut two units later", svc: svc(DAYS, "d: Day", OK), comp: comp("a: Day", `if a == none { a = now(Day)  send cli!Ok } else { if now(Day) - a > 1 { ${MANY} send cli!Ok } else { ${trap("now(Day) - a == 1")} } }`), want: "violation property/safe in 7 steps" },
  { name: "two cuts, one unit later and two units later: the first of the search by levels", svc: svc(DAYS, "d: Day", { external: "ok(): bool\n  external ko()" }), comp: comp("a: Day", `if a == none { a = now(Day)  send cli!Ok } else { if now(Day) - a == 2 { ${MANY.replaceAll("ok", "ko")} send cli!Ok } else { if now(Day) - a == 1 { ${MANY} send cli!Ok } else { send cli!Ok } } }`), want: "inconclusive", cut: "ok" },
  { name: "a cut of the backend's answer", svc: svc(DAYS, "d: Day", { ...OK, backend: "r: Day" }), comp: comp("a: Day", "a = now(Day)  send be!Ask", "d", `  on be?Yes(r) { ${MANY} send cli!Ok }\n`), want: "inconclusive", cut: "ok", port: "be" },
  // a run that the search does not list is not taken: its table would pass the budget of the calendar's calls
  { name: "a calendar table that only a run after a cut reads, and a failure", svc: svc(THIRTY, "n: N", OK), comp: comp("m: M", unlisted("send cli!Err"), "n"), want: "violation property/safe in 6 steps" },
  { name: "a calendar table that only a run after a cut reads", svc: svc(THIRTY, "n: N", OK), comp: comp("m: M", unlisted("send cli!Ok"), "n"), want: "inconclusive", cut: "ok" },
  // gate G5: ranges that E2 does not finish
  { name: "a day of minutes with a cut", svc: svc("type Min = date 1min in @2027-01-01T00:00 .. @2027-01-01T23:59 zone +00:00\n", "d: Min[0..60]", OK), comp: DAY_CUT, want: "inconclusive", cut: "ok", wide: true },
  { name: "ten years of minutes: a window, a running time and the start of a month", svc: svc(wideMin("+00:00"), "d: Min[0..60]"), comp: comp("a: Min", trap("d < now(Min) or d - now(Min) > 60 or a != none and now(Min) < a or month_start(d) > d", "a = now(Min)")), want: "proved", range: true, wide: true },
  { name: "ten years of minutes in Paris: the last minute", svc: svc(wideMin("Europe/Paris"), "d: Min[0..60]", { zone: true }), comp: comp("", trap("now(Min) == @2036-12-31T23:59 and d == now(Min)")), want: "violation property/safe in 3 steps", start: "@2036-12-31T23:59:59.999+01:00", wide: true },
  { name: "a year of hours and days", svc: svc("type H = date 1h in @2027-01-01T00:00 .. @2027-12-31T23:00 zone +00:00\ntype Day = date 1d in @2027-01-01 .. @2027-12-31 zone +00:00\n", "d: H[0..24]"), comp: comp("a: Day", trap("a != none and now(Day) < a or now(H) - day_start(now(H)) > 23", "a = now(Day)")), want: "proved", range: true, wide: true },
];
const RANGE = /^runs inside /, WIDE = 20_000;
const directedBad = (d: Directed, e4: E4Result, e2: E4Result | null): string | null => {
  if (!showResult(e4).startsWith(d.want)) return `E4 ${showResult(e4)}${e4.result === "inconclusive" ? `: ${e4.reason}` : ""}, expected ${d.want}`;
  if (d.cut && !(e4.result === "inconclusive" && e4.code === "limit.external_calls" && e4.cut === cutText(d.cut, d.port))) return `it names the cut ${(e4 as { cut?: string }).cut}, expected ${cutText(d.cut, d.port)}`;
  const start = e4.result === "violation" ? (e4.steps[0] as { start?: string }).start : undefined;
  if (d.start && start !== d.start) return `it starts at ${start}, expected ${d.start}`;
  const range = (r: E4Result) => (r as { range?: string }).range;
  if (d.range && !(RANGE.test(range(e4) ?? "") && (!e2 || range(e4) === range(e2)))) return `the range of the proof is ${range(e4)}`;
  if (d.same && !(e2?.result === "violation" && e4.result === "violation" && JSON.stringify(e2.steps) === JSON.stringify(e4.steps))) return "the counterexample is not E2's";
  if (e4.result === "violation" && d.wide) { const r = runComponent(d.svc, d.comp, { trace: e4.steps }); if (r.result !== "violation" || JSON.stringify(r.steps) !== JSON.stringify(e4.steps)) return "viz run does not reproduce it"; }
  return null;
};
const CUTS: { g: ReturnType<typeof generateCuts>; e2: E4Result; cuts: string[]; levels: E4Result }[] = [];
/** the result and the cuts of the default engine on a directed program, null for a wide one */
let e2s: (ReturnType<typeof cutsOfE2> | null)[] = [];
await eachMutant([E2_CUTS], (_m, told) => {
  e2s = DIRECTED.map((d) => (d.wide ? null : cutsOfE2(told, d.svc, d.comp)));
  // `levels`, below: what E4's search by levels gives alone
  for (let seed = 1; seed <= 60; seed++) { const g = generateCuts(seed, true), x = cutsOfE2(told, g.service, g.component); CUTS.push({ g, ...x, levels: x.e2 }); }
}, true);
const COND = "if (timeless && (failures.length || cutRuns.size > 1)) return null;";
await eachMutant([{ name: "no first search", file: "check/e4.ts", from: COND, to: "if (timeless) return null;" }], (_m, alone) => { for (const x of CUTS) x.levels = alone(x.g.service, x.g.component, { engine: "bdd" }); }, true);
/** a row marked wide that E2 decides would be compared with nothing */
const decided = DIRECTED.filter((d) => d.wide && check(d.svc, d.comp, { maxStates: WIDE }).result !== "inconclusive").map((d) => d.name);
/** what a checker's E4 says wrong of a directed program */
const rowBad = (checker: typeof check, i: number): string | null => {
  const d = DIRECTED[i], e2 = e2s[i]?.e2 ?? null;
  try {
    const c = e2 && compareE4(d.svc, d.comp, e2, checker);
    return (c && (d.cut ? cutBad(c, e2, e2s[i]!.cuts) : c.bad?.why)) ?? directedBad(d, c?.e4 ?? checker(d.svc, d.comp, { engine: "bdd" }), e2);
  } catch (e) { return (e as Error).message; }
};
console.log("[directed programs, and wide ranges: G5]");
{
  line(!decided.length, decided.length ? `the default engine decides ${decided.join("; ")}: compare it` : `the wide ranges: the default engine is inconclusive at ${WIDE} states`);
  for (const [i, d] of DIRECTED.entries()) { const why = rowBad(check, i); line(!why, `${d.name}: ${why ?? `${d.want}${d.wide ? "" : ", as E2"}`}`); }
}
/** the budget of the list, which is the default search's */
const budgetBad = (checker: typeof check, clocks: typeof Clocks = Clocks): string | null => {
  // a list is made by the steps from one unit to the next
  const next = clocks.prototype.next;
  let steps = 0;
  clocks.prototype.next = function (i, t) { steps++; return next.call(this, i, t); };
  const s = svc(DAYS, "d: Day"), c = comp("", trap("now(Day) > @2027-02-02")), most = new Clocks([{ k: "date", name: "Day", g: DAY, a: Date.UTC(2027, 0, 29), n: 5, off: 0 } as DateType]).maxSegments();
  const e4 = checker(s, c, { engine: "bdd", maxStates: most - 1 }), made = steps;
  clocks.prototype.next = next;
  const e2 = check(s, c, { maxStates: most - 1 }), fits = checker(s, c, { engine: "bdd", maxStates: most });
  if (fits.result !== "proved") return `${most} stretches of ${most}: ${showResult(fits)}`;
  if (made) return `${most} stretches of ${most - 1}: ${made} units of the list were made first`;
  return e4.result === "inconclusive" && e2.result === "inconclusive" && e4.code === "limit.date_stretches" && e4.reason === e2.reason ? null : `${most} stretches of ${most - 1}: ${showResult(e4)}`;
};
{ const bad = budgetBad(check); line(!bad, bad ?? "more stretches than the state budget: E2's limit, before the list is made"); }

/** Limits that the first search meets and the search by levels does not: the result is that of the levels (Lemma 10) */
const limitsBad = (checker: typeof check): string | null => {
  // an enum kept only four days later: 86 skeletons with the levels up to the failure, more with every day at once
  const ks = Array.from({ length: 12 }, (_, i) => `k${i}`).join(", ");
  const s = svc(`${DAYS}type K = enum { ${ks} }\ntype N = enum { zero, one, two }\n`, "d: Day, k: K");
  const c = comp("a: Day; c: N = zero; s: K = k0", "if c == two { send cli!Err } else { if c == one { c = two } else { c = one }  if a != none and now(Day) - a == 4 { s = k }  if a == none { a = now(Day) }  send cli!Ok }", "d, k");
  for (const maxStates of [92, 200]) { const r = checker(s, c, { engine: "bdd", maxStates }); if (showResult(r) !== "violation property/safe in 9 steps") return `${maxStates} skeletons: ${showResult(r)}`; }
  const few = checker(s, c, { engine: "bdd", maxStates: 40 });
  if (few.result !== "inconclusive" || few.code !== "limit.state_budget") return `40 skeletons: ${showResult(few)}`;
  // dates that are related only forty days later
  const s2 = svc("type Day = date 1d in @2027-01-01 .. @2027-03-31 zone +00:00\ntype N = enum { zero, one, two }\n", "d: Day");
  const c2 = comp("a: Day; b: Day; e: Day; c: N = zero", `if a == none { a = now(Day)  send cli!Ok } else { if now(Day) - a >= 40 { if weekday(d) == weekday(now(Day)) { b = d } else { e = month_start(d) }  send cli!Ok } else { ${trap("now(Day) - a == 1 and c == two", "if c == zero { c = one } else { c = two }")} } }`);
  const r = checker(s2, c2, { engine: "bdd", e4MaxNodes: 50_000 });
  if (showResult(r) !== "violation property/safe in 13 steps") return `50,000 nodes: ${showResult(r)}`;
  // and the other way round: a cut that the first search meets is the result, and the search by levels passes the nodes
  const s3 = svc("type Min = date 1min in @2027-01-01T00:00 .. @2027-01-01T23:59 zone +00:00\n", "d: Min[0..60]", OK), r3 = checker(s3, DAY_CUT, { engine: "bdd", e4MaxNodes: 100_000 });
  return r3.result === "inconclusive" && r3.cut === cutText("ok") ? null : `a cut, 100,000 nodes: ${showResult(r3)}${r3.result === "inconclusive" ? `, ${r3.code}` : ""}`;
};
{ const bad = limitsBad(check); line(!bad, bad ?? "a limit that only the first search meets, on the skeletons or the nodes: the result of the search by levels; a cut and no failure: its own result"); }
/** The calendar tables: each built once in a check, and charged to the budget of each search */
const tablesBad = (checker: typeof check): string | null => {
  const s = svc("type M = date 1h in @2027-01-01T00:00 .. @2027-01-20T23:00 zone +00:00\n", "d: M[0..0]"), real = globalThis.Date;
  /** the dates made by a check: a calendar function makes some at each call */
  const dates = (cond: string, want: string): number => {
    let n = 0;
    globalThis.Date = class extends real { constructor(...a: []) { super(...a); n++; } } as DateConstructor;
    try { const r = checker(s, comp("", trap(cond)), { engine: "bdd", maxStates: 600 }); if (!showResult(r).startsWith(want)) throw new Error(`${cond}: ${showResult(r)}`); } finally { globalThis.Date = real; }
    return n;
  };
  try {
    const one = dates("month_start(now(M)) == @2027-01-01T01:00", "proved"), two = dates("month_start(now(M)) == @2027-01-01T00:00", "violation");
    if (one < 480 || two > 1.5 * one) return `a proof makes ${one} dates, and a violation by the same table ${two}`;
  } catch (e) { return (e as Error).message; }
  const both = checker(s, comp("", trap("month_start(now(M)) == @2027-01-01T01:00 or day_start(now(M)) == @2027-01-01T01:00")), { engine: "bdd", maxStates: 700 });
  if (!(both.result === "inconclusive" && both.code === "limit.e4_calendar_calls" && both.reason.includes("to 960,"))) return `two tables of 480 calls and a budget of 700: ${showResult(both)}`;
  // one of the two tables is read only by a run after a cut, which the search does not list
  const s2 = svc("type M = date 1h in @2027-01-01T00:00 .. @2027-01-20T23:00 zone +00:00\ntype N = int[0..1]\n", "n: N", OK);
  const cut = checker(s2, comp("m: M", `if m == none { m = @2027-01-01T00:00  send cli!Ok } else { if n == 0 { if ok() { if month_start(m) == m { }  send cli!Ok } else { ${MANY} send cli!Ok } } else { if day_start(m) == m { }  send cli!Ok } }`, "n"), { engine: "bdd", maxStates: 700 });
  // two tables beyond the budget and no cut: the one read first, true before false
  const over = checker(s2, comp("m: M", "if m == none { m = @2027-01-01T00:00  send cli!Ok } else { if ok() { if month_start(m) == m { } } else { if day_start(m) == m { } }  send cli!Ok }", "n"), { engine: "bdd", maxStates: 300 });
  if (!(over.result === "inconclusive" && over.reason.includes("'month_start'"))) return `two tables beyond the budget: ${showResult(over)}, ${(over as { reason?: string }).reason}`;
  // both are read by listed runs, and the first of them also by a listing that is dropped: it is charged again
  const again = checker(svc("type M = date 1h in @2027-01-01T00:00 .. @2027-01-20T23:00 zone +00:00\ntype N = int[0..1]\ntype F = enum { x, y }\n", "d: M, n: N", OK),
    comp("f: F = x", `if f == x { f = y  if n == 0 { if month_start(d) == d { } } else { ${MANY} }  send cli!Ok } else { if day_start(d) == d { }  send cli!Ok }`, "d, n"), { engine: "bdd", maxStates: 700 });
  if (!(again.result === "inconclusive" && again.code === "limit.e4_calendar_calls" && again.reason.includes("to 960,"))) return `a table read again after a dropped listing, and a budget of 700: ${showResult(again)}, ${(again as { code?: string }).code}`;
  // beyond the budget in a listed run, and in one that comes after a cut: the first is the reason
  const which = checker(s2, comp("m: M", `if m == none { m = @2027-01-01T00:00  send cli!Ok } else { if ok() { if ok() { if month_start(m) == m { } } else { ${MANY} } } else { if day_start(m) == m { } }  send cli!Ok }`, "n"), { engine: "bdd", maxStates: 300 });
  if (!(which.result === "inconclusive" && which.reason.includes("'day_start'"))) return `a listed run and one after a cut beyond the budget: ${showResult(which)}, ${(which as { reason?: string }).reason}`;
  // two listed runs beyond the budget and then a cut, and a listed run beyond it, a cut and a run beyond the nodes: the first limit
  const first = checker(s2, comp("m: M", `if m == none { m = @2027-01-01T00:00  send cli!Ok } else { if ok() { if ok() { ${MANY} } else { if month_start(m) == m { } } } else { if day_start(m) == m { } }  send cli!Ok }`, "n"), { engine: "bdd", maxStates: 300 });
  if (!(first.result === "inconclusive" && first.reason.includes("'day_start'"))) return `two listed runs beyond the budget, before a cut: ${showResult(first)}, ${(first as { reason?: string }).reason}`;
  const s3 = svc("type M = date 1h in @2027-01-01T00:00 .. @2027-01-20T23:00 zone +00:00\ntype W = int[0..1099511627775]\ntype Q = int[0..1023]\n", "d: M, n: Q, p: W", OK);
  const nodes = comp("t: W = 0", `if d == d { }  if n == 0 { }  if ok() { if ok() { t = n  ${"t = t + t  ".repeat(10)}if t == p { } } else { if n == 0 { ${MANY} } } } else { if month_start(d) == d { } }  send cli!Ok`, "d, n, p");
  const [calls, sets] = [300, 10_000].map((maxStates) => checker(s3, nodes, { engine: "bdd", maxStates, e4MaxNodes: 20_000 }) as { code?: string });
  if (calls.code !== "limit.e4_calendar_calls" || sets.code !== "limit.e4_resources") return `the calls and then the nodes: ${calls.code}, and with calls enough ${sets.code}`;
  return cut.result === "inconclusive" && cut.cut === cutText("ok") ? null : `a table of 480 calls, one that no listed run reads and a budget of 700: ${showResult(cut)}, ${(cut as { code?: string }).code}`;
};
/** the calls of the calendar's functions counted, one for each point of a table */
const COUNT: [string, string, "check/calendar-table.ts"] = ["out.push(outcomeOf(name, spec, x, n));", "{ (globalThis as { calls?: number }).calls!++; out.push(outcomeOf(name, spec, x, n)); }", "check/calendar-table.ts"];
/** The calls that a search makes are at most twice the budget, and a check has one search, or two with a clock (3.3): a
 *  table for each value of a duration, 480 calls, read only by a run that comes after a cut, or by every run of a later
 *  action too. `counted`: a checker with COUNT. */
const callsBad = (counted: typeof check): string | null => {
  const g = globalThis as { calls?: number }, B = 1000, H = "type M = date 1h in @2027-01-01T00:00 .. @2027-01-20T23:00 zone +00:00\n";
  for (const K of [4, 40]) {
    const s = svc(`${H}type G = duration { ${Array.from({ length: K }, (_, i) => `${i + 1}h`).join(", ")} }\n`, "d: M, g: G", OK);
    g.calls = 0;
    const r = counted(s, comp("", `if ok() { if month_start(d + g) == d { }  send cli!Ok } else { ${MANY} send cli!Ok }`, "d, g"), { engine: "bdd", maxStates: B }), made = g.calls;
    if (r.result !== "inconclusive" || r.cut !== cutText("ok")) return `${K} tables that no listed run reads: ${showResult(r)}`;
    if (made < 480 || made > 2 * B) return `${K} tables that no listed run reads: ${made} calls, for a budget of ${B}`;
  }
  // one table dropped, then two of one listing, then two that listed runs read
  const F = `${H}type K = enum { a, b, c }\ntype F = enum { x, y }\n`, at = (h: number) => `if month_start(d + ${h}h) == d { }`;
  g.calls = 0;
  const several = counted(svc(F, "d: M, k: K", OK), comp("f: F = x", `if f == x { f = y  if k == a { if ok() { ${at(1)} } else { ${MANY} } }  if k == b { if ok() { ${at(2)} ${at(3)} } else { ${MANY} } }  send cli!Ok } else { ${at(4)} ${at(5)} send cli!Ok }`, "d, k"), { engine: "bdd", maxStates: B });
  if (several.result !== "inconclusive" || several.cut !== cutText("ok") || g.calls > 2 * B) return `a listing that builds two tables: ${showResult(several)}, ${g.calls} calls, for a budget of ${B}`;
  // with a clock, two cuts, so two searches: forty tables that no listed run reads
  const WEEK = "type Day = date 1d in @2027-01-29 .. @2027-02-04 zone +00:00\n", KO = MANY.replaceAll("ok", "ko"), TWO = { external: "ko(): bool\n  external ok()" };
  g.calls = 0;
  const forty = counted(svc(`${WEEK}${H}type G = duration { ${Array.from({ length: 40 }, (_, i) => `${i + 1}h`).join(", ")} }\n`, "d: M, g: G", TWO),
    comp("a: Day", `if a == none { a = now(Day) } else { if ok() { if month_start(d + g) == d { } } else { if now(Day) - a == 2 { ${KO} } else { ${MANY} } } }  send cli!Ok`, "d, g"), { engine: "bdd", maxStates: B });
  if (forty.result !== "inconclusive" || forty.cut !== cutText("ok") || g.calls < 480 || g.calls > 4 * B) return `40 tables that no listed run reads, with a clock: ${showResult(forty)}, ${g.calls} calls, for a budget of ${B}`;
  // each search drops tables of its own, the two days' order not being the same in both: more than twice the budget
  const drop = (k: string, h: number, many: string) => `if k == ${k} { if ok() { ${at(h)} } else { ${many} } }`;
  g.calls = 0;
  const both = counted(svc(`${WEEK}${H}type K = enum { p, q, r, s }\ntype F = enum { x, y, z }\n`, "d: M, k: K", TWO),
    comp("a: Day; f: F = x", `if f == x { f = y  a = now(Day) } else { if f == y { f = z  if now(Day) - a == 2 { ${drop("p", 1, MANY)} ${drop("q", 2, MANY)} } else { if now(Day) - a == 1 { ${drop("r", 3, KO)} ${drop("s", 4, KO)} } } } else { if month_start(d) == d { }  if day_start(d) == d { } } }  send cli!Ok`, "d, k"), { engine: "bdd", maxStates: B });
  if (both.result !== "inconclusive" || both.cut !== cutText("ko") || g.calls <= 2 * B || g.calls > 4 * B) return `two searches that drop other tables: ${showResult(both)}, ${both.result === "inconclusive" ? both.cut : ""}, ${g.calls} calls, for a budget of ${B}`;
  // past the budget of the dropped listings, an action with no cut: its runs in the order they always had, and its tables charged
  const s = svc(`${H}type N = int[0..1]\ntype K = enum { a, b, c }\n`, "d: M, k: K", OK);
  const body = (t: string) => `if k == a { if ok() { if month_start(d) == d { } } else { ${MANY} }  send cli!Ok } else { if k == b { if ok() { if day_start(d) == d { } } else { ${MANY} }  send cli!Ok } else { ${t} } }`;
  const late = comp("", body("if ok() { if weekday(d) == 0 { }  send cli!Err } else { send cli!Err }"), "d, k"), first = counted(s, late, { engine: "bdd", maxStates: B }), wide = counted(s, late, { engine: "bdd" });
  if (first.result !== "violation" || JSON.stringify(first) !== JSON.stringify(wide)) return `a listing given up, and no cut: ${showResult(first)}, and with the default budget ${showResult(wide)}, or another counterexample`;
  const over = counted(s, comp("", body("if weekday(d) == 0 { }  if month_start(d) == d { }  if day_start(d) == d { }  send cli!Ok"), "d, k"), { engine: "bdd", maxStates: B });
  return over.result === "inconclusive" && over.code === "limit.e4_calendar_calls" && over.reason.includes("to 1440,") ? null : `a listing given up, and tables beyond the budget: ${showResult(over)}, ${(over as { reason?: string }).reason}`;
};
await eachMutant([{ name: "the calls counted", file: COUNT[2], from: COUNT[0], to: COUNT[1] }], (_m, counted) => { const bad = callsBad(counted); line(!bad, bad ?? "the calls a search makes are at most twice the budget, with the tables of the runs that no state lists; a check with a clock, at most four times"); }, true);
{ const bad = tablesBad(check); line(!bad, bad ?? "a table is built once for both searches, and charged to each, but not when no listed run reads it"); }
/** as E2, and as E4's search by levels alone, the count of skeletons included (Lemma 10) */
const cutsBad = (checker: typeof check, n: number): string | null => {
  const { g, e2, cuts, levels } = CUTS[n - 1], c = compareE4(g.service, g.component, e2, checker);
  const text = (r: E4Result | undefined) => JSON.stringify({ ...r, transitions: 0 });
  return cutBad(c, e2, cuts) ?? (text(c.e4) === text(levels) ? null : `the search by levels alone gives ${text(levels).slice(0, 200)}, and E4 ${text(c.e4).slice(0, 200)}`);
};
{
  const bad = CUTS.map(({ g }) => { const why = cutsBad(check, g.seed); return why && `random program ${g.seed}: ${why}`; }).find((x) => x), kinds = (k: string) => CUTS.filter((x) => x.e2.result === k).length;
  line(!bad && kinds("violation") > 10 && kinds("inconclusive") > 10, bad ?? `${CUTS.length} random programs with runs of more than 12 results: ${kinds("violation")} violations and ${kinds("inconclusive")} cuts, as E2`);
}

/** the checker with a place for a fault in the first search and one in the handlers: a RangeError of JavaScript's, whose
 *  text the test gives */
const FIRST = "const r = searchBdd(service, impl, opts, t0, maxStates, { states: 0 }, list, tables);", HANDLER = "this.exec(h.body, st, env, sends, choose);\n    } catch";
const fault = (where: string) => `{ const x = (globalThis as { e4Fault?: Record<string, string> }).e4Fault?.${where}; if (x) throw new RangeError(x); }\n      `;
const FAULTS: [string, string][] = [[FIRST, fault("first") + FIRST], [HANDLER, fault("handler") + HANDLER]];
const OVERFLOW = "Maximum call stack size exceeded", FULL = [OVERFLOW, "Map maximum size exceeded", "Invalid array length", "Array buffer allocation failed"];
const withFault = <T>(f: { first?: string; handler?: string }, run: () => T): T => { const g = globalThis as { e4Fault?: typeof f }; g.e4Fault = f; try { return run(); } finally { delete g.e4Fault; } };
/** a limit of JavaScript's in the first search leaves the result to the search by levels; in a handler it is a limit of
 *  E4, never a verdict; and another error is not taken for a limit */
const faultsBad = (checker: typeof check): string | null => {
  const s = svc(DAYS, "d: Day"), c = comp("", trap("now(Day) > @2027-02-02")), run = () => { try { return checker(s, c, { engine: "bdd" }); } catch (e) { return `throws ${(e as Error).message}`; } };
  const say = (r: ReturnType<typeof run>) => (typeof r === "string" ? r : r.result === "inconclusive" ? `${r.code}: ${r.reason}` : r.result);
  for (const text of FULL) {
    const first = withFault({ first: text }, run), handler = say(withFault({ handler: text }, run));
    if (say(first) !== "proved") return `"${text}" in the first search: ${say(first)}`;
    if (!handler.startsWith("limit.e4_resources: ") || !handler.includes(text)) return `"${text}" in a handler: ${handler}`;
  }
  const other = "toFixed() digits argument must be between 0 and 100";
  for (const where of ["first", "handler"]) { const r = say(withFault({ [where]: other }, run)); if (r !== `throws ${other}`) return `another RangeError (${where}): ${r}`; }
  return null;
};
await eachMutant([{ name: "a place for faults", file: "check/e4.ts", from: FAULTS[0][0], to: FAULTS[0][1], also: FAULTS.slice(1) }], (_m, faulty) => {
  const why = withFault({ first: OVERFLOW }, () => DIRECTED.map((d, i) => (d.wide ? null : rowBad(faulty, i))).find((x) => x)) ?? null, bad = faultsBad(faulty);
  line(!why, why ?? "a stack overflow in the first search: the directed programs have the results of the search by levels");
  line(!bad, bad ?? "the stack, a map, an array or the memory full: a limit, in the first search and in a handler; another error is not");
}, true);

console.log("[the mutations of section 9 on the clock of dates]");
{
  type Gate = "G2" | "directed" | "list" | "budget" | "check" | "wide" | "limits" | "tables" | "calls" | "cuts" | "faults";
  const E = "check/e4.ts" as const, L = "check/clock-list.ts" as const;
  const BOUND = "if (this.tried !== null && !this.idle.has(key)) {", TABLES = "  const calendar = new CalendarTables(maxStates, tables);";
  const FREE: [string, string] = ["  private tried: bigint | null = null;\n", "  private tried: bigint | null = null;\n  free = false;\n"];
  const MUTATIONS: (Mutation & { by: FoundBy<Gate> })[] = [
    { name: "a start in the first segment only", file: E, from: "if (p === \"$s\") return isStart(j, true);", to: "if (p === \"$s\") return bdd.eq(placeSym(j, true).v, cstVec(0n, placeSym(j, true).v.length));", by: { G2: [18], directed: ["a deadlock in the first state"] } },
    { name: "another step between two boundaries of one instant", file: E, from: "set = bdd.and(set, kept(started, j, () => isStart(j, false)));", to: "", by: { G2: [43], directed: ["no step between two boundaries of one instant"] } },
    { name: "no boundary step to the last unit", file: E, from: "cstVec(BigInt(list.count), x.v.length))));", to: "cstVec(BigInt(list.count - 1), x.v.length))));", by: { G2: [17], directed: ["four units later"] } },
    { name: "two events in one step", file: E, from: "bdd.add(x.v, cstVec(1n, x.v.length))", to: "bdd.add(x.v, cstVec(2n, x.v.length))", by: { G2: [17], directed: ["one step past the hour that is never shown"] } },
    { name: "the first search does not pass the time", file: E, from: "if (more !== 0 && timeless) yield own(", to: "if (timeless) { } else if (false as boolean) yield own(", by: { G2: [43], directed: ["an obligation two units later"] } },
    { name: "the first search trusted at a failure's level", file: E, from: COND, to: "if (timeless && cutRuns.size > 1) return null;", by: { G2: [43], directed: ["four units later"] } },
    { name: "a window one unit longer above", file: E, from: "this.cst(BigInt(w.hi))", to: "this.cst(BigInt(w.hi) + 1n)", by: { G2: [27], directed: ["both ends of a window"] } },
    { name: "a window one unit longer below", file: E, from: "this.cst(BigInt(w.lo))", to: "this.cst(BigInt(w.lo) - 1n)", by: { G2: [33], directed: ["both ends of a window"] } },
    { name: "a window not looked at", file: E, from: "&& !this.sym.inWindow(m.a[k], f.type)", to: "&& false", by: { G2: [27], directed: ["a window on a requires port that keeps an answer waiting"] } },
    { name: "now(D) of the other clock", file: E, from: "(y) => y.name === type)", to: "(y, i) => y.name === type || i === 0)", by: { G2: [30], directed: ["nothing at the end of the first range that ends, the longer clock first"] } },
    { name: "now(D) a unit late", file: E, from: "cs = row.map((p) => BigInt(p.c));", to: "cs = row.map((p) => BigInt(p.c) - 1n);", by: { G2: [3], directed: ["a range of one unit"] } },
    { name: "a failure before the start taken as one after it", file: E, from: "if (!steps.length) return { start: { ms: 0, dec: \"\" }, passes: [] };", to: "", by: { directed: ["a deadlock before the run starts, in a named zone"] } },
    { name: "a boundary's time a ms longer", file: E, from: "      return ms;\n    });\n    return { start, passes };", to: "      return ms > 0 ? ms + 1 : ms;\n    });\n    return { start, passes };", by: { G2: [17], directed: ["one step past the hour that is never shown"] } },
    { name: "a position read as an offset from 0", file: E, from: "return block(W, L);", to: "return block(W, 0n);", by: { G2: [47], directed: ["negative integers, a failure"] } },
    { name: "only the first window of a message looked at", file: E, from: "f.type)) return f.name;\n    }", to: "f.type)) return f.name;\n      if (f.type.k === \"date\" && f.type.win) return null;\n    }", by: { G2: [81], directed: ["a second window, a proof"] } },
    { name: "a window on a requires port not looked at", file: E, from: "override outOfWindow(_s: State, i: number, m: Msg): string | null {", to: "override outOfWindow(_s: State, i: number, m: Msg): string | null {\n    if (!this.ports[i].provided) return null;", by: { G2: [34], directed: ["a window on a requires port that keeps an answer waiting"] } },
    { name: "the results of the externals left out of the trace", file: E, from: "return [{ ...s, act }];", to: "return [{ act, externals: list ? [] : s.externals }];", by: { G2: [71], directed: ["an external asked before now(D) is compared"] } },
    { name: "a cut taken for the whole set of a skeleton", file: E, from: "cut = bdd.or(cut, G);", to: "cut = 1;", by: { cuts: [59], directed: ["a cut in the later units, a failure in the first ones"] } },
    { name: "the runs past a cut listed", file: E, from: "cut = bdd.or(cut, G);", to: "", by: { cuts: [34] } },
    { name: "the results listed true before false at a cut", file: E, from: "cuts ? [yes, no] : [no, yes]", to: "[no, yes]", by: { cuts: [15] } },
    { name: "the budget of skeletons of the first search the result", file: E, from: "return timeless ? null : inconclusive(", to: "return inconclusive(", by: { limits: [] } },
    { name: "a limit of the first search the result", file: E, from: "if (!limitOf(e)) throw e;\n    }", to: "throw e;\n    }", by: { limits: [] } },
    { name: "a full stack the only limit of JavaScript's", file: E, from: "/call stack|maximum size|array length|allocation/i", to: "/call stack/i", also: FAULTS, by: { faults: [] } },
    { name: "a full map no limit", file: E, from: "/call stack|maximum size|", to: "/call stack|", also: FAULTS, by: { faults: [] } },
    { name: "a full array no limit", file: E, from: "|array length|", to: "|", also: FAULTS, by: { faults: [] } },
    { name: "a full memory no limit", file: E, from: "|allocation/i", to: "/i", also: FAULTS, by: { faults: [] } },
    { name: "every RangeError a limit", file: E, from: "/call stack|maximum size|array length|allocation/i", to: "/./", also: FAULTS, by: { faults: [] } },
    { name: "a limit of JavaScript's in a handler an internal error", file: E, from: "throw e ?? sym.internal;", to: "throw sym.internal instanceof RangeError ? new Error(sym.internal.message) : sym.internal;", also: FAULTS, by: { faults: [] } },
    { name: "a stack overflow of the first search the result", file: E, from: "if (!limitOf(e)) throw e;\n    }", to: "if (!(e instanceof BddLimit) && !(e instanceof E4Limit)) throw e;\n    }", also: FAULTS, by: { faults: [] } },
    { name: "the first search trusted where it meets two cuts", file: E, from: COND, to: "if (timeless && failures.length) return null;", by: { directed: ["two cuts, one unit later and two units later: the first of the search by levels"] } },
    { name: "the first search thrown away at any cut", file: E, from: COND, to: "if (timeless && (failures.length || cutRuns.size)) return null;", by: { limits: [] } },
    { name: "a run after a cut taken", file: E, from: "if (G0 === 0) continue;", to: "", by: { directed: ["a calendar table that only a run after a cut reads"] } },
    { name: "a limit of a run after a cut the result", file: E, from: "if (limit && !limitOf(limit)) throw limit;", to: "if (limit) throw limit;", by: { directed: ["a calendar table that only a run after a cut reads, and a failure"] } },
    { name: "the tables of the runs after a cut charged", file: E, from: "        first.drop();\n", to: "", by: { tables: [] } },
    { name: "the tables of a dropped listing not charged again", file: E, from: "      this.own = own;\n", to: "", by: { tables: [] } },
    { name: "the limit of the second listing told where no run is cut", file: E, from: "limit && !cutMet ? limit : over ?? e;", to: "over ?? e;", by: { tables: [] } },
    { name: "the second listing stopped by its first limit, a cut after it not seen", file: E, from: "if (cuts && e instanceof E4Limit", to: "if ((false as boolean) && e instanceof E4Limit", by: { tables: [] } },
    { name: "the calls of the dropped listings without a bound", file: E, from: "throw new GivenUp();", to: "{ }", also: [COUNT], by: { calls: [] } },
    { name: "the calls of the dropped listings without a bound in a program with a clock", file: E, from: BOUND, to: "if (this.tried !== null && !this.free && !this.idle.has(key)) {", also: [COUNT, FREE, [TABLES, `${TABLES}\n  calendar.free = !!list;`]], by: { calls: [] } },
    { name: "the calls of the dropped listings without a bound in the search by levels of such a program", file: E, from: BOUND, to: "if (this.tried !== null && !this.free && !this.idle.has(key)) {", also: [COUNT, FREE, [TABLES, `${TABLES}\n  calendar.free = !!list && !timeless;`]], by: { calls: [] } },
    { name: "the tables that a listing built itself not in its bound", file: E, from: "this.idleCalls + this.tried + its >", to: "this.idleCalls + its >", also: [COUNT], by: { calls: [] } },
    { name: "the last limit of the calls told at a cut", file: E, from: "{ over ??= e; continue; }", to: "{ over = e; continue; }", by: { tables: [] } },
    { name: "a limit met after the calls' told at a cut", file: E, from: "limit && !cutMet ? limit : over ?? e;", to: "limit && !cutMet ? limit : e;", by: { tables: [] } },
    { name: "the calls of the dropped listings not kept", file: E, from: "this.idleCalls += its;", to: "", also: [COUNT], by: { calls: [] } },
    { name: "a listing given up told as a limit", file: E, from: "limit = givenUp ? null : first.error;", to: "limit = givenUp ? new E4Limit(\"given up\", \"limit.e4_calendar_calls\") : first.error;", also: [COUNT], by: { calls: [] } },
    { name: "the runs of a listing given up in the other order", file: E, from: "if (givenUp && !cutMet) runs = runsOf(state, a, set, now, false)!;", to: "", also: [COUNT], by: { calls: [] } },
    { name: "a goal said to be unreachable past a cut", file: E, from: "if (cutRuns.size) return {", to: "if (cutRuns.size && goalReached.every((x) => x)) return {", by: { cuts: [30] } },
    { name: "a cut of another port named", file: E, from: "${a.type} on '${(a as { port: string }).port}'", to: "${a.type} on 'no port'", by: { cuts: [4], directed: ["a calendar table that only a run after a cut reads"] } },
    { name: "a cut told of the first port", file: E, from: "${a.type} on '${(a as { port: string }).port}'", to: "${a.type} on '${service.ports[0].name}'", by: { directed: ["a cut of the backend's answer"] } },
    { name: "a cut told by the first listing", file: E, from: "        if (!cuts) return null;\n", to: "        if (!cuts) { cutRuns.add(`deliver on 'cli': a call to ${r.name} needs a result beyond the ${MAX_EXTERNAL_CALLS}th of the run`); return null; }\n", by: { cuts: [31] } },
    { name: "the first search counts other skeletons at a cut", file: E, from: "cutResult([...cutRuns][0], skeletons.size,", to: "cutResult([...cutRuns][0], skeletons.size + (timeless ? 1000 : 0),", by: { cuts: [4] } },
    { name: "a cut of another external named", file: E, from: "a call to ${r.name} needs", to: "a call to ${service.externals.keys().next().value} needs", by: { cuts: [34] } },
    { name: "an external's argument taken as 0", file: E, from: "return this.exact(v, e.name);", to: "return this.exact(this.cst(0n), e.name);", by: { G2: [59], directed: ["now(D) as the argument of an external: 2^53 at the last unit"] } },
    { name: "no proof with a window on a requires port", file: E, from: "  const missing = service.goals.filter", to: "  if (service.ports.some((p) => !p.provided && [...p.contract.messages.values()].some((m) => m.fields.some((f) => f.type.k === \"date\" && f.type.win)))) return inconclusive(\"none\");\n  const missing = service.goals.filter", by: { G2: [58], directed: ["a window on a requires port that admits every answer"] } },
    { name: "each search builds its tables", file: E, from: "{ states: 0 }, list, tables);", to: "{ states: 0 }, list);", by: { tables: [] } },
    { name: "a table of the first search not charged to the second", file: E, from: "if (!this.own.has(key)) {", to: "if (!this.made.has(key)) {", by: { tables: [] } },
    { name: "the list made before its budget is looked at", file: E, from: "const long = clocks && stretchesLimit(clocks, maxStates);", to: "if (clocks) clockList(clocks);\n  const long = clocks && stretchesLimit(clocks, maxStates);", by: { budget: [] } },
    { name: "the start at the segment's end", file: E, from: "steps[1].act.type !== \"boundary\" ? 1 : 0", to: "steps[1].act.type !== \"boundary\" ? 0 : 0", by: { G2: [8], directed: ["now(D) sent beyond the range of a field"] } },
    { name: "the start two ms before the segment's end", file: E, from: "steps[1].act.type !== \"boundary\" ? 1 : 0", to: "steps[1].act.type !== \"boundary\" ? 2 : 0", by: { directed: ["now(D) sent beyond the range of a field"] } },
    { name: "a boundary left out of the trace", file: E, from: "return ms > 0 ? [", to: "return ms > 1 ? [", by: { G2: [17], directed: ["one step past the hour that is never shown"] } },
    { name: "a proof without its range", file: E, from: "...(clocks ? { range: clocks.proofText() } : {}),", to: "", by: { directed: ["a range of one unit"] } },
    { name: "the budget of the list skipped", file: E, from: "if (long) return { ...long, ...ms() };", to: "", by: { budget: [] } },
    { name: "a boundary at the end of the first range", file: L, from: "if (end[i] >= clocks.span) break;", to: "if (end[i] > clocks.span || t[i] >= clocks.last[i]) break;", by: { G2: [30], directed: ["nothing at the end of the first range that ends, the longer clock first"], list: [7] } },
    { name: "two clocks at one instant in the other order", file: L, from: "if (end[k] < end[i]) i = k;", to: "if (end[k] <= end[i]) i = k;", by: { list: [11] } },
    { name: "an empty unit an event of its own", file: L, from: "t[i] = to.unit;", to: "t[i] = t[i] + 1;", by: { check: [355], list: [383] } },
    { name: "units kept in 32 bits", file: L, from: "units = cs.map(() => new Float64Array(most + 1));", to: "units = cs.map(() => new Int32Array(most + 1) as unknown as Float64Array);", by: { wide: [] } },
    { name: "a segment start inside a group", file: L, from: "at[p - 1] < at[p];", to: "at[p - 1] <= at[p];", by: { check: [11], list: [0] } },
  ];
  const FARS = [{ k: "date", name: "M", g: MIN, a: Date.UTC(2000, 0, 1) - 730_119 * DAY, n: 3_652_059 * 1440, off: 0 }, { k: "date", name: "Q", g: 5 * MIN, a: Date.UTC(9000, 0, 1), n: 5, off: 0 }] as DateType[];
  /** the random programs a mutation is found on */
  const seeds = Array.from({ length: CLOCK_FOCI.length * 8 }, (_, i) => i + 1), programs = new Map<number, { g: ReturnType<typeof generateClock>; e2: E4Result }>();
  const program = (seed: number) => { if (!programs.has(seed)) { const g = generateClock(seed); programs.set(seed, { g, e2: check(g.service, g.component) }); } return programs.get(seed)!; };
  await eachMutant(MUTATIONS, async (m, mutated, load) => {
    const make = m.file === L ? ((await load(L)) as { clockList: typeof clockList }).clockList : clockList;
    const clocks = ((await load("lang/dates.ts")) as { Clocks: typeof Clocks }).Clocks;
    const each = [...lists.keys()], list = (n: number) => listBad(make, [lists[n]]);
    const gates: Record<Gate, MutantGate> = {
      G2: { programs: () => seeds, bad: (x) => { const { g, e2 } = program(x as number); return compareE4(g.service, g.component, e2, mutated, !g.split).bad?.why ?? null; } },
      directed: { programs: () => DIRECTED.filter((d) => !d.wide).map((d) => d.name), bad: (x) => rowBad(mutated, DIRECTED.findIndex((d) => d.name === x)) },
      cuts: { programs: () => CUTS.map((x) => x.g.seed), bad: (x) => cutsBad(mutated, x as number) },
      list: { programs: () => each, bad: (x) => list(x as number) },
      // a list made wrong is never used: its own check stops it
      check: { programs: () => each, bad: (x) => { const w = list(x as number); return w && /internal error: E4: the list of the clock of dates/.test(w) ? w : null; } },
      wide: { bad: () => { try { make(new Clocks(FARS)); return null; } catch (e) { return /internal error/.test((e as Error).message) ? "its own check" : null; } } },
      budget: { bad: () => budgetBad(mutated, clocks) },
      limits: { bad: () => limitsBad(mutated) },
      tables: { bad: () => tablesBad(mutated) },
      calls: { bad: () => callsBad(mutated) },
      faults: { bad: () => faultsBad(mutated) },
    };
    const { ok, text } = foundBy(m.name, (m as (typeof MUTATIONS)[number]).by, gates, process.argv.includes("--find"));
    line(ok, text);
  }, true);
}

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
