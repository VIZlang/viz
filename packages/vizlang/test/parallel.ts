// PO16 under PO18: the parallel search without time (src/check/par.ts, docs/design/item11-parallel.md) gives the
// serial result, byte for byte, and the same store. Every program of the corpus that the 0.1 search checks
// (examples/, test/conformance/cases/, test/exactness/), with the default budget and a budget of 500 states, runs
// serially and then with 1, 2, 3, 4 and 8 workers, under the default chunking and under a stress chunking (chunks of 1
// to 3 states, nothing expanded on the main thread): the result's JSON (without `ms`) and a hash of the whole store
// (every record of every table in id order, and each state's count, parent and successor number) are equal. Then
// small programs reach what the corpus does not (an unreachable goal, a cut of D6, the F6 limit, the budget of a
// trace's rebuild); a worker killed, exiting, crashing, out of memory or hung in the middle of a search (two at once
// included), workers given other sources (another initial state, or the same initial state and another program), and a
// pool that cannot be made, leave the result and the store as they are (the search goes on serially, without waiting
// for the chunks in flight); a result with chunks in flight does not wait for them; at most one idle pool is kept, and a
// pool ended has exited before another starts; a worker is given the program only with its first chunk; a chunk whose
// answer passes its bounds (a wide action, the budget) is expanded on the main thread from where its worker stopped; the
// built checker runs its workers under `--input-type=module` and falls back where worker threads are denied (the
// permission model); and a transcoding broken on purpose is seen.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "../src/lang/parser.js";
import { buildModel, newForms } from "../src/lang/typecheck.js";
import { DslComponent } from "../src/check/impl.js";
import { exploreKeyed } from "../src/check/keyed.js";
import { encodingHooks } from "../src/check/encode.js";
import { MAX_WORKERS, disposePools, parStats, parallelHooks, programKey, sigLayout, stackDepth, workerStackMb } from "../src/check/par.js";
import type { CheckOptions } from "../src/check/explore.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else { failed++; console.log(`  FAIL ${what}`); } };
const root = fileURLToPath(new URL("../../../", import.meta.url));
const args = process.argv.slice(2);
const only = args.includes("--workers") ? args[args.indexOf("--workers") + 1].split(",").map(Number) : [1, 2, 3, 4, 8];

/** The hash of the whole store of the last search (every table in id order), or "no store" (a search with time). */
const digest = (): string => {
  const st = encodingHooks.lastStore;
  if (!st) return "no store";
  const d = st.dump(), h = crypto.createHash("sha256");
  h.update(JSON.stringify([d.strs, d.shapes]));
  const table = (t: { size: number; record: (id: number) => Uint8Array }, tag: string) => {
    h.update(`${tag}:${t.size};`);
    for (let id = 0; id < t.size; id++) { const r = t.record(id); h.update(`${r.length}:`); h.update(r); }
  };
  table(d.states, "states");
  for (let id = 0; id < d.states.size; id++) h.update(`${d.n(id)},${d.parent(id)},${d.how(id)};`);
  d.subs.forEach((s, t) => { if (s) table(s, `sub ${t}`); });
  return h.digest("hex").slice(0, 16);
};

interface Program { what: string; service: string; component: string }
const run = (p: Program, opts: CheckOptions): { r: string; d: string } => {
  const model = buildModel(parse(p.service, "service"), parse(p.component, "component"));
  encodingHooks.keepStore = true;
  encodingHooks.lastStore = undefined;
  let r: string;
  try { r = JSON.stringify(exploreKeyed(model.service, new DslComponent(model.component!, model.service), opts), (k, v) => (k === "ms" ? undefined : v)); }
  catch (e) { r = `threw: ${(e as Error).message}`; }
  const d = digest();
  encodingHooks.lastStore = undefined;
  encodingHooks.keepStore = false;
  return { r, d };
};
const par = (p: Program, w: number) => ({ workers: w, sources: { service: p.service, component: p.component } });
const short = (r: string) => (r.startsWith("threw") ? r.slice(0, 120) : (() => { const x = JSON.parse(r); return `${x.result}${x.kind ? "/" + x.kind : ""}${x.code ? " " + x.code : ""}, ${x.states} states`; })());
const regimes = {
  default: { serialBelow: 64, minChunk: 16, maxChunk: 512 },
  stress: { serialBelow: 0, minChunk: 1, maxChunk: 3 },
};
const regime = (k: keyof typeof regimes) => Object.assign(parallelHooks, regimes[k]);

// ---- the corpus
const dirs = ["examples", "test/conformance/cases", "test/exactness"].flatMap((d) => fs.readdirSync(path.join(root, d)).sort().map((x) => path.join(root, d, x)));
const corpus: Program[] = [];
for (const d of dirs) {
  const sf = path.join(d, "service.viz"), cf = path.join(d, "component.viz");
  if (!fs.existsSync(sf) || !fs.existsSync(cf)) continue;
  const service = fs.readFileSync(sf, "utf8"), component = fs.readFileSync(cf, "utf8");
  const model = buildModel(parse(service, "service"), parse(component, "component"));
  if (!model.component || !newForms(model.service, model.component)) continue;
  corpus.push({ what: path.relative(root, d).split(path.sep).join("/"), service, component });
}
{
  // the shared slots: each worker's answer counter, down flag and progress counter, and the two flags of the pool,
  // are all distinct for every count up to MAX_WORKERS (a progress counter on a flag made a pool look exited early)
  const used = new Map<number, string>();
  let clash = "";
  const take = (k: number, what: string) => { if (used.has(k)) clash ||= `${what} on ${used.get(k)}`; used.set(k, what); };
  take(0, "abort");
  for (let i = 0; i < MAX_WORKERS; i++) { take(sigLayout.answers + i, `answers ${i}`); take(sigLayout.dead + i, `dead ${i}`); take(sigLayout.beat + i, `beat ${i}`); }
  take(sigLayout.gone, "gone"); take(sigLayout.ready, "ready");
  line(!clash && Math.max(...used.keys()) < sigLayout.slots, `the shared slots of ${MAX_WORKERS} workers are distinct and inside the array${clash ? ` (${clash})` : ""}`);
}
{
  // the workers' stack: smaller than main's, so that an expansion too deep for main overflows a worker first and main
  // redoes it (as the serial search would fail). Main's depth here, and the depths main has with --stack-size=500 and
  // 2000 (a worker's own does not follow that flag)
  const { Worker } = await import("node:worker_threads");
  const probe = (mb: number) => new Promise<number>((res, rej) => {
    const w = new Worker(`const { parentPort } = require("node:worker_threads"); let n = 0; const d = () => { n++; d(); }; try { d(); } catch {} parentPort.postMessage(n);`, { eval: true, resourceLimits: { stackSizeMb: mb } });
    w.once("message", (m: number) => { void w.terminate(); res(m); });
    w.once("error", rej);
  });
  const main = stackDepth();
  const got: string[] = [];
  let ok = true;
  for (const depth of [main, 5256, 21256]) {
    const w = await probe(workerStackMb(depth));
    got.push(`${depth} -> ${w}`);
    ok &&= w < depth * 0.75 && w > depth * 0.25;
  }
  line(ok, `a worker's stack is about half main's depth (main -> worker: ${got.join(", ")})`);
}
line(corpus.length >= 20, `the corpus has ${corpus.length} programs of the 0.1 search`);
const budgets: CheckOptions[] = [{}, { maxStates: 500 }];
const base = new Map<string, { r: string; d: string }>();
for (const p of corpus) for (const b of budgets) {
  const s = run(p, b);
  base.set(`${p.what} ${JSON.stringify(b)}`, s);
  console.log(`  serial ${p.what} ${JSON.stringify(b)}: ${short(s.r)}; store ${s.d}`);
}
let runs = 0, diffs = 0;
const sentBefore = parStats.statesSent;
for (const w of only) {
  for (const k of ["default", "stress"] as const) {
    regime(k);
    const fb = parStats.fallbacks;
    let ok = 0;
    for (const p of corpus) for (const b of budgets) {
      const s = base.get(`${p.what} ${JSON.stringify(b)}`)!;
      const x = run(p, { ...b, ...par(p, w) });
      runs++;
      if (x.r === s.r && x.d === s.d) ok++;
      else { diffs++; line(false, `${p.what} ${JSON.stringify(b)}, ${w} workers, ${k} chunking: serial ${s.d} ${s.r.slice(0, 200)} / parallel ${x.d} ${x.r.slice(0, 200)}`); }
    }
    line(parStats.fallbacks === fb, `${w} workers, ${k} chunking: no fall back to the serial search (${parStats.lastFallback})`);
    console.log(`  ${w} workers, ${k} chunking: ${ok} of ${corpus.length * budgets.length} runs equal to the serial ones`);
  }
  disposePools();
}
regime("default");
line(diffs === 0, `the corpus: ${runs} parallel runs, ${diffs} differences`);
console.log(`  the workers expanded ${parStats.statesSent - sentBefore} states (${parStats.redone} redone on the main thread, ${parStats.transcoded} of ${parStats.records} records rewritten)`);
line(parStats.statesSent > sentBefore, `the workers expanded ${parStats.statesSent - sentBefore} states (${parStats.redone} redone on the main thread, ${parStats.transcoded} of ${parStats.records} records rewritten)`);
console.log(`  the largest answer of a chunk: ${parStats.maxAnswer} bytes (bound ${parallelHooks.chunkBytes}); ${parStats.bigChunks} chunks stopped at a bound`);
line(parStats.bigChunks === 0 && parStats.maxAnswer < parallelHooks.chunkBytes / 4, `the corpus: no chunk passes the bounds of an answer (the largest ${parStats.maxAnswer} bytes)`);

// ---- what the corpus does not reach
const calls = (n: number) => Array.from({ length: n }, (_, i) => `if p(${i + 1}) { hits = 1 }`).join("  ");
const crafted: (Program & { opts: CheckOptions; want: RegExp })[] = [
  {
    what: "an unreachable goal", opts: {}, want: /"kind":"unreachable_goal"/,
    service: `contract C { message Go  message Out  queue 2  protocol { initial I  I ? Go -> I  I ! Out -> I } }
service S { provides cli: C  goal g: reach cli!Out }`,
    component: `component K for S { var s: set int[0..3] max 4  var n: int[0..3]  on cli?Go { if n < 3 { n = n + 1 }  add n to s } }`,
  },
  ...[false, true].map((prop) => ({
    what: `a cut of D6 deep in the search${prop ? ", then a violation" : ""}`, opts: {}, want: prop ? /"kind":"property"/ : /limit\.external_calls/,
    service: `contract C { message Go  message Bad  message Out  queue 2  protocol { initial I  I ? Go -> I  I ? Bad -> I  I ! Out -> I } }
service S { provides cli: C  external p(x: int[0..20]): bool${prop ? "  property no_out: never cli!Out" : ""} }`,
    component: `component K for S { var s: set int[0..3] max 4  var n: int[0..3]  var hits: int[0..1]  var sent: bool
  on cli?Go { if n < 3 { n = n + 1  add n to s } else { ${calls(13)} } }
  on cli?Bad { if n == 3 and not sent { sent = true  send cli!Out } } }`,
  })),
  ...[30, 40, 60].map((m) => ({
    what: `the F6 limit past the initial state (budget ${m})`, opts: { maxStates: m }, want: /limit\.(ordered_combinations|state_budget)/,
    service: `type Stamp = ordered
contract C { message Report(at: Stamp, b: Stamp)  message Ok  queue 1  protocol { initial I  I ? Report -> W  W ! Ok -> I } }
service S { provides cli: C }`,
    component: `component X for S { var last: Stamp  var prev: Stamp  on cli?Report(at, b) { prev = last  last = at  send cli!Ok } }`,
  })),
  ...[14, 30].map((m) => ({
    what: `the read limit past the initial state (budget ${m})`, opts: { maxStates: m }, want: m === 14 ? /limit\.read_arguments/ : /"proved"/,
    service: `type K = opaque
contract C { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I }  read N(a: K, b: K, c: K): bool }
service S { provides cli: C }`,
    component: `component X for S { var k: K  read N(a, b, c) = a == b  on cli?Go { k = new  send cli!Ok } }`,
  })),
  {
    what: "the budget of a trace's rebuild past a cut", opts: { maxStates: 100 }, want: /limit\.trace_rebuild/,
    service: `contract C {
  message Hi(v: int[2..5])  message Lo(v: int[2..5])  message Go  message Out
  queue 2
  protocol { initial I  I ? Hi -> J  J ? Lo -> K  K ? Go -> K  K ! Out -> K }
}
service S { provides cli: C  external p(x: int[0..20]): bool  property no_out: never cli!Out }`,
    component: `component K for S {
  var s: set int[2..5] max 2  var seen: bool  var first: int[0..5]  var hits: int[0..1]
  on cli?Hi(v) { if v == 5 { add v to s } }
  on cli?Lo(v) { if v == 2 { add v to s } }
  on cli?Go {
    seen = false
    for x in s { if not seen { first = x  seen = true } }
    if size(s) == 2 { if first == 5 { ${calls(13)} }  send cli!Out }
  }
}`,
  },
];
let f6 = false;
regime("stress");
for (const p of crafted) {
  if (args.includes("--verbose")) console.log(`  ${p.what}`);
  const s = run(p, p.opts);
  line(p.want.test(s.r), `${p.what}: serially ${short(s.r)}`);
  if (/ordered_combinations/.test(s.r)) f6 = true;
  for (const w of [1, 2, 3]) {
    const sent = parStats.statesSent, again = parStats.redone + parStats.fallbacks;
    const x = run(p, { ...p.opts, ...par(p, w) });
    // a limit on a read is found by the worker, not by main expanding the state again
    if (p.what.startsWith("the read limit")) line(parStats.redone + parStats.fallbacks === again, `${p.what}, ${w} workers: no state expanded again on the main thread`);
    line(x.r === s.r && x.d === s.d && parStats.statesSent > sent, `${p.what}, ${w} workers, stress chunking: the serial result and store (${short(x.r)}; ${x.d} / ${s.d})`);
  }
}
line(f6, "a crafted program reaches the F6 limit past the initial state");
disposePools();

// ---- a worker lost in the middle of a search: the search goes on serially, exactly
const faults = corpus.find((p) => p.what.endsWith("conformance/cases/faults"))!;
regime("default");
parallelHooks.minChunk = 4; parallelHooks.maxChunk = 64;
const fs0 = base.get(`${faults.what} {}`)!;
const lost = (what: string, w: number, set: () => void) => {
  const fb = parStats.fallbacks;
  if (args.includes("--verbose")) console.log(`  ${what}, ${w} workers`);
  set();
  const x = run(faults, par(faults, w));
  parallelHooks.kill = undefined; parallelHooks.crash = undefined; parallelHooks.resourceLimits = undefined;
  line(x.r === fs0.r && x.d === fs0.d && parStats.fallbacks === fb + 1 && /stopped/.test(parStats.lastFallback), `${what}, ${w} workers: the serial result and store, after a fall back (${short(x.r)}; ${parStats.lastFallback.split("\n")[0].slice(0, 100)})`);
  disposePools();
};
for (const w of [2, 4]) {
  lost("a worker killed after its chunk 5 was sent", w, () => { parallelHooks.kill = { chunk: 5 }; });
  lost("a worker exiting in its chunk 5", w, () => { parallelHooks.crash = { chunk: 5, how: "exit" }; });
  lost("a worker throwing from a timer after its chunk 5", w, () => { parallelHooks.crash = { chunk: 5, how: "throw" }; });
}
lost("a worker out of memory in its chunk 5", 2, () => { parallelHooks.crash = { chunk: 5, how: "oom" }; parallelHooks.resourceLimits = { maxOldGenerationSizeMb: 256 }; });
// a worker alive but hung (an endless loop, or blocked in Atomics.wait for ever) after the first state of its chunk 5:
// main's stall bound ends the pool and the search goes on serially. The pool is started first, at the default bound,
// so that the workers' start (loading the checker through tsx) is not taken for a stall.
for (const [how, w] of [["spin", 2], ["block", 2], ["spin", 4]] as const) {
  const fb = parStats.fallbacks;
  if (args.includes("--verbose")) console.log(`  a worker hung (${how}), ${w} workers`);
  const warm = run(faults, par(faults, w));
  parallelHooks.stallMs = 3000;
  parallelHooks.crash = { chunk: 5, how };
  const t = Date.now();
  const x = run(faults, par(faults, w));
  const took = Date.now() - t;
  parallelHooks.crash = undefined; parallelHooks.stallMs = 120_000;
  line(warm.r === fs0.r && warm.d === fs0.d && x.r === fs0.r && x.d === fs0.d && parStats.fallbacks === fb + 1 && /stalled/.test(parStats.lastFallback),
    `a worker hung in its chunk 5 (${how}), ${w} workers: the serial result and store, after one fall back in ~${took} ms (${short(x.r)}; ${parStats.lastFallback.split("\n")[0].slice(0, 100)})`);
  disposePools();
}
{
  // workers given another program: they refuse it, and the search is serial
  const fb = parStats.fallbacks;
  const other = crafted[0];
  const x = run(faults, { workers: 2, sources: { service: other.service, component: other.component } });
  line(x.r === fs0.r && x.d === fs0.d && parStats.fallbacks === fb + 1, `workers given other sources: the serial result and store (${parStats.lastFallback.split("\n")[0].slice(0, 100)})`);
  disposePools();
}
{
  // workers given another program with the same initial state (one assignment of a handler changed, at the same
  // positions): the initial state's key cannot tell them apart, the program's key does
  const fb = parStats.fallbacks;
  const mutant = faults.component.replace("on be?Noted { busy = false }", "on be?Noted { busy = true  }");
  const keys = (component: string) => {
    const m = buildModel(parse(faults.service, "service"), parse(component, "component"));
    let init = "";
    exploreKeyed(m.service, new DslComponent(m.component!, m.service), {}, (a) => { init = a.initKey; });
    return { init, program: programKey(m.service, m.component!) };
  };
  const a = keys(faults.component), b = keys(mutant);
  line(mutant !== faults.component && a.init === b.init && a.program !== b.program, "a changed handler: the same initial state's key, another program's key");
  const x = run(faults, { workers: 2, sources: { service: faults.service, component: mutant } });
  line(x.r === fs0.r && x.d === fs0.d && parStats.fallbacks === fb + 1 && /typechecked program/.test(parStats.lastFallback),
    `workers given another program with the same initial state: the serial result and store (${parStats.lastFallback.split("\n")[0].slice(0, 100)})`);
  disposePools();
}
{
  // a pool that cannot be made (as where worker threads are denied): a fall back, not an error; and a search that never
  // sends a chunk does not make one
  const fb = parStats.fallbacks, made = parStats.poolsMade;
  parallelHooks.failPool = true;
  const x = run(faults, par(faults, 2));
  line(x.r === fs0.r && x.d === fs0.d && parStats.fallbacks === fb + 1 && /could not be made/.test(parStats.lastFallback) && parStats.poolsMade === made,
    `a pool that cannot be made: the serial result and store, after one fall back (${parStats.lastFallback.split("\n")[0].slice(0, 100)})`);
  parallelHooks.serialBelow = 1e9;
  const y = run(faults, par(faults, 2));
  parallelHooks.serialBelow = 64;
  line(y.r === fs0.r && y.d === fs0.d && parStats.fallbacks === fb + 1, "a pool that cannot be made, a search that sends no chunk: the serial result, no fall back");
  parallelHooks.failPool = false;
}
{
  // at most one idle pool: the same number of workers reuses it, another number ends it first
  disposePools();
  const made = parStats.poolsMade, closed = parStats.poolsClosed, gone = parStats.poolsGone;
  for (const w of [2, 2, 3, 2]) run(faults, par(faults, w));
  line(parStats.poolsMade - made === 3 && parStats.poolsClosed - closed === 2, `pools for 2, 2, 3 and 2 workers: ${parStats.poolsMade - made} made, ${parStats.poolsClosed - closed} ended (3 and 2)`);
  // each pool ended was seen to exit (its monitor, after its workers) before the next was made
  line(parStats.poolsGone - gone === 2 && parStats.closeTimeouts === 0, `the 2 pools ended exited before the next started: ${parStats.poolsGone - gone} seen to exit, ${parStats.closeTimeouts} not`);
  const t = Date.now();
  disposePools();
  console.log(`  disposePools: the idle pool ended and seen to exit in ~${Date.now() - t} ms`);
  line(parStats.poolsMade - parStats.poolsClosed === 0 && parStats.poolsGone - gone === 3, `disposePools ends the idle pool and returns once it has exited (~${Date.now() - t} ms)`);
}
{
  // a worker is given the program with its first chunk: checks that send every chunk to worker 0 load only it, and a
  // later check that sends chunks to all 4 workers gives the program to the 3 others then, with no fall back
  disposePools();
  const fb = parStats.fallbacks, l0 = parStats.loads, s0 = parStats.searches;
  Object.assign(parallelHooks, { serialBelow: 64, minChunk: 1e6, maxChunk: 1e6 }); // one chunk at a time: always to worker 0
  let same = 0;
  for (let i = 0; i < 10; i++) { const x = run(faults, par(faults, 4)); if (x.r === fs0.r && x.d === fs0.d) same++; }
  const first = parStats.loads - l0;
  regime("default");
  const l1 = parStats.loads, c1 = parStats.chunks;
  const x = run(faults, par(faults, 4));
  line(same === 10 && first === 10 && parStats.searches - s0 === 11, `10 checks with 4 workers whose chunks all go to worker 0: the serial result each time, ${first} programs sent (one per check)`);
  line(x.r === fs0.r && x.d === fs0.d && parStats.loads - l1 === 4 && parStats.chunks - c1 >= 4 && parStats.fallbacks === fb,
    `then a check whose chunks go to the 4 workers: the serial result, the program sent to each with its first chunk (${parStats.loads - l1}), no fall back`);
  disposePools();
  parallelHooks.minChunk = 4; parallelHooks.maxChunk = 64;
}
{
  // a wide action (a message of two int[0..1000] fields: about a million successors per state, 101 such states): a
  // worker stops its chunk at the bounds of its answer instead of keeping every successor, and main expands the rest
  // of the chunk itself; the result and the store are the serial ones, with no fall back
  const wide: Program = {
    what: "a wide action",
    service: `contract C { message Seed(a: int[0..100])  message Wide(x: int[0..1000], y: int[0..1000])  queue 2  protocol { initial I  I ? Seed -> W  W ? Wide -> F } }
service S { provides cli: C }`,
    component: `component K for S { var s: set int[0..3] max 4  on cli?Seed(a) { }  on cli?Wide(x, y) { } }`,
  };
  regime("default");
  const s = run(wide, { maxStates: 1000 });
  line(/limit\.state_budget/.test(s.r), `${wide.what}, budget 1000, serially: ${short(s.r)}`);
  for (const [what, set] of [
    ["the bound in successors (the budget)", () => {}],
    ["the bound in bytes (1 MiB)", () => { parallelHooks.chunkSlack = 1e9; parallelHooks.chunkBytes = 1 << 20; }],
  ] as const) {
    for (const w of [2, 4]) {
      const fb = parStats.fallbacks, big = parStats.bigChunks, max = parStats.maxAnswer;
      parStats.maxAnswer = 0;
      set();
      const t = Date.now();
      const x = run(wide, { maxStates: 1000, ...par(wide, w) });
      const took = Date.now() - t, answer = parStats.maxAnswer;
      parallelHooks.chunkSlack = 4096; parallelHooks.chunkBytes = 16 << 20; parStats.maxAnswer = Math.max(max, answer);
      const msg = `${wide.what}, budget 1000, ${w} workers, ${what}: the serial result and store, ${parStats.bigChunks - big} chunks stopped, largest answer ${answer} bytes, ~${took} ms`;
      console.log(`  ${msg}`);
      line(x.r === s.r && x.d === s.d && parStats.bigChunks > big && parStats.fallbacks === fb && answer <= (what.includes("bytes") ? 1 << 20 : 64 * 5200), msg);
      disposePools();
    }
  }
  // chunks stopped in the middle of a search that goes on: the faults program with answers of at most 2 KiB
  regime("default");
  parallelHooks.minChunk = 4; parallelHooks.maxChunk = 64;
  for (const w of [2, 4]) {
    const fb = parStats.fallbacks, big = parStats.bigChunks, rec = parStats.records;
    parallelHooks.chunkBytes = 2048;
    const x = run(faults, par(faults, w));
    parallelHooks.chunkBytes = 16 << 20;
    const msg = `${faults.what}, answers of at most 2 KiB, ${w} workers: the serial result and store, ${parStats.bigChunks - big} chunks stopped, ${parStats.records - rec} successors merged from the workers, no fall back`;
    console.log(`  ${msg}`);
    line(x.r === fs0.r && x.d === fs0.d && parStats.bigChunks > big && parStats.records > rec && parStats.fallbacks === fb, msg);
    disposePools();
  }
}
{
  // two workers hung at once: one fall back after about one stall bound (their chunks are not waited for one by one)
  const fb = parStats.fallbacks;
  run(faults, par(faults, 2));
  parallelHooks.stallMs = 3000;
  parallelHooks.crash = { chunk: [5, 6, 7, 8], how: "block" };
  const t = Date.now();
  const x = run(faults, par(faults, 2));
  const took = Date.now() - t;
  parallelHooks.crash = undefined; parallelHooks.stallMs = 120_000;
  console.log(`  two workers hung at once: one fall back in ~${took} ms (bound 3000 ms)`);
  line(x.r === fs0.r && x.d === fs0.d && parStats.fallbacks === fb + 1 && /stalled/.test(parStats.lastFallback) && took < 5500,
    `two workers hung at once: the serial result and store, after one fall back in ~${took} ms (bound 3000 ms)`);
  disposePools();
}
{
  // a result with a chunk in flight whose worker hangs: the result is returned without waiting for that chunk
  const km = corpus.find((p) => p.what.endsWith("/keyed-max"))!;
  const s = base.get(`${km.what} {}`)!;
  regime("stress");
  const c0 = parStats.chunks;
  const a = run(km, par(km, 2));
  const last = parStats.chunks - c0;
  run(faults, par(faults, 2)); // a warm pool of 2 (the result above ended its pool: it had chunks in flight)
  const fb = parStats.fallbacks;
  parallelHooks.stallMs = 3000;
  parallelHooks.crash = { chunk: last, how: "block" };
  const t = Date.now();
  const x = run(km, par(km, 2));
  const took = Date.now() - t;
  parallelHooks.crash = undefined; parallelHooks.stallMs = 120_000;
  console.log(`  a result with the last chunk (${last}) in flight and its worker hung: ~${took} ms`);
  line(a.r === s.r && x.r === s.r && x.d === s.d && /"violation"/.test(s.r) && parStats.fallbacks === fb && took < 2000,
    `a result with the last chunk (${last}) in flight and its worker hung: the serial result in ~${took} ms, no fall back`);
  disposePools();
  regime("default");
  parallelHooks.minChunk = 4; parallelHooks.maxChunk = 64;
}
{
  // the built checker, in a child process: its workers start under --input-type=module (the format of eval'd code),
  // and where worker threads are denied (the permission model) the check falls back instead of failing
  const dist = pathToFileURL(path.join(root, "packages/vizlang/dist/check/")).href;
  const dir = path.join(root, "test/conformance/cases/faults");
  const code = `
const [dist, dir] = process.argv.slice(-2);
const fs = await import("node:fs");
const { check } = await import(dist + "oracle.js");
const { parStats, parallelHooks } = await import(dist + "par.js");
const sv = fs.readFileSync(dir + "/service.viz", "utf8"), cp = fs.readFileSync(dir + "/component.viz", "utf8");
const serial = JSON.stringify(check(sv, cp, {}));
Object.assign(parallelHooks, { serialBelow: 0, minChunk: 1, maxChunk: 3 });
const par = JSON.stringify(check(sv, cp, { workers: 2 }));
console.log(JSON.stringify({ same: serial === par, fallbacks: parStats.fallbacks, sent: parStats.statesSent, why: parStats.lastFallback }));`;
  const child = (flags: string[]) => {
    const r = spawnSync(process.execPath, [...flags, "--input-type=module", "-e", code, dist, dir], { encoding: "utf8", timeout: 120_000 });
    try { return JSON.parse(r.stdout.trim().split("\n").pop()!) as { same: boolean; fallbacks: number; sent: number; why: string }; }
    catch { return { same: false, fallbacks: -1, sent: 0, why: `${r.status} ${r.stderr.slice(0, 300)}` }; }
  };
  const esm = child([]);
  line(esm.same && esm.fallbacks === 0 && esm.sent > 0, `the build under --input-type=module: the serial result, the workers ran (${esm.sent} states sent, ${esm.fallbacks} fall backs ${esm.why})`);
  const perm = process.allowedNodeEnvironmentFlags.has("--permission") ? "--permission" : "--experimental-permission";
  const denied = child([perm, "--allow-fs-read=*", "--no-warnings"]);
  line(denied.same && denied.fallbacks === 1 && /could not be made/.test(denied.why), `the build with worker threads denied (${perm}): the serial result, one fall back (${denied.why.split("\n")[0].slice(0, 120)})`);
}

// ---- the negative control: the test sees a transcoding broken on purpose
{
  parallelHooks.breakTranscode = true;
  let seen = 0;
  for (const w of [1, 2]) {
    const x = run(faults, par(faults, w));
    if (x.r !== fs0.r || x.d !== fs0.d) seen++;
  }
  parallelHooks.breakTranscode = false;
  console.log(`  the records left untranscoded on purpose: ${seen} of 2 runs differ`);
  line(seen === 2, `the records left untranscoded on purpose: ${seen} of 2 runs differ`);
  disposePools();
}
regime("default");
disposePools();
console.log(`  pools ended: ${parStats.poolsClosed}, seen to exit: ${parStats.poolsGone}, not within the wait: ${parStats.closeTimeouts}; programs sent: ${parStats.loads}`);
line(parStats.poolsClosed === parStats.poolsGone && parStats.closeTimeouts === 0, `every pool ended was seen to exit: ${parStats.poolsGone} of ${parStats.poolsClosed}, ${parStats.closeTimeouts} not within the wait`);

console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
