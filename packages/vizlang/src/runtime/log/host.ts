// The logs of a folder for its host (docs/design/0.4-log.md: 2.2, 4.4, 6.1 and 9.1): a start that makes and binds them; then what a program does with them outside the
// components, which is to append, to read without a group, to ask for a report, and to end a group; and what the host is told by itself.
//
// It runs on any store that has logs, for one run that has fenced it. The rules are in ./rules.ts, and who may be bound to what is in ./bind.ts. The steps of the
// components, the wait for room and what leaves by age are of the run (./reader.ts), which this drives.
//
//   the start     `bind` looks at the folder as it is, and refuses, or says what to change. Then its frames are committed, one for each log, in their order: a start that is
//                 cut between two of them is brought to its end by the next one. The first frame puts the clock on record, and with it the time in which the store was closed
//   a place       has the identity of the log in it, so that after a restore none of before is taken for one of now (2.2)
//   a notice      begins with its name, and names a message by its place. The key may be personal data, and is in no notice
import { RuntimeErr as RuntimeError } from "../../check/impl.js";
import type { RuntimeCode } from "../../codes/index.js";
import { say, sayNotice } from "../hooks.js";
import { partOf, sizeOf } from "../store/logs.js";
import { plain } from "../store/plain.js";
import { commitId, newNonce, type Change, type Clock, type CommitId, type Entry, type Group, type GroupRecord, type Json, type Log, type LogPart, type Position, type Store } from "../store/types.js";
import { bind, bodyOf, fieldsOf, groupName, lagOf, recordFrom, setOf, type Asks, type Bound, type LogOptions, type LogType, type Plan } from "./bind.js";
import { LogShut, Logs, TRUNCATED, doubts, type Delayed, type LogStore, type Served, type Shut, type Stalled } from "./reader.js";
import { beat, before, done, opened, read, remove, report, step, type Count, type Full } from "./rules.js";

// ---------------------------------------------------------------- what a host has

/** A place in a log: the identity of the log, and an offset */
export type PlaceOf = string;
export interface Appended { outcome: "appended"; at: PlaceOf }
/** Nothing was appended. `free`: how many bytes there would be if all had left that may. `group` and `key`: who is in the way, and the key of the first message that it has not done. Where `free` is enough for the message, a
 *  step of a component came before it, and waits for more; or the disk is full */
export interface NoRoom { outcome: "full"; free: number; group?: string; key?: Json }
/** A message that is in the log. `key` and `fields` as on the wire; `time`: of its append, in ms. `gone`, in an answer to a read: so many
 *  messages that were directly before it, and after the one before it in the answer or the place that was asked for, have left */
export interface Message { at: PlaceOf; key: Json; message: string; fields: Record<string, Json>; time: number; gone?: number }
/** `next`: the place to go on from. `end`: there is nothing more for now. `gone`: how many messages between the place that was asked for, or the beginning of the log, and `next` have left: they are not in `records`, and do not come. It is one number for
 *  all of them, and always there, so that one look at the page is enough; `gone` of a message says where. `damaged`: nothing is done on the log in this run, and why: messages can be missing for that too. Only who asked for it (`damaged: true`) gets that */
export interface Read { records: Message[]; next: PlaceOf; end: boolean; gone: number; damaged?: string }
/** A group in a report. `left`: what it has not done of what is in the log, and `first` the first of it. `marks`: the keys for which it will be told `Truncated`. `held`: the instances that have a message in hand, each once for each.
 *  `stalled`: the messages that do not go on in this run, how often each came, and since when. `waits`: those whose step waits, for room in a log or on the disk, or for a place of `max` on the port, what has waited longest first, and since when without a break.
 *  `mark`: it is the `Truncated` that stands for the missing messages of its key up to that place */
export interface GroupReport {
  name: string; component: string;
  began: { place: GroupRecord["began"]["place"]; gone: number };
  left: Count; first?: { at: PlaceOf; key: Json; time: number };
  marks: number; held: string[]; kept: Count;
  stalled: { at: PlaceOf; key: Json; mark?: true; why: Stalled["why"]; times: number; since: number }[];
  waits: { at: PlaceOf; key: Json; mark?: true; for: Delayed["for"]; since: number }[];
}
export interface LogReport {
  name: string; id: string;
  /** as in the options of the log */
  limits: Pick<LogOptions, "age" | "room" | "largest">; takes: string[];
  /** the offset after the last message that left, and the one that the next append gets. Messages before `start` can be there: with "refuse" what is done leaves from any place */
  start: number; end: number;
  /** what is in the log; and the bodies that are kept for a group that has the message in hand, though it left */
  records: Count; kept: Count;
  /** how many steps wait for room to append to it, those of timers too, and since when the one that has waited longest does */
  waits: { count: number; since?: number };
  /** nothing is done on the log in this run, and why */
  damaged?: string;
  groups: GroupReport[];
}
/** A log, for a program outside the components */
export interface LogHandle {
  readonly name: string;
  /** One message, at the end of the log. An append that got no answer (a crash) may be there, and made again it is there twice: what has to be there once comes in by a port of a component */
  append(message: string, key: Json, fields?: Readonly<Record<string, unknown>>): Promise<Appended | NoRoom>;
  /** The messages that are there from a place on, or from the beginning of the log, and how many have left in between: whole ones, of `most` bytes together (1 MiB), and one at least if there is one. The log keeps nothing of who read: that is the caller's place. A log on which nothing
   *  is done in this run is not read, since a message can be missing there: with `damaged: true` what is there is given, and the answer says so */
  read(from?: PlaceOf, o?: { most?: number; damaged?: boolean }): Promise<Read>;
  report(): LogReport;
}

// ---------------------------------------------------------------- small things

/** bytes: what one read has at most, if the caller does not say */
const MOST = 1 << 20;
/** the part of the room from which on a group that has not done so much is told of */
const SHARE = 0.8;
/** ms: what left is told no more often, and a clock that is behind by less is no news */
const MINUTE = 60_000;
/** so many turns that an error cut, each less than a minute after the one before, end the run */
const CUTS = 3;
/** ms: a log that had no room has some again once there was room for so long, and nobody was refused. Before that it is the same want of room: where a reader is slower than who appends there is room for a moment, again and again */
const FREE = MINUTE;
/** ms: the longest that a timer of the platform waits */
const MAX_TIMER = 2 ** 31 - 1;

const refused = (code: RuntimeCode, text: string, values: Record<string, unknown>): RuntimeError => new RuntimeError(plain(text), undefined, { code, values });
const many = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;
const span = (ms: number): string => { const [of, what] = ms >= 2 * 86_400_000 ? [86_400_000, "day"] : ms >= 2 * 3_600_000 ? [3_600_000, "hour"] : ms >= 2 * 60_000 ? [60_000, "minute"] : ms >= 2000 ? [1000, "second"] : [1, "ms"]; return what === "ms" ? `${ms} ms` : many(Math.round(ms / (of as number)), what as string); };
const placeAt = (log: Log, offset: number): PlaceOf => `${log.id}:${offset}`;
const typeOf = (log: Log): LogType => log.layouts.at(-1)!.type as unknown as LogType;
const valueOf = (key: string): Json => JSON.parse(key) as Json;
/** how the host is told of a message, or of the marker that stands for what has left */
const messageOf = (log: Log | undefined, { at, mark }: Pick<Stalled, "at" | "mark">): string => { const place = log ? placeAt(log, at[3]) : at.join("."); return mark ? `the ${TRUNCATED} that stands for the missing messages of its key up to ${place}` : `the message ${place}`; };
/** what refuses an append of `asked` bytes to the log, if there is no room for it */
function noneFor(log: Log, asked: number): Full | undefined {
  const { largest } = log.limits, r = step(new Map([[log.name, log]]), { rows: [], appends: Array.from({ length: Math.ceil(asked / largest) }, (_, k) => ({ log: log.name, key: '""', body: null, size: Math.min(largest, asked - k * largest), time: 0 })) });
  return "full" in r ? r.full[0] : undefined;
}
/** the first message in the log that the group has not done */
function firstOf(log: Log, g: Group): Entry | undefined {
  for (const e of log.pieces[0]!.records.from(g.floors[0]!)) if (!done(g, e)) return e;
  return undefined;
}

// ---------------------------------------------------------------- what the frames do

/** What a frame did to a log: whether it appended; and for each group, how many messages left that it had not done. (What it has in hand is kept for it, and is not lost) */
interface Done { log: string; /** the time of the frame */ now: number; appended: boolean; lost: { group: string; n: number; why: "age" | "room" }[] }
function doneBy(log: Log, changes: readonly Change[], now: number): Done {
  const leaves = changes.flatMap((c) => (c.do === "leave" ? [c] : [])), { records } = log.pieces[0]!;
  const lost = leaves.length ? log.groups.flatMap((g) => {
    const rows = new Map(changes.flatMap((c) => (c.do === "row" && c.group === g.id ? [[c.key, c.row ?? {}] as const] : [])));
    const n = leaves.filter(({ at }) => { const e = records.get(at[3])!, r = rows.get(e.key); return !!r?.m && !before(r.m, at) && !(r.c && !before(r.c, at)) && !done(g, e) && r.h?.at[3] !== at[3]; }).length;
    return n ? [{ group: g.name, n, why: leaves[0]!.why }] : [];
  }) : [];
  return { log: log.name, now, appended: changes.some((c) => c.do === "append"), lost };
}
/** The same store, but for what is its `own` */
export function storeOver<S extends Store>(store: S, its: Partial<Store>): S {
  const own = new Map<PropertyKey, unknown>(Object.entries(its));
  return new Proxy(store, {
    get: (_, k) => {
      const v: unknown = own.has(k) ? own.get(k) : Reflect.get(store, k, store);
      if (typeof v !== "function" || own.has(k)) return v;
      const f: unknown = (v as (...a: unknown[]) => unknown).bind(store);
      own.set(k, f);
      return f;
    },
  });
}
/** The same store, and what each of its frames did to the logs is heard once it is on record. (The rules say what leaves. Whether a group had done it is known by the log as it was before the frame, and for what this very frame ends, by its cursor) */
function heard<S extends Store>(store: S, hear: (d: Done) => void): S {
  const through = <R>(parts: readonly LogPart[], clock: Clock | undefined, commit: () => R): R => {
    const all = parts.flatMap((p) => { const log = store.log!(p.log); return log ? [doneBy(log, p.changes, clock!.now)] : []; }), r = commit();
    if (r === "ok") all.forEach(hear);
    return r;
  };
  return storeOver(store, {
    commit: (x, expect, g, T) => through(T.logs ?? [], T.clock, () => store.commit(x, expect, g, T)),
    change: (g, T) => through(T.log ? [T.log] : [], T.clock, () => store.change!(g, T)),
    ...(store.view && { view: (component: string) => heard(store.view!(component), hear) }),
  });
}

// ---------------------------------------------------------------- the host

export interface HostOptions {
  /** as the host names it */
  folder: string;
  /** fenced by this run, of the generation `generation` */
  store: Store;
  generation: number;
  /** the components that the folder has */
  had: readonly string[];
  asks: Asks;
  onNotice?: (notice: string) => void;
  /** ms since 1970 */
  now?: () => number;
  /** the run is over, and nothing more of it is done: another one has the store; or one turn after the other was cut, the last one by `error`, which is one of VIZ or of the store */
  over?: (e: { why: "fenced" } | { why: "failed"; error: unknown }) => void;
}

/** What a start at the time `own` has to do for the logs of a store as it is, or its refusal (`bind`). It changes nothing: it is asked of a look before the fence, so that a start that is refused leaves the folder as it was, and again once nobody else
 *  can write there */
export function planOf({ folder, had, asks }: Pick<HostOptions, "folder" | "had" | "asks">, store: Pick<LogStore, "id" | "log" | "logs" | "times">, own: number): Plan {
  const { clock, closings, least } = store.times(), now = Math.max(Math.floor(own), least);
  return bind(asks, { folder, store: store.id(), components: had, logs: store.logs().map((name) => store.log(name)!), now, closings: clock ? opened(closings, clock, now) : [] });
}

/** The logs of a folder, while a run has it */
export class Host {
  readonly bound: ReadonlyMap<string, Bound>;
  readonly logs: Readonly<Record<string, LogHandle>>;
  /** the run on the store, which makes the steps of the components (`Logs.serve`) */
  readonly run: Logs;
  /** the store, for the components: what their frames do to the logs is heard here */
  readonly store: LogStore;
  private readonly id: () => CommitId;
  private ended: string | undefined;
  private turn: { at: number; drop: () => void } | undefined;
  private watch: ReturnType<typeof setInterval> | undefined;
  /** the turns that an error cut, one soon after the other, and when the last one was */
  private cuts = { n: 0, at: -Infinity };
  /** what the host was told of: how much it was then */
  private readonly told = new Map<string, number>();
  /** by log and group: what left, and when that was told last */
  private readonly left = new Map<string, { log: string; group: string; n: number; why: Set<string>; told?: number }>();
  /** By log that has no room: since when, and how long it had lasted when the host was told last; `free`: since when there is room, `again`: not for the first time */
  private readonly full = new Map<string, { since: number; told?: number; free?: number | undefined; again?: true }>();

  /** Throws what the binding refuses, and then nothing is changed */
  constructor(private readonly o: HostOptions) {
    const { store } = o, nonce = newNonce(), host = o.now ?? Date.now;
    if (!store.log || !store.logs || !store.body || !store.change || !store.times) throw new Error("the store has no logs");
    let n = 0;
    this.id = () => commitId(nonce, ++n);
    this.store = heard(store as LogStore, (d) => { this.hear(d); });
    const names = (): string[] => this.store.logs(), { least } = this.store.times(), own = Math.floor(host()), now = Math.max(own, least), plan = planOf(o, this.store, own);
    this.bound = plan.bound;
    const doubted = doubts(this.store);
    for (const { log, why } of doubted) if (plan.frames.some((f) => f.log === log)) throw refused("runtime.store_damaged", `the folder ${JSON.stringify(o.folder)} cannot be served so: this start would change the log ${log}, and ${why}. Until then it can be served as it was before, and then what does not touch that log goes on`, { folder: o.folder, why: `the log ${log}: ${why}` });
    for (const f of plan.frames) this.frame(now, f.log, f.changes);
    if (!plan.frames.length && names().length) this.frame(now);
    for (const text of plan.notices) this.tell(text);
    for (const { log, why } of doubted) this.tell(`log_damaged: the log ${log}: ${why}. No message of it is handed over, a step that appends to it is not made, and a read from outside is refused if it does not say damaged: true. What does not touch it goes on`);
    if (least - own > MINUTE) this.tell(`log_clock: the clock of this machine is ${span(least - own)} behind the last time that is on record in the folder. The time of the logs goes on from there, and never back, so each message has a time that is so much ahead. If that clock was ahead before, this is all; if it is behind now, set it right`);
    // (a host with a clock of its own has one clock: it does not stand still for its timers alone)
    this.run = new Logs({
      store: this.store, g: o.generation, id: this.id, now: host, lasts: o.now ?? (() => performance.now()), wake: () => { this.go(0); },
      lost: () => { this.end("another run has the folder now"); o.over?.({ why: "fenced" }); },
      stalled: (s) => { this.stalls(s); }, shut: (s) => { this.shut(s); }, full: (f, who) => { this.noRoom(f, who); },
    });
    this.logs = Object.freeze(Object.fromEntries(names().map((name) => [name, this.handle(name)])));
    const lags = names().map((name) => this.lagOf(this.store.log(name)!));
    this.watch = setInterval(() => { this.look(); }, Math.max(1000, Math.min(MINUTE, ...lags.map((ms) => Math.floor(ms / 4)))));
    this.watch.unref();
    this.look();
  }

  /** One frame of the start: what it changes of a log, or the clock alone */
  private frame(now: number, name?: string, changes: readonly Change[] = []): void {
    const { o, store } = this, c = this.id(), ages = store.logs().flatMap((n) => store.log(n)!.limits.age ?? []);
    const r = store.change(o.generation, { c, clock: { now, next: now + beat(ages) }, ...(name !== undefined && { log: partOf(name, store.log(name), changes, { gen: o.generation, c }).part }) });
    // (the clock alone: the first frame that finds room has it, and nothing leaves by age before)
    if (r === "full" && name === undefined) return;
    if (r === "full") throw refused("runtime.store_unusable", `the folder ${JSON.stringify(o.folder)} cannot be served: its disk has no room for what this start writes of the log ${name!}, which takes ${4 + Math.ceil(JSON.stringify(changes).length / 1024)} KB. Nothing that was there is lost, and the next start goes on with it`, { folder: o.folder, why: "the disk is full" });
    if (r !== "ok") throw new Error(plain(`the run has the folder no more: a frame of its start was answered '${r}'`));
  }

  // -------------------------------- the turns

  /** There is something to do from `at` on (0: now): a turn of the run for each turn of the event loop, so that what the process does else comes between */
  private go(at: number): void {
    if (this.ended !== undefined || (this.turn && this.turn.at <= at)) return;
    this.turn?.drop();
    const one = (): void => {
      this.turn = undefined;
      let r: ReturnType<Logs["turn"]>;
      try { r = this.run.turn(); } catch (error) { this.cut(error); return; }
      if (r.did) this.go(0); else if (r.at !== undefined) this.go(r.at);
    };
    if (at === 0) { const t = setImmediate(one); this.turn = { at, drop: () => { clearImmediate(t); } }; } else { const t = setTimeout(one, Math.min(MAX_TIMER, Math.max(1, at - this.run.time()))); this.turn = { at, drop: () => { clearTimeout(t); } }; }
  }
  /** An error cut a turn, or what the run does after a frame. What is on record is so, and the next turn looks in the logs for what is to be done. So it goes on. But one that is cut each time helps nobody, and then the host is to know */
  private cut(error: unknown): void {
    const now = this.run.time(), { cuts } = this;
    cuts.n = now - cuts.at < MINUTE ? cuts.n + 1 : 1;
    cuts.at = now;
    if (this.run.ended || cuts.n >= CUTS) { this.end("an error ended it"); this.o.over?.({ why: "failed", error }); return; }
    this.tell(`log_turn: an error cut what the run does with the logs: ${say(error)}. What is on record stays so, and the run goes on with it. The third such error ends the service, if each came within a minute of the one before`);
    this.go(0);
  }
  private end(why: string): void {
    if (this.ended !== undefined) return;
    this.ended = why;
    this.turn?.drop();
    clearInterval(this.watch);
    this.flush(true);
  }
  /** The host ends the run. The clock is put on record: from then on the store counts as closed. Nothing is appended, read or removed any more. `stop: false`: as a crash, so nothing is put on record */
  close({ stop = true }: { stop?: boolean } = {}): void {
    if (this.ended !== undefined) return;
    try { if (stop) this.stops(); } finally { this.end("the service was closed"); }
  }
  private stops(): void {
    const now = this.run.time();
    this.run.stop();
    const { clock } = this.store.times();
    // (the last clock says when the next one comes, but for that of a stop; and one from before `now` is that of a run before, where this one found no room from its start on)
    if (this.ended === undefined && clock && (clock.next !== clock.now || clock.now < now)) throw new Error(plain(`the disk has no room for it. So the next start takes the folder to have been ${clock.next !== clock.now ? `open for ${span(clock.next - clock.now)} from the last time on record on` : `closed since the last time on record, ${span(now - clock.now)} ago`}`));
  }
  private live(): void { if (this.ended !== undefined) throw new Error(plain(`the logs of the folder ${JSON.stringify(this.o.folder)} are not served any more: ${this.ended}`)); }

  // -------------------------------- for the components

  /** What a component brings to `Logs.serve`, but for its steps */
  served(component: string): Omit<Served, "instance" | "step"> {
    const b = this.bound.get(component)!, { service } = this.o.asks.components[component]!, type = (log: string): LogType => typeOf(this.store.log(log)!);
    const fields = (port: string, msg: string): string[] => service.portByName.get(port)!.contract.messages.get(msg)!.fields.map((f) => f.name);
    return {
      component, set: b.set, service, reads: b.reads, appends: b.appends, texts: b.texts,
      given: (port, body) => { const m = fieldsOf(type(b.reads.get(port)!.log), body); return { msg: m.message, values: fields(port, m.message).map((f) => m.fields[f]) }; },
      body: (port, msg, values) => bodyOf(type(b.appends.get(port)!), msg, fields(port, msg), values as readonly Json[]),
    };
  }

  // -------------------------------- what the host does

  /** The groups of a component that is not served end, in every log. What they have not done waits for nobody then. Its instances keep their state, and read no log again. A removal that is cut is brought to its end by the next start */
  async remove(component: string): Promise<{ log: string; group: string }[]> {
    await undefined;
    this.live();
    const { store } = this, set = setOf(store.id(), component), all = store.logs().flatMap((log) => store.log(log)!.groups.map((g) => ({ log, group: g.name, id: g.id, set: g.set, component: g.component })));
    const its = all.filter((g) => g.set === set), others = [...new Set(all.filter((g) => !this.bound.has(g.component)).map((g) => g.component))];
    if (this.bound.has(component)) throw new Error(plain(`remove: ${component} is served. Start without it in 'components', and then remove it`));
    if (!its.length) throw new Error(plain(`remove: no log has a group of ${String(component)}${others.length ? `. Not served, and with a group: ${others.join(", ")}` : ""}`));
    this.run.open(its.map(({ log }) => log));
    for (const [n, { log, group, id }] of its.entries()) {
      const ended = this.run.change(log, (l) => remove(l, id));
      this.live();
      if (!ended) throw refused("runtime.store_unusable", `remove: the disk of the folder ${JSON.stringify(this.o.folder)} has no room for the end of the group ${group} of the log ${log}${n ? `. Ended are ${its.slice(0, n).map((g) => `${g.group} of ${g.log}`).join(", ")}` : ", and nothing is changed"}. Make room on the disk, and call it again: it goes on with what is left`, { folder: this.o.folder, why: "the disk is full" });
    }
    return its.map(({ log, group }) => ({ log, group }));
  }

  private handle(name: string): LogHandle {
    const log = (): Log => this.store.log(name)!;
    return Object.freeze({
      name,
      append: async (message: string, key: Json, fields: Readonly<Record<string, unknown>> = {}) => { await undefined; this.live(); return this.append(log(), message, key, fields); },
      read: async (from?: PlaceOf, { most = MOST, damaged = false }: { most?: number; damaged?: boolean } = {}) => { await undefined; this.live(); return this.read(log(), from, most, damaged); },
      report: () => { this.live(); return this.report(log()); },
    });
  }

  private append(log: Log, message: string, key: Json, fields: Readonly<Record<string, unknown>>): Appended | NoRoom {
    const { name, id } = log, r = recordFrom(typeOf(log), message, key, fields);
    if ("refused" in r) throw refused("runtime.log_record", `the log ${name} does not take this message: ${r.refused}`, { log: name, message, why: r.refused });
    const at = this.run.append(name, [r]), is: string | undefined = this.ended;
    if (is !== undefined) throw new Error(plain(`the service has ended as it appended to the log ${name}, and whether the message is there is not known: ${is}`));
    if (at !== "full") return { outcome: "appended", at: `${id}:${at[0]![3]}` };
    const why = step(new Map([[name, log]]), { rows: [], appends: [{ log: name, ...r, size: sizeOf(r.key, r.body), time: 0 }] }), { free, group, key: way } = "full" in why ? why.full[0]! : { free: log.limits.room ? log.limits.room.bytes - log.pieces[0]!.records.bytes : Infinity };
    return { outcome: "full", free, ...(group !== undefined && { group }), ...(way !== undefined && { key: valueOf(way) }) };
  }

  private read(log: Log, from: PlaceOf | undefined, most: number, anyway: boolean): Read {
    if (!(Number.isSafeInteger(most) && most > 0)) throw new TypeError(plain(`read: most is a whole number of bytes above 0, not ${String(most)}`));
    const why = this.run.why(log.name), damaged = why !== undefined && { damaged: why };
    if (damaged && !anyway) throw new LogShut(log.name, `${why}. A read with damaged: true gives what is there`);
    const { end } = log.pieces[0]!, begin = from === undefined ? 0 : this.offsetOf(log, from), r = read(log, 0, begin, most), type = typeOf(log);
    if ("end" in r) throw refused("runtime.log_place", damaged ? `the log ${log.name} ends at ${placeAt(log, end)}, before the place ${from!}. It is damaged, so what was there can be what the disk lost: ${why}` : `the place ${from!} is after the end of the log ${log.name}, ${placeAt(log, end)}: this folder does not have what was before that place. So it is an older copy of the folder that gave it, and nobody said so. Start the service with restored: true, once`, { log: log.name, place: from!, why: "end" });
    let next = begin;
    const records = r.records.map((e): Message => { const gone = e.at[3] - next; next = e.at[3] + 1; return { at: placeAt(log, e.at[3]), key: valueOf(e.key), ...fieldsOf(type, this.bodyAt(log, e.at)), time: e.time, ...(gone && { gone }) }; });
    return { records, next: placeAt(log, r.to), end: r.to === end, gone: r.to - begin - records.length, ...damaged };
  }
  private bodyAt(log: Log, at: Position): Json {
    const body = this.store.body(log.name, at);
    if (body === undefined) throw new Error(plain(`the log ${log.name} has the record ${at.join(".")}, and no body of it`));
    return body;
  }
  /** the offset of a place that somebody outside has kept */
  private offsetOf(log: Log, place: PlaceOf): number {
    const no = (why: string, text: string) => refused("runtime.log_place", text, { log: log.name, place, why }), [, id, n] = (typeof place === "string" ? /^([0-9a-f]{32}):(0|[1-9][0-9]{0,14})$/.exec(place) : null) ?? [];
    if (id === undefined) throw no("form", `${typeof place === "string" ? JSON.stringify(place) : String(place)} is no place in a log. One is the 'next' of a read, or the 'at' of a message, as it was given`);
    if (id !== log.id) throw no("life", `the place ${place} is none of the log ${log.name} as it is now: the folder was put back from a copy since, and the messages after the copy are others; or the place is of another log. Read again without a place, from the start`);
    return Number(n);
  }

  private report(log: Log): LogReport {
    const r = report(log), type = typeOf(log), why = this.run.why(log.name), { age, room } = log.limits, stalled = this.run.stalled(), waits = this.run.delayed();
    const of = <T extends Stalled | Delayed>(all: readonly T[], group: string): T[] => all.filter((s) => s.log === log.name && groupName(s.component ?? "", s.port) === group);
    const what = (s: Stalled | Delayed) => ({ at: placeAt(log, s.at[3]), key: valueOf(s.key), ...(s.mark && { mark: s.mark }) });
    return {
      name: r.name, id: r.id, limits: { ...(age !== undefined && { age }), ...(room && { room: { ...room } }), largest: type.text }, takes: type.messages.map((m) => m.name),
      start: r.start, end: r.end, records: r.records, kept: r.kept, waits: this.run.queued(log.name), ...(why !== undefined && { damaged: why }),
      groups: r.groups.map(({ name, component, began, left, first, marks, kept }, i): GroupReport => ({
        name, component, began: { place: began.place, gone: began.gone }, left, ...(first && { first: { at: placeAt(log, first.at[3]), key: valueOf(first.key), time: first.time } }),
        marks, held: [...log.groups[i]!.rows.values()].flatMap(({ h }) => (h ? [h.by] : [])), kept,
        stalled: of(stalled, name).map((s) => ({ ...what(s), why: s.why, times: s.times, since: s.since })),
        waits: of(waits, name).map((s) => ({ ...what(s), for: s.for, since: s.since })),
      })),
    };
  }

  // -------------------------------- what the host is told

  private tell(text: string): void { sayNotice(this.o, plain(text)); }
  /** Whether there is news: `is` is at the limit or over it for the first time, or twice what it was when the host was told. Below the limit it is forgotten */
  private news(what: string, is: number, limit: number): boolean {
    const had = this.told.get(what);
    if (is < limit) { this.told.delete(what); return false; }
    if (had !== undefined && is < 2 * had) return false;
    this.told.set(what, is);
    return true;
  }
  private lagOf({ name, limits }: Log): number { return lagOf(this.o.asks.logs?.[name], limits); }

  /** the groups that are behind, by time and by room; and what left and was not told yet. And a turn: where an error cut what follows on a frame, nobody has said that there is something to do */
  private look(): void {
    this.go(0);
    const now = this.run.time();
    for (const [name, its] of this.full) {
      // (a step that waits for a place by now, and for no log, is none of these, though it was refused here before: its handler is run anew at each try)
      const waits = this.run.oldest(name), log = this.store.log(name)!, f = noneFor(log, waits?.asked ?? log.limits.largest);
      if (!f) its.free ??= now; else if (waits) this.noRoom(f, waits.who);
    }
    this.noPlace(now);
    for (const log of this.store.logs().map((name) => this.store.log(name)!)) for (const g of log.groups) {
      const e = firstOf(log, g), old = e ? now - e.time : 0, { room, age } = log.limits, { records } = log.pieces[0]!, most = room ? room.bytes * SHARE : Infinity;
      if (this.news(`lag ${g.id}`, old, this.lagOf(log))) this.tell(`log_lag: ${g.name} is ${span(old)} behind in the log ${log.name}. The first message that it has not done is ${placeAt(log, e!.at[3])}${age !== undefined ? `; done or not, a message leaves after ${span(age)}` : ""}`);
      let open = 0;
      if (records.bytes >= most) for (const x of records.from(g.floors[0]!)) if (!done(g, x)) open += x.size;
      if (this.news(`room ${g.id}`, open, most)) this.tell(`log_lag: what ${g.name} has not done takes ${Math.floor((100 * open) / room!.bytes)}% of the room of the log ${log.name}. Where there is none left, ${room!.policy === "refuse" ? "what appends has to wait for it" : "the first messages leave, done or not"}`);
    }
    this.flush(false);
  }
  private hear({ log, now, appended, lost }: Done): void {
    const none = appended && this.full.get(log);
    if (none) none.free ??= now;
    for (const { group, n, why } of lost) {
      const k = `${log} ${group}`, its = this.left.get(k) ?? { log, group, n: 0, why: new Set<string>() };
      its.n += n;
      its.why.add(why === "age" ? "by age" : "to make room");
      this.left.set(k, its);
    }
    if (lost.length) this.flush(false);
  }
  /** what left since it was told last, no more often than once a minute for a group */
  private flush(all: boolean): void {
    const now = performance.now();
    for (const its of this.left.values()) {
      if (!its.n || (!all && its.told !== undefined && now - its.told < MINUTE)) continue;
      this.tell(`log_removed: ${many(its.n, "message")} of the log ${its.log} left ${[...its.why].join(" and ")}, and ${its.group} had not done ${its.n === 1 ? "it" : "them"}. Its component is told by Truncated, for each key of them`);
      Object.assign(its, { n: 0, why: new Set<string>(), told: now });
    }
  }
  /** A log has no room, told when that begins; and while it goes on, after a minute, and then each time that it has lasted twice as long. It is over once there was room for a while (`FREE`). `who`: the step that waits, the first of those that do so there; an append from outside (`Logs.append`);
   *  none: the step on a message that came by a port, which does not wait */
  private noRoom(f: Full, who?: string): void {
    const log = this.store.log(f.log)!, now = this.run.time(), g = log.groups.find((x) => x.name === f.group), e = g && firstOf(log, g), step = who?.startsWith("[") ? (valueOf(who) as [component: string | null]) : undefined;
    let its = this.full.get(f.log);
    if (!its || (its.free !== undefined && now - its.free >= FREE)) this.full.set(f.log, its = { since: now });
    if (its.free !== undefined) { its.again = true; its.free = undefined; }
    const lasted = now - its.since;
    if (its.told !== undefined && lasted < Math.max(MINUTE, 2 * its.told)) return;
    its.told = lasted;
    this.tell(`log_full: the log ${f.log} has no room${its.again ? " again and again" : ""}${lasted ? ` for ${span(lasted)} now` : ""}: ${step ? `a step of ${step[0] ?? "the component"} waits for` : `${who === undefined ? "a step on a message that came by a port" : "an append from outside"} was refused, of`} ${many(f.asked, "byte")}, and of its ${log.limits.room!.bytes} there can be ${f.free} free. ${e ? `In the way is ${g!.name}, which has not done the message ${placeAt(log, e.at[3])}` : log.groups.length ? "What is in the way is done by now" : "No group reads it, and nothing leaves that nobody has read"}`);
  }
  /** The places of `max` for which a message waits longer than the lag of its log, told when that begins, and each time that it is twice as long: of each port of an instance the one that has waited longest, with what has the places, or gets the next one */
  private noPlace(now: number): void {
    const long = new Map(this.run.longest().map((s) => [s.places, s]));
    for (const what of this.told.keys()) if (what.startsWith("place ") && !long.has(what.slice(6))) this.told.delete(what);
    for (const [places, s] of long) {
      const log = this.store.log(s.log)!, { older } = s;
      if (this.news(`place ${places}`, now - s.since, this.lagOf(log))) this.tell(`log_stalled: ${groupName(s.component ?? "", s.port)} does not go on with ${messageOf(log, s)} of the log ${s.log}: it has waited ${span(now - s.since)} for a place of its port (max). ${older ? `The next one is kept for ${messageOf(log, older)}, which came to wait before it, and still waits for room${older.logs.length ? ` in the log ${older.logs.join(" and the log ")}` : ""}` : "The component has a message in hand at each of them"}. What is behind it of the same key waits too; and the report of the log has all that wait so, in 'waits'`);
    }
  }
  private stalls(s: Stalled): void {
    const log = this.store.log(s.log), what = messageOf(log, s), why = { refused: "its step broke a property or threw, or its body cannot be read (the notice before this one says which), and nothing of it is kept", again: "it was ended without an Ack each time", window: "a value of it is not in its window yet" }[s.why];
    this.tell(`log_stalled: ${groupName(s.component ?? "", s.port)} does not go on with ${what} of the log ${s.log}: ${why}. It was given ${many(s.times, "time")} so far, and comes again. What is behind it of the same key waits; the other keys go on`);
  }
  private shut({ shut, open, lasted }: Shut): void {
    const gap = open - shut, set = lasted * 2 < gap;
    this.tell(`log_clock: ${set ? `the clock of this machine went ${span(gap - lasted)} ahead, and the process saw nothing of that time: the clock was set, or the machine slept` : `this process stood still for ${span(gap)}`}. For the logs that is a time in which the folder was closed: a message whose age ended in it has up to 15 minutes more, and then it leaves${set ? ". If that clock is wrong, close the service before that and start it without an age of these logs: nothing leaves them then. (To set the clock right is not enough: no time of a log goes back)" : ""}`);
  }
}
