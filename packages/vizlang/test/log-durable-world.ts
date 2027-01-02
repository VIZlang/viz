// The world of log-reader-world.ts with the durable runtime in it (src/runtime/durable/index.ts): each component is served by one, on its view of the
// reference store, and its host does what the HTTP adapter does: it fires the timers, takes what is handed to a peer, and wakes an instance that is owed.
//
// The book asks the same of each commit, and has it from the trace alone: what the entry says that the step read and made is what the model makes of it.
import type * as DurableModule from "../src/runtime/durable/index.js";
import type * as LeftModule from "../src/runtime/left.js";
import type * as TraceModule from "../src/runtime/trace.js";
import type { Delivery } from "../src/runtime/index.js";
import type { MemoryStore, OutboxEntry, StateRecord, Txn } from "../src/runtime/store/index.js";
import type { Json } from "../src/runtime/store/canonical.js";
import type { Value } from "../src/lang/typecheck.js";
import { type Action, Semantics, type State, entryTimersOf } from "../src/run/step.js";
import { DslComponent } from "../src/check/impl.js";
import { type Kit, Killed, type Program, type Served, type Setting, World, Wrong, conversations } from "./log-reader-world.js";

export interface DurableKit extends Kit { durable: typeof DurableModule; trace: typeof TraceModule; left: typeof LeftModule }
type Timer = Parameters<NonNullable<DurableModule.DurableOptions["schedule"]>>[0];
const J = JSON.stringify;
interface Its { dr: DurableModule.DurableRuntime; timers: Map<string, Timer>; units: DurableModule.HandOff[]; owed: Set<string>; /** those whose outcome the runtime says it does not know */ unknown: DurableModule.HandOff[]; lines: string[] }

export class DurableWorld extends World {
  override readonly one: string = "main";
  /** of each component, by its name: its runtime in this run, and the trace of all runs */
  readonly its = new Map<string, Its>();
  readonly notices: string[] = [];
  /** the points of the runtime that were passed, and how often a commit that settles something, or that nobody asked for, found no room */
  readonly passed = new Map<string, number>();
  private dead = false;
  /** nobody takes what is handed to a peer */
  away = false;
  /** the peers act on a message that comes again; and the breaches that were told, in a story where one is to come */
  copies = false;
  breaches: string[] | undefined;
  /** a peer that was learned binds its port */
  binds = false;
  /** the names of instances that are not their keys */
  readonly named = new Map<string, string>();
  /** the store does not do what it is asked for, so the book says nothing of it; and who hears of a store breach, where one is to come */
  lies = false;
  /** nobody has the book of what was done before */
  blind = false;
  /** where the host has a source of its own for the values of `new`: given before the run begins, and what it gives is not what the model does (`blind`) */
  gives: ((type: string) => string) | undefined;
  /** so many of the next readings of the runtime's clock throw */
  noClock = 0;
  breach: ((x: string, failed: string[]) => void) | undefined;
  /** the file that a run writes the trace of a component to, which has these lines, where it is one that can fail */
  file: ((lines: string[]) => TraceModule.TraceSink) | undefined;
  /** of each commit that was asked for: what it is of, and at which point */
  readonly kinds = new Map<number, { kind: string; at: number }>();
  /** what was wrong, where a function of the host heard it */
  private wrong: string | undefined;
  constructor(readonly all_: DurableKit, programs: Program[], o: Setting = {}) { super(all_, programs, o); }

  override point(): void {
    // (nothing more is done in a run that was killed, whoever caught the error)
    if (this.dead) throw new Killed();
    try { super.point(); } catch (e) { this.dead = true; throw e; }
  }
  /** one entry of the host */
  go<T>(f: () => T): T {
    try { const r = f(); if (!this.dead && this.wrong === undefined) return r; } catch (e) { if (!this.dead && this.wrong === undefined) throw e; }
    if (this.dead) throw new Killed();
    throw new Wrong(`${this.wrong!}${this.notices.slice(-2).map((n) => `; notice: ${n}`).join("")}`);
  }

  override open(): this {
    const { all_: kit } = this;
    this.dead = false;
    this.begins();
    const turn = this.logs.turn.bind(this.logs);
    this.logs.turn = () => this.go(turn);
    this.served = this.programs.map((prog): Served => {
      const name = prog.name!, store = this.store.view(name), it: Its = { dr: undefined as never, timers: new Map(), units: [], owed: new Set(), unknown: [], lines: this.its.get(name)?.lines ?? [] };
      const key = (t: Timer): string => J([t.entity, "timer" in t ? t.timer : [t.port, t.msg], t.key ?? null, t.generation]), bad = (why: string): void => { this.wrong ??= `${name}: ${why}`; };
      this.its.set(name, it);
      it.dr = new kit.durable.DurableRuntime(prog.generated, {
        store, generation: this.g, clock: () => { if (this.noClock > 0) { this.noClock--; throw new Error("the clock is gone"); } return this.now; }, fresh: this.gives ?? "model", copies: () => this.copies, binds: () => this.binds,
        externals: { pay: (b: Value) => this.answer("pay", String(b)), slow: (b: Value) => this.answer("slow", String(b)) },
        schedule: (t) => { it.timers.set(key(t), t); }, unschedule: (t) => { it.timers.delete(key(t)); }, transport: (h) => { it.units.push(h); }, onOwed: (x) => { it.owed.add(x); }, onUnknown: (_x, h) => { it.unknown.push(h); },
        onBreach: (x, b) => { if (this.breaches) this.breaches.push(`${x}: ${b.join(", ")}`); else bad(`${x}: ${b.join(", ")}`); }, onStoreBreach: (x, b) => { if (this.breach) this.breach(x, b.failed); else bad(`${x}: ${b.failed.join("; ")}`); }, onNotice: (n) => { this.notices.push(n); },
        hook: (p) => { this.passed.set(p, (this.passed.get(p) ?? 0) + 1); this.point(); },
        trace: () => this.file?.(it.lines) ?? { write: (line: string) => { it.lines.push(line); }, sync: () => {} },
      }, { logs: { run: this.logs, served: this.bound(prog) } });
      return { prog, name, store } as Served;
    });
    for (const s of this.served) { this.go(() => { this.its.get(s.name)!.dr.start(); }); s.r = this.logs.readers.find((q) => q.c.component === s.name)!; }
    return this;
  }
  /** what the trace says of the commit */
  override answer(name: "pay" | "slow", b: string): boolean { return super.answer(name, b); }
  protected override before(store: MemoryStore, x: string, T: Txn): void { this.sees(() => { this.says_(store, x, T); }); }
  protected override took(logs: Parameters<World["took"]>[0]): void { if (this.lies || this.blind) { this.plan = undefined; return; } this.sees(() => { super.took(logs); }); }
  /** what the book finds is an error of the test, and not of the store, whoever catches it */
  private sees(f: () => void): void { try { f(); } catch (e) { this.wrong ??= (e as Error).stack!; throw e; } }
  private says_(store: MemoryStore, x: string, T: Txn): void {
    const p = this.served.find((s) => s.store === store)!, e = this.all_.trace.entryOf(x, T.commit) as unknown as TraceModule.TraceEntry, after = this.all_.durable.payloadOf(T.state)!.inst!, steps = e.steps ?? [], s = steps[0];
    this.kinds.set(this.commits, { kind: e.kind, at: this.points });
    if ((e.kind === "log") !== !!e.log) throw new Wrong(`an entry of the kind ${e.kind}${e.log ? "" : ", which does not say from where in the log its message is"}: ${J(e)}`);
    // (a unit: what is asked of it is asked of its trace, in a story where nobody has the book)
    if (steps.length > 1 && !this.blind) throw new Wrong(`an entry that this world has no model for: ${J(e)}`);
    const acts: Action[] = [], key = (k?: Value): { key?: Value } => (k === undefined ? {} : { key: k });
    // (whoever sends the next message had the answer to the one before it)
    for (const k of e.left?.keys ?? []) { const m = this.all_.durable.messageOf(store.read(x).records.get(k) as OutboxEntry); acts.push({ type: "env_receive", port: m.port, ...key(m.key) } as Action); }
    // (a message that came again makes no step of the model)
    const does = s?.outcome === "received";
    if (s?.act.type === "deliver" && does) acts.push(e.log?.held ? { type: "redeliver", port: s.act.port, ...key(s.act.key) } : { type: "env_send", port: s.act.port, ...key(s.act.key), msg: s.message!.msg, values: s.message!.values } as Action);
    if (s && (does || s.act.type !== "deliver")) acts.push(s.act as Action);
    for (const _ of e.settles?.ids ?? []) { const q = e.settles!.queue as unknown as { port: string; conv?: Value }; acts.push({ type: "env_receive", port: q.port, ...key(q.conv) } as Action); }
    this.no = s?.externals.find((c) => c.name === "pay" && !c.result)?.args[0] as string | undefined;
    this.plan = {
      p, x, acts, answers: s?.externals.map((c) => c.result) ?? [], events: s?.events.map((v) => J([v.port, v.dir, v.msg, v.values])) ?? [], after,
      sends: (s?.sent ?? []).filter((q) => Object.hasOwn(p.prog.appends, q.port)).map((q) => [p.prog.appends[q.port]!, J(q.key), [q.msg, ...q.values] as Json]),
      ...(e.log && { hand: { port: e.log.port, key: J((s!.act as { key?: Value }).key ?? s!.message!.key ?? (x[0] === "#" ? x : `#${x}`)), at: e.log.at, mark: !!e.log.mark, held: !!e.log.held } }),
    };
  }
  /** (what is on its way to a client or a peer of another port, and where that one stands, is no part of the component, and a message that comes again adds to it: the trace's rules ask
   *  for it. Of a port that reads everything is compared) */
  protected override sides(p: Program, s: State): unknown { return (conversations(s, p.service) as { ev?: string; co?: unknown }[][]).map((l, i) => (Object.hasOwn(p.reads, p.service.ports[i]!.name) ? l : l.map(({ ev: _e, co: _c, ...c }) => c))); }
  protected override holder(p: Served, key: string): string { const x = super.holder(p, key); return this.named.get(x) ?? x; }
  protected override read(s: Served, x: string): ReturnType<World["read"]> {
    const D = s.store.read(x), p = this.all_.durable.payloadOf(D.state);
    return { D, was: p && { inst: p.inst!, out: D.state!.man.live.filter((e) => e.kind === "outbox" && e.status === "unsettled").map((e) => this.all_.durable.messageOf(D.records.get(e.key) as OutboxEntry)) } } as ReturnType<World["read"]>;
  }

  // -------------------------------- what a host does
  override client(s: Served, x: string, port: string, msg: string, values: Value[], opts: { id: string; key?: string } = { id: `own-${++this.n}` }): Delivery | "room" {
    const { dr } = this.its.get(s.name)!, o = this.go(() => dr.receive(x, port, msg, values, { ...opts, retry: !opts.id.startsWith("own-") }));
    if (o.outcome === "deferred" && o.reason === "room") return "room";
    if (o.outcome === "received" || o.outcome === "replayed") this.says(`${s.name} ${x} ${port} ${opts.id}`, o, port);
    return o;
  }
  override timers(s: Served, x: string): boolean {
    const it = this.its.get(s.name)!;
    for (const [k, t] of it.timers) if (t.entity === x && t.at <= this.now) {
      it.timers.delete(k);
      this.go(() => ("timer" in t ? it.dr.fire(x, t.timer, t.generation, t.key) : it.dr.timeout(x, t.port, t.msg, t.generation, t.key)));
      return true;
    }
    return false;
  }
  override mail(): boolean {
    let did = false;
    if (this.away) return false;
    for (const [name, it] of this.its) {
      for (const h of it.units.splice(0)) {
        if (!h.live()) continue;
        did = true;
        for (const q of h.messages) this.says(`${name} ${h.entity} ${q.port} ${q.id}`, { sent: [q] }, q.port);
        // (the peer has the unit: a run that is killed here hands it again)
        this.go(() => { this.point(); });
        try { this.go(() => { h.done("taken"); }); } catch (e) { if (e instanceof Killed || e instanceof Wrong || !it.owed.has(h.entity)) throw e; this.told.push(`not settled: ${(e as Error).message}`); }
      }
      for (const x of [...it.owed]) { it.owed.delete(x); did = true; this.go(() => { it.dr.wake(x); }); }
    }
    return did;
  }
  protected override hears(): string { return this.notices.slice(-2).map((n) => `; notice: ${n}`).join(""); }
  /** (what has to be written of the mail may wait for the disk) */
  override idle(): boolean { return super.idle() && (this.away || this.served.every((s) => s.store.list().every((x) => !this.read(s, x).was?.out.length))); }
  override stop(): void { for (const { dr } of this.its.values()) dr.stop(); super.stop(); }
  /** At the end of a run: what the book asks, and the trace of each component */
  override end(): void { super.end(); this.traced(); }
  protected traced(): void {
    for (const s of this.served) {
      const it = this.its.get(s.name)!;
      this.again(() => this.go(() => it.dr.exportTrace()));
      const is = this.formed(s.name, it.lines);
      if (is !== "ok") throw new Wrong(`the trace of ${s.name}: ${is}`);
    }
  }
  /** the lines of the trace of a component, so far */
  lines(name: string): string[] { return [...this.its.get(name)!.lines]; }
  /** what the form of a trace says of these lines of a component; of another service, where one is given */
  formed(name: string, lines: string[], service = this.served.find((q) => q.name === name)!.prog.service): string {
    const s = this.served.find((q) => q.name === name)!, { component } = s.prog, impl = new DslComponent(component, service);
    const sem = new Semantics(service, impl, { ...(component.per ? { per: component.per.type } : {}), timers: component.timers ?? [], entryTimers: entryTimersOf(impl.variables()) });
    const r = this.all_.trace.wellFormed(lines, { sem, heads: new Map<string, StateRecord | null>(s.store.list().map((x) => [x, s.store.read(x).state])) });
    return r.ok ? "ok" : `${r.rule} ${r.x ?? ""} ${r.v ?? ""}: ${r.why}`;
  }
}
