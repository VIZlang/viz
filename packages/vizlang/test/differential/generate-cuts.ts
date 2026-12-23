// Generator of small random programs whose handler asks an external for more than 12 results on some of its runs, which
// cuts the runs of that action there (docs/spec.md, rule 5.3; docs/design/po9-proof.md): the handler is a random tree of
// questions to the external, tests of an integer field, an integer variable or, with `clock`, now(D), and answers, some
// of them after 13 more questions, to that external or to a second one. Which runs a state lists, and so whether the
// answer Err is met, depends on the values of the state and on the order of the results, false before true. Err is
// forbidden by a property or, in some programs, what a goal reaches. For test/d6.ts and test/e4-clock.ts.
import { check } from "../../src/check/oracle.js";
import type { Mutation } from "../mutant.js";
import { type compareE4, type E4Result } from "./compare-e4.js";
import { rng } from "./generate-timed.js";

export interface GeneratedCut { seed: number; service: string; component: string }

export function generateCuts(seed: number, clock: boolean): GeneratedCut {
  const rnd = rng(seed * 11 + (clock ? 7 : 2));
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)];
  const lo = pick([0, -2]), hi = lo + int(1, 4), many = () => `if ${pick(["ok", "ok", "ko"])}() { } `.repeat(13);
  const test = () => pick([`n ${pick(["==", "<", ">"])} ${int(lo, hi)}`, `m ${pick(["==", "<"])} ${int(lo, hi)}`,
    ...(clock ? [`now(Day) ${pick(["==", "<", ">"])} @2027-01-${int(29, 31)}`, `a != none and now(Day) - a ${pick(["==", ">"])} ${int(0, 1)}`] : [])]);
  const tree = (depth: number): string => {
    const x = rnd();
    if (depth === 0 || x < 0.1) return `${rnd() < 0.4 ? many() : ""}${pick(["m = n  ", ""])}${clock ? pick(["a = now(Day)  ", ""]) : ""}send cli!${rnd() < 0.3 ? "Err" : "Ok"}`;
    return `if ${x < 0.5 ? pick(["ok()", "not ok()"]) : test()} { ${tree(depth - 1)} } else { ${tree(depth - 1)} }`;
  };
  const goal = rnd() < 0.25;
  const service = `${clock ? "type Day = date 1d in @2027-01-29 .. @2027-01-31 zone +00:00\n" : ""}type N = int[${lo}..${hi}]
contract C {
  message Req(n: N)
  message Ok
  message Err
  queue 1
  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Err -> I }
}
service S {
  provides cli: C
  external ok(): bool
  external ko(): bool
  ${goal ? "goal g0: reach cli!Err" : "property p0: never cli!Err"}
}
`;
  const component = `component Impl for S {\n  var m: N = ${lo}\n${clock ? "  var a: Day\n" : ""}  on cli?Req(n) { ${clock ? "if now(Day) < now(Day) { }  " : ""}${tree(3)} }\n}\n`;
  return { seed, service, component };
}

/** the run that a search which met a cut and nothing else names: `inconclusive`, with the code of that limit */
const cutOf = (r: E4Result | undefined) => (r?.result === "inconclusive" && r.code === "limit.external_calls" ? r.cut : undefined);
/** what E4 says of a cut of the handler of a message of `port` by a call to `external` */
export const cutText = (external: string, port = "cli") => `deliver on '${port}': a call to ${external} needs a result beyond the 12th of the run`;

/** The default engine with its cuts told, for `cutsOfE2`: each cut it meets, and the level of each state it expands. The
 *  search of the programs of 0.x does not name the external of a cut, so every program takes the search over the step
 *  function here. */
export const E2_CUTS: Mutation = { name: "the cuts of the default engine told", file: "check/keyed.ts", from: "          cutHere ??= cutText(s, a, r);\n",
  to: "          cutHere ??= cutText(s, a, r);\n          (globalThis as { e2Cut?: (x: string) => void }).e2Cut?.(cutText(s, a, r));\n",
  also: [["    const keepCut: string | null = firstCut;\n", "    const keepCut: string | null = firstCut;\n    { let level = 0; for (let k = parentOf(id); k >= 0; k = parentOf(k)) level++; (globalThis as { e2Level?: (n: number) => void }).e2Level?.(level); }\n"],
    ["  if (newForms(service, impl.declaration())) return exploreKeyed(service, impl, opts);\n", "  if (impl) return exploreKeyed(service, impl, opts);\n", "check/explore.ts"]] };
/** The result of the default engine, and every cut that it lists at the first level with one, as E4 tells them. `told`: the
 *  checker with E2_CUTS. */
export function cutsOfE2(told: typeof check, service: string, component: string): { e2: E4Result; cuts: string[] } {
  const g = globalThis as { e2Cut?: (x: string) => void; e2Level?: (n: number) => void }, cuts = new Set<string>();
  let level = 0, first = Infinity;
  g.e2Level = (n) => { level = n; };
  g.e2Cut = (x) => {
    const m = /^delivers (\w+)\?\w+.* to the component: the call (\w+)\(/.exec(x);
    if (!m) throw new Error(`a cut told in another way: ${x}`);
    if (level > first) return;
    first = level;
    cuts.add(cutText(m[2], m[1]));
  };
  const e2 = check(service, component);
  try { if (told(service, component).result !== e2.result) throw new Error(`the default engine with its cuts told does not give ${e2.result}`); } finally { delete g.e2Cut; delete g.e2Level; }
  return { e2, cuts: [...cuts] };
}
/** What is wrong with E4 on a program: compareE4's reason, or null. Where both engines say only that a run was cut, E4 must
 *  name one of the cuts that E2 lists at the first level with one (each engine names the first of its search, and two of
 *  one level may come in another order). */
export function cutBad(c: ReturnType<typeof compareE4>, e2: E4Result, cuts: string[]): string | null {
  const [e2cut, cut] = [cutOf(e2), cutOf(c.e4)];
  if (!e2cut || !cut) return c.bad?.why ?? null;
  return cuts.includes(cut) ? null : `E4 names the cut "${cut}", and E2 lists ${cuts.map((x) => `"${x}"`).join(", ")}`;
}
