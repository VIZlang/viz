// The worker of scripts/bench.ts, in plain JavaScript so that nothing but the built checker runs in it: it loads the
// build of the checkout it is given (packages/vizlang/dist), receives one program, waits for the signal, checks it
// and reports the verdict, the states and the time.
import { parentPort, workerData } from "node:worker_threads";
import { pathToFileURL } from "node:url";

const { oracle, svc, comp, opts } = workerData;
const { check } = await import(pathToFileURL(oracle).href);
await new Promise((go) => { parentPort.once("message", () => go()); parentPort.postMessage({ ready: true }); });
const t0 = process.hrtime.bigint();
let out;
try {
  const r = check(svc, comp, { maxStates: 20_000_000, ...opts });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  out = { result: r.result + (r.kind ? `/${r.kind}` : ""), states: r.states ?? NaN, ms };
  // a checker older than an option ignores it and answers with its default: that run measured something else
  const kept = { engine: r.engine, brokers: r.search?.brokers };
  const ignored = r.result === "error" ? [] : Object.keys(opts).filter((k) => kept[k] !== opts[k]);
  if (ignored.length) out = { result: "no such option", states: NaN, ms: NaN, error: `this checker ignores ${ignored.join(", ")}` };
  else if (r.errors) out.error = r.errors.map((e) => e.message).join("; ").slice(0, 200);
  else if (r.detail) out.error = String(r.detail).slice(0, 120);
  else if (r.reason) out.error = String(r.reason).slice(0, 160);
} catch (e) {
  out = { result: "crash", states: NaN, ms: NaN, error: String(e && e.message).slice(0, 200) };
}
parentPort.postMessage(out);
