// The conformance harness: traces from the model's state graph, run against `viz run` (the interpreter) and against
// the runtime with the code that `viz gen` wrote, step by step.
//
// Traces. A breadth-first search over the step function, with small value domains (see `domains`), records the
// shortest trace to each target it meets: every transition of every protocol, on the component's side; every
// outcome of a delivery (received, rejected, discarded) per message; every path through a handler (its external
// results and the messages it sends), and every handler run on each combination of field values and variables the
// domains hold; every fault; every violation. That covers every protocol transition and every handler branch the
// domains reach, on both sides of each boundary they hold.
//
// Runs. The harness plays the network and every peer: it holds the messages in flight, delivers them to the runtime,
// takes the runtime's messages and settles them, and applies the faults. After every action it compares the
// runtime with the interpreter: the events, the variables, the protocol state of each port and the messages in
// flight; and at the end, the violation. The checks on a state (obligation, deadlock) concern whole runs and are not
// checked by the runtime, so a trace that ends with one is compared up to its last step.
//
// Time (F5). The search lets time pass to each deadline (a timer's, a timeout's) and just past each bound of an owed
// timed response, and fires each timer and timeout that is due; a message with an instant arrives at the start of
// its window, or outside it. The harness gives the runtime a virtual clock, moves it on `advance`, fires timers and
// timeouts through the runtime with the generation the runtime scheduled, and compares instants from the start of
// each trace. Where the clock of a named zone goes back, no unit begins and no timer at a date is due while it shows
// again what it has shown, so the search stops a quarter into each such stretch too (in the middle
// of an hour, a clock of half hours shows its present unit), and each kind of step there is a target of its own.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Expr, Stmt } from "../../packages/vizlang/src/lang/ast.js";
import { parse } from "../../packages/vizlang/src/lang/parser.js";
import { RComponent, RService, RType, Value, buildModel, frontendPort } from "../../packages/vizlang/src/lang/typecheck.js";
import { DslComponent } from "../../packages/vizlang/src/check/impl.js";
import { Action, Msg, Semantics, State, StepResult, entryTimersOf } from "../../packages/vizlang/src/run/step.js";
import { RunResult, run } from "../../packages/vizlang/src/run/run.js";
import { refuseClauses } from "../../packages/vizlang/src/runtime/frontend.js";
import { generateTs } from "../../packages/vizlang/src/gen/ts.js";
import { Delivery, Generated, Outbound, Runtime, Scheduled } from "../../packages/vizlang/src/runtime/index.js";
import { REPO_ROOT } from "../lib/run.js";
import { Clocks, DateSpec, datesOf, format, parseUnit, unitStart } from "../../packages/vizlang/src/lang/dates.js";
import { namedZone } from "../../packages/vizlang/src/lang/zones.js";
import { Renderer, shown as shownValue } from "../../packages/vizlang/src/run/render.js";

export interface TraceStep { act: Action; externals: boolean[] }
export interface Trace { target: string; steps: TraceStep[] }

export interface Pair { service: RService; component: RComponent; serviceSrc: string; componentSrc: string }

export function load(serviceSrc: string, componentSrc: string): Pair {
  const m = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component"));
  return { service: m.service, component: m.component!, serviceSrc, componentSrc };
}

/** Item 9: whether the program has request clauses, which the durable runtime does not run yet: a suite
 *  that runs it, or an HTTP adapter, leaves the program out. It is checked that the durable runtime refuses it, by the
 *  function it calls (`refuseClauses`; that it calls it is tested in test/frontend-runtime.ts), so once it takes such a program
 *  this throws, or does not compile. `serveHttp` refuses the request clauses alone (`refusePairs`), and every example and case with
 *  a read or a sender has one; those are tested in test/frontend-http.ts and, for the durable runtime, in test/frontend-runtime.ts. */
export function inProcessOnly(name: string, service: RService): boolean {
  if (!frontendPort(service)) return false;
  if (!service.ports.some((p) => p.contract.requests)) throw new Error(`${name}: serveHttp takes a program without request clauses, and no suite here runs one with reads or senders`);
  let code: unknown;
  try { refuseClauses(service); } catch (e) { code = (e as { code?: unknown }).code; }
  if (code !== "runtime.frontend_forms") throw new Error(`${name}: the durable runtime should refuse a program with a request clause`);
  console.log(`  ${name}: in process only: the durable runtime refuses it (runtime.frontend_forms)`);
  return true;
}

/** Small domains: both booleans, every enum value, two opaque values (one more than the most conversations a
 *  keyed port takes, if that is more: so that an opening beyond `max` is refused; two more under `key fresh`, whose
 *  keys open once), and for an int range its ends and
 *  every integer literal of the component (and the one on each side) inside the range, with its sign; and of a comparison in
 *  a read, each sum of some of its literals, added or taken away, where `abs(n - 50) <= 5` turns. More than 4,000 such
 *  sums are an error, since a comparison would be tried on one side only without a word. */
export function domains(pair: Pair): (t: RType) => Value[] {
  const lits = new Set<number>();
  const expr = (e: Expr) => {
    if (e.k === "int") lits.add(e.v);
    if (e.k === "un") { expr(e.e); if (e.op === "-" && e.e.k === "int") lits.add(-e.e.v); }
    if (e.k === "fn") e.args.forEach(expr);
    if (e.k === "bin") { expr(e.l); expr(e.r); }
    if (e.k === "call") e.args.forEach(expr);
    if (e.k === "field") expr(e.key);
    if (e.k === "in") expr(e.e);
    if (e.k === "agg") { expr(e.e); if (e.where) expr(e.where); }
  };
  /** the literals of an expression of integers, each with its sign */
  const ints = (e: Expr): number[] => (e.k === "int" ? [e.v] : e.k === "un" ? ints(e.e).map((v) => (e.op === "-" ? -v : v)) : e.k === "bin" ? [...ints(e.l), ...ints(e.r)] : e.k === "fn" ? e.args.flatMap(ints) : []);
  const turns = (e: Expr) => {
    if (e.k === "un") turns(e.e);
    if (e.k !== "bin") return;
    if (["==", "!=", "<", "<=", ">", ">="].includes(e.op)) {
      let sums = new Set<number>([0]);
      for (const v of ints(e)) {
        sums = new Set([...sums].flatMap((x) => [x, x + v, x - v]));
        if (sums.size > 4000) throw new Error("a comparison in a read has too many literals for the domains of this suite: write it in parts");
      }
      sums.forEach((v) => lits.add(v));
    }
    turns(e.l);
    turns(e.r);
  };
  const stmt = (s: Stmt) => {
    if (s.k === "assign") expr(s.e);
    else if (s.k === "send") s.args.forEach(expr);
    else if (s.k === "if") { expr(s.cond); s.then.forEach(stmt); s.else.forEach(stmt); }
    else if (s.k === "put") { expr(s.key); s.fields.forEach((f) => expr(f.e)); }
    else if (s.k === "setField") { expr(s.key); expr(s.e); }
    else if (s.k === "remove") expr(s.key);
    else if (s.k === "add") expr(s.e);
    else if (s.k === "for") s.body.forEach(stmt);
  };
  for (const h of pair.component.handlers.values()) h.body.forEach(stmt);
  for (const r of pair.component.reads?.values() ?? []) { expr(r.e); turns(r.e); }
  for (const v of pair.component.vars) if (typeof v.init === "number") lits.add(v.init);
  const opaque = Array.from({ length: Math.max(2, ...pair.service.ports.map((p) => (p.max ?? 0) + (p.contract.key?.fresh ? 3 : 1))) }, (_x, n) => `#${n + 1}`);
  return (t) => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": return t.values;
      case "opaque": return opaque;
      case "duration": return t.values;
      case "time": return [null];
      // a timeline field (F6b) takes its value in its window when the message arrives
      case "timeline": return [null];
      // a date (F5b): the first units and the last
      case "date": return [...new Set([0, Math.min(1, t.n - 1), t.n - 1])];
      // an ordered value (F6): a negative, a decimal and one beyond 2^53, which the wire writes as a string
      case "ordered": return ["~-1", "~0.5", "~18446744073709551617"];
      case "map": case "set": return []; // a variable only: no message carries one
      case "int": {
        const vs = new Set<number>([t.lo, t.hi]);
        for (const c of lits) for (const d of [c - 1, c, c + 1]) if (d >= t.lo && d <= t.hi) vs.add(d);
        return [...vs].sort((a, b) => a - b);
      }
    }
  };
}

/** The semantics of a pair: a `per` component has its instance key. `keep`: nothing is forgotten, as in viz run. */
export function semantics(pair: Pair, impl = new DslComponent(pair.component, pair.service), keep = false): Semantics {
  // with date clocks (F5b): a trace starts at the first instant where their ranges overlap, as viz run's default
  const clocks = pair.component.clocks?.length ? { clocks: pair.component.clocks, dateStart: { ms: 0, dec: "" } } : {};
  return new Semantics(pair.service, impl, { ...(pair.component.per ? { per: pair.component.per.type } : {}), timers: pair.component.timers, entryTimers: entryTimersOf(pair.component.vars), ...clocks, ...(keep ? { keepMemo: true, keepUsed: true } : {}) });
}

/** With date clocks (F5b): the runtime's clock when a trace starts, ms since 1970-01-01 UTC; 0 without them. The clocks
 *  may be the module's, whose named zones have no table (item 4). */
export function dateBase(clocks: (Omit<DateSpec, "zone"> & { name: string; zone?: { name: string } })[] | undefined): number {
  return clocks?.length ? new Clocks(clocks.map((c): DateSpec & { name: string } => ({ ...c, zone: c.zone && namedZone(c.zone.name, c)! }))).from : 0;
}

/** With time: a delivery of a message with instants at the start of each window (the default), and also at its end;
 *  with timelines (F6b), the same for the values of each window H[A..B]. */
function windowEnds(sem: Semantics, s: State, a: Action): Action[] {
  if (a.type !== "deliver" || a.late) return [a];
  const i = sem.ports.findIndex((p) => p.name === a.port);
  const m = queueOf(sem, s, i, a, "ci")[a.index ?? 0];
  const fs = m ? sem.ports[i].contract.messages.get(m.m)!.fields : [];
  const tf = sem.timed ? fs.filter((f) => f.type.k === "time") : [];
  const lf = fs.filter((f) => f.type.k === "timeline");
  const out: Action[] = [a];
  if (tf.length) out.push({ ...a, times: tf.map((f) => (f.type as { hi: number }).hi) } as Action);
  if (lf.length) out.push({ ...a, lines: lf.map((f) => (f.type as { win: { hi: number } }).win.hi) } as Action);
  return out;
}

/** the stretches of a run, in ms from its start, in which the clock of a named zone shows again what it has shown */
function shownAgain(sem: Semantics): { zone: string; from: number; to: number }[] {
  const cl = sem.clocks;
  return (cl?.cs ?? []).flatMap((c) => {
    if (!c.zone) return [];
    const { u, o, p } = c.zone.table;
    // stretch k + 1 begins at u[k] with the offset o[k + 1], and shows nothing new until it has reached the peak p[k]
    return u.map((t, k) => ({ zone: c.zone!.name, from: t - cl!.from, to: Math.min(p[k] - o[k + 1], u[k + 1] ?? Infinity) - cl!.from }))
      .filter((x) => x.to > x.from && x.from > 0 && x.from < cl!.span);
  });
}

/** With time: the delays worth trying from `s`, in whole ms: to each deadline of a timer (of a map entry too, F3) or
 *  timeout, 1 ms past each bound of an owed timed response, and to a quarter into each stretch that a zone's clock
 *  shows again. */
function delays(sem: Semantics, s: State): Action[] {
  if (!sem.timed) return [];
  const ds = new Set<number>();
  s.tm!.forEach((h) => { if (h !== null) ds.add(h - s.now!); });
  for (const x of sem.armedEntries(s)) ds.add(x.h - s.now!);
  s.cv?.forEach((cs, i) => cs.forEach((c) => {
    if (c.te === undefined || c.te === null) return;
    for (const x of sem.cto[i].get(c.mv)!) ds.add(c.te + x.d - s.now!);
  }));
  for (const x of sem.alarms(s)) ds.add(x.h + x.b + 1 - s.now!);
  // F5b: the next boundary of each date clock, and the boundary each timer at a date waits for
  if (s.dk && s.dk.t[0] >= 0) {
    s.dk.h.forEach((h) => { if (h !== null) ds.add(h - s.now!); });
    s.dk.ta.forEach((x) => { if (x !== null) ds.add(s.dk!.h[x.c]! + unitStart(x.d, sem.dclocks[x.c]) - unitStart(s.dk!.t[x.c] + 1, sem.dclocks[x.c]) - s.now!); });
  }
  for (const x of shownAgain(sem)) ds.add(x.from + Math.floor((x.to - x.from) / 4) - s.now!);
  return [...ds].filter((d) => d > 0).sort((a, b) => a - b).map((ms) => ({ type: "advance", ms }));
}

/** The queue of port `i` that action `a` names in `s` (on a keyed port, its conversation's), or []. */
function queueOf(sem: Semantics, s: State, i: number, a: Action, which: "ci" | "co"): Msg[] {
  if (sem.kind[i] === "plain") return s[which][i];
  const c = s.cv![i][sem.convIndex(s, i, sem.kind[i] === "inst" ? s.ik : a.key)];
  return c ? c[which] : [];
}

/** L4 of docs/design/f9-redelivery-proof.md (9.4): whether `a` delivers a send of a message that is over, since the broker took its `Ack`. The model runs it once more; the runtime makes no step
 *  of it on a port without `dup`, which is the run of the model with that send still on its way. So a trace ends there, and `compare` holds the runtime to it. (A message that the broker gave up at
 *  a `Nack`, with its last send on the way, is another thing: to the runtime that `Nack` was of the send before, and it makes the step) */
function crossed(sem: Semantics, s: State, a: Action): boolean {
  if (a.type !== "deliver") return false;
  const i = sem.ports.findIndex((p) => p.name === a.port), N = sem.service.broker?.[a.port]?.deadLetter;
  if (!queueOf(sem, s, i, a, "ci")[a.index ?? 0]?.g || sem.faults.some((x) => x.kind === "dup" && x.ports.includes(i))) return false;
  const c = s.cv![i][sem.convIndex(s, i, sem.kind[i] === "inst" ? s.ik : a.key)];
  return !(c.rd && N !== undefined && c.nk! > N);
}

/** The coverage targets of one step from `s`. */
function targets(sem: Semantics, s: State, a: Action, ext: boolean[], r: StepResult): string[] {
  if (crossed(sem, s, a) && "port" in a) return [`deliver ${a.port}: crossed by the Ack`];
  const out = targetsOf(sem, s, a, ext, r);
  // a step of the component while the clock of a zone shows a stretch again
  if (out.length && r.k === "ok" && r.events.length && (a.type === "deliver" || a.type === "timer" || a.type === "timeout"))
    for (const x of shownAgain(sem)) if (s.now! >= x.from && s.now! < x.to) out.push(`${a.type} ${a.type === "timer" ? a.timer : `${a.port} ${r.events[0].msg}`} in a stretch shown again in ${x.zone}`);
  return out;
}
function targetsOf(sem: Semantics, s: State, a: Action, ext: boolean[], r: StepResult): string[] {
  if (r.k !== "ok" && r.k !== "violation") return [];
  if (a.type === "advance" || a.type === "timer" || a.type === "timeout") {
    const what = a.type === "advance" ? "time passes" : a.type === "timer" ? `timer ${a.timer} fires` : `timeout ${a.port} ${a.msg}`;
    const sends = r.events.filter((e) => e.dir === "!").map((e) => `${e.port}!${e.msg}`);
    return [what, ...(a.type !== "advance" ? [`${what} externals [${ext.join(",")}] sends [${sends.join(",")}]`] : []), ...transitions(sem, s, r.events),
      ...(r.k === "violation" ? [`violation ${r.kind}${r.property ? " " + r.property : ""}`] : [])];
  }
  const out: string[] = [];
  if (a.type === "deliver" && a.late) out.push(`deliver ${a.port} late`);
  const port = a.port;
  if (a.type === "lose" || a.type === "dup") out.push(`fault ${a.type} ${port} ${a.queue}`);
  if (a.type === "resend") out.push(`fault resend ${port}`);
  if (a.type === "redeliver") out.push(`broker redeliver ${port}`);
  if (a.type === "env_receive" && a.late_ack) out.push(`broker late Ack ${a.late_ack} ${port}`);
  // (one that the broker takes after the time of its delivery ended is in no queue)
  if (a.type === "deliver" || (a.type === "env_receive" && a.late_ack !== "taken")) {
    const i = sem.ports.findIndex((p) => p.name === port);
    const m = queueOf(sem, s, i, a, a.type === "deliver" ? "ci" : "co")[a.index ?? 0];
    if (a.index) out.push(`out of order ${a.type} ${port}`);
    const outcome = r.k === "violation" ? "violation" : r.outcome ?? "received";
    out.push(`${a.type} ${port} ${m.m}${m.d ? " (copy)" : ""}: ${outcome}`);
  }
  if (a.type === "deliver" && r.events.length) {
    const recv = r.events[0];
    const sends = r.events.slice(1).map((e) => `${e.port}!${e.msg}`);
    out.push(`handler ${recv.port}?${recv.msg} externals [${ext.join(",")}] sends [${sends.join(",")}]`);
    // the same path with each combination of the values it read: the message's fields and the variables, from
    // the small domains, so that a decision is run on both sides of each boundary the domains hold
    out.push(`handler ${recv.port}?${recv.msg}(${JSON.stringify(recv.values)}) variables ${JSON.stringify(s.v)} externals [${ext.join(",")}]`);
    out.push(...transitions(sem, s, r.events));
  }
  if (r.k === "violation") out.push(`violation ${r.kind}${r.property ? " " + r.property : ""}`);
  return out;
}

/** The component's protocol transitions of a step's events, in order (per conversation on a keyed port). A timeout's
 *  message is not a transition of the protocol: it ends the walk. */
function transitions(sem: Semantics, s: State, events: { port: string; dir: string; msg: string; key?: Value }[]): string[] {
  const out: string[] = [];
  const mv = new Map<string, string>();
  const at = (j: number, k: Value | undefined): string => {
    if (sem.kind[j] === "plain") return s.mv[j];
    const c = s.cv![j][sem.convIndex(s, j, sem.kind[j] === "inst" ? s.ik : k)];
    return c && c.o === 1 ? c.mv : sem.ports[j].contract.initial;
  };
  for (const e of events) {
    if (e.dir === "~") continue;
    const j = sem.ports.findIndex((p) => p.name === e.port);
    const p = sem.ports[j];
    const slot = `${j}|${JSON.stringify(e.key ?? null)}`;
    const from = mv.get(slot) ?? at(j, e.key);
    const dir = e.dir === "?" ? Semantics.peerSendDir(p) : Semantics.peerRecvDir(p);
    const to = p.contract.trans.get(from)!.get(dir + e.msg);
    if (!to) break;
    out.push(`transition ${e.port}: ${from} ${dir}${e.msg} -> ${to}`);
    mv.set(slot, to);
  }
  return out;
}

/** Every protocol transition of the service, on the component's side: what full coverage means. */
export function allTransitions(service: RService): string[] {
  return service.ports.flatMap((p) => [...p.contract.trans].flatMap(([from, m]) =>
    [...m].map(([dm, to]) => `transition ${p.name}: ${from} ${dm} -> ${to}`)));
}

const AFTER = ", after a late Ack";

/** The states that the search of `traces` keeps, by service, where 20,000 are not enough. examples/htlc-deadline: the late deliveries of a timeline
 *  value take the place of some states of the last level, and 42 targets that the search had before them (a handler with a value of its
 *  message and of the variables) are beyond the bound; at 20,400 it has them all */
const MORE_STATES: Record<string, number> = { Htlcs: 20_400 };

/** Breadth-first search over the step function; the shortest trace to each target. What the runtime makes of a late `Ack` that came after all shows in the steps
 *  after it alone, so the states behind one are searched apart, and their targets are others. */
export function traces(pair: Pair, maxStates = Object.hasOwn(MORE_STATES, pair.service.name) ? MORE_STATES[pair.service.name] : 20_000): { traces: Trace[]; states: number; complete: boolean } {
  // without `fork`, the `for each` monitors watch no key: the runtime does not monitor `for each` properties
  // the values are a fixed few, which come again, so a used key and an answer of a pure external are kept: the checker
  // forgets them with their value, which it never brings again, and viz run would refuse the trace
  const sem = semantics(pair, undefined, true);
  const values = domains(pair);
  const start = sem.initial();
  if (start.k !== "ok") return { traces: [], states: 0, complete: true };
  const key = (s: State) => JSON.stringify(s);
  const parent = new Map<string, { from: string; step: TraceStep } | null>([[key(start.state), null]]);
  const path = (k: string): TraceStep[] => {
    const out: TraceStep[] = [];
    for (let e = parent.get(k); e; e = parent.get(e.from)) out.push(e.step);
    return out.reverse();
  };
  const found = new Map<string, Trace>();
  const hit = (t: string, steps: () => TraceStep[]) => { if (!found.has(t)) found.set(t, { target: t, steps: steps() }); };
  let level: { s: State; came: boolean }[] = [{ s: start.state, came: false }];
  let complete = true;
  while (level.length) {
    const next: typeof level = [];
    for (const { s, came } of level) {
      const ks = key(s) + (came ? AFTER : "");
      const c = sem.checkState(s);
      if (c) { hit(`state ${c.kind}`, () => path(ks)); continue; }
      for (const a of [...sem.enabled(s, values).flatMap((a) => windowEnds(sem, s, a)), ...delays(sem, s)]) {
        const stack: boolean[][] = [[]];
        let asked = 0;
        while (stack.length) {
          const ext = stack.pop()!;
          let r: StepResult;
          // (each run to its end, also past the 12 results of one run that a check lists)
          try { r = sem.step(s, a, ext, { uncut: true }); } catch (e) { if (a.type === "advance") continue; throw e; } // past a deadline
          if (r.k === "need_external") {
            if (++asked > 20_000) throw new Error(`${JSON.stringify(a)}: more than 20,000 ways to answer the externals of one step`);
            stack.push([...ext, true], [...ext, false]);
            continue;
          }
          if (r.k === "need_watch" || r.k === "disabled") continue;
          const step: TraceStep = { act: a, externals: ext };
          for (const t of targets(sem, s, a, ext, r)) if (!came) hit(t, () => [...path(ks), step]); else if (!t.includes(" variables ")) hit(`${t}${AFTER}`, () => [...path(ks), step]);
          if (r.k !== "ok" || crossed(sem, s, a)) continue;
          const comes = came || (a.type === "env_receive" && a.late_ack === "taken"), kn = key(r.state) + (comes ? AFTER : "");
          if (parent.has(kn)) continue;
          if (parent.size >= maxStates) { complete = false; continue; }
          parent.set(kn, { from: ks, step });
          next.push({ s: r.state, came: comes });
        }
      }
    }
    level = next;
  }
  return { traces: [...found.values()], states: parent.size, complete };
}

/** Writes the generated module of a pair under `dir` and imports it. */
export async function loadGenerated(pair: Pair, dir: string, name: string): Promise<Generated> {
  const runtime = pathToFileURL(path.join(REPO_ROOT, "packages", "vizlang", "src", "runtime", "index.ts")).href;
  const code = generateTs(pair.service, pair.component, { runtime, sources: { service: pair.serviceSrc, component: pair.componentSrc } });
  fs.mkdirSync(dir, { recursive: true });
  // an ES module, so it shares the one copy of the runtime (item 10: a second copy breaks `instanceof RuntimeErr`)
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
  const file = path.join(dir, `${name.replace(/[^\w.-]+/g, "_")}.ts`);
  fs.writeFileSync(file, code);
  const mod = (await import(pathToFileURL(file).href)) as { generated: Generated };
  return mod.generated;
}

/** PO17 (G6): values compared strictly: a number by Object.is (so -0 is not 0), undefined is not null, an array
 *  element by element, a record by its own keys in order. */
export function strictEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return Object.is(a, b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => strictEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
/** A value as text for a difference, with -0 and bigints shown. */
export const strictText = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `${x}n` : Object.is(x, -0) ? "-0" : x === undefined ? "undefined" : x));

/** What a side reports of a runtime_error (G6): its message, where, code and values. Over HTTP the peer sees the code
 *  only, so the transport gives only that key. */
export interface ErrorDetail { message?: string; where?: string; code?: string; values?: unknown }

/** What one action did, as both sides report it. */
export interface Observed { events: string[]; variables: unknown; protocol: unknown; in_flight: number[]; violation?: string }

/** What a delivery, a firing or a timeout did. `replies` (item 9): what the step answered on the ports with request
 *  clauses, as text, by the request's id; `answer`: what the request delivered was answered (its reply, its refusal, or
 *  "pending"); `copy`: from its record */
export interface Did { outcome: string; events: string[]; violation?: string; detail?: ErrorDetail; replies?: [string, string][]; answer?: string; copy?: boolean }

/** A network the harness controls, between the runtime and its peers. */
export interface Transport {
  /** delivers a message to the runtime, whose external predicates answer `externals` in order, and returns what
   *  the runtime reports. `key`: the conversation's key on a keyed port, the exchange id on a requires port with
   *  `key exchange`. */
  deliver(port: string, msg: string, values: Value[], id: string, externals: boolean[], key?: Value, sender?: Value, delivery?: number): Promise<Did>;
  /** F9': the broker gave up on the message `id`, which it sent for the `delivery`-th time last */
  dead(port: string, msg: string, values: Value[], id: string, delivery: number, key?: Value, sender?: Value): Promise<Did>;
  /** item 9: the value of a read, as the runtime gives it */
  read?(port: string, read: string, args: unknown[], sender?: Value): Promise<Value>;
  /** the peer took the message, or the network lost it: either way the runtime settles it. `id`: what the runtime settles it
   *  by, its `ref` where it has one (F1: a reply given again has the id of the first) */
  settle(port: string, id: string, how: "taken" | "lost" | "unknown"): Promise<void>;
  /** the runtime's state for the comparison */
  snapshot(): Promise<{ variables: unknown; protocol: unknown; in_flight: Record<string, string[]>; now?: number; timers?: Record<string, number> }>;
  /** the messages the runtime sent since the last call, in order */
  drain(): Promise<Outbound[]>;
  /** with time: the runtime's clock moves on by `ms`; returns the timed responses owed beyond their bound */
  advance(ms: number): Promise<{ late: string[] }>;
  /** fires a timer, or a contract timeout, with the generation the runtime scheduled */
  fire(timer: string, externals: boolean[], key?: Value): Promise<Did>;
  timeout(port: string, msg: string, externals: boolean[], key?: Value): Promise<Did>;
  /** the runtime's clock when the trace started */
  base(): number;
  /** with timelines (F6b): the counter of `line` moves by `delta`; the runtime reads it at its next step */
  move(line: string, delta: number): Promise<void>;
  /** G6: the calls the runtime made of the host's external predicates since the last call, in order */
  calls(): Promise<ExtCall[]>;
  /** called before each step of the trace with its index (from 0): a transport may note what each step did */
  step?(k: number): void;
}

/** G6: a call of an external predicate: its name, its arguments, the number of messages the handler sent before it
 *  (`at`: its position among the sends) and its result. */
export interface ExtCall { name: string; args: Value[]; at: number; result: boolean }

/** G6: the generated module with its handlers watched: `sends()` is the number of messages the running handler has
 *  sent so far, the position the runtime gives a call (`at`, componentImpl), which the host does not see. The
 *  handlers themselves run unchanged. */
export function watchSends(g: Generated): { generated: Generated; sends(): number } {
  let sends = 0;
  const handlers = Object.fromEntries(Object.entries(g.component.handlers).map(([k, h]) => [k, ((v, a, x) => {
    sends = 0;
    h(v, a, { ...x, send: (...m) => { sends++; x.send(...m); } });
  }) as typeof h]));
  return { generated: { ...g, component: { ...g.component, handlers } }, sends: () => sends };
}

/** The host's side of time for a runtime: a virtual clock and the generations it was asked to schedule. */
export class VirtualTime {
  now = 0;
  gens = new Map<string, number>();
  /** F6b: the counter of each timeline, from 0 as in viz run */
  line = new Map<string, number>();
  /** the runtime's counters, reading `line` */
  counters(g: Generated) { return Object.fromEntries((g.component.lines ?? []).map((l) => [l.name, () => this.line.get(l.name) ?? 0])); }
  readonly options = {
    clock: () => this.now,
    schedule: (t: Scheduled) => { this.gens.set("timer" in t ? `${t.entity}|${t.timer}${t.key !== undefined ? `|${JSON.stringify(t.key)}` : ""}` : `${t.entity}|${t.port}|${JSON.stringify(t.key ?? null)}|${t.msg}`, t.generation); },
  };
  /** the generation of a timer; the timer of a map entry (F3) with the entry's key */
  timerGen(entity: string, timer: string, key?: Value) { return this.gens.get(`${entity}|${timer}${key !== undefined ? `|${JSON.stringify(key)}` : ""}`) ?? -1; }
  timeoutGen(entity: string, port: string, msg: string, key?: Value) { return this.gens.get(`${entity}|${port}|${JSON.stringify(key ?? null)}|${msg}`) ?? -1; }
}

/** External predicates that answer from a list the harness fills before each delivery. A call with no answer left
 *  is a difference between the runtime and the trace. A `pure` one (F7) answers a call with arguments it has answered
 *  before (in this trace: `known`, cleared by `reset`) with the same result, without taking an answer: the runtime's
 *  purity check (`checkPure`) repeats each call, and the runtime may ask again for a value the model's memo still
 *  keeps (the model's state holds the messages in flight towards the runtime; the instance does not yet). */
export function scriptedExternals(service: RService, at: () => number = () => 0): { answers: boolean[]; calls: ExtCall[]; externals: Record<string, (...a: Value[]) => boolean>; reset(): void } {
  const answers: boolean[] = [];
  // G6: every call the host gets, with its position among the sends (`at`, see watchSends)
  const calls: ExtCall[] = [];
  const externals: Record<string, (...a: Value[]) => boolean> = {};
  const known = new Map<string, boolean>();
  const pure = new Set(service.pure ?? []);
  for (const name of service.externals.keys()) {
    externals[name] = (...a: Value[]) => {
      const key = JSON.stringify([name, a]);
      const answer = (): boolean => {
        if (pure.has(name) && known.has(key)) return known.get(key)!;
        if (!answers.length) throw new Error(`the runtime called '${name}' more often than the trace`);
        const v = answers.shift()!;
        if (pure.has(name)) known.set(key, v);
        return v;
      };
      const r = answer();
      calls.push({ name, args: [...a], at: at(), result: r });
      return r;
    };
  }
  return { answers, calls, externals, reset: () => known.clear() };
}

/** G6: the runtime's calls of one step (`got`, as the host got them) against viz run's (`want`), by name, arguments
 *  (strictly: a number by Object.is), position among the sends and result; null when they agree.
 *  - A call viz run answered from the memo of a pure external (`memo`) took no answer from the trace. The runtime
 *    answers it from its own memo, which the host does not see, or, when its memo no longer keeps it (the model's
 *    memo is never smaller: viz run keeps every result, and the model's state holds the messages in flight towards
 *    the runtime), asks the host, which answers from what it answered before (scriptedExternals). So a memo call of
 *    viz run is matched by the runtime's next call when that call is the same, and skipped otherwise; every other
 *    call of viz run must be the runtime's next call.
 *  - With `checkPure` (MODEL_OPTIONS), the runtime calls a pure external a second time at once, with the same
 *    arguments, to test its promise: that repeat must follow each host call of a pure external, and is not a call
 *    of viz run. */
export function callsDiffer(want: (ExtCall & { memo?: boolean })[], got: ExtCall[], pure: ReadonlySet<string>): string | null {
  const text = (c: ExtCall) => `${c.name}(${c.args.map(strictText).join(", ")}) = ${c.result} after ${c.at} send(s)`;
  const same = (a: ExtCall, b: ExtCall) => a.name === b.name && a.at === b.at && a.result === b.result && strictEqual(a.args, b.args);
  let i = 0;
  for (let j = 0; j < got.length; j++) {
    const g = got[j];
    while (i < want.length && want[i].memo && !same(want[i], g)) i++;
    if (i >= want.length) return `the runtime called ${text(g)}, viz run made no more calls`;
    if (!same(want[i], g)) return `the runtime called ${text(g)}, viz run ${text(want[i])}`;
    i++;
    if (MODEL_OPTIONS.checkPure && pure.has(g.name)) {
      const again = got[++j];
      if (!again || !same(again, g)) return `the runtime called the pure ${text(g)} without its repeat (checkPure)${again ? `: then ${text(again)}` : ""}`;
    }
  }
  while (i < want.length && want[i].memo) i++;
  if (i < want.length) return `viz run called ${text(want[i])}, the runtime did not`;
  return null;
}

/** The runtime in this process, without a network. `R` is the runtime's class: the sources by default, or the
 *  built package's. */
/** The opaque values the harness holds on the network, which the model's `new` avoids; compare sets them. */
export const network: { values: Value[] } = { values: [] };

/** The options that make the runtime comparable with `viz run`: `new` by the model's rule (avoiding the values on
 *  the network too), and the instance key of a `per` component the model's, #1. */
export const MODEL_OPTIONS = { fresh: { avoid: () => network.values }, instanceKey: () => "#1", checkPure: true };

/** An event as viz run names it. */
export const eventName = (e: { port: string; dir: string; msg: string; key?: Value }) => `${e.port}${e.key !== undefined && e.key !== null ? `[${e.key}]` : ""}${e.dir}${e.msg}`;

const exchanged = (d: Delivery): Partial<Did> => {
  const copy = d.outcome === "pending" || d.replayed === true || d.outcome === "replayed";
  return { ...(d.replies ? { replies: d.replies.map((r): [string, string] => [r.request, JSON.stringify(r)]) } : {}), ...(copy ? { copy } : {}),
    answer: d.reply ? JSON.stringify(d.reply) : d.outcome === "pending" || d.outcome === "received" ? "pending" : JSON.stringify([d.outcome, d.reason, d.state]) };
};
/** What the harness compares of a delivery, a firing or a timeout. */
export const observed = (d: Delivery): Did => ({ outcome: d.outcome, ...exchanged(d), events: d.events.map(eventName), ...(d.violated ? { violation: `property ${d.violated[0]}` } : {}), ...(d.violation ? { violation: `${d.violation.kind}${d.violation.property ? " " + d.violation.property : ""}`, detail: detailOf(d.violation) } : {}) });
/** The runtime's report of a runtime_error, in this process: every key, present or not (G6). */
export const detailOf = (v: NonNullable<Delivery["violation"]>): ErrorDetail | undefined =>
  (v.kind === "runtime_error" ? { message: v.message, where: v.where, code: v.code, values: v.values } : undefined);

export function inProcess(generated: Generated, service: RService, entity: string, R: typeof Runtime = Runtime): Transport {
  const out: Outbound[] = [];
  const w = watchSends(generated);
  const ext = scriptedExternals(service, w.sends);
  const vt = new VirtualTime();
  vt.now = dateBase(generated.component.clocks);
  const rt = new R(w.generated, { externals: ext.externals, output: (o) => { out.push(o); }, ...MODEL_OPTIONS, ...vt.options, counters: vt.counters(generated) });
  const scripted = (externals: boolean[], f: () => Delivery) => {
    ext.answers.splice(0, ext.answers.length, ...externals);
    const d = f();
    if (ext.answers.length) throw new Error(`the runtime made fewer external calls than the trace`);
    return observed(d);
  };
  return {
    async advance(ms) { vt.now += ms; return { late: rt.tick(entity).late }; },
    async fire(timer, externals, key) { return scripted(externals, () => rt.fire(entity, timer, vt.timerGen(entity, timer, key), key)); },
    async timeout(port, msg, externals, key) { return scripted(externals, () => rt.timeout(entity, port, msg, vt.timeoutGen(entity, port, msg, key), key)); },
    base: () => dateBase(generated.component.clocks),
    async move(line, delta) { vt.line.set(line, (vt.line.get(line) ?? 0) + delta); },
    async read(port, read, args, sender) { return rt.read(entity, port, read, args, sender === undefined ? {} : { sender }); },
    async dead(port, msg, values, id, delivery, key, sender) { return observed(rt.deadLetter(entity, port, msg, values, { id, delivery, ...(typeof key === "string" ? { key } : {}), ...(sender === undefined ? {} : { sender }) })); },
    async deliver(port, msg, values, id, externals, key, sender, delivery) {
      ext.answers.splice(0, ext.answers.length, ...externals);
      const d = rt.receive(entity, port, msg, values, { id, ...(delivery === undefined ? {} : { delivery }), ...(typeof key === "string" ? { key } : {}), ...(sender === undefined ? {} : { sender }) });
      if (ext.answers.length) throw new Error(`the runtime made fewer external calls than the trace`);
      return observed(d);
    },
    async settle(port, id, how) { rt.settle(entity, port, id, how); },
    async snapshot() { return rt.snapshot(entity); },
    async drain() { return out.splice(0); },
    async calls() { return ext.calls.splice(0); },
  };
}

/** `ref`: what the transport settles a message from the component by, where its id is another's too (F1); `nth`, F9': the broker's count of its sends of it;
 *  `at`: the place of a message from the component in the order of all its sends */
interface Flying { m: string; a: Value[]; id: string; at?: number; ref?: string; d?: 1; key?: Value; nth?: number }

/** A message as viz run shows it in `in_flight` (an instant in flight has no value yet: it is chosen at arrival). */
const show = (port: RService["ports"][number], f: Flying) => {
  const fs = port.contract.messages.get(f.m)!.fields;
  // G6: a -0 the runtime sent is shown as such (viz run's text never has it), so it is not taken for 0
  return fs.length ? `${f.m}(${fs.map((x, i) => `${x.name}=${x.type.k === "time" ? "?" : Object.is(f.a[i], -0) ? "-0" : JSON.stringify(shownValue(x.type, f.a[i]))}`).join(", ")})` : f.m;
};
/** An object with its keys sorted, to compare two maps whatever their order. */
const sorted = (o: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));

/** Runs a trace against the runtime through `net`, and against `viz run`; returns the first difference, or null. */
export async function compare(pair: Pair, trace: Trace, net: Transport): Promise<string | null> {
  const ports = pair.service.ports;
  const impl = new DslComponent(pair.component, pair.service);
  // (the replies' values come from its steps: it keeps what `traces` and viz run keep)
  const sem = semantics(pair, impl, true);
  // the trace as viz run reads it: a date as a string (F5b)
  const written = (a: Action): Action => writtenOf(pair, a);
  // G6: viz run's calls with their arguments as values and their position among the sends, which its output does not
  // show (it shows each call as text): the interpreter's calls, per run of a handler
  const runs: ExtCall[][] = [];
  const watched = Object.create(impl) as DslComponent;
  watched.run = (vars, port, msg, args, choose, ctx) => {
    const mine: ExtCall[] = [];
    runs.push(mine);
    return impl.run(vars, port, msg, args, (name, a, at) => {
      const r = choose(name, a, at);
      mine.push({ name, args: [...a], at: at ?? 0, result: r });
      return r;
    }, ctx);
  };
  let ir = run(pair.service, watched, { trace: trace.steps.map((s) => ({ act: written(s.act), externals: s.externals.map((result) => ({ result })) })) });
  if (ir.result === "error") return `viz run refused the trace: ${ir.message}`;
  const steps = ir.steps;
  // each step with calls is, in order, the next run of a handler with calls (a step runs its handler once, PO9; the
  // runs after the trace list what is enabled); each call must be the one viz run shows, by its text and result
  const pure = new Set(pair.service.pure ?? []);
  const wantCalls: (ExtCall & { memo?: boolean })[][] = [];
  {
    const withCalls = runs.filter((r) => r.length);
    let next = 0;
    for (const st of steps.slice(1)) {
      const shownCalls = st.externals ?? [];
      if (!shownCalls.length) { wantCalls.push([]); continue; }
      const mine = withCalls[next++];
      const callText = (c: ExtCall) => {
        const ps = pair.service.externals.get(c.name);
        return `${c.name}(${c.args.map((a, k) => JSON.stringify(ps ? shownValue(ps[k], a) : a)).join(", ")})`;
      };
      if (!mine || mine.length !== shownCalls.length || mine.some((c, k) => callText(c) !== shownCalls[k].call || c.result !== shownCalls[k].result)) {
        throw new Error(`internal error: viz run's calls of step ${wantCalls.length + 1} (${JSON.stringify(shownCalls)}) are not those of its handler (${JSON.stringify(mine)})`);
      }
      // the shown step marks a call answered from the memo (its type does not list the key)
      wantCalls.push(mine.map((c, k) => ((shownCalls[k] as { memo?: boolean }).memo ? { ...c, memo: true } : c)));
    }
  }
  // what the harness holds in flight, per port and conversation (see `slot`): to the component, and from it
  const toComp = new Map<string, Flying[]>(), fromComp = new Map<string, Flying[]>();
  const last = new Map<string, Flying>();
  // F9: the message that the broker holds for each slot, which it may deliver again (redeliver), with the count of its sends
  const holds = new Map<string, Flying>(), brokers = new Set(Object.keys(pair.service.broker ?? {}));
  const q = (m: Map<string, Flying[]>, k: string) => { if (!m.has(k)) m.set(k, []); return m.get(k)!; };
  /** rules 9 and 10 of the broker: by slot, each late `Ack` whose delivery's time ended, and that the broker takes later in the trace. The runtime is told
   *  nothing in between, and holds it: an answer settles as lost only where no try of it was taken, or will be (docs/spec.md, the adapter of a broker) */
  const ended = new Map<string, Flying[]>();
  /** the messages that the broker gave up, and reported: the model's state does not tell a last send of one that was still on its way from a send that an `Ack` crossed. No adapter hands one over after the report (A7 of docs/design/f9-redelivery-proof.md, 9.7);
   *  to the runtime it is new work, which is what the model makes of it where it has no `dedup` record of it; with `dup` it is a copy to both */
  const gaveUp = new Set<string>();
  /** with a broker, with reads, or with exchanges of the component's own: the model's state before each step of the trace, and after the last */
  const before: State[] = [];
  if (brokers.size || ports.some((p) => p.contract.reads?.length || (p.contract.exchange && !p.provided))) {
    let r: { k: string; state?: State } = sem.initial();
    for (const t of trace.steps) { if (r.k !== "ok") break; before.push(r.state!); r = sem.step(r.state!, t.act, t.externals, { uncut: true }); }
    if (r.k === "ok") before.push(r.state!);
  }
  /** item 9: what the read `r` of `p` gives for `args` in the runtime, and by the interpreter on the variables `v`, each its value or the message of its error */
  const readBoth = async (p: RService["ports"][number], r: NonNullable<RService["ports"][number]["contract"]["reads"]>[number], args: Value[], v: Record<string, Value>): Promise<[mine: unknown, theirs: unknown]> => {
    const allow = p.from?.allow.find((x) => x.ev === `@${r.name}`)?.by, by = !p.from ? undefined : allow !== "any" ? allow![0] : p.from.type.k === "enum" ? p.from.type.values[0] : "#1";
    const or = async (f: () => unknown) => { try { return await f(); } catch (e) { return { error: (e as Error).message }; } };
    return [await or(() => net.read!(p.name, r.name, datesOf(r.params, args, "out"), by)), await or(() => datesOf([{ name: "value", type: r.type }], [impl.read(v, r.name, args, pair.component.per ? "#1" : undefined)], "out")[0])];
  };
  const timeEnds = (k: number): boolean => {
    const a = trace.steps[k].act, i = ports.findIndex((p) => p.name === a.port);
    // (as `Semantics.timeEnds`: behind another answer it is a `loss`)
    return a.type === "lose" && a.queue === "from_component" && !!before[k] && (a.index === 0 || !!ports[i].contract.orderNone) && !!queueOf(sem, before[k], i, a, "co")[a.index]?.l;
  };
  const comesLate = (k: number): boolean => {
    const on = (x: Action) => slot(ports.findIndex((p) => p.name === x.port), x.key), sl = on(trace.steps[k].act);
    const next = trace.steps.findIndex(({ act: x }, j) => j > k && on(x) === sl && (timeEnds(j) || (x.type === "env_receive" && x.late_ack === "taken")));
    return next >= 0 && trace.steps[next].act.type === "env_receive";
  };
  let sent = 0;
  /** the conversation of a keyed port by its key; every other port has one queue each way */
  const slot = (i: number, key: Value | undefined) => (sem.kind[i] === "keyed" ? `${i}|${JSON.stringify(key)}` : `${i}|`);
  const label = (k: string) => {
    const [i, key] = [Number(k.slice(0, k.indexOf("|"))), k.slice(k.indexOf("|") + 1)];
    return sem.kind[i] === "keyed" ? `${ports[i].name}[${JSON.parse(key)}]` : ports[i].name;
  };
  /** the exchange id of the open conversation of a requires port with `key exchange`, from the runtime's messages */
  const exch = ports.map((): Value | undefined => undefined);
  // item 9: what each request was answered first, by its id, which a copy of it must be answered too; the request
  // pending on each conversation; and that the reply the runtime gives is the one the model sends, to that request
  const answers = new Map<string, string>(), pend = new Map<string, string>();
  const domain = domains(pair);
  // the values of the replies, which viz run shows nowhere (a reply is in no queue): the step function's own events, on
  // the trace's actions
  const paired = ports.some((p) => p.provided && !!p.contract.requests), begin = paired ? sem.initial() : null;
  let model: State | null = begin?.k === "ok" ? begin.state : null;
  const modelReplies = (t: TraceStep): Record<string, Value>[] => {
    if (!model) return [];
    const r = sem.step(model, t.act, t.externals);
    model = r.k === "ok" ? r.state : null;
    return (r.k === "ok" || r.k === "violation" ? r.events : []).flatMap((e) => {
      const p = ports.find((x) => x.name === e.port)!;
      if (e.dir !== "!" || !p.provided || !p.contract.requests) return [];
      const fields = p.contract.messages.get(e.msg)!.fields, vs = datesOf(fields, e.values, "out") as Value[];
      return [Object.fromEntries(fields.map((f, k) => [f.name, vs[k]]))];
    });
  };
  const checkReplies = (got: Did, events: string[], values: Record<string, Value>[], i: number, sl: string, id: string | undefined): string | null => {
    const rr = i >= 0 && ports[i].provided && !!ports[i].contract.requests;
    if (rr && got.outcome === "received" && !got.copy) pend.set(sl, id!);
    const want: string[] = [];
    for (const e of events) {
      const m = /^(\w+)(?:\[(.*)\])?!(\w+)$/.exec(e), j = m ? ports.findIndex((p) => p.name === m[1]) : -1;
      if (!m || !ports[j].provided || !ports[j].contract.requests) continue;
      const s = slot(j, m[2]), r = pend.get(s);
      if (r === undefined) return `${e} answers no request`;
      pend.delete(s);
      want.push(`${r} ${m[1]} ${m[2] ?? ""} ${m[3]}`);
    }
    const have = (got.replies ?? []).map(([r, t]) => { const x = JSON.parse(t) as { port: string; key?: string; reply: { message: string } }; answers.set(r, JSON.stringify(x.reply)); return `${r} ${x.port} ${x.key ?? ""} ${x.reply.message}`; });
    if (JSON.stringify(have) !== JSON.stringify(want)) return `the runtime replies ${JSON.stringify(have)}, viz run ${JSON.stringify(want)}`;
    const fields = (got.replies ?? []).map(([, t]) => (JSON.parse(t) as { reply: { fields: Record<string, Value> } }).reply.fields);
    if (!strictEqual(fields, values)) return `the runtime's replies have the fields ${strictText(fields)}, the model's ${strictText(values)}`;
    if (!rr) return null;
    const was = answers.get(id!);
    if (got.copy ? got.answer !== (was ?? "pending") : was !== undefined && was !== got.answer) return `the request ${id} is answered ${got.answer}, and was ${was ?? "pending"}`;
    if (!got.copy && got.answer !== "pending") answers.set(id!, got.answer!);
    return null;
  };
  let ids = 0;
  const take = async () => {
    for (const o of await net.drain()) {
      const i = ports.findIndex((p) => p.name === o.port);
      if (sem.kind[i] === "exchange" && !ports[i].provided) exch[i] = o.key;
      // a date comes off the wire as the model's unit index (F5b)
      const a = datesOf(ports[i].contract.messages.get(o.msg)!.fields, o.values, "in") as Value[];
      q(fromComp, slot(i, o.key)).push({ m: o.msg, a, id: o.id, at: sent++, ...(o.ref !== undefined ? { ref: o.ref } : {}), ...(o.key !== undefined ? { key: o.key } : {}) });
    }
  };
  // with time: the runtime's instants, from the start of the trace, as viz run shows them
  const base = net.base();
  let clock = base;
  const at = (t: number) => `@${t - base}ms`;
  const timeVars = new Set(pair.component.vars.filter((v) => v.type.k === "time").map((v) => v.name));
  const varTypes = new Map(pair.component.vars.map((v) => [v.name, v.type]));
  const entryTimes = new Map(pair.component.vars.flatMap((v) => v.type.k === "map"
    ? [[v.name, [...v.type.fields.filter((f) => f.type.k === "time").map((f) => f.name), ...(v.type.timers ?? [])]] as const] : []));
  // F6b: the counters, as viz run moves them from 0
  const counter = new Map<string, number>();
  for (let k = 0; k < trace.steps.length; k++) {
    net.step?.(k);
    const { act } = trace.steps[k];
    const i = act.port !== undefined ? ports.findIndex((p) => p.name === act.port) : -1;
    const sl = slot(i, act.key);
    let { externals } = trace.steps[k];
    if (act.type === "deliver" && before[k] && ports[i].dedup && gaveUp.has(q(toComp, sl)[act.index ?? 0].id) && !sem.faults.some((x) => x.kind === "dup" && x.ports.includes(i))) {
      // the model answers it from its record, and the runtime has none any more: the step is held to all that the model makes of the message with no record of it (an external that it asks says yes)
      const { id } = queueOf(sem, before[k], i, act, "ci")[act.index ?? 0], dd = before[k].dd!.filter((x) => x.p !== i || x.id !== id), own = { ...before[k], dd };
      if (dd.length < before[k].dd!.length) {
        if (k < trace.steps.length - 1) return `step ${k + 1} (${JSON.stringify(act)}): a send of a message that was given up and reported is new work to the runtime, and the trace goes on`;
        runs.length = 0;
        const r = semantics(pair, watched, true).step(own, act, () => true), view = new Renderer(sem, pair.component.vars);
        if (r.k !== "ok" && r.k !== "violation") throw new Error(`internal error: the model makes no step of a message that was given up (${r.k})`);
        const asked = r.calls ?? [];
        externals = asked.filter((c) => !c.memo).map((c) => c.result);
        wantCalls[k] = (runs.find((x) => x.length) ?? []).map((c, n) => (asked[n].memo ? { ...c, memo: true } : c));
        steps[k + 1] = view.step(r.state, k + 1, view.actionText(own, act, r), act, view.eventNames(r), asked);
        ir = r.k === "ok" ? { result: "stopped", reason: "end of trace", steps, code: "stop.end_of_trace" } : { ...r, result: "violation", steps };
        if (model) model = own;
      }
    }
    const want = steps[k + 1];
    let got: Omit<Did, "outcome"> & { outcome?: string } = { events: [] };
    let request: string | undefined;
    // (the step that is a violation is refused, so the runtime has this state after it too)
    const had = sent, was = k === trace.steps.length - 1 && ir.result === "violation" ? strictText(await net.snapshot()) : undefined;
    switch (act.type) {
      case "advance": {
        clock += act.ms;
        const r = await net.advance(act.ms);
        if (r.late.length) got = { events: [], violation: `property ${r.late[0]}` };
        break;
      }
      case "timer": got = await net.fire(act.timer, trace.steps[k].externals, act.key); await take(); break;
      case "move": counter.set(act.line, (counter.get(act.line) ?? 0) + act.delta); await net.move(act.line, act.delta); break;
      case "timeout": {
        // the conversation closes on the component's side: what is in flight on it is discarded
        toComp.delete(sl);
        fromComp.delete(sl);
        ended.delete(sl);
        got = await net.timeout(act.port, act.msg, trace.steps[k].externals, sem.kind[i] === "keyed" ? act.key : undefined);
        await take();
        break;
      }
      case "env_send": {
        const f: Flying = { m: act.msg, a: act.values, id: `peer:${++ids}`, ...(sem.kind[i] === "exchange" && !ports[i].provided && exch[i] !== undefined ? { key: exch[i] } : {}) };
        if (brokers.has(act.port)) holds.set(sl, Object.assign(f, { nth: 1 }));
        q(toComp, sl).push(f);
        if (ports[i].provided) last.set(sl, f);
        break;
      }
      case "deliver": {
        const f = q(toComp, sl).splice(act.index ?? 0, 1)[0];
        // the values on the network once the message is taken off it: the step function's state holds them
        network.values = [...toComp.values(), ...fromComp.values()].flat().concat([...last.values()])
          .flatMap((x) => [...x.a, ...(x.key !== undefined ? [x.key] : [])]).filter((v) => typeof v === "string" && v.startsWith("#"));
        const key = sem.kind[i] === "keyed" ? act.key : f.key;
        // an instant arrives as the runtime's clock: at the offset the trace chose, or outside its window
        const fields = ports[i].contract.messages.get(f.m)!.fields;
        let t = 0, l = 0;
        const values = fields.map((x, j) => {
          // a timeline value arrives as the counter plus the offset the trace chose (F6b)
          if (x.type.k === "timeline") return (counter.get(x.type.name) ?? 0) + (act.late ? x.type.win!.lo - 1 : act.lines?.[l++] ?? x.type.win!.lo);
          if (x.type.k !== "time") return f.a[j];
          const off = act.late ? x.type.hi! + 1 : act.times?.[t] ?? x.type.lo!;
          t++;
          return clock + off;
        });
        // item 9: the sender is not one of the message's fields
        const from = ports[i].from ? values.pop() as Value : undefined;
        const over = before[k] && !gaveUp.has(f.id) && crossed(sem, before[k], act) ? strictText(await net.snapshot()) : undefined;
        got = await net.deliver(act.port, f.m, datesOf(from === undefined ? fields : fields.slice(0, -1), values, "out") as Value[], f.id, over === undefined ? externals : [], key, from, f.nth);
        if (over !== undefined) {
          const said = got.violation ? `the violation ${got.violation}` : got.outcome !== "ignored" || got.events.length || got.replies?.length || got.copy || (await net.calls()).length || (await net.drain()).length ? `${got.outcome}, with the events ${JSON.stringify(got.events)} and the replies ${JSON.stringify(got.replies ?? [])}`
            : strictText(await net.snapshot()) !== over ? "ignored, and the instance changed" : null;
          if (said === null && k < trace.steps.length - 1) return `step ${k + 1} (${JSON.stringify(act)}): the runtime makes no step of a send that the Ack crossed, and the trace goes on`;
          return said && `step ${k + 1} (${JSON.stringify(act)}): a send that the Ack crossed is ${said}`;
        }
        request = f.id;
        await take();
        break;
      }
      case "env_receive": {
        const f = act.late_ack === "taken" ? q(ended, sl).pop() : q(fromComp, sl).splice(act.index ?? 0, 1)[0];
        if (!f) return `step ${k + 1} (${JSON.stringify(act)}): nothing from the component on that slot; held: ${JSON.stringify([...fromComp])}`;
        // (the broker gave the message up at a `Nack`, and then this answer came: its adapter says `unknown`, 9.2 of f9-redelivery-proof.md)
        const c = brokers.has(act.port) ? before[k]?.cv![i].find((x) => slot(i, x.k) === sl) : undefined, N = pair.service.broker?.[act.port]?.deadLetter;
        if (!f.d) await net.settle(act.port, f.ref ?? f.id, c?.rd && N !== undefined && c.nk! > N ? "unknown" : "taken");
        break;
      }
      case "lose": {
        const qu = act.queue === "to_component" ? q(toComp, sl) : q(fromComp, sl);
        const [f] = qu.splice(act.index, 1);
        if (timeEnds(k) && comesLate(k)) q(ended, sl).push(f);
        else if (act.queue === "from_component" && !f.d) await net.settle(act.port, f.ref ?? f.id, "lost");
        break;
      }
      case "dup": {
        const qu = act.queue === "to_component" ? q(toComp, sl) : q(fromComp, sl);
        qu.push({ ...qu[act.index], d: 1 });
        break;
      }
      case "read": {
        const r = ports[i].contract.reads!.find((x) => x.name === act.read)!, from = ports[i].from ? act.values.at(-1) : undefined;
        await net.read!(act.port, act.read, datesOf(r.params, act.values.slice(0, r.params.length), "out"), from);
        got = { events: [`${act.port}@${act.read}`] };
        break;
      }
      case "resend": q(toComp, sl).push({ ...last.get(sl)!, d: 1 }); break;
      case "redeliver": {
        // F9': past the last delivery of `dead_letter N` the broker gives the message up, and its adapter reports it
        const f = holds.get(sl)!;
        if (want?.events?.some((e) => e.endsWith("~DeadLetter"))) {
          gaveUp.add(f.id);
          const fields = ports[i].contract.messages.get(f.m)!.fields, vs = datesOf(fields, f.a, "out") as Value[], from = ports[i].from ? vs.pop() : undefined;
          got = await net.dead(act.port, f.m, vs, f.id, f.nth!, sem.kind[i] === "keyed" ? act.key : undefined, from);
          await take();
        } else {
          holds.set(sl, { ...f, nth: f.nth! + 1 });
          q(toComp, sl).push({ ...f, d: 1, nth: f.nth! + 1 });
        }
        break;
      }
    }
    if (!want) return `step ${k + 1}: viz run stopped before it (${ir.result})`;
    const replied = modelReplies({ act, externals });
    // G6: the calls of the external predicates, by name, arguments and position among the sends
    const callDiff = callsDiffer(wantCalls[k], await net.calls(), pure);
    if (callDiff) return `step ${k + 1} (${JSON.stringify(act)}): ${callDiff}`;
    const isLast = k === trace.steps.length - 1;
    const no = isLast && ir.result === "violation" && ir.kind === "runtime_error" && got.violation === undefined && before[k + 1] ? sem.checkState(before[k + 1]) : null;
    if (isLast && ir.result === "violation" && got.violation === undefined && (ir.kind === "obligation" || ir.kind === "deadlock" || (ir.kind === "property" && act.type === "read"))) {
      // a check on the state after the last step, or (item 9) a monitor that a read moves: the runtime has neither; compare the step itself below
    } else if (no?.kind === "runtime_error") {
      // item 9: viz run evaluates every read in each state. The runtime evaluates the one that it is asked, and it fails there
      const p = ports.find((x) => x.contract.reads?.some((y) => y.name === no.read))!, [mine] = await readBoth(p, p.contract.reads!.find((x) => x.name === no.read)!, no.args, before[k + 1].v as Record<string, Value>);
      if (typeof mine !== "object" || mine === null || !("error" in mine) || !no.message.endsWith(`: ${String(mine.error)}`)) return `step ${k + 1} (${JSON.stringify(act)}): viz run says that ${no.message}, and the runtime gives ${strictText(mine)}`;
    } else if (isLast && ir.result === "violation") {
      const w = `${ir.kind}${ir.property ? " " + ir.property : ""}`;
      if (got.violation !== w) return `step ${k + 1} (${JSON.stringify(act)}): viz run gives the violation ${w}, the runtime ${got.violation ?? "none"}`;
      // G6: a runtime_error by its message, where, code and values too, each one the runtime's side reports
      if (ir.kind === "runtime_error" && got.detail) {
        const theirs = { message: ir.message, where: ir.where, code: ir.code, values: ir.values } as Record<string, unknown>;
        for (const [key, v] of Object.entries(got.detail)) {
          if (!strictEqual(v, theirs[key])) return `step ${k + 1} (${JSON.stringify(act)}): the runtime_error's ${key} is ${strictText(v)} in the runtime, ${strictText(theirs[key])} in viz run`;
        }
      }
      if (sent !== had && got.outcome !== "dead_letter") return `step ${k + 1} (${JSON.stringify(act)}): the runtime reports ${w}, and sends ${sent - had} message(s) of the step that it refuses`;
      // a refused step: the runtime says so, and keeps its state (the interpreter shows the partial one). It tells the events up to the violation: viz run shows the send that was refused
      // too, and none of a step whose message it could not show. (Time that passes is no step of the runtime. A dead letter cannot be refused: that step stands, and all of it is compared below)
      if (got.outcome !== undefined && got.outcome !== "dead_letter") {
        const theirs = want.events ?? [], sent = ["queue_full", "send_outside_protocol", "too_many_conversations"].includes(ir.kind!) && got.events.length === theirs.length - 1, all = ir.kind === "runtime_error" && !theirs.length ? got.events.slice(0, 1) : theirs;
        if (got.outcome !== "violation" || got.replies?.length) return `step ${k + 1} (${JSON.stringify(act)}): the runtime reports ${w}, and says ${got.outcome}, with the replies ${JSON.stringify(got.replies ?? [])}`;
        if (JSON.stringify(got.events) !== JSON.stringify(sent ? theirs.slice(0, -1) : all)) return `step ${k + 1} (${JSON.stringify(act)}): up to ${w} the events ${JSON.stringify(got.events)}, viz run ${JSON.stringify(theirs)}`;
        const is = strictText(await net.snapshot());
        if (is !== was) return `step ${k + 1} (${JSON.stringify(act)}): the runtime reports ${w}, and the instance changed: ${was}, then ${is}`;
      }
      if (got.outcome !== "dead_letter") return null;
    } else if (got.violation) {
      return `step ${k + 1} (${JSON.stringify(act)}): the runtime reports ${got.violation}, viz run does not`;
    }
    if (act.type === "deliver") {
      // what happened to the message, as viz run words it
      // (a reply of an exchange that is over has the id of that one in the runtime, which discards it: the model has no such id, and rejects it. Neither takes it)
      const a = want.action, over = sem.kind[i] === "exchange" && !ports[i].provided && exch[i] !== undefined && !before[k].cv![i].some((c) => c.o === 1);
      const w = a.startsWith("runtime discards") || (over && a.startsWith("runtime rejects")) ? "discarded" : a.startsWith("runtime rejects") ? "rejected"
        : a.startsWith("runtime refuses") ? "refused" : a.startsWith("runtime answers the copy") ? "replayed" : "received";
      const did = got.copy ? "replayed" : got.outcome;
      if (did !== w) return `step ${k + 1} (${JSON.stringify(act)}): the runtime says ${got.outcome}, viz run ${w} (${a})`;
    }
    const wantEvents = want.events ?? [];
    if (JSON.stringify(got.events) !== JSON.stringify(wantEvents)) return `step ${k + 1} (${JSON.stringify(act)}): events ${JSON.stringify(got.events)}, viz run ${JSON.stringify(wantEvents)}`;
    const badReply = got.outcome === undefined ? null : checkReplies(got as Did, wantEvents, replied, act.type === "deliver" ? i : -1, sl, request);
    if (badReply) return `step ${k + 1} (${JSON.stringify(act)}): ${badReply}`;
    const snap = await net.snapshot();
    // item 9: every read with every choice of its parameters, against the interpreter's on the same variables
    for (const p of ports) for (const r of p.provided ? p.contract.reads ?? [] : []) {
      for (const args of r.params.reduce<Value[][]>((xs, x) => xs.flatMap((y) => domain(x.type).map((v) => [...y, v])), [[]])) {
        const [mine, theirs] = await readBoth(p, r, args, snap.variables as Record<string, Value>);
        if (!strictEqual(mine, theirs)) return `step ${k + 1}: the read ${p.name}@${r.name}(${strictText(args)}) gives ${strictText(mine)}, the interpreter ${strictText(theirs)}`;
      }
    }
    // a date (F5b), in a variable, a map or a set, as viz run shows it; then the instants
    const vars = Object.fromEntries(Object.entries(snap.variables as Record<string, Value>).map(([n, v0]) => [n, varTypes.has(n) ? shownValue(varTypes.get(n)!, v0) as Value : v0] as const).map(([n, v]) => [n, timeVars.has(n) && v !== null ? at(v as number)
      // the instants and timers of map entries (F3), as viz run shows them
      : entryTimes.has(n) ? (v as unknown as [Value, Record<string, Value>][]).map(([k, rec]) => [k, Object.fromEntries(Object.entries(rec).map(([f, x]) => [f, entryTimes.get(n)!.includes(f) && typeof x === "number" ? at(x) : x]))])
      : v]));
    // G6: strictly (-0 is not 0)
    if (!strictEqual(vars, want.variables)) return `step ${k + 1}: variables ${strictText(vars)}, viz run ${strictText(want.variables)}`;
    if (want.now !== undefined && at(snap.now!) !== want.now) return `step ${k + 1}: the runtime's now is ${at(snap.now!)}, viz run's ${want.now}`;
    const timers = snap.timers ? Object.fromEntries(Object.entries(snap.timers).map(([n, t]) => [n, at(t)])) : undefined;
    // a timer at a date (F5b): viz run shows the date it waits for, the runtime the first instant of that unit
    const clocks = pair.component.clocks ?? [];
    const unitAt = (v: string): string => {
      if (!v.startsWith("at @")) return v;
      for (const c of clocks) {
        const u = parseUnit(v.slice(3), c, "");
        if (typeof u === "number" && `@${format(u, c)}` === v.slice(3)) return at(unitStart(u, c));
      }
      return v;
    };
    // viz run lists the timers at dates after the others; the runtime lists every timer in the order of its declaration
    // (then those of map entries), which is the order compared
    const declared = pair.component.timers, rank = (n: string) => (declared.includes(n) ? declared.indexOf(n) : declared.length);
    if (want.timers) want.timers = Object.fromEntries(Object.entries(want.timers).sort(([a], [b]) => rank(a) - rank(b)).map(([n, v]) => [n, unitAt(v)]));
    if (JSON.stringify(timers ?? {}) !== JSON.stringify(want.timers ?? {})) return `step ${k + 1}: timers ${JSON.stringify(timers ?? {})}, viz run ${JSON.stringify(want.timers ?? {})}`;
    if (sorted(snap.protocol as Record<string, unknown>) !== sorted(want.protocol)) return `step ${k + 1}: protocol ${JSON.stringify(snap.protocol)}, viz run ${JSON.stringify(want.protocol)}`;
    // in flight from the component: the runtime holds the messages that are not copies, in the harness's order
    const mine: Record<string, string[]> = {};
    for (const sk of new Set([...fromComp.keys(), ...ended.keys()])) {
      const ids = [...ended.get(sk) ?? [], ...fromComp.get(sk) ?? []].filter((x) => !x.d).sort((x, y) => x.at! - y.at!).map((x) => x.id);
      if (ids.length) mine[label(sk)] = ids;
    }
    const theirs: Record<string, string[]> = {};
    for (const [lb, ids] of Object.entries(snap.in_flight)) if (ids.length) theirs[lb] = ids;
    if (sorted(mine) !== sorted(theirs)) return `step ${k + 1}: in flight the runtime holds ${JSON.stringify(snap.in_flight)}, the network ${JSON.stringify(mine)}`;
    // the messages themselves, with their values, as viz run shows them
    const shown: Record<string, string[]> = {};
    for (const [lab, m] of [["from the component", fromComp], ["to the component", toComp]] as const) {
      for (const [sk, fl] of m) if (fl.length) shown[`${lab} on '${label(sk)}'`] = fl.map((x) => show(ports[Number(sk.slice(0, sk.indexOf("|")))], x));
    }
    if (sorted(shown) !== sorted(want.in_flight ?? {})) return `step ${k + 1}: in flight ${JSON.stringify(shown)}, viz run ${JSON.stringify(want.in_flight ?? {})}`;
  }
  return null;
}

/** `compare`, of a program that appends to a log (`log on p` on a port that it requires): what a step appends is on no queue, neither in the model nor in the runtime, so it is taken off
 *  what the runtime hands out, and compared, in the order of the trace, with what the model's steps send there: the port, the key, the message and its values */
export async function compareAppends(pair: Pair, trace: Trace, net: Transport): Promise<string | null> {
  const to = new Map(pair.service.ports.filter((p) => p.append).map((p) => [p.name, p])), got: unknown[] = [], want: unknown[] = [];
  const bad = await compare(pair, trace, { ...net, async drain() { return (await net.drain()).filter((o) => !to.has(o.port) || (got.push([o.port, o.key, o.msg, o.values]), false)); } });
  if (bad) return bad;
  const sem = semantics(pair), begin = sem.initial();
  let s = begin.k === "ok" ? begin.state : null;
  for (const t of trace.steps) {
    const r = s && sem.step(s, t.act, t.externals);
    s = r?.k === "ok" ? r.state : null;
    if (r?.k === "ok") for (const e of r.events) if (e.dir === "!" && to.has(e.port)) want.push([e.port, e.key, e.msg, datesOf(to.get(e.port)!.contract.messages.get(e.msg)!.fields, e.values, "out")]);
  }
  return strictEqual(got, want) ? null : `the runtime appends ${strictText(got)}, the model ${strictText(want)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Theorem 1' of docs/design/durable-proof.md (4.7): the run of the model with the copies a runtime handed.

/** What a run of the durable runtime did with a trace: per step of the trace (by index), the messages the runtime
 *  appended in it, in order (as `Transport.drain` gives them); and per message id, the copies of it the runtime handed
 *  to a receiver that acts on copies, each counted. `at`: per message id, the step of the trace in which its last copy was
 *  counted, and a half more when the step's own timeout had been committed before the count. */
export interface CopyPlan { appended: { id: string; port: string; key?: Value }[][]; copies: Map<string, number>; at?: Map<string, number> }

/** The extended run ρ' and how viz run takes it. `accepted`: viz run runs every step to the end of ρ' (the copies are
 *  model actions), the last one refused only for the violation the trace itself ends in (`replayEnd`);
 *  `budget`: it refuses a `dup` or a `resend` as not enabled (a fault budget spent: the copy injected, or one of the
 *  trace's own, that the copies left no budget for); `refused`: it refuses another step (the peer's reaction to a copy
 *  changes what the rest of the trace may do), or stops before the end of ρ' (a violation the trace does not end in, or
 *  an external result missing), or the plan counts a copy of a message that the runtime never appended, with the message;
 *  `dropped`: a copy counted after the trace's timeout had emptied its queue (one counted before it ends there, as a copy
 *  of the model may). `replayed`: the copies injected as `dup` and received before the end or
 *  the refusal. */
/** the trace's own copies a runtime cannot see: `component`, the network's `dup`s of the component's messages (rule 7
 *  on a queue from the component, a copy a peer gets); `unseen`, copies to the component the trace loses, discards or
 *  leaves in flight (never delivered) */
export interface NetworkDups {
  component: string[]; unseen: number;
  /** the ports of each `dup` budget of the service (a copy on any of them spends it) */
  budgets: string[][];
}
export type Extended =
  | { verdict: "accepted" | "budget"; replayed: number; injected: number; message?: string; networkDups: NetworkDups }
  | { verdict: "refused" | "dropped"; replayed: number; injected: number; message: string; networkDups: NetworkDups };

/**
 * The trace without the copies to the component that were never delivered (lost, discarded by a timeout, or still in
 * flight at the end): a runtime never sees them, and the component's run is the same without them. The queues to the
 * component are followed as the model keeps them (a copy is flagged; a copy taken before its original makes the
 * original the copy, rule 2), so a copy is what the model's flag says at its end. A copy the network made (`dup`,
 * `resend`) is left out with its `lose` step; an original that became a copy (its copy taken first) is left out by
 * leaving out that copy's `dup` instead, its delivery then taking the original. Every other element keeps its place,
 * and every index on the queue is recomputed. With `lost`, an original the network lost whose copy was delivered is
 * left out too, with its `lose`, by leaving out that copy's `dup`, its delivery then taking the original: the runtime
 * sees one message either way (the copy, the only one delivered, is the message to it), and neither the `dup` nor the
 * `lose`. That trace holds the original in its queue until the delivery, where the copy held no place, so it may not
 * be a run of the model (`extendedRun` tries it, and keeps it only when it is). A copy the network made whose delivery
 * changed nothing (`noop(k)` of its delivery's step: rejected, or refused for a violation) is left out with that
 * delivery and the `dup` or `resend` that made it (Lemma N of durable-proof.md 4.7). `noop(k)` of a `redeliver`: the broker
 * gave the message up, and put no copy in the queue. A message is delivered as the one that viz run
 * lists for it, whose take gives the same state: under `order none` the first of its text in its reduced queue, and else the first of
 * the messages of its text that stand together with it (docs/design/reorder-takes.md). A copy left out may have been what told the two apart. `acts[k]`: step k as it is in the
 * reduced trace, or null when it is left out; a string when an index cannot be mapped.
 */
export function withoutUnseen(trace: Trace, ports: RService["ports"], slot: (i: number, key: Value | undefined) => string, lost = false,
  noop: (k: number) => boolean = () => false): { acts: (Action | null)[]; removed: number } | string {
  // `id`: whether the model gives the message an id (a `dedup` port's message; on a requires port, one its first copy
  // gave one): only then is a copy told apart from its original (step.ts, `original`)
  // `fate`: "noop", a copy whose delivery (step `at`) changed nothing (`noop`), left out with it
  type E = { o: number; d: boolean; id: boolean; made: number; copy: boolean; fate?: "delivered" | "noop" | number | "gone"; took?: E; at?: number };
  const queues = new Map<string, E[]>();
  const q = (k: string) => { let l = queues.get(k); if (!l) queues.set(k, (l = [])); return l; };
  const last = new Map<string, number>();
  const made: (E | undefined)[] = [];
  const target: (E | undefined)[] = []; // the element a deliver, lose or dup of step k acts on
  let orig = 0;
  trace.steps.forEach(({ act: a }, k) => {
    const i = a.port !== undefined ? ports.findIndex((p) => p.name === a.port) : -1;
    if (i < 0) return;
    const sk = slot(i, a.key), t = q(sk);
    const push = (e: E) => { t.push(e); made[k] = e; };
    const dedup = !!ports[i].dedup;
    if (a.type === "redeliver" && noop(k)) return; // the broker gave the message up, and put nothing in the queue
    if (a.type === "env_send" || a.type === "redeliver") { const o = orig++; push({ o, d: false, id: dedup, made: k, copy: false }); if (a.type === "env_send") last.set(sk, o); }
    else if (a.type === "resend") { const o = last.get(sk); if (o !== undefined) push({ o, d: true, id: dedup, made: k, copy: true }); }
    else if (a.type === "dup" && a.queue === "to_component") {
      const src = t[a.index];
      target[k] = src;
      if (!src) return;
      if (!ports[i].provided) src.id = true;
      push({ o: src.o, d: true, id: src.id, made: k, copy: true });
    }
    else if (a.type === "deliver") {
      const [e] = t.splice(a.index ?? 0, 1);
      target[k] = e;
      if (!e) return;
      // a copy the network made (not one its original's copy made a copy) whose delivery changed nothing, and that
      // the model does not take for the message (no original of it in the queue that it could overtake)
      if (e.d && e.copy && noop(k) && !(e.id && t.some((y) => y.o === e.o && !y.d))) { e.fate = "noop"; e.at = k; return; }
      e.fate = "delivered";
      // a copy taken before its original: the original is the copy now (rule 2), when the model can tell the two apart
      if (e.d && e.id) { const r = t.find((y) => y.o === e.o && !y.d); if (r) { r.d = true; r.took = e; } }
      // with `lost`: a copy delivered after the network lost its original; the original is the copy now, never delivered
      if (e.d && lost && !t.some((y) => y.o === e.o && !y.d)) {
        const r = made.find((y) => y !== undefined && y.o === e.o && !y.d && !y.copy && typeof y.fate === "number");
        if (r) { r.d = true; r.took = e; }
      }
    } else if (a.type === "lose" && a.queue === "to_component") { const [e] = t.splice(a.index, 1); target[k] = e; if (e) e.fate = k; }
    else if (a.type === "timeout") { for (const e of t) e.fate = "gone"; queues.delete(sk); }
  });
  for (const t of queues.values()) for (const e of t) e.fate = "gone";
  // the copies never delivered: the steps left out, and the deliveries remapped (a copy's to its original)
  const drop = new Set<number>();
  const takes = new Map<E, E>(); // a delivered copy whose `dup` is left out -> the original its delivery takes
  const gone = new Set<E>(); // the elements not in the reduced queues
  let removed = 0;
  for (const e of made) {
    if (!e || !e.d || e.fate === "delivered") continue;
    removed++;
    if (e.fate === "noop") { drop.add(e.made); drop.add(e.at!); gone.add(e); continue; }
    if (typeof e.fate === "number") drop.add(e.fate);
    if (e.copy) { drop.add(e.made); gone.add(e); }
    else if (e.took) { drop.add(e.took.made); gone.add(e.took); takes.set(e.took, e); }
    else return "an undelivered copy whose original cannot be told";
  }
  const red = new Map<string, E[]>();
  const r = (k: string) => { let l = red.get(k); if (!l) red.set(k, (l = [])); return l; };
  const acts: (Action | null)[] = [];
  // what the model holds of each element of the reduced queues: its message (the text of one that a broker sent again is
  // not known here), its id (the original's number, once the model gives it one) and whether it is a copy
  const text = new Map<number, string>(), held = new Map<E, { id?: number; d: boolean }>();
  const same = (x: E, y: E) => { const [u, v] = [held.get(x)!, held.get(y)!]; return u.d === v.d && u.id === v.id && text.get(x.o) !== undefined && text.get(x.o) === text.get(y.o); };
  for (let k = 0; k < trace.steps.length; k++) {
    const a = trace.steps[k].act;
    const i = a.port !== undefined ? ports.findIndex((p) => p.name === a.port) : -1;
    if (i < 0 || drop.has(k)) { acts.push(i < 0 ? a : null); continue; }
    const sk = slot(i, a.key), t = r(sk);
    const e = made[k];
    const at = (x: E | undefined) => (x ? t.indexOf(takes.get(x) ?? x) : -1);
    if (a.type === "dup" && a.queue === "to_component") {
      const x = at(target[k]);
      if (x < 0) return `a copy to the component made of a message not in the reduced queue (step ${k + 1})`;
      acts.push({ ...a, index: x } as Action);
      const h = held.get(t[x])!;
      if (!ports[i].provided) h.id ??= t[x].o;
      if (e && !gone.has(e)) { t.push(e); held.set(e, { ...h, d: true }); }
    } else if (e) {
      if (a.type === "env_send") text.set(e.o, JSON.stringify([a.msg, a.values]));
      if (!gone.has(e)) { t.push(e); held.set(e, { ...(ports[i].dedup ? { id: e.o } : {}), d: a.type !== "env_send" }); }
      acts.push(a);
    } else if (a.type === "deliver" || (a.type === "lose" && a.queue === "to_component")) {
      let x = at(target[k]);
      if (x < 0) return `a ${a.type} on '${a.port}' of a message not in the reduced queue (step ${k + 1})`;
      if (a.type === "deliver") {
        const y = t[x], h = held.get(y)!;
        let first = ports[i].contract.orderNone ? t.findIndex((z) => same(z, y)) : x;
        if (!ports[i].contract.orderNone) while (first > 0 && same(t[first - 1], y)) first--;
        if (first >= 0 && first < x) { t[x] = t[first]; x = first; }
        // (rule 2: a copy taken before its original leaves the original as the copy)
        if (h.d && h.id !== undefined) { const o = t.find((z) => held.get(z)!.id === h.id && !held.get(z)!.d); if (o) held.get(o)!.d = true; }
      }
      t.splice(x, 1);
      const act = { ...a, index: x } as Action;
      if (a.type === "deliver" && x === 0) delete (act as { index?: number }).index;
      acts.push(act);
    } else {
      if (a.type === "timeout") red.delete(sk);
      acts.push(a);
    }
  }
  return { acts, removed };
}

/**
 * Builds ρ' from the trace (ρ) and the plan, and runs it in viz run: each copy of message m is the model's `dup` of m
 * (rule 7) right after the step that appended m, and its delivery to the peer is `env_receive` (rule 2), taken as soon
 * as the copy is first in its queue (the run is built after the fact: any place where the model takes it will do).
 * The trace's own actions on the queues from the component are mapped to the same messages in ρ' (an index counts the
 * copies before it). The copies to the component that were never delivered are left out (`withoutUnseen`), and so
 * are the originals the network lost whose copy was delivered, where the trace without them is a run of the model.
 * `networkDups`: the trace's own copies that a runtime cannot see: the ports of the network's `dup`s of the component's messages
 * (outside assumption EA6 on a port whose budget the runtime's copies spend), and the copies left out.
 */
export function extendedRun(pair: Pair, trace: Trace, plan: CopyPlan): Extended {
  const sent = new Set(plan.appended.flat().filter((m) => m).map((m) => m.id)), odd = [...plan.copies.keys()].find((id) => !sent.has(id));
  if (odd !== undefined) return { verdict: "refused", replayed: 0, injected: 0, message: `a copy counted of '${odd}', which is no message that the runtime appended`, networkDups: { component: [], unseen: 0, budgets: [] } };
  // an original the network lost whose copy was delivered is left out too when the trace without it is a run of the
  // model (`withoutUnseen` with `lost`): the runtime saw one message, and the run it saw spent neither fault
  const x = extendedOnce(pair, trace, plan, true);
  return x.verdict === "accepted" || x.verdict === "budget" ? x : extendedOnce(pair, trace, plan, false);
}

/**
 * Whether the replay of ρ' (`ir`, of `n` actions) reached its end: undefined when viz run ran every action and stopped
 * at the end of the trace, or refused the last action of ρ' for the violation the trace itself ends in (`ofTrace`, of
 * `len` actions, refused at its last), that action being the trace's last step (`lastAt`) and the violation the same
 * (kind, property, message); else what stopped it early (a violation, an external result missing), with the actions
 * of ρ' left unrun, whose copies G1' would not check.
 */
export function replayEnd(ir: Exclude<RunResult, { result: "error" }>, n: number, lastAt: number, ofTrace: RunResult, len: number): string | undefined {
  const ran = ir.steps.length - 1; // the actions viz run ran (a violation's step included)
  if (ir.result === "stopped") {
    return ir.reason === "end of trace" && ran === n ? undefined
      : `viz run stops ρ' after ${ran} of its ${n} actions (${ir.reason}${ir.needs ? `: ${ir.needs.call} at step ${ir.needs.step}` : ""})`;
  }
  if (ir.result === "inconclusive") return `viz run stops ρ' after ${ran} of its ${n} actions (${ir.reason})`;
  const what = `${ir.kind}${ir.property !== undefined ? ` '${ir.property}'` : ""}${ir.message !== undefined ? `: ${ir.message}` : ""}`;
  const final = ofTrace.result === "violation" && ofTrace.steps.length - 1 === len;
  const same = final && ofTrace.kind === ir.kind && ofTrace.property === ir.property && ofTrace.message === ir.message;
  if (ran === n && lastAt === n - 1 && same) return undefined;
  return `viz run refuses step ${ran} of the ${n} actions of ρ' for a violation (${what}), ${same && ran === lastAt + 1 ? "and actions of ρ' follow it" : "which is not the violation the trace ends in"}`;
}

/** an action of a trace as viz run takes it (a sent instant written as a date) */
const writtenOf = (pair: Pair, a: Action): Action => (a.type === "env_send"
  ? { ...a, values: datesOf(pair.service.portByName.get(a.port)!.contract.messages.get(a.msg)!.fields, a.values, "out") as Value[] }
  : a);

/**
 * Whether the model refuses for `queue_full` the last of the first `n` steps of a trace, where the receipts at the steps `left`
 * did not happen by then (the peer takes those messages later): a run of the model of its own, in which the messages stay in
 * their queues, so that the indices of the later actions on them count these too. `appended`: the messages that each step sent.
 * False too where the peer cannot do the rest of the trace without them: the refusal is then of a step that the model takes.
 */
export function refusedLater(pair: Pair, trace: Trace, n: number, left: ReadonlySet<number>, appended: CopyPlan["appended"]): boolean {
  const sem = semantics(pair), at = (port: string, key: Value | undefined) => { const i = pair.service.ports.findIndex((p) => p.name === port); return sem.kind[i] === "keyed" ? `${i}|${JSON.stringify(key)}` : `${i}|`; };
  // the queues from the component, each message with whether the trace's peer took it (`gone`)
  const lists = new Map<string, { gone?: true }[]>(), out: TraceStep[] = [];
  for (let k = 0; k < n; k++) {
    const { act, externals } = trace.steps[k], sl = act.port === undefined ? "" : at(act.port, act.key), l = lists.get(sl) ?? [];
    const from = act.type === "env_receive" || ((act.type === "lose" || act.type === "dup") && act.queue === "from_component");
    const e = from ? l.filter((x) => !x.gone)[act.index ?? 0] : undefined, x = e ? l.indexOf(e) : -1;
    if (left.has(k)) { if (!e) return false; e.gone = true; continue; }
    if (from && act.type === "dup") l.push({});
    else if (from) l.splice(x, 1);
    if (act.type === "timeout") lists.delete(sl);
    const { index: _, ...rest } = act as Action & { index?: number };
    out.push({ act: from && (x > 0 || act.type !== "env_receive") ? { ...rest, index: x } as Action : act, externals });
    for (const m of appended[k] ?? []) { const q = at(m.port, m.key); lists.set(q, [...(lists.get(q) ?? []), {}]); }
  }
  const ir = run(pair.service, new DslComponent(pair.component, pair.service), { trace: out.map((s) => ({ act: writtenOf(pair, s.act), externals: s.externals.map((result) => ({ result })) })) });
  return ir.result === "violation" && ir.kind === "queue_full" && ir.steps.length - 1 === out.length;
}

function extendedOnce(pair: Pair, trace: Trace, plan: CopyPlan, lost: boolean): Extended {
  const ports = pair.service.ports;
  const impl = new DslComponent(pair.component, pair.service);
  const sem = semantics(pair, impl);
  type El = { id: string; d?: 1; injected?: 1 };
  const lists = new Map<string, El[]>();
  const slot = (i: number, key: Value | undefined) => (sem.kind[i] === "keyed" ? `${i}|${JSON.stringify(key)}` : `${i}|`);
  const list = (k: string) => { let l = lists.get(k); if (!l) lists.set(k, (l = [])); return l; };
  const keyProp = (i: number, key: Value | undefined) => (sem.kind[i] === "keyed" ? { key } : {});
  const out: TraceStep[] = [];
  const componentDups: string[] = [];
  let injected = 0, unseenDups = 0, dropped: string | undefined;
  const received: number[] = []; // the index in ρ' of each injected copy's env_receive
  let lastAt = -1; // the index in ρ' of the trace's last step (-1: left out)
  /** the copies first in their queue are received by the peer */
  const flush = () => {
    for (const [k, l] of lists) {
      const i = Number(k.slice(0, k.indexOf("|")));
      const key = sem.kind[i] === "keyed" ? JSON.parse(k.slice(k.indexOf("|") + 1)) as Value : undefined;
      while (l.length && l[0].injected) {
        l.shift();
        received.push(out.length);
        out.push({ act: { type: "env_receive", port: ports[i].name, ...keyProp(i, key) } as Action, externals: [] });
      }
    }
  };
  // the copies whose delivery changes nothing, as viz run runs the trace: rejected (outside the protocol, or an
  // instant outside its window), or the last step, refused for a violation (the lemma of durable-proof.md 4.7). A
  // refusal beyond `max` is not one: its event `~Refused` is observed by the properties
  const ofTrace = run(pair.service, new DslComponent(pair.component, pair.service), { trace: trace.steps.map((s) => ({ act: writtenOf(pair, s.act), externals: s.externals.map((result) => ({ result })) })) });
  const refusedAt = ofTrace.result === "violation" && ofTrace.kind !== "obligation" && ofTrace.kind !== "deadlock" ? trace.steps.length - 1 : -1;
  const noop = (k: number) => trace.steps[k].act.type === "redeliver" ? !!ofTrace.steps?.[k + 1]?.events?.some((e) => e.endsWith("~DeadLetter"))
    : trace.steps[k].act.type === "deliver" && (k === refusedAt || /^runtime rejects /.test(ofTrace.steps?.[k + 1]?.action ?? ""));
  // the copies to the component the runtime never saw (lost, discarded, or in flight at the end) are left out of ρ'
  const seenOnly = withoutUnseen(trace, ports, slot, lost, noop);
  if (typeof seenOnly === "string") return { verdict: "refused", replayed: 0, injected: 0, message: seenOnly, networkDups: { component: [], unseen: 0, budgets: [] } };
  unseenDups = seenOnly.removed;
  for (let k = 0; k < trace.steps.length; k++) {
    const st = trace.steps[k];
    const a = seenOnly.acts[k];
    const i = a && a.port !== undefined ? ports.findIndex((p) => p.name === a.port) : -1;
    let act: Action | null = a;
    if (a && i >= 0) {
      const l = list(slot(i, a.key));
      // the trace's index counts the messages of ρ, not the copies injected before it
      const base = l.filter((e) => !e.injected);
      const at = (ix: number | undefined) => l.indexOf(base[ix ?? 0]);
      if (a.type === "env_receive") {
        const x = at(a.index);
        const [e] = l.splice(x, 1);
        // a copy that overtook its original is taken as the message, and the original is the copy now (as the model)
        if (e?.d) { const o = l.findIndex((y) => y.id === e.id && !y.d); if (o >= 0) l[o] = { ...l[o], d: 1 }; }
        act = { ...a, ...(x > 0 ? { index: x } : {}) } as Action;
        if (x === 0) delete (act as { index?: number }).index;
      } else if (a.type === "lose" && a.queue === "from_component") {
        const x = at(a.index);
        l.splice(x, 1);
        act = { ...a, index: x } as Action;
      } else if (a.type === "dup" && a.queue === "from_component") {
        const x = at(a.index);
        l.push({ ...l[x], d: 1 });
        delete l[l.length - 1].injected;
        act = { ...a, index: x } as Action;
        componentDups.push(a.port);
      }
      else if (a.type === "timeout") {
        const k2 = slot(i, a.key);
        if (lists.get(k2)?.some((e) => e.injected && (plan.at?.get(e.id) ?? Infinity) > k)) dropped ??= `a copy on '${a.port}' counted after the trace's timeout discarded its message`;
        lists.delete(k2);
      }
    }
    if (act) { if (k === trace.steps.length - 1) lastAt = out.length; out.push({ act, externals: st.externals }); }
    // the step's messages, then the copies of each, right after it
    for (const m of plan.appended[k] ?? []) {
      const j = ports.findIndex((p) => p.name === m.port);
      list(slot(j, m.key)).push({ id: m.id });
    }
    for (const m of plan.appended[k] ?? []) {
      const n = plan.copies.get(m.id) ?? 0;
      const j = ports.findIndex((p) => p.name === m.port);
      const l = list(slot(j, m.key));
      const x = l.findIndex((e) => e.id === m.id && !e.d);
      for (let c = 0; c < n && x >= 0; c++) {
        l.push({ id: m.id, d: 1, injected: 1 });
        injected++;
        out.push({ act: { type: "dup", port: m.port, ...keyProp(j, m.key), queue: "from_component", index: x } as Action, externals: [] });
      }
    }
    flush();
  }
  const budgets = sem.faults.filter((f) => f.kind === "dup").map((f) => f.ports.map((i) => ports[i].name));
  const networkDups = { component: componentDups, unseen: unseenDups, budgets };
  const ir = run(pair.service, impl, { trace: out.map((s) => ({ act: writtenOf(pair, s.act), externals: s.externals.map((result) => ({ result })) })) });
  const counted = (upTo: number) => received.filter((r) => r < upTo).length;
  if (ir.result !== "error") {
    const short: string | undefined = replayEnd(ir, out.length, lastAt, ofTrace, trace.steps.length);
    if (short) return { verdict: "refused", replayed: counted(ir.steps.length - 1), injected, message: short, networkDups };
    if (dropped) return { verdict: "dropped", replayed: counted(out.length), injected, message: dropped, networkDups };
    return { verdict: "accepted", replayed: counted(out.length), injected, networkDups };
  }
  const at = Number(/^step (\d+)/.exec(ir.message)?.[1] ?? out.length + 1) - 1;
  const failed = out[at]?.act.type;
  if ((failed === "dup" || failed === "resend") && /is not enabled/.test(ir.message)) return { verdict: "budget", replayed: counted(at), injected, message: ir.message, networkDups };
  return { verdict: "refused", replayed: counted(at), injected, message: ir.message, networkDups };
}

/** the component's part of a state: its variables, its place in each protocol and in each conversation it takes part in,
 *  its timers and clocks, and the properties' monitors */
const componentOf = (sem: Semantics, s: State): string => JSON.stringify([s.v, sem.kind.map((k, i) => (k === "plain" ? s.mv[i] : null)),
  (s.cv ?? []).map((cs) => cs.filter((c) => c.o === 1).map((c) => JSON.stringify([c.k, c.mv, c.te ?? null])).sort()), s.mon, s.goal, s.ik, s.now, s.tm, s.tc, s.dk, s.tl, s.px, s.uk]);

/**
 * Lemma S of docs/design/durable-proof.md (4.7): σ, the trace without its faults, run beside the trace. What changes nothing of the component is
 * left out (a send, a receipt, a loss, a copy, and a delivery rejected, replayed or discarded); each message that the
 * component takes, or refuses past `max`, is sent right before its delivery; and the peers take each output at once. `new`
 * gives in σ the name that it gave in the trace. Null: σ is a run of the model with the same events and outcomes, and with
 * the same component part after each step. Else what differs, or why the lemma says nothing of the trace.
 */
export function faultFree(pair: Pair, steps: Trace["steps"]): string | null {
  if (pair.service.broker && Object.keys(pair.service.broker).length) return "a port with a broker";
  const A = semantics(pair, undefined, true), B = semantics(pair, undefined, true), a0 = A.initial(), b0 = B.initial();
  if (a0.k !== "ok" || b0.k !== "ok") return "the component has no first state";
  const names: Value[] = [], fresh = A.freshValue.bind(A), own = B.freshValue.bind(B);
  A.freshValue = (...x) => { const v = fresh(...x); names.push(v); return v; };
  B.freshValue = (...x) => names.shift() ?? own(...x);
  const said = (r: StepResult) => (r.k === "ok" ? `${r.outcome ?? "ok"} ${JSON.stringify(r.events)}`
    : r.k === "violation" ? `${r.kind} ${r.property ?? ""} ${r.message ?? ""} ${JSON.stringify(r.events)}` : r.k);
  let s = a0.state, t = b0.state;
  for (const [k, { act: a, externals }] of steps.entries()) {
    const at = `step ${k + 1} (${a.type}${a.port !== undefined ? ` ${a.port}` : ""})`, i = A.ports.findIndex((p) => p.name === a.port);
    const m = a.type === "deliver" ? queueOf(A, s, i, a, "ci")[a.index ?? 0] : undefined;
    names.length = 0;
    const r = A.step(s, a, externals);
    if (["env_send", "env_receive", "lose", "dup", "resend"].includes(a.type) || (r.k === "ok" && ["rejected", "replayed", "discarded"].includes(r.outcome ?? ""))) {
      if (r.k !== "ok") return `${at}: ${said(r)}`;
      s = r.state;
      if (componentOf(A, s) !== componentOf(B, t)) return `${at}: it changes the component, and the run without faults has no such step`;
      continue;
    }
    if (r.k === "violation" && r.kind === "queue_full") return `${at}: refused for queue_full, which the copies in a queue may cause`;
    try {
      if (m) {
        const x = B.step(t, { type: "env_send", port: a.port, ...("key" in a && a.key !== undefined ? { key: a.key } : {}), msg: m.m, values: m.a } as Action, []);
        if (x.k !== "ok") return `${at}: the run without faults cannot send the message: ${said(x)}`;
        t = x.state;
      }
      const { index: _, ...b } = a as Action & { index?: number };
      const y = B.step(t, b as Action, externals);
      if (said(y) !== said(r)) return `${at}: ${said(r)}, and without faults ${said(y)}`;
      // (only a violation ends a trace: any other result is a step that neither run made)
      if (r.k !== "ok" || y.k !== "ok") return r.k !== "violation" ? `${at}: ${said(r)}, so neither run makes the step` : k === steps.length - 1 ? null : `${at}: ${said(r)}, and the trace goes on`;
      s = r.state;
      t = y.state;
      for (const [j, p] of B.ports.entries()) for (;;) {
        const c = B.kind[j] === "plain" ? undefined : t.cv![j].find((x) => x.co.length);
        if (B.kind[j] === "plain" ? !t.co[j].length : !c) break;
        const x = B.step(t, { type: "env_receive", port: p.name, ...(B.kind[j] === "keyed" ? { key: c!.k } : {}) } as Action, []);
        if (x.k !== "ok" || x.outcome !== "received") return `${at}: the peer of '${p.name}' does not take the component's message: ${said(x)}`;
        t = x.state;
      }
    } catch (e) { return `${at}: the run without faults: ${(e as Error).message}`; }
    if (componentOf(A, s) !== componentOf(B, t)) return `${at}: the component differs from the one without faults`;
  }
  return null;
}
