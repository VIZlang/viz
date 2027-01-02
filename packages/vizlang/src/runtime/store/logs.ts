// The logs of a store (docs/design/log-store.md): what each store has of them, in memory, and what a list of changes means for it. Both
// stores run on this, the reference model and the engine, and so does the one who commits, for the sum that it has to name (`partOf`).
// Nothing here knows a rule of a log: why a record leaves, what is marked and who is given what is decided in ../log/rules.ts. (It asks one of them, which closings are
// kept, since these are of the store and not of a log.)
//
// A log is a set of *things*, each with a name: the log itself, its pieces, its records, its groups, their rows, the bodies that are kept
// aside, the last two frames that changed it, and for each instance that ever did, its last one. A change says which of them are another
// afterwards, or gone (`plan`). The sum of a log is over the hashes of all of them (log-store.md, section 3), so it follows each change, and it is
// the same whatever way led to them: a thing that the disk lost, or a commit of which a store applied a part, shows in it (`checkLog`).
import { canonical, sha256, type Json } from "./canonical.js";
import { plain } from "./plain.js";
import { opened } from "../log/rules.js";
import type { Change, Closing, Clock, CommitId, Entry, FrameName, Group, GroupRecord, Id, Key, Layout, Limits, LogPart, LogState, Logged, Piece, Position, Records, Row, Snapshot, StoredEntry } from "./types.js";

// ---------------------------------------------------------------------------------------------------------------------
// The size of a record

/** What a record takes beside its key and its body: in its frame and in a snapshot. A record has its size on record, so another version may count in another way */
export const RECORD = 256;
/** the size of a record, as the account of the store counts it: known before anything is written */
export const sizeOf = (key: Key, body: Json): number => sizeIn(key, canonical(body));
const sizeIn = (key: Key, text: string): number => RECORD + Buffer.byteLength(key, "utf8") + Buffer.byteLength(text, "utf8");

// ---------------------------------------------------------------------------------------------------------------------
// A part of a transaction, as a store takes it, and as a frame has it

/** who made a frame: the generation, the commit, and the instance with its version, when it has one */
export interface Who { gen: number; c: CommitId; by?: { of?: string; x: string; v: number } }
/** a change with the hash and the length of its body in place of the body */
export type Taken =
  | Exclude<Change, { do: "append" } | { do: "keep" }>
  | { do: "append"; key: Key; size: number; time: number; hash: string; len: number }
  | { do: "keep"; group: Id; key: Key; at: Position; size: number; hash?: string; len?: number };
export interface TakenPart { log: string; seen: number; sum: string; changes: Taken[] }

/** the lengths of the bodies that come with these parts, in their order */
export const lengthsOf = (parts: readonly TakenPart[]): number[] => parts.flatMap((p) => p.changes.flatMap((c) => ((c.do === "append" || c.do === "keep") && c.len !== undefined ? [c.len] : [])));

/** What a store takes of the parts of a transaction before it changes anything: each field is read once, and the texts of the bodies, in the order of the changes that have one. Throws on
 *  what is not JSON, and on a size that is not that of its record */
export function takeParts(given: readonly LogPart[]): { parts: TakenPart[]; bodies: string[] } {
  const bodies: string[] = [], parts: TakenPart[] = [], names = new Set<string>();
  const refused = (what: string, v: unknown) => new TypeError(`a part of a log with ${what} of type ${v === null ? "null" : typeof v}${typeof v === "number" ? ` (${v})` : ""}`);
  for (const p of given) {
    const { log, seen, sum, changes } = p;
    if (typeof log !== "string" || !log) throw refused("a name", log);
    if (!Number.isSafeInteger(seen) || seen < 0) throw refused("a count", seen);
    if (typeof sum !== "string" || !/^[0-9a-f]{64}$/.test(sum)) throw refused("a sum", sum);
    if (names.has(log)) throw new Error(plain(`two parts of the log ${log} in one transaction`));
    names.add(log);
    parts.push({ log, seen, sum, changes: [...changes].map((one) => taken(one, bodies)) });
  }
  return { parts, bodies };
}
function taken(one: Change, bodies: string[]): Taken {
  const { body, ...rest } = one as Change & { body?: Json }, c = JSON.parse(canonical(rest)) as Taken;
  if (c.do !== "append" && (c.do !== "keep" || body === undefined)) return c;
  if ("from" in c) throw new Error("an append of a registered sender, and this version registers none");
  const text = canonical(body);
  if (c.do === "append" && c.size !== sizeIn(c.key, text)) throw new Error(`an append of the size ${c.size}, and its key and its body have ${sizeIn(c.key, text)}`);
  bodies.push(text);
  return { ...c, hash: sha256(body), len: Buffer.byteLength(text, "utf8") };
}

// ---------------------------------------------------------------------------------------------------------------------
// The things of a log

/** the record of a log itself */
export interface LogRecord { id: Id; life: number; layouts: readonly Layout[]; limits: Limits; past: readonly Id[]; rest?: readonly { name: string; id: Id }[] }
export interface Kept { at: Position; size: number; hash: string }
type Cells = Pick<Row, "c" | "h" | "m">;
/** A thing of a log with its value (null: it is gone, and with a group all that it has). `body`: where its body is, which is no part of the value, and its hash is: its place in the list of the
 *  frame's bodies, or, of one that is kept aside, the record that has it */
export type Thing =
  | { of: "log"; value: LogRecord }
  | { of: "piece"; at: readonly [life: number, layout: number, piece: number]; value: readonly [end: number, start: number] }
  | { of: "record"; at: Position; value: StoredEntry | null; body?: number }
  | { of: "group"; id: Id; value: GroupRecord | null }
  | { of: "row"; group: Id; key: Key; value: Cells | null }
  | { of: "kept"; group: Id; key: Key; value: Kept | null; body?: number | Position }
  /** a frame that changed the log: the last one is on record, and the one before it */
  | { of: "frame"; seen: number; c: CommitId; value: true | null }
  /** the last frame of an instance on this log */
  | { of: "last"; x: string; value: readonly [seen: number, c: CommitId] };
type Name = Thing extends infer T ? T extends Thing ? Omit<T, "value" | "body"> : never : never;

function nameOf(t: Name): string {
  switch (t.of) {
    case "log": return canonical(["log"]);
    case "piece": case "record": return canonical([t.of, ...t.at]);
    case "group": return canonical(["group", t.id]);
    case "row": case "kept": return canonical([t.of, t.group, t.key]);
    case "frame": return canonical(["frame", t.seen, t.c]);
    case "last": return canonical(["last", t.x]);
  }
}
/** the name of an instance on a log: of two components that have an instance of one name, each has its own */
const lastOf = (by: { of?: string; x: string }): string => canonical([by.of ?? "", by.x]);

const MOD = 1n << 256n;
const mod = (n: bigint): bigint => ((n % MOD) + MOD) % MOD;
const hashOf = (name: string, value: unknown): bigint => BigInt(`0x${sha256([name, value])}`);
const hex = (n: bigint): string => n.toString(16).padStart(64, "0");
/** the sum of a log that has nothing */
const NONE = hex(0n);

const same = (p: Position, q: Position): boolean => p.every((n, i) => n === q[i]);
const cells = (r: Row | undefined): Cells | null => (r && (r.c || r.h || r.m) ? { ...(r.c && { c: r.c }), ...(r.h && { h: r.h }), ...(r.m && { m: r.m }) } : null);

// ---------------------------------------------------------------------------------------------------------------------
// The records of a piece

/** By their offset, and by their key. What left from the start is let go, of the piece and of each key: as a rule the first ones leave first */
export class RecordsOf implements Records {
  /** the offset of the first place of `list`, of which the first `head` are empty */
  private base = 0;
  private head = 0;
  private list: (StoredEntry | undefined)[] = [];
  private readonly keys = new Map<Key, { list: StoredEntry[]; head: number }>();
  count = 0;
  bytes = 0;
  get(offset: number): StoredEntry | undefined { return this.list[offset - this.base]; }
  /** the one with the largest offset */
  get last(): StoredEntry | undefined { for (let i = this.list.length - 1; i >= this.head; i--) if (this.list[i]) return this.list[i]; return undefined; }
  *from(offset: number): Iterable<StoredEntry> { for (let i = Math.max(this.head, offset - this.base); i < this.list.length; i++) { const e = this.list[i]; if (e) yield e; } }
  *of(key: Key, from = 0): Iterable<StoredEntry> { const k = this.keys.get(key); for (let i = k ? place(k.list, k.head, from) : 0; k && i < k.list.length; i++) yield k.list[i]!; }
  [Symbol.iterator](): Iterator<StoredEntry> { return this.from(0)[Symbol.iterator](); }

  /** the record at an offset is this one from now on; undefined: there is none */
  set(offset: number, e: StoredEntry | undefined): void {
    const was = this.get(offset);
    if (was) { this.count--; this.bytes -= was.size; this.unkey(was); }
    if (e) {
      if (!this.list.length) this.base = offset;
      // (only a store that applies what it should not comes to an offset below those that it has)
      for (; offset < this.base; this.base--) this.list.unshift(undefined);
      this.list[offset - this.base] = e;
      this.head = Math.min(this.head, offset - this.base);
      this.count++; this.bytes += e.size;
      const k = this.keys.get(e.key);
      if (k) k.list.splice(place(k.list, k.head, offset), 0, e); else this.keys.set(e.key, { list: [e], head: 0 });
    } else if (was) this.list[offset - this.base] = undefined;
    while (this.head < this.list.length && !this.list[this.head]) this.head++;
    if (this.head === this.list.length || (this.head > 1024 && this.head * 2 > this.list.length)) { this.list.splice(0, this.head); this.base += this.head; this.head = 0; }
  }
  private unkey(e: StoredEntry): void {
    const k = this.keys.get(e.key)!;
    if (k.list[k.head] === e) k.head++; else k.list.splice(k.list.indexOf(e, k.head), 1);
    if (k.head === k.list.length) this.keys.delete(e.key);
    else if (k.head > 64 && k.head * 2 > k.list.length) { k.list.splice(0, k.head); k.head = 0; }
  }
}
/** the place of the first of `list`, from `lo` on, at this offset or after it */
function place(list: readonly StoredEntry[], lo: number, offset: number): number {
  let hi = list.length;
  if (lo < hi && list[hi - 1]!.at[3] < offset) return hi;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid]!.at[3] < offset) lo = mid + 1; else hi = mid; }
  return lo;
}
/** the records of a log for a test of the rules, which has no store */
export function recordsOf(entries: Iterable<Entry>): Records {
  const r = new RecordsOf();
  for (const e of entries) r.set(e.at[3], e as StoredEntry);
  return r;
}

// ---------------------------------------------------------------------------------------------------------------------
// A log, as a store has it

interface PieceOf extends Piece { records: RecordsOf }
interface GroupOf extends Group { rows: Map<Key, Row> }
/** `P`: what the store finds a body by, its text or its place on the disk. `uses`: it is told of each place that a thing of the log has from now on (1), and has no more (-1) */
export class LogOf<P> implements LogState {
  id: Id = ""; life = 0; layouts: readonly Layout[] = []; limits: Limits = { largest: 0 }; past: readonly Id[] = []; rest?: LogRecord["rest"];
  readonly pieces: PieceOf[] = [];
  readonly groups: GroupOf[] = [];
  seen = 0; c: CommitId = ""; sum = NONE;
  kept = 0;
  private frames: FrameName[] = [];
  private readonly lasts = new Map<string, readonly [seen: number, c: CommitId]>();
  /** the place of each body, by the record or what is kept aside that has it; and what is kept aside, by where it was */
  private readonly places = new WeakMap<object, P>();
  private readonly aside = new Map<string, Kept[]>();
  /** the sum of what is there, and the part of it that each group has */
  private total = 0n;
  private readonly parts = new Map<Id, bigint>();
  constructor(readonly name: string, private readonly uses: (place: P, by: 1 | -1) => void = () => { /* nobody counts */ }) {}

  found(): string { return hex(this.total); }
  last(by: { of?: string; x: string }): FrameName | undefined { const l = this.lasts.get(lastOf(by)); return l && { seen: l[0], c: l[1] }; }
  /** where the body at `at` is, and its hash: that of the record, or of what is kept aside from there */
  body(at: Position): { place: P; hash: string } | undefined {
    const e = this.record(at) ?? this.aside.get(at.join())?.[0];
    return e && { place: this.places.get(e)!, hash: e.hash };
  }
  record(at: Position): StoredEntry | undefined { const e = this.piece(at)?.records.get(at[3]); return e && same(e.at, at) ? e : undefined; }
  private piece(at: readonly [number, number, number, ...number[]]): PieceOf | undefined { return at[0] === this.life || !this.id ? this.pieces.find((p) => p.layout === at[1] && p.piece === at[2]) : undefined; }
  private group(id: Id): GroupOf | undefined { return this.groups.find((g) => g.id === id); }
  /** how many things a snapshot has to name, near enough: the records, the rows of the groups, and the last frames of instances */
  get many(): number { return this.lasts.size + this.pieces.reduce((n, p) => n + p.records.count, 0) + this.groups.reduce((n, g) => n + g.rows.size, 0); }
  /** the time of the last record of each piece, the largest of them; 0: none has one */
  get time(): number { return Math.max(0, ...this.pieces.map((p) => p.records.last?.time ?? 0)); }
  /** the frames on record */
  get framed(): readonly FrameName[] { return this.frames; }

  /** the value of a thing as it is now; null: there is none */
  value(t: Name): unknown {
    switch (t.of) {
      case "log": return this.id ? { id: this.id, life: this.life, layouts: this.layouts, limits: this.limits, past: this.past, ...(this.rest && { rest: this.rest }) } : null;
      case "piece": { const p = this.piece(t.at); return p && p.end >= 0 ? [p.end, p.start] : null; }
      case "record": return this.record(t.at) ?? null;
      case "group": { const g = this.group(t.id); if (!g) return null; const { rows: _, ...r } = g; return r; }
      case "row": return cells(this.group(t.group)?.rows.get(t.key));
      case "kept": return this.group(t.group)?.rows.get(t.key)?.kept ?? null;
      case "frame": return this.frames.some((f) => f.seen === t.seen && f.c === t.c) ? true : null;
      case "last": return this.lasts.get(t.x) ?? null;
    }
  }
  /** what a thing is in the sum of what is there: with a group all that it has */
  weight(t: Name, name = nameOf(t)): bigint {
    if (t.of === "group" && !this.group(t.id)) return 0n;
    const was = this.value(t);
    return was === null ? 0n : hashOf(name, was);
  }
  /** all that a group has in the sum */
  weightOf(group: Id): bigint { return this.parts.get(group) ?? 0n; }

  /** A thing is as `t` says from now on: the sum of what is there follows it, by what *was* there, whatever the one who made `t` took it for */
  set(t: Thing, at?: P): void {
    if ((t.of === "row" || t.of === "kept") && !this.group(t.group)) return; // (of a group that is gone: it is dead without being named)
    const name = nameOf(t), gone = t.of === "group" && t.value === null;
    this.put(t, { was: gone ? this.weightOf(t.id) : this.weight(t, name), is: t.value === null ? 0n : hashOf(name, t.value) }, at);
  }
  private put(t: Thing, { was, is }: { was: bigint; is: bigint }, at?: P): void {
    this.total = mod(this.total - was + is);
    const group = t.of === "group" ? t.id : t.of === "row" || t.of === "kept" ? t.group : undefined;
    if (group !== undefined) { if (t.of === "group" && !t.value) this.parts.delete(group); else this.parts.set(group, mod(this.weightOf(group) - was + is)); }
    switch (t.of) {
      case "log": Object.assign(this, { rest: undefined, ...t.value }); return;
      case "piece": {
        const [, layout, piece] = t.at, [end, start] = t.value, p = this.piece(t.at);
        if (p) { p.end = end; p.start = start; } else this.pieces.push({ layout, piece, end, start, records: new RecordsOf() });
        return;
      }
      case "record": {
        // (only a store that applies what it should not comes to a record of a piece that is not there)
        if (!this.piece(t.at)) this.pieces.push({ layout: t.at[1], piece: t.at[2], end: -1, start: 0, records: new RecordsOf() });
        const records = this.piece(t.at)!.records;
        this.leaves(records.get(t.at[3]));
        records.set(t.at[3], t.value ?? undefined);
        if (t.value) this.comes(t.value, at!);
        return;
      }
      case "group": {
        const i = this.groups.findIndex((g) => g.id === t.id);
        if (t.value) { if (i >= 0) Object.assign(this.groups[i]!, t.value); else this.groups.push({ ...t.value, rows: new Map() }); return; }
        if (i >= 0) for (const r of this.groups.splice(i, 1)[0]!.rows.values()) this.aways(r.kept as Kept | undefined);
        return;
      }
      case "row": this.cell(t.group, t.key, ({ kept }) => ({ ...t.value, ...(kept && { kept }) })); return;
      case "kept":
        this.aways(this.group(t.group)?.rows.get(t.key)?.kept as Kept | undefined);
        this.cell(t.group, t.key, ({ kept: _, ...r }) => (t.value ? { ...r, kept: t.value } : r));
        if (t.value) { this.kept += t.value.size; const k = t.value.at.join(); this.aside.set(k, [...this.aside.get(k) ?? [], t.value]); this.comes(t.value, at!); }
        return;
      case "frame":
        this.frames = this.frames.filter((f) => f.seen !== t.seen || f.c !== t.c);
        if (t.value) this.frames.push({ seen: t.seen, c: t.c });
        return;
      case "last": this.lasts.set(t.x, t.value); return;
    }
  }
  private comes(e: object, at: P): void { this.places.set(e, at); this.uses(at, 1); }
  private leaves(e: object | undefined): void { if (e && this.places.has(e)) { this.uses(this.places.get(e)!, -1); this.places.delete(e); } }
  private aways(e: Kept | undefined): void {
    if (!e) return;
    this.kept -= e.size;
    const k = e.at.join(), rest = this.aside.get(k)!.filter((o) => o !== e);
    if (rest.length) this.aside.set(k, rest); else this.aside.delete(k);
    this.leaves(e);
  }
  private cell(group: Id, key: Key, f: (r: Row) => Row): void {
    const g = this.group(group)!, r = f(g.rows.get(key) ?? {});
    if (Object.keys(r).length) g.rows.set(key, r); else g.rows.delete(key);
  }
  /** a thing of a snapshot, of a log that has not got it yet */
  load(t: Thing, at?: P): void { this.put(t, { was: 0n, is: hashOf(nameOf(t), t.value) }, at); }
  /** the body of the record at `at`, in the log or kept aside, is somewhere else from now on */
  move(at: Position, to: P): void { for (const e of [this.record(at), ...(this.aside.get(at.join()) ?? [])]) if (e) { this.leaves(e); this.comes(e, to); } }
  /** what a frame writes of a log beside its things: its count and its commit, and the sum that the log has to have, as the one who commits says */
  register({ seen, c, sum }: FrameName & { sum: string }): void { this.seen = seen; this.c = c; this.sum = sum; }

  /** a whole frame at once: `p` was made on this log as it is */
  apply(p: Plan, placeOf: (body: number) => P): void {
    // (a body that is kept aside is found by its record, before that goes)
    const at = p.things.map((t) => ("body" in t && t.body !== undefined ? (typeof t.body === "number" ? placeOf(t.body) : this.body(t.body)!.place) : undefined));
    p.things.forEach((t, i) => { this.put(t, p.weights[i]!, at[i]); });
    this.register(p);
  }
  /** everything that the log has, and the place of each body: what a snapshot writes */
  *things(): Iterable<{ t: Thing; place?: P }> {
    yield { t: { of: "log", value: this.value({ of: "log" }) as LogRecord } };
    for (const { layout, piece, end, start, records } of this.pieces) {
      yield { t: { of: "piece", at: [this.life, layout, piece], value: [end, start] } };
      for (const e of records) yield { t: { of: "record", at: e.at, value: e }, place: this.places.get(e) };
    }
    for (const { rows, ...value } of this.groups) {
      yield { t: { of: "group", id: value.id, value } };
      for (const [key, r] of rows) {
        const c = cells(r), kept = r.kept as Kept | undefined;
        if (c) yield { t: { of: "row", group: value.id, key, value: c } };
        if (kept) yield { t: { of: "kept", group: value.id, key, value: kept }, place: this.places.get(kept) };
      }
    }
    for (const { seen, c } of this.frames) yield { t: { of: "frame", seen, c, value: true } };
    for (const [x, value] of this.lasts) yield { t: { of: "last", x, value } };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// What a list of changes means

/** What one frame makes of a log: each thing that it changes, once, as it is afterwards, with what it was in the sum and what it is; the positions of its appends, in their order; the count, the commit, and the sum after it */
export interface Plan extends FrameName { things: Thing[]; weights: { was: bigint; is: bigint }[]; at: { at: Position; hash: string }[]; sum: string }

/** What `part` makes of `log` (undefined: there is none of its name). It changes nothing. Throws on a change that this version does not serve, or that has nothing to change: a store then takes nothing of the frame */
export function plan(log: LogOf<unknown> | undefined, part: Omit<TakenPart, "sum">, who: Who): Plan {
  const on = log ?? new LogOf<unknown>(part.log), things = new Map<string, Thing>(), at: Plan["at"] = [], seen = on.seen + 1;
  const wrong = (why: string): Error => new Error(plain(`the log ${part.log}: ${why}`));
  // (what an earlier change of the same frame made of a thing, else what the log has)
  const now = <T>(t: Name): T | null => { const own = things.get(nameOf(t)); return (own ? own.value : on.value(t)) as T | null; };
  const set = (t: Thing): void => { things.set(nameOf(t), t); };
  const self = (): LogRecord => { const v = now<LogRecord>({ of: "log" }); if (!v) throw wrong("there is none of this name"); return v; };
  const group = (id: Id): GroupRecord => { const v = now<GroupRecord>({ of: "group", id }); if (!v) throw wrong(`it has no group ${id}`); return v; };
  let body = 0;
  for (const c of part.changes) switch (c.do) {
    case "make": {
      if (now({ of: "log" })) throw wrong("there is one of this name");
      if (c.layouts.length !== 1 || c.layouts[0]!.pieces !== 1) throw wrong(`${c.layouts.length} layouts, of ${c.layouts.map((l) => l.pieces).join(" and ")} pieces: this version serves one layout of one piece`);
      set({ of: "log", value: { id: c.id, life: 0, layouts: c.layouts, limits: c.limits, past: [] } });
      set({ of: "piece", at: [0, 0, 0], value: [0, 0] });
      break;
    }
    case "append": {
      const { life, layouts } = self(), p = [life, layouts.length - 1, 0] as const, [end, start] = now<[number, number]>({ of: "piece", at: p })!, here: Position = [...p, end];
      set({ of: "record", at: here, value: { at: here, key: c.key, size: c.size, time: c.time, hash: c.hash, gen: who.gen, c: who.c, ...(who.by && { by: who.by }) }, body: body++ });
      set({ of: "piece", at: p, value: [end + 1, start] });
      at.push({ at: here, hash: c.hash });
      break;
    }
    case "leave": {
      if (!now({ of: "record", at: c.at })) throw wrong(`a record is to leave, and none is at ${c.at.join(".")}`);
      const p = [c.at[0], c.at[1], c.at[2]] as const, [end, start] = now<[number, number]>({ of: "piece", at: p })!;
      set({ of: "record", at: c.at, value: null });
      set({ of: "piece", at: p, value: [end, Math.max(start, c.at[3] + 1)] });
      break;
    }
    case "row": group(c.group); set({ of: "row", group: c.group, key: c.key, value: cells(c.row) }); break;
    case "keep": {
      const e = now<StoredEntry>({ of: "record", at: c.at });
      group(c.group);
      if (c.hash === undefined && !e) throw wrong(`a body is to be kept aside, and no record is at ${c.at.join(".")}`);
      const own = things.get(nameOf({ of: "record", at: c.at })) as (Thing & { of: "record" }) | undefined; // (of a record of this frame)
      set({ of: "kept", group: c.group, key: c.key, value: { at: c.at, size: c.size, hash: c.hash ?? e!.hash }, body: c.hash === undefined ? own?.body ?? c.at : body++ });
      break;
    }
    case "unkeep":
      if (!now({ of: "kept", group: c.group, key: c.key })) throw wrong(`no body is kept aside for ${c.key}`);
      set({ of: "kept", group: c.group, key: c.key, value: null });
      break;
    case "floor": {
      const g = group(c.group), was = g.floors[c.piece];
      if (was === undefined || !Number.isSafeInteger(c.to) || c.to < was) throw wrong(`the floor ${c.piece} of the group ${g.name} is ${was}, and does not become ${c.to}`);
      set({ of: "group", id: c.group, value: { ...g, floors: g.floors.map((f, i) => (i === c.piece ? c.to : f)) } });
      break;
    }
    case "register": {
      const { rows: _, ...g } = c.group as GroupRecord & { rows?: unknown };
      self();
      if (now({ of: "group", id: g.id })) throw wrong(`it has the group ${g.id}`);
      set({ of: "group", id: g.id, value: g });
      break;
    }
    case "remove": {
      const g = group(c.group), s = self();
      // (what this frame had for it goes with it)
      for (const [name, t] of things) if ((t.of === "row" || t.of === "kept") && t.group === c.group) things.delete(name);
      set({ of: "group", id: c.group, value: null });
      set({ of: "log", value: { ...s, past: [...s.past, g.set] } });
      break;
    }
    case "limits": set({ of: "log", value: { ...self(), limits: c.limits } }); break;
    case "type": { const s = self(); set({ of: "log", value: { ...s, layouts: s.layouts.map((l, i) => (i === s.layouts.length - 1 ? { ...l, type: c.type } : l)) } }); break; }
    case "identity": { const { rest: _, ...s } = self(); set({ of: "log", value: { ...s, id: c.id, ...(c.rest && { rest: c.rest }) } }); break; }
    default: throw wrong(`a change that this version does not know (${String((c as { do?: unknown }).do)})`);
  }
  self();
  // The frames on record: this one, and the one that the changes were computed on, which stays (D1: log-store.md, section 3). Two rows are enough because each commit is computed from a state that passed the check,
  // and is checked before the next. If up to n commits followed each other with no check between, n + 1 rows would be needed: with two, an answered commit can be lost, and no check says so
  for (const f of on.framed) if (f.seen !== on.seen || f.c !== on.c) set({ of: "frame", ...f, value: null });
  set({ of: "frame", seen, c: who.c, value: true });
  if (who.by) set({ of: "last", x: lastOf(who.by), value: [seen, who.c] });
  const list = [...things.values()], weights = [...things].map(([name, t]) => ({ was: t.of === "group" && !t.value ? on.weightOf(t.id) : on.weight(t, name), is: t.value === null ? 0n : hashOf(name, t.value) }));
  return { things: list, weights, at, seen, c: who.c, sum: hex(mod(weights.reduce((n, w) => n - w.was + w.is, BigInt(`0x${on.sum}`)))) };
}

/** the plan of a part that `partOf` made, for a store that is to break its promises (faulty.ts) */
const plans = new WeakMap<LogPart, { plan: Plan; bodies: string[] }>();
export const planned = (part: LogPart): { plan: Plan; bodies: string[] } | undefined => plans.get(part);
/** The part of a transaction that makes these changes, computed on the log as it is now (undefined: they make it); what the commit record says of it; and the frame that the one who commits
 *  expects to be the log's last one afterwards */
export function partOf(name: string, log: LogState | undefined, changes: readonly Change[], who: Who): { part: LogPart; logged: Logged; frame: FrameName } {
  const seen = log?.seen ?? 0, { parts, bodies } = takeParts([{ log: name, seen, sum: NONE, changes: [...changes] }]), p = plan(log as LogOf<unknown> | undefined, parts[0]!, who);
  const part: LogPart = { log: name, seen, changes: [...changes], sum: p.sum };
  plans.set(part, { plan: p, bodies });
  return { part, logged: { log: name, seen: p.seen, at: p.at }, frame: { seen: p.seen, c: p.c } };
}

// ---------------------------------------------------------------------------------------------------------------------
// The check (PO2 for the log: log-store.md, section 3)

/** What is wrong with the log of this name (undefined: there is none), by itself and against an instance that was read with it: nothing, unless a commit was lost, or applied in part, or where it should not have
 *  been. `expect`: its last frame, as the executor knows it (null: there is no log; undefined, after a restart: it knows none). `D`: the snapshot of the instance `x` of the component `of`, whose own check passed */
export function checkLog(name: string, log: LogState | undefined, expect?: FrameName | null, D?: Pick<Snapshot, "state"> & { x: string; of?: string }): string[] {
  const failed: string[] = [], say = (f: FrameName | null | undefined) => (f ? `frame ${f.seen} of ${f.c}` : "none"), other = (p: FrameName | null | undefined, q: FrameName | null | undefined) => p?.seen !== q?.seen || p?.c !== q?.c;
  if (expect !== undefined && other(log, expect)) failed.push(`L0: the last frame of the log ${name} is ${say(log)}, and the executor expects ${say(expect)}`);
  if (log && log.found() !== log.sum) failed.push(`L1: what the log ${name} has is not what its last frame (${say(log)}) left there`);
  const its = D?.state?.man.logs?.[name], last = D && log?.last(D);
  if (other(its, last)) failed.push(`L2: the last frame of ${D!.x} on the log ${name} is ${say(its)} by its state, and ${say(last)} by the log`);
  return failed;
}

// ---------------------------------------------------------------------------------------------------------------------
// The clock on record, and the closings (S13)

/** The clock that the last frame put on record, and the closings that can still move a deadline, oldest first. Which these are is a rule (`opened`), the one that the store asks for:
 *  what it keeps of them is on the disk, and is the same for each who reads it */
export class Times {
  clock: Clock | null = null;
  closings: Closing[] = [];
  /** whether the run that has the store has put none on record: its first one tells of the closing before it */
  fresh = true;
  /** throws on a clock that is none, that goes back (`least`), or that is not the one of a record of its frame */
  sound(c: Clock | undefined, least: number, parts: readonly TakenPart[]): Clock {
    const { now, next, shut } = c ?? {};
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(next) || next! < now!) throw new TypeError("a commit of a store that has a log puts the clock on record: now, and until when it is there again");
    if (now! < least) throw new Error(`the clock of the store is at ${least}, and does not go back to ${now}`);
    if (shut !== undefined && (!Number.isSafeInteger(shut) || shut < (this.clock?.now ?? 0) || shut > now!)) throw new Error(`the store was open at ${this.clock?.now ?? 0}, and is at ${now}: it was not closed from ${shut} on`);
    for (const p of parts) for (const a of p.changes) if (a.do === "append" && a.time !== now) throw new Error(`an append has the time ${a.time}, and the clock of its frame is at ${now}`);
    return { now: now!, next: next!, ...(shut !== undefined && { shut }) };
  }
  /** a frame of the run that has the store put the clock on record */
  put({ now, next, shut }: Clock): void {
    if (this.clock && (this.fresh || shut !== undefined)) this.closings = opened(this.closings, this.fresh ? this.clock : { now: this.clock.now, next: shut! }, now);
    this.fresh = false;
    this.clock = { now, next };
  }
  /** another run has the store */
  opens(): void { this.fresh = true; }
  /** as a snapshot has them, of the run that made it */
  load(clock: Clock | null, closings: Closing[]): void { this.clock = clock; this.closings = closings; this.fresh = false; }
}
