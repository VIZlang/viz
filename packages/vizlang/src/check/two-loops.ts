// L0-F15 (b) (docs/design/durable-l0.md, "The warning of the checker"): two services on the two ends of one contract that a contract timeout parted,
// each in a loop of its own, in which it sends more than the other takes. The search is over the product of the contract with itself; what it gives
// was played to the wait, so it is a run of two components that keep the contract, each proved alone. No verdict reads it.
import type { RContract } from "../lang/typecheck.js";

/** the messages in flight on a queue past which a service holds its peer's next one back, over `queue` (`peerFull` of runtime/index.ts) */
const ahead = (queue: number) => queue + Math.max(queue, 64);
/** what all the contracts of a service may cost, in steps of the searches and of their plays (a count, not a time: the same service always gets the same answer), and
 *  one play; the longest queue that the search gives the ends in any case, in place of a longer one, and the longest it gives to a contract with as many sends in a
 *  row; the configurations of a view; the timeouts of a run; and the states up to which the same proportion of messages each way in every loop leaves no wait after one timeout */
const WORK = 500_000, PLAY = 5_000, ROOM = 3, MOST = 8, VIEW = 256, TIMEOUTS = 1;
export const EVEN = 33;
const CLOSED = -1;

/** What is found. `timeout`: the one that parts the ends, and the end where it fires; `loops`: the moves of the end that provides, and of the other,
 *  in the order of each. `run`: what was played, for the tests: the moves to where the loops begin, and those of the loops once, which go on for ever */
export interface TwoLoops { timeout: string; at: "provides" | "requires"; loops: [string[], string[]]; /** the end, if there is one, that never waits once each of these states has a timeout of its own */ ends: { at: "provides" | "requires"; states: string[] } | null; /** whether the contract has few enough states for the other advice */ even: boolean; run: { before: Step[]; loop: Step[] } }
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
  /** what end `e` sends in each state, and the state it leads to */
  readonly sends: [[string, number][][], [string, number][][]];
  /** the timeouts of each state at each end: at the end that receives the message */
  readonly timeouts: [string[], string[]][];
  readonly text = new Map<string, string>();
  readonly Q: number;
  /** the steps made so far, and whether the queue has been too short for a send */
  work = 0;
  short = false;
  /** whether the port of the end that requires it has conversations of more keys than one, up to its `max` (the end that provides can have an instance
   *  for each key, which refuses none) */
  readonly refuses: boolean;
  constructor(ct: RContract, readonly loss: boolean, queue = ct.queue) {
    this.names = [...ct.trans.keys()];
    this.Q = queue;
    this.refuses = !!ct.key;
    const at = new Map(this.names.map((s, i) => [s, i])), chars = new Map<string, string>();
    this.moves = this.names.map((s) => new Map([...ct.trans.get(s)!].map(([dm, to]) => {
      if (!chars.has(dm)) { const c = String.fromCharCode(0x100 + chars.size); chars.set(dm, c); this.text.set(c, `${dm[0]} ${dm.slice(1)}`); this.by[dm[0] === "!" ? 0 : 1].add(c); }
      return [chars.get(dm)!, at.get(to)!];
    })));
    this.sends = [0, 1].map((e) => this.moves.map((ms) => [...ms].filter(([m]) => this.by[e].has(m)))) as [[string, number][][], [string, number][][]];
    for (const ms of this.moves) this.work += 2 + 2 * ms.size;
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
      this.work += at.size;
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
  /** `x` with what its component is not told of: a message that its state turns away; an opening refused at `max`, for a conversation of another key; any message, where
   *  there is a `loss` budget. (In the model the peer of a
   *  closed conversation starts again once nothing is on its way: the view has that peer, as it has the one that passes each message before it sends.) Null: too many */
  end(e: 0 | 1, p: number, view: number[], tail: string): End | null {
    const all = new Set(view), mine = this.at(p);
    for (const c of all) {
      if (all.size > VIEW) return null;
      this.passes(c, tail, (s, left) => { this.work += this.sends[1 - e][s].length; for (const [m, to] of this.sends[1 - e][s]) if (this.loss || !mine.has(m) || (this.refuses && e === 1 && p === CLOSED)) all.add(this.back(to) * (this.Q + 1) + left); });
    }
    const sorted = [...all].sort((a, b) => a - b), most = Math.max(...sorted.map((c) => c % (this.Q + 1)));
    return { p, view: sorted, tail: most ? tail.slice(-most) : "" };
  }
  /** an end before all, as its runtime has it */
  none(): End { return { p: CLOSED, view: [this.init * (this.Q + 1)], tail: "" }; }
  /** (Null: a peer may be in too many places before any message) */
  start(): Pair | null { const [a, b] = ([0, 1] as const).map((e) => this.end(e, CLOSED, [this.init * (this.Q + 1)], "")); return a && b && { ends: [a, b], way: ["", ""], timeouts: 0 }; }

  /** the pair after `v`, or null where the move cannot be made: the state has no such send, a peer of the end's own model may have no room, or its
   *  model has no peer that sends what comes */
  step(s: Pair, v: Move): Pair | null {
    const { e } = v, x = s.ends[e], ends: [End, End] = [...s.ends], way: [string, string] = [...s.way];
    this.work += 1 + x.view.length;
    let to: End | null = x, { timeouts } = s;
    if (v.k === "send") {
      const at = this.at(x.p).get(v.m), w = this.Q + 1;
      if (at === undefined) return null;
      if (x.view.some((c) => c % w === this.Q)) { this.short = true; return null; }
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
    const most = Math.max(...view.map((c) => c % (this.Q + 1)));
    return { p, tail: most ? tail.slice(-most) : "", view };
  }
  moveList(s: Pair, cap: number): Move[] {
    const out: Move[] = [];
    for (const e of [0, 1] as const) {
      // (after the timeout one order of the moves of the two is enough, for they do not depend on each other but by the words: the end whose word is the shorter moves, and
      // always has a message of the other's before it; both, where the words are as long)
      if (s.timeouts && s.way[e].length > s.way[1 - e].length) continue;
      const { p } = s.ends[e], next = s.way[1 - e][0];
      if (next !== undefined) out.push({ e, k: "have", m: next });
      if (s.way[e].length < cap) for (const [m] of this.sends[e][p === CLOSED ? this.init : p]) out.push({ e, k: "send", m });
      if (p !== CLOSED && s.timeouts < TIMEOUTS) this.timeouts[p][e].forEach((_t, n) => out.push({ e, k: "timeout", n }));
    }
    return out;
  }
}

/** The states in which end `e` can wait with a message of its peer before it that its state takes, and no timeout of its own to end that. Null: it can also wait
 *  with no conversation, or with one that is where it began */
function waitsIn(g: Graph, e: 0 | 1): number[] | null {
  const takes = (s: number) => [...g.moves[s].keys()].some((m) => g.by[1 - e].has(m));
  return takes(g.init) ? null : g.moves.flatMap((_m, s) => (takes(s) && !g.timeouts[s][e].length ? [s] : []));
}

/** the parts of a graph, by state: the states that lead to one another. A part has a lower number than those that lead to it (Tarjan, with a stack of its own) */
export function parts(to: number[][]): number[] {
  const num = to.map(() => -1), low = to.map(() => 0), part = to.map(() => -1), open: number[] = [];
  let next = 0, count = 0;
  for (let r = 0; r < to.length; r++) {
    if (num[r] >= 0) continue;
    for (const calls: [number, number][] = [[r, 0]]; calls.length; ) {
      const top = calls[calls.length - 1], [s, k] = top;
      if (!k) { num[s] = low[s] = next++; open.push(s); }
      if (k < to[s].length) {
        top[1]++;
        const x = to[s][k];
        if (num[x] < 0) calls.push([x, 0]); else if (part[x] < 0) low[s] = Math.min(low[s], num[x]);
        continue;
      }
      calls.pop();
      if (calls.length) { const [p] = calls[calls.length - 1]; low[p] = Math.min(low[p], low[s]); }
      if (low[s] === num[s]) { for (let x = -1; x !== s; ) { x = open.pop()!; part[x] = count; } count++; }
    }
  }
  return part;
}
/** the most sends of one end in a row through states that do not come again, or a few more, up to `MOST` */
function inRow(g: Graph): number {
  let most = 0;
  for (const by of g.by) {
    const to = g.moves.map((ms) => [...ms].filter(([m]) => by.has(m)).map(([, s]) => s)), part = parts(to), size: number[] = [], long: number[] = [];
    for (const p of part) size[p] = (size[p] ?? 0) + 1;
    for (const s of part.map((_p, s) => s).sort((a, b) => part[a] - part[b])) long[part[s]] = Math.max(long[part[s]] ?? 0, size[part[s]] - 1, ...to[s].filter((x) => part[x] !== part[s]).map((x) => long[part[x]] + size[part[s]]));
    most = Math.max(most, ...long);
  }
  return Math.min(most, MOST);
}
/** Whether every loop of the contract, a final state read as the initial one and the timeouts left out, has the same proportion of messages each way: in each part, the
 *  messages each way up to a state are counted along a tree, and what each other move adds to the two is of one direction */
function even(g: Graph): boolean {
  const n = g.moves.length, to = g.moves.map((ms) => [...ms].map(([m, s]): [number, 0 | 1] => [g.final(s) ? g.init : s, g.by[0].has(m) ? 0 : 1]));
  const part = parts(to.map((xs) => xs.map(([x]) => x)));
  const at: ([number, number] | undefined)[] = new Array(n).fill(undefined);
  let way: [number, number] | null = null;
  for (let r = 0; r < n; r++) {
    if (at[r]) continue;
    at[r] = [0, 0];
    for (const todo = [r]; todo.length; ) {
      const s = todo.pop()!;
      for (const [x, d] of to[s]) {
        if (part[x] !== part[s]) continue;
        const [a, b] = at[s]!, here: [number, number] = d ? [a, b + 1] : [a + 1, b], was = at[x];
        if (!was) { at[x] = here; todo.push(x); continue; }
        const add: [number, number] = [here[0] - was[0], here[1] - was[1]];
        if (!add[0] && !add[1]) continue;
        if (!way) way = add; else if (way[0] * add[1] !== way[1] * add[0]) return false;
      }
    }
  }
  return true;
}

interface Node { s: Pair; at: number; by: Move | null; from: Node | null }
/** The two loops of each contract of `list`, or null where none is found. `loss`: its port has a `loss` budget, which the component has to count on. All have one count,
 *  `WORK`: each contract gets the same, and what one leaves goes to the others, again by the same to each. So what is found on one does not depend on the order */
export function twoLoopsOf(list: { ct: RContract; loss: boolean }[], meter?: { work: number }): (TwoLoops | null)[] {
  const found: (TwoLoops | null)[] = list.map(() => null), work = list.map(() => 0);
  let open = list.map(({ ct, loss }, i) => ({ i, run: searches(ct, loss) }));
  for (let left = WORK; open.length && left >= open.length; left = WORK - work.reduce((a, b) => a + b)) {
    const to = Math.floor(left / open.length);
    open = open.filter(({ i, run }) => {
      for (const until = work[i] + to; work[i] < until; ) {
        const x = run.next();
        if (x.done) { [found[i], work[i]] = x.value; return false; }
        work[i] = x.value;
      }
      return true;
    });
  }
  if (meter) meter.work = work.reduce((a, b) => a + b, 0);
  return found;
}
/** the same of one contract */
export const twoLoops = (ct: RContract, loss = false, meter?: { work: number }): TwoLoops | null => twoLoopsOf([{ ct, loss }], meter)[0];

/** The searches of one contract: gives the steps made so far each time it can be left, and at the end what is found, and the steps */
function* searches(ct: RContract, loss: boolean): Generator<number, [TwoLoops | null, number]> {
  if (!ct.timeouts?.size) return [null, 0];
  let g = new Graph(ct, loss, 1);
  const rest = [waitsIn(g, 0), waitsIn(g, 1)], few = ct.trans.size <= EVEN;
  // an end that can wait nowhere for ever; or no two loops of which each sends more than the other takes
  if (rest.some((x) => x && !x.length) || (few && even(g))) return [null, g.work];
  const room = Math.max(ROOM, inRow(g));
  // a run of two ends with a short queue is one with a long one: so the short ones first, up to where a longer one gives no more
  for (let queue = 1; queue <= Math.min(ct.queue, room); queue++) {
    if (queue > 1) { const { work } = g; g = new Graph(ct, loss, queue); g.work += work; }
    const x = yield* search(g, ahead(ct.queue));
    if (x) {
      const e = rest.findIndex((r) => r);
      return [{ ...x, ends: e < 0 ? null : { at: e ? "requires" : "provides", states: rest[e]!.map((s) => g.names[s]) }, even: few }, g.work];
    }
    if (!g.short) break;
  }
  return [null, g.work];
}

/** The search of one queue: over the pairs, in the order of their length, with words up to `2 * queue + 4`; `bound`: that of the runtime, for the real queue */
function* search(g: Graph, bound: number): Generator<number, Omit<TwoLoops, "ends" | "even"> | null> {
  const cap = 2 * g.Q + 4, places = new Map<string, number>();
  /** the two ends of `s`, without what is on its way, as a number */
  const place = (s: Pair) => { const k = s.ends.map((x) => `${x.p}:${x.view.join()}:${x.tail}`).join("|"); let n = places.get(k); if (n === undefined) places.set(k, (n = places.size)); g.work += 4 + s.ends[0].view.length + s.ends[1].view.length; return n; };
  const s0 = g.start();
  if (!s0) return null;
  const first: Node = { s: s0, at: 0, by: null, from: null };
  first.at = place(first.s);
  const seen = new Set([`${first.at}||0`]), todo = [first];
  for (let i = 0; i < todo.length; i++) {
    const n = todo[i];
    for (const by of g.moveList(n.s, cap)) {
      yield g.work;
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
        g.work++;
        if (b.at === at && b.s.way[0].length < s.way[0].length && b.s.way[1].length < s.way[1].length) {
          const run = [...loop].reverse(), before: Node[] = [];
          for (let x = b; x.by; x = x.from!) before.unshift(x);
          if (waits(g, before, run, bound)) {
            const part = before.find((x) => x.by!.k === "timeout")!, t = part.by as Extract<Move, { k: "timeout" }>;
            const steps = (from: Pair, moves: Move[]): Step[] => moves.map((v) => { const x: Step = v.k === "timeout" ? { e: v.e, k: v.k } : { e: v.e, k: v.k, m: g.text.get(v.m)!.slice(2), on: g.at(from.ends[v.e].p).has(v.m) }; from = g.step(from, v)!; return x; });
            return { timeout: g.timeouts[part.from!.s.ends[t.e].p][t.e][t.n], at: t.e ? "requires" : "provides", loops: [0, 1].map((e) => said(g, b.s.ends[e].p, run.filter((v) => v.e === e) as Exclude<Move, { k: "timeout" }>[])) as [string[], string[]], run: { before: steps(first.s, before.map((x) => x.by!)), loop: steps(b.s, run) } };
          }
        }
        if (b.by!.k === "timeout") break;
      }
    }
  }
  return null;
}

/** what an end finds at a move of its loop: whether the move takes a message, and whether it can wait there for ever */
export type Spot = { move: 1 | -1; takes: boolean; stays: boolean };
/** Whether both ends of the last of `before` come to stand for ever if each makes its moves of `run` again and again, in its own order and as far as it can, and past
 *  `bound` messages of its own takes nothing more that its state takes: each past the bound, with a message before it that a peer of its model sends, and in a state that
 *  no timeout of its own ends. The moves of one end depend on nothing of the other but the words, and `run` brings both ends back. So the words are read once, up to where two
 *  words that go round agree for ever; an end is followed until what its runtime knows comes back; and the rest is a count of messages. */
function waits(g: Graph, before: Node[], run: Move[], bound: number): boolean {
  const until = g.work + PLAY, s = before[before.length - 1].s, told: [End, End] = [g.none(), g.none()], turn = [0, 1].map((e) => run.filter((v) => v.e === e) as Exclude<Move, { k: "timeout" }>[]);
  const word = (e: number, k: "send" | "have") => turn[e].filter((v) => v.k === k).map((v) => v.m).join("");
  for (const e of [0, 1]) {
    const sent = word(1 - e, "send"), had = word(e, "have"), way = s.way[1 - e];
    if (!had) return false;
    g.work += way.length + sent.length + had.length;
    for (let i = 0; i < way.length + sent.length + had.length; i++) if ((i < way.length ? way[i] : sent[(i - way.length) % sent.length]) !== had[i % had.length]) return false;
  }
  // (an end whose loop has no place to stay)
  for (const e of [0, 1]) {
    let { p } = s.ends[e], stays = false;
    for (const v of turn[e]) { const to = g.at(p).get(v.m); if (to === undefined) continue; if (v.k === "have" && (p === CLOSED || !g.timeouts[p][e].length)) stays = true; p = g.own(to); }
    if (!stays) return false;
  }
  for (const x of before) { const v = x.by!, now = g.told(v.e, told[v.e], v, x.s.ends[v.e].p); if (!now) return false; told[v.e] = now; }
  /** the spots of each end, and where they begin again */
  const spots: [Spot[], Spot[]] = [[], []], again = [0, 0];
  for (const e of [0, 1] as const) {
    const known = new Map<string, number>();
    for (let x = s.ends[e]; ; ) {
      const k = `${[...told[e].view].sort((a, b) => a - b).join()}:${told[e].tail}`, was = known.get(k);
      if (was !== undefined) { again[e] = was; break; }
      known.set(k, spots[e].length);
      if (g.work >= until) return false;
      for (const v of turn[e]) {
        const to = g.at(x.p).get(v.m), takes = v.k === "have" && to !== undefined;
        spots[e].push({ move: v.k === "send" ? 1 : -1, takes, stays: takes && g.sent(e, told[e], v.m, true).length > 0 && (x.p === CLOSED || !g.timeouts[x.p][e].length) });
        const p = to === undefined ? x.p : g.own(to), now = g.told(e, told[e], v, p);
        if (!now) return false;
        told[e] = now;
        x = { ...x, p };
      }
    }
    if (!spots[e].some((x, i) => i >= again[e] && x.takes)) return false;
  }
  // where every place to stand is one to stay in, they come to it whatever the bound is
  if (spots.every((xs) => xs.every((x) => !x.takes || x.stays))) return true;
  return stand(g, spots, again, s.way.map((w) => w.length) as [number, number], bound);
}
/** (Exported for test/two-loops.ts, which holds it against a plain count.) Whether both ends come to stand where each can stay, each making its moves whenever it can, by turns: `way`, the messages of each on their way. Where both are at the
 *  places at which they were before, and every answer that a count gave between would be the same again, the moves between are made as many times at once: so it
 *  takes no longer for a long queue */
export function stand(g: { work: number }, spots: [Spot[], Spot[]], again: number[], way: [number, number], bound: number): boolean {
  const at = [0, 0], until = g.work + PLAY;
  let was = { at: [-1, -1], way: [0, 0] }, left = 1, long = 1;
  // since `was`: how far each count was from giving another answer, if it goes up, and if it goes down
  let up = [Infinity, Infinity], down = [Infinity, Infinity];
  for (;;) {
    let moved = false;
    for (const e of [0, 1]) {
      const x = spots[e][at[e]], o = 1 - e;
      if (x.move < 0) {
        if (!way[o]) { up[o] = 0; continue; }
        down[o] = Math.min(down[o], way[o] - 1);
        if (x.takes) {
          if (way[e] > bound) { down[e] = Math.min(down[e], way[e] - bound - 1); continue; }
          up[e] = Math.min(up[e], bound - way[e]);
        }
        way[o]--;
      } else way[e]++;
      if (++at[e] === spots[e].length) at[e] = again[e];
      moved = true;
      if (++g.work >= until) return false;
    }
    if (!moved) return [0, 1].every((e) => way[e] > bound && spots[e][at[e]].stays);
    let times = 0;
    if (at[0] === was.at[0] && at[1] === was.at[1]) {
      const by = [way[0] - was.way[0], way[1] - was.way[1]];
      times = Math.min(...[0, 1].map((e) => (by[e] > 0 ? Math.floor(up[e] / by[e]) : by[e] < 0 ? Math.floor(down[e] / -by[e]) : Infinity)));
      if (times === Infinity) return false; // (they go on so for ever)
      for (const e of [0, 1]) way[e] += times * by[e];
    }
    // (else the same places come again later with counts that are nearer: a longer stretch is looked at each time)
    if (times || !--left) { if (!times) long *= 2; left = long; was = { at: [...at], way: [...way] }; up = [Infinity, Infinity]; down = [Infinity, Infinity]; }
  }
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
