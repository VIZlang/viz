// A small world around the rules of the native log (src/runtime/log/rules.ts), for test/log-rules.ts: logs, their readers, the
// steps of these in two parts (the read, and the commit), clients that append, the clock; and the book, which says what has to be so.
//
// The book is written from the statements of docs/design/0.4-log.md 3.1 (L1 to L5) and docs/design/log-proof.md 1.5, apart from the
// rules: it has every record that was ever appended, whether it left, and for each group what is done, by which answers. From that alone
// it says what has to be given next, what may leave, whether there is room, and where the floor is. Each answer of a rule is compared
// with it in the state in which it is given, and each state that a frame makes is compared with it whole.
import type { Change, Closing, Entry, Group, GroupRecord, Key, Limits, Log, Position, Records, Row } from "../src/runtime/store/types.js";
import { checkLog as checkOfStore, MemoryStore, partOf, prepare, sizeOf, type Json } from "../src/runtime/store/index.js";
import type { Append, Took } from "../src/runtime/log/rules.js";

/** the rules; and `on`: a store on which the same is done, and whose logs they are asked on too (`onStore`) */
export type Rules = typeof import("../src/runtime/log/rules.js") & { on?: OnStore };

// ---------------------------------------------------------------- the plain state, and what a frame means

class List implements Records {
  readonly bytes: number;
  private readonly keys = new Map<Key, Entry[]>();
  constructor(readonly l: readonly Entry[]) { this.bytes = l.reduce((n, e) => n + e.size, 0); for (const e of l) { const k = this.keys.get(e.key); if (k) k.push(e); else this.keys.set(e.key, [e]); } }
  get count(): number { return this.l.length; }
  get(offset: number): Entry | undefined { return this.l.find((e) => e.at[3] === offset); }
  from(offset: number): Iterable<Entry> { return this.l.filter((e) => e.at[3] >= offset); }
  of(key: Key, from = 0): Iterable<Entry> { return (this.keys.get(key) ?? []).filter((e) => e.at[3] >= from); }
  [Symbol.iterator](): Iterator<Entry> { return this.l[Symbol.iterator](); }
}

/** the log after a frame with these changes, one after the other */
export function apply(name: string, log: Log | undefined, changes: readonly Change[]): Log {
  for (const c of changes) {
    if (c.do === "make") { log = { name, id: c.id, life: 0, layouts: c.layouts, pieces: [{ layout: 0, piece: 0, end: 0, start: 0, records: new List([]) }], limits: c.limits, groups: [], past: [], seen: 0 }; continue; }
    if (!log) throw new Error(`there is no log ${name}`);
    const p = log.pieces[0]!, l = (p.records as List).l;
    const group = (id: string, f: (g: Group) => Group): void => { if (!log!.groups.some((g) => g.id === id)) throw new Error(`no group ${id}`); log = { ...log!, groups: log!.groups.map((g) => (g.id === id ? f(g) : g)) }; };
    const row = (id: string, key: Key, f: (r: Row) => Row): void => group(id, (g) => { const rows = new Map(g.rows), r = f(rows.get(key) ?? {}); if (Object.keys(r).length) rows.set(key, r); else rows.delete(key); return { ...g, rows }; });
    switch (c.do) {
      case "append": log = { ...log, pieces: [{ ...p, end: p.end + 1, records: new List([...l, { at: [0, 0, 0, p.end], key: c.key, size: c.size, time: c.time }]) }] }; break;
      case "leave": if (!l.some((e) => e.at[3] === c.at[3])) throw new Error(`no record at ${c.at[3]}`); log = { ...log, pieces: [{ ...p, start: Math.max(p.start, c.at[3] + 1), records: new List(l.filter((e) => e.at[3] !== c.at[3])) }] }; break;
      case "row": row(c.group, c.key, (r) => ({ ...c.row, ...(r.kept && { kept: r.kept }) })); break;
      case "keep": row(c.group, c.key, (r) => ({ ...r, kept: { at: c.at, size: c.size } })); break;
      case "unkeep": row(c.group, c.key, ({ kept: _, ...r }) => r); break;
      case "floor": group(c.group, (g) => ({ ...g, floors: [c.to] })); break;
      case "register": log = { ...log, groups: [...log.groups, { ...c.group, rows: new Map() }] }; break;
      case "remove": log = { ...log, past: [...log.past, log.groups.find((g) => g.id === c.group)!.set], groups: log.groups.filter((g) => g.id !== c.group) }; break;
      case "limits": log = { ...log, limits: c.limits }; break;
      default: throw new Error(`no rule makes the change ${c.do}`);
    }
  }
  return log!;
}

// ---------------------------------------------------------------- a world and its states

type Place = GroupRecord["began"]["place"];
/** What happens from outside, one after the other, and each at any time after the one before it. */
export type Op =
  /** a client appends; `unfit`: a record that the component cannot take, for good */
  | { send: Key; size?: number; unfit?: true }
  /** the windows of all that was sent are over */
  | { over: 1 }
  /** the clock comes to where the first record is over by age, and what is over leaves */
  | { age: 1 }
  /** the clock goes forward, and what is over by age leaves, in every log */
  | { wait: number }
  /** The store is closed for so many ms, and no step goes on over it. `late`: it was a crash, and by the clock on record the store was
   *  open for so much longer */
  | { shut: number; late?: number }
  /** a group comes, at this place; `old`: with the instances of the one that was removed; `deaf`: without `Truncated` */
  | { join: Place; old?: 1; deaf?: 1 }
  /** the last group is removed */
  | { remove: 1 }
  | { limits: Limits };
export interface World {
  ops: readonly Op[];
  /** how many bytes one of this world has in the store: 1 if it is not said, and then the sizes are those of no record that a store has */
  unit?: number;
  /** of the log that the clients send to */
  limits?: Partial<Limits>;
  /** how many groups it has from the start: 1 if it is not said. Only the first one refuses messages, owes answers and appends */
  groups?: number;
  /** every group refuses messages and owes answers, as the first one does */
  every?: 1;
  /** the contracts have no `Truncated` */
  deaf?: 1;
  /** the component of each group has two instances, and both can be given one message */
  two?: 1;
  /** the first two groups are of one component, and a step of it can end a message of each */
  joint?: 1;
  /** the first group appends each message that it ends to a second log with these limits, which a group of its own reads */
  out?: Partial<Limits>;
  /** and also each one that it refuses, while the second log had less than so many appends */
  also?: number;
  /** and a record of this key to the log that it reads, for each message of a client that it ends */
  self?: Key;
  /** how many records a step appends where it appends one: 1 if it is not said */
  times?: number;
  /** a step may end with the answer still owed */
  later?: 1;
  /** the contract has no `Nack` */
  firm?: 1;
  /** a key whose messages never get their `Ack` from the first group */
  fails?: Key;
  /** how long the component has to wait for one that it has refused, and the time from which on it refuses none any more, so that there is an end */
  delay?: [ms: number, until: number];
  /** how many records one frame of a retention takes at most: 1 if it is not said */
  most?: number;
}

/** a record as it was appended: its place in the list is its offset */
interface Told { key: Key; size: number; time: number; body: string; unfit?: 1; own?: 1 }
interface Book { all: readonly Told[]; left: readonly boolean[] }
/** what the component has had and not ended, and which instance of it */
interface Had { at: number; mark?: true; by: string; again?: number }
/** What a group was told, and what it answered. `was`: 0: not done; 1: done; 2: not for it, from before its registration. */
interface Reader { id: string; set: string; log: number; was: readonly (0 | 1 | 2)[]; had: ReadonlyMap<Key, Had>; passed: readonly number[] }
/** a step that runs: the instance, and what it has read */
interface Run { key: Key; by: string; at: number; mark?: true }
/** what an instance of a group that was removed has yet to end: a step that runs, or an answer that it owes */
interface Lost { id: string; set: string; main: boolean; runs: boolean; of: Run }
export interface State {
  unit: number; op: number; now: number; closings: readonly Closing[];
  /** all the times at which the store was closed, which only the book has */
  closed: readonly Closing[];
  logs: readonly Log[]; books: readonly Book[]; readers: readonly Reader[];
  /** the steps that run, for each reader, by instance and key */
  runs: readonly ReadonlyMap<string, Run>[];
  lost: readonly Lost[];
  past: readonly string[]; drawn: number;
}

/** What is not as it has to be. */
export class Wrong extends Error { constructor(readonly kind: string, text: string) { super(`${kind}: ${text}`); } }
const must = (ok: boolean, kind: string, text: () => string): void => { if (!ok) throw new Wrong(kind, text()); };
const J = JSON.stringify, pos = (o: number): Position => [0, 0, 0, o];
const LOGS = ["in", "out"] as const;
const sum = (l: readonly { size: number }[]): number => l.reduce((n, x) => n + x.size, 0);
const with1 = <K, V>(m: ReadonlyMap<K, V>, k: K, v: V | undefined): ReadonlyMap<K, V> => { const n = new Map(m); if (v === undefined) n.delete(k); else n.set(k, v); return n; };
const put = <T>(l: readonly T[], i: number, x: T): T[] => l.map((y, j) => (j === i ? x : y));

// ---------------------------------------------------------------- the book

/** what is read off a book often, once for each book */
const once = <K extends object, V>(f: (k: K) => V): ((k: K) => V) => { const had = new WeakMap<K, V>(); return (k) => { let v = had.get(k); if (v === undefined) had.set(k, (v = f(k))); return v; }; };
const here = once((b: Book): number[] => b.all.flatMap((_, o) => (b.left[o] ? [] : [o])));
/** the offsets of each key */
const byKey = once((all: readonly Told[]): Map<Key, number[]> => { const m = new Map<Key, number[]>(); all.forEach((x, o) => { const l = m.get(x.key); if (l) l.push(o); else m.set(x.key, [o]); }); return m; });
const ofKey = (b: Book, key: Key): readonly number[] => byKey(b.all).get(key) ?? [];
const open = (r: Reader, o: number): boolean => (r.was[o] ?? 0) === 0;
/** what the group has still to be told of a key: what it was sent, and is not done */
const owed = (b: Book, r: Reader, key: Key): number[] => ofKey(b, key).filter((o) => open(r, o));
/** L5 and Lemma 2: the next thing that a group is given of a key */
function due(b: Book, r: Reader, key: Key, now: number): { at: number; mark?: true; held?: true; by?: string } | undefined {
  const had = r.had.get(key);
  if (had) return had.again !== undefined && had.again <= now ? { at: had.at, ...(had.mark && { mark: had.mark }), held: true, by: had.by } : undefined;
  const l = owed(b, r, key), lost = l.filter((o) => b.left[o] || r.passed.includes(o));
  return !l.length ? undefined : lost.length ? { at: lost.at(-1)!, mark: true } : { at: l[0]! };
}
const floorOf = (b: Book, r: Reader): number => here(b).find((o) => open(r, o)) ?? b.all.length;
/** When an age is over that began at `from`, by what is left of it (4.4 of 0.4-log.md): while the store is open it goes by; an opening leaves what was
 *  left less the time that the store was closed, but in any case what was left, or 15 minutes of it. */
export function overAt(from: number, length: number, closed: readonly Closing[]): number {
  let t = from, left = length;
  for (const c of closed) {
    if (c.shut < from) continue;
    if (left <= c.shut - t) return t + left;
    left -= c.shut - t;
    left = Math.max(left - (c.open - c.shut), Math.min(left, 15 * 60_000));
    t = c.open;
  }
  return t + left;
}

/** Everything that holds of one log in every state. */
function checkLog(R: Rules, s: State, i: number): void {
  const log = s.logs[i]!, b = s.books[i]!, p = log.pieces[0]!, l = here(b), name = `the log ${log.name}`;
  // L1: each record is the one that was appended there; none is missing that did not leave
  must(p.end === b.all.length && J([...p.records].map((e) => [e.at, e.key, e.size, e.time])) === J(l.map((o) => [pos(o), b.all[o]!.key, b.all[o]!.size, b.all[o]!.time])), "log", () => `${name} has ${J([...p.records])} and the end ${p.end}`);
  const start = b.left.lastIndexOf(true) + 1, mine = s.readers.filter((r) => r.log === i);
  must(p.start === start, "log", () => `${name} starts at ${p.start}, and not at ${start}`);
  must(log.groups.length === mine.length && mine.every((r, q) => log.groups[q]!.id === r.id), "group", () => `${name} has the groups ${log.groups.map((g) => g.id).join()}`);
  // L2: a read from any offset
  for (const o of p.end < 12 ? [...b.all.keys(), p.end, p.end + 1] : [0, start - 1, start, (start + p.end) >> 1, p.end - 1, p.end, p.end + 1]) for (const most of [1, 3 * s.unit, 1e9]) {
    const got = R.read(log, 0, o, most), at = l.filter((x) => x >= o);
    let n = 0;
    const first = at.filter((x, j) => { n += b.all[x]!.size; return j === 0 || n <= most; });
    const want = o > p.end ? { end: p.end } : { records: first, to: first.length < at.length ? first.at(-1)! + 1 : p.end };
    must(J("records" in got ? { ...got, records: got.records.map((e) => e.at[3]) } : got) === J(want), "read", () => `a read of ${name} from ${o}, ${most} bytes, gives ${J(got)}, and not ${J(want)}`);
  }
  mine.forEach((r, q) => checkGroup(R, s, b, log.groups[q]!, r));
  // the report
  const got = R.report(log), count = (x: readonly { size: number }[]): { count: number; bytes: number } => ({ count: x.length, bytes: sum(x) }), rec = (o: number): Told => b.all[o]!;
  const groups = mine.map((r, q) => {
    const left = l.filter((o) => open(r, o)), keys = [...byKey(b.all).keys()], kept = [...r.had.values()].filter((h) => !h.mark && b.left[h.at]).map((h) => rec(h.at));
    return { floor: log.groups[q]!.floors[0], left: count(left.map(rec)), first: left.length ? { at: pos(left[0]!), key: rec(left[0]!).key, time: rec(left[0]!).time } : undefined, marks: keys.filter((k) => log.groups[q]!.rows.get(k)?.m).length, held: r.had.size, kept: count(kept) };
  });
  const kept = groups.reduce((n, g) => ({ count: n.count + g.kept.count, bytes: n.bytes + g.kept.bytes }), { count: 0, bytes: 0 });
  const want = { start, end: p.end, records: count(l.map(rec)), kept, groups };
  must(J({ start: got.start, end: got.end, records: got.records, kept: got.kept, groups: got.groups.map((g) => ({ floor: g.floor, left: g.left, first: g.first, marks: g.marks, held: g.held, kept: g.kept })) }) === J(want), "report", () => `the report of ${name} is ${J(got)}, and not ${J(want)}`);
}

/** What holds of a group in every state: L3, L5, Lemma 2, and that a held message is not lost. */
function checkGroup(R: Rules, s: State, b: Book, g: Group, r: Reader): void {
  const l = here(b), who = `the group ${g.name}`, floor = g.floors[0]!;
  const entries = new Map([...s.logs[r.log]!.pieces[0]!.records].map((e) => [e.at[3], e]));
  for (const o of l) { // (b), and L3: the floor is never past one that is not done
    const e = entries.get(o)!;
    must(R.done(g, e) === !open(r, o), "done", () => `${who}: ${e.key}${o} is ${open(r, o) ? "not " : ""}done, and the rows and the floor ${floor} say the opposite`);
  }
  for (const key of new Set([...byKey(b.all).keys(), ...g.rows.keys()])) {
    const row = g.rows.get(key) ?? {}, had = r.had.get(key), left = owed(b, r, key), name = (o: number): string => `${key}${o}`;
    // (a) the done ones are the first
    const mine = ofKey(b, key).filter((o) => r.was[o] !== 2), n = mine.findIndex((o) => open(r, o));
    must(n < 0 || mine.slice(n).every((o) => open(r, o)), "order", () => `${who}: of ${mine.map(name).join()} not the first ones are done`);
    // (c) and L5: what left and is not done has a marker, at the last of it, and nothing that is done or that the log still has is told as missing
    const lost = left.filter((o) => b.left[o] || r.passed.includes(o)), m = row.m?.[3];
    if (m === undefined) must(lost.every((o) => had && !had.mark && had.at === o), "marker", () => `${who}: ${lost.map(name).join()} left and is not done, and there is no marker`);
    else {
      must(m === lost.at(-1), "marker", () => `${who}: the marker of ${key} is at ${m}, and what left and is not done is ${lost.map(name).join() || "nothing"}`);
      must(left.every((o) => o > m || lost.includes(o)), "marker", () => `${who}: ${left.filter((o) => o <= m && !lost.includes(o)).map(name).join()} is told as missing, and the log has it`);
    }
    // what the component has in hand, and its body
    must(J(row.h) === J(had && { at: pos(had.at), ...(had.mark && { mark: had.mark }), by: had.by, ...(had.again !== undefined && { again: had.again }) }), "held", () => `${who}: the row of ${key} holds ${J(row.h)}, and the component has ${J(had)}`);
    const aside = had && !had.mark && b.left[had.at] ? { at: pos(had.at), size: b.all[had.at]!.size } : undefined;
    must(J(row.kept) === J(aside), "body", () => `${who}: kept for ${key} is ${J(row.kept)}, and not ${J(aside)}`);
    // (i) a cursor says of each message of the group whether it is done, and a marker without one that none is; and (c) of what left, by both
    const c = row.c?.[3], says = (o: number): boolean => o <= (c ?? -1);
    if (c !== undefined || (m !== undefined && !row.h)) must(c !== -1 && mine.every((o) => says(o) !== open(r, o)), "cursor", () => `${who}: the cursor of ${key} is at ${c}, with the marker at ${m}, and ${left.map(name).join() || "nothing"} is not done`);
    if (!row.h) for (const o of mine) if (b.left[o]) must(open(r, o) === (o <= (m ?? -1) && !says(o)), "marker", () => `${who}: ${name(o)} left, with the cursor at ${c} and the marker at ${m}, and it is ${open(r, o) ? "not " : ""}done`);
    // (d) no cursor is free: a row with a cursor alone stands for a record of its key in the log, at or before it and not below the floor
    must(!row.c || !!row.h || !!row.m || ofKey(b, key).some((o) => o >= floor && o <= row.c![3] && !b.left[o]), "cursor", () => `${who}: no record needs the cursor of ${key} at ${row.c![3]}, with the floor ${floor}, and it is there`);
    // what it is given next, and whether a marker can take the place of that: of a record that it has not had, if it can be told
    const log = s.logs[r.log]!, got = R.next(log, g, key, s.now), want = due(b, r, key, s.now), new1 = !!want && !want.mark && !want.held;
    must(J(got) === J(want && { ...want, at: pos(want.at) }), "next", () => `${who}: next of ${key} is ${J(got)}, and not ${J(want)}`);
    let n1: number | undefined;
    try { n1 = R.pass(log, g, key).length; } catch (e) { if (e instanceof Wrong) throw e; /* (else: it cannot be told) */ }
    must(n1 === (new1 ? (g.tells ? 1 : undefined) : 0), "pass", () => `${who}: a marker in the place of ${J(want)} of ${key} is ${n1 === undefined ? "an error" : `${n1} changes`}`);
  }
}

/** Everything that holds in the state `s`, asked of each log that is not as it was in `was`, a state of which it was asked before. */
export function check(R: Rules, s: State, was?: State): void {
  if (R.on) R.on.same(s);
  s.logs.forEach((log, i) => { if (log !== was?.logs[i] || s.books[i] !== was.books[i] || s.now !== was.now) checkLog(R, s, i); });
}

/** how many records a floor passes in one frame at most (point 6 of `step`) */
const PORTION = 256;
/** After a frame that looks at the floor of a group: it is at the first record that is not done, or 256 records further than it was. */
function checkFloor(s: State, r: Reader, was: number): void {
  const b = s.books[r.log]!, g = s.logs[r.log]!.groups.find((x) => x.id === r.id)!, far = here(b).filter((o) => o >= was)[PORTION], to = Math.min(floorOf(b, r), far ?? Infinity);
  must(g.floors[0] === to, "floor", () => `the group ${g.name}: its floor was ${was} and is ${g.floors[0]}, and not ${to}`);
}

// ---------------------------------------------------------------- frames

/** a frame that is no part of a step */
function alone(R: Rules, s: State, i: number, changes: readonly Change[], why?: Parameters<typeof frame>[4]): State { R.on?.put(s.now, new Map([[LOGS[i]!, changes]])); return frame(R, s, i, changes, why); }

/** how many changes of each kind the frames had, to see what the runs by chance come to */
export const made: Record<string, number> = {};

/** The state after a frame on one log. `s` has the answers of the step in its readers already. What leaves is judged by them: for `asked`, which needs
 *  a place, or by age. */
function frame(R: Rules, s: State, i: number, changes: readonly Change[], why: { asked?: readonly Append[]; took?: readonly string[]; age?: true } = {}): State {
  const was = s.logs[i]!, b = s.books[i]!, { room, age } = was.limits, asked = why.asked ?? [], mine = s.readers.filter((r) => r.log === i), left = [...b.left], all = [...b.all];
  for (const c of changes) {
    const kind = c.do === "leave" ? `leave by ${c.why}` : c.do === "row" ? (c.row?.m ? "marker" : c.row?.h ? "held" : c.row ? "cursor" : "row freed") : c.do;
    made[kind] = (made[kind] ?? 0) + 1;
    if (c.do === "row") { const r = was.groups.find((g) => g.id === c.group)!.rows.get(c.key) ?? {}, a = c.row ?? {}; must(J([r.c, r.h, r.m]) !== J([a.c, a.h, a.m]), "output", () => `a change that changes nothing: ${J(c)}`); }
    if (c.do === "keep") {
      const o = c.at[3], body = was.pieces[0]!.records.get(o) ? b.all[o]!.body : c.body;
      must(b.all[o]?.body === body && b.all[o]!.size === c.size && (c.body === undefined) === !left[o], "body", () => `the body of ${o} is kept aside as ${J(c)}`);
    }
    if (c.do === "leave") {
      const o = c.at[3], x = b.all[o]!, rest = b.all.flatMap((_, j) => (left[j] ? [] : [j])), name = `${x?.key}${o}`;
      must(rest.includes(o), "leave", () => `${name} leaves, and is not there`);
      must(!rest.some((j) => j < o && b.all[j]!.key === x.key), "leave", () => `${name} leaves before an older one of its key`);
      if (why.age) must(c.why === "age" && age !== undefined && rest[0] === o && overAt(x.time, age, s.closed) <= s.now, "age", () => `${name} of ${x.time} leaves at ${s.now}, with an age of ${age}, and there are ${rest.join()}`);
      else {
        must(c.why === "room" && !!room && asked.length > 0 && sum(rest.map((j) => b.all[j]!)) + sum(asked) > room.bytes, "leave", () => `${name} leaves, and nothing needs its place`);
        if (room!.policy === "oldest") must(rest[0] === o, "leave", () => `${name} leaves, and ${rest[0]} is older`);
        else { must(mine.length > 0, "leave", () => `${name} leaves, and no group was ever there`); const q = mine.find((r) => open(r, o)); must(!q, "leave", () => `${name} leaves to make room, and ${q!.id} has not done it`); }
      }
      left[o] = true;
    }
    if (c.do === "append") {
      const x = asked[all.length - b.all.length], body = c.body as string;
      must(!!x && x.key === c.key && x.size === c.size && x.time === c.time && x.body === body, "output", () => `the frame appends ${J(c)}, and the step sent ${J(asked)}`);
      all.push({ key: c.key, size: c.size, time: c.time, body, ...(body.startsWith("unfit") && { unfit: 1 }), ...(body.startsWith("own") && { own: 1 }) }); left.push(false);
    }
  }
  must(all.length === b.all.length + asked.length, "output", () => `the step sent ${J(asked)}, and the frame appends ${all.length - b.all.length}`);
  const n: State = { ...s, logs: put(s.logs, i, apply(was.name, was, changes)), books: put(s.books, i, { all, left }) }, log = n.logs[i]!;
  if (asked.length && room) must(log.pieces[0]!.records.bytes <= room.bytes, "room", () => `the log ${was.name} has ${log.pieces[0]!.records.bytes} bytes, and its room is ${room.bytes}`);
  for (const g of log.groups) { const old = was.groups.find((x) => x.id === g.id); must(!old || g.floors[0]! > old.floors[0]! || !changes.some((c) => c.do === "floor" && c.group === g.id), "floor", () => `the floor of ${g.name} goes from ${old!.floors[0]} to ${g.floors[0]}`); }
  for (const id of why.took ?? []) checkFloor(n, n.readers.find((x) => x.id === id)!, was.groups.find((g) => g.id === id)!.floors[0]!);
  return n;
}

/** What a step ends: a message of a reader, or one of a group that was removed since it was given, and how. */
interface End { of: number | Lost; run: Run; end: "ack" | "open" | { again: number } }
const key1 = (r: { by: string; key: Key }): string => `${r.by}.${r.key}`;
/** The commit of a step: what it ends, and its appends; or the append of a client, which ends nothing. Null: it is not made, since there is no room, or
 *  since it ends what its instance has not any more. */
function commit(R: Rules, s: State, appends: readonly (Append & { to: number })[], ends: readonly End[] = []): State | null {
  let n = s;
  const rows: Took[] = [], stale: object[] = [], took: string[][] = s.logs.map(() => []);
  for (const { of, run: { key, by, at, mark }, end } of ends) {
    const q = typeof of === "number" ? of : -1, r = s.readers[q], x = s.books[r?.log ?? 0]!.all[at]!, { id, set } = r ?? (of as Lost);
    rows.push({ log: LOGS[r?.log ?? 0]!, group: id, set, by, key, read: { at: pos(at), ...(mark ? { mark } : { size: x.size, body: x.body }) }, end: end === "ack" ? { as: "ack" } : end === "open" ? { as: "open" } : { as: "again", from: end.again } });
    if (!r) { n = { ...n, lost: n.lost.filter((l) => l !== of) }; continue; }
    // another instance has ended it, or holds it
    const holds = r.had.get(key);
    if (!open(r, at) || (holds && holds.by !== by)) { stale.push({ log: LOGS[r.log], group: id, key, at: pos(at), ...(mark && { mark }) }); continue; }
    took[r.log]!.push(id);
    // what the answer means: the message is done, or all that the marker stood for when it was read
    const was = end !== "ack" ? r.was : s.books[r.log]!.all.map((y, o) => (y.key === key && open(r, o) && (mark ? o <= at : o === at) ? 1 : r.was[o] ?? 0));
    const had = end === "ack" ? undefined : { at, ...(mark && { mark }), by, ...(end !== "open" && { again: end.again }) };
    n = { ...n, readers: put(n.readers, q, { ...r, was, had: with1(r.had, key, had), passed: r.passed.filter((o) => !was[o]) }), runs: put(n.runs, q, with1(n.runs[q]!, key1({ by, key }), undefined)) };
  }
  const got = R.step(new Map(s.logs.map((l) => [l.name, l])), { rows, appends: appends.map(({ to: _, ...a }) => a) });
  if (stale.length) { must(J(got) === J({ stale }), "stale", () => `the step gets ${"changes" in got ? "its place" : J(got)}, and not ${J({ stale })}`); return null; }
  // whether there is room, by the book: what stays is what a group has not done, or all where there is no group; with `oldest` nothing has to stay
  const full: object[] = [], large: object[] = [];
  s.logs.forEach((log, i) => {
    const mine = appends.filter((a) => a.to === i), asked = sum(mine), { room, largest } = log.limits, one = Math.max(0, ...mine.map((a) => a.size)), b = s.books[i]!, readers = n.readers.filter((r) => r.log === i);
    if (!mine.length) return;
    if (one > largest) { large.push({ log: log.name, asked: one, most: largest }); return; }
    if (!room) return;
    if (asked > room.bytes) { large.push({ log: log.name, asked, most: room.bytes }); return; }
    const stay = room.policy === "oldest" ? [] : here(b).filter((o) => !readers.length || readers.some((r) => open(r, o))), free = Math.max(0, room.bytes - sum(stay.map((o) => b.all[o]!)));
    if (asked > free) full.push({ log: log.name, asked, free, ...(readers.length && { group: readers.find((r) => open(r, stay[0]!))!.id, key: b.all[stay[0]!]!.key }) });
  });
  if (large.length || full.length) { const want = large.length ? { large } : { full }; must(J(got) === J(want), "full", () => `the step gets ${"changes" in got ? "its place" : J(got)}, and not ${J(want)}`); return null; }
  must("changes" in got, "full", () => `the step gets ${J(got)}, and there is room for it`);
  const { changes } = got as { changes: Map<string, Change[]> };
  if (changes.size) R.on?.put(s.now, changes, ends.length ? `${rows[0]!.group}.${rows[0]!.by}` : undefined);
  s.logs.forEach((log, i) => { const l = changes.get(log.name) ?? [], asked = appends.filter((a) => a.to === i).map(({ to: _, ...a }) => a); if (l.length || asked.length || took[i]!.length) n = frame(R, n, i, l, { asked, took: took[i]! }); });
  return n;
}

// ---------------------------------------------------------------- the same, on the reference store

/** as text, where the order of the members does not count */
const sorted = (v: unknown): string => JSON.stringify(v, (_, x: unknown) => (x instanceof Map ? [...x] : x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? "nothing";
const said = (f: () => unknown): string => { try { return sorted(f()); } catch (e) { return `error: ${(e as Error).message}`; } };
/** A store with the same logs: each frame is a commit there, a step one of an instance, and another one a commit without. Each rule is asked
 *  on its logs too, as it has them. */
class OnStore {
  readonly store = new MemoryStore({ id: "S" });
  private run = 1;
  private n = 0;
  constructor() { this.store.fence(1); }
  private c(): string { return `c.${++this.n}`; }
  put(now: number, changes: ReadonlyMap<string, readonly Change[]>, x?: string): void {
    const { store, run } = this, c = this.c(), clock = { now, next: now + 60_000 }, D = x === undefined ? undefined : store.read(x), v = D?.state?.v ?? 0;
    const parts = [...changes].map(([name, l]) => partOf(name, store.log(name), l, { gen: run, c, ...(x !== undefined && { by: { x, v: v + 1 } }) }));
    const got = said(() => (x === undefined ? store.change(run, { c, clock, log: parts[0]!.part }) : store.commit(x, v, run, prepare({ read: D!, c, g: run, payload: null, step: "in", index: new Set(), acked: new Set(), firstOfRun: false, logs: parts, clock }))));
    must(got === '"ok"' && (x !== undefined || parts.length === 1), "store", () => `the store answers ${got} to ${J([...changes])}`);
    for (const p of parts) { const bad = checkOfStore(p.part.log, store.log(p.part.log), p.frame, x === undefined ? undefined : { ...store.read(x), x }); must(!bad.length, "store", () => bad.join("; ")); }
  }
  /** the run ends, with its clock on record, and another one begins */
  closed(now: number, next: number, open: number): void {
    for (const clock of [{ now, next }, { now: open, next: open + 60_000 }]) { const got = said(() => this.store.change(this.run, { c: this.c(), clock })); must(got === '"ok"', "store", () => `the store answers ${got} to the clock ${J(clock)}`); if (clock.now === now && clock.next === next) this.store.fence(++this.run); }
  }
  /** the logs of the store are those of the state, and their bodies are those that were sent */
  same(s: State): void {
    const list = (l: Log): unknown => [l.name, l.id, l.life, l.layouts, l.limits, l.past, l.pieces.map((p) => [p.layout, p.piece, p.end, p.start, p.records.count, p.records.bytes, [...p.records].map((e) => [e.at, e.key, e.size, e.time])]), l.groups.map(({ rows, ...g }) => [g, [...rows].map(([k, r]) => [k, { ...r, ...(r.kept && { kept: { at: r.kept.at, size: r.kept.size } }) }] as const).sort(([a], [b]) => (a < b ? -1 : 1))])];
    s.logs.forEach((log, i) => {
      const own = this.store.log(log.name)!, b = s.books[i]!, body = (at: Position): Json | undefined => this.store.body(log.name, at);
      must(sorted(list(own)) === sorted(list(log)), "store", () => `the log ${log.name} of the store is ${sorted(list(own))}, and not ${sorted(list(log))}`);
      const kept = log.groups.flatMap((g) => [...g.rows.values()].flatMap((r) => r.kept ?? []));
      for (const at of [...here(b).map(pos), ...kept.map((k) => k.at)]) must(body(at) === b.all[at[3]]!.body, "store", () => `the body of ${at[3]} in the store is ${J(body(at))}`);
      must(own.kept === sum(kept), "store", () => `the store has ${own.kept} bytes aside, and not ${sum(kept)}`);
    });
    const now = this.store.times().closings;
    must(J(now) === J(s.closings), "store", () => `the store has the closings ${J(now)}, and not ${J(s.closings)}`);
  }
}
/** the rules, asked on a log and on that of a new store, where the answers have to be the same */
export function onStore(R: Rules): Rules {
  const on = new OnStore(), own = (log: Log): Log => on.store.log(log.name)!;
  const both = (name: string, one: () => unknown, two: () => unknown): void => { const a = said(one), b = said(two); must(a === b, "store", () => `${name} says ${a}, and on the store ${b}`); };
  const asked = Object.fromEntries((["next", "pass", "read", "retain", "floor", "limits", "register", "remove", "report"] as const).map((name) => [name, (log: Log, ...l: unknown[]) => {
    const f = R[name] as (...l: unknown[]) => unknown, call = (): unknown => f(log, ...l);
    both(name, call, () => {
      const got = f(own(log), ...l.map((x) => (x && typeof x === "object" && "rows" in x ? own(log).groups.find((g) => g.id === (x as Group).id) : x))) as { records?: unknown };
      // (a record of the store says more: which commit it is of, and the hash of its body)
      return name === "read" && Array.isArray(got.records) ? { ...got, records: (got.records as Entry[]).map(({ at, key, size, time }) => ({ at, key, size, time })) } : got;
    });
    return call();
  }])) as unknown as Rules;
  return { ...R, ...asked, on, step: (logs, s) => { both("step", () => R.step(logs, s), () => R.step(new Map([...logs].map(([n, l]) => [n, own(l)])), s)); return R.step(logs, s); } };
}

// ---------------------------------------------------------------- what can happen

const LARGE = 1000;
const limitsOf = (l: Partial<Limits> = {}): Limits => ({ largest: l.room ? Math.min(LARGE, l.room.bytes) : LARGE, ...l });
/** whether limits can take a record from a group that has not done it */
const takes = (l: Limits): boolean => l.age !== undefined || l.room?.policy === "oldest";
/** A group that is registered: the answer of the rule, and what the book expects of it. */
function join(R: Rules, s: State, i: number, place: Place, tells: boolean, old?: string): State {
  const log = s.logs[i]!, b = s.books[i]!, k = s.drawn, set = old ?? `s${k}`, id = `g${k}`, got = R.register(log, { name: id, id, component: `C${k}`, set, tells, place });
  const gone = b.left.filter(Boolean).length, refused = s.past.includes(set) || s.readers.some((r) => r.log === i && r.set === set) || (place === "beginning" && gone > 0) || (!tells && takes(log.limits));
  must("refused" in got === refused, "register", () => `a group at ${place} with the instances ${set} is ${"refused" in got ? "refused" : "taken"}`);
  const n: State = { ...s, drawn: k + 1 };
  if (!("changes" in got)) return n;
  const made = alone(R, { ...n, readers: [...n.readers, { id, set, log: i, was: b.all.map((_, o) => (place === "end" || b.left[o] ? 2 : 0)), had: new Map(), passed: [] }], runs: [...n.runs, new Map()] }, i, got.changes), { began } = made.logs[i]!.groups.at(-1)!;
  must(J(began) === J({ place, from: [place === "end" ? b.all.length : 0], gone }), "register", () => `the group has on record that it began at ${J(began)}`);
  return made;
}

/** the limits in the bytes of the store */
const scaled = (l: Limits, unit: number): Limits => ({ ...l, largest: l.largest * unit, ...(l.room && { room: { ...l.room, bytes: l.room.bytes * unit } }) });
/** an append of `size` units of this world: of a store's log, with a body that is as long as it says */
function sent(s: State, to: number, key: Key, size: number, text: string): Append & { to: number } {
  const all = size * s.unit;
  return { to, log: LOGS[to]!, key, size: all, time: s.now, body: s.unit > 1 ? text.padEnd(all - sizeOf(key, ""), ".") : text };
}

export function begin(R: Rules, w: World): State {
  const unit = w.unit ?? 1, made = [w.limits, ...(w.out ? [w.out] : [])].map((l, i) => { const got = R.make({ id: `log${i}`, limits: scaled(limitsOf(l), unit), type: null }); if ("refused" in got) throw new Wrong("make", got.refused); R.on?.put(0, new Map([[LOGS[i]!, got.changes]])); return apply(LOGS[i]!, undefined, got.changes); });
  let s: State = { unit, op: 0, now: 0, closings: [], closed: [], logs: made, books: made.map(() => ({ all: [], left: [] })), readers: [], runs: [], lost: [], past: [], drawn: 0 };
  for (let g = 0; g < (w.groups ?? 1); g++) s = join(R, s, 0, "beginning", !w.deaf);
  if (w.out) s = join(R, s, 1, "beginning", true);
  return s;
}

/** `duty`: the store or a component has to do it at some time: a state from which no such moves lead to the end is stuck. */
export interface Move { name: string; duty: boolean; to: () => State | null }

/** Limits that the log may not be changed to, by the book. */
const limitsRefused = ({ limits, groups }: Log, to: Limits, steps: readonly number[]): boolean => to.largest < limits.largest || (!!to.room && steps.some((n) => n > to.room!.bytes)) || (takes(to) && groups.some((g) => !g.tells));

const named = (o: Op): string => ("send" in o ? `${o.send}${o.unfit ? ", which nobody can take," : ""} is sent${o.size ? `, ${o.size} bytes` : ""}` : "wait" in o ? `${o.wait} ms go by` : "shut" in o ? `the store is closed for ${o.shut} ms${o.late ? `, ${o.late} of them by mistake open` : ""}` : "join" in o ? `a group comes, at ${o.join}${o.old ? ", with the old instances" : ""}${o.deaf ? ", without Truncated" : ""}` : "over" in o ? "every window is over" : "age" in o ? "the first is over by age" : "remove" in o ? "the last group is removed" : `the limits are ${J(o.limits)}`);

export function happen(R: Rules, w: World, s: State, o: Op): State | null {
  const n: State = { ...s, op: s.op + 1, now: s.now + 1 }, log = s.logs[0]!, b = s.books[0]!;
  if ("send" in o) return commit(R, n, [sent(n, 0, o.send, o.size ?? 1, `${o.unfit ? "unfit " : ""}${o.send}${b.all.length}`)]);
  if ("over" in o) return { ...n, books: put(n.books, 0, { ...b, all: b.all.map((x) => ({ ...x, unfit: 1 })) }) };
  if ("age" in o) { const first = here(b)[0]; return first === undefined ? n : retain(R, { ...n, now: Math.max(n.now, overAt(b.all[first]!.time, log.limits.age!, s.closed)) }, 0, w.most ?? 1); }
  if ("wait" in o) { let m: State = { ...s, op: n.op, now: s.now + o.wait }; for (const i of m.logs.keys()) m = retain(R, m, i, w.most ?? 1); return m; }
  if ("shut" in o) {
    const open = s.now + o.shut, next = s.now + (o.late ?? 0);
    R.on?.closed(s.now, next, open);
    return { ...n, now: open, closings: R.opened(s.closings, { now: s.now, next }, open), closed: [...s.closed, { shut: Math.min(next, open), open }], runs: s.runs.map(() => new Map()), lost: s.lost.filter((l) => !l.runs) };
  }
  if ("join" in o) return join(R, n, 0, o.join, !(w.deaf || o.deaf), o.old ? s.past.at(-1) ?? s.readers.find((r) => r.log === 0)?.set : undefined);
  if ("remove" in o) {
    const q = s.readers.map((r) => r.log).lastIndexOf(0), r = s.readers[q];
    if (!r) return n;
    // its steps go on, and what it owes an answer for is still with the component
    const lost = [...[...s.runs[q]!.values()].map((of) => ({ of, runs: true })), ...[...r.had].filter(([, h]) => h.again === undefined).map(([key, { at, mark, by }]) => ({ of: { key, by, at, ...(mark && { mark }) }, runs: false }))].map((x): Lost => ({ id: r.id, set: r.set, main: q === 0, ...x }));
    return alone(R, { ...n, lost: [...n.lost, ...lost], past: [...n.past, r.set], readers: n.readers.filter((_, j) => j !== q), runs: n.runs.filter((_, j) => j !== q) }, 0, R.remove(log, r.id));
  }
  const to = scaled(o.limits, s.unit), steps = w.self ? [(w.times ?? 1) * s.unit] : [], got = R.limits(log, to, steps), refused = limitsRefused(log, to, steps);
  must("refused" in got === refused, "limits", () => `${J(o.limits)} is ${"refused" in got ? "refused" : "taken"}`);
  if ("refused" in got) return n;
  const over = Math.max(0, sum(here(b).map((x) => b.all[x]!)) - (to.room?.bytes ?? Infinity));
  must(got.over === over, "limits", () => `the log is told to be ${got.over} over its room, and not ${over}`);
  return alone(R, n, 0, got.changes);
}

/** All that is over by age leaves, in frames of at most `most` records, and nothing of it stays. */
export function retain(R: Rules, s: State, i: number, most: number): State {
  let n = s;
  for (;;) { const l = R.retain(n.logs[i]!, n.now, n.closings, most); if (!l.length) break; const k = l.filter((c) => c.do === "leave").length; must(k > 0 && k <= most, "age", () => `${k} leave in one frame, of at most ${most}`); n = alone(R, n, i, l, { age: true }); }
  const { age } = n.logs[i]!.limits, b = n.books[i]!, stays = age === undefined ? undefined : here(b).find((o) => overAt(b.all[o]!.time, age, n.closed) <= n.now);
  must(stays === undefined, "age", () => `${b.all[stays!]!.key}${stays} of ${b.all[stays!]!.time} is over at ${n.now}, and stays`);
  return n;
}

const what = (x: Run): string => `${x.mark ? `Truncated (${x.key}${x.at})` : `${x.key}${x.at}`}${x.by === "x" ? "" : ` (${x.by})`}`;
/** what a step of the first group appends, with this end of this message */
function sends(w: World, s: State, main: boolean, x: Run, how: "ack" | "open" | "again"): (Append & { to: number })[] {
  const t = s.books[0]!.all[x.at]!, times = w.times ?? 1, out: (Append & { to: number })[] = [], one = (to: number, k: Key, size: number, body: string): void => { for (let j = 0; j < times; j++) out.push(sent(s, to, k, size, `${body}${times > 1 ? `.${j}` : ""}`)); };
  if (main && !x.mark && w.out && (how === "ack" || (how === "again" && w.also))) one(1, x.key, t.size / s.unit, `${how} ${x.key}${x.at}`);
  if (main && !x.mark && w.self && !t.own && how === "ack") one(0, w.self, 1, `own ${x.key}${x.at}`);
  return out;
}

export function moves(R: Rules, w: World, s: State): Move[] {
  const out: Move[] = [], o = w.ops[s.op], move = (name: string, to: () => State | null, duty = true): void => { out.push({ name, duty, to }); };
  if (o) move(named(o), () => happen(R, w, s, o));
  if (s.runs.some((r) => r.size) || s.lost.some((l) => l.runs)) move("a crash", () => ({ ...s, runs: s.runs.map(() => new Map()), lost: s.lost.filter((l) => !l.runs) }), false);
  const later = s.readers.flatMap((r) => [...r.had.values()].flatMap((h) => (h.again !== undefined && h.again > s.now ? [h.again] : [])));
  if (later.length) move("its time comes", () => ({ ...s, now: Math.min(...later) }));
  s.readers.forEach((r, q) => {
    const b = s.books[r.log]!, log = s.logs[r.log]!, g = log.groups.find((x) => x.id === r.id)!, who = s.readers.length > 1 ? `${r.id}: ` : "", main = q === 0 && r.log === 0, holds = main || !!w.every;
    const floor = R.floor(log, g, 0);
    if (floor.length) move(`${who}the floor is written`, () => { const n = alone(R, s, r.log, floor); checkFloor(n, r, g.floors[0]!); return n; });
    else checkFloor(s, r, g.floors[0]!);
    for (const key of byKey(b.all).keys()) for (const by of w.two ? ["x", "y"] : ["x"]) {
      const run = s.runs[q]!.get(key1({ by, key })), had = r.had.get(key), name = (x: Run): string => `${who}${run ? "the step on" : "a later step for"} ${what(x)}`;
      const end = (x: Run, how: "ack" | "open" | "again", more: End[] = []): State | null => commit(R, s, sends(w, s, main, x, how), [{ of: q, run: x, end: how === "again" ? { again: s.now + (w.delay?.[0] ?? 0) } : how }, ...more]) ?? (run ? { ...s, runs: put(s.runs, q, with1(s.runs[q]!, key1(run), undefined)) } : null);
      const x = run ?? (had && had.by === by && had.again === undefined ? { key, by, at: had.at, ...(had.mark && { mark: had.mark }) } : undefined);
      if (x) {
        const acks = !(main && w.fails === key && !x.mark);
        if (acks) move(`${name(x)} ends with Ack`, () => end(x, "ack"));
        if (holds && !w.firm && !(main && w.also && s.books[1]!.all.length >= w.also) && !(w.delay && s.now > w.delay[1])) move(`${name(x)} ends with Nack`, () => end(x, "again"));
        if (holds && w.later && run) move(`${name(x)} ends, and the answer is owed`, () => end(x, "open"));
        // one step that ends what it has of the other group of its component too, which may be there no more
        if (w.joint && q === 0 && acks) for (const o of [...[...(s.readers[1]?.had ?? [])].filter(([, h]) => h.again === undefined && s.readers[1]!.log === 0).map(([k, { at, mark, by }]): End => ({ of: 1, run: { key: k, by, at, ...(mark && { mark }) }, end: "ack" })), ...s.lost.filter((l) => !l.main).map((l): End => ({ of: l, run: l.of, end: "ack" }))]) if (o.run.by === by) move(`${name(x)} ends with Ack, and also the one for ${what(o.run)} of ${typeof o.of === "number" ? "the other group" : "the group that is gone"}`, () => end(x, "ack", [o]));
        continue;
      }
      const d = had && had.by !== by ? undefined : due(b, r, key, s.now);
      if (!d) continue;
      if (!d.mark && !d.held && b.all[d.at]!.unfit) { move(`${who}${key}${d.at} cannot be taken`, () => alone(R, { ...s, readers: put(s.readers, q, { ...r, passed: [...r.passed, d.at] }) }, r.log, R.pass(log, g, key))); continue; }
      const read: Run = { key, by, at: d.at, ...(d.mark && { mark: d.mark }) };
      move(`${who}${what(read)} is read`, () => ({ ...s, runs: put(s.runs, q, with1(s.runs[q]!, key1(read), read)) }));
    }
  });
  for (const l of s.lost) move(`${l.id}, which was removed: ${l.runs ? "the step on" : "a later step for"} ${what(l.of)} ends with Ack`, () => commit(R, s, sends(w, s, l.main, l.of, "ack"), [{ of: l, run: l.of, end: "ack" }]));
  return out;
}

/** whether all is sent, and all is done but for the key that fails */
export const over = (w: World, s: State): boolean => s.op === w.ops.length && s.readers.every((r, q) => s.books[r.log]!.all.every((x, o) => !open(r, o) || (q === 0 && x.key === w.fails)));

// ---------------------------------------------------------------- every run of a small world

/** a state as a text: two with the same have the same future */
function text(s: State): string {
  const again = (h: { again?: number }): number | string => (h.again === undefined ? "o" : h.again > s.now ? h.again : "a"), by = <V>(m: ReadonlyMap<Key, V>): [Key, V][] => [...m].sort(([a], [c]) => (a < c ? -1 : 1));
  let t = `${s.op}|${s.now}|${s.drawn}|${s.past.join()}|${s.closed.map((c) => `${c.shut}-${c.open}`).join()}|${s.lost.map((l) => `${l.id}${l.runs ? "r" : ""}${what(l.of)}`).join()}`;
  s.logs.forEach((log, i) => {
    const b = s.books[i]!;
    t += `#${J(log.limits)}${b.all.map((x, o) => `${x.key}${x.size}.${x.time}${x.unfit ? "u" : ""}${x.own ? "w" : ""}${b.left[o] ? "-" : "+"}`).join()}`;
    for (const g of log.groups) t += `/${g.floors[0]}${by(g.rows).map(([k, { c, h, m, kept }]) => `${k}${c?.[3] ?? ""}m${m?.[3] ?? ""}h${h ? `${h.by}${h.at[3]}${h.mark ? "m" : ""}${again(h)}` : ""}${kept ? "k" : ""}`).join()}`;
  });
  s.readers.forEach((r, q) => { t += `@${r.id}${r.was.join("")}p${r.passed.join()}${by(r.had).map(([k, h]) => `${h.by}${k}${h.at}${h.mark ? "m" : ""}${again(h)}`).join()}r${by(s.runs[q]!).map(([k, x]) => `${k}${x.at}${x.mark ? "m" : ""}`).join()}`; });
  return t;
}

export interface Result { states: number; moves: number; stopped: boolean; found?: { kind: string; text: string } }
/** Follows every run of a world, and stops at the first thing that is wrong. */
export function search(R: Rules, w: World, most = 400_000, stuck = true): Result {
  const all: State[] = [], from: number[] = [], what: string[] = [], index = new Map<string, number>(), into: number[][] = [];
  let count = 0, i = 0, name = "the start";
  const trail = (j: number, last: string): string => { const l = [last]; for (let k = j; k > 0; k = from[k]!) l.unshift(what[k]!); return l.join("; "); };
  const add = (s: State, j: number, n: string): number => { const t = text(s); let at = index.get(t); if (at === undefined) { check(R, s, all[j]); at = all.length; index.set(t, at); all.push(s); from.push(j); what.push(n); into.push([]); } return at; };
  const done = (found?: Result["found"]): Result => ({ states: all.length, moves: count, stopped: false, ...(found && { found }) });
  try {
    add(begin(R, w), -1, "");
    for (; i < all.length; i++) {
      if (all.length > most) return { ...done(), stopped: true };
      name = "what can happen";
      for (const m of moves(R, w, all[i]!)) { name = m.name; count++; const n = m.to(); if (!n) continue; const at = add(n, i, m.name); if (at !== i && m.duty) into[at]!.push(i); }
    }
  } catch (e) { return done({ kind: e instanceof Wrong ? e.kind : "throws", text: trail(i, `${name} => ${(e as Error).message}`) }); }
  if (stuck) {
    const alive = new Set(all.flatMap((s, j) => (over(w, s) ? [j] : [])));
    for (const j of alive) for (const k of into[j]!) alive.add(k);
    const dead = all.findIndex((_, j) => !alive.has(j));
    if (dead >= 0) return done({ kind: "stuck", text: trail(dead, "from here not all can be done any more") });
  }
  return done();
}

// ---------------------------------------------------------------- long runs, by chance

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** numbers in [0, 1) from a seed */
/** numbers from 0 to 1 by chance, the same ones for the same seed */
export const numbers = (seed: number) => (): number => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32; };

/** A run of a world drawn by `seed`: up to 9 keys and 4 groups, limits that change, a second log, a clock that jumps, a store that closes, and `n` moves;
 *  then nothing new is sent, and all has to be done in the end. What is wrong with it, or null. */
export function chance(R: Rules, seed: number, n: number): string | null {
  let s!: State;
  const next = numbers(seed), int = (k: number): number => Math.floor(next() * k), pick = <T>(l: readonly T[]): T => l[int(l.length)]!, often = (p: number): boolean => next() < p;
  const keys = [..."abcdefghi"].slice(0, 2 + int(8)), ages = [5, 40, 1000, 5 * MIN, HOUR, DAY], deafs = often(0.2);
  const room = (policy: "oldest" | "refuse", least = 3): Limits["room"] => ({ bytes: least + int(3 * keys.length), policy }), age = (): number => pick(ages);
  const limits = (refuse = true): Partial<Limits> => pick<() => Partial<Limits>>([() => ({}), () => ({ age: age() }), () => ({ room: room("oldest") }), () => ({ age: age(), room: room("oldest") }), ...(refuse ? [() => ({ room: room("refuse") }), () => ({ age: age(), room: room("refuse") })] : [])])();
  // a component that appends to the log that it reads: there, a policy that refuses would make a circle with more than one record for each,
  // or with a key that fails
  const self = often(0.25) ? pick(keys) : undefined, mine = limits(), times = self && mine.room?.policy === "refuse" ? 1 : 1 + int(2);
  const w: World = {
    ops: [], ...(R.on && { unit: 300 }), limits: deafs ? (mine.room?.policy === "refuse" ? { room: mine.room } : {}) : mine, groups: int(4), times, later: 1, ...(often(0.5) && { every: 1 as const }), ...(often(0.3) && { two: 1 as const }), ...(often(0.2) && { joint: 1 as const }), delay: [pick([0, 1, 30, MIN]), Infinity], most: pick([1, 3, 100]), ...(deafs && { deaf: 1 }), ...(self && { self }),
    ...(often(0.5) && { out: pick<Partial<Limits>>([{}, { room: room("oldest", 6) }, { room: room("refuse", 6) }, { age: age() }]), ...(often(0.5) && { also: 30 }) }), ...(!self && often(0.2) && { fails: pick(keys) }),
  };
  const op = (at: State): Op => {
    const x = next();
    s = at;
    if (x < 0.72) return { send: pick(keys), ...(often(0.3) && { size: 2 + int(2) }), ...(!deafs && often(0.05) && { unfit: true as const }) };
    if (x < 0.82) return { wait: pick([1, 10, 60, 500, MIN, 20 * MIN, 2 * HOUR]) };
    if (x < 0.87) return { shut: pick([1, 20, 300, MIN, 30 * MIN, 3 * DAY]), ...(often(0.5) && { late: int(2) * (1 + int(MIN)) }) };
    if (x < 0.9) return s.logs[0]!.limits.age === undefined ? { wait: 1 } : { age: 1 };
    if (x < 0.925 && s.logs[0]!.groups.length < 4) return { join: pick(["end", "left", "beginning"] as const), ...(often(0.2) && { old: 1 as const }), ...(deafs && { deaf: 1 as const }) };
    if (x < 0.945) return { remove: 1 };
    if (x < 0.98 && !deafs) return { over: 1 };
    const was = s.logs[0]!.limits.largest / s.unit, l = limits(!self), to = { ...l, largest: l.room ? Math.min(l.room.bytes, was) : LARGE };
    return { limits: often(0.8) && to.largest < was ? { ...to, ...(to.room && { room: { ...to.room, bytes: was } }), largest: was } : to };
  };
  return drive(R, w, seed, { next, steps: n, op, text: () => `run ${seed}, ${J({ ...w, ops: undefined })}` });
}
/** A run of a small world by chance, to its end, or to a place from which it cannot go on, if `ends` is false. What is wrong, or null. */
export const walk = (R: Rules, w: World, seed: number, ends: boolean): string | null => drive(R, w, seed, { next: numbers(seed), steps: 0, ends, text: () => `run ${seed} of ${J(w)}` });

interface Drive { next: () => number; steps: number; op?: (s: State) => Op; ends?: boolean; text: () => string }
function drive(R: Rules, w: World, seed: number, d: Drive): string | null {
  const often = (p: number): boolean => d.next() < p, pick = <T>(l: readonly T[]): T => l[Math.floor(d.next() * l.length)]!, trail: string[] = [];
  let s!: State;
  const go = (name: string, to: () => State | null): void => { trail.push(name); const m = to(); if (!m) { trail.pop(); return; } check(R, m, s); s = d.op ? { ...m, op: 0 } : m; };
  try {
    s = begin(R, w);
    check(R, s);
    for (let i = 0; i < d.steps; i++) {
      const o = often(0.35) ? d.op!(s) : undefined, l = o ? [] : moves(R, w, s).filter((m) => m.duty || often(0.03));
      if (o) go(named(o), () => happen(R, w, s, o)); else if (l.length) { const m = pick(l); go(m.name, m.to); }
    }
    // what the steps still append is counted: one message can become so many in each log
    const times = 1 + (w.times ?? 1), most = 400 + 40 * s.books.reduce((k, b) => k + b.all.length, 0) * (w.self ? times : 1) * (w.out ? times : 1);
    for (let i = 0; !over(w, s); i++) {
      if (i > most && d.ends === false) break;
      must(i < most, "stuck", () => "not all is done in the end");
      const l = moves(R, w, s).filter((m) => m.duty || (!d.op && often(0.05))), ack = l.filter((m) => m.name.endsWith("Ack")), m = pick(ack.length && often(0.5) ? ack : l);
      if (m) go(m.name, m.to);
    }
  } catch (e) { return `${(e as Error).message} (${d.text()}; the last of ${trail.length} moves: ${trail.slice(-12).join("; ")})`; }
  return null;
}

// ---------------------------------------------------------------- a floor that was held for long

/** 600 records of five keys, all done by the first group but the oldest one. Then this one is done, and the floor goes up in frames of 256 records, and no
 *  cursor stays behind it in any of them (Lemma 0 of log-proof.md). What is wrong, or null. */
export function held(R: Rules): string | null {
  const w: World = { ops: [], groups: 2 }, N = 600, keys = [..."abcde"];
  try {
    let s = begin(R, w);
    const all: Told[] = Array.from({ length: N }, (_, o) => ({ key: o ? keys[o % 5]! : "z", size: 1, time: 0, body: `${o}` })), last = new Map(all.map((x, o) => [x.key, o]));
    last.delete("z");
    s = { ...s, books: [{ all, left: all.map(() => false) }], readers: [{ ...s.readers[0]!, was: all.map((_, o) => (o ? 1 : 0)) }, { ...s.readers[1]!, was: all.map(() => 0) }], logs: [apply("in", s.logs[0], [...all.map((x): Change => ({ do: "append", ...x })), ...[...last].map(([key, o]): Change => ({ do: "row", group: "g0", key, row: { c: pos(o) } }))])] };
    check(R, s);
    const at: number[] = [];
    for (const name of ["g0: z0 is read", "g0: the step on z0 ends with Ack", "g0: the floor is written", "g0: the floor is written"]) {
      const m = moves(R, w, s).find((x) => x.name === name), n = m?.to();
      must(!!n, "floor", () => `not possible: ${name}`);
      check(R, n!, s);
      s = n!;
      at.push(s.logs[0]!.groups[0]!.floors[0]!);
    }
    must(J(at) === J([0, PORTION, 2 * PORTION, N]), "floor", () => `the floor goes to ${at.join()}`);
    must(s.logs[0]!.groups[0]!.rows.size === 0, "cursor", () => "a cursor stays");
    return null;
  } catch (e) { return (e as Error).message; }
}
