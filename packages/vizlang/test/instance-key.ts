// One instance for each key (docs/design/item9-proof.md 3.12, Lemma I of 6.14), in process, in the durable runtime and over
// both HTTP adapters: a name with no instance whose key is another instance's is refused, and nothing is run, made or
// recorded for it; which name has the key at a race, after a crash and once an instance is removed; `instanceKey` asked once;
// the pairs that an older version stored; and what does not change, by the bytes of a store that the version before
// this rule wrote. Each point has a mutation that fails its gate.
//   npx tsx test/instance-key.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type * as DurableT from "../src/runtime/durable/index.js";
import * as durable from "../src/runtime/durable/index.js";
import type * as HttpT from "../src/runtime/http.js";
import * as httpOf from "../src/runtime/http.js";
import type * as RuntimeT from "../src/runtime/index.js";
import * as runtime from "../src/runtime/index.js";
import { check } from "../src/check/oracle.js";
import { MemoryStore, canonical } from "../src/runtime/store/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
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
const PLAIN = "contract C { message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> D } }\nservice S { provides cli: C }", PLAINCOMP = "component X for S { on cli?Go { send cli!Ok } }";
let made = 0;
const gen = (svc: string, comp: string) => loadGenerated(load(svc, comp), tmp, `m${++made}`);
const one = await gen(SERVICE, COMP), timed = await gen(TIMED, COMP), roled = await gen(ROLED, ROLEDCOMP), teller = await gen(TELLER, TELLERCOMP), plain = await gen(PLAIN, PLAINCOMP);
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
  // (removing one of the two frees nothing)
  rt.importInstance("a", null);
  must(go(rt, "a")?.code === TAKEN, "one of a pair removed frees the key of the other");
}

function races({ R }: Mod) {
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
  const st = new MemoryStore(), { dr, h } = run(D, one, st, 1);
  must(goD(dr, "a") === null, "the first name is refused");
  const was = bytes(st), mems = () => (dr as unknown as { mems: Map<string, unknown> }).mems.size, m0 = mems();
  h.ran.length = 0;
  const got = ["n1", "a1"].map((id) => goD(dr, "#a", id)?.code);
  must(h.oks.length === 1, `the key '#a' has ${h.oks.length} Ok, and at_most 1 is proved for each key`);
  must(got.every((c) => c === TAKEN), `a second name of a key gives ${got.join()}`);
  must(mems() === m0, `the refusals leave ${mems() - m0} entries in the memory of the run`);
  must(thrown(() => dr.receiveUnit("#a", "cli", [{ msg: "Go", values: [1], id: "u" }]))?.code === TAKEN && thrown(() => dr.tick("#a"))?.code === TAKEN, "a unit or a tick of a second name is taken");
  must(bytes(st) === was && !h.ran.length, "the refusal ran or stored something");
  must(mems() === m0, `the refusals leave ${mems() - m0} entries in the memory of the run`);
  // (an instance whose first step sends nothing has its key too: no settlement comes after its commit)
  const still = run(D, one, new MemoryStore(), 1, { externals: { ok: () => false } });
  must(goD(still.dr, "a") === null && goD(still.dr, "#a")?.code === TAKEN, "an instance that sent nothing has not its key");
  const A = { sender: "A" }, rd = run(D, roled, new MemoryStore(), 1);
  must(thrown(() => rd.dr.receive("a", "cli", "Go", [1], { id: "1", ...A })) === null && thrown(() => rd.dr.read("#a", "cli", "N", [], A))?.code === TAKEN, "a read of a second name is taken");
  must(rd.dr.read("c", "cli", "N", [], A).value === 0 && thrown(() => rd.dr.receive("#c", "cli", "Go", [1], { id: "1", ...A })) === null, "a read of a name with no instance takes its key");
  // the restart: the owner is found with no question to the host
  const next = run(D, one, st, 2);
  must(!next.h.asked.length && !next.h.notices.length, `the restart asks instanceKey, or tells ${json(next.h.notices)}`);
  must(goD(next.dr, "#a")?.code === TAKEN && json(next.h.asked) === '["#a"]', "after a restart a second name is taken");
  must(thrown(() => next.dr.receive("a", "cli", "Go", [1], { id: "a1" })) === null, "the owner of the key is refused after the restart");
}

/** the store `st`, with `at` called at each commit: it may throw before or after the commit is applied */
const cutStore = (st: MemoryStore, at: (when: "before" | "after", x: string) => void): StoreT.Store => new Proxy(st, { get: (o, k) => {
  const f = Reflect.get(o, k) as unknown;
  if (k === "commit") return (x: string, ...a: unknown[]) => { at("before", x); const r = (o.commit as (...z: unknown[]) => unknown).call(o, x, ...a); at("after", x); return r; };
  return typeof f === "function" ? (f as (...z: unknown[]) => unknown).bind(o) : f;
} });

function crashes({ D }: Mod) {
  // a commit that throws, not applied or applied with its answer lost: in the run that goes on, and in the next one
  for (const when of ["before", "after"] as const) for (const restart of [false, true]) {
    const st = new MemoryStore();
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
  // while the store cannot say whether the instance is there, its key is taken
  const st = new MemoryStore();
  let cut = true, down = false;
  const inner = cutStore(st, (w) => { if (cut && w === "after") { cut = false; down = true; throw new Error("disk"); } });
  const s = new Proxy(st, { get: (_o, k) => (k === "read" ? (x: string) => { if (down && x === "a") throw new Error("disk"); return st.read(x); } : Reflect.get(inner, k)) });
  const r = run(D, one, s, 1);
  goD(r.dr, "a");
  must(goD(r.dr, "#a")?.code === TAKEN, "a key whose instance the store cannot tell of is free");
  // a run that a later one fenced makes no instance, whatever it claims
  const f = new MemoryStore(), old = run(D, one, f, 1), late = run(D, one, f, 2);
  must(goD(late.dr, "#a") === null && goD(old.dr, "a")?.name === "RunStopped" && names(f) === '["#a"]', "a fenced run makes an instance");
  // from inside a step the other name is refused; a step that the host's error cut has made its instance all the same (its
  // observation is a commit), so it has the key: what the store holds says it
  let mode = "throw", seen: Thrown | null | undefined;
  const n = run(D, one, new MemoryStore(), 1, { externals: { ok: () => { if (mode === "throw") { mode = ""; seen = goD(n.dr, "#a"); throw new Error("host"); } return true; } } });
  must(goD(n.dr, "a")?.message.includes("host") === true && (seen as Thrown | null)?.code === TAKEN, `inside a step the other name gives ${json(seen)}`);
  must(goD(n.dr, "#a")?.code === TAKEN && goD(n.dr, "a", "a2") === null, "a step whose observation is on record has not its key");
  // an entry that commits nothing takes no key: a unit refused whole, and a clock that throws
  let cutU = true;
  const uSt = new MemoryStore(), u = run(D, one, uSt, 1, { externals: { ok: () => { if (cutU) { cutU = false; throw new Error("host"); } return true; } } });
  must(thrown(() => u.dr.receiveUnit("a", "cli", [{ msg: "Go", values: [1], id: "u" }])) !== null && names(uSt) === "[]", `a unit cut by the host's error stores ${names(uSt)}`);
  must(goD(u.dr, "#a") === null && goD(u.dr, "a")?.code === TAKEN, "a unit that committed nothing has the key");
  let noon = true;
  const k = run(D, timed, new MemoryStore(), 1, { clock: () => { if (noon) throw new Error("clock"); return 0; } });
  must(goD(k.dr, "a")?.message.includes("clock") === true && (noon = false) === false && goD(k.dr, "#a") === null, "an entry that its clock cut has the key");
  // a tick of a name with no instance commits none, and takes no key
  const t = run(D, timed, new MemoryStore(), 1);
  t.dr.tick("a");
  must(goD(t.dr, "#a") === null, "a tick of a name with no instance takes its key");
}

function pairs({ D }: Mod) {
  // a pair as a version without this rule left it: two stores of one run each, joined
  const st = new MemoryStore(), { dr: first } = run(D, one, st, 1), other = new MemoryStore();
  goD(first, "a"); goD(first, "b");
  goD(run(D, one, other, 1).dr, "#a");
  const view = (st2: MemoryStore) => new Proxy(st, { get: (o, k) => {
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
 *  what the version before this rule gives (a run's own id is random, and so is each hash over it: left out) */
const BEFORE = "cf4645515a4fec3b91ff50c53a2a46fb0c208ddab4b8498d91dd8be8b5faac30";
const digest = (D: typeof DurableT): string => {
  const out: string[] = [];
  for (const [g, more] of [[one, {}], [timed, {}], [plain, {}], [one, { externals: { ok: (n: unknown) => { if (n === 3) throw new Error("host"); return n === 1; } } }]] as const) {
    const st = new MemoryStore(), { dr, h } = run(D, g, st, 1, more as never), said: unknown[] = [];
    for (const e of ["a", "b", "a", "#c", "d"]) for (const n of [1, 3, 2]) said.push(thrown(() => said.push(dr.receive(e, "cli", "Go", (g === plain ? [] : [n]) as never, { id: `${e}${n}` })))?.message ?? "");
    if (g !== plain) dr.tick("e");
    out.push([bytes(st), json(said), json(h.oks), json(h.ran), json(h.notices)].join("\n").replace(/[0-9a-f]{64}/g, "HASH").replace(/[0-9a-f]{32}/g, "RUN").replace(/:[0-9a-f]+-[0-9a-f]+:/g, ":RUN:"));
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
    let pass = "";
    const asked: string[] = [], auths: string[] = [], notices: string[] = [];
    const opts = (): RuntimeT.RuntimeOptions => ({ externals: { ok: () => { if (pass === "step") else1.rt.receive("#x", "cli", "Go", [1]); return true; } }, instanceKey: (e: string) => { asked.push(e); if (pass === "key") else1.rt.receive("#x", "cli", "Go", [1]); return e.startsWith("#") ? e : `#${e}`; }, onBreach: () => {} });
    const quiet = { peers: {}, onRequestError: () => {}, onError: () => {} };
    const authenticate = (r: HttpT.AuthRequest) => { auths.push(r.entity); return r.headers.authorization ?? null; };
    const st = new MemoryStore();
    const plainS = await keep(H.serveHttp(one, opts(), quiet)), roledS = await keep(H.serveHttp(roled, opts(), { ...quiet, authenticate })),
      durableS = await keep(H.serveDurable(one, { ...opts(), ...quiet, store: st, generation: 1, peerAuth: "none", onNotice: (n: string) => { notices.push(n); } }));
    let id = 0;
    const post = async (s: { url: string }, e: string, more: Record<string, string> = {}): Promise<[number, string]> => {
      const r = await fetch(`${s.url}/v0/${encodeURIComponent(e)}/cli/Go`, { method: "POST", headers: { "content-type": "application/json", "message-id": `m${++id}`, "conversation-key": e.startsWith("#") ? e : `#${e}`, ...more }, body: '{"n":1}' });
      return [r.status, await r.text()];
    };
    for (const [what, s, more] of [["serveHttp", plainS, {}], ["serveHttp of a program with senders", roledS, { authorization: "A" }], ["serveDurable", durableS, {}]] as const) {
      const first = await post(s, "a", more);
      must(first[0] === 200, `${what}: the first name gives ${first.join(" ")}`);
      const was = bytes(st);
      asked.length = 0;
      for (const m of [{}, { "message-id": "k1", "idempotency-key": "k1" }, { "message-id": "k1", "idempotency-key": "k1" }]) {
        const [status, text] = await post(s, "#a", { ...more, ...m } as Record<string, string>);
        must(status === 409 && text === BODY, `${what}: a second name of a key gives ${status} ${text}`);
      }
      must(json(asked) === '["#a","#a","#a"]', `${what}: three requests ask for the key of ${asked.join()}`);
      must(bytes(st) === was, `${what}: a refusal is stored`);
      // a refusal that another runtime of the host gave, passed on by the step
      for (const at of ["step", "key"]) {
        pass = at;
        const [status, text] = await post(s, `other ${at}`, { ...more, "conversation-key": `#other ${at}` });
        pass = "";
        must(status === 500 && text !== BODY, `${what}: a refusal of another runtime, from the ${at}, gives ${status} ${text}`);
      }
    }
    // with senders: who may not send learns nothing of the key, and a read is refused as a message is
    for (const [e, who] of [["#a", "B"], ["free", "B"], ["#a", ""], ["free", ""]]) {
      const [status, text] = await post(roledS, e, who ? { authorization: who } : {});
      must(status === (who ? 403 : 401) && !text.includes(TAKEN), `a caller who may not send to '${e}' gets ${status} ${text}`);
    }
    const read = async (e: string) => { const r = await fetch(`${roledS.url}/v0/${encodeURIComponent(e)}/cli/N`, { headers: { authorization: "A", "conversation-key": e.startsWith("#") ? e : `#${e}` } }); return `${r.status} ${await r.text()}`; };
    must(await read("#a") === `409 ${BODY}` && (await read("a")).startsWith("200") && (await read("new")).startsWith("200"), `a read of a second name gives ${await read("#a")}`);

    // a VIZ sender whose message is refused so: lost after its tries, and its host is told the code
    const told: string[] = [], lost: string[] = [];
    const tries = { attempts: 2, retryDelay: 1 };
    const mem = await keep(H.serveHttp(teller, {}, { peers: { cli: plainS.url }, ...tries, onLost: (o, why) => { lost.push(`${o.entity} ${why}`); } }));
    mem.runtime.receive("#a", "top", "Do", []);
    must(await until(() => lost.length > 0) && lost[0].startsWith("#a ") && lost[0].includes(`409 ${TAKEN}`), `serveHttp's sender is told ${json(lost)}`);
    const sst = new MemoryStore(), dur = await keep(H.serveDurable(teller, { store: sst, generation: 1, peers: { cli: durableS.url }, peerAuth: "none", ...tries, onNotice: (n: string) => { told.push(n); } }));
    dur.runtime.receive("#a", "top", "Do", [], { id: "d1" });
    must(await until(() => told.some((n) => n.includes("settled lost"))) && told.filter((n) => n.includes("settled lost")).length === 1 && told.some((n) => n.includes("settled lost") && n.includes("'#a'") && n.includes(TAKEN)), `serveDurable's sender is told ${json(told)}`);
    must(!sst.outbox("#a").some((x) => json(x).includes("unsettled")), "the refused unit is not settled");
    void D;
  } finally { for (const s of opened.reverse()) await s.close(); }
}

const GATES: Record<string, (m: Mod) => void | Promise<void>> = { inProcess, races, stored, crashes, pairs, same, overHttp };
const SAYS: Record<string, string> = {
  inProcess: "in process: one Ok for a key, whatever the names; the second name is refused at every entry, and leaves nothing",
  races: "in process: an entry from inside instanceKey, a step or the clock, and an entry that an error cut",
  stored: "the durable runtime: the refusal stores and keeps nothing; the restart finds the owner of a key and asks for none",
  crashes: "the durable runtime: a commit that throws, applied or not, in the run that goes on and in the next; an entry that commits nothing",
  pairs: "a stored pair goes on, told once, and a third name is refused",
  same: "names with different keys, and a component without keys: the store, byte for byte, and the answers of the version before",
  overHttp: "over both adapters: 409 with one text, after the sender and allow; the host of a VIZ sender is told the code of the unit lost",
};
for (const [name, f] of Object.entries(GATES)) {
  let why = "";
  try { await f({ R: runtime, H: httpOf, D: durable }); } catch (e) { why = (e as Error).message; }
  line(!why, `${SAYS[name]}${why ? `: ${why}` : ""}`);
}

const RT = "runtime/index.ts" as const, DUR = "runtime/durable/index.ts" as const, HTTP = "runtime/http.ts" as const, FRONT = "runtime/http-frontend.ts" as const;
const MUTANTS: (Mutation & { gate: string | null })[] = [
  { gate: null, name: "none", file: RT, from: "  private keyOf(entity: string): string {", to: "  private keyOf(entity: string): string {" },
  { gate: "inProcess", name: "a second name of a key makes an instance", file: RT, from: "?.some((x) => x !== entity)) throw new InstanceKeyTaken", to: "?.some((x) => x !== entity) && false) throw new InstanceKeyTaken" },
  { gate: "inProcess", name: "a read is not tested", file: RT, from: "const s = inst ? inst.state : this.initial(entity);", to: "const s = inst ? inst.state : (this.initialOf(entity) as { state: State }).state;" },
  { gate: "inProcess", name: "the refusal names the other entity", file: RT, from: "is another instance's: two instances never have one key`", to: "is that of '${(runtime as unknown as { owners: Map<string, string[]> }).owners.get(key)}'`" },
  { gate: "inProcess", name: "a removed instance keeps its key", file: RT, from: "if (!d) { this.freeKey(entity, had); this", to: "if (!d) { this" },
  { gate: "inProcess", name: "one of a pair removed frees the key of both", file: RT, from: "filter((x) => x !== entity);\n    if (left", to: "filter(() => false);\n    if (left" },
  { gate: "inProcess", name: "a pair is told at every import", file: RT, from: "    if (had.includes(entity)) return [];\n", to: "    if (had.includes(entity)) return had.filter((x) => x !== entity);\n" },
  { gate: "inProcess", name: "a pair is told to no one", file: RT, from: "if (pair.length && !settling) console.error(", to: "if (false) console.error(" },
  { gate: "races", name: "the key is claimed after the clock", file: RT, from: "      if (inst.state.ik !== undefined) this.ownKey(entity, inst.state.ik as string);\n      try { if (this.sem.timed) inst.state.now = inst.made = this.now(entity); }", to: "      try { if (this.sem.timed) inst.state.now = inst.made = this.now(entity); if (inst.state.ik !== undefined) this.ownKey(entity, inst.state.ik as string); }" },
  { gate: "races", name: "an entry that the clock cut keeps its claim", file: RT, from: "catch (e) { this.freeKey(entity, inst.state.ik); throw e; }", to: "catch (e) { throw e; }" },
  { gate: "stored", name: "the restart does not read the keys", file: DUR, from: "others = k === undefined ? [] : this.inner.ownKey(x, k);", to: "others: string[] = [];" },
  { gate: "stored", name: "a refused name stays in the memory of the run", file: DUR, from: "throw this.unkept(x, known0, thrown);", to: "throw thrown;" },
  { gate: "stored", name: "a refused tick stays in the memory of the run", file: DUR, from: "throw this.unkept(x, known0, (refusal as { e: unknown }).e);", to: "throw (refusal as { e: unknown }).e;" },
  { gate: "crashes", name: "the claim of a commit that threw is never given up", file: DUR, from: "      if (!this.payloadOf(D).inst) this.inner.importInstance(y, null);\n", to: "" },
  { gate: "crashes", name: "a commit that threw frees the key at once", file: DUR, from: "    if (!P.inst && inst) this.unsure.add(x);\n", to: "" },
  { gate: "crashes", name: "a store that cannot say frees the key", file: DUR, from: "try { D = this.store.read(y); } catch { continue; }", to: "try { D = this.store.read(y); } catch { this.unsure.delete(y); this.inner.importInstance(y, null); continue; }" },
  { gate: "crashes", name: "an entry that commits nothing keeps its claim", file: DUR, from: "      this.endKey(x);\n", to: "" },
  { gate: "crashes", name: "a tick that commits nothing keeps its claim", file: DUR, from: "      this.mem(x).none = !P.inst;\n", to: "" },
  { gate: "stored", name: "an instance made gives up its key", file: DUR, from: "      if (inst) m.none = false;\n", to: "" },
  { gate: "pairs", name: "a stored pair is told to no one", file: DUR, from: "for (const [k, names] of pairs) giveNotice(this.opts, pairText(k, names));", to: "" },
  { gate: "overHttp", name: "check 6a and the instance ask for the key apart", file: RT, from: "a?.entity === entity ? a.key : this.keyOf(entity)", to: "this.keyOf(entity)" },
  { gate: "overHttp", name: "serveHttp answers the refusal as an error", file: HTTP, from: "        if (keyTaken(e, runtime, entity)) { reply(409, KEY_TAKEN_ANSWER); return; }\n", to: "" },
  { gate: "overHttp", name: "serveDurable answers the refusal as an error", file: HTTP, from: "        if (taken) { reply(409, KEY_TAKEN_ANSWER); return; }\n", to: "" },
  { gate: "overHttp", name: "the refusal of another runtime is this one's", file: HTTP, from: " && heldBy(e, \"runtime\") === runtime && heldBy(e, \"entity\") === entity;", to: ";" },
  { gate: "overHttp", name: "a message with a sender is answered as an error", file: FRONT, from: "if (!other(e)) fault(e, \"the step failed\");", to: "fault(e, \"the step failed\");" },
  { gate: "overHttp", name: "a read is answered as an error", file: FRONT, from: "if (!other(e)) failed(e, \"the read failed\");", to: "failed(e, \"the read failed\");" },
  { gate: "overHttp", name: "serveHttp's sender takes the refusal for an answer", file: HTTP, from: "if (res.status < 500 && !none) {", to: "if (res.status < 500) {" },
  { gate: "overHttp", name: "serveHttp's sender does not tell the code", file: HTTP, from: "why = `HTTP ${res.status}${none ?", to: "why = `HTTP ${res.status}${false ?" },
  { gate: "overHttp", name: "serveDurable's sender is not told of a unit lost", file: DUR, from: "    if (c && how === \"lost\") giveNotice(", to: "    if (false) giveNotice(" },
  { gate: "overHttp", name: "serveDurable's sender is not told why", file: HTTP, from: "        last = h.words = `the last answer", to: "        last = `the last answer" },
];
console.log("[the mutations: each must fail its gate]");
let copies = 0;
await eachMutant(MUTANTS, async (x, _check, loadFile) => {
  const m = x as (typeof MUTANTS)[number];
  const mod: Mod = { R: (await loadFile(RT)) as typeof RuntimeT, D: (await loadFile(DUR)) as typeof DurableT, H: (await loadFile(HTTP)) as typeof HttpT };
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
