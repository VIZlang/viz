// A small world for test/log-reader.ts: components that read and append to logs, on the reference store, under a host that does what the durable
// runtime does around a step (docs/design/log-proof.md, 5.1): it reads the instance, has the step made, asks the reader for the log's part, and commits.
// It can be killed at each point between, and the disk can have no room at any commit.
//
// Beside it is the book. Each commit that the store takes is compared, in that moment, with the step function that `viz run` uses (N5: the same events
// and the same state, and each message taken where the model allows it at no cost), and with Theorem 3: what the frame appended is what the step
// sent, in order; and of each key the group is given everything once, or is told that it is gone.
import type * as ReaderModule from "../src/runtime/log/reader.js";
import type * as RulesModule from "../src/runtime/log/rules.js";
import type * as NativeModule from "../src/runtime/log/native.js";
import type * as RuntimeModule from "../src/runtime/index.js";
import type * as StoreModule from "../src/runtime/store/index.js";
import type { Delivery, Generated, InstanceData, Outbound } from "../src/runtime/index.js";
import type { Json } from "../src/runtime/store/canonical.js";
import type { Change, CommitResult, Key, Limits, Log, Position, Snapshot, Txn } from "../src/runtime/store/types.js";
import type { RComponent, RService, Value } from "../src/lang/typecheck.js";
import { DslComponent } from "../src/check/impl.js";
import { type Action, Semantics, type State, entryTimersOf } from "../src/run/step.js";

/** the conversations of a state. The number of a message is left out: it only tells a copy from the message, and both sides count on their own */
export const conversations = (s: State, { ports }: RService): unknown => s.cv!.map((l, i) => {
  // (the runtime keeps no time of a message: what is given again has its values from the log)
  const kept = <M extends { m: string; a: readonly Value[] }>(m: M): M => { const { fields } = ports[i]!.contract.messages.get(m.m)!; return { ...m, a: m.a.map((v, k) => (["time", "timeline"].includes(fields[k]!.type.k) ? null : v)) }; };
  return l.map((c) => ({ ...c, ...(c.rd && { rd: kept(c.rd) }), ci: c.ci.map(kept), last: c.last && { ...kept(c.last), id: 0 } }));
});
/** the modules under test: those of the package, or the copies of a mutant */
export interface Kit { reader: typeof ReaderModule; rules: typeof RulesModule; native: typeof NativeModule; runtime: typeof RuntimeModule; store: typeof StoreModule; /** the world that the stories and the random runs are in, where it is not the one of this file */ world?: (programs: Program[], o?: Setting) => World }
const J = JSON.stringify;
/** the same text for the same value, whatever the order of its fields */
export const sorted = (v: unknown): string => J(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

// ---------------------------------------------------------------- the programs
const ENTRIES = `contract Entries {
  key m: MsgKey
  message Entry(b: Body)
  message Truncated
  message Ack
  message Nack
  queue 1
  protocol { initial Ready  Ready ? Entry -> Working  Ready ? Truncated -> Working  Working ! Ack -> Done  Working ! Nack -> Ready }
}`;
const APPEND = `contract Append { key m: MsgKey  message Entry(b: Body)  message Gap  queue 1  protocol { initial Open  Open ? Entry -> Open  Open ? Gap -> Open } }`;
const TYPES = "type MsgKey = opaque\ntype Body = opaque";
export interface Source { service: string; component: string }
/** One instance for each key. A body with w waits for a timer; one with n is refused once. Each refusal is noted in a second log, and a client can append through the component */
export const COPY: Source = {
  service: `${TYPES}
${ENTRIES}
${APPEND}
contract Put { key m: MsgKey  message Put(b: Body)  message Done  queue 2  protocol { initial Idle  Idle ? Put -> Wait  Wait ! Done -> Idle } }
contract Mail { message Send(b: Body)  queue 4  protocol { initial Idle  Idle ? Send -> Idle } }
service Copy {
  provides jobs: Entries
  provides adm: Put dedup
  requires out: Append
  requires tries: Append
  requires mail: Mail
  external pay(b: Body): bool
  external slow(b: Body): bool
  time { timer lag 1h }
  faults { log on jobs, log on out, log on tries }
}`,
  component: `component Map for Copy per m: MsgKey {
  var kept: Body
  timer later
  on jobs?Entry(b) {
    if slow(b) { kept = b  start later after 5s }
    else { if pay(b) { send out[m]!Entry(b)  send mail!Send(b)  send jobs!Ack } else { send tries[m]!Entry(b)  send jobs!Nack } }
  }
  on jobs?Truncated { send out[m]!Gap  send jobs!Ack }
  on later { send out[m]!Entry(kept)  send out[m]!Gap  send jobs!Ack }
  on adm?Put(b) { send out[m]!Entry(b)  send adm!Done }
}`,
};
/** One instance for all keys, with at most two at a time. What waits is ended by a message of the client, several keys in one step */
export const ALL: Source = {
  service: `${TYPES}
${ENTRIES}
${APPEND}
contract Adm { message Go  queue 1  protocol { initial Idle  Idle ? Go -> Idle } }
service Together {
  provides jobs: Entries max 2
  provides adm: Adm
  requires out: Append
  external pay(b: Body): bool
  external slow(b: Body): bool
  faults { log on jobs, log on out }
}`,
  component: `component Both for Together {
  var held: map MsgKey -> { b: Body } max 2
  on jobs[k]?Entry(b) {
    if slow(b) { held[k] = { b: b } }
    else { if pay(b) { send out[k]!Entry(b)  send jobs[k]!Ack } else { send jobs[k]!Nack } }
  }
  on jobs[k]?Truncated { send out[k]!Gap  send jobs[k]!Ack }
  on adm?Go { for k in held { send out[k]!Entry(held[k].b)  send jobs[k]!Ack  remove held[k] } }
}`,
};
/** One instance for all keys, with at most two at a time: a body with w is held until the client comes, and with n too it is noted in a second log; one with n alone needs nothing but its turn; and each other one appends */
export const SOME: Source = {
  service: ALL.service.replace("service Together", "service Some").replace("requires out: Append", "requires out: Append\n  requires tries: Append").replace("log on out", "log on out, log on tries"),
  component: `component Needs for Some {
  var held: set MsgKey max 2
  on jobs[k]?Entry(b) { if slow(b) { add k to held  if pay(b) { } else { send tries[k]!Entry(b) } } else { if pay(b) { send out[k]!Entry(b) }  send jobs[k]!Ack } }
  on jobs[k]?Truncated { send jobs[k]!Ack }
  on adm?Go { for k in held { send jobs[k]!Ack  remove k from held } }
}`,
};
/** Each entry asks a peer, which has five seconds to answer: then the contract says so, and that is appended */
export const ASKS: Source = {
  service: `${TYPES}
${ENTRIES}
${APPEND}
contract Bank { key m: MsgKey  message Debit  message Debited  message Unknown  queue 1  protocol { initial Idle  Idle ? Debit -> Wait  Wait ! Debited -> Idle  Wait after 5s ! Unknown -> Done } }
service Asks { provides jobs: Entries  requires bank: Bank max 2  requires out: Append  time { timer lag 1h }  faults { log on jobs, log on out } }`,
  component: `component Ask for Asks per m: MsgKey {
  on jobs?Entry(b) { send bank[m]!Debit  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
  on bank?Debited { }
  on bank?Unknown { send out[m]!Gap }
}`,
};
/** Each entry is appended under a new name: at once, by a timer where it has a w, or by the timeout of a contract where it has an n */
export const NAMES: Source = {
  service: ASKS.service.replace("service Asks", "service Names").replace("requires out: Append", "requires out: Append\n  external pay(b: Body): bool\n  external slow(b: Body): bool"),
  component: `component Name for Names per m: MsgKey {
  var kept: Body
  timer later
  on jobs?Entry(b) {
    kept = b
    if slow(b) { start later after 5s } else { if pay(b) { send out[m]!Entry(new) } else { send bank[m]!Debit }  send jobs!Ack }
  }
  on jobs?Truncated { send jobs!Ack }
  on later { send out[m]!Entry(new)  send jobs!Ack }
  on bank?Debited { }
  on bank?Unknown { send out[m]!Entry(new) }
}`,
};
/** Each entry has a time until which it can be taken, and it comes one hour before that at the earliest */
export const TIMED: Source = {
  service: `${TYPES}
contract Timed {
  key m: MsgKey
  message Entry(b: Body, by: time[0s..1h])
  message Truncated
  message Ack
  queue 1
  protocol { initial Ready  Ready ? Entry -> Working  Ready ? Truncated -> Working  Working ! Ack -> Done }
}
service Timed1 { provides jobs: Timed  time { timer lag 1h }  faults { log on jobs } }`,
  component: `component Until for Timed1 per m: MsgKey {
  on jobs?Entry(b, by) { send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
}`,
};
/** the same, and each entry has its `Ack` two hours after it was taken: by then it is past its time */
export const LATE: Source = {
  service: TIMED.service.replace("lag 1h", "lag 1min"),
  component: `component After for Timed1 per m: MsgKey {
  timer done
  on jobs?Entry(b, by) { start done after 2h }
  on jobs?Truncated { send jobs!Ack }
  on done { send jobs!Ack }
}`,
};
/** A contract that is not closed: after the `Ack` the component still has something to say */
export const GOES_ON: Source = {
  service: `${TYPES}
contract More { key m: MsgKey  message Entry(b: Body)  message Ack  message Part  queue 2  protocol { initial Ready  Ready ? Entry -> Working  Working ! Ack -> More  More ! Part -> Done } }
contract Adm { message Go  queue 1  protocol { initial Idle  Idle ? Go -> Idle } }
service Open { provides jobs: More max 2  provides adm: Adm  faults { log on jobs } }`,
  component: `component Later for Open {
  var owes: set MsgKey max 2
  on jobs[k]?Entry(b) { add k to owes  send jobs[k]!Ack }
  on adm?Go { for k in owes { send jobs[k]!Part  remove k from owes } }
}`,
};
/** one port whose entries have one field of this type */
export const windowOf = (field: string, more: string): Source => ({
  service: `type MsgKey = opaque
type Day = date 1d in @2026-01-01 .. @2026-12-31 zone +00:00
type H = timeline back 2 max 1
contract W { key m: MsgKey  message Entry(v: ${field})  message Truncated  message Ack  queue 1  protocol { initial Ready  Ready ? Entry -> Working  Ready ? Truncated -> Working  Working ! Ack -> Done } }
service Window { provides jobs: W${more}  faults { log on jobs } }`,
  component: `component Win for Window per m: MsgKey { on jobs?Entry(v) { send jobs!Ack } on jobs?Truncated { send jobs!Ack } }`,
});
/** A message of the log, and one of a client, are each told to a peer, on a port of its own */
export const POSTS: Source = {
  service: `${TYPES}
${ENTRIES}
contract Put { key m: MsgKey  message Put(b: Body)  message Done  queue 2  protocol { initial Idle  Idle ? Put -> Wait  Wait ! Done -> Idle } }
contract Mail { message Send(b: Body)  queue 4  protocol { initial Idle  Idle ? Send -> Idle } }
service Posts { provides jobs: Entries  provides adm: Put dedup  requires mail: Mail  requires fax: Mail  faults { log on jobs } }`,
  component: `component Post for Posts per m: MsgKey {
  on jobs?Entry(b) { send mail!Send(b)  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
  on adm?Put(b) { send fax!Send(b)  send adm!Done }
}`,
};
/** The same, where one message to a peer can be lost */
export const LOSES: Source = { service: POSTS.service.replace("service Posts", "service Loses").replace("log on jobs }", "log on jobs, loss 1 on mail }"), component: POSTS.component.replace("component Post for Posts", "component Lost for Loses") };
/** One port reads a log, another one is a broker's, which sends again what has no `Ack`, and a third one appends. While a job of the broker has no answer, each entry of the log is appended and told to the broker, in a message that is no answer, and
 *  has its own `Ack`. The client ends the job, and one that is short ends at once */
export const BOTH: Source = {
  service: `${TYPES}
${ENTRIES}
${APPEND}
contract Work { key m: MsgKey  message Job  message Short  message Note(b: Body)  message Ack  message Nack  queue 4  protocol { initial R  R ? Job -> W  R ? Short -> W  W ! Note -> W  W ! Ack -> D  W ! Nack -> R } }
contract Cli { key m: MsgKey  message Tell(b: Body)  message End  message Done  queue 2  protocol { initial Idle  Idle ? Tell -> Wait  Idle ? End -> Wait  Wait ! Done -> Idle } }
service Both2 { provides jobs: Entries  provides work: Work  provides cli: Cli  requires out: Append  faults { log on jobs, log on out, redeliver on work, dead_letter 3 on work, loss 2 on work } }`,
  component: `component Two for Both2 per m: MsgKey {
  on work?Job { }
  on work?Short { send work!Ack }
  on jobs?Entry(b) { send out[m]!Entry(b)  send work!Note(b)  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
  on cli?Tell(b) { send out[m]!Entry(b)  send cli!Done }
  on cli?End { send work!Ack  send cli!Done }
}`,
};
/** A message of a client is told to a peer, which answers with one of its own. No log is here */
export const PLAIN: Source = {
  service: `${TYPES}
contract Put { key m: MsgKey  message Put(b: Body)  message Done  queue 2  protocol { initial Idle  Idle ? Put -> Wait  Wait ! Done -> Idle } }
contract Fax { message Send(b: Body)  message Sent  queue 4  protocol { initial Idle  Idle ? Send -> Wait  Wait ! Sent -> Idle } }
service Plain { provides adm: Put dedup  requires fax: Fax }`,
  component: `component Alone for Plain per m: MsgKey {
  on adm?Put(b) { send fax!Send(b)  send adm!Done }
  on fax?Sent { }
}`,
};
/** Each message of a client is told to a peer in a conversation of its own, in two messages, which go together; the peer answers once it has the first. No log is here */
export const PAIR: Source = {
  service: `${TYPES}
contract Put { key m: MsgKey  message Put(b: Body)  message Done  queue 2  protocol { initial Idle  Idle ? Put -> Wait  Wait ! Done -> Idle } }
contract Fax { key b: Body  message Send  message More  message Sent  queue 4  protocol { initial Idle  Idle ? Send -> Wait  Wait ? More -> Both  Wait ! Sent -> Late  Both ! Sent -> Done  Late ? More -> Done } }
service Pairs { provides adm: Put dedup  requires fax: Fax max 4 }`,
  component: `component Pair for Pairs per m: MsgKey {
  on adm?Put(b) { send fax[b]!Send  send fax[b]!More  send adm!Done }
  on fax?Sent { }
}`,
};
/** The reader of what the others append */
export const SINK: Source = {
  service: `${TYPES}
${ENTRIES.replace("message Truncated", "message Gap\n  message Truncated").replace("Ready ? Truncated -> Working", "Ready ? Truncated -> Working  Ready ? Gap -> Working")}
service Sink { provides jobs: Entries  faults { log on jobs } }`,
  component: `component Last for Sink per m: MsgKey {
  on jobs?Entry(b) { send jobs!Ack }
  on jobs?Gap { send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
}`,
};

/** a component that is served: its program, as the checker and as the generator have it, and its logs */
export interface Program { name?: string; source: Source; service: RService; component: RComponent; generated: Generated; reads: Record<string, string>; appends: Record<string, string> }

// ---------------------------------------------------------------- the book
interface Ever { at: Position; key: Key; body: Json; gone?: true; passed?: true }
/** what a group was given of one key: up to which of its messages it is done, and what it has in hand */
interface Given { done: number; hand?: { at: Position; mark: boolean; told: number } }
/** What a step did, until the store takes it */
export interface Plan { p: Served; x: string; acts: Action[]; answers: boolean[]; events: string[]; after: InstanceData; sends: [log: string, key: Key, body: Json][]; hand?: { port: string; key: Key; at: Position; mark: boolean; held: boolean } }
interface Model { sem: Semantics; s: State }

/** the run was killed */
export class Killed extends Error {}
/** what the reader asked for threw, once */
export class Trip extends Error {}
export class Wrong extends Error {}
interface Payload { inst: InstanceData; out: Outbound[] }
export interface Served { prog: Program; name: string; store: StoreModule.MemoryStore; rt: InstanceType<typeof RuntimeModule.Runtime>; r: ReaderModule.Reader }
/** What is done wrong on purpose, as the controls of Theorem 3 */
export type Control = "the appends in a second commit" | "the appends before the commit" | "the answers in a second commit";
export interface Setting { limits?: Record<string, Partial<Limits>>; killAt?: number; fullAt?: number; /** the call of this number that the reader makes, to the store, to a clock or to its host, throws, and the run goes on */ tripAt?: number; control?: Control; again?: number; max?: number; stall?: { times: number; ms: number }; skew?: () => number; /** what is done to the store before a run has it */ store?: (s: StoreModule.MemoryStore) => void; /** another store, which is fenced, for one run alone: with its generation */ on?: { store: StoreModule.MemoryStore; g: number }; texts?: ReadonlyMap<string, number> }
export const LARGEST = 4096;

export class World {
  readonly store: StoreModule.MemoryStore;
  now = 1_000; g = 0; n = 0;
  /** how many points a run has passed at which it can be killed; and how many commits were asked for */
  points = 0; commits = 0;
  /** how many calls the reader has made of what it was given; whether one of them threw in this entry; and how many commits of steps were made */
  calls = 0; tripped = false; steps = 0;
  /** the calls that were made in no turn: a step of a client, of a timer or of the mail, or a record from outside */
  readonly apart: number[] = []; private turning = false;
  /** the first call after each commit that was made */
  readonly next: number[] = [];
  logs!: ReaderModule.Logs;
  served: Served[] = [];
  readonly told: string[] = [];
  /** each message that a step on record was given, in the order of the commits */
  readonly order: string[] = [];
  /** the bodies that are refused as long as they are here */
  readonly always = new Set<string>();
  /** the components take nothing in this run */
  off = false;
  /** what was ever appended, by log; what each group was given; the model of each instance */
  readonly ever = new Map<string, Ever[]>();
  readonly given = new Map<string, Given>();
  readonly models = new Map<string, Model>();
  /** of each instance, the actions of the model: for `viz run` */
  readonly acts = new Map<string, { act: Action; answers: boolean[] }[]>();
  /** the bodies that a step on record was refused for: the next time they are not */
  protected readonly refused = new Set<string>();
  /** what a client, and the peer of the mail, were told under an id: a copy is told the same, also by the next run */
  protected readonly said = new Map<string, string>();
  private answers: boolean[] = [];
  protected plan: Plan | undefined;
  /** the instance of a component that is not `per` key */
  readonly one: string = "one";
  /** the body for which the step that is being made was refused */
  protected no: string | undefined;
  constructor(readonly kit: Kit, readonly programs: Program[], readonly o: Setting = {}) {
    this.store = o.on?.store ?? new kit.store.MemoryStore({ id: "5".repeat(32) });
    this.watch(this.store);
    for (const p of programs) if (p.name !== undefined) this.watch(this.store.view(p.name));
    this.g = o.on?.g ?? 1;
    if (!o.on && this.store.fence(this.g) !== "ok") throw new Error("the store is not given");
    this.now = Math.max(this.now, this.store.times().least);
    const names = new Set(programs.flatMap((p) => [...Object.values(p.reads), ...Object.values(p.appends)]));
    for (const name of names) this.ever.set(name, []);
    if (this.store.logs().length) return;
    for (const name of names) {
      const r = kit.rules.make({ id: `log-${name}`, limits: { largest: LARGEST, ...o.limits?.[name] }, type: null });
      this.put(name, r);
    }
    for (const p of programs) for (const [port, log] of Object.entries(p.reads)) this.put(log, kit.rules.register(this.store.log(log)!, { name: `${p.component.name}.${port}`, id: `g-${p.name ?? ""}-${port}`, component: p.component.name, set: `set-${p.name ?? ""}`, tells: true, place: "beginning" }));
  }
  private put(name: string, r: { changes: Change[] } | { refused: string }): void {
    if ("refused" in r) throw new Error(r.refused);
    const c = this.id(), { part } = this.kit.store.partOf(name, this.store.log(name), r.changes, { gen: this.g, c });
    if (this.store.change(this.g, { c, clock: { now: this.now, next: this.now + 60_000 }, log: part }) !== "ok") throw new Error("not made");
  }
  /** a group that nobody serves: a log with the policy "refuse" keeps for it what it has not done */
  holds(log: string, group: string): void { this.change(log, (l) => this.kit.rules.register(l, { name: group, id: group, component: group, set: group, tells: false, place: "beginning" })); }
  /** it has done the next `n` records */
  frees(log: string, group: string, n: number): void { this.change(log, (l) => ({ changes: [{ do: "floor", group, piece: 0, to: l.groups.find((g) => g.id === group)!.floors[0]! + n }] })); }
  removes(log: string, group: string): void { this.change(log, (l) => ({ changes: this.kit.rules.remove(l, group) })); }
  private change(log: string, f: (l: Log) => { changes: Change[] } | { refused: string }): void { if (!this.logs.change(log, (l) => { const r = f(l); if ("refused" in r) throw new Error(r.refused); return r.changes; })) throw new Error(`nothing was changed in ${log}`); }
  /** an orderly stop */
  stop(): void { this.logs.stop(); }
  id(): string { return `n${this.g}.${++this.n}`; }
  point(): void { if (this.points++ === this.o.killAt) { this.o.killAt = undefined; throw new Killed(); } }

  /** the store tells the book what it took, and a run can be killed before it is asked and after it has answered */
  private watch(s: StoreModule.MemoryStore): void {
    const commit = s.commit.bind(s), change = s.change.bind(s), ask = (logs: readonly { log: string; changes: readonly Change[] }[], f: () => ReturnType<typeof commit>): ReturnType<typeof commit> => {
      this.point();
      if (this.commits++ === this.o.fullAt) { this.plan = this.no = undefined; return "full"; }
      const r = this.asks(f);
      // (the step is made again later, and is another one then)
      if (r === "full") this.plan = this.no = undefined;
      if (r === "ok") { this.took(logs); this.next.push(this.calls); }
      this.point();
      return r;
    };
    s.commit = (x, v, g, T) => {
      // (a step has a record leave only for what it appends. One that brought no body would be written while the disk is full, and could not wait its turn there (`Logs.atDisk`))
      for (const { log, changes } of T.logs ?? []) if (changes.some((c) => c.do === "leave") && !changes.some((c) => c.do === "append")) throw new Wrong(`a step of ${x} has a record of ${log} leave, and brings no body there`);
      this.before(s, x, T); return ask(T.logs ?? [], () => { const r = commit(x, v, g, T); if (r === "ok") this.steps++; return r; });
    };
    s.change = (g, T) => (this.served.length || this.g > 1 ? ask(T.log ? [T.log] : [], () => change(g, T)) : change(g, T));
  }

  /** the store is asked */
  asks: (f: () => CommitResult) => CommitResult = (f) => f();
  /** a commit that the store is asked for, where the world does not make it itself */
  protected before(_s: StoreModule.MemoryStore, _x: string, _T: Txn): void { /* (`commit` has said what it is) */ }

  // -------------------------------- a run
  /** the run on the logs */
  protected begins(): void {
    const { kit, o } = this;
    if (!o.on && this.store.fence(++this.g) !== "ok") throw new Error("the store is not given");
    this.plan = this.no = undefined;
    const from = this.now;
    o.store?.(this.store);
    this.logs = new kit.reader.Logs(this.trips({
      store: this.trips(this.store), g: this.g, id: () => this.id(), now: () => this.now + (o.skew?.() ?? 0), lasts: () => this.now - from, lost: () => { this.told.push("lost"); },
      stalled: (s) => this.told.push(`stalled ${s.port} ${s.key} ${s.at[3]} ${s.why} ${s.times}`), shut: (s) => this.told.push(`shut ${s.open - s.shut} ${s.lasted}`), full: (f) => this.told.push(`full ${f.log} ${f.group ?? ""}`),
    } satisfies ConstructorParameters<typeof ReaderModule.Logs>[0]));
    const { logs } = this, turn = logs.turn.bind(logs);
    logs.turn = () => { this.turning = true; try { return turn(); } finally { this.turning = false; } };
    // (a host makes what threw again. A turn came to nothing; of a record from outside it looks whether it is there)
    if (o.tripAt === undefined) return;
    const its = logs.turn, append = logs.append.bind(logs), sound = logs.sound.bind(logs);
    logs.turn = () => this.again(its, () => ({ did: true }));
    logs.append = (...a) => (this.turning ? append(...a) : this.again(() => append(...a), () => "full"));
    logs.sound = () => this.again(sound);
  }
  /** what is called of it is counted, and one call throws */
  private trips<T extends object>(of: T): T {
    return new Proxy(of, { get: (t, k) => { const v = Reflect.get(t, k) as unknown; return typeof v !== "function" ? v : (...a: unknown[]) => { if (!this.turning) this.apart.push(this.calls); if (this.calls++ === this.o.tripAt) { this.tripped = true; throw new Trip(`the call ${this.calls - 1}, of ${String(k)}`); } return (v as (...q: unknown[]) => unknown).apply(t, a); }; } });
  }
  /** an entry of the host. One that threw is made again, or is over: then `or` says what it came to */
  protected again<T>(f: () => T, or?: () => T | undefined): T {
    for (;;) {
      this.tripped = false;
      try { return f(); } catch (e) { if (!this.tripped && !(e instanceof Trip)) throw e; const r = or?.(); if (r !== undefined) return r; }
    }
  }
  /** what a host does where something can throw: another run where this one does not begin; and a client does not ask again for what is on record */
  trying(): this {
    const open = this.open.bind(this), client = this.client.bind(this), timers = this.timers.bind(this), mail = this.mail.bind(this);
    this.open = () => this.again(open);
    this.client = (s, x, port, msg, values, opts = { id: `own-${++this.n}` }) => { const { steps } = this; return this.again(() => client(s, x, port, msg, values, opts), () => (this.steps > steps ? { outcome: "received", events: [], sent: [] } : undefined)); };
    this.timers = (s, x) => this.again(() => timers(s, x), () => true);
    this.mail = () => this.again(mail, () => true);
    return this;
  }
  /** what the binding says of a component */
  protected bound(prog: Program): Omit<ReaderModule.Served, "instance" | "step"> {
    const { o } = this, name = prog.name ?? "";
    return {
      ...(prog.name !== undefined && { component: prog.name }), set: `set-${name}`, service: prog.service, ...(o.texts && { texts: o.texts }),
      reads: new Map(Object.entries(prog.reads).map(([port, log]) => [port, { log, group: `g-${name}-${port}`, again: o.again ?? 2_000, stall: o.stall ?? { times: 3, ms: 60_000 } }])), appends: new Map(Object.entries(prog.appends)),
      given: (_port, body) => { const [msg, ...values] = body as [string, ...Json[]]; return { msg, values }; }, body: (_port, msg, values) => [msg, ...values] as Json,
    };
  }
  open(): this {
    const { kit } = this;
    this.begins();
    this.served = this.programs.map((prog): Served => {
      const store = prog.name === undefined ? this.store : this.store.view(prog.name), opts = {
        clock: () => this.now, externals: { pay: (b: Value) => this.answer("pay", String(b)), slow: (b: Value) => this.answer("slow", String(b)) },
        fresh: "model" as const, onBreach: (x: string, b: string[]) => { throw new Wrong(`${x}: ${b.join(", ")}`); },
      };
      kit.native.nativeOf.add(opts);
      const s = { prog, name: prog.name ?? "", store, rt: new kit.runtime.Runtime(prog.generated, opts) } as Served, per = !!prog.component.per;
      s.r = this.logs.serve({
        ...this.bound(prog), of: store.component,
        instance: (_port, key) => (per ? String(key).slice(1) : this.one),
        step: (x, port, key) => this.hands(s, x, port, key),
      });
      return s;
    });
    return this;
  }
  /** what a host function answers: by the body, and for one with n by what is on record, so that a step which is made again hears the same */
  protected answer(name: "pay" | "slow", b: string): boolean {
    let r = name === "slow" && b.includes("w");
    if (name === "pay" && !(r = !this.always.has(b) && (!b.includes("n") || this.refused.has(b)))) this.no = b;
    this.answers.push(r);
    return r;
  }

  // -------------------------------- C1 to C4: what the durable runtime does
  protected read(s: Served, x: string): { D: Snapshot; was: Payload | null } { const D = s.store.read(x); return { D, was: D.state ? D.state.payload as unknown as Payload : null }; }
  /** a step begins from what is on record, and nothing is left of one that was not made */
  private put0(s: Served, x: string, was: Payload | null): void { s.rt.importInstance(x, was ? JSON.parse(J(was.inst)) as InstanceData : null); this.answers = []; this.no = undefined; this.plan = undefined; }
  /** C1: one hand-over */
  hands(s: Served, x: string, port: string, key: Value): Delivery | "room" | "none" | "off" {
    if (this.off) return "off";
    const { D, was } = this.read(s, x), h = s.r.hand(port, key);
    this.point();
    if (!h) return "none";
    this.put0(s, x, was);
    const o = s.rt.take(x, port, key, h);
    if (o.outcome === "deferred" || o.outcome === "violation") return o;
    // (an instant of a message is drawn by the model at its delivery, from the time that it is then)
    const fields = s.prog.service.ports.find((q) => q.name === port)!.contract.messages.get(h.msg)!.fields, times = h.values.flatMap((q, i) => (fields[i]!.type.k === "time" ? [(q as number) - this.now] : []));
    const acts: Action[] = [h.held ? { type: "redeliver", port, key } : { type: "env_send", port, key, msg: h.msg, values: h.values as Value[] }, { type: "deliver", port, key, ...(times.length && { times }) }];
    const hand = { port, key: J(key), at: h.read.at, mark: !!h.read.mark, held: !!h.held };
    return this.commit(s, x, D, was, o, acts, { hand, h, who: s.r.who(x, port, key) }) === "room" ? "room" : o;
  }
  /** C2: the commit of a step. C3: without room nothing is left of it */
  private commit(s: Served, x: string, D: Snapshot, was: Payload | null, o: Delivery, acts: Action[], with_: { hand?: Plan["hand"]; h?: ReaderModule.Hand; who?: string; out?: Outbound[] } = {}): "ok" | "room" {
    const { kit } = this, after = s.rt.exportInstance(x)!, did = s.r.did(was?.inst ?? null, after, o.sent, with_.h), v = (D.state?.v ?? 0) + 1, c = this.id();
    const mine = (q: Outbound): boolean => Object.hasOwn(s.prog.appends, q.port), sends = o.sent.filter(mine).map((q): Plan["sends"][number] => [s.prog.appends[q.port]!, J(q.key), [q.msg, ...q.values] as Json]);
    this.plan = { p: s, x, acts, answers: this.answers, events: o.events.map((e) => J([e.port, e.dir, e.msg, e.values])), after, sends, ...(with_.hand && { hand: with_.hand }) };
    this.point();
    const payload = { inst: after, out: [...(with_.out ?? was?.out ?? []), ...did.rest.filter((q) => q.port !== "adm")] } as unknown as Json, late: typeof did = { ...did, ends: [], appends: [] };
    if (this.o.control === "the appends in a second commit") { late.appends = did.appends; did.appends = []; }
    if (this.o.control === "the answers in a second commit") { late.ends = did.ends; did.ends = []; }
    if (this.o.control === "the appends before the commit" && did.appends.length) { for (const a of did.appends) if (this.logs.append(a.log, [a]) === "full") throw new Wrong("full"); did.appends = []; }
    for (;;) {
      const part = s.r.part(x, v, c, did, with_.who);
      if (part === "full") { this.put0(s, x, was); return "room"; }
      if ("stale" in part) throw new Wrong(part.stale.join());
      this.point();
      const T = kit.store.prepare({ read: D, c, g: this.g, payload, step: with_.h ? "log" : "in", index: new Set(), acked: new Set(), firstOfRun: false, ...(part.logs && { logs: part.logs }), clock: part.clock });
      const res = s.r.commit(T, did, with_.who, () => s.store.commit(x, v - 1, this.g, T));
      if (res === "conflict" && s.r.moved(part)) continue;
      const wrong = s.r.after(x, res, part, did, res === "ok" ? s.store.read(x) : undefined);
      if (wrong.length) throw new Wrong(wrong.join("; "));
      if (res === "full") { this.put0(s, x, was); return "room"; }
      if (res !== "ok") throw new Wrong(`the commit is answered ${res}`);
      this.point();
      if (late.ends.length || late.appends.length) {
        const D2 = s.store.read(x), c2 = this.id(), p2 = s.r.part(x, v + 1, c2, late);
        if (p2 === "full" || "stale" in p2) throw new Wrong("the second commit");
        if (s.store.commit(x, v, this.g, kit.store.prepare({ read: D2, c: c2, g: this.g, payload, step: "in", index: new Set(), acked: new Set(), firstOfRun: false, ...(p2.logs && { logs: p2.logs }), clock: p2.clock })) !== "ok") throw new Wrong("the second commit");
        s.r.after(x, "ok", p2, late, s.store.read(x));
      }
      return "ok";
    }
  }
  /** C3: a message of a client. Without room it is told at once: 503, and nothing of it is kept */
  client(s: Served, x: string, port: string, msg: string, values: Value[], opts: { id: string; key?: string } = { id: `own-${++this.n}` }): Delivery | "room" {
    const { D, was } = this.read(s, x);
    this.put0(s, x, was);
    const o = s.rt.receive(x, port, msg, values, opts), name = `${s.name} ${x} ${port} ${opts.id}`;
    if (o.outcome === "replayed") this.says(name, o, port);
    if (o.outcome !== "received") return o;
    // (the client has each answer before it asks for more, so nothing of this port is on its way)
    const key = opts.key !== undefined ? { key: opts.key } : {}, acts: Action[] = [{ type: "env_send", port, msg, values, ...key }, { type: "deliver", port, ...key }];
    for (const q of o.sent) if (q.port === port) { s.rt.settle(x, port, q.id); acts.push({ type: "env_receive", port, ...key }); }
    if (this.commit(s, x, D, was, o, acts) === "room") return "room";
    this.says(name, o, port);
    return o;
  }
  protected says(name: string, o: Pick<Delivery, "sent">, port: string): void {
    const now = J(o.sent.filter((q) => q.port === port).map((q) => [q.id, q.msg, q.values])), had = this.said.get(name);
    if (had !== undefined && had !== now) throw new Wrong(`${name} was told ${had}, and its copy is told ${now}`);
    this.said.set(name, now);
  }
  /** the mail of an instance is taken by its peer: a commit that settles something, and says nothing to a log */
  settle(s: Served, x: string): "ok" | "room" | "none" {
    const { D, was } = this.read(s, x), q = was?.out[0];
    if (!q) return "none";
    this.says(`mail ${q.id}`, { sent: [q] }, q.port);
    this.point();
    this.put0(s, x, was);
    s.rt.settle(x, q.port, q.id);
    return this.commit(s, x, D, was, { outcome: "ignored", events: [], sent: [] }, [{ type: "env_receive", port: q.port }], { out: was!.out.slice(1) });
  }
  /** all the mail that there is, in every instance */
  mail(): boolean { let did = false; for (const s of this.served) for (const x of s.store.list()) for (let r = this.settle(s, x); r !== "none"; r = this.settle(s, x)) did = true; return did; }
  /** the timers that are due; one whose step finds no room waits for it in the line of the steps (C3) */
  timers(s: Served, x: string): boolean {
    const { was } = this.read(s, x);
    for (const [, t] of was?.inst.due ?? []) if (t.at <= this.now && this.timer(s, x, t as never)) return true;
    return false;
  }
  private timer(s: Served, x: string, t: { timer: string; generation: number; at: number }): boolean {
    const who = J([s.name, x, t.timer, t.generation]), { D, was } = this.read(s, x);
    if (this.waits.has(who)) return false;
    this.put0(s, x, was);
    const o = s.rt.fire(x, t.timer, t.generation);
    if (o.outcome !== "received") return false;
    if (this.commit(s, x, D, was, o, [{ type: "timer", timer: t.timer }], { who }) === "room") { this.waits.add(who); s.r.waits(who, () => { this.waits.delete(who); this.timer(s, x, t); }); }
    return true;
  }
  /** when the next timer of an instance is due */
  due(s: Served, x: string): number | undefined { const at = Math.min(...(this.read(s, x).was?.inst.due ?? []).map(([, t]) => t.at)); return at === Infinity ? undefined : at; }
  /** the timers that wait for room, in this run */
  private waits = new Set<string>();

  /** everything that there is to do without a client: until nothing is left, and the time goes on where something waits for it */
  quiet(most = 20_000): this {
    for (let n = 0; n < most; n++) {
      const t = this.logs.turn();
      if (t.did) continue;
      let did = false;
      for (const s of this.served) for (const x of s.store.list()) if (this.timers(s, x)) did = true;
      if (this.mail()) did = true;
      if (did) continue;
      const due = this.served.flatMap((s) => s.store.list().flatMap((x) => (this.read(s, x).was?.inst.due ?? []).map(([, d]) => d.at))).filter((at) => at > this.now), at = Math.min(...due, t.at ?? Infinity);
      if (at === Infinity || (!due.length && this.idle())) return this;
      this.now = Math.max(at, this.now + 1);
    }
    throw new Wrong(`it does not come to rest: ${this.told.slice(-3).join("; ")}${this.hears()}`);
  }
  /** what a host was told besides, for the text of an error */
  protected hears(): string { return ""; }
  /** whether nothing is left that a group has not done */
  idle(): boolean { return this.served.every((s) => Object.values(s.prog.reads).every((name) => { const log = this.store.log(name)!; return log.groups.every((g) => g.rows.size === 0 || [...g.rows.values()].every((r) => !r.h && !r.m)) && log.groups.every((g) => [...log.pieces[0]!.records.from(g.floors[0]!)].every((e) => this.kit.rules.done(g, e))); })); }
  /** a run that goes through: it is killed once where the setting says, and another one goes on */
  all(f: (w: World) => void): this {
    try { this.open(); f(this); } catch (e) { if (!(e instanceof Killed)) throw e; this.waits.clear(); this.open(); f(this); }
    return this;
  }

  // -------------------------------- the book
  /** the store took a commit */
  protected took(logs: readonly { log: string; changes: readonly Change[] }[]): void {
    if (this.plan && this.no !== undefined) this.refused.add(this.no);
    this.no = undefined;
    // (a control is told by what the run comes to, and not here)
    const plan = this.o.control ? undefined : this.plan, sent = plan?.sends.slice() ?? [];
    this.plan = undefined;
    if (plan?.hand) this.order.push(`${plan.p.name} ${plan.hand.port} ${(JSON.parse(plan.hand.key) as string).slice(1)} ${plan.hand.at[3]}${plan.hand.mark ? " gap" : ""}${plan.hand.held ? " again" : ""}`);
    for (const { log, changes } of logs) {
      const l = this.ever.get(log)!;
      for (const c of changes) {
        if (c.do === "leave") l[c.at[3]]!.gone = true;
        if (c.do !== "append") continue;
        l.push({ at: [0, 0, 0, l.length], key: c.key, body: c.body });
        if (!plan) continue;
        const i = sent.findIndex(([to]) => to === log), s = sent.splice(i, 1)[0];
        if (i < 0 || J(s) !== J([log, c.key, c.body])) throw new Wrong(`Theorem 3: ${plan.x} appended ${J([log, c.key, c.body])}, and sent ${J(s ?? null)}`);
      }
    }
    if (sent.length) throw new Wrong(`Theorem 3: ${plan!.x} sent ${J(sent)}, and it is in no log`);
    for (const { log, changes } of logs) for (const c of changes) if (c.do === "row" && c.row?.m && !this.ever.get(log)![c.row.m[3]]!.gone) this.ever.get(log)![c.row.m[3]]!.passed = true;
    if (plan) { this.model(plan); this.follow(plan, logs); }
  }
  /** Theorem 1, second half: of each key everything once and in order, or told as gone */
  private follow({ p, x, hand, after }: Plan, _logs: unknown): void {
    for (const [port, log] of Object.entries(p.prog.reads)) {
      const i = p.prog.service.ports.findIndex((q) => q.name === port), has = new Set((after.state.cv![i] ?? []).filter((c) => c.rd).map((c) => J(c.k)));
      const of = (key: Key): Given => { const n = J([p.name, port, key]); let g = this.given.get(n); if (!g) this.given.set(n, g = { done: -1 }); return g; };
      if (hand?.port === port) {
        const g = of(hand.key), open = this.ever.get(log)!.filter((e) => e.key === hand.key && e.at[3] > g.done), at = hand.at[3];
        const say = (why: string): never => { throw new Wrong(`Theorem 1: ${x} is given ${hand.mark ? "the marker" : "the record"} ${at} of ${hand.key} ${hand.held ? "again" : "as new"}, and ${why}`); };
        if (hand.held) { if (g.hand?.at[3] !== at || g.hand.mark !== hand.mark) say(`it had ${J(g.hand ?? null)}`); } else {
          if (g.hand) say(`it still has ${J(g.hand)}`);
          if (!open.length || at < open[0]!.at[3]) say("nothing of it is open there");
          const missing = open.filter((e) => e.at[3] <= at);
          if (hand.mark ? missing.some((e) => !e.gone && !e.passed) : missing.length !== 1) say(`${J(missing.map((e) => e.at[3]))} are open up to it`);
        }
        g.hand = { at: hand.at, mark: hand.mark, told: at };
      }
      for (const [n, g] of this.given) { const [c, q, key] = JSON.parse(n) as [string, string, Key]; if (c === p.name && q === port && g.hand && this.holder(p, key) === x && !has.has(key)) { g.done = g.hand.told; delete g.hand; } }
    }
  }
  protected holder(p: Served, key: Key): string { return p.prog.component.per ? (JSON.parse(key) as string).slice(1) : this.one; }
  /** the conversations that are compared */
  protected sides(p: Program, s: State): unknown { return conversations(s, p.service); }
  /** N5: the same step in the model: each action is one that it allows there, and the events and the state are the same */
  private model({ p, x, acts, answers, events, after }: Plan): void {
    const id = `${p.name}|${x}`, { service, component } = p.prog;
    let m = this.models.get(id);
    if (!m) {
      const impl = new DslComponent(component, service), sem = new Semantics(service, impl, { ...(component.per ? { per: component.per.type } : {}), timers: component.timers ?? [], entryTimers: entryTimersOf(impl.variables()) });
      const s = (sem.initial(component.per ? { key: x[0] === "#" ? x : `#${x}` } : {}) as { state: State }).state;
      this.models.set(id, m = { sem, s });
      this.acts.set(id, []);
    }
    const timed = m.s.now !== undefined, all: string[] = [], seen = (s: State): string => sorted([s.v, this.sides(p.prog, s), timed ? s.tm : null, s.mon]);
    const list = [...(timed && after.state.now! > m.s.now! ? [{ type: "advance", ms: after.state.now! - m.s.now! } as Action] : []), ...acts];
    const go = (a: Action): void => {
      let r: ReturnType<Semantics["step"]>;
      try { r = m.sem.step(m.s, a, a.type === "deliver" || a.type === "timer" ? answers : []); } catch (e) { throw new Wrong(`N5: the model of ${x} does not allow ${J(a)}: ${(e as Error).message}`); }
      if (r.k !== "ok") throw new Wrong(`N5: the model of ${x} makes ${J(r).slice(0, 300)} of ${J(a)}`);
      all.push(...r.events.map((e) => J([e.port, e.dir, e.msg, e.values])));
      m.s = r.state;
      this.acts.get(id)!.push({ act: a, answers: a.type === "deliver" || a.type === "timer" ? answers : [] });
    };
    for (const a of list) go(a);
    // (the log takes each answer at once)
    for (const port of Object.keys(p.prog.reads)) { const i = service.ports.findIndex((q) => q.name === port); for (let c = m.s.cv![i].find((y) => y.co.length); c; c = m.s.cv![i].find((y) => y.co.length)) go({ type: "env_receive", port, key: c.k } as Action); }
    if (J(all) !== J(events)) throw new Wrong(`N5: the events of ${x} are ${events.join(" ")}, and in the model ${all.join(" ")}`);
    const [one, two] = [seen(after.state), seen(m.s)];
    if (one !== two) throw new Wrong(`N5: the state of ${x} is\n${one}\nand in the model\n${two}`);
  }
  /** At the end: each message is done; the logs are sound; and no runtime keeps an id, a place or a message of a port that reads */
  end(): void {
    if (this.o.control) return;
    for (const s of this.served) {
      for (const [port, log] of Object.entries(s.prog.reads)) {
        for (const key of new Set(this.ever.get(log)!.map((e) => e.key))) {
          const g = this.given.get(J([s.name, port, key])), last = this.ever.get(log)!.filter((e) => e.key === key).at(-1)!.at[3];
          if (g?.hand || (g?.done ?? -1) < last) throw new Wrong(`the record ${last} of ${key} in ${log} is not done by ${s.prog.component.name}: ${J(g ?? null)}`);
        }
        for (const x of s.store.list()) { const { was } = this.read(s, x); if (was!.out.length) throw new Wrong(`${x} still has mail: ${J(was!.out)}`); const found = this.kept(s, was!.inst, port); if (found) throw new Wrong(`${x} keeps ${found}`); }
      }
    }
    const bad = this.logs.sound();
    if (bad.length) throw new Wrong(bad.join("; "));
  }
  private kept(s: Served, d: InstanceData, port: string): string | undefined {
    const i = s.prog.service.ports.findIndex((p) => p.name === port), of = (qk: string): boolean => qk.startsWith(`${i}|`);
    if (d.inflight.some(([qk, l]) => of(qk) && l.length)) return `what is on its way: ${J(d.inflight)}`;
    if (d.seen[i]?.length) return `ids: ${J(d.seen[i])}`;
    if (d.peer.some(([qk]) => of(qk))) return `a side of the peer: ${J(d.peer)}`;
    return d.broker ? `a ledger: ${J(d.broker)}` : undefined;
  }
  /** what each log has, key by key, and each instance: the same after a run that was killed as after one that was not */
  result(): string { return sorted([[...this.ever].map(([name, l]) => { const by: Record<string, Json[]> = {}; for (const e of l) (by[e.key] ??= []).push(e.body); return [name, Object.entries(by).sort(([a], [b]) => (a < b ? -1 : 1))]; }), this.served.map((s) => s.store.list().sort().map((x) => [x, this.read(s, x).was!.inst.state.v]))]); }
}
export const worldOf = (kit: Kit, programs: Program[], o: Setting = {}): World => kit.world?.(programs, o) ?? new World(kit, programs, o);

/** what goes in, and the clients */
export function script(w: World, n = 0): void {
  const copyOf = w.served.find((s) => s.name === "copy"), allOf = w.served.find((s) => s.name === "all");
  const put = (key: string, body: string, at: number): void => { if (w.ever.get("in")!.length > at) return; if (w.logs.append("in", [{ log: "in", key: JSON.stringify(key), body: ["Entry", body] }] as never) === "full") put(key, body, at); };
  ["a:1", "a:n1", "b:1", "a:w1", "b:n2", "c:w2", "a:3", "b:w3"].forEach((t, i) => { const [k, b] = t.split(":"); put(`#${k}`, `#${b}.${n}`, i); });
  // (a client that is told that there is no room asks again, until there is)
  const go = (): void => { if (allOf) for (let i = 0; i < 4; i++) { while (w.client(allOf, w.one, "adm", "Go", []) === "room"); w.quiet(); } };
  w.quiet();
  if (copyOf) while (w.client(copyOf, "a", "adm", "Put", ["#client"], { id: "client-1" }) === "room");
  w.quiet(); go(); w.end();
}
export type { Change, Log };
