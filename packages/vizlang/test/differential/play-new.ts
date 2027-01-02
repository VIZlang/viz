// A trace played on the model and, beside it, on the runtime with the generated code, whose `new` gives a random UUID: a value never seen
// before, whatever the rule of the step function is. After each step the two must be the same up to the names of the opaque values:
// the same outcome, events and variables, and two values are equal in the one exactly when they are in the other.
// (test/conformance compares the runtime with `viz run` name by name. There the runtime takes its values by a rule too.)
import { RType, Value } from "../../src/lang/typecheck.js";
import { Action, Conv, Msg, Semantics, State, awaits, opaqueIn } from "../../src/run/step.js";
import { Delivery, Generated, Outbound, Runtime } from "../../src/runtime/index.js";
import { Pair, VirtualTime, scriptedExternals, semantics } from "../../../../test/conformance/harness.js";

export interface Played { act: Action; externals?: readonly boolean[] }

export interface PlayOptions {
  /** what the last step must break in the runtime, where the trace is a counterexample of a step */
  ends?: string;
  /** where the trace brings a value that the state has not, the peer sends one that it remembers: a value that `new` made, or that it sent itself,
   *  and that left the component. First one whose name the model has given to another value since. How many were sent, and how many of those had
   *  lost their name, is counted here. (Not for a program with a `pure` external, which answers for that value as before.) */
  remembered?: { sent: number; renamed: number };
}

/** The runtime beside the model on `steps`, which has no step of a broker (`redeliver`, `late_ack`): null when both did the same, else the first
 *  difference. */
export function playNew(pair: Pair, generated: Generated, steps: readonly Played[], opts: PlayOptions = {}): string | null {
  const sem: Semantics = semantics(pair, undefined, true), gone: [name: string, value: string][] = [];
  const out: Outbound[] = [], ext = scriptedExternals(pair.service), vt = new VirtualTime(), entity = "e", me = Runtime.instanceKey(entity);
  const rt = new Runtime(generated, { externals: ext.externals, output: (o) => { out.push(o); }, ...vt.options });
  const first = sem.initial();
  if (first.k !== "ok") return "the component has no first state";
  let s: State = first.state, brought = 0, last = "";
  // the values of the state, each with the runtime's name of it, and the other way round
  const to = new Map<string, string>(), back = new Map<string, string>();
  const same = (m: string, r: string): string | null => {
    if (!to.has(m) && !back.has(r)) { to.set(m, r); back.set(r, m); return null; }
    return to.get(m) === r ? null : back.has(r) ? `${m} and ${back.get(r)} are two values in the model and one in the runtime` : `${m} is one value in the model and two in the runtime`;
  };
  const old = (count: { sent: number; renamed: number }): string | undefined => {
    const k = gone.findIndex(([m]) => to.has(m)), [it] = gone.splice(k, 1);
    if (it) { count.sent++; if (k >= 0) count.renamed++; }
    return it?.[1];
  };
  const named = (v: Value): Value => {
    if (typeof v !== "string" || !v.startsWith("#")) return v;
    if (!to.has(v)) same(v, (opts.remembered ? old(opts.remembered) : undefined) ?? `#brought-${++brought}`);
    return to.get(v)!;
  };
  /** the first difference of two values of one shape; the instants and the timers are the clock's */
  const differ = (m: unknown, r: unknown, type?: RType): string | null => {
    if (typeof m === "string" && m.startsWith("#") && typeof r === "string") return same(m, r);
    if (type?.k === "time") return null;
    if (Array.isArray(m) && Array.isArray(r)) { if (m.length !== r.length) return `${JSON.stringify(m)}, and ${JSON.stringify(r)} in the runtime`; for (const [k, x] of m.entries()) { const d = differ(x, r[k]); if (d) return d; } return null; }
    if (m && r && typeof m === "object" && typeof r === "object") { for (const [k, x] of Object.entries(m)) if (typeof x !== "number") { const d = differ(x, (r as Record<string, unknown>)[k]); if (d) return d; } return null; }
    return m === r ? null : `${JSON.stringify(m)}, and ${JSON.stringify(r)} in the runtime`;
  };
  if (s.ik !== undefined) same(s.ik as string, me);
  // the ids of the messages on their way, beside each queue of the model
  const ids = new Map<string, string[]>();
  const queue = (port: string, key: Value | undefined, way: string): string[] => { const k = JSON.stringify([port, sem.kind[sem.ports.findIndex((p) => p.name === port)] === "keyed" ? key : null, way]); if (!ids.has(k)) ids.set(k, []); return ids.get(k)!; };
  let sent = 0;
  for (const [k, { act: a, externals = [] }] of steps.entries()) {
    const at = `step ${k + 1} (${a.type}${a.port !== undefined ? ` ${a.port}` : ""})`, i = sem.ports.findIndex((p) => p.name === a.port);
    const key = "key" in a ? a.key : undefined, conv = (x: State): Conv | undefined => (x.cv?.[i] ?? []).find((c) => !awaits(c) && (sem.kind[i] !== "keyed" || c.k === key));
    const ci = i >= 0 ? (sem.kind[i] === "plain" ? s.ci[i] : conv(s)?.ci ?? []) : [], index = "index" in a ? a.index ?? 0 : 0;
    const r = sem.step(s, a, [...externals], { uncut: true });
    if (r.k !== "ok" && r.k !== "violation") return `${at}: the model has no such step (${r.k})`;
    let d: Delivery | undefined;
    if (a.type === "env_send") { a.values.forEach(named); if (key !== undefined) named(key); const id = `m${++sent}`; queue(a.port, key, "in").push(id); queue(a.port, key, "last").splice(0, 1, id); }
    else if (a.type === "env_receive" || (a.type === "lose" && a.queue === "from_component")) { const [id] = queue(a.port, key, "out").splice(index, 1); if (!id!.startsWith("copy ")) rt.settle(entity, a.port, id!, a.type === "lose" ? "lost" : "taken"); }
    else if (a.type === "lose") queue(a.port, key, "in").splice(index, 1);
    else if (a.type === "dup") { const q = queue(a.port, key, a.queue === "to_component" ? "in" : "out"); q.push(a.queue === "to_component" ? q[index]! : `copy ${q[index]}`); }
    else if (a.type === "resend") queue(a.port, key, "in").push(queue(a.port, key, "last")[0]!);
    else if (a.type === "advance") { vt.now += a.ms; rt.tick(entity); }
    else {
      ext.answers.splice(0, ext.answers.length, ...externals);
      const own = key === undefined ? undefined : named(key) as string, on = { ...(own !== undefined ? { key: own } : {}) };
      if (a.type === "deliver") {
        const m: Msg = ci[index]!, p = pair.service.ports[i], values = m.a.map(named);
        const sender = p.from ? { sender: values.pop() as string } : {};
        d = rt.receive(entity, a.port, m.m, values, { id: queue(a.port, key, "in").splice(index, 1)[0], ...on, ...sender });
      } else if (a.type === "timeout") d = rt.timeout(entity, a.port, a.msg, vt.timeoutGen(entity, a.port, a.msg, own), own);
      else if (a.type === "timer") d = rt.fire(entity, a.timer, vt.timerGen(entity, a.timer, own), own);
      else return `${at}: no step that this test plays`;
      const what = (kind: string, property?: string): string => `${kind} ${property ?? ""}`.trim();
      last = d.violation ? what(d.violation.kind, d.violation.property) : "";
      const want = r.k === "violation" ? what(r.kind, r.property) : "";
      if (want !== last) return `${at}: ${want || "no violation"} in the model, and ${last || "no violation"} in the runtime`;
      if (r.k === "ok" && (r.outcome ?? "received") !== d.outcome) return `${at}: ${r.outcome ?? "received"} in the model, and ${d.outcome} in the runtime`;
      if (r.k === "violation") break;
      if (r.events.length !== d.events.length) return `${at}: ${r.events.length} events in the model, and ${d.events.length} in the runtime`;
      for (const [x, e] of r.events.entries()) {
        const f = d.events[x]!, bad = e.port !== f.port || e.dir !== f.dir || e.msg !== f.msg ? "another event" : differ(e.values, f.values) ?? differ(e.key, sem.kind[sem.ports.findIndex((p) => p.name === e.port)] === "keyed" ? f.key : e.key === undefined ? undefined : f.key);
        if (bad) return `${at}: ${e.port}${e.dir}${e.msg}: ${bad}`;
      }
      for (const o of out.splice(0)) queue(o.port, o.key === undefined ? undefined : back.get(o.key as string) ?? o.key, "out").push(o.ref ?? o.id);
    }
    s = r.k === "ok" ? r.state : s;
    const vars = rt.snapshot(entity).variables;
    for (const v of pair.component.vars) { const bad = differ(s.v[v.name], vars[v.name], v.type); if (bad) return `${at}: the variable ${v.name}: ${bad}`; }
    // a name that left the model's state may come again, for another value
    const left = opaqueIn(s);
    for (const [m, x] of [...to]) if (!left.has(m)) { to.delete(m); back.delete(x); gone.push([m, x]); }
  }
  return opts.ends !== undefined && opts.ends !== last ? `the trace ends with ${opts.ends}, and the runtime with ${last || "no violation"}` : null;
}
