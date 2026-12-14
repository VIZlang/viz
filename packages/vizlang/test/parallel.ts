// PO16 under PO18: the parallel search without time (src/check/par.ts, docs/design/item11-parallel.md) gives the
// serial result, byte for byte, and the same store. Every program of the corpus that the 0.1 search checks
// (examples/, test/conformance/cases/, test/exactness/), with the default budget and a budget of 500 states, runs
// serially and then with 1, 2, 3, 4 and 8 workers, under the default chunking and under a stress chunking (chunks of 1
// to 3 states, nothing expanded on the main thread): the result's JSON (without `ms`) and a hash of the whole store
// (every record of every table in id order, and each state's count, parent and successor number) are equal. Then
// small programs reach what the corpus does not (an unreachable goal, a cut of D6, the F6 limit, the budget of a
// trace's rebuild); a worker killed, exiting, crashing, out of memory or hung in the middle of a search, and workers
// given other sources, leave the result and the store as they are (the search goes on serially); and a transcoding
// broken on purpose is seen.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../src/lang/parser.js";
import { buildModel, newForms } from "../src/lang/typecheck.js";
import { DslComponent } from "../src/check/impl.js";
import { exploreKeyed } from "../src/check/keyed.js";
import { encodingHooks } from "../src/check/encode.js";
import { disposePools, parStats, parallelHooks } from "../src/check/par.js";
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
    const sent = parStats.statesSent;
    const x = run(p, { ...p.opts, ...par(p, w) });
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
    `a worker hung in its chunk 5 (${how}), ${w} workers: the serial result and store, after one fall back in ${took} ms (${short(x.r)}; ${parStats.lastFallback.split("\n")[0].slice(0, 100)})`);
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

console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
