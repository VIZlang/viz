// The trace checker (src/trace, docs/design/item2-proof.md 3), gate G10:
//   1. the trace of a run is accepted, and the run that it is accepted for is one that `viz run` takes: random runs of the
//      corpus, of the broker's programs and of the small ones, written by test/trace-writer.ts;
//   2. against every run of the model (PO4-B, test/trace-reference.ts): on short traces of small programs, as they were, with
//      one change, and of components whose peers keep to nothing, the checker accepts and rejects as the reference does, and
//      names the same entry; and, for each kind of port that a service can have, they take the same outcomes of a message (3.1);
//   3. by hand: one trace, each change of it, and what is said of it; a trace whose form is broken is told apart, by its rule;
//      (each condition of src/trace/says.ts and src/trace/witness.ts, which have the last word: test/trace-witness.ts)
//   4. the cost of a long trace.
//   tsx test/trace-check.ts [--long]            --long: more runs, some minutes
//   tsx test/trace-check.ts --mutations [K/N] [name]  each change of the checker fails 2 or 3, or rejects a trace of 1. K/N: part K of N
import { deepStrictEqual } from "node:assert";
import type { After, TraceEntry, TraceStep } from "../src/trace/form.js";
import { alone, checkInstance, checkTrace, readTrace, type Checked } from "../src/trace/index.js";
import type { Played } from "../src/trace/witness.js";
import type { State } from "../src/run/step.js";
import { load, semantics, type Pair } from "../../../test/conformance/harness.js";
import { corpus } from "./broker-corpus.js";
import { named, program } from "./broker-gates.js";
import { ledgerPrograms } from "./broker-ledger-programs.js";
import { chosen, eachMutant, type Mutation } from "./mutant.js";
import { BEFORE_J1, BEHIND, DATED, DAY, DAY3, DUE, LATE_ACK, ONCE, PAIR, PASSES, TOKENS, asksFirst, change, dated, job, late as LATE, later, nacks, outcomes, outside, ports, programs, refused } from "./trace-programs.js";
import { judged } from "./trace-reference.js";
import { HEADER, chained, component, given, rng, settlement, text, unplayed, wild, write, type Given } from "./trace-writer.js";

const LONG = process.argv.includes("--long"), at = process.argv.indexOf("--mutations"), MUTATE = at > 0, [PART, PARTS] = (/^\d+\/\d+$/.test(process.argv[at + 1] ?? "") ? process.argv[at + 1] : "1/1").split("/").map(Number), ONLY = MUTATE ? process.argv.slice(at + 1).find((x) => !/^\d+\/\d+$/.test(x)) : undefined;
let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const pairs = new Map<string, Pair>();
const pairOf = (p: { name: string; svc: string; comp: string }): Pair => { const k = `${p.svc}\n${p.comp}`; let x = pairs.get(k); if (!x) pairs.set(k, (x = load(p.svc, p.comp))); return x; };
/** the checker, or one with a change */
interface Lib { checkInstance: typeof checkInstance; checkTrace: typeof checkTrace }

// ---- what the checker says, in one text, and what is expected

const said = (c: Checked, code = false): string => (c.k === "accepted" ? "accepted" : c.k === "stopped" ? `stopped at ${c.stop.entry} (${c.stop.why})` : c.k === "rejected" ? `rejected at ${c.why.entry}${code ? ` (${c.why.code})` : ""}` : `inconclusive (${c.why.code})`);
interface Case { name: string; want: string; got: (lib: Lib) => string }
const one = (name: string, pair: Pair, entries: TraceEntry[], want: string, limit?: number): Case => ({ name, want, got: (lib) => said(lib.checkInstance(pair.service, pair.component, "one", entries, limit ? { limit } : {}), /^rejected.*\(/.test(want)) });
const gotOf = (c: Case, lib: Lib): string => { try { return c.got(lib); } catch (e) { return `an error: ${(e as Error).message}`; } };
const wrong = (c: Case, lib: Lib): string | null => { const got = gotOf(c, lib); return got === c.want ? null : `${c.name}: ${got}, and not ${c.want}`; };
const LIB: Lib = { checkInstance, checkTrace };
/** what is said of the trace of a run of the model: it is explained, to the end or to the dead letter that ends the run, since a property breaks */
const toEnd = (es: readonly TraceEntry[]): string => { const n = es.findIndex((e) => e.steps?.some((st) => st.violated)); return n < 0 ? "accepted" : `stopped at ${n + 1} (dead_letter)`; };

// ---- 2. short traces, each with what the reference says of it

let big = 0;
/** a run of the program, changes of it, and steps that need no run */
function casesOf(p: typeof programs[number], seed: number, changes: number, most: number): Case[] {
  const out: Case[] = [], pair = pairOf(p), { entries } = write(pair, seed, { steps: 9, units: true }), rnd = rng(seed * 31 + 7);
  const add = (name: string, es: TraceEntry[]): void => {
    if (!es.length) return;
    // (a change may leave no trace of the form: a second fate of one message)
    if (readTrace([{ name: "t", text: text(es) }], alone(pair.service)).k === "malformed") { out.push({ name, want: "malformed", got: (lib) => lib.checkTrace(pair.service, pair.component, [{ name: "t", text: text(es) }]).result }); return; }
    const r = judged(pair, es, most);
    if (r.k === "big") big++; else out.push(one(name, pair, es, r.k === "rejected" ? `rejected at ${r.e + 1}` : r.end === undefined ? "accepted" : `stopped at ${r.end + 1} (dead_letter)`));
  };
  add(`${p.name}, run ${seed}`, entries);
  for (let n = 0; n < changes; n++) { const c = entries.length ? change(entries, rnd) : null; if (c) add(`${p.name}, run ${seed}, ${c[0]} (${n + 1})`, c[1]); }
  // (one record of 'dedup', wherever the trace has it, with another answer than the one that was sent)
  const xs = structuredClone(entries), records = xs.flatMap((e) => e.steps ?? []).flatMap((s) => s.after?.dd ?? []), d = records.find((r) => r.r.length);
  if (d) { for (const r of records.filter((r) => r.p === d.p && r.k === d.k && r.id === d.id && r.r.length)) r.r[0].m += "x"; add(`${p.name}, run ${seed}, another answer in a record`, chained(xs)); }
  // (an answer that is given again, and says something else than the first time)
  const ys = structuredClone(entries), again = ys.flatMap((e) => e.steps ?? []).find((s) => s.outcome === "replayed" && s.sent.length)?.sent[0];
  if (again) { again.msg += "x"; add(`${p.name}, run ${seed}, another answer given again`, chained(ys)); }
  for (let n = 0; n < changes; n++) add(`${p.name}, no run ${seed} (${n + 1})`, given(pair, wild(pair, rnd, 3 + rnd(4))));
  return out;
}
const cases = (seeds: number, changes: number, most: number): Case[] => programs.flatMap((p) => Array.from({ length: seeds }, (_x, n) => casesOf(p, n + 1, changes, most)).flat());

/** Each outcome on each kind of port: a trace, and each change of `outcomes` once; and more traces until each outcome that a step of the port may have is one that both take. `apart`: where the two say different things; `other`: the ports of which
 *  they take another outcome than they may, or never take one */
function table(): { kinds: number; none: number; traces: number; takes: number; beyond: number; apart: string[]; other: string[] } {
  const sum = { kinds: 0, none: 0, traces: 0, takes: 0, beyond: 0, apart: [] as string[], other: [] as string[] };
  for (const p of ports) {
    let pair: Pair;
    // (the language has no such port: a broker on one that the component requires, records on one whose copies are discarded anyway, and so on)
    try { pair = load(p.svc, p.comp); } catch { sum.none++; continue; }
    sum.kinds++;
    const took = new Set<string>(), had = new Set<string>(), here = (es: readonly TraceEntry[]): string[] => es.flatMap((e) => e.steps ?? []).flatMap((st) => (st.act.type === "deliver" && st.act.port === "a" ? [st.outcome] : []));
    const ask = (what: string, es: TraceEntry[], to: string[]): void => {
      const form = readTrace([{ name: "t", text: text(es) }], alone(pair.service)).k === "malformed", r = form ? null : judged(pair, es, 150);
      if (r?.k === "big") { sum.beyond++; return; }
      sum.traces++;
      const want = !r ? "a trace of the form" : r.k === "rejected" ? `rejected at ${r.e + 1}` : r.end === undefined ? "accepted" : `stopped at ${r.end + 1} (dead_letter)`, got = form ? "malformed" : said(checkInstance(pair.service, pair.component, "one", es));
      if (got !== want) sum.apart.push(`${p.name}, ${what}: ${got}, and not ${want}`); else if (r?.k !== "rejected") for (const o of to) took.add(o);
    };
    for (let seed = 1; seed <= 200 && (seed === 1 || p.takes.some((o) => !took.has(o))); seed++) for (const es of [write(pair, seed, { steps: 7, ...(seed % 2 ? {} : { units: true as const }) }).entries, given(pair, wild(pair, rng(seed), 4))]) {
      if (es.length && (seed === 1 || here(es).some((o) => !took.has(o)))) ask(`trace ${seed}`, es, here(es));
      if (seed === 1) for (const c of outcomes(es)) { const what = `${c.to}, ${c.what}`; if (c.port === "a" && !had.has(what)) { had.add(what); ask(what, c.entries, [c.to]); } }
    }
    sum.takes += took.size;
    if (p.takes.some((o) => !took.has(o)) || [...took].some((o) => !(p.takes as string[]).includes(o))) sum.other.push(`${p.name}: ${[...took].sort().join(", ")}, and not ${[...p.takes].sort().join(", ")}`);
  }
  return sum;
}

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
  const settled = (id: string, how: "taken" | "lost"): TraceEntry => settlement(es, id, how);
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
const none = (id: string, port = "a", msg = "P"): Given => ({ port, msg, values: [], id });

function byHand(): Case[] {
  const pair = pairOf(SHOP), out: Case[] = [];
  const add = (name: string, want: string, f: (es: TraceEntry[]) => TraceEntry[] | void): void => { const es = shop(); out.push(one(name, pair, chained(f(es) ?? es), want)); };
  const step = (es: TraceEntry[], n: number) => es[n - 1].steps![0];
  add("the trace as it was", "accepted", () => {});
  // the list of docs/design/item2-proof.md 7.2, each rejected where no run explains it any more
  add("a message that the entry does not say it sent", "rejected at 1", (es) => { step(es, 1).sent = []; return [es[0], ...es.slice(2)]; });
  add("the first purchase left out", "rejected at 1", (es) => es.slice(2));
  add("the settlement of the first answer left out", "accepted", (es) => [es[0], ...es.slice(2)]);
  add("the second purchase left out", "rejected at 3", (es) => [es[0], es[1], ...es.slice(3)]);
  add("two entries exchanged", "rejected at 3", (es) => [es[0], es[1], es[3], es[2], es[4]]);
  add("another state after a step", "rejected at 3", (es) => { step(es, 3).after!.v.sold = false; });
  add("another state of the timer", "rejected at 3", (es) => { (step(es, 3).after as { tm: (number | null)[] }).tm[0]!++; });
  add("an answer that nothing was asked for", "rejected at 4", (es) => { step(es, 4).sent.push({ port: "cli", msg: "Ok", values: [], id: "o9" }); });
  add("an answer that the entry does not say", "rejected at 1", (es) => { step(es, 1).sent = []; });
  add("another event", "rejected at 1", (es) => { step(es, 1).events[1].msg = "No"; });
  add("a message that no peer sends there", "rejected at 1", (es) => { step(es, 1).message!.msg = "Ok"; });
  add("a message of another value", "rejected at 1", (es) => { step(es, 1).message!.values = [false]; });
  const when = (es: TraceEntry[], n: number, now: number): void => { step(es, n).now = now; (step(es, n).after as { now: number }).now = now; };
  add("the time goes back", "rejected at 3", (es) => { when(es, 1, 4); });
  add("a timer before its time", "rejected at 4", (es) => { when(es, 4, 7); });
  add("a timer after its lag", "rejected at 4", (es) => { when(es, 4, 9); });
  // the peer sends its next message when it has the answer to the one before: a copy of it, where the answer itself is lost
  const lost = (e: TraceEntry): TraceEntry => ({ ...e, settles: { ...e.settles!, how: "lost" } });
  const loss = (name: string, want: string, f: (es: TraceEntry[]) => TraceEntry[]): void => { out.push(one(`${name}, and no copies`, pairOf(LOSS), chained(f(shop(pairOf(LOSS)))), want)); };
  add("the first answer lost", "accepted", (es) => [es[0], lost(es[1]), ...es.slice(2)]);
  loss("the first answer lost", "rejected at 3", (es) => [es[0], lost(es[1]), ...es.slice(2)]);
  // (nobody is told that the first answer was taken: the peer's second message shows it)
  loss("the first answer on its way, and then lost", "rejected at 4", (es) => [es[0], es[2], es[3], lost(es[1])]);
  const buy: Given = { port: "cli", msg: "Buy", values: [true], id: "m1" };
  const late: Given[] = [{ ms: 5 }, { timer: "late" }];
  const from = (name: string, p: { name: string; svc: string; comp: string }, list: Given[], want: string, f = (es: TraceEntry[]): TraceEntry[] => es): void => { out.push(one(name, pairOf(p), chained(f(given(pairOf(p), list))), want)); };
  from("a copy of a message, the one that there may be", SHOP, [buy, buy, ...late], "accepted");
  from("a copy of a message, with another value", SHOP, [buy, { ...buy, values: [false] }, ...late], "rejected at 2");
  from("a message that is rejected twice", SHOP, [buy, { ...buy, id: "m2" }, { ...buy, id: "m2" }], "accepted");
  from("a message that is rejected twice, with another value then", SHOP, [buy, { ...buy, id: "m2" }, { ...buy, id: "m2", values: [false] }], "rejected at 3");
  from("a second copy of a message", SHOP, [buy, buy, ...late, buy], "rejected at 4");
  from("a second copy of a message, which the component rejects", SHOP, [buy, buy, buy], "accepted");
  from("a message that is rejected, and that the component would take", SHOP, [buy], "rejected at 1", (es) => { Object.assign(es[0].steps![0], { outcome: "rejected", reason: "protocol", events: [], sent: [] }); return es; });
  // what came before, for a message that changes nothing (the table of 2 has each kind of port): it is a copy where the component requires the port and a step had it, also one that rejected it, and is answered from a record where the port keeps one
  {
    const port = (name: string) => ports.find((x) => x.name === name)!, as = (n: number, outcome: TraceStep["outcome"], sent: (es: TraceEntry[]) => TraceStep["sent"] = () => []) => (es: TraceEntry[]): TraceEntry[] => { const { reason: _r, ...st } = es[n].steps![0]; es[n].steps![0] = { ...st, outcome, events: [], externals: [], sent: sent(es), after: n ? es[n - 1].steps![0].after : st.after }; return es; };
    const go = (id: string): Given => none(id, "adm", "Go"), nack = (id: string): Given => none(id, "a", "Nack"), yes = (id: string): Given => ({ ...none(id), values: [true] });
    from("an answer that comes too early and is rejected, a copy of it, and the answer in its turn", port("requires, no key, request"), [nack("m1"), nack("m1"), go("m2"), nack("m1")], "accepted", as(1, "discarded"));
    from("a copy that is discarded, of an answer in an exchange", port("requires, key exchange"), [go("m1"), nack("m2"), nack("m2")], "accepted", as(2, "discarded"));
    from("a copy that is discarded in an exchange, and no step had its name", port("requires, key exchange"), [go("m1"), nack("m2"), nack("m3")], "rejected at 3", as(2, "discarded"));
    from("a copy that is discarded on a port that the component provides", port("provides, no key, dup"), [yes("m1"), yes("m1")], "rejected at 2", as(1, "discarded"));
    for (const [name, want] of [["provides, no key, dedup, dup", "accepted"], ["provides, no key, dup", "rejected at 2"]] as const) from(`a copy that is answered as from a record, on a port that it ${want === "accepted" ? "keeps" : "does not keep"} one of`, port(name), [yes("m1"), yes("m1")], want, as(1, "replayed", (es) => es[0].steps![0].sent.map((m) => ({ ...m, copy: true as const, ref: `${m.id}~again` }))));
  }
  const before = BEFORE_J1.slice(0, -1);
  from(BEHIND.name, BEHIND, BEFORE_J1, "rejected at 5");
  from(`${BEHIND.name}, up to there`, BEHIND, before, "accepted");
  from(`${BEHIND.name}, which it may pass`, { ...BEHIND, name: "a Nack that passes a late Ack", svc: BEHIND.svc.replace("redeliver on jobs", "redeliver on jobs, reorder 1 on jobs") }, BEFORE_J1, "accepted");
  // (its time was over before j0 came again, so that it is behind nothing that is on its way: each of the two `Nack`s passes it, and then it is taken)
  from("two Nacks that pass a late Ack whose time was over", nacks(2), PASSES, "accepted");
  from("two Nacks that pass a late Ack whose time was over, and one may", nacks(1), PASSES, "rejected at 6");
  // the late `Ack` of j0 is the only way to its end, before which j1 has no room
  const ack = LATE_ACK, settled = (how: "taken" | "lost", at = 3) => (es: TraceEntry[]): TraceEntry[] => [...es.slice(0, at), settlement(es, "o1", how), ...es.slice(at)];
  from("a late Ack", BEHIND, ack, "accepted");
  from("a late Ack that the broker took", BEHIND, ack, "accepted", settled("taken"));
  from("a late Ack that is settled as lost", BEHIND, ack, "rejected at 5", settled("lost"));
  from("a late Ack that the broker took while j0 was on its way again", BEHIND, ack, "accepted", settled("taken", 2));
  from("a late Ack that is settled as lost while j0 was on its way again", BEHIND, ack, "rejected at 5", settled("lost", 2));
  // a broker that refuses a `Nack` has the message, and sends it again, as one that took it: with no `loss`, and also of the last delivery. An `Ack` of the step that the delivery made is not refused
  const word = (at: number, how: "taken" | "lost" | "unknown", id = "o1") => (es: TraceEntry[]): TraceEntry[] => [...es.slice(0, at), settlement(es, id, how), ...es.slice(at)];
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
  // the network made a copy of the first request, since that one was lost and is answered; the copy that the runtime counts of the second is one more than there may be. The runtime sees that one alone, and has no breach to
  // write before it hands the message a third time: the trace is none of the model before that (3.8)
  const asks = (dup: number) => { const p = programs.find((x) => x.name === "the component asks a peer")!; return { ...p, name: `${p.name}, dup ${dup}`, svc: p.svc.replace("dup 1", `dup ${dup}`) }; };
  const answered = (how: "taken" | "lost") => (es: TraceEntry[]): TraceEntry[] => { const { steps: _, ...e } = es[2]; return [es[0], settlement(es, "o1", how), ...es.slice(1), { ...e, kind: "observation", counted: [{ id: "o2" }] }]; }, yes = { ...none("y1", "b", "Yes"), values: [false] }, go = (id: string) => none(id, "adm", "Go");
  from("a request that was lost and is answered, and a copy counted of the next", asks(1), [go("g1"), yes, go("g2")], "rejected at 5 (trace.copies)", answered("lost"));
  from("a request that was lost and is answered, and a copy counted of the next, and two may be", asks(2), [go("g1"), yes, go("g2")], "accepted", answered("lost"));
  from("a request that was taken and is answered, and a copy counted of the next", asks(1), [go("g1"), yes, go("g2")], "accepted", answered("taken"));
  const p = (id: string): Given => ({ port: "a", msg: "P", values: [true], id });
  from("a copy behind the next message", TWO, [p("m1"), p("m2"), p("m1")], "accepted");
  from("a copy behind the next two messages", TWO, [p("m1"), p("m2"), p("m3"), p("m1")], "rejected at 4");
  // (a copy that the network makes goes to the end of its queue: behind m2 where that one was on its way too, which takes a queue of two; with one of one, it comes before m2 is sent, or overtakes it)
  const room1 = (more = "", order = "") => ({ ...TWO, name: `one on its way${more}${order}`, svc: TWO.svc.replace("queue 2", `queue 1${order}`).replace("dup 1", `dup 1${more}`) });
  from("a copy behind the next message, and a queue of one", room1(), [p("m1"), p("m2"), p("m1")], "rejected at 3");
  from("a copy behind the next message, and a queue of one that they may overtake in", room1(", reorder 1"), [p("m1"), p("m2"), p("m1")], "accepted");
  from("a copy behind the next message, and a queue of one in any order", room1("", "  order none"), [p("m1"), p("m2"), p("m1")], "accepted");
  out.push({ name: "a copy behind the next message, with a breach on record", want: "stopped at 3 (breach)", got: (lib) => {
    const x = pairOf(room1()), es = given(x, [p("m1"), p("m2"), p("m1")]);
    return said(lib.checkInstance(x.service, x.component, "one", chained(es.map((e, n) => (n === 2 ? { ...e, breach: [{ id: "b1", breach: ["a copy out of place"] }] } : e)))), true);
  } });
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
  const lostX = (es: TraceEntry[]): TraceEntry[] => [es[0], settlement(es, "o1", "lost"), ...es.slice(1)], cross = [none("g1", "adm", "Go"), none("m1", "z", "A"), none("m2", "z", "D")];
  from("a message that was rejected, and the next one", CROSS, [...cross, none("m3", "z", "A")], "accepted", lostX);
  from("a message that was rejected, and another of its name", CROSS, [...cross, none("m1", "z", "A")], "rejected at 5", lostX);
  // a step that is refused, and what the run has beside it
  from("a step that sends where the message of the step before it still is", BELL, [none("m1"), none("m2")], "accepted", together(pairOf(BELL), "queue_full"));
  from("the same, and the entry says that a property breaks", BELL, [none("m1"), none("m2")], "rejected at 1 (trace.refusal)", together(pairOf(BELL), "property"));
  // a unit took m3 and a copy of it, and was refused; then m3 comes again: it is the message that was on its way, and not another of its name
  const anyOrder = programs.find((x) => x.name === "messages in any order")!, says = (id: string, b: boolean): Given => ({ port: "a", msg: "P", values: [b], id });
  from("a message that a refused unit took, and that comes again", anyOrder, [says("m1", true), says("m3", false), says("m4", false)], "accepted", ([a, b, c]) => {
    const { steps: m3, ...e } = b, [st] = m3!, { after: _, ...last } = c.steps![0], violation = { kind: "queue_full" };
    return [a, { ...e, kind: "refusal", refusal: { steps: [st, { ...st, sent: [{ ...st.sent[0], id: "o9" }] }, { ...last, outcome: "violation", events: last.events.slice(0, 1), sent: [], violation }], violation } }, { ...b, kind: "unit", steps: [st, c.steps![0]] }];
  });
  from("of two queues the second was full, as the events of the step that was refused tell", EITHER, [none("m1"), none("z1", "z", "A"), none("m2"), none("z2", "z", "B")], "accepted", refused(2, { kind: "queue_full" }, 2));
  from("the same, and the events say the first", EITHER, [none("m1"), none("z1", "z", "A"), none("m2"), none("z2", "z", "B")], "rejected at 4", refused(2, { kind: "queue_full" }, 1));
  from("the first was full, as the events tell", EITHER, [none("m1"), none("m2")], "accepted", refused(1, { kind: "queue_full" }, 1));
  // the copy of n1 was on its way before the one of m1, which was refused: two copies at once, and there is one
  const two = [none("m1"), none("n1", "z"), none("n2", "z")];
  from("a step that is refused for a copy", PAIR, [...two, none("m1"), none("n3", "z")], "accepted");
  from("a copy on another port", PAIR, [...two, none("n1", "z")], "accepted");
  from("a step that is refused for a copy, and after it another copy that was on its way before it", PAIR, [...two, none("m1"), none("n1", "z")], "rejected at 5");
  from("neither of them", EITHER, [none("m1"), none("z1", "z", "A"), none("z2", "z", "B"), none("m2"), none("z3", "z", "B")], "rejected at 5", refused(3, { kind: "queue_full" }, 2));
  // what each part of a state and of a violation is
  add("a variable that the component has not", "rejected at 1", (es) => { (step(es, 1).after as { v: Record<string, unknown> }).v.other = true; });
  add("a variable that the component has not, without a value", "rejected at 1", (es) => { (step(es, 1).after as { v: Record<string, unknown> }).v.other = null; });
  from("a message that comes again with another value", TWO, [p("m1"), { ...p("m1"), values: [false] } as Given], "rejected at 2");
  from("a port whose state is another than that of its conversation", nack, [job("j0", 0)], "rejected at 1", (es) => { (es[0].steps![0].after as { mv: string[] }).mv[0] = "E"; return es; });
  const died = programs.find((x) => x.name === "a dead letter, and then a copy of its message")!, dead = (name: string, want: string, f: (st: TraceStep) => void = () => {}): void => {
    const pair2 = pairOf(died), es = write(pair2, 2, { steps: 14 }).entries, n = es.findIndex((e) => e.steps?.some((st) => st.outcome === "dead_letter"));
    f(es[n].steps!.find((st) => st.outcome === "dead_letter")!);
    out.push(one(name, pair2, chained(es), want === "accepted" ? want : `rejected at ${n + 1}`));
  };
  dead("a dead letter", "accepted");
  dead("a dead letter whose event is another", "rejected", (st) => { st.events[0].values = [1]; });
  dead("a dead letter that asked an external", "rejected", (st) => { st.externals = [{ name: "more", args: [], result: true }]; });
  dead("a dead letter that broke a property", "rejected", (st) => { st.violated = ["same"]; });
  dead("a dead letter that left another state", "rejected", (st) => { const a = st.after as { v: Record<string, unknown> }; a.v.other = 1; });
  // the broker gives up on messages that were sent and lost while there was room, when another has the only place: their dead letters need none
  const JOB1: Given = { port: "jobs", key: "#1", msg: "Job", values: [], id: "m0" };
  const givenUp = (name: string, want: string, lost: string[], faults: string, { more = "", comp = "on jobs[m]?Job { n = true }", list = [JOB1] }: { more?: string; comp?: string; list?: Given[] } = {}): void => from(name, {
    name, comp: `component C for S { var n: bool = false  ${comp} }`, svc: `type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  message Hello  queue 1  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Ready  Working ! Nack -> Ready  Ready ! Hello -> Said  Said ! Ack -> Done  Said ! Nack -> Ready } }
contract Adm { message Go(k: K)  queue 1  protocol { initial I  I ? Go -> I } }
service S { provides jobs: Deliver max 1  provides adm: Adm  faults { redeliver on jobs, ${faults} }${more} }` }, list, want, (es) => [...es, ...lost.map((key, k): TraceEntry => ({
    ...structuredClone(es.at(-1)!), kind: "dead_letter", steps: [{ act: { type: "redeliver", port: "jobs", key }, message: { msg: "Job", key, values: [], id: `j${k + 1}`, delivery: 1 }, outcome: "dead_letter",
      events: [{ dir: "~", port: "jobs", key, msg: "DeadLetter", values: [] }], externals: [], sent: [], after: structuredClone(es.at(-1)!.steps![0].after), ...(more ? { violated: ["p"] } : {}) }] }))]);
  givenUp("a job given up while another has the only place", "accepted", ["#2"], "dead_letter 1 on jobs, loss 1 on jobs");
  givenUp("a job given up while another has the only place, which breaks a property", "stopped at 2 (dead_letter)", ["#2"], "dead_letter 1 on jobs, loss 1 on jobs", { more: "  property p: never jobs~DeadLetter" });
  givenUp("two jobs given up while another has the only place", "accepted", ["#2", "#3"], "dead_letter 1 on jobs, loss 2 on jobs");
  givenUp("two jobs given up while another has the only place, and one may be lost", "rejected at 3", ["#2", "#3"], "dead_letter 1 on jobs, loss 1 on jobs");
  givenUp("a job given up while another has the only place for the second time", "accepted", ["#2"], "dead_letter 1 on jobs, loss 1 on jobs", { comp: "on jobs[m]?Job { if n == false { send jobs[m]!Ack }  n = true }", list: [JOB1, { ...JOB1, id: "m9" }] });
  givenUp("a job given up while one to which the component spoke first has the only place", "accepted", ["#2"], "dead_letter 1 on jobs, loss 1 on jobs", { comp: "on adm?Go(k) { send jobs[k]!Hello }  on jobs[m]?Job { n = true }", list: [{ port: "adm", msg: "Go", values: ["#1"], id: "g1" }] });
  givenUp("a job given up after one of its two deliveries", "rejected at 2", ["#2"], "dead_letter 2 on jobs, loss 1 on jobs");
  // a copy of a message asked for no room, and takes some: what the client of another conversation sends was sent before it
  const jobs = (name: string, max: number, faults: string, comp: string) => ({ name, comp: `component C for S { ${comp} }`, svc: programs.find((x) => x.name === "a broker with a dead letter")!.svc.replace(/max 1 .*$/s, `max ${max}  faults { redeliver on jobs, ${faults} } }`) }), at1 = (key: string, id: string): Given => ({ port: "jobs", key, msg: "Job", values: [], id });
  from("a copy that waits while another job has the only place", jobs("a copy waits", 1, "dup 1 on jobs", "on jobs[m]?Job { send jobs[m]!Ack }"), [at1("#1", "m1"), at1("#2", "m2"), at1("#1", "m1")], "accepted", (es) => [es[0], settlement(es, "o1", "taken"), ...es.slice(1)]);
  // (what waits behind the copy of an older one of its own conversation needs two places; those of '#3' and of '#2' are taken before the settlements, which are the last time that they can be made)
  const own = (max: number, want: string) => from(`a new job behind a copy, with ${max} place${max > 1 ? "s" : ""}`, jobs("a new job behind a copy", max, "dup 2 on jobs", "on jobs[m]?Job { send jobs[m]!Ack }"), [at1("#3", "m1"), at1("#2", "m2"), at1("#2", "m2"), at1("#2", "m3"), at1("#3", "m1")], want, (es) => [es[0], es[1], settlement(es, "o2", "taken"), settlement(es, "o1", "taken"), ...es.slice(2)]);
  own(1, "rejected at 7"); own(2, "accepted");
  // (two places, and the copy of '#4' has one of them since before that of '#2' is there; once that of '#2' was taken, those of '#4' and '#3' have both)
  from("a new job behind a copy, and one place beside it", jobs("a new job behind a copy", 2, "dup 3 on jobs", "on jobs[m]?Job { send jobs[m]!Ack }"), [at1("#4", "m0"), at1("#3", "m1"), at1("#2", "m2"), at1("#2", "m2"), at1("#2", "m3"), at1("#3", "m1"), at1("#4", "m0")], "rejected at 10",
    (es) => [es[0], es[1], settlement(es, "o1", "taken"), es[2], settlement(es, "o3", "taken"), settlement(es, "o2", "taken"), ...es.slice(3)]);
  /* Between '#4' closing and the copy of '#5' coming there is one order: the new job of '#2' behind a copy, which needs both places; then that of '#6', which needs the other one; and then the copy. Before,
   * '#4' has a place; after, '#5' has one, and the copies of '#2' and of '#7' the other */
  const order = (dup: number, want: string) => from(`three that wait, in one order, with dup ${dup}`, { ...jobs("three that wait", 2, `dup ${dup} on jobs`, "var x: K  on jobs[m]?Job { if x == none { x = m } else { send jobs[m]!Ack } }  on adm?Go { if x != none { send jobs[x]!Ack  x = none } }"), svc: jobs("", 2, `dup ${dup} on jobs`, "").svc.replace("service S { ", "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\nservice S { provides adm: Adm  ") },
    [at1("#4", "m0"), at1("#7", "m9"), at1("#5", "m1"), at1("#6", "m2"), at1("#2", "m3"), { port: "adm", msg: "Go", values: [], id: "g1" }, at1("#5", "m1"), at1("#2", "m3"), at1("#2", "m6"), at1("#6", "m5"), at1("#7", "m9")], want,
    (es) => [...es.slice(0, 4), settlement(es, "o3", "taken"), es[4], settlement(es, "o4", "taken"), es[5], es[6], settlement(es, "o1", "taken"), ...es.slice(7)]);
  order(3, "accepted"); order(2, "rejected at 14");
  // (and on a port without a broker, where the component may speak first: its own opening asked for a place among those that it is in alone)
  const talk = { name: "both may speak first", comp: "component C for S { var x: K  on talk[k]?Ask { send talk[k]!Yes }  on adm?Go(k) { if x == none { x = k  send talk[k]!Hi } }  on adm?End(k) { if x != none { send talk[x]!Bye  x = none } } }",
    svc: `type K = opaque
contract Talk { key k: K  message Ask  message Yes  message Hi  message Bye  queue 2  protocol { initial I  I ? Ask -> W  W ! Yes -> E  I ! Hi -> S  S ! Bye -> E } }
contract Adm { message Go(k: K)  message End(k: K)  queue 2  protocol { initial I  I ? Go -> I  I ? End -> I } }
service S { provides talk: Talk max 1  provides adm: Adm  faults { dup 1 on talk } }` }, asked = (key: string, id: string): Given => ({ port: "talk", key, msg: "Ask", values: [], id }), adm = (msg: string, id: string): Given => ({ port: "adm", msg, values: ["#1"], id });
  from("a copy that waits while the component speaks first to another", talk, [asked("#5", "m1"), adm("Go", "g1"), asked("#6", "m2"), adm("End", "g2"), asked("#5", "m1")], "accepted", (es) => [es[0], settlement(es, "o1", "taken"), ...es.slice(1)]);
  from("a copy more than there may be, while the component speaks first to another", talk, [asked("#5", "m1"), adm("Go", "g1"), asked("#6", "m2"), adm("End", "g2"), asked("#5", "m1"), asked("#5", "m1")], "rejected at 7", (es) => [es[0], settlement(es, "o1", "taken"), ...es.slice(1)]);
  // (the third client speaks when one of the two before it has its answer, and that is so at the step of the third)
  const plain = { name: "only the client speaks first", comp: "component C for S { on talk[k]?Ask { send talk[k]!Yes } }", svc: talk.svc.replace("I ! Hi -> S  S ! Bye -> E", "W ! Hi -> S  S ! Bye -> E").replace("  provides adm: Adm", "").replace(/^contract Adm .*\n/m, "") };
  from("a third conversation on a port with max 1", plain, [asked("#1", "m1"), asked("#2", "m2"), asked("#3", "m3"), asked("#4", "m4")], "accepted");
  // (a message that waits behind an older one of its own conversation needs a place beside it)
  from("a new job behind a copy of the one before, and another on its way", jobs("a new job behind a copy", 2, "dead_letter 2 on jobs, dup 1 on jobs", "on jobs[m]?Job { send jobs[m]!Nack }"), [at1("#1", "m3"), at1("#3", "m5"), at1("#1", "m3"), at1("#3", "m5"), at1("#1", "m8")], "accepted", (es) => {
    const [a] = es, dead: TraceEntry = { ...structuredClone(a), kind: "dead_letter", steps: [{ act: { type: "redeliver", port: "jobs", key: "#1" }, message: a.steps![0].message!, outcome: "dead_letter", events: [{ dir: "~", port: "jobs", key: "#1", msg: "DeadLetter", values: [] }], externals: [], sent: [], after: structuredClone(a.steps![0].after) }] };
    return [a, dead, es[1], settlement(es, es[1].steps![0].sent[0].id, "lost"), ...es.slice(2)];
  });
  const breaks = (name: string, want: string, f: (st: TraceStep) => void = () => {}): void => {
    const x = pairOf(programs.find((y) => y.name === "dead letters of two conversations, which break a property")!), es = write(x, 24, { steps: 14 }).entries, n = es.findIndex((e) => e.steps?.some((st) => st.violated));
    f(es[n].steps!.find((st) => st.violated)!);
    out.push(one(name, x, chained(es), `${want} at ${n + 1}${want === "stopped" ? " (dead_letter)" : ""}`));
  };
  breaks("a dead letter that breaks a property", "stopped");
  breaks("the same, and another property too", "rejected", (st) => { st.violated!.push("other"); });
  breaks("the same, whose event is another", "rejected", (st) => { st.events[0].values = [1]; });
  breaks("the same, which left another state", "rejected", (st) => { const a = st.after as { v: Record<string, unknown> }; a.v.other = 1; });
  // (what an entry says beside the model's words is compared before the run is searched, and what comes before it all the same)
  add("an entry that no run explains, and then a step without its instant", "rejected at 1", (es) => { step(es, 1).events[1].msg = "No"; delete step(es, 3).now; });
  add("a step without its instant", "rejected at 3", (es) => { delete step(es, 3).now; });
  const failed = (name: string, want: string, f: (v: Record<string, unknown>, st: TraceStep) => void = () => {}): void => from(name, asksFirst, [none("m1"), none("m2")], want, (es) => { const { violation, steps } = es[1].refusal!; f(violation as never, steps[0]); steps[0].violation = structuredClone(violation); return es; });
  failed("a step that is refused for an error of the handler", "accepted");
  failed("the same, at another line", "rejected at 2 (trace.refusal)", (v) => { v.where = "line 9"; });
  failed("the same, of another value", "rejected at 2 (trace.refusal)", (v) => { v.message = `${String(v.message)} `; });
  failed("the same, which asked about another value", "rejected at 2 (trace.refusal)", (_v, st) => { st.externals[0].args = [0]; });
  failed("the same, which asked once more", "rejected at 2 (trace.refusal)", (_v, st) => { st.externals.push({ ...st.externals[0] }); });
  failed("the same, which did not ask", "rejected at 2 (trace.refusal)", (_v, st) => { st.externals = []; });
  // the runtime reads no key of a message on a port whose key is the instance's (test/trace-runtime.ts has the traces of both)
  from("a message that names another conversation than its instance's", BEHIND, [job("j0", 0)], "accepted", (es) => { es[0].steps![0].message!.key = "#19"; return es; });
  // what no step of the model gives: an error of the host's own, a copy past the budget, and an instant outside the range of the dates. The rest of the trace and the program tell where one may be
  const hosts = (name: string, p: { name: string; svc: string; comp: string }, violation: object, want: string, list: Given[] = [none("m1"), none("m2")], f: (es: TraceEntry[]) => TraceEntry[] = (es) => es): void => from(name, p, list, want, (es) => f(refused(es.length - 1, violation as { kind: string }, 1)(es)));
  const threw = { kind: "runtime_error", message: "no answer", host: true }, twice = (copy: string) => ({ kind: "property", property: "once", copy });
  hosts("an error of the host, where a step asks an external", asksFirst, threw, "accepted");
  hosts("an error of the host, where a step makes a value with 'new'", TOKENS, threw, "accepted", [none("m1", "c", "Ask")]);
  hosts("an error of the host, where no step asks it for a value", PAIR, threw, "rejected at 2 (trace.refusal)", [none("m1", "z"), none("m2", "z")]);
  hosts("a copy that no 'dup' is left for", ONCE, twice("m1"), "accepted", [none("m1"), none("m1")]);
  hosts("the same, of a message of another name", ONCE, twice("m1"), "rejected at 2 (trace.refusal)", [none("m1"), none("m2")]);
  hosts("the same, which is a copy of another one that was taken", ONCE, twice("m1"), "rejected at 3 (trace.refusal)", [none("m1", "z"), none("m2", "z"), none("m2", "z")]);
  hosts("the same, of a name that came on another port", ONCE, twice("m1"), "rejected at 2 (trace.refusal)", [none("m1", "z"), none("m1")]);
  hosts("the same, of a message that came in no step", ONCE, twice("m1"), "rejected at 1 (trace.refusal)", [none("m1")]);
  hosts("the same, which says something else", { ...ONCE, svc: ONCE.svc.replace("message P ", "message P  message Q ").replace("I ? P -> I", "I ? P -> I  I ? Q -> I"), comp: ONCE.comp.replace("on a?P { }", "on a?P { }  on a?Q { }").replace("on z?P { }", "on z?P { }  on z?Q { }") }, twice("m1"), "rejected at 2 (trace.refusal)", [none("m1"), none("m1", "a", "Q")]);
  // (one id for the messages of two conversations: the runtime tells a copy by the port and the id, and this is a sender that breaks the contract of ids)
  const keyed = { ...ONCE, svc: `type K = opaque\n${ONCE.svc.replace("contract A {", "contract A { key k: K ").replace("provides a: A", "provides a: A max 3").replace("provides z: A", "provides z: A max 3")}`, comp: ONCE.comp.replace("on a?P", "on a[k]?P").replace("on z?P", "on z[k]?P") }, to = (key: string, id: string): Given => ({ port: "a", key, msg: "P", values: [], id });
  hosts("a copy that no 'dup' is left for, in a conversation", keyed, twice("m1"), "accepted", [to("#1", "m1"), to("#2", "m2"), to("#1", "m1")]);
  hosts("the same, of a message that was taken in another conversation", keyed, twice("m1"), "rejected at 3 (trace.refusal)", [to("#1", "m1"), to("#2", "m2"), to("#2", "m1")]);
  hosts("a copy of a message of the same unit, which no 'dup' is left for", ONCE, twice("m1"), "accepted", [none("m1"), none("m1")], ([a, b]) => { const { after: _, ...st } = a.steps![0]; b.refusal!.steps.unshift(st); return [b]; });
  const copied = (why: string, p: { name: string; svc: string; comp: string }, list: Given[] = [none("m1"), none("m1")], id = "m1"): void => hosts(`a copy that is refused where ${why}`, p, { ...twice(id), property: "p" }, "rejected at 2 (trace.refusal)", list);
  copied("it is answered from a record", { ...ONCE, svc: ONCE.svc.replace("provides a: A ", "provides a: A dedup ") });
  copied("the component requires the port", { ...ONCE, svc: ONCE.svc.replace("service S { provides a: A ", "contract B { message P  queue 2  protocol { initial I  I ! P -> I } }\nservice S { requires a: B ") });
  copied("a broker sends it once more", BEHIND, [job("j0", 0), job("j0", 0)], "j0");
  // a timeline that goes back by one at a time: the run has an action for each, so that two readings may ask for any number of them
  const TIDE = pairOf({ name: "a timeline that goes back by one", svc: "type H = timeline back 1 max 1000000000\ncontract A { message P  queue 1  protocol { initial I  I ? P -> I } }\nservice S { provides a: A }", comp: "component C for S { var h: H  on a?P { h = now(H) } }" });
  const tide = (name: string, readings: number[], want: string): void => {
    const first = semantics(TIDE).initial(), s = component((first as { state: State }).state);
    let r = s.tl!.r[0], h = 0;
    out.push(one(name, TIDE, chained(readings.map((at, n) => {
      if (at < h) r -= h - at;
      h = at;
      return { form: 1, x: "one", g: 1, kind: "delivery", notes: [], steps: [{ act: { type: "deliver", port: "a" }, message: { msg: "P", values: [], id: `m${n + 1}` }, lines: [at], outcome: "received", events: [{ dir: "?", port: "a", msg: "P", values: [] }], externals: [], sent: [], after: { ...s, v: { h: at }, tl: { h: [at], r: [r] } } }] } as unknown as TraceEntry;
    })), want, 4));
  };
  tide("a timeline that is back by the moves that there is room for", [9, 4, 9], "accepted");
  tide("the same, each reading back by one", [9, 8, 7, 6, 5, 4, 3], "accepted");
  tide("the same, back by one more", [9, 3, 9], "inconclusive (limit.trace_states)");
  tide("the same, by several readings", [9, 6, 3, 0], "inconclusive (limit.trace_states)");
  tide("the same, by as many as no run can hold", [999_999_999, 0], "inconclusive (limit.trace_states)");
  hosts("a step outside the range of dates that the program has not", PAIR, { kind: "outside_date_range", message: "late", host: true }, "rejected at 2 (trace.refusal)", [none("m1", "z"), none("m2", "z")]);
  const day = (name: string, p: { name: string; svc: string; comp: string }, at: number, want: string): void => { const x = pairOf(p); out.push(one(name, x, chained([dated(p), outside(at)]), want)); };
  day("a step after the range of the dates", DATED, DAY3 + 29 * DAY, "accepted");
  day("a step before the range of the dates", DATED, DAY3 - 3 * DAY, "accepted");
  out.push(one("a step before the range of the dates, and then the first one in it", pairOf(DATED), chained([outside(DAY3 - 3 * DAY), dated(DATED)]), "accepted"));
  day("the same, whose instant is in the range", DATED, DAY3 + 1, "rejected at 2 (trace.refusal)");
  day("a request whose answer may be due after the range of the dates", DUE, DAY3 + 29 * DAY - 3_600_000, "accepted");
  day("the same, which is due before the range ends", DUE, DAY3 + 29 * DAY - 3_600_001, "rejected at 2 (trace.refusal)");
  // two messages of one unit are on their way at once, so `new` did not give them one value
  const unit = (names: string[]) => (es: TraceEntry[]): TraceEntry[] => { for (const [k, e] of es.entries()) for (const x of [e.steps![0].sent[0], e.steps![0].events[1]]) x.values = [names[k]]; return [{ ...es[0], kind: "unit", steps: es.flatMap((e) => e.steps!) }]; };
  from("two values that 'new' gave in one unit", HOLD, [none("m1", "c", "Ask"), none("m2", "c", "Ask")], "accepted", unit(["#a", "#b"]));
  from("one value that 'new' gave to two queues in one unit", HOLD, [none("m1", "c", "Ask"), none("m2", "d", "Ask")], "rejected at 1", unit(["#a", "#a"]));
  from("one value that 'new' gave twice in one unit", HOLD, [none("m1", "c", "Ask"), none("m2", "c", "Ask")], "rejected at 1", unit(["#a", "#a"]));
  // a record has the answers of its own message, and an `Ack` of it once; an opening that was refused for want of a place has none
  const kept = answers("an Ack at once, and a record", "", "send jobs!Ack"), dedup = { ...kept, name: "an Ack at once, and a record", svc: kept.svc.replace("max 1", "max 1 dedup") };
  type Dd = { dd: { id: number; r: object[] }[] };
  from("the record of a message that a broker keeps", dedup, [job("j0", 0)], "accepted");
  from("the same, which has the Ack twice", dedup, [job("j0", 0)], "rejected at 1", (es) => { const [d] = (es[0].steps![0].after as unknown as Dd).dd; d.r.push(d.r[0]); return es; });
  from("a message that has two records", dedup, [job("j0", 0)], "rejected at 1", (es) => { const { dd } = es[0].steps![0].after as unknown as Dd; dd.push({ ...dd[0], id: dd[0].id + 1 }); return es; });
  // the record of a message that a broker keeps has the `Ack` of a later step, where the run has it there (rule 12)
  const slow = answers("a late Ack, and a record", "", "send jobs!More"), behind = { ...slow, svc: slow.svc.replace("max 1", "max 1 dedup"), comp: "component C for S per m: K { var n: int[0..2] = 0  on jobs?Job(b) { n = 1 }  on ctl?Go { if n == 1 { n = 2  send jobs!Ack } } }" };
  from("a record with the Ack of a later step", behind, [job("m1", 0), { ...BEFORE_J1[1], id: "m2" }], "accepted");
  from("a record without the Ack of a later step", behind, [job("m1", 0), { ...BEFORE_J1[1], id: "m2" }], "rejected at 2 (trace.step)", (es) => { (es[1].steps![0].after as unknown as Dd).dd[0].r = []; return es; });
  from("an Ack that was late as it was sent", kept, [job("j0", 0)], "rejected at 1", (es) => { es[0].steps![0].sent[0].answers!.stale = true; return es; });
  const full = programs.find((x) => x.name === "a broker and records")!, of = (k: string, id: string): Given => ({ port: "jobs", key: k, msg: "Job", values: [], id });
  from("a request that had no place, and then answered from a record", ONE_TILL, [{ port: "a", key: "#1", msg: "Pay", values: [], id: "m1" }, { port: "a", key: "#2", msg: "Pay", values: [], id: "m2" }, { port: "a", key: "#2", msg: "Pay", values: [], id: "m2" }], "rejected at 3", (es) => { es[2].steps![0] = { ...es[2].steps![0], outcome: "replayed", events: [], sent: [] }; return es; });
  // one word of the transport on the answers of two conversations, of which the next message needs the room of the other: what the broker does after it is after it
  from("two Acks that are lost at once", full, [of("#2", "m1"), none("g1", "adm", "Go"), of("#1", "m3"), none("g2", "adm", "Go"), of("#2", "m5")], "accepted", (es) => { const e = settlement(es, "o1", "lost"); return [...es.slice(0, 4), { ...e, settles: { ...e.settles!, ids: ["o1", "o2"] } }, es[4]]; });
  // a message that the component rejects, on a port with requests: its peer is where it is when it has sent it
  from("a request that is rejected", ASKED, [none("m1", "a", "Pay"), none("m2", "a", "Pay")], "accepted");
  from("a request that is rejected, and that the component answers at once", { ...ASKED, name: "a port with requests, answered at once", comp: "component C for S { on a?Pay { send a!Paid } }" }, [none("m1", "a", "Pay")], "rejected at 1", (es) => {
    const { replies: _, ...st } = es[0].steps![0];
    es[0].steps![0] = { ...st, outcome: "rejected", reason: "protocol", events: [] };
    return es;
  });
  // an answer that comes too late ends what is checked, at a step that is kept, that is refused, and within a unit that is refused
  for (const [n, seed, s] of [[0, 7, 0], [1, 1, 0], [2, 3, 1]] as const) {
    const x = pairOf(LATE[n]), es = write(x, seed, { steps: 14, ...(n === 2 ? { units: true } : {}) }).entries, k = es.findIndex((e) => (n ? e.refusal : e.steps?.some((st) => st.act.type === "deliver" && st.act.port === "b")));
    out.push({ name: LATE[n].name, want: `stopped at ${k + 1} (late_response)`, got: (lib) => said(lib.checkInstance(x.service, x.component, "one", later(es, k, 10, s)), true) });
  }
  // what never reached the component is in no set: any number of jobs may have been lost before each of these
  out.push(one("forty jobs, before each of which any number may have been lost", pairOf(LOSSY), given(pairOf(LOSSY), Array.from({ length: 40 }, (_x, n): Given => ({ port: "jobs", key: `#${n}`, msg: "Job", values: [], id: `j${n}` }))), "accepted", 20));
  // and what was possible long ago is not kept: the sets of a longer trace are no larger
  for (const [name, seed, most] of [["a broker, and two conversations at its max", 1, 100], ["a broker and records", 3, 100], ["a late Ack", 1, 100], ["messages in any order", 15, 400]] as const) out.push(one(`${name}, 150 entries`, pairOf(programs.find((p) => p.name === name)!), longOf(name, 150, seed), "accepted", most));
  return out;
}
/** the first `n` entries of a long run of a program */
const longOf = (name: string, n: number, seed = 1): TraceEntry[] => chained(write(pairOf(programs.find((p) => p.name === name)!), seed, { steps: n * 5, prompt: true }).entries.slice(0, n));
/** two entries as the one of a unit that was refused for its second step */
const together = (pair: Pair, how: "queue_full" | "property") => ([a, b]: TraceEntry[]): TraceEntry[] => {
  const violation = how === "property" ? { kind: "property", property: pair.service.properties[0].name } : { kind: "queue_full" }, { steps: _, refusal: _r, ...e } = a;
  const last = b.steps?.[0] ?? b.refusal!.steps[0], { after: _a, ...s } = last;
  // (the send that breaks the property is one of its events, and the one that found a full queue is not)
  return [{ ...e, kind: "refusal", refusal: { steps: [a.steps![0], { ...s, outcome: "violation", events: how === "property" ? s.events : s.events.filter((x) => x.dir === "?"), sent: [], violation }], violation } } as TraceEntry];
};
const LOSSY = { name: "jobs that may be lost", svc: "type K = opaque\ncontract Deliver { key m: K  message Job  message Ack  queue 1  protocol { initial R  R ? Job -> W  W ! Ack -> R } }\nservice S { provides jobs: Deliver max 1  faults { redeliver on jobs, loss any on jobs } }", comp: "component C for S { on jobs[m]?Job { send jobs[m]!Ack } }" };
const BELL = { name: "a bell that rings once", svc: "contract A { message P  queue 2  protocol { initial I  I ? P -> I } }\ncontract Bell { message Ring  queue 1  protocol { initial I  I ! Ring -> I } }\nservice S { provides a: A  provides bell: Bell  property once: at_most 1 bell!Ring }", comp: "component C for S { on a?P { send bell!Ring } }" };
/** the peer of `z` gives B only when it had X and then gave A; what it sends before it had X, it sends again */
const EITHER = { name: "two queues of one place",
  svc: "contract A { message P  protocol { initial I  I ? P -> I } }\ncontract Z { message A  message B  message X  queue 1  protocol { initial S0  S0 ? A -> S0  S0 ! X -> S1  S1 ? A -> S2  S2 ? B -> S0  S1 ! X -> S1  S2 ! X -> S2 } }\ncontract Bell { message Ring  queue 1  protocol { initial I  I ! Ring -> I } }\nservice S { provides a: A  provides z: Z  provides bell: Bell }",
  comp: "component C for S { on a?P { send z!X  send bell!Ring }  on z?A { }  on z?B { } }" };
/** a step that sends two messages to one queue, and one to another */
const UNIT = { name: "a unit of two messages", svc: "contract A { message P  message Q  message R  queue 2  protocol { initial I  I ? P -> J  J ! Q -> K  K ! R -> I } }\ncontract Bell { message Ring  queue 1  protocol { initial I  I ! Ring -> I } }\nservice S { provides a: A  provides bell: Bell }", comp: "component C for S { on a?P { send a!Q  send a!R  send bell!Ring } }" };
/** two messages to a broker, each of which it takes by itself */
const ANSWERS = { name: "two answers of one step", svc: "contract Deliver { key m: K  message Job  message More  message Ack  queue 2  protocol { initial R  R ? Job -> W  W ! More -> W  W ! Ack -> R } }\nservice S { provides jobs: Deliver max 1  faults { redeliver on jobs } }".replace(/^/, "type K = opaque\n"), comp: "component C for S per m: K { on jobs?Job { send jobs!More  send jobs!Ack } }" };
/** two messages have room on their way */
const TWO = { name: "two on their way", svc: "contract A { message P(b: bool)  queue 2  protocol { initial I  I ? P -> I } }\nservice S { provides a: A  faults { dup 1 } }", comp: "component C for S { var n: bool = false  on a?P(b) { n = b } }" };
/** what `new` gives is on its way, twice */
const HOLD = { name: "values of 'new' on their way", svc: "type T = opaque\ncontract A { message Ask  queue 2  protocol { initial I  I ? Ask -> I } }\ncontract G { message Give(t: T)  queue 2  protocol { initial I  I ! Give -> I } }\nservice S { provides c: A  provides d: A  provides g: G  provides h: G }", comp: "component C for S { on c?Ask { send g!Give(new) }  on d?Ask { send h!Give(new) } }" };
const ASKED = { name: "a port with requests", svc: "contract A { message Pay  message Paid  message Late  queue 1  protocol { initial I  I ? Pay -> P  P ! Paid -> I  P ! Late -> I }  request Pay -> Paid within 2ms else Late }\nservice S { provides a: A  time { timer lag 0ms } }", comp: "component C for S { timer slow  on a?Pay { start slow after 1ms }  on slow { send a!Paid } }" };
const ONE_TILL = { name: "requests, and one place", svc: "type K = opaque\ncontract A { key k: K  message Pay  message Paid  message Late  queue 1  protocol { initial I  I ? Pay -> P  P ! Paid -> D  P ! Late -> D }  request Pay -> Paid within 2ms else Late }\nservice S { provides a: A max 1  time { timer lag 0ms } }", comp: "component C for S { var x: K  timer slow  on a[k]?Pay { x = k  start slow after 1ms }  on slow { send a[x]!Paid } }" };
/** the component reads what day it is, in January; and the same with an answer that is due within an hour */
const ECHO = { name: "an echo", svc: "contract A { message P(n: int[0..3])  message Q(n: int[0..3])  queue 1  protocol { initial I  I ? P -> J  J ! Q -> I } }\nservice S { provides a: A }", comp: "component C for S { on a?P(n) { send a!Q(n) } }" };
const RECORD = { name: "answers from a record", svc: "contract A { message P(b: bool)  message Q  message R  queue 1  protocol { initial I  I ? P -> J  J ! Q -> I  J ! R -> I } }\nservice S { provides a: A dedup  faults { dup 1, loss 1 } }", comp: "component C for S { on a?P(b) { send a!R } }" };
/** the component rejects an A that crossed its X */
const CROSS = { name: "messages that cross", svc: "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\ncontract Z { message A  message D  message X  queue 1  protocol { initial I  I ? A -> J  I ! X -> K  J ? D -> I  K ? D -> I } }\nservice S { provides adm: Adm  provides z: Z  faults { loss 1 on z } }", comp: "component C for S { var did: bool = false  on adm?Go { if not did { did = true  send z!X } }  on z?A { }  on z?D { } }" };
/** the component gives a token of its own, and keeps it or not */

const KEPT = { ...TOKENS, name: "tokens, the last one kept", comp: "component C for S { var t: T  on c?Ask { t = new  send c!Give(t) } }" };

/** What is said of the form of a trace, and of a trace that this version cannot read */
function forms(): Case[] {
  const pair = pairOf(SHOP), es = shop(), whole = text(es), lines = whole.split("\n").slice(0, -1), out: Case[] = [];
  const form = (name: string, t: string | string[], want: string): void => {
    out.push({ name, want, got: (lib) => {
      const r = lib.checkTrace(pair.service, pair.component, (Array.isArray(t) ? t : [t]).map((x, n) => ({ name: `f${n + 1}`, text: x })));
      return `${r.result}${r.malformed ? ` by ${r.malformed.rule}${r.malformed.entry !== undefined ? ` at ${r.malformed.entry}` : ""}` : `, ${r.entries} entries`}${r.cut ? `, ${r.cut.join()} cut` : ""}${r.empty ? `, ${r.empty.join()} empty` : ""}${[r.inconclusive?.[0] ?? r.stopped?.[0]].map((x) => (x ? ` (${x.code}${x.entry !== undefined ? ` at ${x.entry}` : ""})` : "")).join("")}`;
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
  // (a run that stopped has an entry out whose export it did not note: the next run writes it again, wherever that one's own entries are)
  form("an entry again in the file of the next run, before the others of that run", [all(lines.slice(0, 4)), all([lines[0], lines[3], ...lines.slice(4)])], "accepted, 5 entries");
  form("an entry again in the file of the next run, after the others of that run", [all(lines.slice(0, 4)), all([lines[0], ...lines.slice(4), lines[2]])], "accepted, 5 entries");
  form("an entry again in the file of the next run, with other content", [all(lines.slice(0, 4)), all([lines[0], JSON.stringify({ ...es[2], notes: ["x"] }), ...lines.slice(4)])], "malformed by W1 at 3");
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
  form("a file with nothing in it", "", "inconclusive, 0 entries, f1 empty (trace.nothing_checked)");
  form("a header that was cut", lines[0].slice(0, 40), "inconclusive, 0 entries, f1 empty (trace.nothing_checked)");
  form("a header alone", `${lines[0]}\n`, "inconclusive, 0 entries (trace.nothing_checked)");
  form("no trace", "hello", "malformed by form");
  form("another JSON", '{"a": 1', "malformed by form");
  form("an entry of a later form", text(chained(es.map((e, n) => (n === 3 ? { ...e, form: 2 } : e)))), "inconclusive, 5 entries (trace.newer_form at 4)");
  // (the kind and the field go together: each alone is no entry of form 1)
  const log = { port: "cli", log: "l1", at: [1, 0, 0, 7] };
  form("a step whose message comes from a log", text(chained([...es, { ...es[1], kind: "log", log }])), "inconclusive, 6 entries (trace.newer_form at 6)");
  form("the same, which does not say where in the log", text(chained([...es, { ...es[1], kind: "log" }])), "malformed by form at 6");
  form("a step of another kind that has a place in a log", text(chained([...es, { ...es[1], log }])), "malformed by form at 6");
  form("the same of a later form", text(chained([...es, { ...es[1], form: 2, log }])), "inconclusive, 6 entries (trace.newer_form at 6)");
  // W6: what became of a message that was sent
  const fate = (f: (es: TraceEntry[]) => TraceEntry[]): string => text(chained(f(shop())));
  form("a fate before the message was sent", fate((xs) => [xs[1], xs[0], ...xs.slice(2)]), "malformed by W6 at 1");
  form("a fate of a message that nobody sent", fate((xs) => { xs[1].settles!.ids = ["o9"]; return xs; }), "malformed by W6 at 2");
  form("two fates of one message", fate((xs) => [xs[0], xs[1], xs[1], ...xs.slice(2)]), "malformed by W6 at 3");
  form("a fate of a message on another queue", fate((xs) => { xs[1].settles!.queue = { port: "none" }; return xs; }), "malformed by W6 at 2");
  form("a fate of no message", fate((xs) => { xs[1].settles!.ids = []; return xs; }), "malformed by form at 2");
  form("a copy of a message that nobody sent", fate((xs) => { xs[1].counted = [{ id: "o9" }]; return xs; }), "malformed by W6 at 2");
  // in a store one commit's messages to one queue are one unit, which has one fate; on a port with `redeliver` each is one, and so it is in process
  const sends = (name: string, p: { name: string; svc: string; comp: string }, runtime: "durable" | "in-process", f: (w: (ids: string[], how?: "taken" | "lost") => TraceEntry, es: TraceEntry[]) => TraceEntry[], want: string): void => {
    const x = pairOf(p), given2 = given(x, [p === ANSWERS ? { port: "jobs", msg: "Job", values: [], id: "j0" } : none("m1")]), { sent } = given2[0].steps![0], key = (id: string): string => `O:1:c1:${sent.findIndex((m) => m.id === id) + 1}`;
    const word = (ids: string[], how: "taken" | "lost" = "taken"): TraceEntry => ({ ...settlement(given2, ids[0], how), settles: { queue: { port: sent.find((m) => m.id === ids[0])!.port }, ids, how, ...(runtime === "durable" ? { keys: ids.map(key) } : {}) } });
    const t = text(chained(f(word, given2)), { ...HEADER, runtime });
    out.push({ name: `${name}, ${runtime}`, want, got: (lib) => { const r = lib.checkTrace(x.service, x.component, [{ name: "t", text: t }]); return `${r.result}${r.malformed ? ` by ${r.malformed.rule} at ${r.malformed.entry}` : ""}`; } });
  };
  sends("a conversation that is in no state of one", ANSWERS, "durable", (_w, xs) => { (xs[0].steps![0].after as unknown as { cv: { o: number }[][] }).cv[0].push({ o: 2 }); return xs; }, "malformed by form at 1");
  sends("the two messages of a unit in one settlement", UNIT, "durable", (w, xs) => [...xs, w(["o1", "o2"])], "accepted");
  sends("one of the two messages of a unit", UNIT, "durable", (w, xs) => [...xs, w(["o1"])], "malformed by W6 at 2");
  sends("the two messages of a unit in two settlements", UNIT, "durable", (w, xs) => [...xs, w(["o1"]), w(["o2"])], "malformed by W6 at 2");
  sends("the two messages of a unit in two settlements", UNIT, "in-process", (w, xs) => [...xs, w(["o1"]), w(["o2"])], "accepted");
  sends("the messages of two units in one settlement", UNIT, "durable", (w, xs) => { const e = w(["o1", "o2"]); e.settles!.ids.push("o3"); e.settles!.keys!.push("O:1:c1:3"); return [...xs, e]; }, "malformed by W6 at 2");
  sends("one message of a unit, and the other one was taken off before", UNIT, "durable", (w, xs) => { const e = w(["o1"]), { settles: _, ...x } = e; return [...xs, { ...x, kind: "observation", left: { ids: ["o2"], keys: ["O:1:c1:2"] } } as TraceEntry, e]; }, "accepted");
  sends("a message that was taken off before", UNIT, "durable", (w, xs) => { const e = w(["o3"]), { settles: _, ...x } = e; return [...xs, { ...x, kind: "observation", left: { ids: ["o3"], keys: ["O:1:c1:3"] } } as TraceEntry, e]; }, "malformed by W6 at 3");
  sends("a message by the key of another", UNIT, "durable", (w, xs) => { const e = w(["o3"]); e.settles!.keys = ["O:1:c1:1"]; return [...xs, e]; }, "malformed by W6 at 2");
  sends("two answers to a broker in two settlements", ANSWERS, "durable", (w, xs) => [...xs, w(["o1"]), w(["o2"])], "accepted");
  sends("two answers to a broker in one settlement", ANSWERS, "durable", (w, xs) => [...xs, w(["o1", "o2"])], "malformed by W6 at 2");
  sends("an answer to a broker that was taken off before", ANSWERS, "durable", (w, xs) => { const e = w(["o2"]), { settles: _, ...x } = e; return [...xs, { ...x, kind: "observation", left: { ids: ["o2"], keys: ["O:1:c1:2"] } } as TraceEntry, e]; }, "accepted");
  const read = (name: string, x: Pair, es: TraceEntry[], want: string, runtime: "durable" | "in-process" = "in-process"): void => { const t = text(chained(es), { ...HEADER, runtime }); out.push({ name, want, got: (lib) => { const r = lib.checkTrace(x.service, x.component, [{ name: "t", text: t }]), no = r.rejected?.[0] ?? r.inconclusive?.[0]; return `${r.result}${r.malformed ? ` by ${r.malformed.rule} at ${r.malformed.entry}` : no ? ` at ${no.entry} (${no.code})` : ""}`; } }); };
  // an answer that a record gives again has the id of the first one, and a name and a key in the store of its own: the key says which of the two is handed over once more
  const resent = (name: string, want: string, f: (xs: { took: TraceEntry; again: TraceEntry; counted: (key: string, id?: string) => TraceEntry; word: (id: string, key: string) => TraceEntry }) => TraceEntry[], dup = 1): void => {
    const x = pairOf({ ...RECORD, svc: RECORD.svc.replace("dup 1", `dup ${dup}`) }), p: Given = { port: "a", msg: "P", values: [true], id: "m1" }, [took, b] = given(x, [p, p]), { act, message, sent: [r], after } = took.steps![0], { steps: _, refusal: _r, ...e } = b;
    const again: TraceEntry = { ...e, kind: "delivery", steps: [{ act, message, outcome: "replayed", events: [], externals: [], sent: [{ ...r, ref: "r1", copy: true }], after: structuredClone(after) } as TraceStep] };
    read(name, x, f({ took, again, counted: (key, id = "o1") => ({ ...e, kind: "observation", counted: [{ id, key }] }), word: (id, key) => { const w = settlement([took, again], "o1", "taken"); return { ...w, settles: { ...w.settles!, ids: [id], keys: [key] } }; } }), want, "durable");
  };
  const FIRST = "O:1:c1:1", AGAIN = "O:2:c2:1";
  resent("an answer given again, which is handed over once more", "accepted", ({ took, again, counted, word }) => [took, again, counted(AGAIN), word("o1", FIRST), word("r1", AGAIN)]);
  resent("the same, once the first one was taken", "accepted", ({ took, again, counted, word }) => [took, again, word("o1", FIRST), counted(AGAIN), word("r1", AGAIN)]);
  resent("the first answer and the one given again, each handed over once more, where one copy may be", "accepted", ({ took, again, counted }) => [took, again, counted(FIRST), counted(AGAIN)]);
  resent("the first answer, which is handed over twice more", "rejected at 4 (trace.copies)", ({ took, again, counted }) => [took, again, counted(FIRST), counted(FIRST)]);
  resent("an answer given again, by the key of no message", "malformed by W6 at 3", ({ took, again, counted }) => [took, again, counted("O:2:c2:2")]);
  resent("an answer given again, by its own name", "malformed by W6 at 3", ({ took, again, counted }) => [took, again, counted(AGAIN, "r1")]);
  resent("an answer that is handed over once more after it was taken", "malformed by W6 at 4", ({ took, again, counted, word }) => [took, again, word("o1", FIRST), counted(FIRST)], 2);
  // a refusal for an error of the host's own, or for the range of the dates
  const asks2 = pairOf(asksFirst), fails = (name: string, v: object, want: string): void => read(name, asks2, refused(1, v as { kind: string }, 1)(given(asks2, [none("m1"), none("m2")])), want);
  const threw = { kind: "runtime_error", message: "no answer", host: true };
  fails("an error of the host's own", threw, "accepted");
  fails("the same, with the code of an error of the handler's", { ...threw, code: "runtime.out_of_range" }, "accepted");
  fails("the same, with a code that this version does not know", { ...threw, code: "runtime.none_of_these" }, "inconclusive at 2 (trace.newer_form)");
  fails("an error of the handler's, as one of the host's", { ...threw, where: "line 1" }, "malformed by form at 2");
  fails("an error about a value that the host gave, where the handler sends it", { ...threw, code: "runtime.not_opaque", where: "line 1" }, "accepted");
  fails("the same, which is not said to be the host's: no step of the model gives it", { kind: "runtime_error", message: "no opaque value", code: "runtime.not_opaque", where: "line 1" }, "rejected at 2 (trace.refusal)");
  fails("a property that is broken, as an error of the host's", { ...threw, property: "p" }, "malformed by form at 2");
  fails("a queue that is full, as an error of the host's", { kind: "queue_full", host: true }, "malformed by form at 2");
  fails("an error that is said not to be the host's", { ...threw, host: false }, "malformed by form at 2");
  fails("a step outside the range of the dates, which is no error of the host's", { kind: "outside_date_range", message: "late" }, "malformed by form at 2");
  fails("the same, with the code of an error", { kind: "outside_date_range", message: "late", host: true, code: "runtime.date_none" }, "malformed by form at 2");
  read("a refusal without the step that is refused", asks2, [{ ...given(asks2, [none("m1")])[0], kind: "refusal", steps: undefined, refusal: { steps: [], violation: threw } } as TraceEntry], "malformed by form at 1");
  fails("the same, of a copy", { kind: "outside_date_range", message: "late", host: true, copy: "m1" }, "malformed by form at 2");
  // what an entry of each kind has, and a step of each act and outcome
  const shaped = (name: string, n: number, f: (e: TraceEntry, st: TraceStep) => void): void => form(name, fate((xs) => { f(xs[n - 1], xs[n - 1].steps?.[0] as TraceStep); return xs; }), `malformed by form at ${n}`);
  shaped("a timer whose entry is a delivery", 4, (e) => { e.kind = "delivery"; });
  shaped("a settlement that has steps", 2, (e) => { e.steps = es[0].steps!; });
  shaped("a delivery that names a timer", 1, (_e, st) => { (st.act as unknown as Record<string, unknown>).timer = "late"; });
  shaped("a message that was taken, and broke a property", 1, (_e, st) => { st.violated = ["sold"]; });
  shaped("a timer that was rejected", 4, (_e, st) => { Object.assign(st, { outcome: "rejected", reason: "protocol" }); });
  shaped("a fate of one message twice", 2, (e) => { e.settles!.ids.push("o1"); });
  shaped("a state without its variables", 1, (_e, st) => { delete (st.after as Partial<After>).v; });
  shaped("a refusal whose last step is another violation", 4, (e, st) => { const { after: _, ...x } = st; delete e.steps; Object.assign(e, { kind: "refusal", refusal: { steps: [{ ...x, outcome: "violation", violation: { kind: "queue_full" } }], violation: { kind: "property", property: "sold" } } }); });
  form("a breach of the assumptions before anything was done", text(chained([{ ...es[0], breach: [{ id: "b1", breach: ["x"] }] }, es[1]])), "inconclusive, 2 entries (trace.nothing_checked at 1)");
  out.push(one("an instance with no entry", pair, [], "inconclusive (trace.nothing_checked)"));
  form("an entry written while no trace was kept", text(chained(es.map((e, n) => (n === 3 ? { ...e, short: true } : e)))), "inconclusive, 5 entries (trace.not_kept at 4)");
  form("a kind that this version does not know, after an entry that no run explains", text(chained([es[0], es[3], { ...es[1], kind: "log", log }])), "rejected, 3 entries");
  form("a breach of the assumptions before an entry that no run explains", text(chained([es[0], { ...es[1], breach: [{ id: "b1", breach: ["x"] }] }, es[0]])), "inconclusive, 3 entries (trace.partly_checked at 2)");
  // what the report has of instances that are explained to the end, that stopped, and that no run explains. (A breach in the last entry is one too: its step is compared with nothing)
  const many = (name: string, xs: Record<string, TraceEntry[]>, want: object): void => {
    const t = text(Object.entries(xs).flatMap(([x, ys]) => chained(ys.map((e) => ({ ...e, x })))));
    out.push({ name, want: JSON.stringify(want), got: (lib) => { const r = lib.checkTrace(pair.service, pair.component, [{ name: "t", text: t }]); return JSON.stringify({ result: r.result, accepted: r.accepted, unchecked: r.unchecked, rejected: r.rejected?.map((x) => x.instance), stopped: r.stopped?.map((x) => [x.instance, x.code, x.entry, x.why, x.texts.join(), x.unchecked]) }); } });
  };
  const at = (n: number, ys = es): TraceEntry[] => ys.map((e, k) => (k === n ? { ...e, breach: [{ id: "b1", breach: ["late", "lost"] }] } : e)), unlikely = [es[0], es[3]], stop = (x: string, n: number, left: number): unknown[] => [x, "trace.partly_checked", n, "breach", "late,lost", left];
  many("an instance that is explained whole, and one up to a breach", { a: es, b: at(2) }, { result: "inconclusive", accepted: 1, unchecked: 3, stopped: [stop("b", 3, 3)] });
  many("a breach in the last entry", { a: at(4) }, { result: "inconclusive", accepted: 0, unchecked: 1, stopped: [stop("a", 5, 1)] });
  many("a breach, and then entries that this version does not read", { a: [...at(2).slice(0, 4), { ...es[4], form: 2 } as unknown as TraceEntry] }, { result: "inconclusive", accepted: 0, unchecked: 3, stopped: [stop("a", 3, 3)] });
  many("an instance that stopped, and one that no run explains", { a: at(2), b: unlikely, c: es }, { result: "rejected", accepted: 1, unchecked: 3, rejected: ["b"], stopped: [stop("a", 3, 3)] });
  many("eleven instances that stopped", Object.fromEntries(Array.from({ length: 11 }, (_x, n) => [`i${10 + n}`, at(1)])), { result: "inconclusive", accepted: 0, unchecked: 44, stopped: Array.from({ length: 10 }, (_x, n) => stop(`i${10 + n}`, 2, 4)) });
  out.push(one("a trace, with room for one state", pairOf(SHOP), es, "inconclusive (limit.trace_states)", 1));
  return out;
}
/** The trace of a run of the model */
const run = (name: string, pair: Pair, es: TraceEntry[]): Case => one(name, pair, es, toEnd(es));
/** Traces that the model's runs give, of programs of every kind: none is rejected */
const written = (list: { name: string; svc: string; comp: string }[]): Case[] => list.flatMap((p) => {
  let pair: Pair;
  try { pair = pairOf(p); } catch { return []; }
  return pair.component.clocks?.length ? [] : [run(`${p.name}, a run`, pair, write(pair, 1, { steps: 40, units: true }).entries)];
});

if (!MUTATE) {
  // ---- 1
  const sets: [string, { name: string; svc: string; comp: string }[], number][] = [
    ["the corpus", corpus(), LONG ? 20 : 3], ["the small programs", programs, LONG ? 60 : 10], ["the programs of the broker's ledger", ledgerPrograms, LONG ? 8 : 1],
    ["random programs with a broker", Array.from({ length: LONG ? 300 : 40 }, (_x, n) => [{ name: `random ${n + 1}`, svc: program(n + 1).svc, comp: program(n + 1).comp }, { name: `names ${n + 1}`, svc: named(n + 1).svc, comp: named(n + 1).comp }]).flat(), LONG ? 6 : 2],
  ];
  // (the first run that `viz run` ends before its last action, and the first that ends with the dead letter of its trace: below)
  let early: [Pair, Played] | undefined, broke: [Pair, Played, string[]] | undefined;
  for (const [what, list, seeds] of sets) {
    let traces = 0, entries = 0, ms = 0, stops = 0;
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
        const want = toEnd(w.entries);
        if (r.result !== (want === "accepted" ? want : "inconclusive") || (w.entries.length && said(found!) !== want)) { bad.push(`${p.name}, run ${seed}: ${found && said(found)}, and not ${want}: ${JSON.stringify(r.rejected?.[0] ?? r.inconclusive?.[0] ?? r.malformed)}`); continue; }
        if (found?.k !== "accepted" && found?.k !== "stopped") continue;
        if (found.k === "stopped") stops++;
        // the run, as a file: `viz run` takes it to its end (where it may find what a run that stops there has: no step that it can take, or a duty that is open), or to the violation that it is said to have
        const no = unplayed(pair, found.run, found.k === "stopped" ? found.stop.texts : undefined);
        if (no) bad.push(`${p.name}, run ${seed}: ${no}`);
        if (found.run.replay !== "whole") early ??= [pair, found.run]; else if (found.k === "stopped") broke ??= [pair, found.run, found.stop.texts];
      }
    }
    line(!bad.length, `${what}: the traces of ${traces} runs are accepted, but for ${stops} that are explained up to a dead letter that breaks a property, ${entries} entries (${Math.round(ms)} ms), and viz run takes each run found${bad.length ? `; ${bad.length} are not:\n       ${bad.slice(0, 3).join("\n       ")}` : ""}`);
  }

  // ---- 2
  const list = cases(LONG ? 60 : 8, LONG ? 4 : 2, LONG ? 3000 : 600), bad = list.flatMap((c) => wrong(c, LIB) ?? []), ok = list.filter((c) => /^(accepted|stopped)/.test(c.want)).length, stops = list.filter((c) => c.want.startsWith("stopped")).length, form = list.filter((c) => c.want === "malformed").length, no = list.length - ok - form;
  line(!bad.length && ok > 100 && no > 100, `${ok + no} short traces as the reference has them: ${ok - stops} accepted, ${stops} explained up to the same dead letter, and ${no} rejected at the same entry; ${form} more are malformed (${big} more have too many states for it)${bad.length ? `; ${bad.length} not:\n       ${bad.slice(0, 5).join("\n       ")}` : ""}`);
  const each = table(), t0 = [...each.apart, ...each.other];
  line(!t0.length && each.kinds === 104, `each outcome of a message on each of the ${each.kinds} kinds of port that a service can have (${each.none} more are none): of ${each.traces} traces, in which a step becomes one of each other outcome or its message comes again with each, the two say the same, and both take the ${each.takes} outcomes that they may and no other (${each.beyond} more have too many states for it)${t0.length ? `; ${t0.length} not:\n       ${t0.slice(0, 8).join("\n       ")}` : ""}`);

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
  // (what the traces of the model's runs, above, are held against: a run that stops before its end is not one that was played)
  const asks = pairOf(asksFirst), called = given(asks, [none("m1"), none("m2")]), found = checkInstance(asks.service, asks.component, "one", called), played = found.k === "accepted" ? found.run : undefined, short = structuredClone(played!);
  short.steps.find((x) => x.externals.length)!.externals.pop();
  const ends = [unplayed(asks, played!), unplayed(asks, short), unplayed(asks, { ...played!, replay: { at: 1, kind: "property" } }), unplayed(asks, played!, ["never a!Q"])];
  line(ends[0] === null && /stop\.external_needed/.test(ends[1] ?? "") && !!ends[2] && !!ends[3], `a run found is taken to its end, and not where an answer is left out, or where it has to end with a violation: ${ends[1]}`);
  // (nor where it ends with another violation than the one that is said)
  const [sooner, run1] = early!, its = run1.replay as Exclude<Played["replay"], "whole">, [other, run2, texts] = broke!;
  const others = [unplayed(sooner, { ...run1, replay: { ...its, kind: "queue_full" } }), unplayed(sooner, { ...run1, replay: { ...its, property: "never a!Q" } }), unplayed(other, run2, ["never a!Q"]), unplayed(other, run2)];
  line(unplayed(sooner, run1) === null && unplayed(other, run2, texts) === null && others.every(Boolean), `nor where it ends with another violation than the one that is said, by its kind or by its property: ${others.map((x) => x ?? "taken").join("; ")}`);

  // ---- 4. a long trace: what it costs by entry does not grow with it
  for (const [name, most] of [["messages that overtake", 10_000], ["three keys, and two places", 10_000], ["a broker, and two conversations at its max", 4000], ["a late Ack", 4000], ["a broker and records", 4000]] as const) {
    const p = pairOf(programs.find((x) => x.name === name)!), cost = [1000, LONG ? 20_000 : most].map((n) => {
      const some = longOf(name, n), t = performance.now(), r = checkInstance(p.service, p.component, "one", some);
      return { n: some.length, r: said(r), ms: performance.now() - t, whole: some.length === n };
    });
    line(cost.every((c) => c.r === "accepted" && c.whole) && cost[1].ms / cost[1].n < 4 * (cost[0].ms / cost[0].n) + 0.5, `${name}: ${cost.map((c) => `${c.n} entries in ${Math.round(c.ms)} ms (${(c.ms / c.n).toFixed(2)} ms each), ${c.r}`).join("; ")}`);
  }
} else {
  const S = "trace/sets.ts", C = "trace/check.ts", P = "trace/witness.ts", F = "trace/form.ts", I = "trace/index.ts", W = "trace/says.ts";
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
    { name: "a step is not compared with the state after it", file: C, from: "this.stateDiffers(K, st.after!, st, bind) ?? ", to: "", unsound: true },
    { name: "the run has each message that is discarded, also one that was only rejected before", file: C, from: "into(only ? this.came : this.seen,", to: 'into(st.outcome === "rejected" ? this.came : this.seen,' },
    { name: "any message of an exchange is discarded as a copy", file: C, from: "if (!had && !(m.id !== undefined && this.came", to: 'if (this.sem.kind[q.i] !== "exchange" && !had && !(m.id !== undefined && this.came', unsound: true },
    { name: "a copy is discarded on a port that the component provides", file: C, from: 'if (p.provided) no("a copy is discarded', to: 'if (false) no("a copy is discarded', unsound: true },
    { name: "a copy is answered from a record on a port that keeps none", file: C, from: "if (!want || !p.dedup) no(", to: "if (!want) no(", unsound: true },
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
    { name: "one copy is as good as two", file: C, from: "?.[1] ?? 0) >= n,", to: "?.[1] ?? 0) >= 1,", unsound: true },
    { name: "two messages of a peer have one name", file: C, from: "if (m.id !== undefined && (this.seen", to: "if (false && (this.seen", unsound: true },
    { name: "a message that was rejected, and another, have one name", file: C, from: " || y.met.includes(m.id))) return false;", to: ")) return false;", unsound: true },
    { name: "a record answers with anything", file: C, from: ".some((x) => this.replies(x, st.sent))) no(", to: ".some(() => true)) no(", unsound: true },
    { name: "a record of the trace has any answers", file: C, from: "if (!this.replies(want, all)) return", to: "if (false) return", unsound: true },
    { name: "the record of a dead letter is an empty one", file: C, from: 'q && st.outcome === "received" && m?.id !== undefined) this.records', to: "q && m?.id !== undefined) this.records" },
    { name: "a message that had no place has a record", file: C, from: 'q && st.outcome === "received" && m?.id !== undefined) this.records', to: 'q && act.type === "deliver" && m?.id !== undefined) this.records', unsound: true },
    { name: "the Ack of a later step is in no record", file: C, from: 'this.sets.broker(q.i) && r.r.length === want.length + 1 && ', to: "false && " },
    { name: "a rejected message is not asked of the model", file: C, from: 'if (r.k !== "ok" || r.outcome !== "rejected") no(', to: "if (false) no(", unsound: true },
    { name: "'new' gives a value that is kept", file: C, from: " ?? this.notNew(w.K, st, as);", to: ";", unsound: true },
    { name: "the run ends at the first way to a dead letter", file: C, from: "if (no) made.why = no; else ends.push(", to: "if (no) made.why = no; else if (!ends.length) ends.push(" },
    { name: "the last step costs nothing", file: C, from: "return { ...y, use: this.sets.spent(S, y.use), tried", to: "return { ...y, tried", unsound: true },
    { name: "a conversation that a step sends to has no opening before it", file: C, from: "this.before(w, q ? [q, ...near] : near, e, s);", to: "this.before(w, q ? [q] : [], e, s);" },
    { name: "an opening is looked at only where a step is of its conversation", file: I, from: 'if ("early" in way && !early) break;', to: 'if ("early" in way) break;' },
    { name: "only a broker makes an opening that may not wait", file: S, from: "return this.broker(i) || (first", to: "return this.broker(i) || (false && first" },
    { name: "only where the component may speak first may an opening not wait", file: S, from: "return this.broker(i) || (first", to: "return (first" },
    { name: "a message that waits takes no place from the next one of its conversation", file: C, from: "near.length + (bk ? 1 : 0) > free", to: "near.length > free" },
    { name: "the openings before a step have one round", file: C, from: "return [...all, ...all, ...qs];", to: "return all;" },
    { name: "only the conversations of a step have openings before it", file: C, from: "return [...all, ...all, ...qs];", to: "return [...qs, ...qs, ...qs];" },
    { name: "a message that waits leaves its place to the next one of its conversation", file: S, from: "ask.opens.n + (c && !c.rd && c.ci.length ? 1 : 0)", to: "ask.opens.n" },
    { name: "an opening comes before the room is made for it", file: C, from: "    ask.turn = ++this.turns;\n", to: "" },
    { name: "the actions before a step are in the order of the conversations", file: P, from: ".sort((a, b) => a.item.turn! - b.item.turn!)", to: "" },
    { name: "what a step does to a conversation that it sends to is not in the run", file: C, from: "use: this.sets.spent(S, y.use), from: y, items: o ?", to: "use: this.sets.spent(S, y.use), from: o ? y : y.from, items: o ?" },
    { name: "what a refused step needs is not what the run has", file: C, from: "if (ids.reduce((n, id) => n + most(", to: "if (true || ids.reduce((n, id) => n + most(", unsound: true },
    { name: "a message that a refused step took has no values after it", file: C, from: "binds.push(...(c.binds ?? []).filter((b) => x.sent.includes(b.of)));", to: "{ }", unsound: true },
    { name: "a refused step sends to a full queue", file: C, from: "if (here && ![...room.values()].every((xs) => xs.length))", to: "if (false)", unsound: true },
    { name: "no step is refused for the full queue of another conversation", file: C, from: "const full = !at && ev && ", to: "const full = false && ev && " },
    { name: "what a unit that is refused sent leaves its queue before the unit ends", file: C, from: " || !!w.gave?.has(t)", to: "", unsound: true },
    { name: "a refused step shares with those alone that cannot do without a fault", file: C, from: "this.spenders.add(id);", to: "{ }", unsound: true },
    { name: "a step may leave more variables than there are", file: C, from: "if (Object.keys(v).sort().join() !== Object.keys(K.v).sort().join()) return no(", to: "if (false) return no(", unsound: true },
    { name: "the state of a port with conversations is not compared", file: C, from: "if (mv[i] !== K.mv[i]) return no(", to: "if (!K.cv && mv[i] !== K.mv[i]) return no(", unsound: true },
    { name: "a dead letter breaks any properties", file: C, from: "|| !same(d.violated, st.violated)) made.why", to: ") made.why", unsound: true },
    { name: "the event of a dead letter is any", file: C, from: "else if (!same([d.event], st.events) || st.externals.length || st.sent.length) made.why", to: "else if (false) made.why", unsound: true },
    { name: "a dead letter that breaks a property leaves any state", file: C, from: "if (no) made.why = no; else ends.push(", to: "ends.push(", unsound: true },
    { name: "a violation is its kind alone", file: C, from: '!sameText(violationText(r), violationText(v), (a, b) => a.startsWith("#?") && bind(a, b))', to: "r.kind !== v.kind", unsound: true },
    { name: "what a refused step asked is not compared", file: C, from: " || !same(r.calls ?? [], st.externals, bind)) return false;", to: ") return false;", unsound: true },
    { name: "'new' gives a value that is on its way to the same peer", file: C, from: "const Y = this.of(w, t).filter((y) => !this.holds(y, this.gives)), ask", to: "const Y = this.of(w, t), ask", unsound: true },
    { name: "'new' gives a value that is on its way to another peer", file: C, from: "if (!had.length) return;", to: "return;", unsound: true },
    { name: "the record of a message has its own Ack twice", file: C, from: ' && !(id === st.message?.id && st.act.type === "deliver" && this.place(this.port(st.act.port), st.act.key) === q) ?', to: " ?", unsound: true },
    { name: "an answer is as late as an entry says", file: C, from: " || (mine[k].answers?.stale && !m.g)", to: "", unsound: true },
    { name: "the record that a broker answers from is not as the entry has it", file: C, from: "if (has && has.r.length !== rec.r.length) return null;", to: "", unsound: true },
    { name: "a unit in which an answer is late is not in the run", file: C, from: "if (r instanceof Ended) this.alongside(w, e, T, T);", to: "" },
    { name: "what one conversation does for the place of another is before what is told of it", file: C, from: "this.before(w, [...by.values()].map((x) => x.q), e, s);\n    for (const { q, is } of by.values()) {\n      const Y = this.of(w, q);", to: "for (const { q, is } of by.values()) {\n      const Y = this.closed(w, q, e, s);", unsound: true },
    { name: "the peer whose message is rejected is where it was before it", file: C, from: "ev: p.contract.trans.get(c0.mv)?.get(`?${m.msg}`) ?? c0.ev, ", to: "" },
    { name: "a message that a refused step took leaves its name free", file: C, from: "return name !== undefined && this.lastOf.get(name)! > e ? [", to: "return name === undefined && !e ? [" },
    { name: "one name is two messages", file: C, from: "if (had !== undefined && had !== tag) throw", to: "if (false) throw", unsound: true },
    // ---- the whole
    { name: "a trace with no entry is accepted", file: I, from: "if (!t.instances.size) open.push(", to: "if (false) open.push(" },
    { name: "an instance of which nothing was checked is accepted", file: I, from: "if (entries[0].breach?.length) return open(", to: "if (false) return open(" },
    { name: "where an entry says something else, what comes before it is not searched", file: I, from: 'if (r && r.k !== "accepted") return r;', to: "" },
    { name: "a trace of which an instance stopped is accepted", file: I, from: 'open.length || stopped.length ? "inconclusive"', to: 'open.length ? "inconclusive"' },
    { name: "an instance that stopped is told before one that no run explains", file: I, from: 'rejected.length ? "rejected" : open.length || stopped.length ? "inconclusive"', to: 'open.length || stopped.length ? "inconclusive" : rejected.length ? "rejected"' },
    { name: "an instance that stopped is one that is explained", file: I, from: 'else if (c.k === "stopped") {', to: 'else if (c.k === "stopped") { accepted++;' },
    { name: "an instance that stopped in its last entry is explained", file: I, from: "return end ? {", to: "return end && end.e + 1 < entries.length ? {" },
    { name: "the entry where an instance stopped is counted as explained", file: I, from: "const n = all - c.stop.entry + 1;", to: "const n = all - c.stop.entry;" },
    { name: "the entries that are not read are not counted where an instance stopped", file: I, from: "const n = all - c.stop.entry + 1;", to: "const n = c.stop.unchecked;" },
    { name: "the moves of a timeline that no limit has", file: C, from: "this.moved += moves - 1", to: "this.moved += moves > 100 ? 100 : 0" },
    { name: "the moves of a timeline have the limit at each reading", file: C, from: "this.moved += moves - 1", to: "this.moved = moves - 1" },
    { name: "the one move that a reading shows is counted too", file: C, from: "this.moved += moves - 1", to: "this.moved += moves" },
    { name: "the limit is a rejection", file: I, from: 'if (f.k === "limit") {', to: 'if (f.k === "limit") { r = { k: "rejected", why: { instance: x, entry: f.e + 1, commit: "", kind: "", code: "", message: "" } }; continue; }\n      if (f.k === "limit") {' },
    { name: "the trace to come chooses, and nothing else is tried", file: I, from: "{ guided: false }, { guided: false, early: true as const }]", to: "{ guided: false, early: true as const }].slice(0, 1)" },
    { name: "the entries after a breach are checked", file: C, from: "this.n = at < 0 ? entries.length : at;", to: "this.n = entries.length;" },
    { name: "the run is not in the order that viz run lists", file: P, from: "for (const x of this.listed()) steps.push(", to: "for (const x of this.steps) steps.push(" },
    // ---- the form
    { name: "W1: of two entries of one commit, the first", file: F, from: "if (had !== text) return bad(\"W1\"", to: "if (false) return bad(\"W1\"" },
    { name: "W2: a version is missing", file: F, from: "if (e.v !== k + 1) return bad(", to: "if (false) return bad(" , also: [["if (e.hprev !== (before?.hstate ?? null)) return bad(", "if (e.hprev !== (before?.hstate ?? null) && before?.v === e.v - 1) return bad("]] },
    { name: "W2: an entry follows any other", file: F, from: "if (e.hprev !== (before?.hstate ?? null)) return bad(", to: "if (false) return bad(" },
    { name: "W2: the hash of an entry is not read", file: F, from: 'if (header!.runtime === "in-process" && e.hstate !== hash()) return bad(', to: "if (false) return bad(" },
    { name: "W3: an earlier run writes after a later one", file: F, from: "if (before && e.g < before.g) return bad(", to: "if (false) return bad(" },
    { name: "W6: a message that no step sent", file: F, from: "if (never !== undefined) return", to: "if (false) return" },
    { name: "W6: a message of another queue", file: F, from: "if (other !== undefined) return", to: "if (false) return" },
    { name: "W6: a message has two fates", file: F, from: "if (m.off && !(", to: "if (false && !(" },
    { name: "W6: an answer that was taken off has no fate", file: F, from: ' && !(off === "settled" && m.off === "taken off" && apart(m.port))', to: "" },
    { name: "W6: a message that was taken off is still left of its unit", file: F, from: "    m.unit.delete(id);", to: '    if (off === "settled") m.unit.delete(id);' },
    { name: "W6: a part of a unit", file: F, from: ": rest.length ? `a settlement of a part", to: ": false ? `a settlement of a part" },
    { name: "W6: several units", file: F, from: "return of.size > 1 ?", to: "return false ?" },
    { name: "W6: what goes to a broker is a unit too", file: F, from: "apart(m.port) ? n :", to: "false ? n :" },
    { name: "W6: a unit is settled whole in process too", file: F, from: "if (!durable || !e.settles) return null;", to: "if (!e.settles) return null;" },
    { name: "W6: any key of the store", file: F, from: "sent.get(id)!.store !== keys?.[j]", to: "keys?.[j] === undefined" },
    { name: "W6: a copy is of the message that was first sent with its id", file: F, from: 'names.get(c.key ?? "") ?? c.id', to: "c.id" },
    { name: "W6: a copy by any id", file: F, from: "sent.get(id)!.id !== e.counted![k].id || ", to: "" },
    { name: "W6: a copy of a message that was settled", file: F, from: " || sent.get(id)!.off);", to: ");" },
    { name: "the search takes a copy for that of the message that was first sent with its id", file: C, from: "of(this.copyOf(c))", to: "of(c.id)" },
    { name: "the witness takes a copy for that of the message that was first sent with its id", file: P, from: "const id = this.copyOf(c)", to: "const id = c.id" },
    { name: "the key of a message is compared with that of its instance", file: W, from: 'if (kind === "keyed") must(m.key === act.key,', to: 'if (kind === "inst") must((m.key ?? this.ik) === this.ik, "trace.message", ""); if (kind === "keyed") must(m.key === act.key,' },
    { name: "an error of the host's is of any kind", file: F, from: '(kind !== "runtime_error" && !dates) || ', to: "" },
    { name: "an error of the host's has a property", file: F, from: 'property !== undefined || (where', to: '(where' },
    { name: "an error of the host's has a line of the program", file: F, from: '(where !== undefined && !AT_LINE.has(code ?? ""))', to: "false" },
    { name: "an error about a value of the host's has no line of the program", file: F, from: 'where !== undefined && !AT_LINE.has(code ?? "")', to: 'where !== undefined' },
    { name: "an error is said not to be the host's", file: F, from: 'copy: may(text), host: may(yes)', to: 'copy: may(text), host: may(flag as Type<true>)' },
    { name: "any step is outside the range of the dates", file: F, from: "dates && (!host || ", to: "dates && (" },
    { name: "a step outside the range of the dates has the code of an error", file: F, from: "code !== undefined || copy !== undefined)) return", to: "copy !== undefined)) return" },
    { name: "a step outside the range of the dates is of a copy", file: F, from: "code !== undefined || copy !== undefined)) return", to: "code !== undefined)) return" },
    { name: "an error of the host's with a code that this version does not know", file: F, from: 'if (part(failed, "host") === true && typeof code === "string" && !Object.hasOwn(RUNTIME, code))', to: "if (false)" },
    { name: "an error of the host's in a program that asks it nothing", file: W, from: "must(asksHost(sem, this.component)", to: "must(true" },
    { name: "an error of the host's for an external alone", file: W, from: "sem.service.externals.size > 0 || has([...component.handlers.values()])", to: "sem.service.externals.size > 0" },
    { name: "an error of the host's for 'new' alone", file: W, from: "sem.service.externals.size > 0 || has([...component.handlers.values()])", to: "has([...component.handlers.values()])" },
    { name: "a copy is refused on a port with 'dedup'", file: W, from: "acts = provided && !dedup && !this.broker(i)", to: "acts = provided && !this.broker(i)" },
    { name: "a copy is refused on a port that the component requires", file: W, from: "acts = provided && !dedup && !this.broker(i)", to: "acts = !dedup && !this.broker(i)" },
    { name: "a copy is refused on a port of a broker", file: W, from: "acts = provided && !dedup && !this.broker(i)", to: "acts = provided && !dedup" },
    { name: "the run begins at a step outside the range of the dates, which is not in it", file: P, from: "...(e.refusal && !unmodelled(e.refusal.violation) ? e.refusal.steps : [])", to: "...(e.refusal?.steps ?? [])" },
    { name: "a refusal has no step", file: F, from: "if (!steps.length) return", to: "if (false) return" },
    { name: "a copy of a message of another name", file: W, from: "m?.id === v.copy && ", to: "" },
    { name: "a copy of a message of another conversation", file: W, from: "values: m.values, key: act.key })", to: "values: m.values })" },
    { name: "a copy of a message that never came", file: W, from: "[...here].every(([of, said]) => all.get(of) === said)", to: "true" },
    { name: "a copy says something else", file: W, from: "all.get(of) === said", to: "all.has(of)" },
    { name: "a copy of a message of its own unit is none", file: W, from: "for (const x of steps.slice(0, -1)) this.takes(x, all);", to: "" },
    { name: "a step outside the range of dates that the program has not", file: W, from: "must(!!c, \"trace.refusal\"", to: "must(true, \"trace.refusal\"" },
    { name: "a step before the range of the dates", file: W, from: "st.now! < c.from || ", to: "" },
    { name: "a step outside the range of the dates at any instant", file: W, from: "(reply?.within ?? 0) >= end", to: "(reply?.within ?? 0) >= 0" },
    { name: "an answer that may be due after the range of the dates", file: W, from: "st.now! + (reply?.within ?? 0) >= end", to: "st.now! >= end" },
    { name: "an entry of any kind has any steps", file: F, from: "  return kindFault(e);", to: "  return null;" },
    { name: "an act has the words of another", file: F, from: "return other !== undefined ?", to: "return false ?" },
    { name: "any step breaks a property", file: F, from: "return (violated || inferred) && (outcome", to: "return false && (outcome" },
    { name: "a timer has the outcome of a message", file: F, from: '(s.act.type === "timer" || s.act.type === "timeout") && s.outcome !== "received"', to: "false" },
    { name: "a message is twice in one settlement", file: F, from: "(!e.settles.ids.length || !names(e.settles.ids))", to: "!e.settles.ids.length" },
    { name: "a refusal and its last step have two violations", file: F, from: "canonical(s.violation ?? null) !== canonical(of)", to: "false" },
    { name: "the parts of a state have any types", file: F, from: "after: may(AFTER)", to: "after: may(any as Type<After>)" },
    { name: "W8: a breach has two texts", file: F, from: "if (had !== undefined && had !== t) return bad(\"W8\"", to: "if (false) return bad(\"W8\"" },
    { name: "a line may be cut in the last file only", file: F, from: ": !whole && n > 0));", to: ": !whole && n > 0 && f === files.at(-1)));" },
    { name: "a last line that is cut is a fault of the trace", file: F, from: ": !whole && n > 0));", to: ": false));" },
    { name: "a line that is cut before the header of another run is a fault of the trace", file: F, from: "begins(rows[n + 1].e)", to: "false" },
    { name: "a line that is cut anywhere is left out", file: F, from: "begins(rows[n + 1].e)", to: "true" },
    { name: "a file that a crash left empty is a fault of the trace", file: F, from: "if (f.text === \"\" || (!f.text.includes(\"\\n\") && headerPart(f.text))) {", to: "if (false) {" },
    { name: "any file is one that a crash left empty", file: F, from: "if (!first.startsWith(line) && !line.startsWith(first)) return false;", to: "" },
    { name: "the files are of any program", file: F, from: "return first && (first.service !== h.service", to: "return first && !h && (first.service !== h.service" },
    { name: "the parts of an entry have any types", file: F, from: "return e instanceof Amiss ? `the part", to: "return e instanceof Amiss && !e ? `the part" },
    { name: "an entry of a later form is read as one of this", file: F, from: "if (e.form !== 1) return no(", to: "if (false) return no(" },
    { name: "a step from a log need not say where in it", file: F, from: 'e.kind === "log" ? !isObject(read.log) :', to: 'e.kind === "log" ? false :' },
    { name: "an entry of any kind may have a place in a log", file: F, from: "KINDS.has(e.kind) && read.log !== undefined", to: "false" },
    { name: "the place in a log is asked of a later form too", file: F, from: 'if (read.form === 1 && (e.kind === "log"', to: 'if ((e.kind === "log"' },
    { name: "an entry with no steps kept is read as one with none", file: F, from: "if (e.short === true) return no(", to: "if (false) return no(" },
  ];
  const these = chosen(MUTATIONS, ONLY, PART, PARTS);
  // (the quick ones first; the runs of the model last, which a change that only takes more does not fail)
  // (runs that chance gives seldom, each of which one of the changes needs)
  const seldom = ([["dead letters of two conversations, which break a property", 24], ["a dead letter, and then a copy of its message", 2], ["messages in any order", 4]] as const).map(([name, seed]) => { const pair = pairOf(programs.find((p) => p.name === name)!); return run(`${name}, run ${seed}`, pair, write(pair, seed, { steps: 9 + (seed % 3) * 8, units: true }).entries); });
  // (without the two that take seconds: shorter ones find the same)
  const gate = [...byHand().filter((c) => !c.name.startsWith("three that wait")), ...forms(), ...seldom, ...cases(LONG ? 14 : 4, 2, LONG ? 500 : 200), ...written([...programs, ...corpus(), ...ledgerPrograms])];
  const bad = gate.flatMap((c) => wrong(c, LIB) ?? []);
  line(!bad.length, `the checker as it is: ${gate.length} traces as expected${bad.length ? `; ${bad.length} not: ${bad[0]}` : ""}`);
  await eachMutant(these, async (m, _c, from) => {
    const lib = (await from("trace/index.ts")) as Lib;
    let first: string | null = null, taken = 0;
    for (const c of gate) {
      // (one that takes too much is asked of every trace that is no run)
      if (first && c.want === "accepted") continue;
      const got = gotOf(c, lib);
      if (got !== c.want) first ??= `${c.name}: ${got}, and not ${c.want}`;
      if (/^(accepted|stopped)/.test(got) && got !== c.want && c.want !== "accepted") taken++;
      if (first && !(m as { unsound?: true }).unsound) break;
    }
    line(!!first && !((m as { unsound?: true }).unsound && taken), `mutation "${m.name}" fails: ${first ?? "NOT FOUND"}${taken && (m as { unsound?: true }).unsound ? `; and ${taken} traces are ACCEPTED that are no run` : ""}`);
  }, false, false);
}
if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("trace-check: all as expected");
