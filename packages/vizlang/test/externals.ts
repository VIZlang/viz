// External predicates (0.1, F7): outcome events `p(args) is v` and `B only if C` (step 13a), and `pure` externals,
// whose results the state keeps (13b); in the language, viz check (against the reference explorer, which renames
// nothing and, for pure externals, never drops a result), viz run, and the runtime.
//   tsx test/externals.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, runComponent } from "../src/check/oracle.js";
import { Runtime } from "../src/runtime/index.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { eachMutant } from "./mutant.js";
import { referenceKeyed } from "./differential/reference.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
type R = ReturnType<typeof check>;
const errs = (r: R) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : "");
const show = (r: R) => r.result === "violation" ? `violation ${r.kind}${r.property ? ` of ${r.property}` : ""} in ${r.steps.length} steps` : r.result === "error" ? `error: ${errs(r)}` : r.result;

const svc = (prop: string, extra = "") => `
type User = opaque
type Res = opaque
contract Front {
  message Req(u: User, r: Res)
  message Go(r: Res)
  queue 2
  protocol { initial I  I ? Req -> J  J ? Req -> K  K ? Go -> E }
}
contract Up {
  message Release(r: Res)
  queue 2
  protocol { initial I  I ? Release -> I }
}
service S {
  provides cli: Front
  requires up: Up
  external allowed(u: User, r: Res): bool
${extra}  property ${prop}
}
`;
const comp = (req: string, go = "", vars = "") => `
component C for S {
${vars}  on cli?Req(u, r) { ${req} }
  on cli?Go(r) { ${go} }
}
`;
const GUARDED = "guarded: up!Release(r) only if allowed(_, r) is true";

/** the checker's verdict, the reference's at the same level, and the counterexample replayed by viz run */
function agree(name: string, s: string, c: string, want: "proved" | "violation") {
  const r = check(s, c);
  const ref = referenceKeyed(s, c, { maxStates: 200_000 });
  let ok = r.result === want;
  let why = show(r);
  if (r.result === "proved") ok &&= ref.result === "proved";
  else if (r.result === "violation") {
    const level = r.steps.length - 2;
    ok &&= ref.result === "violation" && ref.level === level && ref.failures.some((f) => f.kind === r.kind && f.property === r.property);
    const run = runComponent(s, c, { trace: r.steps });
    const same = run.result === "violation" && JSON.stringify(run.steps) === JSON.stringify(r.steps);
    ok &&= same;
    why += same ? ", replayed by viz run" : `, viz run gives ${run.result}`;
  }
  why += `; reference ${ref.result}${ref.result === "violation" ? ` at level ${ref.level}` : ""}`;
  line(ok, `${name}: ${why}`);
  return r;
}

console.log("[the language]");
{
  const bad = (prop: string, re: RegExp, what: string, extra = "") => {
    const r = check(svc(prop, extra), comp("if allowed(u, r) { send up!Release(r) }"));
    line(r.result === "error" && re.test(errs(r)), `${what}: ${errs(r) || r.result}`);
  };
  bad("p: up!Release(r) only if granted(_, r) is true", /unknown external 'granted'/, "an unknown external");
  bad("p: up!Release(r) only if allowed(r) is true", /takes 2 argument\(s\); the event binds 1/, "the wrong number of arguments");
  bad("p: never allowed(u, _) is false", /write '_' for each argument of allowed/, "a name bound in 'never'");
  bad("p: up!Release(r) only if cli(_, r) is true", /'cli' is a port/, "a port used as an external");
  bad("p: up!Release(r) only if allowed(r, _) is true", /'r' binds values of different types \(Res and User\)/, "a name bound to two types");
  bad("p: up!Release(r) only if allowed(_, r) is maybe", /expected 'true' or 'false'/, "an outcome other than true or false");
  bad("p: never up!Release", /cannot be a step of a goal/, "an outcome in a goal", "  goal g: reach allowed(_, _) is true\n");
  const ok = check(svc("p: never allowed(_, _) is false"), comp("if allowed(u, r) { send up!Release(r) }"));
  line(ok.result !== "error", `'never p(_, _) is false' is accepted (${show(ok)})`);
}

console.log("[only if]");
agree("the release guarded by the check of its resource", svc(GUARDED), comp("if allowed(u, r) { send up!Release(r) }"), "proved");
agree("the effect before the check", svc(GUARDED), comp("send up!Release(r)  if allowed(u, r) { }"), "violation");
agree("the check in an earlier step", svc(GUARDED), comp("if allowed(u, r) { last = r }", "if last != none and last == r { send up!Release(r) }", "  var last: Res\n"), "violation");
agree("the check of another resource", svc(GUARDED), comp("if allowed(u, u2) { send up!Release(r) }", "", "  var u2: Res\n"), "violation");
agree("a release when the check said no", svc(GUARDED), comp("if not allowed(u, r) { send up!Release(r) }"), "violation");
agree("a release after two checks, one of them its own", svc(GUARDED), comp("if allowed(u, r) and allowed(u, r) { send up!Release(r) }"), "proved");
agree("an unguarded release in another handler", svc(GUARDED), comp("if allowed(u, r) { send up!Release(r) }", "send up!Release(r)"), "violation");
{
  // the step that fails is the one whose release has no check before it
  const r = check(svc(GUARDED), comp("send up!Release(r)  if allowed(u, r) { }"));
  const last = r.result === "violation" ? r.steps[r.steps.length - 1] : null;
  line(r.result === "violation" && /only if/.test(r.detail) && JSON.stringify(last).includes("Req"), `the detail names the property: ${r.result === "violation" ? r.detail : r.result}`);
}

console.log("[only if with alternatives: B1 or B2 implies C1 or C2, for every value of the names]");
{
  const pairs = (prop: string) => `
type Res = opaque
type P = ordered
contract Front {
  message Pair(a: Res, b: Res)
  queue 1
  protocol { initial I  I ? Pair -> J  J ? Pair -> E }
}
contract Up {
  message Release(r: Res)
  queue 4
  protocol { initial I  I ? Release -> I }
}
service S {
  provides cli: Front
  requires up: Up
  external ok(a: Res, b: Res): bool
  external q(r: Res): bool
  external at(p: P): bool
  property ${prop}
}
`;
  const body = (b: string) => `
component C for S {
  on cli?Pair(a, b) { ${b} }
}
`;
  const OR_C = "p: up!Release(r) only if ok(_, r) is true or ok(r, _) is true";
  agree("a C that matches two alternatives counts with the values of each", pairs(OR_C), body("if ok(a, b) { send up!Release(a)  send up!Release(b) }"), "proved");
  agree("a release of neither argument", pairs(OR_C), body("if ok(a, a) { send up!Release(b) }"), "violation");
  const OR_B = "p: ok(x, _) is true or ok(_, x) is true only if q(x) is true";
  agree("each alternative of B that the event matches needs its C", pairs(OR_B), body("if q(b) { if ok(a, b) { } }"), "violation");
  agree("both alternatives of B with their C", pairs(OR_B), body("if q(a) and q(b) { if ok(a, b) { } }"), "proved");
  const r = check(pairs("p: always count(at(x) is true) bound 1 >= 0"), body(""));
  line(r.result === "error" && /ordered value, and a property cannot bind it/.test(errs(r)), `an ordered argument bound in a count: ${errs(r) || r.result}`);
}

console.log("[outcome events in other properties]");
agree("never a refusal, with a component that asks", svc("p: never allowed(_, _) is false"), comp("if allowed(u, r) { send up!Release(r) }"), "violation");
agree("never a refusal, with a component that never asks", svc("p: never allowed(_, _) is false"), comp("send up!Release(r)"), "proved");
agree("after a refusal never a release", svc("p: after allowed(_, _) is false never up!Release"), comp("if not refused and allowed(u, r) { send up!Release(r) } else { refused = true }", "", "  var refused: bool = false\n"), "proved");
agree("after a refusal never a release, with a later grant", svc("p: after allowed(_, _) is false never up!Release"), comp("if allowed(u, r) { send up!Release(r) }"), "violation");
agree("after a refusal never a release, broken", svc("p: after allowed(_, _) is false never up!Release"), comp("if allowed(u, r) { } else { }  send up!Release(r)"), "violation");
agree("a release precedes each check of its resource, bound", svc("p: up!Release(r) precedes each allowed(_, r) is true"), comp("send up!Release(r)  if allowed(u, r) { }"), "proved");
agree("a check precedes each release of its resource, bound", svc("p: allowed(_, r) is true precedes each up!Release(r)"), comp("if allowed(u, r) { send up!Release(r) }"), "proved");

console.log("[pure externals: the memo]");
const pureSvc = (pure: boolean, extra = "") => `
type Res = opaque
type N = int[0..2]
contract Front {
  message Req(r: Res)
  message Go(r: Res)
  message Num(n: N)
  queue 1
  protocol { initial I  I ? Req -> I  I ? Go -> I  I ? Num -> I }
}
contract Up {
  message Bad
  queue 1
  protocol { initial I  I ? Bad -> I }
}
service S {
  provides cli: Front
  requires up: Up
  external ${pure ? "pure " : ""}ok(r: Res): bool
  external ${pure ? "pure " : ""}big(n: N): bool
${extra}  property safe: never up!Bad
}
`;
const pureComp = (req: string, go = "", num = "", vars = "") => `
component C for S {
${vars}  on cli?Req(r) { ${req} }
  on cli?Go(r) { ${go} }
  on cli?Num(n) { ${num} }
}
`;
/** the checker against the reference whose new values never repeat and whose memo is never dropped, up to `depth`
 *  levels; a counterexample is replayed by viz run */
function agreePure(name: string, s: string, c: string, want: "proved" | "violation", depth = 6) {
  const r = check(s, c);
  const ref = referenceKeyed(s, c, { neverReuse: depth, maxStates: 400_000 });
  let ok = r.result === want, why = show(r);
  if (r.result === "proved") ok &&= ref.result === "proved";
  else if (r.result === "violation") {
    ok &&= ref.result === "violation" && ref.level === r.steps.length - 2 && ref.failures.some((f) => f.kind === r.kind && f.property === r.property);
    const run = runComponent(s, c, { trace: r.steps });
    const same = run.result === "violation" && JSON.stringify(run.steps) === JSON.stringify(r.steps);
    ok &&= same;
    why += same ? ", replayed by viz run" : `, viz run gives ${run.result}`;
  }
  why += `; reference (${depth} levels, values never reused, memo kept) ${ref.result}${ref.result === "violation" ? ` at level ${ref.level}` : ""}`;
  line(ok, `${name}: ${why}`);
  return r;
}
{
  const p = check(pureSvc(true), pureComp(""));
  line(p.result === "proved", `'external pure' is accepted (${show(p)})`);
  const named = check(pureSvc(false, "  external pure(r: Res): bool\n"), pureComp(""));
  line(named.result === "proved", `a predicate named pure is still 'external pure(…)' (${show(named)})`);
  // the memo across steps: a resource found ok stays ok
  const again = "if x != none and r == x and not ok(r) { send up!Bad }";
  agreePure("the memo across steps (pure)", pureSvc(true), pureComp("if ok(r) { x = r }", again, "", "  var x: Res\n"), "proved");
  agreePure("the same calls, not pure", pureSvc(false), pureComp("if ok(r) { x = r }", again, "", "  var x: Res\n"), "violation");
  agreePure("two calls in one handler (pure)", pureSvc(true), pureComp("if ok(r) and not ok(r) { send up!Bad }"), "proved");
  agreePure("two calls in one handler, not pure", pureSvc(false), pureComp("if ok(r) and not ok(r) { send up!Bad }"), "violation");
  // int arguments: their entries stay
  const num = "if big(n) { seen = true  m = n } else if seen and m == n { send up!Bad }";
  agreePure("an int argument's entry stays (pure)", pureSvc(true), pureComp("", "", num, "  var seen: bool = false\n  var m: N = 0\n"), "proved");
  agreePure("an int argument, not pure", pureSvc(false), pureComp("", "", num, "  var seen: bool = false\n  var m: N = 0\n"), "violation");
  // an entry dropped once its argument left the state: a value that leaves never comes back, so the answer for it is
  // never read again
  const gone = pureComp("if ok(r) { x = true }", "if x and not ok(r) { send up!Bad }", "", "  var x: bool = false\n");
  agreePure("an entry dropped once its argument left (pure)", pureSvc(true), gone, "violation");
  // without the drop, every new value would add an entry, and the search would not end
  const endless = agreePure("a new value at every message, each one checked (pure)", pureSvc(true), pureComp("if ok(r) { }", "if not ok(r) { }"), "proved");
  line(endless.result === "proved" && endless.states < 100, `the memo stays finite: ${endless.result === "proved" ? endless.states : "-"} states`);
  // renamed between the calls: the stored value is #2 at its call and #1 once the first one leaves
  const renamed = pureComp("if y == none { y = r } else if x == none { if ok(r) { x = r }  y = none }", "if x != none and r == x and not ok(r) { send up!Bad }", "", "  var x: Res\n  var y: Res\n");
  agreePure("a value renamed between its two calls (pure)", pureSvc(true), renamed, "proved", 7);
  agreePure("the same, not pure", pureSvc(false), renamed, "violation", 7);
  // a property sees the outcome of each call, also after one that the memo answered in the same handler
  agreePure("the outcome of a call after one that the memo answered (pure)", pureSvc(true, "  property sure: never big(_) is false\n"), pureComp("if ok(r) and ok(r) { if big(1) { } }"), "violation");
  // the trace marks a call answered from the memo, and viz run takes no result for it
  const r = check(pureSvc(true), pureComp("if ok(r) { x = r }", "if r == x and ok(r) { send up!Bad }", "", "  var x: Res\n"));
  const steps = r.result === "violation" ? r.steps : [];
  const memoCalls = steps.flatMap((st) => ((st as { externals?: { memo?: boolean }[] }).externals ?? []).filter((e) => e.memo));
  const run = runComponent(pureSvc(true), pureComp("if ok(r) { x = r }", "if r == x and ok(r) { send up!Bad }", "", "  var x: Res\n"), { trace: steps });
  line(r.result === "violation" && memoCalls.length === 1 && run.result === "violation" && JSON.stringify(run.steps) === JSON.stringify(steps),
    `a call answered from the memo is marked "memo": true (${memoCalls.length}), and viz run replays it (${run.result})`);
}

{
  // viz run may send a value again after it left the state: a seeded run keeps every result
  const s = pureSvc(true), c = pureComp("if ok(r) { }", "if ok(r) { }");
  let calls = 0, again = 0, mismatch = "";
  for (let seed = 1; seed <= 30; seed++) {
    const r = runComponent(s, c, { seed, steps: 40 }) as unknown as { steps: { externals?: { call: string; result: boolean; memo?: boolean }[] }[] };
    const first = new Map<string, boolean>();
    for (const st of r.steps) for (const e of st.externals ?? []) {
      calls++;
      const was = first.get(e.call);
      if (was === undefined) { first.set(e.call, e.result); continue; }
      again++;
      if (was !== e.result || !e.memo) mismatch ||= `seed ${seed}: ${e.call} was ${was}, then ${e.result}${e.memo ? "" : " without memo"}`;
    }
  }
  line(again > 0 && !mismatch, `seeded runs: ${calls} calls, ${again} repeating earlier arguments, each answered from the memo${mismatch ? `; ${mismatch}` : ""}`);
}

console.log("[pure externals in the runtime]");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-pure-"));
  const s = pureSvc(true), c = pureComp("if ok(r) { x = r }", "if x != none and r == x and not ok(r) { send up!Bad }", "", "  var x: Res\n");
  const g = await loadGenerated(load(s, c), dir, "pure");
  let calls = 0;
  const rt = new Runtime(g, { externals: { ok: () => { calls++; return true; }, big: () => true } });
  rt.receive("e", "cli", "Req", ["#a"]);
  rt.receive("e", "cli", "Go", ["#a"]);
  rt.receive("e", "cli", "Req", ["#a"]);
  line(calls === 1, `the instance keeps the result: ok("#a") called ${calls} time(s) over three steps`);
  let flip = false;
  const strict = new Runtime(g, { checkPure: true, externals: { ok: () => (flip = !flip), big: () => true } });
  const d = strict.receive("e", "cli", "Req", ["#a"]);
  line(d.outcome === "violation" && d.violation?.kind === "runtime_error" && /declared pure, and answered true then false/.test(d.violation.message ?? ""),
    `checkPure catches an adapter that is not pure: ${d.outcome} ${d.violation?.kind}: ${d.violation?.message}`);
  const fine = new Runtime(g, { checkPure: true, externals: { ok: () => true, big: () => true } });
  line(fine.receive("e", "cli", "Req", ["#a"]).outcome === "received", "checkPure accepts a pure adapter");
  // L0-F5: the memo is kept while the client's last message holds the value, as in the model: an adapter that breaks
  // its promise across steps is not asked again for it
  {
    const s5 = `
type V = opaque
contract C {
  message Req(v: V)
  message Yes
  message No
  queue 1
  protocol { initial I  I ? Req -> W  W ! Yes -> I  W ! No -> I }
}
service S { provides p: C  external pure ok(v: V): bool }
`;
    const g5 = await loadGenerated(load(s5, "component X for S { on p?Req(v) { if ok(v) { send p!Yes } else { send p!No } } }"), dir, "memo-last");
    let n = 0;
    const out: { port: string; id: string }[] = [];
    const r5 = new Runtime(g5, { output: (o) => { out.push(o); }, externals: { ok: () => ++n <= 2 }, checkPure: true });
    const d1 = r5.receive("e", "p", "Req", ["#a"], { id: "x1" });
    for (const o of out.splice(0)) r5.settle("e", o.port, o.id);
    const d2 = r5.receive("e", "p", "Req", ["#a"], { id: "x2" });
    for (const o of out.splice(0)) r5.settle("e", o.port, o.id);
    const d3 = r5.receive("e", "p", "Req", ["#b"], { id: "x3" });
    line(d1.events.map((e) => e.msg).join() === "Req,Yes" && d2.events.map((e) => e.msg).join() === "Req,Yes" && d3.events.map((e) => e.msg).join() === "Req,No" && n === 4,
      `the memo of ok("#a") outlives the Yes it settled (the client's last message holds "#a"): ${d2.events.map((e) => e.msg).join()}; a new value asks the adapter (${d3.events.map((e) => e.msg).join()}, ${n} calls in all)`);
  }
  const gen = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.startsWith("pure"))!), "utf8");
  line(/pure: one fixed function/.test(gen), "the generated Externals interface marks the pure ones");
}

console.log("[a pure external asked about none answers the same again]");
{
  const S = (type: string, timed: boolean, item: string) => `type L = ${type}
contract C {
  message Ask(l: L)
  message Yes
  message Busy
  queue 1
  protocol { initial I  I ? Ask -> W  W ! Yes -> I  W ! Busy -> I }
}
service S {
  provides cli: C
  external pure ok(l: L): bool
  external pure two(l: L, m: L): bool
${timed ? "  time { timer lag 0ms }\n" : ""}  ${item}
}
`;
  // Busy when the second answer is not the first
  const X = (call: string, set = "") => `component X for S {
  var x: L
  var y: L
  var asked: bool = false
  var s: bool = false
  on cli?Ask(l) {
    if not asked { asked = true ${set} if ${call} { s = true } send cli!Yes }
    else { if ${call} == s { send cli!Yes } else { send cli!Busy } }
  }
}
`;
  const NEVER = "property p: never cli!Busy", REACH = "goal g: reach cli!Busy";
  const cases: [what: string, service: string, component: string, want: string][] = [];
  for (const type of ["opaque", "ordered"]) for (const timed of [false, true]) {
    const of = `${type}${timed ? ", with time" : ""}`;
    cases.push([`none, ${of}`, S(type, timed, NEVER), X("ok(x)"), "proved"], [`none and none, ${of}`, S(type, timed, NEVER), X("two(x, y)"), "proved"],
      [`none and a value kept, ${of}`, S(type, timed, NEVER), X("two(x, y)", "y = l"), "proved"], [`a value kept, ${of}`, S(type, timed, NEVER), X("ok(x)", "x = l"), "proved"],
      [`none and a value that changes, ${of}`, S(type, timed, NEVER), X("two(x, l)"), "violation property"],
      // a goal that only two different answers reach
      [`none, for a goal, ${of}`, S(type, timed, REACH), X("ok(x)"), "violation unreachable_goal"]);
  }
  const wrong = (c: typeof check): string => {
    for (const [what, s, x, want] of cases) {
      let got: string;
      try { const r = c(s, x); got = r.result === "violation" ? `violation ${r.kind}` : r.result; } catch (e) { got = (e as Error).message; }
      if (got !== want) return `${what}: ${got.slice(0, 120)}, not ${want}`;
    }
    return "";
  };
  const bad = wrong(check);
  line(!bad, bad || `${cases.length} programs that ask twice, about none and about values: the second answer is the first's`);

  // the runtime, as generated code runs: the host is asked once over three steps, and again for a value that left the state
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-none-"));
  const each = (l: string) => `component X for S {\n  var x: L\n  on cli?Ask(l) { if ok(${l}) { } send cli!Yes }\n}\n`;
  const service = S("opaque", false, NEVER);
  const none = await loadGenerated(load(service, each("x")), dir, "none"), value = await loadGenerated(load(service, each("l")), dir, "value");
  const asked = (R: typeof Runtime, g: typeof none): number => {
    let calls = 0;
    const sent: string[] = [];
    const rt = new R(g, { externals: { ok: () => { calls++; return true; }, two: () => true }, output: (o) => { sent.push(o.id); } });
    for (const v of ["#a", "#b", "#a"]) { const d = rt.receive("e", "cli", "Ask", [v]); if (d.outcome !== "received") throw new Error(JSON.stringify(d)); for (const id of sent.splice(0)) rt.settle("e", "cli", id); }
    return calls;
  };
  line(asked(Runtime, none) === 1 && asked(Runtime, value) === 3, `the runtime asks the host ${asked(Runtime, none)} time about none, ${asked(Runtime, value)} about values that left the state, over three steps`);

  const KEEP = "m.a[k] === null || present.has(";
  await eachMutant([
    { name: "none is forgotten after each step", file: "run/step.ts", from: KEEP, to: "present.has(" },
    { name: "none is forgotten by the runtime alone", file: "run/step.ts", from: KEEP, to: "(m.a[k] === null && !this.opts.fresh) || present.has(" },
  ], async (m, c, read) => {
    const R = ((await read("runtime/index.ts")) as { Runtime: typeof Runtime }).Runtime, by = wrong(c), n = asked(R, none);
    const alone = m.name.includes("alone");
    line(n === 3 && alone === !by, `mutation "${m.name}": ${by ? `the checker, ${by}; ` : ""}the runtime asks ${n} times`);
  });
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
