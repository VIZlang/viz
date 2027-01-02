// Named time zones in the language and the checker (item 4, milestones M2 and M3; docs/design/item4-proof.md): what the
// parser and the typechecker take and refuse, the units of a zone in `viz run` around a gap, an overlap, a midnight, a
// skipped day and the ends of the footer's rule, the start of a run (Q6), the clock's functions against the definition
// (differential/reference.ts, refUnits), gate G5 on written programs, the mutations of the rules of section 5.2, each
// failing a gate, and gate G7 on programs with fixed offsets, whose outputs were recorded before the milestone. The
// random programs of G5 are differential/run-timed.ts --zones, the record of G7 is differential/dates-golden.json; the tz
// data, f and M are in test/tz.ts.
//   npx tsx test/zones.ts
//   npx tsx test/zones.ts --hosts     the language, the runs and the written programs of G5 only: what test/tz-host.ts
//                                     compares under three host time zones
//   npx tsx test/zones.ts --record …  differential/dates-golden.ts
import { check, generate, runComponent } from "../src/check/oracle.js";
import type * as DatesT from "../src/lang/dates.js";
import * as dates from "../src/lang/dates.js";
import type * as StepT from "../src/run/step.js";
import * as steps from "../src/run/step.js";
import type * as RenderT from "../src/run/render.js";
import * as render from "../src/run/render.js";
import { DslComponent } from "../src/check/impl.js";
import { renderText } from "../src/text.js";
import { buildModel } from "../src/lang/typecheck.js";
import { parse } from "../src/lang/parser.js";
import { namedZone, tzRelease, zoneNames } from "../src/lang/zones.js";
import { generateZones, inOffsets } from "./differential/generate-zones.js";
import { rng } from "./differential/generate-timed.js";
import { type DateType, gcd, gridOf, refUnits } from "./differential/reference.js";
import { type Tool, compareDates, recordDates, recorded, runs } from "./differential/dates-golden.js";
import { compareZones } from "./differential/zones.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now();
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const at = (s: string) => dates.parseLocal(s) as number;
const REL = tzRelease();

type Err = { code?: string; message: string; line: number; column: number; file?: string };
interface Shown { start?: string; now?: string; today?: Record<string, string>; action: string; timers?: Record<string, string> }
type Outcome = { result: string; errors?: Err[]; message?: string; code?: string; range?: string; reason?: string; steps?: Shown[] };

// ---------------------------------------------------------------- the language (M2)

/** a service with the types given, whose component sends a D; `tz`: its clause */
const service = (types: string, tz = `tz ${REL}`, props = "") => `${types}
contract C { message Go  message Ok(at: D)  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }
service S {
  ${tz}
  provides cli: C
  time { timer lag 0ms }
  ${props}
}
`;
const TODAY = "component X for S {\n  on cli?Go { send cli!Ok(now(D)) }\n}\n";
const days = (z: string) => `type D = date 1d in @2027-03-27 .. @2027-03-30 zone ${z}`;

console.log("[the language]");
{
  const ok = (what: string, s: string, c = TODAY) => {
    const r = check(s, c, { maxStates: 5000 }) as Outcome;
    line(r.result === "proved", `${what}: ${r.errors?.[0].message ?? r.result}`);
  };
  /** refused with `code` at the last place `mark` is written, in the service or in the component */
  const no = (what: string, code: string, mark: string, s: string, o: { c?: string; says?: RegExp; engine?: "bdd" } = {}) => {
    const c = o.c ?? TODAY, r = check(s, c, o.engine ? { engine: o.engine } : {}) as Outcome, e = r.errors?.[0];
    const before = (e?.file === "component" ? c : s).split(mark).slice(0, -1).join(mark).split("\n");
    const here = e && e.line === before.length && e.column === before[before.length - 1].length + 1;
    line(e?.code === code && !!here && (o.says ?? /./).test(e.message), `${what}: ${e ? `${e.code}${here ? "" : ` at ${e.file ?? "service"} ${e.line}:${e.column}`}, ${e.message}` : r.result}`);
  };
  for (const z of ["Europe/Paris", "America/Argentina/Buenos_Aires", "America/Port-au-Prince", "Etc/GMT+5", "Etc/GMT-14", "Etc/UTC", "Asia/Ho_Chi_Minh"]) ok(`zone ${z}`, service(days(z)));
  ok("a comment right after the name", service(`${days("Europe/Paris")}// here`));
  ok("a release and no named zone", service(days("+01:00")));
  ok("the type declared again in the component", service(days("Europe/Paris")), `${days("Europe/Paris")}\n${TODAY}`);
  ok("words of the clause as names", service(`${days("Europe/Paris")}\ntype tz = int[0..1]`), TODAY.replace("  on", "  var zone: tz\n  on").replace("send", "zone = 1 - zone  send"));
  no("the type declared again in another zone", "type.duplicate_type", "type D", service(days("Europe/Paris")), { c: `${days("Europe/Rome")}\n${TODAY}` });
  no("the type declared again in an offset", "type.duplicate_type", "type D", service(days("Europe/Paris")), { c: `${days("+01:00")}\n${TODAY}` });
  no("no release", "type.zone_needs_tz", "Europe", service(days("Europe/Paris"), ""), { says: new RegExp(`tz ${REL}`) });
  no("no release, and the zone in the component", "type.zone_needs_tz", "Europe", service(days("+01:00"), ""), { c: `${days("Europe/Paris").replace("type D", "type F")}\n${TODAY}` });
  no("another release", "type.tz_release", "2026c", service(days("Europe/Paris"), "tz 2026c"), { says: new RegExp(REL) });
  no("another release, and no named zone", "type.tz_release", "1999ab", service(days("+01:00"), "tz 1999ab"));
  // the lexer reads d, h or s after a number as the unit of a duration
  no("a release that reads as a duration", "type.tz_release", "2026d", service(days("Europe/Paris"), "tz 2026d"), { says: /2026d/ });
  no("tz twice", "syntax.duplicate_clause", "tz", service(days("Europe/Paris"), `tz ${REL} tz ${REL}`));
  for (const [t, mark] of [["tz", "provides"], ["tz 2026", "2026\n"], ["tz 2026 f", "2026 f"], ["tz f2026", "f2026"], ["tz 26f", "26f"], ["tz 2026F", "2026F"]]) no(`'${t}'`, "syntax.tz_form", mark, service(days("Europe/Paris"), t));
  for (const z of ["Mars/Olympus", "Europe", "constructor", "Europe/Paris/x"]) no(`zone ${z}`, "type.unknown_zone", z, service(days(z)));
  no("a name that links to a zone", "type.unknown_zone", "Asia", service(days("Asia/Calcutta")), { says: /links to/ });
  no("a name in another case", "type.unknown_zone", "europe", service(days("europe/paris")), { says: /write Europe\/Paris$/ });
  for (const z of ["Europe/", "Europe/-1", "Europe/ Paris"]) no(`zone ${z}`, "syntax.zone_name_form", "Europe", service(days(z)));
  no("neither a sign nor a name", "syntax.offset_form", "2\n", service(days("2")));
  no("a range in a gap", "type.date_range_empty", "date 1h", service("type D = date 1h in @2027-03-28T02:00 .. @2027-03-28T02:00 zone Europe/Paris"));
  no("a range in a gap, of a type that nothing reads", "type.date_range_empty", "date 30min", service(`${days("+00:00")}\ntype E = date 30min in @2027-03-28T02:00 .. @2027-03-28T02:30 zone Europe/Paris`));
  no("a day that the zone skipped", "type.date_range_empty", "date 1d", service("type D = date 1d in @2011-12-30 .. @2011-12-30 zone Pacific/Apia"));
  no("ranges that meet only by their labels", "type.date_ranges_disjoint", "component", service("type D = date 1h in @2027-01-01T00:00 .. @2027-01-01T05:00 zone Asia/Tokyo\ntype E = date 1h in @2027-01-01T00:00 .. @2027-01-01T05:00 zone Europe/Paris"),
    { c: "component X for S {\n  var e: E\n  on cli?Go { e = now(E)  send cli!Ok(now(D)) }\n}\n" });
  no("--engine bdd", "type.outside_e4", "component", service(days("Europe/Paris")), { engine: "bdd", says: /it uses forms of 0\.1 \(keys, time/ });
  // a type written in place is shown with its zone, in every message
  no("a type written in place", "type.date_out_of_range", "@2030", service(days("Europe/Paris")), { c: `component X for S {\n  var v: ${days("Asia/Tokyo").slice(9)}\n  on cli?Go { v = @2030-01-01  send cli!Ok(now(D)) }\n}\n`, says: /zone Asia\/Tokyo/ });
  for (const [what, r] of [["in the service", generate(service(days("Europe/Paris")), TODAY)], ["in the component", generate(service(days("+01:00")), `${days("Asia/Tokyo").replace("type D", "type F")}\n${TODAY}`)]] as const) line(r.result === "generated", `viz gen takes a zone ${what}: ${(r as Outcome).errors?.[0].message ?? r.result}`);
}

// ---------------------------------------------------------------- viz run: units, starts and timers

/** now(D) at each instant of a run that starts at `start`, `times` ms after it */
const run = (types: string, start: string | undefined, times: number[], c = TODAY, run1 = runComponent) => {
  const trace: Record<string, unknown>[] = [];
  let t = 0;
  for (const x of times) { if (x > t || !trace.length) trace.push({ act: { type: "advance", ms: x - t } }); t = x; }
  return run1(service(types), c, { trace, ...(start !== undefined ? { start } : {}) }) as Outcome;
};
const label = (s: Shown) => (Object.values(s.today!)[0]);

console.log("[viz run: the units of a zone]");
{
  /** the first instant (UTC) and the length in ms of each unit that a run meets, stepping by `by` */
  const units = (what: string, type: string, start: string, by: number, count: number, want: [string, number][]) => {
    const r = run(`type D = date ${type}`, start, Array.from({ length: count + 1 }, (_, i) => i * by));
    const got: [string, number][] = [];
    for (const s of r.steps?.slice(1) ?? []) { const l = label(s); if (got.at(-1)?.[0] === l) got.at(-1)![1]++; else got.push([l, 1]); }
    // the last instant only shows that the unit before it ended
    const have = got.slice(0, -1).map(([l, n]) => [l, n * by]);
    line(JSON.stringify(have) === JSON.stringify(want), `${what}: ${r.message ?? have.map(([l, n]) => `${l} ${Number(n) / MIN} min`).join(", ")}`);
  };
  // the table of section 3
  units("Paris, the days of March", "1d in @2027-03-27 .. @2027-03-30 zone Europe/Paris", "@2027-03-27T00:00:00.000+01:00", HOUR, 71, [["@2027-03-27", 24 * HOUR], ["@2027-03-28", 23 * HOUR], ["@2027-03-29", 24 * HOUR]]);
  units("Paris, the days of October", "1d in @2027-10-30 .. @2027-11-02 zone Europe/Paris", "@2027-10-30T00:00:00.000+02:00", HOUR, 73, [["@2027-10-30", 24 * HOUR], ["@2027-10-31", 25 * HOUR], ["@2027-11-01", 24 * HOUR]]);
  units("Paris, the hours of the gap", "1h in @2027-03-28T00:00 .. @2027-03-28T05:00 zone Europe/Paris", "@2027-03-28T00:00:00.000+01:00", 15 * MIN, 13, [["@2027-03-28T00:00", HOUR], ["@2027-03-28T01:00", HOUR], ["@2027-03-28T03:00", HOUR]]);
  units("Paris, two hours that hold the gap", "2h in @2027-03-28T00:00 .. @2027-03-28T06:00 zone Europe/Paris", "@2027-03-28T00:00:00.000+01:00", 15 * MIN, 21, [["@2027-03-28T00:00", 2 * HOUR], ["@2027-03-28T02:00", HOUR], ["@2027-03-28T04:00", 2 * HOUR]]);
  units("Paris, the hours of the overlap", "1h in @2027-10-31T01:00 .. @2027-10-31T04:00 zone Europe/Paris", "@2027-10-31T01:00:00.000+02:00", 15 * MIN, 17, [["@2027-10-31T01:00", HOUR], ["@2027-10-31T02:00", 2 * HOUR], ["@2027-10-31T03:00", HOUR]]);
  units("Paris, the half hours of the overlap", "30min in @2027-10-31T01:30 .. @2027-10-31T03:30 zone Europe/Paris", "@2027-10-31T01:30:00.000+02:00", 15 * MIN, 13, [["@2027-10-31T01:30", 30 * MIN], ["@2027-10-31T02:00", 30 * MIN], ["@2027-10-31T02:30", 90 * MIN], ["@2027-10-31T03:00", 30 * MIN]]);
  units("Lord Howe, a shift of 30 minutes back", "1h in @2027-04-04T00:00 .. @2027-04-04T04:00 zone Australia/Lord_Howe", "@2027-04-04T00:00:00.000+11:00", 15 * MIN, 15, [["@2027-04-04T00:00", HOUR], ["@2027-04-04T01:00", 90 * MIN], ["@2027-04-04T02:00", HOUR]]);
  // the clock went from 00:01 to 23:01 of the day before: the later day starts at the first midnight
  units("St Johns, back across midnight", "1d in @2010-11-06 .. @2010-11-09 zone America/St_Johns", "@2010-11-06T00:00:00.000-02:30", HOUR, 73, [["@2010-11-06", 24 * HOUR], ["@2010-11-07", 25 * HOUR], ["@2010-11-08", 24 * HOUR]]);
  units("Sao Paulo, a midnight in a gap", "1h in @2018-11-03T22:00 .. @2018-11-04T03:00 zone America/Sao_Paulo", "@2018-11-03T22:00:00.000-03:00", 15 * MIN, 13, [["@2018-11-03T22:00", HOUR], ["@2018-11-03T23:00", HOUR], ["@2018-11-04T01:00", HOUR]]);
  units("Apia, a day skipped", "1d in @2011-12-29 .. @2012-01-01 zone Pacific/Apia", "@2011-12-29T00:00:00.000-10:00", HOUR, 48, [["@2011-12-29", 24 * HOUR], ["@2011-12-31", 24 * HOUR]]);
  {
    // time in decimals of ms: the units passed at once end at whole ms, counted in ticks of the run
    const t = "type D = date 1h in @2027-03-28T00:00 .. @2027-03-28T05:00 zone Europe/Paris", s = "@2027-03-28T00:00:00.000+01:00";
    const r = run(t, s, [0, HOUR + 0.5, 90 * MIN + 0.5, 2 * HOUR - 0.5, 2 * HOUR + 0.25, 3 * HOUR - 0.25, 3 * HOUR]), by = r.steps?.slice(1).map(label).map((l) => l.slice(12)).join(" ");
    line(by === "00:00 01:00 01:00 01:00 03:00 03:00 04:00", `decimals of ms: ${r.message ?? by}`);
  }
  units("a range that begins in a gap", "1h in @2027-03-28T02:00 .. @2027-03-28T05:00 zone Europe/Paris", "@2027-03-28T03:00:00.000+02:00", 15 * MIN, 9, [["@2027-03-28T03:00", HOUR], ["@2027-03-28T04:00", HOUR]]);

  const from = (what: string, type: string, start: string | undefined, want: { start?: string; first?: string; error?: RegExp }) => {
    const r = run(`type D = date ${type}`, start, [0]), s = r.steps?.[0];
    line(want.error ? r.result === "error" && r.code === "trace.start" && want.error.test(r.message!) : s?.start === want.start && label(s!) === want.first,
      `${what}: ${r.message ?? `${s?.start}, ${label(s!)}`}`);
    // what a trace writes is read back
    if (s?.start) { const again = run(`type D = date ${type}`, s.start, [0]).steps?.[0]; line(again?.start === s.start && label(again!) === label(s), `${what}: its start is read back`); }
  };
  const H = "1h in @2027-10-30T00:00 .. @2027-11-01T00:00 zone Europe/Paris", G = "1h in @2027-03-28T00:00 .. @2027-03-29T00:00 zone Europe/Paris";
  from("the default start", H, undefined, { start: "@2027-10-30T00:00:00.000+02:00", first: "@2027-10-30T00:00" });
  from("a start with its offset, the first time", H, "@2027-10-31T02:30:00.000+02:00", { start: "@2027-10-31T02:30:00.000+02:00", first: "@2027-10-31T02:00" });
  from("a start with its offset, the second time", H, "@2027-10-31T02:30:00.000+01:00", { start: "@2027-10-31T02:30:00.000+01:00", first: "@2027-10-31T02:00" });
  from("a start in UTC, with decimals", H, "@2027-10-31T00:59:59.9995Z", { start: "@2027-10-31T02:59:59.9995+02:00", first: "@2027-10-31T02:00" });
  from("a start without an offset, shown once", H, "@2027-10-31T03:00", { start: "@2027-10-31T03:00:00.000+01:00", first: "@2027-10-31T03:00" });
  from("a start without an offset, just before an overlap", H, "@2027-10-31T01:59:59.999", { start: "@2027-10-31T01:59:59.999+02:00", first: "@2027-10-31T01:00" });
  from("a start without an offset, shown twice (Q6)", H, "@2027-10-31T02:00", { error: /twice: write @2027-10-31T02:00\+02:00 or @2027-10-31T02:00\+01:00$/ });
  from("a start without an offset, in a gap (Q6)", G, "@2027-03-28T02:59:59.999", { error: /never shows .* from \+01:00 to \+02:00 at @2027-03-28T01:00:00\.000Z; write the offset, @2027-03-28T02:59:59\.999\+01:00 or @2027-03-28T02:59:59\.999\+02:00$/ });
  from("at the first wall time of the gap", G, "@2027-03-28T02:00", { error: /never shows .* from \+01:00 to \+02:00 at @2027-03-28T01:00:00\.000Z; write the offset, @2027-03-28T02:00\+01:00 or @2027-03-28T02:00\+02:00$/ });
  from("the same with an offset", G, "@2027-03-28T02:30+01:00", { start: "@2027-03-28T03:30:00.000+02:00", first: "@2027-03-28T03:00" });
  from("a start outside the range", G, "@2027-03-29T01:00", { error: /outside @2027-03-28T00:00 \.\. / });
  from("a start far outside the table", G, "@9999-12-31T01:00", { error: /outside/ });
  // the ends of the calendar: a local mean time in seconds, and the last unit, which ends in year 10000 (Lemma 6)
  from("the first year", "1d in @0001-01-01 .. @0001-01-03 zone Europe/Paris", undefined, { start: "@0001-01-01T00:00:00.000+00:09:21", first: "@0001-01-01" });
  from("a local mean time in seconds west of Greenwich", "1d in @1800-01-01 .. @1800-01-03 zone America/New_York", undefined, { start: "@1800-01-01T00:00:00.000-04:56:02", first: "@1800-01-01" });
  from("the last days, by the footer's rule", "1h in @9999-10-31T00:00 .. @9999-12-31T23:00 zone Europe/Paris", "@9999-10-31T02:30:00.000+01:00", { start: "@9999-10-31T02:30:00.000+01:00", first: "@9999-10-31T02:00" });
  {
    const r = run("type D = date 1h in @9999-12-31T00:00 .. @9999-12-31T23:00 zone Europe/Paris", undefined, [0, 24 * HOUR - 1, 24 * HOUR]);
    line(r.result === "stopped" && label(r.steps!.at(-1)!) === "@9999-12-31T23:00", `the last instant of year 9999: ${r.message ?? label(r.steps!.at(-1)!)}`);
    const past = run("type D = date 1h in @9999-12-31T00:00 .. @9999-12-31T23:00 zone Europe/Paris", undefined, [24 * HOUR + 1]);
    line(/outside_date_range/.test(past.message ?? ""), `and no instant after it: ${past.message}`);
    const two = "type D = date 1h in @2027-10-31T00:00 .. @2027-10-31T05:00 zone +01:00\ntype E = date 1h in @2027-10-31T00:00 .. @2027-10-31T06:00 zone Europe/Paris";
    const c = "component X for S {\n  var e: E\n  on cli?Go { e = now(E)  send cli!Ok(now(D)) }\n}\n";
    const s = run(two, "@2027-10-31T02:30", [0], c).steps?.[0];
    line(s?.start === "@2027-10-31T02:30:00.000+01:00" && s.today!.E === "@2027-10-31T02:00", `two clocks, the first in an offset: ${s?.start}, ${JSON.stringify(s?.today)}`);
  }

  {
    // the exact end of the first range that ends, where the other clock has a boundary (O4): no boundary step is taken
    // there, so both clocks show the unit that ends, whether a timer waits for the next one or not
    const [a, b, e] = ["@2027-03-28T00:00", "@2027-03-28T01:00", "@2027-03-28T05:00"];
    for (const [zone, zoneE] of [["+01:00", "+01:00"], ["Europe/Paris", "+01:00"], ["+01:00", "Europe/Paris"]]) for (const waits of [false, true]) {
      const t = `type D = date 1h in ${a} .. ${b} zone ${zone}\ntype E = date 30min in ${a} .. ${e} zone ${zoneE}`;
      const c = `component X for S {\n  timer T\n  var e: E\n  on cli?Go { e = now(E)  ${waits ? `e = ${zoneE === "Europe/Paris" ? "@2027-03-28T03:00" : "@2027-03-28T02:00"}  start T at e` : "start T after 9h"} }\n  on T { send cli!Ok(now(D)) }\n}\n`;
      const r = runComponent(service(t), c, { trace: [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }, { act: { type: "advance", ms: 2 * HOUR } }] as never }) as Outcome;
      const got = JSON.stringify(r.steps?.at(-1)?.today);
      line(got === `{"D":"${b}","E":"@2027-03-28T01:30"}`, `the end of D's range (${zone}, E in ${zoneE}), ${waits ? "a timer waiting for E's next unit" : "no timer waiting"}: ${r.message ?? got}`);
    }
  }

  // a timer at a date (5.2 (1) and (4)): at the first instant of its label, an empty one included
  const timer = (what: string, type: string, start: string, d: string, ms: number, now: string, times?: number[]) => {
    const c = `component X for S {\n  timer T\n  var d: D\n  on cli?Go { d = @${d}  start T at d }\n  on T { send cli!Ok(now(D)) }\n}\n`;
    const go = [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }];
    const trace = [...go, ...(times ?? [ms]).map((x) => ({ act: { type: "advance", ms: x } })), { act: { type: "timer", timer: "T" } }];
    const r = runComponent(service(`type D = date ${type}`), c, { trace, start }) as Outcome;
    const early = runComponent(service(`type D = date ${type}`), c, { trace: [...go, { act: { type: "advance", ms: ms - 1 } }, { act: { type: "timer", timer: "T" } }], start }) as Outcome;
    const late = runComponent(service(`type D = date ${type}`), c, { trace: [...go, { act: { type: "advance", ms: ms + 1 } }], start }) as Outcome;
    // the step that fires it, and the one before, at the same instant, are in the unit that begins there
    const last = r.steps?.at(-1), shown = [r.steps?.at(-2), last].map((s) => s && label(s));
    line(r.result === "stopped" && shown.every((l) => l === now) && early.result === "error" && /is not enabled/.test(early.message!) && late.result === "error" && /beyond the deadline of timer 'T' plus the lag/.test(late.message!),
      `${what}: ${r.message ?? `fires ${ms / MIN} min after the start, now(D) is ${shown.join(", then ")}`}; 1 ms before: ${early.message}; 1 ms after: ${late.message}`);
  };
  const GAP = "1h in @2027-03-27T00:00 .. @2027-03-29T00:00 zone Europe/Paris";
  timer("a timer at an empty label", GAP, "@2027-03-28T00:30:00.000+01:00", "2027-03-28T02:00", 90 * MIN, "@2027-03-28T03:00");
  timer("a timer after a gap", GAP, "@2027-03-28T00:30:00.000+01:00", "2027-03-28T04:00", 150 * MIN, "@2027-03-28T04:00");
  timer("the same, time passing in parts", GAP, "@2027-03-28T00:30:00.000+01:00", "2027-03-28T04:00", 150 * MIN, "@2027-03-28T04:00", [20 * MIN, 70 * MIN, 60 * MIN]);
  timer("a timer after an overlap", H, "@2027-10-31T00:30:00.000+02:00", "2027-10-31T04:00", 270 * MIN, "@2027-10-31T04:00");
  {
    // two timers waiting for dates of one clock, the later date first: time stops at the earlier one, an empty hour
    const c = "component X for S {\n  timer T\n  timer U\n  var d: D\n  on cli?Go { d = @2027-03-28T05:00  start T at d  d = @2027-03-28T02:00  start U at d }\n  on T { send cli!Ok(now(D)) }\n  on U { }\n}\n";
    const go = [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }];
    const two = (tail: unknown[]) => runComponent(service(`type D = date ${GAP}`), c, { trace: [...go, ...tail] as never, start: "@2027-03-28T00:00:00.000+01:00" }) as Outcome;
    const U = { act: { type: "timer", timer: "U" } }, T = { act: { type: "timer", timer: "T" } }, pass = (ms: number) => ({ act: { type: "advance", ms } });
    const r = two([pass(2 * HOUR), U, pass(2 * HOUR), T]), by = r.steps?.map(label).slice(3).join(" ");
    line(r.result === "stopped" && by === "@2027-03-28T03:00 @2027-03-28T03:00 @2027-03-28T05:00 @2027-03-28T05:00", `two timers of one clock: ${r.message ?? by}`);
    const over = two([pass(4 * HOUR), T]);
    line(over.result === "error" && /beyond the deadline of timer 'U' plus the lag/.test(over.message!), `and time does not pass the earlier one: ${over.message}`);
  }
  {
    // the end of the range, reached inside a gap: the empty 02:00 has the instant of the end of the span, which no step
    // reaches, so a timer at it is armed and never fires (5.2 (1)); with one more unit in the range it fires
    const c = "component X for S {\n  timer T\n  var d: D\n  on cli?Go { d = @2027-03-28T02:00  start T at d }\n  on T { send cli!Ok(now(D)) }\n}\n";
    const go = [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }, { act: { type: "advance", ms: HOUR } }, { act: { type: "timer", timer: "T" } }];
    const until = (b: string, prop: string) => [`type D = date 1h in @2027-03-28T01:00 .. @2027-03-28T${b} zone Europe/Paris`, `property p: ${prop}`];
    const go2 = (b: string) => runComponent(service(until(b, "")[0]), c, { trace: go as never }) as Outcome;
    const tail = go2("02:00"), inside = go2("03:00");
    line(tail.result === "error" && /timer.*outside_date_range/.test(tail.message!), `a timer at an empty last unit does not fire: ${tail.message}`);
    line(inside.result === "stopped" && label(inside.steps!.at(-1)!) === "@2027-03-28T03:00", `with 03:00 in the range it fires: ${inside.message ?? label(inside.steps!.at(-1)!)}`);
    const verdict = (b: string, prop: string) => { const [t, p] = until(b, prop); const r = check(service(t, undefined, p), c) as Outcome & { kind?: string }; return r.kind ?? r.result; };
    // the horizon: what is owed at the end of the range is not reported, and what is due inside it is
    const got = [verdict("02:00", "after cli?Go respond cli!Ok"), verdict("02:00", "after cli?Go respond cli!Ok within 30min"), verdict("03:00", "after cli?Go respond cli!Ok within 1h")];
    line(got.join() === "proved,property,proved", `the answer from that timer: owed at the end of the range, due inside it, and with the unit after it: ${got.join(", ")}`);
  }
}

// ---------------------------------------------------------------- the clock's functions against the definition

type Zoned = DateType & { zone: DatesT.NamedZone };
/** Random types around random transitions of every kind, offsets in seconds and the footer's rule included, and what
 *  `Clocks` computes of them against the units of the definition: null, or the first difference */
function clocksAgree(D: typeof DatesT, count: number, seen: { compared: number; dates: number; between?: number; on?: number } = { compared: 0, dates: 0 }): string | null {
  // 5.2 (2): labels off the hours of three shifts forward of an hour, which cut more segments than the span has units
  const three: DatesT.ZoneTable = dates.tableOf([100 * HOUR, 200 * HOUR, 300 * HOUR], [0, HOUR, 2 * HOUR, 3 * HOUR]);
  const long = new D.Clocks([{ name: "D", g: HOUR, a: 30 * MIN, n: 3900, zone: { name: "Synthetic", release: "none", table: three } }]);
  if (long.maxSegments() < long.segments) return `three shifts forward: at most ${long.maxSegments()} segments, and there are ${long.segments}`;
  // the ends of units held to a tick: a fixed offset, whose first end is on one and the second is not, and an end that the
  // jump of the clock at 0:01 reaches 1 min after an hour, with those before and after it 5 min apart
  const off = (name: string, days: number, min: number): Zoned => ({ k: "date", name, g: days * DAY, a: Date.UTC(2027, 0, 1), n: days === 1 ? 5 : 11, off: min }) as unknown as Zoned;
  const spring = { g: 5 * MIN, a: Date.UTC(2007, 2, 10, 23), n: 49 };
  for (const [what, tick, cs] of [["a fixed offset", 1e7, [off("E", 10, 0), off("D", 1, 440)]], ["the jump at 0:01", 1e5, [{ k: "date", name: "D", ...spring, zone: namedZone("America/St_Johns", spring)! }]]] as [string, number, Zoned[]][]) {
    const c = new D.Clocks(cs), ends = Array.from({ length: c.segments }, (_, k) => c.segment(k).hi).filter((t) => t % tick !== 0), got = c.between(tick);
    if (!ends.length || !got || !ends.includes(got.ms)) return `${what}: ${got ? `${got.ms} ms` : "no end"} is between two ticks of ${tick} ms, and ${ends.length} ends are`;
  }
  const rnd = rng(77), below = (n: number) => Math.floor(rnd() * n), choose = <T>(xs: readonly T[]) => xs[below(xs.length)];
  const names = zoneNames();
  const pick = (near?: number): Zoned => {
    for (;;) {
      const name = choose(names), g = choose([MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, DAY]);
      const whole = namedZone(name, { g: DAY, a: Date.UTC(1850, 0, 1), n: 127_835 })!.table;
      if (!whole.u.length) continue;
      const k = near === undefined ? below(whole.u.length) : whole.u.filter((u) => u <= near).length - 1;
      const u = near ?? whole.u[k], o = near === undefined ? whole.o[k] : whole.o[k + 1];
      const n = 1 + below(g === MIN ? 90 : 9), a = Math.floor((u + o) / g) * g - below(n + 2) * g + g;
      const zone = namedZone(name, { g, a, n })!;
      return { k: "date", name: "D", g, a, n, zone };
    }
  };
  for (let i = 0; i < count; i++) {
    const first = pick(), clocks: Zoned[] = [first];
    if (rnd() < 0.3) clocks.push({ ...pick(first.zone.table.u.length ? dates.absStart(first) : undefined), name: "E" });
    const grid = clocks.map(gridOf).reduce(gcd);
    const units = clocks.map((d) => refUnits(d, Math.max(grid, 1000)));
    const what = (d: Zoned) => `${d.zone.name}, ${d.n} units of ${d.g / MIN} min from ${dates.format(0, d)}`;
    for (const [j, d] of clocks.entries()) {
      const us = units[j];
      if ((D.absStart(d) === D.absEnd(d)) !== !us.length) return `${what(d)}: empty or not`;
      if (D.lastUnit(d) !== (us.at(-1)?.unit ?? -1)) return `${what(d)}: the last unit is ${D.lastUnit(d)}, not ${us.at(-1)?.unit}`;
      if (us.length && D.longestUnit(d) !== Math.max(...us.map((x) => x.to - x.from))) return `${what(d)}: the longest unit lasts ${D.longestUnit(d)}`;
    }
    if (units.some((us) => !us.length)) continue;
    const from = Math.max(...units.map((us) => us[0].from)), to = Math.min(...units.map((us) => us.at(-1)!.to));
    if (from >= to) continue;
    const c = new D.Clocks(clocks), show = clocks.map(what).join(" and ");
    if (c.from !== from || c.span !== to - from) return `${show}: the span`;
    const cuts = [...new Set(units.flat().flatMap((x) => [x.from, x.to]).filter((t) => t > from && t < to))].sort((x, y) => x - y);
    if (c.segments !== cuts.length + 1) return `${show}: ${c.segments} segments, not ${cuts.length + 1}`;
    if (c.maxSegments() < c.segments) return `${show}: at most ${c.maxSegments()} segments, and there are ${c.segments}`;
    // a scale below 1 has no tick for an end of a unit that is no multiple of its tick (the end of the span is one)
    for (const tick of [1e4, 1e5, 1e6, 1e7]) {
      const off = [...cuts, to].filter((t) => (t - from) % tick !== 0), got = c.between(tick);
      if (got ? !off.includes(from + got.ms) : off.length) return `${show}: of ticks of ${tick} ms, ${got ? `${got.ms} ms is between two` : "each end of a unit is one"}, and ${off.length} ends are not`;
      if (off.length) seen.between = (seen.between ?? 0) + 1; else seen.on = (seen.on ?? 0) + 1;
    }
    seen.compared++;
    for (let k = 0; k < c.segments; k++) {
      const s = c.segment(k), mid = c.at(s.hi - 0.25);
      for (const [j, us] of units.entries()) if (c.toEnd(j, s.t[j]) !== us.at(-1)!.to - from - s.end[j]) return `${show}: from the end of unit ${s.t[j]} of clock ${j} to the end of its range: ${c.toEnd(j, s.t[j])}`;
      for (const [j, us] of units.entries()) {
        const x = us.find((y) => y.from <= from + s.lo && from + s.lo < y.to)!;
        if (s.t[j] !== x.unit || s.end[j] !== x.to - from || mid.t[j] !== x.unit) return `${show}: segment ${k}, clock ${j}`;
      }
    }
    for (const [j, us] of units.entries()) for (const [k, x] of us.entries()) {
      if (k + 1 < us.length) {
        const y = us[k + 1], z = c.next(j, x.unit);
        if (z.unit !== y.unit || z.ms !== y.to - y.from) return `${show}: after unit ${x.unit} comes ${z.unit}, ${z.ms} ms, not ${y.unit}, ${y.to - y.from} ms`;
      }
      // passing several units at once, short of every date waited for (an empty one too): the unit of the instant, or the
      // last one before the earliest date
      const ms = below(3 * clocks[j].g + 1), dates1 = Array.from({ length: below(4) }, () => x.unit + 1 + below(clocks[j].n - x.unit)).filter((d) => d < clocks[j].n);
      if (dates1.length > 1) seen.dates++;
      const reach = us.filter((y, m) => m > k && y.from <= x.to + ms && dates1.every((e) => y.unit < e)).at(-1);
      const z = c.pass(j, x.unit, ms, dates1);
      if ((z?.unit ?? null) !== (reach?.unit ?? null) || (z && z.ms !== reach!.to - x.to)) return `${show}: from unit ${x.unit}, ${ms} ms past its end${dates1.length ? ` before ${dates1.join(", ")}` : ""}: ${JSON.stringify(z)}, not ${JSON.stringify(reach)}`;
    }
  }
  return null;
}
console.log("[the clocks against the definition]");
{
  // of the programs drawn, some have a type with no unit or ranges that do not meet: those only compare the types
  const seen = { compared: 0, dates: 0, between: 0, on: 0 }, bad = clocksAgree(dates, 1500, seen);
  line(bad === null && seen.compared >= 1200 && seen.dates >= 500 && seen.between >= 500 && seen.on >= 500, `the span, the segments, the last and the longest unit, the next one, the units passed at once and the ticks that no end of a unit is between${bad ? `: ${bad}` : `, over ${seen.compared} random programs of clocks of 1,500 drawn; ${seen.dates} times with several dates waited for`}`);
}

// ---------------------------------------------------------------- G5 on written programs

interface Written { name: string; service: string; component: string; dates: DateType[]; result: string; property?: string }
const dateType = (name: string, g: number, a: string, b: string, zone: string): { text: string; d: DateType } => {
  const x = at(a), n = (at(b) - x) / g + 1, u = g % HOUR ? `${g / MIN}min` : g % DAY ? `${g / HOUR}h` : `${g / DAY}d`;
  const m = /^([+-])(\d\d):00$/.exec(zone);
  return { text: `type ${name} = date ${u} in @${a} .. @${b} zone ${zone}`, d: { k: "date", name, g, a: x, n, ...(m ? { off: (m[1] === "-" ? -60 : 60) * Number(m[2]) + 0 } : { zone: namedZone(zone, { g, a: x, n })! }) } };
};

// ---------------------------------------------------------------- the programs of G7

console.log("[programs put in fixed offsets]");
{
  // two types in one zone, the second declared first, whose first labels are on either side of a change
  const D = dateType("D", HOUR, "2027-03-28T04:00", "2027-03-28T09:00", "Europe/Paris"), E = dateType("E", HOUR, "2027-03-28T00:00", "2027-03-28T09:00", "Europe/Paris");
  const s = inOffsets({ service: `${E.text}\n${D.text}\n`, component: "", dates: [D.d, E.d] }).service;
  line(s === `${E.text}\n${D.text}\n`.replace("Europe/Paris", "+01:00").replace("Europe/Paris", "+02:00"), `each type takes the offset of its own first label: ${s.trim().split("\n").map((x) => x.replace(/^type (\w+).* zone /, "$1 ")).join(", ")}`);
}

const written = (name: string, ts: ReturnType<typeof dateType>[], prop: string, body: string, result: string, vars = ""): Written => ({
  name, dates: ts.map((t) => t.d), result, property: "p",
  service: service(ts.map((t) => t.text).join("\n"), undefined, `property p: ${prop}`),
  component: `component X for S {\n  timer T\n  var d: D\n${vars}${body}\n}\n`,
});
/** answers at the next unit, or at once in the last one */
const NEXT = (last: string) => `  on cli?Go { d = now(D)  if d + 1 <= @${last} { start T at d + 1 } else { send cli!Ok(d) } }\n  on T { send cli!Ok(now(D)) }`;
const paris = (g: number, a: string, b: string, name = "D") => dateType(name, g, a, b, "Europe/Paris");
const WRITTEN: Written[] = [
  // the wait of the next unit is at most the longest one: 25 hours over the days of October, 23 over the one of March
  written("the day of 25 hours holds", [paris(DAY, "2027-10-31", "2027-11-01")], "after cli?Go respond cli!Ok within 25h", NEXT("2027-11-01"), "proved"),
  written("the day of 25 hours, a bound of 24", [paris(DAY, "2027-10-31", "2027-11-01")], "after cli?Go respond cli!Ok within 24h", NEXT("2027-11-01"), "property"),
  // the ticker's constant (5.2 (3)): the longest duration written is between 24 hours and the day of 25; two of them do
  // not fit in the day, and a checker whose largest constant is shorter than the day loses its end
  written("two waits of 24.5 hours never end in one day", [paris(DAY, "2027-10-30", "2027-11-02")], "after cli?Go respond cli!Ok",
    "  on cli?Go { d = now(D)  k = 0  start T after 1470min }\n  on T { if now(D) != d { k = 0  send cli!Ok(d) } else { if k == 0 { k = 1  start T after 1470min } } }", "proved", "  var k: int[0..1]\n"),
  written("the day of 23 hours holds", [paris(DAY, "2027-03-28", "2027-03-28")], "after cli?Go respond cli!Ok within 23h", "  on cli?Go { d = now(D)  start T after 23h }\n  on T { send cli!Ok(d) }", "proved"),
  // the whole unit in the gap is skipped: the unit after 01:00 is 03:00, never 02:00
  written("the hour in a gap is never now", [paris(HOUR, "2027-03-28T00:00", "2027-03-28T04:00")], "never cli!Ok", "  on cli?Go { d = now(D)  if d == @2027-03-28T02:00 { send cli!Ok(d) } }\n  on T { }", "deadlock"),
  written("a timer at the empty hour", [paris(HOUR, "2027-03-28T00:00", "2027-03-28T04:00")], "after cli?Go respond cli!Ok within 2h",
    "  on cli?Go { d = now(D)  if d < @2027-03-28T02:00 { d = @2027-03-28T02:00  start T at d } else { send cli!Ok(d) } }\n  on T { send cli!Ok(now(D)) }", "proved"),
  written("a range that ends in a gap", [paris(HOUR, "2027-03-28T00:00", "2027-03-28T02:00")], "after cli?Go respond cli!Ok within 1h", "  on cli?Go { d = now(D)  if d < @2027-03-28T01:00 { start T at d + 1 } else { send cli!Ok(d) } }\n  on T { send cli!Ok(now(D)) }", "proved"),
  // the horizon (5.2 (1)): the later clock ends in the gap, at a boundary of the earlier one
  written("two clocks, the later one ending in a gap", [dateType("D", HOUR, "2027-03-28T00:00", "2027-03-28T06:00", "+01:00"), paris(HOUR, "2027-03-28T00:00", "2027-03-28T02:00", "E")], "after cli?Go respond cli!Ok within 0ms",
    "  on cli?Go { e = now(E)  send cli!Ok(now(D)) }\n  on T { }", "proved", "  var e: E\n"),
  written("two clocks in different zones", [dateType("D", 2 * HOUR, "2027-10-31T00:00", "2027-10-31T06:00", "Europe/London"), paris(HOUR, "2027-10-31T01:00", "2027-10-31T05:00", "E")], "after cli?Go respond cli!Ok within 3h",
    "  on cli?Go { d = now(D)  e = now(E)  if e + 1 <= @2027-10-31T05:00 { start T at e + 1 } else { send cli!Ok(d) } }\n  on T { send cli!Ok(now(D)) }", "proved", "  var e: E\n"),
  // a declared type that nothing reads does not bound the run (its range is a year after D's)
  written("a type that nothing reads, in a range apart", [paris(HOUR, "2027-03-28T01:00", "2027-03-28T04:00"), paris(HOUR, "2028-03-26T01:00", "2028-03-26T04:00", "E")], "after cli?Go respond cli!Ok within 1h", NEXT("2027-03-28T04:00"), "proved"),
  written("a day skipped", [dateType("D", DAY, "2011-12-29", "2011-12-31", "Pacific/Apia")], "after cli?Go respond cli!Ok within 24h", NEXT("2011-12-31"), "proved"),
  written("the hours a clock shows twice at midnight", [dateType("D", HOUR, "2018-02-17T22:00", "2018-02-18T01:00", "America/Sao_Paulo")], "after cli?Go respond cli!Ok within 119min", NEXT("2018-02-18T01:00"), "property"),
  written("the last hours of year 9999", [paris(6 * HOUR, "9999-12-31T06:00", "9999-12-31T18:00")], "after cli?Go respond cli!Ok within 6h", NEXT("9999-12-31T18:00"), "proved"),
];
console.log("[G5: written programs, the checker against the region graph]");
for (const w of WRITTEN) {
  const r = check(w.service, w.component) as Outcome & { kind?: string }, c = compareZones(check, w, 100_000);
  const got = r.result === "violation" ? r.kind : r.result;
  // a search out of its budget compares nothing
  line(got === w.result && c.why === undefined && c.notes.some((n) => n.startsWith("agree: ")), `${w.name}: ${got}, ${c.why ?? c.notes.join(", ")}${r.errors ? `, ${r.errors[0].message}` : ""}`);
}
{
  // two violations at two depths: the reference meets the other one first, and its search for the checker's alone ends
  // on the budget (from 22 states to 96): nothing was compared, which is no disagreement
  const t = dateType("D", 15 * MIN, "1987-03-29T00:45", "1987-03-29T01:45", "Asia/Barnaul");
  const g = {
    dates: [t.d],
    service: `${t.text}\ncontract C {\n  message Req\n  message Resp\n  queue 1\n  protocol { initial I  I ? Req -> W  W ! Resp -> I }\n}\nservice S {\n  tz ${tzRelease()}\n  provides cli: C\n  time { timer lag 15min }\n  property p0: after cli?Req respond cli!Resp within 15min\n  property p1: at_most 1 cli!Resp within 15min\n}\n`,
    component: "component W for S {\n  var busy: bool\n  var d: D\n  var t: time\n  timer tm\n  on cli?Req { busy = true  d = now(D)  t = now  if d + 1 <= @1987-03-29T01:45 { start tm at d + 1 } else { if busy { busy = false  send cli!Resp } } }\n  on tm { if busy { busy = false  send cli!Resp } }\n}\n",
  };
  const few = JSON.stringify(compareZones(check, g, 60)), enough = compareZones(check, g, 100_000);
  line(few === '{"notes":["skipped: reference budget exhausted"]}' && enough.why === undefined && !enough.notes.some((n) => n.startsWith("skipped")), `a second search that runs out of its budget is no disagreement: ${few}; with enough: ${JSON.stringify(enough)}`);
}
{
  const r = check(WRITTEN[0].service, WRITTEN[0].component) as Outcome;
  line(r.range === `runs inside @2027-10-31 .. @2027-11-01, the range of D, under the rules of tz ${REL} for Europe/Paris`, `a proof names the release and the zones: ${r.range}`);
  const w2 = WRITTEN.find((x) => x.name === "two clocks in different zones")!, r2 = check(w2.service, w2.component) as Outcome;
  line(r2.range === `runs inside the ranges of D (@2027-10-31T00:00 .. @2027-10-31T06:00) and E (@2027-10-31T01:00 .. @2027-10-31T05:00), where they overlap, under the rules of tz ${REL} for Europe/London and Europe/Paris`, `with clocks in two zones, both: ${r2.range}`);
  line(JSON.stringify((r as { tz?: unknown }).tz) === JSON.stringify({ release: REL, zones: ["Europe/Paris"] }), `and as data: ${JSON.stringify((r as { tz?: unknown }).tz)}`);
  const unread = check(service(`${days("+00:00")}\ntype F = date 1d in @2027-01-01 .. @2027-01-02 zone Asia/Tokyo`), TODAY) as Outcome & { tz?: unknown };
  line(JSON.stringify(unread.tz) === JSON.stringify({ release: REL, zones: ["Asia/Tokyo"] }) && !unread.range!.includes("rules") && renderText(unread as never).includes(`under the rules of tz ${REL} for Asia/Tokyo`), "a zone that no clock reads is named too");
  const fixed = check(service(days("+00:00")), TODAY);
  line(fixed.result === "proved" && !("tz" in fixed), "a proof without a named zone has no such key");
  const tick = check(service("type D = date 1ms in @2027-03-28T00:00:00.000 .. @2027-03-28T23:59:59.999 zone Europe/Paris"), TODAY, { maxStates: 100_000 }) as Outcome;
  line(tick.result === "inconclusive" && tick.code === "limit.date_stretches" && /up to 86400002 stretches/.test(tick.reason!), `a day of 1 ms units is above the budget before its stretches are listed: ${tick.reason?.slice(0, 80)}`);
}

// ---------------------------------------------------------------- the step function at the end of a range (5.2 (1))

/** What the search never asks, since \`enabled\` does not list it: null, or what is wrong */
function endOfRange(S: typeof StepT): string | null {
  const w = WRITTEN.find((x) => x.name === "a range that ends in a gap")!;
  const m = buildModel(parse(w.service, "service"), parse(w.component, "component"));
  const sem = new S.Semantics(m.service, new DslComponent(m.component!, m.service), { timers: ["T"], dateStart: { ms: 90 * MIN, dec: "" } });
  const first = sem.initial();
  if (first.k !== "ok") return "no initial state";
  const end = sem.step(first.state, { type: "advance", ms: 30 * MIN });
  if (end.k !== "ok" || end.state.dk!.t[0] !== 1) return "time does not reach the end of the range in the last unit that is not empty";
  if (sem.enabled(end.state, () => []).some((a) => a.type === "tick")) return "a boundary step is listed at the end of the range";
  try { sem.step(end.state, { type: "tick", date: "D" }); return "a boundary step leaves the last unit"; } catch (e) { if (!/no unit of D ends/.test((e as Error).message)) return (e as Error).message; }
  const send = sem.step(end.state, { type: "env_send", port: "cli", msg: "Go", values: [] });
  if (send.k !== "disabled" || !send.why.startsWith("outside_date_range")) return `a step at the end of the range: ${JSON.stringify(send).slice(0, 80)}`;
  try { sem.step(end.state, { type: "advance", ms: 1 }); return "time passes the end of the range"; } catch (e) { if (!/outside_date_range/.test((e as Error).message)) return (e as Error).message; }
  return null;
}
/** viz run --seed with clocks of dates: a run ends at its number of steps, or at the end of the range with nothing left
 *  to do; it replays; and no other step is refused for the wrong reason there, whichever clock is declared first */
function seededRuns(run1: Tool["runComponent"]): string | null {
  const c = "component X for S {\n  timer T\n  on cli?Go { start T after 20min }\n  on T { send cli!Ok(now(D)) }\n}\n", E = "type E = date 30min in @2027-03-28T00:00 .. @2027-03-28T09:00 zone +01:00", D = "type D = date 1h in @2027-03-28T00:00 .. @2027-03-28T04:00 zone Europe/Paris";
  const two = c.replace("component X for S {\n", "component X for S {\n  var e: E\n").replace("{ start T", "{ e = now(E)  start T");
  let ended = 0;
  for (const [t, comp, last] of [[D, c, "@2027-03-28T04:00"], [`${E}\n${D}`, two, "@2027-03-28T03:30"], [D, TODAY, "@2027-03-28T04:00"]]) for (let seed = 1; seed <= 20; seed++) {
    const r = run1(service(t), comp, { seed, steps: seed % 2 ? 60 : 8 }) as Outcome & { code?: string; enabled?: unknown[] };
    if (r.result !== "stopped") return `seed ${seed}: ${r.result}: ${r.message}`;
    const moved = r.steps!.some((x, i) => i > 0 && label(x) !== label(r.steps![i - 1]));
    if (r.steps!.length > 20 && !moved) return `seed ${seed}: no unit ends`;
    if (r.enabled!.some((a) => (a as { type: string }).type === "tick")) return `seed ${seed}: the checker's boundary step is listed`;
    if (r.code === "stop.no_action") { ended++; if (r.enabled!.length || label(r.steps!.at(-1)!) !== last) return `seed ${seed}: at the end, ${label(r.steps!.at(-1)!)} and ${r.enabled!.length} steps listed`; }
    const again = run1(service(t), comp, { trace: r.steps as never }) as Outcome & { enabled?: unknown[] };
    if (JSON.stringify(again.steps) !== JSON.stringify(r.steps)) return `seed ${seed}: its trace does not replay: ${again.message}`;
    // the same steps are possible at the end of that trace (item4-proof.md, O6)
    if (JSON.stringify(again.enabled) !== JSON.stringify(r.enabled)) return `seed ${seed}: the end of its trace lists ${JSON.stringify(again.enabled)}, and its stop ${JSON.stringify(r.enabled)}`;
  }
  // stopped by the number of steps at that same instant , no step is listed
  // either; but the move of a timeline, which is not refused there, is
  const line = `${D}\ntype L = timeline back 2 max 3`, lined = "component X for S {\n  var l: L\n  on cli?Go { l = now(L)  send cli!Ok(now(D)) }\n}\n";
  const four = [1, 2, 3, 4].map(() => ({ act: { type: "advance", ms: HOUR } })), at0 = (t: string, comp: string, steps: number) => run1(service(t), comp, { trace: four as never, seed: 1, steps }) as Outcome & { enabled?: { type: string }[] };
  for (const steps of [0, 5]) {
    const r = at0(D, TODAY, steps), l = at0(line, lined, steps);
    if (r.enabled?.length !== 0) return `at the end, with ${steps} steps left, ${r.message ?? JSON.stringify(r.enabled)}`;
    if (!l.enabled?.length || l.enabled.some((a) => a.type !== "move")) return `with a timeline, at the end: ${l.message ?? JSON.stringify(l.enabled)}`;
  }
  // the move that would take the counter past the exact integers is not listed at the end of a trace either: it is refused
  const far = run1(service(line), lined, { trace: [{ act: { type: "move", line: "L", delta: Number.MAX_SAFE_INTEGER } }] as never }) as Outcome & { enabled?: { type: string; delta?: number }[] };
  const moves = far.enabled?.filter((a) => a.type === "move");
  if (!moves?.length || moves.some((a) => a.delta! > 0)) return `at the last exact integer, the moves listed: ${far.message ?? JSON.stringify(moves)}`;
  if (ended < 10) return `${ended} runs reach the end of the range`;
  // D's range ends after 4 hours (02:00 is no hour that day), when a unit of E, declared first, ends too
  const at = run1(service(`${E}\n${D}`), two, { trace: [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "advance", ms: 4 * HOUR } }, { act: { type: "deliver", port: "cli" } }] as never }) as Outcome;
  return at.message?.endsWith("outside_date_range: the range of D has ended") ? null : `a step at the end of D's range: ${at.message}`;
}
/** The text of the boundary step at the end of 01:00, before the gap */
function boundaryText(S: typeof StepT, R: typeof RenderT): string | null {
  const m = buildModel(parse(service("type D = date 1h in @2027-03-28T01:00 .. @2027-03-28T04:00 zone Europe/Paris"), "service"), parse(TODAY, "component"));
  const sem = new S.Semantics(m.service, new DslComponent(m.component!, m.service), { timers: [], dateStart: { ms: 0, dec: "" } }), s = sem.initial();
  if (s.k !== "ok") return "no initial state";
  const text = new R.Renderer(sem, []).actionText(s.state, { type: "tick", date: "D" }, s as never);
  return text === "@2027-03-28T01:00 ends: now(D) is @2027-03-28T03:00" ? null : text;
}
console.log("[the end of a range in a gap]");
{ const bad = boundaryText(steps, render); line(bad === null, bad ?? "the text of a boundary step names the unit after the gap"); }
{ const bad = seededRuns(runComponent); line(bad === null, bad ?? "viz run --seed: 60 runs pass from unit to unit, with timers and without, stop at the end of the range, and replay"); }
{ const bad = endOfRange(steps); line(bad === null, bad ?? "no boundary step, no other step and no time beyond the last unit that is not empty"); }

// ---------------------------------------------------------------- the start of a run is the one written (5.7)

/** A property broken only by two steps in two units, more than 1 ms and less than 2 ms apart: the start of its
 *  counterexample is less than 1 ms before the end of a unit, with decimals of ms */
const NEAR = (types: string) => ({
  service: service(types).replace("message Ok(at: D)", "message Ok(at: D)  message Bad").replace("W ! Ok -> I }", "W ! Ok -> I  W ! Bad -> I }").replace("  time {", "  property fine: never cli!Bad\n  time {"),
  component: `component X for S {
  var t: time
  var d: D
  var armed: bool
  on cli?Go {
    if armed and now(D) != d and now > t + 1ms and now < t + 2ms { send cli!Bad }
    else { t = now  d = now(D)  armed = true  send cli!Ok(now(D)) }
  }
}
`,
});
/** A property broken only by 11 instants, each after the last, within 1 ms, and one more in the next unit: the start of
 *  its counterexample needs two decimals of ms or more */
const CLOSE = { service: NEAR("type D = date 1d in @2027-01-01 .. @2027-01-03 zone +00:00").service, component: `component X for S {
  var t: time
  var t0: time
  var d: D
  var k: int[0..11]
  on cli?Go {
    if k == 0 { t = now  t0 = now  d = now(D)  k = 1  send cli!Ok(now(D)) }
    else { if k < 11 and now > t and now < t0 + 1ms and now(D) == d { t = now  k = k + 1  send cli!Ok(now(D)) }
    else { if k == 11 and now > t and now < t0 + 1ms and now(D) != d { send cli!Bad } else { k = 0  send cli!Ok(now(D)) } } }
  }
}
` };
/** null, or the first start of at most 9 decimals of ms, however far into the range, that is not the one shown, run and
 *  read back; or a counterexample whose start is not the instant the checker solved */
function startsAsWritten(run1: typeof runComponent, check1: typeof check, D: typeof DatesT): string | null {
  // the start the checker counts back from the end of a unit: its whole ms and its decimals add up to the end, exactly
  for (const [end, ticks, digits] of [[5, 0, 0], [5, 3, 0], [5, 1, 3], [5, 999, 3], [5, 1000, 3], [5, 1001, 3], [5, 1010, 3], [300_000_000_000_000, 2 ** 53 - 1, 6]]) {
    const s = D.startBefore(end, ticks, digits), sum = BigInt(s.ms) * 10n ** BigInt(digits) + BigInt(s.dec.padEnd(digits, "0") || 0) + BigInt(ticks);
    if (sum !== BigInt(end) * 10n ** BigInt(digits) || s.dec.length > digits || s.dec.endsWith("0")) return `${ticks} ticks of 10^-${digits} ms before ${end}: ${JSON.stringify(s)}`;
  }
  // each range with the first instant of a unit far into it, in the words of a start
  const far: [string, string, string, string, string][] = [
    ["1d in @2027-10-29 .. @2027-11-02 zone Europe/Paris", "@2027-10-31T23:59:59.999", "+01:00", "@2027-10-31", "@2027-11-01"],
    ["1h in @2027-01-01T00:00 .. @2027-12-31T23:00 zone -03:00", "@2027-11-30T21:59:59.999", "", "@2027-11-30T21:00", "@2027-11-30T22:00"],
    ["7d in @0001-01-01 .. @9999-12-27 zone Europe/Paris", "@9999-12-26T23:59:59.999", "+01:00", "@9999-12-20", "@9999-12-27"],
  ];
  // (0.57 and 0.29 of 100 are just below their whole numbers of ticks: a product cut off, not rounded, is a tick less)
  const decs = ["5", "1", "07", "57", "29", "999", "0001", "123456", "00000001", "000000008", "999999999", "100000001"];
  for (const [type, ms, off, before, after] of far) for (const dec of decs) {
    // to the end of the unit: 1 ms less the decimals, in ticks of 10^-k ms
    const k = dec.length, left = 10 ** k - Number(dec), start = `${ms}${dec}${off}`, text = (ticks: number) => Number(`${ticks}e-${k}`);
    const r = run1(service(`type D = date ${type}`), TODAY, { start, trace: [{ act: { type: "advance", ms: text(left - 1) } }, { act: { type: "advance", ms: text(1) } }] as never }) as Outcome;
    const got = r.steps?.map((s) => label(s)).join(), want = `${before},${before},${after}`;
    if (r.steps?.[0].start !== start) return `${start} runs as ${r.steps?.[0].start ?? r.message}`;
    if (got !== want) return `from ${start}, ${left - 1} ticks and then 1 more: ${got ?? r.message}, not ${want}`;
    const again = run1(service(`type D = date ${type}`), TODAY, { trace: r.steps as never }) as Outcome;
    if (JSON.stringify(again.steps) !== JSON.stringify(r.steps)) return `${start} is not read back: ${again.steps?.[0].start ?? again.message}`;
  }
  for (const [type, want] of [["1d in @2027-01-01 .. @2027-01-03 zone Europe/Paris", "@2027-01-01T23:59:59.9999+01:00"], ["7d in @2027-01-01 .. @2027-01-15 zone +00:00", "@2027-01-07T23:59:59.9999"]]) {
    const p = NEAR(`type D = date ${type}`), v = check1(p.service, p.component) as Outcome;
    if (v.steps?.[0]?.start !== want) return `the counterexample starts at ${v.steps?.[0]?.start ?? v.errors?.[0]?.message ?? v.result}, not at ${want}`;
    const again = run1(p.service, p.component, { trace: v.steps as never }) as Outcome;
    if (again.result !== "violation" || again.steps?.[0].start !== want) return `the counterexample replayed: ${again.result} from ${again.steps?.[0].start}`;
  }
  {
    const v = check1(CLOSE.service, CLOSE.component) as Outcome, start = v.steps?.[0]?.start ?? "";
    if (v.result !== "violation" || !/^@2027-01-01T23:59:59\.999\d{2,}$/.test(start)) return `eleven instants in 1 ms: ${v.errors?.[0]?.message ?? v.result} from ${start}`;
    const again = run1(CLOSE.service, CLOSE.component, { trace: v.steps as never }) as Outcome;
    if (again.result !== "violation" || again.steps?.[0].start !== start) return `eleven instants in 1 ms, replayed: ${again.result} from ${again.steps?.[0].start}`;
  }
  // a start before the range, as a number or as a text, and one that no Date holds, are refused, each for its reason
  for (const [zone, start, why] of [["+00:00", -1, / outside /], ["+00:00", -0.5, / outside /], ["+00:00", "@2026-12-31T23:59:59.9995", / is outside /], ["+00:00", "@275761-01-01", / is not a date: the year is past /], ["Europe/Paris", "@275760-09-14", / is not a date: the year is past /], ["Europe/Paris", "@999999-01-01", / is not a date: the year is past /]] as const) {
    const r = run1(service(`type D = date 1d in @2027-01-01 .. @2027-01-03 zone ${zone}`), TODAY, { start }) as Outcome & { code?: string };
    if (r.result !== "error" || r.code !== "trace.start" || !why.test(r.message ?? "")) return `the start ${start} in ${zone}: ${r.message ?? `${r.result} from ${r.steps?.[0].start}`}`;
  }
  // the last unit of a range may end after the year 9999, the last one a literal writes: a start there is read as it is shown
  for (const [zone, off] of [["+00:00", ""], ["Europe/Paris", "+01:00"]]) {
    const svc = service(`type D = date 7d in @9999-12-13 .. @9999-12-27 zone ${zone}`), start = `@10000-01-02T23:59:59.9995${off}`;
    const r = run1(svc, TODAY, { start }) as Outcome, again = run1(svc, TODAY, { trace: r.steps as never }) as Outcome;
    if (r.steps?.[0].start !== start || JSON.stringify(again.steps) !== JSON.stringify(r.steps)) return `${start} runs as ${r.steps?.[0].start ?? r.message}, and again as ${again.steps?.[0].start ?? again.message}`;
    // its end is 0.5 ms later: time passes up to it, and no step is taken there
    const go = { act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, deliver = { act: { type: "deliver", port: "cli" } }, advance = (ms: number) => ({ act: { type: "advance", ms } });
    const inside = run1(svc, TODAY, { start, trace: [advance(0.4), go, deliver] as never }) as Outcome, ended = run1(svc, TODAY, { start, trace: [advance(0.4), advance(0.1), go] as never }) as Outcome, over = run1(svc, TODAY, { start, trace: [advance(0.4), advance(0.2)] as never }) as Outcome;
    if (inside.result !== "stopped" || !/outside_date_range/.test(ended.message ?? "") || !/outside_date_range/.test(over.message ?? "")) return `from ${start}, a step before the end: ${inside.message ?? inside.result}; at it: ${ended.message ?? ended.result}; past it: ${over.message ?? over.result}`;
    const p = NEAR(`type D = date 7d in @9999-12-13 .. @9999-12-27 zone ${zone}`), last = "component X for S {\n  on cli?Go { if now(D) == @9999-12-27 { send cli!Bad } else { send cli!Ok(now(D)) } }\n}\n";
    const v = check1(p.service, last) as Outcome, replayed = run1(p.service, last, { trace: v.steps as never }) as Outcome;
    if (v.result !== "violation" || replayed.result !== "violation" || !v.steps?.[0].start?.startsWith("@10000-01-02T")) return `a counterexample in the last unit: ${v.result} from ${v.steps?.[0].start}, replayed ${replayed.result}`;
    const past = run1(svc, TODAY, { start: `@10000-01-03${off}` }) as Outcome;
    if (past.result !== "error" || !/ is outside /.test(past.message ?? "")) return `a start past the last unit: ${past.message ?? past.result}`;
  }
  for (const text of ["10000-01-02", "010000-01-02"]) if (typeof D.parseLocal(text) !== "string") return `the literal @${text} is taken`;
  return null;
}
console.log("[the start of a run is the one written]");
{ const bad = startsAsWritten(runComponent, check, dates); line(bad === null, bad ?? "starts of 1 to 9 decimals of ms, far into the range, are shown, run and read back as written, and so is the start of a counterexample"); }

/** the summary, and the exit code */
function end(): void {
  console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exitCode = failures ? 1 : 0;
}
if (process.argv.includes("--hosts")) { end(); process.exit(); }

// ---------------------------------------------------------------- the mutations of section 9 on M2's and M3's code

const LAST = "this.clocks!.last[i]";
type Gate = "seeds" | "runs" | "G7" | "definition" | "end" | "text" | "language" | "start" | "exact" | "G5";
const GATES: Record<Gate, string> = { seeds: "the seeded runs", runs: "the runs with timers and decimals", G7: "G7", definition: "the clocks against the definition", end: "the end of a range in a gap", text: "the text of a boundary step", language: "the refusal of an empty range, and the text of a proof", start: "the start of a run (Q6)", exact: "the start of a run is the one written (5.7)", G5: "G5" };
const ALIVE = "readonly last: readonly number[];";
const MUTANTS: (Mutation & { gate: Gate | null })[] = [
  { gate: "seeds", name: "a seeded run draws the checker's boundary step", file: "run/run.ts", from: 'const choices = [...sem.enabled(s, () => [null]).filter((a) => a.type !== "tick" && due(s, a) &&', to: "const choices = [...sem.enabled(s, () => [null]).filter((a) => due(s, a) &&" },
  { gate: "seeds", name: "a seeded run goes on at the end of the range", file: "run/run.ts", from: "if (sem.ended(s) >= 0) return", to: "if (sem.ended(s) >= 9) return" },
  { gate: "seeds", name: "a seeded run passes the deadline of a timer that is due", file: "run/run.ts", from: "whole(x.b, scale) - s.now!)) : 0;", to: "whole(x.b, scale) - s.now!).filter((d) => d > 0)) : 0;" },
  { gate: "seeds", name: "the end of a trace lists what the search would try", file: "run/run.ts", from: 'reason: "end of trace", steps, enabled: listEnabled(s)', to: 'reason: "end of trace", steps, enabled: sem.enabled(s, () => [null])' },
  { gate: "seeds", name: "a move past the exact integers is listed at the end of a trace", file: "run/run.ts", from: 'filter((a) => fits(s, a) && (a.type === "move"', to: 'filter((a) => (opts.seed === undefined || fits(s, a)) && (a.type === "move"' },
  { gate: "seeds", name: "the boundary step is listed as a step of a trace", file: "run/run.ts", from: '(a.type !== "tick" && sem.ended(s) < 0)', to: "sem.ended(s) < 0" },
  { gate: "seeds", name: "steps refused at the end of the range are listed", file: "run/run.ts", from: '(a.type !== "tick" && sem.ended(s) < 0)', to: 'a.type !== "tick"' },
  { gate: "seeds", name: "the reason of a refusal is of the clock declared first", file: "run/step.ts", from: "const over = opts.clock ? -1 : this.ended(n)", to: "const over = -1" },
  { gate: "definition", name: "the time to the end of a range counted in units of G", file: "lang/dates.ts", from: "return absEnd(this.cs[i]) - unitStart(t + 1, this.cs[i]); }", to: "return (this.cs[i].n - t - 1) * this.cs[i].g; }" },
  // the control: a copy with no mutation passes every gate, so a gate that fails is not the copy failing to run
  { gate: null, name: "none", file: "lang/dates.ts", from: ALIVE, to: ALIVE },
  { gate: "G7", name: "a fixed offset's boundaries 1 ms late", file: "lang/dates.ts", from: ": L - s.off! * 60_000);", to: ": L - s.off! * 60_000 + 1);" },
  { gate: "runs", name: "a boundary inside advance begins the unit after, empty or not", file: "run/step.ts", from: "this.boundary(n, due[0], to.unit,", to: "this.boundary(n, due[0], dk.t[due[0]] + 1," },
  { gate: "runs", name: "the units passed at once end at ms, not at ticks", file: "run/step.ts", from: "dk.h[i] = h + toUnitEnd(to.ms, scale);", to: "dk.h[i] = h + to.ms;" },
  { gate: "definition", name: "only the first date waited for stops the units passed at once", file: "lang/dates.ts", from: "for (const d of dates) unit = Math.min(", to: "for (const d of dates.slice(0, 1)) unit = Math.min(" },
  { gate: "start", name: "the gap of its first wall time is the change before it", file: "lang/dates.ts", from: "(j) => z.p[j] > w)", to: "(j) => z.p[j] >= w)" },
  { gate: "start", name: "the seconds of an offset west of Greenwich read as 0", file: "lang/dates.ts", from: "Number(z[2].slice(7, 9))) * 1000", to: '(z[2][0] === "-" ? 0 : Number(z[2].slice(7, 9)))) * 1000' },
  { gate: "exact", name: "a start after the year 9999 is not read", file: "lang/dates.ts", from: ": m[1], true);", to: ": m[1]);" },
  { gate: "exact", name: "a literal after the year 9999 is taken", file: "lang/dates.ts", from: "start = false): number", to: "start = true): number" },
  { gate: "language", name: "a proof names the first zone only", file: "lang/dates.ts", from: 'for ${names.join(" and ")}`', to: "for ${names[0]}`" },
  { gate: "G5", name: "the list of enabled actions stops at n - 1", file: "run/step.ts", from: `if (s.dk!.t[i] < ${LAST}) out.push`, to: "if (s.dk!.t[i] < c.n - 1) out.push" },
  { gate: "G7", name: "a fixed offset loses its last unit", file: "lang/dates.ts", from: "if (!s.zone) return s.n - 1;", to: "if (!s.zone) return s.n - 2;" },
  { gate: "G7", name: "the start of a run in a fixed offset written with it", file: "lang/dates.ts", from: 'this.zoned ? offsetText(o) : ""', to: "offsetText(o)" },
  { gate: "end", name: "a boundary step's own guard at n - 1", file: "run/step.ts", from: `n.dk.t[i] >= ${LAST}) throw`, to: "n.dk.t[i] >= c.n - 1) throw" },
  { gate: "G5", name: "the horizon of the later clocks at n - 1", file: "run/step.ts", from: "n.dk.t[k] < this.clocks!.last[k]", to: "n.dk.t[k] < this.dclocks[k].n - 1" },
  { gate: "end", name: "the urgency guard names the end at n - 1", file: "run/step.ts", from: `&& dk.t[i] >= ${LAST})`, to: "&& dk.t[i] >= this.dclocks[i].n - 1)" },
  { gate: "end", name: "advance stops at n - 1", file: "run/step.ts", from: "dk.t[i] >= cl.last[i]", to: "dk.t[i] >= this.dclocks[i].n - 1" },
  { gate: "runs", name: "advance passes at once a boundary at the end of the span (O4)", file: "run/step.ts", from: "Math.min(target, over - 1)", to: "Math.min(target, over)" },
  { gate: "definition", name: "advance passes units up to n - 1", file: "lang/dates.ts", from: "unitOf(to, c) : this.last[i]", to: "unitOf(to, c) : c.n - 1" },
  { gate: "G5", name: "an empty unit not skipped by the boundary step", file: "lang/dates.ts", from: "b = unitStart(t + 1, c), unit = unitOf(b, c);", to: "b = unitStart(t + 1, c), unit = t + 1;" },
  { gate: "G5", name: "a type that nothing reads bounds the run", file: "lang/typecheck.ts", from: 't.k === "date" && clock.has(t.name)', to: 't.k === "date"' },
  { gate: "G5", name: "the next unit lasts G", file: "lang/dates.ts", from: "return { unit, ms: unitStart(unit + 1, c) - b };", to: "return { unit, ms: c.g };" },
  { gate: "G5", name: "the largest constant keeps G", file: "check/timed.ts", from: "see(longestUnit(c))", to: "see(c.g)" },
  { gate: "G5", name: "the timers of an empty unit do not start", file: "run/step.ts", from: "x.c === i && x.d <= dk.t[i]", to: "x.c === i && x.d === dk.t[i]" },
  { gate: "definition", name: "the units passed at once pass a timer's date", file: "lang/dates.ts", from: "for (const d of dates) unit = Math.min(", to: "for (const d of []) unit = Math.min(" },
  { gate: "definition", name: "the units passed at once stop at the unit before the date, empty or not", file: "lang/dates.ts", from: "unitOf(unitStart(d, c) - 1, c)", to: "d - 1" },
  { gate: "definition", name: "the ends of units held to a tick at the first after a transition only", file: "lang/dates.ts", from: "for (const j of [i, s, s + 1])", to: "for (const j of [i, s])" },
  { gate: "definition", name: "the ends of units held to a tick at the first one only in a fixed offset", file: "lang/dates.ts", from: "for (const j of [i, s, s + 1])", to: "for (const j of c.zone ? [i, s, s + 1] : [i])" },
  { gate: "definition", name: "the ends of units held to a tick but for the one a jump reaches", file: "lang/dates.ts", from: "for (const j of [i, s, s + 1])", to: "for (const j of [s, s + 1])" },
  { gate: "definition", name: "the ends of units held to a tick at the ones a jump reaches only", file: "lang/dates.ts", from: "for (const j of [i, s, s + 1])", to: "for (const j of [i, i + 1])" },
  { gate: "definition", name: "the ends of units held to a tick before the first transition only", file: "lang/dates.ts", from: "i < last; i = end)", to: "i < last; i = last)" },
  { gate: "definition", name: "the segments cut at a + k G", file: "lang/dates.ts", from: "const at = unitStart(k, c) - this.from;", to: "const at = absStart(c) + k * c.g - this.from;" },
  { gate: "definition", name: "the bound on the segments kept at the span by G", file: "lang/dates.ts", from: "c.zone ? segmentBound(c, c.zone.table, this.from, this.span) : ", to: "" },
  { gate: "definition", name: "the end of the span taken as n G after its start", file: "lang/dates.ts", from: "export const absEnd = (s: DateSpec): number => unitStart(s.n, s);", to: "export const absEnd = (s: DateSpec): number => absStart(s) + s.n * s.g;" },
  { gate: "language", name: "a range that is empty is accepted", file: "lang/typecheck.ts", from: "if (absStart(r) === absEnd(r)) err(", to: "if (absStart(r) > absEnd(r)) err(" },
  { gate: "start", name: "a start in an overlap taken as the first time (Q6)", file: "lang/dates.ts", from: "if (rs.length > 1) return", to: "if (rs.length > 9) return" },
  { gate: "start", name: "a start without an offset read in the offset of the range's first instant", file: "lang/dates.ts", from: "off = rs[0].o;", to: "off = first.zone!.table.o[0];" },
  // Lemma 8: the start of a run, its whole ms and its decimals apart
  { gate: "exact", name: "a start read as one number", file: "lang/dates.ts", from: 'return { ms, dec: (m[3] ?? "").replace(/0+$/, "") };', to: "return startOf(ms + Number(`0.${m[3] ?? 0}`), 9);" },
  { gate: "exact", name: "the ticks of a start's decimals taken from one number", file: "run/step.ts", from: "Math.round(Number(`0.${dec}`) * scale)", to: "Math.round((ms + Number(`0.${dec}`) - ms) * scale)" },
  { gate: "exact", name: "the checker's start as one number", file: "check/keyed.ts", from: "startBefore(sem.clocks!.segment(x.act.unit).hi, left, sol.digits)", to: '{ ms: sem.clocks!.segment(x.act.unit).hi - Math.ceil(left / sol.scale), dec: String(((sem.clocks!.segment(x.act.unit).hi - left / sol.scale) % 1).toFixed(9)).slice(2).replace(/0+$/, "") }' },
  { gate: "exact", name: "the ticks of a start's decimals cut off, not rounded", file: "run/step.ts", from: "Math.round(Number(`0.${dec}`) * scale)", to: "Math.floor(Number(`0.${dec}`) * scale)" },
  { gate: "exact", name: "the checker's start with one decimal at most", file: "check/keyed.ts", from: "left, sol.digits)", to: "left, Math.min(sol.digits, 1))" },
  { gate: "exact", name: "a start after the year 9999 ends its unit a tick late", file: "run/step.ts", from: "toUnitEnd(e - ms, scale) - part", to: "toUnitEnd(e - ms, scale) - part + (cl.from + ms >= 253402300800000 ? 1 : 0)" },
  { gate: "exact", name: "a number before the range is a start", file: "run/run.ts", from: "(at as number) >= 0 && ", to: "" },
  { gate: "exact", name: "a text up to 1 ms before the range is a start", file: "lang/dates.ts", from: "if (!(ms >= 0 && ms < this.span)) return `${what} ${v}", to: "if (!(ms >= -1 && ms < this.span)) return `${what} ${v}" },
  { gate: "exact", name: "a year that no Date holds is taken for a gap", file: "lang/dates.ts", from: "if (Number.isNaN(day)) return", to: "if (day === Infinity) return" },
  { gate: "exact", name: "the checker's start 1 ms late", file: "lang/dates.ts", from: "? { ms: ms - 1, dec:", to: "? { ms, dec:" },
  { gate: "exact", name: "the zeros before a start's decimals dropped", file: "lang/dates.ts", from: "String(scale - r).padStart(digits, \"0\")", to: "String(scale - r)" },
  { gate: "text", name: "the text of a boundary step names the empty unit", file: "run/render.ts", from: "this.sem.clocks!.next(i, s.dk!.t[i]).unit", to: "s.dk!.t[i] + 1" },
];
const FIXED = recorded();
console.log("[G7: programs in fixed offsets, against the record: what they gave before named zones, with the reviewed changes O4 and O6]");
{
  const at = process.argv.indexOf("--record"), tool = { check, generate, runComponent };
  if (at >= 0) console.log(`  recorded ${recordDates(tool, process.argv[at + 1] ?? "")} digests`);
  const bad = compareDates(tool);
  line(bad === null, bad ?? `${FIXED.length} programs: the check, the generated module and the runs, byte for byte`);
  const fails = (f: () => unknown): string => { try { f(); return "nothing is refused"; } catch (e) { return (e as Error).message; } };
  const short = fails(() => compareDates(tool, FIXED.slice(0, -1)));
  line(short === `the record holds ${FIXED.length - 1} programs, not ${FIXED.length}`, `a record that lost a program: ${short}`);
  const crash = () => { throw new Error("internal error"); }, asked = `${FIXED[0].name}=check`;
  const before = JSON.stringify(recorded());
  const clocked = FIXED.find((p) => p.name === "cases/date-clock")!;
  const unseen = fails(() => runs(tool, { service: clocked.service.replace(/(=\s*date )(\d+)/g, "$1 $2"), component: clocked.component.replace(/(=\s*date )(\d+)/g, "$1 $2") }, 0));
  line(/is not read from the program's text/.test(unseen), `a clock whose range the record's runs do not read: ${unseen}`);
  const kept = fails(() => recordDates({ check: crash, generate: crash, runComponent: crash }, asked));
  line(kept === `'${asked}' is no output: the checker throws internal error` && JSON.stringify(recorded()) === before, `a checker that crashes is not recorded: ${kept}`);
}

/** programs of run-timed.ts --zones that a mutation is tried on, after the written ones (not 30, past the budget of the reference, nor 32, whose
 *  units are all empty: neither is compared) */
const SEEDS = Array.from({ length: 42 }, (_, i) => i + 1).filter((s) => s !== 30 && s !== 32);
console.log("[the mutations: each must fail a gate]");
await eachMutant(MUTANTS, async (x, mutated, load) => {
  const m = x as (typeof MUTANTS)[number];
  const D = (await load("lang/dates.ts")) as typeof DatesT, S = (await load("run/step.ts")) as typeof StepT, R = (await load("run/render.ts")) as typeof RenderT;
  const tool = (await load("check/oracle.ts")) as Tool, run1 = tool.runComponent;
  /** the programs G5 did not compare, a budget having run out: the control has none (a mutant is not caught by them) */
  const unread: string[] = [];
  const gates: Record<Gate, () => string | null> = {
    G7: () => compareDates(tool),
    definition: () => clocksAgree(D, 400),
    end: () => endOfRange(S),
    seeds: () => seededRuns(run1),
    text: () => boundaryText(S, R),
    language: () => {
      if (mutated(service("type D = date 1h in @2027-03-28T02:00 .. @2027-03-28T02:00 zone Europe/Paris"), TODAY).result !== "error") return "a range in a gap is accepted";
      const w = WRITTEN.find((x) => x.name === "two clocks in different zones")!, r = mutated(w.service, w.component) as Outcome;
      return r.range?.endsWith("for Europe/London and Europe/Paris") ? null : `the proof: ${r.range}`;
    },
    runs: () => {
      const c = "component X for S {\n  timer T\n  var d: D\n  on cli?Go { d = @2027-03-28T02:00  start T at d }\n  on T { send cli!Ok(now(D)) }\n}\n", t = "type D = date 1h in @2027-03-28T00:00 .. @2027-03-28T05:00 zone Europe/Paris";
      const armed = run1(service(t), c, { trace: [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }, { act: { type: "advance", ms: 2 * HOUR } }] as never }) as Outcome;
      const at = armed.steps ? label(armed.steps.at(-1)!) : armed.message, half = run(t, undefined, [0, HOUR + 0.5, 90 * MIN + 0.5], TODAY, run1), then = half.steps ? label(half.steps.at(-1)!) : half.message;
      const two = "type D = date 1h in @2027-03-28T00:00 .. @2027-03-28T01:00 zone Europe/Paris\ntype E = date 1h in @2027-03-28T00:00 .. @2027-03-28T05:00 zone Europe/Paris";
      const stop = run(two, undefined, [0, 2 * HOUR], "component X for S {\n  var e: E\n  on cli?Go { e = now(E)  send cli!Ok(now(D)) }\n}\n", run1).steps?.at(-1)?.today;
      if (stop?.E !== "@2027-03-28T01:00") return `at the end of D's range, E shows ${stop?.E}`;
      return at !== "@2027-03-28T03:00" ? `at the jump, with a timer: ${at}` : then !== "@2027-03-28T01:00" ? `at 01:30 and 0.5 ms: ${then}` : null;
    },
    start: () => {
      const H = "type D = date 1h in @2027-10-30T00:00 .. @2027-11-01T00:00 zone Europe/Paris";
      const twice = run(H, "@2027-10-31T02:30", [0], TODAY, run1), once = run(H, "@2027-10-31T04:00", [0], TODAY, run1);
      const gap = run("type D = date 1h in @2027-03-28T00:00 .. @2027-03-29T00:00 zone Europe/Paris", "@2027-03-28T02:00", [0], TODAY, run1);
      if (!/from \+01:00 to \+02:00/.test(gap.message ?? "")) return `a start at the first wall time of a gap: ${gap.message}`;
      const west = "type D = date 1d in @1800-01-01 .. @1800-01-03 zone America/New_York", read = run(west, "@1800-01-01T00:00:00.000-04:56:02", [0], TODAY, run1);
      if (read.result === "error") return `the default start west of Greenwich: ${read.message}`;
      return twice.result !== "error" ? "an ambiguous start is taken" : once.steps?.[0].start !== "@2027-10-31T04:00:00.000+01:00" ? `@2027-10-31T04:00 is ${once.steps?.[0].start}` : null;
    },
    exact: () => startsAsWritten(run1, mutated, D),
    G5: () => {
      for (const w of [...WRITTEN, ...SEEDS.map((s) => ({ name: `seed ${s}`, ...generateZones(s) }))]) { const c = compareZones(mutated, w, 100_000); if (c.why !== undefined) return `${w.name}: ${c.why}`; if (c.notes.some((n) => /^(skipped|refused)/.test(n))) unread.push(w.name); }
      return null;
    },
  };
  if (m.gate === null) {
    const bad = (Object.keys(gates) as Gate[]).flatMap((g) => { try { const b = gates[g](); return b === null ? [] : [`${g}: ${b}`]; } catch (e) { return [`${g} throws: ${(e as Error).message}`]; } });
    if (unread.length) bad.push(`G5 compares no ${unread.join(", ")}`);
    line(!bad.length, `the control, a copy with no mutation, ${bad.length ? `fails ${bad.join("; ").slice(0, 400)}` : "passes every gate"}`);
    return;
  }
  let bad: string | null;
  try { bad = gates[m.gate](); } catch (e) { bad = `throws: ${(e as Error).message}`; }
  line(bad !== null, `the mutation '${m.name}' ${bad !== null ? "fails" : "passes"} ${GATES[m.gate]}${bad ? `: ${bad.slice(0, 150)}` : ""}`);
}, true);

end();
