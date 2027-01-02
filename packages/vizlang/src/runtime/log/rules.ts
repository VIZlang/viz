// The rules of the native log (docs/design/log-proof.md, section 1), as functions of its state: what a group is given next,
// the log's part of the commit of a step, what leaves and what is marked for it, the groups, the limits, and the time while the
// store was closed. They call no store, read no clock and keep nothing: a rule answers with a list of changes, which the store
// applies in one frame, whole or not at all, or with a refusal. The state and the changes are the store's (../store/types.ts).
//
// A rule is asked on the state as it is at the moment of the commit that carries its changes, and not as it was when the step
// was read (1.1). What was read then, it is told (`Took.read`).
//
// This version has logs of one layout with one piece, groups that read by key, and no compaction. The state has a place for more
// (1.6), and each rule refuses a state that has it, rather than serve it by half.
import { plain } from "../store/plain.js";
import { Heap } from "./heap.js";
import type { Change, Clock, Closing, Entry, Group, GroupRecord, Id, Json, Key, Limits, Log, Piece, Position, Row } from "../store/types.js";

/** Whether p is before q: life, then layout, then offset. For two records of one key, which are in one piece whenever they are in
 *  one layout (Lemma 1); positions of two keys are never compared. */
export const before = (p: Position, q: Position): boolean => (p[0] !== q[0] ? p[0] < q[0] : p[1] !== q[1] ? p[1] < q[1] : p[3] < q[3]);
const same = (p: Position | undefined, q: Position | undefined): boolean => p === q || (!!p && !!q && p.every((n, i) => n === q[i]));

/** The piece of a log that this version can serve. */
function piece(log: Log): Piece {
  const p = log.pieces[0];
  if (!p || log.pieces.length !== 1 || log.layouts.length !== 1) throw new Error(plain(`the log ${log.name} has ${log.layouts.length} layouts and ${log.pieces.length} pieces: this version serves one of each`));
  return p;
}
function groupOf(log: Log, id: Id): Group {
  piece(log);
  const g = log.groups.find((x) => x.id === id);
  if (!g) throw new Error(plain(`the log ${log.name} has no group ${id}`));
  return g;
}
const bytes = (l: Iterable<{ size: number }>): number => { let n = 0; for (const e of l) n += e.size; return n; };

const isDone = (e: Entry, row: Row | undefined, floor: number): boolean => (row?.c !== undefined && !before(row.c, e.at)) || e.at[3] < floor;
/** Lemma 2 (b): whether a record that is in the log is done for the group. */
export const done = (group: Group, e: Entry): boolean => isDone(e, group.rows.get(e.key), group.floors[0]!);

/** A row that had no marker gets one. All of the key that is the group's and before `at` is done, or is what the group holds. A row without a
 *  cursor, since no record in the log needed one, gets one that says so, just before `at`: what was done and has left is then told from what
 *  the marker stands for (Lemma 2 (i)). Without it a step that comes too late is taken for one that was given what left while it ran. */
const marked = (r: Row, at: Position): Row => ({ ...r, ...(!r.c && !r.h && at[3] > 0 && { c: [at[0], at[1], at[2], at[3] - 1] as const }), m: at });

/** How many records a floor passes in one frame at most, where it could move far. A floor that is behind is right, and the next frame goes on. */
const PORTION = 256;

/** The rows and the floors of the groups as a frame leaves them, while it is being made. */
class Draft {
  readonly rows = new Map<Group, Map<Key, Row>>();
  readonly floors = new Map<Group, number>();
  /** what leaves in this frame */
  readonly gone = new Set<Entry>();
  /** the bodies that are kept and that the log has no more: what the step had read */
  readonly bodies = new Map<Row["kept"], Json>();
  readonly piece: Piece;
  constructor(readonly log: Log) { this.piece = piece(log); }
  row(g: Group, key: Key): Row { return this.rows.get(g)?.get(key) ?? g.rows.get(key) ?? {}; }
  put(g: Group, key: Key, r: Row): void { const l = this.rows.get(g) ?? new Map<Key, Row>(); this.rows.set(g, l.set(key, r)); }
  done(g: Group, e: Entry): boolean { return isDone(e, this.row(g, e.key), g.floors[0]!); }
  /** A record leaves. Each group that has not done it: the one that holds it keeps its body, and for any other the marker of its key
   *  moves to it. Asked in the order of the log: the first one that leaves says what was done before it, and not the last one of the frame. */
  leave(e: Entry): void {
    this.gone.add(e);
    for (const g of this.log.groups) {
      if (this.done(g, e)) continue;
      const r = this.row(g, e.key);
      if (r.h && !r.h.mark && same(r.h.at, e.at)) this.put(g, e.key, { ...r, kept: { at: e.at, size: e.size } });
      else if (!r.m) this.put(g, e.key, marked(r, e.at));
      else if (before(r.m, e.at)) this.put(g, e.key, { ...r, m: e.at });
    }
  }
  /** At the end of a frame, for every group: no cursor stays that nothing needs (Lemma 2 (d)), which is one on a key that has no record in the
   *  log at or before it and at or above the floor. None was there before, so it can only be one of a key that this frame has touched, or of
   *  which a record left, or one below the new floor. `moves`: the floors of these groups go up to the first record that is not done. */
  settle(moves: ReadonlySet<Group>): void {
    const { records, end } = this.piece;
    for (const g of this.log.groups) {
      const keys = new Set([...(this.rows.get(g)?.keys() ?? []), ...[...this.gone].map((e) => e.key)]), from = g.floors[0]!;
      let to = from, n = 0;
      if (moves.has(g)) {
        to = end;
        for (const e of records.from(from)) if (!this.gone.has(e)) { if (!this.done(g, e) || n++ === PORTION) { to = e.at[3]; break; } keys.add(e.key); }
      }
      this.floors.set(g, to);
      for (const key of keys) { const { c, h, m } = this.row(g, key); if (c && !h && !m && !this.needed(key, c, to)) this.put(g, key, {}); }
    }
  }
  private needed(key: Key, c: Position, floor: number): boolean {
    for (const e of this.piece.records.of(key, floor)) { if (before(c, e.at)) return false; if (!this.gone.has(e)) return true; }
    return false;
  }
  /** What is not as it was. The records leave last: a body that is kept is taken from them. */
  changes(why: "age" | "room"): Change[] {
    const out: Change[] = [];
    for (const [g, l] of this.rows) for (const [key, { c, h, m, kept }] of l) {
      const was = g.rows.get(key) ?? {}, of = { group: g.id, key };
      if (was.kept && !kept) out.push({ do: "unkeep", ...of });
      if (kept && !was.kept) out.push({ do: "keep", ...of, ...kept, ...(this.bodies.has(kept) && { body: this.bodies.get(kept)! }) });
      if (!same(was.c, c) || !same(was.m, m) || !same(was.h?.at, h?.at) || was.h?.again !== h?.again) out.push({ do: "row", ...of, ...((c || h || m) && { row: { ...(c && { c }), ...(h && { h }), ...(m && { m }) } }) });
    }
    for (const [g, to] of this.floors) if (to > g.floors[0]!) out.push({ do: "floor", group: g.id, piece: 0, to });
    for (const e of this.gone) out.push({ do: "leave", at: e.at, why });
    return out;
  }
}

// ---------------------------------------------------------------- what a group is given

/** The first record of the key that the group has not done: after its cursor, which is in the same piece, and not below the floor. What is
 *  done above a floor that is held for long is not gone through. */
function first({ records }: Piece, group: Group, key: Key): Entry | undefined {
  const c = group.rows.get(key)?.c;
  for (const e of records.of(key, Math.max(group.floors[0]!, c ? c[3] + 1 : 0))) return e;
  return undefined;
}

/** What the group is to be given next of this key, or nothing: the held one, from its time on, and `by` is the instance that holds it, the only one
 *  that gets it again; else the marker; else the first record that is not done. It is asked while no step on the key runs. Of two steps that
 *  are given the same, the first to be committed has it, and the other one is `stale`. */
export function next(log: Log, group: Group, key: Key, now: number): { at: Position; mark?: true; held?: true; by?: string } | undefined {
  const p = piece(log), { h, m } = group.rows.get(key) ?? {};
  if (h) return h.again !== undefined && h.again <= now ? { at: h.at, ...(h.mark && { mark: h.mark }), held: true, by: h.by } : undefined;
  if (m) return { at: m, mark: true };
  const e = first(p, group, key);
  return e && { at: e.at };
}

/** The next record of this key has a value whose window is over for good: a marker takes its place (2.6 of 0.4-log.md). Not for
 *  one that the component has had: the model sends that again until its `Ack`. */
export function pass(log: Log, group: Group, key: Key): Change[] {
  const p = piece(log), r = group.rows.get(key) ?? {}, e = r.h || r.m ? undefined : first(p, group, key);
  if (!e) return [];
  if (!group.tells) throw new Error(plain(`the port of the group ${group.name} has no Truncated: nothing can take the place of a record`));
  return [{ do: "row", group: group.id, key, row: marked(r, e.at) }];
}

/** For a reader without a group: what the piece has from `offset` on, whole records, one at least and up to `most` bytes, and where it goes on:
 *  after the last of them, or at the end if there is no more. An offset before that place whose record is not among them has left, from wherever in
 *  the piece; the reader is to be told of it. Or the end alone, if `offset` is past it. (The wire has one way to say that something has left, and
 *  compares `offset` with the start of the piece first: 6.1 of 0.4-log.md.) */
export function read(log: Log, of: number, offset: number, most: number): { records: Entry[]; to: number } | { end: number } {
  const p = piece(log), records: Entry[] = [];
  let n = 0;
  if (of !== 0) throw new Error(plain(`the log ${log.name} has no piece ${of}`));
  if (offset > p.end) return { end: p.end };
  for (const e of p.records.from(offset)) { if (records.length && n + e.size > most) return { records, to: records.at(-1)!.at[3] + 1 }; records.push(e); n += e.size; }
  return { records, to: p.end };
}

// ---------------------------------------------------------------- the commit of a step

/** What a step did on a port with `log`: what it was given there (the position that was read before the step, its size and its body), and how it
 *  ended: with an `Ack`; without one, to be given again from a time on; or with the answer still owed. `set` is the group's set of instances,
 *  and `by` the one of them whose step it is. */
export interface Took {
  log: string; group: Id; set: Id; by: string; key: Key;
  read: { at: Position; mark?: true; size?: number; body?: Json };
  end: { as: "ack" } | { as: "again"; from: number } | { as: "open" };
}
export interface Append { log: string; key: Key; size: number; time: number; body: Json }

/** A log that has no room for a step: how many bytes the step asked for; how many there would be if all had left that may; and who is in
 *  the way: the key of the first record that may not leave, and the name of the first group that has not done it. Without a group nobody
 *  is named. */
export interface Full { log: string; asked: number; free: number; group?: string; key?: Key }
/** A log in which a step can never have a place: one record of it is larger than `most`, the largest that the log takes, or all of
 *  them together are, and `most` is its room. The binding excludes it: so it is wrong, or the limits were changed past it. */
export interface Large { log: string; asked: number; most: number }

/** What a step ends and has no more: another one was committed in between, so that it is done by now, or another instance holds it. The step is not
 *  committed, and not made again with what it has read: what is next is read from the log. */
export interface Stale { log: string; group: Id; key: Key; at: Position; mark?: true }

/** Whether what a step ends is still its own to end: what its instance holds on the key; or, while nothing is held, what is not done yet of what
 *  it can have been given: a marker, what left while the step ran, or the first record that is not done. False: no more. What no order of
 *  commits leads to is an error: `next` has not given it this. */
function given(log: Log, group: Group, { key, by, read: { at, mark } }: Took): boolean {
  const p = piece(log), { c, h, m } = group.rows.get(key) ?? {}, e = p.records.get(at[3]), due = first(p, group, key);
  if (same(at, [log.life, 0, 0, at[3]]) && at[3] < p.end && (!e || e.key === key)) {
    if (h) return same(h.at, at) && h.mark === mark && h.by === by;
    // what left is not done if and only if it is after the cursor, and not after the marker (`marked`)
    const told = !!m && !before(m, at);
    if (e ? done(group, e) : !told || (c && !before(c, at))) return false;
    if (mark ? told : !e || e === due) return true;
  }
  const is = h?.at ?? m ?? due?.at;
  throw new Error(plain(`a step of the group ${group.name} of the log ${log.name} ends ${mark ? "the marker" : "the record"} ${at.join(".")} of the key ${key}, and was given ${is ? `${h?.mark || (!h && m) ? "the marker" : "the record"} ${is.join(".")}` : "nothing"}`));
}

/** The log's part of the commit of a step: what it did on each of its ports with `log`, and what it appended, in the order in which
 *  it was sent. All of it, over all logs, or nothing. An append of a client is a step that took nothing. What a step did for a group that was
 *  removed in between is dropped, and the rest of it goes on. */
export function step(logs: ReadonlyMap<string, Log>, s: { rows: readonly Took[]; appends: readonly Append[] }): { changes: Map<string, Change[]> } | { stale: Stale[] } | { full: Full[] } | { large: Large[] } {
  const changes = new Map<string, Change[]>(), stale: Stale[] = [], full: Full[] = [], large: Large[] = [];
  for (const name of new Set([...s.rows, ...s.appends].map((x) => x.log))) {
    const log = logs.get(name);
    if (!log) throw new Error(plain(`there is no log ${name}`));
    const gone = (t: Took): boolean => log.past.includes(t.set) && !log.groups.some((g) => g.id === t.group);
    const draft = new Draft(log), took = s.rows.filter((t) => t.log === name && !gone(t)).map((t) => ({ ...t, of: groupOf(log, t.group) })), appends = s.appends.filter((a) => a.log === name);
    // 1. the answers
    for (const { of, ...t } of took) {
      const { key, by, end, read: { at, mark } } = t, r = draft.row(of, key);
      if (!given(log, of, t)) { stale.push({ log: name, group: of.id, key, at, ...(mark && { mark }) }); continue; }
      draft.put(of, key, end.as === "ack" ? { c: at, ...(r.m && before(at, r.m) && { m: r.m }) } : { ...r, h: { at, ...(mark && { mark }), by, ...(end.as === "again" && { again: end.from }) } });
    }
    if (stale.length) continue;
    // 2. the appends, and 3. and 4. what has to leave for them
    const asked = bytes(appends), one = Math.max(0, ...appends.map((a) => a.size)), { room, largest } = log.limits;
    if (one > largest) { large.push({ log: name, asked: one, most: largest }); continue; }
    if (room && asked > room.bytes) { large.push({ log: name, asked, most: room.bytes }); continue; }
    const no = room && appends.length ? makeRoom(draft, room, asked) : undefined;
    if (no) { full.push(no); continue; }
    // 5. the body of what is held, when its record left while the step ran
    for (const { of, key, read: { at, size, body } } of took) {
      const r = draft.row(of, key);
      if (!r.h || r.h.mark || r.kept || draft.piece.records.get(at[3])) continue;
      if (size === undefined || body === undefined) throw new Error(plain(`the record ${at.join(".")} of the log ${name} left while a step had it, and the step does not give its body`));
      const kept = { at, size };
      draft.bodies.set(kept, body);
      draft.put(of, key, { ...r, kept });
    }
    // 6. the floor, and the cursors that it frees
    draft.settle(new Set(took.map((t) => t.of)));
    const list: Change[] = [...draft.changes("room"), ...appends.map(({ key, size, time, body }): Change => ({ do: "append", key, size, time, body }))];
    if (list.length) changes.set(name, list);
  }
  return stale.length ? { stale } : large.length ? { large } : full.length ? { full } : { changes };
}

/** What has to leave so that `asked` bytes have a place: with `oldest` the first records; with `refuse` the first ones that every group
 *  has done, from any place, and none while there is no group. It is not asked whether an older one of the key stays, since none can: what a
 *  group has done of a key is the first of it that the log has (Lemma 2 (a)), and so is what every group has done. */
function makeRoom(draft: Draft, room: { bytes: number; policy: "refuse" | "oldest" }, asked: number): Full | undefined {
  const { log, piece: { records } } = draft, refuse = room.policy === "refuse";
  let stay = records.bytes;
  if (stay + asked > room.bytes) for (const e of refuse ? spent(draft) : records) {
    draft.leave(e);
    stay -= e.size;
    if (stay + asked <= room.bytes) break;
  }
  return stay + asked <= room.bytes ? undefined : { log: log.name, asked, free: Math.max(0, room.bytes - stay), ...(refuse && waitsFor(draft)) };
}

/** How many records the walk below looks at for each row of a group, before it goes by the rows: one by its key costs about three times as much. */
const LOOK = 4;
/** After how many that leave it walks again: taken by the rows one costs up to five times as much, and where so many leave, or could, they are not far apart. */
const MANY = 1000;
/** The records that every group has done, in the order of the log. A log that has no room is full of what some group has not done, and asks this
 *  at each frame while a step waits: so the walk from the start ends soon after the lowest floor, and goes on by the rows of the group of that
 *  floor. None is left out: what this group has done at or above its floor is of a key of which it has a row, with what the step itself ends; and
 *  from any place on it is the first of that key (Lemma 2 (a)), so the first one that some group has not done ends the key. Of each key one is
 *  looked at, and the next one when that leaves: behind a message that does not go on there can be very many that are done, and one is enough. */
function* spent(draft: Draft): Iterable<Entry> {
  const { log: { groups }, piece: { records } } = draft, last = lowest(groups);
  if (!last) return;
  const floor = last.floors[0]!, own = draft.rows.get(last) ?? new Map<Key, Row>(), all = (e: Entry): boolean => groups.every((g) => draft.done(g, e));
  let look = LOOK * (last.rows.size + own.size), from = Infinity;
  for (const e of records) { if (e.at[3] >= floor && look-- === 0) { from = e.at[3]; break; } if (all(e)) yield e; }
  if (from === Infinity) return;
  const heads = new Heap<{ e: Entry; then: Iterator<Entry> }>((a, b) => a.e.at[3] < b.e.at[3]), add = (then: Iterator<Entry>): void => { const r = then.next(); if (!r.done && all(r.value)) heads.push({ e: r.value, then }); };
  for (const key of new Set([...last.rows.keys(), ...own.keys()])) add(records.of(key, from)[Symbol.iterator]());
  let many = MANY;
  for (let h = heads.pop(); h; h = heads.pop()) {
    if (many-- === 0) { for (const e of records.from(h.e.at[3])) if (all(e)) yield e; return; }
    yield h.e;
    add(h.then);
  }
}
const lowest = (groups: readonly Group[]): Group | undefined => groups.reduce<Group | undefined>((l, g) => (l && l.floors[0]! <= g.floors[0]! ? l : g), undefined);

/** The first record that some group has not done, and the first of these groups: below the lowest floor there is none. */
function waitsFor(draft: Draft): { group: string; key: Key } | undefined {
  const { log: { groups }, piece: { records } } = draft;
  for (const e of records.from(lowest(groups)?.floors[0] ?? Infinity)) { const g = groups.find((x) => !draft.done(x, e)); if (g) return { group: g.name, key: e.key }; }
  return undefined;
}

// ---------------------------------------------------------------- what leaves by age, and the floor

/** What is over by age at `now`, from the start of the piece, at most `most` records for one frame. */
export function retain(log: Log, now: number, closings: readonly Closing[], most: number): Change[] {
  const draft = new Draft(log), { age } = log.limits;
  if (age === undefined) return [];
  for (const e of draft.piece.records) { if (draft.gone.size >= most || due(e.time, age, closings) > now) break; draft.leave(e); }
  draft.settle(new Set());
  return draft.changes("age");
}

/** The floor of a piece without a step: up to the first record that is not done, or the end, with the cursors that it frees. Nothing: it is there. */
export function floor(log: Log, group: Group, of: number): Change[] {
  const draft = new Draft(log);
  if (of !== 0) throw new Error(plain(`the log ${log.name} has no piece ${of}`));
  draft.settle(new Set([group]));
  return draft.changes("room");
}

// ---------------------------------------------------------------- the log, its limits and its groups

/** what is wrong with the limits by themselves */
function wrong(l: Limits): string | undefined {
  const count = (n: number): boolean => Number.isSafeInteger(n) && n > 0;
  if (!count(l.largest)) return `the largest size of a record has to be a whole number of bytes above 0, and is ${l.largest}`;
  if (l.age !== undefined && !count(l.age)) return `an age has to be a whole number of ms above 0, and is ${l.age}`;
  if (l.room && !(count(l.room.bytes) && l.room.bytes >= l.largest)) return `the room has to be a whole number of bytes, no less than the largest size of a record, ${l.largest}, and is ${l.room.bytes}`;
  return undefined;
}
/** whether a log with these limits can take a record away from a group that has not done it */
const removes = (l: Limits): boolean => l.age !== undefined || l.room?.policy === "oldest";
const silent = (group: string): string => `the log removes records that a group has not done, and the contract of the port of ${group} has no Truncated`;

/** A new log, of one layout with one piece. */
export function make(ask: { id: Id; limits: Limits; type: Json }): { changes: Change[] } | { refused: string } {
  const refused = wrong(ask.limits);
  return refused ? { refused } : { changes: [{ do: "make", id: ask.id, layouts: [{ pieces: 1, type: ask.type }], limits: ask.limits }] };
}

/** Other limits for the log. `steps`: for each append port that is bound to the log, the most bytes that one step of its component
 *  appends. Nothing leaves by it: `over` is by how many bytes the log has more than its new room, and the next append removes that much
 *  (`oldest`), or is refused until it is done (`refuse`). That a policy `refuse` makes no circle is asked by the binding, which knows the
 *  other components. */
export function limits(log: Log, to: Limits, steps: readonly number[]): { changes: Change[]; over: number } | { refused: string } {
  const { records } = piece(log), refused = wrong(to), most = Math.max(0, ...steps), deaf = removes(to) ? log.groups.find((g) => !g.tells) : undefined;
  if (refused) return { refused };
  if (to.largest < log.limits.largest) return { refused: `the largest size of a record cannot become less than ${log.limits.largest}: a body that was taken before can still wait for its append` };
  if (to.room && most > to.room.bytes) return { refused: `a step of a component appends up to ${most} bytes, and the room is ${to.room.bytes}` };
  if (deaf) return { refused: silent(deaf.name) };
  return { changes: [{ do: "limits", limits: to }], over: to.room ? Math.max(0, records.bytes - to.room.bytes) : 0 };
}

/** A group begins at the end of the log (what is there is not for it), at what is left, or at the beginning, which is the same and is
 *  refused once a record has left. The group has on record how many had left: its component is not told of them. */
export function register(log: Log, ask: { name: string; id: Id; component: string; set: Id; tells: boolean; place: GroupRecord["began"]["place"] }): { changes: Change[] } | { refused: string } {
  const p = piece(log), { name, id, component, set, tells, place } = ask, had = log.groups.find((g) => g.name === name || g.set === set);
  if (had) return { refused: `the log ${log.name} has the group ${had.name}, of the component ${had.component}` };
  if (log.past.includes(set)) return { refused: `a group of these instances of ${component} was removed from the log ${log.name}: to read it again the component begins with new instances` };
  if (!tells && removes(log.limits)) return { refused: silent(name) };
  const gone = p.end - p.records.count, at = place === "end" ? p.end : 0;
  if (place === "beginning" && gone > 0) return { refused: `${gone} records have left the log ${log.name}: a group can begin at what is left, or at the end` };
  return { changes: [{ do: "register", group: { name, id, component, set, by: "key", tells, began: { place, from: [at], gone }, floors: [at] } }] };
}

/** The group goes, with its rows and the bodies that are kept for it. Its set of instances is not registered here again: what they have
 *  done is known no more. */
export const remove = (log: Log, group: Id): Change[] => [{ do: "remove", group: groupOf(log, group).id }];

// ---------------------------------------------------------------- the report

export interface Count { count: number; bytes: number }
/** What a group has not done yet, and what it has on record. */
export interface Behind {
  name: string; id: Id; component: string; began: GroupRecord["began"]; floor: number;
  /** the records in the log that it has not done, and the first of them, which holds its floor */
  left: Count; first?: { at: Position; key: Key; time: number };
  /** the keys with a marker, and those with a message in hand */
  marks: number; held: number;
  /** the bodies that are kept for it, since their records left */
  kept: Count;
}
/** What a log has, and how far behind each group is: `left` and the time of `first` are its lag. */
export interface Report { name: string; id: Id; limits: Limits; start: number; end: number; records: Count; kept: Count; groups: Behind[] }

export function report(log: Log): Report {
  const { start, end, records } = piece(log), sum = (l: readonly { size: number }[]): Count => ({ count: l.length, bytes: bytes(l) });
  const kept = (g: Group): { size: number }[] => [...g.rows.values()].flatMap((r) => r.kept ?? []);
  const groups = log.groups.map((g): Behind => {
    const left = [...records.from(g.floors[0]!)].filter((e) => !done(g, e)), rows = [...g.rows.values()], e = left[0];
    return { name: g.name, id: g.id, component: g.component, began: g.began, floor: g.floors[0]!, left: sum(left), ...(e && { first: { at: e.at, key: e.key, time: e.time } }), marks: rows.filter((r) => r.m).length, held: rows.filter((r) => r.h).length, kept: sum(kept(g)) };
  });
  return { name: log.name, id: log.id, limits: log.limits, start, end, records: { count: records.count, bytes: records.bytes }, kept: sum(log.groups.flatMap(kept)), groups };
}

// ---------------------------------------------------------------- the time while the store was closed

/** What a wait has at least after an opening, if it had as much when the store closed: 15 minutes. */
export const GRACE = 15 * 60_000;

/** When a wait that began at `from` and has the length `length` is over. A wait that was still to come when the store closed has, after
 *  the opening, at least the time that it had left then, but no more than 15 minutes by this rule. A closing from before the wait began
 *  changes nothing. */
export function due(from: number, length: number, closings: readonly Closing[]): number {
  let d = from + length;
  for (const { shut, open } of closings) if (shut >= from && d > shut) d = Math.max(d, open + Math.min(d - shut, GRACE));
  return d;
}

/** How often a store puts its clock on record while waits of these lengths are open: a quarter of the shortest, and a minute at most. */
export const beat = (waits: readonly number[]): number => Math.min(60_000, ...waits.map((w) => Math.max(1, Math.floor(w / 4))));

/** The closings that a store has on record after an opening at `open`. `clock` is the one on record: after a crash the store takes itself to
 *  have been open until the next one would have been due. A closing moves only waits that have at most 15 minutes left after it, so it
 *  goes once the store was open for as long, by its own count. */
export function opened(closings: readonly Closing[], clock: Clock, open: number): Closing[] {
  const all = [...closings, { shut: Math.min(clock.next, open), open }], out: Closing[] = [];
  let counted = 0;
  for (let i = all.length - 1; i >= 0 && counted < GRACE; i--) { out.unshift(all[i]!); if (i > 0) counted += all[i]!.shut - all[i - 1]!.open; }
  return out;
}
