// An emulated file system for the gates of the storage engine (test/durable-engine.ts): one directory in memory,
// with what a crash keeps (G4) and with runs interleaved at every file operation (G8).
//
// What survives a crash (the model of docs/design/durable-proof.md 6.7, EO): a file's data and size are durable up to
// its last `fdatasync` (a file made by `create` is synced whole); the directory's entries are durable up to its last
// `syncDir`. At a crash, any subset of the directory operations since then is kept (up to a bound; beyond it, every
// prefix, and every one alone left out), and the bytes a file was given since its last `fdatasync` are kept at the
// granularity of 512-byte sectors: the file's length after the crash is its durable length or the end of any sector of
// the new bytes, and each sector below that length holds its new bytes or zeros (any subset of the sectors, up to a
// bound; beyond it, a prefix of them). The engine never writes a byte twice, so the new bytes are a suffix. A file that was
// cut (`cut`) has after a crash what it could have without the cut, whole or cut off at the end of any sector behind the
// place, or at the place itself: no sync is asked of the engine for it, and none makes it more than possible before the
// next one of that file. Such a file is never written again: an append to it is an error of the engine, and is thrown.
//
// Interleaving (G8): an actor is a deterministic function of the results of its file operations. ActorFS runs it on
// the shared directory up to a budget of operations and then stops it (PAUSE); to resume it, it runs again from the
// start with the results it already had replayed (not applied again), and continues live.
import type { EngineFS } from "../src/runtime/store/engine/index.js";

export const SECTOR = 512;
const err = (code: string, what: string) => Object.assign(new Error(`${code}: ${what}`), { code });

/** `was`: what the file had before it was cut, if that is not synced yet; null: it is */
interface Inode { data: Buffer; dur: Buffer; nlink: number; was?: Buffer | null }
type DirOp = { t: "set"; name: string; ino: number } | { t: "del"; name: string } | { t: "mv"; from: string; to: string; ino: number };

export interface OpEvent { op: string; arg: string; bytes?: Uint8Array; /** an append: the file's length after it */ end?: number }

export class Emu implements EngineFS {
  private inodes = new Map<number, Inode>();
  private dir = new Map<string, number>();
  private durDir = new Map<string, number>();
  private pend: DirOp[] = [];
  private fds = new Map<number, number>();
  private nextIno = 1;
  private nextFd = 3;
  /** the bytes that the disk has for files: an append beyond it writes what fits, and a new file is not made (`ENOSPC`) */
  room = Infinity;
  /** an older run may be alive: it writes to a file that a later one has cut, behind the seal. No crash images are made then */
  older = false;
  /** called before every operation (G4 takes its crash images there) */
  before?: (e: OpEvent) => void;
  /** called after every operation that returned */
  after?: (e: OpEvent) => void;

  private run<T>(e: OpEvent, f: () => T): T {
    this.before?.(e);
    const v = f();
    this.after?.(e);
    return v;
  }
  private ino(name: string): number { const i = this.dir.get(name); if (i === undefined) throw err("ENOENT", name); return i; }
  private node(fd: number): Inode { const i = this.fds.get(fd); if (i === undefined) throw err("EBADF", String(fd)); return this.inodes.get(i)!; }
  /** the bytes of the files that have a name, or are open */
  used(): number { const open = new Set(this.fds.values()); return [...this.inodes].reduce((a, [i, n]) => a + (n.nlink > 0 || open.has(i) ? n.data.length : 0), 0); }
  private free(): number { return this.room === Infinity ? Infinity : this.room - this.used(); }

  list(): string[] { return this.run({ op: "list", arg: "" }, () => [...this.dir.keys()].sort()); }
  read(name: string): Uint8Array { return this.run({ op: "read", arg: name }, () => Buffer.from(this.inodes.get(this.ino(name))!.data)); }
  release(): void { /* nothing is kept open */ }
  readAt(name: string, off: number, len: number): Uint8Array { return this.run({ op: "readAt", arg: name }, () => Buffer.from(this.inodes.get(this.ino(name))!.data.subarray(off, off + len))); }
  exists(name: string): boolean { return this.run({ op: "exists", arg: name }, () => this.dir.has(name)); }
  create(name: string, data: Uint8Array): void {
    this.run({ op: "create", arg: name, bytes: data }, () => {
      if (this.dir.has(name)) throw err("EEXIST", name);
      if (data.length > this.free()) throw err("ENOSPC", name);
      const i = this.nextIno++, b = Buffer.from(data);
      this.inodes.set(i, { data: b, dur: Buffer.from(b), nlink: 1 });
      this.dir.set(name, i); this.pend.push({ t: "set", name, ino: i });
    });
  }
  link(from: string, to: string): void {
    this.run({ op: "link", arg: `${from} ${to}` }, () => {
      const i = this.ino(from);
      if (this.dir.has(to)) throw err("EEXIST", to);
      this.dir.set(to, i); this.inodes.get(i)!.nlink++; this.pend.push({ t: "set", name: to, ino: i });
    });
  }
  unlink(name: string): void {
    this.run({ op: "unlink", arg: name }, () => {
      const i = this.ino(name);
      this.dir.delete(name); this.inodes.get(i)!.nlink--; this.pend.push({ t: "del", name });
    });
  }
  rename(from: string, to: string): void {
    this.run({ op: "rename", arg: `${from} ${to}` }, () => {
      const i = this.ino(from), j = this.dir.get(to);
      if (j !== undefined) this.inodes.get(j)!.nlink--;
      this.dir.delete(from); this.dir.set(to, i); this.pend.push({ t: "mv", from, to, ino: i });
    });
  }
  openAppend(name: string): number {
    return this.run({ op: "open", arg: name }, () => { const i = this.ino(name), fd = this.nextFd++; this.fds.set(fd, i); return fd; });
  }
  append(fd: number, data: Uint8Array): void {
    const e: OpEvent = { op: "append", arg: String(fd), bytes: data };
    this.run(e, () => {
      const n = this.node(fd), fits = Math.min(data.length, Math.max(0, this.free()));
      if (n.was !== undefined) { if (!this.older) throw new Error("a file that was cut is written again"); n.was = undefined; }
      n.data = Buffer.concat([n.data, Buffer.from(data.subarray(0, fits))]); e.end = n.data.length;
      if (fits < data.length) throw err("ENOSPC", String(fd));
    });
  }
  fdatasync(fd: number): void { this.run({ op: "fdatasync", arg: String(fd) }, () => { const n = this.node(fd); n.dur = Buffer.from(n.data); if (n.was) n.was = null; }); }
  cut(name: string, len: number): void {
    this.run({ op: "cut", arg: `${name} ${len}` }, () => {
      const n = this.inodes.get(this.ino(name))!;
      if (n.data.length > len) { n.was ??= n.data; n.data = Buffer.from(n.data.subarray(0, len)); }
    });
  }
  fstat(fd: number): { size: number; nlink: number } { return this.run({ op: "fstat", arg: String(fd) }, () => { const n = this.node(fd); return { size: n.data.length, nlink: n.nlink }; }); }
  close(fd: number): void { this.run({ op: "close", arg: String(fd) }, () => { this.node(fd); this.fds.delete(fd); }); }
  syncDir(): void { this.run({ op: "syncDir", arg: "" }, () => { this.durDir = new Map(this.dir); this.pend = []; }); }

  /** a copy (for the branches of an exploration) */
  clone(): Emu {
    const e = new Emu();
    for (const [i, n] of this.inodes) e.inodes.set(i, { data: Buffer.from(n.data), dur: Buffer.from(n.dur), nlink: n.nlink, ...(n.was !== undefined && { was: n.was }) });
    e.dir = new Map(this.dir); e.durDir = new Map(this.durDir); e.pend = [...this.pend]; e.fds = new Map(this.fds);
    e.nextIno = this.nextIno; e.nextFd = this.nextFd; e.room = this.room; e.older = this.older;
    return e;
  }
  /** the names and contents, for memoization */
  fingerprint(): string {
    return [...this.dir].sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, i]) => `${n}=${this.inodes.get(i)!.data.toString("base64")}`).join(";")
      + `|${[...this.fds].map(([f, i]) => `${f}:${i}:${this.inodes.get(i)!.nlink}`).join(",")}`;
  }
  /** the current content of a name (for the gates' damage) */
  bytes(name: string): Buffer { return Buffer.from(this.inodes.get(this.ino(name))!.data); }
  /** the system has put all that it held on the disk, as it does in time without a sync */
  flush(): void { for (const n of this.inodes.values()) { n.dur = Buffer.from(n.data); if (n.was) n.was = null; } this.durDir = new Map(this.dir); this.pend = []; }

  /** replaces a file's content and makes it durable, as a disk that damaged it after its `fsync` (the damage of G4) */
  damage(name: string, data: Buffer): void { const n = this.inodes.get(this.ino(name))!; n.data = Buffer.from(data); n.dur = Buffer.from(data); }

  /** the directories and files a crash can leave now, each as a fresh file system with everything durable; `torn`
   *  when a file kept part of its unsynced bytes, not none or all of them. `max` caps the number, keeping the first
   *  (nothing unsynced kept) and the last (everything kept) and a stride of the rest. */
  images(o: { dirBound: number; sectorBound: number; max: number }): { fs: Emu; torn: boolean }[] {
    // the subsets of the directory operations
    const k = this.pend.length, subsets: boolean[][] = [];
    if (k <= o.dirBound) for (let m = 0; m < 1 << k; m++) subsets.push([...Array(k)].map((_, i) => !!(m & (1 << i))));
    else {
      for (let p = 0; p <= k; p++) subsets.push([...Array(k)].map((_, i) => i < p));
      for (let q = 0; q < k; q++) subsets.push([...Array(k)].map((_, i) => i !== q));
    }
    // the variants of each file with unsynced bytes
    const variants = new Map<number, { data: Buffer; torn: boolean }[]>();
    for (const [i, n] of this.inodes) if (n.was || !n.data.equals(n.dur)) variants.set(i, fileVariants(n, o.sectorBound));
    const out: { fs: Emu; torn: boolean }[] = [];
    const seen = new Set<string>();
    for (const keep of subsets) {
      const dir = new Map(this.durDir);
      this.pend.forEach((d, i) => {
        if (!keep[i]) return;
        if (d.t === "set") dir.set(d.name, d.ino);
        else if (d.t === "del") dir.delete(d.name);
        else { dir.delete(d.from); dir.set(d.to, d.ino); }
      });
      const used = [...new Set(dir.values())].filter((i) => variants.has(i)).sort((a, b) => a - b);
      // the product of the variants of the files it names
      let combos: { pick: Map<number, { data: Buffer; torn: boolean }> }[] = [{ pick: new Map() }];
      for (const i of used) combos = combos.flatMap((c) => variants.get(i)!.map((v) => ({ pick: new Map([...c.pick, [i, v]]) })));
      for (const c of combos) {
        const e = new Emu();
        let torn = false;
        for (const [name, i] of dir) {
          if (!e.inodes.has(i)) {
            const v = c.pick.get(i), data = v ? v.data : this.inodes.get(i)!.dur;
            torn ||= v?.torn ?? false;
            e.inodes.set(i, { data: Buffer.from(data), dur: Buffer.from(data), nlink: 0 });
          }
          e.inodes.get(i)!.nlink++; e.dir.set(name, i);
        }
        e.durDir = new Map(e.dir); e.nextIno = this.nextIno; e.nextFd = this.nextFd;
        const key = e.fingerprint();
        if (seen.has(key)) continue;
        seen.add(key); out.push({ fs: e, torn });
      }
    }
    if (out.length <= o.max) return out;
    const picked = [out[0]], stride = (out.length - 1) / (o.max - 1);
    for (let m = 1; m < o.max - 1; m++) picked.push(out[Math.round(m * stride)]);
    picked.push(out[out.length - 1]);
    return picked;
  }
}

/** what a crash can leave of a file whose last bytes are not synced */
function fileVariants(n: Inode, sectorBound: number): { data: Buffer; torn: boolean }[] {
  if (n.was) {
    const out = new Map<string, Buffer>(), cut = n.data.length;
    for (const { data } of fileVariants({ data: n.was, dur: n.dur, nlink: n.nlink }, sectorBound)) {
      // (one that ends at a sector behind what was durable is there already, as that of an append which came so far)
      const ends = [cut, data.length];
      if (data.length === n.dur.length) for (let s = (Math.floor(cut / SECTOR) + 1) * SECTOR; s < data.length; s += SECTOR) ends.push(s);
      for (const end of ends) if (end >= cut) { const b = Buffer.from(data.subarray(0, end)); out.set(b.toString("base64"), b); }
    }
    return [...out.values()].map((data) => ({ data, torn: !data.equals(n.dur) && !data.equals(n.data) }));
  }
  const d0 = n.dur.length, d1 = n.data.length;
  if (d1 < d0 || !n.data.subarray(0, d0).equals(n.dur)) throw new Error("the emulated file system models appends only");
  const sectors: [number, number][] = [];
  for (let s = Math.floor(d0 / SECTOR) * SECTOR; s < d1; s += SECTOR) sectors.push([Math.max(s, d0), Math.min(s + SECTOR, d1)]);
  const out = new Map<string, { data: Buffer; torn: boolean }>();
  const add = (data: Buffer) => { const key = data.toString("base64"); if (!out.has(key)) out.set(key, { data, torn: !data.equals(n.dur) && !data.equals(n.data) }); };
  // each length: the durable one, or the end of a sector of the new bytes
  for (let z = 0; z <= sectors.length; z++) {
    const len = z === 0 ? d0 : sectors[z - 1][1], within = sectors.slice(0, z);
    const masks: boolean[][] = [];
    if (within.length <= sectorBound) for (let m = 0; m < 1 << within.length; m++) masks.push(within.map((_, i) => !!(m & (1 << i))));
    else for (let p = 0; p <= within.length; p++) masks.push(within.map((_, i) => i < p));
    for (const mask of masks) {
      const b = Buffer.alloc(len);
      n.dur.copy(b, 0);
      within.forEach(([s, e], i) => { if (mask[i]) n.data.copy(b, s, s, e); });
      add(b);
    }
  }
  return [...out.values()];
}

// ---------------------------------------------------------------------------------------------------------------
// interleaving

export const PAUSE = Symbol("pause");
/** an operation an actor made: what it was, its result or error, and its index in the global order */
export interface Rec { desc: string; val?: unknown; code?: string; at: number }
/** the global order of the live operations of every actor */
export interface Entry { actor: string; desc: string; bytes?: Uint8Array }

/** an actor's view of the shared file system: its first operations replayed from `hist`, then at most `budget` live */
export class ActorFS implements EngineFS {
  k = 0;
  constructor(private emu: Emu, private actor: string, readonly hist: Rec[], private budget: number, private log: Entry[]) {}
  private op<T>(desc: string, f: () => T, bytes?: Uint8Array): T {
    const i = this.k++;
    if (i < this.hist.length) {
      const r = this.hist[i];
      if (r.desc !== desc) throw new Error(`a replay that differs: ${this.actor} op ${i} was ${r.desc}, now ${desc}`);
      if (r.code) throw err(r.code, desc);
      return r.val as T;
    }
    if (this.budget <= 0) throw PAUSE;
    this.budget--;
    const at = this.log.length;
    this.log.push({ actor: this.actor, desc, bytes });
    try { const v = f(); this.hist.push({ desc, val: v, at }); return v; }
    catch (e) { const code = (e as { code?: string }).code; if (!code) throw e; this.hist.push({ desc, code, at }); throw e; }
  }
  list() { return this.op("list", () => this.emu.list()); }
  read(name: string) { return this.op(`read ${name}`, () => this.emu.read(name)); }
  release() { /* nothing is kept open */ }
  readAt(name: string, off: number, len: number) { return this.op(`readAt ${name} ${off} ${len}`, () => this.emu.readAt(name, off, len)); }
  exists(name: string) { return this.op(`exists ${name}`, () => this.emu.exists(name)); }
  create(name: string, data: Uint8Array) { return this.op(`create ${name}`, () => this.emu.create(name, data)); }
  link(from: string, to: string) { return this.op(`link ${from} ${to}`, () => this.emu.link(from, to)); }
  unlink(name: string) { return this.op(`unlink ${name}`, () => this.emu.unlink(name)); }
  rename(from: string, to: string) { return this.op(`rename ${from} ${to}`, () => this.emu.rename(from, to)); }
  openAppend(name: string) { return this.op(`open ${name}`, () => this.emu.openAppend(name)); }
  append(fd: number, data: Uint8Array) { return this.op(`append ${fd}`, () => this.emu.append(fd, data), data); }
  fdatasync(fd: number) { return this.op(`fdatasync ${fd}`, () => this.emu.fdatasync(fd)); }
  cut(name: string, len: number) { return this.op(`cut ${name} ${len}`, () => this.emu.cut(name, len)); }
  fstat(fd: number) { return this.op(`fstat ${fd}`, () => this.emu.fstat(fd)); }
  close(fd: number) { return this.op(`close ${fd}`, () => this.emu.close(fd)); }
  syncDir() { return this.op("syncDir", () => this.emu.syncDir()); }
}

export type Outcome<T> = { status: "paused" } | { status: "done"; value: T } | { status: "error"; error: unknown };
/** runs `actor` on `emu` with `hist` replayed and at most `budget` live operations */
export function step<T>(emu: Emu, name: string, actor: (fs: ActorFS) => T, hist: Rec[], budget: number, log: Entry[]): Outcome<T> {
  const fs = new ActorFS(emu, name, hist, budget, log);
  try { return { status: "done", value: actor(fs) }; }
  catch (e) { return e === PAUSE ? { status: "paused" } : { status: "error", error: e }; }
}
