// Item 11, structural sharing (src/run/step.ts, `share`): a step copies only the containers the semantics writes in
// place, and shares the rest with its input (the messages, the records of `dedup`, and with the interpreter's own
// component the variables). That rests on one invariant: nothing writes into a shared part. Here every program of the
// corpus (examples/, test/conformance/cases/, test/exactness/, every component file) runs through `check` with the
// default budget, with a budget of 500 states and with every order:
// - once as it is, and once with `shareHooks.freeze` on (the shared parts of each step's input are frozen first, so
//   a write into one throws): the two results are the same, byte for byte;
// - in the frozen run, each copy of a state and of a conversation that `share` makes by a literal is compared with the one
//   made key by key, and the two are counted apart;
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
import { Action, Conv, Msg, NEW_TEXTS_PAIRWISE, Semantics, State, apart, newTexts, shareHooks } from "../src/run/step.js";
import { eachMutant } from "./mutant.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else { failed++; console.log(`  FAIL ${what}`); } };
const root = fileURLToPath(new URL("../../../", import.meta.url));
const dirs = ["examples", "test/conformance/cases", "test/exactness"].flatMap((d) => fs.readdirSync(path.join(root, d)).sort().map((x) => path.join(root, d, x)));

// `share` on states written by hand: a plain one, and one with each optional part of a state and of a conversation. Its
// copy has the keys and the values of a plain copy through JSON, in the same order (the plain ones are copied by a literal,
// so an optional part that its condition forgets would be lost here). What is wrong with a copy, or ""
const wrongCopy = (copy: typeof shareHooks.copy): string => {
  const m: Msg = { m: "A", a: ["#1", 2] };
  const c = { k: "#1", o: 1, mv: "S", ev: "T", ci: [m], co: [m, m], last: m };
  const s = { v: { n: 1 }, mv: ["S"], ev: ["T"], ci: [[m]], co: [[]], last: [m], fb: [1], mon: [0, ["#1"]], goal: [2] };
  // (each optional key of State and of Conv: a key added to either and not to these does not compile)
  const parts: Required<Omit<State, keyof typeof s>> = {
    cv: [[c as Conv]], ik: "#1", dd: [{ p: 0, k: "#1", id: 1, r: [m] }], uk: [["#1"]], fg: ["x"], px: [["f"]] as unknown as Required<State>["px"], now: 3, tm: [null, 1], tc: [[2]],
    dk: { t: [1], h: [null], ta: [null] }, tl: { h: [1], r: [2] },
  };
  const own: Required<Omit<Conv, keyof typeof c>> = { te: 4, rd: m, nk: 2 };
  const states: [string, unknown][] = [["a plain state", s], ["a keyed state", { ...s, cv: [[c, c]] }],
    ["a keyed state with a conversation that is not open", { ...s, cv: [[{ ...c, o: 0, k: "#2", mv: "T", ev: "S", ci: [], last: null }, c], []] }]];
  for (const [k, x] of Object.entries(parts)) states.push([k, { ...s, [k]: x }], [`${k}, keyed`, { ...s, cv: [[c]], [k]: x }]);
  for (const [k, x] of [...Object.entries(own), ["te", null] as const]) states.push([`a conversation with ${k} ${x === null ? "null" : ""}`, { ...s, cv: [[{ ...c, [k]: x }, c]] }]);
  // a key that a checker adds (`pos` of E4), and the order of a stored text
  const sorted = (x: object) => Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)));
  states.push(["a state with a key of a checker", { ...s, pos: "$n0" }], ["a keyed state with a key of a checker", { ...s, cv: [[c]], pos: "$n0" }]);
  states.push(["a state in the order of its text", sorted(s)], ["a keyed state in the order of its text", sorted({ ...s, cv: [[sorted(c)]] })]);
  states.push(["a conversation with a key more", { ...s, cv: [[{ ...c, zz: 1 }]] }]);
  for (const [what, x] of states) for (const ownVars of [false, true]) {
    const want = JSON.stringify(x), got = JSON.stringify(copy(x as State, ownVars));
    if (got !== want) return `the copy of ${what}${ownVars ? ", its variables shared" : ""}: ${got} for ${want}`;
  }
  return "";
};
line(wrongCopy(shareHooks.copy) === "", wrongCopy(shareHooks.copy));
/** the same copies with the self-check on, which stops at a literal that is not the copy key by key */
const checked = (hooks: typeof shareHooks): string => {
  hooks.freeze = true;
  try { return wrongCopy(hooks.copy); } catch (e) { return (e as Error).message; } finally { hooks.freeze = false; }
};
line(checked(shareHooks) === "", `the copies by hand, with the self-check: ${checked(shareHooks)}`);
{
  // a key with the value undefined, which a literal would keep: the self-check stops at it
  const c = { k: undefined, o: 0, mv: "S", ev: "T", ci: [], co: [], last: null }, s = { v: {}, mv: [], ev: [], ci: [], co: [], last: [], fb: [], mon: [], goal: [], cv: [[c]] };
  let said = "";
  shareHooks.freeze = true;
  try { shareHooks.copy(s as unknown as State, true); } catch (e) { said = (e as Error).message; } finally { shareHooks.freeze = false; }
  line(said.includes("is not the copy key by key"), `the self-check stops at a key with the value undefined: ${said || "it does not"}`);
}
await eachMutant([
  { name: "every copied conversation is open", file: "run/step.ts", from: "const o: Conv = { k: c.k, o: c.o,", to: "const o: Conv = { k: c.k, o: 1," },
  { name: "a copied conversation has the last message of none", file: "run/step.ts", from: "co: queue(c.co), last: c.last };", to: "co: queue(c.co), last: null };" },
  { name: "the literal of a state exchanges two parts", file: "run/step.ts", from: "ev = prims(s.ev) as string[], ci", to: "ev = prims(s.mv) as string[], ci" },
  { name: "every state is a plain one", file: "run/step.ts", from: "  if (ks.length !== n) return false;", to: "  if (ks.length < n) return false;" },
], async (m, _check, load) => {
  const { shareHooks: hooks } = (await load("run/step.ts")) as { shareHooks: typeof shareHooks };
  const [plain, frozen] = [wrongCopy(hooks.copy), checked(hooks)];
  line(plain !== "" && frozen.startsWith("internal error: the copy of a state by its literal"), `mutation "${m.name}": ${plain ? `the self-check says: ${frozen || "nothing"}` : "not caught"}`);
}, false, false);
shareHooks.compared = { states: 0, conversations: 0 };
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
// item 11 (docs/design/item11-target.md, 2.2): `newTexts` lists the indexes a set of the texts seen so far lists, on
// random queues of messages built as the semantics builds them and as a host's component may fill them: the same
// names and values often (so that texts repeat), keys in other orders, undefined and missing keys, -0, NaN,
// infinities, nested arrays and objects, a Date, a toJSON. Short queues take the comparison pair by pair; queues
// about the bound `NEW_TEXTS_PAIRWISE` (both sides of it) and longer ones the set of texts.
{
  let seed = 0x7e475;
  const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  const vals: unknown[] = ["#1", "#2", "x", "", 0, -0, 1, 2.5, true, false, null, undefined, NaN, Infinity, [1], [], { a: 1 }, new Date(0), { toJSON: () => "#1" }];
  const arg = () => (rnd() < 0.8 ? pick(vals.slice(0, 11)) : pick(vals));
  const msg = (): Msg => {
    const m: Record<string, unknown> = {};
    const keys = rnd() < 0.85 ? ["m", "a", "d", "id"] : pick([["a", "m", "d", "id"], ["m", "id", "a", "d"], ["m", "a"], ["id", "m", "a"]]);
    for (const k of keys) {
      if (k === "m") m.m = pick(["A", "B"]);
      else if (k === "a") m.a = Array.from({ length: Math.floor(rnd() * 3) }, arg);
      else if (k === "d") { if (rnd() < 0.3) m.d = 1; else if (rnd() < 0.1) m.d = undefined; }
      else if (rnd() < 0.3) m.id = pick([1, 2, -0, 0]); else if (rnd() < 0.05) m.id = undefined;
    }
    return m as unknown as Msg;
  };
  let queues = 0, wrong = 0, wrongApart = 0, firstWrong = "";
  const B = NEW_TEXTS_PAIRWISE, lengths = [B - 1, B, B + 1, B + 2, 2 * B];
  let longQueues = 0;
  for (let i = 0; i < 22500; i++) {
    const long = i >= 20000;
    const qu = Array.from({ length: long ? lengths[i % lengths.length] : Math.floor(rnd() * 6) }, msg);
    if (qu.length > B) longQueues++;
    const want: number[] = [];
    if (qu.length) {
      const seen = new Set([JSON.stringify(qu[0])]);
      for (let k = 1; k < qu.length; k++) { const t = JSON.stringify(qu[k]); if (!seen.has(t)) { seen.add(t); want.push(k); } }
    }
    const got: number[] = [];
    newTexts(qu, (k) => got.push(k));
    queues++;
    // `apart`, of a queue in order: an index left out is one whose take leaves the queue that the take before it leaves, and no other is
    // left out; with `head`, index 1 is there too
    const texts = qu.map((m) => JSON.stringify(m)), left = (k: number) => JSON.stringify(texts.filter((_t, j) => j !== k));
    const all = texts.map((_t, k) => k).slice(1), one: number[] = [], two: number[] = [];
    apart(qu, false, (k) => one.push(k));
    apart(qu, true, (k) => two.push(k));
    if (JSON.stringify(one) !== JSON.stringify(all.filter((k) => left(k) !== left(k - 1))) || JSON.stringify(two) !== JSON.stringify(all.filter((k) => k === 1 || left(k) !== left(k - 1)))) wrongApart++;
    if (JSON.stringify(got) !== JSON.stringify(want)) { wrong++; firstWrong ||= `${JSON.stringify(qu)}: ${JSON.stringify(got)} for ${JSON.stringify(want)}`; }
  }
  line(wrong === 0 && longQueues === 1500, `newTexts lists what a set of texts lists, on ${queues} random queues, ${longQueues} longer than ${B} (${wrong} differ${firstWrong ? `; the first: ${firstWrong}` : ""})`);
  line(wrongApart === 0, `apart leaves out the takes that leave the queue of the take before, and no other, on the same queues (${wrongApart} differ)`);
}

line(runs > 100, `the corpus: ${runs} runs`);
line(zeroSteps > 10_000 && zeroFound === 0, `-0 sent for every 0 over the corpus: no state or event of a step holds -0 (${zeroFound} of ${zeroSteps} steps${firstZero ? `; first: ${firstZero}` : ""})`);
line(steps > 10_000, `the frozen runs went through Semantics.step (${steps} steps)`);
for (const [what, n] of Object.entries(shareHooks.compared)) line(n > 10_000, `the copy by literals was compared with the copy key by key, the order of the keys included (${n} ${what})`);
line(changed === 0, `no step changed its input (${changed} of ${steps}${firstChange ? `; the first: ${firstChange}` : ""})`);
line(unfrozen === 0, `the messages of every step's input were frozen (${unfrozen} of ${steps} were not)`);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
