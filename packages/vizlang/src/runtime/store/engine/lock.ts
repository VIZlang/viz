// The lock by generation (docs/design/durable-proof.md section 7, recommendation 1; docs/design/durable-op6.md 2.1).
// It allocates the generations: the generation `g` of `LOCK-g` is the run's fencing token. What fencing needs of it is
// uniqueness, Lemma G0: no two runs hold one generation. A lock file is made whole in a temporary file of a unique name
// and linked to its name (`link` fails if the name exists), then the directory is listed again; it is never renamed or
// overwritten, and the highest one is never deleted.
import { codeOf, heldUp, type EngineFS } from "./fs.js";

/** what a lock file records of its owner. `proc`: which process the pid was (`procOf` of ../folder.ts), and `pipe`: whether it
 *  holds a pipe of its nonce, both to tell a pid given to another process; a lock without them has the pid alone */
export interface Owner { pid: number; nonce: string; start: number; proc?: string; pipe?: true }
export interface LockOptions {
  /** what the lock file records of its owner */
  pid: number; nonce: string; start?: number;
  /** the judgment "the process `pid` is alive" (`process.kill(pid, 0)` on a real system). A wrong "dead" takes over a
   *  live run, which fencing makes a delay (Lemma D); a wrong "alive" refuses the start: the safe side. */
  alive: (pid: number, owner: Owner, g: number) => boolean;
  proc?: string; pipe?: true;
  /** the highest generation that fenced the store, by its log: the one taken is above it, also when the lock files are gone */
  above?: number;
}
export type Acquired = { ok: true; g: number } | { ok: false; why: string };

const LOCK = /^LOCK-(\d+)$/;
const lockName = (g: number): string => `LOCK-${g}`;
const genOf = (name: string): number => { const m = LOCK.exec(name); return m ? Number(m[1]) : 0; };
const highest = (names: string[]): number => names.reduce((a, n) => Math.max(a, genOf(n)), 0);
/** the generation a leftover file of the lock belongs to: a release mark, or a temporary file */
const leftover = (name: string): number => { const m = /^LOCK-(\d+)(\.released|\.[0-9a-zA-Z]+\.tmp)$/.exec(name); return m ? Number(m[1]) : 0; };

/** a deletion that only cleans: one that another program holds up (Windows) is left, and is harmless: the highest generation counts */
export function unlinkQuiet(fs: EngineFS, name: string): void {
  try { fs.unlink(name); } catch (e) { if (codeOf(e) !== "ENOENT" && codeOf(e) !== "EPERM" && !heldUp(e)) throw e; } // EPERM: on Windows, a name already deleted while open
}

/** the owner that a lock file names. One that is no whole lock is a SyntaxError, whatever it has: nobody can be judged by it */
export function ownerOf(bytes: Uint8Array): Owner {
  const o = JSON.parse(Buffer.from(bytes).toString("utf8")) as Partial<Owner> | null;
  const valid = typeof o === "object" && o !== null && Number.isSafeInteger(o.pid) && o.pid! > 0 && typeof o.nonce === "string" && o.nonce !== ""
    && (o.proc === undefined || typeof o.proc === "string") && (o.pipe === undefined || o.pipe === true);
  if (!valid) throw new SyntaxError("a lock file names no owner");
  return o as Owner;
}

/** Takes the next generation (section 7, recommendation 1): with no lock file, `LOCK-1`; otherwise, if the highest,
 *  `LOCK-g`, is released or its owner is judged dead, `LOCK-(g+1)`; if its owner is alive, the start is refused. */
export function acquire(fs: EngineFS, o: LockOptions): Acquired {
  for (let attempt = 0; attempt < 8; attempt++) {
    const names = fs.list();
    const top = highest(names);
    if (top > 0 && !names.includes(`${lockName(top)}.released`)) {
      let owner: Owner;
      try { owner = ownerOf(fs.read(lockName(top))); }
      catch (e) { if (codeOf(e) === "ENOENT") continue; throw e; } // deleted by the owner of a higher one: list again
      if (o.alive(owner.pid, owner, top)) return { ok: false, why: `generation ${top} is held by a live process (${owner.pid})` };
    }
    // a generation is never taken over: the next one is created (no rename, section 7)
    // (nor one that has a mark and no lock, as a loss of power may leave it: the mark would say of the new lock that it is released)
    const g = Math.max(top, o.above ?? 0, ...names.map((n) => (n.endsWith(".released") ? leftover(n) : 0))) + 1;
    const tmp = `${lockName(g)}.${o.nonce}.tmp`;
    fs.create(tmp, Buffer.from(JSON.stringify({ pid: o.pid, nonce: o.nonce, start: o.start ?? 0, ...(o.proc !== undefined ? { proc: o.proc } : {}), ...(o.pipe ? { pipe: true } : {}) }), "utf8"));
    try { fs.link(tmp, lockName(g)); }
    catch (e) {
      unlinkQuiet(fs, tmp);
      if (codeOf(e) === "EEXIST") return { ok: false, why: `generation ${g} was taken first` };
      if (codeOf(e) === "ENOENT") return { ok: false, why: `generation ${g}: its temporary file was removed by a higher owner` };
      throw e;
    }
    try {
      unlinkQuiet(fs, tmp);
      // the second listing: a slow starter can find generation g free only after a faster one deleted it, and the
      // faster one's file is then higher
      if (highest(fs.list()) > g) { unlinkQuiet(fs, lockName(g)); return { ok: false, why: `a generation above ${g} exists` }; }
      fs.syncDir(); // the lock file durable: a later starter takes a generation above every one that fenced the store
      // the lock files below its own, their release marks and leftover temporary files; never its own
      for (const n of fs.list()) {
        const k = genOf(n) || leftover(n);
        if (k > 0 && k < g) unlinkQuiet(fs, n);
      }
    } catch (e) {
      // (no run has the generation: with no mark the lock would name a process that lives, and refuse each start until it ends. It is marked, not deleted: this start may have
      // deleted lower ones already, and a slow starter that makes one of them again finds by the highest that it is late: Lemma G0)
      try { release(fs, g, o.nonce); } catch { /* the first error is the one to tell */ }
      throw e;
    }
    return { ok: true, g };
  }
  return { ok: false, why: "the lock files kept changing" };
}

/** A clean stop: the release mark beside the run's lock file. Only beside its own: one that was deleted by hand may be another run's now */
export function release(fs: EngineFS, g: number, nonce: string): void {
  let mine = false;
  try { mine = ownerOf(fs.read(lockName(g))).nonce === nonce; } catch (e) { if (!(e instanceof SyntaxError) && codeOf(e) !== "ENOENT") throw e; }
  if (!mine) return;
  try { fs.create(`${lockName(g)}.released`, new Uint8Array(0)); } catch (e) { if (codeOf(e) !== "EEXIST") throw e; }
  fs.syncDir();
}
