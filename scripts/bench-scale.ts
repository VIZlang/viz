// Sustained throughput of the checker: one corpus program (test/conformance/cases/faults) with its fault budgets
// and queues raised step by step, so the search grows from thousands to millions of states. Prints states, time
// and states per second for each size, and stops at the first size over --max-seconds.
//   npx tsx scripts/bench-scale.ts [--max-seconds S] [--json out.json]
import fs from "node:fs";
import os from "node:os";
import { check } from "../packages/vizlang/src/check/oracle.js";

const args = process.argv.slice(2);
const maxSeconds = Number(args[args.indexOf("--max-seconds") + 1]) || 60;
const out = args.includes("--json") ? args[args.indexOf("--json") + 1] : undefined;
const dir = "test/conformance/cases/faults/";
const svc0 = fs.readFileSync(dir + "service.viz", "utf8"), comp = fs.readFileSync(dir + "component.viz", "utf8");
const sizes = [
  { f: 1, qc: 3, qb: 2 }, { f: 2, qc: 3, qb: 2 }, { f: 2, qc: 4, qb: 3 }, { f: 3, qc: 4, qb: 3 },
  { f: 3, qc: 5, qb: 4 }, { f: 4, qc: 5, qb: 4 }, { f: 4, qc: 6, qb: 5 }, { f: 5, qc: 6, qb: 5 },
];
console.log(`machine: ${os.cpus()[0].model.trim()}, Node ${process.version}; program: ${dir}`);
const rows = [];
for (const z of sizes) {
  const svc = svc0.replace("queue 3", `queue ${z.qc}`).replace("queue 2", `queue ${z.qb}`)
    .replace("loss 1 on be, dup 1 on be, reorder 1 on be", `loss ${z.f} on be, dup ${z.f} on be, reorder ${z.f} on be`);
  const t0 = process.hrtime.bigint();
  const r = check(svc, comp, { maxStates: 50_000_000 }) as unknown as { result: string; states?: number; kind?: string };
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const states = r.states ?? NaN;
  const row = { faults: z.f, queues: `${z.qc}/${z.qb}`, result: r.result + (r.kind ? `/${r.kind}` : ""), states, ms: Math.round(ms), perSec: Math.round(states / (ms / 1000)) };
  rows.push(row);
  console.log(`faults ${z.f}, queues ${row.queues}: ${row.result.padEnd(10)} ${states.toLocaleString("en-US").padStart(12)} states ${(ms / 1000).toFixed(1).padStart(7)} s ${row.perSec.toLocaleString("en-US").padStart(9)} states/s, heap ${Math.round(process.memoryUsage().heapUsed / 2 ** 20)} MiB`);
  if (ms / 1000 > maxSeconds) break;
}
if (out) fs.writeFileSync(out, JSON.stringify({ machine: os.cpus()[0].model.trim(), node: process.version, rows }, null, 2));
