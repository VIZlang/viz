// The end of Theorem 1' (docs/design/durable-proof.md 4.3 and 4.7): which run of the model has what the runtime did with a copy of a client's message.
//   1. Some run always does the same: the client sends a copy that runs the handler anew, and a copy answered from its record is no visible step.
//   2. The run that has the copies as such (`dup`, `resend`) is there where the client and the network could have done it, and the pure externals
//      answer alike (F7). Here: every sequence of takes of small contracts, and for each condition a case that has no such run without it.
//   3. The durable runtime tells a copy farther behind than Lemma CP allows, and none of these. What it forgot past the id horizon (Lemma CP3) makes it tell nothing that a run has.
//   4. The bounds of the lemmas against every run of small contracts: no copy is farther behind, and one is as far.
// The judge is a search of every run of the step function: the client sends the messages in the order of their first takes, when it likes.
//   tsx test/copy-runs.ts [--mutations]   (a judge with one of its rules undone, and a durable runtime that gives no answer to a copy: each must be noticed)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated, semantics } from "../../../test/conformance/harness.js";
import { Runtime } from "../src/runtime/index.js";
import { DurableRuntime } from "../src/runtime/durable/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";
import { copyReach } from "../src/runtime/place.js";

const argv = process.argv.slice(2), MUTATE = argv[0] === "--mutations";
if (argv.length > (MUTATE ? 1 : 0)) { console.error("usage: tsx test/copy-runs.ts [--mutations]"); process.exit(2); }
type Sem = ReturnType<typeof semantics>;
type Queue = { m: string; a: string[] }[];
type State = { v: Record<string, unknown>; ci: Queue[]; cv?: { k: string; ci: Queue }[][] };
/** a message that comes, on a keyed port with its key; or what is due (`isDue`): the component's timer (`FIRE`, no port), or a timeout of the contract */
type In = [port: string, msg: string, values: string[], id: string, key?: string];
const FIRE: In = ["", "t", [], ""], isDue = (x: In) => x[3] === "";
/** what a take, or a timer's step, gave: the variable `n`, the outcome, the answers that the host gave, and the messages that the component sent, each with its port, name, key and values (one that `new` made by its number in the run: each runtime makes its own) */
interface Seen { n: unknown; outcome: string; asked: boolean[]; sent: string[] }
/** the rules of the judge that a mutation can undo; `answers`: that the durable runtime of `play` answers a copy */
interface Judge { copies: boolean; memo: boolean; values: boolean; answers: boolean }
const RULES: Judge = { copies: true, memo: true, values: true, answers: true };
let mute = false;
let nodes = 0;
/** Whether some run of the step function takes `order` and gives `seen`. `anew`: a copy that ran the handler may be a message that the client sent anew. A value `^k` of a message is the
 *  one that the component sent at the take `k`: in the run it is the client that says which value it sends, and the take `k` must then give it */
function some(sem: Sem, order: In[], seen: Seen[], anew: boolean, rules = RULES): boolean {
  const first = order.map((x, k) => (anew && seen[k]!.outcome === "received") || order.findIndex((y) => y[0] === x[0] && y[3] === x[3] && y[4] === x[4]) === k), todo = new Map<string, In[]>(), nameOf = (x: In) => JSON.stringify([x[0], x[4]]);
  order.forEach((x, k) => { if (first[k] && !isDue(x)) todo.set(nameOf(x), [...(todo.get(nameOf(x)) ?? []), x]); });
  // the queues of the clients: of each port, and on a keyed port of each conversation
  const ports = [...todo.values()].map(([x]) => ({ port: x![0], ...(x![4] === undefined ? {} : { key: x![4] }) })), sends = [...todo.values()], past = new Set<string>(), step = (s: State, a: object, asked: boolean[] = []) => { try { const r = sem.step(s as never, a as never, asked) as unknown as { k: string; state: State; outcome?: string; events: { port: string; dir: string; msg: string; args?: string[]; values?: string[] }[] }; return r.k === "ok" ? r : null; } catch { return null; } };
  const names = ["#0", "#1", "#2", "#3", "#new"], network = ["dup", ...(sem.faults.some((f) => f.kind === "loss") ? ["lose"] : [])];
  const inQueue = (s: State, port: string, key?: string): Queue => { const i = sem.ports.findIndex((p) => p.name === port); return (key === undefined ? s.ci[i] : s.cv![i]!.find((c) => c.k === key)?.ci) ?? []; };
  /** `said`: the value that the client chose for each `^k`, and `gave`: what the take k gave */
  const go = (s: State, k: number, sent: number[], said: Record<string, string>, gave: string[][]): boolean => {
    if (k === order.length) return Object.entries(said).every(([x, v]) => !rules.values || gave[Number(x.slice(1))]?.includes(v));
    const name = JSON.stringify([s, k, sent, said, gave]);
    if (past.has(name)) return false;
    past.add(name); nodes++;
    const x = order[k]!;
    if (isDue(x)) {
      const r = step(s, x[0] ? { type: "timeout", port: x[0], msg: x[1], ...(x[4] === undefined ? {} : { key: x[4] }) } : { type: "timer", timer: x[1] }, seen[k]!.asked);
      if (r && r.state.v.n === seen[k]!.n && go(r.state, k + 1, sent, said, [...gave, []])) return true;
      for (const ms of [5000, 1000]) { const later = step(s, { type: "advance", ms }); if (later && go(later.state, k, sent, said, gave)) return true; }
    }
    const [port, msg, values, , key] = x, want = values.map((v) => said[v] ?? v), i = sem.ports.findIndex((p) => p.name === port), mine = key === undefined ? {} : { key };
    const far = isDue(x) ? 0 : sem.ports[i]!.contract.orderNone || sem.faults.some((f) => f.kind === "reorder" && f.ports.includes(i)) ? 4 : 1;
    for (let index = 0; index < far; index++) {
      const m = inQueue(s, port, key)[index];
      if (!m || m.m !== msg || JSON.stringify(m.a) !== JSON.stringify(want)) continue;
      const r = step(rules.memo ? s : { ...s, px: [] } as State, { type: "deliver", port, ...mine, ...(index ? { index } : {}) }, seen[k]!.asked);
      if (!r || (r.outcome ?? "received") !== seen[k]!.outcome || r.state.v.n !== seen[k]!.n) continue;
      if (go(r.state, k + 1, sent, said, [...gave, r.events.filter((x) => x.dir === "!").flatMap((x) => x.args ?? x.values ?? [])])) return true;
    }
    for (const [pi, p] of ports.entries()) {
      const m = sends[pi]![sent[pi]!];
      if (!m) continue;
      const open = m[2].find((v) => v.startsWith("^") && said[v] === undefined);
      // (a value that the component gave is what it gave, and before that any name that the client likes)
      for (const v of open === undefined ? [""] : gave[Number(open.slice(1))] ?? names) {
        const more = open === undefined ? said : { ...said, [open]: v }, r = step(s, { type: "env_send", ...p, msg: m[1], values: m[2].map((x) => more[x] ?? x) });
        if (r && go(r.state, k, sent.map((x, j) => x + Number(j === pi)), more, gave)) return true;
      }
    }
    for (const p of ports) { const r = step(s, { type: "env_receive", ...p }); if (r && go(r.state, k, sent, said, gave)) return true; }
    // the network, and a client that sends its last message again
    if (rules.copies) for (const p of ports) for (const a of [{ type: "resend", ...p }, ...network.flatMap((type) => inQueue(s, p.port, p.key).map((_m, index) => ({ type, ...p, queue: "to_component", index })))]) { const r = step(s, a); if (r && go(r.state, k, sent, said, gave)) return true; }
    return false;
  };
  return go((sem.initial() as unknown as { state: State }).state, 0, ports.map(() => 0), {}, []);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-copy-runs-"));
let bad = 0, n = 0;
const ok = (good: boolean, what: string) => { n++; if (!good) bad++; if (!good || !what.startsWith("  ")) console.log(`  ${good ? "ok  " : "FAIL"} ${what.trim()}`); };
/** what both runtimes do with `order`, with a host that answers by `answers(value, how many times it was asked of it before)`, and what the durable one tells */
async function play(name: string, svc: string, comp: string, order: In[], answers: (v: string, nth: number) => boolean, more: { idHorizon?: number } = {}): Promise<{ sem: Sem; seen: Seen[]; told: string[]; same: boolean }> {
  const pair = load(svc, comp), gen = await loadGenerated(pair, tmp, name.replace(/\W+/g, "-").slice(0, 50)), told: string[] = [];
  const run = (durable: boolean): Seen[] => {
    const nth = new Map<string, number>(), sent: { id: string; ref?: string; port: string; msg: string; key?: string; values: string[] }[] = [];
    const given = new Set(order.flatMap((x) => [...x[2], x[4]])), made: string[] = [], named = (v: string) => { if (given.has(v)) return v; if (!made.includes(v)) made.push(v); return `new ${made.indexOf(v)}`; };
    let asked: boolean[] = [], now = 1000, generation = 0, copy = false;
    const base = { clock: () => now, schedule: (t: { generation: number }) => { generation = t.generation; }, onNotice: () => {}, externals: { ok: (v: unknown) => { const k = nth.get(v as string) ?? 0, a = answers(v as string, k); nth.set(v as string, k + 1); asked.push(a); return a; } } };
    const rt = durable ? new DurableRuntime(gen, { ...base, store: new MemoryStore(), generation: 1, copies: () => false, idHorizon: more.idHorizon, transport: (h) => { if (!(mute && copy)) sent.push(...(h.messages as never[])); h.done("taken"); }, onBreach: (_x, b) => { told.push(...b); } })
      : new Runtime(gen, { ...base, output: (m) => { sent.push(m as never); }, onBreach: () => {} });
    if (rt instanceof DurableRuntime) rt.start();
    const gave: string[][] = [];
    return order.map((x, at) => {
      const [port, msg, values, id, key] = x;
      copy = !isDue(x) && order.findIndex((y) => y[0] === port && y[3] === id) < at;
      asked = []; sent.length = 0;
      if (isDue(x)) now += 6000;
      const d = isDue(x) ? (port ? rt.timeout("x", port, msg, generation, key) : rt.fire("x", msg, generation)) : rt.receive("x", port, msg, values.map((v) => (v.startsWith("^") ? gave[Number(v.slice(1))]![0]! : v)), { id, ...(key === undefined ? {} : { key }), ...(durable ? { ack: () => {} } : {}) } as never);
      gave.push(sent.flatMap((m) => m.values));
      const out = sent.map((m) => JSON.stringify([m.port, m.msg, m.key ?? null, m.values.map(named)]));
      if (rt instanceof Runtime) for (const m of [...sent]) rt.settle("x", m.port, m.ref ?? m.id);
      const s = rt instanceof DurableRuntime ? rt.payload("x")!.inst!.state : rt.exportInstance("x")!.state;
      return { n: (s as unknown as State).v.n, outcome: d.outcome, asked, sent: out };
    });
  };
  const seen = run(false), other = run(true);
  return { sem: semantics(pair), seen, told, same: JSON.stringify(seen) === JSON.stringify(other) };
}
const E = "external pure ok(v: V): bool", A = (q: number, mode = "") => `type V = opaque\ncontract A { message P(v: V)${mode} queue ${q} protocol { initial I I ? P -> I } }\ncontract B { message P(v: V) message N protocol { initial I I ? P -> I I ? N -> I } }\n`;
const svc = (q: number, o: { mode?: string; dedup?: boolean; faults?: string; b?: boolean } = {}) => `${A(q, o.mode)}service S { provides a: A${o.dedup ? " dedup" : ""}${o.b ? " provides b: B" : ""} ${E} faults { ${o.faults ?? "dup 1 on a"} } }`;
const ONE = "component C for S { var n: int[0..2] = 0  on a?P(v) { if ok(v) { n = 1 } else { n = 2 } } }";
const TWO = "component C for S { var n: int[0..2] = 0  var w: V  on a?P(v) { w = none  if ok(v) { n = 1 } else { n = 2 } }  on b?P(v) { w = v  if ok(v) { n = 1 } else { n = 2 } }  on b?N { } }";
const again = (x: string) => (v: string, nth: number) => v !== x || nth === 0, alike = (v: string) => v !== "#1";
const a = (v: string, id: string): In => ["a", "P", [v], id], b = (v: string, id: string): In => ["b", "P", [v], id];
/** the cases: `copy`, whether a run has the copies as such when the host answers the value `x` in two ways. When it answers alike, each has one */
const CASES: { what: string; svc: string; comp: string; order: In[]; x: string; copy: boolean; kept?: true }[] = [
  { what: "the copy of a message behind a later one", svc: svc(2), comp: ONE, order: [a("#a", "m1"), a("#b", "m2"), a("#a", "m1")], x: "#a", copy: false },
  { what: "the copy of the last message, whose values the runtime keeps", svc: svc(2), comp: ONE, order: [a("#a", "m1"), a("#b", "m2"), a("#b", "m2")], x: "#b", copy: true, kept: true },
  { what: "a later message with a value that a variable had when the original came", svc: svc(2, { b: true }), comp: TWO, order: [b("#v", "b1"), ["b", "N", [], "b2"], a("#a", "m1"), a("#v", "m2"), a("#a", "m1")], x: "#v", copy: false },
  { what: "a later message with a value that came and left on another port in between", svc: svc(2, { b: true }), comp: TWO, order: [a("#a", "m1"), b("#v", "b1"), b("#c", "b2"), b("#d", "b3"), a("#v", "m2"), a("#a", "m1")], x: "#v", copy: false },
  { what: "the same on a port with `dedup`, where the copy is answered from its record", svc: svc(2, { b: true, dedup: true }), comp: TWO, order: [a("#a", "m1"), b("#v", "b1"), b("#c", "b2"), b("#d", "b3"), a("#v", "m2"), a("#a", "m1")], x: "#v", copy: false },
  { what: "under `order none`, the copy of a message four back", svc: svc(2, { mode: " order none" }), comp: ONE, order: [a("#a", "m1"), a("#b", "m2"), a("#c", "m3"), a("#d", "m4"), a("#a", "m1")], x: "#a", copy: false },
  // (the conversation ended with its message, so a `resend` is none: the copy was made before, and waited)
  { what: "the copy of a message whose conversation has ended, with a timer's step in between and no message", svc: `type V = opaque\ncontract A { key k: V message P(v: V) queue 2 protocol { initial I I ? P -> E } }\nservice S { provides a: A max 2 ${E} faults { dup 1 on a } time { timer lag 1s } }`,
    comp: "component C for S { timer t  var n: int[0..2] = 0  var c: int[0..3] = 0  on a[k]?P(v) { if c == 0 { start t after 5s }  if ok(v) { n = 1 } else { n = 2 } }  on t { c = 1 } }", order: [["a", "P", ["#a"], "m1", "#1"], FIRE, ["a", "P", ["#a"], "m1", "#1"]], x: "#a", copy: false },
  { what: "no copy, and a value that comes back", svc: svc(2, { b: true }), comp: TWO, order: [a("#a", "m1"), b("#v", "b1"), b("#c", "b2"), a("#v", "m2")], x: "#v", copy: true },
];
async function cases(rules = RULES, say = true): Promise<number> {
  const was = bad;
  mute = !rules.answers;
  for (const c of CASES) {
    const r = await play(c.what, c.svc, c.comp, c.order, again(c.x)), fair = await play(c.what, c.svc, c.comp, c.order, () => true), pre = say ? "" : "  ";
    ok(r.same && fair.same && !r.told.length && !fair.told.length, `${pre}${c.what}: both runtimes do the same, and tell nothing (${r.told.join("; ")})`);
    ok(r.seen.some((s) => s.asked.includes(false)) === !c.kept, `${pre}${c.what}: the host is ${c.kept ? "not asked again" : "asked again, and answers otherwise"}`);
    // (a copy that is answered from its record is no visible step: the run is of the others)
    const seen = r.seen.filter((s) => s.outcome !== "replayed"), order = c.order.filter((_x, k) => r.seen[k]!.outcome !== "replayed");
    ok(some(r.sem, order, seen, true, rules), `${pre}${c.what}: some run does what the runtime did, with each copy sent anew`);
    ok(some(r.sem, c.order, r.seen, false, rules) === c.copy, `${pre}${c.what}: ${c.copy ? "some" : "no"} run has the copy as a copy, where the host answers in two ways`);
    ok(some(fair.sem, c.order, fair.seen, false, rules), `${pre}${c.what}: some run has it, where the host answers alike`);
  }
  // a message in between that carries a value which the component made since: the client could not have sent it before. Nobody is at fault, and nothing is told
  const S = `type V = opaque\ncontract A { message P(v: V) message R(v: V) queue 2 protocol { initial I I ? P -> I I ! R -> I } }\nservice S { provides a: A faults { dup 1 on a } }`, C = "component C for S { var n: int[0..2] = 0  var t: V  on a?P(v) { t = new  send a!R(t) } }";
  for (const [what, v, has] of [["a value that the component made since", "^0", false], ["a value of the client's own", "#b", true]] as const) {
    const order = [a("#a", "m1"), a(v, "m2"), a("#a", "m1")], r = await play(`learned ${what}`, S, C, order, () => true), pre = say ? "" : "  ";
    ok(r.same && !r.told.length, `${pre}a copy behind a message with ${what}: both runtimes take it, and tell nothing (${r.told.join("; ")})`);
    ok(some(r.sem, order, r.seen, false, rules) === has && some(r.sem, order, r.seen, true, rules), `${pre}a copy behind a message with ${what}: ${has ? "some" : "no"} run has it as a copy, and some run has it sent anew`);
  }
  // a client that has to wait: after P it may send X, and P again only once it has R. The ends do not take strict turns, so the bound is `queue` - 1, and nothing is told (OP-14)
  const W = (wait: boolean) => `type V = opaque\ncontract A { message P(v: V) message X message R queue 2 protocol { initial I I ? P -> W W ? X -> I W ! R -> I ${wait ? "" : "I ? X -> I W ? P -> W "}} }\nservice S { provides a: A faults { dup 1 on a } }`, K = "component C for S { var n: int[0..2] = 0  on a?P(v) { send a!R }  on a?X { } }";
  for (const wait of [true, false]) {
    const order = [a("#a", "m1"), a("#b", "m2"), a("#a", "m1")], r = await play(`waits ${wait}`, W(wait), K, order, () => true), pre = say ? "" : "  ", what = `a copy behind a message that the client ${wait ? "may send only after an answer" : "need not wait to send"}`;
    ok(r.same && !r.told.length, `${pre}${what}: both runtimes take it, and tell nothing (${r.told.join("; ")})`);
    ok(some(r.sem, order, r.seen, false, rules) === !wait && some(r.sem, order, r.seen, true, rules), `${pre}${what}: ${wait ? "no" : "some"} run has it as a copy, and some run has it sent anew`);
  }
  // a timeout of the contract ends the conversation with what is in its queues, a copy too (OP-14)
  for (const due of [true, false]) {
    const order: In[] = [["a", "P", ["#a"], "m1", "#1"], ...(due ? [["a", "T", [], "", "#1"] as In] : []), ["a", "P", ["#a"], "m1", "#1"]], pre = say ? "" : "  ", what = `a copy ${due ? "after the timeout that ended" : "with no timeout in"} the conversation of its message`;
    const r = await play(`timeout ${due}`, `type V = opaque\ncontract A { key k: V message P(v: V) message T queue 2 protocol { initial I I ? P -> J J ? P -> J J after 5s ? T -> E } }\nservice S { provides a: A max 2 faults { dup 1 on a } time { timer lag 1s } }`, "component C for S { var n: int[0..2] = 0  on a[k]?P(v) { }  on a[k]?T { } }", order, () => true);
    ok(r.same && !r.told.length, `${pre}${what}: both runtimes take it, and tell nothing (${r.seen.map((x) => x.outcome).join()}; ${r.told.join("; ")})`);
    ok(some(r.sem, order, r.seen, false, rules) === !due && some(r.sem, order, r.seen, true, rules), `${pre}${what}: ${due ? "no" : "some"} run has it as a copy, and some run has it sent anew`);
  }
  // a budget that is too small for a copy within the bound (OP-14): each message past `queue` - 1 was lost and came by a copy of its own, and each that overtakes spends a `reorder`
  for (const [what, faults, has, hasNot] of [["a second copy, where the message that was lost needed a `dup` too", "dup 2 on a, loss 1 on a", "0120", "01200"], ["a copy behind more messages than can overtake it", "dup 1 on a, reorder 1 on a", "0120", "01230"]] as const) for (const ids of [has, hasNot]) {
    const order = [...ids].map((c) => a(`#${c}`, `m${c}`)), r = await play(`budget ${faults} ${ids}`, svc(2, { faults }), ONE, order, () => true), pre = say ? "" : "  ";
    ok(r.same && !r.told.length, `${pre}${what} (${ids}): both runtimes take it, and tell nothing (${r.told.join("; ")})`);
    ok(some(r.sem, order, r.seen, false, rules) === (ids === has) && some(r.sem, order, r.seen, true, rules), `${pre}${what} (${ids}): ${ids === has ? "some" : "no"} run has it as a copy, and some run has it sent anew`);
  }
  // a message that was turned away, and is taken by its copy, is not behind what came since
  const T = (q: number, dup: number, key: boolean) => `type V = opaque\ncontract A { ${key ? "key k: V " : ""}message S message P(v: V) message D(v: V) message G queue ${q} protocol { initial I I ? S -> I I ? P -> I I ? D -> I I ! G -> J J ? P -> I } }\nservice S { provides a: A${key ? " max 9" : ""} faults { dup ${dup} on a } }`;
  const K2 = (at: string) => `component C for S { var n: int[0..2] = 0  on a${at}?S { send a${at}!G } on a${at}?P(v) { } on a${at}?D(v) { } }`;
  // (the component answers S with G, which crosses D: it takes no D until it has taken a P.) The same once the runtime has forgotten a message, where its copy comes as a new one (Lemma CP3): no copy that a run has is told. `#a.P1`: the message P1 on the key #a
  // (not for the judges with a rule undone: the searches are the longest, and the cases above show each)
  if (say) for (const [what, q, dup, ids, idHorizon, has, told] of [
    ["a copy behind a message that came since and one that was turned away before", 2, 2, "S0 D1 P2 D1 P3 P2", undefined, true, false],
    ["the copy of one whose id has gone", 2, 2, "#a.P1 #b.P2 #b.P3 #b.P4 #b.P5 #a.P6 #a.P1 #a.P7 #a.P6", 4, true, false],
    ["the copy of one that was turned away, and whose mark went since", 2, 2, "#a.S0 #a.D1 #a.P2 #b.S0 #b.D3 #b.D4 #b.D5 #b.D6 #a.D1 #a.P7 #a.P2", 4, true, false],
    ["the copy of one that was turned away, and whose mark went before", 2, 2, "#a.S0 #a.D1 #b.S0 #b.D3 #b.D4 #b.D5 #b.D6 #a.P2 #a.D1 #a.P7 #a.P2", 4, true, false],
    ["one queue, and as few ids kept as a copy can come behind", 3, 4, "S0 D1 D2 P3 D1 D2 P4 P5 P3 P6 P4", 4, true, false],
    ["the copies of two whose ids have gone, where one can come", 2, 3, "#a.P1 #a.P2 #b.P3 #b.P4 #b.P5 #b.P6 #a.P7 #a.P1 #a.P2 #a.P8 #a.P7", 4, false, true],
    ["a copy farther than one of a new message can come, after an id has gone", 2, 2, "#b.P3 #b.P4 #b.P5 #b.P6 #a.P1 #a.P2 #a.P7 #a.P1", 4, false, false],
    ["the same before one has gone", 2, 2, "#b.P3 #b.P4 #b.P5 #b.P6 #a.P1 #a.P2 #a.P7 #a.P1", undefined, false, true],
  ] as const) {
    const keyed = ids.includes("."), order = ids.split(" ").map((w): In => { const [key, id] = keyed ? w.split(".") as [string, string] : [undefined, w] as const; return ["a", id![0]!, id![0] === "S" ? [] : [`#${id![1]}`], `${key ?? ""}${id}`, ...(key === undefined ? [] : [key]) as [string?]]; });
    const r = await play(`gone ${what}`, T(q, dup, keyed), K2(keyed ? "[k]" : ""), order, () => true, { idHorizon }), pre = say ? "" : "  ";
    ok(r.same && r.told.length === Number(told), `${pre}${what} (${ids}; idHorizon ${idHorizon ?? 4096}): ${told ? "the durable runtime tells it" : "nothing is told"} (${r.seen.map((x) => x.outcome).join()}; ${r.told.join("; ")})`);
    ok(some(r.sem, order, r.seen, false, rules) === has && some(r.sem, order, r.seen, true, rules), `${pre}${what}: ${has ? "some" : "no"} run has it as a copy, and some run has it sent anew`);
  }
  return bad - was;
}
/** Every sequence of takes of a contract whose client may send at any time, up to `len` of them, with a host that answers alike: a run has the copies as such exactly where each is within `copyReach`
 *  and the budgets have what it takes, and the durable runtime tells those that are farther */
async function sequences(rules = RULES, say = true, len = 5): Promise<number> {
  const was = bad;
  for (const [q, dup, loss] of [[1, 1, 0], [1, 2, 1], [2, 1, 0], [2, 2, 0], [2, 2, 1], [3, 1, 0], [3, 2, 0]] as const) {
    const text = svc(q, { faults: `dup ${dup} on a${loss ? ", loss 1 on a" : ""}` }), ids = ["#0", "#1", "#2", "#3", "#4"], twice = ["#0", "#1", "#0", "#2", "#1"];
    const all: number[][] = [], grow = (w: number[], top: number, copies: number) => { if (w.length) all.push(w); if (w.length < len) for (let k = 0; k <= top; k++) if (k === top || copies < dup) grow([...w, k], top + Number(k === top), copies + Number(k < top)); };
    grow([], 0, 0);
    let has = 0, told = 0, wrong = "";
    for (const w of all.filter((x) => new Set(x).size < x.length && x.at(-1)! <= Math.max(...x.slice(0, -1)))) {
      const of = (values: string[]) => w.map((k) => a(values[k]!, `m${k}`)), name = `any time ${q} ${dup} ${loss}`, r = await play(name, text, ONE, of(ids), alike), two = await play(name, text, ONE, of(twice), alike), reach = copyReach(r.sem, 0);
      // how many messages came first between the first take of each copy's message and it
      const between = (k: number, j: number) => new Set(w.slice(w.indexOf(k) + 1, j).filter((y) => w.indexOf(y) > w.indexOf(k))).size, far = Math.max(...w.map(between)), within = far <= reach;
      // (past `queue` - 1 of them, one was lost and came by a copy, for which the `dup` budget must have a place too)
      const could = within && w.length - new Set(w).size + Math.max(0, far - (q - 1)) <= dup, run = some(r.sem, of(ids), r.seen, false, rules);
      has += Number(run); told += Number(r.told.length > 0);
      // (each message with a value of its own, so that a run says which one each copy is of; and with values that come twice, where the memo has its part)
      if (run !== could || within === r.told.length > 0 || !some(r.sem, of(ids), r.seen, true, rules) || (could && !some(two.sem, of(twice), two.seen, false, rules))) wrong ||= `${w.join(" ")}: a run has it: ${run}, within the lemma: ${within}, told: ${r.told.join("; ") || "nothing"}`;
    }
    ok(!wrong, `${say ? "" : "  "}queue ${q}, dup ${dup}, loss ${loss}: every sequence of up to ${len} takes with a copy: ${has} have a run with the copies, ${told} are told${wrong ? `; WRONG ${wrong}` : ""}`);
  }
  return bad - was;
}
/** Lemmas CP, CP2 and CP3 against every run of the step function in which the client sends up to `max` messages, each with its number: behind how many others a copy is taken, by what each lemma counts. Each
 *  bound must hold, and be reached */
async function farthest(): Promise<void> {
  const message = "message P(v: int[0..5])", loop = "initial I I ? P -> I", turns = "initial I I ? P -> W W ! R -> I", away = "initial I I ? P -> I I ? D -> I I ! G -> J J ? P -> I";
  for (const [what, q, dup, loss, max, proto, reply] of [["any time", 1, 3, 1, 4, loop, ""], ["any time", 2, 2, 0, 5, loop, ""], ["any time", 2, 3, 1, 5, loop, ""], ["any time", 3, 3, 0, 5, loop, ""],
    ["in turns", 3, 3, 1, 5, turns, "message R"], ["some turned away", 2, 2, 0, 4, away, "message D(v: int[0..5]) message G"]] as const) {
    const sem = semantics(load(`contract A { ${message} ${reply} queue ${q} protocol { ${proto} } }\nservice S { provides a: A faults { dup ${dup} on a${loss ? `, loss ${loss} on a` : ""} } }`, `component C for S { on a?P(v) { ${reply && `send a!${proto === turns ? "R" : "G"}`} } ${proto === away ? "on a?D(v) { }" : ""} }`));
    // of each message answered: the others answered since (CP3), and of each taken: those first taken since that had not been answered before it (CP and CP2)
    interface At { s: State; n: number; since: Record<string, number[]>; fresh: Record<string, number[]>; answered: number[] }
    const first = (sem.initial() as unknown as { state: State }).state, past = new Set<string>(), far = [0, 0]; let at: At[] = [{ s: first, n: 0, since: {}, fresh: {}, answered: [] }], runs = 0;
    while (at.length) {
      const next: At[] = [];
      for (const x of at) for (const act of sem.enabled(x.s as never, (ty) => ((ty as { k: string }).k === "int" ? [x.n] : [null]) as never)) {
        if (act.type === "env_send" && (x.n >= max || (act.values ?? []).some((v) => v !== x.n))) continue;
        let r: { k: string; state: State; outcome?: string }; try { r = sem.step(x.s as never, act) as never; } catch { continue; }
        if (r.k !== "ok") continue;
        let { since, fresh, answered } = x; const n = x.n + Number(act.type === "env_send");
        if (act.type === "deliver") {
          const id = Number(x.s.ci[0]![0]!.a[0]), took = (r.outcome ?? "received") === "received", more = (of: Record<string, number[]>, add: boolean) => Object.fromEntries(Object.entries(of).map(([k, v]) => [k, !add || Number(k) === id || v.includes(id) ? v : [...v, id].sort()]));
          if (took && since[id]) far[1] = Math.max(far[1]!, since[id]!.length);
          if (took && fresh[id]) far[0] = Math.max(far[0]!, fresh[id]!.length);
          // (one that was turned away and is taken later is new to none that was first taken after it was answered: here to none at all, as the monitor has it)
          fresh = more(fresh, took && !answered.includes(id)); since = more(since, true);
          if (took) fresh[id] ??= [];
          since[id] ??= []; if (!answered.includes(id)) answered = [...answered, id].sort();
        }
        const name = JSON.stringify([r.state, n, since, fresh]); if (past.has(name)) continue;
        past.add(name); runs++; next.push({ s: r.state, n, since, fresh, answered });
      }
      at = next;
    }
    const bounds = [copyReach(sem, 0), copyReach(sem, 0, true)];
    ok(far.join() === bounds.join(), `queue ${q}, dup ${dup}, loss ${loss}, ${what}: in every run of up to ${max} messages a copy is taken behind ${far[0]} new messages at most, and behind ${far[1]} others: the lemmas say ${bounds.join(" and ")} (${runs} states)`);
  }
}
try {
  if (!MUTATE) { await cases(); await sequences(); await farthest(); console.log(bad ? `\n${bad} of ${n} FAILED` : `\nall ${n} checks passed (${nodes} states of the search)`); }
  else {
    let missed = 0;
    for (const [what, rules] of [["the judge where no copy is made", { copies: false }], ["the judge where the memo forgets each answer at once", { memo: false }], ["the judge where a value may be any other than the one that came", { values: false }], ["a durable runtime that gives no answer to a copy", { answers: false }]] as [string, Partial<Judge>][]) {
      const got = await cases({ ...RULES, ...rules }, false);
      console.log(`  ${got ? "ok  " : "FAIL"} ${what}: ${got} checks fail`); if (!got) missed++;
    }
    bad = missed; console.log(missed ? `\n${missed} FAILED` : "\neach is noticed");
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
