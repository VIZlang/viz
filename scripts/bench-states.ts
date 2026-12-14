// Benchmark of the checker: states per second of each engine, on every program of the corpus.
//   npm run build && npx tsx scripts/bench-states.ts [--runs N] [--json out.json]
// For each (service, component) pair of examples/, test/conformance/cases/ and test/exactness/, it runs `check`
// with the default engine and with `--engine bdd` (E4) where E4 takes the program, N times each (default 3), and
// keeps the median time. A pair's rate is its states over that median. The total rate is the sum of the states over
// the sum of the times, so large searches weigh as much as they cost. Results that are not a search (a refusal, an
// error) are listed, not counted. The same script measures any later engine: add it to ENGINES.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// the built checker (scripts/built.ts): run npm run build first
import { check } from "./built.js";

const args = process.argv.slice(2);
const runsArg = args.includes("--runs") ? args[args.indexOf("--runs") + 1] : "3";
const runs = Number(runsArg);
if (!Number.isInteger(runs) || runs < 1) { console.error(`--runs takes a whole number of at least 1, got '${runsArg}'`); process.exit(2); }
const out = args.includes("--json") ? args[args.indexOf("--json") + 1] : undefined;

const ROOTS = ["examples", "test/conformance/cases", "test/exactness"];
const pairs: { name: string; svc: string; comp: string }[] = [];
for (const root of ROOTS) {
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".viz"));
    const svc = files.find((f) => f.startsWith("service"));
    if (!svc) continue;
    for (const c of files.filter((f) => f !== svc)) pairs.push({ name: `${dir}/${c}`.replace(/\\/g, "/"), svc: path.join(dir, svc), comp: path.join(dir, c) });
  }
}

const ENGINES: { name: string; opts: Record<string, unknown> }[] = [
  { name: "default", opts: {} },
  { name: "E4 (bdd)", opts: { engine: "bdd" } },
];

type Row = { program: string; engine: string; result: string; states: number; ms: number; perSec: number };
const rows: Row[] = [];
const skipped: { program: string; engine: string; why: string }[] = [];
const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b), m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

for (const p of pairs) {
  const svc = fs.readFileSync(p.svc, "utf8"), comp = fs.readFileSync(p.comp, "utf8");
  for (const e of ENGINES) {
    const times: number[] = [];
    let r: Record<string, unknown> = {};
    try {
      for (let i = 0; i < runs; i++) {
        const t0 = process.hrtime.bigint();
        r = check(svc, comp, { ...e.opts }) as unknown as Record<string, unknown>;
        times.push(Number(process.hrtime.bigint() - t0) / 1e6);
      }
    } catch (err) {
      skipped.push({ program: p.name, engine: e.name, why: (err as Error).message.split("\n")[0] });
      continue;
    }
    const states = typeof r.states === "number" ? r.states : NaN;
    if (!Number.isFinite(states)) { skipped.push({ program: p.name, engine: e.name, why: `${r.result}: ${String(Array.isArray(r.errors) ? (r.errors as { message: string }[]).map((x) => x.message).join("; ") : r.reason ?? "no state count").split("\n")[0]}` }); continue; }
    const ms = median(times);
    rows.push({ program: p.name, engine: e.name, result: String(r.result) + (r.kind ? `/${r.kind}` : ""), states, ms, perSec: states / (ms / 1000) });
  }
}

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
console.log(`machine: ${os.cpus()[0].model}, ${os.cpus().length} threads, Node ${process.version}; median of ${runs} runs\n`);
for (const e of ENGINES) {
  const rs = rows.filter((r) => r.engine === e.name).sort((a, b) => b.states - a.states);
  if (!rs.length) continue;
  const st = rs.reduce((a, r) => a + r.states, 0), ms = rs.reduce((a, r) => a + r.ms, 0);
  console.log(`== ${e.name}: ${rs.length} programs, ${fmt(st)} states in ${fmt(ms)} ms -> ${fmt(st / (ms / 1000))} states/s overall`);
  for (const r of rs) console.log(`  ${fmt(r.perSec).padStart(10)} st/s  ${fmt(r.states).padStart(10)} states  ${r.ms.toFixed(1).padStart(9)} ms  ${r.result.padEnd(28)} ${r.program}`);
  console.log("");
}
if (skipped.length) {
  console.log("not measured (no search to time):");
  for (const s of skipped) console.log(`  ${s.engine.padEnd(9)} ${s.program}: ${s.why.slice(0, 110)}`);
}
if (out) fs.writeFileSync(out, JSON.stringify({ machine: os.cpus()[0].model, node: process.version, runs, rows, skipped }, null, 2));
