// The measuring explorer of docs/design/item3-proof.md (section 1.3) and the graph comparison of its gate G3, over the
// step function (src/run/step.ts), without the checker's search (src/check/keyed.ts): only `canonical`, the checker's
// form of a state, is shared. For programs with keys and without time or timelines.
//
// `measure` counts the states of a breadth-first search four ways: `R`, the reference; `B`, each state replaced by the
// least canonical form over the orders of the conversations of the ports under NB (one state per orbit); `C`, the
// broker's takes of the component's replies made at once, on the ports under NC; and both. At a violation it
// finishes the level of the first one, where the checker stops at it. The layers are measured here, not made by the
// checker: a number of B or C is what the layer would search, no verdict.
//
// `graph` builds the graph `G_R` of section 3.1 in full, with its observations, and `compare` checks that a map between
// the nodes of two graphs is a functional bisimulation that preserves them (G3). In milestone M1 both sides are `R`.
import { canonical, describeProperty } from "../src/check/keyed.js";
import { DslComponent } from "../src/check/impl.js";
import { arranger } from "../src/check/broker-orbit.js";
import { brokerPorts } from "../src/check/brokers.js";
import type { OracleResult } from "../src/check/oracle.js";
import { gaps, orderedIn } from "../src/lang/ordered.js";
import type { RType, Value } from "../src/lang/typecheck.js";
import { Semantics, type Action, type Event, type State } from "../src/run/step.js";
import type { Program } from "./broker-corpus.js";

export { describeProperty };

/** One entry of a successor list: an edge to a state, a step violation, or a cut (section 3.1). */
export type Out = { k: "edge"; to: State } | { k: "violation"; what: string } | { k: "cut" };

export class Explorer {
  readonly sem: Semantics;
  private readonly colls: Set<string>;
  private readonly width: number;
  private readonly ow: number;
  /** the ports, by index, whose conversations B leaves unordered and whose replies C takes at once */
  readonly nb: number[];
  private readonly nc: number[];
  /** `Sem`: the step function of a mutated copy, for the gates' mutations. `whole`: that of `viz run`, which forgets no message that waits
   *  at a broker, and not that of the search */
  constructor(readonly p: Program, Sem: typeof Semantics = Semantics, whole = false) {
    const impl = new DslComponent(p.component, p.service), per = p.component.per;
    this.sem = new Sem(p.service, impl, { ...(per ? { per: per.type } : {}), brokerSearch: !whole });
    if (this.sem.timed || this.sem.lines.length) throw new Error(`${p.name}: the explorer takes programs without time and timelines`);
    if (!p.service.ports.some((x) => x.contract.key)) throw new Error(`${p.name}: no keyed port`);
    this.colls = new Set(impl.variables().filter((v) => v.type.k === "map" || v.type.k === "set").map((v) => v.name));
    // the new values one message of a peer can bring in, as the checker counts them
    const brings = (k: "opaque" | "ordered", keys: boolean) => Math.max(0, ...p.service.ports.flatMap((x, i) => [...x.contract.messages.values()]
      .filter((m) => x.contract.msgDir.get(m.name) === Semantics.peerSendDir(x))
      .map((m) => m.fields.filter((f) => f.type.k === k).length + (keys && this.sem.kind[i] === "keyed" ? 1 : 0))));
    this.width = Math.max(1, brings("opaque", true));
    this.ow = brings("ordered", false);
    const at = (name: string) => p.service.ports.findIndex((x) => x.name === name);
    const ports = brokerPorts(p.service, p.component);
    this.nb = ports.filter((x) => !x.failed.some((f) => f.condition === "NB")).map((x) => at(x.port));
    this.nc = ports.filter((x) => !x.failed.length).map((x) => at(x.port));
  }
  get hasB(): boolean { return this.nb.length > 0; }
  get hasC(): boolean { return this.nc.length > 0; }

  /** κ: the canonical key. */
  key(s: State): string { return this.form(s).key; }
  form(s: State): { key: string; values: string[] } { return canonical(s, this.colls, this.ow); }
  /** The number of opaque values of a state. */
  values(s: State): number { return canonical(s, this.colls, this.ow).values.length; }
  initial(): State {
    const r = this.sem.initial();
    if (r.k !== "ok") throw new Error(`${this.p.name}: no initial state`);
    return r.state;
  }

  /** The successor list of a canonical state, in the checker's order; every entry, also past a violation, with its events. */
  successors(s: State): { a: Action; out: Out; events: Event[] }[] {
    const present = canonical(s, this.colls, this.ow).values;
    const opaque: Value[] = [...present, ...Array.from({ length: this.width }, (_x, k) => `#${present.length + 1 + k}`)];
    const o = this.ow ? orderedIn(s) : [], ordered: Value[] = [...o, ...gaps(o, this.ow).flat()];
    const values = (t: RType): Value[] => {
      switch (t.k) {
        case "bool": return [false, true];
        case "enum": case "duration": return t.values;
        case "int": return Array.from({ length: t.hi - t.lo + 1 }, (_x, i) => t.lo + i);
        case "opaque": return opaque;
        case "ordered": return ordered;
        case "date": return Array.from({ length: t.n }, (_x, i) => i);
        default: throw new Error(`${this.p.name}: a message field of type ${t.k}`);
      }
    };
    const outs: { a: Action; out: Out; events: Event[] }[] = [];
    for (const a of this.sem.enabled(s, values)) {
      // depth first, false before true, the first order first; a cut drops the action's runs not listed yet (D6)
      const runs = (ext: boolean[], watch: boolean[], order: number[]): boolean => {
        const r = this.sem.step(s, { ...a, watch, order } as Action, ext, { fork: true });
        switch (r.k) {
          case "need_external": return runs([...ext, false], watch, order) && runs([...ext, true], watch, order);
          case "need_watch": return runs(ext, [...watch, false], order) && runs(ext, [...watch, true], order);
          case "need_order": { for (let i = 0; i < r.n; i++) if (!runs(ext, watch, [...order, i])) return false; return true; }
          case "cut": outs.push({ a, out: { k: "cut" }, events: [] }); return false;
          case "violation": outs.push({ a, out: { k: "violation", what: `${r.kind}${r.property !== undefined ? ` of ${r.property}` : ""}` }, events: r.events }); return true;
          case "ok": outs.push({ a, out: { k: "edge", to: r.state }, events: r.events }); return true;
          default: throw new Error(`${this.p.name}: ${a.type} gives ${r.k}`);
        }
      };
      runs([], [], []);
    }
    return outs;
  }
  /** `checkState`'s observation of a node, or "" for none. */
  observe(s: State): string { const c = this.sem.checkState(s); return c ? (c.kind === "obligation" ? `obligation of ${c.property}` : c.kind) : ""; }

  /** The closure of section 3.4: every pending reply of the ports under NC taken. */
  close(s: State): State {
    for (const i of this.nc) {
      const port = this.p.service.ports[i].name;
      for (;;) {
        const c = s.cv![i].find((x) => x.co.length);
        if (!c) break;
        const r = this.sem.step(s, { type: "env_receive", port, ...(this.sem.kind[i] === "keyed" ? { key: c.k } : {}) });
        if (r.k !== "ok" || r.events.length) throw new Error(`${this.p.name}: a take that is not silent`);
        s = r.state;
      }
    }
    return s;
  }
  /** ρ of section 3.2: the key of the state that layer B stores. `make`: another arranger, for the gates' mutations. */
  rho(s: State, make: typeof arranger = arranger): string { return this.key(make(this.nb, (t) => this.form(t))(s)); }
  /** Lemma B1 on a state (G4): every run of every action, and what `checkState` observes. */
  equivariant(s: State): string | null { return arranger(this.nb, (t) => this.form(t)).selfCheck(s, (t) => [...listOf(this, t, (u) => this.rho(u)).map((o) => `${o.obs}>${o.to}`), this.observe(t)]); }
  /** The least κ over the orders of the conversations of the ports under NB: one key per orbit (section 1.3). */
  orbit(s: State): string {
    let best: string | null = null;
    const go = (n: number, cur: State): void => {
      if (n === this.nb.length) { const k = this.key(cur); if (best === null || k < best) best = k; return; }
      const i = this.nb[n];
      for (const cs of permutations(cur.cv![i])) go(n + 1, { ...cur, cv: cur.cv!.map((x, j) => (j === i ? cs : x)) });
    };
    go(0, s);
    return best!;
  }
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length < 2) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]));
}

/** The result of one count. `level`: of the node or edge of the first violation met; `states`: the nodes stored. */
export interface Count { states: number; result: string; level?: number }

/** The checker's result in the words of `Count.result`: what `measure` must find, counted by other code. Null for a
 *  search that ran out of states, which has no verdict. */
export function verdictOf(r: OracleResult): string | null {
  if (r.result === "error") throw new Error(r.errors[0].message);
  if (r.result === "violation") return r.kind === "unreachable_goal" ? "violation: unreachable_goal" : `violation: ${r.kind}${r.property !== undefined ? ` of ${r.property}` : ""}`;
  if (r.result === "inconclusive") return r.cut !== undefined ? "inconclusive: a cut" : null;
  return r.result;
}

/** Counts the states with the layers given; null: the search passes `max` states. The result is the checker's rule
 *  (section 3.1), the violation the first of its level in this search's order. */
export function measure(x: Explorer, layers: { b: boolean; c: boolean }, max: number): Count | null {
  const nu = (s: State) => { const t = layers.c ? x.close(s) : s; return layers.b ? x.orbit(t) : x.key(t); };
  const goals = x.p.service.goals, reached = goals.map(() => false);
  const seen = new Set<string>();
  let level = [nu(x.initial())], cut = false;
  seen.add(level[0]);
  for (let n = 0; level.length; n++) {
    const next: string[] = [];
    let bad: { what: string; level: number } | null = null;
    for (const k of level) {
      const s = JSON.parse(k) as State;
      goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) reached[i] = true; });
      for (const { out } of x.successors(s)) {
        if (out.k === "cut") cut = true;
        else if (out.k === "violation") bad ??= { what: out.what, level: n + 1 };
        else { const t = nu(out.to); if (!seen.has(t)) { seen.add(t); next.push(t); } }
      }
      const o = x.observe(s);
      if (o) bad ??= { what: o, level: n };
      if (seen.size > max) return null;
    }
    if (bad) return { states: seen.size, result: `violation: ${bad.what}`, level: bad.level };
    level = next;
  }
  return { states: seen.size, result: cut ? "inconclusive: a cut" : reached.every(Boolean) ? "proved" : "violation: unreachable_goal" };
}

// ------------------------------------------------------------------ G3: the graph, and the comparison

/** A node: its observations, and its successor list. An edge has the id of its target; a violation or a cut has -1. */
export interface Node { check: string; goals: string; outs: { obs: string; to: number }[] }
/** A graph (section 3.1): the keys of its nodes in the order they are found, node 0 the initial one. */
export interface Graph { keys: string[]; nodes: Node[] }

const goalsOf = (x: Explorer, s: State) => JSON.stringify(s.goal.map((g, i) => g >= x.p.service.goals[i].seq.length ? "done" : g));

/** The successor list of a state, each target in the form given: κ for `G_R`, ρ for `G_N` with layer B (3.5). */
export const listOf = (x: Explorer, s: State, form: (s: State) => string): { obs: string; to: string | null }[] =>
  x.successors(s).map(({ out }) => (out.k === "edge" ? { obs: "", to: form(out.to) } : { obs: out.k === "cut" ? "cut" : out.what, to: null }));

/** Builds a graph in full; null past `max` nodes. `list`: the successor list of a node, by default the explorer's. */
export function graph(x: Explorer, max: number, list: (key: string, s: State) => { obs: string; to: string | null }[] = (_k, s) => listOf(x, s, (t) => x.key(t))): Graph | null {
  const ids = new Map<string, number>(), keys: string[] = [], nodes: Node[] = [];
  const id = (k: string) => { let i = ids.get(k); if (i === undefined) { i = keys.length; ids.set(k, i); keys.push(k); } return i; };
  id(x.key(x.initial()));
  for (let n = 0; n < keys.length; n++) {
    if (keys.length > max) return null;
    const s = JSON.parse(keys[n]) as State;
    nodes.push({ check: x.observe(s), goals: goalsOf(x, s), outs: list(keys[n], s).map((o) => ({ obs: o.obs, to: o.to === null ? -1 : id(o.to) })) });
  }
  return { keys, nodes };
}

/** Whether `image`, from the keys of `a` to the keys of `b`, is a functional bisimulation that preserves the
 *  observations and reaches every node of `b` (G3): null, or the first difference. */
export function compare(a: Graph, b: Graph, image: (key: string) => string): string | null {
  const at = new Map(b.keys.map((k, i) => [k, i]));
  const im: number[] = [];
  for (const [n, k] of a.keys.entries()) {
    const i = at.get(image(k));
    if (i === undefined) return `node ${n} has no image`;
    im.push(i);
  }
  if (im[0] !== 0) return "the initial nodes are not related";
  const hit = new Set(im);
  if (hit.size !== b.keys.length) return `${b.keys.length - hit.size} nodes of the second graph are no node's image`;
  const sorted = (outs: string[]) => [...new Set(outs)].sort();
  for (const [n, x] of a.nodes.entries()) {
    const y = b.nodes[im[n]];
    if (x.check !== y.check) return `node ${n}: checkState observes '${x.check}' and '${y.check}'`;
    if (x.goals !== y.goals) return `node ${n}: the goals are ${x.goals} and ${y.goals}`;
    const ox = sorted(x.outs.map((o) => `${o.obs}>${o.to < 0 ? "" : im[o.to]}`)), oy = sorted(y.outs.map((o) => `${o.obs}>${o.to < 0 ? "" : o.to}`));
    const only = ox.find((o) => !oy.includes(o)), other = oy.find((o) => !ox.includes(o));
    if (only !== undefined) return `node ${n}: the edge '${only}' is not matched by its image`;
    if (other !== undefined) return `node ${n}: the edge '${other}' of its image is not matched`;
  }
  return null;
}

// ------------------------------------------------------------------ layer B on a whole graph (test/brokers-orbit.ts, G3 to G5)
/** Other orders of the conversations of the ports `on`, one port at a time: reversed, and turned by one. */
export const turned = (s: State, on: readonly number[]): State[] => s.cv!.flatMap((cs, i) => (cs.length < 2 || !on.includes(i) ? [] : [[...cs].reverse(), [...cs.slice(1), cs[0]]].map((row) => ({ ...s, cv: s.cv!.map((y, j) => (j === i ? row : y)) }))));
/** `s` with other names: the opaque values in reverse, and the ordered ones moved up by 1 to 9, which keeps their order and not
 *  that of their texts ("~10" is before "~8"). */
export const renamed = (s: State): State[] => {
  const t = JSON.stringify(s), top = Math.max(0, ...[...t.matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
  const back = t.replace(/#(\d+)/g, (_m, x: string) => `#${top + 1 - Number(x)}`);
  return [back, ...(new Set(t.match(/~\d+/g)).size > 1 ? Array.from({ length: 9 }, (_x, k) => t.replace(/~(\d+)/g, (_m, x: string) => `~${Number(x) + k + 1}`)) : [])].map((x) => JSON.parse(x) as State);
};
/** What is wrong with layer B on the graph of `p`, or null; the graph's size and the native one's. `make`: the arranger. */
export function onGraph(p: Program, max: number, make = arranger): { nodes: number; native: number; bad: string | null } | null {
  const x = new Explorer(p), a = graph(x, max);
  if (!a) return null;
  const rho = (s: State) => x.rho(s, make), at = (k: string) => JSON.parse(k) as State;
  const b = graph(x, max, (_k, s) => listOf(x, s, rho));
  const all = { nodes: a.keys.length, native: b?.keys.length ?? 0 };
  if (!b) return { ...all, bad: "the native graph is the larger" };
  let bad = compare(a, b, (k) => rho(at(k)));
  if (!bad && b.keys.length !== new Set(a.keys.map((k) => x.orbit(at(k)))).size) bad = `${b.keys.length} nodes, not one for each orbit`;
  for (const k of a.keys) {
    if (bad) break;
    const s = at(k), e = x.equivariant(s), own = rho(s), t = [...turned(s, x.nb), ...renamed(s)].find((u) => rho(u) !== own);
    bad = e ? `Lemma B1 at ${k}: ${e}` : t ? `Lemma B2: another representative for ${JSON.stringify(t)}, of the orbit of ${k}` : null;
  }
  return { ...all, bad };
}
