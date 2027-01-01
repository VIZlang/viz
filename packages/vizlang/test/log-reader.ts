// The reader of a log in the runtime (src/runtime/log/reader.ts; docs/design/log-proof.md, RD1 to RD7), on the reference store.
//   crash     two programs that read and append, and a third that reads what they append: a run without a fault, and the same one killed at each
//             point where it can be, and with no room at each of its commits, comes to the same logs, the same states and the same answers
//   controls  the same with the log's part in a second commit, or before the step's: a run that is killed between the two shows it
//   port      one port with the most general component, for every closed contract: each step of the reader and the runtime beside the model
//   tsx test/log-reader.ts [section...]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as native from "../src/runtime/log/native.js";
import * as reader from "../src/runtime/log/reader.js";
import * as rules from "../src/runtime/log/rules.js";
import * as runtime from "../src/runtime/index.js";
import * as store from "../src/runtime/store/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { type Size, ports, search, zero } from "./log-reader-port.js";
import { ALL, COPY, type Kit, type Program, SINK, type Setting, type Source, World } from "./log-reader-world.js";

const KIT: Kit = { reader, rules, native, runtime, store };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-reader-"));
let failed = 0;
const asked = process.argv.slice(2).filter((a) => !a.startsWith("--")), only = (section: string): boolean => !asked.length || asked.includes(section);
const took = (t0: number): string => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
const ok = (c: boolean, what: string): boolean => { if (!c) { failed++; console.log(`FAIL ${what}`); } return c; };

async function program(s: Source, name: string | undefined, reads: Record<string, string>, appends: Record<string, string>): Promise<Program> {
  const pair = load(s.service, s.component);
  return { ...(name !== undefined && { name }), service: pair.service, component: pair.component, generated: await loadGenerated(pair, dir, `p_${pair.component.name}`), reads, appends };
}
const copy = await program(COPY, "copy", { jobs: "in" }, { out: "out", tries: "tries" });
const all = await program(ALL, "all", { jobs: "in" }, { out: "out" });
const sink = await program(SINK, "sink", { jobs: "out" }, {});

/** what goes in, and the clients */
function script(w: World, n = 0): void {
  const copyOf = w.served.find((s) => s.name === "copy"), allOf = w.served.find((s) => s.name === "all");
  const put = (key: string, body: string, at: number): void => { if (w.ever.get("in")!.length > at) return; if (w.logs.append("in", [{ log: "in", key: JSON.stringify(key), body: ["Entry", body] }] as never) === "full") put(key, body, at); };
  ["a:1", "a:n1", "b:1", "a:w1", "b:n2", "c:w2", "a:3", "b:w3"].forEach((t, i) => { const [k, b] = t.split(":"); put(`#${k}`, `#${b}.${n}`, i); });
  const go = (): void => { if (allOf) for (let i = 0; i < 4; i++) { w.client(allOf, "one", "adm", "Go", []); w.quiet(); } };
  w.quiet();
  if (copyOf) { const r = w.client(copyOf, "a", "adm", "Put", ["#client"], { id: "client-1" }); if (r === "room") w.client(copyOf, "a", "adm", "Put", ["#client"], { id: "client-1" }); }
  w.quiet(); go(); w.end();
}
function run(programs: Program[], o: Setting = {}): World { return new World(KIT, programs, o).all((w) => script(w)); }

try {
  if (only("port")) for (const size of [{ records: 2, keys: 1, max: 1 }] as Size[]) {
    const t0 = performance.now(), all = ports(size.max), count = zero();
    for (const p of all) { const r = search(KIT, p, size, count); if (!ok(r === null, `port: ${r}`) && failed > 3) break; }
    console.log(`port, ${size.records} records, ${size.keys} keys: ${all.length} contracts, ${count.steps} steps (${count.again} given again, ${count.marks} markers, ${count.later} later answers, ${count.timeouts} timeouts, ${count.between} with a record between the read and the commit), ${took(t0)}`);
  }
  if (only("crash")) for (const [name, programs] of [["copy", [copy, sink]], ["all", [all, sink]], ["both", [copy, all, sink]]] as const) {
    // (where two programs append to one log, the order of their records is not the same after a kill)
    const t0 = performance.now(), base = run([...programs]), want = name === "both" ? null : base.result(), by = name === "both" ? 5 : 1;
    let n = 0;
    const one = (what: string, o: Setting): void => {
      n++;
      try { const w = run([...programs], o); ok(want === null || w.result() === want, `${name}, ${what}: it comes to\n${w.result()}\nand not to\n${want}`); } catch (e) { ok(false, `${name}, ${what}: ${(e as Error).message}`); }
    };
    for (let k = 0; k < base.points; k += by) one(`killed at ${k}`, { killAt: k });
    for (let k = 0; k < base.commits; k += by) one(`no room at ${k}`, { fullAt: k });
    console.log(`crash, ${name}: ${base.points} points, ${base.commits} commits, ${n} runs, ${took(t0)}`);
  }
  // Theorem 3 needs the one commit: with two, or with the append before it, a run without a fault comes to the same, and a killed one does not
  if (only("controls")) for (const control of ["the appends in a second commit", "the appends before the commit", "the answers in a second commit"] as const) {
    const want = run([copy]).result(), alone = run([copy], { control });
    ok(alone.result() === want, `${control}, and nobody kills the run: it comes to\n${alone.result()}\nand not to\n${want}`);
    let k = 0;
    for (; k < alone.points; k++) { try { if (run([copy], { control, killAt: k }).result() !== want) break; } catch { break; } }
    ok(k < alone.points, `${control}: no kill of ${alone.points} shows it`);
    console.log(`control, ${control}: shown by a kill at ${k} of ${alone.points}`);
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(failed ? `${failed} failed` : "log-reader: all passed");
process.exitCode = failed ? 1 : 0;
