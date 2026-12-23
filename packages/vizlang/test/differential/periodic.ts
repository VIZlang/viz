// The comparison of gate G1 of item 7 (docs/design/item7-proof.md, section 12): one program checked with and without
// acceleration. Shared by run-timed.ts --periodic and by test/accelerate.ts, which runs it on mutations of the checker.
import type { check as Check } from "../../src/check/oracle.js";

/** `verdict`: the result without acceleration, or null when that search ran out of `maxStates`; `why`: how the two
 *  differ, or null; `jumps`, `tails`, `stepped`: what the accelerated search did. */
export interface Compared { verdict: string | null; why: string | null; jumps: number; tails: number; stepped: number }

export function comparePeriodic(check: typeof Check, service: string, component: string, maxStates: number): Compared {
  const stats = { jumps: 0, tails: 0, stepped: 0 };
  const out = (verdict: string | null, why: string | null): Compared => ({ verdict, why, ...stats });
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
    return out(verdict, JSON.stringify(plain) === JSON.stringify(fast) ? null : "the counterexamples differ");
  }
  // both explored to the end: the same discrete states (Theorem C)
  const only = [...fastStates].filter((x) => !plainStates.has(x)), missing = [...plainStates].filter((x) => !fastStates.has(x));
  if (only.length || missing.length) return out(verdict, `the discrete states differ: ${only.length} only with acceleration, ${missing.length} only without it: ${only[0] ?? missing[0]}`);
  const rest = (r: object) => JSON.stringify({ ...r, states: 0, transitions: 0, acceleration: undefined });
  if (rest(plain) !== rest(fast)) return out(verdict, "the results differ beyond the counts");
  if (!stats.jumps && !stats.tails && (plain as { states: number }).states !== (fast as { states: number }).states) return out(verdict, "no period was accelerated, and the counts differ");
  return out(verdict, null);
}
