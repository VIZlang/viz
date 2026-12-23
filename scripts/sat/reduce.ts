// Makes a problem on which a solver fails smaller (docs/design/0.3-m0-solver.md, 6.2): delta debugging (Zeller and
// Hildebrandt, "Simplifying and Isolating Failure-Inducing Input", 2002) over the clauses and queries, then the assumptions,
// then the literals, until nothing more can go; then the variables are numbered again without gaps.
import type { Problem } from "./problem.js";

type Event = { clause: number[] } | { assume: number[] };
const eventsOf = (p: Problem): Event[] => {
  const out: Event[] = [];
  let done = 0;
  for (const q of p.queries) {
    for (; done < q.clauses; done++) out.push({ clause: p.clauses[done]! });
    out.push({ assume: q.assumptions });
  }
  return out; // the clauses after the last query play no part
};
const problemOf = (name: string, variables: number, events: readonly Event[]): Problem => {
  const p: Problem = { name, variables, clauses: [], queries: [] };
  for (const e of events) if ("clause" in e) p.clauses.push(e.clause); else p.queries.push({ clauses: p.clauses.length, assumptions: e.assume, known: null });
  return p;
};

/** The least part of the list, up to one element, that `fails` still holds of; it holds of the whole. */
export async function minimize<T>(list: readonly T[], fails: (part: T[]) => Promise<boolean>): Promise<T[]> {
  let now = [...list], size = Math.ceil(now.length / 2);
  while (now.length > 0) {
    let cut = false;
    for (let at = 0; at < now.length;) {
      const part = [...now.slice(0, at), ...now.slice(at + size)];
      if (await fails(part)) { now = part; cut = true; } else at += size;
    }
    if (size > 1) size = Math.ceil(size / 2); else if (!cut) break;
  }
  return now;
}

export interface Reduced { problem: Problem; tests: number; /** false: it stopped at the most tests, and may not be least */ least: boolean }
/** `fails`: whether the solver fails in the same way on a problem. It holds of `p` up to its query `last`. */
export async function reduce(p: Problem, last: number, fails: (p: Problem) => Promise<boolean>, most = 20_000): Promise<Reduced> {
  let tests = 0, variables = p.variables;
  const ask = async (events: readonly Event[], vars = variables): Promise<boolean> => {
    if (tests >= most || !events.some((e) => "assume" in e)) return false;
    tests++;
    return fails(problemOf(p.name, vars, events));
  };
  let events = eventsOf({ ...p, queries: p.queries.slice(0, last + 1) });
  if (!(await ask(events))) return { problem: problemOf(p.name, variables, eventsOf(p)), tests, least: false }; // only the later queries show it
  for (let before = Infinity; ;) {
    events = await minimize(events, (part) => ask(part));
    for (let i = 0; i < events.length; i++) {
      const e = events[i]!, put = (l: number[]): Event[] => events.map((x, j) => (j !== i ? x : "clause" in e ? { clause: l } : { assume: l }));
      events = put(await minimize("clause" in e ? e.clause : e.assume, (part) => ask(put(part))));
    }
    const size = events.reduce((n, e) => n + 1 + ("clause" in e ? e.clause : e.assume).length, 0);
    if (size >= before || tests >= most) break;
    before = size;
  }
  // the variables that are left, from 1; and without those that nothing uses
  const used = [...new Set(events.flatMap((e) => ("clause" in e ? e.clause : e.assume).map(Math.abs)))].sort((a, b) => a - b), to = new Map(used.map((v, i) => [v, i + 1]));
  const name = (l: number): number => Math.sign(l) * to.get(Math.abs(l))!;
  const again = events.map((e): Event => ("clause" in e ? { clause: e.clause.map(name) } : { assume: e.assume.map(name) }));
  const least = tests < most;
  if (await ask(again, used.length)) { events = again; variables = used.length; }
  return { problem: problemOf(p.name, variables, events), tests, least };
}
