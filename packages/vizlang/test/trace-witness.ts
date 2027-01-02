// What an accepted trace rests on, by itself (docs/design/item2-proof.md 3.5 and 7.2): `src/trace/form.ts`, `says.ts` and `witness.ts`. The run that was found for a right trace
// is played here without a search before it, and the whole checker is asked too. Each right trace is changed at one place, in each way that the part there allows (of the places of one kind,
// the first, the last and one between), or has its entries in another order or number:
//   1. no change is accepted but those of the list `FREE`, which says what the checker does not compare, and why; and where the reference can say what a run is of (test/trace-reference.ts), it says
//      that one is of the changed trace. What the checker does not see cannot hide so: a field that nothing compares is taken, and is in no list;
//   2. each condition of `says.ts` and of `witness.ts` is taken out: then a changed trace is taken that no run is of, or the condition is in the list `HELD`, which says what holds it;
//   3. where the witness does not take the run that the search found, the checker says that it found a fault of its own, and never that the trace is right or wrong;
//   4. what a refused step was tried on `viz run` does not see, and the step function alone says whether an action is enabled there: what it takes all the same, and `enabled` does not offer, is
//      refused by the witness itself.
//   tsx test/trace-witness.ts                 all of it, and that each line of FREE and of HELD is of use
//   tsx test/trace-witness.ts K/N             part 1 and 3, for part K of the right traces
//   tsx test/trace-witness.ts conditions      part 2, with the traces of COVER alone, and part 4
//   --long: more traces; --only NAME: those of one program; --table: what was changed, by kind of field; --cover: the traces that COVER has to have
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import type { RType, Value } from "../src/lang/typecheck.js";
import { isRR } from "../src/lang/typecheck.js";
import { DslComponent } from "../src/check/impl.js";
import { Runtime } from "../src/runtime/index.js";
import type { Found, Script } from "../src/trace/check.js";
import { readTrace, unmodelled, type TraceEntry, type TraceFile, type TraceStep, type TraceViolation } from "../src/trace/form.js";
import { alone, checkInstance, type Checked } from "../src/trace/index.js";
import { unlike } from "../src/trace/says.js";
import type { Hidden, Item, Place } from "../src/trace/sets.js";
import { Player as Plain, type Played } from "../src/trace/witness.js";
import { load, semantics, type Pair } from "../../../test/conformance/harness.js";
import { eachMutant } from "./mutant.js";
import { BEFORE_J1, BEHIND, DATED, DAY, DAY3, DUE, LATE_ACK, ONCE, PAIR, PASSES, TOKENS, asksFirst, dated, enqueued, late, later, nacks, outside, ports, programs, refused } from "./trace-programs.js";
import { ledgerPrograms } from "./broker-ledger-programs.js";
import type { Action, Ded, Msg, State, StepResult } from "../src/run/step.js";
import { judged } from "./trace-reference.js";
import { inMemory, inStore, programs as withModules, runsOf, usual } from "./trace-runs.js";
import { HEADER, chained, given, rng, settlement, text as textOf, unplayed, write, type Given } from "./trace-writer.js";

const has = (x: string) => process.argv.includes(x), LONG = has("--long"), TABLE = has("--table"), ONLY = has("--only") ? process.argv[process.argv.indexOf("--only") + 1] : undefined;
// (`conditions`: part 2 alone, with the traces of COVER. K/N: the rest, for part K of the traces. Neither: all of it, and that each line of FREE is of use)
const CONDITIONS = has("conditions"), FIND = has("--cover"), [PART, PARTS] = (process.argv.find((x) => /^\d+\/\d+$/.test(x)) ?? "1/1").split("/").map(Number);
let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const some = (xs: readonly string[], n = 12): string => (xs.length ? `; ${xs.length}:\n       ${xs.slice(0, process.env.ALL ? 1000 : n).join("\n       ")}` : "");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-witness-"));

// ---- the two files, with a switch at each of their conditions

interface Cond { id: number; file: string; line: number; text: string; /** what the file says where it is not so */ says: string }
/** Each part of each `must` of the file, which `asked.off` takes out; `asked.no` is the last one that was not so. They are numbered from `from` on */
function switched(file: string, from: number): { was: string; text: string; conds: Cond[] } {
  const text = fs.readFileSync(new URL(`../src/trace/${file}`, import.meta.url), "utf8").replace(/\r\n/g, "\n"), sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true), conds: Cond[] = [], put: [at: number, text: string][] = [];
  const part = (n: ts.Expression, says: string): void => {
    if (ts.isParenthesizedExpression(n)) return part(n.expression, says);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) { part(n.left, says); part(n.right, says); return; }
    put.push([n.getStart(), `ask(${from + conds.length}, `], [n.getEnd(), ")"]);
    conds.push({ id: from + conds.length, file, line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, text: n.getText().replace(/\s+/g, " "), says });
  };
  const see = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "must") part(n.arguments[0], n.arguments[file === "says.ts" ? 2 : 1].getText());
    ts.forEachChild(n, see);
  };
  see(sf);
  let out = text;
  for (const [at, x] of put.map((p, k) => [...p, k] as const).sort((a, b) => b[0] - a[0] || b[2] - a[2])) out = out.slice(0, at) + x + out.slice(at);
  return { was: text, text: `${out}\nexport const asked = { off: -1, no: -1 };\nfunction ask(id: number, v: any): any { if (v || asked.off === id) return v || true; asked.no = id; return v; }\n`, conds };
}

// ---- right traces, each with the run that was found for it

type Explained = Found & { k: "explained" };
type Places = (port: string, key: Value | undefined) => Place;
interface Right { name: string; pair: Pair; entries: TraceEntry[]; found: Explained; at: Places; args: ConstructorParameters<typeof Plain>; /** the reference can say what a run is of */ small: boolean; durable: boolean; /** changes of its own */ more?: Change[] }
function right(name: string, pair: Pair, entries: TraceEntry[], small: boolean, durable = false): Right[] {
  const play = Plain.prototype.play, x = entries[0]?.x;
  let got: Right[] = [];
  Plain.prototype.play = function (this: Plain, found: Explained, at: Places) { const { p } = this as unknown as { p: ConstructorParameters<typeof Plain>[0] }; got = [{ name, pair, entries, found, at, args: [p, entries, pair.component.per?.type as RType | undefined, keyOf(entries)], small, durable }]; return play.call(this, found, at); };
  try { const r = checkInstance(pair.service, pair.component, x ?? "", entries); if (r.k !== "accepted" && r.k !== "stopped") throw new Error(`trace-witness: ${name} is no right trace: ${JSON.stringify(r)}`); } finally { Plain.prototype.play = play; }
  return entries.length ? got : [];
}
/** Runs of the two runtimes that together have every field, and every outcome, reason and kind, that the runs of test/trace-runtime.ts have (chosen of these, the shortest first), by program and number: with time,
 *  dates, timelines, `new`, externals, requests, brokers and instances by key, which the writer does not make or makes its own way */
const RUNS: [how: "in process" | "durable", name: string, ...runs: number[]][] = [
  ["in process", "frontend-keyed", 4, 6, 7], ["durable", "po17-l-timeline-order", 4], ["in process", "a dead letter, and then a copy of its message", 9, 16, 22], ["in process", "examples/charge-timeout/component-own-timer", 4, 6],
  ["in process", "externals", 3, 5, 6, 7], ["in process", "dead letters of two conversations, which break a property", 9, 17], ["in process", "booking", 5], ["durable", "examples/order-lease/component-latest-value", 4],
  ["in process", "examples/daily-cutoff/component", 4], ["durable", "every-form", 7], ["in process", "examples/order-lease/component-latest-value", 2], ["in process", "zone-end-in-gap-later", 4],
  ["durable", "a dead letter, and then a copy of its message", 27], ["in process", "entry-time", 3, 4, 8], ["in process", "frontend-fresh", 5, 6], ["in process", "timeline", 7],
  ["in process", "zone-window", 5], ["durable", "time", 5], ["in process", "always", 4, 6], ["in process", "two conversations share a port at its max, a loss and a dup", 5],
  ["in process", "broker", 7], ["in process", "collections", 1], ["in process", "two-timelines", 1, 7], ["in process", "po17-e2-entry-timer-where", 3],
  ["in process", "examples/cart/component-late-timer", 4], ["in process", "openings past max, which a property and a goal count", 5], ["in process", "frontend-pure", 7], ["in process", "zone-half-hour", 6],
  ["in process", "the component asks a peer", 5], ["in process", "a late Ack", 7], ["in process", "calendar-domain", 5], ["in process", "big-arg", 5],
  ["in process", "po17-b-calendar-order", 1], ["in process", "po17-c-date-order", 6], ["in process", "po17-e-start-where", 1], ["in process", "po17-f-timeline-where", 1],
  ["durable", "a late Ack", 1], ["in process", "keyed-exchange", 6], ["in process", "answers from a record", 4], ["in process", "examples/prorated-refund/component-ceil-extra-day", 6],
  ["durable", "po17-g6-call-after-send", 2, 7], ["in process", "examples/payment/component-small-amounts", 5], ["in process", "a broker and records", 5, 7], ["in process", "heartbeat", 6],
  ["in process", "examples/htlc-deadline/component-assumes-growth", 1, 2], ["in process", "dates", 1], ["in process", "po17-a2-arg-call", 1], ["in process", "po17-k-instant-order", 4],
  ["in process", "examples/charge-timeout/component", 4], ["in process", "examples/room-booking/component", 3], ["in process", "frontend-dates", 5], ["durable", "two-timelines", 4],
  ["in process", "time", 7],
];
/** what neither writes: an answer that is late where the next step comes, or one that is refused; and a broker that names each enqueue */
function byHand(): Right[] {
  const of = (p: { name: string; svc: string; comp: string }, seed: number, f: (es: TraceEntry[]) => TraceEntry[], units = false): Right[] => { const pair = load(p.svc, p.comp); return right(`${p.name}, by hand`, pair, f(write(pair, seed, { steps: 14, ...(units ? { units: true } : {}) }).entries), false); };
  const at = (name: string, p: { svc: string; comp: string }, list: readonly Given[], k?: number): Right[] => { const pair = load(p.svc, p.comp), es = given(pair, list); return right(`${name}, by hand`, pair, chained(k === undefined ? es : [...es.slice(0, k), settlement(es, "o1", "taken"), ...es.slice(k)]), false); };
  return [
    ...late.flatMap((p, n) => of(p, [7, 1, 3][n], (es) => later(es, es.findIndex((e) => (n ? e.refusal : e.steps?.some((st) => st.act.type === "deliver" && st.act.port === "b"))), 10, n === 2 ? 1 : 0), n === 2)),
    ...of(asksFirst, 1, (es) => es),
    ...of({ ...asksFirst, name: "a handler that asks, and the host does not answer" }, 2, (es) => { for (const e of es) for (const v of e.refusal ? [e.refusal.violation, e.refusal.steps.at(-1)!.violation!] : []) { delete v.where; Object.assign(v, { host: true, code: "runtime.no_adapter", message: "no adapter for the external 'more'" }); } return chained(es); }),
    ...programs.filter((p) => p.name === "a broker with a dead letter").flatMap((p) => of(p, 2, (es) => { for (const st of es.flatMap(stepsOf)) if (st.outcome === "dead_letter") st.inferred = true; return chained(es); })),
    ...at("a late Ack that the broker took", BEHIND, LATE_ACK, 3), ...at("a late Ack that the broker took while the message was on its way again", BEHIND, LATE_ACK, 2), ...at("Nacks that pass a late Ack", nacks(2), PASSES), ...at("a Nack that passes a late Ack", { ...BEHIND, svc: BEHIND.svc.replace("redeliver on jobs", "redeliver on jobs, reorder 1 on jobs") }, BEFORE_J1),
    ...broken(), ...full(), ...stopped(), ...nameless(),
    ...programs.filter((p) => p.name === "a broker, and two conversations at its max").flatMap((p) => of(p, 2, enqueued)),
  ].filter((r) => !ONLY || r.name.includes(ONLY));
}
/** A run of a program, as one of the same program with a property that a step of it breaks: an entry says nothing of that, and is as it would be without the property */
function broken(): Right[] {
  const [a, b] = late.map((p) => load(p.svc, p.comp)), [r] = right("the program without the property", a, write(a, 4, { steps: 14 }).entries, false), [s] = right("a step that breaks a property, by hand", b, write(b, 4, { steps: 3 }).entries, false);
  const es = structuredClone(r.entries) as TraceEntry[], k = es.findIndex((e) => stepsOf(e).some((st) => st.events.some((ev) => ev.msg === "No")));
  if (k < 0) throw new Error("trace-witness: no step of the run breaks the property");
  for (const st of es.flatMap(stepsOf)) { const x = st.after as unknown as { mon: unknown[]; tc: unknown[] }; x.mon.push(0); x.tc.push([]); }
  return [{ ...s, more: [{ e: k, kind: "a step that breaks a property, as one that breaks none", what: `entry ${k + 1}`, entries: () => es, found: r.found, at: r.at }] }];
}
/** Refusals that no step of the model gives: an error of the host's own, in a program that asks the host for a value and, as the change of a right trace, in one that does not; a copy past the
 *  budget; and a step outside the range of the dates, at the first instant after it and at the first whose answer may be due after it */
function stopped(): Right[] {
  const none = (id: string, port = "a", msg = "P"): Given => ({ port, msg, values: [], id }), threw = { kind: "runtime_error", message: "the host threw", host: true as const }, past = { kind: "property", property: "once", copy: "m1" }, END = DAY3 + 29 * DAY;
  const stop = (r: Right, kind: string, violation: TraceViolation, events: number): Change => ({ e: 1, kind, what: "entry 2", entries: () => refused(1, violation, events)(structuredClone(r.entries) as TraceEntry[]), found: moved(r.found, 0, (e, s) => (e < 1 ? [e, s] : null)) });
  const of = (name: string, p: { svc: string; comp: string }, f: (pair: Pair) => TraceEntry[]): Right[] => { const pair = load(p.svc, p.comp); return right(`${name}, by hand`, pair, chained(f(pair)), false); };
  return [
    ...of("a handler that makes a value, and the host throws", TOKENS, (pair) => refused(0, threw, 1)(given(pair, [none("m1", "c", "Ask")]))),
    ...of("a program that asks the host for nothing", PAIR, (pair) => given(pair, [none("m1", "z"), none("m2", "z")])).map((r): Right => ({ ...r, more: [stop(r, "a step as one that the host stopped, in a program that asks it nothing", threw, 1), stop(r, "a step as one outside the range of the dates, in a program that has none", { kind: "outside_date_range", message: "late", host: true }, 1)] })),
    ...of("a copy past the budget", ONCE, (pair) => refused(2, past, 1)(given(pair, [none("m1"), none("m2", "z"), none("m1")]))),
    ...of("a port that answers a copy from its record", { ...ONCE, svc: ONCE.svc.replace("provides a: A ", "provides a: A dedup ") }, (pair) => given(pair, [none("m1"), none("m1")])).map((r): Right => ({ ...r, more: [stop(r, "a copy from its record, as one past the budget", past, 0)] })),
    ...of("a step after the range of the dates", DATED, () => [dated(DATED), outside(END)]), ...of("a request that may be due after the range of the dates", DUE, () => [dated(DUE), outside(END - 3_600_000)]),
  ];
}
/** An answer without a name that comes before it is asked for, twice, and is rejected each time; and the second as a copy, which only a name can tell */
function nameless(): Right[] {
  const p = ports.find((x) => x.name === "requires, no key")!, pair = load(p.svc, p.comp), es = given(pair, ["m1", "m2"].map((id): Given => ({ port: "a", msg: "Nack", values: [], id })));
  for (const st of es.flatMap(stepsOf)) delete st.message!.id;
  return right("an answer without a name that is rejected twice, by hand", pair, chained(es), true).map((r): Right => ({ ...r, more: [{ e: 1, kind: "a message without a name that is rejected, as a copy that is discarded", what: "entry 2", found: moved(r.found, 0, (e, s) => (e < 1 ? [e, s] : null)), entries: () => {
    const xs = structuredClone(r.entries) as TraceEntry[], { reason: _r, ...st } = xs[1].steps![0];
    xs[1].steps![0] = { ...st, outcome: "discarded" };
    return xs;
  } }] }));
}
/** A refused unit in which the component takes the message of a broker for which its port has no place: the client sends the one of '#2' again while '#1' has it. The step function takes that for
 *  an opening past `max`, and a broker's message waits until there is a place */
function full(): Right[] {
  const svc = programs.find((p) => p.name === "a broker with a dead letter")!.svc.replace(/^service S .*$/m, "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\nservice S { provides jobs: Deliver max 1  provides adm: Adm  faults { redeliver on jobs, dup 1 on jobs }  property p: never adm?Go }");
  const pair = load(svc, "component C for S { var n: bool = false  on jobs[m]?Job { if n == false { send jobs[m]!Ack }  n = true }  on adm?Go { n = true } }"), job = (key: string, id: string): Given => ({ port: "jobs", key, msg: "Job", values: [], id });
  const [r] = right("a port that is full, by hand", pair, given(pair, [job("#2", "m1"), job("#1", "m2"), { port: "adm", msg: "Go", values: [], id: "g1" }]), false), es = structuredClone(r.entries) as TraceEntry[], { after: _, ...st } = structuredClone(es[0].steps![0]);
  es[2].refusal!.steps.unshift({ ...st, outcome: "refused", events: [{ dir: "~", port: "jobs", key: "#2", msg: "Refused", values: [] }], sent: [] });
  const sent = (e: number, s: number, msg = "Job"): Item => ({ e, s, act: { type: "env_send", msg }, turn: 1 }), at = (port: string, key: string | undefined, ...items: Item[]): Script => ({ at: r.at(port, key), items, values: new Map(items.flatMap((i) => (i.act?.type === "env_send" ? [[i, { e: i.e, s: i.s }] as const] : []))) });
  const found: Explained = { k: "explained", n: 3, s: 0, scripts: [at("jobs", "#2", sent(0, 0), { e: 0, s: 0, index: 0 }), at("jobs", "#1", sent(1, 0), { e: 1, s: 0, index: 0 })], tries: new Map([[2, [at("jobs", "#2", { e: 2, s: 0, act: { type: "resend" }, turn: 2 }, { e: 2, s: 0, index: 0 }), at("adm", undefined, sent(2, 1, "Go"), { e: 2, s: 1, index: 0 })]]]) };
  return [{ ...r, more: [{ e: 2, kind: "a message of a broker for which the port has no place", what: "entry 3", entries: () => es, found }] }];
}
/** What the step function takes in a state, and does not offer there (`enabled`): no run has such an action, so the witness has to refuse it, or it is another word for one that is offered. Each
 *  action that a script or an entry may have is tried in each state of some runs (these two reach the one that the witness refuses: what finds nothing might look at nothing) */
function taken(): { n: number; tried: number; gaps: Map<string, string> } {
  const gaps = new Map<string, string>(), KEYS = ["#1", "#2", "#3"];
  let n = 0, tried = 0;
  for (const p of [...programs, ...ledgerPrograms]) {
    const pair = load(p.svc, p.comp), sem = semantics(pair, undefined, true), values = (t: RType): Value[] => (t.k === "opaque" ? KEYS : t.k === "bool" ? [false, true] : t.k === "int" ? [t.lo, t.hi] : t.k === "enum" || t.k === "duration" ? [...t.values] : t.k === "date" ? [0] : [null]);
    const id = (a: Action): string => { const x = a as { port?: string; key?: Value; msg?: string; queue?: string; index?: number; late_ack?: string }; return JSON.stringify([a.type, x.port, x.key ?? null, x.msg ?? null, x.queue ?? null, x.index ?? 0, x.late_ack ?? null]); };
    for (const seed of LONG ? Array.from({ length: 12 }, (_x, k) => k + 1) : [4, 7]) {
      const first = sem.initial({ key: "#1" }), rnd = rng(seed * 7919);
      let s = first.k === "ok" ? first.state : null;
      for (let k = 0; s && k < 24; k++, n++) {
        const S: State = s, offered = sem.enabled(S, values), have = new Set(offered.map(id));
        for (const [i, q] of sem.ports.entries()) for (const key of sem.kind[i] === "keyed" ? KEYS : [undefined]) {
          const kind = sem.kind[i], at = { port: q.name, ...(key !== undefined ? { key } : {}) }, c = kind === "plain" ? { ci: S.ci[i], co: S.co[i] } : S.cv![i].find((x) => x.k === (kind === "keyed" ? key : kind === "inst" ? S.ik : null)), ci = c?.ci ?? [], co = c?.co ?? [], bk = Object.hasOwn(pair.service.broker ?? {}, q.name);
          const all: Action[] = [
            ...[...q.contract.messages].map(([msg, { fields }]): Action => ({ type: "env_send", ...at, msg, values: fields.map((f) => values(f.type)[0]) })),
            ...ci.flatMap((_m, index): Action[] => [{ type: "deliver", ...at, ...(index ? { index } : {}) }, { type: "lose", ...at, queue: "to_component", index }, { type: "dup", ...at, queue: "to_component", index }]),
            ...co.flatMap((_m, index): Action[] => [{ type: "env_receive", ...at, ...(index ? { index } : {}) }, { type: "lose", ...at, queue: "from_component", index }, { type: "dup", ...at, queue: "from_component", index }]),
            { type: "resend", ...at }, { type: "redeliver", ...at }, { type: "env_receive", ...at, late_ack: "taken" }, { type: "env_receive", ...at, late_ack: "passed" },
          ];
          for (const a of all) {
            if (have.has(id(a))) continue;
            tried++;
            let r: StepResult;
            try { r = sem.step(S, a, () => true); } catch { continue; }
            if (r.k !== "ok" && r.k !== "violation") continue;
            const x = a as { index?: number; late_ack?: string }, qu = a.type === "deliver" ? ci : co, text = (m: Msg): string => JSON.stringify([m.m, m.a, !!m.d, !!m.g]);
            // (of messages that are equal the first is offered, or the one before; and a port without a broker has no late `Ack`: the word is not read there)
            if (x.index && (a.type === "deliver" || a.type === "env_receive") && qu.some((m, j) => j < x.index! && text(m) === text(qu[x.index!]))) continue;
            if (x.late_ack && !bk) continue;
            const what = `${a.type}${x.late_ack ? ` (${x.late_ack})` : ""} on a port ${bk ? "of a broker" : "without a broker"}: ${r.k === "ok" ? r.outcome ?? "ok" : r.k}`;
            if (!gaps.has(what)) gaps.set(what, `${p.name}, run ${seed}: ${JSON.stringify(a)}`);
          }
        }
        const acts = offered.filter((a) => a.type !== "read");
        s = null;
        for (let t = 0; t < 6 && acts.length && !s; t++) { const r = sem.step(S, acts[rnd(acts.length)], () => rnd(2) === 1); if (r.k === "ok") s = r.state; }
      }
    }
  }
  return { n, tried, gaps };
}
async function byRuntimes(): Promise<Right[]> {
  const out: Right[] = [], c = "test/conformance/cases/", whole = (n: string) => (/^[a-z0-9-]+$/.test(n) ? `${c}${n}/component.viz` : n.startsWith("examples/") ? `${n}.viz` : n), want = RUNS.map(([how, name, ...ks]) => ({ how, name: whole(name), ks }));
  if (ONLY && !want.some((w) => w.name.includes(ONLY))) return out;
  for await (const [name, pair, g] of withModules(tmp, (n) => want.some((w) => w.name === n) && (!ONLY || n.includes(ONLY)))) {
    const all = runsOf(pair, ...usual(name));
    for (const { how, ks } of want.filter((w) => w.name === name)) for (const k of ks) {
      const files: TraceFile[] = (how === "in process" ? await inMemory(g, pair, all[k - 1], Runtime) : await inStore(g, pair, all[k - 1], k - 1, rng(k))).files, r = readTrace(files, alone(pair.service));
      if (r.k === "malformed") throw new Error(`trace-witness: ${name}: ${r.why}`);
      for (const es of r.instances.values()) out.push(...right(`${name}, run ${k} ${how}`, pair, es, false, how === "durable"));
    }
  }
  return out;
}

// ---- the changes: one place at a time, and entries

interface Change { /** the entry that is changed */ e: number; /** its step, if it is of one: those of a refusal after the ones that are kept */ s?: number; kind: string; /** the place */ field?: string; /** of what port, which the kind leaves out */ port?: string; what: string; entries: () => TraceEntry[]; found?: Explained; at?: Places }
type Path = (string | number)[];
/** the fields that the form is about, and not the run (2.4: W1 to W3 and W8) */
const FORM = new Set(["form", "x", "v", "c", "g", "hprev", "hstate"]);
/** What is changed, in a few words: the kind of the port that it is of, and the type of a value */
function kindOf({ sem, pair }: { sem: ReturnType<typeof semantics>; pair: Pair }, entries: readonly TraceEntry[], path: Path): { port?: string; of: string } {
  let o: any = entries, port: string | undefined, msg: string | undefined, type: string | undefined, rest = -1;
  for (const [n, k] of path.entries()) {
    o = o?.[k];
    if (o && typeof o === "object" && !Array.isArray(o)) { if (typeof o.port === "string") port = o.port; if (typeof o.queue?.port === "string") port = o.queue.port; if (o.act?.port) port = o.act.port; if (typeof o.msg === "string") msg = o.msg; }
    if (path[n] === "values" && typeof path[n + 1] === "number") rest = path[n + 1] as number;
    if (path[n - 1] === "v" && path[n - 2] === "after") type = (pair.component.vars.find((x) => x.name === k)?.type as RType | undefined)?.k;
  }
  const i = sem.ports.findIndex((p) => p.name === port), p = sem.ports[i];
  if (rest >= 0) type = p?.contract.messages.get(msg ?? "")?.fields[rest]?.type.k;
  const bk = p && pair.service.broker, label = p ? `${p.provided ? "" : "required "}${sem.kind[i]}${bk && Object.hasOwn(bk, p.name) ? " broker" : ""}${isRR(p) ? " requests" : ""}${p.dedup ? " dedup" : ""}` : "";
  return { port, of: [...(label ? [label] : []), ...(type ? [type] : [])].join(", ") };
}
/** A place without its numbers, the names of variables and those of the fields of an entry of a map */
const field = (path: Path): string => path.map((k) => (typeof k === "number" ? "[]" : k)).join(".").replace(/\.?\[\]/g, "[]").replace(/(\bafter\.v\.)\w+/, "$1*").replace(/(\[\]\[\]\[\]\.)\w+$/, "$1*").replace(/^\[\]\.?/, "");
/** What the entries have at each place: the parts of an object, and the members of a list, one of each */
interface Seen { parts: Map<string, Map<string, unknown>>; members: Map<string, unknown> }
function seenIn(entries: readonly TraceEntry[], all: Seen = { parts: new Map(), members: new Map() }): Seen {
  const see = (v: unknown, path: Path): void => {
    const at = field(path);
    if (Array.isArray(v)) for (const [k, x] of v.entries()) { if (!all.members.has(at)) all.members.set(at, x); see(x, [...path, k]); }
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
      if (!all.parts.has(at)) all.parts.set(at, new Map());
      if (!all.parts.get(at)!.has(k)) all.parts.get(at)!.set(k, x);
      see(x, [...path, k]);
    }
  };
  for (const [k, e] of entries.entries()) see(e, [k]);
  return all;
}
/** of each place, what some right trace has there; and the words that a field may have */
const everywhere: Seen = { parts: new Map(), members: new Map() };
const WORDS = new Set(["outcome", "reason", "how", "kind", "dir", "type"]), everyWord = new Map<string, Set<string>>();
function wordsIn(v: unknown): void {
  if (Array.isArray(v)) v.forEach(wordsIn);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (WORDS.has(k) && typeof x === "string") everyWord.set(k, (everyWord.get(k) ?? new Set()).add(x)); else wordsIn(x);
}

function* places({ entries, pair, sem, durable }: Right & { sem: ReturnType<typeof semantics> }): Generator<Change> {
  const here = seenIn(entries);
  /** what the same part of another entry has, in this trace or in another one: of a step that is refused, what any step has. A message has an id of its own */
  const like = <T>(of: (x: Seen) => Map<string, T>, at: string): T | undefined => of(here).get(at) ?? of(here).get(at.replace(/^refusal\./, "")) ?? of(everywhere).get(at) ?? of(everywhere).get(at.replace(/^refusal\./, ""));
  const one = (v: unknown): unknown => (v && typeof v === "object" && !Array.isArray(v) ? { ...structuredClone(v), ...("id" in v && typeof v.id === "string" ? { id: "#new" } : {}) } : v);
  const words = new Map<string, Set<unknown>>();
  const note = (v: unknown, name: string): void => { if (Array.isArray(v)) v.forEach((x) => note(x, name)); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) note(x, k); else { if (!words.has(name)) words.set(name, new Set()); words.get(name)!.add(v); } };
  entries.forEach((e) => note(e, ""));
  type Edit = [Path, string, (at: any, k: string | number) => void];
  const edits = function* (v: unknown, path: Path, name: string): Generator<Edit> {
    const at = field(path.slice(1));
    if (Array.isArray(v)) {
      const more = like((x) => x.members, at);
      if (path.length > 2 && more !== undefined) yield [path, "one more", (o, n) => { o[n].push(one(more)); }];
      // (the entries themselves: `order`)
      if (path.length > 1) for (const k of v.keys()) {
        yield [path, "one less", (o, n) => { o[n].splice(k, 1); }];
        yield [path, "one twice", (o, n) => { o[n].splice(k, 0, structuredClone(o[n][k])); }];
        if (k) yield [path, "in another order", (o, n) => { [o[n][k - 1], o[n][k]] = [o[n][k], o[n][k - 1]]; }];
      }
      for (const [k, x] of v.entries()) yield* edits(x, [...path, k], name);
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) if (path.length !== 2 || !FORM.has(k)) { yield [[...path, k], "left out", (o, n) => { delete o[n]; }]; yield* edits(x, [...path, k], k); }
      if (path.at(-1) !== "v") for (const [k, x] of new Map([...(everywhere.parts.get(at.replace(/^refusal\./, "")) ?? []), ...(everywhere.parts.get(at) ?? []), ...(like((z) => z.parts, at) ?? [])])) if (!Object.hasOwn(v, k) && (!at.startsWith("refusal") || k !== "after")) yield [[...path, k], "put in", (o, n) => { o[n] = one(x); }];
    } else {
      const as = (x: unknown): Edit => [path, "another", (o, n) => { o[n] = x; }];
      if (typeof v === "number") { yield as(v + 1); yield as(v - 1); yield as(null); yield [path, "as a text", (o, n) => { o[n] = String(v); }]; yield [path, "as a text", (o, n) => { o[n] = "zz"; }]; }
      if (typeof v === "boolean") yield as(!v);
      if (v === null) yield as(1);
      if (typeof v === "string") for (const w of WORDS.has(name) ? [...everyWord.get(name)!].filter((x) => x !== v) : [...[...(words.get(name) ?? [])].filter((x) => x !== v).slice(0, 4), "#zz"]) yield as(w);
    }
  };
  // (the first place of a path is the list of the entries itself)
  for (const [path, how, f] of edits(entries, [0], "")) {
    const made = (): { entries: TraceEntry[]; now: unknown } => {
      const box = [structuredClone(entries)] as any[];
      let o: any = box;
      for (const k of path.slice(0, -1)) o = o[k];
      f(o, path.at(-1)!);
      return { entries: box[0], now: o[path.at(-1)!] };
    };
    const { port, of } = kindOf({ sem, pair }, entries, path.slice(1));
    const x = entries[path[1] as number], kept = x.steps?.length ?? 0, s = path[2] === "steps" ? path[3] : path[2] !== "refusal" ? undefined : path[3] === "violation" ? kept + x.refusal!.steps.length - 1 : path[4] === undefined ? undefined : kept + (path[4] as number);
    yield { e: path[1] as number, ...(s !== undefined ? { s: s as number } : {}), field: field(path.slice(1)), kind: `${path[2] === "refusal" && unmodelled(entries[path[1] as number].refusal?.violation ?? { kind: "" }) ? "a refusal that no step gives: " : ""}${field(path.slice(1))}${of ? ` (${of})` : ""}, ${how}`, port, what: `${path.slice(1).join(".")} ${how}`, entries: () => made().entries };
  }
  // (a settlement of a part of what was sent together, its keys too; in two entries; and with a message that was not sent with it)
  const settled = entries.flatMap((e, k) => (e.settles ? [{ k, x: e.settles }] : [])), kept = ({ x }: typeof settled[number], f: (n: number) => boolean) => ({ ...structuredClone(x), ids: x.ids.filter((_i, n) => f(n)), ...(x.keys ? { keys: x.keys.filter((_i, n) => f(n)) } : {}) });
  for (const [n, a] of settled.entries()) {
    const { of } = kindOf({ sem, pair }, entries, [a.k, "settles"]), b = settled[n + 1], out = (kind: string, f: (xs: TraceEntry[]) => void): Change => ({ e: a.k, field: "settles", kind: `settles, ${kind} (${of})${durable ? ", of a store" : ""}`, what: `entry ${a.k + 1}`, entries: () => { const xs = structuredClone(entries) as TraceEntry[]; f(xs); return xs; } });
    for (const j of a.x.ids.length > 1 ? a.x.ids.keys() : []) {
      yield out("a part of its messages", (xs) => { xs[a.k].settles = kept(a, (i) => i !== j); });
      yield out("in two entries", (xs) => { const e = structuredClone(xs[a.k]); e.settles = kept(a, (i) => i === j); xs[a.k].settles = kept(a, (i) => i !== j); xs.splice(a.k + 1, 0, e); });
    }
    if (b && entries[b.k].kind === "settlement") yield out("two in one", (xs) => { const s = xs[b.k].settles!; s.ids = [...a.x.ids, ...s.ids]; if (s.keys) s.keys = [...a.x.keys!, ...s.keys]; xs.splice(a.k, 1); });
  }
  // (a message taken off its queue, by an entry after the one that sent it)
  for (const [k, e] of entries.entries()) for (const [n, [m, x, y]] of (e.steps ?? []).flatMap((st, x) => st.sent.map((m, y) => [m, x, y] as const)).entries()) for (const j of [k, k + 1]) if (entries[j] && !entries[j].left) {
    const { of } = kindOf({ sem, pair }, entries, [k, "steps", x, "sent", y]), id = m.ref ?? m.id;
    yield { e: j, field: "left", kind: `left, put in (${of})`, what: `of ${id}, entry ${j + 1}`, entries: () => { const xs = structuredClone(entries) as TraceEntry[]; xs[j].left = { ids: [id], ...(durable ? { keys: [`O:${e.v}:${e.c}:${n + 1}`] } : {}) }; return xs; } };
  }
  // (a record that the runtime forgot: it is in no entry from there on)
  for (const [e, x] of entries.entries()) for (const [s, st] of (x.steps ?? []).entries()) for (const r of ((st.after as { dd?: Ded[] }).dd ?? [])) yield { e, kind: "steps[].after.dd, one less from there on", what: `${e}.steps.${s}: ${JSON.stringify(r)}`, entries: () => {
    const all = structuredClone(entries);
    for (const [k, y] of all.entries()) for (const [n, z] of (y.steps ?? []).entries()) if (k > e || (k === e && n >= s)) { const a = z.after as { dd: Ded[] }; a.dd = a.dd.filter((d) => d.p !== r.p || d.k !== r.k || d.id !== r.id); }
    return all;
  } };
}
const stepsOf = (e: TraceEntry): TraceStep[] => [...(e.steps ?? []), ...(e.refusal?.steps ?? [])];
/** the run with its actions at other places of the trace: `to` says where one goes that is before step `s` of entry `e`, or is it; null: nowhere */
function moved(f: Explained, n: number, to: (e: number, s: number, act: boolean) => [number, number] | null): Explained {
  const script = (x: Script): Script => {
    const values = new Map<Item, { e: number; s: number }>(), items = x.items.flatMap((i) => {
      const at = to(i.e, i.s, !!i.act);
      if (!at) return [];
      const j = { ...i, e: at[0], s: at[1] }, v = x.values.get(i), w = v && to(v.e, v.s, false);
      if (w) values.set(j, { e: w[0], s: w[1] });
      return [j];
    });
    return { at: x.at, items, values };
  };
  const end = f.end && to(f.end.e, f.s, false);
  return { ...f, n: end ? end[0] : f.n + n, ...(end ? { s: end[1], end: { ...f.end!, e: end[0] } } : {}), scripts: f.scripts.map(script), tries: new Map([...f.tries].flatMap(([e, xs]) => { const at = to(e, 0, false); return at ? [[at[0], xs.map(script)] as const] : []; })) };
}
function* order({ entries: es, found }: Right): Generator<Change> {
  const clone = () => structuredClone(es) as TraceEntry[];
  for (const [k, e] of es.entries()) {
    const size = stepsOf(e).length, next = es[k + 1];
    { const xs = clone(); xs.splice(k, 1); yield { e: k, kind: "an entry left out, and its steps of the run", what: `entry ${k + 1}`, entries: () => xs, found: moved(found, -1, (x, s, act) => (x < k ? [x, s] : x > k ? [x - 1, s] : act ? [k, 0] : null)) }; }
    { const xs = clone(); xs.splice(k, 0, structuredClone(e)); yield { e: k, kind: "an entry twice", what: `entry ${k + 1}`, entries: () => xs, found: moved(found, 1, (x, s) => (x <= k ? [x, s] : [x + 1, s])) }; }
    if (e.kind === "dead_letter" && size === 1) {
      const xs = clone(), f = moved(found, -1, (x, s) => (x <= k ? [x, s] : [x - 1, s])), script = (x: Script): Script => ({ ...x, items: x.items.map((i) => (i.e === k && !i.act && x.at.id === found.scripts.find((y) => y.items.some((j) => j.e === k && !j.act))?.at.id && !early.has(i) ? { ...i, s: 0, act: { type: "redeliver" } as Hidden } : i)) });
      const early = new Set(f.scripts.flatMap((x, n) => x.items.filter((_i, j) => found.scripts[n].items[j].e !== k)));
      xs.splice(k, 1);
      yield { e: k, kind: "an entry left out, a dead letter that the run has", what: `entry ${k + 1}`, entries: () => xs, found: { ...f, scripts: f.scripts.map(script) } };
    }
    if (!next) continue;
    { const xs = clone(); [xs[k], xs[k + 1]] = [xs[k + 1], xs[k]]; yield { e: k, kind: "two entries exchanged, and in the run", what: `entries ${k + 1} and ${k + 2}`, entries: () => xs, found: moved(found, 0, (x, s) => [x === k ? k + 1 : x === k + 1 ? k : x, s]) }; }
    if (e.steps && !e.refusal && next.steps) { const xs = clone(); xs.splice(k, 2, { ...xs[k + 1], kind: "unit", steps: [...xs[k].steps!, ...xs[k + 1].steps!], ...(e.left || next.left ? { left: { ids: [...(e.left?.ids ?? []), ...(next.left?.ids ?? [])] } } : {}) }); yield { e: k, kind: "two entries in one", what: `entries ${k + 1} and ${k + 2}`, entries: () => xs, found: moved(found, -1, (x, s) => (x <= k ? [x, s] : x === k + 1 ? [k, s + size] : [x - 1, s])) }; }
    if (e.steps && e.steps.length > 1 && !e.refusal) { const xs = clone(); xs.splice(k, 1, { ...xs[k], steps: xs[k].steps!.slice(0, 1), left: undefined }, { ...xs[k], steps: xs[k].steps!.slice(1) }); yield { e: k, kind: "a unit in two entries", what: `entry ${k + 1}`, entries: () => xs, found: moved(found, 1, (x, s) => (x < k ? [x, s] : x > k ? [x + 1, s] : s < 1 ? [k, s] : [k + 1, s - 1])) }; }
  }
}

/** A message again after its step, as a copy that changed nothing, or as one of its sender's that did not come before; and one name for two messages, exchanges or values */
function* again({ entries: es, found, pair, sem }: Right & { sem: ReturnType<typeof semantics> }): Generator<Change> {
  for (const [k, e] of es.entries()) {
    const st = e.steps?.at(-1), m = st?.message, act = st?.act;
    if (!m || act?.type !== "deliver" || !st!.after) continue;
    const { of } = kindOf({ sem, pair }, es, [k, "steps", e.steps!.length - 1, "message"]);
    // (the one before it on the port, from its record, which is there or which the runtime forgot)
    const j = k - 1 - es.slice(0, k).reverse().findIndex((x) => x.steps?.length === 1 && x.steps[0].outcome === "received" && x.steps[0].act.type === "deliver" && x.steps[0].act.port === act.port && x.steps[0].message?.id !== undefined && x.steps[0].message.id !== m.id);
    if (j < k && sem.ports.find((p) => p.name === act.port)!.dedup) for (const gone of [false, true]) yield { e: k, kind: `the message before it again, ${gone ? "of which the record is gone" : "from its record"} (${of})`, what: `of entry ${j + 1} after entry ${k + 1}`, found: moved(found, 1, (x, s) => (x <= k ? [x, s] : [x + 1, s])), entries: () => {
      const xs = structuredClone(es) as TraceEntry[], was = xs[j].steps![0], dd = (n: number) => ((es[n]?.steps?.at(-1)?.after as { dd?: Ded[] } | undefined)?.dd ?? []), mine = dd(j).find((r) => !dd(j - 1).some((d) => d.p === r.p && d.k === r.k && d.id === r.id));
      if (gone) for (const y of xs.slice(j + 1)) for (const z of y.steps ?? []) { const a = z.after as { dd: Ded[] }; a.dd = a.dd.filter((d) => d.p !== mine?.p || d.k !== mine.k || d.id !== mine.id); }
      const last = xs[k].steps!.at(-1)!, { left: _l, refusal: _r, counted: _c, answered: _a, notes: _n, ...head } = structuredClone(xs[k]) as TraceEntry & Record<string, unknown>;
      xs.splice(k + 1, 0, { ...head, kind: "delivery", steps: [{ act: was.act, message: was.message, ...(last.now !== undefined ? { now: last.now } : {}), ...(last.lines ? { lines: last.lines } : {}), outcome: "replayed", events: [], externals: [], after: structuredClone(last.after), sent: was.sent.map((x, n) => ({ ...structuredClone(x), copy: true as const, ref: `${x.ref ?? x.id}~again.${n}` })) } as unknown as TraceStep] });
      return xs;
    } };
    for (const outcome of ["replayed", "discarded", "rejected"] as const) for (const id of [m.id, "#zz"]) if (id !== undefined) yield { e: k, kind: `a message again, ${id === m.id ? "" : "of another name, "}which is ${outcome} (${of})`, what: `after entry ${k + 1}`, found: moved(found, 1, (x, s) => (x <= k ? [x, s] : [x + 1, s])), entries: () => {
      const { refusal: _r, left: _l, settles: _s, counted: _c, answered: _a, notes: _n, violation: _v, replies: _p, reason: _w, ...rest } = structuredClone({ ...e, ...st! }) as unknown as Record<string, unknown>, xs = structuredClone(es) as TraceEntry[];
      const { kind: _k, steps: _t, ...head } = structuredClone(e) as unknown as Record<string, unknown>, step = Object.fromEntries(["act", "message", "now", "lines", "after"].flatMap((f) => (rest[f] === undefined ? [] : [[f, rest[f]]])));
      const sent = outcome === "replayed" ? st!.sent.map((x, n) => ({ ...structuredClone(x), copy: true as const, ref: `${x.ref ?? x.id}~again.${n}` })) : [];
      for (const f of ["refusal", "left", "settles", "counted", "answered", "notes", "beyond", "breach"]) delete head[f];
      xs.splice(k + 1, 0, { ...head, kind: "delivery", steps: [{ ...step, message: { ...m, id }, outcome, ...(outcome === "rejected" ? { reason: "protocol" } : {}), events: [], externals: [], sent }] } as unknown as TraceEntry);
      return xs;
    } };
  }
  const steps = es.flatMap(stepsOf), text = JSON.stringify(es), ex = (port: string) => sem.kind[sem.ports.findIndex((p) => p.name === port)] === "exchange";
  const names: [string, Set<string>][] = [["messages", new Set(steps.flatMap((st) => [...(st.message?.id !== undefined ? [st.message.id] : []), ...st.sent.map((m) => m.id)]))],
    ["exchanges", new Set(steps.flatMap((st) => st.sent.flatMap((m) => (ex(m.port) && typeof m.key === "string" ? [m.key] : []))))], ["values", new Set(text.match(/(?<=")#\d+(?=")/g) ?? [])]];
  for (const [what, all] of names) for (const [n, a] of [...all].entries()) for (const b of [...all].slice(0, n)) yield { e: 0, kind: `one name for two ${what}`, what: `${b} for ${a}`, entries: () => JSON.parse(text.split(JSON.stringify(a)).join(JSON.stringify(b))) as TraceEntry[] };
}

/** Other runs for the same trace: each action of the one that was found left out, twice, after the next one, at another place, of another kind, or with the values of another message; and another end */
function* runs({ entries: es, found }: Right): Generator<Change> {
  const ids = [...new Set(es.flatMap((e) => stepsOf(e).flatMap((st) => st.sent.map((m) => m.id))))];
  const takes = es.flatMap((e, k) => stepsOf(e).flatMap((st, s) => (st.message ? [{ e: k, s }] : [])));
  const put = (x: Script, k: number, items: Item[], values?: { e: number; s: number }): Script => {
    const was = x.items[k], all = [...x.items.slice(0, k), ...items, ...x.items.slice(k + 1)], by = new Map(x.values);
    for (const i of items) if (i !== was && x.values.has(was)) by.set(i, x.values.get(was)!);
    if (values) for (const i of items) by.set(i, values);
    return { ...x, items: all, values: by };
  };
  for (const [what, scripts, back] of [["", found.scripts, (ys: Script[]): Explained => ({ ...found, scripts: ys })] as const, ...[...found.tries].map(([e, xs]) => [" of a refusal", xs, (ys: Script[]): Explained => ({ ...found, tries: new Map([...found.tries, [e, ys]]) })] as const)]) {
    const other = (n: number, y: Script): Explained => back(scripts.map((z, j) => (j === n ? y : z)));
    for (const [n, x] of scripts.entries()) for (const [k, i] of x.items.entries()) {
      const act = i.act, kind = `${act ? `${act.type}${"late_ack" in act ? ` of an answer whose time was over (${act.late_ack})` : ""}` : "a take"}${what}`, c = (how: string, f: Explained): Change => ({ e: i.e, kind: `the run: ${how.startsWith("of another kind") ? "an action" : kind}, ${how}`, what: `${kind} ${k + 1} of '${x.at.id}' before step ${i.s + 1} of entry ${i.e + 1}`, entries: () => es, found: f });
      yield c("left out", other(n, put(x, k, [])));
      yield c("twice", other(n, put(x, k, [i, { ...i }])));
      const j = x.items[k + 1];
      // (the two are in the order of their turns too)
      if (j) {
        const [a, b] = act && j.act ? [{ ...j, turn: i.turn }, { ...i, turn: j.turn }] : [j, i], by = new Map(x.values);
        for (const [now, was] of [[a, j], [b, i]] as const) if (x.values.has(was)) by.set(now, x.values.get(was)!);
        yield c("after the next one", other(n, { ...x, items: [...x.items.slice(0, k), a, b, ...x.items.slice(k + 2)], values: by }));
      }
      for (const [e, s] of [[i.e, i.s + 1], [i.e, i.s - 1], [i.e + 1, 0], [i.e - 1, 0], [0, 0]]) if (e >= 0 && s >= 0 && (e !== i.e || s !== i.s)) yield c("at another place", other(n, put(x, k, [{ ...i, e, s }])));
      if (scripts[n + 1] || n) yield c("in another conversation", back(scripts.map((z, j) => (j === n ? put(x, k, []) : j === (n ? n - 1 : n + 1) ? { ...z, items: [...z.items, i].sort((a, b) => a.e - b.e || a.s - b.s) } : z))));
      const of = act?.type === "env_receive" ? act.index ?? 0 : act && "index" in act ? act.index! : i.index ?? 0;
      const kinds: Hidden[] = [{ type: "env_receive" }, { type: "env_receive", late_ack: "taken" }, { type: "env_receive", late_ack: "taken", ack: "#zz" }, { type: "env_receive", late_ack: "passed" }, { type: "lose", queue: "from_component", index: of }, { type: "lose", queue: "to_component", index: of }, { type: "dup", queue: "from_component", index: of }, { type: "dup", queue: "to_component", index: of }, { type: "resend" }, { type: "redeliver" }, { type: "timeout" } as unknown as Hidden, { type: "env_send", msg: "Zz" }];
      if (act) for (const a of kinds) if (JSON.stringify(a) !== JSON.stringify(act)) yield c(`of another kind (${a.type}${"late_ack" in a ? ` ${a.late_ack}` : ""}${"queue" in a ? ` ${a.queue}` : ""})`, other(n, put(x, k, [{ ...i, act: a }])));
      if (act?.type === "env_receive" || (act && "index" in act) || !act) yield c("of the next message", other(n, put(x, k, [act ? { ...i, act: { ...act, index: of + 1 } as Hidden } : { ...i, index: of + 1 }])));
      if (act?.type === "env_receive" && act.late_ack) for (const ack of [...ids.slice(0, 6), undefined]) if (ack !== act.ack) yield c("of another answer", other(n, put(x, k, [{ ...i, act: { ...act, ack } }])));
      if (x.values.has(i)) { const v = x.values.get(i)!; for (const w of takes.filter((t) => t.e !== v.e || t.s !== v.s).slice(0, 4)) yield c("with the values of another", other(n, put(x, k, [{ ...i }], w))); yield c("with any values", other(n, put({ ...x, values: new Map([...x.values].filter(([j]) => j !== i)) }, k, [i]))); }
    }
  }
  const end = (how: string, e: number, f: Partial<Explained>): Change => ({ e, kind: `the run: its end, ${how}`, what: JSON.stringify(f).slice(0, 80), entries: () => es, found: { ...found, ...f } });
  for (const d of [-1, 1]) { yield end("at another entry", 0, { n: found.n + d }); yield end("at another step", 0, { s: found.s + d }); }
  for (const why of ["breach", "dead_letter", "late_response"] as const) if (found.end?.why !== why) yield end(`for another reason (${why})`, 0, { end: { e: found.n, why, texts: found.end?.texts ?? ["zz"] } });
  if (found.end) { yield end("none", 0, { end: undefined }); yield end("with another text", 0, { end: { ...found.end, texts: ["zz"] } }); }
}

// ---- what may be otherwise, and what each condition is needed for

/** What may be otherwise in an accepted trace, by kind of change, with the reason. `run`: the field is compared, and the changed trace is of another run of the model, or of the same one under other names:
 *  there are then changes of it that are refused. The others are of what the checker does not compare (3.1) */
const FREE: { kind: RegExp; why: string; run?: true; n?: number; no?: number }[] = [
  { run: true, kind: /^(an entry|two entries|a unit|steps, (one less|one twice|in another order)|kind, another)/, why: "fewer steps, more or the same in another order or other entries are a run too, where nothing else tells; a unit may have one message" },
  { run: true, kind: /^(refusal\.)?steps\[\]\.(message\.values(\[\])?|externals\[\]\.result|now|lines\[\]|act\.lines\[\]) ?.*, (another|in another order)$/, why: "what a peer sends, what an external answers and when it is are not the component's: where no step depends on it, it may be something else" },
  { run: true, kind: /^(refusal\.)?steps\[\]\.(message\.id|sent\[\]\.(id|ref|key \(required exchange\))|replies\[\]\.id|after\.dd\[\]\.id) ?.*, another$/, why: "names are compared up to other names, one for one" },
  { run: true, kind: /^(refusal\.)?steps\[\]\.message\.(id|key \(required exchange\)|delivery) ?.*, left out$/, why: "the host need not say how the sender names a message and its exchange, nor how often a broker sent it, where no rule needs it" },
  { kind: /^(refusal\.)?steps\[\]\.message\.enqueued ?.*, put in$/, why: "nor the name that a broker gives to an enqueue, which is compared where two deliveries have one" },
  { kind: /^(refusal\.)?steps\[\]\.message\.key \((required )?(plain|inst)/, why: "on a port without keys, and on one whose key is that of the instance, the runtime reads no key: one that a message has is a word of its sender" },
  { kind: /^(refusal\.)?steps\[\]\.message\.delivery .*, another$/, why: "the count of a broker is its own: it may be more than the sends that the run has (a send that did not arrive), or begin again" },
  { kind: /^the message before it again, of which the record is gone \(.*(broker|requests)/, why: "what answered a request, or a message of a broker, the runtime keeps apart too" },
  { run: true, kind: /^steps\[\]\.sent\[\]\.answers\.stale /, why: "an answer may be late in the run before the runtime knows it" },
  { run: true, kind: /^steps\[\]\.after\.(cv\[\]|dd|px) ?.*in another order$/, why: "conversations and records are sets" },
  { run: true, kind: /^steps\[\]\.after\.(dd|px|px\[\]\.a\[\]) ?.*, (one less|one less from there on|one more|another)$/, why: "when the runtime forgets a record, or an answer about a value that is on its way only, is its own" },
  { kind: /^steps\[\]\.message\.id ?.*, put in$/, why: "a message without a name may have one that no other message has" },
  { run: true, kind: /^a message again, (which is |of another name, which is rejected)/, why: "a message may come again where the network copies or its sender repeats it, and is then answered from its record, or changes nothing" },
  { run: true, kind: /^one name for two /, why: "two messages may be one that came twice, and two values may be the same" },
  { run: true, kind: /^the message before it again, from its record/, why: "where the record is there, the runtime may answer from it" },
  { kind: /^breach, left out$/, why: "the runtime says of its environment where it left the assumptions; an entry that does not say so is compared as any other" },
  { kind: /^settles, (a part of its messages|in two entries|two in one) \([^)]*\)$/, why: "a trace without a store tells of each message by itself, in any number of entries" },
  { run: true, kind: /^settles\.how /, why: "what became of a message may be another thing, where the run may have that too" },
  { run: true, kind: /^settles\.queue\.conv /, why: "a trace without a store names the port alone" },
  { run: true, kind: /^(left|counted)(\.ids)?[ ,]/, why: "an entry may say less of the messages that left a queue, and of the copies; and which left it when is not in the model's events" },
  { kind: /^a refusal that no step gives: /, why: "an error of the host's own, a copy past the budget or a step outside the range of the dates: the step is not made, and no step of the model says what the entry has of it" },
  { kind: /^steps\[\]\.inferred( |,)/, why: "whether the broker reported a dead letter, or the next message showed it" },
  { kind: /^(answered|notes|readings|beyond|first)\b/, why: "no step of the model: notices, what the monitors read, the finding that a breach names, an index that the runtime reads back, and deliveries that the runtime's ledger answered, of which the port and the key are compared" },
];
/** The conditions that no change shows to be needed, each with what holds it */
const HELD: [says: RegExp, why: string][] = [
  [/^"the component has no first state"$/, "no runtime has an instance of such a component, and the search ends at it with an error"],
  [/^`the handler asks /, "the step function takes what a handler throws for an error of the handler: a violation, whose text is not that of the entry"],
  [/^`the messages on their way on /, "the two are the state of the run and the names of the messages in it, of which every action changes both: it finds a slip of this file where it is made, and a wrong name is refused where a step or an entry says it"],
];

/** Right traces that together show each condition to be needed (`--cover` finds them) */
const COVER = new Set<string>([
  "a program that asks the host for nothing, by hand",
  "a copy past the budget, by hand",
  "a port that answers a copy from its record, by hand",
  "a step after the range of the dates, by hand",
  "a port that is full, by hand",
  "an answer without a name that is rejected twice, by hand",
  "test/conformance/cases/frontend-keyed/component.viz, run 7 in process",
  "a Nack that passes a late Ack, by hand",
  "examples/htlc-deadline/component-assumes-growth.viz, run 2 in process",
  "test/conformance/cases/broker/component.viz, run 7 in process",
  "answers from a record, run 1",
  "test/conformance/cases/zone-end-in-gap-later/component.viz, run 4 in process",
  "a dead letter, and then a copy of its message, run 1",
  "an answer that is late, by hand",
  "examples/order-lease/component-latest-value.viz, run 4 durable",
  "test/conformance/cases/externals/component.viz, run 5 in process",
  "a handler that asks, and then fails, by hand",
  "examples/charge-timeout/component-own-timer.viz, run 4 in process",
  "test/conformance/cases/externals/component.viz, run 6 in process",
  "test/conformance/cases/externals/component.viz, run 7 in process",
  "test/conformance/cases/frontend-fresh/component.viz, run 6 in process",
]);
/** The fields of the format (`src/runtime/trace.ts`) that no right trace has, each with the reason. Those of `FORM` are W1 to W3 and W8: test/trace-check.ts, 4 */
const NEVER: Record<string, string> = {
  log: "no version writes it", losses: "no version writes it", over: "of `losses`", finding: "of `losses`", instance: "no version writes it", short: "such an entry ends what is checked of an instance: test/trace-check.ts",
  operator: "a person's word on a store", unit: "of `operator`", rejected: "what a receiver did, which binds nothing", unread: "what a receiver did, which binds nothing",
  held: "of `log`", mark: "of `log`",
};
/** The file of changed entries: numbered and chained again, in the durable runtime with the store's keys of the messages too, so that what was changed is all that is wrong in it */
function sealed({ durable }: Right, es: readonly TraceEntry[]): { entries: TraceEntry[]; text: string } {
  if (!durable) { const entries = chained(es); return { entries, text: textOf(entries) }; }
  const at = new Map([...es.entries()].reverse().map(([k, e]) => [`"O:${e.v}:${e.c}:`, `"O:${k + 1}:${e.c}:`])), out = JSON.parse(JSON.stringify(es).replace(/"O:\d+:[^:"]*:/g, (x) => at.get(x) ?? x)) as TraceEntry[];
  for (const [k, e] of out.entries()) Object.assign(e, { v: k + 1, hprev: k ? out[k - 1].hstate : null });
  return { entries: out, text: textOf(out, { ...HEADER, runtime: "durable" }) };
}
/** the key of the instance, as the checker finds it */
function keyOf(es: readonly TraceEntry[]): Value { return (es.flatMap((e) => e.steps ?? []).find((st) => st.after && "ik" in st.after)?.after!.ik ?? null) as Value; }

const says = switched("says.ts", 0), plays = switched("witness.ts", says.conds.length), conds = [...says.conds, ...plays.conds], t0 = performance.now(), ms = () => `${Math.round(performance.now() - t0)} ms`;
const rights = [
  ...programs.flatMap((p) => { if (ONLY && !p.name.includes(ONLY)) return []; const pair = load(p.svc, p.comp); return [1, 2, 3].slice(0, LONG ? 3 : 1).flatMap((seed) => right(`${p.name}, run ${seed}`, pair, write(pair, seed, { steps: 9, units: true }).entries, true)); }),
  ...byHand(),
  ...await byRuntimes(),
], mine = rights.filter((r, k) => (CONDITIONS ? COVER.has(r.name) : k % PARTS === PART - 1)), ALONE = PARTS > 1;
if (!mine.length) throw new Error(`no trace is chosen of ${rights.length}`);
console.log(`${rights.length} right traces, ${rights.reduce((n, r) => n + r.entries.length, 0)} entries, ${ms()}${mine.length < rights.length ? `; of these ${mine.length} here` : ""}`);

interface Row { n: number; form: number; refused: number; past: number; taken: number }
await eachMutant([{ name: "a switch at each condition", file: "trace/witness.ts" as never, from: plays.was, to: plays.text, also: [[says.was, says.text, "trace/says.ts" as never]] }], async (_m, _c, from) => {
  type Asked = { off: number; no: number };
  const lib = (await from("trace/witness.ts")) as { Player: typeof Plain; Refused: new () => Error; asked: Asked }, all = (await from("trace/says.ts")) as { unlike: typeof unlike; asked: Asked };
  // (what a handler throws is known by its class: the handlers are those of the copy that the two files are of)
  const { DslComponent: Made } = (await from("check/impl.ts")) as { DslComponent: typeof DslComponent }, argsOf = ({ args: [p], pair }: Right) => ({ ...p, impl: new Made(pair.component, pair.service) });
  const no = (): number => Math.max(lib.asked.no, all.asked.no), off = (id: number): void => { lib.asked.off = all.asked.off = id; };
  /** what `says.ts` and `witness.ts` say of the trace and of the run that is given, as the checker asks them: of what comes after the run's end nothing is said */
  const spent = { whole: 0, play: 0, judge: 0 }, clock = <T>(k: keyof typeof spent, f: () => T): T => { const t = performance.now(); try { return f(); } finally { spent[k] += performance.now() - t; } };
  const play = (r: Right, es: TraceEntry[], found: Explained, at = r.at): ReturnType<typeof play1> => clock("play", () => play1(r, es, found, at));
  const play1 = (r: Right, es: TraceEntry[], found: Explained, at = r.at): "taken" | "refused" | string => {
    lib.asked.no = all.asked.no = -1;
    // (the run that was found may be of steps that the changed trace has no more)
    if ([...found.scripts, ...[...found.tries.values()].flat()].some((x) => [...x.values.values()].some((v) => !stepsOf(es[v.e] ?? {})[v.s]))) return "refused";
    try {
      const breach = es.findIndex((e) => e.breach?.length), key = keyOf(es), x = all.unlike(semantics(r.pair), r.pair.component, es, breach < 0 ? es.length : breach, key);
      if (x && (!found.end || found.end.why === "breach" || x.e <= found.n)) return "refused";
      all.asked.no = -1;
      played = new lib.Player(argsOf(r), es, r.args[2], key).play(found, at);
      return "taken";
      // (or may begin where the dates of the program do not)
    } catch (e) { return e instanceof lib.Refused || /first instant is outside/.test((e as Error).message) ? "refused" : `an error: ${(e as Error).message}`; }
  };
  let played: Played | undefined;
  /** whether `viz run` takes the run that was played */
  const runnable = ({ pair, found: { end } }: Right): boolean => unplayed(pair, played!, end && end.why !== "breach" ? end.texts : undefined) === null;
  const no1 = (kind: string): void => { for (const f of FREE) if (f.run && f.kind.test(kind)) f.no = (f.no ?? 0) + 1; };
  const covers = new Map<string, Set<number>>();
  const table = new Map<string, Row>(), shown = new Map<number, string>(), met = new Map<number, number>(), after = new Map<number, Map<string, number>>(), free = new Map<string, string[]>();
  const wrong: string[] = [], errors: string[] = [], faults: string[] = [], apart: string[] = [], changed = new Set<string>();
  let n = 0, judges = 0, later = 0, others = 0, same = 0;
  /** What the two files say of `es` and the run `found`, and which condition does; where that one alone refuses them, it is needed */
  const needs = (r: Right, es: TraceEntry[], found: Explained, where: string, at?: Places): "taken" | "refused" => {
    const was = play(r, es, found, at), id = no();
    if (was === "taken") return was;
    if (was !== "refused") { apart.push(`${where}: ${was}`); return "refused"; }
    // (without one, the step function says itself that an action of the run is not enabled)
    if (id < 0) return was;
    met.set(id, (met.get(id) ?? 0) + 1);
    if (ALONE || (FIND ? covers.get(r.name)?.has(id) : shown.has(id))) return was;
    off(id);
    const now = play(r, es, found, at), next = conds[no()];
    off(-1);
    // (or what comes after it stands on it, and breaks)
    if (now !== "refused") { shown.set(id, shown.get(id) ?? where); if (FIND) covers.set(r.name, (covers.get(r.name) ?? new Set()).add(id)); }
    else { const by = after.get(id) ?? new Map<string, number>(), w = next ? `${next.file} ${next.line}: ${next.text.slice(0, 60)}` : "the step function"; after.set(id, by.set(w, (by.get(w) ?? 0) + 1)); }
    return was;
  };
  for (const r of rights) { seenIn(r.entries, everywhere); wordsIn(r.entries); }
  for (const r of rights) for (const c of places({ ...r, sem: semantics(r.pair) })) for (const w of (c.field ?? "").split(/[.[\]*]+/)) changed.add(w);
  for (const r of mine) {
    /** of the changes of one kind and port, `most`: the first, the last, and those between them as far apart as can be */
    const few = (all: Change[], most: number): Change[] => {
      const by = new Map<string, Change[]>();
      for (const c of all) { const q = `${c.kind} ${c.port ?? ""}`; if (!by.has(q)) by.set(q, []); by.get(q)!.push(c); }
      return [...by.values()].flatMap((cs) => (LONG || cs.length <= most ? cs : Array.from({ length: most }, (_x, k) => cs[Math.round((k * (cs.length - 1)) / (most - 1))])));
    };
    if (play(r, r.entries, r.found) !== "taken") apart.push(`${r.name}: the right trace is refused`);
    const { text } = sealed(r, r.entries), at = { ...r, sem: semantics(r.pair) };
    for (const c of few([...places(at), ...order(r), ...again(at), ...(r.more ?? [])], 3)) {
      const { entries: es, text: t } = sealed(r, c.entries());
      if (t === text) continue;
      const read = readTrace([{ name: "t", text: t }], alone(r.pair.service)), row = table.get(c.kind) ?? { n: 0, form: 0, refused: 0, past: 0, taken: 0 }, where = `${r.name}: ${c.kind} (${c.what})`;
      table.set(c.kind, row);
      n++; row.n++;
      if (read.k === "malformed" || read.unread.size) { row.form++; no1(c.kind); continue; }
      if (CONDITIONS) { needs(r, es, c.found ?? r.found, where, c.at); continue; }
      // the whole checker
      let whole: Checked | undefined;
      try { whole = clock("whole", () => checkInstance(r.pair.service, r.pair.component, es[0]?.x ?? "", es)); } catch (e) { errors.push(`${where}: ${(e as Error).message}`); }
      if (whole?.k === "inconclusive" && whole.why.code !== "trace.nothing_checked") faults.push(`${where}: ${whole.why.code}: ${whole.why.message.slice(0, 200)}`);
      if (whole?.k === "accepted" || whole?.k === "stopped") {
        const of = FREE.filter((f) => f.kind.test(c.kind));
        // (the entry that ends the run is compared where it is a dead letter, and up to its step where an answer is late: the first step of it before which time passed)
        const end = whole.k === "stopped" ? whole.stop : undefined, x = end && stepsOf(es[end.entry - 1]), from = x?.findIndex((st, k) => st.now !== (k ? x[k - 1] : stepsOf(es[end!.entry - 2] ?? {}).at(-1))?.now) ?? 0;
        if (end && (c.e >= end.entry || (c.e === end.entry - 1 && (end.why === "breach" || (end.why === "late_response" && (c.s ?? Infinity) >= from))))) { later++; row.past++; continue; }
        row.taken++;
        if (!of.length) free.set(c.kind, [...(free.get(c.kind) ?? []), where]);
        for (const f of of) f.n = (f.n ?? 0) + 1;
        if (r.small) { judges++; const j = clock("judge", () => judged(r.pair, es, LONG ? 2000 : 150)); if (j.k === "rejected") wrong.push(`${where}: accepted, and the reference has no run from entry ${j.e + 1} on`); }
      } else { row.refused++; no1(c.kind); }
      // the run that was found for the right trace, without a search
      if (needs(r, es, c.found ?? r.found, where, c.at) === "taken" && whole?.k !== "accepted" && whole?.k !== "stopped" && !(whole?.k === "inconclusive" && whole.why.code === "trace.nothing_checked")) wrong.push(`${where}: taken, and the checker says ${whole ? `${whole.k}: ${"why" in whole ? whole.why.message : ""}` : "nothing"}`);
    }
    // (the trace is right, so a run that is taken for it is right too, and only the conditions are looked at)
    if (!ALONE) for (const c of few([...runs(r)], 2)) { others++; if (needs(r, r.entries, c.found!, `${r.name}: ${c.kind} (${c.what})`) === "taken") { same++; if (!runnable(r)) wrong.push(`${r.name}: ${c.kind} (${c.what}): taken, and viz run does not take it`); } }
  }
  console.log(`${n} changed traces, ${judges} of those accepted judged by the reference, ${later} changed where the run that is checked is over; ${others} other runs for the right traces, ${same} of them right too, ${ms()}${TABLE ? ` (${Object.entries(spent).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ")})` : ""}`);
  line(!wrong.length, `no trace is taken that no run is of${some(wrong)}`);
  if (!CONDITIONS) line(!free.size, `what is accepted all the same is of a kind that is not compared, and is in the list with the reason${some([...free].map(([k, v]) => `${v.length}x ${k}: ${v[0]}`), 200)}`);
  if (!CONDITIONS) line(!errors.length, `the checker throws on none${some(errors)}`);
  if (!CONDITIONS) line(!faults.length, `and finds no fault of its own${some(faults)}`);
  line(!apart.length, `the files alone take each right trace, and throw on no change${some(apart)}`);
  const held = (c: Cond): boolean => HELD.some(([says]) => says.test(c.says)), lone = conds.filter((c) => !shown.has(c.id) && !held(c)), idle = [...HELD.filter(([says]) => !conds.some((c) => says.test(c.says) && !shown.has(c.id))).map(([x]) => String(x)), ...(CONDITIONS ? [] : FREE.filter((f) => !f.n || (f.run && !f.no)).map((f) => String(f.kind)))];
  if (FIND) {
    const left = new Set(shown.keys()), names: string[] = [];
    while (left.size) { const [name, ids] = [...covers].map(([k, v]) => [k, [...v].filter((x) => left.has(x))] as const).sort((a, b) => b[1].length - a[1].length)[0]; names.push(name); for (const x of ids) left.delete(x); }
    console.log(`const COVER = new Set(${JSON.stringify(names)});`);
  }
  if (!ALONE) line(!lone.length, `of the ${conds.length} conditions of says.ts and witness.ts, each is needed for some trace, or held by what the list says (${conds.length - shown.size})${some(lone.map((c) => `${c.file} ${c.line}: ${c.text}`))}`);
  const sf = ts.createSourceFile("trace.ts", fs.readFileSync(new URL("../src/runtime/trace.ts", import.meta.url), "utf8"), ts.ScriptTarget.ES2022, true), fields = new Set<string>();
  const names = (n: ts.Node): void => { if (ts.isPropertySignature(n)) fields.add(n.name.getText()); ts.forEachChild(n, names); };
  for (const n of sf.statements) if (ts.isInterfaceDeclaration(n) && /^Trace(Message|Sent|Reply|Violation|Step|Answered|Entry)$/.test(n.name.text)) names(n);
  const unasked = [...fields].filter((f) => !FORM.has(f) && !changed.has(f) && !NEVER[f]), never = Object.keys(NEVER).filter((f) => !fields.has(f) || changed.has(f));
  line(fields.size > 40 && !unasked.length && !never.length, `each of the ${fields.size} fields of the format is changed, or is in the list of those that no trace has${some([...unasked, ...never])}`);
  if (!ALONE) line(!idle.length, `the two lists have nothing that is of no use${some(idle)}`);
  for (const c of conds) if (process.env.CONDS) console.log(`${shown.has(c.id) ? "ok" : "--"} ${c.file} ${c.line} [${met.get(c.id) ?? 0}] ${c.text.slice(0, 100)} | ${shown.get(c.id) ?? [...(after.get(c.id) ?? [])].map(([k, v]) => `${v}x ${k}`).slice(0, 3).join("; ")}`);
  if (TABLE) for (const [k, v] of [...table].sort()) console.log(`${k}: ${v.n}, ${v.form} malformed, ${v.refused} refused, ${v.past} past the end, ${v.taken} accepted`);
}, false, false);
// (4: a `must` of the witness refuses the one that there is, as `full` shows)
if (!ALONE && !ONLY) { const { n, tried, gaps } = taken(), no = [...gaps].filter(([k]) => k !== "deliver on a port of a broker: refused"); line(!no.length && gaps.size === 1, `in ${n} states, of ${tried} actions that no run has there, the step function takes none that the witness does not refuse${some(no.map((x) => x.join(": ")))}`); }
// (3: the run that the search found has a step less than it had, or ends elsewhere)
{
  const play = Plain.prototype.play, told = new Map<string, number>();
  for (const r of CONDITIONS ? [] : mine) for (const less of [true, false]) {
    Plain.prototype.play = function (this: Plain, f: Explained, at: Places) { const c = [...runs({ ...r, found: f })].find((x) => x.kind === (less ? "the run: a take, left out" : "the run: its end, at another entry")); return play.call(this, c?.found ?? { ...f, n: f.n + 1 }, at); };
    try { const c = checkInstance(r.pair.service, r.pair.component, r.entries[0].x, r.entries), k = c.k === "inconclusive" ? c.why.code : c.k; told.set(k, (told.get(k) ?? 0) + 1); } finally { Plain.prototype.play = play; }
  }
  if (!CONDITIONS) line(told.size === 1 && told.has("trace.replay"), `a run that the witness does not take is told as a fault of the checker: ${[...told].map(([k, n]) => `${n}x ${k}`).join(", ")}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("trace-witness: all as expected");
