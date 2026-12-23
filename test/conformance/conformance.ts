// Conformance suite v0 (AT13 for the 0.x language): for each pair, traces from the model's state graph (harness.ts)
// run against `viz run` and against the runtime with the code `viz gen` wrote; both must agree at every step.
//
//   tsx test/conformance/conformance.ts [--count N] [--http]
//       the examples, the cases in test/conformance/cases, the exactness cases and N random pairs of the differential test (default 100); with --http,
//       the runtime also runs behind its HTTP adapter, every message over a socket
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generate } from "../../packages/vizlang/test/differential/generate.js";
import { REPO_ROOT } from "../lib/run.js";
import { Pair, Transport, allTransitions, compare, inProcess, inProcessOnly, load, loadGenerated, traces } from "./harness.js";

const args = process.argv.slice(2);
const count = Number(args.includes("--count") ? args[args.indexOf("--count") + 1] : 100);
const http = args.includes("--http");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-conformance-"));
const read = (p: string) => fs.readFileSync(p, "utf8");

let pairs = 0, ran = 0, failures = 0, partial = 0, examplesFull = 0;
const missing: string[] = [];

/** A way to reach the runtime: one setup per pair, one session (its own entity) per trace. */
type Net = (p: Pair, g: Awaited<ReturnType<typeof loadGenerated>>) => Promise<{ session(entity: string): Transport; close(): Promise<void> }>;
const nets: [string, Net][] = [["in process", async (p, g) => ({ session: (e) => inProcess(g, p.service, e), close: async () => {} })]];
if (http) {
  const { overHttp } = await import("./http.js");
  nets.push(["http", (p, g) => overHttp(g, p.service)]);
}

async function one(name: string, svc: string, comp: string, example = false) {
  let pair: Pair;
  try { pair = load(svc, comp); } catch (e) {
    // a generated pair that does not typecheck has nothing to run; an example or a case must load
    if (example) { failures++; console.log(`FAIL ${name}: does not load: ${(e as Error).message}`); }
    return;
  }
  pairs++;
  const t = traces(pair);
  if (!t.complete) partial++;
  const g = await loadGenerated(pair, tmp, `${pairs}-${name}`);
  const only = nets.length > 1 && inProcessOnly(name, pair.service);
  for (const [netName, make] of only ? nets.slice(0, 1) : nets) {
    const setup = await make(pair, g);
    let n = 0;
    for (const tr of t.traces) {
      let diff: string | null;
      try { diff = await compare(pair, tr, setup.session(`t${++n}`)); } catch (e) { diff = `error: ${(e as Error).message}`; }
      ran++;
      if (diff) {
        failures++;
        console.log(`FAIL ${name} [${netName}] target "${tr.target}" (${tr.steps.length} steps): ${diff}`);
        if (failures > 50) { console.log("too many failures, stopping"); process.exit(1); }
      }
    }
    await setup.close();
  }
  if (example) {
    const covered = new Set(t.traces.map((x) => x.target));
    const miss = allTransitions(pair.service).filter((x) => !covered.has(x));
    if (!miss.length) examplesFull++;
    else missing.push(...miss.map((m) => `${name}: ${m}`));
    console.log(`  ${name}: ${t.traces.length} traces, ${t.states} states${t.complete ? "" : " (search cut at its budget)"}, ` +
      `${miss.length ? `${miss.length} protocol transition(s) not reached` : "every protocol transition reached"}`);
  }
}

const ex = path.join(REPO_ROOT, "examples");
for (const d of fs.readdirSync(ex).sort()) {
  const dir = path.join(ex, d);
  if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
  for (const f of fs.readdirSync(dir).sort()) {
    if (f.endsWith(".viz") && f !== "service.viz") await one(`examples/${d}/${f}`, read(path.join(dir, "service.viz")), read(path.join(dir, f)), true);
  }
}
const cases = path.join(REPO_ROOT, "test", "conformance", "cases");
for (const d of fs.readdirSync(cases).sort()) {
  const dir = path.join(cases, d);
  await one(`test/conformance/cases/${d}`, read(path.join(dir, "service.viz")), read(path.join(dir, "component.viz")), true);
}
const exact = path.join(REPO_ROOT, "test", "exactness");
for (const d of fs.readdirSync(exact).sort()) {
  const dir = path.join(exact, d);
  if (fs.existsSync(path.join(dir, "service.viz"))) await one(`test/exactness/${d}`, read(path.join(dir, "service.viz")), read(path.join(dir, "component.viz")));
}
for (let seed = 1; seed <= count; seed++) {
  const g = generate(seed);
  await one(`seed ${seed}`, g.service, g.component);
}
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`conformance: ${pairs} pairs, ${ran} trace runs (${nets.map((n) => n[0]).join(", ")}), ${partial} search(es) cut at the budget`);
if (missing.length) console.log(`  protocol transitions of the examples not reached:\n    ${missing.join("\n    ")}`);
if (failures) { console.log(`conformance FAILED: ${failures} difference(s)`); process.exit(1); }
console.log("conformance PASSED: the generated code in the runtime and viz run agree on every trace");
