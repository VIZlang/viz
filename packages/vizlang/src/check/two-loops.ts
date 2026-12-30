// L0-F15 (b) (docs/design/durable-l0.md, "The warning of the checker"): two services on the two ends of one contract that a contract timeout parted,
// each in a loop of its own, in which it sends more than the other takes. The search is over the product of the contract with itself; what it gives
// was played to the wait, so it is a run of two components that keep the contract, each proved alone. No verdict reads it.
import type { RContract } from "../lang/typecheck.js";

/** the messages in flight on a queue past which a service holds its peer's next one back, over `queue` (`peerFull` of runtime/index.ts) */
const ahead = (queue: number) => queue + Math.max(queue, 64);
/** the nodes the search takes up for one contract in any case; the configurations in the views of all it takes up, past which it takes up no more than
 *  those (a count, not a time: the same contract always gives the same answer); the configurations of a view; and the timeouts of a run */
const NODES = 6000, WORK = 200000, VIEW = 256, TIMEOUTS = 1;
const CLOSED = -1;

/** What is found. `timeout`: the one that parts the ends, and the end where it fires; `loops`: the moves of the end that provides, and of the other,
 *  in the order of each. `run`: what was played, for the tests: the moves to where the loops begin, and those of the loops once, which go on for ever */
export interface TwoLoops { timeout: string; at: "provides" | "requires"; loops: [string[], string[]]; run: { before: Step[]; loop: Step[] } }
/** a move of end `e` (0 provides), with the name of its message; `on`: whether the state of the end takes it */
export type Step = { e: 0 | 1; k: "send"; m: string; on: boolean } | { e: 0 | 1; k: "have"; m: string; on: boolean } | { e: 0 | 1; k: "timeout" };

/** One end: its state (`CLOSED`: no conversation), and its view: where the peer of its own model may be, and how many of its last messages that peer has
 *  not passed (`state * (queue + 1) + count`, sorted). `tail`: those messages, a character each */
export interface End { p: number; view: number[]; tail: string }
/** `way[e]`: what end `e` sent and the other has not had */
export interface Pair { ends: [End, End]; way: [string, string]; timeouts: number }
/** one move: end `e` sends `m`, has the next message (`m`), or its timeout `n` fires. What a timeout discards and the other end has all the same, late, it can as well have had before: so none
 *  of it comes after */
export type Move = { e: 0 | 1; k: "send"; m: string } | { e: 0 | 1; k: "have"; m: string } | { e: 0 | 1; k: "timeout"; n: number };

/** (Exported for test/two-loops.ts, which holds the views against the worlds of the model.) The contract as numbers: `moves[s]`, by the character of a message, the state it leads to; `sends[e]`, the characters that end `e` sends */
export class Graph {
  readonly names: string[];
  readonly moves: Map<string, number>[];
  readonly init: number;
  readonly by: [Set<string>, Set<string>] = [new Set(), new Set()];
  /** the timeouts of each state at each end: at the end that receives the message */
  readonly timeouts: [string[], string[]][];
  readonly text = new Map<string, string>();
  readonly Q: number;
  /** whether the port of the end that requires it has conversations of more keys than one, up to its `max` (the end that provides can have an instance
   *  for each key, which refuses none) */
  readonly refuses: boolean;
  constructor(ct: RContract, readonly loss: boolean) {
    this.names = [...ct.trans.keys()];
    this.Q = ct.queue;
    this.refuses = !!ct.key;
    const at = new Map(this.names.map((s, i) => [s, i])), chars = new Map<string, string>();
    this.moves = this.names.map((s) => new Map([...ct.trans.get(s)!].map(([dm, to]) => {
      if (!chars.has(dm)) { const c = String.fromCharCode(0x100 + chars.size); chars.set(dm, c); this.text.set(c, `${dm[0]} ${dm.slice(1)}`); this.by[dm[0] === "!" ? 0 : 1].add(c); }
      return [chars.get(dm)!, at.get(to)!];
    })));
    this.init = at.get(ct.initial)!;
    this.timeouts = this.names.map((s) => { const of = (d: string) => (ct.timeouts?.get(s) ?? []).filter((x) => x.dm[0] === d).map((x) => `${s} after ${x.d}ms ${x.dm[0]} ${x.dm.slice(1)} -> ${x.to}`); return [of("?"), of("!")]; });
  }
  at(p: number): Map<string, number> { return this.moves[p === CLOSED ? this.init : p]; }
  final(s: number): boolean { return !this.moves[s].size && !this.timeouts[s][0].length && !this.timeouts[s][1].length; }
  /** the state of an end after its move */
  own(s: number): number { return this.final(s) ? CLOSED : s; }

  /** Calls `f` with each place the peer of end `e` may come to from the configuration `c` with no send: it passes the messages of `tail`, in order, and
   *  each moves it or is ignored; with a `loss` budget it may also not get one */
  private passes(c: number, tail: string, f: (state: number, left: number) => void) {
    const w = this.Q + 1;
    let at = new Set([Math.trunc(c / w)]);
    for (let left = c % w; ; left--) {
      for (const s of at) f(s, left);
      if (!left) return;
      const m = tail[tail.length - left], next = new Set<number>();
      for (const s of at) { const to = this.moves[s].get(m); next.add(to === undefined ? s : this.back(to)); if (this.loss) next.add(s); }
      at = next;
    }
  }
  private back(s: number): number { return this.final(s) ? this.init : s; }
  /** the configurations after the peer of `e` sent `m` from one of `x.view`; with `sure`, without those that the model may not have: a peer that sends from
   *  the middle of a conversation of which nothing is on its way, and which the component closed */
  sent(e: 0 | 1, x: End, m: string, sure = false): number[] {
    const out = new Set<number>();
    for (const c of x.view) this.passes(c, x.tail, (s, left) => { if (sure && x.p === CLOSED && !left && s !== this.init) return; const to = this.moves[s].get(m); if (to !== undefined) out.add(this.back(to) * (this.Q + 1) + left); });
    return [...out];
  }
  /** `x` with what its component is not told of: a message that its state turns away; an opening refused at `max`, for a conversation of another key. (In the model the peer of a
   *  closed conversation starts again once nothing is on its way: the view has that peer, as it has the one that passes each message before it sends.) Null: too many */
  end(e: 0 | 1, p: number, view: number[], tail: string): End | null {
    const all = new Set(view), mine = this.at(p);
    for (const c of all) {
      if (all.size > VIEW) return null;
      this.passes(c, tail, (s, left) => { for (const [m, to] of this.moves[s]) if (this.by[1 - e].has(m) && (!mine.has(m) || (this.refuses && e === 1 && p === CLOSED))) all.add(this.back(to) * (this.Q + 1) + left); });
    }
    const sorted = [...all].sort((a, b) => a - b), most = Math.max(...sorted.map((c) => c % (this.Q + 1)));
    return { p, view: sorted, tail: most ? tail.slice(-most) : "" };
  }
  /** an end before all, as its runtime has it */
  none(): End { return { p: CLOSED, view: [this.init * (this.Q + 1)], tail: "" }; }
  start(): Pair { const x = (e: 0 | 1) => this.end(e, CLOSED, [this.init * (this.Q + 1)], "")!; return { ends: [x(0), x(1)], way: ["", ""], timeouts: 0 }; }

  /** the pair after `v`, or null where the move cannot be made: the state has no such send, a peer of the end's own model may have no room, or its
   *  model has no peer that sends what comes */
  step(s: Pair, v: Move): Pair | null {
    const { e } = v, x = s.ends[e], ends: [End, End] = [...s.ends], way: [string, string] = [...s.way];
    let to: End | null = x, { timeouts } = s;
    if (v.k === "send") {
      const at = this.at(x.p).get(v.m), w = this.Q + 1;
      if (at === undefined || x.view.some((c) => c % w === this.Q)) return null;
      to = this.end(e, this.own(at), x.view.map((c) => c + 1), x.tail + v.m);
      way[e] += v.m;
    } else if (v.k === "have") {
      if (s.way[1 - e][0] !== v.m) return null;
      const at = this.at(x.p).get(v.m);
      way[1 - e] = way[1 - e].slice(1);
      if (at !== undefined) { const view = this.sent(e, x, v.m); to = view.length ? this.end(e, this.own(at), view, x.tail) : null; }
    } else {
      to = this.end(e, CLOSED, [this.init * (this.Q + 1)], "");
      way[e] = "";
      timeouts++;
    }
    if (!to) return null;
    ends[e] = to;
    return { ends, way, timeouts };
  }
  /** What the runtime of the end `x` knows of its peer after the move `v`, with `was` before it: as the view, but it is told of a message that is turned
   *  away, and it has nothing that the model may not have. `p`: the state of the end then. Null: no peer of the model sends what the end took */
  told(e: 0 | 1, was: End, v: Move, p: number): End | null {
    let { view, tail } = was;
    if (v.k === "timeout") return this.none();
    else if (v.k === "send") [view, tail] = [view.map((c) => c + 1), tail + v.m];
    else {
      const now = this.sent(e, was, v.m, true);
      if (!this.at(was.p).has(v.m)) view = [...new Set([...view, ...now])];
      else if (now.length) view = now; else return null;
    }
    return { p, tail, view };
  }
  moveList(s: Pair, cap: number): Move[] {
    const out: Move[] = [];
    for (const e of [0, 1] as const) {
      const { p } = s.ends[e], next = s.way[1 - e][0];
      if (next !== undefined) out.push({ e, k: "have", m: next });
      if (s.way[e].length < cap) for (const m of this.at(p).keys()) if (this.by[e].has(m)) out.push({ e, k: "send", m });
      if (p !== CLOSED && s.timeouts < TIMEOUTS) this.timeouts[p][e].forEach((_t, n) => out.push({ e, k: "timeout", n }));
    }
    return out;
  }
}

/** the two ends of `s`, without what is on its way */
const place = (s: Pair) => s.ends.map((x) => `${x.p}:${x.view.join()}:${x.tail}`).join("|");
/** The two loops of the contract `ct`, or null where none is found. `loss`: the port has a `loss` budget, which the component has to count on. */
export function twoLoops(ct: RContract, loss = false): TwoLoops | null {
  if (!ct.timeouts?.size) return null;
  const g = new Graph(ct, loss), cap = 2 * ct.queue + 4;
  interface Node { s: Pair; at: string; by: Move | null; from: Node | null }
  const first: Node = { s: g.start(), at: "", by: null, from: null };
  first.at = place(first.s);
  const seen = new Set([`${first.at}||0`]), todo = [first];
  for (let i = 0, work = 0; i < todo.length && (i < NODES || work < WORK); i++) {
    const n = todo[i];
    work += n.s.ends[0].view.length + n.s.ends[1].view.length;
    for (const by of g.moveList(n.s, cap)) {
      const s = g.step(n.s, by);
      if (!s) continue;
      const at = place(s), id = `${at}|${s.way.join("|")}|${s.timeouts}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const node: Node = { s, at, by, from: n };
      todo.push(node);
      if (!s.timeouts) continue;
      // the same two ends as before, and more on its way in both directions
      const loop: Move[] = [by];
      for (let b: Node = n; b.s.timeouts; loop.push(b.by!), b = b.from!) {
        if (b.at !== at || b.s.way[0].length >= s.way[0].length || b.s.way[1].length >= s.way[1].length) { if (b.by!.k === "timeout") break; continue; }
        const run = [...loop].reverse();
        const before: Move[] = [];
        for (let x = b; x.by; x = x.from!) before.unshift(x.by);
        if (waits(g, first.s, before, run)) {
          let part = b;
          while (part.by!.k !== "timeout") part = part.from!;
          const t = part.by as Extract<Move, { k: "timeout" }>;
          const steps = (from: Pair, moves: Move[]): Step[] => moves.map((v) => { const x: Step = v.k === "timeout" ? { e: v.e, k: v.k } : { e: v.e, k: v.k, m: g.text.get(v.m)!.slice(2), on: g.at(from.ends[v.e].p).has(v.m) }; from = g.step(from, v)!; return x; });
          return { timeout: g.timeouts[part.from!.s.ends[t.e].p][t.e][t.n], at: t.e ? "requires" : "provides", loops: [0, 1].map((e) => said(g, b.s.ends[e].p, run.filter((v) => v.e === e) as Exclude<Move, { k: "timeout" }>[])) as [string[], string[]], run: { before: steps(first.s, before), loop: steps(b.s, run) } };
        }
        if (b.by!.k === "timeout") break;
      }
    }
  }
  return null;
}

/** Plays the moves `before` from the start `s`, and then those of `run` again and again, each end in its own order and as far as it can, with the bound of the
 *  runtime: past it an end has nothing more that its state takes. Whether both then stand for ever: each with a message before it that its state takes and that a
 *  peer of its model sends, past the bound, and in a state that no timeout of its own ends. */
function waits(g: Graph, s: Pair, before: Move[], run: Move[]): boolean {
  const bound = ahead(g.Q), mine = [0, 1].map((e) => run.filter((v) => v.e === e)), at = [0, 0], told: [End, End] = [g.none(), g.none()];
  if (!mine[0].length || !mine[1].length) return false;
  const make = (v: Move): boolean => {
    const next = g.step(s, v), now = next && g.told(v.e, told[v.e], v, next.ends[v.e].p);
    if (!next || !now) return false;
    s = next;
    told[v.e] = now;
    return true;
  };
  if (!before.every(make)) return false;
  const holds = (e: number) => s.way[e].length > bound, takes = (e: number) => { const m = s.way[1 - e][0]; return m !== undefined && g.at(s.ends[e].p).has(m); };
  for (let left = 40 * (bound + 8) * run.length, moved = true; moved; ) {
    moved = false;
    for (const e of [0, 1] as const) for (;;) {
      const v = mine[e][at[e] % mine[e].length];
      if (v.k === "have" && (!s.way[1 - e] || (holds(e) && takes(e)))) break;
      if (!left-- || !make(v)) return false;
      at[e]++;
      moved = true;
    }
  }
  return ([0, 1] as const).every((e) => holds(e) && takes(e) && g.sent(e, told[e], s.way[1 - e][0], true).length > 0 && (s.ends[e].p === CLOSED || !g.timeouts[s.ends[e].p][e].length));
}

/** the moves of one end's loop from its state `p`, as the contract writes them */
function said(g: Graph, p: number, moves: { m: string }[]): string[] {
  const out: string[] = [];
  for (const { m } of moves) {
    const to = g.at(p).get(m), from = g.names[p === CLOSED ? g.init : p];
    if (to === undefined) { out.push(`${from} rejects ${g.text.get(m)!.slice(2)}`); continue; }
    out.push(`${from} ${g.text.get(m)!} -> ${g.names[to]}`);
    p = g.own(to);
  }
  // (once, where the loop goes round more than once for one of the other's)
  for (let n = 1; n < out.length; n++) if (out.length % n === 0 && out.every((x, i) => x === out[i % n])) return out.slice(0, n);
  return out;
}
