// The trace checker (src/trace, docs/design/item2-proof.md 3), gate G10:
//   1. the trace of a run is accepted, and the run that it is accepted for is one that `viz run` takes: random runs of the
//      corpus, of the broker's programs and of the small ones, written by test/trace-writer.ts;
//   2. against every run of the model (PO4-B, test/trace-reference.ts): on short traces of small programs, as they were, with
//      one change, and of components whose peers keep to nothing, the checker accepts and rejects as the reference does, and
//      names the same entry;
//   3. by hand: one trace, each change of it, and what is said of it; a trace whose form is broken is told apart, by its rule;
//   4. the cost of a long trace.
//   tsx test/trace-check.ts [--long]            --long: more runs, some minutes
//   tsx test/trace-check.ts --mutations [K/N] [name]  each change of the checker fails 2 or 3, or rejects a trace of 1. K/N: part K of N
import { deepStrictEqual } from "node:assert";
import { DslComponent } from "../src/check/impl.js";
import { run } from "../src/run/run.js";
import type { TraceEntry, TraceStep } from "../src/trace/form.js";
import { checkInstance, checkTrace, type Checked } from "../src/trace/index.js";
import { load, type Pair } from "../../../test/conformance/harness.js";
import { corpus } from "./broker-corpus.js";
import { named, program } from "./broker-gates.js";
import { ledgerPrograms } from "./broker-ledger-programs.js";
import { eachMutant, type Mutation } from "./mutant.js";
import { change, programs } from "./trace-programs.js";
import { reference } from "./trace-reference.js";
import { HEADER, chained, given, rng, text, wild, write, type Given } from "./trace-writer.js";

const LONG = process.argv.includes("--long"), at = process.argv.indexOf("--mutations"), MUTATE = at > 0, [PART, PARTS] = (/^\d+\/\d+$/.test(process.argv[at + 1] ?? "") ? process.argv[at + 1] : "1/1").split("/").map(Number), ONLY = MUTATE ? process.argv.slice(at + 1).find((x) => !/^\d+\/\d+$/.test(x)) : undefined;
let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const pairs = new Map<string, Pair>();
const pairOf = (p: { name: string; svc: string; comp: string }): Pair => { let x = pairs.get(p.name); if (!x) pairs.set(p.name, (x = load(p.svc, p.comp))); return x; };
/** the checker, or one with a change */
interface Lib { checkInstance: typeof checkInstance; checkTrace: typeof checkTrace }

// ---- what the checker says, in one text, and what is expected

const said = (c: Checked, code = false): string => (c.k === "accepted" ? "accepted" : c.k === "rejected" ? `rejected at ${c.why.entry}${code ? ` (${c.why.code})` : ""}` : `inconclusive (${c.why.code})`);
interface Case { name: string; want: string; got: (lib: Lib) => string }
const one = (name: string, pair: Pair, entries: TraceEntry[], want: string, limit?: number): Case => ({ name, want, got: (lib) => said(lib.checkInstance(pair.service, pair.component, "one", entries, limit ? { limit } : {}), /^rejected.*\(/.test(want)) });
const gotOf = (c: Case, lib: Lib): string => { try { return c.got(lib); } catch (e) { return `an error: ${(e as Error).message}`; } };
const wrong = (c: Case, lib: Lib): string | null => { const got = gotOf(c, lib); return got === c.want ? null : `${c.name}: ${got}, and not ${c.want}`; };
const LIB: Lib = { checkInstance, checkTrace };

// ---- 2. short traces, each with what the reference says of it

let big = 0;
/** a run of the program, changes of it, and steps that need no run */
function casesOf(p: typeof programs[number], seed: number, changes: number, most: number): Case[] {
  const out: Case[] = [], pair = pairOf(p), { entries } = write(pair, seed, { steps: 9, units: true }), rnd = rng(seed * 31 + 7);
  const add = (name: string, es: TraceEntry[]): void => {
    if (!es.length) return;
    const r = reference(pair, es, most);
    if (r.k === "big") big++; else out.push(one(name, pair, es, r.k === "accepted" ? "accepted" : `rejected at ${r.e + 1}`));
  };
  add(`${p.name}, run ${seed}`, entries);
  for (let n = 0; n < changes; n++) { const c = entries.length ? change(entries, rnd) : null; if (c) add(`${p.name}, run ${seed}, ${c[0]} (${n + 1})`, c[1]); }
  for (let n = 0; n < changes; n++) add(`${p.name}, no run ${seed} (${n + 1})`, given(pair, wild(pair, rnd, 3 + rnd(4))));
  return out;
}
const cases = (seeds: number, changes: number, most: number): Case[] => programs.flatMap((p) => Array.from({ length: seeds }, (_x, n) => casesOf(p, n + 1, changes, most)).flat());

// ---- 3. by hand

const SHOP = {
  name: "a shop",
  svc: `contract Cli { message Buy(b: bool)  message Ok  message No  queue 1  protocol { initial I  I ? Buy -> W  W ! Ok -> I  W ! No -> I } }
service S { provides cli: Cli  faults { dup 1, loss 1 }  time { timer lag 0ms } }`,
  comp: "component C for S { var sold: bool = false  timer late  on cli?Buy(b) { if b and not sold { sold = true  send cli!Ok } else { start late after 5ms } }  on late { send cli!No } }",
};
/** the same with nothing but a loss */
const LOSS = { ...SHOP, name: "a shop, and one loss", svc: SHOP.svc.replace("dup 1, loss 1", "loss 1") };
/** two purchases: the first is sold, the second is answered by the timer */
function shop(pair = pairOf(SHOP)): TraceEntry[] {
  const es = given(pair, [{ port: "cli", msg: "Buy", values: [true], id: "m1" }, { ms: 3 }, { port: "cli", msg: "Buy", values: [true], id: "m2" }, { ms: 5 }, { timer: "late" }]);
  const settled = (id: string, how: "taken" | "lost"): TraceEntry => { const { steps: _, ...e } = es[0]; return { ...e, kind: "settlement", settles: { ids: [id], how } }; };
  return chained([es[0], settled("o1", "taken"), es[1], es[2], settled("o2", "taken")]);
}
/** a call whose peer has 3ms to answer */
const CALL = {
  name: "a call with a contract timeout",
  svc: `contract B { key exchange  message Call  message Ok  message Unknown  queue 1  protocol { initial I  I ? Call -> W  W ! Ok -> D  W after 3ms ! Unknown -> D } }
contract P { message Ask  queue 1  protocol { initial I  I ? Ask -> I } }
service S { provides p: P  requires b: B  time { timer lag 1ms } }`,
  comp: "component C for S { var n: int[0..2] = 0  on p?Ask { if n == 0 { n = 1  send b!Call } }  on b?Ok { n = 2 }  on b?Unknown { n = 2 } }",
};
/** a run of a late `Ack` with a `Nack` behind it, which the runtime made once and no run of the model explains: the broker takes an `Ack` of j0 and sends j1, while an answer to
 *  a later delivery of j0 is on its way */
const BEHIND = {
  name: "a Nack behind a late Ack",
  svc: `type K = opaque
contract Deliver { key m: K  message Job(b: int[0..1])  message Ack  message Nack  queue 2  protocol { initial R  R ? Job -> W  W ! Ack -> R  W ! Nack -> R } }
contract Ctl { key m: K  message Go  queue 1  protocol { initial I  I ? Go -> I } }
contract Alarm { key m: K  message Bad  queue 1  protocol { initial I  I ! Bad -> E } }
service S { provides jobs: Deliver max 1  provides ctl: Ctl max 1  provides alarm: Alarm max 1  faults { redeliver on jobs }  property same: never alarm!Bad }`,
  comp: `component C for S per m: K {
  var n: int[0..5] = 0  var last: int[0..1] = 0
  on jobs?Job(b) {
    if n == 0 { n = 1 } else if n == 2 { n = 3  send jobs!Nack } else if n == 3 { n = 4  last = b  send jobs!Nack }
    else if n == 4 { n = 5  if b != last { send alarm!Bad }  send jobs!Ack } else { send jobs!Ack }
  }
  on ctl?Go { if n == 1 { n = 2  send jobs!Ack } } }`,
};
const job = (id: string, b: number): Given => ({ port: "jobs", msg: "Job", values: [b], id });
const BEFORE_J1: Given[] = [job("j0", 0), { port: "ctl", msg: "Go", values: [], id: "g1" }, job("j0", 0), job("j0", 0), job("j1", 1)];

const none = (id: string, port = "a", msg = "P"): Given => ({ port, msg, values: [], id });

function byHand(): Case[] {
  const pair = pairOf(SHOP), out: Case[] = [];
  const add = (name: string, want: string, f: (es: TraceEntry[]) => TraceEntry[] | void): void => { const es = shop(); out.push(one(name, pair, chained(f(es) ?? es), want)); };
  const step = (es: TraceEntry[], n: number) => es[n - 1].steps![0];
  add("the trace as it was", "accepted", () => {});
  // the list of docs/design/item2-proof.md 7.2, each rejected where no run explains it any more
  add("a message that the entry does not say it sent", "rejected at 1", (es) => { step(es, 1).sent = []; return [es[0], ...es.slice(2)]; });
  add("the first purchase left out", "rejected at 1", (es) => es.slice(1));
  add("the settlement of the first answer left out", "accepted", (es) => [es[0], ...es.slice(2)]);
  add("the second purchase left out", "rejected at 3", (es) => [es[0], es[1], ...es.slice(3)]);
  add("two entries exchanged", "rejected at 3", (es) => [es[0], es[1], es[3], es[2], es[4]]);
  add("another state after a step", "rejected at 3", (es) => { (step(es, 3).after as { v: { sold: boolean } }).v.sold = false; });
  add("another state of the timer", "rejected at 3", (es) => { (step(es, 3).after as { tm: (number | null)[] }).tm[0]!++; });
  add("an answer that nothing was asked for", "rejected at 4", (es) => { step(es, 4).sent.push({ port: "cli", msg: "Ok", values: [], id: "o9" }); });
  add("an answer that the entry does not say", "rejected at 1", (es) => { step(es, 1).sent = []; });
  add("another event", "rejected at 1", (es) => { step(es, 1).events[1].msg = "No"; });
  add("a message that no peer sends there", "rejected at 1", (es) => { step(es, 1).message!.msg = "Ok"; });
  add("a message of another value", "rejected at 1", (es) => { step(es, 1).message!.values = [false]; });
  add("a fate before the message was sent", "rejected at 1", (es) => [es[1], es[0], ...es.slice(2)]);
  add("a fate of a message that nobody sent", "rejected at 2", (es) => { es[1].settles!.ids = ["o9"]; });
  add("two fates of one message", "rejected at 3", (es) => [es[0], es[1], es[1], ...es.slice(2)]);
  const when = (es: TraceEntry[], n: number, now: number): void => { step(es, n).now = now; (step(es, n).after as { now: number }).now = now; };
  add("the time goes back", "rejected at 3", (es) => { when(es, 1, 4); });
  add("a timer before its time", "rejected at 4", (es) => { when(es, 4, 7); });
  add("a timer after its lag", "rejected at 4", (es) => { when(es, 4, 9); });
  // the peer sends its next message when it has the answer to the one before: a copy of it, where the answer itself is lost
  const lost = (e: TraceEntry): TraceEntry => ({ ...e, settles: { ids: ["o1"], how: "lost" } });
  const loss = (name: string, want: string, f: (es: TraceEntry[]) => TraceEntry[]): void => { out.push(one(`${name}, and no copies`, pairOf(LOSS), chained(f(shop(pairOf(LOSS)))), want)); };
  add("the first answer lost", "accepted", (es) => [es[0], lost(es[1]), ...es.slice(2)]);
  loss("the first answer lost", "rejected at 3", (es) => [es[0], lost(es[1]), ...es.slice(2)]);
  // (nobody is told that the first answer was taken: the peer's second message shows it)
  loss("the first answer on its way, and then lost", "rejected at 4", (es) => [es[0], es[2], es[3], lost(es[1])]);
  const buy: Given = { port: "cli", msg: "Buy", values: [true], id: "m1" };
  const late: Given[] = [{ ms: 5 }, { timer: "late" }];
  const from = (name: string, p: { name: string; svc: string; comp: string }, list: Given[], want: string, f = (es: TraceEntry[]): TraceEntry[] => es): void => { out.push(one(name, pairOf(p), chained(f(given(pairOf(p), list))), want)); };
  from("a copy of a message, the one that there may be", SHOP, [buy, buy, ...late], "accepted");
  from("a second copy of a message", SHOP, [buy, buy, ...late, buy], "rejected at 4");
  from("a second copy of a message, which the component rejects", SHOP, [buy, buy, buy], "accepted");
  from("a message that is rejected, and that the component would take", SHOP, [buy], "rejected at 1", (es) => { Object.assign(es[0].steps![0], { outcome: "rejected", events: [], sent: [] }); return es; });
  const before = BEFORE_J1.slice(0, -1);
  from(BEHIND.name, BEHIND, BEFORE_J1, "rejected at 5");
  from(`${BEHIND.name}, up to there`, BEHIND, before, "accepted");
  from(`${BEHIND.name}, which it may pass`, { ...BEHIND, name: "a Nack that passes a late Ack", svc: BEHIND.svc.replace("redeliver on jobs", "redeliver on jobs, reorder 1 on jobs") }, BEFORE_J1, "accepted");
  // (its time was over before j0 came again, so that it is behind nothing that is on its way: each of the two `Nack`s passes it, and then it is taken)
  const nacks = (reorder: number) => ({ ...BEHIND, name: `Nacks that pass a late Ack, ${reorder}`, svc: BEHIND.svc.replace("redeliver on jobs", `redeliver on jobs, reorder ${reorder} on jobs`), comp: "component C for S per m: K { var n: int[0..2] = 0  on jobs?Job(b) { if n == 0 { n = 1 } else { send jobs!Nack } }  on ctl?Go { if n == 1 { n = 2  send jobs!Ack } } }" });
  const passes = [job("j0", 0), BEFORE_J1[1], job("j0", 0), job("j0", 0), job("j0", 0), job("j1", 1)];
  from("two Nacks that pass a late Ack whose time was over", nacks(2), passes, "accepted");
  from("two Nacks that pass a late Ack whose time was over, and one may", nacks(1), passes, "rejected at 6");
  // the late `Ack` of j0 is the only way to its end, before which j1 has no room
  const ack = [job("j0", 0), BEFORE_J1[1], job("j0", 0), job("j1", 1)], settled = (how: "taken" | "lost", at = 3) => (es: TraceEntry[]): TraceEntry[] => { const { steps: _, ...e } = es[0]; return [...es.slice(0, at), { ...e, kind: "settlement", settles: { ids: ["o1"], how } }, ...es.slice(at)]; };
  from("a late Ack", BEHIND, ack, "accepted");
  from("a late Ack that the broker took", BEHIND, ack, "accepted", settled("taken"));
  from("a late Ack that is settled as lost", BEHIND, ack, "rejected at 5", settled("lost"));
  from("a late Ack that the broker took while j0 was on its way again", BEHIND, ack, "accepted", settled("taken", 2));
  from("a late Ack that is settled as lost while j0 was on its way again", BEHIND, ack, "rejected at 5", settled("lost", 2));
  // a broker that refuses a `Nack` has the message, and sends it again, as one that took it: with no `loss`, and also of the last delivery. An `Ack` of the step that the delivery made is not refused
  const word = (at: number, how: "taken" | "lost" | "unknown", id = "o1") => (es: TraceEntry[]): TraceEntry[] => { const { steps: _, ...e } = es[0]; return [...es.slice(0, at), { ...e, kind: "settlement", settles: { ids: [id], how } }, ...es.slice(at)]; };
  const answers = (name: string, more: string, send: string) => ({ name, svc: BEHIND.svc.replace("redeliver on jobs", `redeliver on jobs${more}`), comp: `component C for S per m: K { var n: int[0..2] = 0  on jobs?Job(b) { if n == 0 { n = 1  ${send} } else { n = 2 } }  on ctl?Go { if n == 1 { n = 2  send jobs!Nack } } }` });
  const nack = answers("a late Nack", "", "");
  from("a Nack that the broker refuses", nack, [job("j0", 0), BEFORE_J1[1], job("j0", 0)], "accepted", word(2, "lost"));
  from("a Nack that the broker refuses, and j0 is there before", nack, [job("j0", 0), BEFORE_J1[1], job("j0", 0)], "accepted", word(3, "lost"));
  from("the last Nack, which the broker refuses, and j0 comes again", answers("a late Nack, and no more", ", dead_letter 1 on jobs", ""), [job("j0", 0), BEFORE_J1[1], job("j0", 0)], "rejected at 4", word(2, "lost"));
  from("a Nack that the broker refuses, and then another message", nack, [job("j0", 0), BEFORE_J1[1], job("j1", 0)], "rejected at 4", word(2, "lost"));
  from("an Ack of the delivery's own step, which the broker refuses", answers("an Ack at once", "", "send jobs!Ack"), [job("j0", 0)], "rejected at 2 (trace.settlement)", word(1, "lost"));
  // the last `Nack` was late, and so is the `Ack` of a copy of that delivery, and the broker, which has the message yet, refuses both: the run has the message over by then, and an `Ack` to it changes nothing
  const stale = { ...answers("a late Nack of the last delivery, and the Ack of a copy", ", dead_letter 1 on jobs, dup 1 on jobs", ""), comp: "component C for S per m: K { var n: int[0..4] = 0  on jobs?Job(b) { if n == 0 { n = 1 } else if n == 2 { n = 3 } }  on ctl?Go { if n == 1 { n = 2  send jobs!Nack } else if n == 3 { n = 4  send jobs!Ack } } }" };
  // the first X is lost, so the peer of `z` gives B only after the second one and an A behind it: that A was rejected under the name m1, or it was lost, and then the A of that name that the component takes is another
  const either = (loss: number) => ({ ...EITHER, name: `${EITHER.name}, loss ${loss}`, svc: EITHER.svc.replace("provides bell: Bell }", `provides bell: Bell  faults { loss ${loss} on z } }`) }), named = [none("p1", "a", "P"), none("a1", "z", "A"), none("p2", "a", "P"), none("m1", "z", "A"), none("b1", "z", "B"), none("m1", "z", "A")];
  from("a name that a rejected message had, where that one may have been lost", either(2), named, "accepted", word(1, "lost"));
  from("a name that a rejected message had", either(1), named, "rejected at 7", word(1, "lost"));
  from("an answer sent with another value than its event has", ECHO, [{ port: "a", msg: "P", values: [1], id: "m1" }], "rejected at 1 (trace.step)", (es) => { es[0].steps![0].sent[0].values = [2]; return es; });
  const both = [job("j0", 0), BEFORE_J1[1], job("j0", 0), none("g2", "ctl", "Go")];
  for (const [how, was] of [["lost", "refuses"], ["taken", "takes"]] as const) for (const [then, is] of [["lost", "refuses"], ["taken", "takes"]] as const) from(`a broker that ${was} the last Nack, and ${is} the Ack of a copy`, stale, both, "accepted", (es) => word(5, then, "o2")(word(4, how)(es)));
  from("a message that is no answer, which the broker refuses", { ...answers("a sign of life", "", "send jobs!More"), svc: answers("", "", "").svc.replace("message Nack", "message Nack  message More").replace("W ! Ack -> R", "W ! Ack -> R  W ! More -> W") }, [job("j0", 0)], "rejected at 2 (trace.settlement)", word(1, "lost"));
  // a contract timeout takes what the component sent off its queue: that nobody took it costs no `loss` then, and does before
  const call = [none("a1", "p", "Ask"), { ms: 3 }, { timeout: "Unknown", of: "b" }] as Given[];
  from("a message that a contract timeout took off its queue, and that nobody took", CALL, call, "accepted", word(2, "lost"));
  from("a message that a contract timeout took off its queue, and that its peer took", CALL, call, "accepted", word(2, "taken"));
  from("a message that nobody took, before its contract timeout", CALL, call, "rejected at 2 (trace.settlement)", word(1, "lost"));
  const counted = (es: TraceEntry[]): TraceEntry[] => { const { steps: _, ...e } = es[0], c: TraceEntry = { ...e, kind: "observation", counted: [{ id: "o1" }] }; return [es[0], c, c]; };
  from("one copy of an answer counted twice", SHOP, [buy], "rejected at 3", counted);
  const p = (id: string): Given => ({ port: "a", msg: "P", values: [true], id });
  from("a copy behind the next message", TWO, [p("m1"), p("m2"), p("m1")], "accepted");
  from("a copy behind the next two messages", TWO, [p("m1"), p("m2"), p("m3"), p("m1")], "rejected at 4");
  // values that `new` gives: a runtime never gives one again, and the model may give a name again that nothing holds
  const ask = (n: number): Given => ({ port: "c", msg: "Ask", values: [], id: `a${n}` }), given3 = (names: string[]) => (es: TraceEntry[]): TraceEntry[] => {
    for (const [k, e] of es.entries()) { const s = e.steps![0], v = names[k]; s.sent[0].values = [v]; s.events[1].values = [v]; const a = s.after as { v: Record<string, unknown> }; if ("t" in a.v) a.v.t = v; }
    return es;
  };
  from("each value of 'new' is another", TOKENS, [ask(1), ask(2), ask(3)], "accepted", given3(["#a", "#b", "#c"]));
  from("each value of 'new' is another, and one is kept", KEPT, [ask(1), ask(2), ask(3)], "accepted", given3(["#a", "#b", "#c"]));
  from("'new' gives the value that is kept", KEPT, [ask(1), ask(2), ask(3)], "rejected at 2", given3(["#a", "#a", "#c"]));
  from("a message that is rejected, and that the component would take and keep nothing of", TWO, [{ ...p("m1"), values: [false] } as Given], "rejected at 1", (es) => { Object.assign(es[0].steps![0], { outcome: "rejected", events: [] }); return es; });
  const record = (m: string) => (es: TraceEntry[]): TraceEntry[] => { Object.assign(es[0].steps![0].after!, { dd: [{ p: 0, id: 1, r: [{ m, a: [] }] }] }); return es; };
  from("a record of the answer that the message had", RECORD, [p("m1")], "accepted", record("R"));
  from("a record of another answer", RECORD, [p("m1")], "rejected at 1", record("Q"));
  const again = (answers: object[]) => (es: TraceEntry[]): TraceEntry[] => {
    const { act, message, sent: [r], after } = record("R")(es)[0].steps![0];
    es[1].steps = [{ act, message, outcome: "replayed", events: [], externals: [], sent: answers.map((x, n) => ({ ...r, ref: `c${n + 1}`, copy: true, ...x })), after: structuredClone(after) } as TraceStep];
    return es;
  };
  from("a copy that is answered from its record", RECORD, [p("m1"), p("m1")], "accepted", again([{}]));
  from("a copy that is answered with nothing", RECORD, [p("m1"), p("m1")], "rejected at 2", again([]));
  from("a copy that is answered with the name of another answer", RECORD, [p("m1"), p("m1")], "rejected at 2", again([{ id: "o9" }]));
  // the peer never had X, so it sent A before D: A is a message of the run though the component rejected it, and no other message has its name
  const lostX = (es: TraceEntry[]): TraceEntry[] => { const { steps: _, ...e } = es[0]; return [es[0], { ...e, kind: "settlement", settles: { ids: ["o1"], how: "lost" } }, ...es.slice(1)]; }, cross = [none("g1", "adm", "Go"), none("m1", "z", "A"), none("m2", "z", "D")];
  from("a message that was rejected, and the next one", CROSS, [...cross, none("m3", "z", "A")], "accepted", lostX);
  from("a message that was rejected, and another of its name", CROSS, [...cross, none("m1", "z", "A")], "rejected at 5", lostX);
  // a step that is refused, and what the run has beside it
  from("a step that sends where the message of the step before it still is", BELL, [none("m1"), none("m2")], "accepted", together(pairOf(BELL), "queue_full"));
  from("the same, and the entry says that a property breaks", BELL, [none("m1"), none("m2")], "rejected at 1 (trace.refusal)", together(pairOf(BELL), "property"));
  from("either of two queues may have been full, and the rest says which", EITHER, [none("m1"), none("z1", "z", "A"), none("m2"), none("z2", "z", "B")], "accepted", refused(2, { kind: "queue_full" }));
  // the copy of n1 was on its way before the one of m1, which was refused: two copies at once, and there is one
  const two = [none("m1"), none("n1", "z"), none("n2", "z")];
  from("a step that is refused for a copy", PAIR, [...two, none("m1"), none("n3", "z")], "accepted");
  from("a copy on another port", PAIR, [...two, none("n1", "z")], "accepted");
  from("a step that is refused for a copy, and after it another copy that was on its way before it", PAIR, [...two, none("m1"), none("n1", "z")], "rejected at 5");
  from("neither of them", EITHER, [none("m1"), none("z1", "z", "A"), none("z2", "z", "B"), none("m2"), none("z3", "z", "B")], "rejected at 5", refused(3, { kind: "queue_full" }));
  // what never reached the component is in no set: any number of jobs may have been lost before each of these
  out.push(one("forty jobs, before each of which any number may have been lost", pairOf(LOSSY), given(pairOf(LOSSY), Array.from({ length: 40 }, (_x, n): Given => ({ port: "jobs", key: `#${n}`, msg: "Job", values: [], id: `j${n}` }))), "accepted", 20));
  // and what was possible long ago is not kept: the sets of a longer trace are no larger
  for (const [name, seed, most] of [["a broker, and two conversations at its max", 1, 100], ["a broker and records", 3, 100], ["a late Ack", 1, 100], ["messages in any order", 2, 170]] as const) out.push(one(`${name}, 150 entries`, pairOf(programs.find((p) => p.name === name)!), longOf(name, 150, seed), "accepted", most));
  return out;
}
/** the first `n` entries of a long run of a program */
const longOf = (name: string, n: number, seed = 1): TraceEntry[] => chained(write(pairOf(programs.find((p) => p.name === name)!), seed, { steps: n * 5, prompt: true }).entries.slice(0, n));
/** two entries as the one of a unit that was refused for its second step */
const together = (pair: Pair, how: "queue_full" | "property") => ([a, b]: TraceEntry[]): TraceEntry[] => {
  const violation = how === "property" ? { kind: "property", property: pair.service.properties[0].name } : { kind: "queue_full" }, { steps: _, refusal: _r, ...e } = a;
  const last = b.steps?.[0] ?? b.refusal!.steps[0], { after: _a, ...s } = last;
  return [{ ...e, kind: "refusal", refusal: { steps: [a.steps![0], { ...s, outcome: "violation", events: s.events.filter((x) => x.dir === "?"), sent: [], violation }], violation } } as TraceEntry];
};
/** the entry at `n`, from 0, as that of a step which was refused */
const refused = (n: number, violation: { kind: string }) => (es: TraceEntry[]): TraceEntry[] => es.map((e, k) => {
  if (k !== n) return e;
  const { steps, ...x } = e, { after: _a, ...s } = steps![0];
  return { ...x, kind: "refusal", refusal: { steps: [{ ...s, outcome: "violation", events: s.events.filter((ev) => ev.dir === "?"), sent: [], violation }], violation } } as TraceEntry;
});
const PAIR = { name: "two ports and one copy", svc: "contract A { message P  queue 2  protocol { initial I  I ? P -> I } }\nservice S { provides a: A  provides z: A  faults { dup 1 }  property once: at_most 1 a?P }", comp: "component C for S { on a?P { }  on z?P { } }" };
const LOSSY = { name: "jobs that may be lost", svc: "type K = opaque\ncontract Deliver { key m: K  message Job  message Ack  queue 1  protocol { initial R  R ? Job -> W  W ! Ack -> R } }\nservice S { provides jobs: Deliver max 1  faults { redeliver on jobs, loss any on jobs } }", comp: "component C for S { on jobs[m]?Job { send jobs[m]!Ack } }" };
const BELL = { name: "a bell that rings once", svc: "contract A { message P  queue 2  protocol { initial I  I ? P -> I } }\ncontract Bell { message Ring  queue 1  protocol { initial I  I ! Ring -> I } }\nservice S { provides a: A  provides bell: Bell  property once: at_most 1 bell!Ring }", comp: "component C for S { on a?P { send bell!Ring } }" };
/** the peer of `z` gives B only when it had X and then gave A; what it sends before it had X, it sends again */
const EITHER = { name: "two queues of one place",
  svc: "contract A { message P  protocol { initial I  I ? P -> I } }\ncontract Z { message A  message B  message X  queue 1  protocol { initial S0  S0 ? A -> S0  S0 ! X -> S1  S1 ? A -> S2  S2 ? B -> S0  S1 ! X -> S1  S2 ! X -> S2 } }\ncontract Bell { message Ring  queue 1  protocol { initial I  I ! Ring -> I } }\nservice S { provides a: A  provides z: Z  provides bell: Bell }",
  comp: "component C for S { on a?P { send z!X  send bell!Ring }  on z?A { }  on z?B { } }" };
/** two messages have room on their way */
const TWO = { name: "two on their way", svc: "contract A { message P(b: bool)  queue 2  protocol { initial I  I ? P -> I } }\nservice S { provides a: A  faults { dup 1 } }", comp: "component C for S { var n: bool = false  on a?P(b) { n = b } }" };
const ECHO = { name: "an echo", svc: "contract A { message P(n: int[0..3])  message Q(n: int[0..3])  queue 1  protocol { initial I  I ? P -> J  J ! Q -> I } }\nservice S { provides a: A }", comp: "component C for S { on a?P(n) { send a!Q(n) } }" };
const RECORD = { name: "answers from a record", svc: "contract A { message P(b: bool)  message Q  message R  queue 1  protocol { initial I  I ? P -> J  J ! Q -> I  J ! R -> I } }\nservice S { provides a: A dedup  faults { dup 1, loss 1 } }", comp: "component C for S { on a?P(b) { send a!R } }" };
/** the component rejects an A that crossed its X */
const CROSS = { name: "messages that cross", svc: "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\ncontract Z { message A  message D  message X  queue 1  protocol { initial I  I ? A -> J  I ! X -> K  J ? D -> I  K ? D -> I } }\nservice S { provides adm: Adm  provides z: Z  faults { loss 1 on z } }", comp: "component C for S { var did: bool = false  on adm?Go { if not did { did = true  send z!X } }  on z?A { }  on z?D { } }" };
/** the component gives a token of its own, and keeps it or not */
const TOKENS = { name: "tokens", svc: "type T = opaque\ncontract A { message Ask  message Give(t: T)  protocol { initial I  I ? Ask -> W  W ! Give -> I } }\nservice S { provides c: A }", comp: "component C for S { on c?Ask { send c!Give(new) } }" };
const KEPT = { ...TOKENS, name: "tokens, the last one kept", comp: "component C for S { var t: T  on c?Ask { t = new  send c!Give(t) } }" };

/** What is said of the form of a trace, and of a trace that this version cannot read */
function forms(): Case[] {
  const pair = pairOf(SHOP), es = shop(), whole = text(es), lines = whole.split("\n").slice(0, -1), out: Case[] = [];
  const form = (name: string, t: string | string[], want: string): void => {
    out.push({ name, want, got: (lib) => {
      const r = lib.checkTrace(pair.service, pair.component, (Array.isArray(t) ? t : [t]).map((x, n) => ({ name: `f${n + 1}`, text: x })));
      return `${r.result}${r.malformed ? ` by ${r.malformed.rule}${r.malformed.entry !== undefined ? ` at ${r.malformed.entry}` : ""}` : `, ${r.entries} entries`}${r.cut ? `, ${r.cut.join()} cut` : ""}${r.empty ? `, ${r.empty.join()} empty` : ""}${r.inconclusive ? ` (${r.inconclusive[0].code} at ${r.inconclusive[0].entry})` : ""}`;
    } });
  };
  const all = (ls: string[]): string => ls.map((x) => `${x}\n`).join("");
  const edit = (n: number, f: (e: TraceEntry & Record<string, unknown>) => void): string => { const e = structuredClone(es[n - 1]) as TraceEntry & Record<string, unknown>; f(e); return all([...lines.slice(0, n), JSON.stringify(e), ...lines.slice(n + 1)]); };
  form("a whole trace", whole, "accepted, 5 entries");
  form("its last line cut", whole.slice(0, -40), "accepted, 4 entries, f1 cut");
  form("its last line without its end", whole.slice(0, -1), "accepted, 5 entries");
  form("a line cut that is not the last", all([lines[0], lines[1].slice(0, 90), ...lines.slice(2)]), "malformed by form");
  form("an entry damaged", edit(2, (e) => { e.settles!.how = "lost"; }), "malformed by W2 at 2");
  form("an entry with no state after its step", text(chained(shop().map((e, n) => { if (n === 2) delete e.steps![0].after; return e; }))), "malformed by form at 3");
  form("an entry missing", all([...lines.slice(0, 3), ...lines.slice(4)]), "malformed by W2 at 4");
  form("an entry of another trace", all([...lines.slice(0, 3), text(chained([es[0], es[1], { ...es[2], notes: ["x"] }])).split("\n")[3], ...lines.slice(4)]), "malformed by W2 at 4");
  form("an entry twice", all([lines[0], lines[1], ...lines.slice(1)]), "accepted, 5 entries");
  form("two entries of one commit", all([...lines, JSON.stringify({ ...es[4], notes: ["x"] })]), "malformed by W1 at 5");
  form("a trace in two files", [all(lines.slice(0, 3)), all([lines[0], ...lines.slice(3)])], "accepted, 5 entries");
  form("a run that ended within a line, which the next run's file has whole", [all(lines.slice(0, 3)) + lines[3].slice(0, 90), all([lines[0], ...lines.slice(3)])], "accepted, 5 entries, f1 cut");
  form("a run that ended within a line, whose entry no other file has", [all(lines.slice(0, 3)) + lines[3].slice(0, 90), all([lines[0], ...lines.slice(4)])], "malformed by W2 at 4");
  form("a run that ended within its header", [lines[0].slice(0, 90), whole], "accepted, 5 entries, f1 empty");
  form("the files of two runs in one", all([...lines.slice(0, 3), lines[0], ...lines.slice(3)]), "accepted, 5 entries");
  form("the files of two runs in one, the first of which ended within a line", all([...lines.slice(0, 3), lines[3].slice(0, 90), lines[0], ...lines.slice(3)]), "accepted, 5 entries, f1 cut");
  form("the same, the first ended within its header", all([lines[0].slice(0, 90), ...lines]), "accepted, 5 entries, f1 cut");
  form("the same, and a line cut that is not the last one of a run", all([...lines.slice(0, 2), lines[2].slice(0, 90), ...lines.slice(3), lines[0]]), "malformed by form");
  form("the files of two programs in one", all([...lines, JSON.stringify({ ...HEADER, service: "1" })]), "malformed by form");
  form("the files of two programs", [whole, `${JSON.stringify({ ...HEADER, service: "1" })}\n`], "malformed by form");
  form("an entry of an earlier run after one of a later", text(chained(es.map((e, n) => ({ ...e, g: n === 2 ? 2 : n > 2 ? 1 : 0 })))), "malformed by W3 at 4");
  form("a breach with two texts", text(chained(es.map((e, n) => (n > 2 ? { ...e, breach: [{ id: "b1", breach: [`n${n}`] }] } : e)))), "malformed by W8 at 5");
  form("a file with nothing in it", "", "accepted, 0 entries, f1 empty");
  form("a header that was cut", lines[0].slice(0, 40), "accepted, 0 entries, f1 empty");
  form("a header alone", `${lines[0]}\n`, "accepted, 0 entries");
  form("no trace", "hello", "malformed by form");
  form("another JSON", '{"a": 1', "malformed by form");
  form("an entry of a later form", text(chained(es.map((e, n) => (n === 3 ? { ...e, form: 2 } : e)))), "inconclusive, 5 entries (trace.newer_form at 4)");
  form("a step whose message comes from a log", text(chained([...es, { ...es[1], kind: "log" }])), "inconclusive, 6 entries (trace.newer_form at 6)");
  form("an entry written while no trace was kept", text(chained(es.map((e, n) => (n === 3 ? { ...e, short: true } : e)))), "inconclusive, 5 entries (trace.not_kept at 4)");
  form("a kind that this version does not know, after an entry that no run explains", text(chained([es[0], es[3], { ...es[1], kind: "log" }])), "rejected, 3 entries");
  form("a breach of the assumptions before an entry that no run explains", text(chained([es[0], { ...es[1], breach: [{ id: "b1", breach: ["x"] }] }, es[0]])), "accepted, 3 entries");
  out.push(one("a trace, with room for one state", pairOf(SHOP), es, "inconclusive (limit.trace_states)", 1));
  return out;
}
/** Traces that the model's runs give, of programs of every kind: none is rejected */
const written = (list: { name: string; svc: string; comp: string }[]): Case[] => list.flatMap((p) => {
  let pair: Pair;
  try { pair = pairOf(p); } catch { return []; }
  return pair.component.clocks?.length ? [] : [one(`${p.name}, a run`, pair, write(pair, 1, { steps: 40, units: true }).entries, "accepted")];
});

if (!MUTATE) {
  // ---- 1
  const sets: [string, { name: string; svc: string; comp: string }[], number][] = [
    ["the corpus", corpus(), LONG ? 20 : 3], ["the small programs", programs, LONG ? 60 : 10], ["the programs of the broker's ledger", ledgerPrograms, LONG ? 8 : 1],
    ["random programs with a broker", Array.from({ length: LONG ? 300 : 40 }, (_x, n) => [{ name: `random ${n + 1}`, svc: program(n + 1).svc, comp: program(n + 1).comp }, { name: `names ${n + 1}`, svc: named(n + 1).svc, comp: named(n + 1).comp }]).flat(), LONG ? 6 : 2],
  ];
  for (const [what, list, seeds] of sets) {
    let traces = 0, entries = 0, ms = 0;
    const bad: string[] = [];
    for (const p of list) {
      let pair: Pair;
      // (a random program may be refused before it runs, and one with dates starts at an instant that the writer does not know)
      try { pair = load(p.svc, p.comp); } catch { continue; }
      if (pair.component.clocks?.length) continue;
      for (let seed = 1; seed <= seeds; seed++) {
        const w = write(pair, seed, { steps: 40, units: true }), t = performance.now();
        let found: Checked | undefined;
        const r = checkTrace(pair.service, pair.component, [{ name: "t", text: text(w.entries) }], { each: (_x, c) => { found = c; } });
        ms += performance.now() - t;
        traces++;
        entries += w.entries.length;
        if (r.result !== "accepted" || (w.entries.length && found?.k !== "accepted")) { bad.push(`${p.name}, run ${seed}: ${JSON.stringify(r.rejected?.[0] ?? r.inconclusive?.[0] ?? r.malformed)}`); continue; }
        if (found?.k !== "accepted") continue;
        // the run, as a file: `viz run` takes it to its end (where it may find what a run that stops there has: no step that it can take, or a duty that is open), or to the violation that it is said to have
        const { steps, replay } = found.run, again = run(pair.service, new DslComponent(pair.component, pair.service), { trace: JSON.parse(JSON.stringify(steps)) as object[] });
        const as = again.result === "stopped" ? replay === "whole" && (!found.stop || found.stop.why === "breach") : again.result === "violation" && again.steps.length === (replay === "whole" ? steps.length : replay.at) + 1;
        if (!as) bad.push(`${p.name}, run ${seed}: viz run ends with ${again.result}, and the checker said ${JSON.stringify(replay)}`);
      }
    }
    line(!bad.length, `${what}: the traces of ${traces} runs are accepted, ${entries} entries (${Math.round(ms)} ms), and viz run takes each run found${bad.length ? `; ${bad.length} are not:\n       ${bad.slice(0, 3).join("\n       ")}` : ""}`);
  }

  // ---- 2
  const list = cases(LONG ? 60 : 8, LONG ? 4 : 2, LONG ? 3000 : 600), bad = list.flatMap((c) => wrong(c, LIB) ?? []), ok = list.filter((c) => c.want === "accepted").length;
  line(!bad.length && ok > 100 && list.length - ok > 100, `${list.length} short traces as the reference has them: ${ok} accepted, and ${list.length - ok} rejected at the same entry (${big} more have too many states for it)${bad.length ? `; ${bad.length} not:\n       ${bad.slice(0, 5).join("\n       ")}` : ""}`);

  // ---- 3
  for (const c of [...byHand(), ...forms()]) { const no = wrong(c, LIB); line(!no, no ?? `${c.name}: ${c.want}`); }
  const told = checkInstance(pairOf(BEHIND).service, pairOf(BEHIND).component, "one", given(pairOf(BEHIND), BEFORE_J1));
  line(told.k === "rejected" && told.why.code === "trace.message" && told.why.states!.length <= 3, `what is said of ${BEHIND.name}: ${told.k === "rejected" ? told.why.message : ""}`);
  for (const [what, p, es, text] of [
    ["an answer that nobody took", pairOf({ ...SHOP, name: "a shop, and no fault", svc: SHOP.svc.replace("faults { dup 1, loss 1 }  ", "") }), (x: Pair) => { const ys = shop(x); ys[1].settles!.how = "lost"; return chained(ys); }, /port 'cli' declares no 'loss'$/],
    ["an id that comes twice", pairOf({ ...TWO, name: "two on their way, and no copies", svc: TWO.svc.replace("  faults { dup 1 }", "") }), (x: Pair) => given(x, ["m1", "m2", "m1"].map((id): Given => ({ port: "a", msg: "P", values: [true], id }))), /The id 'm1' came before: the network or the sender repeated the message, which the port has to declare \('dup', or 'dedup'\), or the sender gave two messages one id$/],
  ] as const) {
    const r = checkInstance(p.service, p.component, "one", es(p)), says = r.k === "rejected" ? r.why.message : r.k;
    line(text.test(says), `what is said of ${what}: ${says}`);
  }

  // ---- 4. a long trace: what it costs by entry does not grow with it
  for (const [name, most] of [["messages that overtake", 10_000], ["three keys, and two places", 10_000], ["a broker, and two conversations at its max", 4000], ["a late Ack", 4000], ["a broker and records", 4000]] as const) {
    const p = pairOf(programs.find((x) => x.name === name)!), cost = [1000, LONG ? 20_000 : most].map((n) => {
      const some = longOf(name, n), t = performance.now(), r = checkInstance(p.service, p.component, "one", some);
      return { n: some.length, r: said(r), ms: performance.now() - t, whole: some.length === n };
    });
    line(cost.every((c) => c.r === "accepted" && c.whole) && cost[1].ms / cost[1].n < 4 * (cost[0].ms / cost[0].n) + 0.5, `${name}: ${cost.map((c) => `${c.n} entries in ${Math.round(c.ms)} ms (${(c.ms / c.n).toFixed(2)} ms each), ${c.r}`).join("; ")}`);
  }
} else {
  const S = "trace/sets.ts", C = "trace/check.ts", P = "trace/witness.ts", F = "trace/form.ts", I = "trace/index.ts";
  /** `unsound`: the search takes what it should not, and only the witness keeps the trace from being accepted */
  const MUTATIONS: (Mutation & { unsound?: true })[] = [
    // ---- the sets
    { name: "the network copies nothing that is on its way", file: S, from: 'if (!m.d) out.push({ type: "dup", queue: "to_component", index });', to: "" },
    { name: "the network copies nothing that was taken", file: S, from: 'if (p.provided && c.last) out.push({ type: "resend" });', to: "" },
    { name: "a peer takes nothing that no entry tells", file: S, from: "if (may(m) && (!index || skip)) out.push({ type: \"env_receive\"", to: "if (false) out.push({ type: \"env_receive\"" },
    { name: "a broker never sends again", file: S, from: 'out.push({ type: "redeliver" });', to: "" },
    { name: "no late Ack is taken", file: S, from: "if (c.o === 1 || c.ci.length) for (const ack", to: "if (false) for (const ack" },
    { name: "no late Ack is passed by another message", file: S, from: 'out.push({ type: "env_receive", late_ack: "passed" });', to: ";" },
    { name: "of two ways to one state, the first, whatever it costs", file: S, from: "if ((a.use[r] ?? 0) > (b.use[r] ?? 0)) return false;", to: ";" },
    { name: "of two states, the one that keeps more names from the others covers the other", file: S, from: "&& a.met.every((id) => b.met.includes(id));", to: ";" },
    { name: "no state covers another that keeps more names", file: S, from: "|${y.root ?? \"\"}`;", to: "|${y.root ?? \"\"}|${y.met.join()}`;" },
    { name: "what the openings that are over still tell is kept", file: C, from: "if (this.rooms.size < 2) return;", to: "return;" },
    { name: "of two ways to have had room, one is left out whatever the others had", file: C, from: "b.goes.every((ok, k) => !ok || a.goes[k])", to: "true" },
    { name: "a room is forgotten that alone tells two ways apart", file: C, from: "if (over.some((x) => x.size === 1 && x.has(r))) return false;", to: "" },
    { name: "a message that comes again loses its name", file: C, from: "if (this.lastOf.get(`${q.id} ${m.id}`) !== e || !X", to: "if (!X" },
    { name: "a message that comes no more keeps its name", file: C, from: "if (this.lastOf.get(`${q.id} ${m.id}`) !== e || !X", to: "if (true || !X" },
    { name: "a state is a hash of 8 bits", file: S, from: "const had = this.m.get(y.key);\n    if (!had)", to: "y.key = String([...y.key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) & 255, 0));\n    const had = this.m.get(y.key);\n    if (!had)" },
    { name: "a copy that is lost is the message", file: S, from: 'if (itself(m)) fate(tagOf(m), ends ? "ended" : "lost");', to: 'fate(tagOf(m), ends ? "ended" : "lost");', unsound: true },
    { name: "an opening needs no room", file: S, from: "if (opens && ask.opens) use[", to: "if (false && opens && ask.opens) use[", unsound: true },
    { name: "a message leaves its queue before its entry ends", file: S, from: "const may = (m: Msg) => !ask.held(tagOf(m)),", to: "const may = (_m: Msg) => true,", unsound: true },
    { name: "an answer that is settled as lost is taken all the same", file: S, from: 'if (y.fates.some(([t, f]) => t === a.ack && f === "x")) return [];', to: "", unsound: true },
    { name: "the properties are asked of what a peer does", file: C, from: "make(() => null, true)", to: "make(() => null)" },
    // ---- the search
    { name: "one state of each conversation is kept", file: C, from: "const X = set.list();\n    w.X.set", to: "const X = set.list().slice(0, 1);\n    w.X.set" },
    { name: "the faults are counted for each conversation alone", file: C, from: "if (use.some((n, r) => n > this.budget[r]) || ", to: "if (", unsound: true },
    { name: "a step is not compared with the state after it", file: C, from: "this.stateDiffers(K, st.after!, st, bind, w.K.px) ?? ", to: "", unsound: true },
    { name: "what a step sends is not compared", file: C, from: "if (!same(sends, sent, bind)) return", to: "if (false) return", unsound: true },
    { name: "the events of a step are not compared", file: C, from: "if (!same(r.events, st.events, bind)) return", to: "if (false) return", unsound: true },
    { name: "the time goes back", file: C, from: "if (now < K.now!) no(", to: "if (false) no(", unsound: true },
    { name: "a timer fires after its lag", file: C, from: "if (!x.tick && now - x.h > x.b) no(", to: "if (false) no(", unsound: true },
    { name: "a loss explains that a message was taken", file: C, from: 'how === "taken" ? was(y, t, "taken", "over")', to: 'how === "taken" ? !on', unsound: true },
    { name: "an answer that changed nothing is not one that the broker took", file: C, from: 'how === "taken" ? was(y, t, "taken", "over")', to: 'how === "taken" ? was(y, t, "taken")' },
    { name: "an Ack that changed nothing is not one that the broker may refuse", file: C, from: ' || (ack && was(y, t, "over"))', to: "" },
    { name: "the take that ends a message changed nothing", file: S, from: 'm.g ? "over" : "taken"', to: '"over"', unsound: true },
    { name: "what was taken is lost", file: C, from: 'was(y, t, "lost", "gone") || ((was(y, t, "ended") || (ack && was(y, t, "over"))) && !was(y, t, "taken"))', to: "!on", unsound: true },
    { name: "a Nack that the broker refused is a loss", file: C, from: 'how === "unknown" || nack || ', to: 'how === "unknown" || ' },
    { name: "a message that a contract timeout took off its queue is not one that nobody took", file: C, from: 'was(y, t, "lost", "gone")', to: 'was(y, t, "lost")' },
    { name: "an answer that is refused is one that the broker took", file: C, from: 'const nack = msg === "Nack" && ', to: "const nack = ", unsound: true },
    { name: "a message is settled twice", file: C, from: "if (this.settledAt.get(t)!.e !== e) throw", to: "if (false) throw", unsound: true },
    { name: "one copy is as good as two", file: C, from: "?.[1] ?? 0) >= n,", to: "?.[1] ?? 0) >= 1,", unsound: true },
    { name: "two messages have one id", file: C, from: "if (this.sent.has(this.outTag(id)) || ", to: "if (false && ", unsound: true },
    { name: "two messages of a peer have one name", file: C, from: "if (m.id !== undefined && (this.seen", to: "if (false && (this.seen", unsound: true },
    { name: "a message that was rejected, and another, have one name", file: C, from: " || y.met.includes(m.id))) return false;", to: ")) return false;", unsound: true },
    { name: "a record answers with anything", file: C, from: " || !this.replies(want!, st.sent)) no(", to: ") no(", unsound: true },
    { name: "a record of the trace has any answers", file: C, from: "if (!this.replies(want, all)) return", to: "if (false) return", unsound: true },
    { name: "the record of a dead letter is an empty one", file: C, from: 'q && act.type === "deliver" && m?.id !== undefined) this.records', to: "q && m?.id !== undefined) this.records" },
    { name: "the Ack of a later step is in no record", file: C, from: 'this.sets.broker(q.i) && r.r.length === want.length + 1 && ', to: "false && " },
    { name: "a rejected message is not asked of the model", file: C, from: 'if (r.k !== "ok" || r.outcome !== "rejected") no(', to: "if (false) no(", unsound: true },
    { name: "'new' gives a value that is kept", file: C, from: " ?? this.notNew(w.K, st, as);", to: ";", unsound: true },
    { name: "the run ends at the first way to a dead letter", file: C, from: "if (r.k === \"violation\" && r.kind === \"property\" && st.violated.includes(r.property!)) ends.push(", to: "if (ends.length) continue;\n          if (r.k === \"violation\" && r.kind === \"property\" && st.violated.includes(r.property!)) ends.push(" },
    { name: "the last step costs nothing", file: C, from: "return { ...y, use: this.sets.spent(S, y.use), tried", to: "return { ...y, tried", unsound: true },
    { name: "a conversation that a step sends to has no opening before it", file: C, from: "this.before(w, q ? [q, ...near] : near, e, s);", to: "this.before(w, q ? [q] : [], e, s);" },
    { name: "what a step does to a conversation that it sends to is not in the run", file: C, from: "use: this.sets.spent(S, y.use), from: y, items: o ?", to: "use: this.sets.spent(S, y.use), from: o ? y : y.from, items: o ?" },
    { name: "what a refused step needs is not what the run has", file: C, from: "if (ids.reduce((n, id) => n + Math.max(", to: "if (true || ids.reduce((n, id) => n + Math.max(", unsound: true },
    { name: "a message that a refused step took has no values after it", file: C, from: "binds.push(...(c.binds ?? []).filter((b) => x.sent.includes(b.of)));", to: "{ }", unsound: true },
    { name: "a refused step sends to a full queue", file: C, from: "if (here && ![...room.values()].every((xs) => xs.length))", to: "if (false)", unsound: true },
    { name: "no step is refused for the full queue of another conversation", file: C, from: 'if (v.kind !== "queue_full" || !("events" in r)) continue;', to: "continue;" },
    { name: "of several queues that may have been full, one is followed", file: I, from: "for (let queues = next(s);", to: "for (let queues = undefined as number[] | undefined;" },
    { name: "what a unit that is refused sent leaves its queue before the unit ends", file: C, from: " || !!w.gave?.has(t)", to: "", unsound: true },
    { name: "a refused step shares with those alone that cannot do without a fault", file: C, from: "this.spenders.add(id);", to: "{ }", unsound: true },
    // ---- the whole
    { name: "the limit is a rejection", file: I, from: 'if (f.k === "limit") {', to: 'if (f.k === "limit") { r = { k: "rejected", why: { instance: x, entry: f.e + 1, commit: "", kind: "", code: "", message: "" } }; continue; }\n      if (f.k === "limit") {' },
    { name: "the trace to come chooses, and nothing else is tried", file: I, from: "for (const guided of [true, false]) {", to: "for (const guided of [true]) {" },
    { name: "the entries after a breach are checked", file: C, from: "this.n = at < 0 ? entries.length : at;", to: "this.n = entries.length;" },
    { name: "the run is not in the order that viz run lists", file: P, from: "for (const x of this.listed()) steps.push(", to: "for (const x of this.steps) steps.push(" },
    // ---- the form
    { name: "W1: of two entries of one commit, the first", file: F, from: "if (had !== text) return bad(\"W1\"", to: "if (false) return bad(\"W1\"" },
    { name: "W2: a version is missing", file: F, from: "if (e.v !== k + 1) return bad(", to: "if (false) return bad(" , also: [["if (e.hprev !== (k ? es[k - 1].hstate : null)) return bad(", "if (e.hprev !== (k ? es[k - 1].hstate : null) && es[k - 1]?.v === e.v - 1) return bad("]] },
    { name: "W2: an entry follows any other", file: F, from: "if (e.hprev !== (k ? es[k - 1].hstate : null)) return bad(", to: "if (false) return bad(" },
    { name: "W2: the hash of an entry is not read", file: F, from: 'if (hstate !== sha256(rest)) return bad(', to: "if (false) return bad(" },
    { name: "W3: an earlier run writes after a later one", file: F, from: "if (k && e.g < es[k - 1].g) return bad(", to: "if (false) return bad(" },
    { name: "W8: a breach has two texts", file: F, from: "if (had !== undefined && had !== t) return bad(\"W8\"", to: "if (false) return bad(\"W8\"" },
    { name: "a line may be cut in the last file only", file: F, from: ": !whole && n > 0));", to: ": !whole && n > 0 && f === files.at(-1)));" },
    { name: "a last line that is cut is a fault of the trace", file: F, from: ": !whole && n > 0));", to: ": false));" },
    { name: "a line that is cut before the header of another run is a fault of the trace", file: F, from: "begins(all[n + 1].e)", to: "false" },
    { name: "a line that is cut anywhere is left out", file: F, from: "begins(all[n + 1].e)", to: "true" },
    { name: "a file that a crash left empty is a fault of the trace", file: F, from: "if (f.text === \"\" || (!f.text.includes(\"\\n\") && headerPart(f.text))) {", to: "if (false) {" },
    { name: "any file is one that a crash left empty", file: F, from: "if (!first.startsWith(line) && !line.startsWith(first)) return false;", to: "" },
    { name: "the files are of any program", file: F, from: "if (first && (first.service !== h.service", to: "if (false && (first!.service !== h.service" },
    { name: "the parts of an entry have any types", file: F, from: "if (shape) return bad(", to: "if (false) return bad(" },
    { name: "an entry of a later form is read as one of this", file: F, from: "if (e.form !== 1) return no(", to: "if (false) return no(" },
    { name: "an entry with no steps kept is read as one with none", file: F, from: "if (e.short) return no(", to: "if (false) return no(" },
    // ---- the witness, which has the last word: eleven of its rules, where the search takes what it should not
    ...([
      ["a step is not compared with the state after it", "a variable is not compared", "must(this.is(t, s.v[v], (a.v ?? {})[v]),", "must(true || this.is(t, s.v[v], (a.v ?? {})[v]),"],
      ["what a step sends is not compared", "what a step sends is not compared", "must(queued.length === sent.length && queued.every((ev, k) => event(ev, sent[k])),", "must(true || queued.length === sent.length && queued.every((ev, k) => event(ev, sent[k])),"],
      ["the events of a step are not compared", "the events of a step are not compared", "must(r.events.length === st.events.length && r.events.every(", "must(true || r.events.length === st.events.length && r.events.every("],
      // (a peer may always have taken a message that is no more on its way, and that it was lost instead is a run that costs more: what the search says of that chooses the run, and no verdict)
      ["what was taken is lost", "what became of a message is not compared", '(how === "unknown" || m.answer === "Nack" || was.includes("lost") || was.includes("gone") || ((was.includes("ended") || (m.answer === "Ack" && was.includes("over"))) && !was.includes("taken")))', "true"],
      ["an answer that is refused is one that the broker took", "an answer that is refused is one that the broker took", 'm.answer === "Nack" || ', "!!m.answer || "],
      ["the take that ends a message changed nothing", "the take that ends a message changed nothing", 'before!.co[a.index ?? 0].g ? "over" : "taken"', '"over"'],
      ["a message is settled twice", "a message is settled twice", "must(!!m && !this.settled.has(id),", "must(!!m,"],
      ["one copy is as good as two", "the copies are not counted", "if (!m.copy) must((this.copies.get(m.mark!.n) ?? 0) >= n,", "if (!m.copy) must(true,"],
      ["two messages of a peer have one name", "two messages have one name", "must(same ? same.values === text : !had.length,", "must(true,"],
      ["a record answers with anything", "a record answers with anything", "must(!!had && had.length === st.sent.length && st.sent.every(", "must(true || had!.length === st.sent.length && st.sent.every("],
      ["a rejected message is not asked of the model", "a rejected message is not asked of the model", 'must(r.k === "ok" && r.outcome === "rejected",', "must(true,"],
    ] as const).map(([search, name, from, to]): Mutation & { unsound?: true } => ({ name: `both: ${search}; and of the run that is found, ${name}`, file: P, from, to, also: [[`<${search}>`, "", C]] })),
  ];
  for (const m of MUTATIONS) if (m.also?.[0][0].startsWith("<")) { const s = MUTATIONS.find((x) => `<${x.name}>` === m.also![0][0])!; m.also = [[s.from, s.to, s.file]]; }
  // (the quick ones first; the runs of the model last, which a change that only takes more does not fail)
  // (runs that chance gives seldom, each of which one of the changes needs)
  const seldom = ([["dead letters of two conversations, which break a property", 24], ["a dead letter, and then a copy of its message", 2], ["messages in any order", 4]] as const).map(([name, seed]) => { const pair = pairOf(programs.find((p) => p.name === name)!); return one(`${name}, run ${seed}`, pair, write(pair, seed, { steps: 9 + (seed % 3) * 8, units: true }).entries, "accepted"); });
  const gate = [...byHand(), ...forms(), ...seldom, ...cases(LONG ? 14 : 4, 2, LONG ? 500 : 200), ...written([...programs, ...corpus(), ...ledgerPrograms])];
  const bad = gate.flatMap((c) => wrong(c, LIB) ?? []);
  line(!bad.length, `the checker as it is: ${gate.length} traces as expected${bad.length ? `; ${bad.length} not: ${bad[0]}` : ""}`);
  await eachMutant(MUTATIONS.filter((m, k) => (!ONLY || m.name.includes(ONLY)) && k % PARTS === PART - 1), async (m, _c, from) => {
    const lib = (await from("trace/index.ts")) as Lib;
    let first: string | null = null, taken = 0;
    for (const c of gate) {
      // (one that takes too much is asked of every trace that is no run)
      if (first && c.want.startsWith("accepted")) continue;
      const got = gotOf(c, lib);
      if (got !== c.want) first ??= `${c.name}: ${got}, and not ${c.want}`;
      if (got.startsWith("accepted") && !c.want.startsWith("accepted")) taken++;
      if (first && !(m as { unsound?: true }).unsound) break;
    }
    line(!!first && !((m as { unsound?: true }).unsound && taken), `mutation "${m.name}" fails: ${first ?? "NOT FOUND"}${taken && (m as { unsound?: true }).unsound ? `; and ${taken} traces are ACCEPTED that are no run` : ""}`);
  }, false, false);
}
if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("trace-check: all as expected");
