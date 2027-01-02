// The witness of the trace checker (docs/design/item2-proof.md, 3.5): the run that the search found is played from the
// initial state, action by action, by the step function in the mode of `viz run`, and each step of it is compared with its
// entry here. What the checker accepts rests on this file, on ./form.ts, which reads the trace, on ./says.ts, which compares
// what an entry says beside the model, and on the step function: nothing that the search concluded is taken over but the
// list of its actions. A run that is refused here is accepted by nothing.
//
// The names of the trace are not those of the run: an opaque value has the name that `viz run` gives it, and a value that
// left the state and comes back may have another. At every moment the two are one to one on what the state holds (lemma R
// of durable-l0.md). Instants count from the first step's.
import { AnswerStop, Semantics, opaqueIn, type Action, type Call, type Conv, type Event, type Msg, type State, type StepResult } from "../run/step.js";
import { unitStart } from "../lang/dates.js";
import { isRR, readFields, type RComponent, type RService, type RType, type Value } from "../lang/typecheck.js";
import { run, type RunResult } from "../run/run.js";
import { shown } from "../run/render.js";
import type { ComponentImpl } from "../check/impl.js";
import { countedIn, sameText, unmodelled, violationText, type TraceEntry, type TraceSent, type TraceStep, type TraceViolation } from "./form.js";
import type { Found, Script } from "./check.js";
import type { Fate, Hidden, Item, Place } from "./sets.js";

export interface Program { service: RService; component: RComponent; impl: ComponentImpl }
/** An action of the run, in the format of `viz run` */
export interface RunStep { act: Action; externals: { result: boolean }[] }
export interface Played {
  /** the run, which `viz run` takes as its trace; `start`: its first instant, for a program with dates, as `viz run` shows it */
  steps: RunStep[]; start?: string;
  /** how `viz run` ends it: at its end, at the violation that the trace ends with too, or before, at a state that it reports on */
  replay: "whole" | { at: number; kind: string; property?: string };
}
class Refused extends Error {}
/** what a step that the run may have gives */
type Made = Extract<StepResult, { k: "ok" | "violation" }>;
/** throws the reason why the run is not one that the trace is of */
function must(ok: boolean, why: string): asserts ok { if (!ok) throw new Refused(why); }

/** A message on its way: `n` tells it from any other, `id` is the name that the trace has for it. `of`: it is a copy that the network made of that message */
interface Mark { n: number; id?: string; of?: Mark; /** a step took it, under the name `id` or under none */ took?: true }
interface Lane { ci: Mark[]; co: Mark[]; last?: Mark; rd?: Mark; /** the answers whose time ended, of the message that the broker keeps */ late: Mark[] }

const NONE: readonly never[] = [];

export class Player {
  private readonly sem: Semantics;
  private s: State;
  /** the name in the run of each value of the trace that the state holds, and the reverse */
  private as = new Map<string, string>();
  private back = new Map<string, string>();
  private lanes = new Map<string, Lane>();
  /** what became of each message that left its queue; of a copy that the network made, how many */
  private left = new Map<number, readonly Fate[]>();
  private copies = new Map<number, number>();
  /** the messages of the component by the names that the trace has for them, and the entry that sent each; those that an entry said were lost */
  private sent = new Map<string, { mark: Mark; e: number; copy: boolean; answer?: "Ack" | "Nack" } | { mark: null; e: number; copy: true }>();
  private lost = new Set<number>();
  private counted = new Map<string, number>();
  /** the name of a message that an entry counts a copy of */
  private readonly copyOf: ReturnType<typeof countedIn>;
  /** the messages of the peers by conversation and name: which one of the run it is, and what it says, whether the run has it or not */
  private named = new Map<string, number>();
  private readonly words = new Map<string, string>();
  /** what answers each message that a step took, by conversation and name; the name of each `dedup` record of the trace; the messages that came and made no step */
  private recs = new Map<string, TraceSent[]>();
  private dedups = new Map<string, string>();
  private met = new Set<string>();
  /** the names of the run that the handler of the step may see, and those that one of the trace was found to be in this step */
  private held = new Set<string>();
  private marks = 0;
  private origin: number | null = null;
  private steps: { act: Action; externals: boolean[]; mark?: number }[] = [];
  private readonly start: number | undefined;
  private readonly types: Map<string, RType>;

  constructor(private readonly p: Program, private readonly entries: TraceEntry[], private readonly per: RType | undefined, key: Value) {
    const clocks = p.component.clocks?.length ? p.component.clocks : undefined, opts = { ...(per ? { per } : {}), timers: p.component.timers, entryTimers: p.component.vars.flatMap((v) => (v.type.k === "map" ? (v.type.timers ?? []).map((field) => ({ map: v.name, field })) : [])), keepMemo: true, keepUsed: true };
    // (the run begins where its first step is: one that no step of the model gives is not in it, and may be outside the range of the dates)
    const first = entries.flatMap((e) => [...(e.steps ?? []), ...(e.refusal && !unmodelled(e.refusal.violation) ? e.refusal.steps : [])]).find((s) => s.now !== undefined)?.now;
    if (clocks && first !== undefined) this.start = first - new Semantics(p.service, p.impl, { ...opts, clocks, epoch: true }).clocks!.from;
    this.sem = new Semantics(p.service, p.impl, { ...opts, ...(clocks ? { clocks, dateStart: { ms: this.start ?? 0, dec: "" } } : {}) });
    const r = this.sem.initial();
    must(r.k === "ok", "the component has no first state");
    this.s = r.state;
    if (per && typeof key === "string" && per.k === "opaque") this.name(key, String(r.state.ik)); else if (per) this.s = { ...this.s, ik: key };
    this.types = new Map(p.component.vars.map((v) => [v.name, v.type]));
    this.copyOf = countedIn(entries);
  }

  // ---- names

  private name(v: string, as = String(this.sem.freshValue(this.s, new Set(this.back.keys())))): string {
    const had = this.as.get(v);
    if (had !== undefined) return had;
    this.as.set(v, as);
    this.back.set(as, v);
    return as;
  }
  /** the value of the trace in the run: a name for each opaque one */
  private value(t: RType | undefined, v: Value): Value { return t?.k === "opaque" && typeof v === "string" ? this.name(v) : v; }
  /** whether a value of the run is that of the trace: a value that neither had before is, from now on */
  private is(t: RType | undefined, run: unknown, trace: unknown): boolean {
    if (t?.k === "opaque" && typeof run === "string" && typeof trace === "string") {
      const had = this.as.get(trace), old = this.back.get(run);
      if (had !== undefined) return had === run;
      // ('new' may take the name of a value that the step let go before its handler ran, which no part of the step has after that)
      if (old !== undefined) { if (this.held.has(run)) return false; this.as.delete(old); }
      this.name(trace, run);
      this.held.add(run);
      return true;
    }
    if (t?.k === "time") return this.instant(run, trace);
    if (t?.k === "map") return Array.isArray(run) && Array.isArray(trace) && run.length === trace.length && run.every((x, k) => {
      const [a, r] = x as [Value, Record<string, Value>], [b, q, ...more] = (trace as [Value, Record<string, Value>, ...unknown[]][])[k];
      return !more.length && !!q && this.is(t.key, a, b) && Object.keys(r).length === Object.keys(q).length && Object.keys(r).every((f) => (t.timers?.includes(f) ? this.instant(r[f], q[f]) : this.is(t.fields.find((y) => y.name === f)?.type, r[f], q[f])));
    });
    if (t?.k === "set") return Array.isArray(run) && Array.isArray(trace) && run.length === trace.length && run.every((x, k) => this.is(t.key, x, (trace as unknown[])[k]));
    return (run ?? null) === (trace ?? null);
  }
  /** the value of the trace that one of the run is, where the two have met */
  private told(t: RType | undefined, run: unknown): unknown { return t?.k === "opaque" && typeof run === "string" ? this.back.get(run) : run; }
  private all(ts: readonly RType[], run: readonly unknown[], trace: readonly unknown[]): boolean { return run.length === trace.length && run.every((v, k) => this.is(ts[k], v, trace[k])); }
  private instant(run: unknown, trace: unknown): boolean { return run === null || run === undefined ? trace === null || trace === undefined : typeof run === "number" && typeof trace === "number" && trace - this.origin! === run; }
  /** The monitors of the run are those of the trace: each value that an event bound by its type, all else as it is */
  private monitors(run: State["mon"], trace: State["mon"]): boolean {
    const { service, bindNames } = this.sem;
    return run.length === trace.length && run.every((m, i) => {
      const { p, forEach } = service.properties[i], n = trace[i], bound = new Map<number, RType>();
      if (!Array.isArray(m)) return m === n;
      if (forEach) bound.set(1, forEach.type);
      if ((p.k === "respond" || (p.k === "precedes" && p.each)) && bindNames[i].length) {
        // (what the first event of the property has: the arguments of an external, the fields of a read, or those of a message. The event of a broker has none)
        const ev = p.a[0], port = service.portByName.get(ev.port), types = ev.dir === "is" ? service.externals.get(ev.port)! : (ev.dir === "@" ? readFields(port!, port!.contract.reads!.find((r) => r.name === ev.msg)!) : port!.contract.messages.get(ev.msg)!.fields).map((f) => f.type);
        bindNames[i].forEach((x, k) => bound.set((forEach ? 3 : 1) + k, types[ev.binds!.indexOf(x)]));
      }
      return Array.isArray(n) && m.length === n.length && m.every((v, k) => (bound.get(k)?.k === "time" ? this.instant(v, n[k]) : this.told(bound.get(k), v) === n[k]));
    });
  }
  /** A value of the trace that the state does not hold any more has no name */
  private prune(): void {
    if (!this.as.size) return;
    const here = opaqueIn({ ...this.s, px: null, uk: null });
    for (const [v, n] of this.as) if (!here.has(n)) { this.as.delete(v); this.back.delete(n); }
  }

  // ---- the state

  private key(q: Place): { key?: Value } { return this.sem.kind[q.i] === "keyed" ? { key: this.value(this.sem.ports[q.i].contract.key!.type, q.k) } : {}; }
  private conv(q: Place): Pick<Conv, "ci" | "co"> & Partial<Conv> | undefined {
    if (this.sem.kind[q.i] === "plain") return { ci: this.s.ci[q.i], co: this.s.co[q.i] };
    const at = this.sem.convIndex(this.s, q.i, this.sem.kind[q.i] === "keyed" ? this.key(q).key : this.sem.kind[q.i] === "inst" ? this.s.ik : null);
    return at < 0 ? undefined : this.s.cv![q.i][at];
  }
  private lane(q: Place): Lane { let l = this.lanes.get(q.id); if (!l) this.lanes.set(q.id, (l = { ci: [], co: [], late: [] })); return l; }
  private step(a: Action, externals: readonly Call[], mark?: number): Made {
    // (an answer of a pure external is forgotten when no value of it is left, and the run and the trace may differ in when: what one asks again the other still has, and the two answers are compared)
    const answers: Call[] = [];
    let n = 0, r: StepResult;
    try {
      r = this.sem.step(this.s, a, (name, args) => {
        while (n < externals.length && (externals[n].name !== name || !this.all(this.p.service.externals.get(name) ?? [], args, externals[n].args))) n++;
        const c = externals[n++];
        must(!!c, `the handler asks ${name}(${args.join(", ")}), which the entry does not answer`);
        answers.push(c);
        return c.result;
      });
    } catch (x) {
      if (x instanceof Refused || x instanceof AnswerStop || x instanceof TypeError || x instanceof RangeError) throw x;
      throw new Refused(`${JSON.stringify(a)} is not enabled: ${(x as Error).message}`);
    }
    if (r.k !== "ok" && r.k !== "violation") throw new Refused(`${JSON.stringify(a)} is not enabled${r.k === "disabled" ? `: ${r.why}` : ""}`);
    this.steps.push({ act: a, externals: answers.map((c) => c.result), ...(mark !== undefined ? { mark } : {}) });
    return r;
  }
  /** the step, which is no violation: one that is stands in the entry as what it is */
  private ok(r: Made): Made & { k: "ok" } { must(r.k === "ok", "a step of the run is a violation, and the entry says nothing of it"); return r; }
  /** After an action in the conversation `q`: what the lanes say is on its way is what the state has */
  private agree(q: Place): void {
    const c = this.conv(q), l = this.lane(q);
    if (!c) { for (const m of l.co) this.leaves(m, "gone"); this.lanes.delete(q.id); return; }
    must(c.ci.length === l.ci.length && c.co.length === l.co.length, `the messages on their way on ${this.sem.ports[q.i].name} are not those of the run`);
    if (!c.rd?.l) l.late = [];
    if (!c.rd) delete l.rd;
  }
  /** (the peer has the message when it took a copy of it; a copy that is lost says nothing of it) */
  private leaves(m: Mark, how: Fate): void { if (!m.of || how === "taken" || how === "over") { const { n } = m.of ?? m; this.left.set(n, [...(this.left.get(n) ?? []), how]); } }

  /** An action of a peer or of the network, which no entry shows. `from`: the step that has the values of what the peer sends; `e`, `s`: where it is */
  private hidden(q: Place, a: Hidden, from: TraceStep | undefined, e: number, s: number): void {
    const port = this.sem.ports[q.i], p = port.name, l = this.lane(q), key = this.key(q);
    const out = ({ id }: Mark) => { const x = id === undefined ? undefined : this.sent.get(id); must(!x || x.e !== e || s >= this.end(e), `a message of entry ${e + 1} leaves its queue before the entry is over`); };
    let act: Action, mark: Mark | undefined;
    if (a.type === "env_send") {
      const fields = port.contract.messages.get(a.msg)?.fields;
      must(!!fields, `no message ${a.msg}`);
      if (from) must(from.message?.msg === a.msg, "the peer sends another message than the step takes");
      const by = port.from?.allow.find((x) => x.ev === `?${a.msg}`)?.by;
      // (a message that no step takes has any values; an instant has none until it comes)
      const values = fields.map((f, k): Value => (f.type.k === "time" || f.type.k === "timeline" ? null : from ? this.value(f.type, from.message!.values[k]) : k === fields.length - 1 && by && by !== "any" ? by[0] : this.any(f.type)));
      act = { type: "env_send", port: p, ...key, msg: a.msg, values };
      mark = { n: ++this.marks };
    } else if (a.type === "env_receive") {
      act = { type: "env_receive", port: p, ...key, ...(a.index ? { index: a.index } : {}), ...(a.late_ack ? { late_ack: a.late_ack } : {}) };
      if (a.late_ack !== "taken") mark = l.co[a.index ?? 0];
    } else if (a.type === "lose" || a.type === "dup") { act = { type: a.type, port: p, ...key, queue: a.queue, index: a.index }; mark = l[a.queue === "to_component" ? "ci" : "co"][a.index]; } else act = { type: a.type, port: p, ...key };
    const before = this.conv(q), late = a.type === "lose" && a.queue === "from_component" && !!before?.co[a.index]?.l && (!a.index || !!port.contract.orderNone);
    const r = this.step(act, NONE, mark?.n);
    must(!r.events.length, `${JSON.stringify(act)} is no action that a trace leaves out`);
    this.s = this.ok(r).state;
    if (a.type === "env_send") { l.ci.push(mark!); if (port.provided) l.last = mark; if (this.sem.service.broker && Object.hasOwn(this.sem.service.broker, p)) l.rd = mark; }
    else if (a.type === "env_receive") {
      if (a.late_ack === "taken") {
        // (which of the answers whose time ended it is, nothing in the model says: the script does)
        const x = a.ack === undefined ? undefined : l.late.find((m) => (m.of ?? m).id === a.ack);
        must(a.ack === undefined || (!!x && !this.lost.has((x.of ?? x).n)), "the broker takes an answer whose time did not end, or that an entry said was lost");
        if (x) this.leaves(x, "taken");
      } else { out(mark!); l.co.splice(a.index ?? 0, 1); this.leaves(mark!, before!.co[a.index ?? 0].g ? "over" : "taken"); }
    } else if (a.type === "lose") {
      l[a.queue === "to_component" ? "ci" : "co"].splice(a.index, 1);
      if (a.queue === "from_component") { out(mark!); this.leaves(mark!, late ? "ended" : "lost"); if (late) l.late.push(mark!); }
    } else if (a.type === "dup") {
      l[a.queue === "to_component" ? "ci" : "co"].push(a.queue === "to_component" ? mark! : { n: ++this.marks, of: mark! });
      if (a.queue === "from_component") { out(mark!); this.copies.set(mark!.n, (this.copies.get(mark!.n) ?? 0) + 1); }
    } else l.ci.push(a.type === "resend" ? l.last! : l.rd!);
    this.agree(q);
  }
  private any(t: RType): Value {
    switch (t.k) {
      case "bool": return false;
      case "int": return t.lo;
      case "enum": case "duration": return t.values[0];
      case "opaque": return this.sem.freshValue(this.s, new Set(this.back.keys()));
      case "date": return 0;
      case "ordered": return "~0";
      default: return null;
    }
  }

  /** Time passes to the instant of the step, and each counter moves to its reading; the violation that it meets on the way, if any */
  private time(st: TraceStep): (Made & { k: "violation" }) | null {
    if (this.sem.timed && st.now !== undefined) {
      this.origin ??= st.now;
      const ms = st.now - this.origin - this.s.now!;
      if (ms) { const r = this.step({ type: "advance", ms }, NONE); if (r.k !== "ok") return r; this.s = r.state; }
    }
    if (this.s.tl && st.lines) for (const [k, to] of st.lines.entries()) {
      const { name, R } = this.sem.lines[k];
      // (each move goes back by `R` at most; a counter that may not go back has no such move, and the model says so)
      for (let by = to - this.s.tl!.h[k]; by; by = to - this.s.tl!.h[k]) { const r = this.step({ type: "move", line: name, delta: R ? Math.max(by, -R) : by }, NONE); this.s = this.ok(r).state; }
    }
    return null;
  }

  private end(e: number): number { const x = this.entries[e]; return (x.steps?.length ?? 0) + (x.refusal?.steps.length ?? 0); }

  /** The visible step `st`, of the message at `index`: its result, compared with the entry but for the state */
  private visible(st: TraceStep, q: Place | null, index: number | undefined, e: number): Made {
    const { act } = st;
    let a: Action, mark: Mark | undefined;
    if (act.type === "timer") { const m = act.timer.split(".")[0], t = this.types.get(m); a = { type: "timer", timer: act.timer, ...(act.key !== undefined ? { key: this.value(t?.k === "map" ? t.key : undefined, act.key) } : {}) }; }
    else if (act.type === "timeout") a = { type: "timeout", port: act.port, msg: act.msg, ...this.key(q!) };
    else if (act.type === "redeliver") { a = { type: "redeliver", port: act.port, ...this.key(q!) }; mark = this.lane(q!).rd; }
    else {
      a = this.delivery(act, q!, index);
      mark = this.lane(q!).ci[index ?? 0];
      must(!!mark, "the component takes no message there");
      // (the step function takes such a delivery for an opening past `max`, where a message of a broker stays with the adapter until there is a place: `viz run` says so of the run, and does not see what
      // a refused step was tried on)
      const c = this.conv(q!)!, { i } = q!;
      must(c.o !== 0 || !this.sem.service.broker || !Object.hasOwn(this.sem.service.broker, act.port) || this.s.cv![i].filter((x) => x.o === 1).length < this.sem.max(i), "the port has no place for the message of the broker");
    }
    if (st.message && mark) {
      // one message of the run has one name and its values in the trace, and the reverse
      const m = st.message, c = this.conv(q!)!, x = act.type === "redeliver" ? c.rd! : c.ci[index ?? 0], fields = this.sem.ports[q!.i].contract.messages.get(x.m)!.fields;
      must(x.m === m.msg && m.values.every((v, k) => fields[k].type.k === "time" || fields[k].type.k === "timeline" || this.is(fields[k].type, x.a[k], v)), "the message that the component takes is not that of the entry");
      must(!mark.took || mark.id === m.id, `one message of the run has two names, '${mark.id}' and '${m.id}'`);
      if (m.id !== undefined) {
        const name = `${q!.id} ${m.id}`;
        must((this.named.get(name) ?? mark.n) === mark.n, `two messages of the run have the name '${m.id}'`);
        this.named.set(name, mark.n);
      }
      Object.assign(mark, { took: true, id: m.id });
    }
    this.held = opaqueIn({ v: this.s.v, ik: this.s.ik, key: "key" in a ? a.key : null, args: act.type === "deliver" ? this.conv(q!)!.ci[index ?? 0].a : [] });
    return this.step(a, st.externals, act.type === "deliver" ? mark?.n : undefined);
  }
  /** One name is one message: what a step takes under a name that came before is what came then, whether the run has it or not. (An instant and a counter's reading are those of the delivery) */
  private one(q: Place, { act, message: m }: TraceStep): void {
    if (!m || act.type === "timer") return;
    const { fields } = this.sem.ports[q.i].contract.messages.get(m.msg)!, name = `${q.id} ${m.id}`;
    const words = JSON.stringify([m.msg, m.values.filter((_v, k) => fields[k].type.k !== "time" && fields[k].type.k !== "timeline")]);
    must(m.id === undefined || (this.words.get(name) ?? words) === words, `the message '${m.id}' is another than the one of this name before it`);
    this.words.set(name, words);
  }
  /** Whether the event of the run is that of the trace, or the message that it sends */
  private event(ev: Event, t: { port: string; msg: string; key?: Value; values: Value[]; dir?: string }, st: TraceStep): boolean {
    const p = this.sem.ports.find((x) => x.name === ev.port)!, msg = ev.dir === "~" && ev.msg === "DeadLetter" ? st.message!.msg : ev.msg, ts = (p.contract.messages.get(msg)?.fields ?? []).map((f) => f.type);
    // (the key of a message that is sent on a port without keys is the runtime's word: ./says.ts)
    return ev.port === t.port && ev.msg === t.msg && (t.dir === undefined || ev.dir === t.dir) && (ev.key === undefined ? t.key === undefined || (t.dir === undefined && this.sem.kind[this.sem.ports.indexOf(p)] !== "keyed") : t.key !== undefined && this.is(p.contract.key?.type, ev.key, t.key)) && this.all(ts, ev.values, t.values);
  }
  private events(r: { events: Event[] }, st: TraceStep): boolean { return r.events.length === st.events.length && r.events.every((ev, k) => this.event(ev, st.events[k], st)); }
  private asks(r: { calls?: Call[] }, st: TraceStep): boolean {
    const calls = r.calls ?? [], got = st.externals;
    return calls.length === got.length && calls.every((c, k) => c.name === got[k].name && c.result === got[k].result && this.all(this.p.service.externals.get(c.name) ?? [], c.args, got[k].args));
  }
  /** What the step made is what its entry says */
  private compare(r: StepResult & { k: "ok" }, st: TraceStep, e: number, q: Place | null, index: number | undefined, places: (port: string, key: Value | undefined) => Place): void {
    const outcome = r.outcome ?? (st.act.type === "redeliver" ? "dead_letter" : "received");
    must(outcome === st.outcome, `the step is ${outcome} in the run, and ${st.outcome} in the trace`);
    must(this.events(r, st), "the events of the step are not those of the entry");
    must(this.asks(r, st), "the calls of externals are not those of the entry");
    // a reply on a port with request clauses is in no queue: it is in the events, and on the record of its request
    const inRecord = (ev: Event): boolean => { const p = this.sem.ports.find((x) => x.name === ev.port)!; return ev.dir === "!" && p.provided && isRR(p); };
    const queued = r.events.filter((ev) => ev.dir === "!" && !inRecord(ev));
    const { sent } = st;
    if (st.outcome === "replayed") this.again(q!, st); else must(queued.length === sent.length && queued.every((ev, k) => this.event(ev, sent[k], st)), "the messages that the step sends are not those of the entry");
    this.s = r.state;
    if (q && st.act.type === "deliver") this.lane(q).ci.splice(index ?? 0, 1);
    for (const m of sent) {
      const x = places(m.port, m.key), l = this.lane(x), c = this.conv(x), at = c?.co[l.co.length], mark: Mark = { n: ++this.marks, id: m.ref ?? m.id };
      must(!m.answers?.stale || !!at?.g, `the time of the answer '${m.id}' was not over as it was sent`);
      l.co.push(mark);
      this.sent.set(mark.id!, { mark, e, copy: !!m.copy, ...((m.msg === "Ack" || m.msg === "Nack") && this.sem.service.broker && Object.hasOwn(this.sem.service.broker, m.port) ? { answer: m.msg } : {}) });
    }
    if (st.outcome === "received" && q && st.message?.id !== undefined) this.recs.set(`${q.id} ${st.message.id}`, sent.filter((m) => places(m.port, m.key) === q));
    for (const x of new Set([...(q ? [q] : []), ...sent.map((m) => places(m.port, m.key))])) {
      this.agree(x);
      // (rule 12 of the broker: the record of the message that it keeps has the `Ack` of a later step too)
      const c = this.conv(x), had = this.recs.get(`${x.id} ${this.lane(x).rd?.id}`), r = c?.rd && this.s.dd?.find((d) => d.p === x.i && d.id === c.rd!.id && (this.sem.kind[x.i] !== "keyed" || d.k === c.k));
      if (r && had && r.r.length === had.length + 1) this.recs.set(`${x.id} ${this.lane(x).rd!.id}`, [...had, ...sent.filter((m) => m.msg === "Ack" && places(m.port, m.key) === x).slice(0, 1)]);
    }
  }
  /** A message answered from its record: with what answered it, under the ids that it had */
  private again(q: Place, st: TraceStep): void {
    const had = this.recs.get(`${q.id} ${st.message?.id}`);
    must(!!had && had.length === st.sent.length && st.sent.every((m, k) => m.id === had[k].id && m.port === had[k].port && m.key === had[k].key && m.msg === had[k].msg && JSON.stringify(m.values) === JSON.stringify(had[k].values)), "the record of the message answers with something else than answered it");
  }
  /** The component's part of the state is what the entry `st` has after it (3.1) */
  private state(st: TraceStep, q: Place | null, places: (port: string, key: Value | undefined) => Place): void {
    const s = this.s, a = st.after as unknown as State;
    // (the records may be less in the run, which forgets what nothing asks for again: what the entry has is what the trace gave them. The answers of pure externals: ./says.ts)
    const numbers = new Set<string>();
    for (const r of a.dd ?? []) {
      const x = places(this.sem.ports[r.p].name, r.k ?? undefined), at = `${x.id} ${r.id}`;
      must(x.k === (r.k ?? null), "a record is of another conversation than any of its port");
      // (a record that is new is of the message that the step took: ./says.ts)
      if (!this.dedups.has(at)) this.dedups.set(at, st.message!.id!);
      must(!numbers.has(at), `the record of '${this.dedups.get(at)}' is there twice`);
      numbers.add(at);
      const had = this.recs.get(`${x.id} ${this.dedups.get(at)}`) ?? [];
      must(r.r.length === had.length && r.r.every((m, k) => m.m === had[k].msg && JSON.stringify(m.a) === JSON.stringify(had[k].values)), `the record of '${this.dedups.get(at)}' has other answers than it was given`);
    }
    for (const [v, t] of this.types) must(this.is(t, s.v[v], a.v[v]), `the variable '${v}' is not that of the entry`);
    must(Object.keys(a.v).length === this.types.size, "the entry has other variables than the component");
    must(this.told(this.per, s.ik) === a.ik, "the instance has another key in the entry");
    for (const part of ["cv", "now", "tm", "tc", "dk", "tl"] as const) must((s[part] === undefined) === (a[part] === undefined), `the state has no part '${part}', and the entry does, or the reverse`);
    this.sem.ports.forEach((p, i) => {
      // (the state of a port with conversations is that of each of them, and `mv` has its first one)
      must(s.mv[i] === a.mv[i], `port '${p.name}' is not in the state that the entry says`);
      const mine = s.cv?.[i].filter((c) => c.o === 1) ?? [], got = a.cv?.[i] ?? [], key = this.sem.kind[i] === "keyed" ? p.contract.key!.type : this.sem.kind[i] === "inst" ? this.per : undefined;
      must(mine.length === got.length && mine.every((c) => got.some((d) => this.told(key, c.k) === d.k && d.o === 1 && c.mv === d.mv && this.instant(c.te, d.te))), `the conversations of port '${p.name}' are not those of the entry`);
    });
    must(a.tm?.length === s.tm?.length, "the entry has other timers than the component");
    // (one at a date is armed in the run for that unit, and in the trace for the instant where it begins)
    if (s.tm) s.tm.forEach((h, k) => { const at = s.dk?.ta[k]; must(at ? a.tm![k] === unitStart(at.d, this.sem.dclocks[at.c]) : this.instant(h, a.tm![k]), `timer '${this.sem.timers[k]}' is not armed as the entry says`); });
    if (s.now !== undefined) must(this.instant(s.now, a.now), "the instant is not that of the entry");
    if (s.dk) must(JSON.stringify(s.dk.t) === JSON.stringify(a.dk!.t) && s.dk.h.length === a.dk!.h?.length && s.dk.h.every((h, k) => this.instant(h, a.dk!.h[k])) && JSON.stringify(a.dk!.ta) === JSON.stringify(s.dk.ta.map(() => null)), "today is not the day of the entry");
    if (s.tl) must(JSON.stringify(s.tl.h) === JSON.stringify(a.tl!.h) && JSON.stringify(s.tl.r) === JSON.stringify(a.tl!.r), "the counters do not read what the entry says, or have other moves back left");
    must(JSON.stringify(s.goal) === JSON.stringify(a.goal), "the goals are not where the entry says");
    must(this.monitors(s.mon, a.mon) && (s.tc ?? []).length === (a.tc ?? []).length && (s.tc ?? []).every((x, i) => x.length === a.tc![i].length && x.every((t, k) => this.instant(t, a.tc![i][k]))), "the monitors are not in the state that the entry says");
  }

  // ---- the trace

  /** Plays what was found: throws `Refused` where it is no run that the trace is of. What is followed is the trace's to say: every entry of it before the first that has a breach, or up to
   *  the step that is a violation of the run itself, which is met here */
  play(found: Found & { k: "explained" }, places: (port: string, key: Value | undefined) => Place): Played {
    const at = (scripts: Script[]): Map<string, { q: Place; item: Item; from?: TraceStep }[]> => {
      const by = new Map<string, { q: Place; item: Item; from?: TraceStep }[]>();
      for (const x of scripts) for (const item of x.items) {
        const v = x.values.get(item), k = `${item.e} ${item.s}`;
        if (!by.has(k)) by.set(k, []);
        by.get(k)!.push({ q: x.at, item, ...(v ? { from: this.stepAt(v.e, v.s) } : {}) });
      }
      return by;
    };
    const main = at(found.scripts);
    /** the actions before step `s`, in the order of the search, in which each opening finds the room that was counted for it; and the index of its message when the run has it */
    const before = (by: typeof main, e: number, s: number, q: Place | null): { index?: number } | null => {
      let own: { index?: number } | null = null;
      const xs = by.get(`${e} ${s}`) ?? [], hidden = xs.filter((x) => x.item.act).sort((a, b) => a.item.turn! - b.item.turn!);
      for (const x of xs) if (!x.item.act) { must(x.q === q && !own, "the run has a step that is not in the trace"); own = x.item; }
      for (const x of hidden) this.hidden(x.q, x.item.act!, x.from, e, s);
      return own;
    };
    const of = (st: TraceStep): Place | null => (st.act.type === "timer" ? null : places(st.act.port, st.act.key));
    const breach = this.entries.findIndex((x) => x.breach?.length), all = breach < 0 ? this.entries.length : breach, stops = !!found.end && found.end.why !== "breach";
    // (an answer that is late by the instant of a step ends the run before it)
    const tooLate = (r: { property?: string }, here: boolean): Played => { must(here && found.end?.why === "late_response" && found.end.texts.includes(r.property!), "time passes beyond an answer that is due"); return this.done(); };
    must(stops || (found.n === all && !!found.end === (breach >= 0)), "the run ends before the trace does");
    for (let e = 0; e < all; e++) {
      const x = this.entries[e], steps = x.steps ?? [], last = stops && e === found.n;
      for (const [s, st] of steps.entries()) {
        const q = of(st), own = before(main, e, s, q), ends = last && s === found.s, late = this.time(st);
        if (late) return tooLate(late, ends);
        if (q) this.one(q, st);
        must(!ends || found.end?.why === "dead_letter", "the run does not end where the search said");
        must(ends || !st.violated, "the dead letter breaks no property in the run");
        if (!own && q) { must(st.outcome === "rejected" || st.outcome === "discarded" || st.outcome === "replayed", "the run has no such step"); this.unsaid(st, q, places); continue; }
        const from = this.s, r = this.visible(st, q, own?.index, e);
        if (ends) {
          // (the event is a fact: the step function says which properties it breaks, and what the state is after it all the same)
          const d = this.sem.letter(from, q!.i, this.key(q!).key ?? null);
          must(this.events({ events: [d.event] }, st) && JSON.stringify(d.violated) === JSON.stringify(st.violated) && !st.externals.length, "the dead letter breaks other properties, or is another event");
          this.s = d.state;
          this.state(st, q, places);
          return this.done();
        }
        this.compare(this.ok(r), st, e, q, own?.index, places);
        this.state(st, q, places);
        this.prune();
      }
      if (x.refusal && !unmodelled(x.refusal.violation)) {
        // what a refused step was: tried from here on a copy of everything, and then only its time has passed
        const tried = x.refusal.steps, kept = this.copy(), by = at(found.tries.get(e) ?? []);
        for (const [k, st] of tried.entries()) {
          const s = steps.length + k, q = of(st), own = before(by, e, s, q), late = this.time(st);
          if (late) return tooLate(late, last && found.s === steps.length);
          if (q) this.one(q, st);
          if (!own && q) { must(k < tried.length - 1, "no run shows the step that was refused"); continue; }
          const r = this.visible(st, q, own?.index, e);
          if (k < tried.length - 1) { this.compare(this.ok(r), st, e, q, own?.index, places); continue; }
          const v = x.refusal.violation;
          must(this.violates(r, v) && this.events(r, st) && this.asks(r, st), "the step is no such violation in the run");
        }
        this.restore(kept);
        // (an answer that is due by then ends the run at the next step)
        for (const st of tried) this.time(st);
      }
      // (a message that made no step came all the same: one that is discarded later may be a copy of it)
      for (const a of x.answered ?? []) if (a.id !== undefined) this.met.add(`${places(a.port, a.key).id} ${a.id}`);
      before(main, e, this.end(e), null);
      this.says(x, e);
      this.prune();
    }
    must(!stops, "the run ends at a violation that no step of the trace is");
    return this.done();
  }
  /** Whether the violation of the run is that of the trace. Its text has values: those that are opaque by their names, and instants as the state has them */
  private violates(r: Made, v: TraceViolation): boolean {
    return r.k === "violation" && sameText(violationText(r), violationText(v), (a, b) => (a[0] === "#" ? this.is({ k: "opaque", name: "" }, a, b) : this.sem.timed && this.instant(Number(a), Number(b))), /(#[\w-]+|\b\d+\b)/);
  }
  private delivery(act: Extract<TraceStep["act"], { type: "deliver" }>, q: Place, index?: number): Extract<Action, { type: "deliver" }> {
    return { type: "deliver", port: act.port, ...this.key(q), ...(index ? { index } : {}), ...(act.times ? { times: act.times } : {}), ...(act.late ? { late: true as const } : {}), ...(act.lines && !act.late ? { lines: act.lines.map(Number) } : {}) };
  }
  private stepAt(e: number, s: number): TraceStep { const x = this.entries[e], n = x.steps?.length ?? 0; return s < n ? x.steps![s] : x.refusal!.steps[s - n]; }
  /** A message that changed nothing, and that the run leaves out. The component does with it what the entry says: it rejects it in this state, or had it before.
   *  What was sent for it is no message of the run */
  private unsaid(st: TraceStep, q: Place, places: (port: string, key: Value | undefined) => Place): void {
    const m = st.message!, name = `${q.id} ${m.id}`;
    must(!st.events.length && !st.externals.length, "a message that changed nothing gives events, or was answered");
    must(st.outcome !== "replayed" || !!this.sem.ports[q.i].dedup, "a copy is answered from a record on a port that keeps none");
    must(st.outcome !== "discarded" || !this.sem.ports[q.i].provided, "a copy is discarded on a port that the component provides");
    if (st.outcome === "replayed") this.again(q, st);
    else if (st.outcome === "discarded") must(m.id !== undefined && (this.named.has(name) || this.met.has(name)) || this.sem.kind[q.i] === "exchange", "a copy is discarded of a message that did not come before");
    else {
      const p = this.sem.ports[q.i], kind = this.sem.kind[q.i], k = kind === "keyed" ? this.key(q).key! : kind === "inst" ? this.s.ik! : null, s = this.s, msg: Msg = { m: m.msg, a: m.values.map((v, n) => this.value(p.contract.messages.get(m.msg)?.fields[n]?.type, v)) };
      const c = kind === "plain" ? undefined : s.cv![q.i].find((x) => x.k === k), one: Conv = { ...(c ?? { k, o: 0, mv: p.contract.initial, ev: p.contract.initial, co: [], last: null }), ci: [msg] };
      // (the peer is where it is when it has sent the message, which is where a reply of the step finds it)
      const ev = (mv: string, was: string): string => p.contract.trans.get(mv)?.get(`?${m.msg}`) ?? was;
      one.ev = ev(one.mv, one.ev);
      const S: State = kind === "plain" ? { ...s, ev: s.ev.map((x, n) => (n === q.i ? ev(s.mv[n], x) : x)), ci: s.ci.map((x, n) => (n === q.i ? [msg] : x)) } : { ...s, cv: s.cv!.map((cs, n) => (n !== q.i ? cs : c ? cs.map((x) => (x === c ? one : x)) : [...cs, one])) };
      const r = this.sem.step(S, this.delivery(st.act as Extract<TraceStep["act"], { type: "deliver" }>, q), () => { throw new Refused("the component does not reject the message"); });
      must((r as { outcome?: string }).outcome === "rejected", "the component does not reject the message");
      this.met.add(name);
    }
    for (const m of st.sent) this.sent.set(m.ref ?? m.id, { mark: null, e: -1, copy: true });
    this.state(st, q, places);
  }

  /** What an entry says of the messages that left their queues: each was sent before, and is settled once (./form.ts, W6) */
  private says(x: TraceEntry, e: number): void {
    const on = (n: number) => [...this.lanes.values()].some((l) => l.co.some((m) => m.n === n));
    for (const id of x.left?.ids ?? []) { const m = this.sent.get(id)!; if (m.mark) must(!on(m.mark.n), `the message '${id}' is still on its way`); }
    for (const c of x.counted ?? []) {
      const id = this.copyOf(c), m = this.sent.get(id)!, n = (this.counted.get(id) ?? 0) + 1;
      this.counted.set(id, n);
      if (!m.copy) must((this.copies.get(m.mark!.n) ?? 0) >= n, `the network made fewer copies of '${id}'`);
    }
    for (const id of x.settles?.ids ?? []) {
      const m = this.sent.get(id)!, how = x.settles!.how;
      if (!m.mark) continue;
      const was = this.left.get(m.mark.n) ?? [], there = on(m.mark.n);
      // (the word `lost` of a `Nack`: the broker did not take it, and the message comes again as it does after a `Nack` that is taken)
      // (one of an `Ack`: nor did it take that, and the message was over before, so that it would have changed nothing)
      must(how === "taken" ? was.includes("taken") || was.includes("over") : !there && (how === "unknown" || m.answer === "Nack" || was.includes("lost") || was.includes("gone") || ((was.includes("ended") || (m.answer === "Ack" && was.includes("over"))) && !was.includes("taken"))), `the message '${id}' is not ${how === "unknown" ? "off its queue" : how} in the run`);
      if (how === "lost") this.lost.add(m.mark.n);
    }
  }

  private copy() { return { s: this.s, as: new Map(this.as), back: new Map(this.back), lanes: new Map([...this.lanes].map(([k, l]) => [k, { ...l, ci: [...l.ci], co: [...l.co], late: [...l.late] }])), left: new Map(this.left), copies: new Map(this.copies), sent: new Map(this.sent), recs: new Map(this.recs), marks: this.marks, steps: this.steps.length }; }
  /** (a message that was on its way before has the name that the try gave it) */
  private restore(k: ReturnType<Player["copy"]>): void { Object.assign(this, { s: k.s, as: k.as, back: k.back, lanes: k.lanes, left: k.left, copies: k.copies, sent: k.sent, named: new Map([...this.named].filter(([, n]) => n <= k.marks)), recs: k.recs }); this.steps.length = k.steps; }

  /** The same run with takes that `viz run` lists: of several messages that are equal in every part it lists one (docs/design/reorder-takes.md), and which of them it is
   *  nothing but the trace tells. Where the run takes another, it takes the one that is listed, and that other stands for it from then on */
  private listed(): { act: Action; externals: boolean[] }[] {
    if (!this.steps.some((x) => "index" in x.act && x.act.index)) return this.steps;
    const sem = this.sem, first = sem.initial(), out: { act: Action; externals: boolean[] }[] = [];
    if (first.k !== "ok") throw new Error("internal error: no initial state");
    let s: State = { ...first.state, ...(first.state.ik !== undefined ? { ik: this.s.ik } : {}) };
    // each message on its way is a number, in the order that the run has them, and in the one that they have here
    const run = new Map<string, Record<"ci" | "co", number[]>>(), here = new Map<string, Record<"ci" | "co", number[]>>();
    let n = 0;
    for (const x of this.steps) {
      let act = x.act;
      const q = "port" in act ? `${act.port} ${"key" in act ? act.key : ""}` : "", a = run.get(q), b = here.get(q);
      const on = act.type === "deliver" ? "ci" : act.type === "env_receive" ? (act.late_ack === "taken" ? null : "co") : act.type === "lose" || act.type === "dup" ? (act.queue === "to_component" ? "ci" : "co") : null;
      if (on && a && b) {
        const i = (act as { index?: number }).index ?? 0, t = a[on][i], with_ = (k: number): Action => { const { index: _i, ...z } = act as Action & { index?: number }; return (k || z.type === "lose" || z.type === "dup" ? { ...z, index: k } : z) as Action; };
        let k = b[on].indexOf(t);
        if (k) {
          const all = sem.enabled(s, () => []), may = (j: number): boolean => { const z = with_(j) as Action & { index?: number; key?: Value; queue?: string }; return all.some((y) => { const w = y as typeof z; return w.type === z.type && w.port === z.port && w.key === z.key && w.queue === z.queue && (w.index ?? 0) === (z.index ?? 0); }); };
          const i1 = sem.ports.findIndex((p) => p.name === (act as { port: string }).port), ci = sem.kind[i1] === "plain" ? -1 : sem.convIndex(s, i1, sem.kind[i1] === "keyed" ? (act as { key?: Value }).key! : sem.kind[i1] === "inst" ? s.ik : null), qu = ci < 0 ? s[on][i1] : s.cv![i1][ci][on], text = JSON.stringify(qu[k]);
          const j = may(k) ? k : qu.findIndex((m, z) => JSON.stringify(m) === text && may(z));
          if (j >= 0 && j !== k) { [b[on][j], b[on][k]] = [b[on][k], b[on][j]]; k = j; }
        }
        act = with_(k);
        if (act.type !== "dup") { a[on].splice(i, 1); b[on].splice(k, 1); }
      }
      let c = 0;
      const r = sem.step(s, act, () => x.externals[c++]);
      if (r.k !== "ok" && r.k !== "violation") throw new Refused(`${JSON.stringify(act)} is not enabled`);
      s = r.state;
      out.push({ act, externals: x.externals });
      for (const [i, p] of sem.ports.entries()) for (const v of sem.kind[i] === "plain" ? [{ k: null, ci: s.ci[i], co: s.co[i] }] : s.cv![i]) {
        const id = `${p.name} ${sem.kind[i] === "keyed" ? v.k : ""}`;
        if (!run.has(id)) { run.set(id, { ci: [], co: [] }); here.set(id, { ci: [], co: [] }); }
        for (const o of ["ci", "co"] as const) for (let z = run.get(id)![o].length; z < v[o].length; z++) { run.get(id)![o].push(++n); here.get(id)![o].push(n); }
      }
      for (const id of [...run.keys()]) { const [p, k] = id.split(" "), i = sem.ports.findIndex((z) => z.name === p); if (sem.kind[i] !== "plain" && !s.cv![i].some((z) => sem.kind[i] !== "keyed" || String(z.k) === k)) { run.delete(id); here.delete(id); } }
    }
    return out;
  }
  /** The run as `viz run` takes it, and what that says of it */
  private done(): Played {
    const sem = this.sem, steps: RunStep[] = [];
    for (const x of this.listed()) steps.push({ act: shownAct(sem, x.act), externals: x.externals.map((result) => ({ result })) });
    const r: RunResult = run(this.p.service, this.p.impl, { trace: steps, ...(this.start !== undefined ? { start: this.start } : {}) });
    if (r.result === "error") throw new Refused(`viz run refuses the run: ${r.message}`);
    const at = (r.steps?.length ?? 1) - 1;
    const start = (r as { steps?: { start?: string }[] }).steps?.[0]?.start;
    return { steps, ...(start !== undefined ? { start } : {}), replay: r.result === "stopped" || at >= steps.length ? "whole" : { at, kind: r.result === "violation" ? r.kind : r.result, ...(r.result === "violation" && r.property !== undefined ? { property: r.property } : {}) } };
  }
}
const shownAct = (sem: Semantics, a: Action): Action => (a.type !== "env_send" ? a : { ...a, values: a.values.map((v, k) => shown(sem.ports.find((p) => p.name === a.port)!.contract.messages.get(a.msg)!.fields[k].type, v) as Value) });
export { Refused };
