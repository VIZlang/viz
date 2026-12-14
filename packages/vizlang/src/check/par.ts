// PO16: the parallel search without time, whose result is the serial one byte for byte (PO18). The design and its
// proof are in docs/design/item11-parallel.md.
//
// An ordered pipeline. The calling thread ("main") keeps the one store. Workers (worker_threads) expand chunks of
// consecutive state ids that are already stored, and send back, per state, the stored forms of its successors in
// order and what else the expansion found (goals, the F6 limit, a failure, a cut). Main merges the chunks strictly in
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
// workers and whose event loop stays free to receive their 'exit' events: main then drops every chunk in flight and
// goes on serially from the first state not merged, which is exact by construction. So does a worker that is alive but
// expands no state for `parallelHooks.stallMs` (two minutes) while main waits for its chunk: main ends the pool.
import { MessageChannel, MessagePort, ResourceLimits, Worker, receiveMessageOnPort } from "node:worker_threads";
import type { CheckOptions, CheckResult } from "./explore.js";
import type { StateStore, TableDelta, TableSizes, Tentative } from "./encode.js";
import type { State } from "../run/step.js";

/** What a worker learns from expanding one state, besides its successors. `redo`: the worker's encoding made a
 *  decision that depends on the ids (a conversation of 2 bytes or less kept in place), so main expands the state
 *  again itself. */
export interface ParOutcome { goals: number[]; limit: string | null; failure: { kind: string; property?: string } | null; cut: string | null; redo: boolean }
/** The worker's side of exploreKeyed: its store (encoder, decoder and replica of the tables), the canonical key of
 *  the initial state (to check that the worker built the same program), and the expansion of one state, whose
 *  successors it writes (as the store's record written) and passes on with their counts of opaque values. */
export interface ParWorkerApi { store: StateStore; initKey: string; expandOne: (s: State, nv: number, emit: (n: number) => void) => ParOutcome }
/** One expanded state, as main merges it: `add(k, parent)` interns successor k (as successor number k of `parent`). */
export interface ParMerged extends ParOutcome { nSucc: number; add: (k: number, parent: number) => void }

interface Ctx {
  store: StateStore;
  initKey: string;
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
  crash?: { chunk: number; how: "exit" | "throw" | "oom" | "spin" | "block" };
  /** the stall bound: a worker that expands no state of the chunk main waits for during this many milliseconds is
   *  taken as lost (section 7.2 of the design note). Two minutes by default; tests make it shorter. */
  stallMs: number;
  /** the workers' resource limits, for a pool made from now on */
  resourceLimits?: ResourceLimits;
} = { serialBelow: 64, minChunk: 16, maxChunk: 512, breakTranscode: false, stallMs: 120_000 };

/** For tests and measurements: what the parallel searches of this process did. */
export const parStats = { searches: 0, chunks: 0, statesSent: 0, serialSteps: 0, redone: 0, records: 0, transcoded: 0, fallbacks: 0, lastFallback: "" };

interface Reply {
  done: number;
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

/** The worker threads are made by the monitor (eval'd CommonJS), whose event loop is free while main waits: it
 *  receives a worker's 'exit' or 'error' event and marks the worker dead in `sig`, waking main. It also makes each
 *  worker's channel to main, and sends main its ends over `ctl`, so that every port crosses threads once (a port
 *  passed on through a thread it was sent to has lost the messages sent back to it). */
const MONITOR = `
const { workerData, Worker, MessageChannel } = require("node:worker_threads");
const { url, n, ctl, sig, dead, beat, ready, limits } = workerData;
const mains = [];
const ws = [];
for (let i = 0; i < n; i++) {
  const ch = new MessageChannel();
  const w = new Worker(new URL(url), { workerData: { port: ch.port2, sig, slot: 1 + i, dead: dead + i, beat: beat + i }, transferList: [ch.port2], ...(limits ? { resourceLimits: limits } : {}) });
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
  if (m.close) { for (const w of ws) w.terminate(); ctl.close(); }
});
`;

/** Slots of `sig`: 0 is the abort flag, 1 + i worker i's counter of answers, DEAD + i whether it is down, BEAT + i
 *  worker i's counter of progress (bumped when a chunk starts and after each state it expands), READY whether the
 *  monitor has sent the ports. */
const DEAD = 128, BEAT = 192, READY = 255;
/** The most workers (the slots of `sig`). */
export const MAX_WORKERS = 64;
class Pool {
  ports: MessagePort[] = [];
  readonly sent: TableSizes[] = [];
  readonly sig = new Int32Array(new SharedArrayBuffer(4 * 256));
  readonly monitor: Worker;
  private readonly ctl: MessagePort;
  constructor(readonly n: number) {
    if (!(Number.isInteger(n) && n >= 1 && n <= MAX_WORKERS)) throw new Error(`the parallel search takes a whole number of workers from 1 to ${MAX_WORKERS}, got ${n}`);
    const ts = import.meta.url.endsWith(".ts");
    // from the TypeScript sources (tests), a bootstrap registers tsx first
    const url = new URL(ts ? "./par-worker.mjs" : "./par-worker.js", import.meta.url).href;
    const ch = new MessageChannel();
    ch.port1.unref();
    this.ctl = ch.port1;
    for (let i = 0; i < n; i++) this.sent.push(empty());
    this.monitor = new Worker(MONITOR, {
      eval: true, workerData: { url, n, ctl: ch.port2, sig: this.sig, dead: DEAD, beat: BEAT, ready: READY, limits: parallelHooks.resourceLimits }, transferList: [ch.port2],
    });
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
  /** the workers found down or failed: their answers are not waited for again */
  readonly lost = new Set<number>();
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
        if ("fatal" in r) { this.lost.add(i); throw new WorkerLost(`worker ${i} could not run: ${r.fatal}`); }
        return r;
      }
      if (this.down(i)) { this.lost.add(i); throw new WorkerLost(`worker ${i} stopped`); }
      const b = Atomics.load(this.sig, BEAT + i), now = Date.now();
      if (b !== beat) { beat = b; since = now; }
      else if (now - since >= stall) { this.lost.add(i); throw new WorkerLost(`worker ${i} stalled: no progress for ${stall} ms`); }
      Atomics.wait(this.sig, slot, v, Math.max(1, Math.min(1000, stall - (now - since))));
    }
  }
  kill(i: number): void { this.ctl.postMessage({ kill: i }); }
  close(): void {
    this.ctl.postMessage({ close: true });
    for (const p of this.ports) p.close();
    this.ctl.close();
  }
}
const empty = (): TableSizes => ({ strs: 0, shapes: 0, subs: new Array<number>(32).fill(0) });
const pools = new Map<number, Pool>();
/** The pool of `n` workers, made now if there is none (for measurements: so that their start is not timed). */
export function parallelPool(n: number): void { if (!pools.has(n)) pools.set(n, new Pool(n)); }
/** Ends every pool's workers (for tests). */
export function disposePools(): void { for (const p of pools.values()) p.close(); pools.clear(); }

export function parallelSearch(n: number, sources: { service: string; component: string }, opts: CheckOptions) {
  return {
    run(ctx: Ctx): CheckResult | null {
      parallelPool(n);
      const pool = pools.get(n)!;
      parStats.searches++;
      const store = ctx.store;
      // the workers are given the program when the first chunk is sent (a search that stays small never waits for them)
      let started = false;
      const start = () => {
        pool.start();
        for (let i = 0; i < n; i++) {
          pool.ports[i].postMessage({
            t: "load", service: sources.service, component: sources.component, initKey: ctx.initKey,
            opts: { maxStates: opts.maxStates, everyOrder: opts.everyOrder, noSplit: opts.noSplit },
          });
          pool.sent[i] = empty();
        }
        started = true;
      };
      const W = n, MAXQ = 2 * W;
      const q: { w: number; lo: number; hi: number; base: TableSizes }[] = [];
      const load = new Array<number>(W).fill(0);
      /** `next`: the first state not merged; `disp`: the first state not sent */
      let next = 0, disp = 0, chunkNo = 0;
      const send = (lo: number, hi: number) => {
        if (!started) start();
        let w = 0;
        for (let i = 1; i < W; i++) if (load[i] < load[w]) w = i;
        const k = hi - lo;
        const lens = new Uint32Array(k), ns = new Uint32Array(k);
        let total = 0;
        for (let i = 0; i < k; i++) { lens[i] = store.record(lo + i).length; ns[i] = store.count(lo + i); total += lens[i]; }
        const bytes = new Uint8Array(total);
        for (let i = 0, o = 0; i < k; i++) { bytes.set(store.record(lo + i), o); o += lens[i]; }
        const delta = store.delta(pool.sent[w]);
        const base = pool.sent[w] = store.sizes();
        chunkNo++;
        const crash = parallelHooks.crash?.chunk === chunkNo ? parallelHooks.crash.how : undefined;
        const tr: ArrayBuffer[] = [bytes.buffer, lens.buffer, ns.buffer];
        for (const r of delta.subs) if (r) tr.push(r.bytes.buffer as ArrayBuffer, r.lens.buffer as ArrayBuffer);
        pool.ports[w].postMessage({ t: "chunk", bytes, lens, ns, delta, crash }, tr);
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
          const rep = pool.receive(h.w);
          q.shift();
          load[h.w]--;
          if (rep.done !== h.hi - h.lo) throw new Error("internal error: a worker of the parallel search stopped a chunk it was not asked to stop");
          const x: Tentative = {
            sb: h.base.strs, ts: rep.tent.strs, hb: h.base.shapes, th: rep.tent.shapes, base: h.base.subs, subs: rep.tent.subs, memo: [], offs: [],
          };
          let b = 0;
          for (let i = 0; i < h.hi - h.lo; i++) {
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
        }
      } catch (e) {
        if (!(e instanceof WorkerLost)) throw e;
        lost = e;
      } finally {
        // the chunks in flight are dropped, the store untouched by them
        if (q.length) {
          Atomics.store(pool.sig, 0, 1);
          // (a worker found lost is not waited for: it may have answered a chunk already read, or none)
          for (const h of q) {
            if (pool.lost.has(h.w)) continue;
            try { pool.receive(h.w); } catch (e) { if (!(e instanceof WorkerLost)) throw e; lost ??= e; }
          }
          q.length = 0;
          Atomics.store(pool.sig, 0, 0);
        }
        if (lost) { pool.close(); pools.delete(n); }
        else if (started) for (const p of pool.ports) p.postMessage({ t: "free" });
      }
      // a worker is lost: every state below `next` is merged, as the serial loop would have it; the serial loop goes on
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
