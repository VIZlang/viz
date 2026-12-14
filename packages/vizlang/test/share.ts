// Item 11, structural sharing (src/run/step.ts, `share`): a step copies only the containers the semantics writes in
// place, and shares the rest with its input (the messages, the records of `dedup`, and with the interpreter's own
// component the variables). That rests on one invariant: nothing writes into a shared part. Here every program of the
// corpus (examples/, test/conformance/cases/, test/exactness/, every component file) runs through `check` with the
// default budget, with a budget of 500 states and with every order:
// - once as it is, and once with `shareHooks.freeze` on (the shared parts of each step's input are frozen first, so
//   a write into one throws): the two results are the same, byte for byte;
// - in the frozen run, every call of `Semantics.step` is checked: its input is the same after the step as before,
//   strictly (-0, undefined properties and holes included), and the messages of the input are frozen.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { check } from "../src/check/oracle.js";
import { parse } from "../src/lang/parser.js";
import { buildModel } from "../src/lang/typecheck.js";
import { ComponentImpl, DslComponent } from "../src/check/impl.js";
import { exploreKeyed } from "../src/check/keyed.js";
import { Action, Semantics, State, shareHooks } from "../src/run/step.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else { failed++; console.log(`  FAIL ${what}`); } };
const root = fileURLToPath(new URL("../../../", import.meta.url));
const dirs = ["examples", "test/conformance/cases", "test/exactness"].flatMap((d) => fs.readdirSync(path.join(root, d)).sort().map((x) => path.join(root, d, x)));

// every step of the frozen runs: its input before and after, and whether its messages were frozen
let steps = 0, changed = 0, unfrozen = 0, firstChange = "";
// the -0 pass: every 0 an environment sends is -0 (as a caller of Runtime.receive may pass it), and no state or event
// a step returns holds a -0, as when each step copied the whole state through JSON
let negZero = false, zeroSteps = 0, zeroFound = 0, firstZero = "";
const hasNegZero = (x: unknown): boolean => {
  if (typeof x === "number") return Object.is(x, -0);
  if (x === null || typeof x !== "object") return false;
  for (const y of Object.values(x)) if (hasNegZero(y)) return true;
  return false;
};
const step = Semantics.prototype.step;
Semantics.prototype.step = function (this: Semantics, s: State, ...rest: unknown[]) {
  if (negZero) {
    const a = rest[0] as { type: string; values?: unknown[] };
    const act = a.type === "env_send" && a.values ? { ...a, values: a.values.map((y) => (y === 0 ? -0 : y)) } : a;
    const r = step.call(this, s, ...([act, ...rest.slice(1)] as [never]));
    zeroSteps++;
    const out = r as { state?: unknown; events?: unknown };
    if (hasNegZero(out.state) || hasNegZero(out.events)) { zeroFound++; firstZero ||= `${a.type}: ${JSON.stringify(a).slice(0, 120)}`; }
    return r;
  }
  if (!shareHooks.freeze) return step.call(this, s, ...(rest as [never]));
  const before = structuredClone(s);
  const r = step.call(this, s, ...(rest as [never]));
  steps++;
  if (!isDeepStrictEqual(before, s)) { changed++; firstChange ||= JSON.stringify(before).slice(0, 300); }
  const msgs = [...s.ci.flat(), ...s.co.flat(), ...(s.cv ?? []).flat().flatMap((c) => [...c.ci, ...c.co])];
  if (msgs.some((m) => !Object.isFrozen(m) || !Object.isFrozen(m.a))) unfrozen++;
  return r;
} as typeof step;

const strip = (r: unknown) => JSON.stringify(r, (k, v) => (k === "ms" ? undefined : v));
let runs = 0;
for (const d of dirs) {
  const sf = path.join(d, "service.viz");
  if (!fs.existsSync(sf)) continue;
  const svc = fs.readFileSync(sf, "utf8");
  for (const f of fs.readdirSync(d).filter((x) => /^component.*\.viz$/.test(x)).sort()) {
    const comp = fs.readFileSync(path.join(d, f), "utf8");
    const what = `${path.relative(root, d).split(path.sep).join("/")}/${f}`;
    for (const opts of [{}, { maxStates: 500 }, { everyOrder: true }]) {
      runs++;
      let plain: string, frozen: string;
      try {
        shareHooks.freeze = false;
        plain = strip(check(svc, comp, opts));
        shareHooks.freeze = true;
        frozen = strip(check(svc, comp, opts));
      } catch (e) {
        line(false, `${what} ${JSON.stringify(opts)}: ${(e as Error).message}`);
        continue;
      } finally {
        shareHooks.freeze = false;
      }
      line(plain === frozen, `${what} ${JSON.stringify(opts)}: the same result with the shared parts frozen`);
      if (Object.keys(opts).length === 0) {
        let zeroed = "";
        try { negZero = true; zeroed = strip(check(svc, comp, opts)); }
        catch (e) { line(false, `${what}, -0 sent: ${(e as Error).message}`); }
        finally { negZero = false; }
        line(zeroed === plain, `${what}: the same result when the environment sends -0 for 0`);
      }
    }
  }
}
// a host's own component whose handler writes into its `args` (its contract forbids writes into the variables only):
// each step gives it the arguments in an array of its own, so the queued message of the step's input is unchanged
{
  const svc = `contract C { message A(x: int[0..1], y: int[0..2])  message B(x: int[0..1])  queue 2  protocol { initial S  S ? A -> T  T ! B -> S } }
service X { provides p: C }`;
  const model = buildModel(parse(svc, "service"), parse(`component W for X { var n: int[0..2]  on p?A(x, y) { n = y  send p!B(x) } }`, "component"));
  const dsl = new DslComponent(model.component!, model.service);
  const host: ComponentImpl = {
    variables: () => dsl.variables(), declaration: () => dsl.declaration(), init: () => dsl.init(),
    hasHandler: (p, m) => dsl.hasHandler(p, m),
    run: (v, p, m, a, c, ctx) => { (a as unknown[]).reverse(); return dsl.run(v, p, m, [...a].reverse(), c, ctx); },
  };
  for (const freeze of [false, true]) {
    const before = changed;
    shareHooks.freeze = freeze;
    try {
      const r = exploreKeyed(model.service, host, {}), b = exploreKeyed(model.service, dsl, {});
      line(strip(r) === strip(b), `a host that reverses its args${freeze ? ", frozen" : ""}: the same result as the component (${r.result}, ${r.states} states)`);
    } catch (e) { line(false, `a host that reverses its args${freeze ? ", frozen" : ""}: ${(e as Error).message}`); }
    finally { shareHooks.freeze = false; }
    line(changed === before, `a host that reverses its args${freeze ? ", frozen" : ""}: no step changed its input`);
  }
}
// -0 in a message (Runtime.receive takes it for an integer field): the handler and the receive event get 0, as
// when each step copied the whole state; also beside a time field, whose arguments are built field by field
for (const timed of [false, true]) {
  const fields = timed ? "x: int[-1..1], t: time[0ms..1ms]" : "x: int[-1..1]";
  const svc = `contract C { message A(${fields})  message B(x: int[-1..1])  queue 1  protocol { initial S  S ? A -> T  T ! B -> S } }
service X { provides p: C${timed ? "  time { timer lag 10ms }" : ""} }`;
  const model = buildModel(parse(svc, "service"), parse(`component W for X { on p?A(${timed ? "x, t" : "x"}) { send p!B(x) } }`, "component"));
  const dsl = new DslComponent(model.component!, model.service);
  const got: unknown[] = [];
  const host: ComponentImpl = {
    variables: () => dsl.variables(), declaration: () => dsl.declaration(), init: () => dsl.init(),
    hasHandler: (p, m) => dsl.hasHandler(p, m), run: (v, p, m, a, c, ctx) => { got.push(a[0]); return dsl.run(v, p, m, a, c, ctx); },
  };
  const sem = new Semantics(model.service, host);
  const i0 = sem.initial();
  const s0 = (i0.k === "ok" ? i0.state : null) as State;
  const s1 = sem.step(s0, { type: "env_send", port: "p", msg: "A", values: timed ? [-0, null] : [-0] } as Action);
  const r = s1.k === "ok" ? sem.step(s1.state, { type: "deliver", port: "p", ...(timed ? { times: [0] } : {}) } as Action) : s1;
  const ev = r.k === "ok" ? r.events.find((e) => e.dir === "?") : undefined;
  line(r.k === "ok" && got.length === 1 && Object.is(got[0], 0) && !!ev && Object.is(ev.values[0], 0),
    `-0 in a message${timed ? " with a time field" : ""}: the handler and the receive event get 0 (${r.k}; ${got.map((x) => Object.is(x, -0) ? "-0" : String(x)).join()}; event ${ev ? (Object.is(ev.values[0], -0) ? "-0" : String(ev.values[0])) : "none"})`);
}
// an initial value of -0: the variable and what the handler sends are 0, as when each step copied the whole state
{
  const svc = `contract C { message A  message B(x: int[-1..1])  queue 1  protocol { initial S  S ? A -> T  T ! B -> S } }
service X { provides p: C }`;
  const model = buildModel(parse(svc, "service"), parse(`component W for X { var x: int[-1..1] = -0  on p?A { send p!B(x) } }`, "component"));
  const sem = new Semantics(model.service, new DslComponent(model.component!, model.service));
  const i0 = sem.initial();
  const s0 = (i0.k === "ok" ? i0.state : null) as State;
  const s1 = sem.step(s0, { type: "env_send", port: "p", msg: "A", values: [] });
  const r = s1.k === "ok" ? sem.step(s1.state, { type: "deliver", port: "p" }) : s1;
  const ev = r.k === "ok" ? r.events.find((e) => e.dir === "!") : undefined;
  const v = r.k === "ok" ? (r.state.v as Record<string, unknown>).x : undefined;
  const show = (y: unknown) => (Object.is(y, -0) ? "-0" : String(y));
  line(Object.is((s0.v as Record<string, unknown>).x, 0) && Object.is(v, 0) && !!ev && Object.is(ev.values[0], 0),
    `an initial value of -0: the variable and the value sent are 0 (initial ${show((s0.v as Record<string, unknown>).x)}, after ${show(v)}, sent ${ev ? show(ev.values[0]) : "none"})`);
}
// PO17 (V6): a host that answers an external call with -0 (a function of answers, as the runtime and viz run give,
// and a list, as the checker gives): the answer returned, the call recorded, the memo of a pure external and the
// state are 0, as the generated path's copy makes them
{
  const svc = `contract C { message A  message B(x: int[0..1])  queue 1  protocol { initial S  S ? A -> T  T ! B -> S } }
service X { provides p: C  external pure ok(x: int[0..1]): bool  external other(x: int[0..1]): bool }`;
  const model = buildModel(parse(svc, "service"), parse(`component W for X { var y: int[0..1] = 0  on p?A { if ok(0) { y = 1 }  if other(1) { y = 1 }  send p!B(y) } }`, "component"));
  const dsl = new DslComponent(model.component!, model.service);
  const seen: unknown[] = [];
  const host: ComponentImpl = {
    variables: () => dsl.variables(), declaration: () => dsl.declaration(), init: () => dsl.init(), hasHandler: (p, m) => dsl.hasHandler(p, m),
    run: (v, p, m, a, c, ctx) => dsl.run(v, p, m, a, (n, xs, at) => { const r = c(n, xs, at); seen.push(r); return r; }, ctx),
  };
  const negZero = (x: unknown): boolean => Object.is(x, -0) || (typeof x === "object" && x !== null && Object.values(x).some(negZero));
  const sem = new Semantics(model.service, host);
  const i0 = sem.initial();
  const s0 = (i0.k === "ok" ? i0.state : null) as State;
  const s1 = sem.step(s0, { type: "env_send", port: "p", msg: "A", values: [] });
  for (const [how, answers] of [["a function", () => -0 as unknown as boolean], ["a list", [-0, -0] as unknown as boolean[]]] as const) {
    seen.length = 0;
    const r = s1.k === "ok" ? sem.step(s1.state, { type: "deliver", port: "p" }, answers) : s1;
    const ok = r.k === "ok" && seen.length === 2 && seen.every((x) => Object.is(x, 0)) && !negZero(r.state) && !negZero(r.events) && !negZero(r.calls);
    line(ok, `an external answered with -0 (${how}): the handler, the calls, the memo, the state and the events see 0 (${r.k}; answers ${seen.map((x) => (Object.is(x, -0) ? "-0" : String(x))).join()}; state ${r.k === "ok" && negZero(r.state) ? "holds -0" : "clean"}; calls ${r.k === "ok" && negZero(r.calls) ? "hold -0" : "clean"})`);
  }
}
line(runs > 100, `the corpus: ${runs} runs`);
line(zeroSteps > 10_000 && zeroFound === 0, `-0 sent for every 0 over the corpus: no state or event of a step holds -0 (${zeroFound} of ${zeroSteps} steps${firstZero ? `; first: ${firstZero}` : ""})`);
line(steps > 10_000, `the frozen runs went through Semantics.step (${steps} steps)`);
line(changed === 0, `no step changed its input (${changed} of ${steps}${firstChange ? `; the first: ${firstChange}` : ""})`);
line(unfrozen === 0, `the messages of every step's input were frozen (${unfrozen} of ${steps} were not)`);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
