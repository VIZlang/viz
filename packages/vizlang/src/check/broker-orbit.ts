// Layer B of the native search of brokers (docs/design/item3-proof.md, sections 3.2 and 6): two states that differ only in
// the order of the conversations of a broker port under NB, and in the names that order gives to values, have the same
// futures (Theorem B), so the search stores one of them. This module chooses which: ρ(s) of section 3.2.
//
// The conversations are sorted by their signatures. Those of one signature are most often equal in all but values that
// nothing else holds: then every order of them gives the same state, up to names, and none is tried. The rest are told
// apart by what holds their values, as far as that goes; only what is left is tried, order by order, and the least
// canonical key is kept. The orders tried for one state are at most `orbitHooks.limit`: past them `OrbitBound` is thrown, and
// the program is searched again by the reference (src/check/explore.ts).
//
// `arranger` gives π·s, not its key: the caller stores its canonical form, and the replay of a counterexample needs the
// state with its own names.
import { orderedIn } from "../lang/ordered.js";
import type { Conv, Msg, State } from "../run/step.js";

/** For the tests: the most orders tried for one state. */
export const orbitHooks = { limit: 120 };
/** The states with conversations of one signature, those of them where orders were tried, and the most tried for one. */
export const orbitStats = { tied: 0, tried: 0, most: 0 };

/** A state whose conversations have more orders left to try than the limit. */
export class OrbitBound extends Error {
  constructor(readonly limit: number) {
    super(`a state has more than ${limit} orders of its conversations that nothing but trying them tells apart, so the whole search was made without this reduction`);
  }
}

/** The signature of a conversation (3.2): what no renaming of values changes. An opaque value is written "#" and an ordered
 *  one by its rank in the whole state: raw, their text order is not their rank order, and two states of one canonical form
 *  would get two representatives. */
export function signature(c: Conv, rank: (y: string) => number): string {
  const msg = (m: Msg | null | undefined) => (m ? [m.m, m.d ?? 0, m.g ?? 0, m.l ?? 0, m.id === undefined ? 0 : 1,
    m.a.map((x) => (typeof x !== "string" ? x : x[0] === "#" ? "#" : x[0] === "~" ? `~${rank(x)}` : x))] : 0);
  return JSON.stringify([c.mv, c.ev, c.o, c.ci.map(msg), c.co.map(msg), msg(c.last), msg(c.rd), c.nk ?? -1, c.gu ?? 0]);
}

/** A name the signature leaves out: an opaque value, or a message id (a number). */
type Name = string | number;
/** A conversation, its port, the names it holds in a fixed order, and its color: conversations of two colors stand in the order of
 *  the colors in every arrangement that is tried. */
interface Entry { c: Conv; p: number; names: Name[]; color: number }

const isOpaque = (x: unknown): x is string => typeof x === "string" && x[0] === "#";
const namesOf = (m: Msg | null | undefined): Name[] => (m ? [...m.a.filter(isOpaque), ...(m.id !== undefined ? [m.id] : [])] : []);
const text = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Every opaque value in `x`, in order. */
function opaqueIn(x: unknown, out: string[] = []): string[] {
  if (isOpaque(x)) out.push(x);
  else if (x && typeof x === "object") for (const y of Object.values(x)) opaqueIn(y, out);
  return out;
}

/** What of a state stands in one order whatever the order of its conversations: the names it holds. */
class Rest {
  /** the names in the variables, the queues of the ports without keys, the monitors, the instance and the `dedup` records */
  readonly fixed: Set<Name>;
  constructor(readonly s: State) {
    this.fixed = new Set<Name>([...opaqueIn([s.v, s.mon, s.ik]), ...[s.ci, s.co].flatMap((x) => x.flat().flatMap(namesOf)), ...s.last.flatMap(namesOf),
      ...(s.dd ?? []).flatMap((r) => [...opaqueIn(r.k), r.id, ...r.r.flatMap(namesOf)])]);
  }

  /** Whether exchanging the names of `a` with those of `b`, place by place, gives the same state but for the order of the
   *  conversations, each with one of its own color: an automorphism of the state that takes `a` to `b` (item3-proof.md, Lemma
   *  B3). A `false` may be a miss, and costs orders to try. `alone`: and every other conversation of their color stays as it is. */
  swaps(a: Entry, b: Entry, all: readonly Entry[], alone = false): boolean {
    if (a.names.length !== b.names.length) return false;
    const to = new Map<Name, Name>();
    for (let i = 0; i < a.names.length; i++) {
      const x = a.names[i], y = b.names[i];
      if ((to.has(x) && to.get(x) !== y) || (to.has(y) && to.get(y) !== x)) return false;
      to.set(x, y); to.set(y, x);
    }
    for (const [x, y] of to) if (x === y) to.delete(x); else if (this.fixed.has(x)) return false;
    if (alone && all.some((e) => e.color === a.color && e !== a && e !== b && e.names.some((x) => to.has(x)))) return false;
    const of = <T extends Name>(x: T): T => (to.get(x) ?? x) as T;
    /** whether the texts are the same, in any order, once the names are exchanged */
    const same = <T>(xs: readonly T[], names: (x: T) => Name[], show: (x: T, f: (y: Name) => Name) => unknown): boolean => {
      const hit = xs.filter((x) => names(x).some((y) => to.has(y)));
      const as = (f: (y: Name) => Name) => hit.map((x) => JSON.stringify(show(x, f))).sort().join("\n");
      return !hit.length || as((y) => y) === as(of);
    };
    return same(all, (e) => e.names, (e, f) => [e.color, e.names.map(f)])
      && same(this.s.px ?? [], (m) => opaqueIn(m.a), (m, f) => [m.n, m.r, m.a.map((x) => (isOpaque(x) ? f(x) : x))])
      && (this.s.uk ?? []).every((ks) => same(ks, (k) => opaqueIn(k), (k, f) => (isOpaque(k) ? f(k) : k)))
      && (this.s.wk ?? []).every((ks) => same(ks, (k) => opaqueIn(k), (k, f) => (isOpaque(k) ? f(k) : k)));
  }

  /** What tells the names apart before the conversations do: where in the rest of the state each is. `values`: the opaque
   *  values of the state in the order κ names them, in which those of the variables, the queues and the monitors are first. */
  colors(values: readonly string[]): Map<Name, string> {
    const s = this.s, at = new Map<Name, string[]>();
    const put = (x: Name, what: string) => { const y = at.get(x); if (y) y.push(what); else at.set(x, [what]); };
    const before = new Set(opaqueIn([s.v, s.ci.flat().map((m) => m.a), s.co.flat().map((m) => m.a), s.last.map((m) => m?.a), s.mon]));
    values.forEach((x, i) => { if (before.has(x)) put(x, `named ${i}`); });
    [s.ci, s.co, [s.last]].forEach((q, i) => q.forEach((ms, j) => ms.forEach((m, k) => { if (m?.id !== undefined) put(m.id, `queue ${i} ${j} ${k}`); })));
    if (isOpaque(s.ik)) put(s.ik, "instance");
    s.dd?.forEach((r, i) => { if (isOpaque(r.k)) put(r.k, `record ${i}`); put(r.id, `record ${i}`); r.r.forEach((m, j) => namesOf(m).forEach((x, k) => put(x, `record ${i} ${j} ${k}`))); });
    s.uk?.forEach((ks, i) => ks.forEach((k) => { if (isOpaque(k)) put(k, `used ${i}`); }));
    s.wk?.forEach((ks, i) => ks.forEach((k) => { if (isOpaque(k)) put(k, `forgotten ${i}`); }));
    s.px?.forEach((m) => m.a.forEach((x, i) => { if (isOpaque(x)) put(x, `memo ${m.n} ${m.r} ${i}`); }));
    return new Map([...at].map(([x, what]) => [x, what.sort().join("; ")]));
  }
}

/** The colors as the numbers from 0, in their order; `t` tells those of one color apart. How many there are. */
function recolor<T extends { color: number }>(xs: readonly T[], t: (x: T) => string): number {
  const ts = xs.map((x) => ({ x, t: t(x) })).sort((a, b) => a.x.color - b.x.color || text(a.t, b.t));
  let n = -1, last: { color: number; t: string } | null = null;
  for (const { x, t: own } of ts) {
    if (!last || last.color !== x.color || last.t !== own) { n++; last = { color: x.color, t: own }; }
    x.color = n;
  }
  return n + 1;
}

/** Tells the conversations of one color apart by the names they hold, and the names by the conversations that hold them, until
 *  neither changes. Conversations that an automorphism of the state exchanges keep one color. */
function refine(es: readonly Entry[], known: ReadonlyMap<Name, string>): void {
  const names = new Map<Name, { x: Name; color: number }>();
  for (const e of es) for (const x of e.names) if (!names.has(x)) names.set(x, { x, color: 0 });
  const all = [...names.values()];
  let n = recolor(es, () => ""), m = recolor(all, ({ x }) => `${typeof x} ${known.get(x) ?? ""}`);
  for (;;) {
    const held = new Map<Name, string[]>(all.map(({ x }) => [x, []]));
    for (const e of es) e.names.forEach((x, i) => held.get(x)!.push(`${e.color}.${i}`));
    const m1 = recolor(all, ({ x }) => held.get(x)!.sort().join()), n1 = recolor(es, (e) => e.names.map((x) => names.get(x)!.color).join());
    if (n1 === n && m1 === m) return;
    n = n1; m = m1;
  }
}

/** The conversations of the least color that two have, or null when each has its own. */
function tie(es: readonly Entry[]): Entry[] | null {
  const by = new Map<number, Entry[]>();
  for (const e of es) { const y = by.get(e.color); if (y) y.push(e); else by.set(e.color, [e]); }
  let got: Entry[] | null = null;
  for (const y of by.values()) if (y.length > 1 && (!got || y[0].color < got[0].color)) got = y;
  return got;
}
/** Gives each conversation of `cell` a color of its own, in this order, between the colors before and after it. The colors are
 *  numbered from 0 again: 48 ties of two, each split by a product alone, would pass the exact integers, and never end. */
function split(es: readonly Entry[], cell: readonly Entry[]): void {
  for (const e of es) e.color *= cell.length;
  cell.forEach((e, i) => { e.color += i; });
  recolor(es, () => "");
}

export interface Orbit {
  /** The state of the orbit of `s` that the search stores: `s` with the conversations of the ports in the order this module
   *  chooses, the same up to names for every state of the orbit. `s` is not changed, and is itself the result when its order is
   *  that one. Throws `OrbitBound`. */
  (s: State): State;
  /** Lemma B1 on one state (gate G4): the difference between what `list` gives, in any order, for `s` and for `s` with the
   *  conversations of the ports reversed, or null. */
  selfCheck(s: State, list: (s: State) => string[]): string | null;
}

/** Layer B on `ports` (indices); `form`: the canonical form κ, its key and the values in the order it names them. */
export function arranger(ports: readonly number[], form: (s: State) => { key: string; values: string[] }): Orbit {
  const arrange = (s: State): State => {
    if (!ports.some((i) => s.cv![i].length > 1)) return s;
    let ranks: Map<string, number> | null = null;
    const rank = (y: string) => (ranks ??= new Map(orderedIn(s.fg ? { ...s, fg: null } : s).map((v, r) => [v, r]))).get(y)!;
    // the colors: by port, then by signature, or by place on a port whose conversations keep their order
    const es: Entry[] = s.cv!.flatMap((cs, p) => cs.map((c): Entry => ({ c, p, names: [], color: p })));
    const place = new Map(es.map((e, i) => [e, i]));
    const free = new Set(ports), own = (k: Conv["k"]) => (typeof k !== "string" ? JSON.stringify(k) : k[0] === "#" ? "#" : k[0] === "~" ? `~${rank(k)}` : k);
    recolor(es, (e) => (free.has(e.p) ? `${signature(e.c, rank)} ${own(e.c.k)}` : String(place.get(e)).padStart(9, "0")));
    const arranged = (xs: readonly Entry[]): State => {
      const row = (p: number): Conv[] => xs.filter((e) => e.p === p).sort((a, b) => a.color - b.color).map((e) => e.c);
      const cv = s.cv!.map((cs, p) => { if (!free.has(p) || cs.length < 2) return cs; const y = row(p); return y.every((c, k) => c === cs[k]) ? cs : y; });
      return cv.every((cs, p) => cs === s.cv![p]) ? s : { ...s, cv };
    };
    if (!tie(es)) return arranged(es);
    orbitStats.tied++;
    for (const e of es) e.names = [...(isOpaque(e.c.k) ? [e.c.k] : []), ...[...e.c.ci, ...e.c.co, e.c.last, e.c.rd].flatMap(namesOf)];
    const rest = new Rest(s);
    /** Whether the state is the same, up to names, for every order of `cell`: then one is taken (Lemma B3). */
    const alike = (xs: readonly Entry[], cell: readonly Entry[]): boolean => {
      if (!cell.every((e, i) => !i || rest.swaps(cell[i - 1], e, xs, true))) return false;
      split(xs, cell);
      return true;
    };
    // most states end here: no conversation of a tie is told from another by anything
    const plain = es.map((e) => ({ ...e }));
    for (let cell = tie(plain); ; cell = tie(plain)) {
      if (!cell) return arranged(plain);
      if (!alike(plain, cell)) break;
    }
    const known = rest.colors(form(s).values);
    let best: State | null = null, least: string | null = null, tried = 0;
    const visit = (xs: Entry[]): void => {
      for (;;) {
        refine(xs, known);
        const cell = tie(xs);
        if (!cell) break;
        if (alike(xs, cell)) continue;
        // each of them first, but for those that an automorphism takes to one tried
        const tries: Entry[] = [];
        for (const e of cell) {
          if (tries.some((x) => rest.swaps(x, e, xs))) continue;
          tries.push(e);
          visit(xs.map((x) => ({ ...x, color: 2 * x.color + (x.color === e.color && x !== e ? 1 : 0) })));
        }
        return;
      }
      if (++tried > orbitHooks.limit) throw new OrbitBound(orbitHooks.limit);
      const t = arranged(xs);
      if (!best) { best = t; return; }
      least ??= form(best).key;
      const k = form(t).key;
      if (k < least) { least = k; best = t; }
    };
    visit(es);
    if (tried > 1) orbitStats.tried++;
    orbitStats.most = Math.max(orbitStats.most, tried);
    return best!;
  };
  const selfCheck = (s: State, list: (s: State) => string[]): string | null => {
    if (!ports.some((i) => s.cv![i].length > 1)) return null;
    const a = list(s).sort(), b = list({ ...s, cv: s.cv!.map((cs, i) => (ports.includes(i) ? [...cs].reverse() : cs)) }).sort();
    const k = a.findIndex((x, i) => x !== b[i]);
    return k < 0 && a.length === b.length ? null : `${a[k]} and ${b[k]}`;
  };
  return Object.assign(arrange, { selfCheck });
}
