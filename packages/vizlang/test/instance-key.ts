// One instance for each key (docs/design/item9-proof.md 3.12, Lemma I of 6.14), in process, in the durable runtime and over
// both HTTP adapters: a name with no instance whose key is another instance's is refused, and nothing is run, made or
// recorded for it; which name has the key at a race, after a crash and once an instance is removed; `instanceKey` asked once;
// the pairs that an older version stored; and what does not change, by the bytes of a store that the version before
// this rule wrote. Each point has a mutation that fails its gate.
//   npx tsx test/instance-key.ts
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import type * as DurableT from "../src/runtime/durable/index.js";
import * as durable from "../src/runtime/durable/index.js";
import type * as HttpT from "../src/runtime/http-store.js";
import * as httpOf from "../src/runtime/http-store.js";
import type * as RuntimeT from "../src/runtime/index.js";
import * as runtime from "../src/runtime/index.js";
import { check } from "../src/check/oracle.js";
import { canonical } from "../src/runtime/store/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { newStore, onEngine } from "./engine-store.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-instance-key-"));
const json = (x: unknown) => JSON.stringify(x);
const must = (ok: boolean, what: string) => { if (!ok) throw new Error(what); };
const TAKEN = "runtime.instance_key_taken";

// one Ok for each key: proved of the component, whose instance has one conversation, of its own key
const SERVICE = `type Id = opaque
contract K { key c: Id  message Go(n: int[0..3])  message Ok  protocol { initial I  I ? Go -> I  I ! Ok -> I } }
service S { provides cli: K  external ok(n: int[0..3]): bool  property once: at_most 1 cli!Ok }`;
const COMP = "component X for S per id: Id { var done: bool = false  on cli?Go(n) { if ok(n) and not done { done = true  send cli!Ok } } }";
// the same with a clock, a sender, and a read
const TIMED = SERVICE.replace(" property", " time { timer lag 0ms }  property");
const ROLED = SERVICE.replace("service S { provides cli: K", "type Role = enum { A, B }\nservice S { provides cli: K from Role  allow { cli?Go by A  cli@N by A }").replace("protocol {", "read N: int[0..3]  protocol {");
const ROLEDCOMP = COMP.replace("on cli?Go(n) {", "read N = 0  on cli?Go(n) from who {");
// a sender of messages, for the refusal of its unit; its peer is the first program (the port has one name on both sides)
const TELLER = "contract C { message Do  protocol { initial I  I ? Do -> I } }\ntype Id = opaque\ncontract K { key c: Id  message Go(n: int[0..3])  message Ok  protocol { initial I  I ? Go -> I  I ! Ok -> I } }\nservice S { provides top: C  requires cli: K max 3 }";
const TELLERCOMP = "component X for S { var k: Id  on top?Do { k = new  send cli[k]!Go(1) } }";
// a component that reads a counter, whose hook the runtime calls before the instance is made
const LINED = SERVICE.replace("type Id", "type H = timeline\ntype Id"), LINEDCOMP = COMP.replace("var done", "var h: H  var done").replace("on cli?Go(n) {", "on cli?Go(n) { h = now(H) ");
// two messages on one queue, and an answer that the peer can give only after the first
const TWOS = "contract C { message Do  protocol { initial I  I ? Do -> I } }\ncontract P { message A  message B  message X  protocol { initial I  I ! A -> J  J ! B -> K  J ? X -> J  K ? X -> K } }\nservice S { provides top: C  provides out: P }";
const TWOSCOMP = "component X for S { on top?Do { send out!A  send out!B }  on out?X { } }";
const BOTH = "contract C { message Do  protocol { initial I  I ? Do -> I } }\ncontract P { message A  protocol { initial I  I ! A -> I } }\nservice S { provides top: C  provides l: P  provides r: P }", BOTHCOMP = "component X for S { on top?Do { send l!A  send r!A } }";
const PLAIN = "contract C { message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> D } }\nservice S { provides cli: C }", PLAINCOMP = "component X for S { on cli?Go { send cli!Ok } }";
let made = 0;
const gen = (svc: string, comp: string) => loadGenerated(load(svc, comp), tmp, `m${++made}`);
const one = await gen(SERVICE, COMP), timed = await gen(TIMED, COMP), roled = await gen(ROLED, ROLEDCOMP), teller = await gen(TELLER, TELLERCOMP), plain = await gen(PLAIN, PLAINCOMP), lined = await gen(LINED, LINEDCOMP), both = await gen(BOTH, BOTHCOMP), twos = await gen(TWOS, TWOSCOMP);
{
  const r = check(SERVICE, COMP) as { verdict?: string };
  line(json(r).includes("\"proved\"") || r.verdict === "ok", `the checker proves one Ok for each key (${json(r).slice(0, 120)})`);
}

// ---------------------------------------------------------------- in process

type Mod = { R: typeof RuntimeT; H: typeof HttpT; D: typeof DurableT };
interface Thrown { code?: string; message: string; name: string }
const thrown = (f: () => unknown): Thrown | null => { try { f(); return null; } catch (e) { return e as Thrown; } };
interface Host { oks: string[]; asked: string[]; ran: string[] }
/** a runtime of `g`, what it sent (each settled), and what it asked of its host */
function made1(R: typeof RuntimeT, g: RuntimeT.Generated, more: Partial<RuntimeT.RuntimeOptions> & { key?: (e: string) => string } = {}): { rt: RuntimeT.Runtime; h: Host } {
  const h: Host = { oks: [], asked: [], ran: [] }, { key, ...rest } = more;
  const rt = new R.Runtime(g, { externals: { ok: () => { h.ran.push("ok"); return true; } }, clock: () => 0, instanceKey: (e) => { h.asked.push(e); return key ? key(e) : e.startsWith("#") ? e : `#${e}`; }, output: (o) => { h.oks.push(o.entity); }, ...rest });
  return { rt, h };
}
const go = (rt: RuntimeT.Runtime, e: string) => thrown(() => rt.receive(e, "cli", "Go", [1]));

function inProcess({ R }: Mod) {
  // the guarantee: one Ok for the key `#a`, whatever the names (two before this rule)
  const { rt, h } = made1(R, one);
  must(go(rt, "a") === null, "the first name is refused");
  const was = json([rt.exportInstance("a"), h.oks]);
  h.ran.length = 0;
  const x = go(rt, "#a");
  must(h.oks.length === 1, `the key '#a' has ${h.oks.length} Ok, and at_most 1 is proved for each key`);
  must(x?.code === TAKEN, `a second name of a key gives ${x?.message ?? "an answer"}`);
  must(x!.message.includes("'#a'") && !x!.message.includes("'a'"), `the refusal names the other entity: ${x!.message}`);
  must(json([rt.exportInstance("a"), h.oks]) === was && rt.exportInstance("#a") === null && !h.ran.length, "the refusal ran, sent or made something");
  // every entry on the name: and none on the name that has the instance, whose key is not asked again
  for (const [what, f] of [["a tick", () => rt.tick("#a")], ["a snapshot", () => rt.snapshot("#a")]] as const) must(thrown(f)?.code === TAKEN, `${what} of a second name is taken`);
  h.asked.length = 0;
  rt.tick("a"); rt.snapshot("a"); go(rt, "a");
  must(!h.asked.length, `the key of a name with an instance is asked for: ${h.asked.join()}`);
  must(go(rt, "b") === null, "a name of another key is refused");
  const tm = made1(R, timed).rt;
  go(tm, "a");
  for (const [what, f] of [["a timer", () => tm.fire("#a", "T", 1)], ["a timeout", () => tm.timeout("#a", "cli", "Ok", 1)]] as const) must(thrown(f)?.code === TAKEN && tm.exportInstance("#a") === null, `${what} of a second name gives ${thrown(f)?.message ?? "an answer"}`);
  const rd = made1(R, roled), A = { sender: "A" };
  rd.rt.receive("a", "cli", "Go", [1], A);
  must(thrown(() => rd.rt.read("#a", "cli", "N", [], A))?.code === TAKEN && rd.rt.read("a", "cli", "N", [], A) === 0, "a read of a second name is taken");
  must(rd.rt.read("c", "cli", "N", [], A) === 0 && thrown(() => rd.rt.receive("#c", "cli", "Go", [1], A)) === null, "a read of a name with no instance takes its key");
  must(thrown(() => rd.rt.read("a", "cli", "N", [], { sender: "B" }))?.code === "runtime.sender_refused" && thrown(() => rd.rt.receive("#a", "cli", "Go", [1], { sender: "B" }))?.code === "runtime.sender_refused", "the key is looked up before the sender is allowed");
  // an instance that ended has its key still; one the host removes frees it
  const kept = rt.exportInstance("a");
  rt.importInstance("a", null);
  must(go(rt, "#a") === null && go(rt, "a")?.code === TAKEN, "the key of an instance that the host removed is not free, or has two names");
  // a pair, put there by the host: both go on, told once, and a third name is refused
  const said: string[] = [], err = console.error;
  console.error = (s: unknown) => { said.push(String(s)); };
  try { rt.importInstance("a", kept); rt.importInstance("a", kept); rt.importInstance("b", rt.exportInstance("b")); } finally { console.error = err; }
  must(said.length === 1 && said[0].includes("'#a' and 'a'"), `a pair is told as ${json(said)}`);
  must(thrown(() => rt.tick("a")) === null && thrown(() => rt.tick("#a")) === null, "an instance of a pair does not go on");
  // (a client chooses the names: none of them acts on the operator's terminal)
  const esc = made1(R, one, { key: (e) => (e.startsWith("a") ? "#e" : e) }).rt, told: string[] = [];
  go(esc, "a\u001b[2J");
  const its = esc.exportInstance("a\u001b[2J");
  console.error = (s: unknown) => { told.push(String(s)); };
  try { esc.importInstance("a\u009b", its); } finally { console.error = err; }
  must(told.length === 1 && !/[\u0000-\u001f\u007f-\u009f]/.test(told[0]!) && told[0]!.includes("a\\u001b[2J"), `a pair with control characters is told as ${json(told)}`);
  // data of another shape makes no instance, and takes no key
  const odd = made1(R, one).rt;
  for (const more of [{ inflight: 5 }, { seen: 5 }, { due: 5 }, { gen: 5 }]) must(thrown(() => odd.importInstance("a", { ...kept, ...more } as never)) !== null && odd.exportInstance("a") === null, `an instance with ${json(more)} is imported`);
  must(go(odd, "#a") === null, "an import that threw has the key");
  // an import that changes the key of an instance frees the one it had
  const moved = made1(R, one, { key: (e) => (e === "x" ? "#k1" : e === "y" ? "#k2" : e) }).rt;
  go(moved, "x"); go(moved, "y");
  const k2 = moved.exportInstance("y");
  moved.importInstance("y", null); moved.importInstance("x", k2);
  must(go(moved, "#k1") === null && go(moved, "#k2")?.code === TAKEN, "an import that changes an instance's key frees the new one, or keeps the old");
  // (removing one of the two frees nothing)
  rt.importInstance("a", null);
  must(go(rt, "a")?.code === TAKEN, "one of a pair removed frees the key of the other");
}

async function races({ R }: Mod) {
  // from inside `instanceKey`: before the test, so the one it lets in has the key
  let inner: Thrown | null | undefined;
  const a = made1(R, one, { key: (e) => { if (e === "a") inner = go(a.rt, "#a"); return e.startsWith("#") ? e : `#${e}`; } });
  must(go(a.rt, "a")?.code === TAKEN && inner === null && json(a.h.oks) === '["#a"]', `an entry from inside instanceKey: ${json([inner, a.h.oks])}`);
  // from inside the step, and from inside the clock: after the claim
  for (const at of ["external", "clock"] as const) {
    let x: Thrown | null | undefined;
    const b = made1(R, timed, { externals: { ok: () => { if (at === "external") x ??= go(b.rt, "#a"); return true; } }, clock: () => { if (at === "clock" && x === undefined) { x = null; x = go(b.rt, "#a"); } return 0; } });
    must(go(b.rt, "a") === null && (x as Thrown | null)?.code === TAKEN && json(b.h.oks) === '["a"]', `an entry from inside the ${at}: ${json([x, b.h.oks])}`);
  }
  // an entry cut before its instance is made takes no key: the clock, or `instanceKey`, throws
  let down = true;
  const c = made1(R, timed, { clock: () => { if (down) throw new Error("clock down"); return 0; } });
  must(go(c.rt, "a")?.message.includes("clock down") === true, "a clock that throws is not told");
  down = false;
  must(go(c.rt, "#a") === null, "an entry that its clock cut has the key");
  const d = made1(R, one, { key: (e) => { if (e === "a") throw new Error("no key"); return "#a"; } });
  must(go(d.rt, "a")?.message.includes("no key") === true && go(d.rt, "#a") === null, "an instanceKey that throws takes a key, or its error is lost");
  // one that changes its answer: the key of an instance is the one it was made with
  let n = 0;
  const e = made1(R, one, { key: () => `#k${++n}` });
  must(go(e.rt, "a") === null && go(e.rt, "a") === null && n === 1 && go(e.rt, "b") === null && (n = 0) === 0 && go(e.rt, "c")?.code === TAKEN, "an instanceKey that changes its answer");
  // a clock that enters the runtime on the same name, and then throws or not: a key is free only when no instance has it
  for (const how of ["a snapshot", "a timer", "a timeout"] as const) {
    let k = 0;
    const f = made1(R, timed, { clock: () => { if (k++ === 0) { if (how === "a snapshot") f.rt.snapshot("a"); else if (how === "a timer") f.rt.fire("a", "T", 7); else f.rt.timeout("a", "cli", "Ok", 7); throw new Error("clock"); } return 0; } });
    must(go(f.rt, "a")?.message.includes("clock") === true, "a clock that throws is not told");
    const second = go(f.rt, "#a"), first = go(f.rt, "a");
    must((second?.code === TAKEN) !== (first?.code === TAKEN) && f.h.oks.length === 1, `${how} from a clock that then throws: ${f.h.oks.length} Ok for one key`);
  }
  // the inner entry is the one that its clock cuts, and the outer goes on: its claim stands meanwhile
  {
    let k = 0, other: Thrown | null | undefined;
    const f = made1(R, timed, { clock: () => { const at = ++k; if (at === 1) { thrown(() => f.rt.snapshot("a")); other = go(f.rt, "#a"); } if (at === 2) throw new Error("clock"); return 0; } });
    must(go(f.rt, "a") === null && (other as Thrown | null)?.code === TAKEN && json(f.h.oks) === '["a"]', `an inner entry that the clock cut frees the claim of the outer: ${json([(other as Thrown | null | undefined)?.code, f.h.oks, k])}`);
  }
  // an inner entry that is given another key makes the instance: the name has that one, and the outer's is free
  {
    let k = 0, n2 = 0;
    const f = made1(R, timed, { key: (e) => (e === "a" ? `#k${++n2}` : e), clock: () => { if (k++ === 0) f.rt.snapshot("a"); return 0; } });
    must(go(f.rt, "a") === null && f.rt.exportInstance("a")?.state.ik === "#k2" && go(f.rt, "#k2")?.code === TAKEN && go(f.rt, "#k1") === null, `an instance made from the clock with another key: ${json(f.rt.exportInstance("a")?.state.ik)}`);
  }
  // an inner entry makes the instance, and the host removes it and gives its key to another name: the outer is refused
  {
    let k = 0, other: Thrown | null | undefined;
    const f = made1(R, timed, { clock: () => { if (k++ === 0) { f.rt.snapshot("a"); f.rt.importInstance("a", null); other = go(f.rt, "#a"); } return 0; } });
    const x = thrown(() => f.rt.snapshot("a")), later = go(f.rt, "a");
    must(other === null && x?.code === TAKEN && later?.code === TAKEN && f.rt.exportInstance("a") === null && json(f.h.oks) === '["#a"]', `a key freed from the clock of an entry that was making its instance: ${json([x?.code, later?.code, f.h.oks])}`);
  }
  // (and given to nobody, it is the outer's again)
  {
    let k = 0;
    const f = made1(R, timed, { clock: () => { if (k++ === 0) { f.rt.snapshot("a"); f.rt.importInstance("a", null); } return 0; } });
    f.rt.snapshot("a");
    must(go(f.rt, "#a")?.code === TAKEN && go(f.rt, "a") === null, "an instance made after its key was freed has not its key");
  }
  // check 6a twice in one turn: the key is asked for once
  {
    let n4 = 0;
    const f = made1(R, one, { key: () => `#k${++n4}` }), said = [f.rt.ownConversation("a", "cli"), f.rt.ownConversation("a", "cli")];
    must(go(f.rt, "a") === null && json(said) === '["#k1","#k1"]' && f.rt.exportInstance("a")?.state.ik === "#k1" && n4 === 1, `two questions in one turn give ${json(said)}, and the instance's key is ${json(f.rt.exportInstance("a")?.state.ik)}`);
  }
  // the key that check 6a asked for is the one of the instance made in its turn, whatever the host enters meanwhile, and of no later one
  {
    let n3 = 0;
    const asked: string[] = [], g = made1(R, lined, { counters: { H: () => { if (!asked.includes("status")) g.rt.snapshot("status"); return 0; } }, instanceKey: (e) => { asked.push(e); return `#${e}${++n3}`; } });
    const said = g.rt.ownConversation("a", "cli");
    must(go(g.rt, "a") === null && said === "#a1" && g.rt.exportInstance("a")?.state.ik === "#a1" && json(asked) === '["a","status"]', `the key compared is ${json(said)}, and the instance's ${json(g.rt.exportInstance("a")?.state.ik)}, asked for ${asked.join()}`);
    let key = "#old";
    const h = made1(R, one, { key: () => key });
    h.rt.ownConversation("x", "cli");
    await Promise.resolve();
    key = "#new";
    must(go(h.rt, "x") === null && h.rt.exportInstance("x")?.state.ik === "#new", "the key asked for in one turn is used in a later one");
  }
}

// ---------------------------------------------------------------- the durable runtime

const bytes = (st: StoreT.Store) => json(st.list().map((x) => { const s = st.read(x); return [x, canonical(s.state as never), [...s.records].map(([k, r]) => [k, canonical(r as never)])]; }));
interface DHost extends Host { notices: string[]; units: DurableT.HandOff[] }
/** a run of `g` on `st`; the units it hands are taken at once */
function run(D: typeof DurableT, g: RuntimeT.Generated, st: StoreT.Store, generation: number, more: Partial<DurableT.DurableOptions> = {}): { dr: DurableT.DurableRuntime; h: DHost } {
  const h: DHost = { oks: [], asked: [], ran: [], notices: [], units: [] };
  const dr = new D.DurableRuntime(g, { store: st, generation, clock: () => 0, externals: { ok: () => { h.ran.push("ok"); return true; } }, instanceKey: (e) => { h.asked.push(e); return e.startsWith("#") ? e : `#${e}`; },
    transport: (u) => { h.units.push(u); h.oks.push(u.entity); u.done("taken"); }, onNotice: (n) => { h.notices.push(n); }, onBreach: () => {}, ...more });
  dr.start();
  return { dr, h };
}
const goD = (dr: DurableT.DurableRuntime, e: string, id = `${e}1`) => thrown(() => dr.receive(e, "cli", "Go", [1], { id }));
/** the names of the store that have an instance */
const names = (st: StoreT.Store) => json(st.list().filter((x) => /ik\\?":/.test(json(st.read(x).state))));

function stored({ D }: Mod) {
  const st = newStore(), { dr, h } = run(D, one, st, 1);
  must(goD(dr, "a") === null, "the first name is refused");
  const was = bytes(st), mems = () => (dr as unknown as { mems: Map<string, unknown> }).mems.size, m0 = mems();
  h.ran.length = 0;
  const got = ["n1", "a1"].map((id) => goD(dr, "#a", id)?.code);
  must(h.oks.length === 1, `the key '#a' has ${h.oks.length} Ok, and at_most 1 is proved for each key`);
  must(got.every((c) => c === TAKEN), `a second name of a key gives ${got.join()}`);
  must(mems() === m0, `the refusals leave ${mems() - m0} entries in the memory of the run`);
  must(thrown(() => dr.receiveUnit("#a", "cli", [{ msg: "Go", values: [1], id: "u" }]))?.code === TAKEN && thrown(() => dr.tick("#a"))?.code === TAKEN, "a unit or a tick of a second name is taken");
  must(mems() === m0, `a refused tick leaves ${mems() - m0} entries in the memory of the run`);
  h.asked.length = 0;
  must(thrown(() => dr.snapshot("#a"))?.code === TAKEN && json(h.asked) === '["#a"]' && thrown(() => dr.snapshot("a")) === null && thrown(() => dr.snapshot("free")) === null && h.asked.length === 2 && thrown(() => dr.snapshot("#free")) === null, `a snapshot of a second name gives ${thrown(() => dr.snapshot("#a"))?.message ?? "a state"}, asked for ${h.asked.join()}`);
  // (its host's error comes to the caller, also one that comes once)
  for (const times of [1, 9]) {
    let n = 0;
    const sore = run(D, one, newStore(), 1, { instanceKey: () => { if (++n <= times) throw new Error("no key"); return "#z"; } });
    must(thrown(() => sore.dr.snapshot("z"))?.message.includes("no key") === true && n === 1, `a snapshot whose instanceKey throws ${times} times asks it ${n} times`);
  }
  // (a run that has not started yet looks in the store)
  {
    const early = new D.DurableRuntime(one, { store: st, generation: 1, transport: () => {}, instanceKey: (e) => (e.startsWith("#") ? e : `#${e}`), externals: { ok: () => true } });
    must(thrown(() => early.snapshot("#a"))?.code === TAKEN && thrown(() => early.snapshot("free")) === null && thrown(() => early.snapshot("a")) === null, "a snapshot of a second name before the start gives a state");
  }
  for (const [what, f] of [["a timer", () => dr.fire("#a", "T", 1)], ["a timeout", () => dr.timeout("#a", "cli", "Ok", 1)]] as const) must(thrown(f)?.code === TAKEN, `${what} of a second name gives ${thrown(f)?.message ?? "an answer"}`);
  must(bytes(st) === was && !h.ran.length, "the refusal ran or stored something");
  must(mems() === m0, `the refusals leave ${mems() - m0} entries in the memory of the run`);
  // (an instance whose first step sends nothing has its key too: no settlement comes after its commit)
  const still = run(D, one, newStore(), 1, { externals: { ok: () => false } });
  must(goD(still.dr, "a") === null && goD(still.dr, "#a")?.code === TAKEN, "an instance that sent nothing has not its key");
  const A = { sender: "A" }, rd = run(D, roled, newStore(), 1);
  must(thrown(() => rd.dr.receive("a", "cli", "Go", [1], { id: "1", ...A })) === null && thrown(() => rd.dr.read("#a", "cli", "N", [], A))?.code === TAKEN, "a read of a second name is taken");
  must(rd.dr.read("c", "cli", "N", [], A).value === 0 && thrown(() => rd.dr.receive("#c", "cli", "Go", [1], { id: "1", ...A })) === null, "a read of a name with no instance takes its key");
  // the restart: the owner is found with no question to the host
  const next = run(D, one, st, 2);
  must(!next.h.asked.length && !next.h.notices.length, `the restart asks instanceKey, or tells ${json(next.h.notices)}`);
  must(goD(next.dr, "#a")?.code === TAKEN && json(next.h.asked) === '["#a"]', "after a restart a second name is taken");
  must(thrown(() => next.dr.receive("a", "cli", "Go", [1], { id: "a1" })) === null, "the owner of the key is refused after the restart");
}

/** the store `st`, with `at` called at each commit: it may throw before or after the commit is applied */
const cutStore = (st: StoreT.Store, at: (when: "before" | "after", x: string) => void): StoreT.Store => new Proxy(st, { get: (o, k) => {
  const f = Reflect.get(o, k) as unknown;
  if (k === "commit") return (x: string, ...a: unknown[]) => { at("before", x); const r = (o.commit as (...z: unknown[]) => unknown).call(o, x, ...a); at("after", x); return r; };
  return typeof f === "function" ? (f as (...z: unknown[]) => unknown).bind(o) : f;
} });

function crashes({ D }: Mod) {
  // a commit that throws, not applied or applied with its answer lost: in the run that goes on, and in the next one
  for (const when of ["before", "after"] as const) for (const restart of [false, true]) {
    const st = newStore();
    let cut = true;
    const s = cutStore(st, (w) => { if (cut && w === when) { cut = false; throw new Error("disk"); } });
    const first = run(D, one, s, 1);
    must(goD(first.dr, "a")?.message.includes("disk") === true, "an error of the store is lost");
    const dr = restart ? run(D, one, s, 2).dr : first.dr;
    const x = goD(dr, "#a");
    must(when === "before" ? x === null : x?.code === TAKEN, `a commit ${when === "before" ? "not applied" : "whose answer was lost"}, then the other name${restart ? " after a restart" : ""}: ${x?.message ?? "taken"}`);
    const y = goD(dr, "a", "a2");
    must((when === "before") === (y?.code === TAKEN), `then the first name again: ${y?.message ?? "taken"}`);
    must(names(st) === (when === "before" ? '["#a"]' : '["a"]'), `the store has the instances ${names(st)}`);
  }
  // the same, asked for by a read, a tick or a snapshot of the other name
  for (const [what, g, f] of [["a read", roled, (d: DurableT.DurableRuntime) => d.read("#a", "cli", "N", [], { sender: "A" })], ["a tick", one, (d: DurableT.DurableRuntime) => d.tick("#a")], ["a snapshot", one, (d: DurableT.DurableRuntime) => d.snapshot("#a")]] as const) {
    let once = true;
    const r1 = run(D, g, cutStore(newStore(), (w) => { if (once && w === "before") { once = false; throw new Error("disk"); } }), 1);
    thrown(() => r1.dr.receive("a", "cli", "Go", [1], { id: "1", ...(g === roled ? { sender: "A" } : {}) }));
    must(!once && thrown(() => f(r1.dr)) === null, `${what} of a name whose key no instance has: ${thrown(() => f(r1.dr))?.message ?? "taken"}`);
  }
  // a restart on a store that broke its word: the key of an instance quarantined is taken when its record can be read, and told of when not
  for (const [what, view, told] of [
    ["an outbox entry lost", (D0: StoreT.Snapshot) => ({ ...D0, records: new Map([...D0.records].filter(([, r]) => r.kind !== "outbox")) }), false],
    ["the state record lost", (D0: StoreT.Snapshot) => ({ ...D0, state: null }), true],
    ["a payload that cannot be read", (D0: StoreT.Snapshot) => ({ ...D0, state: { ...D0.state!, payload: { ...(D0.state!.payload as object), inst: "{" } }, records: new Map() }), true],
  ] as const) {
    const bad = newStore();
    goD(run(D, one, bad, 1, { transport: () => {} }).dr, "a");
    const s2 = new Proxy(bad, { get: (o, k) => { const f = Reflect.get(o, k) as unknown; return k === "read" ? (x: string) => (x === "a" ? view(bad.read(x)) : bad.read(x)) : typeof f === "function" ? (f as (...z: unknown[]) => unknown).bind(o) : f; } }) as unknown as StoreT.Store;
    const b = run(D, one, s2, 2), says = b.h.notices.filter((n) => n.includes("nor its key"));
    must(b.dr.quarantined("a") && says.length === (told ? 1 : 0) && (told ? says[0].includes("'a'") : goD(b.dr, "#a")?.code === TAKEN), `${what}: ${json(b.h.notices)}, and the second name ${goD(b.dr, "#a")?.message ?? "taken"}`);
  }
  // while the store cannot say whether the instance is there, its key is taken
  const st = newStore();
  let cut = true, down = false;
  const inner = cutStore(st, (w) => { if (cut && w === "after") { cut = false; down = true; throw new Error("disk"); } });
  const s = new Proxy(st, { get: (_o, k) => (k === "read" ? (x: string) => { if (down && x === "a") throw new Error("disk"); return st.read(x); } : Reflect.get(inner, k)) });
  const r = run(D, one, s, 1);
  goD(r.dr, "a");
  must(goD(r.dr, "#a")?.code === TAKEN, "a key whose instance the store cannot tell of is free");
  // a run that a later one fenced makes no instance, whatever it claims
  const f = newStore(), old = run(D, one, f, 1), late = run(D, one, f, 2);
  must(goD(late.dr, "#a") === null && goD(old.dr, "a")?.name === "RunStopped" && names(f) === '["#a"]', "a fenced run makes an instance");
  // from inside a step the other name is refused; a step that the host's error cut has made its instance all the same (its
  // observation is a commit), so it has the key: what the store holds says it
  let mode = "throw", seen: Thrown | null | undefined;
  const n = run(D, one, newStore(), 1, { externals: { ok: () => { if (mode === "throw") { mode = ""; seen = goD(n.dr, "#a"); throw new Error("host"); } return true; } } });
  must(goD(n.dr, "a")?.message.includes("host") === true && (seen as Thrown | null)?.code === TAKEN, `inside a step the other name gives ${json(seen)}`);
  must(goD(n.dr, "#a")?.code === TAKEN && goD(n.dr, "a", "a2") === null, "a step whose observation is on record has not its key");
  // an entry that commits nothing takes no key: a unit refused whole, and a clock that throws
  let cutU = true;
  const uSt = newStore(), u = run(D, one, uSt, 1, { externals: { ok: () => { if (cutU) { cutU = false; throw new Error("host"); } return true; } } });
  must(thrown(() => u.dr.receiveUnit("a", "cli", [{ msg: "Go", values: [1], id: "u" }])) !== null && names(uSt) === "[]", `a unit cut by the host's error stores ${names(uSt)}`);
  must(goD(u.dr, "#a") === null && goD(u.dr, "a")?.code === TAKEN, "a unit that committed nothing has the key");
  let noon = true;
  const k = run(D, timed, newStore(), 1, { clock: () => { if (noon) throw new Error("clock"); return 0; } });
  must(goD(k.dr, "a")?.message.includes("clock") === true && (noon = false) === false && goD(k.dr, "#a") === null, "an entry that its clock cut has the key");
  // a tick of a name with no instance commits none, and takes no key
  const t = run(D, timed, newStore(), 1);
  t.dr.tick("a");
  must(goD(t.dr, "#a") === null, "a tick of a name with no instance takes its key");
}

/** what a host is told of a unit settled lost (3.12, 2): once in a run, of the messages that are lost, also when the run or the store fails after the commit */
function losses({ D }: Mod) {
  const lost = (h: DHost) => h.notices.filter((n) => n.includes("settled lost"));
  for (const how of ["as it is", "the read after it throws", "its answer is lost", "the run ends"] as const) {
    const st = newStore();
    let arm = false, down = false;
    const s = new Proxy(st, { get: (o, k) => {
      const f = Reflect.get(o, k) as unknown;
      if (k === "commit") return (...a: unknown[]) => { const r = (o.commit as (...z: unknown[]) => unknown).apply(o, a); if (arm) { arm = false; if (how === "the read after it throws") down = true; else if (how !== "as it is") throw new Error("disk"); } return r; };
      if (k === "read") return (x: string) => { if (down) { down = false; throw new Error("disk"); } return o.read(x); };
      return typeof f === "function" ? (f as (...z: unknown[]) => unknown).bind(o) : f;
    } }) as unknown as StoreT.Store;
    const units: DurableT.HandOff[] = [], a = run(D, one, s, 1, { transport: (u) => { units.push(u); } });
    goD(a.dr, "a");
    arm = true; units[0].words = "the last answer 404";
    thrown(() => units[0].done("lost"));
    must(!st.outbox("a").some((x) => json(x).includes("unsettled")), `${how}: the unit is not settled`);
    // (a commit whose answer was lost is a breach at the next read: this run acts on the instance no more, and the next one tells)
    const next = how === "the run ends" || how === "its answer is lost";
    if (!next) {
      thrown(() => a.dr.receive("a", "cli", "Go", [2], { id: "a2" }));
      thrown(() => a.dr.wake("a")); thrown(() => a.dr.tick("a"));
      must(lost(a.h).length === 1 && lost(a.h)[0].includes("the last answer 404") && lost(a.h)[0].includes("the message 'a"), `${how}: the host is told ${json(a.h.notices)}`);
    }
    const b = run(D, one, st, 2);
    // (told again by a run that starts while the last commit is one from before the telling)
    const again = how !== "as it is";
    must(lost(b.h).length === (again ? 1 : 0) && (!again || lost(b.h)[0].includes("404")), `${how}: the next run says ${json(b.h.notices)}`);
    b.dr.receive("a", "cli", "Go", [2], { id: "a3" });
    must(!lost(run(D, one, st, 3).h).length, `${how}: told again once more was committed`);
  }
  // a unit of two, of which a message that the peer sent meanwhile shows the first taken
  const units: DurableT.HandOff[] = [], t = run(D, twos, newStore(), 1, { transport: (u) => { units.push(u); } });
  t.dr.receive("e", "top", "Do", [], { id: "1" });
  t.dr.receive("f", "top", "Do", [], { id: "2" });
  must(units[0].messages.length === 2, "the two messages are not one unit");
  const second = units[0].messages[1].id;
  t.dr.receive("e", "out", "X", [], { id: "x" });
  units[0].done("lost");
  must(lost(t.h).length === 1 && lost(t.h)[0].includes(`the message '${second}'`), `a unit half taken: ${json(t.h.notices)}`);
  units[1].done("lost");
  must(lost(t.h).length === 2 && lost(t.h)[1].includes("2 messages, the last"), `a unit of two: ${json(t.h.notices)}`);
  // two settlements, of which the first could not be checked: each is told
  const two = newStore();
  let fail = "", bad = false;
  const s2 = new Proxy(two, { get: (o, k) => {
    const f = Reflect.get(o, k) as unknown;
    if (k === "commit") return (...a: unknown[]) => { const r = (o.commit as (...z: unknown[]) => unknown).apply(o, a); if (fail) { fail = ""; bad = true; } return r; };
    if (k === "read") return (x: string) => { if (bad) { bad = false; throw new Error("disk"); } return o.read(x); };
    return typeof f === "function" ? (f as (...z: unknown[]) => unknown).bind(o) : f;
  } }) as unknown as StoreT.Store;
  const each: DurableT.HandOff[] = [], w = run(D, both, s2, 1, { transport: (u) => { each.push(u); } });
  w.dr.receive("e", "top", "Do", [], { id: "1" });
  must(each.length === 2, `two queues hand ${each.length} units`);
  fail = "x"; thrown(() => each[0].done("lost"));
  each[1].done("lost");
  must(lost(w.h).length === 2 && new Set(lost(w.h)).size === 2, `two units lost, the first settlement not checked: ${json(w.h.notices)}`);
  lossesTogether(D);
}
/** what befalls the run at a commit: it is not applied; its answer is lost; the next read throws; the store loses a record of
 *  the instance, for good; the run ends, or does and the store loses one */
const FAULTS = ["not applied", "answer lost", "read", "broken", "end", "end, broken"] as const;
/** one fault or two, at the commits of two runs on two instances of two queues each, whose host does nothing from a notice, sends to
 *  the other instance, or answers another unit: each unit settled lost is told at least once, and at most once in a run */
function lossesTogether(D: typeof DurableT) {
  type Plan = Map<number, (typeof FAULTS)[number]>;
  let played = 0, units = 0;
  const play = (plan: Plan, host: "nothing" | "sends" | "answers"): { n: number; at: number[] } => {
    const at: number[] = [], wrong: string[] = [], st = newStore(), answered = new Map<string, "lost" | "taken">(), due = new Map<string, string>(), told = new Set<string>(), broken = new Set<string>(), earlier = new Set<string>();
    const idOf = (e: StoreT.OutboxEntry) => JSON.parse(e.message as string) as { id: string; port: string };
    const what = () => `${json([...plan])}, a host that ${host} from a notice`;
    let n = 0;
    for (let g = 1; g <= 4; g++) {
      let dead = false, down = false, once = true, id = 0;
      const s = new Proxy(st, { get: (o, k) => {
        const f = Reflect.get(o, k) as unknown;
        if (typeof f !== "function") return f;
        return (...a: unknown[]) => {
          if (dead) throw new Error("the run is over");
          if (k === "read" && down) { down = false; throw new Error("disk"); }
          if (k === "commit") {
            const x = a[0] as string, fault = g <= 2 ? plan.get(n) : undefined, open = () => new Map(st.outbox(x).filter((e) => e.status === "unsettled").map((e) => [idOf(e.entry).id, idOf(e.entry).port])), was = open();
            n++;
            if (fault === "not applied") throw new Error("disk");
            const res = (f as (...z: unknown[]) => unknown).apply(o, a), now = open();
            for (const [i, port] of was) if (!now.has(i) && answered.get(`${x} ${i}`) === "lost") { due.set(`${x} ${i}`, port); if (at.at(-1) !== n - 1) at.push(n - 1); }
            if (fault === "read") down = true;
            if (fault?.endsWith("broken")) broken.add(x);
            if (fault?.startsWith("end")) dead = true;
            if (fault?.startsWith("end") || fault === "answer lost") throw new Error("disk");
            return res;
          }
          const d = (f as (...z: unknown[]) => unknown).apply(o, a);
          if (k !== "read" || !broken.has(a[0] as string)) return d;
          const D0 = d as StoreT.Snapshot, cut = [...D0.records].find(([, r]) => r.kind === "outbox")?.[0];
          return { ...D0, records: new Map([...D0.records].filter(([k0]) => k0 !== cut)) };
        };
      } }) as unknown as StoreT.Store;
      const mine: DurableT.HandOff[] = [], here = new Set<string>(), handed = new Set<string>();
      const answer = () => { const u = mine.shift(); if (!u) return false; const ids = u.messages.map((m) => `${u.entity} ${m.id}`); const how = ids.some((i) => earlier.has(i)) ? "taken" : "lost"; for (const i of ids) answered.set(i, how); thrown(() => u.done(how)); return true; };
      const send = (x: string) => thrown(() => dr.receive(x, "top", "Do", [], { id: `${g}-${++id}` }));
      const dr = new D.DurableRuntime(both, { store: s, generation: g, clock: () => 0, onBreach: () => {}, onError: () => {}, transport: (u: DurableT.HandOff) => { if (dead) return; for (const m of u.messages) handed.add(`${u.entity} ${m.id}`); mine.push(u); }, onNotice: (t: string) => {
        const m = /^a hand-off of '(.*?)' on '(.*?)': its unit \(.*'(.*?)'\) is settled lost/.exec(t);
        if (dead || !m) return;
        const i = `${m[1]} ${m[3]}`;
        // (kept, not thrown: the runtime ignores an error of a notice)
        if (due.get(i) !== m[2]) wrong.push(`${what()}: told of ${i} on '${m[2]}', settled lost on '${due.get(i)}'`);
        if (here.has(i)) wrong.push(`${what()}: ${i} is told twice in run ${g}`);
        here.add(i); told.add(i);
        if (!once) return;
        if (host === "sends") { once = false; send(m[1] === "x1" ? "x2" : "x1"); }
        if (host === "answers" && answer()) once = false;
      } } as DurableT.DurableOptions);
      thrown(() => dr.start());
      if (g <= 2) { send("x1"); send("x2"); }
      for (let k = 0; k < 12 && (answer() || k < 2); k++) { thrown(() => dr.wake("x1")); thrown(() => dr.wake("x2")); }
      for (const i of handed) earlier.add(i);
    }
    must(!wrong.length, wrong.join("; "));
    const never = [...due.keys()].filter((i) => !told.has(i));
    must(!never.length, `${what()}: settled lost and never told: ${never.join(", ")}`);
    played++; units += due.size;
    return { n, at };
  };
  const all = process.argv.includes("--all");
  for (const host of ["answers", "sends", "nothing"] as const) {
    const { n, at } = play(new Map(), host);
    // (every pair with --all, some minutes; else each fault at the first settlements, with each at one of the two commits after)
    const from = all ? Array.from({ length: n }, (_, i) => i) : at.slice(0, 2);
    for (const i of from) for (const a of all ? FAULTS : FAULTS.slice(1)) {
      play(new Map([[i, a]]), host);
      if (!all && host === "nothing") continue; // (its pairs with --all alone)
      for (let j = i + 1; j < (all ? n : i + 3); j++) for (const b of all ? FAULTS : FAULTS.slice(1)) if (all || (i + j + a.length + b.length) % 2 === 0) play(new Map([[i, a], [j, b]]), host);
    }
  }
  must(played > 50 && units > played, `${played} runs played, with ${units} units lost`);
}

function pairs({ D }: Mod) {
  // a pair as a version without this rule left it: two stores of one run each, joined
  const st = newStore(), { dr: first } = run(D, one, st, 1), other = newStore();
  goD(first, "a"); goD(first, "b");
  goD(run(D, one, other, 1).dr, "#a");
  const view = (st2: StoreT.Store) => new Proxy(st, { get: (o, k) => {
    if (k === "list") return () => [...o.list(), ...st2.list()];
    const f = Reflect.get(o, k) as unknown;
    if (k === "read" || k === "commit" || k === "outbox") return (x: string, ...a: unknown[]) => (Reflect.get(x === "#a" ? st2 : o, k) as (...z: unknown[]) => unknown).call(x === "#a" ? st2 : o, x, ...a);
    if (k === "fence") return (g: number) => { st2.fence(g); return o.fence(g); };
    return typeof f === "function" ? (f as (...z: unknown[]) => unknown).bind(o) : f;
  } }) as StoreT.Store;
  const { dr, h } = run(D, one, view(other), 2, { instanceKey: () => "#a" });
  must(h.notices.filter((x) => x.includes("have one key")).length === 1 && h.notices.some((x) => x.includes("'a' and '#a'") && x.includes('"#a"')), `a stored pair is told as ${json(h.notices)}`);
  must(goD(dr, "third")?.code === TAKEN, "a third name of the key of a pair is taken");
  for (const x of ["a", "#a"]) must(goD(dr, x, "again") === null, `the instance '${x}' of a pair does not go on`);
}

// ---------------------------------------------------------------- what does not change

/** the stores of programs whose names have different keys, or none, and what they answered, sent and asked: the digest of
 *  what the version before this rule gives (a run's own id is random, and so is each hash over it: left out; and so is
 *  `peer`, what the runtime keeps of a client's sends, whose form L0-F8 changed since, with `sides`, the number of its
 *  rules: test/durable-l0.ts and test/honest-peers.ts are its tests; and `turned`, the ids of the messages turned away, that
 *  L0-F22 added since: the gate r3 of test/durable-runtime.ts is its test; and each queue with nothing in flight, which `inflight`
 *  names no more since: the gate ended there is its test; and `trace`, what a commit's record says of its steps, which has a form of its own since: the gate trace there; and of `near`, the
 *  messages of a queue of which a copy may still come, the last one alone is compared, which was all
 *  that was kept, and a breach of a copy out of place is left out, which was told of each copy but of the last message: the gate copies
 *  there. The digest was made anew as that breach went out of it, and the code before #192 gives the same one) */
const BEFORE = "115b132ffca1219d300f397e9dfe2be40c5ae8381d3b0e97e6fb830e2af49ba6";
const lastOf = (near: Record<string, [string, ...unknown[]][]>) => Object.fromEntries(Object.entries(near).map(([q, its]) => [q, its.at(-1)![0]]));
const noPeer = (v: unknown): unknown => {
  if (typeof v === "string" && /^[[{]/.test(v)) { try { return noPeer(JSON.parse(v)); } catch { return v; } }
  if (Array.isArray(v)) return v.map(noPeer);
  return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "peer" && k !== "sides" && k !== "turned" && k !== "trace").map(([k, x]) => k === "near" ? ["last", lastOf(x as Record<string, [string, ...unknown[]][]>)] : [k, noPeer(k === "inflight" && Array.isArray(x) ? (x as [string, unknown[]][]).filter(([, ids]) => ids.length) : x)])) : v;
};
const digest = (D: typeof DurableT): string => {
  const out: string[] = [];
  for (const [g, more] of [[one, {}], [timed, {}], [plain, {}], [one, { externals: { ok: (n: unknown) => { if (n === 3) throw new Error("host"); return n === 1; } } }]] as const) {
    const st = newStore(), { dr, h } = run(D, g, st, 1, more as never), said: unknown[] = [];
    for (const e of ["a", "b", "a", "#c", "d"]) for (const n of [1, 3, 2]) said.push(thrown(() => said.push(dr.receive(e, "cli", "Go", (g === plain ? [] : [n]) as never, { id: `${e}${n}` })))?.message ?? "");
    if (g !== plain) dr.tick("e");
    out.push([JSON.stringify(noPeer(bytes(st))), json(said), json(h.oks), json(h.ran), json(h.notices)].join("\n").replace(/[0-9a-f]{64}/g, "HASH").replace(/[0-9a-f]{32}/g, "RUN").replace(/:[0-9a-f]+-[0-9a-f]+:/g, ":RUN:")
      .replace(/"a copy of [^"]*, a copy out of place\)",?/g, ""));
  }
  return crypto.createHash("sha256").update(out.join("\n")).digest("hex");
};
function same({ D }: Mod) { const d = digest(D); must(d === BEFORE, `the stores and answers of names with different keys are ${d}, not those of the version before`); }

// ---------------------------------------------------------------- over HTTP

const BODY = `{"outcome":"rejected","code":"${TAKEN}","error":"the instance key of this name is another instance's: nothing was run"}`;
async function overHttp({ R, H, D }: Mod) {
  const opened: { close(): Promise<void> }[] = [];
  const keep = async <A extends { close(): Promise<void> }>(a: Promise<A>): Promise<A> => { const s = await a; opened.push(s); return s; };
  const until = async (f: () => boolean) => { for (let k = 0; k < 100 && !f(); k++) await new Promise((r) => setTimeout(r, 5)); return f(); };
  try {
    // another runtime of the host, whose refusal the host passes on, from inside a step or from `instanceKey`: the host's error, here
    const else1 = made1(R, one);
    go(else1.rt, "x");
    // (one that refuses every name but the first, and what this runtime itself refuses of another name)
    const else2 = made1(R, one, { key: () => "#x" });
    go(else2.rt, "x");
    let pass = "", self: () => void = () => {};
    const asked: string[] = [], auths: string[] = [], notices: string[] = [];
    const opts = (): Omit<RuntimeT.RuntimeOptions, "trace"> => ({ externals: { ok: () => { if (pass === "step") else1.rt.receive("#x", "cli", "Go", [1]); return true; } }, instanceKey: (e: string) => { asked.push(e); if (pass === "key") else1.rt.receive("#x", "cli", "Go", [1]); if (pass === "same name") else2.rt.receive(e, "cli", "Go", [1]); if (pass === "same runtime" && e !== "#a") self(); return e.startsWith("#") ? e : `#${e}`; }, onBreach: () => {} });
    const quiet = { peers: {}, onRequestError: () => {}, onError: () => {} };
    const authenticate = (r: HttpT.AuthRequest) => { auths.push(r.entity); return r.headers.authorization ?? null; };
    const st = newStore(), stB = newStore();
    const plainS = await keep(H.serveHttp(one, opts(), quiet)), roledS = await keep(H.serveHttp(roled, opts(), { ...quiet, authenticate })),
      durableS = await keep(H.serveDurable(one, { ...opts(), ...quiet, store: st, generation: 1, peerAuth: "none", onNotice: (n: string) => { notices.push(n); } })),
      bothS = await keep(H.serveDurable(roled, { ...opts(), ...quiet, authenticate, store: stB, generation: 1, peerAuth: "none", onNotice: () => {} }));
    let id = 0;
    const post = async (s: { url: string }, e: string, more: Record<string, string> = {}): Promise<[number, string]> => {
      const r = await fetch(`${s.url}/v0/${encodeURIComponent(e)}/cli/Go`, { method: "POST", headers: { "content-type": "application/json", "message-id": `m${++id}`, "conversation-key": e.startsWith("#") ? e : `#${e}`, ...more }, body: '{"n":1}' });
      return [r.status, await r.text()];
    };
    for (const [what, s, more] of [["serveHttp", plainS, {}], ["serveHttp of a program with senders", roledS, { authorization: "A" }], ["serveDurable", durableS, {}], ["serveDurable of a program with senders", bothS, { authorization: "A" }]] as const) {
      const first = await post(s, "a", more);
      must(first[0] === 200, `${what}: the first name gives ${first.join(" ")}`);
      const at = s === bothS ? stB : st, was = bytes(at);
      asked.length = 0;
      for (const m of [{}, { "message-id": "k1", "idempotency-key": "k1" }, { "message-id": "k1", "idempotency-key": "k1" }]) {
        const [status, text] = await post(s, "#a", { ...more, ...m } as Record<string, string>);
        must(status === 409 && text === BODY, `${what}: a second name of a key gives ${status} ${text}`);
      }
      must(json(asked) === '["#a","#a","#a"]', `${what}: three requests ask for the key of ${asked.join()}`);
      must(bytes(at) === was, `${what}: a refusal is stored`);
      // a refusal that another runtime of the host gave, passed on by the step
      for (const at of ["step", "key", "same runtime", "same name"]) {
        pass = at;
        self = () => { (s.runtime as RuntimeT.Runtime).receive("#a", "cli", "Go", [1], "authorization" in more ? { sender: "A" } : {}); };
        const [status, text] = await post(s, `other ${at}`, { ...more, "conversation-key": `#other ${at}` });
        pass = "";
        must(status === 500 && text !== BODY, `${what}: a refusal of another runtime, from the ${at}, gives ${status} ${text}`);
      }
    }
    // with senders: who may not send learns nothing of the key, and a read is refused as a message is
    for (const at of [roledS, bothS]) for (const [e, who] of [["#a", "B"], ["free", "B"], ["#a", ""], ["free", ""]]) {
      const [status, text] = await post(at, e, who ? { authorization: who } : {});
      must(status === (who ? 403 : 401) && !text.includes(TAKEN), `a caller who may not send to '${e}' gets ${status} ${text}`);
    }
    const read = async (e: string, at: { url: string } = roledS) => { const r = await fetch(`${at.url}/v0/${encodeURIComponent(e)}/cli/N`, { headers: { authorization: "A", "conversation-key": e.startsWith("#") ? e : `#${e}` } }); return `${r.status} ${await r.text()}`; };
    must(await read("#a") === `409 ${BODY}` && (await read("a")).startsWith("200") && (await read("new")).startsWith("200"), `a read of a second name gives ${await read("#a")}`);
    must(await read("#a", bothS) === `409 ${BODY}` && (await read("a", bothS)).startsWith("200") && (await read("new", bothS)).startsWith("200"), `serveDurable: a read of a second name gives ${await read("#a", bothS)}`);

    // a VIZ sender whose message is refused so: lost, on serveDurable after its tries, and its host is told the code
    const told: string[] = [], lost: string[] = [];
    const tries = { attempts: 2, retryDelay: 1 };
    const mem = await keep(H.serveHttp(teller, {}, { peers: { cli: plainS.url }, ...tries, onLost: (o, why) => { lost.push(`${o.entity} ${why}`); } }));
    mem.runtime.receive("#a", "top", "Do", []);
    must(await until(() => lost.length > 0) && lost[0].startsWith("#a ") && lost[0].includes(`409 ${TAKEN}`), `serveHttp's sender is told ${json(lost)}`);
    const sst = newStore(), dur = await keep(H.serveDurable(teller, { store: sst, generation: 1, peers: { cli: durableS.url }, peerAuth: "none", ...tries, onNotice: (n: string) => { told.push(n); } }));
    dur.runtime.receive("#a", "top", "Do", [], { id: "d1" });
    must(await until(() => told.some((n) => n.includes("settled lost"))) && told.filter((n) => n.includes("settled lost")).length === 1 && told.some((n) => n.includes("settled lost") && n.includes("'#a'") && n.includes(TAKEN)), `serveDurable's sender is told ${json(told)}`);
    // the other causes: no peer, an answer of another kind (which serveHttp takes for an answer to the message, after one try)
    for (const [what, peers, says] of [["no peer URL", {}, "no peer URL"], ["a peer that has no such port", { cli: roledS.url + "/none" }, "404"]] as const) {
      const n: string[] = [], s = await keep(H.serveDurable(teller, { store: newStore(), generation: 1, peers, peerAuth: "none", ...tries, onNotice: (x: string) => { n.push(x); } }));
      s.runtime.receive("#a", "top", "Do", [], { id: "d1" });
      must(await until(() => n.some((x) => x.includes("settled lost") && x.includes(says))), `${what}: serveDurable's sender is told ${json(n)}`);
    }
    let posts = 0;
    const other = http.createServer((q, r) => { posts++; q.resume(); q.on("end", () => { r.writeHead(409, { "content-type": "application/json" }).end('{"outcome":"rejected"}'); }); });
    await new Promise<void>((r) => { other.listen(0, "127.0.0.1", r); });
    opened.push({ close: () => new Promise<void>((r) => { other.closeAllConnections(); other.close(() => { r(); }); }) });
    const gone: string[] = [], m9 = await keep(H.serveHttp(teller, {}, { peers: { cli: `http://127.0.0.1:${(other.address() as { port: number }).port}` }, ...tries, onLost: (_o, why) => { gone.push(why); } }));
    m9.runtime.receive("#a", "top", "Do", []);
    await m9.idle();
    must(posts === 1 && !gone.length, `a message rejected with another 409 is sent ${posts} times, and lost: ${json(gone)}`);
    must(!sst.outbox("#a").some((x) => json(x).includes("unsettled")), "the refused unit is not settled");
    void D;
  } finally { for (const s of opened.reverse()) await s.close(); }
}

const GATES: Record<string, (m: Mod) => void | Promise<void>> = { inProcess, races, stored, crashes, losses, pairs, same, overHttp };
const SAYS: Record<string, string> = {
  inProcess: "in process: one Ok for a key, whatever the names; the second name is refused at every entry, and leaves nothing",
  races: "in process: an entry from inside instanceKey, a step or the clock, and an entry that an error cut",
  stored: "the durable runtime: the refusal stores and keeps nothing; the restart finds the owner of a key and asks for none",
  crashes: "the durable runtime: a commit that throws, applied or not, in the run that goes on and in the next; an entry that commits nothing",
  losses: "the host of a unit settled lost is told once in a run, of the messages lost, also when the read after the commit or the commit's answer fails, or the run ends there",
  pairs: "a stored pair goes on, told once, and a third name is refused",
  same: "names with different keys, and a component without keys: the store, byte for byte, and the answers of the version before",
  overHttp: "over both adapters: 409 with one text, after the sender and allow; the host of a VIZ sender is told the code of the unit lost",
};
// (the gates in process use no store: they are played once)
for (const [name, f] of Object.entries(GATES)) for (const on of name === "inProcess" || name === "races" ? [""] : ["", ", on VIZ's engine"]) {
  let why = "";
  const mod = { R: runtime, H: httpOf, D: durable };
  try { await (on ? onEngine(() => f(mod)) : f(mod)); } catch (e) { why = (e as Error).message; }
  line(!why, `${SAYS[name]}${on}${why ? `: ${why}` : ""}`);
}

const RT = "runtime/index.ts" as const, DUR = "runtime/durable/index.ts" as const, HTTP = "runtime/http.ts" as const, FRONT = "runtime/http-frontend.ts" as const;
const MUTANTS: (Mutation & { gate: string | null })[] = [
  { gate: null, name: "none", file: RT, from: "  private keyOf(entity: string): string {", to: "  private keyOf(entity: string): string {" },
  { gate: "inProcess", name: "a second name of a key makes an instance", file: RT, from: "?.some((x) => x !== entity)) throw new InstanceKeyTaken", to: "?.some((x) => x !== entity) && false) throw new InstanceKeyTaken" },
  { gate: "inProcess", name: "a read is not tested", file: RT, from: "const s = inst ? inst.state : this.initial(entity);", to: "const s = inst ? inst.state : (this.initialOf(entity) as { state: State }).state;" },
  { gate: "inProcess", name: "the refusal names the other entity", file: RT, from: "is another instance's: two instances never have one key`", to: "is that of '${(runtime as unknown as { owners: Map<string, string[]> }).owners.get(key)}'`" },
  { gate: "inProcess", name: "a removed instance keeps its key", file: RT, from: "this.instances.delete(entity); this.freeKey(entity, had); return;", to: "this.instances.delete(entity); return;" },
  { gate: "inProcess", name: "one of a pair removed frees the key of both", file: RT, from: "filter((x) => x !== entity);\n    if (left", to: "filter(() => false);\n    if (left" },
  { gate: "inProcess", name: "a pair is told at every import", file: RT, from: "    if (had.includes(entity)) return [];\n", to: "    if (had.includes(entity)) return had.filter((x) => x !== entity);\n" },
  { gate: "inProcess", name: "a pair is told to no one", file: RT, from: "if (pair.length && !settling) line(", to: "if (false) line(" },
  { gate: "inProcess", name: "a pair is told with the names as they are", file: RT, from: "if (pair.length && !settling) line(", to: "if (pair.length && !settling) toStderr(" },
  { gate: "races", name: "the key is claimed after the clock", file: RT, from: "        if (key !== undefined) this.ownKey(entity, key);\n        if (this.sem.timed) inst.state.now = inst.made = this.now(entity);", to: "        if (this.sem.timed) inst.state.now = inst.made = this.now(entity);\n        if (key !== undefined) this.ownKey(entity, key);" },
  { gate: "races", name: "an entry that the clock cut keeps its claim", file: RT, from: "catch (e) { if (mine) this.freeKey(entity, key); throw e; }", to: "catch (e) { throw e; }" },
  { gate: "races", name: "a clock that throws frees the key of an instance that there is", file: RT, from: " || [this, this.self()].some((rt) => rt.instances.get(entity)?.state.ik === key)) return;", to: ") return;" },
  { gate: "races", name: "an inner entry that the clock cut frees the claim of the outer", file: RT, from: "catch (e) { if (mine) this", to: "catch (e) { this" },
  { gate: "races", name: "the instance made from the clock is replaced", file: RT, from: "      if (there) { if (mine) this.freeKey(entity, key); return there; }\n", to: "" },
  { gate: "races", name: "a key freed from the clock is not tested again", file: RT, from: "if (key !== undefined) { this.freeFor(entity, key); this.ownKey(entity, key); }", to: "if (key !== undefined) this.ownKey(entity, key);" },
  { gate: "races", name: "a key freed from the clock is not claimed again", file: RT, from: "if (key !== undefined) { this.freeFor(entity, key); this.ownKey(entity, key); }", to: "if (key !== undefined) this.freeFor(entity, key);" },
  { gate: "races", name: "check 6a asks for the key at each call", file: RT, from: "    if (was) return was.key;\n", to: "" },
  { gate: "races", name: "a claim that made no instance is kept", file: RT, from: "      if (there) { if (mine) this.freeKey(entity, key); return there; }\n", to: "      if (there) return there;\n" },
  { gate: "races", name: "the key asked for is lost to another name's entry", file: RT, from: "    const a = this.asked.get(entity);\n    this.asked.delete(entity);\n", to: "    const a = this.asked.get(entity);\n    this.asked.clear();\n" },
  { gate: "races", name: "the key asked for is kept after the turn", file: RT, from: "    queueMicrotask(() => { if (this.asked.get(entity) === a) this.asked.delete(entity); });\n", to: "" },
  { gate: "inProcess", name: "an import that throws has the key", file: RT, from: "    const inst: Instance = { ...this.stored(d), ", to: "    if (d.state.ik !== undefined) this.ownKey(entity, d.state.ik as string);\n    const inst: Instance = { ...this.stored(d), " },
  { gate: "inProcess", name: "an import that changes the key keeps the old one", file: RT, from: "    this.freeKey(entity, had); // (one that it has no more)\n", to: "" },
  { gate: "stored", name: "the restart does not read the keys", file: DUR, from: "others = k === undefined ? [] : this.inner.ownKey(x, k);", to: "others: string[] = [];" },
  { gate: "stored", name: "a snapshot of a second name gives a state", file: DUR, from: "      view.knowKeys(this.inner);\n", to: "" },
  { gate: "stored", name: "a snapshot asks for the key twice when it throws", file: DUR, from: "      return view.snapshot(entity);\n    }\n", to: "      try { view.tick(entity); } catch { /* */ }\n      return view.snapshot(entity);\n    }\n" },
  { gate: "stored", name: "a snapshot before the start does not look in the store", file: DUR, from: "      if (!this.started && view", to: "      if (false && view" },
  { gate: "crashes", name: "a snapshot does not settle the keys not sure", file: DUR, from: "      this.sureOthers(entity);\n      view", to: "      view" },
  { gate: "crashes", name: "a read does not settle the keys not sure", file: DUR, from: "      if (!inst) this.sureKeys(x);\n      this.inner.importInstance(x, inst);\n", to: "      this.inner.importInstance(x, inst);\n" },
  { gate: "crashes", name: "a tick does not settle the keys not sure", file: DUR, from: "      this.mem(x).none = !P.inst;\n      if (!P.inst) this.sureKeys(x);\n", to: "      this.mem(x).none = !P.inst;\n" },
  { gate: "crashes", name: "an instance with no state record is not told of", file: DUR, from: "        if (!D.state && D.records.size) throw new Error(\"no state record\");\n", to: "" },
  { gate: "crashes", name: "a record that cannot be read is not told of", file: DUR, from: "} catch { giveNotice(this.opts, `the record of the instance", to: "} catch { if (false) giveNotice(this.opts, `the record of the instance" },
  { gate: "crashes", name: "the key of an instance quarantined at the restart is free", file: DUR, from: "      if (this.inner.sem.opts.per) try {", to: "      let sound = true; try { this.checkX(x, D, false); } catch { sound = false; m.quarantined = false; }\n      if (sound && this.inner.sem.opts.per) try {" },
  { gate: "losses", name: "a unit lost whose check failed is told to no one", file: DUR, from: "    this.tellLost(x, m);\n  }\n", to: "  }\n" },
  { gate: "losses", name: "a unit lost is told at every check", file: DUR, from: "for (const t of lost) if (!m.lostTold.has(t.id)) m", to: "for (const t of lost) m" },
  { gate: "losses", name: "the next commit drops a unit lost that was not told", file: DUR, from: "const lost: Lost[] = [...P.lost.filter((t) => !m.lostTold.has(t.id)), ", to: "const lost: Lost[] = [" },
  { gate: "losses", name: "a unit lost and told stays in the payload", file: DUR, from: "P.lost.filter((t) => !m.lostTold.has(t.id))", to: "P.lost" },
  { gate: "losses", name: "a store breach hides a unit lost", file: DUR, from: "    this.tellLost(x, this.mem(x));\n    return sb;", to: "    return sb;" },
  { gate: "losses", name: "a record in breach is not read for the units lost", file: DUR, from: "    try { this.toTell(m, this.payloadOf(D).lost); } catch { /* not readable */ }\n", to: "" },
  { gate: "losses", name: "the restart does not read the units lost", file: DUR, from: "      this.toTell(m, this.payloadOf(D).lost);\n", to: "" },
  { gate: "losses", name: "a unit lost is told, then taken off", file: DUR, from: "      m.lost.delete(t.id);\n      m.lostTold.add(t.id);\n      const { ids, port, why } = t;\n", to: "      const { ids, port, why } = t;\n", also: [["is settled lost, no receiver having taken it${why !== undefined ? `: ${why}` : \"\"}`);\n", "is settled lost, no receiver having taken it${why !== undefined ? `: ${why}` : \"\"}`);\n      m.lost.delete(t.id);\n      m.lostTold.add(t.id);\n"]] },
  { gate: "losses", name: "a unit lost is told on another port", file: DUR, from: "{ lost: { ids: told, port: p.queue.port,", to: "{ lost: { ids: told, port: \"nowhere\"," },
  { gate: "losses", name: "a message that was taken is told as lost", file: DUR, from: "{ lost: { ids: told, port", to: "{ lost: { ids: (p.h?.messages ?? []).map((o) => o.id), port" },
  { gate: "losses", name: "only the last unit lost is told", file: DUR, from: "    for (const t of m.lost.values()) {\n", to: "    const all = [...m.lost.values()];\n    m.lost.clear();\n    for (const t of all) m.lostTold.add(t.id);\n    for (const t of all.slice(-1)) {\n" },
  { gate: "stored", name: "a refused name stays in the memory of the run", file: DUR, from: "throw this.unkept(x, known0, thrown);", to: "throw thrown;" },
  { gate: "stored", name: "a refused tick stays in the memory of the run", file: DUR, from: "throw this.unkept(x, known0, (refusal as { e: unknown }).e);", to: "throw (refusal as { e: unknown }).e;" },
  { gate: "crashes", name: "the claim of a commit that threw is never given up", file: DUR, from: "      if (!this.payloadOf(D).inst) this.inner.importInstance(y, null);\n", to: "" },
  { gate: "crashes", name: "a commit that threw frees the key at once", file: DUR, from: "    if (!P.inst && inst) this.unsure.add(x);\n", to: "" },
  { gate: "crashes", name: "a store that cannot say frees the key", file: DUR, from: "try { D = this.store.read(y); } catch { continue; }", to: "try { D = this.store.read(y); } catch { this.unsure.delete(y); this.inner.importInstance(y, null); continue; }" },
  { gate: "crashes", name: "an entry that commits nothing keeps its claim", file: DUR, from: "      this.endKey(x);\n", to: "" },
  { gate: "crashes", name: "a tick that commits nothing keeps its claim", file: DUR, from: "      this.mem(x).none = !P.inst;\n", to: "" },
  { gate: "stored", name: "an instance made gives up its key", file: DUR, from: "      if (inst) m.none = false;\n", to: "" },
  { gate: "pairs", name: "a stored pair is told to no one", file: DUR, from: "for (const [k, names] of pairs) giveNotice(this.opts, pairText(k, names));", to: "" },
  { gate: "overHttp", name: "check 6a and the instance ask for the key apart", file: RT, from: "a ? a.key : this.keyOf(entity)", to: "this.keyOf(entity)" },
  { gate: "overHttp", name: "serveHttp answers the refusal as an error", file: HTTP, from: "        if (keyTaken(e, runtime, entity)) { reply(409, KEY_TAKEN_ANSWER); return; }\n        const cause", to: "        const cause" },
  { gate: "overHttp", name: "serveDurable answers the refusal as an error", file: HTTP, from: "        if (taken) { reply(409, KEY_TAKEN_ANSWER); return; }\n", to: "" },
  { gate: "overHttp", name: "the refusal of another name is this request's", file: HTTP, from: " && heldBy(e, \"entity\") === entity;", to: ";" },
  { gate: "overHttp", name: "the refusal of this name by another runtime is this one's", file: HTTP, from: " && heldBy(e, \"runtime\") === runtime && heldBy", to: " && heldBy" },
  { gate: "overHttp", name: "serveDurable answers the refusal as an error, with senders", file: HTTP, from: "    if (keyTaken(e, runtime.inner, entity)) return { status: 409, body: KEY_TAKEN_ANSWER };\n", to: "" },
  { gate: "overHttp", name: "serveDurable stores the refusal, with senders", file: HTTP, from: "    if (keyTaken(e, runtime.inner, entity)) return { status: 409,", to: "    if (keyTaken(e, runtime.inner, entity)) { setImmediate(() => { runtime.receive(\"a\", \"cli\", \"Go\", [1], { id: String(Math.random()), key: \"#a\", sender: \"A\" }); }); }\n    if (keyTaken(e, runtime.inner, entity)) return { status: 409," },
  { gate: "overHttp", name: "the refusal of another runtime is this one's", file: HTTP, from: " && heldBy(e, \"runtime\") === runtime && heldBy(e, \"entity\") === entity;", to: ";" },
  { gate: "overHttp", name: "a message with a sender is answered as an error", file: FRONT, from: "if (!unfit(e) && !other(e)) fault(e, \"the step failed\");\n", to: "fault(e, \"the step failed\");\n" },
  { gate: "overHttp", name: "a read is answered as an error", file: FRONT, from: "if (!refusal(e) && !other(e)) failed(e, \"the read failed\");", to: "if (!refusal(e)) failed(e, \"the read failed\");" },
  { gate: "overHttp", name: "serveHttp's sender takes the refusal for an answer", file: HTTP, from: "if (code === undefined && (status", to: "if (true && (status" },
  { gate: "overHttp", name: "serveHttp's sender does not tell the code", file: HTTP, from: "why = `HTTP ${res.status}${code === KEY_TAKEN ?", to: "why = `HTTP ${res.status}`; void `${code === KEY_TAKEN ?" },
  { gate: "overHttp", name: "serveDurable's sender is not told of a unit lost", file: DUR, from: "    if (c) this.tellLost(x, m);\n", to: "" },
  { gate: "overHttp", name: "serveDurable's sender is told of this code alone", file: DUR, from: "      const { ids, port, why } = t;\n", to: "      const { ids, port, why } = t;\n      if (!why?.includes(\"instance_key_taken\")) continue;\n" },
  { gate: "overHttp", name: "serveDurable's sender with no peer is not told why", file: HTTP, from: "    if (!base) h.words = \"the port has no peer URL\";\n", to: "" },
  { gate: "overHttp", name: "serveHttp's sender takes a rejection for a loss", file: HTTP, from: "if (code === undefined && (status === 409 &&", to: "if (code === undefined && (false &&" },
  { gate: "overHttp", name: "serveDurable's sender is not told why", file: HTTP, from: "        last = h.words = `the last answer", to: "        last = `the last answer" },
];
console.log("[the mutations: each must fail its gate]");
let copies = 0;
await eachMutant(MUTANTS, async (x, _check, loadFile) => {
  const m = x as (typeof MUTANTS)[number];
  const mod: Mod = { R: (await loadFile(RT)) as typeof RuntimeT, D: (await loadFile(DUR)) as typeof DurableT, H: (await loadFile("runtime/http-store.ts")) as typeof HttpT };
  const bad = async (g: string): Promise<string | null> => { try { await GATES[g](mod); return null; } catch (e) { return (e as Error).message; } };
  copies++;
  if (m.gate === null) {
    const fails: string[] = [];
    for (const g of Object.keys(GATES)) { const b = await bad(g); if (b !== null) fails.push(`${g}: ${b}`); }
    line(!fails.length, `the control, a copy with no mutation, ${fails.length ? `fails ${fails.join("; ").slice(0, 400)}` : "passes every gate"}`);
    return;
  }
  const b = await bad(m.gate);
  line(b !== null, `the mutation '${m.name}' ${b !== null ? "fails" : "passes"} the gate ${m.gate}${b ? `: ${b.slice(0, 150)}` : ""}`);
}, true, false);
line(copies === MUTANTS.length, `${copies} copies played`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = failures ? 1 : 0;
