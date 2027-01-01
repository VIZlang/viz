// Traces for the tests of the trace checker (test/trace-check.ts), written from random runs of the model: each run is made
// action by action by the step function, and what a runtime would write of it is written here, in form 1 of
// docs/design/item2-proof.md 2.2. So a trace comes with the run that it is of, and the checker must accept it. It shares
// nothing with the checker but the types of the entries.
import { createHash } from "node:crypto";
import type { Action, Conv, Event, Msg, Semantics, State } from "../src/run/step.js";
import { isRR, type Value } from "../src/lang/typecheck.js";
import type { TraceAct, TraceEntry, TraceSent, TraceStep } from "../src/trace/form.js";
import { domains, semantics, type Pair } from "../../../test/conformance/harness.js";

/** numbers below n, the same for a seed on every machine */
export function rng(seed: number): (n: number) => number {
  let a = (seed * 7919 + 13) >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}
const canonical = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}` : JSON.stringify(v));
const hash = (v: unknown): string => createHash("sha256").update(canonical(v), "utf8").digest("hex");

/** The entries with their versions and their chain made again: after a test changed them, the trace is whole, and another */
export function chained(entries: readonly TraceEntry[]): TraceEntry[] {
  let h: string | null = null;
  return entries.map((e, k) => {
    const { hstate: _h, ...rest } = { ...e, v: k + 1, c: `c${k + 1}`, hprev: h };
    h = hash(rest);
    return { ...rest, hstate: h };
  });
}
export const HEADER = { "viz-trace": 1, runtime: "in-process", service: "0", component: "0", generated: "0", options: {} };
export const text = (entries: readonly TraceEntry[], header: object = HEADER): string => [header, ...entries].map((x) => `${canonical(x)}\n`).join("");

/** What the component has of a state, as the runtime writes it (3.1) */
export function component(s: State): Record<string, unknown> {
  const { ci: _a, co: _b, ev: _c, last: _d, fb: _e, uk: _f, cv, ...rest } = s;
  return structuredClone({ ...rest, ...(cv ? { cv: cv.map((cs) => cs.filter((c) => c.o === 1).map(({ ci: _g, co: _h, ev: _i, last: _j, rd: _k, nk: _l, gu: _m, ...c }) => c)) } : {}) });
}

/** a message on its way, as a transport knows it; `copy`: the network made it */
interface Tag { id: string; copy?: true }
interface Lane { ci: Tag[]; co: Tag[]; last?: Tag; rd?: Tag; late: Tag[] }
export interface Written { entries: TraceEntry[]; run: { act: Action; externals: boolean[] }[] }
export interface WriteOptions {
  /** the actions of the run */
  steps: number;
  /** a settlement comes as soon as the message left its queue, and not at a later time */
  prompt?: true;
  /** some deliveries are made together, in one commit */
  units?: true;
  /** the actions that may be taken */
  only?: (a: Action) => boolean;
}
type Due = { id: string; how: "taken" | "lost" | "unknown" }[];

/** A random run of `pair`, and its trace. */
export function write(pair: Pair, seed: number, o: WriteOptions): Written {
  const sem: Semantics = semantics(pair, undefined, true), rnd = rng(seed), word = rng(seed * 131 + 7), values = domains(pair), first = sem.initial();
  if (first.k !== "ok") throw new Error("trace-writer: the component has no first state");
  const entries: TraceEntry[] = [], run: Written["run"] = [], recs = new Map<string, string[]>(), names = new Map<string, string>();
  let s = first.state, lanes = new Map<string, Lane>(), n = 0, due: Due = [];
  let unit: { left: number; steps: TraceStep[]; gone: string[]; was: { s: State; lanes: Map<string, Lane>; run: number; due: Due } } | null = null;
  const place = (i: number, key: Value | null | undefined) => (sem.kind[i] === "keyed" ? `${i} ${key}` : `${i}`);
  const lane = (q: string): Lane => { let l = lanes.get(q); if (!l) lanes.set(q, (l = { ci: [], co: [], late: [] })); return l; };
  const conv = (i: number, key: Value | null | undefined): Pick<Conv, "ci" | "co" | "rd" | "last"> | undefined =>
    (sem.kind[i] === "plain" ? { ci: s.ci[i], co: s.co[i], last: s.last[i] } : s.cv![i][sem.convIndex(s, i, sem.kind[i] === "keyed" ? key! : sem.kind[i] === "inst" ? s.ik : null)]);
  /** the moves back that are left of each timeline, as a runtime counts them: from the readings that its steps have */
  const counters = s.tl && { h: [...s.tl.h], r: [...s.tl.r] };
  /** the component's part; a runtime gives each message a number of its own, where the model takes one again that is free */
  const part = (): Record<string, unknown> => ({ ...component(s), ...(s.dd ? { dd: s.dd.map((d) => ({ ...structuredClone(d), id: Number(names.get(`${place(d.p, d.k)} ${d.id}`)!.slice(1)) })) } : {}), ...(counters ? { tl: structuredClone(counters) } : {}) });
  const entry = (e: Partial<TraceEntry>) => { entries.push({ form: 1, x: "one", v: 0, c: "", g: 0, hprev: null, hstate: "", kind: "", ...e } as TraceEntry); };
  const settle = (t: Tag, how: Due[number]["how"]) => { if (!t.copy) due.push({ id: t.id, how }); };
  const close = () => {
    if (unit) entry({ kind: "unit", steps: unit.steps, ...(unit.gone.length ? { left: { ids: unit.gone } } : {}) });
    unit = null;
  };
  const flush = (all: boolean) => {
    if (unit) return;
    const later: Due = [];
    for (const d of due) if (all || o.prompt || rnd(10) < 6) entry({ kind: "settlement", settles: { ids: [d.id], how: d.how } }); else later.push(d);
    due = later;
  };

  for (let k = 0; k < o.steps; k++) {
    const kinds = new Map<string, Action[]>();
    const add = (a: Action) => { if (o.only && !o.only(a)) return; if (!kinds.has(a.type)) kinds.set(a.type, []); kinds.get(a.type)!.push(a); };
    for (const a of sem.enabled(s, values)) if (a.type !== "read") add(a);
    if (sem.timed) {
      const ds = new Set<number>([...s.tm!, ...sem.armedEntries(s).map((x) => x.h)].flatMap((h) => (h === null ? [] : [h - s.now!])));
      s.cv?.forEach((cs, i) => cs.forEach((c) => { if (c.te !== undefined && c.te !== null) for (const x of sem.cto[i].get(c.mv)!) ds.add(c.te + x.d - s.now!); }));
      const end = Math.min(...sem.invariants(s).map((x) => x.h + x.b - s.now!), ...sem.alarms(s).map((x) => x.h + x.b - s.now!));
      for (const d of [...ds, end, 1]) if (d > 0 && d <= end && Number.isFinite(d)) add({ type: "advance", ms: d });
    }
    // (in a unit, nothing of a peer comes between two deliveries)
    const made = unit ? kinds.get("deliver") ?? [] : [...kinds.values()][rnd(kinds.size)] ?? [];
    if (!made.length) { if (unit) { close(); flush(false); continue; } break; }
    let a = made[rnd(made.length)];
    const i = a.port === undefined ? -1 : sem.ports.findIndex((p) => p.name === a.port), p = sem.ports[i], q = i < 0 ? "" : place(i, a.key), keyed = i >= 0 && sem.kind[i] === "keyed" ? { key: a.key! } : {};
    const before = i < 0 ? undefined : conv(i, a.key), head = a.type === "deliver" ? before!.ci[a.index ?? 0] : undefined, fields = head ? p.contract.messages.get(head.m)!.fields : [];
    if (a.type === "deliver" && !a.late) {
      const pick = (w: { lo: number; hi: number }) => w.lo + rnd(Math.min(w.hi - w.lo, 1000) + 1);
      const ts = fields.flatMap((f) => (f.type.k === "time" ? [pick(f.type as unknown as { lo: number; hi: number })] : [])), ls = fields.flatMap((f) => (f.type.k === "timeline" ? [pick((f.type as unknown as { win: { lo: number; hi: number } }).win)] : []));
      a = { ...a, ...(ts.length ? { times: ts } : {}), ...(ls.length ? { lines: ls } : {}) };
    }
    if (!unit && o.units && a.type === "deliver" && rnd(3) === 0) unit = { left: 2 + rnd(2), steps: [], gone: [], was: { s, lanes: structuredClone(lanes), run: run.length, due: [...due] } };
    const given: boolean[] = [], back = structuredClone(lanes), was = s, r = sem.step(s, a, () => { const x = rnd(2) === 1; given.push(x); return x; }), mine = i < 0 ? null : lane(q);
    if (r.k !== "ok" && r.k !== "violation") continue;

    // what left a queue, and what the network put on one
    let took: Tag | undefined;
    const kept = mine?.rd;
    if (a.type === "deliver") took = mine!.ci.splice(a.index ?? 0, 1)[0];
    else if (a.type === "env_receive") {
      if (a.late_ack === "taken") { const t = mine!.late.pop(); if (t) settle(t, "taken"); } else {
        // (a broker may refuse a `Nack` whose time was over, and then sends the message again as if it had taken it)
        const m = before!.co[a.index ?? 0], refuses = m.m === "Nack" && !!sem.service.broker?.[p.name] && !word(3);
        settle(mine!.co.splice(a.index ?? 0, 1)[0], refuses ? "lost" : "taken");
      }
    } else if (a.type === "lose") {
      const t = mine![a.queue === "to_component" ? "ci" : "co"].splice(a.index, 1)[0];
      if (a.queue === "from_component") if (before!.co[a.index].l && (!a.index || p.contract.orderNone)) mine!.late.push(t); else settle(t, "lost");
    } else if (a.type === "dup") {
      const on = mine![a.queue === "to_component" ? "ci" : "co"], t = on[a.index];
      on.push({ ...t, copy: true });
      if (a.queue === "from_component" && !t.copy && rnd(2)) entry({ kind: "observation", counted: [{ id: t.id }] });
    } else if (a.type === "resend") mine!.ci.push({ ...mine!.last!, copy: true });
    else if (a.type === "redeliver" && !r.events.length) mine!.ci.push({ ...mine!.rd!, copy: true });

    const visible = a.type === "deliver" || a.type === "timer" || a.type === "timeout" || (a.type === "redeliver" && r.events.length > 0);
    const message = (m: Msg, t: Tag, ev?: Event) => {
      let x = 0, y = 0;
      const { times, lines } = a as { times?: number[]; lines?: number[] };
      return { msg: m.m, id: t.id, values: ev ? [...ev.values] : m.a.map((v, j) => (fields[j]?.type.k === "time" ? was.now! + (times?.[x++] ?? 0) : fields[j]?.type.k === "timeline" ? lines?.[y++] ?? 0 : v)), ...keyed };
    };
    const { index: _i, watch: _w, order: _o, ...bare } = a as Action & { index?: number }, act = structuredClone(bare) as unknown as TraceAct;
    const about = { ...(was.now !== undefined ? { now: was.now } : {}), ...(was.tl ? { lines: [...was.tl.h] } : {}) };
    const of = a.type === "deliver" ? message(head!, took!, r.events.find((e) => e.dir === "?" && e.port === p.name)) : a.type === "redeliver" && visible ? message(before!.rd!, kept!) : undefined;

    if (visible && counters) was.tl!.h.forEach((to, j) => { const by = counters.h[j] - to; if (by > 0) counters.r[j] -= Math.ceil(by / sem.lines[j].R); counters.h[j] = to; });

    if (r.k === "violation") {
      if (!visible) throw new Error(`trace-writer: ${a.type} is a violation`);
      const violation = { kind: r.kind, ...(r.property !== undefined ? { property: r.property } : {}), ...(r.message !== undefined ? { message: r.message } : {}), ...(r.code !== undefined ? { code: r.code } : {}) };
      const step: TraceStep = { act, ...(of ? { message: of } : {}), outcome: "violation", events: structuredClone(r.events.filter((e) => e.dir === "?")), externals: structuredClone(r.calls ?? []), ...about, sent: [] };
      if (a.type === "redeliver") {
        // the dead letter is a fact: the step is kept, and its run ends there
        entry({ kind: "dead_letter", steps: [{ ...step, outcome: "dead_letter", events: structuredClone(r.events), violated: [r.property!], after: part() }] });
        return { entries: chained(entries), run: [...run, { act: a, externals: given }] };
      }
      // nothing of it is kept: the message stays where it was, and a unit is refused whole
      const tried = unit ? unit.steps.map(({ after: _x, ...y }) => y) : [];
      if (unit) { ({ s, lanes, due } = unit.was); run.length = unit.was.run; } else lanes = back;
      unit = null;
      entry({ kind: "refusal", refusal: { steps: [...tried, { ...step, violation }], violation } });
      flush(false);
      continue;
    }
    s = r.state;
    run.push({ act: a, externals: given });
    const c = i < 0 ? undefined : conv(i, a.key);
    if (a.type === "env_send") {
      const t: Tag = { id: `m${++n}` }, m = c!.ci.at(-1)!;
      mine!.ci.push(t);
      if (p.provided) mine!.last = t;
      if (c!.rd) mine!.rd = t;
      if (m.id !== undefined) names.set(`${q} ${m.id}`, t.id);
    }
    const sent: TraceSent[] = [], gone: string[] = [];
    if (visible) {
      if (r.outcome === "replayed" && !isRR(p)) {
        const from = recs.get(`${q} ${took!.id}`)!;
        c!.co.slice(mine!.co.length).forEach((m, j) => { const ref = `o${++n}`; sent.push({ port: p.name, ...keyed, msg: m.m, values: [...m.a], id: from[j], ref, copy: true }); mine!.co.push({ id: ref }); });
      }
      for (const e of r.events) {
        const j = sem.ports.findIndex((x) => x.name === e.port);
        if (e.dir !== "!" || (sem.ports[j].provided && isRR(sem.ports[j]))) continue;
        const id = `o${++n}`;
        sent.push({ port: e.port, ...(e.key !== undefined ? { key: e.key } : {}), msg: e.msg, values: [...e.values], id });
        lane(place(j, e.key)).co.push({ id });
      }
      if (took && r.outcome === "received") recs.set(`${q} ${took.id}`, sent.filter((x) => x.port === p.name && place(i, x.key) === q).map((x) => x.id));
      // (rule 12 of the broker: the record of its message has the 'Ack' of a later step too)
      for (const d of s.dd ?? []) {
        const at = place(d.p, d.k), had = recs.get(`${at} ${names.get(`${at} ${d.id}`)}`);
        if (had && d.r.length > had.length) had.push(...sent.filter((x) => x.msg === "Ack" && x.port === sem.ports[d.p].name && place(d.p, x.key) === at).slice(0, 1).map((x) => x.id));
      }
    }
    // a conversation that is over takes what was on its way with it
    for (const [at, x] of lanes) {
      const j = Number(at.split(" ")[0]), d = conv(j, at.includes(" ") ? at.slice(at.indexOf(" ") + 1) : null);
      // (its sender may hear later that nobody took it, or that nobody knows)
      if (!d) { for (const t of x.co) if (!t.copy) { gone.push(t.id); if (!word(2)) settle(t, word(2) ? "lost" : "unknown"); } for (const t of x.late) settle(t, "lost"); lanes.delete(at); continue; }
      if (d.ci.length !== x.ci.length || d.co.length !== x.co.length) throw new Error(`trace-writer: after ${JSON.stringify(a)}, the queues are not those of the state`);
      if (!d.rd) delete x.rd;
      if (!d.rd?.l) { for (const t of x.late) settle(t, "lost"); x.late = []; }
    }
    if (visible) {
      const step: TraceStep = { act, ...(of ? { message: of } : {}), outcome: a.type === "redeliver" ? "dead_letter" : (r.outcome as TraceStep["outcome"]) ?? "received", events: structuredClone(r.events), externals: structuredClone(r.calls ?? []), ...about, sent, after: part() };
      if (unit) { unit.steps.push(step); unit.gone.push(...gone); if (!--unit.left) close(); } else entry({ kind: a.type === "deliver" ? "delivery" : a.type === "redeliver" ? "dead_letter" : a.type, steps: [step], ...(gone.length ? { left: { ids: gone } } : {}) });
    } else if (gone.length) throw new Error(`trace-writer: ${a.type} closed a conversation with messages on their way`);
    flush(false);
  }
  close();
  flush(rnd(2) === 0);
  return { entries: chained(entries), run };
}

/** What is given to the component: a message with its name, which some transport brought, a timer, the message of a contract timeout on a port of one conversation, or nothing but time */
export type Given = { port: string; key?: Value; msg: string; values: Value[]; id: string } | { timer: string } | { timeout: string; of: string } | { ms: number };
/** The trace of a component that was given these, one after the other, whether a run of the model gives them or not: its peers keep to no
 *  contract, and nothing says what became of a message that it sent. A step that the component refuses is a refusal */
export function given(pair: Pair, list: readonly Given[]): TraceEntry[] {
  const sem = semantics(pair), first = sem.initial(), entries: TraceEntry[] = [], recs = new Map<string, string[]>();
  if (first.k !== "ok") throw new Error("trace-writer: the component has no first state");
  let s = first.state, n = 0;
  const entry = (e: Partial<TraceEntry>) => { entries.push({ form: 1, x: "one", v: 0, c: "", g: 0, hprev: null, hstate: "", kind: "", ...e } as TraceEntry); };
  for (const g of list) {
    if ("ms" in g) { const r = sem.step(s, { type: "advance", ms: g.ms }); if (r.k !== "ok") throw new Error("trace-writer: the time does not pass"); s = r.state; continue; }
    let act: Action, i = -1;
    if ("timer" in g) act = { type: "timer", timer: g.timer }; else if ("timeout" in g) act = { type: "timeout", port: g.of, msg: g.timeout }; else {
      i = sem.ports.findIndex((p) => p.name === g.port);
      const m: Msg = { m: g.msg, a: [...g.values] }, p = sem.ports[i];
      if (p.dedup) m.id = Number(g.id.replace(/\D/g, ""));
      // (the queues of the state are a peer's, and this one has the message alone)
      s = structuredClone(s);
      if (sem.kind[i] === "plain") { s.ci[i] = [m]; s.co[i] = []; s.ev[i] = s.mv[i]; }
      else {
        s.cv![i] = s.cv![i].filter((c) => c.o === 1);
        const k = sem.kind[i] === "keyed" ? g.key! : sem.kind[i] === "inst" ? s.ik! : null, c = s.cv![i].find((x) => x.k === k);
        if (c) Object.assign(c, { ci: [m], co: [], ev: c.mv }); else s.cv![i].push({ k, o: 0, mv: p.contract.initial, ev: p.contract.initial, ci: [m], co: [], last: null });
      }
      act = { type: "deliver", port: g.port, ...(g.key !== undefined ? { key: g.key } : {}) };
    }
    s.cv?.forEach((cs) => cs.forEach((c) => { c.co = []; }));
    s.co = s.co.map(() => []);
    const r = sem.step(s, act, () => true), from = "timer" in g || "timeout" in g ? undefined : g;
    if (r.k !== "ok" && r.k !== "violation") throw new Error(`trace-writer: ${JSON.stringify(g)} is no step`);
    const message = from && { msg: from.msg, id: from.id, values: [...from.values], ...(from.key !== undefined ? { key: from.key } : {}) };
    const step = { act: act as unknown as TraceAct, ...(message ? { message } : {}), externals: structuredClone(r.calls ?? []), ...(s.now !== undefined ? { now: s.now } : {}) };
    if (r.k === "violation") {
      const violation = { kind: r.kind, ...(r.property !== undefined ? { property: r.property } : {}), ...(r.message !== undefined ? { message: r.message } : {}), ...(r.code !== undefined ? { code: r.code } : {}) };
      entry({ kind: "refusal", refusal: { steps: [{ ...step, outcome: "violation", events: structuredClone(r.events.filter((e) => e.dir === "?")), sent: [], violation }], violation } });
      continue;
    }
    const sent: TraceSent[] = [], outcome = (r.outcome ?? "received") as TraceStep["outcome"], at = from && `${from.port} ${from.key ?? ""} ${from.id}`;
    if (outcome === "replayed") { const c = sem.kind[i] === "plain" ? { co: r.state.co[i] } : r.state.cv![i].find((x) => x.k === (from!.key ?? x.k))!; c.co.forEach((m, k) => sent.push({ port: from!.port, ...(from!.key !== undefined ? { key: from!.key } : {}), msg: m.m, values: [...m.a], id: recs.get(at!)![k], ref: `o${++n}`, copy: true })); }
    for (const e of r.events) { const p = sem.ports.find((x) => x.name === e.port)!; if (e.dir === "!" && !(p.provided && isRR(p))) sent.push({ port: e.port, ...(e.key !== undefined ? { key: e.key } : {}), msg: e.msg, values: [...e.values], id: `o${++n}` }); }
    if (at && outcome === "received") recs.set(at, sent.filter((x) => x.port === from.port && x.key === from.key).map((x) => x.id));
    s = r.state;
    entry({ kind: "timer" in g ? "timer" : "timeout" in g ? "timeout" : "delivery", steps: [{ ...step, outcome, events: structuredClone(r.events), sent, after: component(s) }] });
  }
  return chained(entries);
}

/** Messages that no peer needs to have sent: of each, a name that may be that of another before it */
export function wild(pair: Pair, rnd: (n: number) => number, n: number): Given[] {
  const sem = semantics(pair), values = domains(pair), out: (Given & { port: string })[] = [];
  const some = <T>(xs: readonly T[]): T => xs[rnd(xs.length)];
  while (out.length < n) {
    const again = out.length && rnd(3) === 0 ? some(out) : undefined, i = rnd(sem.ports.length), p = sem.ports[i];
    if (again) { out.push({ ...again }); continue; }
    const names = [...new Set([...p.contract.trans.values()].flatMap((to) => [...to.keys()]).filter((dm) => dm[0] === (p.provided ? "?" : "!")).map((dm) => dm.slice(1)))];
    if (!names.length) continue;
    const m = p.contract.messages.get(some(names))!;
    out.push({ port: p.name, ...(sem.kind[i] === "keyed" ? { key: some(values(p.contract.key!.type).slice(0, 2)) } : {}), msg: m.name, values: m.fields.map((f) => some(values(f.type))), id: `m${out.length + 1}` });
  }
  return out;
}
