// PO11 (docs/design/po11-proof.md, section 7): every breach of a monitored assumption reaches the host exactly once,
// whatever found it: a message, `tick`, a timer or timeout the host or the HTTP adapter fires, and a step that throws.
//   tsx test/breach.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { Runtime, RuntimeError, Scheduled, StepError, describeThrown as describe } from "../src/runtime/index.js";
import { RefusedStep, serveHttp } from "../src/runtime/http.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-breach-"));
const gen = (svc: string, comp: string, name: string) => loadGenerated(load(svc, comp), dir, name);
/** a runtime (`RT`: of the source, or of a copy with a mutation) with a clock the test moves, the scheduled timers, and
 *  every onBreach call */
const harness = (g: Awaited<ReturnType<typeof gen>>, extra: Record<string, unknown> = {}, hook = true, RT: typeof Runtime = Runtime) => {
  const h = { now: 0, due: [] as Scheduled[], calls: [] as { breach: string[]; d: boolean }[], rt: null as unknown as Runtime };
  h.rt = new RT(g, {
    clock: () => h.now,
    schedule: (t) => { h.due.push(t); },
    ...(hook ? { onBreach: (_e: string, b: string[], d?: unknown) => { h.calls.push({ breach: [...b], d: d !== undefined }); } } : {}),
    ...extra,
  });
  return h;
};
const count = (h: { calls: { breach: string[] }[] }) => h.calls.reduce((n, c) => n + c.breach.length, 0);
const thrown = (f: () => unknown): unknown => { try { f(); } catch (e) { return e; } return undefined; };
/** the code an entry throws ("taken" when it does not throw) */
const codeOf = (f: () => unknown): string => { try { f(); return "taken"; } catch (e) { return e instanceof RuntimeError ? String(e.code) : describe(e); } };

// ---- programs
const timed = `
contract Front {
  message Go
  message Beat
  protocol { initial I  I ? Go -> I  I ? Beat -> I }
}
service S {
  provides cli: Front
  time { timer lag 10ms }
}
`;
const timedComp = `
component C for S {
  timer T
  on cli?Go { start T after 100ms }
  on cli?Beat { }
  on T { }
}
`;
const pay = `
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
  message Unknown
  protocol { initial Idle  Idle ? Debit -> Wait  Wait ! Ok -> End  Wait after 5s ! Unknown -> End }
}
service Payments {
  provides cli: Pay
  requires bank: Bank
  time { timer lag 50ms }
}
`;
const payComp = `
component P for Payments {
  on cli?Charge { send bank!Debit }
  on bank?Ok { send cli!Done }
  on bank?Unknown { send cli!Failed }
}
`;
const lined = `
type H = timeline
type N = int[0..2]
contract Front {
  message Go
  message Beat
  protocol { initial I  I ? Go -> I  I ? Beat -> I }
}
service S {
  provides cli: Front
  external ok(n: N): bool
  time { timer lag 10ms }
}
`;
const linedComp = `
component C for S {
  var s: H
  timer T
  on cli?Go { s = now(H)  start T after 100ms }
  on cli?Beat { if ok(1) { } }
  on T { if ok(2) { } }
}
`;
const dated = `
type Day = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00
contract Front {
  message Ping
  protocol { initial I  I ? Ping -> I }
}
service S {
  provides cli: Front
  time { timer lag 10ms }
}
`;
const datedComp = `
component C for S {
  var d: Day
  on cli?Ping { d = now(Day) }
}
`;
const pure = `
type Res = opaque
contract Front {
  message Req(r: Res)
  protocol { initial I  I ? Req -> I }
}
service S {
  provides cli: Front
  external pure ok(r: Res): bool
}
`;
const pureComp = `
component C for S {
  on cli?Req(r) { if ok(r) { } }
}
`;

const sess = `
type Code = opaque
contract Sess {
  key s: Code
  message Open
  message Gone
  protocol { initial Idle  Idle ? Open -> Wait  Wait after 100ms ? Gone -> End }
}
service S {
  provides cli: Sess max 2
  time { timer lag 10ms }
}
`;
const sessComp = `
component C for S {
  on cli?Open { }
  on cli?Gone { }
}
`;

const gTimed = await gen(timed, timedComp, "timed");
const gSess = await gen(sess, sessComp, "sess");
const gPay = await gen(pay, payComp, "pay");
const gLined = await gen(lined, linedComp, "lined");
const gDated = await gen(dated, datedComp, "dated");
const gPure = await gen(pure, pureComp, "pure");

console.log("[A1, a deadline past its lag: every path, once per arming]");
{
  const h = harness(gTimed);
  h.rt.receive("e", "cli", "Go", []);
  h.now = 200;
  const b1 = h.rt.receive("e", "cli", "Beat", []);
  line(b1.breach?.length === 1 && /timer 'T' is 100 ms past its deadline, beyond the lag of 10 ms/.test(b1.breach[0]) && count(h) === 1 && h.calls[0].d,
    `a message finds it: once, in the delivery and to onBreach (${b1.breach?.join()})`);
  const b2 = h.rt.receive("e", "cli", "Beat", []);
  const tk = h.rt.tick("e");
  line(!b2.breach && tk.breach.length === 0 && count(h) === 1, "not again with the next message, nor with tick");
  const t = [...h.due].reverse().find((x) => "timer" in x && x.timer === "T")!;
  const f = h.rt.fire("e", "T", t.generation);
  line(f.outcome === "received" && !f.breach && count(h) === 1, "not again when the late timer fires");
  h.rt.receive("e", "cli", "Go", []);
  h.now = 500;
  const b3 = h.rt.receive("e", "cli", "Beat", []);
  line(b3.breach?.length === 1 && count(h) === 2, "a new arming that is late again: a new occurrence, reported once");
}
{
  const h = harness(gTimed);
  h.rt.receive("e", "cli", "Go", []);
  h.now = 200;
  const t1 = h.rt.tick("e");
  const t2 = h.rt.tick("e");
  line(t1.breach.length === 1 && /past its deadline/.test(t1.breach[0]) && t2.breach.length === 0 && count(h) === 1 && !h.calls[0].d,
    `tick finds it: once, in its result and to onBreach, with the step's text (${t1.breach.join()})`);
}
{
  const h = harness(gTimed);
  h.rt.receive("e", "cli", "Go", []);
  h.now = 200;
  const t = [...h.due].reverse().find((x) => "timer" in x && x.timer === "T")!;
  const f = h.rt.fire("e", "T", t.generation);
  line(f.breach?.length === 1 && count(h) === 1, "the host fires the late timer: once");
}
{
  const h = harness(gPay);
  h.rt.receive("e", "cli", "Charge", []);
  const to = h.due.find((x): x is Extract<Scheduled, { port: string }> => "port" in x && x.msg === "Unknown")!;
  h.now = to.at + 51;
  const d = h.rt.timeout("e", to.port, to.msg, to.generation, to.key);
  const tk = h.rt.tick("e");
  line(d.breach?.length === 1 && /the timeout of 'bank'/.test(d.breach[0]) && tk.breach.length === 0 && count(h) === 1,
    `a late contract timeout: once (${d.breach?.join()})`);
}

{
  // two conversations of a keyed port in the same timeout state, armed in the same ms: two deadlines, two breaches
  const h = harness(gSess);
  h.rt.receive("e", "cli", "Open", [], { key: "#a" });
  h.rt.receive("e", "cli", "Open", [], { key: "#b" });
  h.now = 200;
  const t1 = h.rt.tick("e");
  const t2 = h.rt.tick("e");
  line(t1.breach.length === 2 && t2.breach.length === 0 && count(h) === 2,
    `two keyed conversations late in the same state and ms: both reported, once each (${t1.breach.length} then ${t2.breach.length})`);
}

console.log("[A2, a timeline moved back: kept at once, so reported even when the step throws]");
{
  let hc = 100;
  const h = harness(gLined, { counters: { H: () => hc }, externals: { ok: () => true } });
  h.now = 1000;
  h.rt.receive("e", "cli", "Go", []);
  hc = 97; h.now = 500; // the counter moves back, and the clock goes back: the step throws
  const e = thrown(() => h.rt.receive("e", "cli", "Beat", []));
  line(e instanceof StepError && /moved back by 3/.test(e.breach.join()) && e.cause instanceof Error && /clock went back/.test((e.cause as Error).message)
    && count(h) === 1 && !h.calls[0].d,
    `the clock goes back after the reading: a StepError with the breach and the cause, and onBreach once (${e instanceof Error ? e.message : String(e)})`);
  h.now = 1001;
  const again = h.rt.receive("e", "cli", "Beat", []);
  line(!again.breach && count(h) === 1, "the next step does not report it again (the reading was kept)");
  hc = 95;
  const next = h.rt.receive("e", "cli", "Beat", []);
  line(next.breach?.length === 1 && count(h) === 2, "a new reading that moves back: a new occurrence");
}
{
  let hc = 100;
  const h = harness(gLined, { counters: { H: () => hc }, externals: { ok: () => { throw 7; } } }, false);
  h.now = 1000;
  h.rt.receive("e", "cli", "Go", []);
  hc = 98;
  const e = thrown(() => h.rt.receive("e", "cli", "Beat", []));
  line(e instanceof StepError && e.cause === 7 && e.breach.length === 1, `without onBreach, an external that throws a primitive: the StepError carries both (${e instanceof Error ? e.message : String(e)})`);
  const frozen = Object.freeze({ code: 1 });
  const h2 = harness(gLined, { counters: { H: () => hc }, externals: { ok: () => { throw frozen; } } }, false);
  h2.now = 1000; hc = 100;
  h2.rt.receive("e", "cli", "Go", []);
  hc = 99;
  const e2 = thrown(() => h2.rt.receive("e", "cli", "Beat", []));
  line(e2 instanceof StepError && e2.cause === frozen && e2.breach.length === 1, "a frozen object thrown: the StepError carries it");
  const h3 = harness(gLined, { counters: { H: () => hc }, externals: { ok: () => { throw 7; } } }, false);
  h3.now = 1000; hc = 100;
  h3.rt.receive("e", "cli", "Go", []);
  const e3 = thrown(() => h3.rt.receive("e", "cli", "Beat", []));
  line(e3 === 7, "with no breach, the thrown value leaves unchanged, as in 0.1");
  // values JSON cannot write: a bigint, a cycle. The StepError is still made, with the breach and the value
  const cyc: Record<string, unknown> = {}; cyc.self = cyc;
  for (const [what, v] of [["a bigint", 1n], ["a circular object", cyc]] as const) {
    const h4 = harness(gLined, { counters: { H: () => hc }, externals: { ok: () => { throw v; } } });
    h4.now = 1000; hc = 100;
    h4.rt.receive("e", "cli", "Go", []);
    hc = 99;
    const e4 = thrown(() => h4.rt.receive("e", "cli", "Beat", []));
    line(e4 instanceof StepError && e4.cause === v && e4.breach.length === 1 && count(h4) === 1, `${what} thrown after a breach: a StepError with both, and onBreach once (${e4 instanceof Error ? e4.message : typeof e4})`);
  }
}

console.log("[hooks: re-entrant, and throwing]");
{
  let hc = 100, inner: unknown = null;
  const calls: string[][] = [];
  const rt: Runtime = new Runtime(gLined, {
    clock: () => 1000, counters: { H: () => hc }, externals: { ok: () => true },
    onBreach: (_e, b) => { calls.push([...b]); if (calls.length === 1) inner = rt.receive("e", "cli", "Beat", []); },
  });
  rt.receive("e", "cli", "Go", []);
  hc = 90;
  const d = rt.receive("e", "cli", "Beat", []);
  line(d.breach?.length === 1 && calls.length === 1 && !(inner as { breach?: string[] }).breach, "a hook that steps again: the inner step does not report the occurrence again");
}
{
  let hc = 100, n = 0;
  const rt = new Runtime(gLined, { clock: () => 1000, counters: { H: () => hc }, externals: { ok: () => true }, onBreach: () => { n++; throw new Error("hook failed"); } });
  rt.receive("e", "cli", "Go", []);
  hc = 90;
  const e = thrown(() => rt.receive("e", "cli", "Beat", []));
  let later: string[] | undefined;
  try { later = rt.receive("e", "cli", "Beat", []).breach; } catch { later = ["threw"]; }
  line(e instanceof Error && e.message === "hook failed" && n === 1 && later === undefined, "a hook that throws: its error comes out, and the occurrence is not reported again");
}

{
  let now = 0;
  const calls: string[][] = [];
  const rt: Runtime = new Runtime(gTimed, { clock: () => now, onBreach: (_e, b) => { calls.push([...b]); if (calls.length === 1) rt.receive("e", "cli", "Beat", []); } });
  rt.receive("e", "cli", "Go", []);
  now = 200;
  rt.receive("e", "cli", "Beat", []);
  line(calls.length === 1, `a hook that steps again while a late deadline is reported: once (${calls.length} call(s))`);
}

console.log("[A3, outside the date ranges: once per episode]");
{
  const h = harness(gDated);
  const at = (t: string) => Date.parse(t);
  h.now = at("2027-01-02T00:00:00.000Z");
  h.rt.receive("e", "cli", "Ping", []);
  h.now = at("2027-01-06T00:00:00.000Z");
  const o1 = h.rt.receive("e", "cli", "Ping", []);
  const o2 = h.rt.receive("e", "cli", "Ping", []);
  const tk = h.rt.tick("e");
  line(o1.outcome === "violation" && o1.breach?.length === 1 && /outside_date_range/.test(o1.breach[0]) && o2.outcome === "violation" && !o2.breach && tk.breach.length === 0 && count(h) === 1,
    "the first step outside: refused, and the breach once; the next step and tick: refused, not reported again");
  const h2 = harness(gDated);
  h2.now = at("2027-01-06T00:00:00.000Z");
  const t2 = h2.rt.tick("e");
  line(t2.breach.length === 1 && count(h2) === 1 && h2.rt.tick("e").breach.length === 0, "tick outside: once, and to onBreach");
}

console.log("[A4, a pure external answering two ways: each mismatch once]");
{
  let flip = false;
  const h = harness(gPure, { checkPure: true, externals: { ok: () => (flip = !flip) } });
  const d1 = h.rt.receive("e", "cli", "Req", ["#a"]);
  const d2 = h.rt.receive("e", "cli", "Req", ["#a"]);
  line(d1.outcome === "violation" && d1.violation?.kind === "runtime_error" && d1.breach?.length === 1 && /purity: the external predicate 'ok'/.test(d1.breach[0])
    && d2.outcome === "violation" && d2.breach?.length === 1 && count(h) === 2,
    "refused as before, and a breach; a retry that mismatches again is a new occurrence");
  // answers JSON cannot write: still a breach and a refusal, never a raw TypeError
  const cyc: Record<string, unknown> = {}; cyc.self = cyc;
  for (const [what, v] of [["a bigint", 1n], ["a circular object", cyc]] as const) {
    let n = 0;
    const hp = harness(gPure, { checkPure: true, externals: { ok: () => (n++ % 2 === 0 ? true : v) as boolean } });
    const d = hp.rt.receive("e", "cli", "Req", ["#a"]);
    line(d.outcome === "violation" && d.violation?.kind === "runtime_error" && d.breach?.length === 1 && count(hp) === 1,
      `a pure external answering true then ${what}: refused, and the breach once (${d.breach?.join()})`);
    const hb = harness(gPure, { externals: { ok: () => v as unknown as boolean } });
    const db = hb.rt.receive("e", "cli", "Req", ["#a"]);
    line(db.outcome === "violation" && db.violation?.kind === "runtime_error" && /not a boolean/.test(db.violation.message ?? ""),
      `an external answering ${what}: refused as not a boolean (${db.violation?.message})`);
  }
}

/** a timer and a contract timeout, `timer` and `timeout` after the message that starts both, whose steps read a
 *  timeline's counter and ask a pure external, in the range of a date clock. (No bank is there: what is sent to it is lost,
 *  and the service says that it may be) */
const paths = (timer: string, timeout: string): [string, string] => [`
type Day = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00
type H = timeline
type Res = opaque
contract Front {
  message Go(r: Res)
  message Beat
  protocol { initial I  I ? Go -> I  I ? Beat -> I }
}
contract Bank {
  key exchange
  message Debit
  message Ok
  message Unknown
  protocol { initial Idle  Idle ? Debit -> Wait  Wait ! Ok -> End  Wait after ${timeout} ! Unknown -> End }
}
service S {
  provides cli: Front
  requires bank: Bank
  external pure ok(r: Res): bool
  faults { loss any on bank }
  time { timer lag 10ms }
}
`, `
component C for S {
  var a: Res
  var d: Day
  var h: H
  timer T
  on cli?Go(r) { a = r  d = now(Day)  h = now(H)  start T after ${timer}  send bank!Debit }
  on cli?Beat { }
  on bank?Ok { }
  on bank?Unknown { if ok(a) { } }
  on T { if ok(a) { } }
}
`];
const gTimerFirst = await gen(...paths("100ms", "10s"), "timer-first"), gTimeoutFirst = await gen(...paths("10s", "100ms"), "timeout-first");
/** the world of a firing in which one assumption fails, and the text of its breach */
const fails: [string, RegExp, { hv?: number; outside?: true; impure?: true }][] = [
  ["A2, a timeline moved back", /^H moved back by 3, from 100 to 97/, { hv: 97 }],
  ["A3, outside the date ranges", /^outside_date_range/, { outside: true }],
  ["A4, a pure external answering two ways", /^purity: the external predicate 'ok'/, { impure: true }],
];
const START = Date.parse("2027-01-02T00:00:00.000Z"), OUTSIDE = Date.parse("2027-01-06T00:00:00.000Z");

/** A2, A3 and A4, each found by a timer and by a contract timeout: what holds, and whether it does */
function firings(RT: typeof Runtime): [boolean, string][] {
  const out: [boolean, string][] = [];
  for (const [by, g] of [["a timer", gTimerFirst], ["a contract timeout", gTimeoutFirst]] as const) for (const [what, rx, w] of fails) {
    let hv = 100, impure = false, calls = 0;
    const h = harness(g, { counters: { H: () => hv }, checkPure: true, externals: { ok: () => (impure ? calls++ % 2 === 0 : true) } }, true, RT);
    h.now = START;
    h.rt.receive("e", "cli", "Go", ["#a"]);
    const s = h.due.find((x) => x.at === START + 100)!;
    const fire = () => ("timer" in s ? h.rt.fire("e", s.timer, s.generation) : h.rt.timeout("e", s.port, s.msg, s.generation, s.key));
    h.now = w.outside ? OUTSIDE : s.at;
    hv = w.hv ?? hv; impure = !!w.impure;
    const before = count(h), d = fire(), found = count(h);
    // the same occurrence is not found again: by a tick and a message, and, for a step that was refused, by its next firing
    // (A4: another run of the step is another occurrence)
    h.rt.tick("e");
    const again = w.outside || w.impure ? fire() : h.rt.receive("e", "cli", "Beat", []);
    out.push([("timer" in s) === (by === "a timer") && before === 0 && d.breach?.length === 1 && rx.test(d.breach[0]) && d.outcome === (w.hv ? "received" : "violation") && found === 1 && h.calls[0].d
      && (again.breach?.length ?? 0) === (w.impure ? 1 : 0) && count(h) === (w.impure ? 2 : 1),
      `${what}, found by ${by}: once, in the delivery and to onBreach (${d.outcome}; ${d.breach?.join()}; then ${again.breach?.join() ?? "nothing"})`]);
  }
  return out;
}
console.log("[A2, A3 and A4 on a timer and on a contract timeout: once]");
for (const [ok, what] of firings(Runtime)) line(ok, what);
{
  const file = "runtime/index.ts" as const, read = "    this.observeLines(inst, this.readLines(), fresh);\n";
  const clock = "if (this.sem.timed) this.observeClock(inst, now, v, fresh);", pureFound = "if (again !== got) this.found(";
  const MUTANTS: Mutation[] = [
    { name: "none", file, from: clock, to: clock },
    { name: "a timer's firing reads no counter", file, from: `only for a current one\n${read}`, to: "only for a current one\n" },
    { name: "a timeout's firing reads no counter", file, from: `{ outcome: "discarded", events: [], sent: [] };\n    this.begins(hold, inst);\n${read}`, to: '{ outcome: "discarded", events: [], sent: [] };\n    this.begins(hold, inst);\n' },
    ...(["timer", "timeout"] as const).flatMap((t): Mutation[] => [
      { name: `a ${t}'s step outside the ranges reports nothing`, file, from: clock, to: `if (this.sem.timed && act.type !== "${t}") this.observeClock(inst, now, v, fresh);` },
      { name: `a ${t}'s step with an impure external reports nothing`, file, from: pureFound, to: `if (again !== got && act.type !== "${t}") this.found(` },
    ]),
  ];
  await eachMutant(MUTANTS, async (m, _check, loadFile) => {
    const bad = firings(((await loadFile(file)) as { Runtime: typeof Runtime }).Runtime).filter(([ok]) => !ok).map(([, what]) => what);
    line((bad.length > 0) === (m.name !== "none"), m.name === "none" ? `the control, a copy with no mutation, passes (${bad.join()})` : `the mutation '${m.name}' fails: ${bad[0]?.slice(0, 120)}`);
  }, true);
}

console.log("[a tick at a clock that went back]");
{
  // refused as a step is, with nothing changed: a step before one already taken is refused after it too, and now(D) never goes back
  const g = await gen("type D = date 1d in @2027-01-01 .. @2027-01-05 zone +00:00\ncontract C {\n  message Ping\n  protocol { initial I  I ? Ping -> I }\n}\nservice S {\n  provides cli: C\n}\n", "component X for S {\n  var d: D\n  on cli?Ping { d = now(D) }\n}\n", "tick-back");
  const h = harness(g), T0 = Date.parse("2027-01-02T00:00:00.000Z"), said = (f: () => unknown) => { const e = thrown(f); return e === undefined ? "taken" : describe(e); };
  h.now = T0; h.rt.receive("e", "cli", "Ping", []);
  const was = JSON.stringify(h.rt.exportInstance("e"));
  h.now = T0 - 1000;
  const t = said(() => h.rt.tick("e")), same = JSON.stringify(h.rt.exportInstance("e")) === was;
  h.now = T0 - 500;
  const s = said(() => h.rt.receive("e", "cli", "Ping", [])), d = h.rt.snapshot("e").variables.d;
  h.now = T0;
  line(/clock went back/.test(t) && same && /clock went back/.test(s) && d === 1 && said(() => h.rt.tick("e")) === "taken", `refused, the instance as it was, and so is a step before the last one (${t}; ${same}; ${s}; ${String(d)})`);
}

console.log("[the HTTP adapter]");
for (const [by, g] of [["timer", gTimerFirst], ["timeout", gTimeoutFirst]] as const) {
  for (const [what, rx, w] of fails) {
    // the adapter's own timer or timeout finds the breach, which the request before it did not: once, to onBreach
    let hv = 100, impure = false, calls = 0, now = START;
    const seen: string[] = [], fired: string[] = [];
    const srv = await serveHttp(g, { clock: () => now, counters: { H: () => hv }, checkPure: true, externals: { ok: () => (impure ? calls++ % 2 === 0 : true) },
      onBreach: (_e, b, d) => { seen.push(...b); fired.push((d as { outcome?: string } | undefined)?.outcome ?? "none"); }, onViolation: () => {} }, { peers: {}, onLost: () => {}, onError: () => {} });
    const res = await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ r: "#a" }) });
    await res.arrayBuffer();
    const before = seen.length;
    hv = w.hv ?? hv; impure = !!w.impure; now = w.outside ? OUTSIDE : START + 100;
    for (let k = 0; k < 100 && !seen.length; k++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    await srv.close();
    line(res.status === 200 && before === 0 && seen.length === 1 && rx.test(seen[0]) && fired[0] === (w.hv ? "received" : "violation"),
      `${what}, found by a ${by} the adapter fires: once, to onBreach (${res.status}; ${before}; ${fired.join()}; ${JSON.stringify(seen)})`);
  }
}
{
  // its own timer finds a breach, and the runtime has no onBreach: the breach goes to onError
  const errors: Error[] = [];
  let now = 0;
  const srv = await serveHttp(gTimed, { clock: () => now }, { peers: {}, onError: (e) => { errors.push(e); } });
  await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  now = 200;
  await new Promise((r) => setTimeout(r, 400));
  line(errors.length === 1 && errors[0] instanceof StepError && (errors[0] as StepError).cause === undefined && /past its deadline/.test((errors[0] as StepError).breach.join()),
    `a late timer the adapter fires, no onBreach: its breach goes to onError (${errors.map((e) => e.message).join(" | ")})`);
  await srv.close();
}
{
  // its own timer finds a breach and then throws, with onBreach set: the breach to onBreach, the error to onError
  const errors: Error[] = [], seen: string[] = [];
  let now = 0;
  const srv = await serveHttp(gLined, { clock: () => now, counters: { H: () => 5 }, externals: { ok: () => { throw new Error("adapter down"); } }, onBreach: (_e, b) => { seen.push(...b); } },
    { peers: {}, onError: (e) => { errors.push(e); } });
  await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  now = 200;
  await new Promise((r) => setTimeout(r, 400));
  line(seen.length === 1 && /past its deadline/.test(seen[0]) && errors.length === 1 && errors[0].message === "adapter down" && !(errors[0] instanceof StepError),
    "a timer that finds a breach and then throws: the breach to onBreach, and its error still to onError");
  await srv.close();
}
{
  // the same, and onBreach itself throws: the timer's error and the hook's both reach onError
  const errors: Error[] = [];
  let now = 0;
  const srv = await serveHttp(gLined, { clock: () => now, counters: { H: () => 5 }, externals: { ok: () => { throw new Error("adapter down"); } }, onBreach: () => { throw new Error("hook failed"); } },
    { peers: {}, onError: (e) => { errors.push(e); } });
  await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  now = 200;
  await new Promise((r) => setTimeout(r, 400));
  line(errors.length === 2 && errors[0].message === "adapter down" && errors[1].message.startsWith("onBreach threw hook failed on a breach of 'e': timer 'T' is ") && (errors[1].cause as Error).message === "hook failed",
    `a timer that throws after a breach, with an onBreach that throws: both errors to onError (${errors.map((e) => e.message).join(" | ")})`);
  await srv.close();
}
{
  // an onBreach that throws undefined: still reported, as a hook failure
  const errors: Error[] = [];
  let now = 0;
  const srv = await serveHttp(gLined, { clock: () => now, counters: { H: () => 5 }, externals: { ok: () => { throw new Error("adapter down"); } }, onBreach: () => { throw undefined; } },
    { peers: {}, onError: (e) => { errors.push(e); } });
  await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  now = 200;
  await new Promise((r) => setTimeout(r, 400));
  line(errors.length === 2 && errors[0].message === "adapter down" && errors[1].message.startsWith("onBreach threw undefined on a breach of 'e': timer 'T' is ") && errors[1].cause === undefined,
    `an onBreach that throws undefined: both reach onError (${errors.map((e) => e.message).join(" | ")})`);
  await srv.close();
}
{
  // a request whose step throws after a breach: the cause's response, with the same `breach` field as a delivery's
  let hc = 100, mode: "ok" | "throw" = "ok";
  const told: string[] = [];
  const srv = await serveHttp(gLined, { clock: () => 1000, counters: { H: () => hc }, externals: { ok: () => { if (mode === "throw") throw new Error("adapter down"); return true; } } }, { peers: {}, onRequestError: (e) => { told.push((e as Error).message); } });
  const post = (msg: string) => fetch(`${srv.url}/v0/e/cli/${msg}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await (await post("Go")).arrayBuffer();
  hc = 90;
  const ok = await post("Beat");
  const okBody = await ok.json() as { breach?: string[] };
  hc = 80; mode = "throw";
  const bad = await post("Beat");
  const badBody = await bad.json() as { outcome?: string; error?: string; breach?: string[] };
  line(ok.status === 200 && okBody.breach?.length === 1 && bad.status === 500 && badBody.outcome === "error" && badBody.error === "the step failed" && told.join("|") === "adapter down" && badBody.breach?.length === 1
    && /moved back by 10/.test(badBody.breach[0]),
    `a step that throws: 500 that does not say what it threw, which onRequestError has once, with a 'breach' field like a delivery's (${JSON.stringify(badBody)}; told ${told.join(" | ")})`);
  await srv.close();
}

{
  // values JSON cannot write, thrown with no breach: the adapter still answers a request, and still reports a timer's
  const cyc: Record<string, unknown> = {}; cyc.self = cyc;
  let throwWhat: unknown = 1n;
  const errors: Error[] = [], told: unknown[] = [];
  let now = 0;
  const srv = await serveHttp(gLined, { clock: () => now, counters: { H: () => 5 }, externals: { ok: () => { throw throwWhat; } } }, { peers: {}, onError: (e) => { errors.push(e); }, onRequestError: (e) => { told.push(e); } });
  const post = (msg: string) => fetch(`${srv.url}/v0/e/cli/${msg}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await (await post("Go")).arrayBuffer();
  const big = await post("Beat");
  const bigBody = await big.json() as { error?: string };
  throwWhat = cyc;
  now = 50; // T fires at 100, within its lag: no breach, only the error
  await new Promise((r) => setTimeout(r, 300));
  now = 105;
  await new Promise((r) => setTimeout(r, 300));
  line(big.status === 500 && bigBody.error === "the step failed" && told.length === 1 && told[0] === 1n && errors.length === 1 && /the step threw \[object Object\]/.test(errors[0].message),
    `a bigint thrown in a request: 500 (${bigBody.error}), and onRequestError has it (${told.map(String).join()}); a cycle thrown in a timer: to onError (${errors.map((e) => e.message).join()})`);
  await srv.close();
}

console.log("[serveHttp: a refused step]");
{
  // a reply whose handler stores x + k (k from the state): x = 1 is out of range, a runtime error whose message
  // holds a value of the state. The sender sees the kind and the code only; onViolation gets the message. The
  // Message-Id of the refused attempt is not kept: the same id is delivered again, and kept once a step commits.
  const svc = `
contract Cli { message Go  message Done  queue 1  protocol { initial I  I ? Go -> W  W ! Done -> I } }
contract Back { message Req  message Res(x: int[0..9])  protocol { initial I  I ? Req -> W  W ! Res -> I } }
service S { provides cli: Cli  requires be: Back }
`;
  const comp = `
component C for S {
  var k: int[0..9] = 9
  var n: int[0..9]
  on cli?Go { send be!Req }
  on be?Res(x) { n = x + k  send cli!Done }
}
`;
  const g = await gen(svc, comp, "refused");
  const seen: { message?: string }[] = [];
  const srv = await serveHttp(g, { onViolation: (_e, v) => { seen.push(v); } }, { peers: {}, onLost: () => {} });
  const post = async (msg: string, body: unknown, id?: string) => {
    const res = await fetch(`${srv.url}/v0/e/${msg === "Go" ? "cli" : "be"}/${msg}`, { method: "POST", headers: { "content-type": "application/json", ...(id ? { "message-id": id } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as { outcome?: string; violation?: Record<string, unknown> } };
  };
  await post("Go", {});
  await srv.idle();
  const r1 = await post("Res", { x: 1 }, "m1");
  line(r1.status === 500 && r1.body.outcome === "violation" && JSON.stringify(r1.body.violation) === '{"kind":"runtime_error","code":"runtime.out_of_range"}',
    `a refused step: the sender gets the kind and the code only (${JSON.stringify(r1.body.violation)})`);
  line(seen.length === 1 && /= 10 is outside/.test(seen[0].message ?? ""), `a refused step: onViolation gets its message (${seen[0]?.message})`);
  const r2 = await post("Res", { x: 1 }, "m1");
  line(r2.status === 500 && r2.body.outcome === "violation", `the same Message-Id after a refused step: delivered again, not discarded (${r2.status} ${r2.body.outcome})`);
  const r3 = await post("Res", { x: 0 }, "m1");
  const r4 = await post("Res", { x: 0 }, "m1");
  line(r3.status === 200 && r3.body.outcome === "received" && r4.status === 200 && r4.body.outcome === "discarded",
    `the same Message-Id once a step commits: received, then a copy, discarded (${r3.body.outcome}, ${r4.body.outcome})`);
  await srv.close();
  // a step that throws after it committed (here the host's output callback) keeps its id: the state holds the step,
  // so the same id again is a copy, discarded
  let throwOut = false;
  const rt = new Runtime(g, { output: () => { if (throwOut) throw new Error("output failed"); } });
  rt.receive("e", "cli", "Go", []);
  throwOut = true;
  let threw = false;
  try { rt.receive("e", "be", "Res", [0], { id: "m2" }); } catch { threw = true; }
  throwOut = false;
  const again = rt.receive("e", "be", "Res", [0], { id: "m2" });
  line(threw && again.outcome === "discarded", `a step that throws after it commits: its Message-Id is kept, the same id is a copy (${threw}, ${again.outcome})`);
}
{
  // onViolation delivers another message while a refused step is reported: the refused id is forgotten before the
  // callback runs, so that delivery takes its number, and a later new id on the dedup port gets a number of its own
  // (not the callback's, whose recorded replies it would replay)
  const svc = `
contract P { message Put(x: int[0..9])  message Ok  queue 3  protocol { initial I  I ? Put -> W  W ! Ok -> I } }
service S { provides cli: P dedup }
`;
  const comp = `
component C for S {
  var k: int[0..9] = 9
  var n: int[0..9]
  on cli?Put(x) { n = x + k  send cli!Ok }
}
`;
  const g = await gen(svc, comp, "refusedReentrant");
  let inner: string | undefined;
  const rt: Runtime = new Runtime(g, { onViolation: () => { if (inner === undefined) inner = rt.receive("e", "cli", "Put", [0], { id: "b" }).outcome; } });
  const a = rt.receive("e", "cli", "Put", [1], { id: "a" });
  const c = rt.receive("e", "cli", "Put", [0], { id: "c" });
  const b = rt.receive("e", "cli", "Put", [0], { id: "b" });
  line(a.outcome === "violation" && inner === "received" && c.outcome === "received" && b.outcome === "replayed",
    `a delivery from onViolation during a refused step: a new id after it is received, the callback's id is replayed (${a.outcome}, ${inner}, ${c.outcome} ${JSON.stringify(c.violation)}, ${b.outcome})`);
}
{
  // (changed with runtime.reentrant_delivery: the nested delivery used to commit) an adapter's answer delivers to the
  // entity whose step runs, with the step's own id, and then throws: the delivery is refused and changes nothing, the
  // step throws the adapter's error, and its id is forgotten, so the same id again is the message, received
  const svc = `
contract P { message Put(x: int[0..9])  message Ok  queue 3  protocol { initial I  I ? Put -> W  W ! Ok -> I } }
service S { provides cli: P dedup  external ok(x: int[0..9]): bool }
`;
  const comp = `
component C for S {
  var n: int[0..9]
  on cli?Put(x) { if ok(x) { n = x }  send cli!Ok }
}
`;
  const g = await gen(svc, comp, "nestedCommit");
  let nested: string | undefined;
  const rt: Runtime = new Runtime(g, { externals: { ok: (x: unknown) => {
    if (x === 1 && nested === undefined) { nested = codeOf(() => rt.receive("e", "cli", "Put", [0], { id: "a" })); throw new Error("adapter down"); }
    return true;
  } } });
  const e = thrown(() => rt.receive("e", "cli", "Put", [1], { id: "a" }));
  const again = rt.receive("e", "cli", "Put", [1], { id: "a" });
  const b = rt.receive("e", "cli", "Put", [0], { id: "b" });
  line(e instanceof Error && e.message === "adapter down" && nested === "runtime.reentrant_delivery" && again.outcome === "received" && rt.snapshot("e").variables.n === 0 && b.outcome === "received",
    `a nested delivery with the step's own id is refused, then the step throws: the id is forgotten, received again; a new id is received (${describe(e)}, ${nested}, ${again.outcome}, ${b.outcome})`);
}
{
  // (changed with runtime.reentrant_delivery) a step is refused after an adapter's answer, during which the adapter
  // tried to deliver another message (another id) to the same entity: that delivery is refused and records nothing,
  // so its id is new later; the refused step's id is forgotten, and a retry with it is the message again
  const svc = `
contract Back { message Res(x: int[0..9])  queue 3  protocol { initial I  I ! Res -> I } }
service S { requires be: Back  external ok(x: int[0..9]): bool }
`;
  const comp = `
component C for S {
  var k: int[0..9] = 9
  var n: int[0..9]
  on be?Res(x) { if ok(x) { n = x + k } else { n = x } }
}
`;
  const g = await gen(svc, comp, "refusedAfterNested");
  // ok(1) answers true once (n = 10: refused), and tries to deliver Res(0) with id "y" first; then false (n = 1)
  const t = { calls: 0, nested: undefined as string | undefined, rt: null as unknown as Runtime };
  t.rt = new Runtime(g, { externals: { ok: (x: unknown) => {
    if (x !== 1) return false;
    if (t.calls++ === 0) { t.nested = codeOf(() => t.rt.receive("e", "be", "Res", [0], { id: "y" })); return true; }
    return false;
  } } });
  const a = t.rt.receive("e", "be", "Res", [1], { id: "x" });
  const retry = t.rt.receive("e", "be", "Res", [1], { id: "x" });
  const copy = t.rt.receive("e", "be", "Res", [1], { id: "x" });
  const y = t.rt.receive("e", "be", "Res", [0], { id: "y" });
  line(a.outcome === "violation" && t.nested === "runtime.reentrant_delivery" && retry.outcome === "received" && copy.outcome === "discarded" && y.outcome === "received" && t.rt.snapshot("e").variables.n === 0,
    `a step refused after its adapter's delivery to the same entity was refused: a retry of its id is received, then a copy is discarded; the refused nested id is new (${a.outcome}, ${t.nested}, ${retry.outcome}, ${copy.outcome}, ${y.outcome})`);
  // over HTTP: the retry runs the handler (received), not a 200 for a discarded copy; the nested id is received later
  const h = { calls: 0, nested: undefined as string | undefined };
  const srv: Awaited<ReturnType<typeof serveHttp>> = await serveHttp(g, { externals: { ok: (x: unknown) => {
    if (x !== 1) return false;
    if (h.calls++ === 0) { h.nested = codeOf(() => srv.runtime.receive("e", "be", "Res", [0], { id: "y" })); return true; }
    return false;
  } } }, { peers: {}, onLost: () => {} });
  const post = async (x: number, id: string) => {
    const res = await fetch(`${srv.url}/v0/e/be/Res`, { method: "POST", headers: { "content-type": "application/json", "message-id": id }, body: JSON.stringify({ x }) });
    return { status: res.status, outcome: (await res.json() as { outcome?: string }).outcome };
  };
  const r1 = await post(1, "x");
  const r2 = await post(1, "x");
  const r3 = await post(1, "x");
  const r4 = await post(0, "y");
  line(r1.status === 500 && h.nested === "runtime.reentrant_delivery" && r2.status === 200 && r2.outcome === "received" && r3.status === 200 && r3.outcome === "discarded" && r4.status === 200 && r4.outcome === "received",
    `serveHttp: the same Message-Id after a refused step whose adapter's delivery was refused: received, then a copy; the nested id is new (${r1.status} ${r1.outcome}, ${h.nested}, ${r2.status} ${r2.outcome}, ${r3.outcome}, ${r4.outcome})`);
  await srv.close();
}
{
  // (changed with runtime.reentrant_delivery) the same on a dedup port, where the number of an id is in the message
  // and in its record: the refused nested delivery takes no number, the refused step's id gets its number back on its
  // retry, and each later id a number of its own
  const svc = `
contract P { message Put(x: int[0..9])  message Ok(x: int[0..9])  queue 3  protocol { initial I  I ? Put -> W  W ! Ok -> I } }
service S { provides cli: P dedup  external ok(x: int[0..9]): bool }
`;
  const comp = `
component C for S {
  var k: int[0..9] = 9
  var n: int[0..9]
  on cli?Put(x) { if ok(x) { n = x + k } else { n = x }  send cli!Ok(x) }
}
`;
  const g = await gen(svc, comp, "refusedAfterNestedDedup");
  let calls = 0, nested: string | undefined;
  const rt: Runtime = new Runtime(g, { externals: { ok: (x: unknown) => {
    if (x !== 1) return false;
    if (calls++ === 0) { nested = codeOf(() => rt.receive("e", "cli", "Put", [2], { id: "y" })); return true; }
    return false;
  } } });
  const ok = (d: { sent: { values: unknown[] }[] }) => d.sent.map((o) => o.values[0]).join();
  const a = rt.receive("e", "cli", "Put", [1], { id: "x" });
  const retry = rt.receive("e", "cli", "Put", [1], { id: "x" });
  const z = rt.receive("e", "cli", "Put", [3], { id: "z" });
  const y = rt.receive("e", "cli", "Put", [2], { id: "y" });
  const x2 = rt.receive("e", "cli", "Put", [1], { id: "x" });
  const z2 = rt.receive("e", "cli", "Put", [3], { id: "z" });
  const y2 = rt.receive("e", "cli", "Put", [2], { id: "y" });
  line(a.outcome === "violation" && nested === "runtime.reentrant_delivery" && retry.outcome === "received" && ok(retry) === "1" && z.outcome === "received" && ok(z) === "3"
    && y.outcome === "received" && ok(y) === "2" && x2.outcome === "replayed" && ok(x2) === "1" && z2.outcome === "replayed" && ok(z2) === "3" && y2.outcome === "replayed" && ok(y2) === "2",
    `dedup: a step refused after its adapter's delivery was refused: its retry is received, new ids too, and each copy replays its own replies (${a.outcome}, ${nested}, ${retry.outcome} ${ok(retry)}, ${z.outcome} ${ok(z)}, ${y.outcome} ${ok(y)}, ${x2.outcome} ${ok(x2)}, ${z2.outcome} ${ok(z2)}, ${y2.outcome} ${ok(y2)})`);
}
{
  // (changed with runtime.reentrant_delivery) a nested delivery with the step's own id is refused, then the step is
  // refused: no committed work holds the id, so it is forgotten, and a retry is the message again (received)
  const svc = `
contract P { message Put(x: int[0..9])  message Ok(x: int[0..9])  queue 3  protocol { initial I  I ? Put -> W  W ! Ok -> I } }
service S { provides cli: P dedup  external ok(x: int[0..9]): bool }
`;
  const comp = `
component C for S {
  var k: int[0..9] = 9
  var n: int[0..9]
  on cli?Put(x) { if ok(x) { n = x + k } else { n = x }  send cli!Ok(x) }
}
`;
  const g = await gen(svc, comp, "refusedNestedSameId");
  let nested: string | undefined;
  const rt: Runtime = new Runtime(g, { externals: { ok: (x: unknown) => {
    if (x === 1 && nested === undefined) { nested = codeOf(() => rt.receive("e", "cli", "Put", [2], { id: "x" })); return true; }
    return false;
  } } });
  const ok = (d: { sent: { values: unknown[] }[] }) => d.sent.map((o) => o.values[0]).join();
  const a = rt.receive("e", "cli", "Put", [1], { id: "x" });
  const b = rt.receive("e", "cli", "Put", [3], { id: "b" });
  const retry = rt.receive("e", "cli", "Put", [1], { id: "x" });
  const copy = rt.receive("e", "cli", "Put", [1], { id: "x" });
  line(a.outcome === "violation" && nested === "runtime.reentrant_delivery" && b.outcome === "received" && ok(b) === "3" && retry.outcome === "received" && ok(retry) === "1" && copy.outcome === "replayed" && ok(copy) === "1",
    `dedup: a nested delivery with the step's own id is refused, then the step is refused: a new id is received, a retry is received, then replayed (${a.outcome}, ${nested}, ${b.outcome} ${ok(b)}, ${retry.outcome} ${ok(retry)}, ${copy.outcome})`);
}

console.log("[one message at a time per instance: a re-entrant entry is refused, runtime.reentrant_delivery]");
{
  const svc = `
contract Front { message Go(x: int[0..9])  message Open  protocol { initial I  I ? Go -> I  I ? Open -> I } }
contract Back { message Res(x: int[0..9])  queue 3  protocol { initial I  I ! Res -> I } }
contract Bank {
  key exchange
  message Debit
  message Ok
  message Unknown
  protocol { initial Idle  Idle ? Debit -> Wait  Wait ! Ok -> End  Wait after 5s ! Unknown -> End }
}
service S { provides cli: Front  requires be: Back  requires bank: Bank  external ok(x: int[0..9]): bool  time { timer lag 10ms } }
`;
  const comp = `
component C for S {
  var n: int[0..9]
  timer T
  on cli?Go(x) { if ok(x) { n = x }  start T after 100ms }
  on cli?Open { send bank!Debit }
  on be?Res(x) { if ok(x) { n = x } }
  on T { n = 7 }
  on bank?Ok { }
  on bank?Unknown { n = 8 }
}
`;
  const g = await gen(svc, comp, "reentry");
  const entryOf = (f: () => unknown): string => {
    try { f(); return "taken"; } catch (e) { return e instanceof RuntimeError ? `${e.code} ${JSON.stringify(e.coded?.values)}` : describe(e); }
  };
  {
    // from an adapter: receive, fire, timeout, tick and settle on the entity whose step runs are each refused, and
    // change nothing; the step then commits as if they had not been tried; each is taken after the call returns
    const t = { now: 0, due: [] as Scheduled[], nest: null as null | (() => void) };
    const rt: Runtime = new Runtime(g, { clock: () => t.now, schedule: (s) => { t.due.push(s); }, externals: { ok: () => { const f = t.nest; t.nest = null; f?.(); return true; } } });
    const debit = rt.receive("e", "cli", "Open", []).sent[0].id;
    rt.receive("e", "cli", "Go", [2]);
    const T = t.due.find((x) => "timer" in x)!;
    const U = t.due.find((x) => "port" in x) as Extract<Scheduled, { port: string }>;
    t.now = 5000;
    const before = JSON.stringify(rt.snapshot("e"));
    const tried: string[] = [];
    let during = "";
    t.nest = () => {
      tried.push(entryOf(() => rt.receive("e", "be", "Res", [5], { id: "y" })));
      tried.push(entryOf(() => rt.fire("e", "T", T.generation)));
      tried.push(entryOf(() => rt.timeout("e", U.port, U.msg, U.generation, U.key)));
      tried.push(entryOf(() => rt.tick("e")));
      tried.push(entryOf(() => rt.settle("e", "bank", debit)));
      during = JSON.stringify(rt.snapshot("e"));
    };
    const d = rt.receive("e", "be", "Res", [1], { id: "x" });
    const want = ["receive", "fire", "timeout", "tick", "settle"].map((x) => `runtime.reentrant_delivery {"entity":"e","entry":"${x}"}`);
    line(JSON.stringify(tried) === JSON.stringify(want), `from an adapter, each entry on the same entity is refused with its code (${tried.join(" | ")})`);
    line(during === before && d.outcome === "received" && rt.snapshot("e").variables.n === 1 && rt.snapshot("e").in_flight.bank.length === 1,
      `the refused entries change nothing, and the step then commits normally (${d.outcome}, n = ${rt.snapshot("e").variables.n})`);
    const y = rt.receive("e", "be", "Res", [5], { id: "y" });
    const n1 = rt.snapshot("e").variables.n;
    rt.settle("e", "bank", debit);
    const settled = rt.snapshot("e").in_flight.bank.length;
    const f = rt.fire("e", "T", T.generation);
    const n2 = rt.snapshot("e").variables.n;
    const to = rt.timeout("e", U.port, U.msg, U.generation, U.key);
    const n3 = rt.snapshot("e").variables.n;
    const x = rt.receive("e", "be", "Res", [1], { id: "x" });
    line(y.outcome === "received" && n1 === 5 && settled === 0 && f.outcome === "received" && n2 === 7 && to.outcome === "received" && n3 === 8 && x.outcome === "discarded",
      `after the call returns: the refused id is new (received), settle, fire and timeout are taken; the step's id is a copy (${y.outcome} ${n1}, ${settled}, ${f.outcome} ${n2}, ${to.outcome} ${n3}, ${x.outcome})`);
  }
  {
    // from an adapter, to another entity: taken, and both steps commit
    let inner = "";
    const rt: Runtime = new Runtime(g, { clock: () => 0, externals: { ok: (x: unknown) => { if (x === 1) inner = rt.receive("f", "be", "Res", [4], { id: "y" }).outcome; return true; } } });
    const d = rt.receive("e", "be", "Res", [1], { id: "x" });
    line(inner === "received" && d.outcome === "received" && rt.snapshot("e").variables.n === 1 && rt.snapshot("f").variables.n === 4,
      `from an adapter, a delivery to another entity is taken, and both steps commit (${inner}, ${d.outcome})`);
  }
  {
    // from the host's source of `new` values, to another entity: taken, and the step goes on with its own values
    // (before, it took the other step's list of values made, and gave a value that step had already used)
    const svc = `
type Id = opaque
contract Front { message Go  message Got(a: Id, b: Id)  queue 3  protocol { initial I  I ? Go -> W  W ! Got -> I } }
service S { provides cli: Front }
`;
    const g = await gen(svc, `component C for S {\n  on cli?Go { send cli!Got(new, new) }\n}\n`, "freshOther");
    let count = 0, inner = "";
    const rt: Runtime = new Runtime(g, { fresh: () => {
      const mine = ++count;
      if (mine === 1) inner = rt.receive("f", "cli", "Go", []).outcome;
      return `#v${mine}`;
    } });
    const d = rt.receive("e", "cli", "Go", []);
    const vals = [...d.sent[0].values, ...(inner === "received" ? ["#v2", "#v3"] : [])];
    line(inner === "received" && d.outcome === "received" && new Set(vals).size === 4,
      `from the source of new values, a delivery to another entity is taken, and no value is given twice (${inner}, ${d.outcome}, ${vals.join(" ")})`);
  }
  {
    // the same with the model's rule (`fresh: { avoid }`), whose `avoid` delivers to another entity a message that
    // makes no value: the values this step made are still its own when it picks the next (before, they were read after
    // `avoid`, from the other step's empty list, and the second `new` gave the first one's value again)
    const svc = `
type Id = opaque
contract Front { message Go  message Ping  message Got(a: Id, b: Id)  queue 3  protocol { initial I  I ? Go -> W  W ! Got -> I  I ? Ping -> I } }
service S { provides cli: Front }
`;
    const g = await gen(svc, `component C for S {\n  on cli?Go { send cli!Got(new, new) }\n  on cli?Ping { }\n}\n`, "freshAvoid");
    let inner = "", calls = 0;
    const rt: Runtime = new Runtime(g, { fresh: { avoid: () => {
      if (++calls <= 2) inner += `${rt.receive(`f${calls}`, "cli", "Ping", []).outcome} `;
      return [];
    } } });
    const d = rt.receive("e", "cli", "Go", []);
    const [a, b] = d.sent[0]?.values ?? [];
    line(d.outcome === "received" && a !== undefined && a !== b,
      `the model's rule of new values, whose avoid delivers to another entity: the step's two values differ (${inner.trim()}; ${a}, ${b})`);
  }
  {
    // the callbacks after the step: schedule is inside the window (the timers are part of the state); output refuses
    // a delivery (its messages would reach the transport before the rest of the step's) and takes settle and tick
    const log: string[] = [];
    let armed = 0;
    const rt: Runtime = new Runtime(g, {
      clock: () => 0, externals: { ok: () => true },
      schedule: (s) => { if ("timer" in s && armed++ === 0) log.push(`schedule receive: ${entryOf(() => rt.receive("e", "cli", "Go", [3]))}`); },
      output: (o) => {
        log.push(`output receive: ${entryOf(() => rt.receive("e", "cli", "Go", [4]))}`);
        log.push(`output settle: ${entryOf(() => rt.settle(o.entity, o.port, o.id))}`);
        log.push(`output tick: ${entryOf(() => rt.tick("e"))}`);
      },
    });
    const go = rt.receive("e", "cli", "Go", [2]);
    const open = rt.receive("e", "cli", "Open", []);
    const s = rt.snapshot("e");
    line(go.outcome === "received" && open.outcome === "received" && s.variables.n === 2 && s.in_flight.bank.length === 0 && JSON.stringify(log) === JSON.stringify([
      'schedule receive: runtime.reentrant_delivery {"entity":"e","entry":"receive"}',
      'output receive: runtime.reentrant_delivery {"entity":"e","entry":"receive"}',
      "output settle: taken",
      "output tick: taken",
    ]), `schedule refuses a delivery to the same entity; output refuses one, and takes settle and tick (${log.join(" | ")})`);
  }
  {
    // a stale firing inside the window (a scheduler that runs the replaced timer's callback from schedule): it changes
    // nothing, so it is discarded as at any other time, not refused; a current one is still refused
    let now = 0;
    const due: Scheduled[] = [];
    const log: string[] = [];
    const rt: Runtime = new Runtime(gTimed, {
      clock: () => now,
      schedule: (t) => {
        const old = due.find((x) => "timer" in x && x.timer === "T");
        if (old) {
          log.push(`stale: ${entryOf(() => { const r = rt.fire("e", "T", old.generation); if (r.outcome !== "discarded") throw new Error(r.outcome); })}`);
          log.push(`current: ${entryOf(() => rt.fire("e", "T", t.generation))}`);
        }
        due.push(t);
      },
    });
    rt.receive("e", "cli", "Go", []);
    now = 50;
    const d = rt.receive("e", "cli", "Go", []);
    line(d.outcome === "received" && JSON.stringify(log) === JSON.stringify([
      "stale: taken",
      'current: runtime.reentrant_delivery {"entity":"e","entry":"fire"}',
    ]), `from schedule, a stale firing is discarded and a current one refused (${log.join(" | ")})`);
  }
  {
    // serveHttp, a port with no peer URL, whose messages may be lost: the loss is reported after the hand-off, so onLost may deliver a fallback to
    // the same entity; an onLost that throws leaves no unhandled rejection
    const gLost = await gen(`
contract Front {
  message Go
  message Ack
  message Fallback
  queue 1
  protocol { initial I  I ? Go -> I  I ! Ack -> I  I ? Fallback -> I }
}
service S { provides cli: Front  faults { loss any on cli } }
`, `
component C for S {
  var n: int[0..3] = 0
  on cli?Go { send cli!Ack }
  on cli?Fallback { if n < 3 { n = n + 1 } }
}
`, "lost");
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => { unhandled.push(e); };
    process.on("unhandledRejection", onUnhandled);
    const errs: string[] = [];
    const origErr = console.error;
    console.error = (...a: unknown[]) => { errs.push(a.join(" ")); };
    const fallbacks: string[] = [];
    let waited = "";
    const srv: Awaited<ReturnType<typeof serveHttp>> = await serveHttp(gLost, {}, { peers: {}, onLost: (o) => {
      fallbacks.push(codeOf(() => srv.runtime.receive("e", "cli", "Fallback", [])));
      const n = srv.runtime.snapshot("e").variables.n;
      if (n === 1) throw new Error("onLost failed");
      // an error whose message cannot be read, and an onLost that waits for its own message and for idle
      if (n === 2) { const e = new Error("x"); Object.defineProperty(e, "message", { get() { throw new Error("getter"); } }); throw e; }
      return (async () => { await srv.settled(o.id); await srv.idle(); waited = "done"; })();
    } });
    // queue 1: the message with no peer is settled before the call returns, so a second Go has its slot
    const go = [srv.runtime.receive("e", "cli", "Go", []).outcome, srv.runtime.receive("e", "cli", "Go", []).outcome];
    await new Promise((r) => setTimeout(r, 20));
    const third = srv.runtime.receive("e", "cli", "Go", []).outcome;
    const idle = await Promise.race([srv.idle().then(() => "idle"), new Promise((r) => setTimeout(() => r("stuck"), 2000))]);
    await new Promise((r) => setTimeout(r, 20));
    console.error = origErr;
    process.off("unhandledRejection", onUnhandled);
    await srv.close();
    line(go.join() === "received,received" && third === "received" && fallbacks.join() === "taken,taken,taken" && srv.runtime.snapshot("e").variables.n === 3 && idle === "idle" && waited === "done" && unhandled.length === 0 && errs.length === 2 && /onLost threw/.test(errs[0]) && /onLost threw/.test(errs[1]),
      `serveHttp, no peer URL: settled before the call returns (a queue of one takes the next send), onLost delivers its fallback to the same entity after it, an onLost waiting for its own message and idle does not wait for itself, and its errors go to stderr (${go.join()} ${third}; ${fallbacks.join()}; ${idle} ${waited}; ${unhandled.length} unhandled; ${errs.join(" | ")})`);
  }
  {
    // a tick taken from output, whose onBreach delivers to the same entity: the enclosing hand-off is still going on,
    // so the delivery is refused (its messages would reach the transport before the rest of the step's)
    const gAck = await gen(`
contract Front {
  message Go
  message Ack
  queue 4
  protocol { initial I  I ? Go -> I  I ! Ack -> I }
}
service S {
  provides cli: Front
  time { timer lag 10ms }
}
`, `
component C for S {
  timer T
  on cli?Go { start T after 100ms  send cli!Ack  send cli!Ack }
  on T { }
}
`, "ack");
    let now = 0;
    const log: string[] = [];
    const sent: string[] = [];
    const rt: Runtime = new Runtime(gAck, {
      clock: () => now,
      onBreach: () => { log.push(`onBreach receive: ${entryOf(() => rt.receive("e", "cli", "Go", []))}`); },
      output: (o) => {
        sent.push(o.id);
        if (sent.length === 1) { now = 200; log.push(`output tick: ${entryOf(() => { const t = rt.tick("e"); if (!t.breach.length) throw new Error("no breach"); })}`); }
      },
    });
    const d = rt.receive("e", "cli", "Go", []);
    line(d.outcome === "received" && sent.length === 2 && JSON.stringify(log) === JSON.stringify([
      'onBreach receive: runtime.reentrant_delivery {"entity":"e","entry":"receive"}',
      "output tick: taken",
    ]), `a tick from output: its onBreach still cannot deliver to the entity while the hand-off goes on (${log.join(" | ")}; ${sent.length} sent)`);
  }
  {
    // serveHttp: an adapter's delivery to the entity whose request runs is refused, the request is answered as if it
    // had not been tried, and the nested Message-Id is not consumed: a later request with it is received
    const h = { nest: true, code: "" };
    const srv: Awaited<ReturnType<typeof serveHttp>> = await serveHttp(g, { clock: () => 0, externals: { ok: () => {
      if (h.nest) { h.nest = false; h.code = entryOf(() => srv.runtime.receive("e", "be", "Res", [5], { id: "y" })); }
      return true;
    } } }, { peers: {}, onLost: () => {} });
    const post = async (path: string, body: unknown, headers: Record<string, string>) => {
      const res = await fetch(`${srv.url}/v0/e/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() as { outcome?: string; error?: string } };
    };
    const r1 = await post("be/Res", { x: 1 }, { "message-id": "x" });
    const n1 = srv.runtime.snapshot("e").variables.n;
    const r2 = await post("be/Res", { x: 5 }, { "message-id": "y" });
    const r3 = await post("be/Res", { x: 5 }, { "message-id": "y" });
    line(h.code === 'runtime.reentrant_delivery {"entity":"e","entry":"receive"}' && r1.status === 200 && r1.body.outcome === "received" && n1 === 1
      && r2.status === 200 && r2.body.outcome === "received" && r3.body.outcome === "discarded" && srv.runtime.snapshot("e").variables.n === 5,
      `serveHttp: an adapter's delivery to the same entity is refused; the request commits; the nested Message-Id is received later (${h.code}, ${r1.status} ${r1.body.outcome}, ${r2.status} ${r2.body.outcome}, ${r3.body.outcome})`);
    // a request to an entity whose step is going on (simulated: requests never nest in one event loop, since a step
    // runs synchronously) gets the 500 of an error, which a sender retries; its Message-Id and Idempotency-Key are
    // not recorded, so the retry after the step is delivered
    const holds = (srv.runtime as unknown as { holds?: Map<string, { p: string | null }> }).holds ?? new Map();
    holds.set("e", { p: "step" });
    const b1 = await post("be/Res", { x: 2 }, { "message-id": "z" });
    const c1 = await post("cli/Go", { x: 3 }, { "idempotency-key": "k" });
    const mid = srv.runtime.snapshot("e").variables.n;
    holds.delete("e");
    const b2 = await post("be/Res", { x: 2 }, { "message-id": "z" });
    const c2 = await post("cli/Go", { x: 3 }, { "idempotency-key": "k" });
    line(b1.status === 500 && b1.body.outcome === "error" && /one message at a time per instance/.test(b1.body.error ?? "") && c1.status === 500 && mid === 5
      && b2.status === 200 && b2.body.outcome === "received" && c2.status === 200 && c2.body.outcome === "received" && srv.runtime.snapshot("e").variables.n === 3,
      `serveHttp: a request while a step of its entity runs gets 500, changes nothing, and its retry is delivered (${b1.status} ${b1.body.error}, ${c1.status}, ${b2.status} ${b2.body.outcome}, ${c2.status} ${c2.body.outcome})`);
    await srv.close();
  }
  {
    // serveHttp: an adapter that lets the refusal of its nested delivery out refuses its step (a returned violation,
    // with the code); that 500 is not kept for the Idempotency-Key, so the sender's retry is delivered, not replayed
    const h = { nest: true };
    const srv: Awaited<ReturnType<typeof serveHttp>> = await serveHttp(g, { clock: () => 0, externals: { ok: () => {
      if (h.nest) { h.nest = false; srv.runtime.receive("e", "cli", "Open", []); }
      return true;
    } } }, { peers: {}, onLost: () => {} });
    const post = async (headers: Record<string, string>) => {
      const res = await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ x: 4 }) });
      return { status: res.status, replayed: res.headers.get("idempotent-replayed"), body: await res.json() as { outcome?: string; violation?: { code?: string } } };
    };
    const r1 = await post({ "idempotency-key": "k" });
    const r2 = await post({ "idempotency-key": "k" });
    const r3 = await post({ "idempotency-key": "k" });
    await srv.close();
    line(r1.status === 500 && r1.body.violation?.code === "runtime.reentrant_delivery" && r2.status === 200 && r2.body.outcome === "received" && !r2.replayed
      && r3.replayed === "true" && srv.runtime.snapshot("e").variables.n === 4,
      `serveHttp: a step refused with runtime.reentrant_delivery is not kept for its Idempotency-Key: the retry is delivered, then replayed (${r1.status} ${r1.body.violation?.code}, ${r2.status} ${r2.body.outcome} ${r2.replayed}, ${r3.replayed})`);
  }
  {
    // serveHttp: close, then an onLost queued before it delivers a fallback that starts a timer: no timer is armed
    // after close (the timer of 100 ms does not fire)
    let fallback = "";
    const srv: Awaited<ReturnType<typeof serveHttp>> = await serveHttp(g, { externals: { ok: () => true } }, { peers: {}, onLost: () => {
      fallback = entryOf(() => srv.runtime.receive("e", "cli", "Go", [1]));
    } });
    srv.runtime.receive("e", "cli", "Open", []);
    await srv.close();
    await new Promise((r) => setTimeout(r, 200));
    line(fallback === "taken" && srv.runtime.snapshot("e").variables.n === 1,
      `serveHttp: an onLost queued before close still runs, and the timer its fallback starts is not armed after close (${fallback}, n = ${srv.runtime.snapshot("e").variables.n})`);
  }
  {
    // serveHttp: a clock that closes the adapter while a step schedules its timer: the timer is not armed
    let closing = false, now = 0;
    const srv: Awaited<ReturnType<typeof serveHttp>> = await serveHttp(g, { externals: { ok: () => { closing = true; return true; } },
      clock: () => { if (closing) { closing = false; void srv.close(); } return now; } }, { peers: {}, onLost: () => {} });
    srv.runtime.receive("e", "cli", "Go", [2]);
    now = 1000;
    await new Promise((r) => setTimeout(r, 200));
    line(srv.runtime.snapshot("e").variables.n === 2, `serveHttp: a clock that closes the adapter during a step: its timer is not armed (n = ${srv.runtime.snapshot("e").variables.n})`);
  }
  {
    // serveHttp: after close, a message sent (in process, to a port with a peer) starts no request: it is lost
    let requests = 0;
    const peer = http.createServer((req, res) => { requests++; req.resume(); req.on("end", () => { res.writeHead(200); res.end("{}"); }); });
    await new Promise<void>((r) => peer.listen(0, "127.0.0.1", r));
    const lostWhy: string[] = [];
    const srv = await serveHttp(g, { externals: { ok: () => true } }, { peers: { bank: `http://127.0.0.1:${(peer.address() as { port: number }).port}` }, onLost: (_o, why) => { lostWhy.push(why); } });
    await srv.close();
    const d = srv.runtime.receive("e", "cli", "Open", []);
    await srv.idle();
    await new Promise((r) => setTimeout(r, 20));
    await new Promise<void>((r) => peer.close(() => r()));
    line(d.outcome === "received" && requests === 0 && lostWhy.join() === "the HTTP adapter is closed" && srv.runtime.snapshot("e").in_flight.bank.length === 0,
      `serveHttp: after close, a message sent starts no request; it is settled and reported lost (${requests} requests, ${lostWhy.join()})`);
  }
}
{
  // a timer the adapter fires, whose step is refused (k + 1 out of range): without onViolation, to onError as a
  // RefusedStep; with onViolation, there only
  const svc = `
contract Front { message Go  protocol { initial I  I ? Go -> I } }
service S { provides cli: Front  time { timer lag 10ms } }
`;
  const comp = `
component C for S {
  var k: int[0..9] = 9
  timer T
  on cli?Go { start T after 100ms }
  on T { k = k + 1 }
}
`;
  const g = await gen(svc, comp, "refusedTimer");
  for (const hook of [false, true]) {
    let now = 0;
    const errors: Error[] = [], seen: unknown[] = [];
    const srv = await serveHttp(g, { clock: () => now, ...(hook ? { onViolation: (_e: string, v: unknown) => { seen.push(v); } } : {}) }, { peers: {}, onError: (e) => { errors.push(e); } });
    await (await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).arrayBuffer();
    now = 100;
    await new Promise((r) => setTimeout(r, 300));
    if (hook) line(errors.length === 0 && seen.length === 1, `a timer's refused step, with onViolation: there only (${seen.length} to onViolation, ${errors.length} to onError)`);
    else line(errors.length === 1 && errors[0] instanceof RefusedStep && (errors[0] as RefusedStep).violation.code === "runtime.out_of_range" && errors[0].message === "the step was refused: runtime_error [runtime.out_of_range]" && /= 10 is outside/.test((errors[0] as RefusedStep).violation.message ?? ""),
      `a timer's refused step, without onViolation: to onError as a RefusedStep, its message without the state's values (${errors.map((e) => e.message).join(" | ")})`);
    await srv.close();
  }
  // without onError: standard error gets the kind and the code, not the violation's message; and an onError that
  // throws is written to standard error once, not called again, and the process goes on
  const rejections: unknown[] = [];
  const onRejection = (r: unknown) => { rejections.push(r); };
  process.on("unhandledRejection", onRejection);
  for (const mode of ["none", "throws", "getter", "async", "symbol"] as const) {
    let now = 0, calls = 0;
    const logged: string[] = [];
    const was = console.error;
    console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
    try {
      const bad = new Error("x");
      Object.defineProperty(bad, "message", { get() { throw new Error("getter"); } });
      const hooks = {
        none: {},
        throws: { onError: () => { calls++; throw new Error("hook failed"); } },
        getter: { onError: () => { calls++; throw bad; } },
        async: { onError: async () => { calls++; throw new Error("hook rejected"); } },
        symbol: { onError: async () => { calls++; const e = new Error("x"); Object.defineProperty(e, "message", { value: Symbol("sym") }); throw e; } },
      }[mode];
      const srv = await serveHttp(g, { clock: () => now }, { peers: {}, ...hooks });
      await (await fetch(`${srv.url}/v0/e/cli/Go`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).arrayBuffer();
      now = 100;
      await new Promise((r) => setTimeout(r, 300));
      await srv.close();
    } finally { console.error = was; }
    const text = logged.join(" | ");
    if (mode === "none") line(logged.length === 1 && /\[runtime.out_of_range\]$/.test(logged[0]) && !/is outside/.test(text), `a timer's refused step, without onViolation or onError: standard error gets the kind and code only (${text})`);
    else if (mode === "throws") line(calls === 1 && logged.length === 1 && /onError threw .*hook failed.* on: the step was refused/.test(logged[0]), `an onError that throws on a refused step: written to standard error once, not called again (${calls} calls; ${text})`);
    else if (mode === "getter") line(calls === 1 && logged.length === 1 && /onError threw .* on: the step was refused/.test(logged[0]), `an onError that throws an Error whose message throws: written to standard error once, not called again (${calls} calls; ${text})`);
    else if (mode === "async") line(calls === 1 && logged.length === 1 && /onError rejected with .*hook rejected.* on: the step was refused/.test(logged[0]), `an async onError that rejects: written to standard error, no unhandled rejection (${calls} calls; ${text})`);
    else line(calls === 1 && logged.length === 1 && /onError rejected with Symbol\(sym\) on: the step was refused/.test(logged[0]), `an async onError that rejects with an Error whose message is a symbol: written to standard error (${calls} calls; ${text})`);
  }
  await new Promise((r) => setTimeout(r, 50));
  process.off("unhandledRejection", onRejection);
  line(rejections.length === 0, `no unhandled rejection from the adapter's reports (${rejections.length})`);
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exit(failures ? 1 : 0);
