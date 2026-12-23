// The comparison of engine E4 with the default engine (E2) on one program, in the sense of docs/design/item5-proof.md
// (section 2): the same result; for a violation, a failure at the same breadth-first level, with E2's kind and property
// among those E4 finds at that level, and a counterexample of that level's length that `viz run` replays; and gate G3
// on a program both prove: E4 keeps no more skeletons than E2 keeps states. Used by run-e4.ts and test/e4-opaque.ts.
import { check as checkNow, runComponent } from "../../src/check/oracle.js";

export type E4Result = ReturnType<typeof checkNow>;
export const showResult = (r: E4Result) => r.result === "violation" ? `violation ${r.kind}${r.property ? `/${r.property}` : ""} in ${r.steps.length} steps` : r.result === "error" ? `error ${r.errors.map((e) => e.message).join(" | ")}` : r.result;
export interface Compared {
  /** the gate that fails ("G1": the verdicts, the levels or the replay; "G3": the count bound) and why, or null */
  bad: { gate: "G1" | "G3"; why: string } | null;
  /** E4's result and the failures of its level, when it gave one */
  e4?: E4Result; failures: { level: number; kind: string; property?: string }[];
  replayed?: true; counted?: true;
}

/** `check`: the checker whose E4 is compared (a mutant's, in the mutation tests); `bound` false: G3 is not compared */
export function compareE4(service: string, component: string, e2: E4Result, check: typeof checkNow = checkNow, bound = true): Compared {
  const failures: Compared["failures"] = [];
  let e4: E4Result;
  try { e4 = check(service, component, { engine: "bdd", e4Failures: failures }); } catch (e) { return { bad: { gate: "G1", why: `E4 threw: ${(e as Error).message}` }, failures }; }
  const no = (why: string, gate: "G1" | "G3" = "G1"): Compared => ({ bad: { gate, why }, e4, failures });
  if (e4.result !== e2.result) return no(`E2 ${showResult(e2)}, E4 ${showResult(e4)}`);
  if (e2.result === "proved" && e4.result === "proved") {
    if (!bound) return { bad: null, e4, failures };
    return e4.states > e2.states ? no(`E4 has ${e4.states} skeletons, E2 ${e2.states} states`, "G3") : { bad: null, e4, failures, counted: true };
  }
  if (e2.result !== "violation" || e4.result !== "violation") return { bad: null, e4, failures };
  if (e2.kind === "unreachable_goal") return e4.kind !== "unreachable_goal" ? no(`E2 ${showResult(e2)}, E4 ${showResult(e4)}`) : { bad: null, e4, failures };
  const levelOf = (r: Extract<E4Result, { result: "violation" }>) => r.steps.length - 1 - (r.kind === "deadlock" || r.kind === "obligation" ? 0 : 1);
  const level = levelOf(e2);
  if (!failures.some((f) => f.level === level && f.kind === e2.kind && f.property === e2.property)) return no(`E2 ${showResult(e2)} at level ${level}; E4 found ${JSON.stringify(failures)}`);
  // the same failure has a counterexample of the same length; at one level E4 reports a check on a state first
  if (levelOf(e4) !== level || (e4.kind === e2.kind && e4.property === e2.property && e4.steps.length !== e2.steps.length)) return no(`E2 ${showResult(e2)}, E4 ${showResult(e4)}: levels or lengths differ`);
  const run = runComponent(service, component, { trace: e4.steps });
  if (run.result !== "violation" || JSON.stringify(run.steps) !== JSON.stringify(e4.steps)) return no(`viz run does not reproduce E4's counterexample (${run.result})`);
  return { bad: null, e4, failures, replayed: true };
}
