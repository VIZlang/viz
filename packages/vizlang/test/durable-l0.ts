// G7 of docs/design/durable-proof.md, the bounded check of lemma L0 (docs/design/durable-l0.md): the thin runtime
// refines the model. For each example and each conformance case, the reference explorer's runs (the shortest run to
// each coverage target, test/conformance/harness.ts `traces`, over the step function with the checker's options) are
// played on the model and on the runtime with the module `viz gen` writes, side by side. The runtime sees only what
// it sees in production: a delivery when the model delivers (the late send of durable-l0.md, section 3), the
// settlement of a message when the peer takes it or the network loses it, the clock and the counters, and the firing
// of its timers and timeouts with the generations it scheduled. After every step the runtime's instance, through the
// abstraction alpha of durable-l0.md (section 4), must equal the component part of the model's state, strictly
// (-0 is not 0): the variables, the protocol states, the conversations, the messages from the component, the `dedup`
// records the model keeps, the monitors and goals, and the parts of time. A step the model refuses must be refused by
// the runtime with the same violation, its instance unchanged; the outcome and events of every delivery must agree.
//
// The renamings of durable-l0.md (lemma R) are fixed to the identity here: the runtime's `new` gives the values the
// model's gives, the instance key is the model's, the instants and counters start where the model's do, and the
// `dedup` ids are matched by the delivery that numbered them. An external predicate answers both sides from one
// script: each call of the runtime must be the model's call of the same step, in order, with the same external and
// arguments; a pure one is answered alike for alike arguments (the condition C2 of durable-l0.md).
//
// With `--findings`, it runs instead the reproductions of the findings of durable-l0.md (section 7), the divergences
// of the runtime from the model that the runs above cannot show (they come from an environment that only the runtime
// sees), and says of each whether it is still present. That mode reports; it fails only on an error of its own.
//
//   tsx test/durable-l0.ts [--max-states N] [--viz-run] [filter]
//   tsx test/durable-l0.ts --findings
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DslComponent } from "../src/check/impl.js";
import { absStart, datesOf } from "../src/lang/dates.js";
import { Value } from "../src/lang/typecheck.js";
import { Action, Conv, Ded, Msg, Semantics, State, StepResult } from "../src/run/step.js";
import { Delivery, Outbound, Runtime } from "../src/runtime/index.js";
import { Pair, VirtualTime, dateBase, eventName, load, loadGenerated, semantics, strictEqual, strictText, traces, type Trace } from "../../../test/conformance/harness.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const argv = process.argv.slice(2);
const maxAt = argv.indexOf("--max-states");
const MAX_STATES = maxAt >= 0 ? Number(argv[maxAt + 1]) : 20_000;
/** `--viz-run`: the model is `viz run`'s step function (it keeps every memo entry of the pure externals) instead of
 *  the checker's (which forgets an entry once its opaque arguments leave the state) */
const VIZ_RUN = argv.includes("--viz-run");
const filter = argv.filter((a, k) => !a.startsWith("--") && (maxAt < 0 || k !== maxAt + 1))[0];

/** The runtime's instance, as `Runtime` keeps it (private there: read, never written, by this test). */
interface Inst { state: State; inflight: Map<string, string[]>; seen: Map<string, number>[] }
const instOf = (rt: Runtime, entity: string): Inst | undefined => (rt as unknown as { instances: Map<string, Inst> }).instances.get(entity);

/** A message on the network the test plays: its id, values, and whether it is a copy; from the component, `env` marks
 *  a copy the network made (rule 7), which the runtime never holds. */
interface Flying { m: string; a: Value[]; id: string; d?: 1; key?: Value; env?: true }

/** One message of a queue as alpha compares it: its name and values (a copy flag and a model id are the network's). */
const msgOf = (m: Msg) => ({ m: m.m, a: m.a });

/** Plays one trace; returns the first difference, or null; counts the comparisons made. */
async function play(pair: Pair, sem: Semantics, made: Value[], tr: Trace, mk: (o: ConstructorParameters<typeof Runtime>[1]) => Runtime, entity: string, stats: { compared: number; calls: number }): Promise<string | null> {
  const ports = sem.ports;
  const vt = new VirtualTime();
  const base = dateBase(pair.component.clocks);
  vt.now = base;
  const pure = new Set(pair.service.pure ?? []);
  // one script of external results for both sides: the model's calls take them in order; the runtime's impure calls
  // must be the model's same calls, in the same order, with the same external and arguments, and get the model's
  // results; a pure one gets the result first given for its arguments
  const known = new Map<string, boolean>();
  let script: boolean[] = [], given: { name: string; args: string; result: boolean }[] = [];
  // the first call of the runtime that is not the model's, in the step being played
  let callDiff: string | null = null;
  const modelAnswer = (name: string, args: Value[]): boolean => {
    const k = JSON.stringify([name, args]);
    if (pure.has(name) && known.has(k)) return known.get(k)!;
    if (!script.length) throw new Error(`the model called '${name}' beyond the trace's results`);
    const v = script.shift()!;
    if (pure.has(name)) known.set(k, v); else given.push({ name, args: strictText(args), result: v });
    return v;
  };
  const externals: Record<string, (...a: Value[]) => boolean> = {};
  for (const name of pair.service.externals.keys()) {
    externals[name] = (...a: Value[]) => {
      const k = JSON.stringify([name, a]);
      if (pure.has(name)) {
        if (!known.has(k)) { callDiff ??= `the runtime called the pure '${name}' with ${strictText(a)}, which the model never answered`; return false; }
        stats.calls++;
        return known.get(k)!;
      }
      const c = given.shift();
      stats.calls++;
      if (!c) { callDiff ??= `the runtime called '${name}' with ${strictText(a)}, more often than the model`; return false; }
      if (c.name !== name || c.args !== strictText(a)) callDiff ??= `the runtime called '${name}' with ${strictText(a)} where the model called '${c.name}' with ${c.args}`;
      return c.result;
    };
  }
  // the runtime's `new`: the values the model's `new` gave in the same step, in order (lemma R)
  let fresh: Value[] = [];
  const sent: Outbound[] = [];
  const rt = mk({ externals, output: (o) => { sent.push(o); }, ...vt.options, counters: Object.fromEntries(sem.lines.map((l) => [l.name, () => vt.line.get(l.name) ?? 0])),
    instanceKey: () => "#1", fresh: () => { if (!fresh.length) throw new Error("the runtime made a value with `new` that the model did not"); return fresh.shift() as string; } });

  const slot = (i: number, key: Value | undefined) => (sem.kind[i] === "keyed" ? `${i}|${JSON.stringify(key)}` : `${i}|`);
  const toComp = new Map<string, Flying[]>(), fromComp = new Map<string, Flying[]>();
  const last = new Map<string, Flying>(), delivered = new Map<string, Flying>();
  const q = (m: Map<string, Flying[]>, k: string) => { if (!m.has(k)) m.set(k, []); return m.get(k)!; };
  const exch = ports.map((): Value | undefined => undefined);
  // the `dedup` ids: the runtime's number of a message, by port, to the model's id of the same message
  const ids = ports.map(() => new Map<number, number>());
  let peer = 0;
  // whether a step of the instance has read the counters yet, and the moves back the model made before that
  let read = false;
  // whether the runtime has read the counters since the model last moved one (it reads them at its next step)
  let linesRead = true;
  const preBack = new Map<string, number>();
  const counter = new Map<string, number>();
  const take = () => {
    for (const o of sent.splice(0)) {
      const i = ports.findIndex((p) => p.name === o.port);
      if (sem.kind[i] === "exchange" && !ports[i].provided) exch[i] = o.key;
      q(fromComp, slot(i, sem.kind[i] === "keyed" ? o.key : undefined)).push({ m: o.msg, a: datesOf(ports[i].contract.messages.get(o.msg)!.fields, o.values, "in") as Value[], id: o.id });
    }
  };
  const deadLetters = (events: { port: string; dir: string; msg: string; key?: Value }[]) => {
    for (const e of events) {
      if (e.dir !== "~" || e.msg !== "DeadLetter") continue;
      const j = ports.findIndex((p) => p.name === e.port);
      const ds = slot(j, e.key);
      delivered.delete(ds);
      const qu = toComp.get(ds);
      if (qu) toComp.set(ds, qu.filter((x) => !x.d));
    }
  };

  /** alpha: the component part of the model state that the runtime's instance stands for (durable-l0.md, 4.1). */
  const alphaDiff = (s: State): string | null => {
    stats.compared++;
    const inst = instOf(rt, entity);
    const r: State = inst ? inst.state : (sem.initial(sem.opts.per ? { key: "#1" } : {}) as { state: State }).state;
    const shift = (t: number | null | undefined) => (t === null || t === undefined ? t : t - base);
    const diff = (what: string, a: unknown, b: unknown) => (strictEqual(a, b) ? null : `${what}: runtime ${strictText(a)}, model ${strictText(b)}`);
    // the variables (an instant held in one, or in a map entry, is the runtime's clock: from the trace's start)
    const timeVars = new Set(pair.component.vars.filter((v) => v.type.k === "time").map((v) => v.name));
    const entryTimes = new Map(pair.component.vars.flatMap((v) => (v.type.k === "map" ? [[v.name, [...v.type.fields.filter((f) => f.type.k === "time").map((f) => f.name), ...(v.type.timers ?? [])]] as const] : [])));
    const vars = Object.fromEntries(Object.entries(r.v).map(([n, x]) => [n, timeVars.has(n) && typeof x === "number" ? shift(x)
      : entryTimes.has(n) ? (x as unknown as [Value, Record<string, Value>][]).map(([k, rec]) => [k, Object.fromEntries(Object.entries(rec).map(([f, y]) => [f, entryTimes.get(n)!.includes(f) && typeof y === "number" ? shift(y) : y]))])
      : x]));
    let d = diff("variables", vars, s.v) ?? diff("monitors", r.mon, s.mon) ?? diff("goals", r.goal, s.goal) ?? diff("instance key", r.ik, s.ik);
    if (d) return d;
    // the messages from the component, the network's copies left out
    const coOf = (rq: Msg[], mq: Msg[], sl: string): string | null => {
      const fl = fromComp.get(sl) ?? [];
      if (fl.length !== mq.length) return `the test's network holds ${fl.length} message(s) from the component on ${sl}, the model ${mq.length}`;
      return diff(`messages from the component on ${sl}`, rq.map(msgOf), mq.filter((_m, k) => !fl[k].env).map(msgOf));
    };
    for (let i = 0; i < ports.length; i++) {
      if (sem.kind[i] === "plain") {
        d = diff(`protocol state of ${ports[i].name}`, r.mv[i], s.mv[i]) ?? coOf(r.co[i], s.co[i], slot(i, undefined));
        if (d) return d;
        continue;
      }
      // the conversations: the model's entries that hold something of the component (alpha drops the others), by key
      const fl = (c: Conv) => fromComp.get(slot(i, c.k)) ?? [];
      const mine = (c: Conv) => c.o === 1 || c.co.some((_m, k) => !fl(c)[k]?.env);
      const want = s.cv![i].filter(mine), got = r.cv![i];
      const keyOf = (c: Conv) => JSON.stringify(c.k);
      if (diff(`conversations of ${ports[i].name}`, got.map(keyOf).sort(), want.map(keyOf).sort())) return `conversations of ${ports[i].name}: runtime ${got.map(keyOf).join(",")}, model ${want.map(keyOf).join(",")}`;
      for (const c of want) {
        const g = got.find((x) => keyOf(x) === keyOf(c))!;
        const part = (x: Conv) => ({ o: x.o, mv: x.mv, te: shift(x.te), rd: x.rd ? msgOf(x.rd) : undefined, nk: x.nk });
        d = diff(`conversation ${ports[i].name}[${keyOf(c)}]`, part(g), { ...part(c), te: c.te }) ?? coOf(g.co, c.co, slot(i, c.k));
        if (d) return d;
      }
    }
    // the `dedup` records the model keeps: each one the runtime's, by port, key, id (renamed) and replies
    for (const m of s.dd ?? []) {
      const ok = (r.dd ?? []).some((x: Ded) => x.p === m.p && strictEqual(x.k, m.k) && ids[x.p].get(x.id) === m.id && strictEqual(x.r.map(msgOf), m.r.map(msgOf)));
      if (!ok) return `the model's dedup record ${strictText(m)} has no runtime record (runtime: ${strictText(r.dd)})`;
    }
    // the memo of the pure externals: where both keep an entry, the same result (C-pure)
    for (const m of s.px ?? []) {
      const x = (r.px ?? []).find((y) => y.n === m.n && strictEqual(y.a, m.a));
      if (x && x.r !== m.r) return `memo ${m.n}${strictText(m.a)}: runtime ${x.r}, model ${m.r}`;
    }
    if (sem.timed) {
      // a timer at a date (F5b): the runtime arms it at the first instant of its unit (`epoch`), the model waits for
      // the unit's boundary (`ta`)
      const tm = s.tm!.map((h, k) => {
        const w = s.dk?.ta[k];
        return w ? absStart(sem.dclocks[w.c]) + w.d * sem.dclocks[w.c].g - base : h;
      });
      d = diff("now", shift(r.now), s.now) ?? diff("timers", r.tm!.map(shift), tm) ?? diff("timed monitors", r.tc!.map((x) => x.map(shift)), s.tc)
        ?? (s.dk ? diff("date clocks", { t: r.dk!.t, h: r.dk!.h.map(shift) }, { t: s.dk.t, h: s.dk.h }) : null);
      if (d) return d;
    }
    if (s.tl && linesRead) { d = diff("timelines", { h: r.tl!.h, r: r.tl!.r }, { h: s.tl.h, r: s.tl.r.map((x, k) => x + (preBack.get(sem.lines[k].name) ?? 0)) }); if (d) return d; }
    return null;
  };
  const show = (a: Action) => JSON.stringify(a);

  let s = (sem.initial(sem.opts.per ? { key: "#1" } : {}) as { state: State }).state;
  for (let k = 0; k < tr.steps.length; k++) {
    const { act, externals: ext } = tr.steps[k];
    const i = act.port !== undefined ? ports.findIndex((p) => p.name === act.port) : -1;
    const sl = slot(i, act.key);
    // the model's step, with the script of results and its `new` values recorded
    script = [...ext]; given = []; callDiff = null; made.length = 0;
    const before = s;
    const head = act.type === "deliver" ? (sem.kind[i] === "plain" ? s.ci[i] : s.cv![i][sem.convIndex(s, i, sem.kind[i] === "inst" ? s.ik : act.key)]?.ci ?? [])[act.index ?? 0] : undefined;
    const r: StepResult = sem.step(s, act, modelAnswer);
    if (r.k !== "ok" && r.k !== "violation") return `step ${k + 1} (${show(act)}): the model gives ${r.k}`;
    fresh = [...made];
    let got: Delivery | { late: string[] } | null = null;
    const where = `step ${k + 1} (${show(act)})`;
    try {
      switch (act.type) {
        case "env_send": {
          const f: Flying = { m: act.msg, a: act.values, id: `peer:${++peer}`, ...(sem.kind[i] === "exchange" && !ports[i].provided && exch[i] !== undefined ? { key: exch[i] } : {}) };
          q(toComp, sl).push(f);
          if (ports[i].provided) last.set(sl, f);
          break;
        }
        case "dup": if (act.queue === "to_component") q(toComp, sl).push({ ...q(toComp, sl)[act.index], d: 1 }); else q(fromComp, sl).push({ ...q(fromComp, sl)[act.index], d: 1, env: true }); break;
        case "resend": q(toComp, sl).push({ ...last.get(sl)!, d: 1 }); break;
        case "redeliver": q(toComp, sl).push({ ...delivered.get(sl)!, d: 1 }); break;
        case "lose": {
          const [f] = (act.queue === "to_component" ? q(toComp, sl) : q(fromComp, sl)).splice(act.index, 1);
          if (act.queue === "from_component" && !f.env) rt.settle(entity, act.port, f.id);
          break;
        }
        case "env_receive": {
          const [f] = q(fromComp, sl).splice(act.index ?? 0, 1);
          if (!f.env) rt.settle(entity, act.port, f.id);
          break;
        }
        case "deliver": {
          const f = q(toComp, sl).splice(act.index ?? 0, 1)[0];
          const fields = ports[i].contract.messages.get(f.m)!.fields;
          let t = 0, l = 0;
          const values = fields.map((x, j) => {
            if (x.type.k === "timeline") return (counter.get(x.type.name) ?? 0) + (act.lines?.[l++] ?? x.type.win!.lo);
            if (x.type.k !== "time") return f.a[j];
            const off = act.late ? x.type.hi! + 1 : act.times?.[t] ?? x.type.lo!;
            t++;
            return vt.now + off;
          });
          const key = sem.kind[i] === "keyed" ? act.key : f.key;
          got = rt.receive(entity, act.port, f.m, datesOf(fields, values, "out") as Value[], { id: f.id, ...(typeof key === "string" ? { key } : {}) });
          // the runtime's number of this id, matched with the model's id of the message it took (lemma R)
          const inst = instOf(rt, entity);
          if (ports[i].dedup && head?.id !== undefined && inst?.seen[i].has(f.id)) ids[i].set(inst.seen[i].get(f.id)!, head.id);
          if (got.outcome === "received") delivered.set(sl, f);
          break;
        }
        case "advance": vt.now += act.ms; got = { late: rt.tick(entity).late }; break;
        case "timer": got = rt.fire(entity, act.timer, vt.timerGen(entity, act.timer, act.key), act.key); break;
        case "timeout": {
          // the conversation closes on the component's side, and what is in flight on it goes (not if it is refused)
          got = rt.timeout(entity, act.port, act.msg, vt.timeoutGen(entity, act.port, act.msg, act.key), sem.kind[i] === "keyed" ? act.key : undefined);
          if (r.k === "ok") { toComp.delete(sl); fromComp.delete(sl); }
          break;
        }
        case "move":
          counter.set(act.line, (counter.get(act.line) ?? 0) + act.delta); vt.line.set(act.line, counter.get(act.line)!);
          // before the instance's first step the runtime takes its first reading as its start, not as a move
          // (lemma R, the timeline's origin): a move back there spends the model's budget only
          linesRead = false;
          if (!read && act.delta < 0) preBack.set(act.line, (preBack.get(act.line) ?? 0) + 1);
          break;
        case "begin": case "tick": break;
      }
    } catch (e) { return `${where}: the runtime threw ${(e as Error).message}`; }
    if (act.type === "deliver" || act.type === "timer" || act.type === "timeout") read = linesRead = true;
    if (callDiff) return `${where}: ${callDiff}`;
    if (given.length || fresh.length) return `${where}: the runtime took fewer external results or new values than the model`;
    if (got && "outcome" in got) {
      take();
      deadLetters(got.events);
      if (r.k === "violation") {
        const w = `${r.kind}${r.property ? " " + r.property : ""}`;
        const g = got.violation ? `${got.violation.kind}${got.violation.property ? " " + got.violation.property : ""}` : `the outcome ${got.outcome}`;
        if (g !== w) return `${where}: the model refuses the step (${w}), the runtime gives ${g}`;
        if (sent.length) return `${where}: the runtime sent messages for a refused step`;
        // a refused step changes nothing of the instance: alpha is the model's state before the step
        const dr = alphaDiff(before);
        return dr && `${where}: after the refusal, ${dr}`;
      }
      if (got.outcome === "violation") return `${where}: the runtime refuses the step (${got.violation?.kind}), the model takes it`;
      const outcome = r.outcome ?? "received";
      if (got.outcome !== outcome) return `${where}: the runtime's outcome is ${got.outcome}, the model's ${outcome}`;
      const ev = (xs: { port: string; dir: string; msg: string; key?: Value; values: Value[] }[]) => xs.map((e) => `${eventName(e)}${strictText(e.values)}`);
      const gotEvents = got.events.map((e) => ({ ...e, values: datesOf(sem.service.portByName.get(e.port)?.contract.messages.get(e.msg)?.fields ?? [], e.values, "in") as Value[] }));
      if (!strictEqual(ev(gotEvents), ev(r.events))) return `${where}: events ${ev(gotEvents).join(" ")}, the model's ${ev(r.events).join(" ")}`;
    } else if (got && "late" in got) {
      const w = r.k === "violation" ? `property ${r.property}` : null;
      const g = got.late.length ? `property ${got.late[0]}` : null;
      if (g !== w) return `${where}: time passes; the model ${w ?? "takes it"}, the runtime ${g ?? "reports nothing"}`;
      if (r.k === "violation") return null;
    }
    if (r.k === "violation") return null; // a refusal of an environment's action ends the run in the model as well
    s = r.state;
    // alpha is compared after every action the runtime sees; a move of a timeline is read at the next step
    if (act.type !== "move" && act.type !== "begin" && act.type !== "tick" && act.type !== "env_send" && act.type !== "dup" && act.type !== "resend" && act.type !== "redeliver" && !(act.type === "lose" && act.queue === "to_component")) {
      const d = alphaDiff(s);
      if (d) return `${where}: ${d}`;
    }
  }
  return null;
}

/** The pairs: each component of each example, and each conformance case. */
function pairs(): { name: string; svc: string; comp: string }[] {
  const out: { name: string; svc: string; comp: string }[] = [];
  const ex = path.join(ROOT, "examples");
  for (const d of fs.readdirSync(ex).sort()) {
    const dir = path.join(ex, d);
    if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
    for (const f of fs.readdirSync(dir).sort()) if (f.endsWith(".viz") && f !== "service.viz") out.push({ name: `examples/${d}/${f}`, svc: path.join(dir, "service.viz"), comp: path.join(dir, f) });
  }
  const cases = path.join(ROOT, "test", "conformance", "cases");
  for (const d of fs.readdirSync(cases).sort()) out.push({ name: `test/conformance/cases/${d}`, svc: path.join(cases, d, "service.viz"), comp: path.join(cases, d, "component.viz") });
  return out;
}

/** The model of a pair, stepped by hand: the step function with the checker's options. */
function modelOf(pair: Pair) {
  const sem = semantics(pair);
  let s = (sem.initial(sem.opts.per ? { key: "#1" } : {}) as { state: State }).state;
  return {
    get s() { return s; },
    /** a step that must be enabled and not refused */
    st(a: Action, ext: boolean[] = []): Extract<StepResult, { k: "ok" }> { const r = sem.step(s, a, ext); if (r.k !== "ok") throw new Error(`the model: ${JSON.stringify(r)}`); s = r.state; return r; },
    /** whether `a` is enabled (the step function throws on one that is not) */
    enabled(a: Action): boolean { try { sem.step(s, a, []); return true; } catch { return false; } },
  };
}
const evText = (es: { dir: string; msg: string; key?: Value }[]) => es.map((e) => `${e.key ?? ""}${e.dir}${e.msg}`).join(" ");

/** The reproductions of durable-l0.md, section 7. Each returns what it saw and whether the finding is present. */
async function findings(tmp: string): Promise<{ id: string; present: boolean; saw: string }[]> {
  const out: { id: string; present: boolean; saw: string }[] = [];
  // L0-F1: settlement lag. The broker takes the worker's Nack and redelivers before the runtime settles the Nack.
  {
    const ex = path.join(ROOT, "examples", "queue-worker");
    const pair = load(fs.readFileSync(path.join(ex, "service.viz"), "utf8"), fs.readFileSync(path.join(ex, "component.viz"), "utf8"));
    const g = await loadGenerated(pair, tmp, "f1");
    const rt = new Runtime(g, { externals: { run: () => false }, output: () => {} });
    const d1 = rt.receive("e", "jobs", "Job", ["#b"], { key: "#k1", id: "j1" });
    const d2 = rt.receive("e", "jobs", "Job", ["#b"], { key: "#k1", id: "j1" });
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "jobs", key: "#k1", msg: "Job", values: ["#b"] });
    m.st({ type: "deliver", port: "jobs", key: "#k1" }, [false]);
    const early = m.enabled({ type: "redeliver", port: "jobs", key: "#k1" });
    m.st({ type: "env_receive", port: "jobs", key: "#k1" });
    m.st({ type: "redeliver", port: "jobs", key: "#k1" });
    const r = m.st({ type: "deliver", port: "jobs", key: "#k1" }, [false]);
    out.push({ id: "L0-F1", present: d2.outcome === "violation" && d2.violation?.kind === "queue_full" && r.outcome === "received",
      saw: `runtime: ${d1.outcome} [${evText(d1.events)}], then the redelivery before the Nack settles: ${d2.outcome} ${d2.violation?.kind ?? ""}; model: redeliver with the Nack in flight ${early ? "enabled" : "not enabled"}, after env_receive ${r.outcome} [${evText(r.events)}]` });
  }
  // L0-F1, out of order: the peer takes A then B, in order, but B's settlement is processed before A's. The runtime
  // still holds A, the model (which took A's env_receive as a lazy receipt) does not: the next Go is queue_full.
  {
    const pair = load(`
contract Api {
  message Go
  message A
  message B
  queue 2
  protocol { initial I  I ? Go -> W1  W1 ! A -> W2  W2 ! B -> I }
}
service S { provides api: Api }
`, "component X for S { on api?Go { send api!A  send api!B } }");
    const g = await loadGenerated(pair, tmp, "f1b");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    rt.receive("e", "api", "Go", [], { id: "g1" });
    const [, b] = sent.splice(0);
    rt.settle("e", "api", b.id);
    const held = instOf(rt, "e")!.inflight.get("0|")?.length ?? 0;
    const d = rt.receive("e", "api", "Go", [], { id: "g2" });
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "api", msg: "Go", values: [] });
    m.st({ type: "deliver", port: "api" });
    const bFirst = m.enabled({ type: "env_receive", port: "api", index: 1 });
    m.st({ type: "env_receive", port: "api" });
    m.st({ type: "env_receive", port: "api" });
    m.st({ type: "env_send", port: "api", msg: "Go", values: [] });
    const r = m.st({ type: "deliver", port: "api" });
    out.push({ id: "L0-F1 (out of order)", present: held === 1 && !bFirst && d.outcome === "violation" && d.violation?.kind === "queue_full" && r.outcome === "received",
      saw: `B settled before A: the runtime holds ${held} message(s), then Go: ${d.outcome} ${d.violation?.kind ?? ""}; model: B taken before A ${bFirst ? "enabled" : "not enabled"}, A then B taken, then Go: ${r.outcome} [${evText(r.events)}]` });
  }
  // L0-F2: the HTTP adapter's sends of one queue are concurrent and retried apart: the peer takes them out of order.
  {
    const pair = load(`
contract Api {
  message Go
  message A
  message B
  queue 2
  protocol { initial I  I ? Go -> W1  W1 ! A -> W2  W2 ! B -> I }
}
service S { provides api: Api }
`, "component X for S { on api?Go { send api!A  send api!B } }");
    const g = await loadGenerated(pair, tmp, "f2");
    const { serveHttp } = await import("../src/runtime/http.js");
    const http = await import("node:http");
    const took: string[] = [];
    let failedA = false;
    const client = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (req.url!.endsWith("/A") && !failedA) { failedA = true; res.writeHead(503).end("{}"); return; }
        took.push(req.url!.slice(req.url!.lastIndexOf("/") + 1));
        res.writeHead(200).end("{}");
      });
    });
    await new Promise<void>((ok) => client.listen(0, "127.0.0.1", ok));
    const h = await serveHttp(g, {}, { peers: { api: `http://127.0.0.1:${(client.address() as { port: number }).port}` }, retryDelay: 50 });
    try {
      await fetch(`${h.url}/v0/e/api/Go`, { method: "POST", headers: { "content-type": "application/json", "message-id": "g1", "idempotency-key": "g1" }, body: "{}" });
      await h.idle();
    } finally { await h.close(); client.close(); }
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "api", msg: "Go", values: [] });
    m.st({ type: "deliver", port: "api" });
    const bFirst = m.enabled({ type: "env_receive", port: "api", index: 1 });
    out.push({ id: "L0-F2", present: took.join(",") === "B,A" && !bFirst, saw: `the client took ${took.join(", ")} (the first try of A answered 503); model: B before A ${bFirst ? "enabled" : "not enabled"}` });
  }
  // L0-F3: an opening while max + 1 conversation entries exist (one closed, its reply in flight) is refused, visibly.
  {
    const pair = load(`
type K = opaque
contract C {
  key k: K
  message Req(now: bool)
  message Resp
  queue 1
  protocol { initial I  I ? Req -> W  W ! Resp -> D }
}
service S { provides p: C max 1 }
`, "component X for S { on p[k]?Req(now) { if now { send p[k]!Resp } } }");
    const g = await loadGenerated(pair, tmp, "f3");
    const rt = new Runtime(g, { output: () => {} });
    const ds = [rt.receive("e", "p", "Req", [true], { key: "#k1", id: "a" }), rt.receive("e", "p", "Req", [false], { key: "#k2", id: "b" }), rt.receive("e", "p", "Req", [true], { key: "#k3", id: "c" })];
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "p", key: "#k1", msg: "Req", values: [true] });
    m.st({ type: "deliver", port: "p", key: "#k1" });
    m.st({ type: "env_send", port: "p", key: "#k2", msg: "Req", values: [false] });
    m.st({ type: "deliver", port: "p", key: "#k2" });
    const open = m.enabled({ type: "env_send", port: "p", key: "#k3", msg: "Req", values: [true] });
    out.push({ id: "L0-F3", present: ds[2].outcome === "refused" && !open, saw: `runtime: ${ds.map((d) => `${d.outcome} [${evText(d.events)}]`).join(" | ")}; model with #k1's Resp in flight: the opening of #k3 ${open ? "enabled" : "not enabled"}` });
  }
  // L0-F4: more than 64 live dedup records on one port: a copy of a client's last message runs its handler again.
  {
    const pair = load(`
type K = opaque
contract C {
  key k: K
  message Req
  message Ok
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I }
}
service S { provides p: C max 70 dedup  faults { dup 1 on p } }
`, "component X for S { var n: int[0..100] = 0  on p[k]?Req { if n < 100 { n = n + 1 }  send p[k]!Ok } }");
    const g = await loadGenerated(pair, tmp, "f4");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    const m = modelOf(pair);
    for (let k = 1; k <= 65; k++) {
      rt.receive("e", "p", "Req", [], { key: `#k${k}`, id: `r${k}` });
      for (const o of sent.splice(0)) rt.settle("e", o.port, o.id);
      m.st({ type: "env_send", port: "p", key: `#k${k}`, msg: "Req", values: [] });
      m.st({ type: "deliver", port: "p", key: `#k${k}` });
      m.st({ type: "env_receive", port: "p", key: `#k${k}` });
    }
    const d = rt.receive("e", "p", "Req", [], { key: "#k1", id: "r1" });
    m.st({ type: "resend", port: "p", key: "#k1" });
    const r = m.st({ type: "deliver", port: "p", key: "#k1" });
    out.push({ id: "L0-F4", present: d.outcome === "received" && r.outcome === "replayed", saw: `65 conversations, then the client's copy on #k1: runtime ${d.outcome} [${evText(d.events)}] n = ${rt.snapshot("e").variables.n}; model ${r.outcome} [${evText(r.events)}] n = ${m.s.v.n}` });
  }
  // L0-F4, two keys: 64 live records is not enough. One request on #a, then 64 on #b: the model keeps two records
  // (#a's and #b's last), the runtime its port's 64 newest, which leave #a's out; #a's copy runs the handler again.
  {
    const pair = load(`
type K = opaque
contract C {
  key k: K
  message Req
  message Ok
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I }
}
service S { provides p: C max 2 dedup  faults { dup 1 on p } }
`, "component X for S { var n: int[0..100] = 0  on p[k]?Req { if n < 100 { n = n + 1 }  send p[k]!Ok } }");
    const g = await loadGenerated(pair, tmp, "f4b");
    const sent: Outbound[] = [];
    const rt = new Runtime(g, { output: (o) => { sent.push(o); } });
    const m = modelOf(pair);
    const one = (key: string, id: string) => {
      rt.receive("e", "p", "Req", [], { key, id });
      for (const o of sent.splice(0)) rt.settle("e", o.port, o.id);
      m.st({ type: "env_send", port: "p", key, msg: "Req", values: [] });
      m.st({ type: "deliver", port: "p", key });
      m.st({ type: "env_receive", port: "p", key });
    };
    one("#a", "a1");
    for (let k = 1; k <= 64; k++) one("#b", `b${k}`);
    const kept = m.s.dd?.length ?? 0;
    const d = rt.receive("e", "p", "Req", [], { key: "#a", id: "a1" });
    m.st({ type: "resend", port: "p", key: "#a" });
    const r = m.st({ type: "deliver", port: "p", key: "#a" });
    out.push({ id: "L0-F4 (two keys)", present: kept <= 64 && d.outcome === "received" && r.outcome === "replayed",
      saw: `the model keeps ${kept} record(s); #a's copy: runtime ${d.outcome} [${evText(d.events)}] n = ${rt.snapshot("e").variables.n}; model ${r.outcome} [${evText(r.events)}] n = ${m.s.v.n}` });
  }
  // L0-F5: the memo of a pure external is kept by the component's part of the state only.
  {
    const pair = load(`
type V = opaque
contract C {
  message Req(v: V)
  message Yes
  message No
  queue 1
  protocol { initial I  I ? Req -> W  W ! Yes -> I  W ! No -> I }
}
service S { provides p: C  external pure ok(v: V): bool }
`, "component X for S { on p?Req(v) { if ok(v) { send p!Yes } else { send p!No } } }");
    const g = await loadGenerated(pair, tmp, "f5");
    let calls = 0;
    const sent: Outbound[] = [];
    // an adapter that keeps its promise within a step (checkPure asks twice) and breaks it across steps
    const rt = new Runtime(g, { output: (o) => { sent.push(o); }, externals: { ok: () => ++calls <= 2 }, checkPure: true });
    const d1 = rt.receive("e", "p", "Req", ["#a"], { id: "x1" });
    for (const o of sent.splice(0)) rt.settle("e", o.port, o.id);
    const memo = instOf(rt, "e")!.state.px;
    const d2 = rt.receive("e", "p", "Req", ["#a"], { id: "x2" });
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "p", msg: "Req", values: ["#a"] });
    m.st({ type: "deliver", port: "p" }, [true]);
    m.st({ type: "env_receive", port: "p" });
    const kept = JSON.stringify(m.s.px);
    m.st({ type: "env_send", port: "p", msg: "Req", values: ["#a"] });
    const r = m.st({ type: "deliver", port: "p" }, [false]);
    out.push({ id: "L0-F5", present: !memo?.length && evText(d2.events).includes("No") && evText(r.events).includes("Yes"),
      saw: `runtime: [${evText(d1.events)}] then [${evText(d2.events)}], its memo between the steps ${JSON.stringify(memo)}; model: memo ${kept}, then [${evText(r.events)}]` });
  }
  // L0-F6: a timeline value outside its window is rejected before the step, with a receive event in the delivery.
  {
    const dir = path.join(ROOT, "test", "conformance", "cases", "timeline");
    const pair = load(fs.readFileSync(path.join(dir, "service.viz"), "utf8"), fs.readFileSync(path.join(dir, "component.viz"), "utf8"));
    const g = await loadGenerated(pair, tmp, "f6");
    const rt = new Runtime(g, { output: () => {}, counters: { Height: () => 100 } });
    const w = rt.receive("e", "cli", "Offer", [200, 1], { id: "o1" });
    const p = rt.receive("e", "cli", "Beat", [], { id: "b1" });
    out.push({ id: "L0-F6", present: w.outcome === "rejected" && w.events.length > 0 && p.events.length === 0,
      saw: `outside the window: ${w.outcome} (${w.reason}) events [${evText(w.events)}]; outside the protocol: ${p.outcome} (${p.reason}) events [${evText(p.events)}]` });
  }
  // L0-F7: the runtime checks each counter reading, not its distance from the instance's first reading (eta): two
  // safe readings whose difference is beyond 2^53 are no breach, while the model cannot move its counter that far.
  {
    const dir = path.join(ROOT, "test", "conformance", "cases", "timeline");
    const pair = load(fs.readFileSync(path.join(dir, "service.viz"), "utf8"), fs.readFileSync(path.join(dir, "component.viz"), "utf8"));
    const g = await loadGenerated(pair, tmp, "f7");
    let h = -Number.MAX_SAFE_INTEGER;
    const breaches: string[] = [];
    const rt = new Runtime(g, { output: () => {}, counters: { Height: () => h }, onBreach: (_e, b) => { breaches.push(...b); } });
    const o = rt.receive("e", "cli", "Offer", [h + 3, 1], { id: "o1" });
    h = Number.MAX_SAFE_INTEGER;
    const b = rt.receive("e", "cli", "Beat", [], { id: "b1" });
    const m = modelOf(pair);
    m.st({ type: "env_send", port: "cli", msg: "Offer", values: [0, 1] });
    m.st({ type: "deliver", port: "cli", lines: [3] } as Action);
    const move = m.enabled({ type: "move", line: "Height", delta: 2 * Number.MAX_SAFE_INTEGER });
    out.push({ id: "L0-F7", present: b.outcome === "received" && !breaches.length && !move,
      saw: `readings -(2^53 - 1) then 2^53 - 1: Offer ${o.outcome}, Beat ${b.outcome} [${evText(b.events)}], breaches ${breaches.length}; model: a move of the counter by ${2 * Number.MAX_SAFE_INTEGER} ${move ? "enabled" : "not enabled"}` });
  }
  return out;
}

if (argv.includes("--findings")) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-l0-"));
  try {
    for (const f of await findings(tmp)) console.log(`  ${f.present ? "present" : "absent "} ${f.id}: ${f.saw}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(0);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-l0-"));
let failures = 0, passes = 0, runs = 0, compared = 0, calls = 0;
try {
  for (const e of pairs()) {
    if (filter && !e.name.includes(filter)) continue;
    const pair = load(fs.readFileSync(e.svc, "utf8"), fs.readFileSync(e.comp, "utf8"));
    const generated = await loadGenerated(pair, tmp, e.name);
    // the model: the step function with the checker's options; its `new` values recorded for the runtime
    const impl = new DslComponent(pair.component, pair.service);
    const made: Value[] = [];
    const watched = Object.create(impl) as DslComponent;
    watched.run = (vars, port, msg, args, choose, ctx) => impl.run(vars, port, msg, args, choose, ctx?.fresh ? { ...ctx, fresh: (t: string) => { const v = ctx.fresh!(t); made.push(v); return v; } } : ctx);
    const sem = VIZ_RUN ? new Semantics(pair.service, watched, { ...semantics(pair, watched).opts, keepMemo: true }) : semantics(pair, watched);
    const t = traces(pair, MAX_STATES);
    const stats = { compared: 0, calls: 0 };
    let bad = 0, first = "";
    let n = 0;
    for (const tr of t.traces) {
      const d = await play(pair, sem, made, tr, (o) => new Runtime(generated, o), `l0-${++n}`, stats);
      if (d) { bad++; first ||= `"${tr.target}": ${d}`; }
    }
    runs += t.traces.length;
    compared += stats.compared;
    calls += stats.calls;
    const ok = bad === 0;
    if (ok) passes++; else failures++;
    console.log(`  ${ok ? "ok  " : "FAIL"} ${e.name}: ${t.traces.length} runs (${t.states} states${t.complete ? "" : ", budget reached"}), alpha compared ${stats.compared} times${stats.calls ? `, ${stats.calls} external calls matched` : ""}${bad ? `; ${bad} differ, first ${first}` : ""}`);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} pairs agree: ${runs} runs, alpha compared ${compared} times, ${calls} external calls matched by name and arguments`);
process.exit(failures ? 1 : 0);

