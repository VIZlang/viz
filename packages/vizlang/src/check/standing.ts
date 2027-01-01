// Time that stands still (`warning.time_stands_still`; docs/spec.md, "Time"). With a lag of 0 a timer fires at its deadline and at no later instant. One that
// its own handler starts again at that instant, `on t { start t at now }`, can so fire for ever with no time passing, and what would come later in such a run is
// not in the search. The verdict is right for the model, and says little of a clock that goes on.
//
// What is looked for is a state from which timers alone can fire for ever at one instant. Every state from which time never passes, whatever
// happens, is one or leads to one. docs/design/at14-proof.md, 5.1, has the proof, and that of the three steps here:
//   1. by the text: which deadlines a handler can start, due at once, and so on round to itself (`rounds`). Where there is none, nothing is searched;
//   2. by the graph of the search that ran: a loop of states along which one deadline starts the next (`Chain`). Where there is none, nothing is searched;
//   3. from the states of such a loop, a search of the firings at one instant, which is exact (`wayBack`).
import type { Expr, Stmt } from "../lang/ast.js";
import type { RComponent, RService } from "../lang/typecheck.js";
import { entryTimersOf } from "../run/step.js";
import type { Zone } from "./dbm.js";
import { parts } from "./two-loops.js";

/** The deadlines that can come due for ever at one instant, by the text: `names`, as an action and a trace have them (`t`, `m.t` for the timer of the entries of a map, `p?M` for a contract
 *  timeout of 0 ms), and for each those of them that its handler can start due at once. They are the ones on a way from a handler round to itself, and those that
 *  such a one leads to: any other fires a finite number of times at one instant. `known`: false for a host's own component, whose handlers have no text, so that each may start each. Null: there is none */
export function rounds(service: RService, component: RComponent, known = true): { names: string[]; starts: number[][] } | null {
  if (!service.time || service.time.lag > 0) return null;
  const outs = new Map(service.ports.map((p) => [p.name, [...(p.contract.timeouts?.values() ?? [])].flatMap((list) => list.filter((x) => x.d === 0).map((x) => `${p.name}?${x.dm.slice(1)}`))]));
  const all = [...(component.timers ?? []), ...entryTimersOf(component.vars).map((x) => nameOf(x.map, x.field)), ...new Set([...outs.values()].flat())];
  // (`now + D` is the one sum of an instant that `start … at` takes, so a sum with a duration is later than now)
  const late = (e: Expr): boolean => e.k === "dur" && e.v > 0;
  const of = (body: Stmt[]): string[] => body.flatMap((s) => (s.k === "if" ? [...of(s.then), ...of(s.else)] : s.k === "for" ? of(s.body) : s.k === "send" ? outs.get(s.port)!
    : s.k !== "start" || (s.after ? late(s.after) : s.at!.k === "bin" && s.at!.op === "+" && late(s.at!.r)) ? [] : [nameOf(s.timer, s.field)]));
  const starts = new Map([...component.handlers.values()].map((h) => [h.timer ? nameOf(h.port, h.field) : `${h.port}?${h.msg}`, of(h.body)]));
  const from = (t: string, seen = new Set<string>()): Set<string> => {
    for (const x of known ? starts.get(t) ?? [] : all) if (!seen.has(x)) from(x, seen.add(x));
    return seen;
  };
  const kept = new Set(all.filter((t) => from(t).has(t)).flatMap((t) => [...from(t)])), names = all.filter((t) => kept.has(t));
  return names.length ? { names, starts: names.map((t) => [...new Set(known ? starts.get(t) ?? [] : all)].map((x) => names.indexOf(x))) } : null;
}
const nameOf = (timer: string, field?: string): string => (field === undefined ? timer : `${timer}.${field}`);

/** The graph of the search for a chain of deadlines, each started, due at once, by the one before it. A node is a stored state and the deadline of `names` that the
 *  chain waits for there. A firing of another leaves it due; its own firing goes on to one that its handler starts, and is marked. A run that fires for ever at one
 *  instant has such a chain, so it stays at last in a part of the graph with a marked step inside */
export class Chain {
  private readonly nodes = new Map<number, number>();
  private readonly of: number[] = [];
  private readonly to: number[][] = [];
  private readonly marked: [number, number][] = [];
  constructor(private readonly starts: number[][]) {}
  private node(state: number, name: number): number {
    const key = state * this.starts.length + name;
    let n = this.nodes.get(key);
    if (n === undefined) { this.nodes.set(key, (n = this.to.length)); this.of.push(state); this.to.push([]); }
    return n;
  }
  /** `name` fires in the stored state `from`, where it is due with the others of `due`, and leads into the stored state `to`, with those of `after` due at once */
  step(from: number, due: number[], name: number, to: number, after: number[]): void {
    for (const next of after) {
      const b = this.node(to, next);
      if (due.includes(next)) this.to[this.node(from, next)].push(b);
      if (this.starts[name].includes(next)) { const a = this.node(from, name); this.to[a].push(b); this.marked.push([a, b]); }
    }
  }
  /** The stored states of the parts that have a marked step inside */
  loops(): Set<number> {
    const part = parts(this.to), on = new Set(this.marked.filter(([a, b]) => part[a] === part[b]).map(([a]) => part[a]));
    return new Set(this.of.filter((_id, n) => on.has(part[n])));
  }
}

/** A state at the instant where it was reached: the record of its discrete part, and its zone before time passes */
export interface Place { d: number; zone: Zone }
/** The names of the deadlines that fire on a way from a place of `from` back to itself, in order, or null. `next`: what the firings at the same
 *  instant lead to, by the name of what fired. Two places with one record whose zones are equal are one: the instants of a place take finitely
 *  many orders, so a run that goes on for ever comes back. Every place is looked at once; one inside a place that leads to no such way leads to none */
export function wayBack(from: Iterable<Place>, next: (p: Place) => { name: string; to: Place }[]): string[] | null {
  const seen = new Map<number, { zone: Zone; open: boolean }[]>();
  interface Level { at: { zone: Zone; open: boolean }; out: { name: string; to: Place }[]; k: number }
  for (const first of from) {
    const way: Level[] = [];
    /** goes on to `p`, unless it is done; or the way back, when it is on the way here */
    const enter = (p: Place): string[] | null => {
      let list = seen.get(p.d);
      if (!list) seen.set(p.d, (list = []));
      for (const x of list) {
        if (!x.open) { if (p.zone.within(x.zone)) return null; continue; }
        if (p.zone.within(x.zone) && x.zone.within(p.zone)) return way.slice(way.findIndex((l) => l.at === x)).map((l) => l.out[l.k - 1].name);
      }
      const at = { zone: p.zone, open: true };
      list.push(at);
      way.push({ at, out: next(p), k: 0 });
      return null;
    };
    let found = enter(first);
    while (way.length && !found) {
      const l = way[way.length - 1];
      if (l.k < l.out.length) found = enter(l.out[l.k++].to);
      else { l.at.open = false; way.pop(); }
    }
    if (found) return found;
  }
  return null;
}
