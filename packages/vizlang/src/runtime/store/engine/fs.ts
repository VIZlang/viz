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
  /** `fstat` of an open file: its size and its link count (0 once its last name is removed: FS2) */
  fstat(fd: number): { size: number; nlink: number };
  close(fd: number): void;
  /** `fsync` of the directory: its entries durable. A no-op where the platform cannot (Windows, 6.8). */
  syncDir(): void;
}

/** an error of the file system, with its code */
export const fsError = (code: string, what: string): Error => Object.assign(new Error(`${code}: ${what}`), { code });
export const codeOf = (e: unknown): string | undefined => (e as { code?: string } | null)?.code;

/** The engine's file system on a real directory (`node:fs`, synchronous). */
export class RealFS implements EngineFS {
  constructor(readonly dir: string) {}
  private p(name: string): string { return path.join(this.dir, name); }
  list(): string[] { return fs.readdirSync(this.dir); }
  read(name: string): Uint8Array { return fs.readFileSync(this.p(name)); }
  exists(name: string): boolean {
    try { fs.statSync(this.p(name)); return true; } catch (e) { if (codeOf(e) === "ENOENT") return false; return true; }
  }
  create(name: string, data: Uint8Array): void {
    const fd = fs.openSync(this.p(name), "wx");
    try { writeAll(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  link(from: string, to: string): void { fs.linkSync(this.p(from), this.p(to)); }
  unlink(name: string): void { fs.unlinkSync(this.p(name)); }
  rename(from: string, to: string): void { fs.renameSync(this.p(from), this.p(to)); }
  // not the flag "a", which adds O_CREAT: a name a higher run deleted must answer ENOENT, never come back empty
  openAppend(name: string): number { return fs.openSync(this.p(name), fs.constants.O_WRONLY | fs.constants.O_APPEND); }
  append(fd: number, data: Uint8Array): void { writeAll(fd, data); }
  fdatasync(fd: number): void { fs.fdatasyncSync(fd); }
  fstat(fd: number): { size: number; nlink: number } { const s = fs.fstatSync(fd); return { size: s.size, nlink: s.nlink }; }
  close(fd: number): void { fs.closeSync(fd); }
  syncDir(): void {
    if (process.platform === "win32") return; // Node.js cannot open a directory on Windows (6.8)
    const fd = fs.openSync(this.dir, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
}

function writeAll(fd: number, data: Uint8Array): void {
  for (let off = 0; off < data.length;) off += fs.writeSync(fd, data, off, data.length - off);
}
