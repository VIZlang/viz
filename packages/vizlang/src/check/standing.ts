// Time that stands still (`warning.time_stands_still`; docs/spec.md, "Time"). With a lag of 0 a timer fires at its deadline and at no later instant. One that
// its own handler starts again at that instant, `on t { start t at now }`, can so fire for ever with no time passing: nothing that comes later is in the
// search. The verdict is right for the model, and says little of a clock that goes on.
//
// What is looked for is a state from which timers alone can fire for ever at one instant. Every state from which time never passes, whatever
// happens, is one or leads to one. Time cannot pass only while a deadline is due with no lag left. Let what is due fire, and nothing else: each firing
// takes one deadline away, and a contract timeout of more than 0 ms, a timer started later than now and the end of a unit of dates are not due
// again at this instant. So the firings go on for ever only where timers start timers at once, or timeouts of 0 ms come again. (At the end of a range of
// dates nothing fires, so time that ends there is not this.)
import type { Expr, Stmt } from "../lang/ast.js";
import type { RComponent, RService } from "../lang/typecheck.js";
import type { Zone } from "./dbm.js";

/** Whether deadlines of the program can come due for ever at one instant, by its text: the lag is 0, and a handler of a timer starts a timer at an
 *  instant that may be now, and so on round to the first; or a contract has a timeout of 0 ms. Where this is false there is nothing to search for. `component`:
 *  null for a host's own, whose handlers have no text */
export function mayStand(service: RService, component: RComponent | null): boolean {
  if (!service.time || service.time.lag > 0) return false;
  if (!component || service.ports.some((p) => [...(p.contract.timeouts?.values() ?? [])].some((list) => list.some((x) => x.d === 0)))) return true;
  // (`now + D` is the one sum of an instant that `start … at` takes, so a sum with a duration is later than now)
  const late = (e: Expr): boolean => e.k === "dur" && e.v > 0;
  const starts = new Map<string, string[]>();
  const of = (body: Stmt[]): string[] => body.flatMap((s) => (s.k === "if" ? [...of(s.then), ...of(s.else)] : s.k === "for" ? of(s.body)
    : s.k !== "start" || (s.after ? late(s.after) : s.at!.k === "bin" && s.at!.op === "+" && late(s.at!.r)) ? [] : [nameOf(s.timer, s.field)]));
  for (const h of component.handlers.values()) if (h.timer) starts.set(nameOf(h.port, h.field), of(h.body));
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => (starts.get(from) ?? []).some((t) => t === to || (!seen.has(t) && reaches(t, to, seen.add(t))));
  return [...starts.keys()].some((t) => reaches(t, t));
}
/** A timer as an action and a trace name it: `t`, or `m.t` for the timer of the entries of a map */
const nameOf = (timer: string, field?: string): string => (field === undefined ? timer : `${timer}.${field}`);

/** Of a graph, the nodes from which a walk can go on for ever: what is left when those that lead to none of the others are taken away, one after
 *  the other. `next`: the nodes that each leads to */
export function endless(next: ReadonlyMap<number, ReadonlySet<number>>): Set<number> {
  const before = new Map<number, number[]>(), left = new Map<number, number>(), ends: number[] = [];
  for (const [a, to] of next) for (const b of to) {
    left.set(a, to.size);
    if (!next.has(b) && !before.has(b)) ends.push(b);
    const list = before.get(b);
    if (list) list.push(a); else before.set(b, [a]);
  }
  for (let b = ends.pop(); b !== undefined; b = ends.pop()) for (const a of before.get(b) ?? []) {
    left.set(a, left.get(a)! - 1);
    if (!left.get(a)) { left.delete(a); ends.push(a); }
  }
  return new Set(left.keys());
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
