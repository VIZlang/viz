// Self-test of time (F5, docs/design/0.1-language.md): the acceptance tests AT2 (5 s against 24 h, uniform scaling),
// AT3 (a loss on a requires port, answered by a timeout) and AT5 (a stale reply after a timeout is discarded); the
// design's Sessions example; the cost of a periodic timer; what the typechecker rejects; and `viz run` with time.
// The random programs are in differential/run-timed.ts (the region-graph differential).
import { check, runComponent as runAny } from "../src/check/oracle.js";
import type { Step } from "../src/check/explore.js";
import { ConcreteClock, Semantics, type State, cmp, ticksOf } from "../src/run/step.js";
import { type Mutation, eachMutant } from "./mutant.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}${"transitions" in r ? ", " + r.transitions + " transitions" : ""}`;
const last = (r: R) => (r.result === "violation" ? r.steps[r.steps.length - 1] : undefined);
type Run = { result: string; message?: string; kind?: string; property?: string; steps: Step[] };
const run = (service: string, component: string, trace: unknown[]): Run => {
  const r = runAny(service, component, { trace: trace.map((act) => ({ act })) as never }) as { result: string; message?: string; kind?: string; property?: string; errors?: { message: string }[]; steps?: Step[] };
  return { result: r.result, message: r.message ?? r.errors?.map((e) => e.message).join("; "), kind: r.kind, property: r.property, steps: r.steps ?? [] };
};

// ---- AT2: a retry after 5 s and an expiry after 24 h
const at2 = (k: number, retry: number, exp: number, lag: number, within: number) => [`
type Code = opaque
contract C {
  key s: Code
  message Open
  message Expired
  protocol { initial Idle  Idle ? Open -> Live  Live ! Expired -> Done }
}
contract U {
  message Ping
  protocol { initial R  R ? Ping -> R }
}
service S {
  provides cli: C
  requires up: U
  time { timer lag ${lag * k}ms }
  property first: up!Ping precedes cli!Expired
  property expires: after cli?Open respond cli!Expired within ${within * k}ms
}
`, `
component W for S per s: Code {
  var pinged: bool
  timer retry
  timer expiry
  on cli?Open { start retry after ${retry * k}ms  start expiry after ${exp * k}ms }
  on retry { if not pinged { pinged = true  send up!Ping } }
  on expiry { send cli!Expired }
}
`] as const;

console.log("[AT2: 5 s against 24 h]");
{
  const base = check(...at2(1, 5000, 86_400_000, 50, 86_400_050));
  line(base.result === "proved", `the retry comes first and the expiry within 24 h + lag (${show(base)})`);
  for (const k of [1000, 86_400]) {
    const r = check(...at2(k, 5000, 86_400_000, 50, 86_400_050));
    const same = r.result === "proved" && base.result === "proved" && r.states === base.states && r.transitions === base.transitions;
    line(same, `every constant times ${k}: the same verdict and counts (${show(r)})`);
  }
  const year = check(...at2(1, 5000, 31_536_000_000, 50, 31_536_000_050));
  line(year.result === "proved", `5 s against 365 d: the same verdict (${show(year)})`);
  const swap = check(...at2(1, 86_400_000, 5000, 50, 86_400_050));
  line(swap.result === "violation" && swap.property === "first" && last(swap)?.now === "@5000ms" && last(swap)?.action === "timer 'expiry' fires",
    `24 h against 5 s: the expiry comes first, at its exact instant (${show(swap)}, ${last(swap)?.now} ${last(swap)?.action})`);
  const lag0 = check(...at2(1, 1000, 5000, 0, 5000));
  line(lag0.result === "proved", `a timer at 5 s with lag 0 against 'within 5s' (${show(lag0)})`);
  const lag1 = check(...at2(1, 1000, 5000, 1, 5000));
  line(lag1.result === "violation" && lag1.property === "expires" && last(lag1)?.now === "@5001ms", `with lag 1 ms: a violation at 5.001 s (${show(lag1)}, ${last(lag1)?.now})`);
}

// ---- AT3 and AT5: a payment that asks a bank
const pay = (timeout: boolean, extra = "") => `
contract Pay {
  message Charge
  message Done
  message Failed
  protocol { initial Idle  Idle ? Charge -> Busy  Busy ! Done -> Idle  Busy ! Failed -> Idle }
}
contract Bank {
  key exchange
  message Debit
  message Ok
${timeout ? "  message Unknown\n" : ""}  protocol { initial Idle  Idle ? Debit -> Wait  Wait ! Ok -> End${timeout ? "  Wait after 5s ! Unknown -> End" : ""} }
}
service Payments {
  provides cli: Pay
  requires bank: Bank
  time { timer lag 50ms }
  property answered: after cli?Charge respond cli!Done or cli!Failed
  ${extra}
}
`;
const payImpl = (unknown: boolean) => `
component P for Payments {
  on cli?Charge { send bank!Debit }
  on bank?Ok { send cli!Done }
  ${unknown ? "on bank?Unknown { send cli!Failed }" : ""}
}
`;

console.log("[AT3: a loss on a requires port, answered by a timeout]");
{
  const r0 = check(pay(false, "faults { loss 1 on bank }"), payImpl(false));
  line(r0.result === "violation" && r0.kind === "obligation", `'loss 1 on bank' without a timeout: the client waits forever (${show(r0)})`);
  const r1 = check(pay(true, "faults { loss 1 on bank }"), payImpl(true));
  line(r1.result === "proved", `with 'Wait after 5s ! Unknown' and a handler: proved (${show(r1)})`);
  const r2 = check(pay(true, "faults { loss 1 on bank }"), payImpl(false));
  line(r2.result === "violation" && r2.kind === "missing_handler" && /timeout of 5000 ms in state 'Wait'/.test(last(r2)?.action ?? ""),
    `a timeout without its handler is a missing handler, at 5 s (${show(r2)}: ${last(r2)?.now} ${last(r2)?.action})`);
}

console.log("[AT5: a stale reply after a timeout]");
{
  const once = "property once: after cli!Failed until cli?Charge: never cli!Done";
  const r = check(pay(true, once), payImpl(true));
  line(r.result === "proved", `the late Ok of a timed-out exchange is discarded: never Done after Failed (${show(r)})`);
  // the buggy model: the component times out by itself, on a contract without the timeout; the late Ok is delivered
  const own = `
component P for Payments {
  timer t
  on cli?Charge { start t after 5s  send bank!Debit }
  on bank?Ok { send cli!Done }
  on t { send cli!Failed }
}
`;
  const b = check(pay(false, once), own);
  line(b.result === "violation" && (b.result === "violation" && b.steps.some((s) => /delivers bank\?Ok/.test(s.action))),
    `a model that times out by itself takes the stale Ok, and is caught (${show(b)})`);
}

console.log("[the Sessions example of the design]");
{
  // the design's window, 1 min to 30 d: one zone per timed-out call (30 d / 5 s of them) without inclusion
  const sessions = (lag: string, window: string) => [`
type Code = opaque
contract Session {
  key s: Code
  message Open(expires: time[${window}])
  message Use
  message Done
  message Failed
  message Expired
  protocol {
    initial Idle
    Idle ? Open    -> Live
    Live ? Use     -> Busy
    Busy ! Done    -> Live
    Busy ! Failed  -> Live
    Busy ! Expired -> Closed
    Live ! Expired -> Closed
  }
}
contract Backend {
  key exchange
  message Call
  message Ok
  message Unknown
  protocol {
    initial Idle
    Idle ? Call -> Waiting
    Waiting ! Ok -> Closed
    Waiting after 5s ! Unknown -> Closed
  }
}
service Sessions {
  provides cli: Session
  requires be: Backend
  time { timer lag ${lag} }
  property answered: after cli?Use respond cli!Done or cli!Failed or cli!Expired within 6s
  property final:    after cli!Expired until cli?Open: never cli!Done
}
`, `
component SessionImpl for Sessions per s: Code {
  var until: time
  var busy: bool = false
  var calling: bool = false
  timer expiry
  on cli?Open(expires) { until = expires  start expiry at expires }
  on cli?Use {
    if now >= until { cancel expiry  send cli!Expired }
    else if calling { send cli!Failed }
    else { busy = true  calling = true  send be!Call }
  }
  on be?Ok      { calling = false  if busy { busy = false  send cli!Done } }
  on be?Unknown { calling = false  if busy { busy = false  send cli!Failed } }
  on expiry     { busy = false  send cli!Expired }
}
`] as const;
  const ok = check(...sessions("50ms", "1min..30d"));
  line(ok.result === "proved", `both properties hold (${show(ok)})`);
  const slow = check(...sessions("2s", "1min..30d"));
  line(slow.result === "violation" && slow.property === "answered" && /^time passes/.test(last(slow)?.action ?? ""),
    `with 'timer lag 2s', 'answered' fails: 6 s pass before the timeout fires (${show(slow)}, ${last(slow)?.now})`);
}

console.log("[the cost of a periodic timer]");
{
  // a poll every P inside a deadline D: the counts grow linearly with D / P
  const poll = (n: number) => [`
type Code = opaque
contract C {
  key s: Code
  message Open
  message Expired
  protocol { initial Idle  Idle ? Open -> Live  Live ! Expired -> Done }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property expires: after cli?Open respond cli!Expired within ${n * 5}s
}
`, `
component W for S per s: Code {
  timer poll
  timer deadline
  on cli?Open { start poll after 5s  start deadline after ${n * 5}s }
  on poll { start poll after 5s }
  on deadline { cancel poll  send cli!Expired }
}
`] as const;
  const counts = [10, 20, 40].map((n) => check(...poll(n)));
  const st = counts.map((r) => (r.result === "proved" ? r.states : -1));
  // states = a * (D / P) + b
  const a = (st[1] - st[0]) / 10, b = st[0] - 10 * a;
  line(counts.every((r) => r.result === "proved") && a > 0 && st[2] === 40 * a + b, `states = ${a} * (D / P) + ${b}: ${st.join(", ")} for D / P = 10, 20, 40`);
}

console.log("[what the typechecker rejects]");
{
  const svc = (body: string, contract = "") => `
type Code = opaque
type Grace = duration { 3d, 7d }
contract C {
  key s: Code
  message Open(at: time[0ms..1h])
  message Ok
${contract}  protocol { initial I  I ? Open -> W  W ! Ok -> I }
}
service S {
  provides cli: C
  time { timer lag 10ms }
}
`.replace("time { timer lag 10ms }", body);
  const comp = (body: string) => `
component W for S per s: Code {
  var t: time
  var u: time
  var g: Grace
  timer tm
  on cli?Open(at) { ${body} }
  on tm { }
}
`;
  const cases: [string, string, string, string][] = [
    ["time without the lag", svc(""), comp("t = now"), "declare the lag"],
    ["an instant built from another plus a duration", svc("time { timer lag 10ms }"), comp("t = u + 5s"), "is not allowed"],
    ["two instants subtracted", svc("time { timer lag 10ms }"), comp("if now - t < now { }"), "two instants cannot be subtracted"],
    ["a duration outside its set", svc("time { timer lag 10ms }"), comp("g = 5d"), "cannot assign"],
    ["an unknown timer", svc("time { timer lag 10ms }"), comp("start nope after 1s"), "unknown timer 'nope'"],
    ["a timeout to a state that is not final", svc("time { timer lag 10ms }", "  message Late\n").replace("W ! Ok -> I }", "W ! Ok -> I  W after 1s ! Late -> I }"), comp(""), "must end in a final state"],
    ["a timeout on a contract without key", svc("time { timer lag 10ms }", "  message Late\n").replace("  key s: Code\n", "").replace("W ! Ok -> I }", "W ! Ok -> F  W after 1s ! Late -> F }"), comp("").replace(" per s: Code", ""), "needs a keyed contract"],
    ["a time field without its window", svc("time { timer lag 10ms }").replace("time[0ms..1h]", "time"), comp(""), "give its window"],
    ["'within' on precedes without each", svc("time { timer lag 10ms }\n  property p: cli?Open precedes cli!Ok within 1s"), comp(""), "'within' applies to 'precedes each'"],
    ["a duration with a space", svc("time { timer lag 10 ms }"), comp(""), "expected the lag"],
  ];
  for (const [what, s, c, frag] of cases) {
    const r = check(s, c);
    const msg = r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : r.result;
    line(r.result === "error" && msg.includes(frag), `rejected: ${what} (${msg.slice(0, 120)})`);
  }
  const ok = check(svc("time { timer lag 10ms }"), comp("t = now + 5s  u = at  g = 7d  if now < t + g and now >= u - 1min { start tm at u } else { start tm after g }  if t == none { cancel tm }"));
  line(ok.result !== "error", `accepted: instants from now and from a field, durations of a set, start at and after, cancel (${show(ok)})`);
}

console.log("[viz run with time]");
{
  const svc = `
type Code = opaque
contract C {
  key s: Code
  message Open(at: time[1s..10s])
  message Ok
  protocol { initial I  I ? Open -> W  W ! Ok -> I }
}
service S {
  provides cli: C
  time { timer lag 100ms }
}
`;
  const comp = `
component W for S per s: Code {
  timer tm
  on cli?Open(at) { start tm at at }
  on tm { send cli!Ok }
}
`;
  const open = { type: "env_send", port: "cli", msg: "Open", values: [null] };
  const a = run(svc, comp, [open, { type: "deliver", port: "cli", times: [2500] }, { type: "advance", ms: 2500 }, { type: "timer", timer: "tm" }]);
  line(a.result === "stopped" && a.steps[2]?.timers?.tm === "@2500ms" && a.steps[4]?.events?.[0] === "cli!Ok",
    `the field's instant is 2.5 s after arrival, the timer fires at it (${a.steps.map((s) => `${s.now} ${s.action}`).slice(1).join(" | ") || a.message})`);
  const early = run(svc, comp, [open, { type: "deliver", port: "cli", times: [2500] }, { type: "advance", ms: 2000 }, { type: "timer", timer: "tm" }]);
  line(early.result === "error" && /not enabled/.test(early.message ?? ""), `a timer does not fire before its deadline (${early.message})`);
  const past = run(svc, comp, [open, { type: "deliver", port: "cli", times: [2500] }, { type: "advance", ms: 2601 }]);
  line(past.result === "error" && /cannot pass beyond the deadline of timer 'tm'/.test(past.message ?? ""), `time cannot pass beyond a deadline plus the lag (${past.message})`);
  const out = run(svc, comp, [open, { type: "deliver", port: "cli", times: [11000] }]);
  line(out.result === "error" && /outside the window/.test(out.message ?? ""), `an offset outside the window is not a delivery (${out.message})`);
  const late = run(svc, comp, [open, { type: "deliver", port: "cli", late: true }]);
  line(late.result === "stopped" && /an instant is outside its window after arrival/.test(late.steps[2]?.action ?? ""), `'late': the runtime rejects the message (${late.steps[2]?.action})`);
  const fine = run(svc, comp, [open, { type: "deliver", port: "cli", times: [1250] }, { type: "advance", ms: 1250.05 }]);
  const seven = run(svc, comp, [open, { type: "deliver", port: "cli", times: [1024.09] }]);
  line(seven.result === "stopped" && /at=@1024\.09ms/.test(seven.steps[2]?.action ?? ""), `an offset of 1024.09 ms (102408.99999999999 in floating point) is whole ticks (${seven.steps[2]?.action ?? seven.message})`);
  line(fine.result === "stopped" && fine.steps[3]?.now === "@1250.05ms", `instants in exact decimals of ms (${fine.steps[3]?.now ?? fine.message})`);
}

console.log("[found in review]");
{
  // a value replaced by another leaves only the second one (#2) in the state: a third, new value must still be
  // offered
  const svc = `
type T = opaque
contract C {
  message Put(v: T)
  message Diff
  queue 1
  protocol { initial S  S ? Put -> S  S ! Diff -> S }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property same: never cli!Diff
}
`;
  const comp = `
component W for S {
  var a: T
  var b: T
  var n: int[0..2]
  on cli?Put(v) {
    if n == 0 { a = v  n = 1 }
    else if n == 1 { if v != a { b = v  a = none  n = 2 } }
    else if v != b { send cli!Diff }
  }
}
`;
  const r = check(svc, comp);
  line(r.result === "violation" && r.property === "same", `a third Put with a value never seen is explored (${show(r)})`);
  const keyed = svc.replace("contract C {", "type K = opaque\ncontract C {\n  key k: K\n  message Late(x: int[0..1])")
    .replace("S ! Diff -> S }", "S ! Diff -> S  S after 1s ! Late -> F }").replace("provides cli: C", "provides cli: C max 1");
  const withFields = check(keyed, comp);
  const msg = withFields.result === "error" ? withFields.errors.map((e) => e.message).join(" | ") : withFields.result;
  line(withFields.result === "error" && /cannot have fields/.test(msg), `a timeout's message has no fields (${msg.slice(0, 110)})`);
  const bad = run(...at2(1, 1000, 5000, 0, 5000), [{ type: "advance", ms: 0, watch: "yes" }]);
  line(bad.result === "error" && /'watch' must be a list/.test(bad.message ?? ""), `'watch' of an advance is checked (${bad.message})`);
  const tiny = run(...at2(1, 1000, 5000, 0, 5000), [{ type: "advance", ms: 1e-7 }]);
  line(tiny.result === "stopped" && tiny.steps[1]?.now !== "@0ms", `an advance written 1e-7 ms is not rounded away (${tiny.steps[1]?.now ?? tiny.message})`);
  const tooFine = run(...at2(1, 1000, 5000, 0, 5000), [{ type: "advance", ms: 1e-16 }]);
  line(tooFine.result === "error" && /at most 9 are exact/.test(tooFine.message ?? ""), `an instant finer than 9 decimals is refused, not rounded (${tooFine.message})`);
  const tooFar = run(...at2(1, 1000, 5000, 0, 5000), [{ type: "advance", ms: 31_536_000_000 }, { type: "advance", ms: 1e-7 }]);
  line(tooFar.result === "error" && /2\^53 ticks/.test(tooFar.message ?? ""), `an instant beyond the exact range of the clock is refused (${tooFar.message})`);
}

console.log("[D2: comparing two stored instants (AT14)]");
{
  // Bengtsson and Yi's counterexample ("Timed Automata: Semantics, Algorithms and Tools", 2004, Fig. 6), of the same
  // kind as Bouyer's (whose own automaton, with four clocks and a loop, is not tested: her paper could not be read):
  // clocks x, y, z from 0; S0 -(z := 0)-> S1 -(y > 2, y := 0)-> S2 -(x < z + 1, z < y + 1)-> S3.
  // S3 is unreachable (the zone at S2 has x - y > 2, the guard needs x - y < 2), but the classical normalization by
  // the ceilings of the clocks (2 for y, 1 for z) enables the guard. Here each clock is a stored instant
  // (x = now - tx), so the guard x - z < 1 is tz < tx + 1ms and z - y < 1 is ty < tz + 1ms.
  const bouyer = [`
contract C {
  message Start
  message A
  message B
  message Go
  message Bad
  protocol { initial S0  S0 ? Start -> S1  S1 ? A -> S2  S2 ? B -> S3  S3 ? Go -> F  F ! Bad -> F  F ? Go -> F }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property unreachable: never cli!Bad
}
`, `
component W for S {
  var x: time
  var y: time
  var z: time
  var passed: bool
  on cli?Start { x = now  y = now  z = now }
  on cli?A { z = now }
  on cli?B { if now > y + 2ms { y = now  passed = true } }
  on cli?Go { if passed and z < x + 1ms and y < z + 1ms { send cli!Bad } }
}
`] as const;
  const b = check(...bouyer);
  line(b.result === "proved", `Bengtsson and Yi's counterexample: the last location is unreachable (${show(b)})`);
  // a booking: a slot of length LEN must start at least LEAD after now and must not overlap the stored one
  const booking = (k: number, lead: number, len: number) => [`
contract C {
  message Book(start: time[0ms..${(lead + len) * 2 * k}ms])
  message Ok
  message No
  queue 1
  protocol { initial I  I ? Book -> W  W ! Ok -> I  W ! No -> I }
}
service S {
  provides cli: C
  time { timer lag 0ms }
  property answered: after cli?Book respond cli!Ok or cli!No within 0ms
  property spaced: at_most 1 cli!Ok within ${len * k}ms
}
`, `
component B for S {
  var ps: time
  on cli?Book(start) {
    if start < now + ${lead * k}ms { send cli!No }
    else if ps != none and start < ps + ${len * k}ms and ps < start + ${len * k}ms { send cli!No }
    else { ps = start  send cli!Ok }
  }
}
`] as const;
  for (const [lead, len, what] of [[5000, 86_400_000, "5 s lead, 24 h slots"], [86_400_000, 5000, "24 h lead, 5 s slots"]] as const) {
    // at x1 the durations are the labelled ones; x86,400 keeps the largest instant (about 1.5e13 ms) below 2^47 ms
    const rs = [1, 1000, 86_400].map((k) => check(...booking(k, lead, len)));
    const sig = (r: R) => `${r.result}${"property" in r && r.property ? "/" + r.property : ""} ${"states" in r ? r.states : ""} ${"transitions" in r ? r.transitions : ""}`;
    line(rs.every((r) => sig(r) === sig(rs[0])) && rs[0].result !== "error", `${what}, scaled by 1, 1,000 and 86,400: the same verdict and counts (${sig(rs[0])})`);
  }

  // the pieces of one successor are made one at a time: with eight instants in variables and the constant 0, one
  // step has 8! orders, and a small budget ends the search without making them all
  const names = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const many = [`
contract C {
  message Put(${names.map((n) => `${n}: time[0ms..100ms]`).join(", ")})
  message Cmp
  message Hit
  protocol { initial S  S ? Put -> S  S ? Cmp -> T  T ! Hit -> S }
}
service S {
  provides cli: C
  time { timer lag 0ms }
}
`, `
component W for S {
${names.map((n) => `  var ${n}${n}: time`).join("\n")}
  on cli?Put(${names.join(", ")}) { ${names.map((n) => `${n}${n} = ${n}`).join("  ")} }
  on cli?Cmp { if aa != none and bb != none and aa < bb { send cli!Hit } else { send cli!Hit } }
}
`] as const;
  const t0 = Date.now();
  const budget = check(...many, { maxStates: 2000 });
  line(budget.result === "inconclusive" && Date.now() - t0 < 60_000, `a split of 8! pieces stops at the state budget (${show(budget)}, ~${Date.now() - t0} ms)`);

  const accepted = check(`
type Code = opaque
contract C {
  key k: Code
  message Open(at: time[0ms..1h])
  message Ok
  protocol { initial I  I ? Open -> W  W ! Ok -> I }
}
service S {
  provides cli: C
  time { timer lag 10ms }
}
`, `
component W for S per s: Code {
  var t: time
  on cli?Open(at) { if t == none or at > t + 1min { t = at  send cli!Ok } else { t = now  send cli!Ok } }
}
`);
  line(accepted.result !== "error", `two stored instants compared, one from a message field (${show(accepted)})`);
}

console.log("[a trace that times out on a port without conversations]");
{
  const service = "contract C { message Go  protocol { initial I  I ? Go -> I } }\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n}\n";
  const r = runAny(service, "component X for S { on cli?Go { } }", { trace: [{ act: { type: "timeout", port: "cli", msg: "Go" } }] as never }) as { result: string; code?: string; message?: string };
  line(r.result === "error" && r.code === "trace.invalid" && /has no conversations/.test(r.message ?? ""), `it is an invalid trace, not a crash: ${r.code} (${r.message})`);
}

console.log("[viz run --seed at the limits of exact numbers]");
{
  const program = (d: string) => `type D = date ${d} zone +00:00\ncontract C { message Go  message Ok(at: D)  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n}\n`;
  const component = "component X for S {\n  on cli?Go { send cli!Ok(now(D)) }\n}\n";
  type R = { result: string; code?: string; message?: string; steps?: unknown[] };
  /** the first of 20 seeds whose run is not `want`, or does not replay */
  const runs = (d: string, start: string, want: string): string => {
    for (let seed = 1; seed <= 20; seed++) {
      let r: R;
      try { r = runAny(program(d), component, { seed, steps: 40, trace: [{ action: "initial state", start }] as never }) as R; } catch (e) { return `seed ${seed} throws ${(e as Error).message}`; }
      if ((r.code ?? r.result) !== want && !(want === "stopped" && r.result === want)) return `seed ${seed}: ${r.result} ${r.message}`;
      if (want === "stopped" && JSON.stringify((runAny(program(d), component, { trace: r.steps as never }) as R).steps) !== JSON.stringify(r.steps)) return `seed ${seed}: its trace does not replay`;
    }
    return "";
  };
  const fine = runs("1min in @2027-01-01T00:00 .. @2027-01-01T01:00", "@2027-01-01T00:07:07.1231327356", "stopped") || runs("1d in @2027-01-01 .. @2027-01-20", "@2027-01-01T00:07:07.12310598", "stopped");
  line(!fine, fine || "starts with 7 and 5 decimals of ms: the time to the end of a unit is a whole number of ticks, and the runs replay");
  const far = runs("1d in @2027-01-01 .. @2027-01-20", "@2027-01-01T00:00:00.000000000001", "stopped");
  line(!far, far || "a day at 9 decimals of ms is past 2^53 ticks: that step is not taken, and the run goes on with the others");
  let back = "";
  for (let seed = 1; seed <= 30; seed++) {
    const r = runAny("type L = timeline back 4503599627370497 max 3\ncontract C { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S {\n  provides cli: C\n}\n", "component X for S {\n  var l: L\n  on cli?Go { l = now(L)  send cli!Ok }\n}\n", { seed, steps: 60 }) as R;
    if (r.result !== "stopped") back ||= `seed ${seed}: ${r.message}`;
  }
  line(!back, back || "a timeline's move back past the exact integers is not drawn");
}

console.log("[viz run --seed near 2^53: a step that would pass it is drawn again]");
{
  type R = { result: string; code?: string; message?: string; steps?: unknown[]; enabled?: { type: string }[] };
  const svc = (type: string, go = "message Go") => `${type}\ncontract C { ${go}  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n}\n`;
  const dated = "component X for S {\n  var d: D\n  timer t\n  on cli?Go { d = now(D)  start t after 3h }\n  on t { send cli!Ok }\n}\n";
  /** the first seed whose run does not end as `want`, gives no steps, does not replay, or lists a move that is refused */
  const runs = (service: string, component: string, start: string | null, steps: number, want: string): string => {
    for (let seed = 1; seed <= 40; seed++) {
      let r: R;
      try { r = runAny(service, component, { seed, steps, ...(start ? { trace: [{ action: "initial state", start }] as never } : {}) }) as R; } catch (e) { return `seed ${seed} throws ${(e as Error).message}`; }
      if (r.code !== want) return `seed ${seed}: ${r.result} ${r.code} ${r.message ?? ""}`;
      if (!r.steps) return `seed ${seed}: no steps`;
      if (JSON.stringify((runAny(service, component, { trace: r.steps as never }) as R).steps) !== JSON.stringify(r.steps)) return `seed ${seed}: its trace does not replay`;
      for (const act of (r.enabled ?? []).filter((x) => x.type === "move")) {
        const next = runAny(service, component, { trace: [...r.steps, { act }] as never }) as R;
        if (next.result === "error") return `seed ${seed}: lists ${JSON.stringify(act)}, which is refused: ${next.message}`;
      }
    }
    return "";
  };
  const day = "type D = date 1d in @2027-01-01 .. @2027-01-01 zone +00:00", days = "type D = date 1d in @2027-01-01 .. @2027-01-20 zone +00:00", hours = "type D = date 1h in @2027-01-01T00:00 .. @2027-01-01T04:00 zone +00:00";
  const moves = "component X for S {\n  var l: L\n  on cli?Go { l = now(L)  send cli!Ok }\n}\n", takes = "component X for S {\n  var l: L\n  on cli?Go(x) { l = x  send cli!Ok }\n}\n";
  for (const [what, service, component, start, steps, want] of [
    ["the time to the end of a unit is exact where the product with the scale is not", svc(day), dated, "@2027-01-01T00:00:00.00000000001", 60, "stop.no_action"],
    ["two instants a tick apart that are one number of ms: time passes in exact parts", svc("type D = date 144min in @2027-01-01T00:00 .. @2027-01-01T00:00 zone +00:00"), dated, "@2027-01-01T00:00:00.000000000008", 60, "stop.no_action"],
    ["a run that ends before a deadline past 2^53 is not refused for it", svc(days), dated, "@2027-01-01T00:00:00.000000000001", 1, "stop.step_limit"],
    ["when every step left passes 2^53: trace.decimals, with the steps, not trace.invalid", svc(hours), dated, "@2027-01-01T00:00:00.000000000001", 40, "trace.decimals"],
    ["the offset of a delivery on a timeline near the exact integers", svc("type L = timeline back 9007199254740990 max 1", "message Go(x: L[-10..10])"), takes, null, 60, "stop.step_limit"],
    ["a move that is refused is not listed at the stop", svc("type L = timeline back 4503599627370497 max 3"), moves, null, 4, "stop.step_limit"],
  ] as const) {
    const bad = runs(service, component, start, steps, want);
    line(!bad, bad ? `${what}: ${bad}` : what);
  }
  // the last tick of a day, far into the range: its end is counted from the start's whole ms and its decimals, since the
  // ticks of either from the start of the range are past 2^53
  const far = "component X for S {\n  var d: D\n  on cli?Go { d = now(D)  send cli!Ok }\n}\n", twoYears = svc("type D = date 1d in @2027-01-01 .. @2028-12-31 zone +00:00");
  let wrong = "";
  for (let day = 0; day < 700; day += 7) {
    const iso = (k: number) => new Date(Date.UTC(2027, 0, 1 + day + k)).toISOString().slice(0, 10);
    for (const [ms, want] of [[[0.999999999], iso(0)], [[0.999999999, 0.000000001], iso(1)]] as const) {
      const trace = [{ action: "initial state", start: `@${iso(0)}T23:59:59.999` }, ...ms.map((x) => ({ act: { type: "advance", ms: x } })), { act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }];
      const last = JSON.stringify((runAny(twoYears, far, { trace: trace as never }) as R).steps?.at(-1));
      if (!last?.includes(`"d":"@${want}"`)) wrong ||= `after ${ms.join(" and ")} ms from @${iso(0)}T23:59:59.999, now(D) is not ${want}: ${last}`;
    }
  }
  line(!wrong, wrong || "the last tick of a day and the first of the next, 9 decimals of ms, on 100 days of two years");
  // a run to the end of the range: its advances add up to the ticks from the start to the end, not to one more or less
  let short = "";
  for (const [ms, scale] of [["1008.29348951", 1e8], ["5000.00000007", 1e8], ["3456.123456789", 1e9], ["77.000000008", 1e9]] as const) {
    const type = scale === 1e8 ? day : "type D = date 144min in @2027-01-01T00:00 .. @2027-01-01T00:00 zone +00:00", [whole, part] = ms.split(".");
    const start = `@2027-01-01T00:00:${String(Math.floor(Number(whole) / 1000)).padStart(2, "0")}.${String(Number(whole) % 1000).padStart(3, "0")}${part}`;
    const want = BigInt(scale) * (scale === 1e8 ? 86_400_000n : 8_640_000n) - BigInt(whole) * BigInt(scale) - BigInt(part);
    for (let seed = 1; seed <= 10; seed++) {
      const r = runAny(svc(type), dated, { seed, steps: 60, trace: [{ action: "initial state", start }] as never }) as R;
      const sum = ((r.steps ?? []) as { act?: { type: string; ms: number } }[]).reduce((n, x) => n + (x.act?.type === "advance" ? BigInt(ticksOf(x.act.ms, scale)!) : 0n), 0n);
      if (r.code !== "stop.no_action" || sum !== want) short ||= `from ${start}, seed ${seed}: ${r.code}, ${sum} ticks, ${want} expected`;
    }
  }
  line(!short, short || "a run to the end of a range takes the exact number of ticks");
  // the end of a day past 2^53 ticks away, whose number of ms is rounded to one beyond it: the time to it passes in parts,
  // the first at once. A run may end with every step left past 2^53, when more than half of that has passed, and not
  // when the whole day is within it, as at the 1e7 ticks per ms of a start with fewer decimals
  let thrown = "";
  const ended = new Set<string>();
  for (let k = 1; k < 400; k += 7) for (let seed = 1; seed <= 3; seed++) {
    const start = `@2027-01-01T00:00:00.${String(k * 1234568).padStart(12, "0")}`;
    // the ticks per ms of this run: the start's decimals, without the zeros at their end
    const scale = 10 ** start.slice(-9).replace(/0+$/, "").length;
    try {
      const r = runAny(svc(day), dated, { seed, steps: 12, trace: [{ action: "initial state", start }] as never }) as R, passed = ((r.steps ?? []) as { act?: { type: string; ms: number } }[]).flatMap((x) => (x.act?.type === "advance" ? [ticksOf(x.act.ms, scale) ?? 0] : []));
      ended.add(r.code!);
      if (!passed.length || passed.some((n) => !(n > 0))) thrown ||= `from ${start}, seed ${seed}: no time passes, or not whole ticks: ${JSON.stringify(r.steps)}`;
      else if (r.code === "trace.decimals" ? scale * 86_400_000 < 2 ** 53 || !(passed.reduce((x, y) => x + y) > 2 ** 52) : r.code !== "stop.no_action" && r.code !== "stop.step_limit") thrown ||= `from ${start}, seed ${seed}: ${r.code} after ${passed.join(" + ")} ticks: ${r.message}`;
    } catch (e) { thrown ||= `from ${start}, seed ${seed}: ${(e as Error).message}`; }
  }
  if (!ended.has("stop.no_action") || !ended.has("trace.decimals")) thrown ||= `the runs end only with ${[...ended].join(", ")}`;
  line(!thrown, thrown || "the time to a deadline past 2^53 ticks away is offered in parts, and never past it");
  // a timer whose lag ends past 2^53 ticks: when time is all that is left, it passes up to the last exact instant, where
  // the timer comes
  const armed = svc("").replace("lag 0ms", "lag 20ms"), after = "component X for S {\n  timer t\n  on cli?Go { start t after 1s }\n  on t { send cli!Ok }\n}\n";
  const stuck = (runs: typeof runAny): string => {
    for (const left of [1000, 1010, 1020]) for (let seed = 1; seed <= 3; seed++) {
      const upTo = [{ act: { type: "advance", ms: Number.MAX_SAFE_INTEGER - left } }, { act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }];
      const r = runs(armed, after, { seed, steps: 1, trace: upTo as never }) as R, got = ((r.steps ?? []) as { act?: unknown }[]).slice(4).map((x) => JSON.stringify(x.act)).join(" ");
      if (got !== JSON.stringify({ type: "advance", ms: left })) return `${left} ms left, seed ${seed}: ${r.code} after ${got || "no step"}${r.message ? `: ${r.message}` : ""}`;
      const whole = runs(armed, after, { seed, steps: 2, trace: upTo as never }) as R, then = JSON.stringify((whole.steps?.at(-1) as { act?: unknown } | undefined)?.act);
      if (!then?.includes('"timer"')) return `${left} ms left, seed ${seed}: ${whole.code}, last ${then}`;
    }
    return "";
  };
  const held = stuck(runAny);
  line(!held, held || "with a lag that ends past 2^53 ticks and nothing else to do, time passes up to the last exact instant");
  const upToEnd = "passes(Math.min(next, Number.MAX_SAFE_INTEGER - (s.now ?? 0)));";
  const mutations: Mutation[] = [
    { name: "a seeded run with only time left past 2^53 ends", file: "run/run.ts", from: upToEnd, to: "" },
    { name: "a seeded run offers the whole time to the deadline again", file: "run/run.ts", from: upToEnd, to: "passes(next);" },
    { name: "a seeded run stops a tick before the last exact instant", file: "run/run.ts", from: upToEnd, to: "passes(Math.min(next, Number.MAX_SAFE_INTEGER - 1 - (s.now ?? 0)));" },
  ];
  await eachMutant(mutations, async (m, _check, load) => {
    const why = stuck(((await load("check/oracle.ts")) as { runComponent: typeof runAny }).runComponent);
    line(!!why, `the mutation '${m.name}' fails: ${why || "nothing fails"}`);
  });
  // the text of a step and its instant say the ticks as they are, near 2^53 too
  const texts: string[] = [];
  for (const [ms, want] of [[43199999.99999999, "43199999.99999999"], [0.07, "0.07"], [1500, "1500"], [8639999.999999993, "8639999.999999993"], [1e-8, "1e-8"], [2.5e-7, "2.5e-7"]] as const) {
    const r = runAny(svc(day), dated, { trace: [{ action: "initial state", start: "@2027-01-01T00:00:00.000" }, { act: { type: "advance", ms } }] as never }) as { steps?: { action: string; now?: string }[]; message?: string };
    const at = r.steps?.at(-1);
    const said = /^time passes: (.*) ms$/.exec(at?.action ?? "")?.[1] ?? String(r.message);
    if (said !== want || at?.now !== `@${said}ms`) texts.push(`${ms} ms reads '${at?.action}', now ${at?.now}`);
  }
  line(!texts.length, texts.join("; ") || "an advance reads as the ms it is, and so does the instant after it");
  // a delivery whose window passes the exact integers in part: its offset is drawn from the rest
  const edge = "type L = timeline back 1 max 1\ncontract C { message Go(x: L[-10..10])  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> F } }\nservice S {\n  provides cli: C\n}\n";
  const upTo = [{ act: { type: "move", line: "L", delta: 1 } }, { act: { type: "move", line: "L", delta: -1 } }, { act: { type: "move", line: "L", delta: Number.MAX_SAFE_INTEGER } }, { act: { type: "env_send", port: "cli", msg: "Go", values: [null] } }];
  let ends = "";
  for (let seed = 1; seed <= 40; seed++) {
    const r = runAny(edge, takes, { trace: upTo as never, seed, steps: 5 }) as R;
    if (r.result !== "stopped") ends ||= `seed ${seed}: ${r.result} ${r.message}`;
  }
  line(!ends, ends || "a delivery with a part of its window past the exact integers is drawn in the other part");
  const step = Semantics.prototype.step;
  let hidden = "";
  Semantics.prototype.step = function (...a: Parameters<typeof step>) { if (a[1].type === "deliver") throw new TypeError("boom 2^53"); return step.apply(this, a); };
  try { hidden = JSON.stringify(runAny(svc(days), dated, { seed: 1, steps: 20 })).slice(0, 160); } catch (e) { if ((e as Error).message !== "boom 2^53") hidden = (e as Error).message; } finally { Semantics.prototype.step = step; }
  line(!hidden, hidden || "a crash in a seeded step is not passed over as a step past the exact integers");
  const offset = runAny(svc("", "message Go(t: time[0ms..2h])"), "component X for S {\n  var e: time\n  on cli?Go(t) { e = t  send cli!Ok }\n}\n", { trace: [{ act: { type: "env_send", port: "cli", msg: "Go", values: [null] } }, { act: { type: "deliver", port: "cli", times: [33202.2715604] } }] as never }) as R;
  line(offset.result === "stopped", `an offset with 7 decimals of ms is taken, as an advance is: ${offset.result} ${offset.message ?? ""}`);
}

console.log("[a number of ms in ticks]");
{
  const wrong = (of: typeof ticksOf): string => {
  const bad: string[] = [];
  for (const [ms, scale, want] of [[0.07, 100, 7], [0.07, 10, null], [43199999.99999999, 1e8, 4319999999999999], [33202.2715604, 1e7, 332022715604], [1e-7, 1e7, 1], [1.5e-7, 1e7, null], [0.1 + 0.2, 10, 3], [1.0000001, 1, null], [10_000_001, 1e-7, null], [300_000, 1e-5, 3], [120, 0.1, 12], [125, 0.1, null], [0, 1, 0], [-0.5, 10, -5], [86400000, 1, 86400000], [0.5, 1, null], [0.5, 2, 1], [0.25, 2, null],
    // above 2^53 ms, and at the edge of what the error of a product may be
    [30000000000000010, 0.1, 3000000000000001], [30000000000000012, 0.1, null], [900719925474099100000, 1e-5, 9007199254740991], [1e21, 1e-7, 1e14], [0, 1e-5, 0],
    [100000000.00000001, 1, 100000000], [1.00000001, 1, null], [2000000000.0000014, 1, null]] as const) {
    const got = of(ms, scale);
    if (got !== want) bad.push(`${ms} ms at ${scale}: ${got}, ${want} expected`);
  }
  // every whole number of ticks of at most 15 digits comes back from its ms (with more, two of them may be one number)
  for (const scale of [1, 10, 1000, 1e6, 1e9]) for (let k = 0; k < 2000; k++) {
    const t = 999_999_999_999_999 - k * 123_456_789;
    if (of(t / scale, scale) !== t) bad.push(`${t} ticks at ${scale}`);
    if (of((k * 7 + 1) / scale, scale) !== k * 7 + 1) bad.push(`${k * 7 + 1} ticks at ${scale}`);
  }
  return bad.slice(0, 3).join("; ");
  };
  const bad = wrong(ticksOf);
  line(!bad, bad || "the decimals of ms are read as they are written, at any size");
  await eachMutant([
    { name: "a whole number of ms is divided as a double", file: "run/step.ts", from: 'if (digits.endsWith("0".repeat(-zeros)))', to: "if (k < 0 && ms % Number(`1e${-k}`) === 0)" },
    { name: "a tolerance of one size", file: "run/step.ts", from: "Math.min(1e-6, Math.abs(ticks) * 2 ** -50)", to: "9e-8" },
    { name: "a tolerance that grows without end", file: "run/step.ts", from: "Math.min(1e-6, Math.abs(ticks) * 2 ** -50)", to: "Math.abs(ticks) * 2 ** -50" },
    { name: "no tolerance", file: "run/step.ts", from: "Math.min(1e-6, Math.abs(ticks) * 2 ** -50)", to: "0" },
  ], async (m, _check, load) => { const why = wrong(((await load("run/step.ts")) as { ticksOf: typeof ticksOf }).ticksOf); line(!!why, `the mutation '${m.name}' fails: ${why || "nothing fails"}`); });
}

console.log("[two instants plus durations, past the exact integers]");
{
  const service = `contract C {
  message Go
  message Ok
  message Bad
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
  property p: never cli!Bad
  time { timer lag 0ms }
}
`;
  const compared = (test: string) => `component X for S {
  var a: time
  var b: time
  on cli?Go {
    if a == none { a = now  send cli!Ok } else {
      b = now
      if a < b { if ${test} { send cli!Ok } else { send cli!Bad } } else { send cli!Ok }
    }
  }
}
`;
  const TESTS = ["a + 1d < b + 1d", "b + 3h > a + 3h", "a + 1d != now + 1d"];
  type M = { runs: typeof runAny; Clock: typeof ConcreteClock };
  const MAX_TICK = Number.MAX_SAFE_INTEGER;
  const wrong = ({ runs, Clock }: M): string => {
    for (const test of TESTS) {
      const go = [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }];
      const r = runs(service, compared(test), { trace: [...go, { act: { type: "env_receive", port: "cli" } }, { act: { type: "advance", ms: 1e-9 } }, ...go] as never }) as { result: string; property?: string; message?: string };
      if (r.result !== "stopped") return `${test}, 1e-9 ms apart: ${r.result} ${r.property ?? r.message ?? ""}`;
    }
    // at a scale below 1 an offset is no whole number of ticks to the big integers, which are not asked
    try { if (!new Clock({ now: MAX_TICK } as State, 0.1).test({ base: -5, off: 0 }, "<", { base: "now", off: 0 })) return "-5 < 2^53 - 1 at 0.1: false"; } catch (e) { return `-5 < 2^53 - 1 at 0.1: ${(e as Error).message}`; }
    // against the definition, on integers of any size: instants near both ends of the exact ones, and offsets of every size
    let x = 12345;
    const rnd = () => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 2 ** 32, MAX = Number.MAX_SAFE_INTEGER;
    const near = () => { const v = [0, MAX, -MAX, 5e15, -5e15][Math.floor(rnd() * 5)] + Math.floor(rnd() * 5) - 2; return Math.max(-MAX, Math.min(MAX, v)); };
    for (let k = 0; k < 20000; k++) {
      const scale = 10 ** Math.floor(rnd() * 10), now = near(), clock = new Clock({ now } as State, scale);
      const at = (base: number | "now", off: number) => BigInt(base === "now" ? now : base) + BigInt(off) * BigInt(scale);
      const a = { base: rnd() < 0.3 ? "now" as const : near(), off: Math.floor((rnd() * 2 - 1) * 1e15) }, base = rnd() < 0.3 ? "now" as const : near();
      // (an offset that brings the two together, or near)
      const to = Number((at(a.base, a.off) - at(base, 0)) / BigInt(scale)), b = { base, off: Math.abs(to) < 4e15 ? to + Math.floor(rnd() * 3) - 1 : a.off };
      const sign = at(a.base, a.off) - at(b.base, b.off), op = ["<", "<=", ">", ">=", "==", "!="][k % 6];
      if (clock.test(a, op, b) !== cmp(sign < 0n ? -1 : sign > 0n ? 1 : 0, op, 0)) return `${a.base} + ${a.off} ms ${op} ${b.base} + ${b.off} ms at ${scale}, now ${now}`;
    }
    return "";
  };
  for (const test of TESTS) { const r = check(service, compared(test)); line(r.result === "proved", `${test}: ${show(r)}`); }
  const bad = wrong({ runs: runAny, Clock: ConcreteClock });
  line(!bad, bad || "viz run compares them exactly, at 9 decimals of ms and over 20,000 random pairs");
  const fast = "if (Number.isSafeInteger(x - y) || Number.isSafeInteger(off)) return cmp(x - y, op, off);";
  await eachMutant([
    { name: "each sum is rounded", file: "run/step.ts", from: fast, to: "return cmp(x + whole(a.off, this.scale), op, y + whole(b.off, this.scale));" },
    { name: "a scale below 1 goes to the big integers", file: "run/step.ts", from: fast, to: "if (Number.isSafeInteger(x - y)) return cmp(x - y, op, off);" },
    { name: "two differences past the exact integers are compared rounded", file: "run/step.ts", from: fast, to: "return cmp(x - y, op, off);" },
  ], async (m, _check, load) => {
    const why = wrong({ runs: ((await load("check/oracle.ts")) as { runComponent: typeof runAny }).runComponent, Clock: ((await load("run/step.ts")) as { ConcreteClock: typeof ConcreteClock }).ConcreteClock });
    line(!!why, `the mutation '${m.name}' fails: ${why || "nothing fails"}`);
  });
}

console.log("[a clock whose tick is more than 1 ms]");
{
  // 'scale' is a power of ten, also one below 1: the text of a step and its instant are the ms, not the ticks
  const service = "contract C { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> F } }\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n}\n";
  const said: string[] = [];
  for (const [ms, scale] of [[10, 0.1], [100, 0.1], [300, 0.01], [1230, 0.1], [0, 0.1], [7, 1], [0.7, 10]] as const) {
    const at = (runAny(service, "component X for S { on cli?Go { send cli!Ok } }", { scale, trace: [{ act: { type: "advance", ms } }] as never }) as { steps?: { action: string; now?: string }[] }).steps?.at(-1);
    if (at?.action !== `time passes: ${ms} ms` || at.now !== `@${ms}ms`) said.push(`${ms} ms at ${scale} ticks per ms reads '${at?.action}', now ${at?.now}`);
  }
  line(!said.length, said.join("; ") || "an advance and its instant read in ms at a scale below 1");
  // any other scale is refused, and the start of a run with dates is a tick at a scale below 1 too
  const others = (runs: typeof runAny): string => {
    for (const scale of [0.2, 0.25, 0.5, 2, 0, -1, NaN]) {
      const r = runs(service, "component X for S { on cli?Go { send cli!Ok } }", { scale, trace: [{ act: { type: "advance", ms: 100 } }] as never }) as { result: string; code?: string; message?: string };
      if (r.result !== "error" || r.code !== "trace.invalid" || !r.message?.includes("not a power of 10")) return `a scale of ${scale} gives ${r.result} ${r.message ?? ""}`;
    }
    const days = `type D = date 1d in @2027-01-01 .. @2027-01-03 zone +00:00\n${service}`;
    for (const [start, scale, want] of [[0, 0.1, "stopped"], [70, 0.1, "stopped"], [75, 0.1, "error"], [70, 0.01, "error"], [300, 0.01, "stopped"]] as const) {
      const r = runs(days, "component X for S { var d: D  on cli?Go { d = now(D)  send cli!Ok } }", { scale, start, trace: [] }) as { result: string; code?: string };
      if (r.result !== want || (want === "error" && r.code !== "trace.start")) return `a start of ${start} ms at ${scale} ticks per ms gives ${r.result} ${r.code ?? ""}`;
    }
    return "";
  };
  const refused = others(runAny);
  line(!refused, refused || "a scale that is not a power of 10 is refused, and a start is a tick at one below 1");
  await eachMutant([
    { name: "any scale is taken", file: "run/run.ts", from: "if (opts.scale !== undefined && Number(", to: "if (opts.scale === undefined && Number(" },
    { name: "any whole ms is a tick at a scale below 1", file: "run/run.ts", from: " && (k >= 0 || at.ms % Number(`1e${-k}`) === 0)", to: "" },
  ], async (m, _check, load) => {
    const why = others(((await load("check/oracle.ts")) as { runComponent: typeof runAny }).runComponent);
    line(!!why, `the mutation '${m.name}' fails: ${why || "nothing fails"}`);
  });
}

console.log("[a scale at which a duration of the program is no whole number of ticks]");
{
  // slow comes 3 ms after fast: proved. On ticks of 10 ms both fell on one instant, in either order
  const program = (o: { fast?: string; slow?: string; decls?: string; msg?: string; fields?: string; arg?: string; items?: string; vars?: string; handlers?: string; time?: string } = {}): [string, string] => [`${o.decls ?? ""}contract C {
  message Go${o.fields ?? ""}
  message Ok
  message Bad
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
  property p: never cli!Bad
${o.items ?? ""}${o.time ?? "  time { timer lag 0ms }\n"}}
`, `component X for S {
  var early: bool = false
${o.vars ?? ""}  timer fast
  timer slow
  on cli?Go${o.arg ?? ""} { early = false  start fast after ${o.fast ?? "10ms"}  start slow after ${o.slow ?? "40ms"} }
  on fast { early = true }
  on slow { if early { send cli!Ok } else { send cli!Bad } }
${o.handlers ?? ""}}
`];
  const day = "type D = date 1d in @2027-01-01 .. @2027-01-03 zone +00:00\n", today = "  var d: D\n";
  const dated = (o: Parameters<typeof program>[0]): [string, string] => { const [s, c] = program({ decls: day, vars: today, ...o }); return [s, c.replace("early = false  start", "early = false  d = now(D)  start")]; };
  // dates alone, without `time { … }`
  const DAYS = "contract C {\n  message Go\n  message Ok\n  protocol { initial I  I ? Go -> W  W ! Ok -> I }\n}\nservice S { provides cli: C }\n";
  const late = (ms: number) => `contract U {
  key exchange
  message Call
  message Late
  protocol { initial I  I ? Call -> W  W after ${ms}ms ! Late -> E }
}
`;
  // what is no whole number of ticks of 10 ms (0.1), or of the tick named, and the program
  const between: [what: string, program: [string, string], scale: number, said: string][] = [
    ["a timer", program({ fast: "1ms", slow: "4ms" }), 0.1, "1 ms (a duration of a handler)"],
    ["a timer, with dates", dated({ fast: "1ms", slow: "4ms" }), 0.1, "1 ms (a duration of a handler)"],
    ["the lag", program({ time: "  time { timer lag 1ms }\n" }), 0.1, "1 ms (the lag of its timers)"],
    ["the start of a window", program({ fields: "(t: time[1ms..20ms])", arg: "(t)" }), 0.1, "1 ms (the window of cli.Go.t)"],
    ["the end of a window", program({ fields: "(t: time[0ms..4ms])", arg: "(t)" }), 0.1, "4 ms (the window of cli.Go.t)"],
    ["a value of a duration type", program({ decls: "type W = duration { 10ms, 14ms }\n", fields: "(w: W)", arg: "(w)" }), 0.1, "14 ms (a value of W)"],
    ["a duration in a map", program({ decls: "type W = duration { 14ms }\ntype K = opaque\n", vars: "  var m: map K -> { w: W } max 1\n" }), 0.1, "14 ms (a value of W)"],
    ["a timeout", program({ decls: late(14), items: "  requires up: U\n", handlers: "  on up?Late { }\n" }), 0.1, "14 ms (a timeout of up)"],
    ["the bound of a response", program({ items: "  property q: after cli?Go respond cli!Ok within 104ms\n" }), 0.1, "104 ms (the bound of q)"],
    ["the bound of a count", program({ items: "  property q: at_most 5 cli!Ok within 104ms\n" }), 0.1, "104 ms (the bound of q)"],
    ["the bound of a precedence", program({ items: "  property q: cli?Go precedes each cli!Ok within 104ms\n" }), 0.1, "104 ms (the bound of q)"],
    ["the scope of a count", program({ items: "  property q: after cli?Go for 104ms: at_most 5 cli!Ok\n" }), 0.1, "104 ms (the bound of q)"],
    ["the bound of a scope", program({ items: "  property q: after cli!Ok for 14ms: never cli!Bad\n" }), 0.1, "14 ms (the bound of q)"],
    ["the unit of a date", [day + DAYS, `component X for S {\n${today}  on cli?Go { d = now(D)  send cli!Ok }\n}\n`], 1e-6, "86400000 ms (the end of a unit of D, from @2027-01-01T00:00:00.000)"],
    ["the first unit of a second clock", [`${day}type E = date 1d in @2027-01-01 .. @2027-01-03 zone +00:01\n${DAYS}`, `component X for S {\n${today}  var e: E\n  on cli?Go { d = now(D)  e = now(E)  send cli!Ok }\n}\n`], 1e-5, "86340000 ms (the end of a unit of E, from @2027-01-01T00:00:00.000)"],
  ];
  type Out = { result: string; code?: string; message?: string; property?: string; errors?: { message: string }[]; steps?: { act?: { type: string; ms?: number }; action: string; now?: string; today?: unknown; timers?: unknown; variables?: Record<string, unknown> }[] };
  const refusals = (runs: typeof runAny): string => {
    for (const [what, [s, c], scale, said] of between) {
      const r = runs(s, c, { scale, trace: [] }) as Out;
      if (r.errors) return `${what}: ${r.errors[0].message}`;
      if (r.result !== "error" || r.code !== "trace.invalid" || r.steps || !r.message?.endsWith(` ticks per ms, has no whole number of ticks for ${said}`)) return `${what}: ${r.result} ${r.message ?? ""}`;
      const one = runs(s, c, { scale: 1, trace: [] }) as Out;
      if (one.result !== "stopped") return `${what}, at 1 tick per ms: ${one.result} ${one.message ?? ""}`;
    }
    // a program without time has no clock, whatever durations it writes
    const still = runs("type W = duration { 14ms }\ncontract C { message Go(w: W)  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S { provides cli: C }\n", "component X for S { on cli?Go(w) { send cli!Ok } }", { scale: 0.1, trace: [] }) as Out;
    return still.result === "stopped" ? "" : `a program without time: ${still.result} ${still.message ?? still.errors?.[0].message ?? ""}`;
  };
  // where each is whole, the runs are the ones of the program: no violation, and the instants to the ms
  const whole = (runs: typeof runAny): string => {
    for (const [what, [s, c], scale] of [["timers", program(), 0.1], ["timers, with dates", dated({}), 0.1], ["timers of 300 s", program({ fast: "300s", slow: "700s" }), 1e-5]] as [string, [string, string], number][]) {
      for (let seed = 1; seed <= 30; seed++) {
        const r = runs(s, c, { scale, seed, steps: 12 }) as Out;
        if (r.result !== "stopped") return `${what}, seed ${seed}: ${r.result} ${r.property ?? r.message ?? ""}`;
        const odd = r.steps!.find((x) => x.act?.type === "advance" && (x.act.ms! % Math.round(1 / scale) !== 0 || x.action !== `time passes: ${x.act.ms} ms`));
        if (odd) return `${what}, seed ${seed}: ${JSON.stringify(odd.act)}, "${odd.action}"`;
      }
    }
    const go = [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }], pass = (ms: number) => ({ act: { type: "advance", ms } });
    // the day that each end of a unit brings, and the timer that waits for it, where a day is 864 ticks and its product is not
    const DAY = 86_400_000, days = [day.replace("01-03", "01-05") + DAYS.replace("provides cli: C", "provides cli: C  time { timer lag 0ms }"), `component X for S {\n${today}  timer t\n  on cli?Go { d = now(D)  start t at now(D) + 1  send cli!Ok }\n  on t { }\n}\n`] as const;
    for (const trace of [[pass(DAY)], [pass(DAY), pass(DAY)], [pass(DAY), pass(DAY), pass(DAY)], [pass(3 * DAY)], [pass(DAY - 100_000)], [...go, pass(DAY)], [pass(DAY), ...go, pass(DAY)]]) {
      const seen = (scale: number) => { const r = runs(days[0], days[1], { scale, trace: trace as never }) as Out, l = r.steps?.at(-1); return JSON.stringify([r.result, r.message ?? r.errors?.[0].message, l?.now, l?.today, l?.timers]); };
      if (seen(1e-5) !== seen(1)) return `days at 0.00001 ticks per ms: ${seen(1e-5)}, and at 1 ${seen(1)}`;
    }
    // the range that ends first is named, though the end of the other, after it, is between two ticks
    const weeks = "type D = date 7d in @2027-01-04 .. @2027-01-04 zone +00:00\ntype E = date 7d in @2027-01-04 .. @2027-01-04 zone +01:20\n" + DAYS;
    const over = runs(weeks, `component X for S {\n${today}  var e: E\n  on cli?Go { d = now(D)  e = now(E)  send cli!Ok }\n}\n`, { scale: 1e-7, trace: [pass(610_000_000)] as never }) as Out;
    if (!over.message?.includes("the end of the range of E,")) return `the range that ends first: ${over.message ?? over.result}`;
    // and so where the units pass in the run, several at once and one at a timer
    const units = "type D = date 7d in @2027-01-04 .. @2027-01-11 zone +01:20\ntype E = date 20000min in @2027-01-04T00:00 .. @2027-01-04T00:00 zone +00:00\ncontract C {\n  message Go\n  message Ok\n  protocol { initial I  I ? Go -> W  W ! Ok -> I }\n}\nservice S { provides cli: C  time { timer lag 0ms } }\n";
    const both = "component X for S {\n  var d: D\n  var e: E\n  timer t\n  on cli?Go { d = now(D)  e = now(E)  start t at now(D) + 1  send cli!Ok }\n  on t { }\n}\n";
    for (const [how, trace] of [["at once", [pass(1.21e9)]], ["at a timer", [...go, pass(6e8), { act: { type: "timer", timer: "t" } }, pass(6.1e8)]]] as const) {
      const r = runs(units, both, { scale: 1e-7, trace: trace as never }) as Out;
      if (!r.message?.includes("the range of E")) return `the range that ends first, units passed ${how}: ${r.message ?? r.errors?.[0].message ?? r.result}`;
    }
    // an instant compared at its very end: 3 ticks after another, where 300,000 * 0.00001 is 3.0000000000000004
    const s = "contract C {\n  message Go\n  message Ok\n  protocol { initial I  I ? Go -> W  W ! Ok -> I }\n}\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n}\n";
    const at = runs(s, "component X for S {\n  var t: time\n  var late: bool = false\n  on cli?Go { if t == none { t = now } else { if now >= t + 300s { late = true } }  send cli!Ok }\n}\n", { scale: 1e-5, trace: [...go, { act: { type: "env_receive", port: "cli" } }, pass(300_000), ...go] as never }) as Out;
    if (at.steps?.at(-1)?.variables?.late !== true) return `300 s after an instant, at 0.00001 ticks per ms: ${at.message ?? at.errors?.[0].message ?? JSON.stringify(at.steps?.at(-1)?.variables)}`;
    // the text of a timeout of 3 ticks
    const out = runs(`${late(30)}${s.replace("provides cli: C", "provides cli: C\n  requires up: U")}`, "component X for S {\n  on cli?Go { send up!Call  send cli!Ok }\n  on up?Late { }\n}\n", { scale: 0.1, trace: [...go, pass(30), { act: { type: "timeout", port: "up", msg: "Late" } }] as never }) as Out;
    const text = out.steps?.at(-1)?.action ?? "";
    return text.includes("the timeout of 30 ms in state") ? "" : `the text of a timeout of 30 ms: ${out.message ?? out.errors?.[0].message ?? text}`;
  };
  const said = refusals(runAny), ran = whole(runAny);
  line(!said, said || `${between.length} programs, each with one duration between two ticks, are refused at that scale and run at 1 tick per ms`);
  line(!ran, ran || "a scale below 1 at which each duration is whole gives the runs of the program");
  await eachMutant([
    { name: "a scale is not held against a program without dates", file: "run/run.ts", from: "if (scale < 1 && (service.time || clocks))", to: "if (scale < 1 && clocks)" },
    { name: "a scale is not held against a program with dates", file: "run/run.ts", from: "if (scale < 1 && (service.time || clocks))", to: "if (scale < 1 && service.time && !clocks)" },
    { name: "a scale is not held against a program with dates and no lag", file: "run/run.ts", from: "if (scale < 1 && (service.time || clocks))", to: "if (scale < 1 && service.time)" },
    { name: "a program without time is refused", file: "run/run.ts", from: "if (scale < 1 && (service.time || clocks))", to: "if (scale < 1)" },
    { name: "the units of dates are not looked at", file: "run/run.ts", from: "bad ? null : clocks?.between(tick)", to: "null as ReturnType<Clocks['between']>" },
    { name: "the durations of handlers are not looked at", file: "check/timed.ts", from: 'see(o.v, "a duration of a handler")', to: "void o" },
    { name: "the lag is not looked at", file: "check/timed.ts", from: 'if (service.time) see(', to: "if (!service) see(" },
    { name: "the start of a window is not looked at", file: "check/timed.ts", from: "see(t.lo!, `the window of ${of}`); ", to: "" },
    { name: "the end of a window is not looked at", file: "check/timed.ts", from: "see(t.hi, `the window of ${of}`); ", to: "" },
    { name: "the values of a duration type are not looked at", file: "check/timed.ts", from: "see(v, `a value of ${t.name}`)", to: "void v" },
    { name: "the fields of a map are not looked at", file: "check/timed.ts", from: 'if (t.k === "map") t.fields.forEach((f) => type(', to: 'if (t.k === "map") t.fields.slice(0, 0).forEach((f) => type(' },
    { name: "the timeouts are not looked at", file: "check/timed.ts", from: "list.forEach((x) => see(x.d, ", to: "list.slice(0, 0).forEach((x) => see(x.d, " },
    { name: "the bounds of properties are not looked at", file: "check/timed.ts", from: "p.within !== undefined) see(p.within, ", to: "p.within === -1) see(p.within, " },
    { name: "the bounds of responses only are looked at", file: "check/timed.ts", from: '(p.k === "respond" || p.k === "precedes" || p.k === "at_most") && p.within', to: 'p.k === "respond" && p.within' },
    { name: "the bounds of counts are not looked at", file: "check/timed.ts", from: '(p.k === "respond" || p.k === "precedes" || p.k === "at_most") && p.within', to: '(p.k === "respond" || p.k === "precedes") && p.within' },
    { name: "the scopes of counts are not looked at", file: "check/timed.ts", from: '(p.k === "never" || p.k === "at_most") && p.scope?.k === "for"', to: 'p.k === "never" && p.scope?.k === "for"' },
    { name: "the end of a unit keeps the error of the product", file: "run/step.ts", from: "ticksOf(ms, scale) ?? Math.ceil(ms * scale)", to: "ms * scale" },
    { name: "the end of a unit between two ticks comes at the nearer one", file: "run/step.ts", from: "ticksOf(ms, scale) ?? Math.ceil(ms * scale)", to: "Math.round(ms * scale)" },
    { name: "the end of a unit that passes with others comes at the nearer tick", file: "run/step.ts", from: "dk.h[i] = h + toUnitEnd(to.ms, scale)", to: "dk.h[i] = h + whole(to.ms, scale)" },
    { name: "the end of the unit after a boundary comes at the nearer tick", file: "run/step.ts", from: "at + toUnitEnd(to.ms, scale), at", to: "at + whole(to.ms, scale), at" },
    { name: "the bounds of scopes are not looked at", file: "check/timed.ts", from: 'p.scope?.k === "for") see(p.scope.d, ', to: 'p.scope?.k === "for" && !name) see(p.scope.d, ' },
    { name: "a duration in ticks keeps the error of the product", file: "run/step.ts", from: "=> Math.round(ms * scale);", to: "=> ms * scale;" },
    { name: "a seeded run writes the ms of 3 ticks as 3 / 0.1", file: "run/step.ts", from: "(scale < 1 ? Number(", to: "(scale < 0 ? Number(" },
  ], async (m, _check, load) => {
    const runs = ((await load("check/oracle.ts")) as { runComponent: typeof runAny }).runComponent, why = refusals(runs) || whole(runs);
    line(!!why, `the mutation '${m.name}' fails: ${why || "nothing fails"}`);
  });
}

console.log("[a crash of the checker in a trace's step]");
{
  const service = "type K = opaque\ncontract C {\n  key k: K\n  message Go\n  queue 1\n  protocol { initial I  I ? Go -> I }\n}\nservice S {\n  provides cli: C max 1\n  time { timer lag 0ms }\n}\n";
  const component = "component X for S { on cli[k]?Go { } }";
  const step = Semantics.prototype.step;
  const crashes = (act: unknown): string => {
    Semantics.prototype.step = () => { throw new TypeError("boom"); };
    try { return `no crash: ${JSON.stringify(runAny(service, component, { trace: [{ act }] as never })).slice(0, 160)}`; } catch (e) { return (e as Error).message === "boom" ? "" : (e as Error).message; } finally { Semantics.prototype.step = step; }
  };
  const sane = runAny(service, component, { trace: [{ act: { type: "env_send", port: "cli", key: "#1", msg: "Go", values: [] } }] as never });
  line(sane.result === "stopped", `the program of these cases runs: ${sane.result} ${(sane as { message?: string }).message ?? ""}`);
  for (const act of [{ type: "advance", ms: 1 }, { type: "env_send", port: "cli", key: "#1", msg: "Go", values: [] }]) {
    const bad = crashes(act);
    line(!bad, bad || `a crash in the step of '${act.type}' is not reported as an invalid trace`);
  }
}

console.log("[a crash of the checker in the list of steps at the end of a trace]");
{
  const service = "contract C { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n}\n";
  const component = "component X for S {\n  timer t\n  on cli?Go { start t after 1s }\n  on t { send cli!Ok }\n}\n";
  const trace = [{ act: { type: "env_send", port: "cli", msg: "Go", values: [] } }, { act: { type: "deliver", port: "cli" } }, { act: { type: "advance", ms: 1000 } }];
  const step = Semantics.prototype.step, sane = runAny(service, component, { trace: trace as never }) as { enabled?: { type: string }[] };
  let got = "";
  for (const E of [TypeError, RangeError]) {
    Semantics.prototype.step = function (...a: Parameters<typeof step>) { if (a[1].type === "timer") throw new E("boom"); return step.apply(this, a); };
    try { got ||= `${E.name} hidden: ${JSON.stringify(runAny(service, component, { trace: trace as never })).slice(0, 160)}`; } catch (e) { if ((e as Error).message !== "boom") got ||= (e as Error).message; } finally { Semantics.prototype.step = step; }
  }
  line(!!sane.enabled?.some((x) => x.type === "timer") && !got, got || "a timer that is due is listed, and a crash of its step is not hidden");
}

console.log("[viz run --seed with two timers]");
{
  // when T is at its deadline and U is not, time does not pass to U's: T comes first
  const service = "contract C { message Go  message Ok  queue 2  protocol { initial I  I ? Go -> I  I ! Ok -> I } }\nservice S {\n  provides cli: C\n  time { timer lag 0ms }\n}\n";
  const component = "component X for S {\n  timer T\n  timer U\n  on cli?Go { start T after 1s  start U after 3s }\n  on T { send cli!Ok }\n  on U { send cli!Ok }\n}\n";
  let bad = "", fired = 0;
  for (let seed = 1; seed <= 40; seed++) {
    let r: ReturnType<typeof runAny>;
    try { r = runAny(service, component, { seed, steps: 40 }); } catch (e) { bad ||= `seed ${seed}: ${(e as Error).message}`; continue; }
    if (r.result === "error" || r.result === "inconclusive") bad ||= `seed ${seed}: ${JSON.stringify(r).slice(0, 200)}`;
    // (a run may end in a full queue: the peer sends as it likes)
    else if ((r as { steps: Step[] }).steps.some((x) => (x.act as { timer?: string } | undefined)?.timer === "U")) fired++;
  }
  line(!bad && fired > 0, bad || `40 seeded runs of 40 steps are never refused a step, and the later timer fires in ${fired}`);
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
