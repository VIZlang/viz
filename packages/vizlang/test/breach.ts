// PO11 (docs/design/po11-proof.md, section 7): every breach of a monitored assumption reaches the host exactly once,
// whatever found it: a message, `tick`, a timer or timeout the host or the HTTP adapter fires, and a step that throws.
//   tsx test/breach.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Runtime, Scheduled, StepError } from "../src/runtime/index.js";
import { serveHttp } from "../src/runtime/http.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-breach-"));
const gen = (svc: string, comp: string, name: string) => loadGenerated(load(svc, comp), dir, name);
/** a runtime with a clock the test moves, the scheduled timers, and every onBreach call */
const harness = (g: Awaited<ReturnType<typeof gen>>, extra: Record<string, unknown> = {}, hook = true) => {
  const h = { now: 0, due: [] as Scheduled[], calls: [] as { breach: string[]; d: boolean }[], rt: null as unknown as Runtime };
  h.rt = new Runtime(g, {
    clock: () => h.now,
    schedule: (t) => { h.due.push(t); },
    ...(hook ? { onBreach: (_e: string, b: string[], d?: unknown) => { h.calls.push({ breach: [...b], d: d !== undefined }); } } : {}),
    ...extra,
  });
  return h;
};
const count = (h: { calls: { breach: string[] }[] }) => h.calls.reduce((n, c) => n + c.breach.length, 0);
const thrown = (f: () => unknown): unknown => { try { f(); } catch (e) { return e; } return undefined; };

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

console.log("[the HTTP adapter]");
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
  line(errors.map((e) => e.message).join("|") === "adapter down|hook failed",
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
  line(errors.length === 2 && errors[0].message === "adapter down" && errors[1].message === "onBreach threw undefined",
    `an onBreach that throws undefined: both reach onError (${errors.map((e) => e.message).join(" | ")})`);
  await srv.close();
}
{
  // a request whose step throws after a breach: the cause's response, with the same `breach` field as a delivery's
  let hc = 100, mode: "ok" | "throw" = "ok";
  const srv = await serveHttp(gLined, { clock: () => 1000, counters: { H: () => hc }, externals: { ok: () => { if (mode === "throw") throw new Error("adapter down"); return true; } } }, { peers: {} });
  const post = (msg: string) => fetch(`${srv.url}/v0/e/cli/${msg}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await (await post("Go")).arrayBuffer();
  hc = 90;
  const ok = await post("Beat");
  const okBody = await ok.json() as { breach?: string[] };
  hc = 80; mode = "throw";
  const bad = await post("Beat");
  const badBody = await bad.json() as { outcome?: string; error?: string; breach?: string[] };
  line(ok.status === 200 && okBody.breach?.length === 1 && bad.status === 500 && badBody.outcome === "error" && badBody.error === "adapter down" && badBody.breach?.length === 1
    && /moved back by 10/.test(badBody.breach[0]),
    `a step that throws: 500 as today, with a 'breach' field like a delivery's (${JSON.stringify(badBody)})`);
  await srv.close();
}

{
  // values JSON cannot write, thrown with no breach: the adapter still answers a request, and still reports a timer's
  const cyc: Record<string, unknown> = {}; cyc.self = cyc;
  let throwWhat: unknown = 1n;
  const errors: Error[] = [];
  let now = 0;
  const srv = await serveHttp(gLined, { clock: () => now, counters: { H: () => 5 }, externals: { ok: () => { throw throwWhat; } } }, { peers: {}, onError: (e) => { errors.push(e); } });
  const post = (msg: string) => fetch(`${srv.url}/v0/e/cli/${msg}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await (await post("Go")).arrayBuffer();
  const big = await post("Beat");
  const bigBody = await big.json() as { error?: string };
  throwWhat = cyc;
  now = 50; // T fires at 100, within its lag: no breach, only the error
  await new Promise((r) => setTimeout(r, 300));
  now = 105;
  await new Promise((r) => setTimeout(r, 300));
  line(big.status === 500 && /the step threw 1/.test(bigBody.error ?? "") && errors.length === 1 && /the step threw \[object Object\]/.test(errors[0].message),
    `a bigint thrown in a request: 500 (${bigBody.error}); a cycle thrown in a timer: to onError (${errors.map((e) => e.message).join()})`);
  await srv.close();
}

console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exit(failures ? 1 : 0);
