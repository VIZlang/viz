// Self-test of F4 arithmetic (docs/design/0.1-language.md): `*`, `/` (truncating), `%` (the sign of the dividend),
// `min`, `max`, `abs` and `round_div` in its five modes, on exact integers. round_div against a reference that
// computes with rationals, over every mode and signs; division by zero; range errors at the boundaries;
// intermediate values beyond 2^53, exact; and what the typechecker and the parser reject.
import { check, runComponent } from "../src/check/oracle.js";
import { idiv, imod, imul, iadd, roundDiv } from "../src/check/impl.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}${"detail" in r ? ": " + r.detail : ""}`;

console.log("[round_div, / and %]");
{
  // the reference: a/b as a reduced fraction, rounded by the definition of each mode
  const ref = (a: number, b: number, mode: string): number => {
    const q = a / b; // exact enough for |a|, |b| <= 20
    const fl = Math.floor(q), ce = Math.ceil(q);
    if (fl === ce) return fl;
    const frac = q - fl; // in (0, 1)
    switch (mode) {
      case "trunc": return q < 0 ? ce : fl;
      case "floor": return fl;
      case "ceil": return ce;
      case "half_up": return Math.abs(frac - 0.5) < 1e-9 ? (q < 0 ? fl : ce) : frac > 0.5 ? ce : fl;
      case "half_even": return Math.abs(frac - 0.5) < 1e-9 ? (fl % 2 === 0 ? fl : ce) : frac > 0.5 ? ce : fl;
    }
    throw new Error(mode);
  };
  let bad = "", n = 0;
  for (const mode of ["trunc", "floor", "ceil", "half_up", "half_even"]) {
    for (let a = -20; a <= 20; a++) for (let b = -6; b <= 6; b++) {
      if (b === 0) continue;
      n++;
      const got = roundDiv(a, b, mode), want = ref(a, b, mode);
      if (got !== want && !bad) bad = `round_div(${a}, ${b}, ${mode}) = ${got}, want ${want}`;
    }
  }
  line(!bad, `round_div in every mode against the rational reference (${n} cases)${bad ? ": " + bad : ""}`);
  line(roundDiv(5, 2, "half_up") === 3 && roundDiv(-5, 2, "half_up") === -3 && roundDiv(5, 2, "half_even") === 2 && roundDiv(7, 2, "half_even") === 4 && roundDiv(-7, 2, "half_even") === -4,
    "halves: half_up away from zero, half_even to the even neighbour");
  line(idiv(7, 2) === 3 && idiv(-7, 2) === -3 && idiv(7, -2) === -3 && imod(7, 2) === 1 && imod(-7, 2) === -1 && imod(7, -2) === 1,
    "/ truncates toward zero and % has the sign of the dividend");
  const M = Number.MAX_SAFE_INTEGER;
  const big = imul(M, M);
  line(typeof big === "bigint" && idiv(big, M) === M && iadd(imul(M, 3), imul(M, -3)) === 0, `beyond 2^53 the values are exact: M*M = ${big}, (M*M)/M = M`);
}

// ---- a component that computes
const svc = (fields: string, props = "") => `
contract C {
  message Go(${fields})
  message Ok(r: R)
  message Bad
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I }
}
service S {
  provides cli: C
${props}
}
`;
const comp = (vars: string, body: string) => `
component X for S {
${vars}
  on cli?Go${body.startsWith("(") ? "" : ""} ${body}
}
`;

console.log("[in a component]");
{
  const s = `type A = int[-7..7]\ntype B = int[-3..3]\ntype R = int[-100..100]\n` + svc("a: A, b: B", "  property no_bad: never cli!Bad");
  // the checker tries every a and b: b == 0 is a division by zero, with its line
  const c = comp("", "(a, b) {\n  send cli!Ok(a / b + a % b)\n}");
  const r = check(s, c);
  line(r.result === "violation" && r.kind === "runtime_error" && /division by zero/.test(r.detail ?? "") && /line 5/.test(r.detail ?? ""), `division by zero is a runtime error with its line: ${show(r)}`);
  const c2 = comp("", "(a, b) {\n  if b != 0 { if a == (a / b) * b + a % b { send cli!Ok(round_div(a, b, half_even)) } else { send cli!Bad } } else { send cli!Ok(min(a, 0) + max(b, 0) + abs(a)) }\n}");
  const r2 = check(s, c2);
  line(r2.result === "proved", `a == (a / b) * b + a % b for every a and b: ${show(r2)}`);
  // the result's range is checked where it is stored: at the boundary, and one past it
  const s3 = `type A = int[-7..7]\ntype B = int[-3..3]\ntype R = int[-21..20]\n` + svc("a: A, b: B");
  const r3 = check(s3, comp("", "(a, b) {\n  send cli!Ok(a * b)\n}"));
  line(r3.result === "violation" && r3.kind === "runtime_error" && /21 is outside int\[-21..20\]/.test(r3.detail ?? ""), `a product one past the range: ${show(r3)}`);
  const r4 = check(s3.replace("int[-21..20]", "int[-21..21]"), comp("", "(a, b) {\n  send cli!Ok(a * b)\n}"));
  line(r4.result === "proved", `the same product within the range: ${show(r4)}`);
}
{
  // intermediate values beyond 2^53 are exact: (x * y) / y == x for x and y near 2^40
  const s = `type X = int[1099511627770..1099511627776]\ntype R = int[0..1]\n` + svc("x: X, y: X", "  property no_bad: never cli!Bad");
  const c = comp("", "(x, y) {\n  if (x * y) / y == x and (x * y) % y == 0 and x * y - x * y + 1 == 1 { send cli!Ok(1) } else { send cli!Bad }\n}");
  const r = check(s, c);
  line(r.result === "proved", `products near 2^80 are exact: ${show(r)}`);
  // a value beyond 2^53 that reaches a variable is outside its range
  const r2 = check(s, comp("  var big: int[0..9007199254740991]", "(x, y) {\n  big = x * y\n  send cli!Ok(1)\n}"));
  line(r2.result === "violation" && r2.kind === "runtime_error" && /= 1208925819\d+ is outside/.test(r2.detail ?? ""), `stored beyond 2^53: ${show(r2)}`);
  // viz run shows the same
  if (r2.result === "violation") {
    const x = runComponent(s, comp("  var big: int[0..9007199254740991]", "(x, y) {\n  big = x * y\n  send cli!Ok(1)\n}"), { trace: r2.steps } as never) as { result: string };
    line(x.result === "violation", `viz run replays it (${x.result})`);
  }
}

console.log("[constants folded exactly]");
{
  // the checker groups the values a program only compares with == against constants; a constant written as
  // 9007199254740991 + 2 - 9007199254740991 is 2, as the handler computes it, not 1 (floating point): else 2 and 3
  // would share a region, and with queue 1 the environment would never send 3, the value that reaches Bad
  const s = `type A = int[0..3]\ntype R = int[0..3]\n` + svc("a: A", "  property no_bad: never cli!Bad");
  const c = comp("", "(a) {\n  if a == 9007199254740991 + 2 - 9007199254740991 { send cli!Ok(0) } else if a == 0 { send cli!Ok(0) } else if a == 1 { send cli!Ok(0) } else { send cli!Bad }\n}");
  const r = check(s, c);
  line(r.result === "violation" && r.property === "no_bad", `a value that a folded constant leaves apart still reaches Bad: ${show(r)}`);
}

console.log("[what is rejected]");
{
  const s = `type A = int[0..3]\ntype R = int[0..3]\ntype D = duration { 1s }\n` + svc("a: A");
  const cases: [string, string, string, string][] = [
    ["a duration times an integer", "  var d: D", "(a) { if d * 2 == d { } send cli!Ok(0) }", "instants and durations take no '*'"],
    ["round_div without a mode", "", "(a) { send cli!Ok(round_div(a, 2)) }", "round_div(a, b, mode)"],
    ["round_div with an unknown mode", "", "(a) { send cli!Ok(round_div(a, 2, nearest)) }", "one of trunc, floor, ceil, half_up, half_even"],
    ["abs of two", "", "(a) { send cli!Ok(abs(a, 1)) }", "'abs' takes 1 argument"],
    ["min of a bool", "", "(a) { send cli!Ok(min(a, true)) }", "'min' takes integers"],
    ["a literal beyond 2^53", "", "(a) { send cli!Ok(a * 9007199254740993) }", "beyond 2^53 - 1"],
  ];
  for (const [what, vars, body, frag] of cases) {
    const r = check(s, comp(vars, body));
    const msg = r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : r.result;
    line(r.result === "error" && msg.includes(frag), `${what}: ${msg}`);
  }
  const wide = check(`type A = int[0..9007199254740992]\ntype R = int[0..3]\n` + svc("a: A"), comp("", "(a) { send cli!Ok(0) }"));
  line(wide.result === "error" && wide.errors[0].message.includes("beyond 2^53 - 1"), `a range beyond 2^53: ${wide.result === "error" ? wide.errors[0].message : wide.result}`);
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
