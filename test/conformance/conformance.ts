// Conformance suite v0 (AT13 for the 0.x language): for each pair, traces from the model's state graph (harness.ts)
// run against `viz run` and against the runtime with the code `viz gen` wrote; both must agree at every step.
//
//   tsx test/conformance/conformance.ts [--count N] [--http]
//       the examples, the cases in test/conformance/cases, the programs of late-ack.ts, the exactness cases and N random pairs of the differential test (default 100); with --http,
//       the runtime also runs behind its HTTP adapter, every message over a socket
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generate } from "../../packages/vizlang/test/differential/generate.js";
import { unitStart, wallAt } from "../../packages/vizlang/src/lang/dates.js";
import { namedZone } from "../../packages/vizlang/src/lang/zones.js";
import { REPO_ROOT } from "../lib/run.js";
import { OutOfTurn, overHttp } from "./http.js";
import { LATE_ACK } from "./late-ack.js";
import type { Action } from "../../packages/vizlang/src/run/step.js";
import { Did, Pair, Transport, allTransitions, compare, inProcess, inProcessOnly, load, loadGenerated, traces } from "./harness.js";

const args = process.argv.slice(2);
const count = Number(args.includes("--count") ? args[args.indexOf("--count") + 1] : 100);
const http = args.includes("--http");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-conformance-"));
const read = (p: string) => fs.readFileSync(p, "utf8");

let pairs = 0, ran = 0, failures = 0;
const missing: string[] = [];

/** What the suite leaves out: each is told, and the suite fails where it is more than `most`. The programs and the seeds are fixed, so more is a change of a generator, of the search or of the adapter */
const LEFT = { loads: "random pairs that do not load", cut: "searches cut at their budget", here: "programs that run in process only", turn: "traces that have no run over HTTP: a message of their queue waits for the answer to one before it (each peer apart)", steps: "protocol transitions of the examples with no trace" };
const left: Record<keyof typeof LEFT, number> = { loads: 0, cut: 0, here: 0, turn: 0, steps: 0 };
const most: typeof left = { loads: 0, cut: 27, here: 6, turn: 8, steps: 10 };

/** A way to reach the runtime: one setup per pair, one session (its own entity) per trace, each done before the next begins. */
type Net = (p: Pair, g: Awaited<ReturnType<typeof loadGenerated>>) => Promise<{ session(entity: string): Transport | Promise<Transport>; close(): Promise<void> }>;
const nets: [string, Net][] = [["in process", async (p, g) => ({ session: (e) => inProcess(g, p.service, e), close: async () => {} })]];
if (http) nets.push(["http", (p, g) => overHttp(g, p.service)]);
/** the programs of late-ack.ts run over this one too: their traces ask the peer for messages out of turn, and keep some without an answer */
const SLOW: [string, Net] = ["http, a slow peer", (p, g) => overHttp(g, p.service, 20)];

/** the zones of the program's clocks whose wall clock shows again, inside the ranges, what it has shown: by a scan of every
 *  minute, with none of the harness's own reading of the tables */
function goesBack(g: Awaited<ReturnType<typeof loadGenerated>>): string[] {
  const cs = (g.component.clocks ?? []).flatMap((c) => (c.zone ? [{ ...c, zone: namedZone(c.zone.name, c)! }] : []));
  const from = Math.max(...cs.map((c) => unitStart(0, c))), to = Math.min(...cs.map((c) => unitStart(c.n, c)));
  return [...new Set(cs.filter((c) => {
    for (let t = from, top = -Infinity; t < to; t += 60_000) { const w = wallAt(t, c.zone.table); if (w < top) return true; top = w; }
    return false;
  }).map((c) => c.zone.name))];
}

/** the programs in which a clock of each of these zones goes back inside the ranges: written here, since a case whose dates are
 *  moved off the night of its transition has no such stretch, and nothing else would tell */
const GOES_BACK: Record<string, string[]> = {
  "examples/daily-cutoff/component.viz": ["Europe/Paris"], "examples/daily-cutoff/component-next-van.viz": ["Europe/Paris"],
  "test/conformance/cases/zone-half-hour": ["Australia/Lord_Howe"], "test/conformance/cases/zone-midnight": ["America/Sao_Paulo"],
  "test/conformance/cases/zone-midnight-passed": ["America/St_Johns"], "test/conformance/cases/zone-october": ["Europe/Paris"],
  "test/conformance/cases/zone-seconds": ["Europe/Paris"], "test/conformance/cases/zone-two": ["America/New_York", "America/Havana"],
};
const unread = new Set(Object.keys(GOES_BACK));

/** `what`: an example or a case, whose targets are told; a pair of test/exactness; a random pair, which has nothing to run if it does not typecheck (the others must load); or a program of late-ack.ts */
async function one(name: string, svc: string, comp: string, what: "example" | "exact" | "random" | "late") {
  let pair: Pair;
  try { pair = load(svc, comp); } catch (e) {
    if (what === "random") left.loads++;
    else { failures++; console.log(`FAIL ${name}: does not load: ${(e as Error).message}`); }
    return;
  }
  pairs++;
  const t = traces(pair), example = what === "example";
  if (!t.complete) left.cut++;
  if (!t.traces.length) { failures++; console.log(`FAIL ${name}: no trace`); }
  if (what === "late") for (const x of [/^broker late Ack taken jobs$/, /^deliver jobs.*, after a late Ack$/, ...(name.includes("reorder") ? [/^broker late Ack passed jobs$/] : [])])
    if (!t.traces.some((y) => x.test(y.target))) { failures++; console.log(`FAIL ${name}: no trace to ${x}`); }
  const g = await loadGenerated(pair, tmp, `${pairs}-${name}`);
  const only = nets.length > 1 && inProcessOnly(name, pair.service);
  if (only) left.here++;
  for (const [netName, make] of only ? nets.slice(0, 1) : http && what === "late" ? [...nets, SLOW] : nets) {
    const setup = await make(pair, g);
    let n = 0;
    for (const tr of t.traces) {
      let diff: string | null;
      try { diff = await compare(pair, tr, await setup.session(`t${++n}`)); } catch (e) {
        if (e instanceof OutOfTurn) { left.turn++; console.log(`  ${name} [${netName}]: the trace to "${tr.target}" has no run over HTTP`); continue; }
        diff = `error: ${(e as Error).message}`;
      }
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
    // without a step there, a runtime whose now(D) is what the wall clock shows would agree on every trace
    const back = goesBack(g), must = GOES_BACK[name] ?? [];
    unread.delete(name);
    if ([...back].sort().join() !== [...must].sort().join()) { failures++; console.log(`FAIL ${name}: the zones whose clock goes back inside its ranges are ${back.join() || "none"}, not ${must.join() || "none"}`); }
    for (const z of back) if (![...covered].some((x) => x.endsWith(` in a stretch shown again in ${z}`))) { failures++; console.log(`FAIL ${name}: the clock of ${z} goes back, and no trace has a step in the stretch it shows again`); }
    const miss = allTransitions(pair.service).filter((x) => !covered.has(x));
    missing.push(...miss.map((m) => `${name}: ${m}`));
    console.log(`  ${name}: ${t.traces.length} traces, ${t.states} states${t.complete ? "" : " (search cut at its budget)"}, ` +
      `${miss.length ? `${miss.length} protocol transition(s) not reached` : "every protocol transition reached"}`);
  }
}

/** `compare` ends at a delivery that the `Ack` crossed, and at a violation; a dead letter that is one stands. It must look at all that the runtime reports of that last step: here each is made wrong, one at a time */
async function wrongEnds() {
  const of = (name: string) => ["service.viz", "component.viz"].map((f) => read(path.join(REPO_ROOT, "test", "conformance", "cases", name, f))), WRONG: [what: string, f: (d: Did) => Did][] = [
    ["a violation", (d) => ({ ...d, violation: d.violation ? "deadlock" : "property p" })], ["an outcome", (d) => ({ ...d, outcome: "deferred" })], ["an event", (d) => ({ ...d, events: [...d.events, "jobs!Ack"] })],
    ["a reply", (d) => ({ ...d, replies: [["r", JSON.stringify({ port: "p", reply: { message: "M", fields: {} } })]] })], ["the state", (d) => d], ["a message sent", (d) => d],
  ];
  for (const [target, svc, comp] of [["deliver jobs: crossed by the Ack", LATE_ACK[0][1], LATE_ACK[0][2]], ["violation property spent", ...of("always")], ["violation property handled", ...of("broker")]]) {
    const pair = load(svc, comp), trace = traces(pair).traces.find((t) => t.target === target), g = await loadGenerated(pair, tmp, `wrong-${target}`);
    if (!trace) { failures++; console.log(`FAIL no trace to "${target}"`); continue; }
    for (const [what, f] of [["nothing", (d: Did) => d] as const, ...WRONG]) {
      const net = inProcess(g, pair.service, "e"), { deliver, dead, snapshot, drain } = net;
      let last = false, over = false;
      net.step = (k) => { last = k === trace.steps.length - 1; };
      const spoils = (d: Did) => { over = last; return last ? f(d) : d; };
      net.deliver = async (...a) => spoils(await deliver(...a));
      net.dead = async (...a) => spoils(await dead!(...a));
      net.snapshot = async () => { const s = await snapshot(); return over && what === "the state" ? { ...s, variables: { spoilt: true } } : s; };
      const p = pair.service.ports.find((x) => x.provided)!, one = [...p.contract.messages.values()].find((m) => !m.fields.length && !p.contract.trans.get(p.contract.initial)!.has(`?${m.name}`));
      net.drain = async () => [...await drain(), ...(over && what === "a message sent" ? [{ entity: "e", port: p.name, msg: one!.name, values: [], id: "spoilt", ...(p.contract.key ? { key: "#1" } : {}) }] : [])];
      const diff = await compare(pair, trace, net);
      if ((diff === null) !== (what === "nothing")) { failures++; console.log(`FAIL the trace to "${target}" with ${what} wrong at its end: ${diff ?? "the comparison does not see it"}`); }
    }
  }
}
await wrongEnds();

/** Runs of the broker that the runtime follows, and that no search above is sure to come to: `compare` has to call no difference */
async function rightRuns() {
  const J = { port: "jobs", key: "#1" }, job: Action = { type: "env_send", ...J, msg: "Job", values: [] }, next: Action = { type: "deliver", ...J }, again: Action = { type: "redeliver", ...J }, go = (yes: boolean): Action[] => [{ type: "env_send", port: "ctl", msg: "Go", values: [yes] }, { type: "deliver", port: "ctl" }];
  const lost = (index: number): Action => ({ type: "lose", ...J, queue: "from_component", index }), of = (name: string) => LATE_ACK.find(([x]) => x === name)!, [, one, answers] = of("a late Ack");
  const given: Action[] = [job, next, again, ...go(false), { type: "env_receive", ...J }, again, next];
  for (const [name, svc, comp, acts] of [
    ["a late Ack lost behind a Nack, and the one before it taken", one.replace("redeliver on jobs", "redeliver on jobs, dup 1 on jobs, loss 1 on jobs"), answers,
      [job, next, again, ...go(true), next, lost(0), again, { type: "resend", ...J }, ...go(false), next, ...go(true), lost(1), { type: "env_receive", ...J, late_ack: "taken" }]],
    ["the last send of a message that was given up", of("a late Ack, dead_letter")[1], answers, given],
    ["the same, with dedup", of("a late Ack, dedup")[1], answers, given],
    ["an Ack that comes after the broker gave the message up", of("a late Ack, dead_letter")[1], answers, [job, next, again, ...go(false), next, ...go(true), { type: "env_receive", ...J }, { type: "env_receive", ...J }, again]],
  ] as [string, string, string, Action[]][]) {
    const pair = load(svc, comp), diff = await compare(pair, { target: name, steps: acts.map((act) => ({ act, externals: [] })) }, inProcess(await loadGenerated(pair, tmp, `right-${name}`), pair.service, "e"));
    if (diff) { failures++; console.log(`FAIL ${name}: ${diff}`); }
  }
  // the last step of one of them, which the model would answer from its record, made wrong: all of it is compared with what the model makes of the message as new work
  const name = "a late Ack, dedup", pair = load(of(name)[1], answers), g = await loadGenerated(pair, tmp, "right-wrong");
  for (const [what, f] of [
    ["does nothing", async () => ({ outcome: "received", events: [] })], ["says what it did, and does nothing", async () => ({ outcome: "received", events: ["jobs[#1]?Job"] })],
    ["does it, and says nothing of it", async (made) => ({ ...await made(), events: [] })], ["reports a violation", async (made) => ({ ...await made(), violation: "property p" })],
  ] as [string, (made: () => Promise<Did>) => Promise<Did>][]) {
    const net = inProcess(g, pair.service, "e"), { deliver } = net;
    let last = false;
    net.step = (k) => { last = k === given.length - 1; };
    net.deliver = (...a) => (last ? f(() => deliver(...a)) : deliver(...a));
    if (!await compare(pair, { target: name, steps: given.map((act) => ({ act, externals: [] })) }, net)) { failures++; console.log(`FAIL the last send of a message that was given up, with dedup: the runtime ${what}, and the comparison does not see it`); }
  }
}
await rightRuns();

const ex = path.join(REPO_ROOT, "examples");
for (const d of fs.readdirSync(ex).sort()) {
  const dir = path.join(ex, d);
  if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
  for (const f of fs.readdirSync(dir).sort()) {
    if (f.endsWith(".viz") && f !== "service.viz") await one(`examples/${d}/${f}`, read(path.join(dir, "service.viz")), read(path.join(dir, f)), "example");
  }
}
const cases = path.join(REPO_ROOT, "test", "conformance", "cases");
for (const d of fs.readdirSync(cases).sort()) {
  const dir = path.join(cases, d);
  await one(`test/conformance/cases/${d}`, read(path.join(dir, "service.viz")), read(path.join(dir, "component.viz")), "example");
}
for (const [name, svc, comp] of LATE_ACK) await one(name, svc, comp, "late");
const exact = path.join(REPO_ROOT, "test", "exactness");
for (const d of fs.readdirSync(exact).sort()) {
  const dir = path.join(exact, d);
  if (fs.existsSync(path.join(dir, "service.viz"))) await one(`test/exactness/${d}`, read(path.join(dir, "service.viz")), read(path.join(dir, "component.viz")), "exact");
}
for (let seed = 1; seed <= count; seed++) {
  const g = generate(seed);
  await one(`seed ${seed}`, g.service, g.component, "random");
}
if (unread.size) { failures++; console.log(`FAIL not run: ${[...unread].join()}`); }
fs.rmSync(tmp, { recursive: true, force: true });

left.steps = missing.length;
console.log(`conformance: ${pairs} pairs, ${ran} trace runs (${nets.map((n) => n[0]).join(", ")})`);
if (missing.length) console.log(`  protocol transitions of the examples not reached:\n    ${missing.join("\n    ")}`);
for (const [k, what] of Object.entries(LEFT) as [keyof typeof LEFT, string][]) {
  console.log(`  left out: ${left[k]} ${what}`);
  // (with more random pairs than the default there may be more of the first two)
  if (left[k] > most[k] + (k === "loads" || k === "cut" ? Math.max(0, count - 100) / 5 : 0)) { failures++; console.log(`FAIL ${what}: ${left[k]}, and ${most[k]} are recorded`); }
}
if (failures) { console.log(`conformance FAILED: ${failures} difference(s)`); process.exit(1); }
console.log("conformance PASSED: the generated code in the runtime and viz run agree on every trace");
