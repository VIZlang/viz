// A step on a message of a log in the durable runtime: what it costs and what the index of the log keeps in memory, by the number of the records that
// wait in the log (OL-2 of docs/design/0.4-log.md), on the reference store and on a folder (a real directory). Not a test: the numbers are reported, not promised.
//   tsx test/log-measure.ts [--records 1000,10000,100000] [--keys N] [--steps N] [--store memory|folder] [--large]
// Each number is of a process of its own. The records are 100 bytes each, of N keys (1000) in turn. What is measured:
//   a record     what the heap keeps for each record that waits, with the body in the files (folder) or not (memory)
//   start        what the reader takes to find what waits, as a run begins
//   a client     a step of a client's message, in a program with a log and nothing of it in this step: one commit
//   a hand-over  a step on a message of the log that answers it and appends one record: one commit; then the same where the log that it appends to is full: no commit
//   told again   what a frame of the full log costs while a step waits for room there (each one asks whether there is some now)
// `disk` is the part of a step in which it waits for the disk. --large: a body of 4000 bytes in place of 100
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Logs } from "../src/runtime/log/reader.js";
import * as rules from "../src/runtime/log/rules.js";
import { DurableRuntime } from "../src/runtime/durable/index.js";
import { openComponents } from "../src/runtime/store/folder.js";
import { MemoryStore, partOf, sizeOf } from "../src/runtime/store/index.js";
import type { Json } from "../src/runtime/store/canonical.js";
import type { Change, Store } from "../src/runtime/store/types.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";

const SERVICE = `type MsgKey = opaque
type Body = opaque
contract Entries {
  key m: MsgKey
  message Entry(b: Body)
  message Truncated
  message Ack
  queue 1
  protocol { initial Ready  Ready ? Entry -> Working  Ready ? Truncated -> Working  Working ! Ack -> Done }
}
contract Append { key m: MsgKey  message Entry(b: Body)  queue 1  protocol { initial Open  Open ? Entry -> Open } }
contract Put { key m: MsgKey  message Put  queue 2  protocol { initial Idle  Idle ? Put -> Idle } }
service Copy { provides jobs: Entries  provides adm: Put  requires out: Append  faults { log on jobs, log on out } }`;
const COMPONENT = `component Map for Copy per m: MsgKey {
  var n: int[0..9]
  on jobs?Entry(b) { n = 1  send out[m]!Entry(b)  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
  on adm?Put { n = 2 }
}`;
const args = process.argv.slice(2), opt = (name: string, or: string): string => { const i = args.indexOf(name); return i < 0 ? or : args[i + 1]!; };
const J = JSON.stringify;

if (args[0] === "--child") await child(args[1] as "memory" | "folder", Number(args[2]), Number(args[3]), Number(args[4]), Number(args[5]));
else for (const store of opt("--store", "memory,folder").split(",")) {
  console.log(`\n${store}: the median of ${opt("--steps", "200")} steps in ms (the largest), and the part for the disk\n| records | a record, bytes | start | a client | disk | a hand-over | disk | the same, refused | told again |\n|---|---|---|---|---|---|---|---|---|`);
  for (const n of opt("--records", "1000,10000,100000").split(",")) {
    const r = spawnSync(process.execPath, ["--expose-gc", "--max-old-space-size=6000", "--import", "tsx", fileURLToPath(import.meta.url), "--child", store, n, opt("--keys", "1000"), opt("--steps", "200"), args.includes("--large") ? "4000" : "100"], { encoding: "utf8" });
    console.log(r.status === 0 ? `| ${n} | ${r.stdout.trim()} |` : `| ${n} | failed: ${r.stderr.slice(0, 1500)} |`);
  }
}

async function child(kind: "memory" | "folder", records: number, keys: number, steps: number, size: number): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-measure-"));
  let disk = 0, end = (): void => { /* nothing is open yet */ };
  for (const k of ["fsyncSync", "fdatasyncSync"] as const) { const real = fs[k]; (fs as Record<string, unknown>)[k] = (fd: number) => { const t = performance.now(); try { real(fd); } finally { disk += performance.now() - t; } }; }
  try {
    const pair = load(SERVICE, COMPONENT), generated = await loadGenerated(pair, root, "program");
    let store: Store, g = 1;
    if (kind === "folder") {
      const at = await openComponents(path.join(root, "store"), { copy: generated }, { create: true }, undefined, () => {});
      if (at.fence() !== "ok") throw new Error("the folder is not given");
      store = at.view("copy"); g = at.generation; end = () => { at.close(); };
    } else { store = new MemoryStore(); store.fence(g); }
    const gc = (globalThis as unknown as { gc: () => void }).gc, heap = (): number => { gc(); gc(); const m = process.memoryUsage(); return m.heapUsed + m.external; };
    let n = 0;
    const id = (): string => `n${g}.${++n}`, now = (): number => Date.now(), put = (log: string, r: { changes: Change[] } | { refused: string }): void => {
      if ("refused" in r) throw new Error(r.refused);
      const c = id(), { part } = partOf(log, store.log!(log), r.changes, { gen: g, c }), t = now();
      if (store.change!(g, { c, clock: { now: t, next: t + 60_000 }, log: part }) !== "ok") throw new Error("the log is not made");
    };
    const body = "#".padEnd(size, "x"), of = (b: string) => ["Entry", b] as Json, one = sizeOf(J(`#k${keys}`), of(body)), largest = 2 * one;
    put("in", rules.make({ id: "log-in", limits: { largest }, type: null }));
    put("out", rules.make({ id: "log-out", limits: { largest, room: { bytes: one * (records + steps + 100), policy: "refuse" } }, type: null }));
    put("in", rules.register(store.log!("in")!, { name: "Map.jobs", id: "g", component: "Map", set: "s", tells: true, place: "beginning" }));
    for (const name of ["slow", "fast"]) put("out", rules.register(store.log!("out")!, { name, id: name, component: name, set: name, tells: false, place: "beginning" }));
    const said: string[] = [], logs = new Logs({ store, g, id, now, lasts: () => performance.now() });
    const fill = (log: string, count: number): void => { for (let k = 0; k < count; k += 500) if (logs.append(log, Array.from({ length: Math.min(500, count - k) }, (_, i) => ({ key: J(`#k${(k + i) % keys}`), body: of(body) }))) === "full") throw new Error("full"); };
    fill("in", steps);
    const first = heap();
    fill("in", records); fill("out", records);
    const each = (heap() - first) / (2 * records);
    const rt = new DurableRuntime(generated, { store, generation: g, clock: now, onNotice: (t) => { said.push(t); }, onBreach: (_x, b) => { said.push(...b); }, schedule: () => {}, unschedule: () => {} }, {
      logs: { run: logs, served: { component: "copy", set: "s", service: pair.service, reads: new Map([["jobs", { log: "in", group: "g", again: 1_000, stall: { times: 9, ms: 60_000 } }]]), appends: new Map([["out", "out"]]),
        given: (_p, b) => { const [msg, ...values] = b as [string, ...Json[]]; return { msg, values }; }, body: (_p, msg, values) => [msg, ...values] as Json } },
    });
    const t0 = performance.now(); rt.start(); const started = performance.now() - t0;
    const timed = (count: number, f: (k: number) => void): { ms: string; disk: string } => {
      const all: number[] = [], of: number[] = [];
      for (let k = -30; k < count; k++) { disk = 0; const t = performance.now(); f(k + 30); if (k >= 0) { all.push(performance.now() - t); of.push(disk); } }
      const med = (l: number[]): number => [...l].sort((a, b) => a - b)[l.length >> 1]!;
      return { ms: `${med(all).toFixed(2)} (${Math.max(...all).toFixed(1)})`, disk: med(of).toFixed(2) };
    };
    const outs = (): number => store.log!("out")!.pieces[0]!.end, turn = (): void => { while (!logs.turn().did) { /* the clock */ } };
    const client = timed(steps, (k) => { if (rt.receive(`k${k % keys}`, "adm", "Put", [], { id: `c${k}` }).outcome !== "received") throw new Error("the client is refused"); });
    const was = outs(), hand = timed(steps, () => { const had = outs(); while (outs() === had) turn(); });
    if (outs() - was !== steps + 30) throw new Error(`${outs() - was} steps`);
    // (the log is full from here on)
    while (logs.append("out", [{ key: J("#fill"), body: of(body) }]) !== "full") { /* one more */ }
    const some = Math.min(steps, 40), refused = timed(some, (k) => { const s = rt.receive(`k${(k * 7) % keys}`, "adm", "Put", [], { id: `d${k}` }); if (s.outcome !== "received") throw new Error(s.outcome); rulesAsk(); });
    function rulesAsk(): void { if (!("full" in rules.step(new Map([["out", store.log!("out")!]]), { rows: [], appends: [{ log: "out", key: J("#k1"), size: one, time: now(), body: of(body) }] }))) throw new Error("there is room"); }
    // one step waits; the other group goes on, a record at a time, and frees nothing
    for (let k = 0; k < 20; k++) logs.turn();
    const again = timed(some, () => { if (!logs.change("out", (l) => [{ do: "floor", group: "fast", piece: 0, to: l.groups.find((q) => q.id === "fast")!.floors[0]! + 1 }])) throw new Error("the floor"); for (let k = 0; k < 4; k++) logs.turn(); });
    if (said.length) throw new Error(said.slice(0, 3).join("; "));
    process.stdout.write([each.toFixed(0), started.toFixed(0), client.ms, client.disk, hand.ms, hand.disk, refused.ms, again.ms].join(" | "));
  } finally { end(); fs.rmSync(root, { recursive: true, force: true }); }
}
