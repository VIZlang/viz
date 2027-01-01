// Ordered values (0.1, F6; AT8): a type of an infinite total order, compared only. The checker explores order
// patterns by rank renaming; a reference with concrete integers, re-spaced after every step, must agree with it.
//   tsx test/ordered.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, runComponent } from "../src/check/oracle.js";
import { BadMessage, Runtime } from "../src/runtime/index.js";
import { RType, Value } from "../src/lang/typecheck.js";
import { compare, gaps, isOrdered, ordOf, ordOut, orderedIn } from "../src/lang/ordered.js";
import { State } from "../src/run/step.js";
import { load, loadGenerated, semantics } from "../../../test/conformance/harness.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
type R = ReturnType<typeof check>;
const show = (r: R) => r.result === "violation" ? `violation/${r.kind}${r.property ? `/${r.property}` : ""}, ${r.states} states` : r.result === "error" ? `error: ${r.errors.map((e) => e.message).join(" | ")}` : `${r.result}, ${"states" in r ? r.states : ""} states`;
const errs = (r: R) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : "");

/** The reference (AT8): breadth-first search over the step function with concrete integers. After every step the
 *  ordered values are re-spaced to 0, w + 1, 2(w + 1), …; the environment takes a present value, or one of the w
 *  integers in each gap. Independent of the checker's renaming. Returns the first violation's kind and property. */
function reference(svc: string, comp: string, max = 50_000): string {
  const pair = load(svc, comp);
  const sem = semantics(pair);
  const w = Math.max(0, ...pair.service.ports.flatMap((p) => [...p.contract.messages.values()].map((m) => m.fields.filter((f) => f.type.k === "ordered").length)));
  const respace = (s: State): State => {
    const vs = orderedIn(s);
    const to = new Map(vs.map((v, r) => [v, `~${r * (w + 1)}`]));
    return JSON.parse(JSON.stringify(s), (_k, y) => (typeof y === "string" && y.startsWith("~") ? to.get(y) : y));
  };
  const values = (s: State) => (t: RType): Value[] => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": return t.values;
      case "int": return Array.from({ length: t.hi - t.lo + 1 }, (_x, i) => t.lo + i);
      case "ordered": {
        const ints = orderedIn(s).map((v) => Number(v.slice(1)));
        const top = ints.length ? ints[ints.length - 1] : -1;
        const out: Value[] = [];
        for (let x = (ints[0] ?? 0) - w; x <= top + w; x++) out.push(`~${x}`);
        return ints.length ? out : Array.from({ length: w }, (_x, j) => `~${j}`);
      }
      default: return [];
    }
  };
  const start = sem.initial();
  if (start.k !== "ok") return "error";
  const seen = new Set<string>([JSON.stringify(start.state)]);
  let level = [start.state];
  while (level.length) {
    const next: State[] = [];
    for (const s of level) {
      for (const a of sem.enabled(s, values(s))) {
        const stack: boolean[][] = [[]];
        while (stack.length) {
          const ext = stack.pop()!;
          const r = sem.step(s, a, ext);
          if (r.k === "need_external") { stack.push([...ext, true], [...ext, false]); continue; }
          if (r.k === "cut") throw new Error("internal error: a run with more than 12 external results, which this reference explorer does not model (D6)");
          if (r.k === "violation") return `${r.kind}${r.property ? `/${r.property}` : ""}`;
          if (r.k !== "ok") continue;
          const n = respace(r.state);
          const key = JSON.stringify(n);
          if (seen.has(key)) continue;
          seen.add(key);
          if (seen.size > max) return "budget";
          next.push(n);
        }
      }
    }
    level = next;
  }
  return "proved";
}
const verdict = (r: R) => r.result === "violation" ? `${r.kind}${r.property ? `/${r.property}` : ""}` : r.result;

console.log("[the decimals]");
{
  line(ordOf(3) === "~3" && ordOf("-0.250") === "~-0.25" && ordOf("18446744073709551617") === "~18446744073709551617" && ordOf("abc") === null && ordOf(1e21) === "~1000000000000000000000",
    "a number or a decimal string is read exactly, in one canonical form");
  line(compare("~1.5", "~1.49") > 0 && compare("~-2", "~-10") > 0 && compare("~18446744073709551617", "~18446744073709551616") > 0 && compare("~2", "~2.0".replace(".0", "")) === 0,
    "the order is the order of the numbers, beyond 2^53 too");
  const g = gaps(["~0", "~1"], 3);
  line(g.length === 3 && g.flat().every((v, i, all) => i === 0 || compare(all[i - 1], v) < 0) && compare(g[1][0], "~0") > 0 && compare(g[1][2], "~1") < 0,
    `w values in each gap, in order: ${JSON.stringify(g)}`);
  line(ordOut("~3") === 3 && ordOut("~18446744073709551617") === "18446744073709551617", "a trace writes a number, or a string when no number holds it exactly");
  line(ordOut("~9007199254740991") === 2 ** 53 - 1 && [["~9007199254740992", "9007199254740992"], ["~-9007199254740992", "-9007199254740992"], ["~1000000000000000000000", "1000000000000000000000"]].every(([v, out]) => ordOut(v!) === out && ordOf(out) === v),
    "an integer of 2^53 or more in size is written as a string, and read back as the same value");
}

const report = (extra = "") => `
type Stamp = ordered
contract C {
  message Report(at: Stamp)
  message Accepted
  message Stale
  queue 1
  protocol { initial I  I ? Report -> W  W ! Accepted -> I  W ! Stale -> I }
}
service S {
  provides cli: C
${extra}}
`;
const stale = (cmp: string) => `
component X for S {
  var last: Stamp
  on cli?Report(at) { if last == none or ${cmp} { last = at  send cli!Accepted } else { send cli!Stale } }
}
`;

console.log("[stale reports and monotonic counters (AT8)]");
{
  const never = report("  property no_stale: never cli!Stale\n");
  const eq = check(never, stale("last < at"));
  line(eq.result === "violation" && eq.property === "no_stale", `a repeated stamp is stale: ${show(eq)}`);
  if (eq.result === "violation") {
    const again = runComponent(never, stale("last < at"), { trace: eq.steps }) as { result: string; property?: string };
    line(again.result === "violation" && again.property === "no_stale", `viz run replays it (${JSON.stringify(eq.steps.filter((s) => (s as { act?: { type: string } }).act?.type === "env_send").map((s) => (s as unknown as { act: { values: unknown[] } }).act.values))})`);
  }
  // a counter that only accepts a stamp above the last never goes back: with no range, for any total order
  const mono = report("  property no_stale: never cli!Stale\n");
  const swap = check(mono, stale("at < last"));
  line(swap.result === "violation", `the comparison reversed is caught: ${show(swap)}`);
  // the stamps the component accepts increase: an always property over two stored values
  const twice = `
type Stamp = ordered
contract C {
  message Report(at: Stamp, prev: Stamp)
  message Accepted
  message Stale
  queue 1
  protocol { initial I  I ? Report -> W  W ! Accepted -> I  W ! Stale -> I }
}
service S {
  provides cli: C
  property ok: never cli!Stale
}
`;
  const c2 = `
component X for S {
  var last: Stamp
  on cli?Report(at, prev) {
    if prev < at and (last == none or last <= prev) { last = at  send cli!Accepted }
    else if prev < at and last < at { last = at  send cli!Accepted }
    else { send cli!Stale }
  }
}
`;
  const two = check(twice, c2);
  line(two.result === "violation" && verdict(two) === reference(twice, c2), `two new values in one message take every pattern: checker ${verdict(two)}, reference ${reference(twice, c2)}`);
  // proved: the stamps the component accepts strictly increase, whatever the order's values
  const inc = `
type Stamp = ordered
contract C {
  message Report(at: Stamp)
  message Accepted
  message Stale
  message Bad
  queue 1
  protocol { initial I  I ? Report -> W  W ! Accepted -> I  W ! Stale -> I  W ! Bad -> I }
}
service S {
  provides cli: C
  property increasing: never cli!Bad
}
`;
  const incC = `
component X for S {
  var last: Stamp
  var old: Stamp
  on cli?Report(at) {
    if last == none or last < at {
      old = last
      last = at
      if old != none and last <= old { send cli!Bad } else { send cli!Accepted }
    } else { send cli!Stale }
  }
}
`;
  const p = check(inc, incC), pref = reference(inc, incC);
  line(p.result === "proved" && pref === "proved", `accepted stamps strictly increase, with no range: checker ${show(p)}, reference ${pref}`);
  for (const [what, svc, comp] of [
    ["stale, <", never, stale("last < at")],
    ["stale, <=", never, stale("last <= at")],
    ["stale, >", never, stale("last > at")],
    ["no property", report(), stale("last < at")],
  ] as const) {
    const c = check(svc, comp), ref = reference(svc, comp);
    line(verdict(c) === ref, `${what}: checker ${verdict(c)}, reference ${ref}`);
  }
}

console.log("[maps keyed by an ordered value]");
{
  const svc = `
type Stamp = ordered
contract C {
  message Put(at: Stamp)
  message Get(at: Stamp)
  message Ok
  message Missing
  queue 1
  protocol { initial I  I ? Put -> W  I ? Get -> W  W ! Ok -> I  W ! Missing -> I }
}
service S {
  provides cli: C
  property found: never cli!Missing
}
`;
  const comp = `
component X for S {
  var seen: set Stamp max 2
  on cli?Put(at) { if size(seen) < 2 { add at to seen }  send cli!Ok }
  on cli?Get(at) { if at in seen { send cli!Ok } else { send cli!Missing } }
}
`;
  const c = check(svc, comp), ref = reference(svc, comp);
  line(c.result === "violation" && verdict(c) === ref, `a set of stamps: checker ${verdict(c)}, reference ${ref}`);
}

console.log("[a property binds values of one type: a type written in place is its own]");
{
  const DATE = "date 1d in @2027-01-01 .. @2027-01-02 zone +00:00";
  /** the fields x of A and B have the types t1 and t2 */
  const bound = (t1: string, t2: string, prop: string, types = "") => `${types}
contract C { message A(x: ${t1})  message B(x: ${t2})  queue 1  protocol { initial I  I ? A -> W  W ? B -> V } }
service S { provides p: C  ${types.includes("duration") ? "time { timer lag 1ms }  " : ""}property q: ${prop} }`;
  const impl = "component X for S { on p?A(x) { }  on p?B(y) { } }";
  const props = ["p?A(x) precedes each p?B(x)", "after p?A(x) respond p?B(x)", "p?A(x) or p?B(x) precedes each p?B(x)", "p?B(x) only if p?A(x)"];
  const codeOf = (c: typeof check, s: string) => { const r = c(s, impl); return r.result === "error" ? r.errors[0].code : r.result; };
  /** where the error of two types is: the second event that uses the name, on the line of the property (the event on
   *  the right, but for 'or', whose alternatives come first) */
  const second = (p: string) => p.includes(" or ") ? p.indexOf("p?B(x)") : p.lastIndexOf("p?");
  const placed = (c: typeof check, s: string, p: string) => {
    const r = c(s, impl), at = s.indexOf(`property q: ${p}`) + "property q: ".length + second(p), before = s.slice(0, at).split("\n");
    return r.result === "error" && r.errors[0].line === before.length && r.errors[0].column === before[before.length - 1].length + 1;
  };
  /** the two types, their declarations, and whether they are one type */
  const cases: [string, string, string, boolean][] = [
    ["ordered", "ordered", "", false], ["T", "ordered", "type T = ordered", false], ["T", "U", "type T = ordered type U = ordered", false], ["T", "T", "type T = ordered", true],
    [DATE, DATE, "", false], ["D", DATE, `type D = ${DATE}`, false], ["D", "D", `type D = ${DATE}`, true],
    ["opaque", "opaque", "", false], ["K", "K", "type K = opaque", true],
    // an anonymous enum with the values of another is that enum; an integer is an integer, whatever its range
    ["enum { V1, V2 }", "enum { V1, V2 }", "", true], ["int[0..1]", "int[0..2]", "", true], ["bool", "bool", "", true],
    ["G", "G", "type G = duration { 1s, 2s }", true], ["G", "H", "type G = duration { 1s, 2s } type H = duration { 1s, 2s }", false],
  ];
  // one type: a verdict, not an error of another code; two types: that error, at the second event
  const wrong = (c: typeof check, [a, b, types, one]: (typeof cases)[number]) => props.filter((p) => {
    const got = codeOf(c, bound(a, b, p, types));
    return one ? got !== "proved" && got !== "violation" : got !== "type.bind_types_differ" || !placed(c, bound(a, b, p, types), p);
  });
  for (const k of cases) { const bad = wrong(check, k); line(!bad.length, `${k[0]} and ${k[1]}${k[2] ? ` (${k[2]})` : ""}: ${k[3] ? "one type" : "two types, refused"}${bad.length ? `; not in ${bad.join(" | ")}` : ""}`); }
  const two = check(bound("ordered", "ordered", props[0]), impl);
  line(errs(two).includes("each type written in place is its own"), `the message says what to do: ${errs(two)}`);
  // the text of a decimal and the order of two, by their digits, against whole numbers
  type Ordered = Pick<typeof import("../src/lang/ordered.js"), "ordOf" | "compare" | "isOrdered">;
  const digits = (o: Ordered): string | null => {
    let x = 7;
    const r = (n: number) => (x = (x * 48271) % 2147483647) % n, some = (n: number) => Array.from({ length: r(n) }, () => "0019"[r(4)]).join("");
    const dec = () => { const f = some(5); return `${r(2) ? "-" : ""}${some(4).replace(/^0+/, "") || "0"}${f ? `.${f}` : ""}`; };
    const whole = (s: string) => { const [i, f = ""] = s.split("."); return BigInt(i + f.padEnd(8, "0")); };
    for (let k = 0; k < 20_000; k++) {
      const a = dec(), b = dec(), p = o.ordOf(a), q = o.ordOf(b);
      if (p === null || q === null || whole(p.slice(1)) !== whole(a) || !/^~(0|-?(0\.[0-9]*[1-9]|[1-9][0-9]*(\.[0-9]*[1-9])?))$/.test(p) || !o.isOrdered(p) || o.isOrdered(`~${a}`) !== (p === `~${a}`)) return `${a} is read as ${p}`;
      const [m, n] = [whole(a), whole(b)];
      if (Math.sign(o.compare(p, q)) !== (m < n ? -1 : m > n ? 1 : 0)) return `${a} and ${b} are ordered ${o.compare(p, q)}`;
    }
    return null;
  };
  const read = digits({ ordOf, compare, isOrdered });
  line(read === null, `20,000 pairs of decimals are read and ordered as whole numbers are${read ? `: ${read}` : ""}`);
  const O = "lang/ordered.ts" as const;
  await eachMutant([
    { name: "zeros at the end stay", file: O, from: "while (end > dot + 1 && t[end - 1] === \"0\") end--;", to: "" },
    { name: "a negative zero", file: O, from: "neg && digits !== \"0\"", to: "neg" },
    { name: "negatives in the order of their sizes", file: O, from: "less !== neg ? -1 : 1", to: "less ? -1 : 1" },
    { name: "whole parts compared as texts", file: O, from: "whole(x) !== whole(y) ? whole(x) < whole(y) : x < y", to: "x < y" },
    { name: "the sign is not compared first", file: O, from: "if (neg !== y.startsWith(\"-\")) return neg ? -1 : 1;", to: "" },
  ] satisfies Mutation[], async (m, _check, loadFile) => { const bad = digits(await loadFile(O) as Ordered); line(bad !== null, `mutation "${m.name}": ${bad ?? "passes"}`); }, false, false);
  // the field of one message, met on two ports of one contract, is one type
  const ports = check(`contract C { message A(x: ordered)  queue 1  protocol { initial I  I ? A -> W } }
service S { provides p: C  requires r: C  property q: p?A(x) precedes each r!A(x) }`, "component X for S { on p?A(x) { send r!A(x) } }");
  line(ports.result === "proved", `the field of one message, on two ports: one type (${show(ports)})`);
  await eachMutant([
    { name: "types compared by their text", file: "lang/typecheck.ts", from: "a.k === b.k && (a as { name?: string }).name === (b as { name?: string }).name", to: "(a.k === \"int\" && b.k === \"int\") || typeName(a) === typeName(b)" },
    { name: "types compared by their kind", file: "lang/typecheck.ts", from: "a.k === b.k && (a as { name?: string }).name === (b as { name?: string }).name", to: "a.k === b.k" },
    { name: "the error at the first event of a binding", file: "lang/typecheck.ts", from: "${inPlace(per[0].get(n)!, t)}`, e.loc", to: "${inPlace(per[0].get(n)!, t)}`, a[0].loc" },
    { name: "the error at the first alternative", file: "lang/typecheck.ts", from: "${inPlace(m.get(n)!, per[0].get(n)!)}`, a[i].loc", to: "${inPlace(m.get(n)!, per[0].get(n)!)}`, a[0].loc" },
    { name: "the error of 'only if' at its property", file: "lang/typecheck.ts", from: "${inPlace(was, t)}`, e.loc", to: "${inPlace(was, t)}`, pr.loc" },
    { name: "one type refused, with another code", file: "lang/typecheck.ts", from: "const checkBinding = (a: EventRef[], b: EventRef[]) => {", to: "const checkBinding = (a: EventRef[], b: EventRef[]) => { for (const e of a) for (const t of bindsOf(e).values()) if (t.k === \"int\") err(\"type.cannot_compare\", \"refused\", e.loc);" },
  ], (m, mutated) => {
    const caught = cases.filter((k) => wrong(mutated, k).length).map(([a, b]) => `${a} and ${b}`);
    line(caught.length > 0, `mutation "${m.name}": fails ${caught.join("; ") || "nothing"}`);
  });
}

console.log("[what is rejected]");
{
  for (const [what, comp, want] of [
    ["arithmetic", stale("last + 1 < at"), "integers"],
    ["a constant", stale("at < 5"), "cannot compare"],
    ["an int", stale("at < n").replace("var last: Stamp", "var last: Stamp\n  var n: int[0..3]"), "cannot compare"],
    ["none with <", stale("last < none"), "cannot compare"],
  ] as const) {
    const r = check(report(), comp);
    line(r.result === "error" && errs(r).includes(want), `${what}: ${errs(r)}`);
  }
  // comparing none at run time is an error with its line
  const r = check(report(), `
component X for S {
  var last: Stamp
  on cli?Report(at) { if last < at { last = at  send cli!Accepted } else { send cli!Stale } }
}
`);
  line(r.result === "violation" && r.kind === "runtime_error", `'<' on none at run time: ${show(r)}`);
  const two = check(report().replace("type Stamp = ordered", "type Stamp = ordered\ntype Other = ordered").replace("Report(at: Stamp)", "Report(at: Other)"), stale("last < at"));
  line(two.result === "error" && errs(two).includes("cannot"), `two ordered types: ${errs(two)}`);
  const named = check(report().replace("type Stamp = ordered", "type Stamp = ordered\ntype ordered = int[0..1]"), stale("last < at"));
  line(named.result === "error" && errs(named).includes("'ordered' is a type of its own"), `a type named ordered: ${errs(named)}`);
  // a message with many ordered fields: more combinations than the budget is a resource limit, before they are listed
  const wide = report().replace("message Report(at: Stamp)", "message Report(at: Stamp, b: Stamp, c: Stamp, d: Stamp, e: Stamp, f: Stamp)");
  const many = check(wide, stale("last < at").replace("on cli?Report(at)", "on cli?Report(at, b, c, d, e, f)"), { maxStates: 1000 });
  line(many.result === "inconclusive" && /ordered fields/.test("reason" in many ? many.reason : ""), `six ordered fields with a budget of 1000: ${show(many)} ${"reason" in many ? many.reason.slice(0, 80) : ""}`);
  // viz run --seed: two ordered fields of one message take equal values and both orders
  const pairSvc = report().replace("message Report(at: Stamp)", "message Report(a: Stamp, b: Stamp)");
  const seen = new Set<string>();
  for (let seed = 1; seed <= 40 && seen.size < 3; seed++) {
    const r = runComponent(pairSvc, stale("last < a").replace("on cli?Report(at)", "on cli?Report(a, b)").replace("last = at", "last = a"), { seed, steps: 1 }) as { steps?: { act?: { type: string; values?: unknown[] } }[] };
    const v = r.steps?.find((x) => x.act?.type === "env_send")?.act?.values as number[] | undefined;
    if (v) seen.add(v[0] < v[1] ? "<" : v[0] > v[1] ? ">" : "=");
  }
  line(seen.size === 3, `viz run --seed: the first message's two ordered fields take =, < and > (${[...seen].join(" ")})`);
}

console.log("[the runtime]");
{
  // the generated code in the runtime: values on the wire as numbers or decimal strings, compared exactly
  // queue 4: the replies stay on the queue, as no peer takes them in this test
  const svc = report().replace("message Accepted", "message Accepted(at: Stamp)").replace("queue 1", "queue 4");
  const comp = stale("last < at").replace("send cli!Accepted", "send cli!Accepted(at)");
  const g = await loadGenerated(load(svc, comp), fs.mkdtempSync(path.join(os.tmpdir(), "viz-ordered-")), "o");
  const rt = new Runtime(g);
  const a = rt.receive("e", "cli", "Report", ["18446744073709551616"]);
  const b = rt.receive("e", "cli", "Report", ["18446744073709551617"]);
  const c = rt.receive("e", "cli", "Report", [1e19]);
  line(a.outcome === "received" && JSON.stringify(a.events.at(-1)?.values) === JSON.stringify(["18446744073709551616"]) && b.events.at(-1)?.msg === "Accepted" && c.events.at(-1)?.msg === "Stale",
    `beyond 2^53: 2^64 accepted, 2^64 + 1 accepted, 1e19 stale (${[a, b, c].map((d) => d.events.at(-1)?.msg).join(", ")})`);
  const d = rt.receive("f", "cli", "Report", [0.1]);
  const e2 = rt.receive("f", "cli", "Report", ["0.10000000000000001"]);
  line(d.events.at(-1)?.msg === "Accepted" && e2.events.at(-1)?.msg === "Accepted" && JSON.stringify(e2.events.at(-1)?.values) === JSON.stringify(["0.10000000000000001"]),
    `decimals exactly: 0.1, then "0.10000000000000001" (${e2.events.at(-1)?.msg} ${JSON.stringify(e2.events.at(-1)?.values)})`);
  for (const v of ["soon", 1n, { at: 1 }]) {
    let isBad = false, bad = "";
    try { rt.receive("g", "cli", "Report", [v]); } catch (x) { isBad = x instanceof BadMessage; bad = (x as Error).message; }
    line(isBad && /a number, or a string of a decimal number/.test(bad), `${typeof v} that is not a decimal: a bad message (${isBad}): ${bad}`);
  }
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
