// What a job costs while other jobs wait at the broker (docs/design/f9-redelivery-proof.md, 9.3 and R5). It measures and checks nothing,
// so it is no gate: the numbers are of the machine. For each number of waiting keys it prints the time of a job, in process and in the
// durable runtime over the memory store; `kept`: the broker has those jobs still (a `Nack`), `acknowledged`: it has them no more.
//   npx tsx scripts/bench-kept.ts [0,300,600]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../test/conformance/harness.js";
import { DurableRuntime } from "../packages/vizlang/src/runtime/durable/index.js";
import { type Outbound, Runtime } from "../packages/vizlang/src/runtime/index.js";
import { MemoryStore } from "../packages/vizlang/src/runtime/store/memory.js";

const service = `type K = opaque
type B = opaque
contract Deliver {
  key m: K
  message Job(b: B)
  message Ack
  message Nack
  queue 1
  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> R }
}
service S {
  provides jobs: Deliver max 2
  external ok(m: K): bool
  faults { redeliver on jobs, dead_letter 3 on jobs }
}`;
const component = `component C for S { on jobs[m]?Job(b) { if ok(m) { send jobs[m]!Ack } else { send jobs[m]!Nack } } }`;
const JOBS = 60, numbers = (process.argv[2] ?? "0,300,600").split(",").map(Number);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-f9-cost-"));
try {
  const generated = await loadGenerated(load(service, component), tmp, "cost");
  for (const host of ["in process", "durable"] as const) for (const n of numbers) for (const how of n ? ["kept", "acknowledged"] as const : ["kept"] as const) {
    let ok = how === "acknowledged";
    const sent: Outbound[] = [], externals = { ok: () => ok };
    let job: (id: string) => void;
    if (host === "durable") {
      const rt = new DurableRuntime(generated, { store: new MemoryStore(), generation: 1, externals, transport: (h) => { h.done("taken"); } });
      rt.start();
      job = (id) => { rt.receive("e", "jobs", "Job", ["#b"], { id, key: `#${id}`, delivery: 1, ack: () => {} }); };
    } else {
      const rt = new Runtime(generated, { externals, output: (o) => { sent.push(o); } });
      job = (id) => { rt.receive("e", "jobs", "Job", ["#b"], { id, key: `#${id}`, delivery: 1 }); for (const o of sent.splice(0)) rt.settle("e", o.port, o.id); };
    }
    for (let k = 0; k < n; k++) job(`before${k}`);
    ok = true;
    const t = performance.now();
    for (let k = 0; k < JOBS; k++) job(`job${k}`);
    console.log(`${host}, ${n} ${how}: ${((performance.now() - t) / JOBS).toFixed(1)} ms a job`);
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
