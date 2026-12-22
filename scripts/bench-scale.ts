// Sustained throughput of the checker: one corpus program (test/conformance/cases/faults) with its fault budgets
// and queues raised step by step, so the search grows from thousands to millions of states. For each size it prints
// the states, the time, the states per second and the memory: the peak resident memory of the process during the
// search (sampled every 20 ms while the check runs in a worker thread, so it includes the heap, typed arrays and
// every other backing store) minus the resident memory just before `check` starts (the worker has loaded by then,
// and the previous size's worker has exited), and that peak per state. It stops at the first size over
// --max-seconds. With --workers N, the search is the parallel one of N workers (docs/design/item11-parallel.md): the
// worker threads are in the process, so their memory is in the peak. A size where the parallel search did not run, or
// lost its pool and finished serially (`check` does so, with the same result), is marked "serial fallback" with the
// reason, and its row has `parallel: false`: its rate is not one of the parallel search. With --brokers
// native or --brokers reference (docs/design/item3-proof.md, G6), the program is the queue worker of examples/ with the
// property `kept` of the conformance case `broker`, so that it proves, checked in that mode, with its dead letter and its
// jobs at once raised.
//   npm run build && npx tsx scripts/bench-scale.ts [--max-seconds S] [--workers N] [--brokers MODE] [--json out.json]
import fs from "node:fs";
import os from "node:os";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
// the built checker (scripts/built.ts): run npm run build first
import { check, parStats } from "./built.js";

type Size = { f: number; qc: number; qb: number; workers?: number; brokers?: "native" | "reference" };
const FAULTS = "test/conformance/cases/faults/", BROKER = "examples/queue-worker/";
/** The two programs of a size: `f` faults and queues `qc`/`qb`, or with `brokers`, dead_letter `f` and `max` `qc`. */
function programOf(z: Size): [string, string] {
  const read = (p: string) => fs.readFileSync(p, "utf8");
  if (!z.brokers) {
    return [read(FAULTS + "service.viz").replace("queue 3", `queue ${z.qc}`).replace("queue 2", `queue ${z.qb}`)
      .replace("loss 1 on be, dup 1 on be, reorder 1 on be", `loss ${z.f} on be, dup ${z.f} on be, reorder ${z.f} on be`), read(FAULTS + "component.viz")];
  }
  return [read(BROKER + "service.viz").replace("dead_letter 3", `dead_letter ${z.f}`).replace("max 1", `max ${z.qc}`)
    .replace("property handled: never jobs~DeadLetter", "property kept: jobs?Job(b) precedes each jobs~DeadLetter(b)"),
  read(BROKER + "component.viz").replace("int[0..2]", `int[0..${z.f - 1}]`).replace("retries < 2", `retries < ${z.f - 1}`)];
}

if (!isMainThread) {
  const z = workerData as Size;
  const [svc, comp] = programOf(z);
  // the main thread takes its baseline now, after this worker has loaded, and answers when it has
  await new Promise<void>((go) => { parentPort!.once("message", () => go()); parentPort!.postMessage({ ready: true }); });
  const searches = parStats.searches, fallbacks = parStats.fallbacks;
  const t0 = process.hrtime.bigint();
  const r = check(svc, comp, { maxStates: 50_000_000, ...(z.workers ? { workers: z.workers } : {}), ...(z.brokers ? { brokers: z.brokers } : {}) }) as unknown as { result: string; states?: number; kind?: string };
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const m = process.memoryUsage();
  // with workers: whether the parallel search ran to the end (a search started, no pool lost)
  const parallel = z.workers ? parStats.searches > searches && parStats.fallbacks === fallbacks : undefined;
  const fallback = parallel === false ? (parStats.fallbacks > fallbacks ? parStats.lastFallback : "the parallel search did not start") : undefined;
  parentPort!.postMessage({ parallel, fallback, result: r.result + (r.kind ? `/${r.kind}` : ""), states: r.states ?? NaN, ms, heapUsed: m.heapUsed, arrayBuffers: m.arrayBuffers, external: m.external });
} else {
  const args = process.argv.slice(2);
  const maxSeconds = Number(args[args.indexOf("--max-seconds") + 1]) || 60;
  const out = args.includes("--json") ? args[args.indexOf("--json") + 1] : undefined;
  const workers = args.includes("--workers") ? Number(args[args.indexOf("--workers") + 1]) : 0;
  if (args.includes("--workers") && !(Number.isInteger(workers) && workers >= 1 && workers <= 64)) throw new Error("--workers takes a whole number from 1 to 64");
  const brokers = args.includes("--brokers") ? args[args.indexOf("--brokers") + 1] : undefined;
  if (args.includes("--brokers") && brokers !== "native" && brokers !== "reference") throw new Error("--brokers takes native or reference");
  const dir = brokers ? BROKER : FAULTS;
  const sizes: Size[] = brokers ? [{ f: 3, qc: 1, qb: 1 }, { f: 5, qc: 1, qb: 1 }, { f: 1, qc: 2, qb: 1 }, { f: 2, qc: 2, qb: 1 }, { f: 3, qc: 2, qb: 1 }] : [
    { f: 1, qc: 3, qb: 2 }, { f: 2, qc: 3, qb: 2 }, { f: 2, qc: 4, qb: 3 }, { f: 3, qc: 4, qb: 3 },
    { f: 3, qc: 5, qb: 4 }, { f: 4, qc: 5, qb: 4 }, { f: 4, qc: 6, qb: 5 }, { f: 5, qc: 6, qb: 5 },
  ];
  const mib = (b: number) => Math.round(b / 2 ** 20);
  console.log(`machine: ${os.cpus()[0].model.trim()}, Node ${process.version}; program: ${dir}${brokers ? `, --brokers ${brokers}` : ""}${workers ? `; ${workers} workers` : ""}`);
  const rows = [];
  for (const z of sizes) {
    let base = 0, peak = 0;
    let sample: ReturnType<typeof setInterval> | undefined;
    const w = new Worker(new URL("./bench-scale-worker.mjs", import.meta.url), { workerData: { ...z, workers, ...(brokers ? { brokers } : {}) }, resourceLimits: { maxOldGenerationSizeMb: 12000 } });
    const r = await new Promise<{ parallel?: boolean; fallback?: string; result: string; states: number; ms: number; heapUsed: number; arrayBuffers: number; external: number }>((res, rej) => {
      w.on("message", (m) => {
        if (m.ready) {
          base = peak = process.memoryUsage.rss();
          sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 20);
          w.postMessage("go");
        } else res(m);
      });
      w.once("error", rej);
    });
    clearInterval(sample);
    peak = Math.max(peak, process.memoryUsage.rss());
    // the next size's baseline is taken only once this worker has exited and released its memory
    await w.terminate();
    const row = {
      ...(brokers ? { brokers, deadLetter: z.f, max: z.qc } : { faults: z.f, queues: `${z.qc}/${z.qb}` }), ...(workers ? { parallel: r.parallel, ...(r.fallback ? { fallback: r.fallback } : {}) } : {}), result: r.result, states: r.states, ms: Math.round(r.ms), perSec: Math.round(r.states / (r.ms / 1000)),
      peakBytes: peak - base, bytesPerState: Math.round((peak - base) / r.states),
      endHeapUsed: r.heapUsed, endArrayBuffers: r.arrayBuffers, endExternal: r.external,
    };
    rows.push(row);
    console.log(`${brokers ? `dead_letter ${z.f}, max ${z.qc}` : `faults ${z.f}, queues ${z.qc}/${z.qb}`}: ${row.result.padEnd(10)} ${r.states.toLocaleString("en-US").padStart(12)} states ${(r.ms / 1000).toFixed(1).padStart(7)} s ${row.perSec.toLocaleString("en-US").padStart(9)} states/s, peak ${mib(row.peakBytes)} MiB (${row.bytesPerState.toLocaleString("en-US")} B/state)${r.fallback ? `; serial fallback: ${r.fallback}` : ""}`);
    if (r.ms / 1000 > maxSeconds) break;
  }
  if (out) fs.writeFileSync(out, JSON.stringify({ machine: os.cpus()[0].model.trim(), node: process.version, workers, rows }, null, 2));
}
