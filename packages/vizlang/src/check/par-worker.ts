// A worker of the parallel search (par.ts, docs/design/item11-parallel.md). It builds the program from its texts and
// takes the expansion of exploreKeyed (its `worker` argument). For each chunk: it takes back its tentative entries,
// adopts the entries main's tables gained since its last chunk, then decodes each state, expands it, and writes the
// stored forms of its successors in order. It answers with them, with what it interned past main's tables (tentative),
// and with what each expansion found.
import { MessagePort, resourceLimits, workerData } from "node:worker_threads";
import { parse } from "../lang/parser.js";
import { buildModel } from "../lang/typecheck.js";
import { DslComponent } from "./impl.js";
import { exploreKeyed } from "./keyed.js";
import { TableDelta, recordHash } from "./encode.js";
import type { ParOutcome, ParWorkerApi } from "./par.js";
import type { State } from "../run/step.js";

const { port, sig, slot, dead, beat } = workerData as { port: MessagePort; sig: Int32Array; slot: number; dead: number; beat: number };
/** Progress, for the stall bound of par.ts: bumped when a chunk starts and after each state. */
const alive = () => { Atomics.add(sig, beat, 1); };
let api: ParWorkerApi | null = null;
let fatal: string | null = null;

// an exit (process.exit, an uncaught exception) is told at once; the monitor of par.ts sees every other end
process.on("exit", () => { Atomics.store(sig, dead, 1); Atomics.add(sig, slot, 1); Atomics.notify(sig, slot); });
const reply = (m: unknown, tr: ArrayBuffer[] = []) => { port.postMessage(m, tr); Atomics.add(sig, slot, 1); Atomics.notify(sig, slot); };

/** A growing byte buffer. */
class Out {
  b = new Uint8Array(1 << 16);
  n = 0;
  put(x: Uint8Array): void {
    if (this.n + x.length > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.n + x.length)); nb.set(this.b.subarray(0, this.n)); this.b = nb; }
    this.b.set(x, this.n);
    this.n += x.length;
  }
}
/** A growing column of 32-bit numbers. */
class Nums {
  a = new Uint32Array(1024);
  n = 0;
  push(x: number): void {
    if (this.n === this.a.length) { const na = new Uint32Array(this.a.length * 2); na.set(this.a); this.a = na; }
    this.a[this.n++] = x;
  }
  take(): Uint32Array { return this.a.slice(0, this.n); }
}

const crash = (how: string) => {
  if (how === "throw") { setTimeout(() => { throw new Error("a worker's crash, injected by a test"); }, 0); return; }
  if (how === "oom" && resourceLimits.maxOldGenerationSizeMb) { const keep: number[][] = []; for (;;) keep.push(new Array(1e5).fill(keep.length)); }
  // alive but hung: main's stall bound ends the pool
  if (how === "spin") for (;;) { /* no progress */ }
  if (how === "block") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  process.exit(1);
};

port.on("message", (m: { t: string; [k: string]: unknown }) => {
  if (m.t === "load") {
    api = null; fatal = null;
    try {
      const model = buildModel(parse(m.service as string, "service"), parse(m.component as string, "component"));
      exploreKeyed(model.service, new DslComponent(model.component!, model.service), m.opts as object, (a) => { api = a; });
      if (!api) fatal = "the program has no search without time";
      else if ((api as ParWorkerApi).programKey !== m.programKey || (api as ParWorkerApi).initKey !== m.initKey) {
        fatal = "the sources given are not those of the program checked (another typechecked program or initial state)";
      }
    } catch (e) { fatal = (e as Error).stack ?? String(e); }
    return;
  }
  if (m.t === "free") { api = null; return; }
  if (!api || fatal) { reply({ fatal: fatal ?? "no program" }); return; }
  const { store, expandOne } = api as ParWorkerApi;
  try {
    const bytes = m.bytes as Uint8Array, lens = m.lens as Uint32Array, ns = m.ns as Uint32Array;
    alive();
    store.rollback();
    store.adopt(m.delta as TableDelta);
    store.checkpoint();
    const k = lens.length;
    const per = new Uint32Array(k), out = new Out(), offs = new Nums(), succN = new Nums(), hash = new Nums(), clean = new Nums();
    offs.push(0);
    const info: (ParOutcome & { error?: string })[] = [];
    let done = 0;
    for (let i = 0, o = 0; i < k; o += lens[i], i++) {
      if (Atomics.load(sig, 0)) break;
      let c = 0;
      const n0 = out.n, j0 = succN.n;
      try {
        const s = store.decodeRecord(bytes.subarray(o, o + lens[i])) as State;
        info.push(expandOne(s, ns[i], (nv) => {
          const w = store.writtenView(), ok = store.writtenClean();
          out.put(w);
          offs.push(out.n); succN.push(nv); clean.push(ok ? 1 : 0); hash.push(ok ? recordHash(w, 0, w.length) : 0);
          c++;
        }));
      } catch (e) {
        // main expands this state itself, and meets the error there; the successors written are dropped
        out.n = n0; offs.n = j0 + 1; succN.n = j0; clean.n = j0; hash.n = j0; c = 0;
        info.push({ goals: [], limit: null, failure: null, cut: null, redo: true, error: (e as Error).message });
      }
      per[i] = c;
      done++;
      alive();
      if (i === 0 && typeof m.crash === "string") crash(m.crash);
    }
    const offsA = offs.take(), nA = succN.take(), hA = hash.take(), cA = Uint8Array.from(clean.take()), outA = out.b.slice(0, out.n);
    const tent = store.tentatives();
    const tr = [per, offsA, nA, hA, cA, outA].map((x) => x.buffer as ArrayBuffer);
    for (const r of tent.subs) if (r) tr.push(r.bytes.buffer as ArrayBuffer, r.lens.buffer as ArrayBuffer);
    reply({ done, per, offs: offsA, succN: nA, clean: cA, hash: hA, out: outA, tent, info }, tr);
  } catch (e) {
    fatal = (e as Error).stack ?? String(e);
    reply({ fatal });
  }
});
