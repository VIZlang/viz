// PO9, Q2: the work of one step in `viz run` and the runtime is linear in what the handler executes. For n = 1,000
// and n = 10,000 entries of a map, it times one step of each handler below, in the interpreter (`viz run`) and in the
// generated module (the runtime), and counts the handler runs of the step (1 with inline answers):
//   - calls: a `for` over the map in its normal order, one call to an external per entry (n calls);
//   - pure:  the same with a `pure` external, n distinct arguments (n memo entries);
//   - put:   a `for` that puts one entry per entry into a second map (n insertions).
// Linear work takes about 10 times as long at 10,000 as at 1,000; quadratic work, about 100 times.
//   npx tsx scripts/bench-linear.ts [--runs N]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "../packages/vizlang/src/lang/parser.js";
import { buildModel } from "../packages/vizlang/src/lang/typecheck.js";
import { DslComponent } from "../packages/vizlang/src/check/impl.js";
import { Semantics, State, entryTimersOf } from "../packages/vizlang/src/run/step.js";
import { componentImpl } from "../packages/vizlang/src/runtime/index.js";
import { load, loadGenerated } from "../test/conformance/harness.js";

const args = process.argv.slice(2);
const runs = args.includes("--runs") ? Number(args[args.indexOf("--runs") + 1]) : 3;
if (!Number.isInteger(runs) || runs < 1) { console.error("--runs takes a whole number of at least 1"); process.exit(2); }

const svc = `
contract C {
  message Calls
  message Pure
  message Put
  protocol { initial I  I ? Calls -> I  I ? Pure -> I  I ? Put -> I }
}
service S {
  provides cli: C
  external p(x: int[0..100000]): bool
  external pure q(x: int[0..100000]): bool
}
`;
const comp = (n: number) => `
component K for S {
  var m: map int[0..100000] -> { a: int[0..1] } max ${n}
  var r: map int[0..100000] -> { b: bool } max ${n}
  var hits: int[0..1]
  on cli?Calls { for x in m { if p(x) { hits = 1 } } }
  on cli?Pure { for x in m { if q(x) { hits = 1 } } }
  on cli?Put { for x in m { r[x] = { b: true } } }
}
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-bench-linear-"));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const rows: { n: number; impl: string; handler: string; ms: number; runs: number }[] = [];
for (const n of [1000, 10000]) {
  const model = buildModel(parse(svc, "service"), parse(comp(n), "component"));
  const dsl = new DslComponent(model.component!, model.service);
  const g = await loadGenerated(load(svc, comp(n)), dir, `lin${n}`);
  const impls = { interpreter: dsl, generated: componentImpl(g) };
  for (const [name, base] of Object.entries(impls)) {
    let handlerRuns = 0;
    const impl = { ...dsl, init: () => dsl.init(), hasHandler: (p: string, m: string) => base.hasHandler(p, m), variables: () => dsl.variables(), declaration: () => dsl.declaration(),
      run: (...a: unknown[]) => { handlerRuns++; return (base.run as (...x: unknown[]) => unknown)(...a); } };
    const sem = new Semantics(model.service, impl as never, { timers: [], entryTimers: entryTimersOf(dsl.variables()), keepMemo: true });
    const s0 = (sem.initial() as { state: State }).state;
    s0.v.m = Array.from({ length: n }, (_, i) => [i, { a: 0 }]) as never;
    for (const msg of ["Calls", "Pure", "Put"]) {
      const sent = sem.step(s0, { type: "env_send", port: "cli", msg, values: [] });
      if (sent.k !== "ok") throw new Error(`env_send ${msg}: ${sent.k}`);
      const times: number[] = [];
      let perStep = 0;
      for (let k = 0; k < runs; k++) {
        handlerRuns = 0;
        const t0 = performance.now();
        const r = sem.step(sent.state, { type: "deliver", port: "cli" }, (_name, a) => (a[0] as number) % 2 === 0);
        times.push(performance.now() - t0);
        if (r.k !== "ok") throw new Error(`deliver ${msg}: ${r.k}`);
        perStep = handlerRuns;
      }
      rows.push({ n, impl: name, handler: msg, ms: median(times), runs: perStep });
    }
  }
}
fs.rmSync(dir, { recursive: true, force: true });
console.log("handler  impl         n=1,000   n=10,000  ratio  handler runs per step");
for (const impl of ["interpreter", "generated"]) {
  for (const h of ["Calls", "Pure", "Put"]) {
    const a = rows.find((x) => x.n === 1000 && x.impl === impl && x.handler === h)!;
    const b = rows.find((x) => x.n === 10000 && x.impl === impl && x.handler === h)!;
    console.log(`${h.padEnd(8)} ${impl.padEnd(12)} ${a.ms.toFixed(1).padStart(7)} ms ${b.ms.toFixed(1).padStart(8)} ms ${(b.ms / a.ms).toFixed(1).padStart(6)}  ${a.runs}, ${b.runs}`);
  }
}
