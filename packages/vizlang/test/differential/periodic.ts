// The comparison of gate G1 of item 7 (docs/design/item7-proof.md, section 12): one program checked with and without
// acceleration. Shared by run-timed.ts --periodic and by test/accelerate.ts, which runs it on mutations of the checker.
import type { check as Check } from "../../src/check/oracle.js";

/** `verdict`: the result without acceleration, or null when that search ran out of `maxStates`; `why`: how the two
 *  differ, or null; `jumps`, `tails`, `stepped`: what the accelerated search did; `periods`: the firings that its own
 *  counterexample has for the periods it skipped (gate G5). */
export interface Compared { verdict: string | null; why: string | null; jumps: number; tails: number; stepped: number; periods: number }

export function comparePeriodic(check: typeof Check, service: string, component: string, maxStates: number): Compared {
  const stats = { jumps: 0, tails: 0, stepped: 0 };
  const out = (verdict: string | null, why: string | null): Compared => ({ verdict, why, ...stats, periods });
  let periods = 0;
  const plainStates = new Set<string>(), fastStates = new Set<string>();
  // a counterexample of either search was replayed by `viz run` inside it: one it cannot replay is thrown
  let plain: ReturnType<typeof Check>, fast: ReturnType<typeof Check>;
  try { plain = check(service, component, { maxStates, discrete: plainStates }); } catch (e) { return out("throws", `without acceleration: ${(e as Error).message}`); }
  if (plain.result === "error") return out("error", `does not typecheck: ${JSON.stringify(plain.errors)}`);
  const verdict = plain.result === "violation" ? plain.kind : plain.result;
  try { fast = check(service, component, { maxStates, discrete: fastStates, accelerate: true, stats }); } catch (e) { return out(verdict, `with acceleration: ${(e as Error).message}`); }
  if (plain.result === "inconclusive" && plain.code === "limit.state_budget") return out(null, null);
  if (fast.result !== plain.result) return out(verdict, `${plain.result} without acceleration, ${fast.result} with it`);
  if (plain.result === "violation" && fast.result === "violation" && plain.kind !== fast.kind) return out(verdict, `${plain.kind} without acceleration, ${fast.kind} with it`);
  if (plain.result === "violation" && plain.kind !== "unreachable_goal") {
    // a counterexample is the one of the search without acceleration, byte for byte (Q2 (b))
    if (JSON.stringify(plain) !== JSON.stringify(fast)) return out(verdict, "the counterexamples differ");
    if (!stats.jumps && !stats.tails) return out(verdict, null);
    // G5: the accelerated search's own, which it gives when the other search stops at a limit, replayed by `viz run` inside
    // the check. It may be another violation of the program: the first in the order of the accelerated search (section 8)
    const own: { periods?: number } = {};
    let r: ReturnType<typeof Check>;
    try { r = check(service, component, { maxStates, accelerate: true, ownTrace: true, stats: own }); } catch (e) { return out(verdict, `its own counterexample: ${(e as Error).message}`); }
    periods = own.periods ?? 0;
    if (r.result !== "violation") return out(verdict, `its own counterexample: ${r.result}${r.result === "inconclusive" ? `, ${r.reason}` : ""}`);
    return out(verdict, r.acceleration?.counterexample === "accelerated" && r.acceleration.note ? null : "its own counterexample is not marked");
  }
  // both explored to the end: the same discrete states (Theorem C)
  const only = [...fastStates].filter((x) => !plainStates.has(x)), missing = [...plainStates].filter((x) => !fastStates.has(x));
  if (only.length || missing.length) return out(verdict, `the discrete states differ: ${only.length} only with acceleration, ${missing.length} only without it: ${only[0] ?? missing[0]}`);
  const rest = (r: object) => JSON.stringify({ ...r, states: 0, transitions: 0, acceleration: undefined });
  if (rest(plain) !== rest(fast)) return out(verdict, "the results differ beyond the counts");
  if (!stats.jumps && !stats.tails && (plain as { states: number }).states !== (fast as { states: number }).states) return out(verdict, "no period was accelerated, and the counts differ");
  return out(verdict, null);
}
