// The file-system operations the engine uses (docs/design/durable-proof.md 6.2 to 6.6, section 7, and
// docs/design/durable-op6.md section 4), on one directory, by file name. The engine does every file operation through
// this interface, so the same code runs on the real file system (RealFS, below) and on an emulated one (the gates of
// test/durable-engine.ts, which crash it at every operation and interleave several runs on it).
import fs from "node:fs";
import path from "node:path";

export interface EngineFS {
  /** the names in the directory */
  list(): string[];
  /** the whole content of a file; an error with code `ENOENT` if it has no such name */
  read(name: string): Uint8Array;
  /** `len` bytes of a file from `off` on, fewer where it ends before; an error with code `ENOENT` if it has no such name */
  readAt(name: string, off: number, len: number): Uint8Array;
  /** lets go what `readAt` keeps open */
  release(): void;
  /** `stat` of a name: whether it exists. Any error but `ENOENT` counts as existing (the safe side of the writer's
   *  check: on Windows a name deleted while a process holds the file open answers `EPERM` until it is closed). */
  exists(name: string): boolean;
  /** a new file made whole: created exclusively (`wx`), every byte written, `fsync`ed and closed; `EEXIST` if the name
   *  exists. Its directory entry is durable only after `syncDir`. Used for temporary files only. */
  create(name: string, data: Uint8Array): void;
  /** a second name for an existing file (`link`); `EEXIST` if `to` exists, `ENOENT` if `from` does not */
  link(from: string, to: string): void;
  /** removes a name; `ENOENT` if it does not exist */
  unlink(name: string): void;
  /** `rename`. The engine never renames: it is here so that the gates can run the first draft's takeover of the lock
   *  by rename (section 7), a mutation of G6. */
  rename(from: string, to: string): void;
  /** opens an existing file to append to it (`O_WRONLY | O_APPEND`, never `O_CREAT`); `ENOENT` if it has no such name */
  openAppend(name: string): number;
  /** appends every byte (`writeSync` until done) */
  append(fd: number, data: Uint8Array): void;
  /** `fdatasync`: the file's data and size durable */
  fdatasync(fd: number): void;
  /** Cuts a file off after `len` bytes, where it is longer: what is before that stays as it is. Nothing is promised of when it is durable, and a file that was cut is never written again (docs/design/log-store.md 6). `ENOENT` if it has no such name */
  cut(name: string, len: number): void;
  /** `fstat` of an open file: its size and its link count (0 once its last name is removed: FS2) */
  fstat(fd: number): { size: number; nlink: number };
  close(fd: number): void;
  /** `fsync` of the directory: its entries durable. A no-op where the platform cannot (Windows, 6.8). */
  syncDir(): void;
}

/** how many files `readAt` keeps open */
const READING = 8;
/** an error of the file system, with its code */
export const fsError = (code: string, what: string): Error => Object.assign(new Error(`${code}: ${what}`), { code });
export const codeOf = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;
/** a deletion that another program holds up: on Windows, one that has the file open and does not share its deletion */
export const heldUp = (e: unknown): boolean => ["EBUSY", "EACCES"].includes(codeOf(e) ?? "");
/** no room for a file, or no more files that may be open: what a file of its own may meet, the others being as they were */
export const noRoom = (e: unknown): boolean => ["ENOSPC", "EDQUOT", "EFBIG", "EMFILE", "ENFILE"].includes(codeOf(e) ?? "");

/** The engine's file system on a real directory (`node:fs`, synchronous). */
export class RealFS implements EngineFS {
  /** the files that `readAt` read last, open still: on some systems it costs a hundred times as much to open one as to read a record of it */
  private reading = new Map<string, number>();
  constructor(readonly dir: string) {}
  protected p(name: string): string { return path.join(this.dir, name); }
  list(): string[] { return fs.readdirSync(this.dir); }
  // (in parts: `readFileSync` refuses a file of 2 GiB, and a snapshot that no start can read would be a store lost)
  read(name: string): Uint8Array {
    const fd = fs.openSync(this.p(name), "r");
    try {
      const all = Buffer.allocUnsafe(fs.fstatSync(fd).size);
      let off = 0;
      for (let n = 1; n > 0 && off < all.length; off += n) n = fs.readSync(fd, all, off, Math.min(PART, all.length - off), off);
      return all.subarray(0, off);
    } finally { fs.closeSync(fd); }
  }
  readAt(name: string, off: number, len: number): Uint8Array {
    const all = Buffer.allocUnsafe(len), had = this.reading.get(name), fd = had ?? fs.openSync(this.p(name), "r");
    if (had !== undefined) this.reading.delete(name);
    try { this.reading.set(name, fd); } catch (e) { fs.closeSync(fd); throw e; }
    if (this.reading.size > READING) this.letGo(this.reading.keys().next().value!);
    let n = 0;
    try { for (let m = 1; m > 0 && n < len; n += m) m = fs.readSync(fd, all, n, len - n, off + n); } catch (e) { this.letGo(name); throw e; }
    return all.subarray(0, n);
  }
  private letGo(name: string): void {
    const fd = this.reading.get(name);
    if (this.reading.delete(name)) fs.closeSync(fd!);
  }
  release(): void {
    let first: unknown;
    for (const name of [...this.reading.keys()]) try { this.letGo(name); } catch (e) { first ??= e; }
    if (first !== undefined) throw first;
  }
  exists(name: string): boolean {
    try { fs.statSync(this.p(name)); return true; } catch (e) { if (codeOf(e) === "ENOENT") return false; return true; }
  }
  create(name: string, data: Uint8Array): void {
    const fd = fs.openSync(this.p(name), "wx");
    let made = false;
    try { writeAll(fd, data); fs.fsyncSync(fd); made = true; } finally {
      fs.closeSync(fd);
      // (a part of a file would keep the room that it did not find; the name is this call's own, which made it)
      if (!made) try { fs.unlinkSync(this.p(name)); } catch { /* the first error is the one to tell */ }
    }
  }
  link(from: string, to: string): void { fs.linkSync(this.p(from), this.p(to)); }
  // (on Windows a name stays until nobody has its file open)
  unlink(name: string): void { this.letGo(name); fs.unlinkSync(this.p(name)); }
  rename(from: string, to: string): void { fs.renameSync(this.p(from), this.p(to)); }
  // not the flag "a", which adds O_CREAT: a name a higher run deleted must answer ENOENT, never come back empty
  openAppend(name: string): number { return fs.openSync(this.p(name), fs.constants.O_WRONLY | fs.constants.O_APPEND); }
  append(fd: number, data: Uint8Array): void { writeAll(fd, data); }
  fdatasync(fd: number): void { fs.fdatasyncSync(fd); }
  fstat(fd: number): { size: number; nlink: number } { const s = fs.fstatSync(fd); return { size: s.size, nlink: s.nlink }; }
  close(fd: number): void { fs.closeSync(fd); }
  // (by a file of its own: on Windows one that is open to append may not be cut)
  cut(name: string, len: number): void {
    const fd = fs.openSync(this.p(name), "r+");
    try { if (fs.fstatSync(fd).size > len) fs.ftruncateSync(fd, len); } finally { fs.closeSync(fd); }
  }
  syncDir(): void {
    if (process.platform === "win32") return; // Node.js cannot open a directory on Windows (6.8)
    const fd = fs.openSync(this.dir, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
}

/** A copy of a directory, in memory, for a look (durable-op6.md 4.7): what it does not have it reads from the directory,
 *  and what is written or linked in it is in the copy alone. The directory's files are read when they are
 *  asked for, so it is as another run's recovery sees it, with the runs that write to it. */
export class CopyFS implements EngineFS {
  private own = new Map<string, { data: Uint8Array }>();
  private fds: ({ data: Uint8Array } | null)[] = [];
  /** the names in the directory when it was listed first */
  private first: string[] | undefined;
  constructor(private readonly of: EngineFS) {}
  list(): string[] { const names = this.of.list(); this.first ??= names; return [...new Set([...names, ...this.own.keys()])]; }
  read(name: string): Uint8Array { return this.own.get(name)?.data ?? this.of.read(name); }
  /** whether a file was made or deleted in the directory since it was listed first, of those that `which` names */
  moved(which: RegExp): boolean { const its = (names: string[]): string => names.filter((n) => which.test(n)).sort().join(); return its(this.first ?? []) !== its(this.of.list()); }
  readAt(name: string, off: number, len: number): Uint8Array { const own = this.own.get(name); return own ? own.data.subarray(off, off + len) : this.of.readAt(name, off, len); }
  release(): void { this.of.release(); }
  exists(name: string): boolean { return this.own.has(name) || this.of.exists(name); }
  create(name: string, data: Uint8Array): void { this.own.set(name, { data }); } // (a temporary file, by the nonce no other's)
  link(from: string, to: string): void {
    if (this.exists(to)) throw fsError("EEXIST", to);
    this.own.set(to, this.own.get(from) ?? { data: this.of.read(from) }); // (of the directory only a segment that lacks its second name: log-store.md 5)
  }
  unlink(name: string): void { this.own.delete(name); } // (a file of the directory stays: a fence deletes only what it no longer reads)
  rename(): void { throw new Error("a copy renames nothing"); }
  /** (a file of the directory is opened to be made durable, never to be written: a fence appends to its own segment) */
  openAppend(name: string): number {
    if (!this.exists(name)) throw fsError("ENOENT", name);
    return this.fds.push(this.own.get(name) ?? null) - 1;
  }
  append(fd: number, data: Uint8Array): void {
    const f = this.fds[fd];
    if (!f) throw new Error("a copy appends to no file of the directory");
    f.data = Buffer.concat([f.data, data]);
  }
  fdatasync(): void { /* nothing to make durable */ }
  fstat(fd: number): { size: number; nlink: number } { return { size: this.fds[fd]?.data.length ?? 0, nlink: 1 }; }
  close(): void { /* no file is open */ }
  cut(): void { throw new Error("a copy makes no room"); }
  syncDir(): void { /* nothing to make durable */ }
}

/** the most bytes of one read or write: Node takes less than 2^31 */
const PART = 2 ** 30;
function writeAll(fd: number, data: Uint8Array): void {
  for (let off = 0; off < data.length;) off += fs.writeSync(fd, data, off, Math.min(PART, data.length - off));
}
