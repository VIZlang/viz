// Self-test of the clock of dates (F5b, AT15 in part; docs/design/0.1-language.md): now(D), the hidden ticker and its
// boundary steps, the start of a run in any unit, timers at a date, and the horizon at the end of the range; the
// proration program of the design, proved, and with its formula swapped, caught; viz run's replay of a counterexample
// from its start; the cost as the range grows; what the typechecker rejects.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, runComponent } from "../src/check/oracle.js";
import { Runtime, Scheduled } from "../src/runtime/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}${"detail" in r ? ": " + r.detail : ""}${"message" in r ? ": " + r.message : ""}`;
const errs = (r: R) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : show(r));
type Run = { result: string; kind?: string; property?: string; message?: string; reason?: string; steps?: { start?: string; now?: string; today?: Record<string, string>; action: string; variables: Record<string, unknown> }[] };

// ---- the proration program of the design (AT15), over ten days
const SUB = `
type Day   = date 1d in @2027-01-01 .. @2027-01-10 zone +00:00
type Cents = int[0..100]
contract Sub {
  message Start(price: Cents, end: Day)
  message Started
  message Cancel
  message Refund(amount: Cents)
  message NoRefund
  queue 1
  protocol {
    initial Idle
    Idle ? Start -> Starting
    Starting ! Started -> Active
    Active ? Cancel -> Cancelling
    Cancelling ! Refund -> Done
    Cancelling ! NoRefund -> Done
  }
}
service Subs {
  provides cli: Sub
  property refund_le_price: always sum(cli!Refund(a): a) bound 100 <= last(cli?Start(p, e): p)
}
`;
const prorate = (formula: string) => `
component SubsImpl for Subs {
  var price: Cents
  var begin: Day
  var end: Day
  on cli?Start(p, e) { price = p  begin = now(Day)  end = e  send cli!Started }
  on cli?Cancel {
    if now(Day) < end and end > begin { send cli!Refund(${formula}) }
    else { send cli!NoRefund }
    end = now(Day)
  }
}
`;

console.log("[proration (AT15)]");
{
  const ok = check(SUB, prorate("round_div(price * (end - now(Day)), end - begin, floor)"));
  line(ok.result === "proved" && "range" in ok && ok.range === "runs inside @2027-01-01 .. @2027-01-10, the range of Day",
    `the refund never exceeds the price, for runs inside the range: ${show(ok)} (${"range" in ok ? ok.range : ""})`);
  const bad = check(SUB, prorate("round_div(price * (end - begin), end - now(Day), floor)"));
  line(bad.result === "violation" && bad.property === "refund_le_price", `the formula with end - begin and end - now(Day) swapped is caught: ${show(bad)}`);
  if (bad.result === "violation") {
    const s0 = bad.steps[0] as Run["steps"] extends (infer T)[] | undefined ? T : never;
    const dayOf = (k: number) => (bad.steps[k] as unknown as { today?: Record<string, string> }).today?.Day;
    line(typeof s0.start === "string" && /^@2027-01-\d\dT\d\d:\d\d:\d\d\.\d{3}$/.test(s0.start) && dayOf(0) !== undefined,
      `the counterexample starts at an instant of the range: ${s0.start}, now(Day) ${dayOf(0)}`);
    const again = runComponent(SUB, prorate("round_div(price * (end - begin), end - now(Day), floor)"), { trace: bad.steps }) as Run;
    line(again.result === "violation" && again.property === "refund_le_price" && again.steps?.[0].start === s0.start, `viz run replays it from its start (${again.result} ${again.property ?? ""})`);
  }
}

// ---- the boundary, timers at a date, the horizon
const svc = (days: number, extra = "", lag = true) => `
type Day = date 1d in @2027-01-01 .. @2027-01-${String(days).padStart(2, "0")} zone -03:00
contract C {
  message Go(d: Day)
  message Ok(d: Day)
  message Bad
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
  property never_bad: never cli!Bad
${extra}${lag ? "  time { timer lag 0ms }\n" : ""}}
`;

console.log("[the boundary]");
{
  // a timer at a date fires at the first instant of its unit, which is already the new day
  const c = `
component X for S {
  var want: Day
  timer T
  on cli?Go(d) { want = d  start T at d }
  on T { if now(Day) == want or now(Day) > want { send cli!Ok(now(Day)) } else { send cli!Bad } }
}
`;
  const r = check(svc(4), c);
  line(r.result === "proved", `a timer at a date sees its own day (or a later one, if armed late): ${show(r)}`);
  const strict = c.replace("if now(Day) == want or now(Day) > want", "if now(Day) == want");
  const r2 = check(svc(4), strict);
  line(r2.result === "violation" && r2.property === "never_bad", `a date already past fires at once, on a later day: ${show(r2)}`);
  // concrete: a step at 23:59:59.999 sees the old day, 1 ms later the new one
  const echo = `
component X for S {
  on cli?Go(d) { if d == now(Day) { send cli!Ok(d) } else { send cli!Bad } }
}
`;
  const at = (start: string, ms: number) => runComponent(svc(4, "", false), echo, {
    start, trace: [{ act: { type: "env_send", port: "cli", msg: "Go", values: ["@2027-01-01"] } }, ...(ms ? [{ act: { type: "advance", ms } }] : []), { act: { type: "deliver", port: "cli" } }],
  }) as Run;
  const before = at("@2027-01-01T23:59:59.999", 0), after = at("@2027-01-01T23:59:59.999", 1);
  const dayAt = (r: Run) => r.steps?.at(-1)?.today?.Day;
  line(before.result === "stopped" && dayAt(before) === "@2027-01-01" && after.result === "violation" && dayAt(after) === "@2027-01-02",
    `23:59:59.999 is still 2027-01-01 (${dayAt(before)}), 1 ms later 2027-01-02 (${dayAt(after)}), in the offset -03:00`);
}

console.log("[the horizon]");
{
  // a deadline after the end of the range never comes: no deadlock, and the proof names the range
  const c = `
component X for S {
  timer T
  on cli?Go(d) { if now(Day) == d { start T after 2d } else { send cli!Ok(d) } }
  on T { send cli!Ok(now(Day)) }
}
`;
  const r = check(svc(3), c);
  line(r.result === "proved" && "range" in r && r.range!.includes("@2027-01-03"), `a timer due after the end of the range: no deadlock: ${show(r)}`);
  // a response owed with nothing armed is a deadlock whatever the range
  const r2 = check(svc(3), `
component X for S {
  on cli?Go(d) { if now(Day) == d { } else { send cli!Ok(d) } }
}
`);
  line(r2.result === "violation" && r2.kind === "deadlock", `a response owed with nothing to come is still a deadlock: ${show(r2)}`);
  // viz run: time does not pass the end of the range
  const run = runComponent(svc(2, "", false), `
component X for S {
  on cli?Go(d) { send cli!Ok(now(Day)) }
}
`, { start: "@2027-01-02T12:00", trace: [{ act: { type: "advance", ms: 12 * 3_600_000 } }, { act: { type: "advance", ms: 1 } }] }) as Run;
  line(run.result === "error" && /outside_date_range/.test(run.message ?? ""), `viz run: time cannot pass the end of the range (${run.message})`);
  const out = runComponent(svc(2, "", false), `
component X for S {
  on cli?Go(d) { send cli!Ok(now(Day)) }
}
`, { start: "@2027-01-03", trace: [] }) as Run;
  line(out.result === "error" && /is outside @2027-01-01 \.\. @2027-01-02, the range of Day/.test(out.message ?? ""), `viz run: a start after the range (${out.message})`);
}

console.log("[the cost]");
{
  // for a fixed program whose only date is now(D), the counts grow linearly with the number of units: one more day
  // adds the same states and transitions
  const cost = (days: number) => `
type Day = date 1d in @2027-01-01 .. @${new Date(Date.UTC(2027, 0, days)).toISOString().slice(0, 10)} zone +00:00
contract C {
  message Go
  message Ok
  message Sunday
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Sunday -> I }
}
service S {
  provides cli: C
}
`;
  const c = `
component X for S {
  on cli?Go { if weekday(now(Day)) == 6 { send cli!Sunday } else { send cli!Ok } }
}
`;
  // from 4 days on the range holds a Sunday (2027-01-03); the counts are then exactly 5N - 1 states and 11N - 9
  // transitions
  const ns = [4, 8, 16, 32];
  const counts = ns.map((n) => { const r = check(cost(n), c); return r.result === "proved" ? [r.states, r.transitions] : [-1, -1]; });
  line(counts.every(([st, tr], i) => st === 5 * ns[i] - 1 && tr === 11 * ns[i] - 9),
    `states/transitions for ${ns.join(", ")} days: ${counts.map((x) => x.join("/")).join(", ")}, that is 5N - 1 and 11N - 9`);
}

console.log("[what is rejected]");
{
  const base = svc(4) + "\ntype Other = date 1h in @2027-01-01 .. @2027-01-02 zone +00:00\n";
  const cases: [string, string, string][] = [
    ["now of a value, not a type", "  on cli?Go(d) { if now(d) == d { } send cli!Ok(d) }", "'now' takes a date type"],
    ["a timer at a date literal", "  timer T\n  on cli?Go(d) { start T at @2027-01-02  send cli!Ok(d) }\n  on T { }", "store it in a date variable first"],
  ];
  for (const [what, body, frag] of cases) {
    const r = check(base, `component X for S {\n${body}\n}\n`);
    line(r.result === "error" && errs(r).includes(frag), `${what}: ${errs(r)}`);
  }
}

console.log("[several clocks]");
{
  // one instant for every clock: days and hours in one offset agree on the weekday, whatever the start
  const two = (hourZone: string) => `
type Day  = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00
type Hour = date 1h in @2026-12-31T22:00 .. @2027-01-03T05:00 zone ${hourZone}
contract C {
  message Go
  message Ok
  message Bad
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
  property never_bad: never cli!Bad
  time { timer lag 0ms }
}
`;
  const c = `
component X for S {
  on cli?Go { if weekday(now(Day)) == weekday(now(Hour)) { send cli!Ok } else { send cli!Bad } }
}
`;
  const same = check(two("+00:00"), c);
  line(same.result === "proved" && "range" in same && /where they overlap/.test(same.range ?? ""),
    `Day and Hour in one offset never disagree, since they read one instant: ${show(same)} (${"range" in same ? same.range : ""})`);
  // in another offset they disagree three hours a day: the counterexample starts in those hours, and replays
  const off = check(two("-03:00"), c);
  line(off.result === "violation" && off.property === "never_bad", `Hour at -03:00 disagrees with Day at +00:00 after midnight UTC: ${show(off)}`);
  if (off.result === "violation") {
    const st = off.steps[0] as unknown as { start?: string };
    const again = runComponent(two("-03:00"), c, { trace: off.steps }) as Run;
    line(again.result === "violation" && again.property === "never_bad", `viz run replays it from ${st.start} (${JSON.stringify((off.steps.at(-1) as unknown as { today?: unknown }).today)})`);
  }
  // the run lives where the ranges overlap; ranges that do not overlap are refused
  const apart = check(two("+00:00").replace("@2026-12-31T22:00 .. @2027-01-03T05:00", "@2027-02-01T00:00 .. @2027-02-02T00:00"), c);
  line(apart.result === "error" && /do not overlap/.test(errs(apart)), `ranges that do not overlap: ${errs(apart)}`);
  // a timer at a date of the second clock fires in its own hour
  const t = check(two("+00:00"), `
component X for S {
  var at: Hour
  timer T
  on cli?Go { at = now(Hour)  start T at at  send cli!Ok }
  on T { if now(Hour) != at { at = at + 10000 } }
}
`);
  line(t.result === "proved", `a timer at a date of the second clock fires in its hour (another hour would store a date out of range): ${show(t)}`);
  const late = check(two("+00:00"), `
component X for S {
  var at: Hour
  timer T
  on cli?Go { at = now(Hour)  if at < @2027-01-03T05:00 { start T at at + 1 }  send cli!Ok }
  on T { if now(Hour) == at + 1 { at = at + 10000 } }
}
`);
  line(late.result === "violation" && late.kind === "runtime_error" && /handler T/.test("detail" in late ? late.detail : ""), `and the timer at the next hour sees that hour: ${show(late)}`);
}

console.log("[starts and budgets]");
{
  const ms1 = (last: string) => `
type Tick = date 1ms in @2027-01-01T00:00:00.000 .. @${last} zone +00:00
contract C {
  message Go
  message Ok
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I }
}
service S {
  provides cli: C
}
`;
  const echo = `
component X for S {
  var at: Tick
  on cli?Go { at = now(Tick)  send cli!Ok }
}
`;
  // a start below 1 ms: written in fixed point, and the clock's scale counts its decimals
  const tiny = runComponent(ms1("2027-01-01T00:00:00.009"), echo, { start: 0.0000001, trace: [] }) as Run;
  const back = runComponent(ms1("2027-01-01T00:00:00.009"), echo, { trace: tiny.steps ?? [] }) as Run;
  line(tiny.result === "stopped" && tiny.steps?.[0].start === "@2027-01-01T00:00:00.0000000001" && back.steps?.[0].start === tiny.steps?.[0].start,
    `a start 0.0000001 ms in is written in fixed point, and read back: ${tiny.steps?.[0].start ?? tiny.message} (${back.steps?.[0].start ?? back.message})`);
  const frac = runComponent(ms1("2027-01-01T00:00:00.009"), echo, {
    start: "@2027-01-01T00:00:00.00075", trace: [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }],
  }) as Run;
  line(frac.result === "stopped" && (frac.steps?.at(-1)?.variables.at as string) === "@2027-01-01T00:00:00.000",
    `a start 0.75 ms into a 1 ms unit: the unit has 0.25 ms left, and a step there sees it (${frac.result} ${frac.message ?? JSON.stringify(frac.steps?.at(-1)?.variables)})`);
  const bad = runComponent(ms1("2027-01-01T00:00:00.009"), echo, { start: "@2027-01-01\nT00:00", trace: [] }) as Run;
  line(bad.result === "error" && /is not an instant|not a date/.test(bad.message ?? ""), `a start with a line break: ${bad.message}`);
  // a year of milliseconds: the starts are more than the budget, a resource limit before any is listed
  const year = check(ms1("2027-12-31T23:59:59.999"), echo);
  line(year.result === "inconclusive" && /stretches of Tick/.test("reason" in year ? year.reason : ""), `a year of 1 ms units: ${show(year)} ${"reason" in year ? year.reason.slice(0, 90) : ""}`);
  // viz run passes a year of 1 ms units at once, when no timer waits on the way
  const t0 = Date.now();
  const long = runComponent(ms1("2027-12-31T23:59:59.999"), echo, {
    trace: [{ act: { type: "advance", ms: 31_449_600_000 } }, { act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }],
  }) as Run;
  line(long.result === "stopped" && (long.steps?.at(-1)?.variables.at as string) === "@2027-12-31T00:00:00.000" && Date.now() - t0 < 20_000,
    `viz run passes 364 days of 1 ms units at once: ${long.result} ${long.message ?? long.steps?.at(-1)?.variables.at} in ~${Date.now() - t0} ms`);
  // a start with more decimals than the clock counts exactly is an error, not a crash
  const fine = runComponent(ms1("2027-01-01T00:00:00.009"), echo, { start: 1e-101, trace: [] }) as Run;
  line(fine.result === "error" && /decimals of ms/.test(fine.message ?? ""), `a start of 1e-101 ms: ${fine.message}`);
  // with a scale given, the start is one of its ticks
  const coarse = runComponent(ms1("2027-01-01T00:00:00.001"), echo, { start: 0.75, scale: 1, trace: [] }) as Run;
  const ok100 = runComponent(ms1("2027-01-01T00:00:00.001"), echo, { start: 0.75, scale: 100, trace: [] }) as Run;
  const ok0 = runComponent(ms1("2027-01-01T00:00:00.001"), echo, { start: 0, scale: 1, trace: [] }) as Run;
  line(coarse.result === "error" && /between two ticks/.test(coarse.message ?? "") && ok100.result === "stopped" && ok0.result === "stopped",
    `a start of 0.75 ms with 1 tick per ms is refused (${coarse.message}); with 100 per ms, or 0 ms with 1, it runs`);
  // a large start on a tick is on a tick, whatever the floating-point product says (70000000.07 * 10000)
  const big = runComponent(ms1("2027-01-02T00:00:00.000"), echo, {
    start: 70_000_000.07, scale: 10_000,
    trace: [{ act: { type: "advance", ms: 0.0001 } }],
  }) as Run;
  line(big.result === "stopped", `a start of 70000000.07 ms at 10000 ticks per ms is on a tick: ${big.result} ${big.message ?? ""}`);
  // a date type written in place has a clock too, and its range bounds the run
  const inPlace = check(ms1("2027-01-01T00:00:00.009").replace("provides cli: C", "provides cli: C\n  time { timer lag 0ms }"), `
component X for S {
  var at: Tick
  var d: date 1d in @2026-01-01 .. @2026-01-02 zone +00:00
  timer T
  on cli?Go { at = now(Tick)  start T at d  send cli!Ok }
  on T { }
}
`);
  line(inPlace.result === "error" && /do not overlap/.test(errs(inPlace)), `a timer at a date type written in place: its clock counts (${errs(inPlace)})`);
}

console.log("[field windows]");
{
  const win = (field: string) => `
type Day = date 1d in @2027-01-01 .. @2027-01-06 zone +00:00
contract C {
  message Go(end: ${field})
  message Ok
  message Bad
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
  property never_bad: never cli!Bad
}
`;
  const c = `
component X for S {
  on cli?Go(e) { if e <= now(Day) or e > now(Day) + 3 { send cli!Bad } else { send cli!Ok } }
}
`;
  // the window holds every date the handler sees between 1 and 3 days after today; the bare type does not
  const inside = check(win("Day[1..3]"), c);
  line(inside.result === "proved", `Day[1..3]: the handler sees 1 to 3 days after today: ${show(inside)}`);
  const bare = check(win("Day"), c);
  line(bare.result === "violation" && bare.property === "never_bad", `the bare Day takes today: ${show(bare)}`);
  // viz run: a date outside the window is rejected when it arrives, naming the window
  const r = runComponent(win("Day[1..3]"), c, { trace: [
    { act: { type: "env_send", port: "cli", msg: "Go", values: ["2027-01-01"] } }, { act: { type: "deliver", port: "cli" } },
  ] }) as Run;
  const said = (r.steps?.at(-1) as unknown as { action?: string })?.action ?? r.message;
  line(r.result === "stopped" && /rejects .*end = @2027-01-01, outside Day\[1\.\.3\] \(@2027-01-02 \.\. @2027-01-04\)/.test(said ?? ""), `viz run: ${said}`);
  // the runtime rejects it too (reason "window"), and takes a date inside
  const g = await loadGenerated(load(win("Day[1..3]"), c), fs.mkdtempSync(path.join(os.tmpdir(), "viz-date-clock-")), "w");
  const rt = new Runtime(g, { clock: () => Date.parse("2027-01-01T12:00:00.000Z") });
  const no = rt.receive("e", "cli", "Go", ["2027-01-05"]);
  const yes = rt.receive("f", "cli", "Go", ["2027-01-04"]);
  line(no.outcome === "rejected" && no.reason === "window" && yes.outcome === "received", `the runtime: @2027-01-05 is ${no.outcome} (${no.reason}), @2027-01-04 is ${yes.outcome}`);
  // where a window is refused
  for (const [what, svcText, comp, want] of [
    ["on a variable", win("Day"), "component X for S {\n  var v: Day[1..3]\n  on cli?Go(e) { send cli!Ok }\n}\n", "applies to a message field"],
    ["of a type that is not a date", win("Day").replace("message Go(end: Day)", "message Go(end: Cents[1..3])").replace("contract C", "type Cents = int[0..9]\ncontract C"), c, "applies to a date or timeline type"],
    ["on a message the component sends", win("Day").replace("message Ok", "message Ok(at: Day[0..1])"), "component X for S {\n  on cli?Go(e) { send cli!Ok(now(Day)) }\n}\n", "the component sends 'Ok'"],
    ["that is empty", win("Day[3..1]"), c, "empty window"],
  ] as const) {
    const out = check(svcText, comp);
    line(out.result === "error" && errs(out).includes(want), `a window ${what}: ${errs(out)}`);
  }
}

console.log("[a clock with no date place]");
{
  // a component that reads now(D) but holds no date (no variable, entry or field of a date type) still gets its date
  // clock: it was routed to the 0.x checker, which has none, and reported an internal error
  const plain = `
type Day = date 1d in @2027-01-01 .. @2027-01-05 zone +00:00
contract C {
  message Go
  message Ok
  message Bad
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
  property good: never cli!Bad
}
`;
  const comp = (cond: string) => `component X for S { on cli?Go { if ${cond} { send cli!Bad } else { send cli!Ok } } }`;
  const bad = check(plain, comp("now(Day) == @2027-01-03"));
  line(bad.result === "violation" && bad.kind === "property" && bad.property === "good",
    `now(Day) read with no date place: the property violation, not an internal error: ${show(bad)}`);
  const ok = check(plain, comp("now(Day) > @2027-01-05"));
  line(ok.result === "proved" && "range" in ok && ok.range === "runs inside @2027-01-01 .. @2027-01-05, the range of Day",
    `no day of the range is after its last: ${show(ok)}`);
  // a timer at a date computed from now(Day), still with no date place
  const timed = `component X for S { timer T  on cli?Go { if now(Day) < @2027-01-05 { start T at now(Day) + 1 }  send cli!Ok } on T { if now(Day) == @2027-01-01 { send cli!Bad } } }`;
  const t = check(plain.replace("  property good", "  time { timer lag 0ms }\n  property good"), timed);
  line(t.result === "proved", `a timer at now(Day) + 1 (before the last day) never fires on the first day: ${show(t)}`);
}

console.log("[the runtime]");
{
  // the generated code in the runtime: now(D) from the runtime's clock, a timer at a date at its first instant, and
  // outside_date_range before and after the range (the conformance case date-clock compares it with viz run)
  const pair = load(svc(4), `
component X for S {
  var want: Day
  timer T
  on cli?Go(d) { want = d  start T at d  send cli!Ok(now(Day)) }
  on T { if now(Day) == want { } else { send cli!Bad } }
}
`);
  const g = await loadGenerated(pair, fs.mkdtempSync(path.join(os.tmpdir(), "viz-date-clock-")), "x");
  const at = (text: string) => Date.parse(text);
  let now = at("2027-01-01T03:00:00.000Z"); // 2027-01-01 00:00 at -03:00
  const due: Scheduled[] = [];
  const rt = new Runtime(g, { clock: () => now, schedule: (t) => { due.push(t); } });
  const go = rt.receive("e", "cli", "Go", ["2027-01-03"]);
  line(go.outcome === "received" && JSON.stringify(go.events.at(-1)?.values) === JSON.stringify(["2027-01-01"]),
    `now(Day) in the runtime is the day of its clock in -03:00: ${JSON.stringify(go.events.at(-1)?.values)}`);
  const t = due.find((x) => "timer" in x && x.timer === "T");
  line(t?.at === at("2027-01-03T03:00:00.000Z"), `the timer at @2027-01-03 is scheduled at its first instant, ${t ? new Date(t.at).toISOString() : "none"}`);
  now = t!.at;
  const fired = rt.fire("e", "T", t!.generation);
  line(fired.outcome === "received" && !fired.events.some((e) => e.msg === "Bad"), `it fires on that day: ${fired.outcome} ${fired.events.map((e) => e.msg).join(",")}`);
  now = at("2027-01-05T03:00:00.000Z"); // the day after the range
  const after = rt.receive("e", "cli", "Go", ["2027-01-04"]);
  line(after.outcome === "violation" && after.violation?.kind === "outside_date_range", `a step after the range: ${after.violation?.kind} (${after.violation?.message})`);
  const early = new Runtime(g, { clock: () => at("2027-01-01T02:59:59.999Z") }).receive("e", "cli", "Go", ["2027-01-02"]);
  line(early.outcome === "violation" && early.violation?.kind === "outside_date_range", `a step 1 ms before the range: ${early.violation?.kind}`);
  // outside the range, time does not pass in the state
  const before = rt.snapshot("e").now;
  const tk = rt.tick("e");
  // PO11: the episode outside the range was reported once, by the step that first saw it; tick does not repeat it
  line(rt.snapshot("e").now === before && /outside_date_range/.test(after.breach?.join(" ") ?? "") && tk.breach.length === 0,
    `tick after the range keeps the state; the breach came once, with the first step outside (${after.breach?.join(" ")}), not again with tick`);
  // a notification refused before the range is not recorded: its retry inside the range is not a copy
  const req = load(`
type Day = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00
contract N {
  message Ping
  queue 1
  protocol { initial I  I ! Ping -> I }
}
contract C {
  message Ok(d: Day)
  queue 1
  protocol { initial I  I ! Ok -> I }
}
service S {
  provides cli: C
  requires src: N
}
`, `
component X for S {
  on src?Ping { send cli!Ok(now(Day)) }
}
`);
  const g2 = await loadGenerated(req, fs.mkdtempSync(path.join(os.tmpdir(), "viz-date-clock-")), "y");
  let clk = at("2026-12-31T23:59:59.999Z");
  const rt2 = new Runtime(g2, { clock: () => clk });
  const first = rt2.receive("e", "src", "Ping", [], { id: "p1" });
  clk = at("2027-01-01T00:00:00.000Z");
  const retry = rt2.receive("e", "src", "Ping", [], { id: "p1" });
  line(first.violation?.kind === "outside_date_range" && retry.outcome === "received" && retry.events.some((e) => e.msg === "Ok"),
    `a notification refused before the range, retried inside it: ${first.violation?.kind}, then ${retry.outcome} ${retry.events.map((e) => e.msg).join(",")}`);
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
