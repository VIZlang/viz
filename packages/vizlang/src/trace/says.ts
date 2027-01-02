// What an entry of a trace says of its steps that hangs on no run (docs/design/item2-proof.md, 3.1 (h)): the names, the keys, the instants, the readings and the reasons that an entry has beside
// what the model has. Each follows from the rest of the trace, so they are compared once, before a run is searched, and a run never makes up for one. What the checker accepts rests on
// this file, as it does on ./form.ts and ./witness.ts.
import { checkValue } from "../check/impl.js";
import { isFinal, isRR, type RComponent, type RType, type Value } from "../lang/typecheck.js";
import { Semantics, type Ded, type Memo, type State } from "../run/step.js";
import type { Code } from "../codes/index.js";
import { canonical, unmodelled, type After, type TraceEntry, type TraceMessage, type TraceStep } from "./form.js";

/** The first step that says something else than the rest of the trace, and what */
export interface Unlike { e: number; s: number; why: { code: Code; text: string; expected?: unknown; found?: unknown } }
class Differs extends Error { constructor(readonly code: Code, text: string, readonly expected: unknown, readonly found: unknown) { super(text); } }
function must(ok: boolean, code: Code, text: string, expected?: unknown, found?: unknown): asserts ok { if (!ok) throw new Differs(code, text, expected, found); }

type Deliver = Extract<TraceStep["act"], { type: "deliver" }>;
const whole = (v: unknown): v is number => Number.isSafeInteger(v);
/** every text in a part of a state */
const textsIn = (x: unknown): string[] => (typeof x === "string" ? [x] : x && typeof x === "object" ? Object.values(x).flatMap(textsIn) : []);
/** Whether a step of the program may ask a function of the host for a value: what an external answers, or what `new` gives */
function asksHost(sem: Semantics, component: RComponent): boolean {
  const has = (x: unknown): boolean => typeof x === "object" && x !== null && ((x as { k?: unknown }).k === "new" || (x instanceof Map ? [...x.values()] : Object.values(x)).some(has));
  return sem.service.externals.size > 0 || has([...component.handlers.values()]);
}
/** Why port `i` has no such message, or null: its name, the number of its values and the type of each */
export function untyped(sem: Semantics, i: number, m: TraceMessage): string | null {
  const p = sem.ports[i], fields = p.contract.messages.get(m.msg)?.fields;
  if (!fields) return `port '${p.name}' has no message '${m.msg}'`;
  if (fields.length !== m.values.length) return `'${m.msg}' has ${fields.length} values, not ${m.values.length}`;
  for (const [k, f] of fields.entries()) try { checkValue(f.type, m.values[k], `'${f.name}'`); } catch (x) { return (x as Error).message; }
  return null;
}

/** What the steps have said up to here, of what a step is then about */
interface Past {
  /** by port whose exchanges the runtime names: the component's state in the one that is open, and its name once the component sent something in it */
  state: string[]; name: (string | null)[];
  /** the names of those that are over */
  over: Set<string>;
  /** by conversation: the message that the component works on, and the last request */
  work: Map<string, TraceMessage>; asked: Map<string, string | undefined>;
}

class Reader {
  private past: Past;
  /** the first reading of each counter, which no entry has: the first value of it that a message brings tells it */
  private readonly zero: (bigint | undefined)[] = [];
  /** the ids of the messages that the component sent, and of its replies to requests */
  private readonly ids = new Set<string>();
  /** those of the steps of a refusal, which the runtime may give again */
  private tried: string[] | null = null;
  /** of the records of `dedup`, each by its conversation and its number: by conversation, that of the last message, which is to be there; by message, its own; all that were ever there, and those that are */
  private readonly last = new Map<string, string>();
  private readonly mine = new Map<string, string>();
  private readonly every = new Set<string>();
  private there = new Set<string>();
  /** the answers of the pure externals that the state holds, each by its name and its arguments, in order */
  private memo = new Map<string, boolean>();
  /** the messages that were taken: by port and id, what each one said */
  private readonly took = new Map<string, string>();
  constructor(private readonly sem: Semantics, private readonly component: RComponent, private readonly ik: Value) {
    this.past = { state: sem.ports.map((p) => p.contract.initial), name: sem.ports.map(() => null), over: new Set(), work: new Map(), asked: new Map() };
  }

  private port(name: string): number { const i = this.sem.ports.findIndex((p) => p.name === name); must(i >= 0, "trace.step", `the service has no port '${name}'`); return i; }
  private place(i: number, key: unknown): string { return this.sem.kind[i] === "keyed" ? `${i} ${JSON.stringify(key)}` : `${i}`; }
  private broker(i: number): boolean { const { broker } = this.sem.service, { name } = this.sem.ports[i]; return !!broker && Object.hasOwn(broker, name) && !!broker[name].redeliver; }
  /** whether the runtime gives each exchange of the port a name: it does where the component requires the port */
  private names(i: number): boolean { return this.sem.kind[i] === "exchange" && !this.sem.ports[i].provided; }
  private fields(i: number, msg: string): RType[] { return (this.sem.ports[i].contract.messages.get(msg)?.fields ?? []).map((f) => f.type); }

  /** the steps of an entry that are kept, and then those of its refusal, of which nothing is */
  entry(x: TraceEntry, at: (s: number) => void): void {
    const kept = x.steps ?? [], { refusal: no } = x;
    for (const [s, st] of kept.entries()) { at(s); this.step(st); this.ports(st); this.records(st); this.memos(st); }
    for (const a of x.answered ?? []) must((a.key !== undefined) === (this.sem.kind[this.port(a.port)] === "keyed"), "trace.step", "a delivery that made no step has a key where there is none to have, or none where there is one");
    for (const [s, st] of (no?.steps ?? []).entries()) { at(kept.length + s); if (st.act.type !== "timer") this.port(st.act.port); }
    for (const st of kept) this.takes(st);
    if (!no) return;
    // (where no step of the model gives the violation, the entry may have less of the step than any other has: 3.2)
    if (unmodelled(no.violation)) { at(kept.length + no.steps.length - 1); this.own(no); return; }
    const was = this.past, { memo } = this;
    this.past = { state: [...was.state], name: [...was.name], over: new Set(was.over), work: new Map(was.work), asked: new Map(was.asked) };
    this.tried = [];
    for (const [s, st] of no.steps.entries()) { at(kept.length + s); this.step(st); this.memo = this.asks(st, s > 0); }
    Object.assign(this, { past: was, memo });
    for (const id of this.tried) this.ids.delete(id);
    this.tried = null;
  }

  private takes({ act, message: m, outcome }: TraceStep, to = this.took): void { if (act.type === "deliver" && outcome === "received" && m?.id !== undefined) to.set(`${act.port} ${m.id}`, canonical({ msg: m.msg, values: m.values, key: act.key })); }
  /** What a refusal says that no step of the model gives, as far as the rest of the trace and the program tell */
  private own({ steps, violation: v }: NonNullable<TraceEntry["refusal"]>): void {
    const st = steps.at(-1)!, m = st.message, { sem } = this;
    if (v.copy !== undefined) {
      const i = this.port((st.act as { port: string }).port), { provided, dedup, name } = sem.ports[i], acts = provided && !dedup && !this.broker(i);
      must(acts, "trace.refusal", `the message is refused as a copy, and on '${name}' a copy is discarded or answered from its record, or a broker sends it`, undefined, v);
      const all = new Map(this.took), here = new Map<string, string>();
      for (const x of steps.slice(0, -1)) this.takes(x, all);
      this.takes({ ...st, outcome: "received" }, here);
      must(m?.id === v.copy && [...here].every(([of, said]) => all.get(of) === said), "trace.refusal", `the message is refused as a copy of '${v.copy}', and the component took no such message before: none of that id on its port, or one with another name, other values or another key, and a sender gives each message an id of its own`, undefined, v);
    }
    if (v.kind === "outside_date_range") {
      const c = sem.clocks, end = c ? c.from + c.span : 0, reply = m && sem.ports[this.port((st.act as { port: string }).port)].contract.requests?.find((r) => r.msg === m.msg);
      must(!!c, "trace.refusal", "the step is refused for the range of the dates, and the program reads no clock of dates", undefined, v);
      must(!c || st.now! < c.from || st.now! + (reply?.within ?? 0) >= end, "trace.refusal", "the step is refused for the range of the dates, and its instant is in it", [c?.from ?? 0, end], st.now ?? null);
    } else if (v.host) must(asksHost(sem, this.component), "trace.refusal", "the step is refused for an error of the host's own, and no step of the program asks the host for a value", undefined, v);
  }

  private step(st: TraceStep): void {
    const { act, message: m } = st, { sem, past } = this, i = act.type === "timer" ? -1 : this.port(act.port), kind = sem.kind[i];
    must(sem.timed === (st.now !== undefined), "trace.time", sem.timed ? "the program has time, and the step has no instant" : "the program has no time, and the step has an instant");
    must((st.lines?.length ?? 0) === sem.lines.length, "trace.time", "the step has not one reading of each timeline", sem.lines.length, st.lines?.length ?? 0);
    must((act.key !== undefined) === (act.type === "timer" ? act.timer.includes(".") : kind === "keyed"), "trace.step", "the act has a key where there is none to have, or none where there is one");
    if (act.type === "deliver") this.values(st, act, i);
    if (m) {
      must(act.type === "deliver" || act.type === "redeliver", "trace.step", "a step that no message starts has one");
      const no = untyped(sem, i, m);
      must(no === null, "trace.message", `no such message comes: ${no}`);
      must(m.id !== undefined || !sem.ports[i].contract.requests, "trace.message", "a request has no id, which its reply names");
      must(this.broker(i) || (m.delivery === undefined && m.enqueued === undefined), "trace.message", `the message has the count of a broker, which '${sem.ports[i].name}' has not`);
      // (the key of a message on any other port, one of the instance's key among them, is a word of its sender that the runtime does not read)
      if (kind === "keyed") must(m.key === act.key, "trace.message", "the message is of another conversation than the step", act.key, m.key ?? null);
      if (this.names(i) && m.key !== undefined && st.outcome !== "discarded") must(past.name[i] === null ? !past.over.has(String(m.key)) : m.key === past.name[i], "trace.message", "the message is of another exchange than the one that is open", past.name[i], m.key);
    }
    const reason = st.outcome === "rejected" ? this.reason(st, i) : undefined;
    must(st.reason === reason, "trace.step", reason ? `the message is rejected for the reason '${reason}' in the model` : `a message that is ${st.outcome} has the reason of one that is rejected`, reason ?? null, st.reason ?? null);
    must((st.outcome === "received" || !st.replies) && (st.outcome === "received" || st.outcome === "replayed" || !st.sent.length), "trace.step", `a step that is ${st.outcome} sends nothing`, [], st.sent);
    if (st.outcome === "violation") return;
    if (m && act.type === "deliver" && (st.outcome === "received" || st.outcome === "replayed")) past.work.set(this.place(i, act.key), m);
    if (m && act.type === "deliver" && st.outcome === "received" && sem.ports[i].contract.requests) past.asked.set(this.place(i, act.key), m.id);
    this.exchanges(st, i);
    this.answers(st);
    this.replies(st);
  }

  /** The instants and the timeline values of a message: how far the act says that each is from the step's own, and whether it is in its window */
  private values(st: TraceStep, act: Deliver, i: number): void {
    const m = st.message!, types = this.fields(i, m.msg), at = (k: RType["k"]): number[] => types.flatMap((t, n) => (t.k === k ? [n] : [])), times = at("time"), lines = at("timeline");
    const by = times.map((n) => (m.values[n] as number) - st.now!);
    must(times.every((n) => whole(m.values[n])), "trace.message", "an instant of the message is no whole number");
    must(act.late ? act.times === undefined : (act.times?.length ?? 0) === by.length && by.every((x, j) => x === act.times![j]), "trace.message", "an instant of the message is not as far from that of the step as the act says", by, act.times ?? null);
    must((act.lines?.length ?? 0) === lines.length, "trace.message", "the act has not one offset for each timeline value of the message", lines.length, act.lines?.length ?? 0);
    for (const [j, n] of lines.entries()) {
      const off = act.lines![j], v = m.values[n], l = this.sem.lines.findIndex((x) => x.name === (types[n] as { name: string }).name);
      must(whole(v) && /^-?\d+$/.test(String(off)) && whole(Number(off)) === (typeof off === "number"), "trace.message", "a timeline value of the message, or how far it is from the reading, is no whole number");
      const zero = BigInt(v) - BigInt(off) - BigInt(st.lines![l]);
      must((this.zero[l] ??= zero) === zero, "trace.message", "a timeline value of the message is not as far from the reading of the step as the act says", String(BigInt(v) - this.zero[l]! - BigInt(st.lines![l])), off);
    }
    must((this.outside(st, i, "time") || this.outside(st, i, "timeline")) === !!act.late, "trace.message", act.late ? "the act says that a value of the message is outside its window, and none is" : "a value of the message is outside its window, and the act does not say so");
  }
  private outside(st: TraceStep, i: number, of: "time" | "timeline"): boolean {
    let j = 0;
    return this.fields(i, st.message!.msg).some((t, n) => {
      if (t.k !== of) return false;
      if (t.k === "time") { const by = (st.message!.values[n] as number) - st.now!, { lo, hi } = t as unknown as { lo: number; hi: number }; return by < lo || by > hi; }
      const by = BigInt((st.act as Deliver).lines![j++]), { win } = t as unknown as { win?: { lo: number; hi: number } };
      return !win || by < BigInt(win.lo) || by > BigInt(win.hi);
    });
  }
  /** Why a message is rejected (W7): a value is outside its window, or else the protocol does not have it there */
  private reason(st: TraceStep, i: number): string {
    const m = st.message!, after = st.after;
    return this.outside(st, i, "timeline") ? "window" : this.outside(st, i, "time") ? "late" : after?.dk && this.sem.ports[i].contract.messages.has(m.msg) && this.sem.outOfWindow(after as unknown as State, i, { m: m.msg, a: m.values }) ? "window" : "protocol";
  }

  /** The key of each message that the step sends: that of its conversation, of the instance, or the name of the exchange, which the first message that the component sends in one gives it */
  private exchanges(st: TraceStep, i: number): void {
    const { sem, past } = this, { act } = st;
    if (act.type === "timeout" && this.names(i)) this.ends(i);
    for (const m of st.sent) {
      const j = this.port(m.port), kind = sem.kind[j];
      if (kind === "keyed") continue; // (it is that of the event, which is compared with the run)
      if (!this.names(j)) { must(m.key === (kind === "inst" ? this.ik : undefined), "trace.step", kind === "inst" ? "the message that the step sends has the key of another instance" : "the message that the step sends has a key, on a port without keys", kind === "inst" ? this.ik : null, m.key ?? null); continue; }
      must(typeof m.key === "string" && (past.name[j] === null ? !past.over.has(m.key) : m.key === past.name[j]), "trace.step", "the message that the step sends is of another exchange than the one that is open", past.name[j], m.key ?? null);
      past.name[j] = m.key;
    }
    for (const ev of st.events) {
      const j = this.port(ev.port), p = sem.ports[j], c = p.contract;
      if (!this.names(j) || ev.dir === "~") continue;
      const dm = `${ev.dir === "!" ? Semantics.peerRecvDir(p) : Semantics.peerSendDir(p)}${ev.msg}`;
      past.state[j] = (act.type === "timeout" && j === i && ev.dir === "?" ? c.initial : c.trans.get(past.state[j])?.get(dm)) ?? c.initial;
    }
    for (const j of sem.ports.keys()) if (this.names(j) && isFinal(sem.ports[j].contract, past.state[j])) { this.ends(j); past.state[j] = sem.ports[j].contract.initial; }
  }
  private ends(j: number): void { const { past } = this; if (past.name[j] !== null) past.over.add(past.name[j]!); past.name[j] = null; }

  /** An answer to a broker says which delivery it is about: the one that the component works on */
  private answers(st: TraceStep): void {
    for (const m of st.sent) {
      must(!!m.copy === (st.outcome === "replayed") && (m.ref !== undefined) === (st.outcome === "replayed"), "trace.step", "a message is sent as a copy of another, and the step is answered from no record, or the reverse", undefined, m);
      const j = this.port(m.port), a = m.answers, of = this.past.work.get(this.place(j, m.key));
      must(!!a === (this.broker(j) && (m.msg === "Ack" || m.msg === "Nack")), "trace.step", "a message says which delivery of a broker it answers and is no answer to one, or the reverse");
      // (an answer before any message is about a first one that nobody names)
      if (a) must(a.id === of?.id && a.enqueued === of?.enqueued && (of && of.delivery === undefined ? whole(a.delivery) && a.delivery > 0 : a.delivery === (of?.delivery ?? 1)), "trace.step", "the answer to the broker is about another delivery than the one that the component has", { ...(of?.id !== undefined ? { id: of.id } : {}), ...(of?.enqueued !== undefined ? { enqueued: of.enqueued } : {}), delivery: of?.delivery ?? 1 }, a);
    }
  }
  /** A reply on a port with request clauses is in the events, and on the record of its request: in no queue */
  private replies(st: TraceStep): void {
    const told = st.events.filter((ev) => { const p = this.sem.ports[this.port(ev.port)]; return ev.dir === "!" && p.provided && isRR(p); }), got = st.replies ?? [];
    must(told.length === got.length && told.every((ev, k) => ev.port === got[k].port && ev.msg === got[k].msg && ev.key === got[k].key), "trace.step", "the replies of the step are not those of its events", told.map(({ port, msg, key }) => ({ port, msg, ...(key !== undefined ? { key } : {}) })), got);
    for (const r of got) must(r.request === this.past.asked.get(this.place(this.port(r.port), r.key)), "trace.step", `the reply '${r.id}' is to another request than the last one`, this.past.asked.get(this.place(this.port(r.port), r.key)) ?? null, r.request);
    for (const id of [...st.sent.map((m) => m.ref ?? m.id), ...got.map((r) => r.id)]) { must(!this.ids.has(id), "trace.step", `the step sends a message with the id '${id}', which another has`, undefined, id); this.ids.add(id); this.tried?.push(id); }
  }

  /** The state after a step has the ports of the service, and the conversations of those that have some */
  private ports({ after }: TraceStep): void {
    const { mv, cv } = after!, n = this.sem.ports.length;
    must(mv.length === n && (cv !== undefined) === this.sem.kind.some((k) => k !== "plain") && (cv?.length ?? n) === n, "trace.state", "the state after the step has other ports than the service, or no conversations where it has some", n, [mv.length, cv?.length ?? null]);
  }

  /** What the state holds of the pure externals once those of the step are asked: one whose answer it has is not asked again. (`tried`: the step comes after another one that was not kept,
   *  whose state no entry has: an answer may be gone by then) */
  private asks(st: TraceStep, tried: boolean): Map<string, boolean> {
    const now = new Map(this.memo);
    for (const c of st.externals) {
      const k = JSON.stringify([c.name, c.args]), had = now.get(k);
      must(c.memo ? had === c.result : had === undefined || tried, "trace.step", `the answer to '${c.name}' is from the record of its answers, and that has none or another, or the reverse`, had ?? null, c);
      if (this.sem.pure.has(c.name)) now.set(k, c.result);
    }
    return now;
  }
  /** The answers of the pure externals after a step: each that the step found or got, in order, but for those that are about a value which is nowhere in the state any more */
  private memos(st: TraceStep): void {
    const { px, ...rest } = st.after!, pure = this.sem.pure, all = [...this.asks(st, false)].map(([k, r]) => ({ k, r, of: JSON.parse(k) as [string, Value[]] }));
    must((px !== undefined) === pure.size > 0, "trace.state", "the state has answers of pure externals, and the program has no such external, or the reverse");
    const here = new Set(textsIn(rest)), left = [...(px ?? [])];
    this.memo = new Map();
    for (const { k, r, of: [n, a] } of all) {
      if (left.length && JSON.stringify([left[0].n, left[0].a]) === k && left[0].r === r) { this.memo.set(k, r); left.shift(); }
      else must(pure.get(n)!.some((j) => a[j] !== null && !here.has(a[j] as string)), "trace.state", "an answer of a pure external is not kept, and what it is about is still in the state", { n, a, r }, null);
    }
    must(!left.length, "trace.state", "the state keeps an answer that no external gave, or has them in another order", null, left[0]);
  }

  /** The records of `dedup` after a step: that of the last message of each conversation is there while the component is in it, until another message comes. One that is gone answers nothing, and does not come back: a broker may send the message of
   *  one again that another took the place of, and the runtime then told a breach when the other came, so no entry after that is read here */
  private records(st: TraceStep): void {
    const { act, message: m } = st, { sem } = this, after = st.after!, dd = after.dd ?? [], name = (r: Ded): string => `${this.place(r.p, r.k)} ${r.id}`;
    must((after.dd !== undefined) === sem.ports.some((p) => p.dedup), "trace.state", "the state has records of 'dedup', and no port has that, or the reverse");
    for (const r of dd) must(this.there.has(name(r)) || !this.every.has(name(r)), "trace.state", "a record of 'dedup' that was gone is there again", undefined, r);
    const i = act.type === "deliver" ? this.port(act.port) : -1;
    let own: Ded | undefined;
    if (i >= 0 && sem.ports[i].dedup) {
      const q = this.place(i, (act as Deliver).key), of = `${q} ${m!.id}`;
      // (a message that is rejected within a conversation has one too)
      own = m!.id !== undefined && st.outcome !== "replayed" ? dd.find((r) => this.place(r.p, r.k) === q && !this.every.has(name(r))) : undefined;
      // (of a request, and of a message that a broker may give again, the runtime keeps what answered it apart)
      if (st.outcome === "replayed") must(isRR(sem.ports[i]) || this.broker(i) || this.there.has(this.mine.get(of) ?? ""), "trace.step", `the message '${m!.id}' is answered from a record that is not there`);
      else this.last.delete(q);
      if (own) { this.every.add(name(own)); this.mine.set(of, name(own)); this.last.set(q, name(own)); }
      must(!!own || m!.id === undefined || st.outcome !== "received" || !this.open(after, q), "trace.state", `the state has no record of the message '${m!.id}', which the step took`);
    }
    must(dd.every((r) => this.every.has(name(r))), "trace.state", "a record of 'dedup' is of a message that no step took");
    this.there = new Set(dd.map(name));
    for (const [q, x] of this.last) if (!this.open(after, q)) this.last.delete(q); else must(this.there.has(x), "trace.state", "the record of the last message of a conversation is gone, and the component is still in it");
  }
  /** whether the component is in the conversation: on a port without any it always is */
  private open(s: After, q: string): boolean {
    const [i, ...key] = q.split(" "), n = Number(i), k = key.join(" ");
    return this.sem.kind[n] === "plain" || s.cv![n].some((c) => this.sem.kind[n] !== "keyed" || JSON.stringify(c.k) === k);
  }
}

/** The first step of the first `n` entries that says something else than the rest of the trace, or null. `ik`: the key of the instance */
export function unlike(sem: Semantics, component: RComponent, entries: readonly TraceEntry[], n: number, ik: Value): Unlike | null {
  let e = 0, s = 0;
  const r = new Reader(sem, component, ik);
  try { for (; e < n; e++) r.entry(entries[e], (k) => { s = k; }); } catch (x) {
    if (!(x instanceof Differs)) throw x;
    return { e, s, why: { code: x.code, text: x.message, ...(x.expected !== undefined ? { expected: x.expected } : {}), ...(x.found !== undefined ? { found: x.found } : {}) } };
  }
  return null;
}
