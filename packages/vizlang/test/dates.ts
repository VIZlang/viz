// Self-test of integer dates as data (F5b, AT15 in part; docs/design/0.1-language.md): the date type and its
// literals, the calendar table (add_months across month ends and February in leap and common years, weekday,
// month_start, day_start), arithmetic and comparisons, none, ranges, what the typechecker rejects, the wire and
// trace forms, and a counterexample that names its date. `now(D)`, timers at a date and the horizon come with the
// clock (step 10b). The calendar's domain (O6 of docs/design/item5-proof.md): the coded error outside it, and the
// mutations of the check that the gate refuses.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RuntimeErr, calendar } from "../src/check/impl.js";
import { check, runComponent } from "../src/check/oracle.js";
import { addMonths, dayStart, datesOf, format, monthStart, parseLocal, parseUnit, weekday } from "../src/lang/dates.js";
import { checkNames } from "./names.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}${"detail" in r ? ": " + r.detail : ""}`;
const errs = (r: R) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : r.result);

// a type of days over 2027-2028 (a common year, then a leap year), and one of hours
const day = (s: string) => parseLocal(s) as number;
const D = { g: 86_400_000, a: day("2027-01-01"), n: 731, off: 0 };
const H = { g: 3_600_000, a: day("2027-01-01"), n: 24 * 731, off: -180 };
const idx = (s: string, t = D) => parseUnit(s, t, "x") as number;

console.log("[the calendar table]");
{
  // add_months from the 29th, 30th and 31st, across February of a common year (2027) and a leap year (2028)
  const cases: [string, number, string][] = [
    ["2027-01-29", 1, "2027-02-28"], ["2027-01-30", 1, "2027-02-28"], ["2027-01-31", 1, "2027-02-28"],
    ["2028-01-29", 1, "2028-02-29"], ["2028-01-30", 1, "2028-02-29"], ["2028-01-31", 1, "2028-02-29"],
    ["2027-01-31", 2, "2027-03-31"], ["2027-03-31", 1, "2027-04-30"], ["2027-03-31", -1, "2027-02-28"],
    ["2028-02-29", 12, "2029-02-28"], ["2027-12-31", 2, "2028-02-29"], ["2028-05-31", -3, "2028-02-29"],
    ["2027-08-15", 0, "2027-08-15"], ["2027-11-30", 3, "2028-02-29"],
  ];
  let bad = "";
  for (const [from, n, want] of cases) {
    const got = format(addMonths(idx(from), n, D), D);
    if (got !== want && !bad) bad = `add_months(@${from}, ${n}) = @${got}, want @${want}`;
  }
  line(!bad, `add_months clamps to the month's last day (${cases.length} cases)${bad ? ": " + bad : ""}`);
  // the time of day is kept, with hours
  line(format(addMonths(idx("2027-01-31T09:00", H), 1, H), H) === "2027-02-28T09:00", "add_months keeps the time of day");
  // weekday: 2027-01-01 is a Friday (4); every day of the range against a count from it
  let wbad = "";
  for (let i = 0; i < D.n; i++) if (weekday(i, D) !== (4 + i) % 7 && !wbad) wbad = `weekday(@${format(i, D)}) = ${weekday(i, D)}`;
  line(!wbad && weekday(idx("2028-02-29"), D) === 1, `weekday across the range, 0 for Monday (2028-02-29 is a Tuesday)${wbad ? ": " + wbad : ""}`);
  line(format(monthStart(idx("2028-02-29"), D), D) === "2028-02-01" && format(monthStart(idx("2027-12-31T23:00", H), H), H) === "2027-12-01T00:00",
    "month_start, of days and of hours");
  line(format(dayStart(idx("2027-03-14T17:00", H), H), H) === "2027-03-14T00:00" && dayStart(idx("2027-03-14"), D) === idx("2027-03-14"), "day_start");
}

console.log("[the calendar's domain]");
{
  // the ends of the domain, computed here in exact integers: local ms in [-8.64e15 + 31 days, 8.64e15)
  const big = (x: number | string) => BigInt(x);
  const MAX = big("8640000000000000"), DAYS31 = big(31 * 86_400_000);
  const ceil = (n: bigint, d: bigint) => { const q = n / d; return q * d < n ? q + big(1) : q; };
  const specs = [
    { ...D, name: "days" }, { ...H, name: "hours" },
    { g: 60_000, a: day("2027-01-01T00:01"), n: 10, off: 0, name: "minutes" },
    { g: 1, a: day("0001-01-01"), n: 10, off: 0, name: "ms from 0001" }, { g: 1, a: day("9999-12-31T23:59:59.999"), n: 1, off: 0, name: "ms at the end of 9999" },
    { g: 86_400_000, a: day("0001-01-01"), n: 10, off: 0, name: "days from 0001" }, { g: 86_400_000, a: day("9999-12-31"), n: 1, off: 0, name: "days at 9999-12-31" },
  ];
  type Calendar = typeof calendar;
  const outcome = (cal: Calendar, name: string, i: number | bigint, n: number, s: (typeof specs)[number]): string => {
    try { const r = cal(name, i, n, s, "line 7"); return Number.isSafeInteger(r) ? "value" : `not an integer: ${r}`; } catch (e) {
      return e instanceof RuntimeErr ? `${e.code} at ${e.where}` : `${(e as Error).name}: ${(e as Error).message}`;
    }
  };
  const OUT = "runtime.calendar_out_of_range at line 7", MONTHS = "runtime.months_out_of_range at line 7";
  let cases = 0;
  /** the first wrong outcome of `cal`, or "" */
  const gate = (cal: Calendar): string => {
    cases = 0;
    const want = (name: string, i: number | bigint, n: number, s: (typeof specs)[number], w: string): string => {
      cases++;
      const got = outcome(cal, name, i, n, s);
      return got === w ? "" : `${name}(${i}, ${n}) on ${s.name}: ${got}, want ${w}`;
    };
    for (const s of specs) {
      const lo = Number(ceil(-MAX + DAYS31 - big(s.a), big(s.g))), hi = Number(ceil(MAX - big(s.a), big(s.g))) - 1;
      const perDay = 86_400_000 / s.g;
      const list: string[] = [];
      for (const i of [lo, lo + 1, hi - 1, hi, 0]) {
        for (const f of ["month_start", "day_start", "weekday"]) list.push(want(f, i, 0, s, "value"));
        // the values: the start of the month is at most 30 days and a part before, the start of the day less than one
        try {
          const m = i - cal("month_start", i, 0, s), d = i - cal("day_start", i, 0, s), w = cal("weekday", i, 0, s);
          if (!(m >= 0 && m < 31 * perDay && d >= 0 && d < perDay && w >= 0 && w <= 6)) list.push(`${s.name}, unit ${i}: month_start ${m} units before, day_start ${d}, weekday ${w}`);
        } catch { /* refused: listed above */ }
      }
      // add_months from both ends: a result inside the years 0001 to 9999, and one beyond them
      list.push(want("add_months", hi, -12 * 270_000, s, "value"), want("add_months", lo, 12 * 275_000, s, "value"),
        want("add_months", hi, 0, s, MONTHS), want("add_months", lo, 0, s, MONTHS));
      // one unit outside, and beyond, up to units that are bigints; add_months refuses the date before its months
      const huge = big(Number.MAX_SAFE_INTEGER) + big(1);
      for (const i of [lo - 1, hi + 1, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, -huge, huge, huge * huge]) {
        for (const f of ["month_start", "day_start", "weekday"]) list.push(want(f, i, 0, s, OUT));
        for (const n of [-12 * 270_000, 0, 1, 12 * 275_000]) list.push(want("add_months", i, n, s, OUT));
      }
      const bad = list.find((x) => x);
      if (bad) return bad;
    }
    return want("add_months", null as never, 1, specs[0], "runtime.date_none at line 7");
  };
  const bad = gate(calendar);
  line(!bad, `inside the domain an integer (or months_out_of_range), outside runtime.calendar_out_of_range (${cases} calls over ${specs.length} date types)${bad ? ": " + bad : ""}`);

  // the mutations: each a copy of the calendar and of check/impl.ts with one change; the gate refuses every one, by the
  // call that it names and what that call gives
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-dates-"));
  fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}\n');
  const GUARD = "if (!inCalendar(d, spec)) throw";
  const muts: [string, "check/impl.ts" | "lang/dates.ts", string, string, string][] = [
    ["no check", "check/impl.ts", GUARD, "if (false) throw", "month_start(-100020789, 0) on days: value"],
    ["day_start not checked", "check/impl.ts", GUARD, 'if (name !== "day_start" && !inCalendar(d, spec)) throw', "day_start(-100020789, 0) on days: value"],
    ["weekday not checked", "check/impl.ts", GUARD, 'if (name !== "weekday" && !inCalendar(d, spec)) throw', "weekday(-100020789, 0) on days: value"],
    ["month_start not checked", "check/impl.ts", GUARD, 'if (name !== "month_start" && !inCalendar(d, spec)) throw', "month_start(-100020789, 0) on days: value"],
    ["add_months not checked", "check/impl.ts", GUARD, 'if (name !== "add_months" && !inCalendar(d, spec)) throw', "add_months(-100020789, -3240000) on days: runtime.months_out_of_range at line 7"],
    ["another code", "check/impl.ts", "runtime.calendar_out_of_range", "runtime.months_out_of_range", "month_start(-100020789, 0) on days: runtime.months_out_of_range at line 7"],
    ["no line", "check/impl.ts", "beyond the dates the calendar covers`, where,", "beyond the dates the calendar covers`, undefined,", "month_start(-100020789, 0) on days: runtime.calendar_out_of_range at undefined"],
    ["one instant more at the end", "lang/dates.ts", "t < DATE_MAX;", "t <= DATE_MAX;", "month_start(99979181, 0) on days: value"],
    ["no end", "lang/dates.ts", " && t < DATE_MAX;", ";", "month_start(99979181, 0) on days: value"],
    ["the first month kept", "lang/dates.ts", "t >= -DATE_MAX + 31 * DAY", "t >= -DATE_MAX", "month_start(-100020789, 0) on days: value"],
    ["no start", "lang/dates.ts", "t >= -DATE_MAX + 31 * DAY && ", "", "month_start(-100020789, 0) on days: value"],
    ["a day less at the start", "lang/dates.ts", "+ 31 * DAY", "+ 32 * DAY", "month_start(-100020788, 0) on days: runtime.calendar_out_of_range at line 7"],
    ["a bigint not refused", "lang/dates.ts", 'if (typeof i === "bigint") return false;', "i = i as number;", "month_start(-9007199254740992, 0) on days: TypeError: Cannot mix BigInt and other types, use explicit conversions"],
  ];
  const at = (rel: string) => pathToFileURL(path.join(src, rel)).href;
  for (const [k, [name, file, from, to, by]] of muts.entries()) {
    const dir = path.join(tmp, `m${k}`);
    fs.mkdirSync(dir);
    let applied = 0;
    for (const f of ["check/impl.ts", "lang/dates.ts"]) {
      let text = fs.readFileSync(path.join(src, f), "utf8");
      if (f === file) { const was = text; applied = was.split(from).length - 1; text = was.replace(from, () => to); checkNames(name, f, was, text); }
      // the copy reads the mutated calendar, and every other module (RuntimeErr's own is the copy's) from the sources
      text = text.replace(/from "(\.[^"]*)"/g, (_m, rel: string) =>
        `from ${JSON.stringify(rel === "../lang/dates.js" ? "./dates.ts" : at(path.posix.join(path.posix.dirname(f), rel)))}`);
      fs.writeFileSync(path.join(dir, path.basename(f)), text);
    }
    const mod = (await import(pathToFileURL(path.join(dir, "impl.ts")).href)) as { calendar: Calendar; RuntimeErr: typeof RuntimeErr };
    const cal: Calendar = (...a) => { try { return mod.calendar(...a); } catch (e) { throw e instanceof mod.RuntimeErr ? new RuntimeErr(e.message, e.where, { code: e.code! }) : e; } };
    const found = gate(cal);
    line(applied === 1 && found.startsWith(`${by}, want `), `mutation "${name}" refused: ${applied === 1 ? found.startsWith(`${by}, want `) ? found : found ? `by another call, ${found}, and not by ${by}` : "NOT caught" : `the text occurs ${applied} times`}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("[literals, the wire and the trace]");
{
  line(parseLocal("2027-02-29") === "'2027-02-29': 2027-02 has 28 days" && typeof parseLocal("2028-02-29") === "number", "2027-02-29 is not a date, 2028-02-29 is");
  line(parseUnit("2027-01-05T12:00", D, "d") === "d = 2027-01-05T12:00 is not on a unit boundary of the type", `off a boundary: ${parseUnit("2027-01-05T12:00", D, "d")}`);
  line(parseUnit("2029-01-01", D, "d") === "d = 2029-01-01 is outside the range 2027-01-01 .. 2028-12-31", `out of the range: ${parseUnit("2029-01-01", D, "d")}`);
  line(typeof parseUnit(4, D, "d") === "string" && parseUnit("@2027-01-05", D, "d") === 4 && parseUnit("2027-01-05", D, "d") === 4, "a date is a string, with or without '@'");
  const fs = [{ name: "d", type: { k: "date", ...D } }, { name: "n", type: { k: "int" } }];
  line(JSON.stringify(datesOf(fs, [4, 7], "out")) === `["2027-01-05",7]` && JSON.stringify(datesOf(fs, ["2027-01-05", 7], "in")) === "[4,7]", "a message's dates to and from the wire");
  line(format(idx("2027-03-14T17:00", H), H) === "2027-03-14T17:00", "a unit of hours is written with its time");
}

// ---- in a component
const svc = (types: string, fields: string, props = "") => `
${types}
contract C {
  message Go(${fields})
  message Ok(d: Day)
  message Bad
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
${props}
}
`;
const comp = (vars: string, body: string) => `
component X for S {
${vars}
  on cli?Go ${body}
}
`;
const DAY = "type Day = date 1d in @2027-01-01 .. @2027-01-31 zone +00:00";

console.log("[in a component]");
{
  // the first Sunday of January 2027 is the 3rd: the counterexample names it
  const s = svc(DAY, "d: Day", "  property no_sunday: never cli!Bad");
  const c = comp("", "(d) {\n  if weekday(d) == 6 { send cli!Bad } else { send cli!Ok(d) }\n}");
  const r = check(s, c);
  const act = r.result === "violation" ? JSON.stringify(r.steps[1]?.act) : "";
  line(r.result === "violation" && r.property === "no_sunday" && act.includes(`"values":["@2027-01-03"]`), `a Sunday reaches Bad, and the trace writes the date: ${show(r)} ${act}`);
  if (r.result === "violation") {
    const x = runComponent(s, c, { trace: r.steps } as never) as { result: string; property?: string };
    line(x.result === "violation" && x.property === "no_sunday", `viz run replays it from the trace's dates (${x.result})`);
  }
  // arithmetic: d + 7, d + 7d, d - d, comparisons with literals; a week later is still in January only up to the 24th
  const c2 = comp("  var first: Day", "(d) {\n  if first == none { first = d }\n  if d + 7d - d == 7 and d + 7 == d + 7d and (d <= @2027-01-24) == (d + 7 <= @2027-01-31) { send cli!Ok(d) } else { send cli!Bad }\n}");
  const r2 = check(s, c2);
  line(r2.result === "proved", `d + 7 == d + 7d, d + 7d - d == 7, comparisons with literals: ${show(r2)}`);
  // a date past the range is a runtime error where it is sent, with the date
  const r3 = check(svc(DAY, "d: Day"), comp("", "(d) {\n  send cli!Ok(d + 30)\n}"));
  line(r3.result === "violation" && r3.kind === "runtime_error" && /@2027-02-01 is outside Day \(@2027-01-01 \.\. @2027-01-31\)/.test(r3.detail ?? ""), `one unit past the range: ${show(r3)}`);
  const r4 = check(svc(DAY, "d: Day"), comp("", "(d) {\n  send cli!Ok(add_months(d, 1))\n}"));
  line(r4.result === "violation" && r4.kind === "runtime_error" && /@2027-02-01 is outside Day/.test(r4.detail ?? ""), `a month later is past January: ${show(r4)}`);
  const r4b = check(svc(DAY, "d: Day"), comp("", "(d) {\n  if add_months(d, 1) - d >= 28 and add_months(d, 1) - d <= 31 { send cli!Ok(d) } else { send cli!Bad }\n}"));
  line(r4b.result === "proved", `a month is 28 to 31 days, past the range as an intermediate value: ${show(r4b)}`);
  // a date beyond 2^53 units is a located runtime error, not a crash
  const r3b = check(svc(DAY, "d: Day"), comp("", "(d) {\n  send cli!Ok(d + 9007199254740991 + 1)\n}"));
  line(r3b.result === "violation" && r3b.kind === "runtime_error" && /line 5\).*units from the first, outside Day/.test(r3b.detail ?? ""), `a date past 2^53 units: ${show(r3b)}`);
  // a calendar function outside its domain (O6): the same coded error whatever reads the result, in check and viz run.
  // Without the check the first was a violation of never cli!Bad and the second proved, both from a comparison with NaN,
  // and the third an error of the JavaScript engine
  const never = svc(DAY, "d: Day", "  property no_bad: never cli!Bad");
  for (const [f, body] of [
    ["add_months", "if add_months(d + 100000000, 1) > d { send cli!Ok(d) } else { send cli!Bad }"],
    ["add_months", "if add_months(d + 100000000, 1) > d { send cli!Bad } else { send cli!Ok(d) }"],
    ["add_months", "if add_months(d + 100000000, 1) - d > 0 { send cli!Ok(d) } else { send cli!Bad }"],
    ["month_start", "if month_start(d + 9007199254740991 + 1) > d { send cli!Ok(d) } else { send cli!Bad }"],
    ["day_start", "if day_start(d - 200000000) < d { send cli!Ok(d) } else { send cli!Bad }"],
    ["weekday", "if weekday(d + 100000000) <= 6 { send cli!Bad } else { send cli!Ok(d) }"],
  ]) {
    const c = comp("", `(d) {\n  ${body}\n}`);
    const r = check(never, c) as R & { code?: string };
    const x = r.result === "violation" ? runComponent(never, c, { trace: r.steps } as never) as { result: string; code?: string; message?: string; where?: string } : undefined;
    line(r.result === "violation" && r.kind === "runtime_error" && r.code === "runtime.calendar_out_of_range" && /line 5\)/.test(r.detail ?? "")
      && x?.result === "violation" && x.code === r.code && x.where === "line 5" && !!x.message && (r.detail ?? "").endsWith(`(line 5): ${x.message}`), `${f} outside the calendar's domain: ${show(r)}; viz run: ${x?.result} ${x?.code} at ${x?.where}`);
  }
  // a field over more units than the state budget: a resource limit, before any unit is listed
  const wide = check(svc("type Day = date 1ms in @2027-01-01 .. @2027-03-01 zone +00:00", "d: Day").replace("message Ok(d: Day)", "message Ok"), comp("", "(d) {\n  send cli!Ok\n}"));
  line(wide.result === "inconclusive" && /5097600001 units, more than the state budget/.test("reason" in wide ? String(wide.reason) : ""), `a range of 5097600001 units: ${show(wide)} ${"reason" in wide ? wide.reason : ""}`);
  // a wide date the component sends is not enumerated: no limit
  const out = check(svc(DAY + "\ntype Wide = date 1ms in @2027-01-01 .. @2027-03-01 zone +00:00", "d: Day").replace("message Ok(d: Day)", "message Ok(w: Wide)"),
    comp("", "(d) {\n  send cli!Ok(@2027-01-01)\n}"));
  line(out.result === "proved", `a wide date only the component sends: ${show(out)}`);
  // two date fields of 40 units each, 1600 combinations, over a budget of 1000 states
  const two = check(svc("type Day = date 1d in @2027-01-01 .. @2027-02-09 zone +00:00", "d: Day, e: Day"), comp("", "(d, e) {\n  send cli!Ok(d)\n}"), { maxStates: 1000 });
  line(two.result === "inconclusive" && /1600 combinations, more than the state budget of 1000/.test("reason" in two ? String(two.reason) : ""), `two date fields, 1600 combinations: ${show(two)}`);
  // none: compared with == only; ordered, a runtime error
  const r5 = check(svc(DAY, "d: Day"), comp("  var last: Day", "(d) {\n  if last < d { send cli!Bad } else { send cli!Ok(d) }\n  last = d\n}"));
  line(r5.result === "violation" && r5.kind === "runtime_error" && /a date in '<' is none/.test(r5.detail ?? ""), `a none date in '<': ${show(r5)}`);
}

console.log("[what is rejected]");
{
  const s = svc(DAY + "\ntype Week = date 7d in @2027-01-04 .. @2027-12-27 zone +00:00\ntype Hour = date 1h in @2027-01-01 .. @2027-01-02 zone -03:00", "d: Day, w: Week, h: Hour");
  const cases: [string, string, string, string][] = [
    ["a literal off the unit", "  var x: Day", "(d, w, h) { x = @2027-01-05T12:00  send cli!Ok(d) }", "not on a unit boundary of Day"],
    ["a literal outside the range, stored", "  var x: Day", "(d, w, h) { x = @2027-02-01  send cli!Ok(d) }", "@2027-02-01 is outside Day"],
    ["two date types compared", "", "(d, w, h) { if d < w { } send cli!Ok(d) }", "cannot compare Day with Week"],
    ["a duration that is not whole units", "", "(d, w, h) { send cli!Ok(d + 12h) }", "12h is not a whole number of units of Day"],
    ["a product of dates", "", "(d, w, h) { send cli!Ok(d * 2) }", "dates take no '*'"],
    ["add_months on weeks", "", "(d, w, h) { if add_months(w, 1) == w { } send cli!Ok(d) }", "'add_months' needs a unit that divides a day"],
    ["a date sum of two dates", "", "(d, w, h) { send cli!Ok(d + d) }", "takes a number of units or a duration"],
    ["a literal first", "", "(d, w, h) { if @2027-01-05 + 1 == d { } send cli!Ok(d) }", "a date literal takes the type of the date it meets"],
    ["none in an ordering", "", "(d, w, h) { if d < none { } send cli!Ok(d) }", "compared with none by == and != only"],
    ["a literal compared with none", "", "(d, w, h) { if none == @2027-01-05 { } send cli!Ok(d) }", "a date literal is compared with a date"],
    ["two literals compared", "", "(d, w, h) { if @2027-01-05 < @2027-01-06 { } send cli!Ok(d) }", "a date literal takes the type of the date it meets"],
  ];
  for (const [what, vars, body, frag] of cases) {
    const r = check(s, comp(vars, body));
    line(r.result === "error" && errs(r).includes(frag), `${what}: ${errs(r)}`);
  }
  const decl: [string, string, string][] = [
    ["an empty range", "type Day = date 1d in @2027-02-01 .. @2027-01-01 zone +00:00", "an empty date range: @2027-02-01 .. @2027-01-01"],
    ["a last unit off the grid", "type Day = date 7d in @2027-01-04 .. @2027-01-12 zone +00:00", "is not a whole number of 7d after the first"],
    ["a first unit off its day's grid", "type Day = date 1h in @2027-01-01T09:30 .. @2027-01-02T09:30 zone +00:00", "the first unit @2027-01-01T09:30 is not on a boundary of 1h in its day"],
    ["a week that does not start at midnight", "type Day = date 7d in @2027-01-04T06:00 .. @2027-01-11T06:00 zone +00:00", "the first unit starts at midnight"],
    ["no zone", "type Day = date 1d in @2027-01-01 .. @2027-01-31", "needs its offset from UTC"],
    ["a date that does not exist", "type Day = date 1d in @2027-02-30 .. @2027-03-31 zone +00:00", "2027-02 has 28 days"],
    ["a signed minute in the offset", "type Day = date 1d in @2027-01-01 .. @2027-01-31 zone +00:-30", "with two digits each"],
    ["a one-digit hour in the offset", "type Day = date 1d in @2027-01-01 .. @2027-01-31 zone +3:00", "with two digits each"],
  ];
  for (const [what, t, frag] of decl) {
    const r = check(svc(t, "d: Day"), comp("", "(d) { send cli!Ok(d) }"));
    line(r.result === "error" && errs(r).includes(frag), `${what}: ${errs(r)}`);
  }
  // `date` stays a name elsewhere
  const r = check(svc(DAY, "date: Day"), comp("", "(date) { send cli!Ok(date) }"));
  line(r.result === "proved", `a field named 'date': ${show(r)}`);
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
