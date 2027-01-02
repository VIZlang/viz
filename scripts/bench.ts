// The benchmark corpus of the checker: programs of examples/ and test/conformance/cases/ (and E4's wide ranges of
// packages/vizlang/test/e4.ts), each scaled by its parameters (queue bounds, fault budgets, key counts, ranges) to 3 or
// 4 sizes, one family per engine and feature. Every variant is checked in a fresh worker thread; for each it reports
// the verdict, the states, the median time of the repeats, the states per second and the peak resident memory (as
// scripts/bench-scale.ts measures it). It measures the built checker of each checkout (packages/vizlang/dist, as `viz`
// runs it; through tsx the sources run about 1.6 times slower): run npm run build in each first. The verdict and the
// states of each variant are fixed below: a run that finds others says so (`drift`), since a change of the state count
// is a change of the search, not of its speed.
//
//   npx tsx scripts/bench.ts [--quick] [--repeats N] [--only TEXT] [--json out.json] [--max-seconds S]
//                            [--root DIR] [--compare BASE_DIR] [--threshold R] [--report-only] [--verbose]
//
// --quick       the CI set (one or two sizes of each family, 0.03 to 2.5 s each on the build: about 65 s at 5 repeats,
//               135 s with --compare on an 8-core machine)
// --repeats N   runs of each variant (default 5 with --quick, 3 without); the runs go round-robin over the variants,
//               so a burst of load on the machine falls on several variants once rather than on one variant N times
// --only TEXT  only the variants whose name contains TEXT (a plain substring)
// --root DIR    the checkout whose checker is measured (default: this one); the corpus always comes from this one
// --compare DIR also measure the checker of DIR (the base of a pull request), alternating with --root run by run
//               (ABBA order), and report the ratio head/base of each variant and their geometric mean
// --threshold R with --compare, exit 1 when the geometric mean of the ratios is above R (default 1.10), when the
//               geometric mean of one engine's variants is above R + 0.05, or when a variant is above R + its noise
//               band and above 1.25
// --report-only with --compare, report what --threshold would flag, without the exit code. A run that does not end
//               with a verdict (crash, timeout, refused program) still exits non-zero, and is left out of the ratios
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";

// ------------------------------------------------------------------ the corpus

type Engine = "explore" | "keyed" | "timed" | "e4";
interface Variant {
  family: string; engine: Engine; name: string; quick?: boolean;
  svc: () => string; comp: () => string; opts?: Record<string, unknown>;
  /** the verdict and the states this variant gives (null: those of EXPECTED, by name) */
  expect: { result: string; states: number } | null;
}

const read = (p: string) => fs.readFileSync(p, "utf8");
/** replaces every `from` by `to`, and fails if there is none: a variant must never silently stay the original */
function sub(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`bench: '${from}' is not in the program`);
  return text.split(from).join(to);
}
const subs = (text: string, pairs: [string, string][]) => pairs.reduce((t, [a, b]) => (a === b ? t : sub(t, a, b)), text);

const C = "test/conformance/cases/", E = "examples/";
/** The verdict and the states of each variant on release/0.2 at 964430e (2026-12-14), from one run of the full set;
 *  repeated runs gave the same (`stable` in the output), and so did the release at 8349c99 (the byte encoding, the
 *  structural sharing and the slim store in). A run that differs reports DRIFT. */
const EXPECTED: Record<string, { result: string; states: number }> = {
  "faults f1 q3/2": { result: "proved", states: 7_879 },
  "faults f2 q3/2": { result: "violation/queue_full", states: 72_055 },
  "faults f2 q4/3": { result: "proved", states: 113_959 },
  "faults f3 q4/3": { result: "violation/queue_full", states: 905_237 },
  "broker dead_letter 3 max 1": { result: "proved", states: 1_206 },
  "broker dead_letter 5 max 1": { result: "proved", states: 2_322 },
  "broker dead_letter 3 max 2": { result: "violation/property", states: 60_258 },
  "broker dead_letter 4 max 2": { result: "violation/property", states: 203_163 },
  // the native mode (docs/design/item3-proof.md, G6): its milestone M2 stores one state for all the orders of a port's conversations
  "broker native dead_letter 3 max 1": { result: "proved", states: 638 },
  "broker native dead_letter 5 max 1": { result: "proved", states: 1_218 },
  "broker native dead_letter 3 max 2": { result: "violation/property", states: 13_524 },
  "broker native dead_letter 4 max 2": { result: "violation/property", states: 43_767 },
  "keyed lease max 2 loss 1 dup 1": { result: "proved", states: 2_870 },
  "keyed lease max 2 loss 2 dup 2": { result: "proved", states: 68_587 },
  "keyed lease max 3 loss 2 dup 2": { result: "proved", states: 128_608 },
  "keyed lease max 2 loss 3 dup 3": { result: "proved", states: 1_031_119 },
  "collections clients 1 holds 2 amount 1..2": { result: "proved", states: 1_517 },
  "collections clients 2 holds 2 amount 1..1": { result: "proved", states: 7_196 },
  "collections clients 2 holds 1 amount 1..2": { result: "proved", states: 42_177 },
  "collections clients 2 holds 2 amount 1..2": { result: "proved", states: 99_955 },
  "timed session": { result: "proved", states: 235 },
  "entry-time clients 2 holds 1": { result: "violation/queue_full", states: 5_111 },
  "entry-time clients 2 holds 2": { result: "violation/queue_full", states: 15_389 },
  "entry-time clients 3 holds 1": { result: "violation/queue_full", states: 63_736 },
  "dates 3 days": { result: "proved", states: 674 },
  "dates 7 days": { result: "proved", states: 6_960 },
  "dates 10 days": { result: "proved", states: 19_077 },
  "dates 14 days": { result: "proved", states: 50_031 },
  "timeline back 2 max 1 queue 1": { result: "proved", states: 174 },
  "timeline back 4 max 4 queue 2": { result: "proved", states: 2_015 },
  "timeline back 6 max 6 queue 3": { result: "proved", states: 6_083 },
  "timeline back 8 max 8 queue 3": { result: "proved", states: 13_560 },
  "ordered kept 2 feeds 1 queue 2": { result: "proved", states: 92 },
  "ordered kept 5 feeds 1 queue 5": { result: "proved", states: 287 },
  "ordered kept 1 feeds 2 queue 1": { result: "proved", states: 92_225 },
  "payment loss 1 dup 1": { result: "proved", states: 537 },
  "payment loss 2 dup 2": { result: "proved", states: 5_483 },
  "payment loss 3 dup 3": { result: "proved", states: 47_460 },
  "payment loss 4 dup 4": { result: "proved", states: 384_198 },
  "e4 max 0..1e+3": { result: "proved", states: 4 },
  "e4 sum 0..1e+3": { result: "violation/property", states: 4 },
  "e4 max 0..1e+6": { result: "proved", states: 4 },
  "e4 sum 0..1e+6": { result: "violation/property", states: 4 },
  "e4 max 0..1e+9": { result: "proved", states: 4 },
  "e4 sum 0..1e+9": { result: "violation/property", states: 4 },
};
const variants: Variant[] = [];
const add = (v: Variant) => variants.push({ ...v, expect: v.expect ?? EXPECTED[v.name] ?? null });

// 1. Faults (keyed search: `order none`, `reorder`): bench-scale's program, its budgets and queues raised together.
for (const [f, qc, qb, quick, expect] of [
  [1, 3, 2, true, null], [2, 3, 2, true, null], [2, 4, 3, false, null], [3, 4, 3, false, null],
] as const) {
  add({
    family: "faults", engine: "keyed", name: `faults f${f} q${qc}/${qb}`, quick, expect,
    svc: () => subs(read(C + "faults/service.viz"), [["queue 3", `queue ${qc}`], ["queue 2", `queue ${qb}`],
      ["loss 1 on be, dup 1 on be, reorder 1 on be", `loss ${f} on be, dup ${f} on be, reorder ${f} on be`]]),
    comp: () => read(C + "faults/component.viz"),
  });
}

// 2. Brokers (F9): the queue worker, with more redeliveries before the dead letter and more jobs at once, in both modes
// of the search of brokers (the default, the reference, keeps the names it had).
for (const [d, m, quick, expect] of [
  [3, 1, true, null], [5, 1, true, null], [3, 2, false, null], [4, 2, false, null],
] as const) for (const native of [false, true]) {
  add({
    family: "broker", engine: "keyed", name: `broker ${native ? "native " : ""}dead_letter ${d} max ${m}`, quick, expect, ...(native ? { opts: { brokers: "native" } } : {}),
    svc: () => subs(read(E + "queue-worker/service.viz"), [["dead_letter 3", `dead_letter ${d}`], ["max 1", `max ${m}`]]),
    comp: () => subs(read(E + "queue-worker/component.viz"), [["int[0..2]", `int[0..${d - 1}]`], ["retries < 2", `retries < ${d - 1}`]]),
  });
}

// 3. Keyed conversations (`per`, `new`, `dedup`, `max`): the order lease, with more leases and larger fault budgets.
for (const [m, l, dp, quick, expect] of [
  [2, 1, 1, true, null], [2, 2, 2, true, null], [3, 2, 2, false, null], [2, 3, 3, false, null],
] as const) {
  add({
    family: "keyed", engine: "keyed", name: `keyed lease max ${m} loss ${l} dup ${dp}`, quick, expect,
    svc: () => subs(read(E + "order-lease/service.viz"), [["max 2", `max ${m}`], ["at_most 2", `at_most ${m}`], ["loss 1, dup 1", `loss ${l}, dup ${dp}`],
      ["queue 2", `queue ${1 + dp}`], ["queue 1", `queue ${dp}`]]),
    comp: () => subs(read(E + "order-lease/component.viz"), [["int[0..2]", `int[0..${m}]`], ["n == 2", `n == ${m}`]]),
  });
}

// 4. Collections (F3): maps, sets, aggregates and `for`, with more clients, more holds and wider fields. The case's
// property is violated early (it shows a counterexample), and its `seen` set fills once enough keys have come and
// gone; here both are left out, so the search covers every state and proves.
for (const [k, h, amount, quick, expect] of [
  [1, 2, 2, true, null], [2, 2, 1, true, null], [2, 1, 2, false, null], [2, 2, 2, false, null],
] as const) {
  add({
    family: "collections", engine: "keyed", name: `collections clients ${k} holds ${h} amount 1..${amount}`, quick, expect,
    svc: () => subs(read(C + "collections/service.viz"), [["max 3", `max ${k}`], ["property refused_first: never cli!Released", ""],
      ["type Amount = int[1..2]", `type Amount = int[1..${amount}]`]]),
    comp: () => subs(read(C + "collections/component.viz"), [["add id to seen", ""], ["} max 2", `} max ${h}`], ["size(holds) == 2", `size(holds) == ${h}`]]),
  });
}

// 5. Time (F5, zones): the session with a timer and a backend timeout. Its zones do not grow with the windows, the
// queues or the sessions at once (each session is its own instance), so it has one size; the timed family that grows
// is the next one.
add({
  family: "timed", engine: "timed", name: "timed session", quick: true, expect: null,
  svc: () => read(C + "time/service.viz"), comp: () => read(C + "time/component.viz"),
});

// 6. Instants and timers in map entries (F3 with F5): more clients, more holds. Every size ends in queue_full (the log
// fills as the expiries come); the search still covers thousands of zones before it.
for (const [k, h, q, quick, expect] of [
  [2, 1, 4, true, null], [2, 2, 4, false, null], [3, 1, 4, false, null],
] as const) {
  add({
    family: "timed", engine: "timed", name: `entry-time clients ${k} holds ${h}`, quick, expect,
    svc: () => subs(read(C + "entry-time/service.viz"), [["max 2", `max ${k}`], ["queue 2", `queue ${q}`]]),
    comp: () => subs(read(C + "entry-time/component.viz"), [["} max 1", `} max ${h}`], ["size(holds) == 1", `size(holds) == ${h}`]]),
  });
}

// 7. Dates (F5b): the date clock over a longer calendar.
for (const [days, quick, expect] of [[3, false, null], [7, true, null], [10, false, null], [14, false, null]] as const) {
  const end = (n: number) => `@2027-01-${String(n).padStart(2, "0")}`;
  add({
    family: "dates", engine: "timed", name: `dates ${days} days`, quick, expect,
    svc: () => subs(read(C + "date-clock/service.viz"), [["@2027-01-01 .. @2027-01-03", `@2027-01-01 .. ${end(days)}`],
      ["@2026-12-31T12:00 .. @2027-01-03T12:00", `@2026-12-31T12:00 .. ${end(days)}T12:00`], ["int[0..2]", `int[0..${days - 1}]`]]),
    comp: () => read(C + "date-clock/component.viz"),
  });
}

// 8. Timelines (F6b): the HTLC watcher with more moves back and a wider window of expiries.
for (const [back, moves, q, quick, expect] of [[2, 1, 1, false, null], [4, 4, 2, true, null], [6, 6, 3, false, null], [8, 8, 3, false, null]] as const) {
  add({
    family: "timeline", engine: "timed", name: `timeline back ${back} max ${moves} queue ${q}`, quick, expect,
    svc: () => subs(read(C + "timeline/service.viz"), [["back 2 max 1", `back ${back} max ${moves}`], ["queue 1", `queue ${q}`]]),
    comp: () => read(C + "timeline/component.viz"),
  });
}

// 9. Ordered values (F6): more stamps kept and deeper queues, then two keyed feeds at once (the step that grows).
for (const [k, f, q, quick, expect] of [[2, 1, 2, false, null], [5, 1, 5, true, null], [1, 2, 1, false, null]] as const) {
  add({
    family: "ordered", engine: "keyed", name: `ordered kept ${k} feeds ${f} queue ${q}`, quick, expect,
    svc: () => subs(read(C + "ordered/service.viz"), [["queue 2", `queue ${q}`], ...(f === 1 ? [] : [["type Stamp = ordered", "type Stamp = ordered\ntype F = opaque"],
      ["contract Feed {", "contract Feed {\n  key f: F"], ["provides cli: Feed", `provides cli: Feed max ${f}`]] as [string, string][])]),
    comp: () => subs(read(C + "ordered/component.viz"), [["max 2", `max ${k}`], ["size(kept) < 2", `size(kept) < ${k}`],
      ...(f === 1 ? [] : [["on cli?Report(at)", "on cli[c]?Report(at)"], ["on cli?Ask(at)", "on cli[c]?Ask(at)"], ["send cli!", "send cli[c]!"]] as [string, string][])]),
  });
}

// 10. The 0.1 search without new forms (explore.ts): the payment, with larger loss and duplication budgets.
for (const [l, dp, quick, expect] of [[1, 1, false, null], [2, 2, true, null], [3, 3, true, null], [4, 4, false, null]] as const) {
  add({
    family: "explore", engine: "explore", name: `payment loss ${l} dup ${dp}`, quick, expect,
    svc: () => subs(read(E + "payment/service.viz"), [["loss 1, dup 1", `loss ${l}, dup ${dp}`],
      ...(dp === 1 ? [] : [["  protocol {", `  queue ${dp + 1}\n  protocol {`]] as [string, string][])]),
    comp: () => read(E + "payment/component.viz"),
  });
}

// 11. E4 (BDD, wide integer ranges; packages/vizlang/test/e4.ts): a running maximum (proved over the whole range) and
// a sum of two messages that hits one value (a violation), at ranges of 10^3, 10^6 and 10^9. E4's states are
// skeletons (states without their integers), so its states per second do not compare with the other engines'.
const e4svc = (hi: number) => `
type Big = int[0..${hi}]
contract Front {
  message Set(n: Big)
  message Ok
  message Err
  queue 1
  protocol { initial I  I ? Set -> W  W ! Ok -> I  W ! Err -> I }
}
service S {
  provides cli: Front
  property safe: never cli!Err
}
`;
const e4comp = (body: string) => `
component C for S {
  var x: Big = 0
  var y: Big = 0
  on cli?Set(n) { ${body} }
}
`;
for (const [hi, quick] of [[1_000, true], [1_000_000, false], [1_000_000_000, true]] as const) {
  add({
    family: "e4", engine: "e4", name: `e4 max 0..${hi.toExponential(0)}`, quick, expect: null, opts: { engine: "bdd" },
    svc: () => e4svc(hi), comp: () => e4comp("if n > x { y = x  x = n }  if x < n or y > x { send cli!Err } else { send cli!Ok }"),
  });
  add({
    family: "e4", engine: "e4", name: `e4 sum 0..${hi.toExponential(0)}`, quick, expect: null, opts: { engine: "bdd" },
    svc: () => e4svc(hi), comp: () => e4comp(`if x + n == ${Math.floor(hi * 1.2345)} and x != n { send cli!Err } else { y = x  x = n  send cli!Ok }`),
  });
}

// ------------------------------------------------------------------ one run, in a worker

/** `error`: the message of an error, or the detail of a violation */
type Result = { result: string; states: number; ms: number; peakBytes: number; error?: string };

/** The built checker of a checkout; it must be current: a source file newer than the build stops the run. */
function oracleOf(root: string): string {
  const pkg = path.join(root, "packages", "vizlang"), built = path.join(pkg, "dist", "check", "oracle.js");
  if (!fs.existsSync(built)) throw new Error(`bench: ${root} has no build: run npm run build there first`);
  const newest = (d: string): number => fs.readdirSync(d, { withFileTypes: true })
    .reduce((m, e) => Math.max(m, e.isDirectory() ? newest(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).mtimeMs), 0);
  if (newest(path.join(pkg, "src")) > fs.statSync(built).mtimeMs) throw new Error(`bench: the sources of ${root} are newer than its build: run npm run build there first`);
  return built;
}
/** One run of variant `index` with the checker of `oracle`, in a fresh worker: the program's text is made here, from
 *  this checkout's corpus, so both checkouts check the same text. */
async function runOne(oracle: string, index: number, maxSeconds: number): Promise<Result> {
  let base = 0, peak = 0;
  let sample: ReturnType<typeof setInterval> | undefined;
  const v = variants[index];
  const w = new Worker(new URL("./bench-worker.mjs", import.meta.url), { workerData: { oracle, svc: v.svc(), comp: v.comp(), opts: v.opts ?? {} }, resourceLimits: { maxOldGenerationSizeMb: 12000 } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const r = await new Promise<Omit<Result, "peakBytes">>((res, rej) => {
    w.on("message", (m) => {
      if (m.ready) {
        base = peak = process.memoryUsage.rss();
        sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 20);
        timer = setTimeout(() => res({ result: "timeout", states: NaN, ms: maxSeconds * 1000 }), maxSeconds * 1000);
        w.postMessage("go");
      } else res(m);
    });
    w.once("error", rej);
  });
  clearInterval(sample);
  clearTimeout(timer);
  peak = Math.max(peak, process.memoryUsage.rss());
  await w.terminate();
  return { ...r, peakBytes: peak - base };
}

/** a run that ended with a verdict (proved, or a violation): anything else (a crash, a timeout, a refused program, or
 *  an inconclusive search stopped by a limit, whose reason is in `error`) is a failure of the run, not a result */
const finished = (r: Result) => (r.result === "proved" || r.result.startsWith("violation")) && Number.isFinite(r.ms);
/** the checker of this root is older than the variant's option and ignored it (bench-worker.mjs): nothing measured. For
 *  the base that is no failure: the comparison has no value for the variant. The head must have every option. */
const NO_OPTION = "no such option";
const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b), m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
/** the share of the machine's CPU time that was busy (every process, this one included) since `from` */
const cpuTimes = () => os.cpus().map((c) => c.times);
function busyShare(from: ReturnType<typeof cpuTimes>): number {
  const to = cpuTimes();
  let busy = 0, all = 0;
  to.forEach((t, i) => {
    const f = from[i];
    const d = { user: t.user - f.user, nice: t.nice - f.nice, sys: t.sys - f.sys, idle: t.idle - f.idle, irq: t.irq - f.irq };
    busy += d.user + d.nice + d.sys + d.irq;
    all += d.user + d.nice + d.sys + d.irq + d.idle;
  });
  return all ? busy / all : NaN;
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (f: string) => args.includes(f);
  const val = (f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
  const quick = flag("--quick");
  const repeats = Number(val("--repeats") ?? (quick ? 5 : 3));
  if (!Number.isInteger(repeats) || repeats < 1) { console.error("--repeats takes a whole number of at least 1"); process.exit(2); }
  const maxSeconds = Number(val("--max-seconds") ?? 300);
  const threshold = Number(val("--threshold") ?? 1.1);
  // a plain substring of the variants' names, not a pattern: the argument is never compiled
  const only = val("--only") ?? null;
  const out = val("--json");
  const roots: { label: string; dir: string; oracle: string }[] = [];
  const addRoot = (label: string, dir: string) => roots.push({ label, dir, oracle: oracleOf(dir) });
  addRoot("head", path.resolve(val("--root") ?? "."));
  if (val("--compare")) addRoot("base", path.resolve(val("--compare")!));

  const chosen = variants.map((v, i) => ({ v, i })).filter(({ v }) => (!quick || v.quick) && (only === null || v.name.includes(only)));
  const cpu = os.cpus();
  const meta = {
    node: process.version, cpu: cpu[0].model.trim(), threads: cpu.length, platform: `${os.platform()} ${os.release()}`,
    totalMemMiB: Math.round(os.totalmem() / 2 ** 20), set: quick ? "quick" : "full", repeats,
    // the checkouts by label and their path relative to the current directory: no absolute path is written out
    roots: roots.map((r) => ({ label: r.label, dir: path.relative(process.cwd(), r.dir) || "." })), date: new Date().toISOString(),
  };
  console.log(`machine: ${meta.cpu}, ${meta.threads} threads, Node ${meta.node}; ${meta.set} set, ${chosen.length} variants, ${repeats} repeats${roots.length > 1 ? ", head and base alternated" : ""}`);

  const t0 = Date.now(), cpu0 = cpuTimes();
  const runs = new Map<string, Result[]>();
  for (let r = 0; r < repeats; r++) {
    for (const { v, i } of chosen) {
      // ABBA: head first on even repeats, base first on odd ones
      const order = roots.length > 1 && (r + i) % 2 ? [...roots].reverse() : roots;
      for (const root of order) {
        const k = `${root.label}\u0000${i}`;
        const res = await runOne(root.oracle, i, maxSeconds);
        if (!runs.has(k)) runs.set(k, []);
        runs.get(k)!.push(res);
        if (flag("--verbose")) console.log(`    ${root.label} ${v.name}: ${res.result} ${res.states} states ${res.ms.toFixed(0)} ms${res.error ? ` (${res.error})` : ""}`);
      }
    }
    process.stdout.write(`  repeat ${r + 1}/${repeats} done at ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  }
  const wall = (Date.now() - t0) / 1000, busy = busyShare(cpu0);

  const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
  const rows = [];
  for (const root of roots) {
    for (const { v, i } of chosen) {
      const rs = runs.get(`${root.label}\u0000${i}`)!;
      const ms = rs.map((x) => x.ms), med = median(ms), last = rs[rs.length - 1];
      const stable = rs.every((x) => x.result === last.result && (x.states === last.states || (Number.isNaN(x.states) && Number.isNaN(last.states))));
      const drift = v.expect && last.result !== NO_OPTION && (v.expect.result !== last.result || v.expect.states !== last.states);
      // a run that did not end with a verdict: a crash, a timeout, or a program the checker refused
      const failed = rs.filter((x) => !finished(x) && !(root.label === "base" && x.result === NO_OPTION)).length;
      rows.push({
        root: root.label, family: v.family, engine: v.engine, variant: v.name, quick: !!v.quick,
        result: last.result, states: last.states, stable, drift: !!drift, failed, complete: rs.every(finished), expect: v.expect, ...(last.error ? { error: last.error } : {}),
        msMedian: med, msMin: Math.min(...ms), msMax: Math.max(...ms), spread: (Math.max(...ms) - Math.min(...ms)) / med, msAll: ms,
        perSec: v.engine === "e4" ? null : last.states / (med / 1000), peakBytes: median(rs.map((x) => x.peakBytes)),
      });
    }
  }
  for (const root of roots) {
    console.log(`\n== ${root.label} (${path.relative(process.cwd(), root.dir) || "."})`);
    for (const r of rows.filter((x) => x.root === root.label)) {
      console.log(`  ${r.variant.padEnd(38)} ${r.result.padEnd(22)} ${fmt(r.states).padStart(10)} st ${r.msMedian.toFixed(0).padStart(7)} ms ±${(100 * r.spread / 2).toFixed(0).padStart(2)}% ${r.perSec === null ? "".padStart(10) : fmt(r.perSec).padStart(10)} st/s ${fmt(r.peakBytes / 2 ** 20).padStart(6)} MiB${r.failed ? `  FAILED (${r.failed} of ${r.msAll.length} runs)` : ""}${r.stable ? "" : "  UNSTABLE"}${r.drift ? `  DRIFT (expected ${r.expect!.result} ${fmt(r.expect!.states)})` : ""}${r.error ? `  ${r.error}` : ""}`);
    }
  }
  let compare: { variant: string; engine: Engine; ratio: number; band: number; flagged: boolean; sameSearch: boolean; finished: boolean; absent: boolean }[] = [];
  let geomean = NaN, fail = false;
  const byEngine: Record<string, number> = {};
  const gm = (rs: number[]) => Math.exp(rs.reduce((a, r) => a + Math.log(r), 0) / rs.length);
  if (roots.length > 1) {
    const head = rows.filter((x) => x.root === "head"), base = rows.filter((x) => x.root === "base");
    compare = head.map((h, j) => {
      const b = base[j];
      // only complete, stable work of the same search is compared: a timeout has a finite time (the limit) but
      // measures nothing, and a search of other states is other work (it shows as "search differs", not as a speed)
      const ok = h.complete && b.complete && h.stable && b.stable && h.result === b.result && h.states === b.states;
      const ratio = ok ? h.msMedian / b.msMedian : NaN;
      // the noise band of this variant: half the relative spread of each side, added
      const band = (h.spread + b.spread) / 2;
      return { variant: h.variant, engine: h.engine, ratio, band, flagged: ratio > Math.max(1.25, threshold + band), sameSearch: h.result === b.result && h.states === b.states, finished: h.complete && b.complete, absent: b.result === NO_OPTION };
    });
    const rs = compare.map((c) => c.ratio).filter(Number.isFinite);
    geomean = gm(rs);
    // a change to one engine is diluted in the mean of all: each engine's own mean is judged too, with a margin for
    // its fewer variants
    for (const e of new Set(compare.map((c) => c.engine))) {
      const es = compare.filter((c) => c.engine === e && Number.isFinite(c.ratio)).map((c) => c.ratio);
      if (es.length) byEngine[e] = gm(es);
    }
    const engineFail = Object.values(byEngine).some((g) => g > threshold + 0.05);
    fail = geomean > threshold || engineFail || compare.some((c) => c.flagged);
    console.log(`\n== head / base (time ratio; > 1 is slower)`);
    for (const c of compare) console.log(`  ${c.variant.padEnd(38)} ${Number.isFinite(c.ratio) ? c.ratio.toFixed(3) : "  n/a"}  band ±${(100 * c.band).toFixed(0)}%${c.flagged ? "  SLOWER" : ""}${c.absent ? "  (the base has no such option)" : !c.finished ? "  (did not finish)" : c.sameSearch ? "" : "  (search differs)"}`);
    console.log(`  by engine: ${Object.entries(byEngine).map(([e, g]) => `${e} ${g.toFixed(3)}${g > threshold + 0.05 ? " SLOWER" : ""}`).join(", ")} (threshold ${(threshold + 0.05).toFixed(2)})`);
    console.log(`  geometric mean ${geomean.toFixed(3)} (threshold ${threshold})${fail ? "  FAIL" : ""}`);
  }
  if (out) fs.writeFileSync(out, JSON.stringify({ meta: { ...meta, wallSeconds: wall, machineBusy: busy }, rows, compare, geomean, byEngine }, null, 2));
  // the last line, and the workflow's sign that the report is complete: printed only once the JSON is written
  console.log(`\nwall ${wall.toFixed(0)} s; machine busy ${(100 * busy).toFixed(0)}% of all threads during the run (this run included)`);
  // a slowdown fails only without --report-only; a run that did not finish fails always, after the reports are written
  const runFailures = rows.filter((r) => r.failed);
  if (runFailures.length) console.log(`\n${runFailures.length} variant(s) had runs that did not finish: ${runFailures.map((r) => `${r.root} ${r.variant}`).join(", ")}`);
  if (runFailures.length || (fail && !flag("--report-only"))) process.exitCode = 1;
}

await main();
