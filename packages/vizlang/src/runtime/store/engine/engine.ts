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
//   STOP-g              the stop record of run g (durable-op6.md R6); its own one says where its log ended
//   RUN-g               the mark that run g has fenced the store (`mark`): with the stop records, what tells that a file of the log is gone
//   LOCK-g              the lock files (lock.ts)
//   tmp-G-NONCE-NAME    a temporary file of run G, made whole before it is linked to NAME
import crypto from "node:crypto";
import { canonical, sha256, type Json } from "../canonical.js";
import { plain } from "../plain.js";
import { MemoryStore, takeTxn, type Taken } from "../memory.js";
import { checkInstance, outboxOf, type CommitResult, type FenceResult, type Look, type RecordKey, type Snapshot, type StateRecord, type Store, type StoredRecord, type Txn } from "../types.js";
import { FORMAT, FT, classify, encodeFrame, formatOf, frameOf, laterAppend, placed, scan, validAfter, type Frame } from "./frame.js";
import { CopyFS, codeOf, heldUp, noRoom, type EngineFS } from "./fs.js";

const pad = (n: number): string => String(n).padStart(6, "0");
export const segName = (n: number): string => `log-${pad(n)}.viz`;
export const baseName = (m: number): string => `BASE-${pad(m)}`;
/** the second name of a segment that has bodies of records (docs/design/log-store.md 5) */
export const bodyName = (n: number): string => `body-${pad(n)}.viz`;
const SEG_RE = /^log-(\d+)\.viz$/, BASE_RE = /^BASE-(\d+)$/, STOP_RE = /^STOP-(\d+)$/, RUN_RE = /^RUN-(\d+)$/, TAIL_RE = /^tail-(\d+)-(\d+)\.viz$/, TMP_RE = /^tmp-(\d+)-/;
const LOCK_RE = /^LOCK-(\d+)$/;
const nums = (names: string[], re: RegExp): number[] => names.map((n) => re.exec(n)).filter((m): m is RegExpExecArray => !!m).map((m) => Number(m[1])).sort((a, b) => a - b);
const top = (names: string[], re: RegExp): number => { const ns = nums(names, re); return ns.length ? ns[ns.length - 1] : 0; };

/** recovery stops and reports (6.5): damage inside the log, a second writer, or a last frame with an unreadable header */
export class EngineError extends Error {
  /** `format`: with the kind `format`, the number that the file has (6.3) */
  constructor(readonly kind: "damage" | "second-writer" | "unreadable" | "format", message: string, readonly format?: string) { super(plain(`${kind}: ${message}`)); }
}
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
}
/** what the last recovery found: notices (void frames beyond a seal, torn tails, clean stops), and the instances
 *  quarantined by a side file (decision Q12: the runtime takes no step on them until an operator acts); `torn`: the segments that this
 *  recovery found to end within a frame, when their run left no word of where its log ended */
export interface Report { notices: string[]; quarantined: { x: string; file: string }[]; torn: { file: string; bytes: number }[] }

interface SegBody { g: number; nonce: string; store: string; seal?: number; program?: Json }
interface Seg { n: number; buf: Uint8Array; frames: Frame[]; bad: number }

/** the body of a COMMIT frame: the canonical text of `{ x, expect, g, nonce, T }` for the T that was taken, in pieces, none of which is
 *  encoded again (the fields are in the order of their names) */
function commitBody(x: string, expect: number, g: number, nonce: string, t: Taken): string[] {
  const [commit, ...outbox] = t.recs.values();
  return ['{"T":{"commit":', commit!, `,"del":${canonical(t.del)},"outbox":[`, ...outbox.flatMap((o, i) => (i ? [",", o] : [o])),
    '],"state":', t.reg, `},"expect":${canonical(expect)},"g":${canonical(g)},"nonce":${canonical(nonce)},"x":${canonical(x)}}`];
}
/** apply a transaction of the log to the index: the register, the inserts, the deletes (2.3) */
function apply(idx: MemoryStore, x: string, T: Txn): void {
  idx.write(x, T.state);
  for (const r of [T.commit, ...T.outbox]) idx.insert(x, r);
  for (const k of T.del) idx.remove(x, k);
}

export class Engine implements Store {
  private idx = new MemoryStore();
  /** this run's generation (0: not open), and the store's as this run knows it */
  private g = 0;
  private F = 0;
  /** the active segment, its open file and the bytes this run wrote to it */
  private n = 0;
  private fd = -1;
  private size = 0;
  /** the size up to the last commit that was answered */
  private acked = 0;
  /** the open file of the segment that a fence or a compaction under way has made, until it is this run's own (-1: none) */
  private made = -1;
  /** whether the last new segment got its name; and its temporary name, when that is there still, its deletion held up */
  private linked = false;
  private twin: string | null = null;
  /** the link count of the open segment: 1, and 2 while its temporary name is there */
  private links = 1;
  /** what could not be deleted yet, by name, with the error: files that no recovery reads (6.5 step 1) */
  readonly left = new Map<string, unknown>();
  /** why the last compaction is to be made later; and how many were put off */
  hindered: unknown;
  private tries = 0;
  /** how many segments that the base covers are there still: one that is held up keeps those after it */
  kept = 0;
  private storeId = "";
  private by: Json | undefined;
  /** the generations that fenced the store (durable-op6.md 3.1, `stops()`) */
  private gens = new Set<number>();
  private closed = false;
  private broken: unknown = null;
  report: Report = { notices: [], quarantined: [], torn: [] };
  /** the bytes of the snapshot the log starts from, and of the segments after it (6.6: what a compaction would drop) */
  private based = 0;
  private logged = 0;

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
  program(): Json | undefined { return this.by; }
  /** the program that the newest segment names (null: none), whatever it did; undefined: there is no log. It changes nothing. Throws when another version of the format wrote the
   *  newest file, the log's or a snapshot whose log is gone: that is asked before anything is written */
  newest(): Json | null | undefined {
    this.open();
    const names = this.fs.list(), n = top(names, SEG_RE), M = top(names, BASE_RE), s = n > M ? this.segHead(n) : null;
    if (M > 0 && n <= M) this.readBase(M);
    return s ? s.program ?? null : undefined;
  }
  /** the error of the file system, or of recovery, that this engine stopped at (6.4: a panic); none while it works */
  get failure(): unknown { return this.broken; }
  /** whether this run found that it is fenced: by a later run, or since its open segment has not the name or the size that it left it with */
  get beaten(): boolean { return this.F > this.g; }
  /** the bytes of the snapshot, and those of the log after it: a host compacts when the second pass the first (6.6) */
  sizes(): { base: number; log: number } { return { base: this.based, log: this.logged }; }
  /** the instances whose last commit in the log is damaged, and may have been acknowledged (6.5 step 3, Q12) */
  quarantined(): { x: string; why: string }[] {
    return this.report.quarantined.map(({ x, file }) => ({ x, why: `its last commit in the log is damaged, and may have been acknowledged: its bytes are in ${file}, and no step is taken on it while that file is there. Without the file that commit counts as not made: before it is moved away, find out what the commit answered` }));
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
      const names = this.fs.list(), M = top(names, BASE_RE), n = top(names, SEG_RE), last = this.last(), K = top(names, TAIL_RE);
      if (this.fs.list().join() !== names.join()) continue; // (a run that is judged dead, and is not, still changes it)
      if (M > 0 && n <= M) return `${baseName(M)} is there, and ${segName(M + 1)}, which was made before it, is not`;
      if (K > 0 && K >= n) return `the side file of ${segName(K)} is there, and no segment after it is`;
      for (const [re, of] of [[STOP_RE, "STOP"], [RUN_RE, "RUN"]] as const) if (top(names, re) > last) return `${of}-${top(names, re)} is there, and the newest file of the log is of ${last ? `the run ${last}` : "no run"}`;
      return null;
    }
    throw new Error("the folder kept changing");
  }
  /** whether this run is still the store's, by the writer's check */
  current(): boolean { this.usable(); return this.F === this.g && this.guard(() => this.writerCheck()); }
  /** the version of `x` in the index */
  version(x: string): number { return this.idx.version(x); }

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
  /** counts the segments that a base of `m` covers and that are there still, of those listed before the deletions */
  private keeps(names: string[], m: number): void {
    const covered = nums(names, SEG_RE).filter((k) => k <= m), at = covered.findIndex((k) => this.left.has(segName(k)));
    this.kept = at < 0 ? 0 : covered.length - at;
  }
  /** the temporary files that were left (the segments and snapshots are listed again by each compaction) */
  private tidy(): void {
    for (const name of [...this.left.keys()]) if (TMP_RE.test(name) && this.drop(name) && name === this.twin) { this.twin = null; this.links = 1; }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // fence (durable-op6.md 4.2) and recovery (6.5, 4.4)

  /** RESTART step 2 and 3: fence the store with `h` (create the next segment exclusively, then read the log and seal
   *  every segment that has no seal), and take the index from the valid log. `fenced` when a segment of a generation
   *  not below `h` exists. Throws an EngineError when recovery must stop. */
  fence(h: number): FenceResult {
    if (this.broken || this.closed) this.usable();
    if (!Number.isSafeInteger(h) || h < 1) throw new Error(`fence: a generation must be a positive integer, not ${h}`);
    if (h <= this.F) return "fenced";
    return this.guard(() => this.making(() => this.fenceAt(h)));
  }
  /** what makes a segment, and leaves no file open when it stops: on Windows its temporary name would stay until the process ends */
  private making<T>(f: () => T): T {
    this.made = -1;
    try { return f(); } catch (e) { if (this.made >= 0 && this.made !== this.fd) try { this.fs.close(this.made); } catch { /* the error is the one that stopped it */ } throw e; }
  }

  /** the store as its log is now, before this run's fence (durable-op6.md 4.7): a recovery of a copy, whose fence and
   *  seals are in memory alone. It changes nothing in the directory, so the run that serves goes on; that run's later
   *  commits are not in what it answers. Throws where a recovery would stop, and when the log changed while it was read */
  look(): Look {
    if (this.closed || this.broken) this.usable();
    const copy = new Engine(new CopyFS(this.fs), { nonce: this.o.nonce });
    if (copy.fence(Number.MAX_SAFE_INTEGER) !== "ok") throw new Error("a look: the log changed while it was read");
    // (a snapshot gives the store's generation, and the copy's own fence is none of the store's)
    const F = Math.max(0, ...[...copy.gens].filter((g) => g < Number.MAX_SAFE_INTEGER));
    if (F) copy.idx.fence(F);
    this.by = copy.by;
    return copy.idx;
  }

  private fenceAt(h: number): FenceResult {
    const next = this.createNext(h); // the next segment, created exclusively
    if (!next) return "fenced";
    const log = this.readLog(); // R5: the log read after the next segment exists, so that the read of log-n fixes its seal (E2)
    const created = next.n, store = next.store, fd = next.fd;
    // a higher run fenced and compacted past the new segment, or created one above it: this fence is fenced
    const beaten = (G: number): FenceResult => { this.made = -1; this.fs.close(fd); this.F = Math.max(this.F, h + 1, G); return "fenced"; };
    if (log.M >= created || log.segs.some((s) => s.n > created)) return beaten(this.highestGen(log.segs));
    // the new segment holds what this run wrote, its SEG frame; no other run appends to it
    if (!log.segs.length || log.segs[log.segs.length - 1].n !== created) log.segs.push({ n: created, buf: next.bytes, ...scan(next.bytes) });
    const notices: string[] = [], torn: Report["torn"] = [];
    // the valid parts, from the last segment down: each up to the first seal naming it in the valid part of a later
    // one; a segment with no seal is sealed now, at the end of its whole frames, after its tail is classified
    const seals = new Map<number, { L: number; from: number }>();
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
        if (s.buf.length > L) notices.push(`${segName(s.n)}: ${s.buf.length - L} bytes beyond its seal (frames of a fenced run: void)`);
      } else { L = s.bad; toSeal.push(s); }
      valid.set(s.n, L);
      for (const f of s.frames) {
        if (f.end > L) break;
        const b = f.body as Record<string, number>;
        const named = f.type === FT.SEAL ? b.seg : f.type === FT.SEG && b.seal !== undefined ? s.n - 1 : 0;
        const len = f.type === FT.SEAL ? b.len : b.seal;
        const was = seals.get(named);
        if (named > 0 && (!was || was.from > s.n)) seals.set(named, { L: len, from: s.n });
      }
    }
    // the tails of the segments sealed now (6.5 step 3): damage inside the log stops recovery; a torn append is a
    // notice; a whole frame that fails its hash is copied to a side file, which quarantines its instance
    /** where the log of the run of `s` ended, when its stop record says that it ended in `s` */
    const ended = (s: Seg) => {
      const g = s.frames[0]?.type === FT.SEG ? (s.frames[0].body as unknown as SegBody).g : 0, end = g ? this.endOf(g, store) : null;
      return end?.n === s.n ? { g, size: end.size } : null;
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
      else if (t.type !== FT.COMMIT) notices.push(`${segName(s.n)} at ${s.bad}: a whole frame of type ${t.type} fails its hash; it names no instance`);
      else this.sideFile(`tail-${s.n}-${s.bad}.viz`, tail, h);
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
    const idx = new MemoryStore(), gens = new Set<number>(log.base?.gens ?? []);
    let G = Math.max(0, ...gens), stepped = 0; // (the last segment with a commit)
    if (log.base && log.base.store !== store) throw damage(`${baseName(log.M)} belongs to the store ${log.base.store}, not ${store}`);
    if (log.base) for (const b of log.base.insts) { if (b.state) idx.write(b.x, b.state); for (const r of b.records) idx.insert(b.x, r); }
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
          continue;
        }
        if (f.type === FT.COMMIT) {
          const b = f.body as unknown as { x: string; expect: number; g: number; T: Txn };
          if (b.g !== sg) throw damage(`${segName(s.n)}: a COMMIT of generation ${b.g} in a segment of generation ${sg}`);
          if (b.x !== f.x) throw damage(`${segName(s.n)}: a COMMIT names ${f.x} in its header and ${b.x} in its body`);
          if (idx.version(b.x) !== b.expect) throw new EngineError("second-writer", `${segName(s.n)} at ${f.start}: a COMMIT of ${b.x} expects version ${b.expect}, the log has ${idx.version(b.x)}`);
          try { apply(idx, b.x, b.T); } catch (e) { throw damage(`${segName(s.n)} at ${f.start}: ${(e as Error).message}`); }
          stepped = s.n;
        } else if (f.type === FT.CLOSE) notices.push(`${segName(s.n)}: a clean stop of generation ${sg}`);
        else if (f.type !== FT.SEAL) throw damage(`${segName(s.n)} at ${f.start}: a frame of type ${f.type} in a segment`);
      }
    }
    // the side files: each, classified again, quarantines its instance
    const quarantined: Report["quarantined"] = [];
    for (const name of this.fs.list().filter((n) => TAIL_RE.test(n)).sort()) {
      const t = classify(this.fs.read(name), Number(TAIL_RE.exec(name)![2]));
      if (t.kind === "acked?" && t.type === FT.COMMIT) { quarantined.push({ x: t.x, file: name }); stepped = Math.max(stepped, Number(TAIL_RE.exec(name)![1])); } // (a commit that may have been)
      else if (t.kind === "unreadable") throw new EngineError("unreadable", `${name}: its header is unreadable`);
      else notices.push(`${name}: names no instance`);
    }
    const its = log.segs.find((s) => s.n === stepped), by = its ? (its.frames[0].body as unknown as SegBody).program ?? null : log.base?.program;
    // 6.5 step 1, after the seals: the segments and bases the highest base covers, and the temporary files of lower
    // generations (a lower run that was writing one is fenced: its link fails)
    const names = this.fs.list();
    for (const k of nums(names, SEG_RE)) if (k <= log.M && !this.drop(segName(k))) break; // in increasing order (E2)
    this.keeps(names, log.M);
    for (const m of nums(names, BASE_RE)) if (m < log.M) this.drop(baseName(m));
    for (const name of names) { const t = TMP_RE.exec(name); if (t && Number(t[1]) < h) this.drop(name); }
    if (this.fd >= 0) this.fs.close(this.fd);
    this.links = this.twin ? 2 : 1;
    gens.add(h);
    const logged = log.segs.reduce((a, s) => a + s.buf.length, 0) + size - next.bytes.length;
    Object.assign(this, { idx, g: h, F: h, n: created, fd, size, acked: size, storeId: store, by, gens, based: log.base?.bytes ?? 0, logged, report: { notices, quarantined, torn } });
    return "ok";
  }

  /** the fence's creation (durable-op6.md 4.2): list the segments; if the highest has a generation not below `h`,
   *  `fenced` (null); otherwise create the next one with its SEG frame by an exclusive link, again from the listing if
   *  another run created it first (Lemma E1). The store's id is read again at every attempt: a store another run
   *  created meanwhile has its own, which this run's id must not replace. */
  private createNext(h: number): { n: number; store: string; bytes: Buffer; fd: number } | null {
    for (let attempt = 0; ; attempt++) {
      if (attempt > 64) throw new Error("fence: the segments kept changing");
      const names = this.fs.list();
      const M = top(names, BASE_RE), n = Math.max(top(names, SEG_RE), M);
      let G = 0, store = "";
      if (n > M) { const s = this.segHead(n); if (!s) continue; G = s.g; store = s.store; }
      else if (M > 0) { const b = this.readBase(M); if (!b) continue; G = Math.max(0, ...b.gens); store = b.store; }
      if (G >= h) { this.F = Math.max(this.F, G); return null; }
      if (!store) store = this.storeId || (this.o.store ?? crypto.randomBytes(16).toString("hex")); // a new store
      const body: SegBody = { g: h, nonce: this.o.nonce, store, ...this.named() };
      const fd = this.newSegment(n + 1, body, h);
      if (fd >= 0) return { n: n + 1, store, bytes: encodeFrame(FT.SEG, "", body as unknown as Json), fd };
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
      this.made = -1;
      if (fd >= 0) this.fs.close(fd);
      this.drop(tmp);
      if (codeOf(e) === "EEXIST" || codeOf(e) === "ENOENT") return -1;
      throw e;
    }
    this.linked = true;
    this.twin = this.drop(tmp) ? null : tmp;
    if (top(this.fs.list(), BASE_RE) >= k) { this.made = -1; this.fs.close(fd); return -1; } // below a base: never a segment of the log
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

  private named(): { program?: Json } { return this.o.program === undefined ? {} : { program: this.o.program }; }

  private highestGen(segs: Seg[]): number {
    const s = segs[segs.length - 1];
    return s?.frames[0]?.type === FT.SEG ? (s.frames[0].body as unknown as SegBody).g : 0;
  }

  /** a snapshot: SNAP (its segment, the store, the generations that fenced the store), then one BASE frame per
   *  instance; null if it has no name any more */
  private readBase(m: number): { bytes: number; store: string; gens: number[]; program?: Json; insts: { x: string; state: StateRecord | null; records: StoredRecord[] }[] } | null {
    let buf: Uint8Array;
    try { buf = ours(baseName(m), this.fs.read(baseName(m))); } catch (e) { if (codeOf(e) === "ENOENT" || codeOf(e) === "EPERM") return null; throw e; }
    const { frames, bad } = scan(buf);
    const head = frames[0]?.body as { M: number; store: string; gens: number[]; count: number; program?: Json } | undefined;
    if (bad !== buf.length || frames[0]?.type !== FT.SNAP || head!.M !== m || frames.length !== head!.count + 1 || frames.slice(1).some((f) => f.type !== FT.BASE))
      throw damage(`${baseName(m)} is not a whole snapshot`);
    return { bytes: buf.length, store: head!.store, gens: head!.gens, program: head!.program ?? (head!.count ? null : undefined), insts: frames.slice(1).map((f) => ({ x: f.x, ...(f.body as unknown as { state: StateRecord | null; records: StoredRecord[] }) })) };
  }

  /** the log: the highest base and every segment above it, read whole; again if a file loses its name meanwhile (a
   *  compaction of a lower run deleting what a higher base covers: a delay, durable-op6.md 4.5) */
  private readLog(): { M: number; base: ReturnType<Engine["readBase"]>; segs: Seg[] } {
    for (let attempt = 0; ; attempt++) {
      if (attempt > 64) throw new Error("recovery: the log kept changing");
      const names = this.fs.list();
      const M = top(names, BASE_RE), ns = nums(names, SEG_RE).filter((k) => k > M);
      const base = M > 0 ? this.readBase(M) : null;
      if (M > 0 && !base) continue;
      const segs: Seg[] = [];
      let lost = false;
      for (const k of ns) {
        let buf: Uint8Array;
        try { buf = ours(segName(k), this.fs.read(segName(k))); } catch (e) { if (codeOf(e) === "ENOENT" || codeOf(e) === "EPERM") { lost = true; break; } throw e; }
        segs.push({ n: k, buf, ...scan(buf) });
      }
      if (lost) continue;
      if (ns.some((k, i) => k !== M + 1 + i)) {
        if (attempt < 2) continue;
        throw damage(`the segments above ${M} are not contiguous: ${ns.join(", ")}`);
      }
      return { M, base, segs };
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // the operations (2.3, durable-op6.md 3.1)

  /** 6.4: the version check, the frame, the append, `fdatasync`, the writer's check, the index; an error at any of them once the append has begun is a panic */
  commit(x: string, expect: number, g: number, T: Txn): CommitResult {
    const no = this.refuses(x, expect, g); // step 1
    if (no) return no;
    // step 2: the frame, checked whole before a byte is written: an instance id the header carries exactly, every key
    // new, every record canonical JSON
    checkInstance(x);
    const t = takeTxn(x, T), since = this.refuses(x, expect, g); // (T is not read after this; a commit or a fence that an accessor of T made)
    if (since) return since;
    this.idx.checkNew(x, t);
    const frame = placed(this.size, frameOf(FT.COMMIT, x, commitBody(x, expect, g, this.o.nonce, t)));
    const ok = this.guard(() => {
      this.fs.append(this.fd, frame); // step 3
      this.size += frame.length; this.logged += frame.length;
      this.fs.fdatasync(this.fd); // step 4
      if (!this.writerCheck()) return false; // step 5: the frame applied if and only if the fencing run's seal covers it (E2 (b))
      // (within the panic: with the frame on the disk and an index that does not have it, the next commit would be of the same version, and the log one that no start takes)
      this.idx.apply(x, t); // step 6
      this.acked = this.size;
      this.by = this.o.program ?? null;
      return true;
    });
    return ok ? "ok" : "fenced";
  }

  /** the answer to a commit that does not stand; throws if the engine is closed or broken */
  private refuses(x: string, expect: number, g: number): CommitResult | null {
    this.usable();
    if (g < this.F) return "fenced"; // R1: a generation below the store's
    if (this.idx.version(x) !== expect || g !== this.F) return "conflict"; // the version check (SA2), with the generation
    return null;
  }

  /** durable-op6.md 4.3: the name of the next segment must not exist, then the open segment must still have a name
   *  and the size this run wrote; otherwise the run is fenced */
  private writerCheck(): boolean {
    if (this.fs.exists(segName(this.n + 1))) return this.fenced();
    const st = this.fs.fstat(this.fd);
    if (st.nlink < this.links || st.size !== this.size) return this.fenced();
    return true;
  }

  /** the open segment still has a name and the size this run wrote (the second half of the writer's check) */
  private stillNamed(): boolean {
    const st = this.fs.fstat(this.fd);
    return st.nlink >= this.links && st.size === this.size;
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
    return false;
  }

  /** a snapshot of `x` and `F` (SA4); the writer's check gives `F` (K6, durable-op6.md 4.3) */
  read(x: string): Snapshot {
    this.usable();
    if (this.F === this.g) this.guard(() => this.writerCheck());
    const D = this.idx.read(x);
    return { F: this.F, state: D.state, records: D.records };
  }

  list(): string[] { this.usable(); return this.idx.list(); }
  outbox(x: string) { return outboxOf(this.read(x)); }

  // ---------------------------------------------------------------------------------------------------------------
  // compaction (6.6, durable-op6.md 4.5)

  /** write the snapshot of the log up to the end of this segment, roll to the next one, link the snapshot as BASE, delete the
   *  segments it covers in increasing order. The two files that need room are made before anything is changed: `later`, with
   *  the log as it was and the run going on, when there is no room for one (`hindered`). `fenced` if a fence came first: the writer's check fails before the roll,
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
      let snap: Buffer, fd: number;
      this.linked = false;
      try {
        snap = this.snapshot(n);
        this.fs.create(tmp, snap);
        fd = this.newSegment(n + 1, head, this.g);
      } catch (e) {
        if (this.linked || !noRoom(e)) throw e;
        this.drop(tmp);
        this.twin = twin;
        this.hindered = e;
        this.tries++;
        return "later";
      }
      if (fd < 0) { this.drop(tmp); return this.fenced(), "fenced"; }
      if (!this.stillNamed()) { this.made = -1; this.fs.close(fd); this.drop(tmp); return this.fenced(), "fenced"; } // the roll's check, after the link
      this.syncNewSegment();
      // (the segment and its size change together, with nothing called between: this run's stop record names both, and one of the old segment's size would say that the new one was cut)
      const size = encodeFrame(FT.SEG, "", head).length, old = this.fd;
      this.fd = fd; this.n = n + 1; this.size = this.acked = size; this.links = this.twin ? 2 : 1;
      this.fs.close(old);
      try { this.fs.link(tmp, baseName(n)); }
      catch (e) {
        this.drop(tmp);
        if (codeOf(e) === "ENOENT") return this.fenced(), "fenced"; // a higher run removed the temporary file
        throw e;
      }
      this.fs.syncDir();
      this.drop(tmp);
      const names = this.fs.list();
      for (const k of nums(names, SEG_RE)) if (k <= n && !this.drop(segName(k))) break; // in increasing order (E2): one that is held up keeps those after it
      this.keeps(names, n);
      for (const m of nums(names, BASE_RE)) if (m < n) this.drop(baseName(m));
      this.based = snap.length; this.logged = this.size;
      this.hindered = undefined;
      return "ok";
    }));
  }

  private snapshot(m: number): Buffer {
    const xs = this.idx.list();
    const parts = [encodeFrame(FT.SNAP, "", { M: m, store: this.storeId, gens: [...this.gens].sort((a, b) => a - b), count: xs.length, ...(this.by ? { program: this.by } : {}) })];
    for (const x of xs) {
      const D = this.idx.read(x);
      const records = [...D.records.keys()].sort().map((k) => D.records.get(k)!);
      parts.push(encodeFrame(FT.BASE, x, { state: D.state, records } as unknown as Json));
    }
    return Buffer.concat(parts);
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
  /** writes the stop record of generation `g`, once */
  stop(g: number, notice: Json): void {
    this.open();
    if (this.g === 0 && this.another(g)) return;
    const name = `STOP-${g}`, tmp = this.tmp(name, this.g), ours = g === this.g && this.F === g;
    this.fs.create(tmp, Buffer.from(canonical({ g, nonce: this.o.nonce, notice, ...(ours ? { end: this.end(this.storeId, g, this.n, this.acked) } : {}) }), "utf8"));
    try { this.fs.link(tmp, name); } catch (e) { if (codeOf(e) !== "EEXIST") { this.drop(tmp); throw e; } }
    this.drop(tmp);
    this.fs.syncDir();
  }

  /** the notice of the stop record of `g`, if written (a stop record whose content does not parse counts as written,
   *  with no notice: the name is the record, R6). An error reading the file other than its absence is thrown: the
   *  runtime takes it as a notice and reads the record again at its next listing (OL) */
  stopRecord(g: number): Json | undefined {
    this.open();
    let bytes: Uint8Array;
    try { bytes = this.fs.read(`STOP-${g}`); } catch (e) { if (codeOf(e) === "ENOENT") return undefined; throw e; }
    try { return (JSON.parse(Buffer.from(bytes).toString("utf8")) as { notice?: Json }).notice ?? null; } catch { return null; }
  }

  /** the generations whose stop record is written, and those that fenced the store */
  stops(): { stopped: number[]; fenced: number[] } {
    this.open();
    return { stopped: nums(this.fs.list(), STOP_RE), fenced: [...this.gens].sort((a, b) => a - b) };
  }

  /** a clean stop: a CLOSE frame, unless the run is fenced */
  close(): void {
    if (this.closed || this.g === 0) { this.closed = true; return; }
    this.closed = true;
    try {
      if (!this.broken && this.F === this.g) { this.fs.append(this.fd, placed(this.size, encodeFrame(FT.CLOSE, "", { g: this.g, nonce: this.o.nonce }))); this.fs.fdatasync(this.fd); }
    } finally { this.fs.close(this.fd); }
  }
}
