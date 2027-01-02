// Theorem 1 of docs/design/log-proof.md for the code: one port that reads a log, with the most general component (in each step it sends any messages that
// its protocol allows), for every closed contract of test/broker-adds.ts. The whole graph of a few records is searched. Each step is made by the reader
// and the runtime, on the reference store, and in the model by actions that it has to allow and that cost nothing. After it nothing is on its way, the
// conversations are the same in both, and the row of each key says what the broker of the model keeps (the table of 5.3).
import type { Generated, InstanceData } from "../src/runtime/index.js";
import type { Change, Key, Row } from "../src/runtime/store/types.js";
import type { RComponent, RService, Value } from "../src/lang/typecheck.js";
import { DslComponent, type Send } from "../src/check/impl.js";
import { clientGoesOn } from "../src/check/explore.js";
import { serviceToData } from "../src/gen/model.js";
import { type Action, Semantics, type State } from "../src/run/step.js";
import { AnyTime, type T, contracts, text } from "./broker-adds.js";
import { load } from "./broker-corpus.js";
import type { Kit } from "./log-reader-world.js";

const J = JSON.stringify, GAP = "Truncated";
class Told extends DslComponent { next: Send[] = []; override run(vars: Parameters<DslComponent["run"]>[0]) { return { vars, sends: this.next.map((x) => ({ ...x, args: [...x.args] })) }; } }
export interface Count { contracts: number; steps: number; again: number; marks: number; later: number; timeouts: number; between: number }
export const zero = (): Count => ({ contracts: 0, steps: 0, again: 0, marks: 0, later: 0, timeouts: 0, between: 0 });
export interface Size { records: number; keys: number; max: number }

/** a contract with the marker in the place of the second message of `contracts` */
const named = (ts: T[]): T[] => ts.map(([a, d, m, b]) => [a, d, m === "Yes" ? GAP : m, b]);
export interface Port { ts: T[]; service: RService; component: RComponent }
/** the ports of the contracts that a log may have: those that the language takes, and whose client can always go on */
export function ports(max: number): Port[] {
  const four = (timed: boolean, f: (ts: T[]) => boolean): T[][] => contracts(4, timed).filter((ts) => ts.length === 4 && f(ts)), out: Port[] = [];
  const all = [...contracts(3), ...contracts(3, true), ...four(true, (ts) => ts.some((x) => x[2] === "Nack") && ts.filter((x) => x[1].startsWith("after")).length === 1), ...four(false, (ts) => ts.some((x) => x[0] === "R" && x[2] === "Yes"))];
  for (const ts of all.map(named)) {
    if (ts.some((t) => t[2] === GAP && t[0] !== "R")) continue;
    const names = [...new Set([...ts.map((t) => t[2]), "Ack"])], hears = [...new Set(ts.filter((t) => t[1].endsWith("?")).map((t) => t[2]))];
    try {
      const p = load("a port", `type K = opaque
contract D { key k: K  ${names.map((n) => `message ${n}`).join("  ")}  queue 2  protocol { initial R  ${text(ts)} } }
contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }
service S { provides jobs: D max ${max}  provides adm: Adm  ${ts.some((t) => t[1].startsWith("after")) ? "time { timer lag 0ms }" : ""}  faults { log on jobs } }`, `component C for S { ${hears.map((m) => `on jobs[k]?${m} { }`).join(" ")} on adm?Go { } }`);
      if (!clientGoesOn(p.service.ports[0]!)) out.push({ ts, service: p.service, component: p.component });
    } catch { /* a contract that the language refuses, with a log or at all */ }
  }
  return out;
}

/** a log without its bodies, and how to make one: what was ever appended, by key; what left; and the group */
interface Logged { keys: Key[]; gone: number[]; rows: [Key, Row][]; floor: number }
interface Node { s: State; inst: InstanceData | null; log: Logged; n: number; path: string; now: number }

/** what is wrong on this port; null: nothing in the whole graph */
export function search(kit: Kit, { ts, service, component }: Port, { records, keys, max }: Size, count: Count): string | null {
  const told = new Told(component, service), sem = new Semantics(service, told, {}), KEYS = ["#1", "#2"].slice(0, keys), tells = ts.some((t) => t[2] === GAP);
  let say: { msg: string }[] = [], to: Value = null as Value;
  const handler = (_v: unknown, _a: unknown, x: { send(port: string, msg: string, args: Value[], key?: Value): void }): void => { for (const { msg } of say) x.send("jobs", msg, [], to); };
  const generated = { service: serviceToData(service), version: kit.runtime.RUNTIME_VERSION, component: { name: "C", variables: [], init: () => ({}), timers: [], handlers: Object.fromEntries([...ts.filter((t) => t[1].endsWith("?")).map((t) => `jobs?${t[2]}`), "adm?Go"].map((n) => [n, handler])) } } as unknown as Generated;
  let now = 0, id = 0;
  const opts = { clock: () => now, fresh: "model" as const, onBreach: (_x: string, b: string[]) => { throw new Error(b.join()); } };
  kit.native.nativeOf.add(opts);
  const rt = new kit.runtime.Runtime(generated, opts), contract = service.ports[0]!.contract;
  const out = (st: string): T[] => ts.filter((t) => t[0] === st);
  const says = (st: string): string[][] => { const r: string[][] = [[]], go = (at: string, l: string[]): void => { if (l.length < 2) for (const t of out(at)) if (t[1] === "!") { r.push([...l, t[2]]); go(t[3], [...l, t[2]]); } }; go(st, []); return r; };
  const conv = (s: State, k: string) => s.cv![0]!.find((c) => c.k === k);
  const bad = (why: string): never => { throw new Error(why); };
  const act = (s: State, a: Action, l: string[] = [], key = ""): { state: State; events: { dir: string; msg: string }[] } => {
    told.next = l.map((msg) => ({ port: "jobs", msg, args: [], key })) as unknown as Send[];
    const r = sem.step(s, { ...a, watch: [], order: [] } as unknown as Action, [], { clock: (n) => new AnyTime(n, 1) });
    return r.k === "ok" ? r : bad(`the model makes ${J(r).slice(0, 200)} of ${J(a)}`);
  };
  const takes = (s: State): State => { for (let c = s.cv![0]!.find((x) => x.co.length); c; c = s.cv![0]!.find((x) => x.co.length)) s = act(s, { type: "env_receive", port: "jobs", key: c.k } as Action).state; return s; };
  // (the time of these ports is left out of the model, and a deadline out of what is compared)
  const shape = (s: State | undefined): string => J([...(s?.cv?.[0] ?? [])].sort((a, b) => (String(a.k) < String(b.k) ? -1 : 1)).map((c) => [c.k, c.mv, c.o, c.ci.length, c.co.length, c.rd?.m ?? null]));

  // -------------------------------- the log of a node, on a store of its own, and a run that has just opened it
  const open = (w: Node): { store: InstanceType<Kit["store"]["MemoryStore"]>; logs: InstanceType<Kit["reader"]["Logs"]>; r: InstanceType<Kit["reader"]["Reader"]> } => {
    const store = new kit.store.MemoryStore({ id: "5".repeat(32) });
    now = w.now; store.fence(1);
    const put = (changes: Change[]): void => { const c = `n${++id}`; if (store.change(1, { c, clock: { now, next: now + 60_000 }, log: kit.store.partOf("L", store.log("L"), changes, { gen: 1, c }).part }) !== "ok") bad("the log is not made"); };
    const made = kit.rules.make({ id: "i", type: null, limits: { largest: 300, ...(tells && { room: { bytes: keys > 1 ? 700 : 400, policy: "oldest" as const } }) } });
    if ("refused" in made) throw new Error(made.refused);
    put(made.changes);
    const group = kit.rules.register(store.log("L")!, { name: "g", id: "g", component: "C", set: "s", tells, place: "beginning" });
    if ("refused" in group) throw new Error(group.refused);
    put(group.changes);
    const { keys: l, gone, rows, floor } = w.log, all: Change[] = [...l.map((key): Change => ({ do: "append", key, body: null, size: kit.store.sizeOf(key, null), time: now })), ...rows.flatMap(([key, { kept }]): Change[] => (kept ? [{ do: "keep", group: "g", key, at: kept.at, size: kept.size }] : [])), ...gone.map((n): Change => ({ do: "leave", at: [0, 0, 0, n], why: "room" })), ...rows.map(([key, { kept: _, ...row }]): Change => ({ do: "row", group: "g", key, row })), ...(floor ? [{ do: "floor", group: "g", piece: 0, to: floor } as Change] : [])];
    if (all.length) put(all);
    const logs = new kit.reader.Logs({ store, g: 1, id: () => `n${++id}`, now: () => now, lasts: () => now });
    return { store, logs, r: logs.serve({ set: "s", service, reads: new Map([["jobs", { log: "L", group: "g", again: 0, stall: { times: 99, ms: 1 } }]]), appends: new Map(), instance: () => "one", given: () => ({ msg: "Job", values: [] }), body: () => null, step: () => "off" }) };
  };
  const logged = (store: InstanceType<Kit["store"]["MemoryStore"]>, was: Logged, more: Key[]): Logged => {
    const log = store.log("L")!, g = log.groups[0]!, there = new Set([...log.pieces[0]!.records].map((e) => e.at[3])), l = [...was.keys, ...more];
    return { keys: l, gone: l.flatMap((_, n) => (there.has(n) ? [] : [n])), rows: [...g.rows].sort(([a], [b]) => (a < b ? -1 : 1)), floor: g.floors[0]! };
  };
  const check = (w: Node): void => {
    for (const k of KEYS) {
      const c = conv(w.s, k), h = w.log.rows.find(([key]) => key === J(k))?.[1].h;
      if (c && (c.ci.length || c.co.length)) bad(`something is on its way: ${J(c)}`);
      if (!!c?.rd !== !!h) bad(`the model keeps ${J(c?.rd ?? null)}, and the row has ${J(h ?? null)}`);
      if (c?.rd && c.rd.m !== (h!.mark ? GAP : "Job")) bad(`another message: ${J(c.rd)}, ${J(h)}`);
      if ((c?.o === 1) !== !!(h && h.again === undefined)) bad(`the component ${c?.o === 1 ? "is" : "is not"} in the conversation, and the row has ${J(h ?? null)}`);
      if (!h && c) bad(`a conversation with nothing kept: ${J(c)}`);
    }
    if (w.inst && shape(w.inst.state) !== shape(w.s)) bad(`the runtime has ${shape(w.inst.state)}, and the model ${shape(w.s)}`);
    if (w.inst && (w.inst.seen[0]?.length || w.inst.inflight.some(([q, l]) => q.startsWith("0|") && l.length) || w.inst.peer.some(([q]) => q.startsWith("0|")) || w.inst.broker)) bad(`the runtime keeps something of the log's port: ${J([w.inst.seen, w.inst.inflight, w.inst.peer, w.inst.broker])}`);
  };
  const first: Node = { s: (sem.initial() as { state: State }).state, inst: null, log: { keys: [], gone: [], rows: [], floor: 0 }, n: 0, path: "", now: 0 }, seen = new Set<string>(), todo: Node[] = [];
  // (from when on a message is given again counts by what is left of it: else the same place at each later time is another one, and the search has no end)
  const due = (r: Logged["rows"][number][1], now: number): unknown => (r.h?.again === undefined ? r : { ...r, h: { ...r.h, again: Math.max(0, r.h.again - now) } });
  const go = (w: Node): void => { count.steps++; try { check(w); } catch (e) { bad(`${(e as Error).message} after${w.path}`); } const t = J([shape(w.s), { ...w.log, rows: w.log.rows.map(([k, r]) => [k, due(r, w.now)]) }, w.n]); if (!seen.has(t)) { seen.add(t); todo.push(w); } };

  /** One step of the run: what is given is read; then, before the commit, nothing happens or a record comes, and another one may leave for it; and then it is committed */
  const step = (w: Node, model: State, what: string, given: string | undefined, f: () => ReturnType<typeof rt.receive>): void => {
    for (const more of [[], ...(w.n < records ? KEYS.map((k) => [k]) : [])]) {
      const { store, logs, r } = open(w), h = given === undefined ? undefined : r.hand("jobs", given);
      rt.importInstance("one", w.inst && (JSON.parse(J(w.inst)) as InstanceData));
      if (given !== undefined && !h) bad("the reader has nothing to give");
      hand = h;
      const o = f();
      if (o.outcome !== "received" && o.outcome !== "ignored") bad(`${what}: the runtime answers ${o.outcome} ${o.reason ?? ""}${o.violation?.message ?? ""}`);
      const after = rt.exportInstance("one")!, did = r.did(w.inst, after, o.sent, h);
      for (const k of more) { count.between++; if (logs.append("L", [{ key: J(k), body: null }]) === "full") return; }
      const c = `n${++id}`, part = r.part("one", 1, c, did);
      if (part === "full" || "stale" in part) return bad(`${what}: no commit: ${J(part)}`);
      const T = kit.store.prepare({ read: store.read("one"), c, g: 1, payload: null, step: "log", index: new Set(), acked: new Set(), firstOfRun: false, ...(part.logs && { logs: part.logs }), clock: part.clock });
      if (store.commit("one", 0, 1, T) !== "ok") bad(`${what}: the store refuses the part`);
      const wrong = r.after("one", "ok", part, did, store.read("one"));
      if (wrong.length) bad(`${what}: ${wrong.join("; ")}`);
      go({ s: model, inst: after, log: logged(store, w.log, more.map((k) => J(k))), n: w.n + more.length, path: `${w.path} ${what}${more.length ? `(+${more[0]})` : ""}`, now });
    }
  };
  let hand: ReturnType<InstanceType<Kit["reader"]["Reader"]>["hand"]>;
  try {
    go(first);
    for (let w = todo.shift(); w; w = todo.shift()) {
      const at = w;
      if (at.n < records) for (const k of KEYS) { const { store, logs } = open(at); if (logs.append("L", [{ key: J(k), body: null }]) !== "full") go({ ...at, log: logged(store, at.log, [J(k)]), n: at.n + 1, path: `${at.path} +${k}` }); }
      for (const k of KEYS) {
        const c = conv(at.s, k), { r } = open(at), h = r.hand("jobs", k);
        if (h) {
          const room = at.s.cv![0]!.filter((y) => y.o === 1).length < max;
          if (!room) { // the runtime says so, and nothing has changed
            rt.importInstance("one", at.inst && (JSON.parse(J(at.inst)) as InstanceData));
            say = []; const o = rt.take("one", "jobs", k, h);
            if (o.outcome !== "deferred" || o.reason !== "place" || shape(rt.exportInstance("one")?.state) !== shape(at.s)) bad(`without a place for ${k} the runtime answers ${o.outcome} ${o.reason ?? ""} after${at.path}`);
            continue;
          }
          if (h.held) count.again++;
          if (h.read.mark) count.marks++;
          const s = act(at.s, (h.held ? { type: "redeliver", port: "jobs", key: k } : { type: "env_send", port: "jobs", key: k, msg: h.msg, values: [] }) as Action).state;
          for (const l of says(out("R").find((t) => t[2] === h.msg)![3])) {
            const d = act(s, { type: "deliver", port: "jobs", key: k } as Action, l, k);
            if (!d.events.some((e) => e.dir === "?" && e.msg === h.msg)) bad(`${h.msg} was not taken: ${J(d.events)}`);
            step(at, takes(d.state), `${h.msg}${h.read.at[3]}${h.held ? "'" : ""}[${l}]`, k, () => { say = l.map((msg) => ({ msg })); to = k; return rt.take("one", "jobs", k, hand!); });
          }
        } else if (rowOf(at, k)?.m && !rowOf(at, k)!.h) bad(`a marker is next for ${k}, and the reader has nothing, after${at.path}`);
        if (c?.o !== 1) continue;
        const go2 = act(at.s, { type: "env_send", port: "adm", msg: "Go", values: [] } as Action).state;
        for (const l of says(c.mv)) if (l.length) { count.later++; step(at, takes(act(go2, { type: "deliver", port: "adm" } as Action, l, k).state), `later ${k}[${l}]`, undefined, () => { say = l.map((msg) => ({ msg })); to = k; return rt.receive("one", "adm", "Go", [], { id: `c${++id}` }); }); }
        if (!contract.timeouts?.get(c.mv)?.some((x) => x.dm[0] === "?")) continue;
        const t = at.inst!.due.map(([, d]) => d).find((d) => "port" in d && d.key === k);
        if (!t || !("port" in t)) return `${text(ts)}: no timeout is due for ${k} in ${c.mv} after${at.path}`;
        count.timeouts++;
        step(at, takes(act(at.s, { type: "timeout", port: "jobs", key: k, msg: "Late" } as Action).state), `late ${k}`, undefined, () => { now = t.at; say = []; to = k; return rt.timeout("one", "jobs", t.msg, t.generation, k); });
      }
    }
  } catch (e) { return `${text(ts)}: ${(e as Error).message}`; }
  count.contracts++;
  return null;
}
const rowOf = (w: Node, k: string): Row | undefined => w.log.rows.find(([key]) => key === J(k))?.[1];
