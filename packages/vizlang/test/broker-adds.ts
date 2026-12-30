// A broker only adds runs: whatever a component can meet on a port without `redeliver`, it can meet with it, except where docs/spec.md says that a broker takes a run away. So a violation that a program
// has without a broker is found with one, and this needs no idea of what a client is. `viz check` proves something on the ports alone whose contract passes `clientGoesOn` (src/check/explore.ts).
//
// The contracts are enumerated, not drawn. The component is the most general one: in each step it sends any messages that its protocol allows. What it meets in a run is the list of its steps, each with its
// events. `missing` follows every run without a broker beside *all* the runs with one that have the same steps so far, so there is no bound on the length of a run.
import { ConcreteClock, Semantics, type State, type Action, type StepResult } from "../src/run/step.js";
import { DslComponent } from "../src/check/impl.js";
import type { Send } from "../src/check/impl.js";
import { load } from "./broker-corpus.js";

export interface Setting { queue: number; order: "" | "order none"; faults: string; limit: number; keys: number; max: number; dedup?: boolean }
type Dir = "?" | "!" | "after 1s ?" | "after 1s !";
export type T = [from: string, dir: Dir, msg: string, to: string];
export const text = (ts: T[]): string => ts.map((t) => `${t[0]} ${t[1]} ${t[2]} -> ${t[3]}`).join("  ");

/** The time of these ports is left out: a timeout may fire at any moment while its state lasts, or never. So each run in time is one of these, with a broker and without one: a timeout is due by the state of the component alone, which is the same in both */
export class AnyTime extends ConcreteClock { override make() { return 0; } override require() { return true; } }
/** The contracts with a first job and an `Ack`, and in all at most `most` transitions, on the start R, two states more and an end. With `timed`, those that have a timeout: one of the component (`Late`), one of the client (`Gone`), or both, from any of the three states, to the end
 *  (`type.timeout_not_final`: it leads nowhere else, so not to the start) */
export function contracts(most: number, timed = false): T[][] {
  const slots: [string, Dir, string][] = []; for (const st of ["R", "A", "B"]) for (const [d, m] of [["?", "Job"], ["?", "Yes"], ["!", "Ack"], ["!", "Nack"], ["!", "Part"]] as const) if (st !== "R" || m !== "Job") slots.push([st, d, m]);
  if (timed) for (const st of ["R", "A", "B"]) slots.push([st, "after 1s ?", "Late"], [st, "after 1s !", "Gone"]);
  const out: T[][] = [], seen = new Set<string>();
  const go = (at: number, l: T[]) => {
    if (l.some((t) => t[2] === "Ack") && reached(l) && (!timed || l.some((t) => t[1].startsWith("after")))) { const a = [text(l), text(l.map((t) => t.map((x) => (x === "A" ? "B" : x === "B" ? "A" : x)) as T).sort((x, y) => (text([x]) < text([y]) ? -1 : 1)))]; if (!seen.has(a[0])) { seen.add(a[0]); out.push(l); } }
    if (l.length === most) return;
    for (let i = at; i < slots.length; i++) for (const to of slots[i][1].startsWith("after") ? ["E"] : ["R", "A", "B", "E"]) go(i + 1, [...l, [...slots[i], to]]);
  };
  go(0, [["R", "?", "Job", "A"]]); return out;
}
const reached = (l: T[]): boolean => { const s = new Set(["R"]); for (const x of s) for (const t of l) if (t[0] === x) s.add(t[3]); return l.every((t) => s.has(t[0])); };

class Told extends DslComponent {
  next: Send[] = [];
  override run(vars: Parameters<DslComponent["run"]>[0]) { return { vars, sends: this.next.map((x) => ({ ...x, args: [...x.args] })) }; }
}
interface Edge { to: number; ev: string; bad: string; sent?: string; got?: string; k?: number; past?: boolean; start?: boolean; move?: (w: Way) => Way }
/** Of one conversation without a broker: for each message on its way whether it is of the client's last message (`n`) or of an earlier one (`x`), as a broker would know it; and the component's conversation */
interface Way { in: string; out: string; at: string }
const cut = (s: string, i: number) => s.slice(0, i) + s.slice(i + 1);
/** Every state of the port with the most general component, each with its steps; a dead letter, which no program without a broker can name, is a step that the component does not see */
export class Runs {
  readonly sem: Semantics; private told: Told; private nodes: { s: State; edges?: Edge[]; still?: number[] }[] = []; private index = new Map<string, number>(); private keys: string[]; private heard: string[]; private says = new Map<string, string[][]>(); private late: boolean;
  readonly trans: Map<string, Map<string, string>>;
  constructor(ts: T[], readonly x: Setting, broker: boolean, Sem: typeof Semantics = Semantics) {
    const names = [...new Set([...ts.map((t) => t[2]), "Ack", ...(x.limit ? ["Nack"] : [])])]; this.heard = [...new Set(ts.filter((t) => t[1] === "?").map((t) => t[2]))];
    this.late = ts.some((t) => t[1] === "after 1s ?");
    const faults = [...(broker ? [`redeliver on jobs${x.limit ? `, dead_letter ${x.limit} on jobs` : ""}`] : []), ...(x.faults ? [x.faults] : [])].join(", ");
    const { service, component } = load("a port", `type K = opaque
contract D { key k: K  ${names.map((n) => `message ${n}`).join("  ")}  queue ${x.queue}  ${x.order}  protocol { initial R  ${text(ts)} } }
contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }
service S { provides jobs: D max ${x.max}${x.dedup ? " dedup" : ""}  provides adm: Adm  ${ts.some((t) => t[1].startsWith("after")) ? "time { timer lag 0ms }  " : ""}${faults ? `faults { ${faults} }` : ""} }`, `component C for S { ${this.heard.map((m) => `on jobs[k]?${m} { }`).join("  ")}  ${this.late ? "on jobs[k]?Late { }  " : ""}on adm?Go { } }`);
    this.told = new Told(component, service); this.sem = new Sem(service, this.told, {}); this.keys = Array.from({ length: x.keys }, (_y, i) => `#${i + 1}`);
    this.trans = (this.sem as unknown as { ports: { contract: { trans: Map<string, Map<string, string>> } }[] }).ports[0].contract.trans;
    this.add((this.sem.initial() as { state: State }).state);
  }
  get size() { return this.nodes.length; }
  private add(s: State): number {
    const ids = new Map<unknown, number>(), id = (v: unknown) => { if (!ids.has(v)) ids.set(v, ids.size + 1); return ids.get(v)!; };
    s.last = s.last.map(() => null) as State["last"]; s.cv![0].sort((a, b) => (String(a.k) < String(b.k) ? -1 : 1));
    const walk = (o: unknown): unknown => (Array.isArray(o) ? o.map(walk) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, k === "id" && typeof v === "number" ? id(v) : walk(v)])) : o);
    const t = walk(s) as State, name = JSON.stringify([t.cv, t.dd, t.fb, t.ci, t.co]); let at = this.index.get(name); if (at === undefined) { at = this.nodes.length; this.index.set(name, at); this.nodes.push({ s: t }); } return at;
  }
  private sequences(st: string): string[][] {
    let r = this.says.get(st); if (r) return r; r = [[]];
    const go = (at: string, l: string[]) => { if (l.length < 2) for (const [dm, to] of this.trans.get(at) ?? []) if (dm[0] === "!") { r!.push([...l, dm.slice(1)]); go(to, [...l, dm.slice(1)]); } };
    go(st, []); this.says.set(st, r); return r;
  }
  private try(s: State, a: Record<string, unknown>, say: string[] = [], key = ""): StepResult | null {
    this.told.next = say.map((msg) => ({ port: "jobs", msg, args: [], key })) as unknown as Send[];
    try { return this.sem.step(s, { ...a, watch: [], order: [] } as unknown as Action, [], { clock: (n) => new AnyTime(n, 1) }); } catch (e) { if (!/^\w+ \w+(\[[^\]]*\])?(: |( \w+)? is not enabled)/.test((e as Error).message)) throw e; return null; }
  }
  edges(n: number): Edge[] {
    const node = this.nodes[n]; if (node.edges) return node.edges; const out: Edge[] = [], port = "jobs", { s } = node;
    const push = (r: StepResult | null, more: Partial<Edge> = {}) => {
      if (!r) return; const l = ("events" in r ? r.events : []) as { msg: string; dir: string; port: string; key?: unknown }[], ev = l.filter((e) => e.msg !== "DeadLetter").map((e) => `${e.port}${this.x.keys > 1 && e.key ? `[${String(e.key)}]` : ""}${e.dir}${e.msg}`).join(" ");
      out.push(r.k === "ok" ? { to: this.add(r.state), ev, bad: "" } : { to: -1, ev, bad: r.k !== "violation" ? r.k : r.kind === "queue_full" ? `queue_full by ${(r as { attempted?: { msg: string } }).attempted?.msg}` : r.kind });
      Object.assign(out.at(-1)!, more);
    };
    const go = this.try(s, { type: "env_send", port: "adm", msg: "Go", values: [] });
    for (const [k, key] of this.keys.entries()) {
      const c = s.cv![0].find((y) => y.k === key);
      for (const msg of this.heard) push(this.try(s, { type: "env_send", port, key, msg, values: [] }), { k, sent: msg, past: !!c && c.ci.length + c.co.length > 0 });
      if (go?.k === "ok") for (const say of this.sequences(c?.mv ?? "R")) if (say.length) push(this.try(go.state, { type: "deliver", port: "adm" }, say, key), { k, move: (w) => ({ ...w, out: w.out + (c?.o === 1 ? w.at : "x").repeat(say.length) }) });
      if (!c) continue;
      // (without a broker a timeout discards what is on its way)
      if (this.late) push(this.try(s, { type: "timeout", port, key, msg: "Late" }), { k, start: c.mv === "R", move: () => ({ in: "", out: "", at: "x" }) });
      push(this.try(s, { type: "redeliver", port, key }));
      if (c.ci.length + c.co.length < 4) push(this.try(s, { type: "resend", port, key }), { k, move: (w) => ({ ...w, in: w.in + "n" }) });
      c.ci.forEach((m, index) => { for (const say of this.sequences(this.trans.get(c.mv)?.get("?" + m.m) ?? "")) push(this.try(s, { type: "deliver", port, key, index }, say, key), { k, move: (w) => ({ in: cut(w.in, index), out: w.out + w.in[index].repeat(say.length), at: this.trans.get(c.mv)!.has("?" + m.m) ? w.in[index] : w.at }) }); }); // (a message that the component refuses opens nothing)
      c.co.forEach((m, index) => push(this.try(s, { type: "env_receive", port, key, index }), { k, got: m.m, move: (w) => ({ ...w, out: cut(w.out, index), got: w.out[index] }) as Way }));
      for (const [queue, l, at] of [["to_component", c.ci, "in"], ["from_component", c.co, "out"]] as const) l.forEach((_m, index) => {
        push(this.try(s, { type: "lose", port, key, queue, index }), { k, move: (w) => ({ ...w, [at]: cut(w[at], index) }) });
        if (c.ci.length + c.co.length < 4) push(this.try(s, { type: "dup", port, key, queue, index }), { k, move: (w) => ({ ...w, [at]: w[at] + w[at][index] }) });
      });
      for (const late_ack of ["taken", "passed"]) push(this.try(s, { type: "env_receive", port, key, late_ack }));
    }
    return (node.edges = out);
  }
  length(n: number): [number, string][] { return this.keys.map((key, k) => { const c = this.nodes[n].s.cv![0].find((y) => y.k === key); return [k, `${c?.ci.length ?? 0} ${c?.co.length ?? 0}`]; }); }
  /** Lemma P of docs/design/f9-redelivery-proof.md in each state met so far: while the broker keeps no message the client is at the start, and all the rest is stale. `missing` cannot see this by the runs: without a broker
   *  the client of the model waits at the same place, so where a real client may go on and the model's does not (`Ack -> V`, and only a timeout leaves V), the run is missing in both, and none is told */
  unlike(): string | null {
    for (const { s } of this.nodes) for (const c of s.cv![0]) if (!c.rd && (c.ev !== "R" || [...c.ci, ...c.co].some((m) => !m.g) || (c.last && !c.last.g) || (c.o === 1 && !c.gu))) return JSON.stringify(c);
    return null;
  }
  /** The states that steps lead to which the component does not see */
  still(n: number): number[] { const node = this.nodes[n]; if (node.still) return node.still; const l = new Set([n]); for (const x of l) for (const e of this.edges(x)) if (e.to >= 0 && !e.ev) l.add(e.to); return (node.still = [...l]); }
}
/** `refused`, `kept`, `ends`, `waits` and `starts`: how often each exception of docs/spec.md left a step out */
export interface Met { states: number; pairs: number; cut: number; refused: number; kept: number; ends: number; waits: number; starts: number }
export const none = (): Met => ({ states: 0, pairs: 0, cut: 0, refused: 0, kept: 0, ends: 0, waits: 0, starts: 0 });
/** The runs without a broker that no run with one has: each up to its first step that is missing, one for each such step. */
export function missing(ts: T[], x: Setting, met: Met, most = Infinity, Sem: typeof Semantics = Semantics, closed = false): { run: string[]; step: string }[] {
  const a = new Runs(ts, x, false, Sem), b = new Runs(ts, x, true, Sem), out: { run: string[]; step: string }[] = [], names = new Map<string, number>(), said = new Set<string>();
  const close = (l: Iterable<number>) => { const r = new Set<number>(); for (const n of l) for (const y of b.still(n)) r.add(y); return [...r].sort((p, q) => p - q); };
  // `owed`: for each key the message that has had no `Ack`, which a broker would keep. An `Ack` of an earlier message (`ways`) says nothing of it
  const todo: { n: number; u: number[]; owed: string[]; ways: Way[]; from: number; ev: string }[] = [], add = (n: number, u: number[], owed: string[], ways: Way[], from: number, ev: string) => { const k = `${n}|${u.join()}|${owed.join()}|${ways.map((w) => `${w.in},${w.out},${w.at}`).join()}`; if (!names.has(k)) { names.set(k, todo.length); todo.push({ n, u, owed, ways, from, ev }); } };
  // an `Ack` or a `Nack` after which the component has nothing to send
  const last = (msg: string) => (msg === "Ack" || msg === "Nack") && [...a.trans.values()].some((m) => m.has(`!${msg}`) && ![...a.trans.get(m.get(`!${msg}`)!)!.keys()].some((d) => d[0] === "!"));
  add(0, close([0]), Array.from({ length: x.keys }, () => ""), Array.from({ length: x.keys }, () => ({ in: "", out: "", at: "x" })), -1, "");
  const trail = (i: number) => { const l: string[] = []; for (let j = i; j >= 0; j = todo[j].from) if (todo[j].ev) l.unshift(todo[j].ev); return l; };
  for (let i = 0; i < todo.length; i++) {
    if (i >= most) { met.cut++; break; }
    const { n, u } = todo[i], odd = a.length(n).find(([k, l]) => l !== `${todo[i].ways[k].in.length} ${todo[i].ways[k].out.length}`); if (odd) throw new Error(`internal: the messages on their way are ${odd[1]}`);
    for (const e of a.edges(n)) {
      // exception 1: with a broker no message is refused for want of a place
      if (e.ev.includes("~Refused")) { met.refused++; continue; }
      // exception 5: with a broker a conversation that is back at the start is over, so a timeout of the initial state does not come
      if (e.start) { met.starts++; continue; }
      let { owed, ways } = todo[i];
      if (e.sent) {
        // exception 2: while the broker has a message, it sends no other with that key; it has it until the `Ack`, or until it had its deliveries, so with `dead_letter 1` it may give it up at once
        if ((x.limit !== 1 && owed[e.k!] && owed[e.k!] !== e.sent) || (x.limit === 0 && x.dedup && owed[e.k!])) { met.kept++; continue; }
        // exception 4: it sends a message again, or gives it up, when nothing of the conversation is on its way (past that: a `dup`)
        if (owed[e.k!] && e.past) { met.waits++; continue; }
        const old = (l: string) => (owed[e.k!] ? l : "x".repeat(l.length));
        ways = ways.map((w, j) => (j === e.k ? { in: old(w.in) + "n", out: old(w.out), at: old(w.at) } : w));
        owed = owed.map((y, j) => (j === e.k ? e.sent! : y));
      } else if (e.move) {
        const { got, ...w } = e.move(ways[e.k!]) as Way & { got?: string }; ways = ways.map((y, j) => (j === e.k ? w : y));
        if (e.got === "Ack" && got === "n") owed = owed.map((y, j) => (j === e.k ? "" : y));
      }
      // exception 3: an answer that ends the component's part takes no room of the queue
      if (e.bad.startsWith("queue_full by ") && last(e.bad.slice(14))) { met.ends++; continue; }
      if (!e.ev && !e.bad) { add(e.to, u, owed, ways, i, ""); continue; }
      const next = u.flatMap((y) => b.edges(y).filter((f) => f.ev === e.ev && f.bad === e.bad));
      if (!next.length) { const step = e.ev + (e.bad ? ` (${e.bad})` : ""); if (!said.has(step)) { said.add(step); out.push({ run: trail(i), step }); } continue; }
      if (e.to >= 0) add(e.to, close(next.map((f) => f.to)), owed, ways, i, e.ev);
    }
  }
  const not = closed ? b.unlike() : null; if (not) out.push({ run: [], step: `Lemma P does not hold: ${not}` });
  met.states += a.size + b.size; met.pairs += todo.length; return out;
}
