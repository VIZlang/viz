// Lemma C of docs/design/f9-redelivery-proof.md on the contracts where `viz check` proves something (4.3), on every run and not on random ones: every contract with up to three transitions, timeouts among them (and one more transition with a `Nack` and a timeout), every small setting of a port, and
// the most general component, which in each step sends any sequence that its protocol allows. So nothing is said of a component: what holds here holds for each one that has these contracts.
//   tsx test/broker-lemma-c.ts               for every fourth contract one setting, with one key, `max 1` and `queue 1`, each to its end
//   tsx test/broker-lemma-c.ts --wide [K/N]   every port with one key and `queue 1`; and for every fifth contract one setting with `queue 2`, two sends in a step, `max 2` or two keys, which a limit of states can cut: their number is printed
//   tsx test/broker-lemma-c.ts --mutations   other ways to move an answer: each must fail
//
// Lemma C changes a run in *windows*: one opens after a step after which a conversation holds no place while answers of it are on their way, and closes when the first run settled the last of them. `lemmaC` opens each window that there is, once for each order
// in which the first run may settle them, makes the move at once, and lets the two runs go on side by side until the window closes. The states must then be the same, so the rest of the run is too, and the next window is one of these again. As equal pairs are
// merged, a window of any length is followed. A step that the first run has and the new one has not is a failure, a client's send too. What is left out is counted and printed: `full`, a `queue_full`, which ends the run and is of one conversation, the `+ 1` of the
// bound; `charged`, a conversation for which a `dup` is spent, which stays as it is and is in the bound; and `most`, a message or an answer that would be more than four of a conversation on their way, which costs a `dup` too.
import { Semantics, type State, type Action, type StepResult } from "../src/run/step.js";
import { DslComponent } from "../src/check/impl.js";
import type { Send } from "../src/check/impl.js";
import { clientGoesOn } from "../src/check/explore.js";
import { AnyTime, contracts, text as written } from "./broker-adds.js";
import { load } from "./broker-corpus.js";

type Conv = NonNullable<State["cv"]>[number][number];
interface Port { proto: string; order: "in order" | "order none" | "reorder"; dup: number; loss: number; limit: number; dedup: boolean; max: number; keys: number; sends: number; queue: number }
const portName = (p: Port): string => `${p.proto} | ${p.order}, dup ${p.dup}, loss ${p.loss}, dead_letter ${p.limit}${p.dedup ? ", dedup" : ""}, queue ${p.queue}, max ${p.max}, ${p.keys} key${p.keys > 1 ? "s" : ""}`;

function settings(keys = 1, max = 1): Omit<Port, "proto">[] {
  const out: Omit<Port, "proto">[] = [];
  for (const order of ["in order", "order none", "reorder"] as const) for (const dup of [0, 1]) for (const loss of [0, 1]) for (const limit of [0, 2]) for (const dedup of [false, true]) out.push({ order, dup, loss, limit, dedup, max, keys, sends: 2, queue: 1 });
  return out;
}

/** A component that sends what it is told to, whatever its handlers say */
class Told extends DslComponent {
  next: Send[] = [];
  override run(vars: Parameters<DslComponent["run"]>[0]) { return { vars, sends: this.next.map((x) => ({ ...x, args: [...x.args] })) }; }
}
interface Edge { a: Act; to: number; ev: string; bad?: string }
type Act = { t: string; k: number; q?: "ci" | "co"; i?: number; m?: string; how?: "taken" | "passed"; say?: string };
interface Node { s: State; id: number; edges?: Edge[]; charged: number }

/** The states of a port, each with the steps out of it. Rule 10 is asked in its wide form: the late `Ack` may come at any time while the message has the mark (`E+` of the proof) */
class Graph {
  /** the states in which nothing more is sent again, as too much is on its way */
  held = 0;
  readonly sem: Semantics; readonly told: Told; readonly nodes: Node[] = []; private index = new Map<string, number>(); readonly keys: string[]; readonly bounded: boolean; readonly fb: Record<string, number> = {};
  readonly msgs: string[]; private late: boolean; private says = new Map<string, string[][]>(); private strict: (c: Conv) => boolean;
  constructor(readonly p: Port, Sem: typeof Semantics = Semantics, readonly most = 4) {
    this.late = p.proto.includes("? Late");
    const names = [...new Set([...p.proto.matchAll(/[?!] (\w+)/g)].map((m) => m[1]))]; if (!names.includes("Ack")) names.push("Ack");
    const svc = `type K = opaque
contract D { key k: K  ${names.map((n) => `message ${n}`).join("  ")}  queue ${p.queue}  ${p.order === "order none" ? "order none  " : ""}protocol { initial R  ${p.proto} } }
contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }
service S { provides jobs: D max ${p.max}${p.dedup ? " dedup" : ""}  provides adm: Adm  ${p.proto.includes("after") ? "time { timer lag 0ms }  " : ""}faults { redeliver on jobs${p.limit ? `, dead_letter ${p.limit} on jobs` : ""}${p.loss ? `, loss ${p.loss} on jobs` : ""}${p.dup ? `, dup ${p.dup} on jobs` : ""}${p.order === "reorder" ? ", reorder 1 on jobs" : ""} } }`;
    const heard = [...new Set([...p.proto.matchAll(/(?<!after 1s )\? (\w+)/g)].map((m) => m[1]))], comp = `component C for S { ${[...heard, ...(this.late ? ["Late"] : [])].map((m) => `on jobs[k]?${m} { }`).join("  ")}  on adm?Go { } }`;
    const { service, component } = load("a port", svc, comp);
    this.told = new Told(component, service); this.sem = new Sem(service, this.told, {});
    this.bounded = (new Sem(service, this.told, { brokerSearch: true }) as unknown as { room(i: number): number }).room(0) !== Infinity;
    (this.sem as unknown as { faults: { kind: string }[] }).faults.forEach((f, i) => { this.fb[f.kind] ??= i; });
    const w = this.sem as unknown as { lateComes(c: Conv): boolean }, was = w.lateComes.bind(this.sem); this.strict = was; w.lateComes = (c) => !!c.rd?.l && !c.rd.g;
    this.msgs = heard; this.keys = Array.from({ length: p.keys }, (_x, i) => `#${i + 1}`);
    this.add((this.sem.initial() as { state: State }).state, 0);
  }
  conv(n: number, k: number): Conv | undefined { return this.nodes[n].s.cv![0].find((c) => c.k === this.keys[k]); }
  /** Whether rule 10, as `E` has it, lets the late `Ack` come */
  comes(n: number, k: number): boolean { const c = this.conv(n, k); return !!c && this.strict(c); }
  /** The states with their ids in the order in which they are met, since an id is a name; `charged`: the conversations for which a `dup` was spent since they last waited */
  add(s: State, charged: number): number {
    const names = new Map<unknown, number>(), id = (x: unknown) => { if (!names.has(x)) names.set(x, names.size + 1); return names.get(x)!; };
    s.last = s.last.map(() => null) as State["last"];
    s.cv![0].sort((x, y) => (String(x.k) < String(y.k) ? -1 : 1));
    const walk = (o: unknown): unknown => (Array.isArray(o) ? o.map(walk) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, v]) => [k, k === "id" && typeof v === "number" ? id(v) : walk(v)])) : o);
    const t = walk({ ...s, cv: s.cv, dd: s.dd }) as State, text = JSON.stringify([charged, t.cv, t.dd, t.fb, t.ci, t.co]);
    let at = this.index.get(text); if (at === undefined) { at = this.nodes.length; this.index.set(text, at); this.nodes.push({ s: t, id: at, charged }); } return at;
  }
  /** What the component may send in its state `mv`, up to `sends` messages */
  private sequences(mv: string): string[][] {
    let r = this.says.get(mv); if (r) return r; r = [[]]; const trans = (this.sem as unknown as { ports: { contract: { trans: Map<string, Map<string, string>> } }[] }).ports[0].contract.trans;
    const go = (st: string, l: string[]) => { if (l.length >= this.p.sends) return; for (const [dm, to] of trans.get(st) ?? []) if (dm[0] === "!") { r!.push([...l, dm.slice(1)]); go(to, [...l, dm.slice(1)]); } };
    go(mv, []); this.says.set(mv, r); return r;
  }
  private try(s: State, a: Action, say: string[] = [], key = ""): StepResult | null {
    this.told.next = say.map((msg) => ({ port: "jobs", msg, args: [], key })) as unknown as Send[];
    try { return this.sem.step(s, { ...a, watch: [], order: [] } as Action, [], { clock: (n) => new AnyTime(n, 1) }); } catch (e) { if (!/^\w+ \w+(\[[^\]]*\])?(: |( \w+)? is not enabled)/.test((e as Error).message)) throw e; return null; }
  }
  /** The step `a` out of the state `n`, or null where it is not one */
  step(n: number, a: Act): Edge | null {
    const { s, charged } = this.nodes[n], key = this.keys[a.k], port = "jobs", c = this.conv(n, a.k); let r: StepResult | null, say = a.say ? a.say.split(" ") : [];
    if (a.t === "go") { const q = this.try(s, { type: "env_send", port: "adm", msg: "Go", values: [] } as unknown as Action); if (q?.k !== "ok") return null; r = this.try(q.state, { type: "deliver", port: "adm" } as Action, say, key); }
    else r = this.try(s, { type: a.t, port, key, ...(a.m ? { msg: a.m, values: [] } : {}), ...(a.t === "lose" || a.t === "dup" ? { queue: a.q === "ci" ? "to_component" : "from_component", index: a.i } : a.i ? { index: a.i } : {}), ...(a.how ? { late_ack: a.how } : {}) } as unknown as Action, say, key);
    if (!r) return null;
    const ev = JSON.stringify("events" in r ? r.events : []) ; if (r.k !== "ok") return { a, to: -1, ev, bad: r.k === "violation" ? r.kind : r.k };
    const y = r.state.cv![0].find((x) => x.k === key), waits = !y || (!y.o && !y.ci.length && !y.co.length), paid = this.fb.dup !== undefined && r.state.fb[this.fb.dup] < s.fb[this.fb.dup]; void c;
    return { a, to: this.add(r.state, waits ? charged & ~(1 << a.k) : paid ? charged | (1 << a.k) : charged), ev };
  }
  edges(n: number): Edge[] {
    const node = this.nodes[n]; if (node.edges) return node.edges; const out: Edge[] = [], push = (a: Act) => { const e = this.step(n, a); if (e) out.push(e); return e; };
    for (let k = 0; k < this.keys.length; k++) {
      const c = this.conv(n, k);
      for (const m of this.msgs) { push({ t: "env_send", k, m }); }
      for (const say of this.sequences(c?.mv ?? "R")) if (say.length) push({ t: "go", k, say: say.join(" ") });
      if (this.late) push({ t: "timeout", k, m: "Late" });
      if (!c) continue; const few = c.ci.length + c.co.length < this.most; if (!few) this.held++;
      if (few) { push({ t: "redeliver", k }); push({ t: "resend", k }); }
      c.ci.forEach((m, i) => {
        // (what the component may say depends on the state that the message leads to)
        const to = (this.sem as unknown as { ports: { contract: { trans: Map<string, Map<string, string>> } }[] }).ports[0].contract.trans.get(c.mv)?.get("?" + m.m);
        if (push({ t: "deliver", k, i }) && to) for (const say of this.sequences(to)) if (say.length) push({ t: "deliver", k, i, say: say.join(" ") });
        push({ t: "lose", k, q: "ci", i }); if (few) push({ t: "dup", k, q: "ci", i });
      });
      c.co.forEach((_m, i) => { push({ t: "env_receive", k, i }); push({ t: "lose", k, q: "co", i }); if (few) push({ t: "dup", k, q: "co", i }); });
      if (c.co.length) push({ t: "env_receive", k, how: "passed" });
      push({ t: "env_receive", k, how: "taken" });
    }
    return (node.edges = out);
  }
}

interface Met { states: number; windows: number; plans: number; pairs: number; comes: number; same: number; saved: number; full: number; left: number; cut: number; charged: number; most: number }
const none = (): Met => ({ states: 0, windows: 0, plans: 0, pairs: 0, comes: 0, same: 0, saved: 0, full: 0, left: 0, cut: 0, charged: 0, most: 0 });
/** One of the ways in which the first run settles an answer: the broker takes it, takes it past a marked `Ack`, or it is lost or its time ends; or the late `Ack` comes after all */
type Settle = { x: number; how: "take" | "past" | "lose" | "come" };
const said = (a: Act) => `${a.t}${a.k ? ` of key ${a.k + 1}` : ""}${a.q ? ` ${a.q}` : ""}${a.i ? ` ${a.i}` : ""}${a.m ? ` ${a.m}` : ""}${a.how ? ` ${a.how}` : ""}${a.say ? ` (${a.say})` : ""}`;
const isSettle = (a: Act) => (a.t === "env_receive" && a.how !== "taken") || (a.t === "lose" && a.q === "co");
/** The step that settles `x` in the state `n`, where the queue has the answers `q` */
function settle(g: Graph, n: number, k: number, q: number[], s: Settle): { e: Edge | null; q: number[] } {
  if (s.how === "come") return { e: g.step(n, { t: "env_receive", k, how: "taken" }), q };
  const i = q.indexOf(s.x); if (i < 0) return { e: null, q };
  const past = s.how === "past" && i === 0 && !!g.conv(n, k)?.rd?.l && !g.conv(n, k)!.rd!.g;
  return { e: g.step(n, s.how === "lose" ? { t: "lose", k, q: "co", i } : past ? { t: "env_receive", k, how: "passed" } : { t: "env_receive", k, i }), q: q.filter((y) => y !== s.x) };
}
/** Whether the second state is the first one, but for budgets that have more left and, with a `loss` saved, a mark on the message */
function alike(g: Graph, s: number, u: number, k: number, met: Met): string | null {
  if (s === u) { met.same++; return null; }
  const x = g.nodes[s].s, y = g.nodes[u].s, text = (z: State, mark: boolean, ev = false) => JSON.stringify([z.cv![0].map((c) => ({ ...c, ...(c.k === g.keys[k] && c.rd && !mark ? { rd: { ...c.rd, l: undefined, g: undefined } } : {}), last: c.last?.g ? null : c.last, ...(ev && c.k === g.keys[k] && !c.rd ? { ev: "" } : {}) })), z.dd?.filter((r) => z.cv![0].some((c) => c.k === r.k && [c.rd, ...c.ci].some((m) => m?.id === r.id)))]);
  // (`last`, once stale, is read by a `resend` alone, and the record of a message that is over by a copy of it: both cost a `dup`, which makes the conversation one that stays as it is)
  if (y.fb.some((b, i) => b < x.fb[i])) return `a budget has less left: ${y.fb}, not ${x.fb}`;
  if (text(x, true) === text(y, true)) { met.same++; return null; }
  if (text(x, false) === text(y, false) && g.fb.loss !== undefined && y.fb[g.fb.loss] > x.fb[g.fb.loss]) { met.saved++; return null; }
  return `another state: ${text(y, true)}, not ${text(x, true)}`;
}
type Wrong = "" | "the late Ack first" | "the late Ack stays" | "rule 10 as it is" | "in the order they were sent";
/** Lemma C: null, or a window in which the move does not give the same run */
function lemmaC(g: Graph, met: Met = none(), wrong: Wrong = "", limit = Infinity): string | null {
  const opened = new Set<string>();
  for (let n = 0; n < g.nodes.length; n++) {
    if (n >= limit) { met.cut++; break; }
    met.states++;
    for (const e of g.edges(n)) {
      if (e.to < 0) continue; const k = e.a.k, was = g.conv(n, k), c = g.conv(e.to, k); if (!c || c.o || c.ci.length || !c.co.length || (g.nodes[e.to].charged >> k & 1)) continue;
      if (was && !was.o && !was.ci.length && was.co.length >= c.co.length) continue; // (it held no place before this step either)
      const name = `${e.to} ${k}`; if (opened.has(name)) continue; opened.add(name); met.windows++;
      const w = window(g, e.to, k, c.co.length, met, wrong); if (w) return `${portName(g.p)}\n  ${path(g, n)}, ${said(e.a)}: ${w}`;
    }
  }
  met.most += g.held; return null;
}
/** The orders in which `m` answers may be settled, each with a late `Ack` that comes after all at each place, or with none */
function plans(m: number): Settle[][] {
  const out: Settle[][] = [];
  const go = (left: number[], l: Settle[], came: boolean) => {
    if (!left.length) { out.push(l); return; }
    if (!came) go(left, [...l, { x: -1, how: "come" }], true);
    for (const x of left) for (const how of ["take", "past", "lose"] as const) go(left.filter((y) => y !== x), [...l, { x, how }], came);
  };
  go(Array.from({ length: m }, (_x, i) => i), [], false); return out;
}
function window(g: Graph, start: number, k: number, m: number, met: Met, wrong: Wrong): string | null {
  const queue = Array.from({ length: m }, (_x, i) => i), c0 = g.conv(start, k)!, orders = plans(m).filter((l) => l.every((x) => (x.how !== "past" || g.p.order === "reorder") && (x.how !== "come" || c0.rd?.l || c0.co.some((y) => y.l))));
  // the first run with each order: the pair of the two states, the answers on their way in each, and how much of the order is done
  for (const plan of orders) {
    met.plans++;
    let u = start, q = queue, bad = "", list = plan;
    if (wrong === "the late Ack first") list = [...plan.filter((x) => x.how === "come"), ...plan.filter((x) => x.how !== "come")];
    if (wrong === "the late Ack stays") list = plan.filter((x) => x.how !== "come");
    if (wrong === "in the order they were sent") list = [...plan].sort((x, y) => (x.how === "come" || y.how === "come" ? 0 : x.x - y.x));
    for (const x of list) { if (x.how === "come" && wrong === "rule 10 as it is" && !g.comes(u, k)) { bad = "the late Ack may not come there"; break; } const r = settle(g, u, k, q, x); if (!r.e || r.e.to < 0 || r.e.ev !== "[]") { bad = `${x.how} ${x.x + 1} is not possible in the new run`; break; } u = r.e.to; q = r.q; }
    interface Pair { J: boolean; s: number; u: number; S: number[]; U: number[]; at: number; bad: string; from: Pair | null; a: string }
    const seen = new Set<string>(), todo: Pair[] = [{ J: true, s: start, u: bad ? -1 : u, S: queue, U: q, at: 0, bad, from: null, a: "" }];
    const trail = (p: Pair) => { const l: string[] = []; for (let y: Pair | null = p; y; y = y.from) if (y.a) l.unshift(y.a); return `${l.join(", ")} | moved: ${list.map((x) => (x.how === "come" ? "the late Ack comes" : `${x.how} ${x.x + 1}`)).join(", ")}`; };
    // the order is that of the first run: all of it is done, or what is left is never settled, and is then taken as it stands in the queue
    const holds = (p: Pair) => { const rest = plan.slice(p.at); return rest.every((x) => x.how === "take") && rest.map((x) => x.x).join() === p.S.filter((x) => x < m).join(); };
    for (let h = 0; h < todo.length; h++) {
      const p = todo[h]; if (p.bad && holds(p)) return `${p.bad} | ${trail(p)}`;
      if (p.at === plan.length) { const d = alike(g, p.s, p.u, k, met); if (d) return `${d} | ${trail(p)}`; continue; }
      const left = holds(p); if (left) met.left++;
      met.pairs++;
      for (const e of g.edges(p.s)) {
        const a = e.a, next = plan[p.at]; let { u, U, at, S, J } = p, bad = p.bad;
        if (a.k === k && ((a.how === "taken" && J) || (isSettle(a) && S[a.i ?? 0] < m))) {
          // one of the steps that were moved
          const how = a.how === "taken" ? "come" : a.t === "lose" ? "lose" : a.how === "passed" ? "past" : "take", x = how === "come" ? -1 : S[a.i ?? 0];
          if (next.how !== how || next.x !== x) continue;
          if (how === "come") met.comes++; else S = S.filter((y) => y !== x); at++;
        } else {
          if (e.to >= 0 && g.nodes[e.to].charged >> k & 1) { met.charged++; continue; } // (a `dup` is spent: the conversation is one that stays as it is)
          let b: Act = a;
          if (a.k === k && a.how !== "taken" && (a.t === "dup" ? a.q === "co" : isSettle(a))) { const x = S[a.i ?? 0], i = U.indexOf(x); b = { ...a, i }; if (a.how === "passed" && !(g.conv(u, k)?.rd?.l && !i)) delete b.how; if (isSettle(a)) { S = S.filter((y) => y !== x); U = U.filter((y) => y !== x); } }
          // a client that starts over leaves the stale answers behind: here the broker takes them just before, in the order of the queue, and so it does in the new run
          const behind = a.t === "env_send" && a.k === k && S.length > 0 && !g.conv(e.to, k)?.co.length;
          if (behind && !holds(p)) continue;
          if (behind) { at = plan.length; S = []; U = []; while (!bad && g.conv(u, k)?.co.length) { const y = g.step(u, { t: "env_receive", k, i: 0 }); if (!y || y.to < 0 || y.ev !== "[]") bad = "the answers left behind cannot be taken"; else u = y.to; } }
          const f = bad ? null : g.step(u, b);
          if (!bad && !f && a.t === "env_send" && a.k === k && !g.conv(u, k)) { return `${said(a)}: the client can send it in the old run and not in the new one | ${trail(p)}`; }
          if (!bad && (!f || f.ev !== e.ev || f.bad !== e.bad)) { if (e.bad === "queue_full") { met.full++; continue; } bad = !f ? `${said(a)} is not possible in the new run` : `${said(a)} gives ${f.ev} ${f.bad ?? ""}, not ${e.ev} ${e.bad ?? ""}`; }
          if (e.to < 0) { if (bad && left) return `${bad} | ${trail(p)}, ${said(a)}`; continue; }
          u = bad ? -1 : f!.to;
          const more = (g.conv(e.to, k)?.co.length ?? 0) - S.length; let id = Math.max(m, ...S.map((x) => x + 1), ...U.map((x) => x + 1));
          for (let j = 0; j < more; j++) { S = [...S, id]; U = [...U, id++]; }
        }
        // (equal pairs are merged: a new answer is named by its place)
        const names = new Map<number, number>(), nm = (x: number) => { if (x < m) return x; if (!names.has(x)) names.set(x, m + names.size); return names.get(x)!; }; S = S.map(nm); U = bad ? [] : U.map(nm);
        if (!g.conv(e.to, k)?.rd) J = false;
        const text = `${J ? 1 : 0} ${e.to} ${u} ${S} ${U} ${at} ${bad ? 1 : 0}`; if (seen.has(text)) continue; seen.add(text);
        todo.push({ J, s: e.to, u, S, U, at, bad, from: p, a: said(a) });
      }
    }
  }
  return null;
}
/** A run to the state `n` */
function path(g: Graph, n: number): string {
  const from = new Map<number, [number, string]>([[0, [-1, ""]]]), todo = [0];
  for (let h = 0; h < todo.length && !from.has(n); h++) for (const e of g.nodes[todo[h]].edges ?? []) if (e.to >= 0 && !from.has(e.to)) { from.set(e.to, [todo[h], said(e.a)]); todo.push(e.to); }
  const l: string[] = []; for (let x = n; x > 0;) { const [y, a] = from.get(x) ?? [-1, "?"]; l.unshift(a); x = y; } return l.join(", ") || "the first state";
}


// (with a timeout: those with up to three transitions, and of those with four the ones with a job, an `Ack`, a `Nack` and one timeout)
const closed = [...contracts(3), ...contracts(3, true), ...contracts(4, true).filter((ts) => ts.length === 4 && ts.some((x) => x[2] === "Nack") && ts.filter((x) => x[1].startsWith("after")).length === 1)].flatMap((ts) => {
  const names = [...new Set([...ts.map((x) => x[2]), "Ack"])];
  try { const { service } = load("a contract", `type K = opaque\ncontract D { key k: K ${names.map((m) => `message ${m}`).join(" ")} queue 1 protocol { initial R ${written(ts)} } }\nservice S { provides jobs: D max 1 ${names.some((x) => x === "Late" || x === "Gone") ? "time { timer lag 0ms }" : ""} faults { redeliver on jobs } }`, `component C for S { on jobs[k]?Job { } ${names.includes("Yes") ? "on jobs[k]?Yes { }" : ""} ${names.includes("Late") ? "on jobs[k]?Late { }" : ""} }`); return clientGoesOn(service.ports[0]) ? [] : [written(ts)]; }
  catch { return []; } // (a contract that no port with a broker may have)
});
const ports = (keys: number, max: number, sends: number, queue = 1): Port[] => settings(keys, max).flatMap((s) => closed.filter((p) => !s.limit || p.includes("Nack")).map((proto) => ({ ...s, proto, sends, queue })));
/** For every `step`-th contract one of its ports, another setting for each: so the contracts with a timeout are among them, in their proportion. (A part by the number of the port had few of them) */
const some = (l: Port[], step: number): Port[] => closed.flatMap((proto, i) => { const its = i % step ? [] : l.filter((p) => p.proto === proto); return its.length ? [its[(i * 7 + 3) % its.length]] : []; });
const argv = process.argv.slice(2); let failures = 0;
const [part, parts] = (argv.find((x) => /^\d+\/\d+$/.test(x)) ?? "1/1").split("/").map(Number);
if (argv.includes("--mutations")) for (const wrong of ["the late Ack first", "the late Ack stays", "in the order they were sent"] as const) {
  let why: string | null = null; for (const [i, p] of ports(1, 1, 1).entries()) if (i % 5 === 0 && (why = lemmaC(new Graph(p), none(), wrong, 1500))) break;
  if (!why) failures++; console.log(`  ${why ? "ok  " : "FAIL"} mutation "${wrong}": ${why?.replace(/\n */g, " ").slice(0, 260) ?? "nothing fails"}`);
}
else for (const [what, l, step, limit] of (argv.includes("--wide") ? [["one key, max 1", ports(1, 1, 1), 1, Infinity], ["queue 2", ports(1, 1, 1, 2), 5, Infinity], ["two sends in a step", ports(1, 1, 2, 2), 5, 700], ["max 2", ports(1, 2, 1), 5, 1500], ["two keys", ports(2, 1, 1), 5, 60]] : [["one key, max 1", ports(1, 1, 1), 4, Infinity]]) as [string, Port[], number, number][]) {
  const met = none(), its = step === 1 ? l : some(l, step); let n = 0, late = 0, cut = 0, why: string | null = null;
  for (let i = part - 1; i < its.length && !why; i += parts) { const was = met.cut; why = lemmaC(new Graph(its[i]), met, "", limit); n++; if (its[i].proto.includes("after")) late++; if (met.cut > was) cut++; }
  if (why) failures++; console.log(`  ${why ? `FAIL ${what}: ${why}` : `ok   ${what}: ${n} of ${l.length} ports of ${closed.length} contracts, ${late} of the ${n} with a timeout, ${n - cut} to their end${cut ? `, ${cut} up to ${limit} states` : ""}; ${met.windows} windows, ${met.pairs} pairs; left out: ${met.full} full queues, ${met.charged} steps of a conversation with a dup, ${met.most} states with four messages`}`);
}
if (failures) { console.error(`${failures} failures`); process.exit(1); }
