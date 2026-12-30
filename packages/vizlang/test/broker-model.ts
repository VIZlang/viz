// A second model of a component behind a broker, written apart from src/run/step.ts and from the text of the rules
// (docs/spec.md, "Ports and brokers"): here each message that the broker keeps has a number, and each delivery and each answer has the
// number of its message, so "an answer to a message the broker is done with" is a comparison of numbers and not a mark. `compare` plays
// it against the step function of the search: the sequences of events that one gives and the other does not.
import type { Explorer } from "./broker-explorer.js";
import type { Event, State } from "../src/run/step.js";

type Answer = "Ack" | "Nack";
type Said = Answer | "Bell";
export type Transition = [from: string, dir: "?" | "!", msg: string, to: string];
/** A program: a component with a counter of 3 values, that says `table[n].says` to a job and goes to `table[n].next`. A job with no answer is kept, and `Go(k)`
 *  answers it with `go`. `limit`: `dead_letter`. */
export interface Setup { contract: Transition[]; limit?: number; loss: number; dup: number; orderNone: boolean; reorder?: number; dedup: boolean; queue: number; max: number; keys: number; bodies: number; table: { says: Said[]; next: number }[]; go: Answer[] | null; /** `Go` comes once */ once?: true; /** each job is kept, also one with an answer: `Go` says more */ all?: true; bell: boolean }

export function source(p: Setup): { svc: string; comp: string } {
  const more = p.contract.some((t) => t[2] === "More");
  const send = (x: Said, m: string) => (x === "Bell" ? "send bell!Gone" : `send jobs[${m}]!${x}`), keeps = (says: Said[]) => p.go !== null && (!!p.all || !says.some((x) => x !== "Bell"));
  const faults = ["redeliver on jobs", ...(p.limit ? [`dead_letter ${p.limit} on jobs`] : []), ...(p.loss ? [`loss ${p.loss} on jobs`] : []), ...(p.dup ? [`dup ${p.dup} on jobs`] : []), ...(p.reorder ? [`reorder ${p.reorder} on jobs`] : [])];
  const say = ({ says, next }: Setup["table"][number]) => `n = ${next}  ${says.map((x) => send(x, "m")).join("  ")}${keeps(says) ? "  add m to held" : ""}`;
  return { svc: `type K = opaque
type Body = opaque
contract Adm { message Go(k: K)  queue 1  protocol { initial I  I ? Go -> ${p.once ? "E" : "I"} } }
contract Bell { message Gone  queue 1  protocol { initial I  I ! Gone -> I } }
contract Deliver { key m: K  message Job(b: Body)  message Ack  message Nack${more ? "  message More(b: Body)" : ""}  queue ${p.queue}${p.orderNone ? "  order none" : ""}
  protocol { initial Ready  ${p.contract.map(([from, dir, msg, to]) => `${from} ${dir} ${msg} -> ${to}`).join("  ")} } }
service W { provides jobs: Deliver max ${p.max}${p.dedup ? " dedup" : ""}${p.go ? "  provides adm: Adm" : ""}${p.bell ? "  provides bell: Bell" : ""}  faults { ${faults.join(", ")} } }`,
  comp: `component C for W { var n: int[0..2] = 0${p.go ? `  var held: set K max ${p.keys}` : ""}
  on jobs[m]?Job(b) { if n == 0 { ${say(p.table[0])} } else if n == 1 { ${say(p.table[1])} } else { ${say(p.table[2])} } }${more ? "\n  on jobs[m]?More(b) { }" : ""}
  ${p.go ? `on adm?Go(k) { if k in held { remove k from held  ${p.go.map((x) => send(x, "k")).join("  ")} } }` : ""} }` };
}

/** What is on its way to the component: `copy`: made by `dup` or a redelivery (it takes no place of the queue). */
type Work = "Job" | "More";
interface Job { id: number; msg: Work; body: number; copy: boolean }
/** `late`: an `Ack` said in another step than one that took a job: the time of the delivery may be over first. `one`: that `Ack`, where the record of its message has it, and each time that it is given again from there: all of them
 *  are one answer, of which the first that comes is the answer and the rest are copies */
interface Reply { id: number; says: Answer; copy: boolean; late?: boolean; one?: boolean }
/** One key. The component: `open`, in state `at`, with message `now`. The broker: in state `side`, with message `kept`, of which it made `sent` sends; `over`: refused at the last send, so its dead letter is still to come. `last`: what `dup` copies when nothing is on its way.
 *  `after`: an `Ack` to `kept` whose time was over: it may still be taken, or the broker, which took what was said after it, refused it. */
interface Key { open: boolean; at: string; now: number; side: string; kept: { id: number; msg: Work; body: number; sent: number; over: boolean } | null; last: { id: number; msg: Work; body: number } | null; jobs: Job[]; replies: Reply[]; after: "may come" | "refused" | null }
interface World { keys: Key[]; n: number; held: boolean[]; go: number; bells: number; ids: number; loss: number; dup: number; reorder: number; record: Record<number, Answer[]> }
/** A step: the state after it (null: the queue is full, a violation), and its events. */
export interface Step<S> { to: S | null; events: string[]; /** (of the model) who makes it, when that is not a fault: `client`; `again k`, the broker sends the message of key `k` again; `late k`, it takes the late `Ack` of `k`; `comes`, the rest */ by?: string }
interface Model<S> { initial(): S; key(s: S): string; steps(s: S): Step<S>[] }
const BODY = "ab";

export class Broker implements Model<World> {
  constructor(readonly p: Setup) {}
  private move(from: string, dir: "?" | "!", msg: string): string | undefined { return this.p.contract.find((t) => t[0] === from && t[1] === dir && t[2] === msg)?.[3]; }
  private final(state: string): boolean { return !this.p.contract.some((t) => t[0] === state); }
  initial(): World {
    const key = (): Key => ({ open: false, at: "Ready", now: 0, side: "Ready", kept: null, last: null, jobs: [], replies: [], after: null });
    return { keys: Array.from({ length: this.p.keys }, key), n: 0, held: Array<boolean>(this.p.keys).fill(false), go: -1, bells: 0, ids: 0, loss: this.p.loss, dup: this.p.dup, reorder: this.p.reorder ?? 0, record: {} };
  }
  /** The state with the numbers of the messages as their places, latest first. */
  key(s: World): string {
    return JSON.stringify([s.n, s.held, s.go, s.bells, s.loss, s.dup, s.reorder, s.keys.map((c) => {
      const ids = [...new Set([...(c.kept ? [c.kept.id] : []), ...c.jobs.map((x) => x.id), ...(c.last ? [c.last.id] : [])])].sort((a, b) => b - a), at = (id: number) => ids.indexOf(id), mine = (id: number) => c.kept?.id === id;
      return [c.at, c.open, c.open && mine(c.now), c.side, c.kept && [c.kept.msg, c.kept.body, this.p.limit === undefined ? 0 : c.kept.sent, c.kept.over, at(c.kept.id), c.after], c.last && [at(c.last.id), c.last.msg, c.last.body],
        c.jobs.map((x) => [at(x.id), x.msg, x.body, x.copy]), c.replies.map((x) => [mine(x.id), x.says, x.copy, !!x.late && mine(x.id), !!x.one && mine(x.id)]), this.p.dedup ? ids.map((id) => s.record[id] ?? 0) : 0];
    })]);
  }
  /** What the component says to key `k`. `id`: the message it answers, when its answers are kept for `dedup`. */
  private say(s: World, k: number, says: Said[], events: string[], id?: number): Step<World> {
    const c = s.keys[k];
    for (const r of says) {
      if (r === "Bell") { if (s.bells) return { to: null, events: [...events, "full"] }; s.bells++; events.push("bell"); continue; }
      const to = c.open ? this.move(c.at, "!", r) : undefined;
      // (an answer after which the component can send no more needs no place in the queue)
      if (to === undefined || (this.p.contract.some((t) => t[0] === to && t[1] === "!") && c.replies.filter((x) => !x.copy).length >= this.p.queue)) return { to: null, events: [...events, "full"] };
      c.at = to;
      c.replies.push({ says: r, id: c.now, copy: false, late: r === "Ack" && id === undefined && c.kept?.id === c.now });
      events.push(`${r} ${k}`);
      if (id !== undefined && this.p.dedup) s.record[id] = [...s.record[id], r];
      // (the `Ack` of a later step is kept too, while the broker has the message: it is answered with it when it comes again)
      else if (this.p.dedup && c.replies.at(-1)!.late && !s.record[c.now].includes("Ack")) { s.record[c.now] = [...s.record[c.now], "Ack"]; c.replies.at(-1)!.one = true; }
    }
    if (c.open && (this.final(c.at) || c.at === "Ready")) { c.open = false; c.at = "Ready"; }
    return { to: s, events };
  }
  /** Whether the component owes an answer, or has a port where only it can send (the bell's, always), and nothing but a fault can happen (docs/spec.md, "Checks on a state"): a client may send at any time where the component has a place, with a key
   *  that is new; the broker need not send again a message whose time is not over; the end of the last delivery comes. */
  private stuck(s: World): boolean {
    const { p } = this, owes = (at: string) => { const x = p.contract.filter((t) => t[0] === at); return x.length > 0 && x.every((t) => t[1] === "!"); };
    if (!(p.bell || s.keys.some((c) => c.open && owes(c.at))) || s.keys.some((c) => c.jobs.length || c.replies.length)) return false;
    return this.dies(s, s.keys.flatMap((c, k) => (c.after ? [k] : [])));
  }
  /** Plays a broker that never takes the late `Ack`s of the keys `never`, whose time was over, and sends their messages again and again, from the state `s`: whether the same state comes again
   *  with no event, and nobody could send anything new on the way. (That it takes one of them is a step, to a state that is looked at by itself.) */
  private dies(s: World, never: number[]): boolean {
    const seen = new Set<string>(), take = (by: string): World | "event" | null => { const m = this.moves(s).find((x) => x.by === by); return !m ? null : m.events.length || !m.to ? "event" : m.to; };
    for (const k of never) { s = structuredClone(s); s.keys[k].after = "refused"; }
    const news = () => s.keys.filter((c) => c.open).length < this.p.max || this.moves(s).some((x) => x.by === "client");
    while (!seen.has(this.key(s))) {
      seen.add(this.key(s));
      if (news()) return false;
      for (const k of ["", ...never.map((x) => `again ${x}`)]) { // (what comes by itself, and each message sent again, with what comes of that)
        for (let to = k ? take(k) : take("comes"); to; to = take("comes")) { if (to === "event") return false; s = to; if (news()) return false; }
      }
    }
    return true;
  }
  /** Where the broker's side of `c` is once it takes the `Ack` of its message */
  private acked(c: Key): string { const to = this.move(c.side, "!", "Ack"); return to !== undefined && !this.final(to) ? to : "Ready"; }
  /** (a deadlock is a second step with no state after it: the run goes on, as a fault may follow) */
  steps(was: World): Step<World>[] { return this.moves(was).flatMap((x) => (x.to && this.stuck(x.to) ? [x, { to: null, events: [...x.events, "deadlock"] }] : [x])); }
  private moves(was: World): Step<World>[] {
    const { p } = this, out: Step<World>[] = [], copy = () => structuredClone(was), add = (to: World, by: string, ...events: string[]) => out.push({ to, events, ...(by ? { by } : {}) });
    /** the broker is done with the message of `c` */
    const done = (c: Key) => { c.kept = null; c.after = null; c.side = "Ready"; if (c.open && c.at === "Ready") c.open = false; };
    /** whether the component has a place for a message to `c`, beside the conversations of `keys`: what is on its way holds one */
    const place = (c: Key, keys: Key[]) => c.open || keys.filter((x) => x.open || x.jobs.length).length < p.max, others = (c: Key) => was.keys.filter((x) => x !== c);
    was.keys.forEach((c0, k) => {
      const quiet = !c0.open && !c0.jobs.length && !c0.replies.length;
      if (quiet && !c0.kept) { c0.side = "Ready"; c0.last = null; } // (nothing is left of the last message)
      // a new message: the broker keeps none of the key, whether the component still works on one that it gave up or not
      for (const msg of ["Job", "More"] as const) if (!c0.kept && place(c0, was.keys) && this.move(c0.side, "?", msg) && c0.jobs.filter((x) => !x.copy).length < p.queue) for (let body = 0; body < p.bodies; body++) {
        const s = copy(), c = s.keys[k], id = ++s.ids;
        c.kept = { id, msg, body, sent: 1, over: false };
        c.side = this.move(c.side, "?", msg)!;
        c.last = { id, msg, body };
        c.jobs.push({ id, msg, body, copy: false });
        add(s, "client");
      }
      if (c0.kept) {
        const { sent, msg, body, id, over } = c0.kept, last = p.limit !== undefined && sent >= p.limit, crossing = c0.jobs.length > 0 || c0.replies.length > 0;
        if (over || (last && (!crossing || was.dup))) { // given up: at once after a last refusal, else past what is on its way at the cost of a dup
          const s = copy();
          if (!over && crossing) s.dup--;
          done(s.keys[k]);
          add(s, over || !crossing ? "comes" : "", `dead ${k}${BODY[body]}`);
        } else if (!last && place(c0, others(c0)) && (!crossing || was.dup)) { // sent again
          const s = copy(), c = s.keys[k];
          if (crossing) s.dup--;
          c.kept!.sent++;
          c.jobs.push({ id, msg, body, copy: true });
          c.side = this.move(c.side, "?", msg) ?? c.side;
          add(s, crossing ? "" : `again ${k}`);
        }
      }
      const at = (q: unknown[]) => (p.orderNone || was.reorder ? q.map((_x, i) => i) : q.length ? [0] : []), taken = (s: World, i: number) => { if (i && !p.orderNone) s.reorder--; };
      if (c0.open || was.keys.filter((x) => x.open).length < p.max) for (const i of at(c0.jobs)) { // the component takes a job (one that finds no place waits)
        const s = copy(), c = s.keys[k], [m] = c.jobs.splice(i, 1);
        taken(s, i);
        if (p.dedup && s.record[m.id]) { for (const says of s.record[m.id]) c.replies.push({ says, id: m.id, copy: true, ...(says === "Ack" && c.replies.some((x) => x.one && !x.copy && x.id === m.id) ? { one: true } : {}) }); add(s, "comes"); continue; }
        const to = this.move(c.open ? c.at : "Ready", "?", m.msg);
        if (to === undefined) { add(s, "comes"); continue; } // (a copy, dropped)
        Object.assign(c, { open: true, at: to, now: m.id });
        if (c.after === "refused" && c.kept?.id === m.id) c.after = null; // (the worker has the job again: what it says next is new)
        if (m.msg === "More") { if (p.dedup) s.record[m.id] = []; out.push({ ...this.say(s, k, [], [`more ${k}${BODY[m.body]}`], m.id), by: "comes" }); continue; }
        const { says, next } = p.table[s.n];
        s.n = next;
        if (p.go && (p.all || !says.some((x) => x !== "Bell"))) s.held[k] = true;
        if (p.dedup) s.record[m.id] = [];
        out.push({ ...this.say(s, k, says, [`job ${k}${BODY[m.body]}`], m.id), by: "comes" });
      }
      // the broker takes an answer. `before`: an older `Ack`, whose time was over, stays on its way, which is one `reorder`
      for (const i of at(c0.replies)) for (const before of i === 0 && c0.after === "may come" && was.reorder && !p.orderNone ? [false, true] : [false]) {
        const s = copy(), c = s.keys[k], [m] = c.replies.splice(i, 1), kept = c.kept;
        taken(s, i);
        if (before) s.reorder--;
        if (kept?.id === m.id) {
          const first = m.one && m.copy ? c.replies.find((x) => x.one && !x.copy) : undefined;
          if (first) { first.copy = true; m.copy = false; }
          const to = this.move(c.side, "!", m.says), next = to !== undefined && !this.final(to) ? to : "Ready";
          if (c.after && i === 0 && !before && !p.orderNone) c.after = m.copy ? "refused" : null;
          if (m.says === "Ack") { c.kept = null; c.after = null; c.side = next; }
          else if (p.limit !== undefined && kept.sent >= p.limit) { const { after } = c; done(c); c.kept = { ...kept, id: ++s.ids, over: true }; if (p.orderNone) c.after = after; } // what is left on its way is of no message now, but an `Ack` that may still come
          else if (to !== undefined) c.side = next;
        }
        add(s, i || before ? "" : "comes");
      }
      // the time of a delivery is over before the broker takes its `Ack`: that may still be taken, whatever the broker does with the job in between, also when nobody has it
      c0.replies.forEach((m, i) => { if (m.late && !m.copy && c0.kept?.id === m.id && (i === 0 || p.orderNone)) { const s = copy(), c = s.keys[k]; c.replies.splice(i, 1); c.after = "may come"; add(s, ""); } });
      if (c0.kept && c0.after === "may come") { const s = copy(), c = s.keys[k]; c.side = c0.kept.over ? "Ready" : this.acked(c); c.kept = null; c.after = null; add(s, `late ${k}`); }
      if (was.loss) for (const q of ["jobs", "replies"] as const) c0[q].forEach((_m, i) => { const s = copy(); s.keys[k][q].splice(i, 1); s.loss--; add(s, ""); });
      if (was.dup) {
        const again = <M extends Job | Reply>(q: (c: Key) => M[]) => q(c0).forEach((m) => { if (m.copy) return; const s = copy(); q(s.keys[k]).push({ ...m, copy: true, ...("one" in m ? { one: false } : {}) }); s.dup--; add(s, ""); });
        again((c) => c.jobs); again((c) => c.replies);
        if (c0.last && (!quiet || c0.kept)) { const s = copy(); s.keys[k].jobs.push({ ...c0.last, copy: true }); s.dup--; add(s, ""); }
      }
      if (p.go && was.go === -1) { const s = copy(); s.go = k; add(s, "client"); }
      if (p.go && was.go === k) { const s = copy(), had = s.held[k]; s.go = p.once ? -2 : -1; s.held[k] = false; out.push({ ...(had ? this.say(s, k, p.go, [`go ${k}`]) : { to: s, events: [`go ${k}`] }), by: "comes" }); }
    });
    if (was.bells) { const s = copy(); s.bells--; add(s, "comes"); }
    return out;
  }
}

/** The step function that the search uses, with the events under the names above. */
export class Steps implements Model<State> {
  constructor(readonly p: Setup, readonly x: Explorer) {}
  initial(): State { return this.x.initial(); }
  key(s: State): string { return JSON.stringify(s); }
  steps(s: State): Step<State>[] {
    const names = (n: number, from: number) => Array.from({ length: n }, (_x, i) => `#${i + from}`), keys = names(this.p.keys, 1), bodies = names(this.p.bodies, 8), { sem } = this.x;
    const name = (e: Event) => { const k = keys.indexOf(e.key as string); return e.port === "adm" ? `go ${keys.indexOf(e.values[0] as string)}` : e.port === "bell" ? "bell" : e.msg === "Job" || e.msg === "More" || e.msg === "DeadLetter" ? `${e.msg === "Job" ? "job" : e.msg === "More" ? "more" : "dead"} ${k}${BODY[bodies.indexOf(e.values[0] as string)]}` : `${e.msg} ${k}`; };
    return sem.enabled(s, (t) => ((t as { name?: string }).name === "Body" ? bodies : keys)).flatMap((a): Step<State>[] => {
      const r = sem.step(s, { ...a, watch: [], order: [] }, [], {});
      if (r.k !== "ok" && r.k !== "violation") throw new Error(`a step that gives ${r.k}`);
      const events = r.events.map(name);
      if (r.k === "violation") return [{ to: null, events: [...events, "full"] }];
      const c = sem.checkState(r.state); // (a second step, as in the model)
      return [{ to: r.state, events }, ...(c ? [{ to: null, events: [...events, c.kind] }] : [])];
    });
  }
}

/** Whether two models give the same sequences of events, up to `length` events, `pairs` pairs of sets of states and `states` states of each: null, or a
 *  sequence that one of them has and the other has not. */
export function compare<A, B>(a: Model<A>, b: Model<B>, length: number, pairs: number, states: number): { trace: string; only: "first" | "second" } | "a limit" | null {
  let over = false;
  const side = <S>(m: Model<S>) => {
    const known = new Map<string, S>(), nexts = new Map<string, Step<S>[]>();
    type Node = [state: string | null, events: string[]]; // (the events of a step that are still to be seen)
    const put = (s: S): string => { const k = m.key(s); if (!known.has(k)) { known.set(k, s); if (known.size > states) over = true; } return k; };
    const closed = (nodes: Node[]): Map<string, Node> => {
      const seen = new Map<string, Node>(), todo = [...nodes];
      while (todo.length && !over) {
        const n = todo.pop()!, id = `${n[0]}|${n[1].join()}`;
        if (seen.has(id)) continue;
        seen.set(id, n);
        if (n[1].length || n[0] === null) continue;
        let steps = nexts.get(n[0]);
        if (!steps) nexts.set(n[0], steps = m.steps(known.get(n[0])!));
        for (const x of steps) todo.push([x.to === null ? null : put(x.to), x.events]);
      }
      return seen;
    };
    const step = (set: Map<string, Node>): Map<string, Map<string, Node>> => {
      const by = new Map<string, Node[]>();
      for (const [to, [event, ...rest]] of set.values()) if (event !== undefined) by.set(event, [...(by.get(event) ?? []), [to, rest]]);
      return new Map([...by].map(([e, nodes]) => [e, closed(nodes)]));
    };
    return { start: () => closed([[put(m.initial()), []]]), step };
  };
  const sets = new Map<string, number>(), id = (x: Map<string, unknown>): number => { const k = [...x.keys()].sort().join(";"); if (!sets.has(k)) sets.set(k, sets.size); return sets.get(k)!; };
  const x = side(a), y = side(b), seen = new Set<string>();
  let level: { u: ReturnType<typeof x.start>; v: ReturnType<typeof y.start>; trace: string }[] = [{ u: x.start(), v: y.start(), trace: "" }], n = 0;
  for (let len = 0; level.length; len++) {
    const next: typeof level = [];
    for (const { u, v, trace } of level) {
      const k = `${id(u)} ${id(v)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (++n > pairs || len >= length || over) return "a limit";
      const us = x.step(u), vs = y.step(v);
      if (over) return "a limit";
      for (const e of new Set([...us.keys(), ...vs.keys()])) {
        const p = us.get(e), q = vs.get(e);
        if (!p || !q) return { trace: `${trace}, ${e}`.slice(trace ? 0 : 2), only: p ? "first" : "second" };
        next.push({ u: p, v: q, trace: trace ? `${trace}, ${e}` : e });
      }
    }
    level = next;
  }
  return null;
}
