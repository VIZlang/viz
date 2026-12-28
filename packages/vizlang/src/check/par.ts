// PO16: the parallel search without time, whose result is the serial one byte for byte (PO18). The design and its
// proof are in docs/design/item11-parallel.md.
//
// An ordered pipeline. The calling thread ("main") keeps the one store. Workers (worker_threads) expand chunks of
// consecutive state ids that are already stored, and send back, per state, the stored forms of its successors in
// order and what else the expansion found (goals, the F6 and read limits, a failure, a cut). Main merges the chunks strictly in
// id order and interns each successor where the serial loop (`stepSerial` in keyed.ts) would have, so ids, parents,
// successor numbers, the budget's cut, the first violation and the goals are the serial ones.
//
// The tables. A stored form names strings, shapes and sub-records (the sharing note, 3.1) by ids given in the order
// the serial encoder first meets them. Each worker keeps a replica of main's tables as they were when its chunk was
// sent (what they gained rides on the chunk). An id below those sizes is main's id. What the worker interns past them
// is tentative: main rewrites (`StateStore.transcode`) each record that names a tentative id, making the get-or-create
// calls the serial encoder makes at those tokens, in its order. The worker takes its tentative entries back before
// its next chunk.
//
// Main waits synchronously (Atomics.wait on a shared counter, then receiveMessageOnPort), so that exploreKeyed stays
// a synchronous function. A worker that exits or crashes is seen through a small monitor thread, which owns the
// workers and whose event loop stays free to receive their 'exit' events: main then ends the pool without waiting for
// the chunks in flight and goes on serially from the first state not merged, which is exact by construction. So does a
// worker that is alive but expands no state for `parallelHooks.stallMs` (two minutes) while main waits for its chunk,
// and a pool that cannot be made (worker threads denied). A chunk whose answer would pass `parallelHooks.chunkBytes`
// is stopped by its worker at the state that passes it; main expands that state and the rest of the chunk itself, and
// the pipeline goes on.
import { createHash } from "node:crypto";
import { MessageChannel, MessagePort, ResourceLimits, Worker, receiveMessageOnPort } from "node:worker_threads";
import type { CheckOptions, CheckResult } from "./explore.js";
import type { StateStore, TableDelta, TableSizes, Tentative } from "./encode.js";
import type { RComponent, RService } from "../lang/typecheck.js";
import type { State } from "../run/step.js";

/** What a worker learns from expanding one state, besides its successors. `redo`: the worker's encoding made a
 *  decision that depends on the ids (a conversation of 2 bytes or less kept in place), so main expands the state
 *  again itself. */
/** a state whose expansion would list more combinations than the state budget (F6, item 9) */
export interface StateLimit { code: "limit.ordered_combinations" | "limit.read_arguments"; reason: string }
export interface ParOutcome { goals: number[]; limit: StateLimit | null; failure: { kind: string; property?: string } | null; cut: string | null; redo: boolean }
/** The worker's side of exploreKeyed: its store (encoder, decoder and replica of the tables), the canonical key of
 *  the initial state and the key of the typechecked program (`programKey`; both to check that the worker built the
 *  program main checks), and the expansion of one state, whose successors it writes (as the store's record written)
 *  and passes on with their counts of opaque values. */
export interface ParWorkerApi { store: StateStore; initKey: string; programKey: string; expandOne: (s: State, nv: number, emit: (n: number) => void) => ParOutcome }
/** One expanded state, as main merges it: `add(k, parent)` interns successor k (as successor number k of `parent`). */
export interface ParMerged extends ParOutcome { nSucc: number; add: (k: number, parent: number) => void }

/** The SHA-256 of the typechecked program (the service and the component as `buildModel` gives them, every field,
 *  positions included, maps and sets as their entries in order), computed on main and in each worker: a worker whose
 *  texts build another program refuses them, and so does one that searches brokers with other `layers` (item 3). About 0.1 to 0.4 ms on the programs of the corpus. */
export function programKey(service: RService, component: RComponent, layers: readonly string[] = []): string {
  const text = JSON.stringify([service, component, ...layers], (_k, v: unknown) => {
    if (v instanceof Map) return { map: [...v] };
    if (v instanceof Set) return { set: [...v] };
    if (typeof v === "bigint") return { bigint: String(v) };
    return v;
  });
  return createHash("sha256").update(text).digest("hex");
}

interface Ctx {
  store: StateStore;
  initKey: string;
  programKey: string;
  /** the state budget */
  maxStates: number;
  count: () => number;
  stepSerial: (id: number) => CheckResult | null;
  merge: (id: number, o: ParMerged) => CheckResult | null;
}

/** For tests and measurements only: the chunking, and faults to inject. */
export const parallelHooks: {
  /** a frontier smaller than this, with nothing in flight, is expanded on main */
  serialBelow: number;
  /** the fewest and most states in a chunk */
  minChunk: number; maxChunk: number;
  /** the negative control of the test: records naming tentative ids are taken as they are (wrong on purpose) */
  breakTranscode: boolean;
  /** main has the worker that receives the search's chunk number `chunk` (from 1) terminated right after sending it */
  kill?: { chunk: number };
  /** the worker that receives the search's chunk number `chunk` does this after expanding its first state: exits,
   *  throws from a timer (it dies once the chunk is answered), runs out of memory (needs `resourceLimits`), or hangs
   *  alive, in an endless loop (`spin`) or blocked in Atomics.wait for ever (`block`) */
  crash?: { chunk: number | number[]; how: "exit" | "throw" | "oom" | "spin" | "block" };
  /** making the pool throws, as `new Worker` does where worker threads are denied (the permission model) */
  failPool?: boolean;
  /** the stall bound: a worker that expands no state of the chunk main waits for during this many milliseconds is
   *  taken as lost (section 7.2 of the design note). Two minutes by default; tests make it shorter. */
  stallMs: number;
  /** the workers' resource limits, for a pool made from now on */
  resourceLimits?: ResourceLimits;
  /** the bounds on a chunk's answer: in bytes (its successors' stored forms and 13 bytes per successor), and in
   *  successors past the states the budget still allows when the chunk is sent. A worker stops the chunk at the state
   *  whose successors would pass either, and main expands the rest of the chunk itself (section 7.5 of the design
   *  note). 16 MiB and 4,096 by default; tests make them smaller. */
  chunkBytes: number; chunkSlack: number;
} = { serialBelow: 64, minChunk: 16, maxChunk: 512, breakTranscode: false, stallMs: 120_000, chunkBytes: 16 << 20, chunkSlack: 4096 };

/** For tests and measurements: what the parallel searches of this process did. */
export const parStats = {
  searches: 0, chunks: 0, statesSent: 0, serialSteps: 0, redone: 0, records: 0, transcoded: 0, fallbacks: 0, lastFallback: "",
  /** chunks stopped at `parallelHooks.chunkBytes`, and the largest answer received (bytes, as the bound counts them) */
  bigChunks: 0, maxAnswer: 0,
  /** the programs sent to workers (one per worker given a chunk in a search) */
  loads: 0,
  /** pools made, ended, seen to have exited (their monitor and workers), and not seen to within `closeWaitMs` */
  poolsMade: 0, poolsClosed: 0, poolsGone: 0, closeTimeouts: 0,
};

interface Reply {
  done: number;
  big: boolean; // stopped at the bound: `done` states expanded, the rest left to main
  per: Uint32Array; // successors per state
  offs: Uint32Array; // successor j is out[offs[j] .. offs[j + 1])
  succN: Uint32Array; // its count of opaque values
  clean: Uint8Array; // 1 if it names no tentative id
  hash: Uint32Array; // for a clean one, its hash (recordHash)
  out: Uint8Array;
  tent: TableDelta;
  info: (ParOutcome & { error?: string })[];
}
/** A worker that exited, crashed, or could not build the program: main goes on serially. */
class WorkerLost extends Error {}

/** How deep a plain recursion goes from here on this thread (each frame about 96 bytes). */
export function stackDepth(): number {
  let n = 0;
  const d = (): void => { n++; d(); };
  try { d(); } catch { /* the stack is out */ }
  return n;
}
/** The stack of a worker, in MiB: half the depth main has left where the pool is made, so that an expansion too deep
 *  for main overflows a worker first, and main redoes it (and fails as the serial search does). Node gives a worker
 *  4 MiB by default, four times main's, whatever `--stack-size` main runs with; it keeps 192 KiB of a worker's stack
 *  for itself. Frames differ in size between the tiers of the JIT, so this narrows the gap without closing it
 *  (section 7.3 of the design note). A caller's `resourceLimits.stackSizeMb` wins. */
export function workerStackMb(depth = stackDepth()): number {
  return Math.max(0.375, (depth * 0.5 * 96 + 192 * 1024) / (1 << 20));
}

/** The worker threads are made by the monitor, whose event loop is free while main waits: it receives a worker's
 *  'exit' or 'error' event and marks the worker dead in `sig`, waking main. It also makes each worker's channel to
 *  main, and sends main its ends over `ctl`, so that every port crosses threads once (a port passed on through a
 *  thread it was sent to has lost the messages sent back to it).
 *  The monitor and the workers are eval'd code that loads what it needs with `import()`, which means the same as
 *  CommonJS and as an ES module: so they start whatever format the process gives eval'd code (`--input-type`), and a
 *  worker inherits the process's options (its heap or stack flags) without a file entry, which `--input-type` would
 *  refuse (ERR_INPUT_TYPE_NOT_ALLOWED). */
const MONITOR = `
import("node:worker_threads").then(({ workerData, Worker, MessageChannel }) => {
const { url, n, ctl, sig, dead, beat, ready, gone, limits } = workerData;
// the monitor's last act, once its workers have exited: main waits for it before it starts another pool (settle)
process.on("exit", () => { Atomics.store(sig, gone, 1); Atomics.notify(sig, gone); });
const mains = [];
const ws = [];
for (let i = 0; i < n; i++) {
  const ch = new MessageChannel();
  const w = new Worker("import(" + JSON.stringify(url) + ")", { eval: true, workerData: { port: ch.port2, sig, slot: 1 + i, dead: dead + i, beat: beat + i }, transferList: [ch.port2], ...(limits ? { resourceLimits: limits } : {}) });
  const down = () => { Atomics.store(sig, dead + i, 1); Atomics.add(sig, 1 + i, 1); Atomics.notify(sig, 1 + i); };
  w.on("exit", down);
  w.on("error", down);
  ws.push(w);
  mains.push(ch.port1);
}
ctl.postMessage({ ports: mains }, mains);
Atomics.store(sig, ready, 1);
Atomics.notify(sig, ready);
ctl.on("message", (m) => {
  if (m.kill !== undefined) ws[m.kill].terminate();
  // terminate() settles once the worker's thread has stopped (its 'exit' event); then the monitor exits too
  if (m.close) { ctl.close(); Promise.all(ws.map((w) => w.terminate())).then(() => process.exit(0), () => process.exit(0)); }
});
});
`;

/** Slots of `sig`: 0 is the abort flag, 1 + i worker i's counter of answers, DEAD + i whether it is down, BEAT + i
 *  worker i's counter of progress (bumped when a load or a chunk starts, after a load and after each state it
 *  expands), READY whether the monitor has sent the ports, GONE whether the monitor has exited (after its workers). */
/** The most workers (the slots of `sig`). */
export const MAX_WORKERS = 64;
// each range follows the one before, MAX_WORKERS long, so no worker's slot is another's or a flag
const DEAD = 1 + MAX_WORKERS, BEAT = DEAD + MAX_WORKERS, GONE = BEAT + MAX_WORKERS, READY = GONE + 1, SLOTS = READY + 1;
/** The layout of `sig`, for the tests: the first slot of each range and the size. */
export const sigLayout = { answers: 1, dead: DEAD, beat: BEAT, gone: GONE, ready: READY, slots: SLOTS };
class Pool {
  ports: MessagePort[] = [];
  readonly sent: TableSizes[] = [];
  readonly sig = new Int32Array(new SharedArrayBuffer(4 * SLOTS));
  readonly monitor: Worker;
  private readonly ctl: MessagePort;
  /** Throws if the monitor thread cannot be made (worker threads denied); then nothing of the pool is left open. */
  constructor(readonly n: number) {
    const ts = import.meta.url.endsWith(".ts");
    // from the TypeScript sources (tests), a bootstrap registers tsx first
    const url = new URL(ts ? "./par-worker.mjs" : "./par-worker.js", import.meta.url).href;
    const ch = new MessageChannel();
    ch.port1.unref();
    this.ctl = ch.port1;
    for (let i = 0; i < n; i++) this.sent.push(empty());
    try {
      if (parallelHooks.failPool) throw new Error("worker threads denied (injected by a test)");
      this.monitor = new Worker(MONITOR, {
        eval: true, workerData: { url, n, ctl: ch.port2, sig: this.sig, dead: DEAD, beat: BEAT, ready: READY, gone: GONE, limits: { stackSizeMb: workerStackMb(), ...parallelHooks.resourceLimits } }, transferList: [ch.port2],
      });
    } catch (e) {
      ch.port1.close(); ch.port2.close();
      throw e;
    }
    parStats.poolsMade++;
    this.monitor.unref();
    // nothing to do with these events but to take them (an 'error' without a listener would end the process)
    this.monitor.on("error", () => { this.broken = true; });
    this.monitor.on("exit", () => { this.broken = true; });
  }
  broken = false;
  /** The ports to the workers, once the monitor has made them (it may take a moment after the pool is made). */
  start(): void {
    if (this.ports.length) return;
    const t0 = Date.now();
    for (;;) {
      const m = receiveMessageOnPort(this.ctl);
      if (m) {
        this.ports = (m.message as { ports: MessagePort[] }).ports;
        for (const p of this.ports) p.unref();
        return;
      }
      // the monitor runs a few lines before it answers: a minute without them means it cannot start
      if (this.broken || Date.now() - t0 > 60_000) { this.broken = true; throw new WorkerLost("the workers of the parallel search did not start"); }
      Atomics.wait(this.sig, READY, 0, 1000);
    }
  }
  down(i: number): boolean { return this.broken || Atomics.load(this.sig, DEAD + i) !== 0; }
  /** Worker i's next message. A worker that shows no progress (its counter at BEAT + i unchanged) for
   *  `parallelHooks.stallMs` is taken as lost: it is alive, but hung (a worker that loops for ever in an expansion
   *  would make the serial loop loop for ever too, by (D); this is for a hang of the worker's own). */
  receive(i: number): Reply {
    const slot = 1 + i, port = this.ports[i], stall = parallelHooks.stallMs;
    let beat = Atomics.load(this.sig, BEAT + i), since = Date.now();
    for (;;) {
      const v = Atomics.load(this.sig, slot);
      const m = receiveMessageOnPort(port);
      if (m) {
        const r = m.message as Reply | { fatal: string };
        if ("fatal" in r) { throw new WorkerLost(`worker ${i} could not run: ${r.fatal}`); }
        return r;
      }
      if (this.down(i)) { throw new WorkerLost(`worker ${i} stopped`); }
      const b = Atomics.load(this.sig, BEAT + i), now = Date.now();
      if (b !== beat) { beat = b; since = now; }
      else if (now - since >= stall) { throw new WorkerLost(`worker ${i} stalled: no progress for ${stall} ms`); }
      Atomics.wait(this.sig, slot, v, Math.max(1, Math.min(1000, stall - (now - since))));
    }
  }
  kill(i: number): void { this.ctl.postMessage({ kill: i }); }
  /** Asks the monitor to end the workers, and returns at once: what they still send is never read (their ports are
   *  closed, and a later search makes a new pool, with new workers and new ports). The pool is then `closing` until
   *  its monitor has exited, after its workers: `settle` waits for that before another pool starts. */
  close(): void {
    parStats.poolsClosed++;
    Atomics.store(this.sig, 0, 1); // the abort flag: a worker in a chunk stops at its next state
    this.ctl.postMessage({ close: true });
    for (const p of this.ports) p.close();
    this.ctl.close();
    closing.push(this);
  }
  /** Whether the monitor has exited (it does so once each of its workers has). */
  gone(): boolean { return Atomics.load(this.sig, GONE) !== 0; }
}
/** The pools ended whose threads may still run. */
const closing: Pool[] = [];
/** How long `settle` waits for the pools ended to exit, in all (ten seconds; ending a pool takes milliseconds). */
const CLOSE_WAIT_MS = 10_000;
/** Waits, blocking, until every pool ended has exited (its monitor and its workers), at most `CLOSE_WAIT_MS` in all;
 *  one that has not by then is no longer waited for (its threads end on their own; they hold no state of main's). */
function settle(): void {
  const end = Date.now() + CLOSE_WAIT_MS;
  for (const p of closing) {
    for (let now = Date.now(); !p.gone() && now < end; now = Date.now()) Atomics.wait(p.sig, GONE, 0, end - now);
    if (p.gone()) parStats.poolsGone++;
    else parStats.closeTimeouts++;
  }
  closing.length = 0;
}
const empty = (): TableSizes => ({ strs: 0, shapes: 0, subs: new Array<number>(32).fill(0) });
/** The idle pool, kept for the next search with the same number of workers; at most one is kept. */
let idle: Pool | null = null;
const checkCount = (n: number) => {
  if (!(Number.isInteger(n) && n >= 1 && n <= MAX_WORKERS)) throw new Error(`the parallel search takes a whole number of workers from 1 to ${MAX_WORKERS}, got ${n}`);
};
/** The pool of `n` workers: the idle one if it has `n` workers; otherwise the idle pool is ended, and a pool made
 *  once every pool ended has exited (`settle`). Throws if it cannot be made. Called with no search running (a search
 *  takes the pool it uses out of `idle`). */
function takePool(n: number): Pool {
  checkCount(n);
  if (idle && idle.n === n && !idle.broken) { const p = idle; idle = null; return p; }
  disposePools();
  return new Pool(n);
}
/** Makes the pool of `n` workers now, and keeps it idle (for measurements: so that its start is not timed). */
export function parallelPool(n: number): void { idle = takePool(n); }
/** Ends the idle pool's workers, if there is one, and returns once they and every pool ended before have exited (at
 *  most ten seconds in all): synchronous, it blocks its thread meanwhile (milliseconds). The workers do not keep the
 *  process alive; this frees their threads and memory at once. */
export function disposePools(): void {
  if (idle) { idle.close(); idle = null; }
  settle();
}

export function parallelSearch(n: number, sources: { service: string; component: string }, opts: CheckOptions) {
  checkCount(n);
  return {
    run(ctx: Ctx): CheckResult | null {
      parStats.searches++;
      const store = ctx.store;
      // the pool is taken when the first chunk is sent (a search that stays small never makes or waits for it); a pool
      // that cannot be made is a fall back, as a lost worker is
      let pool: Pool | null = null;
      let started = false;
      const start = (): Pool => {
        let p: Pool;
        try { p = takePool(n); }
        catch (e) { throw new WorkerLost(`the workers of the parallel search could not be made: ${(e as Error).message}`); }
        pool = p;
        p.start();
        started = true;
        return p;
      };
      /** Whether worker i was given the program in this search: it is, just before its first chunk. So a worker gets
       *  no program it does not expand, and none waits in its queue: by the end of a search whose pool is kept, each
       *  worker given the program has answered its chunks, so it has built the program first. */
      const loaded = new Array<boolean>(n).fill(false);
      const giveProgram = (p: Pool, i: number) => {
        p.ports[i].postMessage({
          t: "load", service: sources.service, component: sources.component, initKey: ctx.initKey, programKey: ctx.programKey,
          opts: { maxStates: opts.maxStates, everyOrder: opts.everyOrder, stepRuns: opts.stepRuns, noSplit: opts.noSplit, brokers: opts.brokers },
        });
        p.sent[i] = empty(); // its replica of the tables starts empty
        loaded[i] = true;
        parStats.loads++;
      };
      const W = n, MAXQ = 2 * W;
      const q: { w: number; lo: number; hi: number; base: TableSizes }[] = [];
      const load = new Array<number>(W).fill(0);
      /** `next`: the first state not merged; `disp`: the first state not sent */
      let next = 0, disp = 0, chunkNo = 0;
      const use = (): Pool => pool!;
      const send = (lo: number, hi: number) => {
        const pool = started ? use() : start();
        let w = 0;
        for (let i = 1; i < W; i++) if (load[i] < load[w]) w = i;
        if (!loaded[w]) giveProgram(pool, w);
        const k = hi - lo;
        const lens = new Uint32Array(k), ns = new Uint32Array(k);
        let total = 0;
        for (let i = 0; i < k; i++) { lens[i] = store.record(lo + i).length; ns[i] = store.count(lo + i); total += lens[i]; }
        const bytes = new Uint8Array(total);
        for (let i = 0, o = 0; i < k; i++) { bytes.set(store.record(lo + i), o); o += lens[i]; }
        const delta = store.delta(pool.sent[w]);
        const base = pool.sent[w] = store.sizes();
        chunkNo++;
        const cc = parallelHooks.crash?.chunk;
        const crash = cc === chunkNo || (Array.isArray(cc) && cc.includes(chunkNo)) ? parallelHooks.crash!.how : undefined;
        const tr: ArrayBuffer[] = [bytes.buffer, lens.buffer, ns.buffer];
        for (const r of delta.subs) if (r) tr.push(r.bytes.buffer as ArrayBuffer, r.lens.buffer as ArrayBuffer);
        // the bounds of the answer: the budget can take `maxStates + 1 - count()` more states (the last passes it), so a
        // chunk with many more successors than that most likely ends the search inside it, where the serial step stops
        // writing successors; past them the worker stops, and main expands the rest
        const records = Math.max(0, ctx.maxStates + 1 - ctx.count()) + parallelHooks.chunkSlack;
        pool.ports[w].postMessage({ t: "chunk", bytes, lens, ns, delta, crash, bound: parallelHooks.chunkBytes, records }, tr);
        if (parallelHooks.kill?.chunk === chunkNo) pool.kill(w);
        load[w]++;
        parStats.chunks++; parStats.statesSent += k;
        q.push({ w, lo, hi, base });
      };
      let lost: WorkerLost | null = null;
      try {
        for (;;) {
          if (q.length === 0) {
            const cnt = ctx.count();
            if (next >= cnt) return null;
            if (cnt - next < parallelHooks.serialBelow) {
              parStats.serialSteps++;
              const r = ctx.stepSerial(next);
              next++; disp = next;
              if (r) return r;
              continue;
            }
          }
          while (q.length < MAXQ) {
            const avail = ctx.count() - disp;
            if (avail <= 0 || (avail < parallelHooks.minChunk && q.length > 0)) break;
            const size = Math.min(avail, parallelHooks.maxChunk, Math.max(parallelHooks.minChunk, Math.ceil(avail / (MAXQ - q.length))));
            send(disp, disp + size);
            disp += size;
          }
          const h = q[0];
          const rep = use().receive(h.w);
          q.shift();
          load[h.w]--;
          if (rep.big ? rep.done >= h.hi - h.lo : rep.done !== h.hi - h.lo) throw new Error("internal error: a worker of the parallel search stopped a chunk it was not asked to stop");
          parStats.maxAnswer = Math.max(parStats.maxAnswer, rep.out.length + 13 * rep.succN.length);
          const x: Tentative = {
            sb: h.base.strs, ts: rep.tent.strs, hb: h.base.shapes, th: rep.tent.shapes, base: h.base.subs, subs: rep.tent.subs, memo: [], offs: [],
          };
          let b = 0;
          for (let i = 0; i < rep.done; i++) {
            const id = h.lo + i, inf = rep.info[i], b0 = b;
            b += rep.per[i];
            let r: CheckResult | null;
            // an error of the expansion, or an encoding that depends on the ids: main expands the state itself, which
            // is the serial step (and throws the serial error)
            if (inf.error !== undefined || inf.redo) { parStats.redone++; r = ctx.stepSerial(id); }
            else {
              r = ctx.merge(id, {
                ...inf,
                nSucc: rep.per[i],
                add: (k, parent) => {
                  const j = b0 + k, a = rep.offs[j], e = rep.offs[j + 1];
                  parStats.records++;
                  if (rep.clean[j] || parallelHooks.breakTranscode) store.internFrom(rep.out, a, e, rep.clean[j] ? rep.hash[j] : -1, rep.succN[j], parent, k);
                  else { parStats.transcoded++; store.transcode(rep.out, a, e, x); store.intern(rep.succN[j], parent, k); }
                },
              });
            }
            next = id + 1;
            if (r) return r;
          }
          // a chunk stopped at its bound: main expands the state that passed it and the rest of the chunk, serially (the
          // serial step from the first state not merged, as after a redo); the chunks after it are merged as they come
          if (rep.big) {
            parStats.bigChunks++;
            for (let id = h.lo + rep.done; id < h.hi; id++) {
              parStats.redone++;
              const r = ctx.stepSerial(id);
              next = id + 1;
              if (r) return r;
            }
          }
        }
      } catch (e) {
        if (!(e instanceof WorkerLost)) throw e;
        lost = e;
      } finally {
        // The chunks in flight are dropped, the store untouched by them. Their answers are not waited for: the pool is
        // ended (a lost worker, or chunks in flight at a result or an error) and the next search makes another, so no
        // answer of this search can reach it. A pool with nothing in flight is kept idle for the next search.
        const p = pool as Pool | null;
        if (p) {
          if (lost || q.length || p.broken) p.close();
          else {
            for (let i = 0; i < n; i++) if (loaded[i]) p.ports[i].postMessage({ t: "free" });
            if (idle) (idle as Pool).close();
            idle = p;
          }
        }
        q.length = 0;
      }
      // the pool is lost: every state below `next` is merged, as the serial loop would have it; the serial loop goes on
      parStats.fallbacks++;
      parStats.lastFallback = lost!.message;
      for (let id = next; id < ctx.count(); id++) {
        const r = ctx.stepSerial(id);
        if (r) return r;
      }
      return null;
    },
  };
}
