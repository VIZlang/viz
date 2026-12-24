// Layer B of the native search of brokers (docs/design/item3-proof.md, sections 3.2 and 6): two states that differ only in
// the order of the conversations of a broker port under NB, and in the names that order gives to values, have the same
// futures (Theorem B), so the search stores one of them. This module chooses which.
//
// ρ(s) = the least κ(π·s) over the orders π that put the conversations of each port in the order of their signatures.
// `arranger` gives π·s, not its key: the caller stores its canonical form, and the replay of a counterexample needs the
// state with its own names.
import { orderedIn } from "../lang/ordered.js";
import type { Conv, Msg, State } from "../run/step.js";

/** The signature of a conversation (3.2): what no renaming of values changes. An opaque value is written "#" and an ordered
 *  one by its rank in the whole state: raw, their text order is not their rank order, and two states of one canonical form
 *  would get two representatives. */
export function signature(c: Conv, rank: (y: string) => number): string {
  const msg = (m: Msg | null | undefined) => (m ? [m.m, m.d ?? 0, m.id === undefined ? 0 : 1,
    m.a.map((x) => (typeof x !== "string" ? x : x[0] === "#" ? "#" : x[0] === "~" ? `~${rank(x)}` : x))] : 0);
  return JSON.stringify([c.mv, c.ev, c.o, c.ci.map(msg), c.co.map(msg), msg(c.last), msg(c.rd), c.nk ?? -1]);
}

/** Every order of `xs`, the given one first. */
function orders<T>(xs: T[]): T[][] {
  if (xs.length < 2) return [xs];
  return xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]));
}

export interface Orbit {
  /** The state of the orbit of `s` that the search stores: `s` with the conversations of the ports in the order whose canonical
   *  key is the least among the orders sorted by signature. `s` is not changed, and is itself the result when its order is
   *  that one. */
  (s: State): State;
  /** Lemma B1 on one state (gate G4): the difference between what `list` gives, in any order, for `s` and for `s` with the
   *  conversations of the ports reversed, or null. */
  selfCheck(s: State, list: (s: State) => string[]): string | null;
}

/** Layer B on `ports` (indices); `key`: the canonical key κ. */
export function arranger(ports: readonly number[], key: (s: State) => string): Orbit {
  const arrange = (s: State): State => {
    if (!ports.some((i) => s.cv![i].length > 1)) return s;
    let ranks: Map<string, number> | null = null;
    const rank = (y: string) => (ranks ??= new Map(orderedIn(s.fg ? { ...s, fg: null } : s).map((v, r) => [v, r]))).get(y)!;
    /** the arrangements left to compare: one, unless two conversations have one signature */
    let all: State[] = [s];
    for (const i of ports) {
      const cs = s.cv![i];
      if (cs.length < 2) continue;
      const xs = cs.map((c) => ({ c, t: signature(c, rank) })).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
      // the orders inside each class of equal signature, one class after the other
      let rows: Conv[][] = [[]];
      for (let a = 0, b = 0; a < xs.length; a = b) {
        while (b < xs.length && xs[b].t === xs[a].t) b++;
        const inside = orders(xs.slice(a, b).map((x) => x.c));
        rows = rows.flatMap((r) => inside.map((o) => [...r, ...o]));
      }
      all = all.flatMap((x) => rows.map((row) => (row.every((c, k) => c === x.cv![i][k]) ? x : { ...x, cv: x.cv!.map((y, j) => (j === i ? row : y)) })));
    }
    if (all.length === 1) return all[0];
    let best = all[0], least = key(best);
    for (let k = 1; k < all.length; k++) { const t = key(all[k]); if (t < least) { least = t; best = all[k]; } }
    return best;
  };
  const selfCheck = (s: State, list: (s: State) => string[]): string | null => {
    if (!ports.some((i) => s.cv![i].length > 1)) return null;
    const a = list(s).sort(), b = list({ ...s, cv: s.cv!.map((cs, i) => (ports.includes(i) ? [...cs].reverse() : cs)) }).sort();
    const k = a.findIndex((x, i) => x !== b[i]);
    return k < 0 && a.length === b.length ? null : `${a[k]} and ${b[k]}`;
  };
  return Object.assign(arrange, { selfCheck });
}
