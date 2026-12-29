// A store in a folder, for a host of the package (docs/design/durable-folder.md): all that a run on VIZ's engine owes its files, in one
// place, so that no host does a part of it: the lock before the engine, the generation from the lock, a nonce of its own, the program
// that the folder is of, compaction, and the end in its order (the stop record, the engine, the lock). `serveDurable({ folder })` of
// ../http.ts is its one user; the package exports nothing of this module.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { RuntimeErr as RuntimeError } from "../../check/impl.js";
import type { RuntimeCode } from "../../codes/index.js";
import { VERSION } from "../../version.js";
import type { Generated } from "../index.js";
import { canonical, sha256, type Json } from "./canonical.js";
import { newNonce, type CommitResult, type Store, type Txn } from "./types.js";
import { Engine, EngineError, RealFS, acquire, codeOf, release, type Acquired, type EngineFS, type Owner } from "./engine/index.js";

/** A log is compacted once it has more than this, and more than its snapshot (6.6): the folder then holds at most about three times
 *  what is alive, and twice this. A test sets it */
export const COMPACT = { floor: 16 * 2 ** 20 };

/** Why a run on a folder ended by itself: a later run took the folder (or a peer refused this one's generation), or the files failed */
export interface Ending { why: "fenced" | "failed"; error: Error }
export interface OpenFolder {
  readonly store: Store;
  readonly generation: number;
  /** what the host is told at the start: a new store, a program that takes over another's */
  readonly notices: readonly string[];
  /** resolves if the run ends and nobody closed it */
  readonly over: Promise<Ending>;
  /** a start that failed: the run hands nothing more, so its stop record is written (R6), then as `close` */
  abandon(why: string): void;
  /** the engine closed, then the lock released; the errors of either, once both were tried */
  close(): unknown[];
  /** the error of a start that failed, by its code, when it is one of the folder */
  refusal(e: unknown): unknown;
}

const refused = (code: RuntimeCode, folder: string, text: string, values: Record<string, unknown> = {}): RuntimeError =>
  new RuntimeError(`the folder ${JSON.stringify(folder)} ${text}`, undefined, { code, values: { folder, ...values } });
const unusable = (folder: string, why: string): RuntimeError => refused("runtime.store_unusable", folder, `cannot hold a store: ${why}`, { why });
const damaged = (folder: string, why: string): RuntimeError =>
  refused("runtime.store_damaged", folder, `holds a damaged store, and nothing is run: ${why}. What is there is kept as it is: put back a copy of the whole folder, or keep it and ask for help`, { why });
const inUse = (folder: string, why: string, values: Record<string, unknown> = {}): RuntimeError =>
  refused("runtime.store_in_use", folder, `is in use: ${why}. One process serves a folder at a time`, values);
/** an error of the file system as a refusal; any other error as it is */
const ofFiles = (folder: string, e: unknown): unknown => (typeof codeOf(e) === "string" && typeof (e as { syscall?: unknown }).syscall === "string" ? unusable(folder, (e as Error).message) : e);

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
/** whether the process that made a lock is there still */
export async function lives(o: Owner): Promise<boolean> {
  try { process.kill(o.pid, 0); } catch (e) { if (codeOf(e) !== "EPERM") return false; }
  if (o.proc !== undefined) { const now = procOf(o.pid); return now === undefined || (now.id === o.proc && !now.gone); }
  return o.pipe ? answers(o.nonce) : true;
}

// ---------------------------------------------------------------------------------------------------------------------
// The folder

/** the names that VIZ gives; `made`: those a folder has only once its program is on record */
const OURS = /^(LOCK-|tmp-|PROGRAM-\d+$)/, MADE = /^(log-\d+\.viz|BASE-\d+|STOP-\d+|tail-\d+-\d+\.viz)$/, PROGRAM = /^PROGRAM-(\d+)$/;
/** the file systems of a network, by the number that Linux gives: NFS, SMB, SMB2, CIFS, AFS, Ceph (4.6: FS1 and FS2 do not hold there) */
const REMOTE = new Set([0x6969, 0x517b, 0xfe534d42, 0xff534d42, 0x5346414f, 0x00c36400]);

function prepare(folder: string): void {
  try { fs.mkdirSync(folder); } catch (e) { if (codeOf(e) !== "EEXIST") throw e; }
  if (!fs.statSync(folder).isDirectory()) throw unusable(folder, "it is a file");
  if (process.platform === "win32" ? /^\\\\(?![?.]\\)/.test(fs.realpathSync.native(folder)) : process.platform === "linux" && REMOTE.has(fs.statfsSync(folder).type >>> 0))
    throw unusable(folder, "it is on a network file system, which does not keep what the store rests on (one writer, and a commit on the disk once it is answered)");
}

/** what the store asks of the file system (FS2 of durable-op6.md 4.6, and an exclusive link): tried once, in names that go. Exported for a test */
export function probe(files: EngineFS, nonce: string): string | null {
  const a = `tmp-0-${nonce}-a`, b = `tmp-0-${nonce}-b`;
  files.create(a, Buffer.from("viz"));
  const fd = files.openAppend(a);
  try {
    try { files.link(a, b); } catch (e) { files.unlink(a); return `its file system makes no hard link (${codeOf(e)})`; }
    let twice = true;
    try { files.link(a, b); } catch (e) { twice = codeOf(e) !== "EEXIST"; }
    files.unlink(a); files.unlink(b);
    files.syncDir();
    if (twice) return "its file system makes a hard link to a name that is taken";
    return files.fstat(fd).nlink === 0 ? null : "its file system does not say that an open file lost its last name";
  } finally { files.close(fd); }
}

/** The program a folder is of. `shape`: its contracts and properties, and what the component keeps; `code`: its handlers, as text without
 *  its spaces, which a compiler may write otherwise. Together its `id` */
export interface Program { format: number; vizlang: string; service: string; component: string; shape: string; code: string; id: string }
export function programOf(g: Generated): Program {
  const c = g.component, text = (f: unknown) => String(f).replace(/\s+/g, "");
  const named = (o: Record<string, unknown> | undefined) => Object.keys(o ?? {}).sort();
  // (as JSON has it: what it leaves out, a member that is not given, is no difference)
  const data = JSON.parse(JSON.stringify({ service: g.service, component: { name: c.name, variables: c.variables, per: c.per, timers: c.timers, clocks: c.clocks, lines: c.lines, handlers: named(c.handlers), reads: named(c.reads) } })) as Json;
  const shape = sha256(data), code = sha256([text(c.init), ...[c.handlers, c.reads ?? {}].flatMap((o: Record<string, unknown>) => named(o).flatMap((k) => [k, text(o[k])]))]);
  return { format: 1, vizlang: VERSION, service: String((g.service as { name?: unknown } | null)?.name), component: c.name, shape, code, id: sha256([shape, code]).slice(0, 16) };
}

/** the program on record, with the number of its file; none: a new store */
function recorded(folder: string, files: EngineFS): { n: number; is: Program } | null {
  const names = files.list(), n = Math.max(0, ...names.map((x) => Number(PROGRAM.exec(x)?.[1] ?? 0)));
  if (!n) {
    if (names.some((x) => MADE.test(x))) throw damaged(folder, "the file that names its program (PROGRAM-1) is not there");
    // (what a new disk or an editor leaves there is no one's data)
    const other = names.find((x) => !OURS.test(x) && !x.startsWith(".") && x !== "lost+found");
    if (other !== undefined) throw unusable(folder, `it holds files that are not of a store (${JSON.stringify(other)}): give one that is empty, or that does not exist`);
    return null;
  }
  let is: Program;
  try { is = JSON.parse(Buffer.from(files.read(`PROGRAM-${n}`)).toString("utf8")) as Program; } catch (e) { if (codeOf(e)) throw e; throw damaged(folder, `PROGRAM-${n} cannot be read`); }
  if (is?.format !== 1) throw unusable(folder, "a later version of vizlang wrote it");
  return { n, is };
}

/** refuses a store of another program (D-EVO-1 of roadmap-1.0.md); `replaces` names the one that this program goes on from */
function matches(folder: string, was: Program, is: Program, replaces: string | undefined): void {
  if (was.id === is.id) return;
  // (another version of vizlang may write the same contracts in another form, so then the shape says nothing)
  const other = was.shape !== is.shape && was.vizlang === is.vizlang, values = { stored: was.id, given: is.id, component: was.component };
  if (!other && replaces === was.id) return;
  const text = `holds the state of the component ${was.component} (program ${was.id}), and this is ${is.component === was.component ? "another version of it" : `the component ${is.component}`} (program ${is.id})`;
  throw refused("runtime.store_other_program", folder, `${text}. ${other ? "Its contracts, its properties or its variables are not the same, so that state is none of this program's: give this program a folder of its own"
    : `What is proved of this program holds of a state that it reaches itself. If every state of the other is one that this one may start from, give replaces: ${JSON.stringify(was.id)}`}`, values);
}

/** The store as the runtime has it: the engine, watched for the end of its run, and compacted between two entries */
class Watched implements Store {
  ended = false;
  private due: ReturnType<typeof setImmediate> | undefined;
  constructor(private readonly engine: Engine, private readonly g: number, private readonly end: (e: Ending) => void) {}
  private over(why: Ending["why"], error: Error): void { if (!this.ended) { this.ended = true; this.end({ why, error }); } }
  private on<T>(f: () => T): T {
    try { return f(); } finally { if (this.engine.failure !== undefined && this.engine.failure !== null) this.over("failed", new Error("the files of the store failed", { cause: this.engine.failure })); }
  }
  /** the damage that the looks before the fence met: such a store is refused before this run writes a segment of its own */
  private met: EngineError | undefined;
  look() {
    this.met = undefined;
    try { return this.engine.look(); } catch (e) { if (e instanceof EngineError) this.met = e; throw e; }
  }
  fence(h: number) { if (this.met) throw this.met; return this.on(() => this.engine.fence(h)); }
  read(x: string) { return this.on(() => this.engine.read(x)); }
  commit(x: string, expect: number, g: number, T: Txn): CommitResult {
    const r = this.on(() => this.engine.commit(x, expect, g, T)), { base, log } = this.engine.sizes();
    // (in a turn of its own: an entry reads and commits in one turn, and what is answered waits for no snapshot)
    if (r === "ok" && this.due === undefined && log > Math.max(COMPACT.floor, base)) this.due = setImmediate(() => {
      this.due = undefined;
      try { this.on(() => this.engine.compact()); } catch { /* the run is over, and its host is told */ }
    });
    return r;
  }
  list() { return this.engine.list(); }
  outbox(x: string) { return this.engine.outbox(x); }
  quarantined() { return this.engine.quarantined(); }
  stops() { return this.engine.stops(); }
  stopRecord(g: number) { return this.engine.stopRecord(g); }
  id() { return this.engine.id(); }
  /** the runtime writes its own stop record as it stops, whatever stopped it */
  stop(g: number, notice: Json) {
    try { this.engine.stop(g, notice); } finally { if (g === this.g) this.over("fenced", new Error(`the run stopped: ${String((notice as { reason?: unknown }).reason)}`)); }
  }
  close(): void { this.ended = true; if (this.due !== undefined) clearImmediate(this.due); this.engine.close(); }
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

/** Opens the store of `folder` for one run of `generated`: everything before the runtime's fence. A folder that is refused is as it was
 *  (a new one may have been made). `alive`: for a test */
export async function openFolder(given: string, generated: Generated, replaces?: string, alive = lives): Promise<OpenFolder> {
  // (at once: a host that changes its working folder later has the same store)
  const folder = path.resolve(given), nonce = newNonce(), files = new RealFS(folder), mine = programOf(generated), notices: string[] = [];
  let pipe: net.Server | undefined, g = 0;
  const closing: (() => void)[] = [() => { pipe?.close(); }, () => { if (g) release(files, g); }];
  const end = (): unknown[] => { const errors: unknown[] = []; while (closing.length) try { closing.pop()!(); } catch (e) { errors.push(e); } return errors; };
  try {
    prepare(folder);
    // read before anything is written: a folder of another program, or of no store, is left as it is
    const before = recorded(folder, files);
    if (before) matches(folder, before.is, mine, replaces);
    const why = probe(files, nonce);
    if (why) throw unusable(folder, why);
    if (process.platform === "win32") {
      pipe = net.createServer((s) => { s.on("error", () => { /* gone */ }); s.destroy(); });
      const held = await new Promise<boolean>((ok) => { pipe!.once("error", () => { ok(false); }).listen(pipeOf(nonce), () => { ok(true); }); });
      if (held) pipe.on("error", () => { /* it holds a name, and serves nothing */ }).unref(); else pipe = undefined;
    }
    const engine = new Engine(files, { nonce }), proc = procOf(process.pid)?.id;
    const got = await take(files, { nonce, ...(proc !== undefined ? { proc } : {}), ...(pipe ? { pipe: true } : {}), above: engine.last() }, alive);
    if (!got.ok) throw inUse(folder, got.owner ? `the process ${got.owner.pid} serves it` : got.why, got.owner ? { pid: got.owner.pid, generation: got.g } : {});
    g = got.g;
    // again, under the lock: another run may have been there meanwhile
    const at = recorded(folder, files);
    if (at) matches(folder, at.is, mine, replaces);
    // (a fence makes the first segment before any stop record or side file, and a segment is deleted only once a later file has what it had)
    const names = files.list(), logged = names.some((x) => /^(log-\d+\.viz|BASE-\d+)$/.test(x));
    if (!logged && names.some((x) => MADE.test(x))) throw damaged(folder, "it has the records of earlier runs, and none of their log (log-…, BASE-…)");
    if (!logged) notices.push(`a new store is made in ${JSON.stringify(folder)}: if it was to hold one, stop, and find where it is`);
    if (!at || at.is.id !== mine.id) {
      // (a name that is linked once whole, as every other of the store: never written again)
      const tmp = `tmp-${g}-${nonce}-program`, n = (at?.n ?? 0) + 1;
      files.create(tmp, Buffer.from(canonical(mine as unknown as Json), "utf8"));
      files.link(tmp, `PROGRAM-${n}`); files.unlink(tmp);
      files.syncDir();
      if (at) { files.unlink(`PROGRAM-${at.n}`); notices.push(`the program ${mine.id} of ${mine.component} goes on from the state of the program ${at.is.id}, as the host says (replaces)`); }
    }
    let tell: (e: Ending) => void;
    const over = new Promise<Ending>((ok) => { tell = ok; }), store = new Watched(engine, g, (e) => { tell(e); });
    closing.push(() => { store.close(); });
    return { store, generation: g, notices, over, close: end,
      abandon: (reason) => {
        if (engine.generation() === g) closing.push(() => { store.stop(g, { reason }); });
        end();
      },
      refusal: (e) => {
        const its = engine.failure ?? e;
        if (its instanceof EngineError) return damaged(folder, its.message);
        if (engine.failure !== undefined && engine.failure !== null) return ofFiles(folder, engine.failure);
        return e instanceof Error && e.name === "RunStopped" && engine.generation() !== g ? inUse(folder, "another run took it at the same time") : e;
      } };
  } catch (e) {
    end();
    if (e instanceof SyntaxError) throw damaged(folder, "a lock file cannot be read");
    throw e instanceof EngineError ? damaged(folder, e.message) : ofFiles(folder, e);
  }
}
