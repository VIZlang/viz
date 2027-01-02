// The reader of the native log (docs/design/log-proof.md, 5.1 and 6): it stands between the runtime that makes the steps of a component and the logs of its store. It
// says which message of which key has its turn, gives the step what the log names next, reads from the state after a step how each message ended, asks the rules
// (./rules.ts) for the log's part of the commit, and lets the steps that found no room wait in their order.
//
//   RD1, RD2   `hand` names what is next, and `Runtime.take` makes the step: where the port has no place, or a value is not in its window, none is made
//   RD3, RD4   the runtime takes each answer before the commit, so what a message has become is read from the state (`did`), and not from what was sent
//   RD5        each key that has something waits in one line (`Line`), and what has a time comes back into it then
//   RD6        a step that found no room keeps its place among those that wait (`Logs.waiting`), at every log that it asked, and at its port. Whoever needs neither of them goes on. Those that the
//              disk had no room for try it in their order, and not each of them by itself (`Logs.atDisk`)
//   RD7        nothing leaves by age before the time is on record, or in the same frame, and with it each time that the store was not open (`Logs.tidy`)
//
// Nothing that is here is on record. After a crash all of it is made again from the logs: what is not done, what is held, and from when on.
import type { RService, Value } from "../../lang/typecheck.js";
import type { Delivery, InstanceData, Outbound } from "../index.js";
import { canonical, type Json } from "../store/canonical.js";
import { checkLog, partOf, sizeOf } from "../store/logs.js";
import { plain } from "../store/plain.js";
import type { StepSpec } from "../store/rule.js";
import type { Change, Clock, Closing, CommitId, CommitResult, FrameName, Group, Id, Key, Log, LogState, Position, Snapshot, Store, Txn } from "../store/types.js";
import type { Later } from "./native.js";
import { Heap } from "./heap.js";
import { type Append, type Full, type Took, beat, done, due, floor, next, opened, pass, retain, step } from "./rules.js";

export const TRUNCATED = "Truncated";
/** A step, or an append from outside, would change a log on which nothing is done in this run (`Logs.shut`): it is not made */
export class LogShut extends Error { constructor(readonly log: string, why: string) { super(plain(`nothing is done on the log ${log} in this run: ${why}`)); this.name = "LogShut"; } }
/** A text that every part of VIZ carries as it is: Unicode, no longer than `most` bytes as JSON has it. Null: it is one */
export function textRefused(v: string, most: number): string | null {
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(v)) return "a text with half of a surrogate pair, which is no Unicode text";
  const n = Buffer.byteLength(JSON.stringify(v), "utf8");
  return n > most ? `a text of ${n} bytes, and there is room for ${most}` : null;
}
/** the most records that leave by age in one frame */
const PORTION = 256;
/** ms: how long nothing is tried again that the disk had no room for */
const PAUSE = 1000;
/** bytes: what a step asks of the disk is counted in blocks of so many. So one that asks for a little less than an older one, or whose numbers have a digit less by now, does not go before it */
const BLOCK = 4096;
/** ms: how far the clock of the host can be ahead of the one for durations before the time of the store goes there */
const AHEAD = 60_000;

/** a store with logs */
export type LogStore = Store & Required<Pick<Store, "log" | "logs" | "body" | "change" | "times">>;

/** What the binding says of a port that reads: its log, and its group there. `again`, in ms: how long a message waits that the component ended without an `Ack`. `stall`: a message that came so many
 *  `times`, or that waits longer than `ms` for its window, is told (`Stalled`) */
export interface Reads { log: string; group: Id; again: number; stall: { times: number; ms: number } }
/** What a component brings along: what the binding says of its ports (./bind.ts), and the runtime that makes its steps */
export interface Served {
  /** its name among the components of the store, for whoever reads of it */
  component?: string;
  /** how the store names it in a log (`Store.component` of the store that it is served on): the one that a folder was made for has no name there, whatever the host calls it */
  of?: string;
  /** the identity of its set of instances */
  set: Id;
  service: RService;
  reads: ReadonlyMap<string, Reads>;
  /** each port that appends: its log */
  appends: ReadonlyMap<string, string>;
  /** for each opaque and ordered type of which it can append a value: the longest text of it that may come in by any other way than a log, in bytes as JSON has it */
  texts?: ReadonlyMap<string, number>;
  /** The instance that has the messages of a key: always the same one (OI, log-proof.md, section 2) */
  instance(port: string, key: Value): string;
  /** what is in the body of a record for a port that reads; and the body of a message that a port appends. Values as on the wire, in the order of the contract */
  given(port: string, body: Json): { msg: string; values: unknown[] };
  body(port: string, msg: string, values: readonly Value[]): Json;
  /** One step of the instance `x` on what the log names next for the key (`Reader.hand`, asked when `x` is read), with its commit. What it answered; "room": its commit found none, so nothing
   *  has changed; "none": the log names nothing; "off": no step is taken on this instance in this run; "refused": a function of the host threw, or what is not to go on did, and the host was told. What
   *  it throws, `Logs.turn` throws too */
  step(x: string, port: string, key: Value): (Delivery & Later) | "room" | "none" | "refused" | "off";
}
/** What the log names next for a key, as `Runtime.take` takes it; and what the commit has to say of it */
export interface Hand { port: string; log: string; key: Value; msg: string; values: unknown[]; held?: true; read: Took["read"] }

/** A message that its key stands still for, told once to the host. "refused": its step broke a property or threw, so nothing of it is kept; "again": the component ended it without an `Ack`; "window": a
 *  value is not in its window yet. `times`: how often it was given, or asked for; `since`: when that was first so, in this run. `mark`: it is the `Truncated` that stands for what was there */
export interface Stalled { component?: string; port: string; log: string; key: Key; at: Position; mark?: true; why: "refused" | "again" | "window"; times: number; since: number }

/** How the message of a key ended: as `Took`, before the time is known */
interface End { port: string; key: Key; as: Took["end"]["as"]; read?: Took["read"] }
/** What a step did to the logs. `rest`: the messages that it sent to others. `places`: for each port that reads, how many conversations more it can have now */
export interface Did { ends: End[]; appends: Omit<Append, "time">[]; rest: Outbound[]; places: Map<string, number> }
/** The log's part of a commit, for `prepare` */
export type Part = Pick<StepSpec, "logs"> & { clock: Clock; who?: string };
/** A step that ends what it has not any more: another instance was given the same key (log-proof.md, section 3). It is not committed, and not made again: what is wrong, for the host */
export interface Broken { stale: string[] }
/** A message whose step waits, for room or for a place of `max` on its port: as it is now, so where it left meanwhile it is the marker. `since`: from when on it has waited without a break, for the one or the other. `places`: the name of the places of its
 *  instance on its port. `older`, for one that waits for a place: the message of the step that is first of those that wait for room and need a place there, so the next one is for that; `logs`: where it waits for room. Without it: all of them are taken */
export interface Delayed { component?: string; port: string; log: string; key: Key; at: Position; mark?: true; for: "room" | "place"; since: number; places: string; older?: { at: Position; mark?: true; logs: readonly string[] } }
/** A time in which the store was not open, though a run had it, and `open` is when the run found that. `lasted`, in ms: how much of it the clock for durations has seen: all of it, where the process stood still; nothing, where the clock of the host was put on */
export interface Shut { shut: number; open: number; lasted: number }

const first = <T>(l: Iterable<T>): T | undefined => { for (const x of l) return x; return undefined; };
/** what a key is given: a record, or the marker that stands for it and for what was before it, which has the same position */
interface Given { at: Position; mark?: true }
const same = (p: Given, q: Given): boolean => p.at.every((n, i) => n === q.at[i]) && !p.mark === !q.mark;

// ---------------------------------------------------------------- the turns

/** The keys of one port that reads, each in the place where its turn finds it. A key whose message the component has in hand is in none: its end brings it back */
class Line {
  /** the keys that may have something to give, in the order of their turns (RD5) */
  readonly ready = new Set<Key>();
  /** the keys whose next message waits for a time: what it is, and from when on. `heap` has the same in the order of the times, and some that hold no more */
  private readonly holds = new Map<Key, Given & { from: number }>();
  private readonly heap = new Heap<{ from: number; key: Key }>((a, b) => a.from < b.from);
  /** by instance, the keys that found no place on the port, each with since when, in the order in which they came. The first one is tried again when there may be one, and the others after it. (One that waits for room is not
   *  among them: `Logs.ask` keeps its place) */
  private readonly parked = new Map<string, Map<Key, number>>();
  /** the instances on which this run takes no step */
  readonly off = new Set<string>();
  /** the messages that did not go on when they had their turn */
  readonly stuck = new Map<Key, Stalled & { told?: true }>();
  constructor(readonly reader: Reader, readonly port: string, readonly index: number, readonly max: number, readonly of: Reads) {}

  /** the log and the group, as they are now. None: the group was removed, or nothing is done on the log: it is given nothing more */
  on(store: LogStore): { log: LogState; group: Group } | undefined {
    if (this.reader.shut(this.of.log) !== undefined) return undefined;
    const log = store.log(this.of.log), group = log?.groups.find((g) => g.id === this.of.group);
    return log && group && { log, group };
  }
  /** something of the key has changed: it goes where it belongs now */
  place(store: LogStore, key: Key, now: number): void {
    const on = this.on(store), h = on?.group.rows.get(key)?.h;
    if (h?.again !== undefined) { this.hold(key, h, h.again); return; }
    const n = on && next(on.log, on.group, key, now), had = this.holds.get(key), stuck = this.stuck.get(key);
    // (what it waited for is not what is there now: a marker came in its place, or went on. Nothing that it waited for holds back another)
    if (n && stuck && !same(stuck, n)) this.stuck.delete(key);
    if (n && had && same(had, n)) return;
    this.holds.delete(key);
    if (n) this.ready.add(key); else this.ready.delete(key);
  }
  hold(key: Key, { at, mark }: Given, from: number): void {
    const had = this.holds.get(key);
    this.ready.delete(key);
    if (had?.from === from && same(had, { at, mark })) return;
    this.holds.set(key, { at, mark, from });
    this.heap.push({ from, key });
  }
  /** the first time at which a key comes back; those before it that hold no more go */
  soonest(): number | undefined {
    const { heap } = this;
    while (heap.first && this.holds.get(heap.first.key)?.from !== heap.first.from) heap.pop();
    return heap.first?.from;
  }
  /** the key whose turn it is */
  take(now: number): Key | undefined {
    for (let t = this.soonest(); t !== undefined && t <= now; t = this.soonest()) { const { key } = this.heap.pop()!; this.holds.delete(key); this.ready.add(key); }
    const key = first(this.ready);
    if (key !== undefined) this.ready.delete(key);
    return key;
  }
  /** whether others wait for a place at `x` since before this key did: then it waits behind them */
  behind(x: string, key: Key, now: number): boolean {
    const its = this.parked.get(x);
    if (!its || first(its.keys()) === key) return false;
    this.park(x, key, now);
    return true;
  }
  park(x: string, key: Key, now: number): void { const its = this.parked.get(x); if (!its) this.parked.set(x, new Map([[key, now]])); else if (!its.has(key)) its.set(key, now); }
  /** the turn of the key is over, and it took no place or has one: the next one of those that wait for a place at `x` is tried. Since when it waited, if it did */
  unpark(x: string, key: Key): number | undefined {
    const its = this.parked.get(x), since = its?.get(key);
    if (!its?.delete(key)) return undefined;
    if (its.size) this.ready.add(first(its.keys())!); else this.parked.delete(x);
    return since;
  }
  /** there is a place at `x` */
  free(x: string): void { const its = this.parked.get(x); if (its) this.ready.add(first(its.keys())!); }
  /** by instance, the keys that found no place, each with since when */
  get without(): ReadonlyMap<string, ReadonlyMap<Key, number>> { return this.parked; }
  drop(x: string): void { this.off.add(x); this.parked.delete(x); }
  /** The message did not go on at its turn. Whether the host is to hear of it: a step that was refused at once, and the others past the limits of the binding. `till`: until when it waits at least */
  counts(key: Key, { at, mark }: Given, why: Stalled["why"], now: number, till = now): Stalled | undefined {
    const had = this.stuck.get(key), s = had && same(had, { at, mark }) ? had : { ...(this.reader.c.component !== undefined && { component: this.reader.c.component }), port: this.port, log: this.of.log, key, at, ...(mark && { mark }), why, times: 0, since: now };
    s.why = why;
    s.times++;
    this.stuck.set(key, s);
    if (s.told || (why === "again" ? s.times < this.of.stall.times : why === "window" && till - s.since <= this.of.stall.ms)) return undefined;
    s.told = true;
    const { told: _, ...tell } = s;
    return tell;
  }
}

// ---------------------------------------------------------------- one component

export class Reader {
  readonly lines: Line[];
  private readonly store: LogStore;
  constructor(private readonly logs: Logs, readonly c: Served) {
    this.store = logs.store;
    this.lines = [...c.reads].map(([port, of]) => {
      const i = c.service.ports.findIndex((p) => p.name === port), p = c.service.ports[i];
      if (!p) throw new Error(plain(`there is no port ${port}`));
      return new Line(this, port, i, p.contract.key ? p.max ?? 1 : 1, of);
    });
  }
  private line(port: string): Line { return this.lines.find((l) => l.port === port)!; }
  shut(log: string): string | undefined { return this.logs.shut.get(log); }
  /** the name of a step on a message of the log, among those that wait for room */
  who(x: string, port: string, key: Value): string { return canonical([this.c.component ?? null, x, port, key]); }
  /** the name of the places that `x` has on the port */
  places(x: string, port: string): string { return canonical([this.c.component ?? null, x, port]); }

  /** What the log names next for the key, with its body. Asked in the turn in which the instance is read: no other step of it comes between, so what it reads and its rows are of one moment */
  hand(port: string, key: Value): Hand | undefined {
    const line = this.line(port), { log } = line.of, k = canonical(key), on = line.on(this.store), n = on && next(on.log, on.group, k, this.logs.time());
    if (!on || !n) return undefined;
    const of = { port, log, key, ...(n.held && { held: n.held }) };
    if (n.mark) return { ...of, msg: TRUNCATED, values: [], read: { at: n.at, mark: true } };
    const body = this.store.body(log, n.at), size = on.log.pieces[0]!.records.get(n.at[3])?.size ?? on.group.rows.get(k)?.kept?.size;
    if (body === undefined || size === undefined) throw new Error(plain(`the log ${log} names the record ${n.at.join(".")} for the key ${k}, and has no body of it`));
    return { ...of, ...this.c.given(port, body), read: { at: n.at, size, body } };
  }

  /** RD4. What a step did to the logs, from the instance before and after it: a message that the broker of the model keeps no more has its `Ack`; one that the component is at work on is open; any
   *  other comes again. That of the key that was given, and each other one that is not what it was (an answer can come in a step on something else, and so can the end of its time) */
  did(before: InstanceData | null, after: InstanceData | null, sent: readonly Outbound[], hand?: Hand): Did {
    const ends: End[] = [], places = new Map<string, number>(), { appends, service } = this.c;
    for (const { port, index, max } of this.lines) {
      const was = handed(before, index), is = handed(after, index), given = hand?.port === port ? canonical(hand.key) : undefined;
      for (const key of new Set([...(given !== undefined ? [given] : []), ...was.keys(), ...is.keys()])) {
        if (key !== given && was.get(key) === is.get(key)) continue;
        ends.push({ port, key, as: !is.has(key) ? "ack" : is.get(key) ? "open" : "again", ...(key === given && { read: hand!.read }) });
      }
      places.set(port, max - (after?.state.cv?.[index] ?? []).filter((c) => c.o === 1).length);
    }
    const mine = (o: Outbound): string | undefined => (service.ports.some((p) => p.name === o.port && p.append) ? appends.get(o.port) : undefined);
    return {
      ends, places, rest: sent.filter((o) => mine(o) === undefined),
      appends: sent.flatMap((o) => { const log = mine(o); if (log === undefined) return []; const key = canonical(o.key as Json), body = this.c.body(o.port, o.msg, o.values); return [{ log, key, size: sizeOf(key, body), body }]; }),
    };
  }

  /** The log's part of the commit `c`, which makes the version `v` of `x`: asked in the turn of the commit, on the logs as they are then (1.1). Every commit has the clock, also of a step that did
   *  nothing to a log. "full": there is no room, or an older step waits for it, or for the place that this one would keep. `Broken`: the step is not the one that may end this. `who`: the name of the step, if it is one that is made again when there is */
  part(x: string, v: number, c: CommitId, did?: Did, who?: string): Part | "full" | Broken {
    const now = this.logs.time(), clock = this.logs.clock(now, did?.appends.map((a) => a.log));
    if (!did?.ends.length && !did?.appends.length) return { clock, ...(who !== undefined && { who }) };
    this.logs.open(did.ends.map(({ port }) => this.line(port).of.log));
    const rows = did.ends.flatMap(({ port, key, as, read }): Took[] => {
      const line = this.line(port), on = line.on(this.store), h = on?.group.rows.get(key)?.h;
      // (the group was removed, and its rows with it: nobody asks any more what was done of it)
      if (!on && !read) return [];
      // (one that was not given in this step is held: its row says what it is)
      const its = read ?? (h && { at: h.at, ...(h.mark && { mark: h.mark }) });
      if (!its) throw new Error(plain(`a step of ${x} ends a message of the key ${key} on ${port}, and the log ${line.of.log} has none in its hand`));
      return [{ log: line.of.log, group: line.of.group, set: this.c.set, by: x, key, read: its, end: as === "again" ? { as, from: now + line.of.again } : { as } }];
    });
    // (the component is at work on what it was given: that conversation has a place beyond this step)
    const stays = did.ends.find((e) => e.read && e.as === "open");
    return this.logs.ask(rows, did.appends.map((a) => ({ ...a, time: now })), clock, { gen: this.logs.g, c, by: { ...(this.c.of !== undefined && { of: this.c.of }), x, v } }, who, stays && { at: this.places(x, stays.port), left: did.places.get(stays.port)! });
  }
  /** whether a log has had a frame since the rules were asked: then they are asked again, and the step is not made again */
  moved(part: Part): boolean { return !!part.logs?.some(({ part: p }) => this.store.log(p.log)?.seen !== p.seen); }

  /** The commit of a step: the store is asked for it (`f`), with what it writes (`T`), or it is "full" without that, where the step has to wait behind others for the disk. `who`: as in `part` */
  commit(T: Txn, did: Did, who: string | undefined, f: () => CommitResult): CommitResult {
    return this.logs.write(T, who, did.ends.some((e) => e.read), f);
  }
  /** What the store answered to the commit. After "ok" everybody hears what is new, and what is wrong with the logs is the answer: nothing, if all is well. `D`: `x` as the store has it now */
  after(x: string, res: CommitResult, part: Part, did?: Did, D?: Snapshot): string[] {
    if (res === "full") this.logs.noDisk(did);
    if (res !== "ok") return [];
    this.logs.made(part, () => {
      for (const { port, key, as } of did?.ends ?? []) {
        const l = this.line(port), h = l.on(this.store)?.group.rows.get(key)?.h;
        if (as === "ack") l.stuck.delete(key); else if (as === "again" && h) this.logs.tell(l.counts(key, h, as, part.clock.now));
        // (the frame need not name the key: where the record was the next of its piece, its `Ack` is the floor alone)
        l.place(this.store, key, part.clock.now);
      }
      for (const l of this.lines) if (did) { const n = did.places.get(l.port)!; this.logs.places(this.places(x, l.port), n); if (n > 0) l.free(x); }
    });
    return D ? this.check(x, D) : [];
  }
  /** What is wrong with the logs that `x` has changed, and with what its state says of them: L0 to L2 of log-proof.md 1.7. Nothing, if all is well */
  check(x: string, D: Snapshot): string[] {
    const by = { x, ...(this.c.of !== undefined && { of: this.c.of }) };
    return this.store.logs().flatMap((name) => {
      const log = this.store.log(name), wrong = this.shut(name) === undefined && (D.state?.man.logs?.[name] || log?.last(by)) ? checkLog(name, log, this.logs.known(name), { state: D.state, ...by }) : [];
      if (wrong.length) this.logs.shut.set(name, found(wrong)!);
      return wrong;
    });
  }
  /** a step that found no room: it is made again (`again`) in its turn, when there is */
  waits(who: string, again: () => void): void { this.logs.waits(who, again); }

  /** one hand-over, and where its key goes after it */
  give(line: Line, x: string, k: Key): void {
    const key = JSON.parse(k) as Value, on = line.on(this.store), n = on && next(on.log, on.group, k, this.logs.time());
    let went = false;
    try { went = this.went(line, x, k, n, this.c.step(x, line.port, key)); } finally {
      // (nothing of a step that was refused is kept, so the same message is next: it is not tried in a loop)
      if (!went) {
        const now = this.logs.time();
        line.unpark(x, k);
        if (n) { line.hold(k, n, now + line.of.again); this.logs.tell(line.counts(k, n, "refused", now)); }
      }
    }
  }
  private went(line: Line, x: string, k: Key, n: Given | undefined, r: ReturnType<Served["step"]>): boolean {
    const now = this.logs.time(), { again } = line.of;
    if (r === "off") { line.drop(x); return true; }
    // (it has its place on the port, and no later one takes that while it waits (`Logs.ask`): else there could be no place each time that there is room. The other keys go on)
    const who = this.who(x, line.port, JSON.parse(k) as Value);
    if (r === "room") { const since = line.unpark(x, k) ?? now; this.logs.waits(who, () => { this.give(line, x, k); }, { at: this.places(x, line.port), of: { line, key: k }, since }); return true; }
    if (r === "refused") return false;
    if (r !== "none") {
      if (r.outcome === "violation") return false;
      if (r.outcome === "deferred" && r.reason === "place") { line.park(x, k, this.logs.since(who) ?? now); return true; }
      if (r.outcome === "deferred" && n) {
        // (a value whose window is over for good: a marker takes its place. Else it waits until it is in it; where nobody can say when, it is asked again after a while)
        if (!r.over) { line.hold(k, n, now + (r.in ?? again)); this.logs.tell(line.counts(k, n, "window", now, now + (r.in ?? 0))); } else if (!this.logs.marks(line.of.log, (log) => pass(log, line.on(this.store)!.group, k))) line.hold(k, n, now + PAUSE);
      }
    } else line.place(this.store, k, now);
    line.unpark(x, k);
    return true;
  }
}

/** The keys whose message the broker of the model keeps, and for each whether the component is at work on it (the table of log-proof.md 5.3) */
function handed(inst: InstanceData | null, i: number): Map<Key, boolean> {
  return new Map((inst?.state.cv?.[i] ?? []).filter((c) => c.rd).map((c) => [canonical(c.k as Json), c.o === 1]));
}

// ---------------------------------------------------------------- the store

/** what a check found, as a log is shut for it */
const found = (wrong: readonly string[]): string | undefined => (wrong.length ? `its check found: ${wrong.join("; ")}` : undefined);
/** The logs on which nothing is done in a run, each with why: one of which the store may have lost a frame that it had answered for, and one whose check finds something. An opening asks this of every log: the host before it changes one, and the
 *  run, which has the same answer */
export function doubts(store: LogStore): { log: string; why: string }[] {
  const of = new Map((store.doubted?.() ?? []).map(({ log, why }) => [log, why]));
  return store.logs().flatMap((log) => { const why = of.get(log) ?? found(checkLog(log, store.log(log))); return why === undefined ? [] : [{ log, why }]; });
}
/** A step, or an append from outside, that found no room. `logs`: those that it waits for. `seen`: the count of each when it was last asked. `from`: not before this time. `disk`: it waits for
 *  the disk, and was to write so many blocks at its last try: what it asks for may be something else the next time, since its handler is run anew, so this orders the tries (`atDisk`), and nothing else rests on it. `at`: the places of the instance on the
 *  port of its message, of which it will need one; `of`: that message, by its key; `since`: when it first had to wait, for room or for a place. `free`: it waits for no log, but until more of these are free than there are older ones in this line that need one, since it would keep its own; so many are */
interface Waiting { logs: readonly string[]; rows: readonly Took[]; appends: readonly Append[]; seen: Map<string, number>; from?: number; disk?: number; at?: string; of?: { line: Line; key: Key }; since: number; free?: number; again: () => void; still?: true }
/** a key whose step waits. `older`: as in `Delayed` */
interface Delay extends Pick<Delayed, "since" | "places" | "for"> { line: Line; key: Key; older?: Waiting }

/** The logs of a store while a run has it, for all the components that it serves */
export class Logs {
  readonly store: LogStore;
  readonly g: number;
  readonly readers: Reader[] = [];
  /** the steps that wait for room, by their names, the one that has waited longest first (RD6) */
  private readonly waiting = new Map<string, Waiting>();
  private refused: Omit<Waiting, "again" | "since"> | undefined;
  /** The steps that wait for the disk try it in rounds (`atDisk`): when this one begins, and whether the smallest had no room in it */
  private round = { from: 0, none: false };
  /** a step that waited for the disk has its try now */
  private trying = false;
  /** before this time no marker is asked for: the disk had no room for the last one */
  private unmarked = 0;
  /** what was last refused for want of room on the disk had so many blocks */
  private size = 0;
  /** the last frame of each log that this run knows of */
  private readonly frames = new Map<string, FrameName>();
  /** the lines whose floor can go on */
  private readonly behind = new Set<Line>();
  /** whose turn it is: of what kind, and of the lines and the logs which one */
  private readonly turnOf = { kind: 0, line: 0, log: 0 };
  /** nothing that only tidies up is tried before this time: the disk had no room for it at its last try. (A try of somebody else does not count: who asks again and again for what has no room would put off what makes room) */
  private rest = 0;
  /** the time of the store: `t` when the clock for durations was at `m`, and from then on what that one says; and as it was when the run began */
  private at: { t: number; m: number };
  private readonly began: { t: number; m: number };
  /** where the time stood when it went to the clock of the host, until that is on record */
  private gap: number | undefined;
  /** the last clock that this run has put on record. None: the store does not know yet that it was opened */
  private last: { t: number; m: number } | undefined;
  /** Of the clocks that the disk had no room for since then: until when the last one would have said that the store is open, as the run was there to say it; and from when on it was not, if one of them was to put that on record, and when that was found */
  private unsaid: { until: number; shut?: number; found?: { t: number; m: number } } | undefined;
  /** The logs on which nothing is done any more in this run, each with why: the store may have lost a frame of it that it had answered for, or its check has found something. No message of one is given
   *  to anybody, and no step that ends one or appends to it is committed; whatever does not touch it goes on */
  readonly shut: Map<string, string>;
  private busy = false;
  private over = false;
  /** the keys may not be where their turn finds them: what was to put them there was cut, by an error of the store, say. The next turn looks for them in the logs, as the start does */
  private torn = false;
  /** what cut that, where the commit itself had its answer: the next turn throws it */
  private cut: { e: unknown } | undefined;
  /** what the clock for durations said last */
  private heard: number;
  private outside = 0;

  /** `g`: the generation of the run. `id`: names a commit without an instance. `now`: the clock of the host, in ms. `lasts`: one that nobody sets, for durations (where the host has a clock of its own, that one). `wake`: there
   *  is something for `turn` to do. `lost`: another run has the store. `full`: a log has no room for a step or for an append, each time that the rules say so; `who`, the one that asked */
  constructor(private readonly o: { store: Store; g: number; id: () => CommitId; now: () => number; lasts: () => number; wake?: () => void; lost?: () => void; stalled?: (s: Stalled) => void; shut?: (s: Shut) => void; full?: (f: Full, who?: string) => void }) {
    const { store } = o;
    if (!store.log || !store.logs || !store.body || !store.change || !store.times) throw new Error("the store has no logs");
    this.store = store as LogStore;
    this.g = o.g;
    this.at = this.began = { t: Math.max(Math.floor(o.now()), this.store.times().least), m: this.heard = o.lasts() };
    this.shut = new Map(doubts(this.store).map(({ log, why }) => [log, why]));
    for (const name of this.store.logs()) { const { seen, c } = this.store.log(name)!; this.frames.set(name, { seen, c }); }
  }
  /** nothing is done any more: another run has the store, or a frame was refused, or the host stopped it */
  get ended(): boolean { return this.over; }
  /** The step, or the append from outside, that has waited longest of those that wait for room in the log, and the bytes that it asked for there (none, where the log had them and the disk did not) */
  oldest(log: string): { who: string; asked: number } | undefined {
    for (const [who, { logs, appends }] of this.waiting) if (logs.includes(log)) return { who, asked: appends.reduce((n, a) => (a.log === log ? n + a.size : n), 0) };
    return undefined;
  }
  /** since when the step of this name waits, if it does */
  since(who: string): number | undefined { return this.waiting.get(who)?.since; }
  known(name: string): FrameName | null { return this.frames.get(name) ?? null; }
  /** what is wrong with a log: nothing, if all is well */
  sound(): string[] { return [...this.frames.keys()].filter((name) => !this.shut.has(name)).flatMap((name) => checkLog(name, this.store.log(name), this.known(name))); }
  tell(s: Stalled | undefined): void { if (s) this.o.stalled?.(s); }
  /** the messages that their keys stand still for now, those below the limits of the binding too, for a report */
  stalled(): Stalled[] { return this.lines.flatMap((l) => [...l.stuck.values()].map(({ told: _, ...s }) => s)); }

  /** The messages whose step waits, what has waited longest first, for a report: those in the line for room, and those that found no place of `max`. One of whose key nothing is there any more is not among them */
  delayed(): Delayed[] { return this.delays().flatMap((d) => this.asIs(d)).sort((a, b) => a.since - b.since); }
  /** Of those that wait for a place the one that has waited longest, for each port of an instance. (The host asks this again and again, and there can be a hundred thousand of them: what the log has next for a key is read for these alone) */
  longest(): Delayed[] {
    const by = new Map<string, Delay>();
    for (const d of this.delays()) if (d.for === "place" && d.since < (by.get(d.places)?.since ?? Infinity)) by.set(d.places, d);
    return [...by.values()].flatMap((d) => this.asIs(d));
  }
  /** every key whose step waits. (In the line an older one is first: so the first one that needs a place is before each that it keeps one from) */
  private delays(): Delay[] {
    const all: Delay[] = [], rooms = new Map<string, Waiting>();
    for (const w of this.waiting.values()) {
      if (!w.of) continue;
      const { at, since, free } = w, places = at!, older = rooms.get(places);
      if (free === undefined && !older) rooms.set(places, w);
      all.push({ ...w.of, since, places, ...(free === undefined ? { for: "room" } : { for: "place", ...(older && { older }) }) });
    }
    for (const line of this.lines) for (const [x, its] of line.without) { const places = line.reader.places(x, line.port); for (const [key, since] of its) all.push({ line, key, since, places, for: "place" }); }
    return all;
  }
  /** what it is now: nothing, if nothing of its key is there any more */
  private asIs({ line, key, older, ...its }: Delay): Delayed[] {
    const now = this.time(), { component } = line.reader.c, message = (of: { line: Line; key: Key }): { at: Position; mark?: true } | undefined => { const on = of.line.on(this.store), n = on && next(on.log, on.group, of.key, now); return n && { at: n.at, ...(n.mark && { mark: true }) }; };
    const n = message({ line, key }), first = older && message(older.of!);
    return n ? [{ ...(component !== undefined && { component }), port: line.port, log: line.of.log, key, ...n, ...its, ...(first && { older: { ...first, logs: (older.disk ?? older.from) === undefined ? older.logs : [] } }) }] : [];
  }
  /** the steps that wait for room to append to a log, and the appends from outside that do, and since when the one that has waited longest, for a report */
  queued(log: string): { count: number; since?: number } { const its = [...this.waiting.values()].filter((w) => w.logs.includes(log)).map((w) => w.since); return { count: its.length, ...(its.length && { since: Math.min(...its) }) }; }

  /** A component whose ports are bound, and whose groups are registered. From now on its messages have their turns */
  serve(c: Served): Reader {
    const r = new Reader(this, c), now = this.time();
    this.readers.push(r);
    for (const l of r.lines) {
      const on = l.on(this.store);
      if (!on && this.shut.has(l.of.log)) continue;
      if (!on) throw new Error(plain(`the log ${l.of.log} has no group for the port ${l.port}`));
      this.fill(l, now);
    }
    this.o.wake?.();
    return r;
  }
  /** each key of the log in its place: in the order of the log, of each the first record that is not done; and the keys of which only a row is left */
  private fill(l: Line, now: number): void {
    const on = l.on(this.store);
    if (!on) return;
    for (const e of on.log.pieces[0]!.records.from(on.group.floors[0]!)) if (!done(on.group, e)) l.place(this.store, e.key, now);
    for (const key of on.group.rows.keys()) l.place(this.store, key, now);
    this.floorOf(l);
  }

  private lasts(): number { return this.heard = Math.max(this.o.lasts(), this.at.m); }
  /** The time of the store (log-proof.md 1.4): it goes as the clock for durations does, and to that of the host where that one is far ahead. Where it is behind, it was set back, and nothing waits for it */
  time(): number {
    const m = this.lasts(), t = this.at.t + Math.floor(m - this.at.m), host = Math.floor(this.o.now());
    if (host - t <= AHEAD) return t;
    this.gap ??= t;
    this.at = { t: host, m };
    return host;
  }
  /** What a commit puts on record of the time: now, when the next one will be there, and since when the store was not open, if it was not. (While nothing waits there is nothing that a closing puts off.) `into`: the logs to which the commit appends: what it brings waits
   *  too from now on */
  clock(now = this.time(), into: readonly string[] = []): Clock {
    const ages = this.ages().map(({ age }) => age), { clock } = this.store.times(), { unsaid } = this, shut = clock && ages.length ? unsaid?.shut ?? Math.min(this.gap ?? now, Math.max(clock.next, unsaid?.until ?? 0)) : now;
    return { now, next: now + beat([...ages, ...into.flatMap((log) => this.store.log(log)?.limits.age ?? [])]), ...(shut < now && { shut }) };
  }
  /** The disk had no room for a clock. The run was there all the same: as long as it asks again in time, the store is open. (It asks once a `PAUSE`, and one that comes a little late is no closing) */
  private refuse({ now, next, shut }: Clock): void { this.unsaid = { until: Math.max(next, now + 2 * PAUSE), ...(shut !== undefined && { shut, found: this.unsaid?.found ?? { t: now, m: this.heard } }) }; }
  /** the closings as they are once this clock is on record */
  private closed({ now, shut }: Clock): readonly Closing[] {
    const { clock, closings } = this.store.times();
    return clock && shut !== undefined ? opened(closings, { now: clock.now, next: shut }, now) : closings;
  }
  /** a clock is on record */
  private kept({ now, shut }: Clock): void {
    // (the clock for durations is not asked again: what it said when `now` was read belongs to it)
    const { last, gap, began, heard: m } = this, of = last ?? began, from = shut && (last ? shut : gap), found = this.unsaid?.found ?? { t: now, m };
    this.last = { t: now, m };
    this.gap = this.unsaid = undefined;
    // (the first one of the run can have in it the time before the run, and the start: the host knows of both, and hears of a clock that was put on since)
    if (from !== undefined) this.o.shut?.({ shut: from, open: found.t, lasted: Math.max(0, Math.floor(found.m - of.m) - (from - of.t)) });
  }
  /** the logs that have a record that will leave by its age */
  private ages(): { name: string; log: Log; age: number }[] { return this.store.logs().flatMap((name) => { const log = this.store.log(name)!, { age } = log.limits; return age !== undefined && log.pieces[0]!.records.count && !this.shut.has(name) ? [{ name, log, age }] : []; }); }

  // -------------------------------- a commit

  /** throws where nothing is done on one of the logs */
  open(logs: readonly string[]): void { for (const log of logs) { const why = this.why(log); if (why !== undefined) throw new LogShut(log, why); } }
  /** why nothing is done on a log in this run, if so */
  why(log: string): string | undefined { return this.shut.get(log) ?? this.wrong(log); }
  /** What a check of the log finds, asked before any change of it is computed (Lemma S); then nothing more is done on it */
  private wrong(log: string): string | undefined { const why = found(checkLog(log, this.store.log(log), this.known(log))); if (why !== undefined) this.shut.set(log, why); return why; }
  /** The rules for a step, or for an append from outside: nothing of it goes to a log for which an older step waits. `stays`: its message keeps one of the places `at`, and so many are `left` then: as many as
   *  older steps wait for room that need one. So each of these has one when its turn comes, and all others go on */
  ask(rows: readonly Took[], appends: readonly Append[], clock: Clock, who: { gen: number; c: CommitId; by?: { of?: string; x: string; v: number } }, name?: string, stays?: { at: string; left: number }): Part | "full" | Broken {
    const into = [...new Set(appends.map((a) => a.log))]; this.open(into); const refuse = (seen: readonly string[], free?: number): "full" => { this.refused = { logs: free === undefined ? into : [], rows, appends, seen: new Map(seen.map((l) => [l, this.store.log(l)!.seen])), ...(free !== undefined && { free }) }; return "full"; };
    let need = 0;
    for (const [n, w] of this.waiting) { if (n === name) break; if (w.logs.some((l) => into.includes(l))) return refuse([]); if (stays && w.at === stays.at) need++; }
    if (stays && need > stays.left) return refuse([], stays.left + 1);
    const logs = new Map([...rows, ...appends].map(({ log }) => { const l = this.store.log(log); if (!l) throw new Error(plain(`there is no log ${log}`)); return [log, l] as const; })), r = step(logs, { rows, appends });
    if ("stale" in r) return { stale: r.stale.map((s) => `${who.by?.x ?? ""} ends ${s.mark ? "the marker" : "the record"} ${s.at.join(".")} of the key ${s.key} for the group ${logs.get(s.log)?.groups.find((g) => g.id === s.group)?.name ?? s.group} of the log ${s.log}, and another instance has done it by now, or has it in hand`) };
    if ("large" in r) { const l = r.large[0]!; throw new Error(plain(`a step appends ${l.asked} bytes to the log ${l.log}, which takes ${l.most} at most`)); }
    if ("full" in r) { for (const f of r.full) this.o.full?.(f, name); return refuse(into); }
    return { clock, ...(name !== undefined && { who: name }), logs: [...r.changes].map(([log, changes]) => partOf(log, logs.get(log), changes, who)) };
  }
  /** the disk had no room for a commit */
  noDisk(did?: Did): void { this.refused = this.forDisk(did?.appends ?? []); }
  private forDisk(appends: readonly { log: string }[]): NonNullable<Logs["refused"]> { return { logs: [...new Set(appends.map((a) => a.log))], rows: [], appends: [], seen: new Map(), disk: this.size }; }
  /** Something is to be written for the step `who`: by `f`, or not at all, where others wait for the disk and it is not its turn. So no step on a message that comes to wait later goes before one that asks for no more. `line`: this holds for it
   *  from the first time on; else it does once it waits. So a timer tries at once when it is due; and a step without a name, on a message that came by a port, does so always. (What it asks for is counted only when it is refused) */
  write(what: unknown, who: string | undefined, line: boolean, f: () => CommitResult): CommitResult {
    const res = !this.trying && who !== undefined && (line || this.waiting.has(who)) && this.forIt() ? "full" : f();
    if (res !== "full") return res;
    this.size = Math.ceil(JSON.stringify(what).length / BLOCK);
    if (!this.trying && !this.forIt()) this.nextRound();
    return res;
  }
  /** whether a step waits for the disk */
  private forIt(): boolean { for (const w of this.waiting.values()) if (w.disk !== undefined) return true; return false; }
  private nextRound(): void { this.round = { from: this.time() + PAUSE, none: false }; }
  /** Whose try at the disk it is, or when the next round begins. In each round the smallest tries, if it asks for less than each that is older, and then the oldest; and a second after that had no room the next one begins. So a full disk
   *  is asked twice in a second, however many wait. Who finds room is followed at once by the next one. Those that ask for less go first, since a write that finds no room uses up what there is; but for no more than a second, so the oldest
   *  has its try however many of them come. (Where an older one waits at a log that it appends to, its try ends there, and the disk is not asked) */
  private atDisk(now: number): { who?: string; small?: boolean; at: number } {
    const { from, none } = this.round;
    let oldest: string | undefined, smallest: string | undefined, least = Infinity;
    for (const [who, { disk }] of this.waiting) {
      if (disk === undefined) continue;
      if (oldest === undefined) oldest = who; else if (disk < least) smallest = who;
      least = Math.min(least, disk);
      if (now < from || none || now >= from + PAUSE) break;
    }
    if (oldest === undefined) return { at: Infinity };
    return now < from ? { at: from } : { who: smallest ?? oldest, small: smallest !== undefined, at: now };
  }
  waits(who: string, again: () => void, its?: Pick<Waiting, "at" | "of" | "since">): void {
    const w = this.refused, had = this.waiting.get(who);
    if (!w) throw new Error(plain(`${who} waits for room, and was not refused`));
    this.refused = undefined;
    if (had) Object.assign(had, { from: undefined, disk: undefined, free: undefined, ...w, again, still: true }); else this.waiting.set(who, { ...w, since: this.time(), ...its, again });
    this.o.wake?.();
  }
  /** how many of the places `at` are free now */
  places(at: string, free: number): void { for (const w of this.waiting.values()) if (w.at === at && w.free !== undefined) w.free = free; }
  /** another run has the store: this one does nothing more */
  lost(): void { if (!this.over) { this.over = true; this.o.lost?.(); } }
  /** the step was made: it waits no more */
  gone(who: string): void { this.waiting.delete(who); }

  /** What was committed is known before anything else is done: without it the next check would take these frames for a stranger's. Then the keys of which it has something new have their turns; where that,
   *  or what `also` does, is cut, the next turn finds them (`torn`) */
  made({ who, logs, clock }: Part, also?: () => void): void {
    const { torn } = this;
    this.torn = true;
    for (const { part, frame } of logs ?? []) this.frames.set(part.log, frame);
    if (who !== undefined) this.gone(who);
    this.kept(clock);
    for (const { part } of logs ?? []) this.learn(part.log, part.changes, clock.now);
    also?.();
    this.torn = torn;
  }
  private learn(name: string, changes: readonly Change[], now: number): void {
    for (const l of this.lines) {
      if (l.of.log !== name) continue;
      for (const c of changes) {
        if (c.do === "append" || (c.do === "row" && c.group === l.of.group)) l.place(this.store, c.key, now);
        if (c.do === "row" && c.group === l.of.group && this.waiting.size) this.other(l, c.key, now);
      }
      this.floorOf(l);
    }
    this.o.wake?.();
  }
  /** a step that waits was made on something else than what is next by now (a marker has come in its place): what that one needed is nothing to it, and it is made again at once */
  private other(l: Line, key: Key, now: number): void {
    const on = l.on(this.store), n = on && next(on.log, on.group, key, now), of = JSON.parse(key) as Value, w = this.waiting.get(l.reader.who(n?.by ?? l.reader.c.instance(l.port, of), l.port, of));
    if (n && w?.rows.some((r) => r.log === l.of.log && r.key === key && !same(r.read, n))) Object.assign(w, { logs: [], rows: [], appends: [], free: undefined, from: now });
  }
  private floorOf(l: Line): void {
    const on = l.on(this.store), e = on && first(on.log.pieces[0]!.records.from(on.group.floors[0]!));
    if (e && done(on.group, e)) this.behind.add(l); else this.behind.delete(l);
  }

  /** A commit without an instance: what `f` says of the log as it is, and of the clock that is in the same frame, or the clock alone. Whether something was changed */
  change(name?: string, f?: (log: Log, clock: Clock) => Change[]): boolean { return this.put(name, f) === "ok"; }
  /** the same, with the answer of the store; none: there was nothing to change */
  private put(name?: string, f?: (log: Log, clock: Clock) => Change[]): CommitResult | undefined {
    if (name !== undefined) this.open([name]);
    const clock = this.clock(), log = name === undefined ? undefined : this.store.log(name), changes = log && f!(log, clock), c = this.o.id();
    if (changes && !changes.length) return undefined;
    return this.frame(c, clock, changes && partOf(name!, log, changes, { gen: this.g, c }));
  }
  /** The marker for a message whose window is over. There can be one to make for each of many keys: so where the disk has no room for one, no other is asked for in the next second */
  marks(name: string, f: (log: Log) => Change[]): boolean {
    const now = this.time();
    if (now < this.unmarked) return false;
    const r = this.put(name, f);
    if (r === "full") this.unmarked = now + PAUSE;
    return r === "ok";
  }
  private frame(c: CommitId, clock: Clock, p?: ReturnType<typeof partOf>, who?: string): CommitResult {
    const res = this.store.change(this.g, { c, clock, ...(p && { log: p.part }) });
    if (res === "ok") try { this.made({ clock, ...(who !== undefined && { who }), ...(p && { logs: [p] }) }); } catch (e) { this.cut ??= { e }; } else if (res === "full") this.refuse(clock);
    else if (res === "fenced") this.lost(); else {
      // (the next turn throws it too: who asked for this frame need not be the one that hears of the end of the run)
      const e = new Error(plain(`a frame of the log ${p?.part.log ?? ""} was refused, and nobody else writes there`));
      this.over = true;
      this.cut = { e };
      this.o.wake?.();
      throw e;
    }
    return res;
  }
  /** Records from outside, in one frame, behind the steps that wait for the log. Their positions; "full": there is no room. With `then` they wait for it, and it is called with the positions once they are there */
  append(log: string, records: readonly { key: Key; body: Json }[], then?: (at: Position[]) => void, name = `outside ${++this.outside}`): Position[] | "full" {
    const now = this.time(), c = this.o.id(), clock = this.clock(now, [log]);
    const part = this.ask([], records.map(({ key, body }) => ({ log, key, body, size: sizeOf(key, body), time: now })), clock, { gen: this.g, c }, name);
    if (part !== "full") {
      if ("stale" in part) throw new Error("an append from outside ends nothing");
      const p = part.logs![0];
      if (!p) return [];
      if (this.write(p.part, then && name, true, () => this.frame(c, clock, p, name)) === "ok") return p.logged.at.map((a) => a.at);
      if (this.over) return "full";
      this.refused = this.forDisk([{ log }]);
    }
    if (then) this.waits(name, () => { const at = this.append(log, records, then, name); if (at !== "full") then(at); });
    return "full";
  }

  // -------------------------------- the turns

  /** One turn: a hand-over, a step that waited for room, a floor, what is over by age, or the clock. Each kind has its turn after the others, so none keeps another from going on (RD5). `did`: there may
   *  be more to do; else `at`: when to come again, if nothing new comes before */
  turn(): { did: boolean; at?: number } {
    if (this.busy) return { did: false };
    this.busy = true;
    try {
      const now = this.time(), { cut } = this;
      if (this.torn && !this.over) { for (const l of this.lines) this.fill(l, now); this.torn = false; }
      this.cut = undefined;
      if (cut) throw cut.e;
      if (this.over) return { did: false };
      const kinds = [() => this.give(now), () => this.room(now), () => this.give(now), () => this.tidy(now)];
      for (let n = 0; n < kinds.length; n++) { const k = this.turnOf.kind++ % kinds.length; if (kinds[k]!()) return { did: true }; }
      const at = this.soonest(now);
      return { did: false, ...(at < Infinity && { at }) };
    } catch (e) { this.torn = true; if (this.cut?.e === e) this.cut = undefined; throw e; } finally { this.busy = false; }
  }
  private get lines(): Line[] { return this.readers.flatMap((r) => r.lines); }
  /** the first time at which there is something to do that nobody will tell of */
  private soonest(now: number): number {
    const { closings } = this.store.times(), ages = this.ages(), tidy = [...(ages.length ? [this.beat()] : []), ...ages.map(({ log, age }) => due(first(log.pieces[0]!.records)!.time, age, closings)), ...(this.behind.size ? [now] : [])];
    let at = Infinity;
    const or = (t: number | undefined): void => { if (t !== undefined && t > now && t < at) at = t; };
    for (const l of this.lines) or(l.soonest());
    for (const w of this.waiting.values()) or(w.from);
    or(this.atDisk(now).at);
    for (const t of tidy) or(Math.max(t, this.rest));
    return at;
  }
  /** when the clock is put on record again at the latest: half of a beat after the last time, so one that comes a little late is no closing */
  private beat(): number { const { clock } = this.store.times(); return this.last && clock ? clock.now + Math.ceil((clock.next - clock.now) / 2) : 0; }
  private give(now: number): boolean {
    const { lines } = this;
    for (let n = 0; n < lines.length; n++) {
      const l = lines[this.turnOf.line++ % lines.length]!;
      for (let k = l.take(now); k !== undefined; k = l.take(now)) {
        const key = JSON.parse(k) as Value, on = l.on(this.store), n = on && next(on.log, on.group, k, now), x = n?.by ?? l.reader.c.instance(l.port, key);
        if (l.off.has(x) || this.waiting.has(l.reader.who(x, l.port, key))) continue;
        if (!n) { l.unpark(x, k); l.place(this.store, k, now); continue; }
        if (l.behind(x, k, now)) continue;
        l.reader.give(l, x, k);
        return true;
      }
    }
    return false;
  }
  /** the step that has waited longest of those that have room now: none for which an older one waits, at whatever log of it; and the one that waits for a place, when it has one beside those of the older ones */
  private room(now: number): boolean {
    const older = new Set<string>(), need = new Map<string, number>(), disk = this.atDisk(now);
    for (const [who, w] of this.waiting) {
      const before = need.get(w.at!) ?? 0, goes = w.disk !== undefined ? who === disk.who : w.free !== undefined ? w.free > before : !w.logs.some((l) => older.has(l)) && (w.from === undefined ? this.fits(w) : w.from <= now);
      for (const l of w.logs) older.add(l);
      if (w.at !== undefined) need.set(w.at, before + 1);
      if (!goes) continue;
      w.still = undefined;
      this.trying = w.disk !== undefined;
      // (made, or not to be made any more; or refused again, and then it has its old place)
      // (one that was cut keeps its place too, and is made again after a while: nobody else knows of it)
      try { w.again(); } catch (e) { Object.assign(w, { still: true, from: now + PAUSE, disk: undefined }); throw e; } finally { this.trying = false; if (this.waiting.get(who) === w && !w.still) this.waiting.delete(who); }
      if (who === disk.who && w.still && w.disk !== undefined) if (disk.small) this.round.none = true; else this.nextRound();
      return true;
    }
    return false;
  }
  private fits(w: Waiting): boolean {
    const logs = new Map([...w.rows, ...w.appends].map(({ log }) => [log, this.store.log(log)!] as const));
    if (w.logs.every((l) => w.seen.get(l) === logs.get(l)!.seen)) return false;
    w.seen = new Map(w.logs.map((l) => [l, logs.get(l)!.seen]));
    // (what it was given may be something else by now: then it is made, and sees)
    try { return !("full" in step(logs, w)); } catch { return true; }
  }
  /** what is over by age, a floor that is behind, or the clock */
  private tidy(now: number): boolean {
    if (now < this.rest) return false;
    const ages = this.ages(), tries: Logs["change"] = (...of) => { const r = this.put(...of); if (r === "full") this.rest = now + PAUSE; return r === "ok"; };
    // (Before anything leaves by age the time is on record, and with it each closing, that of the opening too. Where the disk has no room for it alone, it goes into the frame in which something leaves, and
    // that is asked with the closings as they are then)
    if (ages.length && (this.gap !== undefined || now >= this.beat()) && tries()) return true;
    for (let n = 0; n < ages.length; n++) { const { name } = ages[this.turnOf.log++ % ages.length]!; if (tries(name, (log, clock) => retain(log, clock.now, this.closed(clock), PORTION))) return true; }
    for (const l of this.behind) {
      this.behind.delete(l);
      if (tries(l.of.log, (log) => floor(log, l.on(this.store)!.group, 0))) return true;
      if (now < this.rest) { this.behind.add(l); return false; }
    }
    return false;
  }
  /** An orderly stop: the clock is on record, with no next one. Nothing more is done */
  stop(): void {
    if (!this.over && this.store.logs().length) { const clock = this.clock(); this.frame(this.o.id(), { ...clock, next: clock.now }); }
    this.over = true;
  }
}
