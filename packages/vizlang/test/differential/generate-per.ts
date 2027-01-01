// Small random `per` programs with the forms that the other generators do not put in one, for the test of several instances
// (run-instances.ts): `pure` externals asked about the instance's key, about a value that the instance keeps, and about one that it
// let go and may get again; `only if` and outcome events; a port it requires keyed by a value of its client, which two instances may both hold;
// timelines, with moves back, windows and stored values; and timers that are due again at the instant at which they fire, so that no time passes.
import { rng } from "./generate-timed.js";

interface Prog { service: string; component: string }

/** `pure` externals, and a port keyed by the client's value */
export function generateAsked(seed: number): Prog {
  const rnd = rng(seed * 13 + 1), choose = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)], some = (p: number) => rnd() < p;
  const up = some(0.35), two = some(0.25), impure = some(0.3);
  const ask = () => (two && some(0.5) ? choose(["both(v, id)", "both(id, v)", "both(v, v)"]) : choose(["ok(v)", "ok(id)", "ok(v)", ...(impure ? ["seen(v)"] : [])]));
  const reply = (good: string, bad: string) => `if ${ask()} { send cli!${good} } else { send cli!${bad} }`;
  // what was said of `last` is kept in `had`: it is said again while `last` is kept, and may change once it was let go
  const again = `if last == v and ok(v) != had { send cli!Bad } else { had = ok(v)  last = ${choose(["v", "v", "none"])}  ${reply("Yes", "No")} }`;
  const onGo = choose([again, again, reply("Yes", choose(["No", "Bad"])), `if ok(id) and not ok(id) { send cli!Bad } else { ${reply("Yes", "No")} }`]);
  const props = [
    "never cli!Bad", "at_most 1 cli!Yes", "after ok(_) is true never cli!No", "cli!Yes only if ok(_) is true", "after cli!Yes never cli!No", "after cli?Go respond cli!Yes or cli!No or cli!Bad",
    ...(up ? ["up!Ask(w) only if ok(w) is true", "at_most 1 up!Ask"] : []),
  ].filter(() => some(0.3));
  return {
    service: `type K = opaque
contract C {
  key k: K
  message Go(v: K)
  message Yes
  message No
  message Bad
  queue 1${some(0.2) ? "\n  order none" : ""}
  protocol { initial I  I ? Go -> W  W ! Yes -> ${choose(["I", "E"])}  W ! No -> I  W ! Bad -> I }
}
${up ? `contract U { key u: K  message Ask(w: K)  message Ans  queue 1  protocol { initial I  I ? Ask -> W  W ! Ans -> ${choose(["I", "E"])} } }\n` : ""}service S {
  provides cli: C${up ? "\n  requires up: U max 1" : ""}
  external pure ok(x: K): bool
${two ? "  external pure both(x: K, y: K): bool\n" : ""}${impure ? "  external seen(x: K): bool\n" : ""}${(props.length ? props : ["never cli!Bad"]).map((p, i) => `  property p${i}: ${p}`).join("\n")}
${some(0.3) ? `  goal g: reach ${choose(["cli!Bad", "cli!Yes, cli!No", "cli!No"])}\n` : ""}}
`,
    component: `component X for S per id: K {
  var last: K
  var had: bool
${up ? "  var n: int[0..1]\n" : ""}  on cli?Go(v) { ${up && some(0.7) ? `if n == 0 { n = 1  ${some(0.5) ? "if ok(v) { send up[v]!Ask(v) }" : "send up[v]!Ask(v)"} }  ` : ""}${onGo} }
${up ? `  on up[c]?Ans { ${choose(["n = 0", "if ok(c) { last = c }  n = 0", "last = c"])} }\n` : ""}}
`,
  };
}

/** a timer that is due again each time it fires, with a lag of 0: for ever, or until the program lets it go. While it is, no time passes, for its instance and for those that share the clock with it: what `u` does
 *  later comes in no such run, and comes in those where nobody armed the timer, or where it was let go */
export function generateStill(seed: number): Prog {
  const rnd = rng(seed * 19 + 5), choose = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)], some = (p: number) => rnd() < p;
  const two = some(0.3), again = two ? "start v at now" : "start t at now", done = choose(["cancel u  send cli!Ok", "b = false"]);
  const onT = choose([again, again, `if b { ${again} } else { ${done} }`, `if n == 1 { n = 0  ${done} } else { n = n + 1  ${again} }`]);
  const props = ["never cli!Late", "never cli!Ok", "at_most 1 cli!Late", `after cli?Go respond cli!Ok or cli!Late within ${choose([1, 2])}ms`, "cli!Ok precedes cli!Late"].filter(() => some(0.3)), goal = some(0.4);
  return {
    service: `type K = opaque
contract C {
  key k: K
  message Go(x: bool)
  message Ok
  message Late
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Late -> ${choose(["I", "E"])} }
}
service S {
  provides cli: C
  time { timer lag 0ms }
${(props.length || goal ? props : ["never cli!Late"]).map((p, i) => `  property p${i}: ${p}\n`).join("")}${goal ? `  goal g: reach ${choose(["cli!Late", "cli!Ok", "cli!Late"])}\n` : ""}}
`,
    component: `component X for S per id: K {
  var b: bool
  var n: int[0..1]
  timer t
  timer u
${two ? "  timer v\n" : ""}  on cli?Go(x) { b = x  ${choose(["start t at now", "start t at now", "if x { start t at now }"])}  start u after ${choose([1, 2])}ms }
  on t { ${onT} }
${two ? "  on v { start t at now }\n" : ""}  on u { send cli!Late }
}
`,
  };
}

/** timelines: a value from the client, one that the instance stored, and the counter */
export function generateLines(seed: number): Prog {
  const rnd = rng(seed * 17 + 9), choose = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)], some = (p: number) => rnd() < p;
  const R = choose([1, 2]), N = 1, back = some(0.5), lo = choose([0, 1]), hi = lo + choose([0, 1]), off = () => choose(["", "", " + 1", " - 1"]), op = () => choose(["<", "<=", ">", ">=", "=="]);
  const guard = choose([`now(H) ${op()} a${off()}`, `b != none and a ${op()} b${off()}`, `b != none and now(H) ${op()} b${off()} and a ${op()} now(H)`]);
  const props = ["never cli!Bad", "at_most 1 cli!Bad", "cli!Bad precedes cli!Ok", "after cli!Bad never cli!Ok"].filter(() => some(0.4));
  return {
    service: `type K = opaque
type H = timeline${back ? ` back ${R} max ${N}` : ""}
contract C {
  key k: K
  message Set(x: H[${lo}..${hi}])
  message Ask
  message Ok
  message Bad
  queue 1
  protocol { initial I  I ? Set -> I  I ? Ask -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
${(props.length ? props : ["never cli!Bad"]).map((p, i) => `  property p${i}: ${p}`).join("\n")}
}
`,
    component: `component X for S per id: K {
  var a: H
  var b: H
  on cli?Set(x) { ${choose(["a = x", "b = a  a = x", "a = x  b = now(H)"])} }
  on cli?Ask { if a != none and ${guard} { send cli!Bad } else { ${choose(["", "a = none  ", "b = now(H)  "])}send cli!Ok } }
}
`,
  };
}
