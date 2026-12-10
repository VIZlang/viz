// Self-test of integer dates as data (F5b, AT15 in part; docs/design/0.1-language.md): the date type and its
// literals, the calendar table (add_months across month ends and February in leap and common years, weekday,
// month_start, day_start), arithmetic and comparisons, none, ranges, what the typechecker rejects, the wire and
// trace forms, and a counterexample that names its date. `now(D)`, timers at a date and the horizon come with the
// clock (step 10b).
import { check, runComponent } from "../src/check/oracle.js";
import { addMonths, dayStart, datesOf, format, monthStart, parseLocal, parseUnit, weekday } from "../src/lang/dates.js";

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
