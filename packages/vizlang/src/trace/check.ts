// The search of the trace checker (docs/design/item2-proof.md, section 3): the runs of the model that explain the trace
// of one instance, entry by entry. The component's part of the state is the one that the trace gives, each step of it made
// again by the step function and compared with its entry; of each conversation, the set of what its peer and the network
// may have done is kept (./sets.ts). It ends with a run that explains every entry, written as a script, which ./witness.ts
// plays and compares on its own; or with the first entry that no run explains.
import { AnswerStop, Semantics, opaqueIn, type Action, type Conv, type Ded, type Event, type Memo, type Msg, type State, type StepResult } from "../run/step.js";
import { isRR, type RType, type Value } from "../lang/typecheck.js";
import type { TraceState } from "./index.js";
import type { After, TraceAct, TraceEntry, TraceMessage, TraceSent, TraceStep } from "./form.js";
import { countedIn, sameText, unmodelled, violationText } from "./form.js";
import { untyped } from "./says.js";
import { Cfgs, Sets, TooMany, covers, itself, normal, placeId, type Ask, type Cfg, type Fate, type Hidden, type Item, type Place } from "./sets.js";

/** Why no run explains an entry */
export interface Why {
  code: "trace.step" | "trace.state" | "trace.message" | "trace.settlement" | "trace.copies" | "trace.faults" | "trace.time" | "trace.refusal";
  text: string;
  /** what the model does where the entry says something else */
  expected?: unknown; found?: unknown;
  /** the conversation that it is of */
  at?: Place;
}
/** Why what follows an entry is not checked: the assumptions of the proof are broken there, or the run ends at a violation */
export interface End { e: number; why: "breach" | "dead_letter" | "late_response"; texts: string[] }
/** What a run does in one conversation, in order, and the step that has the values of each message that its peer sent */
export interface Script { at: Place; items: Item[]; values: Map<Item, { e: number; s: number }> }
export type Found =
  /** the run explains the entries before `n`, and the first `s` steps of that one; `tries`: for an entry of a refusal, what goes on from there to the violation */
  | { k: "explained"; n: number; s: number; end?: End; scripts: Script[]; tries: Map<number, Script[]> }
  | { k: "rejected"; e: number; s: number; why: Why; last: { at: Place; states: Cfg[] }[] }
  | { k: "limit"; e: number; moves?: true };

/** Whether two values of the model's form are equal; `bind`: whether the first, a name that `new` gave in this step and the entry does not say, may be the second */
export function same(a: unknown, b: unknown, bind?: (a: string, b: unknown) => boolean): boolean {
  if (a === b) return true;
  if (typeof a === "string") return !!bind && a.startsWith("#?") && bind(a, b);
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, k) => same(x, (b as unknown[])[k], bind));
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const ks = Object.keys(x).filter((k) => x[k] !== undefined);
  return ks.length === Object.keys(y).filter((k) => y[k] !== undefined).length && ks.every((k) => same(x[k], y[k], bind));
}
const renamed = (x: unknown, as: Map<string, string>): unknown =>
  typeof x === "string" ? as.get(x) ?? x : Array.isArray(x) ? x.map((y) => renamed(y, as)) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, renamed(y, as)])) : x;

/** A map that may be tried on: what is set in the try is not in the map below */
class Layer<V> {
  private readonly m = new Map<string, V>();
  constructor(private readonly below?: Layer<V>) {}
  get(k: string): V | undefined { return this.m.has(k) ? this.m.get(k) : this.below?.get(k); }
  set(k: string, v: V): void { this.m.set(k, v); }
  /** the names set here, and not below */
  own(): string[] { return [...this.m.keys()]; }
}

/** A point of the trace: what the component is, and what its peers may be */
interface World {
  K: State;
  X: Layer<Cfg[]>;
  /** the least that each conversation uses of what is shared, where there is a choice or a cost */
  costs: Map<string, number[][]>;
  /** it is a try, of which nothing is kept: the conversations that it is about, each with the configurations that it began from; and the messages that it took, and sent */
  tried?: Map<Place, Cfg[]>; took?: Set<string>; gave?: Set<string>;
}
class Rejected extends Error { constructor(readonly why: Why, readonly seen: { at: Place; states: Cfg[] }[] = []) { super(why.text); } }
class Ended extends Error { constructor(readonly end: End) { super(end.why); } }

interface Sent { at: Place; e: number; copy: boolean; msg: string }

export interface SearchOptions {
  /** the most configurations of one conversation, or ways to share the budgets */
  limit: number;
  /** whether the trace to come chooses what is tried */
  guided: boolean;
  /** whether, on a port where an opening may find less room later, each conversation that is still to come may begin at each place of the port, and not only where a step is of it (3.2, Lemma D) */
  early?: true;
}

export class Search {
  private readonly sets: Sets;
  private readonly sem: Semantics;
  private readonly places = new Map<string, Place>();
  /** the number of the tag of each message that the trace names */
  private readonly tags = new Map<string, string>();
  /** the names of the answers that were given again from a record */
  private readonly replays = new Set<string>();
  /** the messages that the component sent, by tag; where each is settled, and where its copies are counted for the last time */
  private readonly sent = new Map<string, Sent>();
  private readonly settledAt = new Map<string, { e: number; how: string }>();
  private readonly countedAt = new Map<string, number>();
  private readonly counts = new Map<string, number>();
  /** the name of a message that an entry counts a copy of */
  private readonly copyOf: ReturnType<typeof countedIn>;
  /** by conversation: the messages it is to take, in order; the ids of those it took; the replies of each */
  private readonly ahead = new Map<string, { e: number; s: number; msg: string; copy: boolean }[]>();
  private readonly seen = new Map<string, Set<string>>();
  /** by conversation: the ids of the messages that came and that it did not take, which the run may have or not */
  private readonly came = new Map<string, Set<string>>();
  /** what each message of a peer is, by conversation and name; and the reverse */
  private readonly words = new Map<string, string>();
  private readonly named = new Map<string, string>();
  /** where the trace has a message for the last time */
  private readonly lastOf = new Map<string, number>();
  private readonly records = new Map<string, TraceSent[]>();
  private readonly dedups = new Map<string, string>();
  /** of a message that a broker keeps, the `Ack` of a later step that its record may have (rule 12), where the entry of that step does not show the record */
  private readonly acks = new Map<string, TraceSent>();
  /** by opaque value: the messages that had it */
  private readonly holders = new Map<string, Set<string>>();
  /** the keys used (`key fresh`), by port, and the values that `new` made, each with its number */
  private readonly used: Set<Value>[];
  private readonly made = new Map<Value, number>();
  private news = 0;
  private turns = 0;
  /** the values that `new` gives in the step being made */
  private gives: Value[] = [];
  /** what each shared thing allows, and the conversations that may be in the way of an opening, by port */
  private readonly budget: number[];
  private readonly inWay: Set<string>[];
  /** the openings that others may be in the way of, each by its number in `budget`, with the conversations that it is about; and the numbers that are free again */
  private readonly rooms = new Map<number, string[]>();
  private readonly free: number[] = [];
  /** the conversations that may have used something of a budget by now (and those that a try found to) */
  private readonly spenders = new Set<string>();
  private began = false;
  /** those of them that the tries of refusals need, each with the budget that the run itself has of it, if any */
  private readonly kept = new Map<number, number>();
  /** what is checked: the entries before the first breach */
  readonly n: number;

  /** `make`: the step function of the program, and that of its contracts alone, without properties and goals: of what a peer does, nothing is observed */
  constructor(make: (fresh: (type: string, n: number) => Value, quiet?: true) => Semantics, private readonly entries: TraceEntry[], readonly o: SearchOptions) {
    this.sem = make((_type, n) => this.gives[n] ?? `#?${n}`);
    this.sets = new Sets(this.sem, make(() => null, true), o.limit);
    this.used = this.sem.ports.map(() => new Set());
    this.inWay = this.sem.ports.map(() => new Set());
    this.budget = this.sem.faults.map((f) => (f.n === "any" ? Infinity : f.n));
    const at = entries.findIndex((e) => e.breach?.length);
    this.n = at < 0 ? entries.length : at;
    this.copyOf = countedIn(entries);
    this.read();
  }

  /** whether there is a port for which `early` is of use */
  get early(): boolean { return this.sem.ports.some((_p, i) => this.sets.early(i)); }
  /** What the trace to come says of each message: only what the sets must keep for it, and where to look first */
  private read(): void {
    const ids = new Set<string>();
    for (const x of this.entries) for (const st of [...(x.steps ?? []), ...(x.refusal?.steps ?? [])]) for (const m of st.sent) if (m.copy && m.ref !== undefined) this.replays.add(`out ${m.ref}`);
    for (let e = 0; e < this.n; e++) {
      const x = this.entries[e];
      for (const id of x.settles?.ids ?? []) { this.settledAt.set(this.outTag(id), { e, how: x.settles!.how }); }
      for (const c of x.counted ?? []) this.countedAt.set(this.outTag(this.copyOf(c)), e);
      for (const [s, st] of [...(x.steps ?? []), ...(x.refusal?.steps ?? [])].entries()) {
        if (!st.message || (st.act.type !== "deliver" && st.act.type !== "redeliver")) continue;
        const i = this.sem.ports.findIndex((p) => p.name === (st.act as { port: string }).port);
        if (i < 0) continue;
        const q = this.place(i, st.act.key ?? st.message.key), k = `${q.id} ${st.message.id}`, copy = st.message.id === undefined || ids.has(k);
        this.lastOf.set(k, e);
        into(this.ahead, q.id, [] as { e: number; s: number; msg: string; copy: boolean }[]).push({ e, s, msg: st.message.msg, copy });
        if (st.outcome !== "rejected" && st.outcome !== "violation") ids.add(k);
      }
    }
  }

  private tag(name: string): string { let t = this.tags.get(name); if (!t) this.tags.set(name, (t = `${this.replays.has(name) ? "+" : "="}${this.tags.size}`)); return t; }
  private outTag(id: string): string { return this.tag(`out ${id}`); }
  /** (an instant or a timeline value is chosen where the message arrives, so a copy may have another) */
  private inTag(q: Place, m: TraceMessage): string {
    const fs = this.sem.ports[q.i].contract.messages.get(m.msg)?.fields ?? [];
    return this.tag(`in ${q.id} ${m.id ?? ""} ${m.msg} ${JSON.stringify(m.values.filter((_v, k) => fs[k]?.type.k !== "time" && fs[k]?.type.k !== "timeline"))}`);
  }
  private place(i: number, key: Value | undefined): Place {
    const kind = this.sem.kind[i], k = kind === "keyed" ? key ?? null : kind === "inst" ? this.ik : null, id = placeId(i, k);
    let q = this.places.get(id);
    if (!q) this.places.set(id, (q = { id, i, k }));
    return q;
  }
  private ik: Value = null;
  private port(name: string): number {
    const i = this.sem.ports.findIndex((p) => p.name === name);
    if (i < 0) throw new Rejected({ code: "trace.step", text: `the service has no port '${name}'` });
    return i;
  }

  run(key: Value): Found {
    const first = this.sem.initial({ key });
    if (first.k !== "ok") throw new Error("internal error: no initial state");
    this.ik = first.state.ik ?? null;
    const w: World = { K: this.sets.bare(first.state), X: new Layer(), costs: new Map() };
    let e = 0, s = 0;
    try {
      for (; e < this.n; e++) {
        const x = this.entries[e], steps = x.steps ?? [];
        for (s = 0; s < steps.length; s++) this.step(w, e, s, steps[s]);
        for (const a of x.answered ?? []) if (a.id !== undefined) into(this.came, this.place(this.port(a.port), a.key).id, new Set()).add(a.id);
        if (x.refusal && !unmodelled(x.refusal.violation)) this.refusal(w, e, x.refusal);
        this.constraints(w, e, this.end(e), x);
        this.fade(w, e);
        this.settle(w);
      }
    } catch (r) {
      if (r instanceof Rejected) return { k: "rejected", e, s, why: r.why, last: r.seen };
      if (r instanceof TooMany) return { k: "limit", e, ...(r.moves ? { moves: true as const } : {}) };
      if (r instanceof Ended) return { k: "explained", n: e, s, end: r.end, ...this.chosen(w) };
      throw r;
    }
    const b = this.entries[this.n]?.breach;
    return { k: "explained", n: this.n, s: 0, ...(b ? { end: { e: this.n, why: "breach", texts: b.flatMap((y) => y.breach) } } : {}), ...this.chosen(w) };
  }
  /** the place after the steps of entry `e`, those that it tried too */
  private end(e: number): number { const x = this.entries[e]; return (x.steps?.length ?? 0) + (x.refusal?.steps.length ?? 0); }

  // ---- the sets

  private of(w: World, q: Place): Cfg[] {
    let X = w.X.get(q.id);
    if (!X) w.X.set(q.id, (X = [this.sets.first(q)]));
    if (w.tried && !w.tried.has(q)) {
      w.tried.set(q, X);
      w.X.set(q.id, (X = X.map((y, root) => normal({ ...y, root, from: null, items: [], binds: undefined, tried: undefined }))));
    }
    return X;
  }
  /** the other conversations of the port of `q` that the component is in */
  private others(w: World, q: Place): number { return this.sem.kind[q.i] === "keyed" ? w.K.cv![q.i].filter((c) => c.o === 1 && c.k !== q.k).length : 0; }
  private asks(w: World, q: Place, e: number, s: number): Ask {
    const end = this.end(e);
    const ask: Ask = {
      e, s, turn: ++this.turns, others: this.others(w, q), news: this.news, used: this.used[q.i].has(q.k),
      settled: (t) => { const at = this.settledAt.get(t); return !!at && at.e >= e; },
      counted: (t) => { const at = this.countedAt.get(t); return at !== undefined && at >= e; },
      held: (t) => s < end && (this.sent.get(t)?.e === e || !!w.gave?.has(t)),
    };
    if (this.o.guided) ask.worth = this.worth(q, e, s);
    return ask;
  }
  /** the first of `all` from step `s` of entry `e` on */
  private onward(all: readonly { e: number; s: number }[], e: number, s: number): number {
    let from = 0;
    for (let to = all.length; from < to;) { const at = (from + to) >> 1, d = all[at]; if (d.e > e || (d.e === e && d.s >= s)) to = at; else from = at + 1; }
    return from;
  }
  /** What the trace to come gives a reason for */
  private worth(q: Place, e: number, s: number): Ask["worth"] {
    const all = this.ahead.get(q.id) ?? [], from = this.onward(all, e, s), next = all.slice(from, from + this.sem.ports[q.i].contract.queue + 2);
    const names = next.filter((d) => !d.copy).map((d) => d.msg), copies = next.some((d) => d.copy), bk = this.sets.broker(q.i);
    return (y, a) => {
      if (a.type === "env_send") return names.filter((m) => m === a.msg).length > (y.c?.ci ?? []).filter((m) => m.m === a.msg && !m.d && (m.a[0] as string)[0] === "?").length;
      // (that the time of an answer ends, rule 9 of the broker, costs nothing, and no entry says it)
      if (a.type === "lose") return a.queue === "from_component" && ((bk && !!y.c!.co[a.index].l) || (this.settledAt.get(y.c!.co[a.index].a[0] as string)?.how ?? "taken") !== "taken");
      if (a.type === "dup") return a.queue === "to_component" ? copies : this.countedAt.has(y.c!.co[a.index].a[0] as string);
      if (a.type === "resend") return copies;
      if (a.type === "env_receive" && !bk) return this.settledAt.get(y.c!.co[a.index ?? 0].a[0] as string)?.how !== "lost";
      return true;
    };
  }

  /** What `q` may be in at step `s` of entry `e`. Where its opening needs room that others may have, what those may be in is
   *  worked out there too, and each way is noted as one that takes the room */
  private closed(w: World, q: Place, e: number, s: number): Cfg[] {
    const ask = this.asks(w, q, e, s);
    if (this.sem.kind[q.i] === "keyed" && !w.K.cv![q.i].some((c) => c.o === 1 && c.k === q.k)) {
      const bk = this.sets.broker(q.i), free = this.sem.max(q.i) - (bk ? 1 : 0) - ask.others, near = [...this.inWay[q.i]].filter((id) => id !== q.id);
      // (on a port of a broker a message of `q` itself that waits may take a place beside them)
      if (free >= 0 && near.length && near.length + (bk ? 1 : 0) > free) {
        const r = this.free.pop() ?? this.budget.length;
        this.budget[r] = near.length;
        this.rooms.set(r, [q.id, ...near]);
        ask.opens = { r, n: near.length - free };
        for (const id of near) {
          const p = this.places.get(id)!;
          this.put(w, p, this.sets.closure(p, this.of(w, p), { ...this.asks(w, p, e, s), shut: true }).map((y) => (this.sets.inWay(p.i, y) ? { ...y, use: withUse(y.use, r, 1), from: y, items: [], binds: undefined, tried: undefined } : y)));
        }
      }
    }
    // (the others make room first)
    ask.turn = ++this.turns;
    return this.sets.closure(q, this.of(w, q), ask);
  }
  private put(w: World, q: Place, ys: Cfg[]): void {
    const set = new Cfgs();
    for (const y of ys) set.add(y);
    const X = set.list();
    w.X.set(q.id, X);
    if (this.sem.kind[q.i] === "keyed") if (X.some((y) => this.sets.inWay(q.i, y))) this.inWay[q.i].add(q.id); else this.inWay[q.i].delete(q.id);
    this.costsOf(w, q.id);
  }
  private costsOf(w: World, id: string): void {
    const X = w.X.get(id)!, min = least(X.map((y) => y.use), this.budget);
    if (X.some((y) => y.use.some((n, r) => n && this.budget[r] !== Infinity))) this.spenders.add(id); else if (!w.tried) this.spenders.delete(id);
    if (min.length === 1 && !min[0].some((n) => n)) w.costs.delete(id); else w.costs.set(id, min);
  }

  /** Whether the conversations can share what there is: each has a configuration, and together they use no more. The ways that no choice of
   *  the others leaves room for are left out, and a room that all ways leave is forgotten */
  private share(w: World): boolean {
    for (const [r, ids] of this.rooms) {
      const use = (y: Cfg) => y.use[r] ?? 0, low = ids.map((id) => w.X.get(id)!.reduce((n, y) => Math.min(n, use(y)), Infinity)), sum = low.reduce((a, b) => a + b, 0);
      let high = 0;
      for (const [k, id] of ids.entries()) {
        const X = w.X.get(id)!, ok = X.filter((y) => use(y) - low[k] + sum <= this.budget[r]);
        if (!ok.length) return false;
        if (ok.length < X.length) { w.X.set(id, ok); this.costsOf(w, id); }
        high += most(ok, use);
      }
      // (what a try leaves is not what the run leaves)
      // (what the run itself has used by now of a budget is as much as the try did: the budget says the same)
      const of = this.kept.get(r) ?? r, gone = of !== r && ids.every((id) => w.X.get(id)!.every((y) => (y.use[r] ?? 0) <= (y.use[of] ?? 0)));
      if ((high > this.budget[r] && !gone) || w.tried) continue;
      this.forget(w, r);
    }
    return !w.costs.size || this.ways(w, [...w.costs.keys()]).length > 0;
  }
  /** A message that the trace has here for the last time needs no name where it still is: no step is of it any more, and it differs in nothing from another such one (small sets
   *  keep the names, which a rejection tells) */
  private fade(w: World, e: number): void {
    const x = this.entries[e];
    for (const { act, message: m } of [...(x.steps ?? []), ...(x.refusal?.steps ?? [])]) {
      if (act.type === "timer" || m?.id === undefined) continue;
      const q = this.place(this.port(act.port), act.key), X = w.X.get(q.id);
      if (this.lastOf.get(`${q.id} ${m.id}`) !== e || !X || X.length < NAMED) continue;
      const t = this.inTag(q, m);
      this.put(w, q, X.map((y) => (y.c && [...y.c.ci, y.c.last, y.c.rd].some((z) => z?.a[0] === t) ? normal({ ...y, c: named(y.c, t, GONE) }) : y)));
    }
  }
  /** What the openings that are over still tell. What a configuration used of them is what it will have used, whatever comes, and so for the others: so of two that are equal in all
   *  the rest, one is left out where every way of the others that it goes with goes with the other one too; and a room is forgotten where a way that has too much of it
   *  has too much of another (3.2, Lemma O). Without this, each opening would double what there is */
  private settle(w: World): void {
    if (this.rooms.size < 2) return;
    const R = [...this.rooms.keys()], ids = [...new Set([...this.rooms.values()].flat())], text = (u: number[]) => u.join(), of = (y: Cfg): number[] => R.map((r) => y.use[r] ?? 0);
    const all = (id: string): number[][] => [...new Map(w.X.get(id)!.map((y) => { const u = of(y); return [text(u), u]; })).values()];
    /** what these use together, in each way */
    const sums = (some: string[]): number[][] | null => {
      let V = [R.map(() => 0)];
      for (const id of some) {
        const next = new Map<string, number[]>();
        for (const v of V) for (const u of all(id)) { const x = plus(v, u); next.set(text(x), x); }
        if (next.size > SUMS) return null;
        V = [...next.values()];
      }
      return V;
    };
    const room = R.map((r) => this.budget[r]), fits = (u: number[], v: number[]): boolean => u.every((n, k) => n + v[k] <= room[k]);
    for (const id of ids) {
      const X = w.X.get(id)!, V = sums(ids.filter((x) => x !== id));
      if (!V || X.length < 2) continue;
      const goes = new Map(all(id).map((u) => [text(u), V.map((v) => fits(u, v))])), by = new Map<string, { y: Cfg; goes: boolean[] }[]>();
      let n = 0;
      for (const y of X) {
        const g = goes.get(text(of(y)))!, had = into(by, y.key, []);
        const as = (a: { y: Cfg; goes: boolean[] }, b: { y: Cfg; goes: boolean[] }) => covers(a.y, b.y, this.sem.faults.length) && b.goes.every((ok, k) => !ok || a.goes[k]), me = { y, goes: g };
        if (had.some((x) => as(x, me))) continue;
        for (let k = had.length - 1; k >= 0; k--) if (as(me, had[k])) { had.splice(k, 1); n--; }
        had.push(me);
        n++;
      }
      if (n === X.length) continue;
      w.X.set(id, [...by.values()].flat().map((x) => x.y));
      this.costsOf(w, id);
    }
    const V = sums(ids);
    if (!V) return;
    const over = V.map((v) => new Set(R.filter((_r, k) => v[k] > room[k]))), gone = R.filter((r) => { if (over.some((x) => x.size === 1 && x.has(r))) return false; for (const x of over) x.delete(r); return true; });
    for (const r of gone) this.forget(w, r);
  }
  /** Nothing hangs on the room `r` any more */
  private forget(w: World, r: number): void {
    for (const id of this.rooms.get(r)!) { for (const y of w.X.get(id)!) if (r < y.use.length) y.use[r] = 0; this.costsOf(w, id); }
    this.rooms.delete(r);
    this.kept.delete(r);
    this.free.push(r);
  }
  /** the ways to share, each as what it uses in all and the choice of each conversation */
  private ways(w: World, ids: string[]): { use: number[]; pick: number[][] }[] {
    let ways: { use: number[]; pick: number[][] }[] = [{ use: [], pick: [] }];
    for (const id of ids) {
      const next: typeof ways = [];
      for (const x of ways) for (const v of w.costs.get(id)!) {
        const use = plus(x.use, v);
        if (use.some((n, r) => n > this.budget[r]) || next.some((y) => below(y.use, use))) continue;
        next.push({ use, pick: [...x.pick, v] });
        if (next.length > this.o.limit) throw new TooMany();
      }
      ways = next;
    }
    return ways;
  }

  // ---- a step

  /** the moves back of the timelines beyond one for each reading: the run has an action for each, and two readings alone may ask for any number of them */
  private moved = 0;
  /** Time passes to the step's instant, and each counter moves to its reading */
  private time(w: World, e: number, st: TraceStep): void {
    const { sem } = this, no = (text: string, expected?: unknown, found?: unknown): never => { throw new Rejected({ code: "trace.time", text, ...(expected !== undefined ? { expected } : {}), ...(found !== undefined ? { found } : {}) }); };
    let K = w.K;
    if (sem.timed) {
      if (st.now === undefined) no("the program has time, and the step has no instant");
      const now = st.now!;
      if (!this.began) K = { ...K, now };
      if (now < K.now!) no(`the instant of the step is ${K.now! - now} ms before the one of the step before it`, K.now, now);
      for (const x of sem.invariants(K)) if (!x.tick && now - x.h > x.b) no(`time passed beyond the deadline of ${x.what}: it fires ${x.b} ms after its instant at the latest`, x.h + x.b, now);
      const late = sem.alarms(K).filter((x) => now - x.h > x.b);
      if (late.length) throw new Ended({ e, why: "late_response", texts: late.map((x) => x.property) });
      K = { ...K, now, ...(K.dk ? { dk: structuredClone(K.dk) } : {}) };
      if (!sem.syncDates(K)) no("the instant of the step is outside the ranges of the dates of the program");
    }
    if (K.tl && st.lines) {
      const h = [...K.tl.h], r = [...K.tl.r];
      if (st.lines.length !== h.length) no(`the step has ${st.lines.length} readings, and the program has ${h.length} timelines`);
      st.lines.forEach((to, k) => {
        const back = h[k] - to, l = sem.lines[k];
        if (back > 0) { const moves = Math.ceil(back / l.R); if (moves > r[k]) no(`${l.name} moved back by ${back}, and has ${r[k]} moves back of ${l.R} left`, h[k], to); r[k] -= moves; if ((this.moved += moves - 1) > this.o.limit) throw new TooMany(true); }
        h[k] = to;
      });
      K = { ...K, tl: { ...K.tl, h, r } };
    }
    this.began = true;
    w.K = K;
  }

  /** Makes the action on `S` with what the entry says the step was given: what came of it, or what it asked that the entry does not answer */
  private make(S: State, act: Action, st: TraceStep, bind: (a: string, b: unknown) => boolean): StepResult | { k: "asks"; text: string; expected: unknown; found: unknown } {
    const answers = st.externals.filter((c) => !c.memo);
    let n = 0;
    try {
      return this.sem.step(S, act, (name, args) => {
        const c = answers[n++];
        if (!c || c.name !== name || !same(args, c.args, bind) || typeof c.result !== "boolean") throw new AnswerStop({ text: c ? "the handler asks another question than the entry answers" : "the handler asks a question that the entry does not answer", expected: { name, args }, found: c ?? null });
        return c.result;
      });
    } catch (x) {
      if (x instanceof AnswerStop) return { k: "asks", ...(x.cause as { text: string; expected: unknown; found: unknown }) };
      if (x instanceof TypeError || x instanceof RangeError || /^internal error/.test((x as Error).message)) throw x;
      return { k: "disabled", why: (x as Error).message };
    }
  }

  /** Where the result of a step is not what its entry says, or null; `bind`, for the values that `new` gave */
  private differs(r: StepResult, st: TraceStep, bind: (a: string, b: unknown) => boolean): Why | null {
    const no = (text: string, expected: unknown, found: unknown): Why => ({ code: "trace.step", text, expected, found });
    if (r.k === "violation") return no("the step is a violation in the model, and the entry says that it was made", violationOf(r), st.outcome);
    if (r.k !== "ok") return no("the step is not enabled in the model", r.k === "disabled" ? r.why : r.k, st.outcome);
    const outcome = r.outcome ?? (st.act.type === "redeliver" ? "dead_letter" : "received");
    if (outcome !== st.outcome) return no(`the message is ${outcome} in the model`, outcome, st.outcome);
    if (!same(r.events, st.events, bind)) return no("the events are others in the model", r.events, st.events);
    if (!same(r.calls ?? [], st.externals, bind)) return no("the calls of externals are others in the model", r.calls ?? [], st.externals);
    // (the key that the runtime gives to a message of a port without keys names its queue there: the model has none)
    const keyed = (port: string) => this.sem.kind[this.port(port)] === "keyed";
    const sends = r.events.filter((ev) => ev.dir === "!" && !this.inEvents(ev.port)).map((ev) => ({ port: ev.port, ...(ev.key !== undefined ? { key: ev.key } : {}), msg: ev.msg, values: ev.values }));
    const sent = st.sent.map((m) => ({ port: m.port, ...(m.key !== undefined && keyed(m.port) ? { key: m.key } : {}), msg: m.msg, values: m.values }));
    if (!same(sends, sent, bind)) return no("the messages sent are others in the model", sends, sent);
    return null;
  }
  /** a reply on a port with request clauses is taken where it is sent: no queue holds it */
  private inEvents(port: string): boolean { const p = this.sem.ports[this.port(port)]; return p.provided && isRR(p); }

  /** Where the component's part of `K` is not the one that the entry has after the step, or null. The records of `dedup` and the memo may be fewer in
   *  the model (3.1), so each is compared one way */
  private stateDiffers(K: State, after: After, st: TraceStep, bind: (a: string, b: unknown) => boolean): Why | null {
    const no = (what: string, expected: unknown, found: unknown): Why => ({ code: "trace.state", text: `after the step, ${what} is another in the model`, expected, found });
    const { v, mv, cv } = after;
    if (Object.keys(v).sort().join() !== Object.keys(K.v).sort().join()) return no("the list of the variables", Object.keys(K.v), Object.keys(v));
    for (const k of new Set([...Object.keys(K.v), ...Object.keys(v)])) if (!same(K.v[k] ?? null, v[k] ?? null, bind)) return no(`the variable '${k}'`, K.v[k] ?? null, v[k] ?? null);
    if (mv.length !== K.mv.length || cv?.length !== K.cv?.length) return no("the number of ports", [K.mv.length, K.cv?.length ?? null], [mv.length, cv?.length ?? null]);
    for (const [i, p] of this.sem.ports.entries()) {
      // (the state of a port with conversations is that of each of them, and `mv` has its first one)
      if (mv[i] !== K.mv[i]) return no(`the state of port '${p.name}'`, K.mv[i], mv[i] ?? null);
      if (!K.cv) continue;
      const by = (cs: NonNullable<After["cv"]>[number]) => cs.map(({ k, o, mv, te }) => ({ k, ...(o !== 1 ? { o } : {}), state: mv, ...(te !== undefined && te !== null ? { since: te } : {}) }));
      const mine = by(K.cv[i].filter((c) => c.o === 1)), got = by(cv![i]);
      if (mine.length !== got.length || !mine.every((c) => got.some((d) => same(c, d, bind)))) return no(`the conversations of port '${p.name}'`, mine, got);
    }
    for (const [name, what] of [["ik", "the instance's key"], ["now", "the instant"], ["tm", "the timers"], ["dk", "today's date"], ["tl", "the timelines"], ["mon", "the monitors of the properties"], ["tc", "the instants of the timed properties"], ["goal", "the progress of the goals"]] as const) {
      if (!same(K[name], after[name], bind)) return no(what, K[name] ?? null, after[name] ?? null);
    }
    return this.recordsDiffer(after.dd ?? [], st);
  }
  /** The records of `dedup` in the state after a step: the replies of each are those of the step that took its message, and, where a broker sends again, the
   *  `Ack` of a later step after them (rule 12). (A number is the message's name in the runtime: it is that of the message that the step took where it is first seen) */
  private recordsDiffer(dd: Ded[], st: TraceStep): Why | null {
    const state = (text: string, found: unknown): Why => ({ code: "trace.state", text: `after the step, ${text}`, expected: null, found }), numbers = new Set<string>();
    for (const r of dd) {
      const q = this.place(r.p, r.k ?? undefined), name = `${q.id} ${r.id}`;
      let id = this.dedups.get(name);
      if (q.k !== (r.k ?? null)) return state("a record of 'dedup' is of another conversation than any of its port", r);
      if (numbers.has(name)) return state(`the record of '${id}' is there twice`, r);
      numbers.add(name);
      if (id === undefined) {
        // (it is that of the message of this step: ./says.ts)
        this.dedups.set(name, (id = st.message!.id!));
      }
      const want = [...(this.records.get(`${q.id} ${id}`) ?? [])], ack = this.sets.broker(q.i) && r.r.length === want.length + 1 && st.outcome !== "replayed" && !(id === st.message?.id && st.act.type === "deliver" && this.place(this.port(st.act.port), st.act.key) === q) ? st.sent.find((x) => x.msg === "Ack" && this.place(this.port(x.port), x.key) === q) : undefined;
      if (ack) this.records.set(`${q.id} ${id}`, [...want, ack]);
      if (ack) want.push(ack);
      const all = r.r.map((m) => ({ msg: m.m, values: m.a }));
      if (!this.replies(want, all)) return { code: "trace.state", text: `after the step, the record of '${id}' has other replies than it was given`, expected: want.map(({ msg, values }) => ({ msg, values })), found: all };
    }
    return null;
  }
  private replies(want: TraceSent[], got: { msg: string; values: Value[]; id?: string; port?: string; key?: Value }[]): boolean {
    return got.length === want.length && got.every((x, k) => x.msg === want[k].msg && same(x.values, want[k].values) && (x.id === undefined || (x.id === want[k].id && x.port === want[k].port && x.key === want[k].key)));
  }

  private action(act: TraceAct, index?: number): Action {
    if (act.type === "timer") return { type: "timer", timer: act.timer, ...(act.key !== undefined ? { key: act.key } : {}) };
    if (act.type === "timeout") return { type: "timeout", port: act.port, msg: act.msg, ...(act.key !== undefined ? { key: act.key } : {}) };
    if (act.type === "redeliver") return { type: "redeliver", port: act.port, ...(act.key !== undefined ? { key: act.key } : {}) };
    return { type: "deliver", port: act.port, ...(act.key !== undefined ? { key: act.key } : {}), ...(index ? { index } : {}), ...(act.times ? { times: act.times } : {}), ...(act.late ? { late: true as const } : {}), ...(act.lines && !act.late ? { lines: act.lines.map(Number) } : {}) };
  }

  /** Whether the message of a step may be one that no step took before, sent while `new` had made `born` values */
  private mayBe(w: World, q: Place, m: TraceMessage, y: Cfg, born: number): boolean {
    if (m.id !== undefined && (this.seen.get(q.id)?.has(m.id) || w.took?.has(`${q.id} ${m.id}`) || y.met.includes(m.id))) return false;
    return ![...m.values, q.k].some((v) => (this.made.get(v) ?? 0) > born);
  }
  /** Why no peer sends the message of a step, whatever the run, or null */
  private unsendable(q: Place, m: TraceMessage): string | null {
    const p = this.sem.ports[q.i], no = untyped(this.sem, q.i, m);
    if (no !== null) return no;
    if (!this.sem.allowed(p, `?${m.msg}`, m.values)) return `'allow' does not list the sender ${JSON.stringify(m.values.at(-1))}`;
    if (p.contract.trans.size && ![...p.contract.trans.values()].some((to) => to.has(Semantics.peerSendDir(p) + m.msg))) return `the peer of '${p.name}' never sends '${m.msg}'`;
    return null;
  }

  /** The configuration of `q` after a step: the conversation as the step left it, its new messages named as the entry names them. `o`: the step is of a message of this conversation */
  private next(q: Place, y: Cfg, S: State, e: number, s: number, sent: TraceSent[], ask: Ask, o?: { index?: number; took?: { of: string; tag: string } }): Cfg | null {
    const now = this.sets.get(S, q), had = y.c?.co.length ?? 0, c = now.c, fresh = c ? c.co.slice(had) : [];
    const mine = sent.filter((m) => this.place(this.port(m.port), m.key) === q);
    // (an answer that the runtime calls `stale` is one whose time was over as it was sent; that of another may have been, which the runtime learns later)
    if (c && (fresh.length !== mine.length || fresh.some((m, k) => m.m !== mine[k].msg || (mine[k].answers?.stale && !m.g)))) return null;
    // (the record of the message that a broker keeps has the `Ack` of a later step where the run has it so: rule 12)
    const rec = c?.rd && now.dd.find((r) => r.id === c.rd!.id), has = rec && this.entries[e].steps?.[s]?.after?.dd?.find((r) => this.place(r.p, r.k ?? undefined) === q && this.words.get(`${q.id} ${this.dedups.get(`${q.id} ${r.id}`)}`) === c.rd!.a[0]);
    if (has && has.r.length !== rec.r.length) return null;
    let fates = y.fates, binds: Cfg["binds"];
    // (a conversation that a timeout closes takes what was on its way with it)
    if (!c) for (const m of y.c?.co ?? []) { const t = m.a[0] as string; if (itself(m) && ask.settled(t)) fates = [...fates, [t, "gone"] as [string, Fate]].sort(); }
    let out = c && { ...c, co: [...c.co.slice(0, had), ...fresh.map((m, k) => ({ ...m, a: [this.outTag(mine[k].ref ?? mine[k].id)] }))] };
    if (o?.took && o.took.of !== o.took.tag) {
      const { of, tag } = o.took;
      if (out) out = named(out, of, tag);
      binds = [{ of: y.sent[Number(of.slice(1))], tag, e, s }];
    }
    return normal({ ...y, c: out, dd: now.dd, fates, late: out?.rd?.l ? y.late : [], use: this.sets.spent(S, y.use), from: y, items: o ? [{ e, s, ...(o.index !== undefined ? { index: o.index } : {}) }] : [], binds, tried: undefined });
  }

  /** A step, as its entry says it was. The values that `new` gave are in the entry, but which is which is not said: the first time the step is made with names of its own for
   *  them, which the entry then tells, and after that with them. `K`: the component's part after it, the same whatever the configuration (Lemma P) */
  private making(w: World, st: TraceStep) {
    let as = new Map<string, string>(), base: { S: State; a: Action } = { S: w.K, a: this.action(st.act) };
    const bind = (a: string, b: unknown): boolean => {
      const had = as.get(a);
      if (had !== undefined) return had === b;
      if (typeof b !== "string" || b[0] !== "#" || [...as.values()].includes(b)) return false;
      as.set(a, b);
      return true;
    };
    this.gives = [];
    const out = {
      K: undefined as State | undefined, why: undefined as Why | undefined,
      /** the keys of the conversations that it closed, by port */
      closed: [] as Value[][],
      make: (S: State, a: Action): (StepResult & { k: "ok" }) | null => {
        if (!out.K) as = new Map();
        const r = this.make(S, a, st, bind);
        if (r.k === "asks") { out.why ??= { code: "trace.step", text: r.text, expected: r.expected, found: r.found }; return null; }
        const no = this.differs(r, st, bind);
        if (no) { if (out.why?.code !== "trace.state") out.why = no; return null; }
        const done = r as StepResult & { k: "ok" };
        if (out.K) return done;
        const K = this.sets.bare(renamed(done.state, as) as State), wrong = w.tried ? null : this.stateDiffers(K, st.after!, st, bind) ?? this.notNew(w.K, st, as);
        if (wrong) { out.why = wrong; return null; }
        // (the runtime forgets an answer of a pure external where a value of it is nowhere: when that comes again, it is another value)
        if (K.px && !w.tried) K.px = st.after!.px ?? [];
        out.K = as.size ? renamed(K, as) as State : K;
        out.closed = (done.state.uk ?? []).map((ks) => [...ks]);
        base = { S, a };
        for (const n of [...as.keys()].map((x) => Number(x.slice(2)))) while (this.gives.length <= n) this.gives.push(as.get(`#?${this.gives.length}`) ?? `#?${this.gives.length}`);
        return done;
      },
      /** the same step where the conversation `t`, to which it sends, is as `y` has it */
      again: (t: Place, y: Cfg): (StepResult & { k: "ok" }) | null => { const r = this.make(this.sets.put(base.S, t, y), base.a, st, bind); return r.k === "ok" ? r : null; },
    };
    return out;
  }
  /** `new` gives a value that nothing holds */
  private notNew(K: State, st: TraceStep, as: Map<string, string>): Why | null {
    if (!as.size) return null;
    const here = opaqueIn({ ...K, px: null, uk: null, key: "key" in st.act ? st.act.key : null, values: st.message?.values ?? [] }), v = [...as.values()].find((x) => here.has(x));
    return v === undefined ? null : { code: "trace.step", text: `'new' gives the value ${v}, which the component holds already`, found: v };
  }

  /** Rule 12 where the entry does not show the record: the configurations say whether it has the `Ack` of this step */
  private later(t: Place, out: readonly Cfg[], st: TraceStep): void {
    const ack = this.sets.broker(t.i) ? st.sent.find((x) => x.msg === "Ack" && this.place(this.port(x.port), x.key) === t) : undefined;
    if (!ack) return;
    const ids = out.map((y) => {
      const id = y.c?.rd && this.named.get(y.c.rd.a[0] as string), want = id === undefined ? undefined : this.records.get(id);
      return want && (y.dd.find((r) => r.id === y.c!.rd!.id)?.r.length ?? 0) > want.length ? id : undefined;
    });
    for (const id of new Set(ids)) if (id !== undefined) if (ids.every((x) => x === id)) this.records.set(id, [...this.records.get(id)!, ack]); else this.acks.set(id, ack);
  }
  /** whether a configuration holds one of the values, which `new` then cannot give */
  private holds({ c }: Cfg, vs: readonly Value[]): boolean {
    return !!c && vs.some((v) => { const of = this.holders.get(String(v)); return c.k === v || (!!of && [...c.ci, ...c.co, c.last, c.rd].some((m) => !!m && of.has(m.a[0] as string))); });
  }
  /** Of the conversations other than `but`, those that are left where `new` gives the values. (The values of a runtime never come again; those of a run of the model may, where nothing holds them) */
  private fresh(w: World, but: readonly (Place | null)[], vs: readonly Value[], e: number, s: number): void {
    const had = vs.filter((v) => this.holders.has(String(v)) || [...this.places.values()].some((t) => t.k === v));
    if (!had.length) return;
    for (const t of [...this.places.values()].filter((x) => !but.includes(x) && w.X.get(x.id)?.some((y) => this.holds(y, had)))) {
      this.before(w, [t], e, s);
      const X = this.of(w, t).filter((y) => !this.holds(y, had));
      if (!X.length) throw new Rejected({ code: "trace.step", text: `'new' gives the value ${had[0]}, which ${this.nameOf(t)} has still`, found: had[0], at: t }, [{ at: t, states: this.of(w, t) }]);
      this.put(w, t, X);
    }
  }
  /** the messages of a step, by the opaque values that they have */
  private valued(q: Place | null, { sent, message: m }: TraceStep): void {
    for (const [tag, vs] of [...sent.map((x): [string, Value[]] => [this.outTag(x.ref ?? x.id), x.values]), ...(q && m ? [[this.inTag(q, m), m.values] as [string, Value[]]] : [])]) for (const v of vs) if (typeof v === "string" && v[0] === "#") into(this.holders, v, new Set()).add(tag);
  }

  /** One name is one message (3.1): what a step takes under a name that came before is what came then, whether the run has it or not */
  private one(q: Place, { act, message: m }: TraceStep): void {
    // (on a port with one conversation for each exchange it is the name that the runtime gives that one, which the model has not)
    if (this.sem.kind[q.i] === "keyed" && m?.key !== undefined && act.type !== "timer" && m.key !== act.key) throw new Rejected({ code: "trace.step", text: "the message is of another conversation than the step", expected: act.key ?? null, found: m.key, at: q });
    if (m?.id === undefined) return;
    const name = `${q.id} ${m.id}`, tag = this.inTag(q, m), had = this.words.get(name);
    if (had !== undefined && had !== tag) throw new Rejected({ code: "trace.message", text: `the message '${m.id}' is another than the one of this name before it`, found: { msg: m.msg, values: m.values }, at: q });
    this.words.set(name, tag);
    this.named.set(tag, name);
  }
  /** One step of an entry, made on each configuration of the conversations that it is about: that of its message, and those that it sends to */
  private step(w: World, e: number, s: number, st: TraceStep): void {
    this.time(w, e, st);
    if (st.outcome === "rejected" || st.outcome === "discarded" || st.outcome === "replayed") { this.unseen(w, e, s, st); return; }
    const { act, message: m } = st, q = act.type === "timer" ? null : this.place(this.port(act.port), act.key), made = this.making(w, st);
    if (!w.tried && q && st.outcome === "received" && m?.id !== undefined) this.records.set(`${q.id} ${m.id}`, st.sent.filter((x) => this.place(this.port(x.port), x.key) === q));
    const near = this.told(st).filter((t) => t !== q);
    this.before(w, q ? [q, ...near] : near, e, s);
    if (!q) { if (!made.make(w.K, this.action(act))) throw new Rejected(made.why!); }
    else {
      this.one(q, st);
      const bad = m && this.unsendable(q, m);
      if (bad) throw new Rejected({ code: "trace.message", text: `no peer sends the message: ${bad}`, at: q });
      const Y = this.of(w, q), ask = this.asks(w, q, e, s), out: Cfg[] = [], ends: Cfg[] = [];
      let tried = false;
      for (const y of Y) for (const [index, given, of] of this.given(w, q, y, st)) {
        tried = true;
        const S = this.sets.put(w.K, q, given), a = this.action(act, index), took = of !== undefined ? { of, tag: this.inTag(q, m!) } : undefined;
        if (act.type === "redeliver" && st.violated) {
          // the event is a fact, and the run of the model ends at the property that it breaks
          const r = this.make(S, a, st, () => false), d = r.k === "violation" ? this.sem.letter(S, q.i, q.k) : null;
          if (r.k !== "violation" || !d || !same(d.violated, st.violated)) made.why = { code: "trace.step", text: "the dead letter breaks other properties in the model", expected: d?.violated ?? [], found: st.violated };
          else if (!same([d.event], st.events) || st.externals.length || st.sent.length) made.why = { code: "trace.step", text: "the event of the dead letter is another in the model", expected: [d.event], found: st.events };
          else {
            const no = this.stateDiffers(this.sets.bare(d.state), st.after!, st, () => false);
            if (no) made.why = no; else ends.push(this.last(q, m, y, r.state, e, s, index, of));
          }
          continue;
        }
        const r = made.make(S, a), z = r && !this.holds(y, this.gives) && this.next(q, y, r.state, e, s, st.sent, ask, { index, took });
        if (z) out.push(z);
      }
      if (ends.length) {
        this.put(w, q, ends);
        if (!this.share(w)) this.noShare(w);
        throw new Ended({ e, why: "dead_letter", texts: st.violated! });
      }
      if (!out.length) throw new Rejected(tried ? made.why ?? { code: "trace.step", text: "the step gives another result in the model", at: q } : this.noMessage(w, q, st), [{ at: q, states: Y }]);
      this.put(w, q, out);
      if (m?.id !== undefined) if (w.tried) w.took!.add(`${q.id} ${m.id}`); else into(this.seen, q.id, new Set()).add(m.id);
    }
    this.fresh(w, [q, ...near], this.gives, e, s);
    for (const t of near) {
      const Y = this.of(w, t).filter((y) => !this.holds(y, this.gives)), ask = this.asks(w, t, e, s);
      let room = false;
      const out = Y.flatMap((y) => { const r = made.again(t, y), z = r && this.next(t, y, r.state, e, s, st.sent, ask); room ||= !!r; return z ? [z] : []; });
      if (!w.tried) this.later(t, out, st);
      if (!out.length) throw new Rejected({ code: "trace.step", text: room ? `in no run is what the step sends to '${this.sem.ports[t.i].name}' an answer as late as the entry says, or on the record of its message as the state after the step has it` : `in every run the queue of '${this.sem.ports[t.i].name}' is full where the step sends to it`, at: t }, [{ at: t, states: Y }]);
      this.put(w, t, out);
    }
    if (w.tried) for (const x of st.sent) w.gave!.add(this.outTag(x.ref ?? x.id)); else { this.keep(w, e, st, made); this.valued(q, st); }
    w.K = made.K!;
    this.gives = [];
    if (!this.share(w)) this.noShare(w);
  }
  /** What the conversations that a step is about may be in before it. (Each is put before the next one is asked for: one of them may be in the way of another) */
  private before(w: World, qs: Place[], e: number, s: number): void { for (const q of this.o.early ? this.rounds(w, qs, e, s) : qs) this.put(w, q, this.closed(w, q, e, s)); }
  /** With `early`: `qs`, and beside those on a port where an opening may find less room later the other conversations there that the component is not in, and of which a step is to come.
   *  In three rounds (3.2, Lemma D): first the openings that leave their room again, and the messages behind an older one of their own conversation, each of which needs two places; then the
   *  other openings; and then the copies of a message, which ask for no room, and which another conversation than those of `qs` needs at a place of its own only */
  private rounds(w: World, qs: Place[], e: number, s: number): Place[] {
    const on = new Set(qs.filter((q) => this.sets.early(q.i)).map((q) => q.i));
    if (!on.size) return qs;
    const to = (q: Place): boolean => { const all = this.ahead.get(q.id) ?? []; return this.onward(all, e, s) < all.length; };
    const all = [...qs, ...[...this.places.values()].filter((q) => on.has(q.i) && !qs.includes(q) && !w.K.cv![q.i].some((c) => c.o === 1 && c.k === q.k) && to(q))];
    return [...all, ...all, ...qs];
  }
  /** the conversations that a step sends to: a reply on a port with request clauses is in the events only */
  private told(st: TraceStep): Place[] {
    return [...new Set([...st.sent, ...st.events.filter((ev) => ev.dir === "!" && this.inEvents(ev.port))].map((x) => this.place(this.port(x.port), x.key)))];
  }
  private nameOf(q: Place): string { return `${this.sem.ports[q.i].name}${this.sem.kind[q.i] === "keyed" ? `[${q.k}]` : ""}`; }
  private noMessage(w: World, q: Place, { act, message: m }: TraceStep): Why {
    if (act.type === "timeout") return { code: "trace.step", text: `no conversation of ${this.nameOf(q)} waits for a timeout`, at: q };
    // (a broker sends one message again under its id)
    const again = act.type === "deliver" && m!.id !== undefined && !this.sets.broker(q.i) && (this.seen.get(q.id)?.has(m!.id) || w.took?.has(`${q.id} ${m!.id}`)), dup = this.sem.faults.some((f) => f.kind === "dup" && f.ports.includes(q.i));
    const twice = again ? `. The id '${m!.id}' came before: ${dup ? "as a copy it is one more than the 'dup' of the port allows, or it is behind a later message" : "the network or the sender repeated the message, which the port has to declare ('dup', or 'dedup')"}, or the sender gave two messages one id` : "";
    return { code: "trace.message", text: act.type === "redeliver" ? `in no run does the broker give the message '${m!.msg}' of ${this.nameOf(q)} up here` : `in no run is '${m!.msg}' the next message that the component takes on ${this.nameOf(q)}${twice}`, at: q };
  }
  private noShare(w: World): never {
    const what = this.sem.faults.map((f) => `${f.kind} ${f.n}`).join(", ");
    throw new Rejected({ code: "trace.faults", text: `every run up to here needs more faults than the service declares (${what || "none"}), or more conversations at once than a port has` },
      [...w.costs.keys()].slice(0, 3).map((id) => ({ at: this.places.get(id)!, states: w.X.get(id)! })));
  }
  /** `y`, whose run ends with the step, which left the state `S` */
  private last(q: Place, m: TraceMessage | undefined, y: Cfg, S: State, e: number, s: number, index: number | undefined, of: string | undefined): Cfg {
    return { ...y, use: this.sets.spent(S, y.use), tried: undefined, from: y, items: [{ e, s, ...(index !== undefined ? { index } : {}) }], binds: of?.[0] === "?" ? [{ of: y.sent[Number(of.slice(1))], tag: this.inTag(q, m!), e, s }] : undefined };
  }

  /** What a step adds to what the trace has said so far */
  private keep(w: World, e: number, st: TraceStep, made: ReturnType<Search["making"]>): void {
    const K = made.K!;
    for (const m of st.sent) this.sent.set(this.outTag(m.ref ?? m.id), { at: this.place(this.port(m.port), m.key), e, copy: !!m.copy, msg: m.msg });
    for (const v of this.gives) if (!String(v).startsWith("#?")) this.made.set(v, ++this.news);
    if (!K.uk) return;
    made.closed.forEach((ks, i) => ks.forEach((k) => this.used[i].add(k)));
    // (a key that nothing holds is forgotten: where it comes again, it is another one of the model)
    const here = opaqueIn({ ...K, px: null, uk: null });
    for (const ks of this.used) for (const k of [...ks]) if (!here.has(String(k))) ks.delete(k);
  }

  /** the ways in which configuration `y` gives the component the message of the step: its index, the configuration with its values, and its tag */
  private *given(w: World, q: Place, y: Cfg, st: TraceStep): Generator<[number | undefined, Cfg, string | undefined]> {
    const { act, message: m } = st, c = y.c, p = this.sem.ports[q.i];
    if (!c) return;
    if (act.type === "timeout") { if (c.te !== undefined && c.te !== null) yield [undefined, y, undefined]; return; }
    const is = (x: Msg): boolean => { const t = x.a[0] as string; return x.m === m!.msg && (t[0] === "?" ? this.mayBe(w, q, m!, y, y.born[Number(t.slice(1))]) : t === this.inTag(q, m!)); };
    if (act.type === "redeliver") { if (c.rd && is(c.rd)) yield [undefined, { ...y, c: { ...c, rd: { ...c.rd, a: [...m!.values] } } }, c.rd.a[0] as string]; return; }
    // (a message of a broker that has no place waits with the adapter)
    if (this.sets.broker(q.i) && c.o === 0 && this.others(w, q) >= this.sem.max(q.i)) return;
    for (const [index, x] of c.ci.entries()) {
      if (index && !p.contract.orderNone && !this.sem.faults.some((f, k) => f.kind === "reorder" && f.ports.includes(q.i) && (f.n === "any" || (y.use[k] ?? 0) < f.n))) return;
      if (is(x)) yield [index, { ...y, c: { ...c, ci: c.ci.map((z, n) => (n === index ? { ...z, a: [...m!.values] } : z)) } }, x.a[0] as string];
    }
  }

  /** A step that changes nothing that the component sees: a message rejected, a copy discarded or answered from its record. The run may have it, and need not: the runtime
   *  says what the component did with it, and the model is asked whether it does the same */
  private unseen(w: World, e: number, s: number, st: TraceStep): void {
    const m = st.message!, act = st.act as Extract<TraceAct, { type: "deliver" }>, q = this.place(this.port(act.port), act.key), p = this.sem.ports[q.i];
    const no = (text: string, expected?: unknown, found?: unknown): never => { throw new Rejected({ code: "trace.step", text, at: q, ...(expected !== undefined ? { expected } : {}), ...(found !== undefined ? { found } : {}) }); };
    const fields = p.contract.messages.get(m.msg)?.fields;
    if (!fields) no(`port '${p.name}' has no message '${m.msg}'`);
    this.one(q, st);
    if (st.events.length || st.externals.length) no(`a message that is ${st.outcome} gives no event, and runs no handler`, [], st.events);
    const had = m.id !== undefined && !!this.seen.get(q.id)?.has(m.id);
    if (st.outcome === "rejected") {
      if (st.sent.length) no("a message that is rejected sends nothing", [], st.sent);
      const c0 = this.sets.get(w.K, q).c ?? { k: q.k, o: 0 as const, mv: p.contract.initial, ev: p.contract.initial, ci: [], co: [], last: null };
      // (the peer is where it is when it has sent the message, which is where a reply of the step finds it)
      const S = this.sets.put(w.K, q, { ...this.sets.first(q), c: { ...c0, ev: p.contract.trans.get(c0.mv)?.get(`?${m.msg}`) ?? c0.ev, ci: [{ m: m.msg, a: [...m.values] }] } });
      const r = this.make(S, this.action(act), st, () => false);
      if (r.k !== "ok" || r.outcome !== "rejected") no("the component takes this message in the model", r.k === "ok" ? r.outcome : r.k, "rejected");
    } else if (st.outcome === "discarded") {
      if (p.provided) no("a copy is discarded on a port that the component requires only", undefined, "discarded");
      if (!had && !(m.id !== undefined && this.came.get(q.id)?.has(m.id))) no("the message is discarded as a copy, and no step took the message before");
    } else {
      const want = m.id === undefined ? undefined : this.records.get(`${q.id} ${m.id}`);
      if (!want || !p.dedup) no("the message is answered from a record, and no step took the message before");
      if (!st.sent.every((x) => x.copy && x.ref !== undefined) || ![want!, ...(this.acks.has(`${q.id} ${m.id}`) ? [[...want!, this.acks.get(`${q.id} ${m.id}`)!]] : [])].some((x) => this.replies(x, st.sent))) no(`the record of '${m.id}' answers with other messages, or with other ids than they were first sent with`, want!.map(({ msg, values, id }) => ({ msg, values, id })), st.sent.map(({ msg, values, id }) => ({ msg, values, id })));
    }
    if (!w.tried) {
      const gate = this.stateDiffers(w.K, st.after!, st, () => false);
      if (gate) throw new Rejected({ ...gate, at: q });
      if (w.K.px) w.K = { ...w.K, px: st.after!.px ?? [] };
    }
    // (the run may leave out this step, and each one before it that had the message: it may then have the message for the first time later)
    const only = st.outcome === "rejected" || (st.outcome === "discarded" && !had);
    if (this.o.early) this.before(w, [q], e, s);
    const Y = this.closed(w, q, e, s), ask = this.asks(w, q, e, s), X = [...this.of(w, q)];
    for (const y of Y) for (const [index, given, of] of this.given(w, q, y, st)) {
      const r = this.make(this.sets.put(w.K, q, given), this.action(act, index), st, () => false);
      if (r.k !== "ok" || r.outcome !== st.outcome) continue;
      const z = this.next(q, y, r.state, e, s, st.sent, ask, { index, took: of !== undefined ? { of, tag: this.inTag(q, m) } : undefined });
      if (z) X.push(only && m.id !== undefined && !y.met.includes(m.id) && this.lastOf.get(`${q.id} ${m.id}`)! > e ? normal({ ...z, met: [...z.met, m.id].sort() }) : z);
    }
    this.put(w, q, X);
    if (!w.tried) {
      this.valued(q, st);
      for (const x of st.sent) this.sent.set(this.outTag(x.ref ?? x.id), { at: q, e, copy: true, msg: x.msg });
      if (m.id !== undefined) into(only ? this.came : this.seen, q.id, new Set()).add(m.id);
    }
    if (!this.share(w)) this.noShare(w);
  }

  /** A refused step, or a unit refused whole: nothing of it is kept, and the run goes on from where a run to the same violation begins. That run is tried from
   *  each configuration, and what it needs of the things that are shared is one thing more that those configurations share (`alongside`) */
  private refusal(w: World, e: number, { steps, violation: v }: NonNullable<TraceEntry["refusal"]>): void {
    const no = (text: string, expected?: unknown, at?: Place, seen: { at: Place; states: Cfg[] }[] = []): Rejected => new Rejected({ code: "trace.refusal", text, ...(expected !== undefined ? { expected } : {}), found: v, ...(at ? { at } : {}) }, seen);
    const at0 = this.entries[e].steps?.length ?? 0, last = steps.length - 1, st = steps[last];
    if (!st) throw no("the refusal says nothing of the step that was refused");
    const T: World = { K: w.K, X: new Layer(w.X), costs: new Map(w.costs), tried: new Map(), took: new Set(), gave: new Set() }, rooms = new Set(this.rooms.keys());
    try { for (let k = 0; k < last; k++) this.step(T, e, at0 + k, steps[k]); this.time(T, e, st); } catch (r) {
      // (an answer that is late within the unit: the run is told up to there, with what was tried)
      if (r instanceof Ended) this.alongside(w, e, T, T);
      throw r;
    }
    w.K = { ...w.K, ...(T.K.now !== undefined ? { now: T.K.now } : {}), ...(T.K.dk ? { dk: { ...T.K.dk, ta: w.K.dk!.ta } } : {}), ...(T.K.tl ? { tl: T.K.tl } : {}) };
    const s = at0 + last, act = st.act, q = act.type === "timer" ? null : this.place(this.port(act.port), act.key);
    if (q) { this.one(q, st); this.before(T, [q], e, s); }
    // (a value that `new` gave has a name of its own here)
    let gives: Value[] = [];
    const is = (r: ReturnType<Search["make"]>, y?: Cfg): boolean => {
      const as = new Map<string, unknown>(), bind = (a: string, b: unknown): boolean => { if (!as.has(a)) { if (typeof b !== "string" || b[0] !== "#" || [...as.values()].includes(b)) return false; as.set(a, b); } return as.get(a) === b; };
      if (r.k !== "violation" || !sameText(violationText(r), violationText(v), (a, b) => a.startsWith("#?") && bind(a, b)) || !same(r.events, st.events, bind) || !same(r.calls ?? [], st.externals, bind)) return false;
      gives = [...as.values()] as Value[];
      return !(y && this.holds(y, gives)) && !this.notNew(T.K, st, as as Map<string, string>);
    };
    const starts = (): { S: State; y?: Cfg; index?: number; of?: string }[] => (q ? this.of(T, q).flatMap((y) => [...this.given(T, q, y, st)].map(([index, g, of]) => ({ S: this.sets.put(T.K, q, g), y, index, of }))) : [{ S: T.K }]);
    // (what the step sends, and to where, is the same in each configuration of its own conversation)
    const sends = (r: { events?: Event[] }) => (r.events ? [...new Set(r.events.filter((ev) => ev.dir === "!" && !this.inEvents(ev.port)).map((ev) => this.place(this.port(ev.port), ev.key)))].filter((t) => t !== q) : []);
    for (const { S, index } of starts()) { const to = sends(this.make(S, this.action(act, index), st, () => true) as { events?: Event[] }); if (to.length) { this.before(T, to, e, s); break; } }
    // where the violation is, the events of the step tell: in the step itself, or in the queue, which is full, of the other conversation to which it sends next. What it sends before has room
    const own: Cfg[] = [], room = new Map<Place, Cfg[]>();
    let got: unknown, here = false;
    for (const { S, y, index, of } of starts()) {
      const a = this.action(act, index), r = this.make(S, a, st, () => true), at = is(r, y), ev = v.kind === "queue_full" && "events" in r ? r.events[st.events.length] : undefined;
      const full = !at && ev && ev.dir === "!" && !this.inEvents(ev.port) ? this.place(this.port(ev.port), ev.key) : undefined;
      got ??= r.k === "violation" ? { ...violationOf(r), events: r.events } : r.k === "asks" ? { asks: r.expected } : { outcome: r.k === "ok" ? r.outcome ?? "received" : r.k };
      // (its own queue is as this configuration has it)
      if (!at && (!full || full === q)) continue;
      if (!here) for (const t of sends({ events: [...st.events, ...(full ? [ev!] : [])] })) room.set(t, this.of(T, t).filter((x) => {
        const z = this.make(this.sets.put(S, t, x), a, st, () => true);
        return at || t === full ? is(z, x) : !this.holds(x, gives) && (z.k !== "violation" || z.events.length > st.events.length);
      }));
      here = true;
      if (y && "state" in r) own.push(this.last(q!, st.message, y, r.state, e, s, index, of));
    }
    if (here && ![...room.values()].every((xs) => xs.length)) { here = false; if (v.kind !== "queue_full") got = { kind: "queue_full" }; }
    if (!here) throw got !== undefined || !q ? no("the step is no such violation in the model", got, q ?? undefined, q ? [{ at: q, states: this.of(T, q) }] : []) : new Rejected(this.noMessage(w, q, st), [{ at: q, states: this.of(T, q) }]);
    this.fresh(T, [q, ...room.keys()], gives, e, s);
    const F: World = { ...T, X: new Layer(T.X), costs: new Map(T.costs) };
    for (const [t, xs] of [...(q ? [[q, own] as const] : []), ...room]) { F.X.set(t.id, xs); this.costsOf(F, t.id); }
    if (!this.share(F)) this.noShare(T);
    this.alongside(w, e, F, T);
    for (const r of [...this.rooms.keys()].filter((x) => !rooms.has(x) && !this.kept.has(x))) { this.rooms.delete(r); this.free.push(r); }
    for (const id of T.X.own()) this.put(w, this.places.get(id)!, this.of(w, this.places.get(id)!));
    if (!this.share(w)) this.noShare(w);
  }
  /** The run goes on beside a try that ended in `F`: of each conversation, the configurations from which the try goes through, each with what the try used. A message that was on
   *  its way where the try began, and that the try took, has the values and the name that it took, and no other message has that name. A thing that the
   *  tries of all of them might need more of than there is, is one more that they share from here on */
  private alongside(w: World, e: number, F: World, T: World): void {
    const ids = [...new Set([...this.spenders, ...[...T.tried!.keys()].map((p) => p.id)])], more: [from: number, to: number][] = [];
    for (const r of [...this.sem.faults.keys(), ...this.rooms.keys()].filter((x) => this.budget[x] !== Infinity)) {
      if (![...T.tried!].some(([p, roots]) => F.X.get(p.id)!.some((y) => (y.use[r] ?? 0) > (roots[y.root!].use[r] ?? 0)))) continue;
      if (ids.reduce((n, id) => n + most(F.X.get(id)!, (y) => y.use[r] ?? 0), 0) <= this.budget[r]) continue;
      const to = this.free.pop() ?? this.budget.length;
      this.budget[to] = this.budget[r];
      more.push([r, to]);
    }
    for (const [from, to] of more) { this.rooms.set(to, ids); this.kept.set(to, from < this.sem.faults.length ? from : to); }
    const uses = (use: number[], y: Cfg) => more.reduce((u, [r, to]) => withUse(u, to, y.use[r] ?? 0), use);
    for (const id of ids) {
      const p = this.places.get(id)!, roots = T.tried!.get(p);
      if (roots) this.put(w, p, F.X.get(id)!.map((y) => {
        const x = roots[y.root!], binds: NonNullable<Cfg["binds"]> = [];
        for (let c: Cfg | null = y; c; c = c.from) binds.push(...(c.binds ?? []).filter((b) => x.sent.includes(b.of)));
        const met = binds.flatMap((b) => { const name = this.named.get(b.tag); return name !== undefined && this.lastOf.get(name)! > e ? [name.slice(p.id.length + 1)] : []; }).filter((m) => !x.met.includes(m));
        const { key: _k, ...z } = x, c = x.c && binds.reduce((n, b) => named(n, `?${x.sent.indexOf(b.of)}`, b.tag), x.c);
        return normal({ ...z, c, met: met.length ? [...x.met, ...new Set(met)].sort() : x.met, use: uses(x.use, y), from: x, items: [], binds, tried: { e, y } });
      }));
      else if (more.length) this.put(w, p, F.X.get(id)!.map((x) => ({ ...x, use: uses(x.use, x), from: x, items: [], binds: undefined, tried: undefined })));
    }
  }

  // ---- what an entry says of messages that left their queues

  private constraints(w: World, e: number, s: number, x: TraceEntry): void {
    type Is = { text: string; code: Why["code"]; ok: (y: Cfg) => boolean; then?: (y: Cfg) => Cfg };
    const by = new Map<string, { q: Place; is: Is[] }>();
    // (each was sent before, and is settled once: W6)
    const of = (id: string): { q: Place; t: string; copy: boolean; msg: string } => { const t = this.outTag(id), { at: q, copy, msg } = this.sent.get(t)!; return { q, t, copy, msg }; };
    const say = (q: Place, is: Is) => { const had = by.get(q.id); if (had) had.is.push(is); else by.set(q.id, { q, is: [is] }); };
    const inQueue = (y: Cfg, t: string) => !!y.c?.co.some((m) => m.a[0] === t && itself(m)), was = (y: Cfg, t: string, ...fs: Fate[]) => y.fates.some((f) => f[0] === t && fs.includes(f[1]));
    for (const id of x.left?.ids ?? []) {
      const { q, t } = of(id);
      say(q, { code: "trace.settlement", text: `in no run has the message '${id}' left its queue here`, ok: (y) => !inQueue(y, t) });
    }
    for (const c of x.counted ?? []) {
      const { q, t, copy } = of(this.copyOf(c));
      const n = (this.counts.get(t) ?? 0) + 1;
      this.counts.set(t, n);
      if (copy) continue;
      const later = this.countedAt.get(t)! > e;
      say(q, { code: "trace.copies", text: `no run has ${n === 1 ? "a copy" : `${n} copies`} of the message '${c.id}': the service declares no more 'dup', or the message had left its queue`, ok: (y) => (y.copies.find((z) => z[0] === t)?.[1] ?? 0) >= n, ...(later ? {} : { then: (y) => ({ ...y, copies: y.copies.filter((z) => z[0] !== t) }) }) });
    }
    const how = x.settles?.how, by1 = x.settles?.operator ? " (settled by a person's word, not by the transport's)" : "";
    for (const id of x.settles?.ids ?? []) {
      const { q, t, copy, msg } = of(id);
      // (a broker that does not take a `Nack` sends the message again, as one does that took it)
      const nack = msg === "Nack" && this.sets.broker(q.i), ack = msg === "Ack" && this.sets.broker(q.i);
      say(q, {
        code: "trace.settlement",
        text: `${how === "taken" ? `in no run has the peer taken the message '${id}' here` : how === "lost" && !nack ? `in no run is the message '${id}' lost here: ${this.sem.faults.some((f) => f.kind === "loss" && f.ports.includes(q.i)) ? `no 'loss' of port '${this.sem.ports[q.i].name}' is left for it, or its peer took it` : `port '${this.sem.ports[q.i].name}' declares no 'loss'`}` : `in no run has the message '${id}' left its queue here`}${by1}`,
        ok: (y) => {
          const on = inQueue(y, t);
          // (an answer that was given again need not be in the run; one whose time ended, and that the broker took after all, is not lost; one that a contract timeout took off its queue was taken by nobody; an `Ack` to a message that was over changes nothing, taken or refused)
          if (copy && !on && !y.fates.some((f) => f[0] === t)) return true;
          return how === "taken" ? was(y, t, "taken", "over") : !on && (how === "unknown" || nack || was(y, t, "lost", "gone") || ((was(y, t, "ended") || (ack && was(y, t, "over"))) && !was(y, t, "taken")));
        },
        then: (y) => ({ ...y, fates: y.fates.flatMap((f): [string, Fate][] => (f[0] !== t ? [f] : how === "lost" && f[1] === "ended" && y.late.includes(t) ? [[t, "x"]] : [])) }),
      });
    }
    // (all of them first: to close one may move another, for the room, and what it does then is before what is told of it here)
    this.before(w, [...by.values()].map((x) => x.q), e, s);
    for (const { q, is } of by.values()) {
      const Y = this.of(w, q);
      let X = Y;
      for (const x1 of is) {
        const ok = X.filter(x1.ok);
        if (!ok.length) throw new Rejected({ code: x1.code, text: x1.text, at: q }, [{ at: q, states: Y }]);
        X = x1.then ? ok.map((y) => { const { key: _k, ...z } = x1.then!(y); return normal({ ...z, from: y, items: [], binds: undefined, tried: undefined }); }) : ok;
      }
      this.put(w, q, X);
    }
    if (by.size && !this.share(w)) this.noShare(w);
  }

  // ---- what is told of it

  /** the conversation that a message with this port and key is of */
  at(port: string, key: Value | undefined): Place { return this.place(this.port(port), key); }
  private names: Map<string, string> | undefined;
  private nameOfTag(t: string): string | undefined { return (this.names ??= new Map([...this.tags].map(([name, x]) => [x, name]))).get(t); }
  /** A configuration in words */
  shown(q: Place, y: Cfg): TraceState {
    const p = this.sem.ports[q.i], c = y.c;
    const text = (m: Msg): string => {
      const name = this.nameOfTag(m.a[0] as string);
      const id = name === undefined ? undefined : name.startsWith("out ") ? name.slice(4) : name.slice(`in ${q.id} `.length).split(" ")[0];
      return `${m.m}${id ? ` ${id}` : ""}${m.d ? " (a copy)" : ""}${m.a[0] === GONE ? " of before" : ""}`;
    };
    const used = Object.fromEntries(this.sem.faults.flatMap((f, k) => (y.use[k] && f.n !== "any" ? [[f.kind, y.use[k]]] : [])));
    return { conversation: this.nameOf(q), peer: c ? c.ev : p.contract.initial, to_component: (c?.ci ?? []).map(text), from_component: (c?.co ?? []).map(text), ...(Object.keys(used).length ? { faults_used: used } : {}) };
  }

  // ---- the run that was found

  private script(at: Place, y: Cfg): Script {
    const items: Item[] = [], values: Script["values"] = new Map();
    // (an answer whose time ended is named there as the trace has it)
    const named = (i: Item): Item => { const a = i.act; return a?.type === "env_receive" && a.ack !== undefined ? { ...i, act: { ...a, ack: this.nameOfTag(a.ack)!.slice(4) } } : i; };
    for (let c: Cfg | null = y; c; c = c.from) { items.push(...c.items.map(named)); for (const b of c.binds ?? []) values.set(b.of, b); }
    return { at, items: items.reverse(), values };
  }
  /** One run of those that explain the trace: for each conversation, a configuration, which share what there is */
  private chosen(w: World): { scripts: Script[]; tries: Map<number, Script[]> } {
    const ids = [...w.costs.keys()], way = this.ways(w, ids)[0], run = new Map<string, Cfg>(), tries = new Map<number, Script[]>();
    if (!way) throw new Error("internal error: no way to share what there is");
    for (const id of w.X.own()) {
      const v = way.pick[ids.indexOf(id)] ?? [], y = w.X.get(id)!.find((z) => below(this.limited(z.use), v));
      if (!y) throw new Error("internal error: a way to share that no configuration has");
      run.set(id, y);
    }
    for (const [id, y] of run) for (let c: Cfg | null = y; c; c = c.from) if (c.tried) into(tries, c.tried.e, [] as Script[]).push(this.script(this.places.get(id)!, c.tried.y));
    return { scripts: [...run].map(([id, y]) => this.script(this.places.get(id)!, y)), tries };
  }
  /** what a configuration uses of the things that have a limit */
  private limited(use: number[]): number[] { const v: number[] = []; for (let r = 0; r < use.length; r++) v.push(this.budget[r] === Infinity ? 0 : use[r] ?? 0); return v; }

}

/** the tag of a message that came before and comes no more */
const GONE = "=-";
/** the size from which a set keeps no names of these */
const NAMED = 16;
/** the most ways in which conversations use what openings had, where they are compared */
const SUMS = 2000;
/** `c`, with the message of the tag `of` named `tag` */
function named(c: Conv, of: string, tag: string): Conv {
  const as = (m: Msg): Msg => (m.a[0] === of ? { ...m, a: [tag, ...m.a.slice(1)] } : m);
  return { ...c, ci: c.ci.map(as), last: c.last && as(c.last), ...(c.rd ? { rd: as(c.rd) } : {}) };
}
/** the value of `k` in `m`, which is `v` from now on when there was none */
const into = <K, V>(m: Map<K, V>, k: K, v: V): V => { const had = m.get(k); if (had !== undefined) return had; m.set(k, v); return v; };
const withUse = (use: number[], r: number, n: number): number[] => { const u = [...use]; u[r] = n; return u; };
const plus = (a: number[], b: number[]): number[] => { const n: number[] = []; for (let r = 0; r < Math.max(a.length, b.length); r++) n.push((a[r] ?? 0) + (b[r] ?? 0)); return n; };
const below = (a: number[], b: number[]): boolean => { for (let r = 0; r < Math.max(a.length, b.length); r++) if ((a[r] ?? 0) > (b[r] ?? 0)) return false; return true; };
/** the most that one of these uses. (With a large `--limit` they are more than a call takes arguments) */
const most = (ys: readonly Cfg[], use: (y: Cfg) => number): number => ys.reduce((n, y) => Math.max(n, use(y)), 0);
/** the least of these, of what has a limit */
function least(us: number[][], budget: number[]): number[][] {
  const vs = us.map((u) => { const v: number[] = []; for (let r = 0; r < u.length; r++) v.push(budget[r] === Infinity ? 0 : u[r] ?? 0); return v; }), out: number[][] = [];
  for (const v of vs) {
    if (out.some((x) => below(x, v))) continue;
    for (let k = out.length - 1; k >= 0; k--) if (below(v, out[k])) out.splice(k, 1);
    out.push(v);
  }
  return out;
}
const violationOf = ({ kind, property, message, where, code, values, attempted: sends }: StepResult & { k: "violation" }): object =>
  Object.fromEntries(Object.entries({ kind, property, message, where, code, values, sends }).filter(([, v]) => v !== undefined));
