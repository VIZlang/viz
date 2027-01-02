// The `dedup` records that the runtime keeps (0.1.4): of a conversation that lives, as many as a copy within the fault budgets can need. The number against every run of
// the step function, then the runtime: a copy at the bound is answered from its record, whatever came on other keys, and no more are kept. Each part of the rule has a mutation.
//
//   tsx test/dedup-records.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateTs } from "../src/gen/ts.js";
import { parse } from "../src/lang/parser.js";
import { buildModel } from "../src/lang/typecheck.js";
import { Semantics, type Action, type State } from "../src/run/step.js";
import { componentImpl, type Generated } from "../src/runtime/index.js";

type R = typeof import("../src/runtime/index.js");
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
type Case = { what: string; queue: number; faults: string; order?: string; keyed?: boolean; final?: boolean; /** the records that a copy can need; none: no number is enough */ need?: number };
const CASES: Case[] = [
  { what: "a queue of one place", queue: 1, faults: "dup 1 on a", need: 1 },
  { what: "a queue of two", queue: 2, faults: "dup 1 on a", need: 2 },
  { what: "two copies, and a loss", queue: 2, faults: "dup 2 on a, loss 1 on a", need: 3 },
  { what: "a take out of order", queue: 2, faults: "dup 1 on a, reorder 1 on a", need: 3 },
  { what: "the budgets of another port", queue: 2, faults: "dup 1 on a, dup 5 on log, reorder 5 on log", need: 2 },
  { what: "a long queue", queue: 66, faults: "dup 1 on a", need: 66 },
  { what: "keys", queue: 2, faults: "dup 1 on a", keyed: true, need: 2 },
  { what: "no dup", queue: 3, faults: "loss 1 on a", keyed: true, need: 1 },
  { what: "order none", queue: 2, faults: "dup 1 on a", order: "order none" },
  { what: "keys that close", queue: 2, faults: "dup 1 on a", keyed: true, final: true },
];
const service = (c: Case) => `type K = opaque
contract A { ${c.keyed ? "key k: K  " : ""}message P(n: int[0..99])  ${c.order ?? ""} queue ${c.queue}  protocol { initial I  I ? P -> ${c.final ? "E" : "I"} } }
contract L { message Put  queue 9  protocol { initial I  I ? Put -> I } }
service S { provides a: A ${c.keyed ? "max 99 " : ""}dedup  requires log: L  faults { ${c.faults} } }`;
const component = (c: Case) => `component C for S {\n  var n: int[0..999] = 0\n  on a${c.keyed ? "[k]" : ""}?P(v) { n = n + 1 }\n}`;
const pair = (c: Case) => buildModel(parse(service(c), "service"), parse(component(c), "component"));

/** the most records that are made between that of a message and the take of a copy of it, in any run of the step function with `K` messages */
function most(c: Case, K: number, generated: Generated): number {
  const sem = new Semantics(pair(c).service, componentImpl(generated)), first = { s: (sem.initial() as { state: State }).state, n: 0, w: [] as string[] }, seen = new Set<string>();
  let top = -1;
  for (let at = [first]; at.length;) {
    const next: typeof at = [];
    for (const x of at) for (const a of sem.enabled(x.s, () => Array.from({ length: K }, (_y, k) => k)) as (Action & { port?: string; index?: number; values?: number[] })[]) {
      if (a.type === "env_send" && a.values![0] !== x.n) continue;
      const r = sem.step(x.s, a);
      if (r.k !== "ok") continue;
      let w = x.w;
      if (a.type === "deliver") {
        const v = String(x.s.ci[0][a.index ?? 0].a[0]);
        if (r.outcome === "received") w = [...w, v]; else if (r.outcome === "replayed") top = Math.max(top, w.length - 1 - w.indexOf(v));
      }
      const y = { s: r.state, n: x.n + Number(a.type === "env_send"), w }, k = JSON.stringify(y);
      if (!seen.has(k)) { seen.add(k); next.push(y); }
    }
    at = next;
  }
  return top;
}

/** What is wrong with the runtime, a line for each case, or null */
function wrong({ Runtime }: R, gens: Map<Case, Generated>): string | null {
  const bad: string[] = [];
  for (const [c, generated] of gens) {
    const rt = new Runtime(generated), key = c.keyed ? { key: "#a" } : {}, n = c.need ?? 1;
    const took = (id: string, k: { key?: string }) => rt.receive("x", "a", "P", [0], { id, ...k }).outcome;
    const records = () => (rt as unknown as { instances: Map<string, { state: State }> }).instances.get("x")!.state.dd!.length;
    for (let k = 0; k < n; k++) took(`m${k}`, key);
    // (on other keys, where there are: 64 others that are kept, and some more)
    if (c.keyed) for (let k = 0; k < 70; k++) took(`o${k}`, { key: c.final ? `#o${k}` : "#b" });
    if (c.need !== undefined) {
      const got = took("m0", key);
      if (got !== "replayed") bad.push(`${c.what}: a copy behind ${n - 1} messages is ${got}`);
    }
    if (!c.keyed || c.final) for (let k = n; k < 200; k++) took(`m${k}`, c.keyed ? { key: `#m${k}` } : {});
    // (each conversation that lives has its own, and the port 64 others)
    const want = 64 + (c.final ? 0 : c.keyed ? 2 * n : n);
    if (records() !== want) bad.push(`${c.what}: ${records()} records are kept, not ${want}`);
  }
  return bad.length ? bad.join("\n") : null;
}

/** name, from, to */
const MUTATIONS: [string, string, string][] = [
  ["the queue's places count for nothing", "queue + dup - 1 + all(\"reorder\")", "dup + all(\"reorder\")"],
  ["a dup budget counts as one copy", "queue + dup - 1 + all(\"reorder\")", "queue + all(\"reorder\")"],
  ["a take out of order counts for nothing", "queue + dup - 1 + all(\"reorder\")", "queue + dup - 1"],
  ["the budget of another port counts", "f.kind === kind && f.ports.includes(i)", "f.kind === kind"],
  ["the records of every conversation count", "const r = s.dd[x], behind = newer[r.p].get(r.k) ?? 0;\n      newer[r.p].set(r.k, behind + 1);", "const r = s.dd[x], behind = newer[r.p].get(null) ?? 0;\n      newer[r.p].set(null, behind + 1);"],
  ["the records of a conversation that has closed are kept", " && (this.sem.kind[r.p] === \"plain\" || live[r.p].has(r.k))) continue;", ") continue;"],
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-records-"));
let bad = 0;
const say = (ok: boolean, text: string) => { if (ok) console.log(`ok   ${text}`); else { bad++; console.error(`FAIL ${text}`); } };
try {
  /** the runtime of the sources at `src`, and each program generated for it */
  const of = async (src: string, name: string): Promise<[R, Map<Case, Generated>]> => {
    const at = pathToFileURL(path.join(src, "runtime", "index.ts")).href, gens = new Map<Case, Generated>();
    for (const [k, c] of CASES.entries()) {
      const m = pair(c), file = path.join(tmp, `${name}-${k}.ts`);
      fs.writeFileSync(file, generateTs(m.service, m.component!, { runtime: at, sources: { service: service(c), component: component(c) } }));
      gens.set(c, ((await import(pathToFileURL(file).href)) as { generated: Generated }).generated);
    }
    return [(await import(at)) as R, gens];
  };
  const its = await of(SRC, "now");
  for (const [c, g] of its[1]) if (c.need !== undefined && c.need < 9 && !c.keyed) { const n = most(c, c.need + 1, g); say(n === c.need - 1, `${c.what}: in a run of the model a copy comes behind ${n} records at the most (the runtime keeps ${c.need})`); }
  const says = wrong(...its);
  say(!says, says ?? "a copy within the budgets is answered from its record, whatever came since on other keys; of closed conversations, and under order none, the last 64 records are kept");
  for (const [k, [name, from, to]] of MUTATIONS.entries()) {
    const dir = path.join(tmp, `m${k}`), file = path.join(dir, "runtime", "index.ts");
    fs.cpSync(SRC, dir, { recursive: true });
    const text = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    if (text.split(from).length !== 2) throw new Error(`mutation "${name}": the text to replace does not occur once`);
    fs.writeFileSync(file, text.replace(from, () => to));
    const got = wrong(...await of(dir, `a${k}`));
    say(!!got, got ? `caught: ${name} (${got.split("\n")[0]})` : `not caught: ${name}`);
  }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
