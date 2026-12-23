// Engine E4 on date values (item 5 of 0.2, milestone M2; docs/design/item5-proof.md, PO8; the clock of dates has test/e4-clock.ts):
// the calendar tables (gate G6), directed programs, the refusals and the mutations of section 9 on dates, each of which
// must fail a gate. The random programs of gate G2 are run by test/differential/run-e4.ts --dates; here the ones that
// find a mutation, which is tried on these and no other. With --find, those programs are found again and printed, for a
// change of a generator.
//   tsx test/e4-dates.ts [--find]
import { type CalendarTable, buildTable, calendarDomain, checkTable, outcomeOf } from "../src/check/calendar-table.js";
import { check, runComponent } from "../src/check/oracle.js";
import { type DateSpec, format, indexOf } from "../src/lang/dates.js";
import { tzRelease } from "../src/lang/zones.js";
import { type E4Result, compareE4, showResult } from "./differential/compare-e4.js";
import { FOCI, generateDates } from "./differential/generate-dates.js";
import { rng } from "./differential/generate-timed.js";
import { type FoundBy, type Mutation, type MutantGate, eachMutant, foundBy } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const HOUR = 3_600_000, DAY = 24 * HOUR;
const FIRST = Date.UTC(2000, 0, 1) - 730_119 * DAY, END = Date.UTC(9999, 11, 31) + DAY; // the years 0001 to 9999
const FUNCTIONS = ["add_months", "month_start", "day_start", "weekday"] as const;

console.log("[the calendar tables: G6]");
{
  const rnd = rng(20_271);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1)), pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)];
  const throws = (f: () => void) => { try { f(); return false; } catch (e) { return /^internal error: E4: a calendar table/.test((e as Error).message); } };
  const seen = { tables: 0, points: 0, pieces: 0, errors: 0, crossing: 0, faults: 0, missed: 0, atEnds: 0 };
  const one = (name: string, spec: DateSpec, lo: number, hi: number, nlo: number, nhi: number) => {
    // the outcomes, computed again beside those the table is built from
    const outcomes = Array.from({ length: nhi - nlo + 1 }, (_r, i) => Array.from({ length: hi - lo + 1 }, (_x, k) => outcomeOf(name, spec, lo + k, BigInt(nlo + i))));
    const f = (x: number, n: bigint) => outcomes[Number(n) - nlo][x - lo];
    const t = buildTable(name, spec, lo, hi, BigInt(nlo), BigInt(nhi));
    checkTable(t, BigInt(nhi), f);
    seen.tables++;
    seen.points += (hi - lo + 1) * (nhi - nlo + 1);
    const all = t.rows.flat();
    seen.pieces += all.length;
    if (all.some((p) => p.code)) seen.errors++;
    if (all.some((p) => p.code) && all.some((p) => !p.code)) seen.crossing++;
    // a fault in one place, which the check finds
    const wrong = (edit: (t: CalendarTable) => boolean) => {
      const c = JSON.parse(JSON.stringify({ ...t, nlo: 0 })) as CalendarTable;
      c.nlo = t.nlo;
      if (!edit(c)) return;
      seen.faults++;
      if (!throws(() => checkTable(c, BigInt(nhi), f))) seen.missed++;
    };
    const r = int(0, t.rows.length - 1);
    // one piece ends one unit later (the piece is the longest one with its form, so the unit is wrong)
    wrong((c) => { const row = c.rows[r]; if (row.length < 2) return false; row[int(0, row.length - 2)].hi++; return true; });
    wrong((c) => { const p = c.rows[r].find((x) => x.code); if (!p) return false; delete p.code; return true; });
    wrong((c) => { const p = c.rows[r].find((x) => !x.code); if (!p) return false; p.code = "runtime.months_out_of_range"; return true; });
    wrong((c) => { const o = c.rows.findIndex((x) => JSON.stringify(x) !== JSON.stringify(c.rows[r])); if (o < 0) return false; c.rows[r] = c.rows[o]; return true; });
    wrong((c) => { c.rows[r].pop(); return true; });
    wrong((c) => { c.rows.pop(); return true; });
  };
  const spec = (): DateSpec => { const g = pick([DAY, DAY, 12 * HOUR, HOUR, 30 * 60_000, 60_000, 1000]); return { g, a: Math.floor(pick([Date.UTC(2027, int(0, 11), int(1, 28)), Date.UTC(int(1600, 2400), int(0, 11), 1), FIRST, END - 40 * DAY]) / DAY) * DAY, n: 1000, off: 0 }; };
  /** an interval: near the type's first unit, at an end of the years, or anywhere */
  const interval = (s: DateSpec, most: number): [number, number] => {
    const at = pick([0, 0, indexOf(FIRST, s), indexOf(END - DAY, s), int(indexOf(FIRST, s), indexOf(END - DAY, s))]), len = int(0, most - 1), lo = at - int(0, len);
    return [lo, lo + len];
  };
  for (const name of FUNCTIONS) for (let k = 0; k < 1000; k++) { const s = spec(), [lo, hi] = interval(s, 200), n = name === "add_months" ? pick([0, 1, -1, 12, -12, int(-200, 200), int(-120_000, 120_000)]) : 0; one(name, s, lo, hi, n, n); }
  for (let k = 0; k < 1000; k++) { const s = spec(), [lo, hi] = interval(s, 40), a = pick([-int(0, 12), int(-30, 30), -6]); one("add_months", s, lo, hi, a, a + int(1, 14)); }
  for (const name of FUNCTIONS) for (let k = 0; k < 60; k++) {
    const s = spec(), D = calendarDomain(s), len = int(0, 60), low = k % 2 === 0;
    const lo = low ? Number(D.lo) : Number(D.hi) - len;
    // from the far ends, the months that lead into the years 0001 to 9999
    const n = name === "add_months" ? (low ? 1 : -1) * 12 * int(260_000, 280_000) : 0;
    one(name, s, lo, lo + len, n, n);
    seen.atEnds++;
  }
  line(seen.tables === 5000 + seen.atEnds && seen.errors >= 100 && seen.crossing >= 50, `${seen.tables} tables (${seen.atEnds} at the ends of the calendar's domain), ${seen.points} points, ${seen.pieces} pieces, each as the calendar gives it; ${seen.errors} with an error piece, ${seen.crossing} with both kinds`);
  line(seen.faults > 10_000 && seen.missed === 0, `${seen.faults} faults (a piece one unit longer, an error taken as a value, a value as an error, another n's row, a piece or a row missing), ${seen.missed} not found`);
}

// ---------------------------------------------------------------------------------------------------- programs
const DAYS = "type Day = date 1d in @2027-01-29 .. @2027-02-02 zone +00:00\ntype N = int[-1..2]\n";
/** a client that sends Req, answered by Ok or Err */
const svc = (types: string, req: string, more: { ok?: string; props?: string; service?: string } = {}) => `${types}contract C {
  message Req(${req})
  message Ok${more.ok ? `(${more.ok})` : ""}
  message Err
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Err -> I }
}
service S {
${more.service ?? ""}  provides cli: C
  property safe: ${more.props ?? "never cli!Err"}
}
`;
const comp = (vars: string, params: string, body: string) => `component I for S {\n${vars ? `  var ${vars.split("; ").join("\n  var ")}\n` : ""}  on cli?Req(${params}) { ${body} }\n}\n`;
const trap = (cond: string, stores = "") => `if ${cond} { send cli!Err } else { ${stores}  send cli!Ok }`;
const { lo: DLO, hi: DHI } = calendarDomain({ g: DAY, a: Date.UTC(2027, 0, 29), n: 5, off: 0 });

interface Directed { name: string; svc: string; comp: string; want: string; says?: RegExp; opts?: { maxStates?: number };
  /** E2 cannot list it: only the replay is compared */
  wide?: true }
const DIRECTED: Directed[] = [
  { name: "two dates that are both none are equal", svc: svc(DAYS, "d: Day"), comp: comp("a: Day; b: Day", "d", trap("a != b")), want: "proved" },
  { name: "a none is not a date, on either side", svc: svc(DAYS, "d: Day"), comp: comp("a: Day; b: Day", "d", trap("d == a or b == d or not (a != d)")), want: "proved" },
  { name: "a variable set to none again", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "d", "a = d  a = none  if a == none { send cli!Ok } else { send cli!Err }"), want: "proved" },
  { name: "a none on the left of '<'", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "d", trap("a < d")), want: "violation runtime_error in 3 steps", says: /\(line 3\): a date in '<' is none/ },
  { name: "a none on the right of '-'", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "d", trap("d - a == 0")), want: "violation runtime_error in 3 steps", says: /\(line 3\): a date in '-' is none/ },
  { name: "a calendar function of a none", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "d", trap("weekday(a) == 0")), want: "violation runtime_error in 3 steps", says: /'weekday' of a date that is none/ },
  { name: "a none sent", svc: svc(DAYS, "d: Day", { ok: "x: Day" }), comp: comp("a: Day", "d", "send cli!Ok(a)"), want: "violation runtime_error in 3 steps", says: /field 'x' of cli!Ok is none/ },
  { name: "a store one unit after the range", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "d", "a = d + 1  send cli!Ok"), want: "violation runtime_error in 3 steps", says: /'a' = @2027-02-03 is outside Day \(@2027-01-29 \.\. @2027-02-02\)/ },
  { name: "a field one unit before the range", svc: svc(DAYS, "d: Day", { ok: "x: Day" }), comp: comp("a: Day", "d", "send cli!Ok(d - 1)"), want: "violation runtime_error in 3 steps", says: /= @2027-01-28 is outside Day/ },
  { name: "a store beyond 2^53 units", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "d", "a = d + 9007199254740991 + 1  send cli!Ok"), want: "violation runtime_error in 3 steps", says: /units from the first, outside Day/ },
  { name: "units and durations count the same", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "d", trap("d + 2 != d + 2d or d + 2d - d != 2")), want: "proved" },
  { name: "the last value of a duration field", svc: svc(DAYS + "type G = duration { 1d, 3d }\n", "d: Day, g: G"), comp: comp("k: G = 1d", "d, g", trap("k == 3d and d + k == @2027-02-05", "k = g")), want: "violation property/safe in 6 steps" },
  { name: "a unit that the zone's clock never shows", svc: svc("type H = date 1h in @2027-03-28T01:00 .. @2027-03-28T04:00 zone Europe/Paris\n", "h: H", { service: `  tz ${tzRelease()}\n` }), comp: comp("", "h", trap("h == @2027-03-28T02:00")), want: "violation property/safe in 3 steps" },
  { name: "values of a named zone, proved", svc: svc("type H = date 1h in @2027-03-28T01:00 .. @2027-03-28T04:00 zone Europe/Paris\n", "h: H", { service: `  tz ${tzRelease()}\n` }), comp: comp("m: H", "h", trap("m != none and h > m and h - m > 3 or day_start(h) > h", "m = h")), want: "proved" },
  { name: "the first unit after the calendar's domain", svc: svc(DAYS, "d: Day"), comp: comp("", "d", `if d == @2027-02-02 and weekday(d + ${DHI - 3n}) >= 0 { }  send cli!Ok`), want: "violation runtime_error in 3 steps", says: new RegExp(`\\(line 2\\): 'weekday' of a date ${DHI + 1n} units from the first`), opts: { maxStates: 200 } },
  { name: "the last unit of the calendar's domain", svc: svc(DAYS, "d: Day"), comp: comp("", "d", `if d <= @2027-02-01 and weekday(d + ${DHI - 3n}) >= 0 { }  send cli!Ok`), want: "proved" },
  { name: "the last unit before the calendar's domain", svc: svc(DAYS, "d: Day"), comp: comp("", "d", `if d == @2027-01-29 and day_start(d - ${1n - DLO}) != d { }  send cli!Ok`), want: "violation runtime_error in 3 steps", says: new RegExp(`'day_start' of a date ${DLO - 1n} units`) },
  { name: "the first unit of the calendar's domain", svc: svc(DAYS, "d: Day"), comp: comp("", "d", `if d >= @2027-01-30 and day_start(d - ${1n - DLO}) != d { }  send cli!Ok`), want: "proved" },
  { name: "a date beyond the domain before months beyond the years", svc: svc(DAYS, "d: Day"), comp: comp("", "d", `if add_months(d + ${DHI + 1n}, 1) == d { }  send cli!Ok`), want: "violation runtime_error in 3 steps", says: /beyond the dates the calendar covers/, opts: { maxStates: 4 } },
  { name: "one n's months beyond the years, not the others", svc: svc("type Day = date 1d in @9999-12-01 .. @9999-12-03 zone +00:00\ntype N = int[-1..2]\n", "d: Day, n: N"), comp: comp("a: Day; m: N = 0", "d, n", "if n == m { if add_months(d, n) == a { } }  if m == 0 { m = 1 }  send cli!Ok"), want: "violation runtime_error in 6 steps", says: /add_months\(…, 1\) is beyond the years/ },
  { name: "months beyond 2^53", svc: svc(DAYS, "d: Day"), comp: comp("", "d", "if add_months(d, 9007199254740991 + 1) == d { }  send cli!Ok"), want: "violation runtime_error in 3 steps", says: /add_months\(…, 9007199254740992\) is beyond the years/ },
  { name: "one table read by two integers", svc: svc(DAYS, "d: Day, n: N, m: N"), comp: comp("", "d, n, m", trap("n == 0 and m == 1 and add_months(d, n) == add_months(d, m)")), want: "proved" },
  { name: "two date types of one length", svc: svc(DAYS + "type E = date 1d in @2027-01-01 .. @2027-01-05 zone +00:00\n", "d: Day, e: E"), comp: comp("", "d, e", trap("d == @2027-01-29 and d - month_start(d) != 28 or e - month_start(e) == 28")), want: "proved" },
  { name: "a calendar function beyond 2^53 units", svc: svc(DAYS, "d: Day"), comp: comp("", "d", "if weekday(d + 9007199254740991 + 5) == 0 { }  send cli!Ok"), want: "violation runtime_error in 3 steps", says: /beyond the dates the calendar covers/ },
  { name: "a calendar function before -2^53 units", svc: svc(DAYS, "d: Day"), comp: comp("", "d", "if day_start(d - 9007199254740991 - 5) == d { }  send cli!Ok"), want: "violation runtime_error in 3 steps", says: /beyond the dates the calendar covers/ },
  { name: "two date types of one first instant and two lengths", svc: svc("type A = date 1d in @2027-01-28 .. @2027-02-01 zone +00:00\ntype H = date 6h in @2027-01-28T00:00 .. @2027-01-29T00:00 zone +00:00\n", "a: A, h: H"), comp: comp("", "a, h", trap("day_start(a) == a and h < @2027-01-29T00:00 and day_start(h) != @2027-01-28T00:00")), want: "proved" },
  { name: "a calendar function of a date that the handler stored", svc: svc(DAYS, "d: Day"), comp: comp("a: Day", "d", `if d > @2027-01-29 { a = d - 1  a = a + 1  ${trap("a == @2027-02-02 and a - month_start(a) == 1 and weekday(a) != 1")} } else { send cli!Ok }`), want: "proved" },
  { name: "a number of months that the handler stored", svc: svc(DAYS, "d: Day, n: N"), comp: comp("m: N = 0", "d, n", `if n < 2 { m = n + 1  ${trap("n == 1 and add_months(d, m) == add_months(d, 1)")} } else { send cli!Ok }`), want: "proved" },
  { name: "units outside the domain cost no call", svc: svc(DAYS, "d: Day"), comp: comp("", "d", `if weekday(d + ${DHI - 2n}) == 9 { }  send cli!Ok`), want: "violation runtime_error in 3 steps", says: /beyond the dates the calendar covers/, opts: { maxStates: 3 } },
  { name: "a property that binds a duration", svc: svc(DAYS + "type G = duration { 1d, 3d }\n", "d: Day, g: G", { ok: "x: G", props: "cli?Req(_, v) precedes each cli!Ok(v)" }), comp: comp("", "d, g", "send cli!Ok(g)"), want: "proved" },
  { name: "a none given to an external", svc: svc(DAYS, "d: Day", { service: "  external chk(x: Day): bool\n" }), comp: comp("a: Day", "d", "if chk(a) { a = d }  send cli!Ok"), want: "proved" },
  { name: "a table of the date's range, beside an integer of range 10^9", svc: svc("type Day = date 1d in @2027-01-29 .. @2027-02-02 zone +00:00\ntype Big = int[-5..1000000000]\n", "d: Day, b: Big"), comp: comp("k: Big = 0", "d, b", trap("k + b == 1234567890 and add_months(d, 1) == @2027-02-28 and d == @2027-01-30", "k = b")), want: "violation property/safe in 6 steps", wide: true, opts: { maxStates: 100 } },
  { name: "a hundred years of minutes: a running maximum", svc: svc("type Min = date 1min in @2000-01-01T00:00 .. @2099-12-31T23:59 zone +00:00\n", "d: Min"), comp: comp("a: Min", "d", "if a == none { a = d } else { if d > a { a = d } }  if a < d or a - d > 52596000 { send cli!Err } else { send cli!Ok }"), want: "proved", wide: true },
  { name: "forty years of days: a leap day on a Sunday", svc: svc("type Day = date 1d in @2001-01-01 .. @2040-12-31 zone +00:00\n", "d: Day"), comp: comp("", "d", trap("d > @2020-01-01 and weekday(d) == 6 and add_months(d, 12) - month_start(add_months(d, 12)) == 27 and d - month_start(d) == 28 and add_months(d, 1) - d == 29")), want: "violation property/safe in 3 steps", wide: true },
];
const directedBad = (d: Directed, e4: E4Result): string | null => {
  if (showResult(e4) !== d.want) return `E4 ${showResult(e4)}, expected ${d.want}`;
  if (d.says && !(e4.result === "violation" && d.says.test(e4.detail))) return `E4 says ${(e4 as { detail?: string }).detail}`;
  if (e4.result === "violation" && d.wide) { const r = runComponent(d.svc, d.comp, { trace: e4.steps }); if (r.result !== "violation" || JSON.stringify(r.steps) !== JSON.stringify(e4.steps)) return "viz run does not reproduce it"; }
  return null;
};
const e2s = DIRECTED.map((d) => (d.wide ? null : check(d.svc, d.comp)));
/** what a checker's E4 says wrong of a directed program */
function rowBad(checker: typeof check, i: number): string | null {
  const d = DIRECTED[i], e2 = e2s[i];
  try {
    const c = e2 && compareE4(d.svc, d.comp, e2, checker);
    return c?.bad?.why ?? directedBad(d, (!d.opts && c?.e4) || checker(d.svc, d.comp, { engine: "bdd", ...d.opts }));
  } catch (e) { return (e as Error).message; }
}
console.log("[directed programs]");
{
  for (const [i, d] of DIRECTED.entries()) { const why = rowBad(check, i); line(!why, `${d.name}: ${why ?? `${d.want}${d.wide ? "" : ", as E2"}`}`); }
  const last = DIRECTED[DIRECTED.length - 1], r = check(last.svc, last.comp, { engine: "bdd" });
  line(r.result === "violation" && r.steps.some((s) => /d="@2032-02-29"/.test(s.action)), `the leap day found: ${r.result === "violation" ? r.steps[1].action : r.result}`);
  const zone = DIRECTED.find((d) => d.name.startsWith("values of a named zone"))!, a = check(zone.svc, zone.comp) as { tz?: unknown }, b = check(zone.svc, zone.comp, { engine: "bdd" }) as { tz?: unknown };
  line(a.tz !== undefined && JSON.stringify(a.tz) === JSON.stringify(b.tz), `a proof names the zone as E2's does: ${JSON.stringify(b.tz)}`);
}

/** the multiplexer on the bits: a program that is proved iff each value of the table is the calendar's, and one per error */
const bitsBad = (checker: typeof check, firstOnly = false): string[] => {
  const out: string[] = [];
  for (const [first, g, count] of [["2027-01-28", DAY, 6], ["9999-11-28", DAY, 5], ["0001-01-29", DAY, 5], ["2028-02-28T18:00", 6 * HOUR, 6]] as const) {
    const s: DateSpec = { g, a: Date.parse(`${first.padEnd(16, "T00:00")}Z`), n: count, off: 0 }, unit = (i: number) => `@${format(i, s)}`;
    const types = `type D = date ${g / HOUR}h in ${unit(0)} .. ${unit(count - 1)} zone +00:00\ntype N = int[-2..2]\n`;
    for (const f of FUNCTIONS) {
      if (firstOnly && out.length) return out;
      const call = f === "add_months" ? "add_months(d, n)" : `${f}(d)`;
      const values: string[] = [], errors: string[] = [];
      for (let x = 0; x < count; x++) for (let n = -2; n <= (f === "add_months" ? 2 : -2); n++) {
        const v = outcomeOf(f, s, x, BigInt(n)), at = `d == ${unit(x)}${f === "add_months" ? ` and n == ${n}` : ""}`;
        if (typeof v === "string") errors.push(at); else values.push(`if ${at} and ${call}${f === "weekday" ? "" : ` - ${unit(0)}`} != ${v} { send cli!Err }`);
      }
      const all = checker(svc(types, "d: D, n: N", { props: "never cli!Err" }), comp("", "d, n", `${values.join("  ")}  if true { send cli!Ok }`), { engine: "bdd" });
      if (all.result !== "proved") out.push(`${call} from ${first}: ${showResult(all)}`);
      for (const at of firstOnly ? errors.slice(0, 1) : errors) {
        const r = checker(svc(types, "d: D, n: N"), comp("a: D", "d, n", `if ${at} and ${call} == a { }  send cli!Ok`), { engine: "bdd" });
        if (r.result !== "violation" || r.code !== "runtime.months_out_of_range") out.push(`${call} where ${at}: ${showResult(r)}`);
      }
    }
  }
  return out;
};
{
  const bad = bitsBad(check);
  line(!bad.length, `the tables on the bits, at every date and n of four ranges${bad.length ? `: ${bad.join("; ")}` : ""}`);
}

/** the table budget: the calls of all the tables of a check, counted before any is made */
const budgetBad = (checker: typeof check): string[] => {
  const run = (s: string, c: string, maxStates?: number) => { const r = checker(s, c, { engine: "bdd", ...(maxStates ? { maxStates } : {}) }); return r.result === "inconclusive" ? `${r.code}` : r.result; };
  const s = svc(DAYS, "d: Day, n: N"), out: string[] = [];
  const want = (what: string, got: string, is: string) => { if (got !== is) out.push(`${what}: ${got}, expected ${is}`); };
  // 5 dates and 4 numbers of months; then 5 more calls for another function, and none for the same table again
  const one = comp("", "d, n", trap("add_months(d, n) == @2031-01-01")), two = comp("", "d, n", trap("add_months(d, n) == @2031-01-01 or add_months(d, n) == @2032-01-01 or weekday(d) == 9"));
  want("20 calls of 20", run(s, one, 20), "proved");
  want("20 calls of 19", run(s, one, 19), "limit.e4_calendar_calls");
  want("25 calls of 25", run(s, two, 25), "proved");
  want("25 calls of 24", run(s, two, 24), "limit.e4_calendar_calls");
  return out;
};
{
  const bad = budgetBad(check);
  line(!bad.length, `the table budget: 20 calls fit in 20 and not in 19, and two tables add up${bad.length ? `: ${bad.join("; ")}` : ""}`);
  const t0 = Date.now(), r = check(svc(DAYS + "type Big = int[0..1000000000]\n", "d: Day, b: Big"), comp("", "d, b", trap("add_months(d, b) == d")), { engine: "bdd" });
  line(r.result === "inconclusive" && r.code === "limit.e4_calendar_calls" && /5 dates and 1000000001 numbers of months/.test(r.reason) && /not a verdict/.test(r.reason) && Date.now() - t0 < 5000, `months in [0, 10^9]: ${r.result === "inconclusive" ? r.reason : r.result}`);
}

/** the rows kept: beyond the years they are one, however many numbers of months lead there */
const rowsBad = (build: typeof buildTable): string | null => {
  const t = build("add_months", { g: DAY, a: Date.UTC(9999, 0, 1), n: 1, off: 0 }, 0, 0, -20n, 20_000n), kept = new Set(t.rows).size;
  return t.rows.length === 20_021 && kept === 33 ? null : `${kept} rows kept of ${t.rows.length}, expected 33`;
};
{ const bad = rowsBad(buildTable); line(!bad, bad ?? "20,021 numbers of months, 32 of them with a date in the years: 33 rows kept"); }

console.log("[the programs with dates still outside E4]");
{
  const refused = (what: string, s: string, c: string, says: RegExp) => {
    const r = check(s, c, { engine: "bdd" }), e2 = check(s, c), text = r.result === "error" ? r.errors[0].message : r.result;
    line(r.result === "error" && r.errors[0].code === "type.outside_e4" && says.test(text) && e2.result !== "error", `${what}: ${text}`);
  };
  refused("a date a property binds", svc(DAYS, "d: Day", { ok: "x: Day", props: "cli?Req(v) precedes each cli!Ok(v)" }), comp("", "d", "send cli!Ok(d)"), /property 'safe' binds a date field \(cli\?Req\(v\)\)/);
  refused("a timer at a date", svc(DAYS, "d: Day", { service: "  time { timer lag 0ms }\n" }), "component I for S {\n  timer T\n  on cli?Req(d) { if d > now(Day) { start T at d }  send cli!Ok }\n  on T { }\n}\n", /it uses forms of 0\.1 \(keys, time/);
  refused("the clock beside a form of 0.1", svc(DAYS, "d: Day, n: N"), comp("", "d, n", trap("d == now(Day) and n * 2 == 4")), /it uses forms of 0\.1 \(keys, time, maps and sets, \* \/ %, dates, /);
  refused("the clock beside a pure external", svc(DAYS, "d: Day", { service: "  external pure chk(x: Day): bool\n" }), comp("", "d", trap("chk(now(Day))")), /it uses forms of 0\.1 \(keys, time, maps and sets/);
  refused("a map with dates", svc(DAYS, "d: Day"), "component I for S {\n  var m: map int[0..1] -> { d: Day } max 1\n  on cli?Req(d) { send cli!Ok }\n}\n", /it uses forms of 0\.1/);
  refused("min of two integers, beside a date", svc(DAYS, "d: Day, n: N"), comp("", "d, n", trap("weekday(d + min(n, 0)) == 9")), /it uses forms of 0\.1/);
}

// ----------------------------------------------------------------------------------------------- the mutations
console.log("[the mutations of section 9 on dates]");
{
  type Gate = "G2" | "directed" | "bits" | "budget" | "check" | "rows";
  const E = "check/e4.ts" as const, NONE = "if ((l === null || r === null) && e.op !== \"==\" && e.op !== \"!=\") throw", UNIT = "if (e.unit) r = (r as number) / e.unit;";
  const STORED = "null : this.checked(t, v, `'${s.name}'`, where);", SENT = "this.checked(msg.fields[i].type, this.eval(a, st, env, sends, choose), `field";
  const MUTATIONS: (Mutation & { by: FoundBy<Gate> })[] = [
    { name: "a piece of a table one unit longer", file: E, from: "this.cst(BigInt(rows[i].row[k].hi))", to: "this.cst(BigInt(rows[i].row[k].hi + 1))", by: { G2: [152], bits: [] } },
    { name: "one n's row selected for another", file: E, from: "this.cst(t.nlo + BigInt(rows[i].hi))", to: "this.cst(t.nlo + BigInt(rows[i].hi) - 1n)", by: { G2: [102], bits: [], directed: ["one n's months beyond the years, not the others"] } },
    { name: "an error piece taken as a value piece", file: E, from: "for (const [code, at] of r.errors) if (this.branch(at)) throw", to: "for (const [code, at] of r.errors) if (at === 1) throw", by: { G2: [84], bits: [], directed: ["one n's months beyond the years, not the others"] } },
    { name: "the date added on a constant piece too", file: E, from: "map((y) => b.and(y, at[0]))", to: "map((y) => y)", by: { G2: [155], bits: [] } },
    { name: "a week that starts on Sunday", file: E, from: "    return r.x;\n", to: "    return name === \"weekday\" ? this.add(r.x, this.cst(1n), false) : r.x;\n", by: { G2: [85], bits: [] } },
    { name: "a table's result kept for another integer", file: E, from: "const key = `${x.v.join(\" \")}/${n.v.join(\" \")}`;", to: "const key = x.v.join(\" \");", by: { directed: ["one table read by two integers"] } },
    { name: "a table kept for a date type of another unit", file: E, from: "[name, spec.g, spec.a, lo,", to: "[name, spec.a, lo,", by: { directed: ["two date types of one first instant and two lengths"] } },
    { name: "a value for an operand beyond 2^53", file: E, from: "const x = this.int(d), D = calendarDomain(spec);", to: "const x = this.int(d), D = calendarDomain(spec);\n    if (x.lo > EXACT || x.hi < -EXACT) return this.cst(0n);", by: { directed: ["a calendar function beyond 2^53 units"] } },
    { name: "a stored date taken as before its last unit", file: E, from: "hi: x.hi < hi ? x.hi : hi });", to: "hi: x.hi < hi ? x.hi : t.k === \"date\" ? hi - 1n : hi });", by: { directed: ["a calendar function of a date that the handler stored"] } },
    { name: "a stored integer taken as below its last value", file: E, from: "hi: x.hi < hi ? x.hi : hi });", to: "hi: x.hi < hi ? x.hi : t.k === \"int\" ? hi - 1n : hi });", by: { directed: ["a number of months that the handler stored"] } },
    { name: "the units outside the domain charged", file: E, from: "if (x.lo < D.lo || x.hi > D.hi) {", to: "if (x.lo < D.lo || x.hi > D.hi) {\n      (this.tables as unknown as { calls: bigint }).calls += (x.lo < D.lo ? D.lo - x.lo : 0n) + (x.hi > D.hi ? x.hi - D.hi : 0n);", by: { directed: ["units outside the domain cost no call"] } },
    { name: "a duration that a property binds refused", file: E, from: "b !== null && fs[i]?.type.k === \"date\"))", to: "b !== null && (fs[i]?.type.k === \"date\" || fs[i]?.type.k === \"duration\")))", by: { directed: ["a property that binds a duration"] } },
    { name: "a none argument of an external refused", file: E, from: "          if (!isSym(v)) return v;\n", to: "          if (v === null) throw new RuntimeErr(\"none\", undefined, { code: \"runtime.date_none\" });\n          if (!isSym(v)) return v;\n", by: { directed: ["a none given to an external"] } },
    { name: "each row of a table kept", file: "check/calendar-table.ts", from: "before && samePieces(before, row) ? before : row", to: "before ? row : row", by: { rows: [] } },
    { name: "a table kept for another date type", file: E, from: "[name, spec.g, spec.a, lo,", to: "[name, lo,", by: { directed: ["two date types of one first instant and two lengths"] } },
    { name: "the choice on the calendar's domain skipped", file: E, from: "if (!this.branch(inside)) throw", to: "if (inside === 0) throw", by: { G2: [211], directed: ["the last unit before the calendar's domain"] } },
    { name: "the domain one unit shorter above", file: "check/calendar-table.ts", from: "hi: BigInt(hi) };", to: "hi: BigInt(hi) - 1n };", by: { directed: ["units outside the domain cost no call"] } },
    { name: "the domain one unit longer above", file: "check/calendar-table.ts", from: "hi: BigInt(hi) };", to: "hi: BigInt(hi) + 1n };", by: { directed: ["the last unit of the calendar's domain"] } },
    { name: "the domain one unit shorter below", file: "check/calendar-table.ts", from: "return { lo: BigInt(lo),", to: "return { lo: BigInt(lo) + 1n,", by: { directed: ["the first unit of the calendar's domain"] } },
    { name: "the domain one unit longer below", file: "check/calendar-table.ts", from: "return { lo: BigInt(lo),", to: "return { lo: BigInt(lo) - 1n,", by: { directed: ["the first unit of the calendar's domain"] } },
    // a table built wrong is never used: its check stops the search
    { name: "a piece built one unit longer", file: "check/calendar-table.ts", from: "pieces.push({ hi: lo + end - 1, add,", to: "pieces.push({ hi: lo + end - (end < out.length ? 0 : 1), add,", by: { check: [] } },
    { name: "a value piece built with the wrong constant", file: "check/calendar-table.ts", from: "c: add ? first - (lo + k) : first", to: "c: add ? first - (lo + k) : first + 1", by: { check: [] } },
    { name: "the table budget skipped", file: E, from: "if (calls > BigInt(this.budget)) throw", to: "if (calls < 0n) throw", by: { budget: [] } },
    { name: "each table charged alone", file: E, from: "const calls = this.calls + callsOf(", to: "const calls = callsOf(", by: { budget: [] } },
    { name: "a table charged at each use", file: E, from: "if (!this.own.has(key)) {", to: "if (this.own.has(key)) this.calls += callsOf(lo, hi, nlo, nhi);\n    if (!this.own.has(key)) {", by: { budget: [] } },
    { name: "the interval of every place that of the program", file: E, from: "return { ...this.slotSym(Number(x.slice(1))), ...this.ranges.get(x) };", to: "return this.slotSym(Number(x.slice(1)));", by: { directed: ["a table of the date's range, beside an integer of range 10^9"] } },
    { name: "'== none' that ignores the none", file: E, from: UNIT, to: `${UNIT} if (r === null && l !== null) r = this.cst(0n);`, by: { G2: [673], directed: ["a none is not a date, on either side"] } },
    { name: "two nones that are not equal", file: E, from: UNIT, to: `${UNIT} if (l === null && r === null) return e.op === "!=";`, by: { G2: [55], directed: ["two dates that are both none are equal"] } },
    { name: "'==' with a none raises an error", file: E, from: NONE, to: "if (l === null || r === null) throw", by: { G2: [43], directed: ["two dates that are both none are equal"] } },
    { name: "a none on the right raises none", file: E, from: NONE, to: "if (r === null && e.op !== \"==\" && e.op !== \"!=\") r = 0; if (l === null && e.op !== \"==\" && e.op !== \"!=\") throw", by: { G2: [419], directed: ["a none on the right of '-'"] } },
    { name: "a none sent", file: E, from: "    try { return checkValue(t, v, what); }", to: "    if (t.k === \"date\") return null as unknown as Value;\n    try { return checkValue(t, v, what); }", by: { G2: [205], directed: ["a none sent"] } },
    { name: "a none stored raises the error of sending it", file: E, from: "(t.k === \"opaque\" || t.k === \"date\") && (v === null", to: "t.k === \"opaque\" && (v === null", by: { G2: [43], directed: ["a variable set to none again"] } },
    { name: "the range of a stored or sent date not checked", file: E, from: "if (!this.branch(ok)) throw new RuntimeErr(`${what} is outside", to: "if (t.k === \"int\" && !this.branch(ok)) throw new RuntimeErr(`${what} is outside", by: { G2: [45], directed: ["a field one unit before the range"] } },
    { name: "a duration literal added in ms", file: E, from: UNIT, to: "if (e.unit && e.r.k !== \"dur\") r = (r as number) / e.unit;", by: { G2: [70], directed: ["units and durations count the same"] } },
    { name: "a value of a duration type added in ms", file: E, from: UNIT, to: "if (e.unit && e.r.k === \"dur\") r = (r as number) / e.unit;", by: { G2: [197], directed: ["the last value of a duration field"] } },
    { name: "a duration field always of its first value", file: E, from: "case \"duration\": return t.values;", to: "case \"duration\": return t.values.slice(0, 1);", by: { G2: [233], directed: ["the last value of a duration field"] } },
    { name: "the last unit of a range never sent", file: E, from: "hi: BigInt(t.n - 1) });", to: "hi: BigInt(Math.max(0, t.n - 2)) });", by: { G2: [35], directed: ["a store one unit after the range"] } },
    { name: "a counterexample with its dates as indices", file: E, from: "s.act.values, \"out\") as Value[]", to: "s.act.values, \"out\").map((_x, i) => (s.act as { values: Value[] }).values[i])", by: { G2: [5], directed: ["a none on the left of '<'"] } },
    { name: "the dates left out of the check of a renamed counterexample", file: E, from: " || (t.k === \"date\" && v !== null) ? `$=${v}`", to: " ? `$=${v}`", by: { G2: [9] } },
    // an engine that ignores the date: the cells of run-e4.ts --dates name what replaces it
    { name: "the first unit stored for any date", file: E, from: STORED, to: "null : this.checked(t, t.k === \"date\" ? this.cst(0n) : v, `'${s.name}'`, where);", by: { G2: [105], directed: ["a store one unit after the range"] } },
    { name: "the last unit stored for any date", file: E, from: STORED, to: "null : this.checked(t, t.k === \"date\" ? this.cst(BigInt(t.n - 1)) : v, `'${s.name}'`, where);", by: { G2: [105], directed: ["a store beyond 2^53 units"] } },
    { name: "the first unit sent for any date", file: E, from: SENT, to: "this.checked(msg.fields[i].type, msg.fields[i].type.k === \"date\" && this.eval(a, st, env, sends, choose) !== null ? this.cst(0n) : this.eval(a, st, env, sends, choose), `field", by: { G2: [70], directed: ["a field one unit before the range"] } },
  ];
  /** the random programs a mutation is found on */
  const seeds = Array.from({ length: FOCI.length * 60 }, (_, i) => i + 1), programs = new Map<number, { g: ReturnType<typeof generateDates>; e2: E4Result }>();
  const program = (seed: number) => { if (!programs.has(seed)) { const g = generateDates(seed); programs.set(seed, { g, e2: check(g.service, g.component) }); } return programs.get(seed)!; };
  await eachMutant(MUTATIONS, async (m, mutated, load) => {
    const build = m.file === "check/calendar-table.ts" ? ((await load(m.file)) as { buildTable: typeof buildTable }).buildTable : buildTable;
    const gates: Record<Gate, MutantGate> = {
      G2: { programs: () => seeds, bad: (x) => { const { g, e2 } = program(x as number); return e2.result === "inconclusive" ? null : compareE4(g.service, g.component, e2, mutated, !g.copies).bad?.why ?? null; } },
      directed: { programs: () => DIRECTED.map((d) => d.name), bad: (x) => rowBad(mutated, DIRECTED.findIndex((d) => d.name === x)) },
      bits: { bad: () => { try { return bitsBad(mutated, true)[0]?.replace(/: .*/, "") ?? null; } catch { return "an internal error"; } } },
      check: { bad: () => {
        const d = DIRECTED.find((x) => x.name === "two date types of one length")!;
        try { mutated(d.svc, d.comp, { engine: "bdd" }); return null; } catch (e) { return /^internal error: E4: a calendar table gives/.test((e as Error).message) ? (e as Error).message : null; }
      } },
      rows: { bad: () => rowsBad(build) },
      budget: { bad: () => { try { return budgetBad(mutated)[0] ?? null; } catch { return "an internal error"; } } },
    };
    const { ok, text } = foundBy(m.name, (m as (typeof MUTATIONS)[number]).by, gates, process.argv.includes("--find"));
    line(ok, text);
  }, true);
}

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
