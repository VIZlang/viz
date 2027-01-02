// The storage engine (docs/design/durable-proof.md section 6, with the fencing layout of docs/design/durable-op6.md
// section 4): the store interface of types.ts on files, one writer per segment. Its obligation is EO (6.7): for every
// sequence of operations and every crash point, recovery gives the reference model (memory.ts) after a prefix of the
// submitted commits that contains every acknowledged one. The gates are test/durable-engine.ts (G3, G4, G5, G8).
//
// The directory holds (6.2, durable-op6.md 4.1):
//   log-NNNNNN.viz      the segments, each created whole (its SEG frame) by an exclusive link, appended to only by
//                       its creator: SEG, then COMMIT frames (and the SEAL frames of a fencing run, a CLOSE frame)
//   BASE-M              a snapshot of the log up to the end of log-M (compaction), created by an exclusive link;
//                       recovery starts from the highest
//   tail-K-L.viz        a side file: the bytes of log-K from offset L, a last frame that may have been acknowledged and
//                       fails its hash (6.5 step 3); its instance stays quarantined while the side file exists
//   body-NNNNNN.viz     a second name of a segment in which bodies of the records of a log are (docs/design/log-store.md 5): it stays while one of them is
//                       read from there, also when a compaction has taken the first name away
//   ROOM-g              the reserve of run g, when its store has a log: what gives way when the disk is full (log-store.md 6)
//   STOP-g              the stop record of run g (durable-op6.md R6); its own one says where its log ended
//   RUN-g               the mark that run g has fenced the store (`mark`): with the stop records, what tells that a file of the log is gone
//   LOCK-g              the lock files (lock.ts)
//   tmp-G-NONCE-NAME    a temporary file of run G, made whole before it is linked to NAME
import crypto from "node:crypto";
import { canonical, sha256, type Json } from "../canonical.js";
import { plain } from "../plain.js";
import { lengthsOf, type TakenPart, type Thing } from "../logs.js";
import { MemoryStore, noticeOf, takeChange, takeTxn, type Taken, type TakenLogs } from "../memory.js";
import { checkInstance, outboxOf, type Clock, type Closing, type CommitId, type CommitResult, type FenceResult, type Identity, type LogState, type LogTxn, type Look, type Position, type RecordKey, type Snapshot, type StateRecord, type Store, type StoredRecord, type Txn } from "../types.js";
import { FORMAT, FT, classify, encodeFrame, formatOf, frameOf, laterAppend, placed, scan, validAfter, wideFrame, type Frame, type Of } from "./frame.js";
import { CopyFS, codeOf, heldUp, noRoom, type EngineFS } from "./fs.js";

const pad = (n: number): string => String(n).padStart(6, "0");
export const segName = (n: number): string => `log-${pad(n)}.viz`;
export const baseName = (m: number): string => `BASE-${pad(m)}`;
/** the second name of a segment that has bodies of records (docs/design/log-store.md 5) */
export const bodyName = (n: number): string => `body-${pad(n)}.viz`;
const SEG_RE = /^log-(\d+)\.viz$/, BASE_RE = /^BASE-(\d+)$/, STOP_RE = /^STOP-(\d+)$/, RUN_RE = /^RUN-(\d+)$/, TAIL_RE = /^tail-(\d+)-(\d+)\.viz$/, TMP_RE = /^tmp-(\d+)-/;
/** the files that are read for what the store holds */
const OF_LOG = /^(log-\d+\.viz|BASE-\d+|body-\d+\.viz|STOP-\d+|tail-\d+-\d+\.viz)$/;
const LOCK_RE = /^LOCK-(\d+)$/, BODY_RE = /^body-(\d+)\.viz$/, ROOM_RE = /^ROOM-(\d+)$/;
/** `room`: the bytes of the reserve. `portion`: the bytes of bodies that one frame of `tend` writes again, at the most (or one body); about the length of a page of a log in a snapshot; and a segment below it is short. `least`: the
 *  bytes that a step has to give back, at the least, on a full disk. A test sets them */
export const SIZES = { room: 2 ** 20, portion: 2 ** 20, least: 4096 };
/** what a frame of bodies that are written again has beside them, at the most, as a rule: in all, and for each */
const FRAME = 1024, EACH = 128;
const nums = (names: string[], re: RegExp): number[] => names.map((n) => re.exec(n)).filter((m): m is RegExpExecArray => !!m).map((m) => Number(m[1])).sort((a, b) => a - b);
const top = (names: string[], re: RegExp): number => { const ns = nums(names, re); return ns.length ? ns[ns.length - 1] : 0; };

/** recovery stops and reports (6.5): damage inside the log, a second writer, or a last frame with an unreadable header */
export class EngineError extends Error {
  /** `format`: with the kind `format`, the number that the file has (6.3) */
  constructor(readonly kind: "damage" | "second-writer" | "unreadable" | "format", message: string, readonly format?: string) { super(plain(`${kind}: ${message}`)); }
}
/** a look found files that another run made or deleted as it read them: nothing is known to be wrong with the log, and another look may answer */
export class LogChanged extends Error { constructor() { super("a look: the log changed while it was read"); } }
/** a file of the log, or a snapshot, as it was read: refused when another version of the format wrote it (6.3), before anything else is asked of it */
function ours(name: string, buf: Uint8Array): Uint8Array {
  const f = formatOf(buf);
  if (f !== null) throw new EngineError("format", `${name} is of the format ${f}, and this version knows ${FORMAT}`, f);
  return buf;
}
const damage = (m: string) => new EngineError("damage", m);

export interface EngineOptions {
  /** the run's nonce (128 random bits, NU); also names its temporary files */
  nonce: string;
  /** the id of a store created by this run (drawn when absent); an existing store keeps its own */
  store?: string;
  /** what runs on the store, as each segment of this run names it (`program()`) */
  program?: Json;
  /** Of a folder that may have several components: the name of the first one, whose program is `program` when this run serves it (the number 0: what the engine gives without a `view`), and the others that this run serves.
   *  Each has instances of its own, and the logs are of all */
  first?: string;
  parts?: readonly { name: string; program: Json }[];
  /** it runs on a copy, for a look: it makes no reserve */
  copy?: true;
}
/** A component on record, by its number. `program`: in a segment, when its run serves it; in a snapshot, that of its last commit. That of the first one, whose number is 0, is in the field it always had */
interface PartOf { n: number; name: string; program?: Json }
/** where the body of a record is: in which segment, from where on, and how long it is; `held`: of one that this run has written again, how many things of the log have it */
interface Place { n: number; off: number; len: number; held?: number }
/** A segment, or a file of bodies: what the logs have of the bodies in it, how many, and how long they are together; `size`: up to where it is valid; `rest`: the bytes behind that, which nobody reads; `named`: it has its second name. For the next
 *  compaction (`sizes`): `added`, what others wrote into it; `moved`, how long the bodies are that were written again into it, and `alive`, those of them that are there still. `stays`: a body in it could not be read, so it cannot go */
interface Bodies { count: number; bytes: number; size: number; rest: number; named: boolean; added: number; moved: number; alive: number; stays?: boolean }
const made = (size: number, o: Partial<Bodies> = {}): Bodies => ({ count: 0, bytes: 0, size, rest: 0, named: false, added: 0, moved: 0, alive: 0, ...o });
/** what the last recovery found: notices (void frames beyond a seal, torn tails, clean stops), and the instances
 *  quarantined by a side file (decision Q12: the runtime takes no step on them until an operator acts), each with the names of the logs that the
 *  file is of; `torn`: the segments that this recovery found to end within a frame, when their run left no word of where its log ended; `empty`:
 *  those whose last frame is damaged and was of no instance, and of no log that was there before it */
export interface Report { notices: string[]; quarantined: { x: string; file: string; of?: Of; logs: string[] }[]; torn: { file: string; bytes: number }[]; empty: { file: string; bytes: number }[] }

interface SegBody { g: number; nonce: string; store: string; seal?: number; program?: Json; parts?: PartOf[] }
/** the body of a WIDE frame: a transaction of an instance (`x`, `expect`, `T`), or of none (`c`) */
interface WideBody { g: number; nonce: string; of: number; x?: string; expect?: number; T?: Txn; c?: CommitId; clock?: Clock; logs: TakenPart[] }
/** the body of a MOVED frame: of each body that is in it the log, where its record is, and its length */
interface MovedBody { g: number; nonce: string; moves: [log: string, at: Position, len: number][] }
/** what the first frame of a snapshot has more, when the store has a log. `nonce`: the run whose clock it is, and none when the one that wrote the snapshot has put no clock on record yet */
interface WideSnap { nonce?: string; clock: Clock | null; closings: Closing[]; files: [n: number, size: number][] }
/** a page of a log in a snapshot: some of its things, each with the place of its body */
interface LogPage { log: string; seen: number; c: CommitId; sum: string; things: [Thing, [n: number, off: number, len: number]?][] }
interface Base { bytes: number; store: string; gens: number[]; program?: Json; parts: PartOf[]; wide?: WideSnap; insts: { x: string; of?: number; state: StateRecord | null; records: StoredRecord[] }[]; pages: LogPage[] }
interface Seg { n: number; buf: Uint8Array; frames: Frame[]; bad: number }

/** the body of a COMMIT frame: the canonical text of `{ x, expect, g, nonce, T }` for the T that was taken, in pieces, none of which is
 *  encoded again (the fields are in the order of their names) */
function commitBody(x: string, expect: number, g: number, nonce: string, t: Taken): string[] {
  const [commit, ...outbox] = t.recs.values();
  return ['{"T":{"commit":', commit!, `,"del":${canonical(t.del)},"outbox":[`, ...outbox.flatMap((o, i) => (i ? [",", o] : [o])),
    '],"state":', t.reg, `},"expect":${canonical(expect)},"g":${canonical(g)},"nonce":${canonical(nonce)},"x":${canonical(x)}}`];
}
/** the same of a WIDE frame: `{ T, c, clock, expect, g, logs, nonce, of, x }`, less what it has none of */
function wideBody(g: number, nonce: string, of: number, on: TakenLogs | undefined, own?: { x: string; expect: number; t: Taken }): string[] {
  const rest = { ...(!own && { c: on!.c }), ...(on?.clock && { clock: on.clock }), ...(own && { expect: own.expect }), g, logs: on?.parts ?? [], nonce, of, ...(own && { x: own.x }) };
  return own ? [...commitBody(own.x, own.expect, g, nonce, own.t).slice(0, -1), `},${canonical(rest).slice(1)}`] : [canonical(rest)];
}
/** where the bodies are that came with these parts, when the first one begins at `off` of the segment `n` */
function placesOf(parts: readonly TakenPart[], n: number, off: number): (body: number) => Place {
  const places = lengthsOf(parts).map((len) => { const p = { n, off, len }; off += len; return p; });
  return (body) => places[body]!;
}
/** apply a transaction of the log to the index: the register, the inserts, the deletes (2.3) */
function apply(idx: MemoryStore, x: string, T: Txn): void {
  idx.write(x, T.state);
  for (const r of [T.commit, ...T.outbox]) idx.insert(x, r);
  for (const k of T.del) idx.remove(x, k);
}

/** what each operation of a store is, of one that serves several components: `of`, its name (undefined: the first one) */
type Served = {
  look(of?: string): Look;
  fence(h: number, of?: string): FenceResult;
  quarantined(of?: string): { x: string; why: string }[];
  read(x: string, of?: string): Snapshot;
  commit(x: string, expect: number, g: number, T: Txn, of?: string): CommitResult;
  list(of?: string): string[];
  stop(g: number, notice: Json, of?: string): void;
  stopRecord(g: number, of?: string): Json | undefined;
  view(component: string): Store;
} & Required<Pick<Store, "doubted" | "stops" | "id" | "log" | "logs" | "body" | "change" | "times" | "identity">>;
/** such a store, for one of them */
export class View implements Store {
  constructor(private readonly e: Served, readonly component: string) {}
  look(): Look { return this.e.look(this.component); }
  fence(h: number): FenceResult { return this.e.fence(h, this.component); }
  quarantined() { return this.e.quarantined(this.component); }
  doubted() { return this.e.doubted(); }
  read(x: string): Snapshot { return this.e.read(x, this.component); }
  commit(x: string, expect: number, g: number, T: Txn): CommitResult { return this.e.commit(x, expect, g, T, this.component); }
  list(): string[] { return this.e.list(this.component); }
  outbox(x: string) { return outboxOf(this.read(x)); }
  stop(g: number, notice: Json): void { this.e.stop(g, notice, this.component); }
  stops() { return this.e.stops(); }
  stopRecord(g: number): Json | undefined { return this.e.stopRecord(g, this.component); }
  id(): string { return this.e.id(); }
  log(name: string): LogState | undefined { return this.e.log(name); }
  logs(): string[] { return this.e.logs(); }
  body(log: string, at: Position): Json | undefined { return this.e.body(log, at); }
  change(g: number, T: LogTxn): CommitResult { return this.e.change(g, T); }
  times() { return this.e.times(); }
  identity(): Identity { return this.e.identity(); }
  view(component: string): Store { return this.e.view(component); }
}

export class Engine implements Store {
  private idx = new MemoryStore();
  /** the numbers of the components on record, by name; none, when the folder was only ever served for one */
  private parts = new Map<string, number>();
  /** of each segment in which bodies of records are, and of the open one, what the logs have there */
  private files = new Map<number, Bodies>();
  /** the name of the reserve; "": there is none */
  private room = "";
  /** the disk was full, and there is no reserve since: only what makes room is written until there is one again */
  private cramped = false;
  /** the highest segment that the snapshot covers; and the bodies that are to be written again, each with the segment that it was in */
  private covered = 0;
  private moving: { log: string; at: Position; n: number }[] = [];
  /** the components that this run serves, and of each that has stopped its notice; and whether the stop record of the run is written */
  private served = new Map<string | undefined, string | null>();
  /** those of them that the host fenced the store for (`fenceFor`), and that have not begun yet */
  private early = new Set<string | undefined>();
  private over = false;
  /** this run's generation (0: not open), and the store's as this run knows it */
  private g = 0;
  private F = 0;
  /** the active segment, its open file and the bytes this run wrote to it */
  private n = 0;
  private fd = -1;
  private size = 0;
  /** The bytes behind them, of a frame that the disk had no room for. `owed`: the next segment has to say where this one ends, and nothing is appended to it meanwhile, also where these bytes are gone by now */
  private scrap = 0;
  private owed = false;
  /** the size up to the last commit that was answered */
  private acked = 0;
  /** The open file of the segment that a fence or a compaction under way has made, until it is this run's own; and that of the one before, once it is not (-1: none). One of the three names each file that is open, whatever stops the engine between two calls */
  private made = -1;
  private old = -1;
  /** whether the last new segment got its name; and its temporary name, when that is there still, its deletion held up */
  private linked = false;
  private twin: string | null = null;
  /** the link count of the open segment: 1, one more while its temporary name is there, and one more once it has its second name */
  private links = 1;
  /** what could not be deleted yet, by name, with the error: files that no recovery reads (6.5 step 1) */
  readonly left = new Map<string, unknown>();
  /** why the last compaction is to be made later; and how many were put off */
  hindered: unknown;
  /** The segments that something else has deleted, and that no snapshot covers: no start reads the log without them. This run has in its memory what they said, so a compaction makes up for them */
  readonly missing = new Set<string>();
  /** Of each file of bodies that something else has deleted, and that has no name left, how many records have their bodies there: this run has the hashes of these alone, and no start takes the folder without that file */
  readonly gone = new Map<string, number>();
  /** The segments whose bodies could not be read by their second name when it was looked at last, each with the error: the first name may be the last one that they have, so it stays */
  readonly only = new Map<number, unknown>();
  private tries = 0;
  /** how many segments that the base covers are there still: one that is held up keeps those after it */
  kept = 0;
  private storeId = "";
  /** of each component, by its number, the program that made its last commit */
  private by = new Map<number, Json | null>();
  /** the generations that fenced the store (durable-op6.md 3.1, `stops()`) */
  private gens = new Set<number>();
  private closed = false;
  private broken: unknown = null;
  report: Report = { notices: [], quarantined: [], torn: [], empty: [] };
  /** the bytes of the snapshot that the log starts from */
  private based = 0;
  /** the bytes of the snapshot that the last compaction did not write, since there was no room for it, or none to be won; 0: it was written */
  private need = 0;
  /** of the last snapshot that was made or read: how long it is, and how many things the store had then */
  private sized = { bytes: 0, many: 0 };
  /** Half the length of the last frame for which the disk had no room. One as long is not tried before it is known that there is room for it: a frame that finds none costs the first frame of a segment, which has the programs */
  private long = Infinity;
  /** The bytes that the last step found no room for, of those that make room; 0: it lacked none. `vain`: how many were written in all to find that there is no room, for the reserve, or for a frame or a step that was asked for first */
  lack = 0;
  vain = 0;

  constructor(private readonly fs: EngineFS, private readonly o: EngineOptions) {}

  /** the generation of this run (0 before its fence) */
  generation(): number { return this.g; }
  /** the store's id (durable-op6.md 2.2) */
  store(): string { return this.storeId; }
  /** the store's id, as the interface names it: drawn when the store is created and kept in every SEG frame and
   *  snapshot, so the same for every run on it; known once the run has fenced (recovery reads it) */
  id(): string {
    if (!this.storeId) throw new Error("the engine is not open: its store id is read by its fence");
    return this.storeId;
  }
  /** the program whose state the store has, as the last look, or this run's fence, read it: the one that the segment of the last commit names
   *  (null: it names none). None: no commit was made. A run that only fenced the store has changed no state, so it is not that one's */
  program(of?: string): Json | undefined { return this.by.get(this.number(of)); }
  /** the components on record, the first one first, as the last look, or this run's fence, read them: none, when the folder was only ever served for one */
  components(): string[] { return [...this.parts.keys()]; }
  /** What the newest file says: its name; the program that the newest segment names (null: none), whatever it did (none: there is no log); and the components on record, each with its program when the run that wrote the
   *  file served it (or, of a snapshot, when it has made a commit). A file says this from its first byte on, so it is not read again while it is the newest one (`newestFile`). It changes nothing. Throws when another
   *  version of the format wrote that file, the log's or a snapshot whose log is gone: that is asked before anything is written */
  recorded(): { file: string; program?: Json; parts: { name: string; program?: Json }[] } {
    this.open();
    const names = this.fs.list(), n = top(names, SEG_RE), M = top(names, BASE_RE), file = this.newestFile(names), its = n > M ? this.segHead(n) : M > 0 ? this.readBase(M) : null;
    return { file, ...(n > M && its && { program: its.program ?? null }), parts: (its?.parts ?? []).map(({ n, name, program = n === 0 ? its!.program : undefined }) => ({ name, ...(program && { program }) })) };
  }
  newestFile(names = this.fs.list()): string { const n = top(names, SEG_RE), M = top(names, BASE_RE); return n > M ? segName(n) : M > 0 ? baseName(M) : ""; }
  /** the components that this run serves, and that have not stopped */
  serving(): (string | undefined)[] { return [...this.served].filter(([, n]) => n === null).map(([name]) => name); }
  /** the number of a component: 0 of the first one; -1: it is not on record */
  private number(of: string | undefined): number { return of === undefined ? 0 : this.parts.get(of) ?? -1; }
  private own(of: string | undefined): MemoryStore { return of === undefined ? this.idx : this.idx.view(of); }
  private its(of: string | undefined): Json | undefined { return of === undefined ? this.o.program : this.o.parts?.find((p) => p.name === of)?.program; }
  view(component: string): Store {
    if (component === this.o.first && this.o.program !== undefined) return this;
    if (!this.its(component)) throw new Error(plain(`this run does not serve the component ${component}`));
    return new View(this, component);
  }
  /** the error of the file system, or of recovery, that this engine stopped at (6.4: a panic); none while it works */
  get failure(): unknown { return this.broken; }
  /** whether this run found that it is fenced: by a later run, or since its open segment has not the name or the size that it left it with */
  get beaten(): boolean { return this.F > this.g; }
  /** the disk was full, and there is no reserve yet: only what makes room is written */
  get full(): boolean { return this.cramped; }
  /** What counts for the next compaction (`log`), and what it has to pass (`base`): then a host compacts (6.6). `base` is the snapshot. `log` is 0 after a compaction, whatever that wrote, and grows by what others write alone; of bodies that were
   *  written again those count that have left since. So each byte of others counts twice at the most, and the snapshots together, without the last one, are no longer than twice what others wrote (log-store.md 6).
   *  While the disk is full `log` is what a compaction can give back of it: the segments in which no body is, or of which the bodies are short beside what goes with them, and what the snapshot would be shorter by; and `base` is a quarter of the
   *  next snapshot, or the reserve if that is less. `spare`: there is a step that gives room back without a compaction (`tend`). `need`: see there */
  sizes(): { base: number; log: number; need: number; spare: boolean } {
    const all = [...this.files], of = (b: Bodies): number => b.added + b.rest + b.moved - b.alive;
    if (!this.cramped) return { base: this.based, log: all.reduce((n, [k, b]) => n + (k > this.covered ? of(b) : 0), 0), need: this.need, spare: false };
    const next = Math.ceil(this.sized.bytes * (this.sized.many ? this.idx.many() / this.sized.many : 1));
    return {
      base: Math.min(Math.ceil(next / 4), SIZES.room), need: this.need, spare: this.owed || this.dead() > FRAME || all.some(([k, b]) => b.rest > 0 || (k <= this.covered && this.wins(b))),
      log: Math.max(0, this.based - next) + all.reduce((n, [k, b]) => n + (k > this.covered && (!b.count || this.wins(b)) ? of(b) : 0), 0),
    };
  }
  /** to tell it: how much shorter the files would be if each step were made that gives room back on a full disk (without what the snapshot gets shorter by), and how long the last snapshot is */
  unused(): { bytes: number; base: number } { return { bytes: [...this.files.values()].reduce((n, b) => n + (!b.count ? b.size + b.rest : this.wins(b) ? b.size + b.rest - this.takes(b) : 0), 0), base: this.based }; }
  /** how long the files are that go with the next frame: no body is in them any more */
  private dead(): number { return [...this.files].reduce((n, [k, b]) => n + (k <= this.covered && b.named && !b.count ? b.size + b.rest : 0), 0); }
  /** what it takes to write the bodies of a file again, and to have the file go; and whether that is the less, on a full disk, than what goes */
  private takes(b: Bodies): number { return FRAME + b.bytes + EACH * b.count; }
  private wins(b: Bodies): boolean { const takes = this.takes(b); return b.count > 0 && !b.stays && b.size + b.rest - takes >= Math.max(SIZES.least, takes); }
  /** the instances whose last commit in the log is damaged, and may have been acknowledged (6.5 step 3, Q12) */
  quarantined(of?: string): { x: string; why: string }[] {
    return this.report.quarantined.filter((q) => q.x !== "" && (q.of?.component ?? 0) === this.number(of)).map(({ x, file }) => ({ x, why: `its last commit in the log is damaged, and may have been acknowledged: its bytes are in ${file}, and no step is taken on it while that file is there. Without the file that commit counts as not made: before it is moved away, find out what the commit answered` }));
  }
  /** The logs that such a commit would have changed: of those that were there before it, and not one that was made later (log-store.md 4). Settled by the fence, so it is the same whenever it is asked */
  doubted(): { log: string; why: string }[] {
    const out = new Map(this.report.quarantined.flatMap(({ logs, file }) => logs.map((log) => [log, file] as const)));
    return [...out].map(([log, file]) => ({ log, why: `its last frame is damaged, and may have been acknowledged: its bytes are in ${file}, and nothing is done on the log while that file is there. Without the file that frame counts as not made: before it is moved away, find out what it answered` }));
  }
  /** the generation that fenced the store last, as its files say, before this run's fence (0: a new store). It changes nothing */
  last(): number {
    this.open();
    const names = this.fs.list(), M = top(names, BASE_RE), n = top(names, SEG_RE);
    if (n > M) return this.segHead(n)?.g ?? 0;
    return M > 0 ? Math.max(0, ...(this.readBase(M)?.gens ?? [])) : 0;
  }
  /** The later run that has the store, if one does, by a whole reading of the log: `g`, the highest generation above this run's (0: none), and whether that run has ended (its stop record is there). `lock`: a lock above it that
   *  is not released, when none serves (0: none): its owner may be about to fence. null: there is neither. A segment above this run's, or a base at it or above, is a later run's, or of a compaction of this one that was cut. The log
   *  may be compacted, or taken by one more run, between two calls: so it is listed again after a file that went meanwhile, and before "ended" or "none" is said, which are then true of the time of that list (a run locks before
   *  it fences). Throws when no reading is whole. It asks no guard: the engine may have stopped already, and this changes nothing of it */
  heir(): { g: number; ended: boolean; lock: number } | null {
    this.open();
    for (let attempt = 0; attempt < 64; attempt++) {
      const names = this.fs.list(), M = top(names, BASE_RE), n = top(names, SEG_RE);
      let g = 0;
      if (n > this.n || M >= this.n) {
        const gens = n > M ? [this.segHead(n)?.g] : this.readBase(M)?.gens;
        if (!gens || gens[0] === undefined) continue;
        g = Math.max(...gens as number[]);
        if (g <= this.g) g = 0;
      }
      if (g && !names.includes(`STOP-${g}`)) return { g, ended: false, lock: 0 };
      if (this.fs.list().join() !== names.join()) continue;
      const its = top(names, LOCK_RE), lock = its > (g || this.g) && !names.includes(`LOCK-${its}.released`) ? its : 0;
      return g || lock ? { g, ended: g > 0, lock } : null;
    }
    throw new Error("the log kept changing");
  }
  /** The mark of this run, once it has fenced the store and before it answers anything; then the marks of the runs before it are
   *  deleted. A stop record too is written by a run that has fenced the store, or found it fenced by a later one */
  mark(): void {
    this.usable();
    this.fs.create(`RUN-${this.g}`, new Uint8Array(0));
    this.fs.syncDir();
    for (const k of nums(this.fs.list(), RUN_RE)) if (k < this.g) this.drop(`RUN-${k}`);
  }
  /** What tells that the newest file of the log is gone, before this run's fence; null when nothing does. No run leaves a folder of which
   *  this is not null, wherever it is killed (docs/design/durable-folder.md, section 3): a generation is marked, or stopped, once a
   *  segment of it or of a later one is durable; `BASE-M` gets its name after `log-(M+1)`, and `tail-K-L` after a segment above K */
  lost(): string | null {
    this.open();
    for (let attempt = 0; attempt < 64; attempt++) {
      const names = this.fs.list(), M = top(names, BASE_RE), n = top(names, SEG_RE), last = this.last(), K = top(names, TAIL_RE), B = top(names, BODY_RE);
      if (this.fs.list().join() !== names.join()) continue; // (a run that is judged dead, and is not, still changes it)
      if (M > 0 && n <= M) return `${baseName(M)} is there, and ${segName(M + 1)}, which was made before it, is not`;
      if (K > 0 && K >= n) return `the side file of ${segName(K)} is there, and no segment after it is`;
      if (B > Math.max(n, M)) return `${bodyName(B)}, a second name of ${segName(B)}, is there, and neither that one nor any after it is`;
      for (const [re, of] of [[STOP_RE, "STOP"], [RUN_RE, "RUN"]] as const) if (top(names, re) > last) return `${of}-${top(names, re)} is there, and the newest file of the log is of ${last ? `the run ${last}` : "no run"}`;
      return null;
    }
    throw new Error("the folder kept changing");
  }
  /** whether this run is still the store's, by the writer's check */
  current(): boolean { this.usable(); return this.F === this.g && this.guard(() => this.writerCheck()); }
  /** the version of `x` in the index */
  version(x: string, of?: string): number { return this.own(of).version(x); }

  /** (each call that reads or writes a file, also one that an engine stopped by an error takes still) */
  private open(): void { if (this.closed) throw new Error("the engine is closed"); }
  private usable(): void {
    if (this.broken) throw new Error("the engine stopped at an error of the file system (6.4: a panic)", { cause: this.broken });
    this.open();
    if (this.g === 0) throw new Error("the engine is not open: fence it first");
  }
  private guard<T>(f: () => T): T {
    try { return f(); } catch (e) { this.broken ??= e; throw e; }
  }
  private tmp(name: string, g: number): string { return `tmp-${g}-${this.o.nonce}-${name}`; }
  /** deletes a name that nothing reads any more. False when another program holds it up: it is `left`, and tried again */
  private drop(name: string): boolean {
    try { this.fs.unlink(name); } catch (e) {
      if (heldUp(e)) { this.left.set(name, e); return false; }
      if (codeOf(e) !== "ENOENT" && codeOf(e) !== "EPERM") throw e; // EPERM: on Windows, a name already deleted while open
    }
    this.left.delete(name);
    return true;
  }
  /** Deletes the segments that a base of `m` covers, of these names, in increasing order (E2): one that is held up keeps those after it, and so does one that may be the last name of its bodies (`only`). Counts those that stay */
  private sheds(names: string[], m: number): void {
    const covered = nums(names, SEG_RE).filter((k) => k <= m), at = covered.findIndex((k) => this.only.has(k) || !this.drop(segName(k)));
    this.kept = at < 0 ? 0 : covered.length - at;
  }
  /** What was left and has no order: temporary files, reserves and the marks of runs before this one (the files of the log, and the second names, are listed again by each compaction) */
  private tidy(): void {
    for (const name of [...this.left.keys()]) if ((TMP_RE.test(name) || ROOM_RE.test(name) || RUN_RE.test(name)) && this.drop(name) && name === this.twin) { this.twin = null; this.links--; }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // fence (durable-op6.md 4.2) and recovery (6.5, 4.4)

  /** RESTART step 2 and 3: fence the store with `h` (create the next segment exclusively, then read the log and seal
   *  every segment that has no seal), and take the index from the valid log. `fenced` when a segment of a generation
   *  not below `h` exists. Throws an EngineError when recovery must stop. `of`: the component that fences; with the generation that another one
   *  of this run has fenced the store with, it is served by the same run */
  fence(h: number, of?: string): FenceResult {
    if (this.broken || this.closed) this.usable();
    if (!Number.isSafeInteger(h) || h < 1) throw new Error(`fence: a generation must be a positive integer, not ${h}`);
    if (h === this.g && this.F === h && !this.over && (this.early.delete(of) || !this.served.has(of))) { this.served.set(of, null); return "ok"; }
    if (h <= this.F) return "fenced";
    const r = this.guard(() => this.making(() => this.fenceAt(h)));
    if (r === "ok") { this.served = new Map([[of, null]]); this.early.clear(); }
    return r;
  }
  /** The same by the host, for all the components that it will serve: what it does to the logs and the clock comes before the first of them begins. Each begins with its own `fence(h)`
   *  all the same, once, and not after its stop; and each has to stop before the run has its stop record, also one that never began */
  fenceFor(h: number, all: readonly (string | undefined)[]): FenceResult {
    const r = this.fence(h, all[0]);
    if (r === "ok") for (const of of all) { this.served.set(of, null); this.early.add(of); }
    return r;
  }
  /** what makes a segment, and leaves no file open when it stops: on Windows its temporary name would stay until the process ends */
  private making<T>(f: () => T): T {
    try { return f(); } catch (e) { try { this.spares(); } catch { /* the error is the one that stopped it; `close` tries again */ } throw e; }
  }
  /** closes a file, once: its number may be that of another one after that, so a closing that fails is not tried again */
  private shut(which: "fd" | "made" | "old"): void { const fd = this[which]; this[which] = -1; if (fd >= 0) this.fs.close(fd); }
  /** closes what is open beside the segment of this run */
  private spares(): void { try { this.shut("made"); } finally { this.shut("old"); } }

  /** the store as its log is now, before this run's fence (durable-op6.md 4.7): a recovery of a copy, whose fence and
   *  seals are in memory alone. It changes nothing in the directory, so the run that serves goes on; that run's later
   *  commits are not in what it answers. Throws where a recovery would stop, and `LogChanged` when the log changed while it was read */
  look(of?: string): MemoryStore {
    if (this.closed || this.broken) this.usable();
    const files = new CopyFS(this.fs), copy = new Engine(files, { nonce: this.o.nonce, copy: true }), changed = (): Error => new LogChanged();
    // (files that were read one after the other, while some were made or went, may be no log together. So damage is said only where none was made and none went)
    try { if (copy.fence(Number.MAX_SAFE_INTEGER) !== "ok") throw changed(); } catch (e) { if (e instanceof EngineError && files.moved(OF_LOG)) throw changed(); throw e; }
    // (a snapshot gives the store's generation, and the copy's own fence is none of the store's)
    const F = Math.max(0, ...[...copy.gens].filter((g) => g < Number.MAX_SAFE_INTEGER));
    if (F) copy.idx.fence(F);
    this.by = copy.by; this.parts = copy.parts;
    return copy.own(of);
  }

  private fenceAt(h: number): FenceResult {
    const next = this.createNext(h); // the next segment, created exclusively
    if (!next) return "fenced";
    const log = this.readLog(); // R5: the log read after the next segment exists, so that the read of log-n fixes its seal (E2)
    const created = next.n, store = next.store, fd = next.fd;
    // a higher run fenced and compacted past the new segment, or created one above it: this fence is fenced
    const beaten = (G: number): FenceResult => { this.shut("made"); this.F = Math.max(this.F, h + 1, G); return "fenced"; };
    if (log.M >= created || log.segs.some((s) => s.n > created)) return beaten(this.highestGen(log.segs));
    // the new segment holds what this run wrote, its SEG frame; no other run appends to it
    if (!log.segs.length || log.segs[log.segs.length - 1].n !== created) log.segs.push({ n: created, buf: next.bytes, ...scan(next.bytes) });
    const notices: string[] = [], torn: Report["torn"] = [], empty: Report["empty"] = [];
    // the valid parts, from the last segment down: each up to the first seal naming it in the valid part of a later
    // one; a segment with no seal is sealed now, at the end of its whole frames, after its tail is classified
    const seals = new Map<number, { L: number; from: number; own: boolean }>();
    const valid = new Map<number, number>();
    const toSeal: Seg[] = [];
    for (let i = log.segs.length - 1; i >= 0; i--) {
      const s = log.segs[i];
      let L: number;
      const sealed = seals.get(s.n);
      if (s.n === created) L = s.bad;
      else if (sealed) {
        L = sealed.L;
        if (L > s.bad || !s.frames.some((f) => f.end === L)) throw damage(`the seal of ${segName(s.n)} at ${L} is not the end of a whole frame (its whole frames end at ${s.bad})`);
        // (a run seals a segment of its own within its first frame alone: when it rolls, where nothing is behind, or for a disk that was full)
        if (s.buf.length > L) notices.push(`${segName(s.n)}: ${s.buf.length - L} bytes beyond its seal (${sealed.own ? "of an append that the disk had no room for" : "frames of a fenced run"}: void)`);
      } else { L = s.bad; toSeal.push(s); }
      valid.set(s.n, L);
      for (const f of s.frames) {
        if (f.end > L) break;
        const b = f.body as Record<string, number>;
        const named = f.type === FT.SEAL ? b.seg : f.type === FT.SEG && b.seal !== undefined ? s.n - 1 : 0;
        const len = f.type === FT.SEAL ? b.len : b.seal;
        const was = seals.get(named);
        if (named > 0 && (!was || was.from > s.n)) seals.set(named, { L: len, from: s.n, own: f.type === FT.SEG });
      }
    }
    // the tails of the segments sealed now (6.5 step 3): damage inside the log stops recovery; a torn append is a
    // notice; a whole frame that fails its hash is copied to a side file, which quarantines its instance
    /** where the log of the run of `s` ended, when its stop record says that it ended in `s` */
    const ended = (s: Seg) => {
      const g = s.frames[0]?.type === FT.SEG ? (s.frames[0].body as unknown as SegBody).g : 0, end = g ? this.endOf(g, store) : null;
      return end?.n === s.n ? { g, size: end.size } : null;
    };
    /** how many logs there were at the end of what is valid of the segment `k` (or of the snapshot, when that covers it): a number in the header of a frame behind it is below that. A build from before the release of 0.2.0 named
     *  the logs too that the frame made, and had "*" alone for too many: which logs such a frame is of is not known for good, so it is refused, and not read as what it does not say */
    const had = (k: number): number => new Set([...(log.base?.pages ?? []), ...log.segs.filter((s) => s.n <= k).flatMap((s) => s.frames.filter((f) => f.type === FT.WIDE && f.end <= valid.get(s.n)!).flatMap((f) => (f.body as unknown as WideBody).logs))].map((p) => p.log)).size;
    const known = (of: Of | undefined, k: number, where: string): void => {
      if (of && (!of.logs || Math.max(-1, ...of.logs) >= had(k))) throw damage(`${where}: a build of vizlang from before the release of 0.2.0 wrote this damaged frame, and its header does not say which logs were there before it. Serve this folder with that build`);
    };
    for (const s of toSeal.reverse()) {
      if (validAfter(s.buf, s.bad)) throw damage(`${segName(s.n)} at ${s.bad}: a frame fails and a valid frame follows it`);
      const tail = s.buf.subarray(s.bad), t = classify(tail, s.bad); // (no bytes are a torn append of none)
      if (t.kind === "unreadable") throw new EngineError("unreadable", `${segName(s.n)} at ${s.bad}: the last frame's header is unreadable and its bytes are not all zero`);
      // a run that stopped said where its last answered commit ended: a segment that ends before was cut. A whole last frame that fails its hash is there, and is
      // its instance's affair. Asked before the seal alone: a segment that has one was found right by the fence that made it, and is held against that
      const end = ended(s);
      let there = s.bad;
      if (t.kind === "acked?") there = s.bad + t.end;
      if (end && there < end.size) throw damage(`${segName(s.n)} ends at ${there}, and STOP-${end.g} says that it had ${end.size} bytes when its run stopped: commits are lost`);
      if (!tail.length) continue;
      // (with a stop record, nothing that was answered is behind its end)
      const after = end ? -1 : laterAppend(tail, s.bad);
      if (after >= 0) throw damage(`${segName(s.n)} at ${s.bad}: a frame fails, and at ${s.bad + after} are bytes that were written after it was on the disk. No kill and no loss of power leaves that; steps that were answered may be among them, of other instances too`);
      if (t.kind === "torn") { if (!end) torn.push({ file: segName(s.n), bytes: tail.length }); notices.push(`${segName(s.n)} at ${s.bad}: a torn append (${t.why}), ${tail.length} bytes beyond the seal`); }
      else if (t.type !== FT.COMMIT && t.type !== FT.WIDE) notices.push(`${segName(s.n)} at ${s.bad}: a whole frame of type ${t.type} fails its hash; it names no instance`);
      else if (known(t.of, s.n, `${segName(s.n)} at ${s.bad}`), t.x !== "" || t.of?.logs?.length) this.sideFile(`tail-${s.n}-${s.bad}.viz`, tail, h);
      // (the clock, or the making of a log: whether or not it was answered, nothing that is there would be another without it)
      else empty.push({ file: segName(s.n), bytes: tail.length });
    }
    // the seals: every segment it read and found unsealed is made durable first, then the seals, in the new segment
    let size = valid.get(created)!;
    for (const s of toSeal.filter((s) => s.n !== created).sort((a, b) => a.n - b.n)) {
      let sfd: number;
      try { sfd = this.fs.openAppend(segName(s.n)); }
      catch (e) { if (codeOf(e) === "ENOENT" || codeOf(e) === "EPERM") return beaten(0); throw e; } // compacted by a higher run
      try { this.fs.fdatasync(sfd); } finally { this.fs.close(sfd); }
      const fr = placed(size, encodeFrame(FT.SEAL, "", { seg: s.n, len: valid.get(s.n)! }));
      this.fs.append(fd, fr); size += fr.length;
      this.fs.fdatasync(fd); // each seal durable before the next is appended: a crash leaves at most the last one torn
    }
    this.syncNewSegment();
    // the index: the snapshot, then the valid part of each segment
    const files = new Map<number, Bodies>(), parts = new Map(next.parts.map((p) => [p.name, p.n]));
    const idx = new MemoryStore({ id: store, uses: (p, by) => { const at = p as Place, { n, len } = at, b = files.get(n)!; b.count += by; b.bytes += by * len; if (at.held !== undefined && ((at.held += by) === 0 || (by > 0 && at.held === 1))) b.alive += by * len; } }), gens = new Set<number>(log.base?.gens ?? []);
    const own = (n: number, where: string): MemoryStore => {
      if (n === 0) return idx;
      for (const [name, k] of parts) if (k === n) return idx.view(name);
      throw damage(`${where} is of the component ${n}, and none has this number`);
    };
    const stepped = new Map<number, number>(); // (of each component, the last segment with a commit)
    let G = Math.max(0, ...gens), nonce = log.base?.wide?.nonce;
    // (what is behind these is not known, and counts as a byte: on a full disk it is cut off, if there is any)
    for (const [n, size] of log.base?.wide?.files ?? []) files.set(n, made(size, { rest: 1 }));
    for (const s of log.segs) { const L = s.n === created ? size : valid.get(s.n)!; files.set(s.n, made(L, { added: L, rest: s.n === created ? 0 : s.buf.length - L })); }
    if (log.base && log.base.store !== store) throw damage(`${baseName(log.M)} belongs to the store ${log.base.store}, not ${store}`);
    if (log.base) for (const b of log.base.insts) { const to = own(b.of ?? 0, baseName(log.M)); if (b.state) to.write(b.x, b.state); for (const r of b.records) to.insert(b.x, r); }
    for (const p of log.base?.pages ?? []) {
      const l = idx.made(p.log);
      for (const [t, at] of p.things) l.load(t, at && { n: at[0], off: at[1], len: at[2] });
      l.register(p);
    }
    if (log.base?.wide) idx.clock.load(log.base.wide.clock, log.base.wide.closings);
    const sized = { bytes: log.base?.bytes ?? 0, many: idx.many() };
    for (const s of log.segs) {
      const L = valid.get(s.n)!;
      if (s.frames[0]?.type !== FT.SEG || s.frames[0].end > L) throw damage(`${segName(s.n)} does not begin with a whole SEG frame`);
      let sg = 0;
      for (const f of s.frames) {
        if (f.end > L) break; // beyond the seal: void (R1)
        if (f.start === 0) {
          if (f.type !== FT.SEG) throw damage(`${segName(s.n)} does not begin with a SEG frame`);
          const b = f.body as unknown as SegBody;
          if (b.g < G) throw damage(`${segName(s.n)} has generation ${b.g}, below ${G} before it (E1)`);
          if (store && b.store !== store) throw damage(`${segName(s.n)} belongs to the store ${b.store}, not ${store}`);
          sg = G = b.g; gens.add(sg);
          if (b.nonce !== nonce) idx.clock.opens(); // (and not where a run goes on in its next segment)
          nonce = b.nonce;
          continue;
        }
        if (f.type === FT.COMMIT) {
          const b = f.body as unknown as { x: string; expect: number; g: number; T: Txn };
          if (b.g !== sg) throw damage(`${segName(s.n)}: a COMMIT of generation ${b.g} in a segment of generation ${sg}`);
          if (b.x !== f.x) throw damage(`${segName(s.n)}: a COMMIT names ${f.x} in its header and ${b.x} in its body`);
          if (idx.version(b.x) !== b.expect) throw new EngineError("second-writer", `${segName(s.n)} at ${f.start}: a COMMIT of ${b.x} expects version ${b.expect}, the log has ${idx.version(b.x)}`);
          try { apply(idx, b.x, b.T); } catch (e) { throw damage(`${segName(s.n)} at ${f.start}: ${(e as Error).message}`); }
          stepped.set(0, s.n);
        } else if (f.type === FT.WIDE) {
          const b = f.body as unknown as WideBody, where = `${segName(s.n)} at ${f.start}`, to = own(b.of, where);
          const on: TakenLogs | undefined = b.clock && { c: b.T?.state.c ?? b.c!, gen: b.g, parts: b.logs, bodies: [], clock: b.clock };
          if (b.g !== sg) throw damage(`${where}: a frame of generation ${b.g} in a segment of generation ${sg}`);
          if ((b.x ?? "") !== f.x || b.of !== f.of!.component) throw damage(`${where}: a frame is of ${JSON.stringify(f.x)} of the component ${f.of!.component} by its header, and of ${JSON.stringify(b.x ?? "")} of ${b.of} by its body`);
          if ((b.x !== undefined && to.version(b.x) !== b.expect) || idx.moved(on)) throw new EngineError("second-writer", `${where}: a frame was computed on another version of its instance, or of its log, than the files have before it`);
          try {
            const staged = to.stage(on, b.T && { x: b.x!, v: b.T.state.v });
            if (b.T) apply(to, b.x!, b.T);
            if (staged) to.applyLogs(on!, staged, placesOf(b.logs, s.n, f.texts!));
          } catch (e) { throw damage(`${where}: ${(e as Error).message}`); }
          if (b.T) stepped.set(b.of, s.n);
        } else if (f.type === FT.MOVED) {
          let off = f.texts!;
          for (const [log, at, len] of (f.body as unknown as MovedBody).moves) { idx.made(log).move(at, { n: s.n, off, len }); off += len; }
        } else if (f.type === FT.CLOSE) notices.push(`${segName(s.n)}: a clean stop of generation ${sg}`);
        else if (f.type !== FT.SEAL) throw damage(`${segName(s.n)} at ${f.start}: a frame of type ${f.type} in a segment`);
      }
    }
    // the side files: each, classified again, quarantines its instance
    const quarantined: Report["quarantined"] = [];
    for (const name of this.fs.list().filter((n) => TAIL_RE.test(n)).sort()) {
      const t = classify(this.fs.read(name), Number(TAIL_RE.exec(name)![2]));
      if (t.kind === "acked?" && (t.type === FT.COMMIT || t.type === FT.WIDE)) { // (a commit that may have been)
        const n = t.of?.component ?? 0, logs = idx.inOrder();
        known(t.of, Number(TAIL_RE.exec(name)![1]), name);
        quarantined.push({ x: t.x, file: name, ...(t.of && { of: t.of }), logs: (t.of?.logs ?? []).map((i) => logs[i]!.name) });
        if (t.type === FT.COMMIT || t.x !== "") stepped.set(n, Math.max(stepped.get(n) ?? 0, Number(TAIL_RE.exec(name)![1])));
      }
      else if (t.kind === "unreadable") throw new EngineError("unreadable", `${name}: its header is unreadable`);
      else notices.push(`${name}: names no instance`);
    }
    const by = new Map<number, Json | null>();
    for (const n of new Set([0, ...parts.values()])) {
      const its = log.segs.find((s) => s.n === stepped.get(n)), b = its && its.frames[0].body as unknown as SegBody, of = (o: { program?: Json; parts?: PartOf[] } | null | undefined) => (n === 0 ? o?.program : o?.parts?.find((p) => p.n === n)?.program);
      const program = b ? of(b) ?? null : of(log.base);
      if (program !== undefined) by.set(n, program);
    }
    const was = this.fs.list();
    // (Its seals are on record and that list is made: now this start asks whether it is the last run still. If so, each later one reads the log as this one did, and what that one makes is not in the list: so nobody needs what this start deletes and cuts
    // from here on, or cuts later at one of these seals. If not, a later one may have read on behind them, or have files of its own in the list)
    const last = (): boolean => !this.fs.exists(segName(created + 1)) && this.fs.fstat(fd).nlink >= (this.twin ? 2 : 1);
    if (!last() || !this.named2(files, log.M, was, last)) return beaten(0);
    // 6.5 step 1, after the seals: the segments and bases the highest base covers, and the temporary files of lower
    // generations (a lower run that was writing one is fenced: its link fails)
    const names = this.fs.list();
    this.sheds(names, log.M);
    for (const m of nums(names, BASE_RE)) if (m < log.M) this.drop(baseName(m));
    for (const name of names) { const t = TMP_RE.exec(name); if (t && Number(t[1]) < h) this.drop(name); }
    for (const k of nums(names, ROOM_RE)) if (k < h) this.drop(`ROOM-${k}`);
    gens.add(h);
    Object.assign(this, { idx, g: h, F: h, n: created, fd, made: -1, old: this.fd, links: this.twin ? 2 : 1, size, acked: size, storeId: store, by, gens, parts, files, covered: log.M, based: sized.bytes, sized, need: 0, report: { notices, quarantined, torn, empty } });
    this.shut("old");
    // (what is behind a seal is cut off where the disk has no room for the reserve)
    if (idx.logs().length && !this.o.copy && !this.reserve()) { for (const n of files.keys()) this.trim(n, true); this.reserve(); }
    return "ok";
  }
  /** The second names, once the log is read. A segment in which a log has a body has one: it was made before the first body was written, and gets it again from the first name if something else deleted it. One of a segment in which
   *  none has is of no more use. `base`: the last segment that the snapshot covers; `names`: those that were there when this start found itself to be the `last` run. False: it is not any more */
  private named2(files: Map<number, Bodies>, base: number, names: string[], last: () => boolean): boolean {
    const again = this.seconds(files);
    // (another start may do the same at this moment: one before this one that was held up, or a later one, which then deletes the first name too)
    if ((this.only.size > 0 || this.gone.size > 0) && !last()) return false;
    for (const [name, count] of this.gone) throw damage(`${name} is gone: ${count} records of the logs have their bodies there`);
    for (const [n, e] of this.only) if (!this.fs.exists(bodyName(n))) throw e;
    for (const [n, b] of files) { b.named = b.count > 0; if (!b.named && n <= base) files.delete(n); }
    // (the first name goes soon, where the snapshot covers the segment: by then the second one has to be on the disk, also one that another start gave it a moment ago)
    if (again || nums(names, SEG_RE).some((n) => n <= base && files.get(n)?.named)) this.fs.syncDir();
    for (const n of nums(names, BODY_RE)) if (!files.get(n)?.named) this.drop(bodyName(n));
    return true;
  }
  /** Looks at each file in which bodies are, by its second name, before a first name goes. The file is opened for that: on Windows a name that was deleted is in the list until nobody has the file open. One that is not there is made again from the first name:
   *  it is the same file, and nobody gives this name to another one. Where that cannot be: no name is left (`gone`), or it is not known (`only`). Whether one was made, which is then to be synced */
  private seconds(files: Map<number, Bodies>): boolean {
    let again = false;
    this.only.clear(); this.gone.clear();
    this.fs.release(); // (one that is open still would be read without its name)
    for (const [n, b] of files) if (b.count > 0) {
      const look = (): unknown => { try { this.fs.readAt(bodyName(n), 0, 1); return undefined; } catch (e) { if (codeOf(e) === undefined) throw e; return e; } };
      if (look() === undefined) continue;
      try { this.fs.link(segName(n), bodyName(n)); again = true; } catch (e) {
        if (codeOf(e) === undefined) throw e;
        const now = look(); // (another start may have made it at this moment)
        if (now === undefined) continue;
        if (codeOf(now) === "ENOENT" && codeOf(e) === "ENOENT") this.gone.set(bodyName(n), b.count); else this.only.set(n, codeOf(now) === "ENOENT" ? e : now);
      }
    }
    this.fs.release();
    return again;
  }

  /** the fence's creation (durable-op6.md 4.2): list the segments; if the highest has a generation not below `h`,
   *  `fenced` (null); otherwise create the next one with its SEG frame by an exclusive link, again from the listing if
   *  another run created it first (Lemma E1). The store's id is read again at every attempt: a store another run
   *  created meanwhile has its own, which this run's id must not replace. */
  private createNext(h: number): { n: number; store: string; bytes: Buffer; fd: number; parts: PartOf[] } | null {
    for (let attempt = 0; ; attempt++) {
      if (attempt > 64) throw new Error("fence: the segments kept changing");
      const names = this.fs.list();
      const M = top(names, BASE_RE), n = Math.max(top(names, SEG_RE), M);
      let G = 0, store = "";
      let had: PartOf[] = [];
      if (n > M) { const s = this.segHead(n); if (!s) continue; G = s.g; store = s.store; had = s.parts ?? []; }
      else if (M > 0) { const b = this.readBase(M); if (!b) continue; G = Math.max(0, ...b.gens); store = b.store; had = b.parts; }
      if (G >= h) { this.F = Math.max(this.F, G); return null; }
      if (!store) store = this.storeId || (this.o.store ?? crypto.randomBytes(16).toString("hex")); // a new store
      const parts = this.numbered(had), body: SegBody = { g: h, nonce: this.o.nonce, store, ...this.named(parts) };
      const fd = this.newSegment(n + 1, body, h);
      if (fd >= 0) return { n: n + 1, store, bytes: encodeFrame(FT.SEG, "", body as unknown as Json), fd, parts };
    }
  }

  /** a new segment created whole by an exclusive link (durable-op6.md 4.1), open to append: its file is opened before
   *  the link, so the descriptor does not depend on the name, which a higher run's compaction may remove at once. -1 if
   *  the name exists, if this run's temporary file was removed (only a run of a higher generation removes it), or if a
   *  base numbered at or above it exists once it is linked: its name was free only because a compaction had deleted
   *  the segment of that number, which the log no longer reads (the new segment is left to recovery's clean-up). */
  private newSegment(k: number, body: SegBody, g: number): number {
    const tmp = this.tmp(`${segName(k)}${this.tries ? `.${this.tries}` : ""}`, g); // (one that was left has its name still)
    this.linked = false;
    this.fs.create(tmp, encodeFrame(FT.SEG, "", body as unknown as Json));
    let fd = -1;
    try {
      this.made = fd = this.fs.openAppend(tmp);
      this.fs.syncDir(); // the barrier: the entries this run listed (log-(k-1), and its base) durable before their successor's
      this.fs.link(tmp, segName(k));
    } catch (e) {
      this.shut("made");
      this.drop(tmp);
      if (codeOf(e) === "EEXIST" || codeOf(e) === "ENOENT") return -1;
      throw e;
    }
    this.linked = true;
    this.twin = this.drop(tmp) ? null : tmp;
    if (top(this.fs.list(), BASE_RE) >= k) { this.shut("made"); return -1; } // below a base: never a segment of the log
    return fd;
  }

  /** a new segment's directory entry made durable before any commit in it is acknowledged (6.4) */
  private syncNewSegment(): void { this.fs.syncDir(); }

  /** a side file, whole before its name exists (6.5 step 3) */
  private sideFile(name: string, bytes: Uint8Array, g: number): void {
    const tmp = this.tmp(name, g);
    this.fs.create(tmp, bytes);
    try { this.fs.link(tmp, name); }
    catch (e) {
      this.drop(tmp);
      if (codeOf(e) !== "EEXIST") throw e;
      if (!Buffer.from(this.fs.read(name)).equals(Buffer.from(bytes))) throw damage(`${name} exists with other bytes`);
      return;
    }
    this.drop(tmp);
    this.fs.syncDir();
  }

  /** the SEG frame of a segment, or null if it has no name any more */
  private segHead(k: number): SegBody | null {
    let buf: Uint8Array;
    try { buf = ours(segName(k), this.fs.read(segName(k))); } catch (e) { if (codeOf(e) === "ENOENT" || codeOf(e) === "EPERM") return null; throw e; }
    const { frames } = scan(buf);
    if (!frames.length || frames[0].type !== FT.SEG) throw damage(`${segName(k)} does not begin with a whole SEG frame`);
    return frames[0].body as unknown as SegBody;
  }

  /** the components on record, and those of this run, each with its number */
  private numbered(had: readonly PartOf[]): PartOf[] {
    const all = had.map(({ n, name }) => ({ n, name })), { first } = this.o;
    if (first !== undefined && !all.length) all.push({ n: 0, name: first });
    for (const { name } of this.o.parts ?? []) if (!all.some((p) => p.name === name)) all.push({ n: 1 + Math.max(0, ...all.map((p) => p.n)), name });
    return all;
  }
  private named(parts: readonly PartOf[] = [...this.parts].map(([name, n]) => ({ n, name }))): { program?: Json; parts?: PartOf[] } {
    return { ...(this.o.program !== undefined && { program: this.o.program }), ...(parts.length > 0 && { parts: parts.map(({ n, name }) => ({ n, name, ...(n > 0 && this.its(name) && { program: this.its(name)! }) })) }) };
  }

  private highestGen(segs: Seg[]): number {
    const s = segs[segs.length - 1];
    return s?.frames[0]?.type === FT.SEG ? (s.frames[0].body as unknown as SegBody).g : 0;
  }

  /** a snapshot: SNAP (its segment, the store, the generations that fenced the store), then one BASE frame per
   *  instance; null if it has no name any more */
  private readBase(m: number): Base | null {
    let buf: Uint8Array;
    try { buf = ours(baseName(m), this.fs.read(baseName(m))); } catch (e) { if (codeOf(e) === "ENOENT" || codeOf(e) === "EPERM") return null; throw e; }
    const { frames, bad } = scan(buf);
    const head = frames[0]?.body as unknown as { M: number; store: string; gens: number[]; count: number; program?: Json; parts?: PartOf[]; wide?: WideSnap } | undefined;
    if (bad !== buf.length || frames[0]?.type !== FT.SNAP || head!.M !== m || frames.length !== head!.count + 1 || frames.slice(1).some((f) => f.type !== FT.BASE && f.type !== FT.LOG))
      throw damage(`${baseName(m)} is not a whole snapshot`);
    const insts = frames.slice(1).filter((f) => f.type === FT.BASE).map((f) => ({ x: f.x, ...(f.body as unknown as { of?: number; state: StateRecord | null; records: StoredRecord[] }) })), parts = head!.parts ?? [];
    return { bytes: buf.length, store: head!.store, gens: head!.gens, program: head!.program ?? (insts.some((b) => b.of === undefined) ? null : undefined), parts, ...(head!.wide && { wide: head!.wide }), insts, pages: frames.filter((f) => f.type === FT.LOG).map((f) => f.body as unknown as LogPage) };
  }

  /** the log: the highest base and every segment above it, read whole, the last one first; again if a file loses its name
   *  meanwhile (a compaction of a lower run deleting what a higher base covers: a delay, durable-op6.md 4.5) */
  private readLog(): { M: number; base: ReturnType<Engine["readBase"]>; segs: Seg[] } {
    for (let attempt = 0; ; attempt++) {
      if (attempt > 64) throw new Error("recovery: the log kept changing");
      const names = this.fs.list();
      const M = top(names, BASE_RE), ns = nums(names, SEG_RE).filter((k) => k > M);
      const base = M > 0 ? this.readBase(M) : null;
      if (M > 0 && !base) continue;
      const segs: Seg[] = [];
      let lost = false;
      // (a segment is read after the seals of it: a run below this one may still write on in it, and the next one seal what came since)
      for (const k of [...ns].reverse()) {
        let buf: Uint8Array;
        try { buf = ours(segName(k), this.fs.read(segName(k))); } catch (e) { if (codeOf(e) === "ENOENT" || codeOf(e) === "EPERM") { lost = true; break; } throw e; }
        segs.push({ n: k, buf, ...scan(buf) });
      }
      if (lost) continue;
      if (ns.some((k, i) => k !== M + 1 + i)) {
        if (attempt < 2) continue;
        throw damage(`the segments above ${M} are not contiguous: ${ns.join(", ")}`);
      }
      return { M, base, segs: segs.sort((a, b) => a.n - b.n) };
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // the operations (2.3, durable-op6.md 3.1)

  /** 6.4: the version check, the frame, the append, `fdatasync`, the writer's check, the index; an error at any of them once the append has begun is a panic */
  commit(x: string, expect: number, g: number, T: Txn, of?: string): CommitResult {
    const idx = this.own(of), no = this.refuses(idx, x, expect, g); // step 1
    if (no) return no;
    // step 2: the frame, checked whole before a byte is written: an instance id the header carries exactly, every key
    // new, every record canonical JSON
    checkInstance(x);
    const t = takeTxn(x, T, g), since = this.refuses(idx, x, expect, g); // (T is not read after this; a commit or a fence that an accessor of T made)
    if (since) return since;
    if (idx.moved(t.on)) return "conflict";
    idx.checkNew(x, t);
    const staged = idx.stage(t.on, { x, v: t.v });
    if (staged || of !== undefined) return this.wide(x, this.number(of), wideBody(g, this.o.nonce, this.number(of), t.on, { x, expect, t }), t.on, (places) => {
      idx.apply(x, t, staged, places);
      this.by.set(this.number(of), this.its(of) ?? null);
    });
    const frame = placed(this.size, frameOf(FT.COMMIT, x, commitBody(x, expect, g, this.o.nonce, t)));
    const ok = this.guard(() => {
      this.fs.append(this.fd, frame); // step 3
      this.wrote(frame.length);
      this.fs.fdatasync(this.fd); // step 4
      if (!this.writerCheck()) return false; // step 5: the frame applied if and only if the fencing run's seal covers it (E2 (b))
      // (within the panic: with the frame on the disk and an index that does not have it, the next commit would be of the same version, and the log one that no start takes)
      this.idx.apply(x, t); // step 6
      this.acked = this.size;
      this.by.set(0, this.o.program ?? null);
      return true;
    });
    return ok ? "ok" : "fenced";
  }

  /** the answer to a commit that does not stand; throws if the engine is closed or broken */
  private refuses(idx: MemoryStore, x: string, expect: number, g: number): CommitResult | null {
    this.usable();
    if (g < this.F) return "fenced"; // R1: a generation below the store's
    if (idx.version(x) !== expect || g !== this.F) return "conflict"; // the version check (SA2), with the generation
    return null;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // the logs (docs/design/log-store.md)

  /** a commit without an instance, as `commit` */
  change(g: number, T: LogTxn): CommitResult {
    const refuses = (): CommitResult | null => { this.usable(); return g < this.F ? "fenced" : g !== this.F ? "conflict" : null; }, no = refuses();
    if (no) return no;
    const t = takeChange(g, T), since = refuses();
    if (since !== null) return since;
    if (this.idx.moved(t)) return "conflict";
    const staged = this.idx.stage(t)!;
    return this.wide("", 0, wideBody(g, this.o.nonce, 0, t), t, (places) => { this.idx.applyLogs(t, staged, places); });
  }
  /** What is written while the disk is full and there is no reserve: no body of a record; of the steps those by which one leaves; and what is no step, which is small: what leaves by age, the clock, without which nothing does, and what
   *  the start of a run and an operator change of a log */
  private small(x: string, t: TakenLogs | undefined): boolean { return !!t && !t.bodies.length && (x === "" || t.parts.some((p) => p.changes.some((c) => c.do === "leave"))); }
  /** The frame of a commit that is of a log, or of a further component, appended as `commit` does it; `component`: its number; `apply`: what it changes, once it stands. On a store that has a log a full disk does not end the run: the
   *  answer is `full`. The header names the logs that are there before the frame by their places in the order in which they were made. None is ever taken away, so a number is of one log for good */
  private wide(x: string, component: number, head: string[], t: TakenLogs | undefined, apply: (places: (body: number) => Place) => void): CommitResult {
    const all = this.idx.inOrder(), logs = all.length > 0;
    if (this.owed) { const r = this.guard(() => this.rolled()); if (r !== "ok") return r; }
    if (this.cramped && !this.small(x, t) && !this.guard(() => this.reserve())) return "full";
    const of = (t?.parts ?? []).map((p) => all.findIndex((l) => l.name === p.log)).filter((n) => n >= 0);
    const { frame, texts } = wideFrame(FT.WIDE, x, [component, ...of], all.length, head, (t?.bodies ?? []).map((b) => Buffer.from(b, "utf8")));
    if (frame.length >= this.long && !this.small(x, t)) { if (!this.guard(() => this.fits(placed(this.size, frame).length))) { this.cramped = true; return "full"; } this.long = Infinity; }
    const r = this.guard(() => this.append(frame, (t?.bodies.length ?? 0) > 0, logs));
    if (typeof r === "string") return r;
    this.guard(() => {
      this.freed();
      apply(placesOf(t?.parts ?? [], this.n, r + texts));
      this.acked = this.size;
      if (!logs && this.idx.logs().length) this.reserve();
    });
    return "ok";
  }
  /** Appends a frame, durable when it returns: where it begins. `bodies`: it has bodies of records, which are read later by the second name of the segment. `logs`: the store has a log */
  private append(frame: Buffer, bodies: boolean, logs: boolean): number | "fenced" | "full" {
    const own = this.files.get(this.n)!;
    if (bodies && !own.named) {
      try { this.fs.link(segName(this.n), bodyName(this.n)); } catch (e) {
        if (logs && noRoom(e)) { this.cramped = true; return "full"; }
        if (!this.writerCheck()) return "fenced"; // (its first name is gone: a higher run has taken it away)
        throw e;
      }
      own.named = true; this.links++;
      this.fs.syncDir(); // the name on record before the frame that needs it
    }
    const at = placed(this.size, frame);
    try { this.fs.append(this.fd, at); } catch (e) { if (!logs || !noRoom(e)) throw e; return this.sealed(at.length, e); }
    this.wrote(at.length);
    this.fs.fdatasync(this.fd);
    return this.writerCheck() ? this.size - frame.length : "fenced";
  }
  /** the open segment is `n` bytes longer */
  private wrote(n: number): void { const b = this.files.get(this.n)!; b.size = this.size += n; b.added += n; }
  /** The disk was full within an append of `len` bytes (`why`). What is there of the frame is void: the run goes on in the next segment, whose first frame says where the one before ends. That needs room, which the reserve gives. Where
   *  there is none all the same (another program took it, or has the reserve open, so that its room is not free yet), the part of the frame is cut off, which is room too; and where that is not enough, the next commit makes that segment, and until
   *  then nothing is written behind this one, which the cut need not be on the disk for. A part is never whole, whatever a crash leaves of it. But should all of it be there, a start would take it for made, and the run ends: then nobody was told
   *  that it was not */
  private sealed(len: number, why: unknown): "fenced" | "full" {
    this.cramped = true;
    this.moving = []; this.long = len / 2;
    this.scrap = this.fs.fstat(this.fd).size - this.size; this.owed = true;
    this.gives();
    let r = this.rolled();
    if (r === "full") {
      if (this.scrap >= len) throw why;
      this.files.get(this.n)!.rest = this.scrap;
      this.trim(this.n);
      if ((this.scrap = this.files.get(this.n)!.rest) === 0) r = this.rolled();
    }
    return r === "fenced" ? r : "full";
  }
  /** the reserve gives way: to the seal of a torn frame, and to each step that gives room back. The disk can be full beside it: for a long message, of which no part was written then */
  private gives(): void { const its = this.room; this.room = ""; if (its) this.drop(its); }
  /** Cuts off what is behind the valid part of a segment, or of a file of bodies: bytes that no seal covers, and none that is made later will. So a start reads the same with them, without them, and with a part of them, and the cut needs no sync.
   *  `any`: also where this run knows of none. Nothing rests on it, so no error of the disk in it ends a run or a start: another program may have the file open, or have it in its memory. Then they stay, and count as room that could be given back */
  private trim(n: number, any = false): void {
    const b = this.files.get(n)!;
    if (!b.rest && !any) return;
    // (both are names of one file: where something else has deleted the first one, the other one holds the bytes still)
    for (const name of n > this.covered ? [segName(n), bodyName(n)] : [bodyName(n)]) try { this.fs.cut(name, b.size); b.rest = 0; return; } catch (e) {
      if (codeOf(e) === undefined) throw e;
      if (codeOf(e) !== "ENOENT") return;
      // (or a later run has deleted it: the compaction finds that. The open one is the writer's check's)
      if (name === segName(n) && n !== this.n) this.missing.add(name);
    }
    b.rest = 0;
    if (b.count && n !== this.n) this.gone.set(bodyName(n), b.count);
  }
  /** the next segment, whose first frame says where this one ends; `full`: there is no room for it */
  private rolled(): "ok" | "fenced" | "full" {
    const head = { g: this.g, nonce: this.o.nonce, store: this.storeId, seal: this.size, ...this.named() }, first = encodeFrame(FT.SEG, "", head as unknown as Json).length;
    this.linked = false;
    try {
      return this.making(() => {
        this.tidy();
        const fd = this.newSegment(this.n + 1, head, this.g);
        if (fd < 0) return this.fenced(), "fenced";
        if (this.fs.fstat(this.fd).nlink < this.links) { this.shut("made"); return this.fenced(), "fenced"; }
        this.syncNewSegment();
        const n = this.n, { scrap } = this;
        this.goesOn(fd, first);
        // (the seal is on record: what the frame left is void for good. The first frame of this segment is what that append cost)
        this.files.get(this.n)!.added = this.size;
        this.files.get(n)!.rest = scrap;
        this.trim(n);
        return "ok";
      });
    } catch (e) {
      if (this.linked || !noRoom(e)) throw e;
      this.tries++; // (its temporary file may be there still)
      this.vain += first;
      return "full";
    }
  }
  /** the run goes on in its next segment, open as `fd`, which has its first frame */
  private goesOn(fd: number, size: number): void {
    // (the segment and its size change together, with nothing called between: this run's stop record names both, and one of the old segment's size would say that the new one was cut)
    this.old = this.fd; this.fd = fd; this.made = -1; this.n++; this.size = this.acked = size; this.scrap = 0; this.owed = false; this.links = this.twin ? 2 : 1;
    this.files.set(this.n, made(size));
    this.shut("old");
  }
  /** The reserve, made where there is none; whether it is there. The one before it may have its name still, when another program has that file open. Then this one has the name of a temporary file, which the next start deletes as it does any */
  private reserve(): boolean {
    if (!this.room) this.tidy();
    for (const held of [false, true]) if (!this.room) try {
      const name = held ? this.tmp(`ROOM.${++this.tries}`, this.g) : `ROOM-${this.g}`;
      this.fs.create(name, crypto.randomBytes(SIZES.room));
      this.room = name;
    } catch (e) { if (noRoom(e)) { this.vain += SIZES.room; break; } if (held || !(heldUp(e) || codeOf(e) === "EPERM" || codeOf(e) === "EEXIST")) throw e; }
    this.cramped = !this.room;
    return !this.cramped;
  }
  /** Deletes the second name of each segment in which no log has a body any more. The frame that took the last one away is on record, and one after it is, or a snapshot: should that frame be damaged on the disk while it is the
   *  last one, it counts as not made until somebody has looked at it, and the bodies that it took away are there again */
  private freed(): void {
    for (const [n, b] of this.files) if (b.count === 0 && n !== this.n) { if (b.named) this.drop(bodyName(n)); b.named = false; if (n <= this.covered) this.files.delete(n); }
  }
  /** After a compaction: writes the bodies again that are in a segment of which the most is gone, so that the disk has at most twice what is alive of them, beside the open segment (log-store.md 5). `more`: call it again,
   *  in a later turn (one call writes one frame). While the disk is full: what gives room back without a compaction (`cheapest`); `later`: there is such a step, and no room for it (`lack`) */
  tend(): "done" | "more" | "fenced" | "later" {
    this.usable();
    if (this.F > this.g) return "fenced";
    return this.guard(() => {
      if (!this.moving.length) {
        if (this.cramped) { const r = this.cheapest(); if (r) return r; } else this.moving = this.bodiesIn((n, b) => n <= this.covered && b.count > 0 && (b.bytes * 2 < b.size || b.size < SIZES.portion));
      }
      const moves: MovedBody["moves"] = [], texts: Buffer[] = [];
      let bytes = 0;
      for (let m = this.moving.at(-1); m; m = this.moving.at(-1)) {
        const p = this.idx.place(m.log, m.at)?.place as Place | undefined;
        // (it may have left since, or be written again already: the log and its group have one body)
        if (p?.n === m.n) {
          if (bytes > 0 && bytes + p.len > SIZES.portion) break;
          let text: Buffer | undefined;
          try { text = this.textAt(m.log, m.at)!; } catch { this.files.get(m.n)!.stays = true; /* it stays where it is, and the one who asks for it is told */ }
          if (text && !moves.some(([log, at]) => log === m!.log && at.join() === m!.at.join())) { moves.push([m.log, m.at, p.len]); texts.push(text); bytes += p.len; }
        }
        this.moving.pop();
      }
      if (!moves.length) return this.cramped ? "more" : "done";
      const { frame, texts: first } = wideFrame(FT.MOVED, "", [], 0, [canonical({ g: this.g, nonce: this.o.nonce, moves })], texts), own = this.files.get(this.n)!, was = own.added, r = this.append(frame, true, true);
      if (typeof r === "string") { this.moving = []; return r === "full" ? this.lacks(frame.length) : r; }
      own.added = was; own.moved += bytes;
      this.freed();
      let off = r + first;
      for (const [log, at, len] of moves) { this.idx.made(log).move(at, { n: this.n, off, len, held: 0 }); off += len; }
      this.acked = this.size;
      return "more";
    });
  }
  /** On a full disk: what gives the most back for the least. What is left of torn frames, where a cut of it was refused. Then, of what is covered by the snapshot, a file whose bodies take less room, written again, than goes with it: these are to be moved then, those of the smallest first, if there is room for all of
   *  them (undefined). Where there is none, or nothing to move, the frame after which the files go in which no body is any more: one that moves nothing, as there may be no other while the disk is full. At the end the reserve is made, if there is
   *  room for it now */
  private cheapest(): "done" | "more" | "fenced" | "later" | undefined {
    if (this.owed) { const r = this.rolled(); if (r !== "ok") return r === "full" ? this.lacks(FRAME) : r; }
    const left = (): number => [...this.files.values()].reduce((n, b) => n + b.rest, 0), had = left();
    if (had) { for (const n of this.files.keys()) this.trim(n); if (left() < had && this.reserve()) return "more"; }
    const [next] = [...this.files].filter(([n, b]) => n <= this.covered && this.wins(b)).sort(([, a], [, b]) => this.takes(a) - this.takes(b));
    if (next || this.dead() > FRAME) this.gives();
    if (next && this.fits(this.takes(next[1]))) { this.moving = this.bodiesIn((n) => n === next[0]); next[1].stays = !this.moving.length; return undefined; }
    if (this.dead() <= FRAME) return next ? this.lacks(this.takes(next[1])) : left() ? this.lacks(FRAME) : "done";
    if (!this.fits(FRAME)) return this.lacks(FRAME);
    const r = this.append(wideFrame(FT.MOVED, "", [], 0, [canonical({ g: this.g, nonce: this.o.nonce, moves: [] })], []).frame, false, true);
    if (typeof r === "string") return r === "full" ? this.lacks(FRAME) : r;
    this.acked = this.size;
    this.freed();
    this.reserve();
    return "more";
  }
  private lacks(n: number): "later" { this.lack = Math.max(this.lack, n); return "later"; }
  /** Whether the disk has room for so many bytes now. Asked before what would be of no use in part: a part of a frame costs a segment */
  private fits(n: number): boolean {
    const name = this.tmp(`TRY.${++this.tries}`, this.g);
    try { this.fs.create(name, crypto.randomBytes(n)); } catch (e) { if (!noRoom(e)) throw e; this.vain += n; return false; }
    return this.drop(name);
  }
  /** the bodies that are in these files: less than half of such a file is bodies, or it is short, since many starts leave many of these; or on a full disk `cheapest` */
  private bodiesIn(which: (n: number, b: Bodies) => boolean): typeof this.moving {
    const from = new Set([...this.files].filter(([n, b]) => which(n, b)).map(([n]) => n)), all: typeof this.moving = [];
    if (from.size) for (const l of this.idx.inOrder()) for (const { t, place } of l.things()) {
      const n = (place as Place | undefined)?.n;
      if (n !== undefined && from.has(n)) all.push({ log: l.name, at: (t.value as { at: Position }).at, n });
    }
    return all;
  }
  log(name: string): LogState | undefined { this.usable(); return this.idx.log(name); }
  logs(): string[] { this.usable(); return this.idx.logs(); }
  body(log: string, at: Position): Json | undefined {
    this.usable();
    const text = this.textAt(log, at);
    return text && JSON.parse(text.toString("utf8")) as Json;
  }
  /** the text of a body, as its place has it. An error here is of this one body: the run goes on */
  private textAt(log: string, at: Position): Buffer | undefined {
    const b = this.idx.place(log, at), p = b?.place as Place | undefined;
    if (!b || !p) return undefined;
    const text = Buffer.from(this.fs.readAt(bodyName(p.n), p.off, p.len));
    if (crypto.createHash("sha256").update(text).digest("hex") !== b.hash) throw damage(`${bodyName(p.n)} at ${p.off}: the body of the record ${at.join(".")} of the log ${log} is not the one that was written`);
    return text;
  }
  times() { this.usable(); return this.idx.times(); }
  identity(): Identity { this.usable(); return { store: this.storeId, incarnation: this.o.nonce, generation: this.g, logs: this.idx.identity().logs }; }

  /** durable-op6.md 4.3: the name of the next segment must not exist, then the open segment must still have a name
   *  and the size this run wrote; otherwise the run is fenced */
  private writerCheck(): boolean {
    if (this.fs.exists(segName(this.n + 1))) return this.fenced();
    const st = this.fs.fstat(this.fd);
    if (st.nlink < this.links || st.size !== this.size + this.scrap) return this.fenced();
    return true;
  }

  /** the open segment still has a name and the size this run wrote (the second half of the writer's check) */
  private stillNamed(): boolean {
    const st = this.fs.fstat(this.fd);
    return st.nlink >= this.links && st.size === this.size + this.scrap;
  }

  /** the store's generation is above this run's: the highest segment's, if it can be read */
  private fenced(): false {
    let G = this.g + 1;
    try {
      const k = top(this.fs.list(), SEG_RE);
      const s = k > 0 ? this.segHead(k) : null;
      if (s) G = Math.max(G, s.g);
    } catch (e) { if (!(e instanceof EngineError)) throw e; }
    this.F = Math.max(this.F, G);
    this.fs.release(); // (the later run deletes what it does not need, and a file that is open here would stay)
    return false;
  }

  /** a snapshot of `x` and `F` (SA4); the writer's check gives `F` (K6, durable-op6.md 4.3) */
  read(x: string, of?: string): Snapshot {
    this.usable();
    if (this.F === this.g) this.guard(() => this.writerCheck());
    const D = this.own(of).read(x);
    return { F: this.F, state: D.state, records: D.records };
  }

  list(of?: string): string[] { this.usable(); return this.own(of).list(); }
  outbox(x: string) { return outboxOf(this.read(x)); }

  // ---------------------------------------------------------------------------------------------------------------
  // compaction (6.6, durable-op6.md 4.5)

  /** write the snapshot of the log up to the end of this segment, roll to the next one, link the snapshot as BASE, delete the
   *  segments it covers in increasing order. The two files that need room are made before anything is changed: `later`, with
   *  the log as it was and the run going on, when there is no room for one (`hindered`, `lack`), or when the disk is full and they would take more of it than they give back, also with the bodies that are written again after it. `fenced` if a fence came first: the writer's check fails before the roll,
   *  the next segment exists, or the old segment lost its name by the time the new one is linked (a higher run that
   *  freed the name of the next segment by a compaction deleted the old one before it: Lemma E2, in increasing order). */
  compact(): "ok" | "fenced" | "later" {
    this.usable();
    if (this.F > this.g) return "fenced";
    return this.guard(() => this.making(() => {
      if (!this.writerCheck()) return "fenced"; // the roll's check, before it
      this.tidy();
      const n = this.n, twin = this.twin;
      const head = { g: this.g, nonce: this.o.nonce, store: this.storeId, seal: this.size, ...this.named() };
      const tmp = this.tmp(`${baseName(n)}${this.tries ? `.${this.tries}` : ""}`, this.g);
      const first = encodeFrame(FT.SEG, "", head as unknown as Json).length;
      let snap: Buffer, fd: number;
      // (what makes up for a file that is gone takes the reserve too, which is made again after it, whatever came of it)
      const gave = this.missing.size > 0 && !this.cramped;
      this.linked = false;
      try {
        snap = this.snapshot(n);
        this.need = snap.length; this.sized = { bytes: snap.length, many: this.idx.many() };
        const more = this.cramped && !this.missing.size ? this.toMove(snap.length + first) : 0; // (and it is not made for the room)
        if (more === null) return "later";
        if (this.cramped || gave) this.gives();
        this.fs.create(tmp, snap);
        if (more && !this.fits(first + more)) { this.drop(tmp); this.tries++; return this.lacks(snap.length + first + more); }
        fd = this.newSegment(n + 1, head, this.g);
      } catch (e) {
        if (this.linked || !noRoom(e)) throw e;
        this.drop(tmp);
        this.twin = twin;
        this.hindered = e;
        this.tries++;
        if (gave) this.reserve();
        // (a step that gives room back waits for what it lacks itself, and this is none of these)
        return this.missing.size ? "later" : this.lacks(this.need + first);
      }
      if (fd < 0) { this.drop(tmp); return this.fenced(), "fenced"; }
      if (!this.stillNamed()) { this.shut("made"); this.drop(tmp); return this.fenced(), "fenced"; } // the roll's check, after the link
      this.syncNewSegment();
      this.goesOn(fd, first);
      try { this.fs.link(tmp, baseName(n)); }
      catch (e) {
        this.drop(tmp);
        if (codeOf(e) === "ENOENT") return this.fenced(), "fenced"; // a higher run removed the temporary file
        throw e;
      }
      this.seconds(this.files); // (where something else has deleted the second name of bodies, their first one is the last that they have)
      this.fs.syncDir();
      this.drop(tmp);
      const names = this.fs.list();
      this.sheds(names, n);
      for (const m of nums(names, BASE_RE)) if (m < n) this.drop(baseName(m));
      this.covered = n; this.moving = [];
      this.freed();
      // (one that could not be deleted, or that a run made as this one fenced it. None above `n`: that would be of a later run)
      for (const k of nums(names, BODY_RE)) if (k <= n && !this.files.has(k)) this.drop(bodyName(k));
      this.based = snap.length; this.need = this.lack = 0;
      // (what is to be written again first needs the room)
      if (gave || (this.cramped && !this.sizes().spare)) this.reserve();
      this.hindered = undefined; this.missing.clear();
      return "ok";
    }));
  }

  /** On a full disk: a compaction that writes `takes` bytes gives back more than that. The bytes of the bodies that have to be written again after it for that, of as few files as can be; null: it would not */
  private toMove(takes: number): number | null {
    const open = [...this.files].filter(([k]) => k > this.covered).map(([, b]) => b), files = open.filter((b) => this.wins(b)).sort((a, b) => this.takes(a) - this.takes(b));
    let more = 0, back = [...this.files.values()].reduce((n, b) => n + (b.count ? 0 : b.size + b.rest), this.based);
    for (const b of files) { if (back > takes) break; more += this.takes(b); back += b.size + b.rest - this.takes(b); }
    return back > takes ? more : null;
  }
  private snapshot(m: number): Buffer {
    const frames: Buffer[] = [], logs = this.idx.inOrder(), { clock, closings } = this.idx.clock;
    for (const [name, of] of [[undefined, 0], ...[...this.parts].filter(([, n]) => n > 0)] as [string | undefined, number][]) for (const x of this.own(name).list()) {
      const D = this.own(name).read(x);
      const records = [...D.records.keys()].sort().map((k) => D.records.get(k)!);
      frames.push(encodeFrame(FT.BASE, x, { ...(of > 0 && { of }), state: D.state, records } as unknown as Json));
    }
    for (const l of logs) {
      let page: string[] = [], long = 0;
      const put = () => { frames.push(frameOf(FT.LOG, "", [`{"c":${canonical(l.c)},"log":${canonical(l.name)},"seen":${l.seen},"sum":"${l.sum}","things":[`, page.join(","), "]}"])); page = []; long = 0; };
      for (const { t, place } of l.things()) {
        const p = place as Place | undefined, text = canonical(p ? [t, [p.n, p.off, p.len]] : [t]);
        page.push(text); long += text.length;
        if (long > SIZES.portion) put();
      }
      if (page.length) put();
    }
    const wide: WideSnap = { ...(!this.idx.clock.fresh && { nonce: this.o.nonce }), clock, closings, files: [...this.files].filter(([, b]) => b.count > 0).map(([n, b]) => [n, b.size]) };
    const first = this.by.get(0), parts = [...this.parts].map(([name, n]): PartOf => ({ n, name, ...(n > 0 && this.by.get(n) && { program: this.by.get(n)! }) }));
    return Buffer.concat([encodeFrame(FT.SNAP, "", { M: m, store: this.storeId, gens: [...this.gens].sort((a, b) => a - b), count: frames.length, ...(first ? { program: first } : {}), ...(parts.length && { parts }), ...(logs.length && { wide }) } as unknown as Json), ...frames]);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // stop records (durable-op6.md R6, 3.1) and a clean stop

  /** where the log of a run ended (R6): its segment, and its size up to the last commit that was answered (so also of a run whose disk failed
   *  in a later one), with a hash, since what this says can refuse a store */
  private end(store: string, g: number, n: number, size: number): { n: number; size: number; hash: string } { return { n, size, hash: sha256([store, g, n, size]).slice(0, 16) }; }
  /** the same as the stop record of `g` says it; null: no such record, one of the operator, or one that is damaged itself */
  private endOf(g: number, store: string): { n: number; size: number } | null {
    let bytes: Uint8Array;
    try { bytes = this.fs.read(`STOP-${g}`); } catch (e) { if (codeOf(e) === "ENOENT") return null; throw e; }
    let was: { n?: unknown; size?: unknown; hash?: unknown } | null | undefined;
    try { was = (JSON.parse(Buffer.from(bytes).toString("utf8")) as { end?: typeof was } | null)?.end; } catch { return null; }
    const n = was?.n, size = was?.size;
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(size)) return null;
    return was?.hash === this.end(store, g, n as number, size as number).hash ? { n: n as number, size: size as number } : null;
  }
  /** whether another run fenced the store with `g`: two have one generation once a lock was deleted by hand (G0 rests on the locks). The one that was
   *  refused does not say that the other stopped (Fact S) */
  private another(g: number): boolean {
    const n = top(this.fs.list(), SEG_RE), s = n > 0 ? this.segHead(n) : null;
    return s?.g === g && s.nonce !== this.o.nonce;
  }
  /** Writes the stop record of generation `g`, once. Of a run with several components it is one record for all of them, when the last one has stopped (`of`: which one this is): until then it can still act */
  stop(g: number, notice: Json, of?: string): void {
    this.open();
    if (this.g === 0 && this.another(g)) return;
    if (g === this.g && this.served.size > 1 && this.served.has(of)) {
      this.served.set(of, this.served.get(of) ?? canonical(notice));
      this.early.delete(of);
      if ([...this.served.values()].includes(null)) return;
      notice = { of: [...this.served].map(([name, n]) => ({ ...(name !== undefined && { component: name }), notice: JSON.parse(n!) as Json })) };
    }
    const name = `STOP-${g}`, tmp = this.tmp(name, this.g), ours = g === this.g && this.F === g;
    this.fs.create(tmp, Buffer.from(canonical({ g, nonce: this.o.nonce, notice, ...(ours ? { end: this.end(this.storeId, g, this.n, this.acked) } : {}) }), "utf8"));
    try { this.fs.link(tmp, name); } catch (e) { if (codeOf(e) !== "EEXIST") { this.drop(tmp); throw e; } }
    if (g === this.g) this.over = true;
    this.drop(tmp);
    this.fs.syncDir();
  }

  /** the notice of the stop record of `g`, if written (a stop record whose content does not parse counts as written,
   *  with no notice: the name is the record, R6). An error reading the file other than its absence is thrown: the
   *  runtime takes it as a notice and reads the record again at its next listing (OL) */
  stopRecord(g: number, of?: string): Json | undefined {
    this.open();
    let bytes: Uint8Array;
    try { bytes = this.fs.read(`STOP-${g}`); } catch (e) { if (codeOf(e) === "ENOENT") return undefined; throw e; }
    try { return noticeOf((JSON.parse(Buffer.from(bytes).toString("utf8")) as { notice?: Json }).notice ?? null, of); } catch { return null; }
  }

  /** the generations whose stop record is written, and those that fenced the store */
  stops(): { stopped: number[]; fenced: number[] } {
    this.open();
    return { stopped: nums(this.fs.list(), STOP_RE), fenced: [...this.gens].sort((a, b) => a - b) };
  }

  /** a clean stop: a CLOSE frame, unless the run is fenced */
  close(): void {
    const first = !this.closed && this.g > 0;
    this.closed = true;
    try {
      this.fs.release();
      if (!first) return;
      if (this.room) this.drop(this.room);
      if (!this.broken && this.F === this.g && !this.owed) { this.fs.append(this.fd, placed(this.size, encodeFrame(FT.CLOSE, "", { g: this.g, nonce: this.o.nonce }))); this.fs.fdatasync(this.fd); }
    } finally { try { this.spares(); } finally { this.shut("fd"); } }
  }
}
