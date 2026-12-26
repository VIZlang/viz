// The comparison of gate G1 of item 7 (docs/design/item7-proof.md, section 12): one program checked with and without
// acceleration. Shared by run-timed.ts --periodic and by test/accelerate.ts, which runs it on mutations of the checker.
import type { check as Check } from "../../src/check/oracle.js";

/** `verdict`: the result without acceleration, or null when that search ran out of `maxStates`; `why`: how the two
 *  differ, or null; `jumps`, `tails`, `stepped`: what the accelerated search did; `periods`: the firings that its own
 *  counterexample has for the periods it skipped (gate G5); `pairs`: it was built by the pairs of Lemma R. */
export interface Compared { verdict: string | null; why: string | null; jumps: number; tails: number; stepped: number; periods: number; pairs: boolean }

/** What is wrong with the key `acceleration` of a result, or null. `marked`: the result of two searches, or the accelerated
 *  search's own counterexample, whose key always has a note: it then says what is stepped after what it is for */
function keyOf(r: ReturnType<typeof Check>, s: { jumps?: number; tails?: number; stepped?: number }, marked = false): string | null {
  const a = "acceleration" in r ? r.acceleration : undefined, met = !!(s.jumps || s.tails || s.stepped);
  if (met !== ("acceleration" in r)) return met ? "no key `acceleration`, and a periodic cycle was met" : "a key `acceleration`, and no periodic cycle was met";
  return !a || (a.jumps === s.jumps && a.tails === s.tails && a.stepped === s.stepped && (marked ? / is explored one at a time, as without --accelerate$/.test(a.note ?? "") : a.note !== undefined) === !!s.stepped) ? null : `the key says ${JSON.stringify(a)}, and the search ${JSON.stringify(s)}`;
}

export function comparePeriodic(check: typeof Check, service: string, component: string, maxStates: number): Compared {
  const stats = { jumps: 0, tails: 0, stepped: 0, again: false };
  const out = (verdict: string | null, why: string | null): Compared => ({ verdict, why, jumps: stats.jumps, tails: stats.tails, stepped: stats.stepped, periods, pairs });
  let periods = 0, pairs = false;
  const plainStates = new Set<string>(), fastStates = new Set<string>();
  // a counterexample of either search was replayed by `viz run` inside it: one it cannot replay is thrown
  let plain: ReturnType<typeof Check>, fast: ReturnType<typeof Check>;
  try { plain = check(service, component, { maxStates, discrete: plainStates }); } catch (e) { return out("throws", `without acceleration: ${(e as Error).message}`); }
  if (plain.result === "error") return out("error", `does not typecheck: ${JSON.stringify(plain.errors)}`);
  const verdict = plain.result === "violation" ? plain.kind : plain.result;
  try { fast = check(service, component, { maxStates, discrete: fastStates, accelerate: true, stats }); } catch (e) { return out(verdict, `with acceleration: ${(e as Error).message}`); }
  if (plain.result === "inconclusive" && plain.code === "limit.state_budget") return out(null, null);
  // the result would be the other search's, and the comparison one of it with itself
  if (stats.again) return out(verdict, "the accelerated search stops at a limit that the search without acceleration does not reach");
  if (fast.result !== plain.result) return out(verdict, `${plain.result} without acceleration, ${fast.result} with it`);
  if (plain.result === "violation" && fast.result === "violation" && plain.kind !== fast.kind) return out(verdict, `${plain.kind} without acceleration, ${fast.kind} with it`);
  if (plain.result === "violation" && plain.kind !== "unreachable_goal") {
    // a counterexample is the one of the search without acceleration, byte for byte (Q2 (b))
    if (JSON.stringify(plain) !== JSON.stringify(fast)) return out(verdict, "the counterexamples differ");
    if (!stats.jumps && !stats.tails) return out(verdict, null);
    // G5: the accelerated search's own, which it gives when the other search stops at a limit, replayed by `viz run` inside
    // the check. It may be another violation of the program: the first in the order of the accelerated search (section 8)
    const own: { periods?: number; pairs?: boolean; jumps?: number; tails?: number; stepped?: number } = {};
    let r: ReturnType<typeof Check>;
    try { r = check(service, component, { maxStates, accelerate: true, ownTrace: true, stats: own }); } catch (e) { return out(verdict, `its own counterexample: ${(e as Error).message}`); }
    periods = own.periods ?? 0;
    pairs = !!own.pairs;
    if (r.result !== "violation") return out(verdict, `its own counterexample: ${r.result}${r.result === "inconclusive" ? `, ${r.reason}` : ""}`);
    if (r.acceleration?.counterexample !== "accelerated" || !r.acceleration.note) return out(verdict, "its own counterexample is not marked");
    const key = keyOf(r, own, true);
    return out(verdict, key && `its own counterexample: ${key}`);
  }
  // both explored to the end: the same discrete states (Theorem C)
  const only = [...fastStates].filter((x) => !plainStates.has(x)), missing = [...plainStates].filter((x) => !fastStates.has(x));
  if (only.length || missing.length) return out(verdict, `the discrete states differ: ${only.length} only with acceleration, ${missing.length} only without it: ${only[0] ?? missing[0]}`);
  // the key says what the search did, and is there only when it met a periodic cycle
  const key = keyOf(fast, stats);
  if (key) return out(verdict, key);
  const rest = (r: object) => JSON.stringify({ ...r, states: 0, transitions: 0, acceleration: undefined });
  if (rest(plain) !== rest(fast)) return out(verdict, "the results differ beyond the counts");
  if (!stats.jumps && !stats.tails && (plain as { states: number }).states !== (fast as { states: number }).states) return out(verdict, "no period was accelerated, and the counts differ");
  return out(verdict, null);
}

/** The comparison of the gate of Proposition D (docs/design/item7-proof.md, section 8): one program, with small budgets
 *  around the number of states that the search without acceleration needs. What that search concludes, the check with
 *  acceleration and the same budget concludes. `saved`: the budgets where the accelerated search stopped at a limit and the
 *  other one, run after it, did not; `both`: where both stopped; `gained`: where only the other one stopped. */
export interface Budgets { why: string | null; ran: number; saved: number; both: number; gained: number }

export function compareBudgets(check: typeof Check, service: string, component: string, only?: number[]): Budgets {
  const out: Budgets = { why: null, ran: 0, saved: 0, both: 0, gained: 0 };
  const whole = check(service, component, { maxStates: 20_000 });
  if (whole.result === "error") return { ...out, why: `does not typecheck: ${JSON.stringify(whole.errors)}` };
  const n = "states" in whole ? whole.states : 0;
  for (const maxStates of only ?? [...new Set([n >> 1, n - 1, n, n + 2, n + 6, Math.ceil(n * 1.3)])].filter((b) => b >= 1 && b <= 20_000)) {
    const stats: { jumps?: number; tails?: number; stepped?: number; again?: boolean } = {};
    const plain = check(service, component, { maxStates }), fast = check(service, component, { maxStates, accelerate: true, stats });
    out.ran++;
    const bad = (why: string): Budgets => ({ ...out, why: `with ${maxStates} states: ${why}` });
    if (plain.result === "error" || fast.result === "error") return bad("an error");
    const acc = "acceleration" in fast ? fast.acceleration : undefined;
    if ("acceleration" in plain) return bad("a key `acceleration` without the option");
    if (!stats.again && fast.result !== "violation") { const key = keyOf(fast, stats); if (key) return bad(key); }
    const same = JSON.stringify(plain) === JSON.stringify({ ...fast, acceleration: undefined });
    if (plain.result !== "inconclusive") {
      if (fast.result !== plain.result || (plain.result === "violation" && fast.result === "violation" && plain.kind !== fast.kind)) return bad(`${plain.result} without acceleration, ${fast.result} with it`);
      // a verdict of the other search is given byte for byte
      if ((stats.again || (plain.result === "violation" && plain.kind !== "unreachable_goal")) && (!same || acc)) return bad("the verdict of the search without acceleration is not given byte for byte");
      if (stats.again) out.saved++;
    } else if (fast.result !== "inconclusive") {
      if (whole.result !== "inconclusive" && whole.result !== fast.result) return bad(`${fast.result} with acceleration, and it is ${whole.result}`);
      out.gained++;
    } else if (stats.again) {
      if (!same || !/^the accelerated search stopped first, /.test(acc?.note ?? "")) return bad("both stopped, and the result is not the one without acceleration, with the note");
      const key = keyOf(fast, stats, true);
      if (key) return bad(`both stopped: ${key}`);
      out.both++;
    } else if (stats.jumps || stats.tails) {
      // explored to the end past a cut run, or with a violation whose counterexample is not given
      if (fast.code !== "limit.external_calls" && fast.code !== "limit.accelerated_trace") return bad(`the accelerated search stopped (${fast.code}), and the other one did not run`);
    } else if (!same) return bad("nothing was accelerated, and the results differ");
  }
  return out;
}
