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
import { cutBad, generateCuts } from "./differential/generate-cuts.js";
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
const wideMin = (zone: string) => `type Min = date 1min in @2027-01-01T00:00 .. @2036-12-31T23:59 zone ${zone}\n`;

interface Directed { name: string; svc: string; comp: string; want: string; start?: string; range?: true;
  /** E2 finds no other counterexample: E4's is the same, step by step */
  same?: true;
  /** E2 is inconclusive on it with WIDE states: only the replay is compared */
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
  { name: "now(D) as the argument of an external", svc: svc(DAYS, "d: Day", { external: "chk(x: Day)" }), comp: comp("a: Day", `if chk(now(Day)) { ${trap("a != none and now(Day) - a == 1", "a = now(Day)")} } else { send cli!Ok }`), want: "violation property/safe in 7 steps" },
  // a cut is of one action at one state (rule 5.3): the states of other units go on
  { name: "a cut in the later units, a failure in the first ones", svc: svc(DAYS, "d: Day", OK), comp: comp("", `if now(Day) > @2027-01-30 { ${MANY} send cli!Ok } else { send cli!Err }`), want: "violation property/safe in 3 steps" },
  { name: "a cut in the first units, a failure in the later ones", svc: svc(DAYS, "d: Day", OK), comp: comp("", `if now(Day) <= @2027-01-30 { ${MANY} send cli!Ok } else { send cli!Err }`), want: "violation property/safe in 3 steps" },
  { name: "a failure one unit later, a cut two units later", svc: svc(DAYS, "d: Day", OK), comp: comp("a: Day", `if a == none { a = now(Day)  send cli!Ok } else { if now(Day) - a > 1 { ${MANY} send cli!Ok } else { ${trap("now(Day) - a == 1")} } }`), want: "violation property/safe in 7 steps" },
  // gate G5: ranges that E2 does not finish
  { name: "ten years of minutes: a window, a running time and the start of a month", svc: svc(wideMin("+00:00"), "d: Min[0..60]"), comp: comp("a: Min", trap("d < now(Min) or d - now(Min) > 60 or a != none and now(Min) < a or month_start(d) > d", "a = now(Min)")), want: "proved", range: true, wide: true },
  { name: "ten years of minutes in Paris: the last minute", svc: svc(wideMin("Europe/Paris"), "d: Min[0..60]", { zone: true }), comp: comp("", trap("now(Min) == @2036-12-31T23:59 and d == now(Min)")), want: "violation property/safe in 3 steps", start: "@2036-12-31T23:59:59.999+01:00", wide: true },
  { name: "a year of hours and days", svc: svc("type H = date 1h in @2027-01-01T00:00 .. @2027-12-31T23:00 zone +00:00\ntype Day = date 1d in @2027-01-01 .. @2027-12-31 zone +00:00\n", "d: H[0..24]"), comp: comp("a: Day", trap("a != none and now(Day) < a or now(H) - day_start(now(H)) > 23", "a = now(Day)")), want: "proved", range: true, wide: true },
];
const RANGE = /^runs inside /, WIDE = 20_000;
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
/** a row marked wide that E2 decides would be compared with nothing */
const decided = DIRECTED.filter((d) => d.wide && check(d.svc, d.comp, { maxStates: WIDE }).result !== "inconclusive").map((d) => d.name);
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
  line(!decided.length, decided.length ? `the default engine decides ${decided.join("; ")}: compare it` : `the wide ranges: the default engine is inconclusive at ${WIDE} states`);
  for (const d of DIRECTED) { const why = bad.find((x) => x.startsWith(`${d.name}: `)); line(!why, why ?? `${d.name}: ${d.want}${d.wide ? "" : ", as E2"}`); }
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
  return showResult(r) === "violation property/safe in 13 steps" ? null : `50,000 nodes: ${showResult(r)}`;
};
{ const bad = limitsBad(check); line(!bad, bad ?? "a limit that only the first search meets, on the skeletons or the nodes: the result of the search by levels"); }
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
  return both.result === "inconclusive" && both.code === "limit.e4_calendar_calls" && both.reason.includes("to 960,") ? null : `two tables of 480 calls and a budget of 700: ${showResult(both)}`;
};
{ const bad = tablesBad(check); line(!bad, bad ?? "a table is built once for both searches, and charged to each"); }
const CUTS = Array.from({ length: 60 }, (_, i) => generateCuts(i + 1, true)).map((g) => ({ g, e2: check(g.service, g.component) }));
const cutsBad = (checker: typeof check): string | null => {
  for (const { g, e2 } of CUTS) { const why = cutBad(compareE4(g.service, g.component, e2, checker), e2); if (why) return `random program ${g.seed}: ${why}`; }
  return null;
};
{
  const bad = cutsBad(check), kinds = (k: string) => CUTS.filter((x) => x.e2.result === k).length;
  line(!bad && kinds("violation") > 10 && kinds("inconclusive") > 10, bad ?? `${CUTS.length} random programs with runs of more than 12 results: ${kinds("violation")} violations and ${kinds("inconclusive")} cuts, as E2`);
}

const FIRST = "const r = searchBdd(service, impl, opts, t0, maxStates, { states: 0 }, list, tables);", OVERFLOW = "throw new RangeError(\"Maximum call stack size exceeded\");";
await eachMutant([{ name: "the stack overflows in the first search", file: "check/e4.ts", from: FIRST, to: `${OVERFLOW}\n      ${FIRST}` }], (_m, overflows) => {
  const why = wrongOf(overflows, true)[0];
  line(!why, why ?? "a stack overflow in the first search: the directed programs have the results of the search by levels");
}, true);

console.log("[the mutations of section 9 on the clock of dates]");
{
  type Gate = "G2" | "directed" | "list" | "budget" | "check" | "wide" | "limits" | "tables" | "cuts";
  const E = "check/e4.ts" as const, L = "check/clock-list.ts" as const;
  const MUTATIONS: (Mutation & { gates: Gate[] })[] = [
    { name: "a start in the first segment only", file: E, from: "if (p === \"$s\") return isStart(j, true);", to: "if (p === \"$s\") return bdd.eq(placeSym(j, true).v, cstVec(0n, placeSym(j, true).v.length));", gates: ["G2", "directed"] },
    { name: "another step between two boundaries of one instant", file: E, from: "set = bdd.and(set, kept(started, j, () => isStart(j, false)));", to: "", gates: ["G2", "directed"] },
    { name: "no boundary step to the last unit", file: E, from: "cstVec(BigInt(list.count), x.v.length))));", to: "cstVec(BigInt(list.count - 1), x.v.length))));", gates: ["G2", "directed"] },
    { name: "two events in one step", file: E, from: "bdd.add(x.v, cstVec(1n, x.v.length))", to: "bdd.add(x.v, cstVec(2n, x.v.length))", gates: ["G2", "directed"] },
    { name: "the first search does not pass the time", file: E, from: "if (more !== 0 && timeless) yield own(", to: "if (timeless) { } else if (false as boolean) yield own(", gates: ["G2", "directed"] },
    { name: "the first search trusted at a failure's level", file: E, from: "if (timeless && (failures.length || firstCut)) return null;", to: "if (timeless && firstCut) return null;", gates: ["G2", "directed"] },
    { name: "a window one unit longer above", file: E, from: "this.cst(BigInt(w.hi))", to: "this.cst(BigInt(w.hi) + 1n)", gates: ["G2", "directed"] },
    { name: "a window one unit longer below", file: E, from: "this.cst(BigInt(w.lo))", to: "this.cst(BigInt(w.lo) - 1n)", gates: ["G2", "directed"] },
    { name: "a window not looked at", file: E, from: "&& !this.sym.inWindow(m.a[k], f.type)", to: "&& false", gates: ["G2", "directed"] },
    { name: "now(D) of the other clock", file: E, from: "(y) => y.name === type)", to: "(y, i) => y.name === type || i === 0)", gates: ["G2", "directed"] },
    { name: "now(D) a unit late", file: E, from: "cs = row.map((p) => BigInt(p.c));", to: "cs = row.map((p) => BigInt(p.c) - 1n);", gates: ["G2", "directed"] },
    { name: "a failure before the start taken as one after it", file: E, from: "if (!steps.length) return { start: 0, passes: [] };", to: "", gates: ["directed"] },
    { name: "a boundary's time a ms longer", file: E, from: "      return ms;\n    });\n    return { start, passes };", to: "      return ms > 0 ? ms + 1 : ms;\n    });\n    return { start, passes };", gates: ["G2", "directed"] },
    { name: "a position read as an offset from 0", file: E, from: "return block(W, L);", to: "return block(W, 0n);", gates: ["G2", "directed"] },
    { name: "only the first window of a message looked at", file: E, from: "f.type)) return f.name;\n    }", to: "f.type)) return f.name;\n      if (f.type.k === \"date\" && f.type.win) return null;\n    }", gates: ["G2", "directed"] },
    { name: "a window on a requires port not looked at", file: E, from: "override outOfWindow(_s: State, i: number, m: Msg): string | null {", to: "override outOfWindow(_s: State, i: number, m: Msg): string | null {\n    if (!this.ports[i].provided) return null;", gates: ["G2", "directed"] },
    { name: "the results of the externals left out of the trace", file: E, from: "return [{ ...s, act }];", to: "return [{ act, externals: list ? [] : s.externals }];", gates: ["G2", "directed"] },
    { name: "a cut taken for the whole set of a skeleton", file: E, from: "cut = bdd.or(cut, G);", to: "cut = 1;", gates: ["cuts", "directed"] },
    { name: "the runs past a cut listed", file: E, from: "cut = bdd.or(cut, G);", to: "", gates: ["cuts"] },
    { name: "the results listed true before false at a cut", file: E, from: "cuts ? [yes, no] : [no, yes]", to: "[no, yes]", gates: ["cuts"] },
    { name: "the budget of skeletons of the first search the result", file: E, from: "return timeless ? null : inconclusive(", to: "return inconclusive(", gates: ["limits"] },
    { name: "a limit of the first search the result", file: E, from: "if (!limitOf(e)) throw e;", to: "throw e;", gates: ["limits"] },
    { name: "a stack overflow of the first search the result", file: E, from: `${FIRST}\n      if (r) return r;\n    } catch (e) {\n      // a limit says nothing of a failure at a small level, which the search below may find\n      if (!limitOf(e)) throw e;`, to: `${OVERFLOW}\n    } catch (e) {\n      if (!(e instanceof BddLimit) && !(e instanceof E4Limit)) throw e;`, gates: ["directed"] },
    { name: "each search builds its tables", file: E, from: "{ states: 0 }, list, tables);", to: "{ states: 0 }, list);", gates: ["tables"] },
    { name: "a table of the first search not charged to the second", file: E, from: "if (!this.own.has(key)) {", to: "if (!this.made.has(key)) {", gates: ["tables"] },
    { name: "the list made before its budget is looked at", file: E, from: "const long = clocks && stretchesLimit(clocks, maxStates);", to: "if (clocks) clockList(clocks);\n  const long = clocks && stretchesLimit(clocks, maxStates);", gates: ["budget"] },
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
  const SEEDS = CLOCK_FOCI.length * 4;
  const programs = Array.from({ length: SEEDS }, (_, i) => generateClock(i + 1)).map((g) => ({ g, e2: check(g.service, g.component) }));
  await eachMutant(MUTATIONS, async (m, mutated, load) => {
    const make = m.file === L ? ((await load(L)) as { clockList: typeof clockList }).clockList : clockList;
    const clocks = ((await load("lang/dates.ts")) as { Clocks: typeof Clocks }).Clocks;
    const fails: Record<Gate, () => string | null> = {
      G2: () => { const p = programs.find(({ g, e2 }) => compareE4(g.service, g.component, e2, mutated, !g.split).bad); return p ? `random program ${p.g.seed}` : null; },
      directed: () => wrongOf(mutated, true)[0]?.replace(/: .*/s, "") ?? null,
      list: () => listBad(make, lists)?.replace(/:.*/s, "") ?? null,
      budget: () => budgetBad(mutated, clocks),
      limits: () => limitsBad(mutated),
      tables: () => tablesBad(mutated),
      cuts: () => cutsBad(mutated)?.replace(/:.*/s, "") ?? null,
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
