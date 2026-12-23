// The comparison of engine E4 with the default engine (E2) on one program, in the sense of docs/design/item5-proof.md
// (section 2): the same result; for a violation, a failure at the same breadth-first level, with E2's kind and property
// among those E4 finds at that level, and a counterexample of that level's length that `viz run` replays; and gate G3
// on a program both prove: E4 keeps no more skeletons than E2 keeps states. Also compared: what E4 says of the failure
// it reports. Its kind, property, code and values are those of the replay, and its detail holds the replay's message
// and line or, for a failure the replay gives no message for, is the text of its kind with the names of this trace; where E2 gives the same counterexample, they are E2's, the detail in E4's words (`inE4Words`). Where the two
// engines report two failures of one level, each is a failure of the program, so only the replay judges E4's.
// With a clock of dates, two counterexamples that pass the same units also have the same start and the same times
// between.
// Two results that are both inconclusive, or both errors, compare nothing: that is no agreement.
// Used by run-e4.ts, test/e4.ts and test/e4-opaque.ts.
import { check as checkNow, runComponent } from "../../src/check/oracle.js";
import { Clocks, parseUnit } from "../../src/lang/dates.js";
import { parse } from "../../src/lang/parser.js";
import { buildModel } from "../../src/lang/typecheck.js";

export type E4Result = ReturnType<typeof checkNow>;
export const showResult = (r: E4Result) => r.result === "violation" ? `violation ${r.kind}${r.property ? `/${r.property}` : ""} in ${r.steps.length} steps` : r.result === "error" ? `error ${r.errors.map((e) => e.message).join(" | ")}` : r.result;
export interface Compared {
  /** the gate that fails ("G1": the verdicts, the levels or the replay; "G3": the count bound) and why, or null */
  bad: { gate: "G1" | "G3"; why: string } | null;
  /** E4's result and the failures of its level, when it gave one */
  e4?: E4Result; failures: { level: number; kind: string; property?: string }[];
  replayed?: true; counted?: true;
  /** E2's counterexample passes the same units, so its times were compared too */
  timed?: true;
}

/** E2's detail in E4's words. E4 writes a detail as the search of the forms of 0.1 does; the search of 0.x, which is E2
 *  on E4's programs, says more: the state of the protocol, what it allows there, the fields of a message sent outside
 *  it, and why a 'precedes each' fails. */
const inE4Words = (detail: string) => detail
  .replace(/ in state '\w+'(, and has no handler for it)$/, "$1")
  .replace(/( \(state '\w+') only allows sending [\w ]+\)$/, "$1)")
  .replace(/^(the component sent \w+!\w+)(?:\(.*\))? with the protocol of ('\w+') in state '\w+', where .*$/, "$1, which the protocol of $2 does not allow in its state")
  .replace(/(\) was violated): .*$/, "$1");
/** What is wrong with E4's detail of a failure whose replay gives no message, or null: the text must be the one of its
 *  kind, and name the property as the service writes it, the state the last step shows, and messages of the program. */
function wrongDetail(service: string, component: string, r: Extract<E4Result, { result: "violation" }>): string | null {
  const last = r.steps[r.steps.length - 1] as { act?: { type: string; port?: string; msg?: string }; protocol: Record<string, unknown> };
  const flat = service.replace(/\s+/g, " ");
  const forms: Record<string, [RegExp, (m: RegExpExecArray) => boolean]> = {
    property: [/^property '(\w+)' \((.*)\) was violated$/, (m) => m[1] === r.property && flat.includes(`property ${m[1]}: ${m[2]} `)],
    obligation: [/^property '(\w+)' \((.* respond (.*))\) is still owed: with all clients quiet, nothing else can happen and the component has not done (.*)$/, (m) => m[1] === r.property && m[3] === m[4] && flat.includes(`property ${m[1]}: ${m[2]} `)],
    deadlock: [/^nothing else can happen and the component still owes a response on '(\w+)' \(state '(\w+)'\)$/, (m) => last.protocol[m[1]] === m[2]],
    queue_full: [/^the component sent (\w+!\w+) with the outgoing queue of '(\w+)' full \(queue (\d+)\)$/, (m) => m[1].startsWith(`${m[2]}!`) && component.includes(`send ${m[1]}`) && (flat.includes(`queue ${m[3]} `) || !flat.includes("queue "))],
    send_outside_protocol: [/^the component sent ((\w+)!\w+), which the protocol of '(\w+)' does not allow in its state$/, (m) => m[2] === m[3] && component.includes(`send ${m[1]}`)],
    missing_handler: [/^the component received (\w+)\?(\w+), which the protocol allows, and has no handler for it$/, (m) => m[1] in last.protocol && flat.includes(`message ${m[2]}`) && !component.includes(`on ${m[1]}?${m[2]}`)],
  };
  const f = forms[r.kind];
  if (!f) return `no text is known for a failure ${r.kind}`;
  const m = f[0].exec(r.detail);
  return m && f[1](m) ? null : `the detail is not that of the failure ${r.kind} of this trace`;
}
/** With clocks of dates and without `time`, what the length of a counterexample lacks of the search's level: the start,
 *  and the boundaries the clocks pass, each one step of the search, in place of the steps where time passes. Counted on
 *  the units that the first and the last step show, a unit that has no instant left out. */
function clockSteps(service: string, component: string, steps: readonly { act?: { type: string }; today?: Record<string, string> }[]): number {
  // (a deadlock shown by the start alone is one of the state before it)
  if (!steps[0]?.today || steps.length === 1) return 0;
  const { component: c } = buildModel(parse(service, "service"), parse(component, "component")), clocks = new Clocks(c!.clocks!);
  let n = 1 - steps.filter((s) => s.act?.type === "advance").length;
  c!.clocks!.forEach((d, i) => {
    const [from, to] = [steps[0], steps[steps.length - 1]].map((s) => parseUnit(s.today![d.name], d, d.name) as number);
    for (let u = from; u < to; u = clocks.next(i, u).unit) n++;
  });
  return n;
}
/** The units a counterexample passes: those of its start, and those after each of its steps where time passes */
const passed = (steps: readonly unknown[]) => JSON.stringify((steps as { act?: { type: string }; start?: string; today?: unknown }[]).filter((s, k) => k === 0 || s.act?.type === "advance").map((s) => s.today));
/** and its times: the start, and the ms that pass */
const times = (steps: readonly unknown[]) => (steps as { act?: { ms?: number }; start?: string }[]).flatMap((s) => s.start ?? s.act?.ms ?? []).join(", ");
const coded = (r: { code?: string; values?: Record<string, unknown> }) => JSON.stringify([r.code, r.values]);

/** `check`: the checker whose E4 is compared (a mutant's, in the mutation tests); `bound` false: G3 is not compared */
export function compareE4(service: string, component: string, e2: E4Result, check: typeof checkNow = checkNow, bound = true): Compared {
  const failures: Compared["failures"] = [];
  let e4: E4Result;
  try { e4 = check(service, component, { engine: "bdd", e4Failures: failures }); } catch (e) { return { bad: { gate: "G1", why: `E4 threw: ${(e as Error).message}` }, failures }; }
  const no = (why: string, gate: "G1" | "G3" = "G1"): Compared => ({ bad: { gate, why }, e4, failures });
  if (e4.result !== e2.result) return no(`E2 ${showResult(e2)}, E4 ${showResult(e4)}`);
  if (e2.result === "proved" && e4.result === "proved") {
    if (!bound) return { bad: null, e4, failures };
    return !(e4.states >= 1 && e4.states <= e2.states) ? no(`E4 has ${e4.states} skeletons, E2 ${e2.states} states`, "G3") : { bad: null, e4, failures, counted: true };
  }
  if (e2.result !== "violation" || e4.result !== "violation") return no(`both engines give ${e2.result}: nothing was compared`);
  if (e2.kind === "unreachable_goal") return e4.kind !== "unreachable_goal" || e4.detail !== e2.detail ? no(`E2 ${showResult(e2)}: ${e2.detail}; E4 ${showResult(e4)}: ${e4.detail}`) : { bad: null, e4, failures };
  const levelOf = (r: Extract<E4Result, { result: "violation" }>) => r.steps.length - 1 - (r.kind === "deadlock" || r.kind === "obligation" ? 0 : 1) + clockSteps(service, component, r.steps);
  const level = levelOf(e2);
  if (!failures.some((f) => f.level === level && f.kind === e2.kind && f.property === e2.property)) return no(`E2 ${showResult(e2)} at level ${level}; E4 found ${JSON.stringify(failures)}`);
  // the same failure has a counterexample of the same length; at one level E4 reports a check on a state first
  // (with a clock of dates the length counts the boundaries: how often time passes differs with the start)
  if (levelOf(e4) !== level) return no(`E2 ${showResult(e2)}, E4 ${showResult(e4)}: levels or lengths differ`);
  const run = runComponent(service, component, { trace: e4.steps });
  if (run.result !== "violation" || JSON.stringify(run.steps) !== JSON.stringify(e4.steps)) return no(`viz run does not reproduce E4's counterexample (${run.result})`);
  const said = `E4 reports ${showResult(e4)}, code ${e4.code}: ${e4.detail}`;
  const { message = "", where } = run as { message?: string; where?: string };
  if (run.kind !== e4.kind || run.property !== e4.property || coded(run) !== coded(e4) || !e4.detail.endsWith(message) || !e4.detail.includes(where ? `(${where})` : "")) return no(`${said}; viz run gives ${run.kind}${run.property ? `/${run.property}` : ""}, code ${run.code}: ${message}`);
  const wrong = message ? null : wrongDetail(service, component, e4);
  if (wrong) return no(`${said}; ${wrong}`);
  if (!failures.some((f) => f.level === level && f.kind === e4.kind && f.property === e4.property)) return no(`${said}; its failures are ${JSON.stringify(failures)}`);
  if (JSON.stringify(e4.steps) === JSON.stringify(e2.steps) && (e4.kind !== e2.kind || e4.property !== e2.property || coded(e4) !== coded(e2) || e4.detail !== inE4Words(e2.detail))) return no(`${said}; E2, on the same steps, ${showResult(e2)}, code ${e2.code}: ${e2.detail}`);
  // a counterexample's times follow from the units it passes: one ms is left of the first ones, and then the earliest
  // instants (Theorem 2), whatever the order of the other steps between
  const timed = !!(e2.steps[0] as { today?: unknown } | undefined)?.today && passed(e4.steps) === passed(e2.steps);
  if (timed && times(e4.steps) !== times(e2.steps)) return no(`E4's counterexample has the times ${times(e4.steps)}, and E2's, which passes the same units, ${times(e2.steps)}`);
  return { bad: null, e4, failures, replayed: true, ...(timed ? { timed: true } : {}) };
}
