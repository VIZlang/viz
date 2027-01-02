// Random programs with time whose messages are taken out of order, for the region-graph differential (run-timed.ts --reorder): a `reorder`
// budget or `order none`, two or three messages on their way, instants in them, copies, and either side of the port. A round has
// a message A and a message B, that may come in either order; an answer, or a timer, ends it.
//   provides   the client sends A and B, or B and A, at once; the component answers R once it has both
//   two ways   (one seed in eight) the program of docs/design/reorder-takes.md, section 1, with time: the client sends M N M N, and only one
//              take of the second N, not of the first, fills the queue of the answers
//   requires   the component sends R, and its backend answers with A and then B; a copy comes with a `dup` budget
import { rng } from "./generate-timed.js";

function twoWays(rnd: () => number): { service: string; component: string } {
  const choose = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const field = choose(["K", "N", ""]), has = (m: string) => (m === field ? "(dl: time[0ms..1ms])" : ""), arg = (m: string) => (m === field ? "(dl)" : "");
  const instant = (m: string) => choose(["", "t = now  ", ...(m === field ? ["t = dl  "] : [])]);
  const service = `contract C {
  message K${has("K")}
  message M
  message N${has("N")}
  message Q
  queue 4
  protocol {
    initial P0
    P0 ? K -> P1
    P1 ! Q -> C1
    P1 ? M -> P2  P2 ? N -> P3  P3 ? M -> P4  P4 ? N -> P5
    C1 ? N -> D1  D1 ! Q -> C2  C2 ? M -> D2  D2 ! Q -> C3  C3 ? N -> D3  D3 ! Q -> C4  C4 ? M -> D4  D4 ! Q -> C5
  }
}
service S {
  provides cli: C
  time { timer lag ${choose([0, 1])}ms }
  property p0: ${choose(["cli?K precedes each cli!Q", "after cli?K respond cli!Q within 1ms", "at_most 5 cli!Q within 1ms"])}
  faults { reorder 1 on cli }
}
`;
  const component = `component W for S {
  var t: time
  timer tm
  on cli?K${arg("K")} { ${instant("K")}${choose(["", "start tm after 1ms  "])}send cli!Q }
  on cli?M { ${instant("M")}send cli!Q }
  on cli?N${arg("N")} { ${instant("N")}send cli!Q }
  on tm { t = none }
}
`;
  return { service, component };
}

export function generateTimedReorder(seed: number): { service: string; component: string } {
  const rnd = rng(seed * 11 + 5);
  const choose = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  if (seed % 8 === 0) return twoWays(rnd);
  const c = () => choose([0, 1, 2]), c1 = () => choose([1, 2]);
  const provided = rnd() < 0.4, none = rnd() < 0.25, dup = rnd() < (provided ? 0.25 : 0.6);
  const field = choose(["A", "B", "", ""]), window = `(dl: time[${choose([0, 0, 1])}ms..${c1()}ms])`;
  const p = provided ? "cli" : "be";
  // whether the component's side takes B before A too: where it does not, a B that comes first is rejected
  const both = rnd() < 0.6;
  const protocol = provided
    ? ["I ? A -> X", "X ? B -> Y", ...(both ? ["I ? B -> Z", "Z ? A -> Y"] : []), ...(rnd() < 0.3 ? ["X ? A -> X"] : []), "Y ! R -> I"]
    : ["I ? R -> X", "X ! A -> Z", "Z ! B -> I", ...(both ? ["X ! B -> Y", "Y ! A -> I"] : [])];
  // the first one, without instants, fails only out of order: a B that comes before A is rejected, and nothing is left to come
  const props = [
    ...(provided ? [] : [`after ${p}!R respond ${p}?B`]),
    `${p}?A precedes each ${p}?B`,
    `${p}?A precedes each ${p}?B within ${c()}ms`,
    `after ${p}?A for ${c1()}ms: never ${p}?B`,
    `at_most 1 ${p}!R within ${c1()}ms`,
    ...(provided ? [`${p}?B precedes each ${p}!R within ${c1()}ms`, `after ${p}?A respond ${p}!R within ${c1()}ms`] : [`after ${p}!R for ${c()}ms: never ${p}?A`]),
  ].filter((_x, k) => rnd() < (k || provided ? 0.15 : field ? 0.1 : 0.8));
  const service = [
    "contract C {",
    ...["A", "B"].map((m) => `  message ${m}${m === field ? window : ""}`),
    "  message R",
    ...(none ? ["  order none"] : []),
    `  queue ${choose([2, 2, 3])}`,
    `  protocol { initial I  ${protocol.join("  ")} }`,
    "}",
    ...(provided ? [] : ["contract F {", "  message Go", "  queue 1", "  protocol { initial I  I ? Go -> E }", "}"]),
    "service S {",
    ...(provided ? ["  provides cli: C"] : ["  provides f: F", "  requires be: C"]),
    `  time { timer lag ${choose([0, 0, 1])}ms }`,
    ...props.map((x, k) => `  property p${k}: ${x}`),
    ...(none && !dup ? [] : [`  faults { ${[...(none ? [] : [`reorder ${choose([1, 1, 2])} on ${p}`]), ...(dup ? [`dup 1 on ${p}`] : [])].join(", ")} }`]),
    "}",
    "",
  ].join("\n");
  // a message is kept as an instant: when it came, or the instant it carries
  const at = (m: string) => (m === field && rnd() < 0.7 ? "dl" : "now");
  const answer = provided ? "send cli!R" : "";
  const done = provided
    ? choose([answer, `start tm after ${c()}ms`, `if a != none { if now ${choose(["<", ">="])} a + ${c()}ms { ${answer} } else { start tm after ${c()}ms } } else { ${answer} }`])
    : choose(["", "", `if not again { again = true  start tm after ${c1()}ms }`]);
  const on = (m: string, mine: string, other: string) => {
    const set = `${mine} = ${at(m)}`, end = `if ${other} != none { ${done}  a = none  b = none }`;
    return `  on ${p}?${m}${m === field ? "(dl)" : ""} { ${set}  ${end} }`;
  };
  const component = [
    "component W for S {",
    "  var a: time",
    "  var b: time",
    ...(provided ? [] : ["  var again: bool"]),
    "  timer tm",
    ...(provided ? [] : ["  on f?Go { send be!R }"]),
    on("A", "a", "b"),
    on("B", "b", "a"),
    `  on tm { ${provided ? answer : "send be!R"} }`,
    "}",
    "",
  ].join("\n");
  return { service, component };
}
