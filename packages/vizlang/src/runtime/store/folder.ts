// A store in a folder, for a host of the package (docs/design/durable-folder.md): all that a run on VIZ's engine owes its files, in one
// place, so that no host does a part of it: the lock before the engine, the generation from the lock, a nonce of its own, the program
// that the folder is of, compaction, and the end in its order (the stop record, the engine, the lock). `serveDurable({ folder })` of
// ../http.ts is the user of `openFolder`, for a service of one component. `openComponents` is the same for several components that are served
// by one process, with the logs that they share (docs/design/log-store.md, section 7). The package exports nothing of this module.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { RuntimeErr as RuntimeError } from "../../check/impl.js";
import type { RuntimeCode } from "../../codes/index.js";
import { VERSION } from "../../version.js";
import type { Generated } from "../index.js";
import { ownError, say } from "../hooks.js";
import { differs, formOf, type Form } from "./form.js";
import { plain } from "./plain.js";
import { sha256, type Json } from "./canonical.js";
import { CLEAN_STOP, REFUSED, newNonce, type CommitResult, type FenceResult, type LogTxn, type Look, type Position, type Store, type Txn } from "./types.js";
import { Engine, EngineError, FORMAT, LogChanged, RealFS, SIZES, View, acquire, bodyName, codeOf, heldUp, ownerOf, release, segName, unlinkQuiet, type Acquired, type EngineFS, type EngineOptions, type Owner } from "./engine/index.js";

/** A log is compacted once it has more than this, and more than its snapshot (6.6), in the next turn of the event loop: made in time, the folder holds about three times
 *  what is alive, and twice this (what comes before that turn is not limited: durable-folder.md, section 4). `full`: the same while the disk is full, when what has left the logs is the room that there can be. `again`: the least wait, in ms, between two tries
 *  to make up for a file that something else deleted. A test sets it */
export const COMPACT = { floor: 16 * 2 ** 20, full: SIZES.least, again: 1000 };
/** In ms: a reading of all the files, or a writing of them anew, that takes longer is told to the host of a store with logs, with how many records these have (log-store.md, section 9). A test sets it */
export const PAUSE = { ms: 1000 };

/** Why a run on a folder ended by itself: a later run took the folder (or a peer refused this one's generation), or it could not go on: the disk, an error of the runtime's own, files that something else deleted, a folder that was moved */
export interface Ending { why: "fenced" | "failed"; error: Error }
/** The host stopped the run (`service.runtime.stop()`), which has nothing more to do */
export interface Stopped { why: "closed"; error?: undefined }
export interface OpenFolder {
  readonly store: Store;
  readonly generation: number;
  /** what the host is told at the start: a new store */
  readonly notices: readonly string[];
  /** resolves if the run ends and nobody closed it */
  readonly over: Promise<Ending | Stopped>;
  /** how the run has ended, if it has by now, as the host closes it (`Watched.settle`): `over` tells it in a later turn */
  ending(): Ending | Stopped | undefined;
  /** a start that failed: the run hands nothing more, so its stop record is written (R6), then as `close` */
  abandon(why: string): void;
  /** the engine closed, then the lock released; the errors of either, once both were tried */
  close(): unknown[];
  /** the error of a start that failed, by its code, when it is one of the folder */
  refusal(e: unknown): unknown;
}
/** The same of a folder that is served for several components. Each has its own instances, program and stop; the generation, the logs, the clock and the end of the run are of all */
export interface OpenComponents extends Omit<OpenFolder, "store"> {
  /** the store as one of the components that were given has it */
  view(component: string): Store;
  /** The fence of the run, for all the components that were given, made by the host before the first of them begins: it can read and change the logs then, and each component begins as if it
   *  were the first. It asks for the programs before it writes anything. Without it the first one that begins fences the store. A start that is given up after it has `abandon`, which writes the
   *  stop record: `close` alone writes none while a component that was given has not stopped */
  fence(): FenceResult;
  /** the components that the folder has, the first one first, also those that were not given */
  readonly components: readonly string[];
  /** what this start made, by the word of its host (`create`): the store itself, and the components that it did not have */
  readonly made: { readonly folder: boolean; readonly components: readonly string[] };
}

const refused = (code: RuntimeCode, folder: string, text: string, values: Record<string, unknown> = {}): RuntimeError =>
  new RuntimeError(plain(`the folder ${JSON.stringify(folder)} ${text}`), undefined, { code, values: { folder, ...values } });
const unusable = (folder: string, why: string): RuntimeError => refused("runtime.store_unusable", folder, `cannot hold a store: ${why}`, { why });
const damaged = (folder: string, why: string): RuntimeError =>
  refused("runtime.store_damaged", folder, `holds a damaged store, and nothing is run: ${why}. What is there is kept as it is: keep this folder, whatever is done next. A copy of the whole folder that was made before can be served in its place, and it lacks each step that was answered after it was made`, { why });
/** There is none, and none is begun but by the host's word (`create`): a service that has run would begin anew, and take again what it has answered */
const missing = (folder: string, files?: EngineFS): RuntimeError => {
  let what = "does not exist";
  if (files) {
    const locks = files.list().some((n) => n.startsWith("LOCK-"));
    what = `holds no store${locks ? " (it has a lock file, and no other of a run: a first start that ended before it had made a store leaves that, and so does a store whose files were deleted)" : ""}`;
  }
  return refused("runtime.store_missing", folder, `${what}. Nothing is run, and no store is begun. If this service has run before, its state is elsewhere, and is to be found before anything else: the path may be wrong (a relative one is of the working folder of the process), or a volume is not mounted. If the service is new, give create: true, for its first start alone`);
};
/** another version of vizlang wrote it, in a form that this one does not know: no damage, and nothing for this version to write to */
const ofFormat = (folder: string, stored: string, known: string): RuntimeError =>
  refused("runtime.store_format", folder, `holds a store that a later version of vizlang wrote: its files are of the format ${stored}, and this version knows ${known}. Nothing is run, and no file of it was changed: run it with that version. An older copy of the folder lacks each step that was answered after it was made`, { stored, known });
/** the folder has logs, or several components, and their first one cannot be served as if it were alone */
const shared = (folder: string, has: readonly string[]): RuntimeError =>
  refused("runtime.store_shared", folder, `is of ${has.length > 1 ? `several components (${has.join(", ")})` : `the component ${has[0]} and its logs`}, since serveFolder has opened it, and serveDurable serves a folder of one component alone. Nothing is run, and no file of it was changed: serve it with serveFolder`, { components: has.join(", ") });
const lacks = (folder: string, component: string, has: readonly string[]): RuntimeError =>
  refused("runtime.component_missing", folder, `has no component ${component}; it has ${has.join(", ")}. If it is new, give create: true, for this start alone`, { component });
/** what the engine refuses a store for */
const broken = (folder: string, e: EngineError): RuntimeError => (e.kind === "format" ? ofFormat(folder, e.format!, FORMAT) : damaged(folder, e.message));
/** a lock file is of no step: the store without it is whole, and its log has the generation */
const unlocked = (folder: string, name: string): RuntimeError => {
  const why = `its lock file ${name} cannot be read, which says nothing of the state: if no process serves this folder, delete ${name}, and no other file, and start again`;
  return refused("runtime.store_damaged", folder, `is not served: ${why}`, { why });
};
/** an error of the disk is no reason to make room among these files */
/** `kb`: the room that a start needs at the most, whatever the disk has (`LEAST`) */
const ofDisk = (folder: string, e: unknown, kb: number): RuntimeError => unusable(folder, `${say(e)}. ${["ENOSPC", "EDQUOT"].includes(codeOf(e) ?? "") ? `A start needs about ${kb} KB of room on the disk. ` : ""}If it holds one, that is as it was: delete nothing in it`);
/** in KB: what a start writes beside the records of its programs, which are in it twice at the most: its lock, its first file, its marks and the time, each in blocks of a file system */
const LEAST = 64;
const inUse = (folder: string, why: string, values: Record<string, unknown> = {}): RuntimeError =>
  refused("runtime.store_in_use", folder, `is in use: ${why}. One process serves a folder at a time`, values);
const moved = (folder: string): RuntimeError =>
  refused("runtime.store_moved", folder, "is not where it was when this run started: it was moved, replaced or deleted. Its state is in the files of the folder that was there; nothing was written to another. Start again on that folder, where it is now: another one at this path has another state, or none");

// ---------------------------------------------------------------------------------------------------------------------
// The folder by its identity: a path may come to name another folder while the service runs

/** what a host still holds of a service that has ended is asked for: the folder may be another run's now */
const ended = (folder: string): Error => new Error(plain(`the service on the folder ${JSON.stringify(folder)} has ended, and nothing of the folder is read or written by it any more: this is to be asked of the service that runs there now`));
const idOf = (at: string): string => { const s = fs.statSync(at, { bigint: true }); return `${s.dev}:${s.ino}`; };
/** The files of the folder that `real` (a path without links) names now, and of no other. Before an operation that changes a name, and
 *  after one that reads, `real` must name it still; if not, the run ends. On Linux each name is moreover looked up in the folder itself,
 *  held open, wherever it is moved. On Windows a folder with an open file in it cannot be moved. Elsewhere the time between the check and its
 *  operation is left (durable-folder.md, section 3). `error`: what is thrown once it is another; every error thrown here is `mine` */
export class HeldFolder extends RealFS {
  private readonly thrown = new WeakSet<object>();
  private gone = false;
  /** given back (`shut`): on Linux the number by which the names are looked up may be that of another folder now */
  private over = false;
  /** the error of a folder that was seen to be another, whoever caught it */
  lost: Error | undefined;
  private constructor(at: string, private readonly real: string, private readonly fd: number, private readonly id: string, private readonly error: () => Error) { super(at); }
  static open(real: string, error: () => Error): HeldFolder {
    // (an open folder keeps its number from being given to another)
    const fd = process.platform === "win32" ? -1 : fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    try {
      const id = idOf(real), own = `/proc/self/fd/${fd}`;
      let at = real;
      if (process.platform === "linux") try { if (idOf(own) === id) at = own; } catch { /* no /proc */ }
      return new HeldFolder(at, real, fd, id, error);
    } catch (e) { if (fd >= 0) fs.closeSync(fd); throw e; }
  }
  /** whether `e`, or an error that it was thrown for, is one of these files */
  mine(e: unknown): unknown {
    for (let x = e, k = 0; k < 8 && typeof x === "object" && x !== null; x = (x as { cause?: unknown }).cause, k++) if (this.thrown.has(x)) return x;
    return undefined;
  }
  private same(): void {
    // (told once; the names that are looked up in the folder itself are its own wherever it is, so the run ends as any other)
    if (this.gone && this.dir !== this.real) return;
    try { if (idOf(this.real) === this.id) return; } catch (e) { if (codeOf(e) !== "ENOENT" && codeOf(e) !== "ENOTDIR") throw e; }
    this.gone = true;
    throw (this.lost ??= this.error());
  }
  private told<T>(f: () => T): T { if (this.over) throw ended(this.real); try { return f(); } catch (e) { if (typeof e === "object" && e !== null) this.thrown.add(e); throw e; } }
  private change<T>(f: () => T): T { return this.told(() => { this.same(); return f(); }); }
  /** (an error is an answer too: that a name is not there may be said of another folder) */
  private ask<T>(f: () => T): T { return this.told(() => { let v: T; try { v = f(); } catch (e) { this.same(); throw e; } this.same(); return v; }); }
  override list() { return this.ask(() => super.list()); }
  override read(name: string) { return this.ask(() => super.read(name)); }
  override readAt(name: string, off: number, len: number) { return this.ask(() => super.readAt(name, off, len)); }
  /** (a name that cannot be asked for by an error of the disk says nothing: the run ends for that, and not as if a later run were there) */
  override exists(name: string) {
    return this.ask(() => { try { fs.statSync(this.p(name)); return true; } catch (e) { if (codeOf(e) === "ENOENT") return false; if (heldUp(e) || codeOf(e) === "EPERM") return true; throw e; } });
  }
  override create(name: string, data: Uint8Array) { this.change(() => { super.create(name, data); }); }
  override link(from: string, to: string) { this.change(() => { super.link(from, to); }); }
  override unlink(name: string) { this.change(() => { super.unlink(name); }); }
  override openAppend(name: string) { return this.change(() => super.openAppend(name)); }
  override append(fd: number, data: Uint8Array) { this.told(() => { super.append(fd, data); }); }
  override fdatasync(fd: number) { this.told(() => { super.fdatasync(fd); }); }
  override fstat(fd: number) { return this.told(() => super.fstat(fd)); }
  override close(fd: number) { this.told(() => { super.close(fd); }); }
  override cut(name: string, len: number) { this.change(() => { super.cut(name, len); }); }
  override syncDir() { this.change(() => { super.syncDir(); }); }
  /** The entry of the folder itself, in the one that it is in, made durable (FS3). `EACCES`, `EPERM`: that one may not be opened by this process, which says nothing of the disk */
  syncEntry(): void {
    this.change(() => {
      if (process.platform === "win32") return; // (as `syncDir`: 6.8)
      const fd = fs.openSync(path.dirname(this.real), "r");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    });
  }
  /** whether the folder is on the device of the one that it is in: else it is a volume of its own there (or a subvolume). One bound to another place of the same device is not told from any other folder */
  sameDevice(): boolean { return this.told(() => fs.statSync(this.real, { bigint: true }).dev === fs.statSync(path.dirname(this.real), { bigint: true }).dev); }
  /** the folder, which holds nothing, deleted, if it is still the one that was opened (the time between the two calls is left) */
  remove(): void { this.change(() => { fs.rmdirSync(this.real); }); }
  override rename(from: string, to: string) { this.change(() => { super.rename(from, to); }); }
  /** from here on each of these throws */
  shut(): void { if (this.over) return; this.over = true; if (this.fd >= 0) fs.closeSync(this.fd); }
}

// ---------------------------------------------------------------------------------------------------------------------
// The owner of a lock: whether it lives. A wrong "dead" is a delay (the new run's fence ends the old one: Lemma D of durable-op6.md);
// a wrong "alive" is a start refused until someone acts, so a pid that another process has now is told from its first one

/** On Linux: the boot, and when the process started, in ticks since it: no two processes have both. `gone`: ended, and not yet reaped */
export function procOf(pid: number, read = (f: string): string => fs.readFileSync(f, "utf8")): { id: string; gone: boolean } | undefined {
  if (process.platform !== "linux" && arguments.length < 2) return undefined;
  try {
    // (the name of the program, in parentheses, may hold anything: the fields are counted after the last one)
    const stat = read(`/proc/${pid}/stat`), f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return /^\d+$/.test(f[19] ?? "") ? { id: `${read("/proc/sys/kernel/random/boot_id").trim()}:${f[19]}`, gone: f[0] === "Z" || f[0] === "X" } : undefined;
  } catch { return undefined; }
}
/** On Windows, which gives no such thing: a pipe that the process holds, by its nonce. The system closes it when the process ends */
const pipeOf = (nonce: string): string => `\\\\.\\pipe\\vizlang-${nonce}`;
const answers = (nonce: string): Promise<boolean> => new Promise((resolve) => {
  const s = net.connect(pipeOf(nonce)), end = (alive: boolean) => { s.destroy(); resolve(alive); };
  s.setTimeout(5000, () => { end(true); });
  s.on("connect", () => { end(true); }).on("error", (e) => { end(codeOf(e) !== "ENOENT"); });
});
/** whether the process that made a lock is there still. `known`: only where that is known; else one that cannot be told from another process of its number counts as there */
export async function lives(o: Owner, known = false): Promise<boolean> {
  try { process.kill(o.pid, 0); } catch (e) { if (codeOf(e) !== "EPERM") return false; }
  if (o.proc !== undefined) { const now = procOf(o.pid); return now === undefined ? !known : (now.id === o.proc && !now.gone); }
  return o.pipe ? answers(o.nonce) : !known;
}

// ---------------------------------------------------------------------------------------------------------------------
// The folder

/** the names that VIZ gives; `made`: those a folder has only once a run has fenced it */
const OURS = /^(LOCK-|tmp-)/, MADE = /^(log-\d+\.viz|BASE-\d+|STOP-\d+|RUN-\d+|tail-\d+-\d+\.viz|body-\d+\.viz|ROOM-\d+)$/;
/** the file systems of a network, by the number that Linux gives: NFS, SMB, SMB2, CIFS, AFS, Ceph (4.6: FS1 and FS2 do not hold there) */
const REMOTE = new Set([0x6969, 0x517b, 0xfe534d42, 0xff534d42, 0x5346414f, 0x00c36400]);

/** the path of the folder without links, so that a link that is pointed elsewhere later changes nothing for this run. `create`: makes it if it is not there (`made`) */
function prepare(folder: string, create: boolean): { real: string; made: boolean } {
  const there = (): fs.Stats | undefined => { try { return fs.statSync(folder); } catch (e) { if (codeOf(e) === "ENOENT") return undefined; throw e; } };
  let its = there(), made = false;
  if (!its) {
    if (!create) throw missing(folder);
    // (the look says whether it is there, not the error: that of the root of a volume is EPERM on Windows; and another start may make it meanwhile)
    try { fs.mkdirSync(folder); made = true; } catch (e) {
      its = there();
      if (!its) throw codeOf(e) === "ENOENT" ? unusable(folder, "the folder that it would be in does not exist, or a volume is not mounted: only the last folder of the path is made") : e;
    }
    its ??= fs.statSync(folder);
  }
  if (!its.isDirectory()) throw unusable(folder, "it is a file");
  const real = fs.realpathSync.native(folder);
  if (process.platform === "win32" ? /^\\\\(?![?.]\\)/.test(real) : process.platform === "linux" && REMOTE.has(fs.statfsSync(folder).type >>> 0))
    throw unusable(folder, "it is on a network file system, which does not keep what the store rests on (one writer, and a commit on the disk once it is answered)");
  return { real, made };
}
/** what a parent answers that cannot be asked to be made durable, by this process, or by its file system. It says nothing of the disk */
const UNASKED = new Set(["EACCES", "EPERM"]), UNSYNCED = new Set(["EINVAL", "ENOTSUP"]);
/** Before a new store is begun: the folder's own entry is durable, whoever made the folder (an earlier start that was killed, the host). Without that a loss of power could take the folder away, with all that
 *  was answered, though each file in it is synced. One that this start made goes again when that cannot be had: the next start would find it there, and not know. Where the folder is on another device than its
 *  parent, that one's entry holds the place of a volume, and not the volume, so its answer decides nothing (it is asked all the same: a subvolume of btrfs has a device of its own, and is an entry of its
 *  parent). Gives what to tell the host, if anything */
function rooted(folder: string, files: HeldFolder, real: string, made: boolean): string | null {
  try { files.syncEntry(); return null; } catch (e) {
    if (files.lost) throw e;
    if (!made && !files.sameDevice()) return null;
    if (made) try { files.remove(); } catch { /* another start has begun there; or the folder is another's now, and stays */ }
    if (files.lost) throw files.lost;
    const code = codeOf(e) ?? "", closed = UNASKED.has(code);
    if (!closed && !UNSYNCED.has(code)) throw e;
    const why = `${closed ? "the folder that it is in cannot be opened by this process" : "the file system of the folder that it is in makes no entry of a folder durable when asked"} (${code}), so its own entry there could not be made durable`;
    if (made) throw unusable(folder, `${why}, and a loss of power could take it away with all that was answered. ${closed ? "Give this process the right to read that folder" : "Give a folder on another file system"}; or make the folder of the store before the start, and see to it that it is on the disk (the command sync)`);
    return `${why}. If ${JSON.stringify(folder)} was made just now, run the command sync: until then a loss of power could take it away, with all that was answered. If it has been there for longer, nothing is to be done`;
  }
}
/** the highest lock file (0: none), and the process that has it, when it lives, or when the file has gone meanwhile */
async function holder(files: EngineFS, names: string[], alive: (o: Owner) => Promise<boolean>): Promise<{ top: number; owner?: Partial<Owner> }> {
  const top = Math.max(0, ...names.map((n) => Number(/^LOCK-(\d+)$/.exec(n)?.[1] ?? 0)));
  if (!top || names.includes(`LOCK-${top}.released`)) return { top };
  let owner: Owner;
  try { owner = ownerOf(files.read(`LOCK-${top}`)); } catch (e) { if (codeOf(e) === "ENOENT") return { top, owner: {} }; throw e; }
  return await alive(owner) ? { top, owner } : { top };
}
/** whether there is a file of a log: a store is there from its first one on, which is made whole, and before anything is answered */
const hasLog = (files: EngineFS): boolean => files.list().some((x) => /^(log-\d+\.viz|BASE-\d+)$/.test(x));

/** The temporary files of runs that have ended, and the room that they kept for a full disk: they may hold the room that this start needs, so they go before anything is written. The
 *  run that holds the lock has ended, or so it is judged: a wrong judgment is a delay (its link of a file that is gone fails, and it is fenced) */
async function sweep(files: EngineFS, alive: (o: Owner) => Promise<boolean>): Promise<void> {
  const names = files.list(), { top, owner } = await holder(files, names, alive);
  if (!top || owner) return;
  for (const n of names) { const g = Number(/^(?:tmp-(?=\d+-)|ROOM-(?=\d+$))(\d+)/.exec(n)?.[1] ?? 0); if (g > 0 && g <= top) unlinkQuiet(files, n); }
}

const NO_LINK = "its file system makes no hard link";
/** What the store asks of the file system (FS2 of durable-op6.md 4.6, and an exclusive link): tried in names that go. `second`: the store may have logs, whose bodies are read by the second name of a file of which the first one
 *  is gone. Exported for a test */
export function probe(files: EngineFS, nonce: string, second = false): string | null {
  // (a run that fences meanwhile deletes the temporary files of those before it, and these are such: on Windows such a name gives EPERM until it is gone)
  for (let k = 0; ; k++) try {
    const why = probed(files, `tmp-0-${nonce}-${k}`, second);
    if (k < 2 && why?.includes(NO_LINK)) continue;
    return why;
  } catch (e) { if (!["ENOENT", "EPERM"].includes(codeOf(e) ?? "") || k === 8) throw e; }
}
function probed(files: EngineFS, name: string, second: boolean): string | null {
  const a = `${name}-a`, b = `${name}-b`;
  files.create(a, Buffer.from("viz"));
  const fd = files.openAppend(a);
  try {
    try { files.link(a, b); } catch (e) { if (codeOf(e) === "ENOENT") throw e; files.unlink(a); return `${NO_LINK} (${codeOf(e)})`; }
    let twice = true;
    try { files.link(a, b); } catch (e) { twice = codeOf(e) !== "EEXIST"; }
    // (one that another program holds up is left, and says nothing of the file system)
    let held = false;
    const names = second && files.fstat(fd).nlink;
    for (const n of [a, b]) {
      if (second && n === b && !held && (names !== 2 || files.fstat(fd).nlink !== 1 || Buffer.from(files.readAt(b, 0, 3)).toString() !== "viz")) return files.release(), files.unlink(b), "a file of its file system that has two names cannot be read by the second one once the first is gone";
      try { files.unlink(n); } catch (e) { if (!heldUp(e)) throw e; held = true; }
    }
    files.syncDir();
    if (held) return null;
    if (twice) return "its file system makes a hard link to a name that is taken";
    return files.fstat(fd).nlink === 0 ? null : "its file system does not say that an open file lost its last name";
  } finally { files.close(fd); }
}

/** The program a folder is of. `shape`: its contracts and properties, and what the component keeps; `code`: its handlers, as
 *  they are written (a space may be of a text that they send). Together its `id`. The shape is of the version of vizlang that wrote
 *  the module; `form` says by what a state is read in a text that is the same for all of them (form.ts), and is what is compared */
export interface Program { format: number; vizlang: string; service: string; component: string; shape: string; code: string; id: string; form?: Form }
export function programOf(g: Generated): Program {
  const c = g.component, text = (f: unknown) => String(f).replaceAll("\r\n", "\n");
  const named = (o: Record<string, unknown> | undefined) => Object.keys(o ?? {}).sort();
  // (as JSON has it: what it leaves out, a member that is not given, is no difference)
  const data = JSON.parse(JSON.stringify({ service: g.service, component: { name: c.name, variables: c.variables, per: c.per, timers: c.timers, clocks: c.clocks, lines: c.lines, handlers: named(c.handlers), reads: named(c.reads) } })) as Json;
  const shape = sha256(data), code = sha256([text(c.init), ...[c.handlers, c.reads ?? {}].flatMap((o: Record<string, unknown>) => named(o).flatMap((k) => [k, text(o[k])]))]);
  return { format: 1, vizlang: VERSION, service: String((g.service as { name?: unknown } | null)?.name), component: c.name, shape, code, id: sha256([shape, code]).slice(0, 16), form: formOf(g) };
}

/** the folders that a system has at the root of a volume (Linux; Windows, which spells them in more than one way) */
const SYSTEMS = new Set(["lost+found", "system volume information", "$recycle.bin"]);
/** whether these are the names of a store, or of a folder that may hold one; refused: files of others */
function stored(folder: string, names: string[]): boolean {
  if (names.some((x) => MADE.test(x))) return true;
  // (what a new disk or an editor leaves there is no one's data)
  // (by the list of the folder: Windows lets nobody ask one of these itself)
  const isFolder = (x: string) => fs.readdirSync(folder, { withFileTypes: true }).some((d) => d.name === x && d.isDirectory());
  const other = names.find((x) => !OURS.test(x) && !x.startsWith(".") && !(SYSTEMS.has(x.toLowerCase()) && isFolder(x)));
  if (other !== undefined) throw unusable(folder, `it holds files that are not of a store (${JSON.stringify(other)}): give another folder, one that is empty or that does not exist`);
  return false;
}
/** a program as a segment names it, or refused */
function readable(folder: string, was: Json): Program {
  const is = was as unknown as Program | null;
  if (!is) throw unusable(folder, "its log does not name its program: it is none that serveDurable made");
  if (is.format !== 1) throw ofFormat(folder, `${FORMAT}.${String(is.format)}`, `${FORMAT}.1`);
  return is;
}

/** refuses a store of another program (D-EVO-1 of roadmap-1.0.md); `replaces` names the one that this program goes on from. It stands for the handlers alone, after an upgrade of vizlang as on one version */
function matches(folder: string, was: Program, is: Program, replaces: string | undefined, give: (id: string) => string): void {
  if (was.id === is.id) return;
  const other = differs(was.form ?? {}, is.form ?? {}), values = { stored: was.id, given: is.id, component: was.component };
  if (!other && replaces === was.id) return;
  const text = `holds the state of the component ${was.component} (program ${was.id}), and this is ${is.component === was.component ? "another version of it" : `the component ${is.component}`} (program ${is.id})`;
  throw refused("runtime.store_other_program", folder, `${text}. ${other ? `${other[0]!.toUpperCase()}${other.slice(1)}: that state is none of this program's. Give this program a folder of its own (or, with serveFolder, another name in this one, where the logs stay), once the other has finished what it owes, since its state does not come along`
    : `What is proved of this program holds of a state that it reaches itself. If every state of the other is one that this one may start from, give replaces: ${give(was.id)}`}`, values);
}

/** what the writer's check finds, when no later run did it */
const CHANGED = "the newest file of the log was deleted or changed while the service ran";
/** what a run stopped for, by the error `e` that its engine keeps */
const failedBy = (e: unknown): string => (ownError(e) ? "an error of the runtime's own stopped the store" : "the files of the store failed");
/** what stopped a run (see `stopped`) */
interface Question { readonly what: string; readonly cause: unknown; more: string; peer: boolean }
/** of each component that is served: throws when its state is of a program that the given one does not go on from, else what to tell once that one has changed it. By its name, which the first one has none of */
type Checks = ReadonlyMap<string | undefined, (of: Json | undefined) => string | null>;
/** the waits, in ms, before it is asked again who has the folder, when its files could not be read whole: about a second and a half in all */
const AGAIN = [0, 50, 100, 200, 400, 800];
/** the error of an end that a host may have to tell from others: its code says who has the folder */
const coded = (code: RuntimeCode, text: string, values: Record<string, unknown>, cause: unknown): RuntimeError => {
  const e = new RuntimeError(plain(text), undefined, { code, values });
  return cause === undefined ? e : Object.defineProperty(e, "cause", { value: cause, configurable: true, writable: true });
};
/** The store as the runtime has it: the engine, watched for the end of its run, and compacted between two entries. Of several components it is the first one's, if that is served, and each of the others has a `View` of it (`of`) */
class Watched implements Store {
  ended = false;
  /** the host has fenced the store, for all that begin */
  private hosted = false;
  /** the files are given back */
  private closed = false;
  /** why the run cannot go on, while it is not known who has the folder, and is asked again */
  private asking: Question | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** the runtime has stopped: no operation comes any more */
  private last = false;
  private readonly owners = new Map<number, boolean | undefined>();
  private due: ReturnType<typeof setImmediate> | undefined;
  /** the size of the log at which a compaction that was put off is tried again */
  private wait = 0;
  private readonly named = new Set<string>();
  /** the count of the segments kept by one that is held up, at which the host is told again */
  private more = 1;
  /** the disk was full at the last commit, and the host knows */
  private full = false;
  /** `fresh`: a new store is to be made, else `gone` gives the refusal of a folder that has none any more; `checks`: see there; `tell`: a notice for the host; `alive`: whether the owner of a lock is known to live */
  constructor(private readonly engine: Engine, private readonly g: number, private readonly checks: Checks, private readonly tell: (text: string) => void, private readonly end: (e: Ending | Stopped) => void, private readonly fresh: boolean, private readonly gone: () => Error | null, private readonly lost: () => Error | undefined, private readonly folder: string, private readonly alive: (lock: number) => Promise<boolean>, private readonly first?: string) {}
  /** (`ended` once the host has it: an error in that call leaves the end to the next operation.) The one place that gives an end by itself, so a folder that was seen to be another is asked for here, whichever call saw it and whoever caught its
   *  error: on Linux what is read afterwards, in the folder that was opened, is read without one */
  private over(why: Ending["why"], error: Error): void {
    if (this.ended) return;
    const lost = this.lost();
    this.end(lost ? { why: "failed", error: lost } : { why, error }); this.ended = true;
  }
  /** The run cannot go on, for `what`, thrown as `cause` if anything was: `ended` says `failed` for it only once the log was read whole and no later run has the store. Whatever this one met, a host that starts it again would fence
   *  that one. When the log cannot be read whole it is asked again in later turns (`AGAIN`), and nothing is served meanwhile; then it is `fenced` too, the side that harms nobody, and says that it is not known. `more`: what is to be
   *  said with it; `peer`: a peer said that there is a later run, so it is never `failed` */
  private stopped(what: string, cause?: unknown, more = "", peer = false): void {
    if (this.ended) return;
    if (this.asking) { this.asking.more += more; this.asking.peer ||= peer; return; }
    const its: Question = { what, cause, more, peer };
    try {
      const now = this.answer(its, false);
      if (now) this.over(...now); else this.again(its, 0);
    // (an error of the runtime's own: the next operation asks anew; but none comes once the runtime has stopped)
    } catch (e) { if (!this.last) throw e; this.anew(its, 0); }
  }
  private answer({ what, cause, more, peer }: Question, last: boolean): [why: Ending["why"], error: Error] | null {
    const met = `${what === CHANGED ? "" : `; ${what}`}${more}`;
    try {
      const its = this.engine.heir();
      if (its?.lock) {
        const is = this.living(its.lock), held = `a later run has taken the lock of the folder (generation ${its.lock})`;
        if (is) return ["fenced", coded("runtime.store_taken", `${held}${met}`, { folder: this.folder, generation: its.lock }, cause)];
        if (is === undefined && !last) return null;
        return ["fenced", coded("runtime.store_taken_unknown", `${held}, and whether it goes on is not known${met}`, { folder: this.folder }, cause)];
      }
      if (its) return ["fenced", coded(its.ended ? "runtime.store_taken_ended" : "runtime.store_taken", `a later run ${its.ended ? "had" : "has"} the folder (generation ${its.g})${its.ended ? ", and has ended" : ""}${met}`, { folder: this.folder, generation: its.g }, cause)];
      if (peer) return ["fenced", coded("runtime.store_taken_unknown", `${what}${more}; no later run is in the folder, so it is not known where the one is that the receiver has heard of (this may be an older copy of its folder)`, { folder: this.folder }, cause)];
      return ["failed", new Error(plain(`${what}${what === CHANGED ? ", and no later run is there that did it" : ""}${more}`), cause === undefined ? undefined : { cause })];
    } catch (e) {
      const lost = this.lost();
      if (lost) return ["failed", lost];
      // (a run writes its segment whole, and the next one after its own: one of a later format is that of a later run)
      if (e instanceof EngineError && e.kind === "format") return ["fenced", coded("runtime.store_taken", `a later version of vizlang has the folder${met}`, { folder: this.folder }, cause)];
      // (a disk may be good again in a moment, and a full stack is of this turn)
      if (!last) return null;
      return ["fenced", coded("runtime.store_taken_unknown", `${what}${more}; whether a later run has the folder is not known, since its files could not be read whole`, { folder: this.folder }, cause ?? e)];
    }
  }
  /** asks in a later turn, the `k`-th time. `asking` is set once the timer is: where a full stack cuts that call too, the next operation asks anew */
  private again(its: Question, k: number): void {
    this.timer = setTimeout(() => {
      if (this.ended) return;
      // (nobody would catch an error here)
      try {
        const now = this.answer(its, k + 1 === AGAIN.length);
        if (now) this.over(...now); else this.again(its, k + 1);
      } catch { this.anew(its, k + 1); }
    }, AGAIN[k]);
    this.asking = its;
  }
  /** after an error of the runtime's own in the asking itself, before the `k`-th time: in a later turn once more, the last time; and where that cannot be, now. Never throws, and never goes round: what it cannot end the next operation does */
  private anew(its: Question, k: number): void {
    this.asking = undefined;
    if (k < AGAIN.length) try { this.again(its, AGAIN.length - 1); return; } catch { /* now, then */ }
    try { const now = this.answer(its, true); if (now) this.over(...now); } catch { /* see above */ }
  }
  /** whether the owner of the lock `n` is known to live; undefined: not known yet, and asked, since a pipe answers in a later turn */
  private living(n: number): boolean | undefined {
    if (!this.owners.has(n)) {
      const asked = this.alive(n);
      this.owners.set(n, undefined);
      asked.then((is) => { this.owners.set(n, is); }, () => { this.owners.set(n, false); });
    }
    return this.owners.get(n);
  }
  /** the run found that it is fenced: by a later run; or something else deleted or changed the newest file of the log, which looks the same to the writer's check */
  private beaten(): void { this.stopped(CHANGED); }
  /** Each operation that reaches the files. A folder that was seen to be another ends the run, whichever of them saw it, and whoever caught its error: none begins after that. (On Linux the names are looked up in the folder that was
   *  opened, wherever it is, so that a run that ends can still write its last word there: that is no leave to go on) */
  private on<T>(f: () => T): T {
    if (this.closed) throw ended(this.folder);
    const lost = this.lost();
    if (lost) { this.over("failed", lost); throw lost; }
    // (asked where it throws alone: nothing is run after an operation that stands, so nothing can make an error of it)
    try { return f(); } catch (e) {
      const gone = this.lost(), its = this.engine.failure;
      if (gone) this.over("failed", gone);
      else if (its !== undefined && its !== null) this.stopped(failedBy(its), its);
      throw e;
    }
  }
  /** the files that nothing reads any more, and that another program keeps from being deleted: each is told once; and, since a file of the log
   *  keeps those after it, how many there are, each time that they are twice as many */
  private leftovers(): void {
    const { kept } = this.engine;
    if (!kept) this.more = 1;
    for (const [n, e] of this.engine.only) if (!this.named.has(bodyName(n))) {
      this.named.add(bodyName(n));
      this.tell(`the file ${bodyName(n)} of the store, in which the texts of messages are, could not be read (${(e as Error).message}): another program may have it open, also where it was deleted since. So ${segName(n)}, the other name of that file, is not deleted, nor is any file of the log after it: they take room, and do no harm. It is asked again when the files of the store are written anew, and at the next start`);
    }
    for (const [name, e] of this.engine.left) {
      const first = !this.named.has(name), what = `the file ${name} of the store is of no more use, and could not be deleted (${(e as Error).message}): another program has it open`;
      this.named.add(name);
      if (!name.startsWith("log-")) { if (first) this.tell(`${what}. It is tried again when the files of the store are written anew, and at the next start; it takes room, and does no harm`); }
      else if (first || kept >= this.more) {
        this.more = 2 * kept;
        this.tell(`${what}. The files of the log are deleted in their order, so those after it stay too: ${kept} in all now, and one more each time that the files are written anew, until that program lets go of it. They take room, and do no harm`);
      }
    }
  }
  /** how long the log is before it is compacted, at the least */
  private get floor(): number { return this.engine.full ? COMPACT.full : COMPACT.floor; }
  private compact(): void {
    const missing = [...this.engine.missing], again = this.engine.hindered !== undefined, from = performance.now(), r = this.on(() => this.engine.compact()), { base, log, need } = this.engine.sizes();
    if (r === "ok") this.paused(this.engine, from, "writing the files of the store anew");
    if (r === "later" && missing.length) {
      this.anyway(performance.now() - from);
      this.lacking(missing, need);
    } else if (r === "later") {
      // (the next try costs as much as this one, so it waits for a part of that)
      const more = log + Math.max(this.floor, base, need) / 4;
      if (this.engine.full) this.idles(more); else this.wait = more;
      if (!again && this.engine.hindered !== undefined) this.tell(`the files of the store could not be written anew, which needs room for all that is alive beside them (${(this.engine.hindered as Error).message}): they grow until there is; it is tried again as they do. The service goes on. Delete nothing in the folder to make room`);
    } else if (r === "ok") { this.wait = this.idle = 0; this.short = false; this.room(); if (missing.length || this.engine.gone.size) this.lacking(missing); else if (again) this.tell("the files of the store were written anew: there is room again"); }
    // (the next commit would find it too; a run to which no message comes would keep its port, and its timers)
    if (r === "fenced") this.beaten();
    this.leftovers();
    if (r === "ok") this.tend();
  }
  /** Writes the files anew in a turn of its own */
  private soon(): void {
    this.due = setImmediate(() => {
      this.due = undefined;
      try { this.compact(); } catch { /* the run is over, and its host is told; or the next commit asks again */ }
    });
  }
  /** What makes up for a file that is gone found no room. It is tried again after a time, and not as messages come: until it is done the folder is of no use to a start, and the host, which was asked for the room, may send nothing before it is told. `took`: how many ms the
   *  last try took, in which no step is taken: a tenth of the time at the most goes to these tries */
  private anyway(took: number): void {
    clearTimeout(this.next);
    this.next = setTimeout(() => {
      if (this.ended || this.engine.missing.size === 0) return;
      if (this.due === undefined) this.soon(); else this.anyway(took); // (a step that gives room back is under way)
    }, Math.max(COMPACT.again, 9 * took));
  }
  private next: ReturnType<typeof setTimeout> | undefined;
  /** Something else has deleted files of the log, without which no start reads it, or files of bodies (`gone`). The service has in its memory what the first ones said, and writes its files anew for that at once. `need`: how many bytes that takes, where there was no room for it: told
   *  once of the same files */
  private lacking(missing: readonly string[], need?: number): void {
    const names = missing.join(", "), { gone } = this.engine, files = [...gone.keys()], one = missing.length === 1, also = files.length === 1;
    if (need !== undefined && this.owes === names) return;
    this.owes = need === undefined ? "" : names;
    const all = files.every((name) => this.named.has(`${name} is lost`)), texts = `the texts of ${[...gone.values()].reduce((a, b) => a + b, 0)} messages that are in the logs were in ${files.join(", ")}`, back = `they are lost, and no start takes the folder without ${also ? "that file" : "those files"}. Put ${also ? "it" : "them"} back from a copy of the folder, if there is one`;
    for (const name of files) this.named.add(`${name} is lost`);
    if (!missing.length) { if (!all) this.tell(`${texts}, which something else deleted while the service ran: ${back}`); return; }
    this.tell(`${one ? `the file ${names} of the store was` : `the files ${names} of the store were`} deleted by something else while the service ran, and no start could take the folder without ${one ? "it" : "them"}. The service has in its memory what ${one ? "it" : "they"} said, ${need === undefined
      ? `and has written its files anew from that${gone.size || this.engine.only.size ? "" : ": no start needs what was deleted"}`
      : `and can write its files anew from that, but there is no room for it on the disk: it takes ${Math.ceil(need / 1024)} KB. Make that room, outside the folder, and do not stop the service before it says that it is done. It is tried again by itself, also when no message comes`}${gone.size ? `. But ${texts}, which ${also ? "was" : "were"} deleted too: ${back}` : ""}`);
  }
  /** the files that are missing, as the host was told of them, while there is no room to make up for them */
  private owes = "";
  /** How many records the logs had when the host was told of a pause: it is told again once there are twice as many */
  private slow = 0;
  private paused(at: Pick<Look, "log" | "logs">, from: number, what: string): void {
    const ms = performance.now() - from, count = new Map((at.logs?.() ?? []).map((name) => [name, at.log!(name)!.pieces.reduce((n, p) => n + p.records.count, 0)])), all = [...count.values()].reduce((a, b) => a + b, 0);
    if (ms < PAUSE.ms || !all || all < 2 * this.slow) return;
    this.slow = all;
    const [name, most] = [...count].reduce((a, b) => (b[1] > a[1] ? b : a));
    this.tell(`${what} took ${(ms / 1000).toFixed(1)} s, in which no step is taken. It grows with the records that are still in the logs: ${all} now${count.size > 1 ? `, ${most} of them in ${name}` : ` in ${name}`}. A start reads them all, and the files are written anew each time that they have grown enough. An age or a room that lets more of them leave makes both shorter`);
  }
  /** after a compaction: the bodies of records that stand alone in large files are written again, one frame in each turn. An error ends the run, and its host is told */
  private tend(): void {
    if (!this.engine.logs().length) return;
    this.due = setImmediate(() => {
      this.due = undefined;
      try {
        const r = this.on(() => this.engine.tend());
        if (r === "more") this.tend();
        else if (r === "fenced") this.beaten();
        this.leftovers();
        // (a commit that came meanwhile asked for nothing, and while the disk is full there may be none after it)
        if (r !== "fenced") { this.room(); this.grown(r === "later"); }
      } catch { /* see above */ }
    });
  }
  /** the damage that the looks before the fence met: such a store is refused before this run writes a segment of its own */
  met: Error | undefined;
  /** of each component what to tell once its program has made a commit */
  private readonly goesOn = new Map<string | undefined, string>();
  /** the last look before the fence, and the components that have asked for it */
  private looked: { at: ReturnType<Engine["look"]>; by: Set<string | undefined> } | undefined;
  /** this run has fenced the store: another component of it only joins */
  private begun = false;
  /** (asked again after the fence: another program may have changed the state since the look, and none can after it. Of every component: a start that one of them refuses leaves the folder as it was) */
  private known(): void {
    this.goesOn.clear();
    try { for (const [name, check] of this.checks) { const text = check(this.engine.program(name)); if (text) this.goesOn.set(name, text); } } catch (e) { this.met = e as Error; throw e; }
  }
  look(of?: string): Look {
    // (what a component of a run that serves already begins with: nobody else has written since the fence)
    if (this.begun && (this.checks.size > 1 || this.hosted)) return { id: () => this.id(), list: () => this.list(of), read: (x) => this.read(x, of), log: (name) => this.log(name), logs: () => this.logs(), times: () => this.times() };
    this.met = undefined;
    if (!this.looked || this.looked.by.has(of)) {
      this.looked = undefined;
      let at;
      const from = performance.now();
      try { at = this.on(() => this.engine.look()); } catch (e) { if (e instanceof EngineError) this.met = e; throw e; }
      this.known();
      this.paused(at, from, "reading the store");
      this.looked = { at, by: new Set() };
    }
    this.looked.by.add(of);
    return of === undefined ? this.looked.at : this.looked.at.view(of);
  }
  /** `all`: by the host, for these components. It is made once: a second call finds it made, and is the start of none of them */
  fence(h: number, of?: string, all?: readonly (string | undefined)[]) {
    if (this.met) throw this.met;
    if (this.begun) return all ? "ok" : this.on(() => this.engine.fence(h, of));
    // (the programs are asked for before anything is written, as by the look of a component that begins)
    if (all && !this.looked) this.look(all[0]);
    this.looked = undefined;
    // (its files deleted since the start looked: a fence would begin a second store in the place of the first)
    const gone = this.fresh ? null : this.on(this.gone);
    if (gone) throw (this.met = gone);
    const r = this.on(() => (all ? this.engine.fenceFor(h, all) : this.engine.fence(h, of)));
    if (r === "ok") this.on(() => { this.engine.mark(); });
    this.leftovers();
    if (r === "ok") for (const { file, bytes } of this.engine.report.torn)
      this.tell(`the file ${file} of the store ends within a record: its last ${bytes} bytes are not read, and the run that wrote it left no word of where its log ended. A process or a machine that ended while it wrote leaves that, or a disk that was full or failed: then no step in those bytes was answered, nothing is lost, and nothing is to be done. Only if something else changed the file since (a copy that was not whole, a repair of the disk) can steps that were answered be missing. Do not go back to an older copy of the folder for this: it lacks each step that was answered after it was made`);
    if (r === "ok") for (const { file, bytes } of this.engine.report.empty)
      this.tell(`the last record of the file ${file} of the store is damaged (${bytes} bytes). By its first part, which is whole, it changed no instance, and no log that was there before it: it made a log, or it put the time on record. It counts as not made, and nothing is stopped for it. A machine that lost its power while it wrote leaves that, and then nothing is to be done. If a start had told before that it made a log, and the log is not there now: no message was in it, so let the start make it again (create)`);
    if (r === "ok") { this.known(); this.begun = true; this.hosted = !!all; }
    try { this.room(); if (r === "ok" && this.engine.full) this.grown(); } catch { /* the next commit tells it */ }
    return r;
  }
  read(x: string, of?: string) {
    const D = this.on(() => this.engine.read(x, of));
    if (this.engine.beaten && !this.ended) setImmediate(() => { this.beaten(); }); // (as at a commit)
    return D;
  }
  commit(x: string, expect: number, g: number, T: Txn, of?: string): CommitResult {
    const r = this.on(() => this.engine.commit(x, expect, g, T, of));
    if (r === "ok" || r === "full") try { this.after(r, of); } catch { /* the next commit asks again */ }
    // (the runtime stops now, and its stop record comes first; should an error cut that, the run ends all the same)
    if (r === "fenced") setImmediate(() => { this.beaten(); });
    return r;
  }
  /** a commit of no instance, and so of no component */
  change(g: number, T: LogTxn): CommitResult {
    const r = this.on(() => this.engine.change(g, T));
    if (r === "ok" || r === "full") try { this.after(r, null); } catch { /* as above */ }
    if (r === "fenced") setImmediate(() => { this.beaten(); });
    return r;
  }
  /** tells the host once that the disk is full, and once that it is not */
  private room(): void {
    const now = this.engine.full;
    if (now === this.full) return;
    this.tell(now ? "the disk of the store is full: no step is taken, and nothing that is sent is kept, until there is room. What is in the logs stays there, and a record that leaves by their limits leaves. The service goes on, and asks for room again at each step. Delete nothing in the folder to make room"
      : "there is room again on the disk of the store: every step is taken as before");
    this.full = now;
    // (what counts is another measure then)
    this.wait = 0;
  }
  /** What a commit gives rise to, one that stands, or one that found the disk full. `of`: the component whose program has changed its state; null: none has */
  private after(r: "ok" | "full", of: string | undefined | null): void {
    this.room();
    if (r === "full") { this.grown(); return; }
    // (the host may take a step as it is told)
    const goesOn = of === null ? undefined : this.goesOn.get(of);
    // (a full stack that cuts the call itself: the next commit tells it)
    if (goesOn) { this.goesOn.delete(of!); try { this.tell(goesOn); } catch (e) { this.goesOn.set(of!, goesOn); throw e; } }
    this.grown();
  }
  /** Writes the files anew once the log is long enough, in a turn of its own: an entry reads and commits in one turn, and what is answered waits for no snapshot. While the disk is full: whatever gives room back, the cheapest first (log-store.md 6).
   *  `tight`: there was no room for what is cheaper than a compaction. Where no step gives any, or none has the room that it takes itself, none is tried again before more could be won, or before the answers `full` have cost as much (`idles`) */
  private grown(tight = false): void {
    if (this.due !== undefined) return;
    const { base, log, spare } = this.engine.sizes(), { full, missing } = this.engine, now = missing.size > 0 && this.owes !== [...missing].join(", ");
    if (!now && full && !tight && this.engine.vain < this.idle && log <= this.least && (this.had || !spare)) return;
    if (!now && full && spare && !tight) { this.tend(); return; }
    // (a file that is gone is made up for at once, and, where there was no room for that, by the time: `anyway`)
    if (now || (!missing.size && log > Math.max(this.floor, base, full ? 0 : this.wait))) this.soon();
    else if (tight) this.idles(log + this.floor / 4);
  }
  /** On a full disk no step gave room: none is asked for before so much counts, or there is one of those that are cheaper, and there was none (`had`), or as many bytes were written in vain for answers `full` as the step lacked */
  private idles(least: number): void {
    const { lack, vain } = this.engine, kb = (n: number): number => Math.ceil(n / 1024);
    this.least = least; this.had = this.engine.sizes().spare; this.idle = lack ? vain + lack : Infinity; this.engine.lack = 0;
    if (lack <= SIZES.room || this.short) return;
    this.short = true;
    const { bytes, base } = this.engine.unused();
    this.tell(`about ${kb(bytes)} KB of the files of the store are of no more use, and stay: to let them go, the store has to write anew what is still of use beside them. That takes ${kb(lack)} KB at once, and on a full disk it has ${kb(SIZES.room)} KB for it. It is done by itself once ${kb(Math.max(COMPACT.floor, base))} KB more have been sent, or before, if the disk has room for both by then. Nothing is lost by it. Delete nothing in the folder to make room`);
  }
  /** the host was told that such a step takes more than the reserve has, and the files have not been written anew since */
  private short = false;
  private least = 0;
  private had = false;
  private idle = 0;
  // (these are of the memory)
  list(of?: string) { return this.engine.list(of); }
  outbox(x: string) { return this.engine.outbox(x); }
  quarantined(of?: string) { return this.engine.quarantined(of); }
  doubted() { return this.engine.doubted(); }
  id() { return this.engine.id(); }
  log(name: string) { return this.engine.log(name); }
  logs() { return this.engine.logs(); }
  times() { return this.engine.times(); }
  identity() { return this.engine.identity(); }
  /** (an error here is of this one body: the run goes on) */
  body(log: string, at: Position) { return this.on(() => this.engine.body(log, at)); }
  /** the components of the run, by the names that the engine knows them by */
  all(): (string | undefined)[] { return [...this.checks.keys()]; }
  view(component: string): Store { const of = this.first === component ? undefined : component; if (!this.checks.has(of)) this.engine.view(component); return of === undefined ? this : new View(this, component); }
  stops() { return this.on(() => this.engine.stops()); }
  stopRecord(g: number, of?: string) { return this.on(() => this.engine.stopRecord(g, of)); }
  /** the runtime writes its own stop record as it stops, whatever stopped it */
  stop(g: number, notice: Json, of?: string) {
    // (that of another run, by the operator's word, is an operation as any; the run's own is its last, and is tried whatever ended it)
    if (g !== this.g) { this.on(() => { this.engine.stop(g, notice, of); }); return; }
    if (this.closed) throw ended(this.folder);
    const reason = String((notice as { reason?: unknown }).reason);
    // (one component of several, by itself: the others go on, and the record is written when the last one stops. But that a later run is there is an end of the whole run)
    if (this.engine.serving().some((c) => c !== of) && !reason.endsWith(REFUSED)) { this.engine.stop(g, notice, of); return; }
    this.last = true;
    this.owed();
    let e: unknown, wrote = false;
    try { this.engine.stop(g, notice, of); wrote = true; } catch (x) { e = x; throw x; } finally {
      // (what ended the run comes first: a record that could not be written is told with it, and is the end only of a run that had none other)
      const lost = this.lost(), more = wrote ? "" : "; its stop record could not be written", peer = reason.endsWith(REFUSED), why = `the run stopped: ${reason}`;
      if (lost) this.over("failed", lost);
      else if (this.asking || this.engine.beaten) this.stopped(CHANGED, e, `${peer ? `; ${why}` : ""}${more}`, peer);
      else if (reason !== CLEAN_STOP) this.stopped(why, e, more, peer);
      else if (!wrote) this.stopped("the run was stopped by its host, and its stop record could not be written", e);
      else if (!this.ended) { this.end({ why: "closed" }); this.ended = true; }
    }
  }
  /** The run stops, and a file of the log that something else deleted was not made up for: what it said is in the memory of this run alone. It is tried once more, and the host is told what came of it */
  private owed(): void {
    const { missing } = this.engine;
    if (!missing.size || this.ended || this.asking || this.engine.beaten) return;
    try { this.compact(); } catch { /* the run failed, and its host is told */ }
    const one = missing.size === 1, names = [...missing];
    // (a later run may be there, and have written them anew)
    if (names.length && !this.engine.beaten) this.tell(`the service stops, and its files could not be written anew, which makes up for ${names.join(", ")}: no start takes the folder without ${one ? "that file" : "those files"}. Put ${one ? "it" : "them"} back from a copy of the folder, if there is one. ${names.map((name) => name.replace("log-", "body-")).join(", ")}, where ${one ? "it is" : "one of them is"} there, ${one ? "is such a copy" : "is such a copy of the one with its number"}`);
  }
  /** The host closes. A run that had ended by itself before ended so, whether or not its host has heard of it: what is not known yet is asked now, for the last time, since a close waits for nothing. Never throws */
  settle(): void {
    if (this.ended) return;
    // (`failure`: a full stack may have cut the asking itself, with nothing left to go on with it)
    const { beaten, failure } = this.engine, none = failure === undefined || failure === null;
    const its = this.asking ?? (beaten || !none ? { what: beaten ? CHANGED : failedBy(failure), cause: beaten ? undefined : failure, more: "", peer: false } : null);
    clearTimeout(this.timer);
    if (its) this.anew(its, AGAIN.length);
  }
  close(): void { this.ended = this.closed = true; if (this.due !== undefined) clearImmediate(this.due); clearTimeout(this.timer); clearTimeout(this.next); this.engine.close(); }
}

/** takes the lock (section 7): its owner's life is asked for first, apart, since a pipe answers in a later turn */
async function take(files: EngineFS, o: { nonce: string; proc?: string; pipe?: true; above: number }, alive: (o: Owner) => Promise<boolean>): Promise<Acquired & { owner?: Owner; g?: number }> {
  const judged = new Map<string, boolean>();
  for (let attempt = 0; ; attempt++) {
    let owner: Owner | undefined, of: number | undefined;
    const got = acquire(files, { pid: process.pid, start: Date.now(), ...o, alive: (_pid, who, g) => { [owner, of] = [who, g]; return judged.get(who.nonce) ?? true; } });
    if (got.ok || !owner || judged.has(owner.nonce) || attempt === 8) return got.ok ? got : { ...got, ...(owner ? { owner, g: of! } : {}) };
    judged.set(owner.nonce, await alive(owner));
  }
}

/** Opens the store of `folder` for one run of `generated`: everything before the runtime's fence. Where there is none it is refused, unless
 *  `create`. A folder that is refused is as it was (with `create`, a new one may have been made). `alive`: for a test */
export async function openFolder(given: string, generated: Generated, { replaces, create = false }: { replaces?: string; create?: boolean } = {}, alive = lives, tell: (text: string) => void = () => { /* no host */ }): Promise<OpenFolder> {
  const mine = programOf(generated);
  const { store, run } = await open(given, create, alive, tell, (folder, recorded) => {
    if (recorded.length) throw shared(folder, recorded.map((p) => p.name));
    return { served: [{ name: undefined, program: mine, replaces, give: (id) => JSON.stringify(id) }], options: { program: mine as unknown as Json }, components: [], made: [] };
  });
  return { store, ...run };
}
/** The same of a folder with the components of a system, for one run of those that are given, by their names in it. Each one goes on from its own state; one that the folder does not have is begun
 *  by the host's word alone (`create`). A folder that `openFolder` made is opened with its component as the first one, and nothing of it is written anew. `replaces`: by the name of a component, as there */
export async function openComponents(given: string, programs: Readonly<Record<string, Generated>>, { replaces = {}, create = false }: { replaces?: Readonly<Record<string, string>>; create?: boolean } = {}, alive = lives, tell: (text: string) => void = () => { /* no host */ }): Promise<OpenComponents> {
  const all = new Map(Object.entries(programs).map(([name, g]) => [name, programOf(g)]));
  if (!all.size) throw new TypeError("openComponents: no component is given");
  const { store, run, components, made } = await open(given, create, alive, tell, (folder, recorded, stamp) => {
    let has = recorded.map((p) => p.name);

    // (one that was served alone: its first component is the one of that name, among those given; the program itself, where two have the name)
    if (!has.length && stamp !== undefined) {
      const was = readable(folder, stamp), its = [...all].filter(([, p]) => p.component === was.component), one = its.find(([, p]) => p.id === was.id) ?? (its.length === 1 ? its[0] : undefined);
      if (!one) throw refused("runtime.store_other_program", folder, `holds the state of the component ${was.component} (program ${was.id}), and ${its.length ? "more than one of those that are given is of this name, none of them with this program: give this one alone at the first start" : "none of those that are given is this one"}`, { stored: was.id, given: [...all.values()].map((p) => p.id).join(", "), component: was.component });
      has = [one[0]];
    }
    const first = has[0] ?? [...all.keys()][0]!, more = [...all.keys()].filter((name) => !has.includes(name));
    if (has.length && more.length && !create) throw lacks(folder, more[0]!, has);
    return {
      served: [...all].map(([name, program]) => ({ name: name === first ? undefined : name, program, replaces: Object.hasOwn(replaces, name) ? replaces[name] : undefined, give: (id) => `{ ${JSON.stringify(name)}: ${JSON.stringify(id)} }` })),
      options: { first, ...(all.has(first) && { program: all.get(first) as unknown as Json }), parts: [...all].filter(([name]) => name !== first).map(([name, program]) => ({ name, program: program as unknown as Json })) },
      components: [...has, ...more.filter((name) => name === first), ...more.filter((name) => name !== first)], made: more,
    };
  }, true);
  return { view: (component) => store.view(component), fence: () => store.fence(run.generation, undefined, store.all()), components, made: { folder: made.length === components.length, components: made }, ...run };
}
/** what a run serves of a folder: each component with its program (`name`: none of the first one; `give`: how its `replaces` is written), what the engine is given for it, the names that the folder has then, and those of them that it did not have */
interface Chosen { served: { name: string | undefined; program: Program; replaces: string | undefined; give: (id: string) => string }[]; options: Omit<EngineOptions, "nonce">; components: string[]; made: string[] }
/** `choose`: what is served of a folder that has these components on record, and that `stamp` served last (undefined: there is no store), or the refusal; asked before anything is written, and again under the lock. `second`: see `probe` */
async function open(given: string, create: boolean, alive: typeof lives, tell: (text: string) => void, choose: (folder: string, recorded: ReturnType<Engine["recorded"]>["parts"], stamp: Json | undefined) => Chosen, second = false): Promise<{ store: Watched; run: Omit<OpenFolder, "store">; components: string[]; made: string[] }> {
  // (at once: a host that changes its working folder later has the same store)
  const folder = path.resolve(given), nonce = newNonce(), notices: string[] = [];
  let pipe: net.Server | undefined, g = 0, held: HeldFolder | undefined;
  let kb = LEAST;
  const closing: (() => void)[] = [() => { held?.shut(); }, () => { pipe?.close(); }, () => { if (g) release(held!, g, nonce); }];
  const end = (): unknown[] => { const errors: unknown[] = []; while (closing.length) try { closing.pop()!(); } catch (e) { errors.push(e); } return errors; };
  try {
    const { real, made } = prepare(folder, create), files = held = HeldFolder.open(real, () => moved(folder));
    // read before anything is written: a folder of others, or of a later version, is left as it is
    const had = stored(folder, files.list());
    if (!had && !create) {
      // (a first start that is under way has the folder: that says more)
      const { top, owner } = await holder(files, files.list(), alive);
      if (owner) throw inUse(folder, owner.pid === undefined ? "another start has it" : `the process ${owner.pid} serves it`, owner.pid === undefined ? {} : { pid: owner.pid, generation: top });
      throw missing(folder, files);
    }
    if (!had) { const told = rooted(folder, files, real, made); if (told) notices.push(told); }
    const reader = new Engine(files, { nonce }), ask = (): Chosen & { file: string } => {
      const { file, program, parts } = reader.recorded();
      // (a run that did not serve the first component names no program for it)
      if (parts.length) { for (const p of parts) if (p.program !== undefined) readable(folder, p.program); } else if (program !== undefined) readable(folder, program);
      return { file, ...choose(folder, parts, program) };
    };
    let chosen = ask();
    await sweep(files, alive);
    const why = probe(files, nonce, second);
    if (why) throw unusable(folder, why);
    if (process.platform === "win32") {
      pipe = net.createServer((s) => { s.on("error", () => { /* gone */ }); s.destroy(); });
      const held = await new Promise<boolean>((ok) => { pipe!.once("error", () => { ok(false); }).listen(pipeOf(nonce), () => { ok(true); }); });
      if (held) pipe.on("error", () => { /* it holds a name, and serves nothing */ }).unref(); else pipe = undefined;
    }
    const proc = procOf(process.pid)?.id;
    const got = await take(files, { nonce, ...(proc !== undefined ? { proc } : {}), ...(pipe ? { pipe: true } : {}), above: reader.last() }, alive);
    if (!got.ok) throw inUse(folder, got.owner ? `the process ${got.owner.pid} serves it` : got.why, got.owner ? { pid: got.owner.pid, generation: got.g } : {});
    g = got.g;
    // (another run may have had the folder since)
    if (reader.newestFile() !== chosen.file) chosen = ask();
    kb = LEAST + Math.ceil((2 * Buffer.byteLength(JSON.stringify(chosen.served.map(({ program }) => program)), "utf8")) / 1024);
    const { served, options, components, made: begun } = chosen, engine = new Engine(files, { nonce, ...options });
    const lost = engine.lost();
    if (lost) throw damaged(folder, `a file of its log is gone: ${lost}`);
    // (asked again under the lock: a store that was there, and whose files are gone, is not begun anew either)
    if (!hasLog(files) && (had || !create)) throw missing(folder, files);
    const fresh = !hasLog(files);
    // (the host of several components tells this one itself, from `made`, with the logs that it makes)
    if (fresh && !second) notices.push(`a new store is made in ${JSON.stringify(folder)}, as create says: if it was to hold one, stop, and find where that is: this one knows nothing of what it answered. Leave create out from the next start on`);
    /** D-EVO-1: the state is of the program that made the last commit. A start that commits nothing leaves it to that one */
    const checks: Checks = new Map(served.map(({ name, program: mine, replaces, give }) => [name, (of) => {
      if (of === undefined) return null;
      const was = readable(folder, of);
      matches(folder, was, mine, replaces, give);
      return was.id === mine.id ? null : `the program ${mine.id} of ${mine.component} goes on from the state of the program ${was.id}, as the host says (replaces). To go back to that one, give it replaces: ${give(mine.id)}`;
    }]));
    let ends: (e: Ending | Stopped) => void, how: Ending | Stopped | undefined;
    const over = new Promise<Ending | Stopped>((ok) => { ends = ok; }), store = new Watched(engine, g, checks, tell, (e) => { how ??= e; ends(e); }, fresh, () => (hasLog(files) ? null : missing(folder, files)), () => files.lost, folder, async (n) => lives(ownerOf(files.read(`LOCK-${n}`)), true), options.first);
    closing.push(() => { store.close(); });
    return { store, components, made: begun, run: { generation: g, notices, over, ending: () => { store.settle(); return how; }, close: end,
      abandon: (reason) => {
        if (engine.generation() === g) closing.push(...engine.serving().map((of) => () => { store.stop(g, { reason }, of); }));
        end();
      },
      refusal: (e) => {
        if (store.met instanceof RuntimeError) return store.met;
        const its = engine.failure ?? e;
        if (its instanceof EngineError) return broken(folder, its);
        const of = files.mine(its) ?? files.mine(e);
        if (of) return of instanceof RuntimeError ? of : ofDisk(folder, of, kb);
        // (this start has the lock, and changes no file of the log before its fence)
        if (e instanceof LogChanged) return inUse(folder, "another run writes to it while this start reads it, and no lock tells of that run: it may be in another container, or its lock file was deleted. Nothing is run here, and that run goes on. Stop it, or start again once it has ended");
        return e instanceof Error && e.name === "RunStopped" ? inUse(folder, "another run took it at the same time") : e;
      } } };
  } catch (e) {
    const locks = e instanceof SyntaxError ? held!.list().map((n) => Number(/^LOCK-(\d+)$/.exec(n)?.[1] ?? 0)) : [];
    end();
    if (e instanceof SyntaxError) throw unlocked(folder, `LOCK-${Math.max(...locks)}`);
    if (e instanceof EngineError) throw broken(folder, e);
    // (an error of the file system, of these files or of the folder's path)
    throw !(e instanceof RuntimeError) && (held?.mine(e) || (typeof codeOf(e) === "string" && "syscall" in (e as object))) ? ofDisk(folder, e, kb) : e;
  }
}
