// AT16 (0.1, F6b, step 12b): the checker's integer zones for timelines against a concrete reference, the scaling
// counts with the three counterexamples of docs/design/f6b-proof.md, and an HTLC-style program.
//   tsx test/timeline-zones.ts
import { parse } from "../src/lang/parser.js";
import { RType, Value, buildModel } from "../src/lang/typecheck.js";
import { DslComponent } from "../src/check/impl.js";
import { Action, Semantics, State } from "../src/run/step.js";
import { check } from "../src/check/oracle.js";
import { type FoundBy, type Mutation, type MutantGate, eachMutant, foundBy } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => {
  if (ok) passes++; else failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};
type R = ReturnType<typeof check>;
const brief = (r: R) => (r.result === "error" ? `error: ${r.errors.map((e) => e.message).join(" | ")}` : r.result === "violation" ? `violation (${r.kind})` : r.result === "inconclusive" ? `inconclusive: ${r.reason}` : r.result);

/** The concrete reference (docs/design/0.1-language.md, "Reference explorer extensions"): concrete integers, the
 *  counter up to `top`, moved forward by 0 to 3 and back within the budget; a window field takes every offset of its
 *  window. Breadth-first over whole states, with no zones and no extrapolation. Returns the first violation's kind. */
function reference(svcSrc: string, compSrc: string, top = 10): { found: string | null; states: number; full: boolean } {
  const model = buildModel(parse(svcSrc, "service"), parse(compSrc, "component"));
  const service = model.service, impl = new DslComponent(model.component!, service);
  const probe = new Semantics(service, impl, {});
  const back = probe.lines.length ? Array.from({ length: probe.lines[0].R }, (_x, i) => i + 1) : [];
  const sem = new Semantics(service, impl, { moves: { forward: [0, 1, 2, 3], back } });
  const ints = (t: RType): Value[] => (t.k === "int" ? Array.from({ length: t.hi - t.lo + 1 }, (_x, i) => t.lo + i) : t.k === "bool" ? [true, false] : [null]);
  const start = sem.initial();
  if (start.k !== "ok") throw new Error("no initial state");
  const seen = new Set<string>([JSON.stringify(start.state)]);
  const queue: State[] = [start.state];
  let full = true;
  for (let q = 0; q < queue.length; q++) {
    const s = queue[q];
    const acts: Action[] = [];
    for (const a of sem.enabled(s, ints)) {
      if (a.type === "deliver" && !a.late) {
        // the window fields of the head of the queue: every offset
        const pi = service.ports.findIndex((p) => p.name === a.port);
        const head = s.ci[pi][a.index ?? 0];
        const ws = head ? service.ports[pi].contract.messages.get(head.m)!.fields.flatMap((f) => (f.type.k === "timeline" ? [f.type.win!] : [])) : [];
        let combos: number[][] = [[]];
        for (const w of ws) combos = combos.flatMap((c) => Array.from({ length: w.hi - w.lo + 1 }, (_x, o) => [...c, w.lo + o]));
        for (const c of combos) acts.push(ws.length ? ({ ...a, lines: c } as Action) : a);
      } else acts.push(a);
    }
    for (const a of acts) {
      if (a.type === "move" && s.tl!.h[0] + a.delta > top) { full = false; continue; }
      const r = sem.step(s, a, []);
      if (r.k === "violation") return { found: r.kind, states: seen.size, full };
      if (r.k !== "ok") continue;
      const key = JSON.stringify(r.state);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push(r.state);
    }
  }
  return { found: null, states: seen.size, full };
}

// ---- the random programs: three values, constants up to 5, windows up to 10

// (`Math.imul`: the product is past 2^53, where a number is rounded, and the rounded generator soon repeats some 10,000 values for ever)
let seed = 12345;
const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor((seed / 2147483648) * n); };
const pick = <T>(xs: readonly T[]) => xs[rnd(xs.length)];
const off = (k: number) => (k === 0 ? "" : k > 0 ? ` + ${k}` : ` - ${-k}`);
const OPS = ["<", "<=", ">", ">=", "==", "!="] as const;

function program(diag: boolean, withBack: boolean): { svc: string; comp: string } {
  const R = 1 + rnd(2), N = 1 + rnd(2);
  const lo = rnd(4), hi = lo + rnd(3);
  const k = () => rnd(7) - 3;
  const now = () => `now(H)${off(k())}`;
  // two comparisons on the same values, so that about half the guards hold nowhere
  const guard = (): string => {
    if (diag && rnd(2)) {
      const [x, y] = pick([["a", "b"], ["b", "c"], ["a", "c"]] as const);
      return `${x} != none and ${y} != none and ${x} ${pick(OPS)} ${y}${off(k())} and ${y} ${pick(OPS)} ${x}${off(k())}`;
    }
    const x = pick(["a", "b", "c"]);
    return `${x} != none and ${x} ${pick(OPS)} ${now()} and now(H) ${pick(OPS)} ${x}${off(k())}`;
  };
  const svc = `
type H = timeline${withBack ? ` back ${R} max ${N}` : ""}
contract Chan {
  message Offer(x: H[${lo}..${hi}])
  message Mark
  message Copy
  message Beat
  message Bad
  queue 1
  protocol { initial I  I ? Offer -> I  I ? Mark -> I  I ? Copy -> I  I ? Beat -> I  I ! Bad -> I }
}
service S {
  provides cli: Chan
  property no_bad: never cli!Bad
}
`;
  const comp = `
component C for S {
  var a: H
  var b: H
  var c: H
  on cli?Offer(x) { a = x }
  on cli?Mark { b = ${now()} }
  on cli?Copy { c = ${pick(["a", "b", "now(H)"])} }
  on cli?Beat { if ${guard()} { send cli!Bad } }
}
`;
  return { svc, comp };
}

// a program whose search goes over the budget says nothing of the checker: it is counted apart, and LEAST have to agree, so that the budget hides no fault
const PROGRAMS = 15, LEAST = 11;
console.log("[differential against the concrete reference: three values, constants up to 5]");
for (const [diag, withBack] of [[false, false], [true, false], [false, true], [true, true]] as const) {
  let agree = 0, found = 0, over = 0;
  const bad: string[] = [];
  for (let i = 0; i < PROGRAMS; i++) {
    const p = program(diag, withBack);
    const c = check(p.svc, p.comp, { maxStates: 200000 });
    if (c.result === "inconclusive" && c.code === "limit.state_budget") { over++; continue; }
    const ref = reference(p.svc, p.comp);
    const mine = c.result === "violation" ? c.kind : c.result === "proved" ? null : `?${brief(c)}`;
    if (mine === ref.found) { agree++; if (mine) found++; } else bad.push(`checker ${brief(c)}, reference ${ref.found ?? "none"}${ref.full ? "" : " (bounded)"}\n${p.svc}${p.comp}`);
  }
  line(!bad.length && agree >= LEAST, `${diag ? "with" : "without"} a diagonal, ${withBack ? "with" : "without"} back: ${agree}/${PROGRAMS} agree (${found} violations), ${bad.length} disagree, ${over} over the budget${agree < LEAST ? `; at least ${LEAST} have to agree` : ""}${bad.map((x) => `\n${x}`).join("")}`);
}

// ---- scaling (docs/design/f6b-proof.md, "A correction to AT16"): the counts are recorded; three programs change verdict

const pairSvc = (k: number, msg: string, comp: string) => [`
type H = timeline
contract Chan {
  ${msg}
  message Bad
  message Ok
  queue 1
  protocol { initial I  I ? ${msg.split(/[ (]/)[1]} -> I  I ! Ok -> I  I ! Bad -> I }
}
service S {
  provides cli: Chan
  property no_bad: never cli!Bad
}
`, comp] as const;
const strict = (k: number) => pairSvc(k, `message Pair(a: H[0..${10 * k}], b: H[0..${10 * k}])`, `
component C for S { on cli?Pair(a, b) { if a > b and a < b + ${k} { send cli!Bad } } }
`);
const intOff = (k: number) => pairSvc(k, `message Three(a: H[0..${k}], b: H[0..${k}], c: H[0..${k}], d: int[0..1])`, `
component C for S { on cli?Three(a, b, c, d) { if a == b + d and b == c + d and a == c + ${k} { send cli!Bad } } }
`);
const elseGap = (k: number) => pairSvc(k, `message Check(a: H[0..${10 * k}], b: H[0..${10 * k}])`, `
component C for S {
  var ok: bool
  on cli?Check(a, b) { if a <= b { ok = true } else if a >= b + ${k} { ok = true } else { send cli!Bad } }
}
`);
console.log("[scaling: three programs unreachable at scale 1, reachable at scale 2]");
for (const [what, p] of [["a strict comparison", strict], ["an int offset", intOff], ["the else of a comparison", elseGap]] as const) {
  const one = check(...p(1)), two = check(...p(2));
  line(one.result === "proved" && two.result === "violation" && two.kind === "property", `${what}: scale 1 ${brief(one)}, scale 2 ${brief(two)}`);
}
console.log("[scaling: the counts]");
{
  // a diagonal, an offset from now(H), a strict comparison and moves back; every literal offset, window bound and R
  // times k, N unchanged
  const scaled = (k: number) => [`
type H = timeline back ${k} max 2
contract Chan {
  message Offer(x: H[0..${2 * k}])
  message Mark
  message Beat
  message Bad
  queue 1
  protocol { initial I  I ? Offer -> I  I ? Mark -> I  I ? Beat -> I  I ! Bad -> I }
}
service S {
  provides cli: Chan
  property no_bad: never cli!Bad
}
`, `
component C for S {
  var a: H
  var b: H
  on cli?Offer(x) { a = x }
  on cli?Mark { b = now(H) + ${k} }
  on cli?Beat { if a != none and b != none and a > b + ${k} and now(H) >= a + ${2 * k} { send cli!Bad } }
}
`] as const;
  const counts = [1, 2, 3].map((k) => { const c = check(...scaled(k)); return c.result === "error" ? -1 : c.states; });
  line(counts.every((n) => n > 0), `scaled by 1, 2, 3: ${counts.join(", ")} states (recorded; the verdicts are not required to match)`);
}

// ---- an HTLC-style program

const htlcSvc = (budget: string) => `
type Height = timeline${budget}
type Delta = int[10..14]
contract Chan {
  message Offer(expiry: Height[40..2016], delta: Delta)
  message Beat
  message Close
  queue 1
  protocol { initial I  I ? Offer -> I  I ? Beat -> I  I ! Close -> D  D ? Offer -> D  D ? Beat -> D }
}
service S { provides cli: Chan }
`;
const htlcComp = `
component C for S {
  var expiry: Height
  var delta: Delta
  var closed: bool
  on cli?Offer(e, d) { if expiry == none { expiry = e  delta = d } }
  on cli?Beat {
    if expiry != none and not closed and now(Height) >= expiry - delta { closed = true  send cli!Close }
    else if closed and now(Height) < expiry - delta { send cli!Close }
  }
}
`;
console.log("[an HTLC-style program]");
{
  // closes at expiry - delta, once; the second branch claims again if the height falls below the deadline after Close
  const grows = check(htlcSvc(""), htlcComp);
  line(grows.result === "proved", `a counter that only grows: ${brief(grows)} (${grows.result !== "error" ? grows.states : 0} states)`);
  const back = check(htlcSvc(" back 6 max 1"), htlcComp);
  const trace = back.result === "violation" ? back.steps.map((s) => s.action) : [];
  line(back.result === "violation" && back.kind === "send_outside_protocol" && trace.some((t) => /moves back/.test(t)),
    `back 6 max 1 catches the program that assumes growth: ${brief(back)}${trace.length ? `\n      ${trace.join("\n      ")}` : ""}`);
  // the smallest move back, which is all that this line has
  const one = check(htlcSvc(" back 1 max 1"), htlcComp);
  line(one.result === "violation" && one.kind === "send_outside_protocol" && one.steps.some((s) => /moves back/.test(s.action)), `back 1 max 1 catches it too: ${brief(one)}`);
}


// ---- the cases of the review of step 12b

const bad = (msgs: string, proto: string, extra = "") => `
type H = timeline
${extra}contract Chan {
${msgs}
  message Bad
  queue 1
  protocol { initial I  ${proto}  I ! Bad -> I }
}
service S {
  provides cli: Chan
  property no_bad: never cli!Bad
}
`;
console.log("[the review of step 12b]");
{
  // a counterexample a billion moves away: the amounts are solved, not listed
  const far = check(bad("  message Mark\n  message Beat", "I ? Mark -> I  I ? Beat -> I"), `
component C for S {
  var b: H
  on cli?Mark { b = now(H) }
  on cli?Beat { if b != none and now(H) >= b + 1000000000 { send cli!Bad } }
}
`);
  const fa = far.result === "violation" ? far.steps.map((x) => x.action) : [];
  line(far.result === "violation" && fa.some((t) => /moves forward by 1000000000/.test(t)), `a violation a billion moves away: ${brief(far)} (${fa.find((t) => /moves/.test(t)) ?? ""})`);
  // two wide windows: the offsets are solved, not a product of 10^10 tuples
  const wide = check(bad("  message Pair(a: H[0..100000], b: H[0..100000])", "I ? Pair -> I"), `
component C for S { on cli?Pair(a, b) { if a >= b + 99999 { send cli!Bad } } }
`);
  line(wide.result === "violation", `two windows of 100001 offsets: ${brief(wide)}`);
  // a window field of a reply on a key exchange port
  const ex = check(`
type H = timeline
contract Front {
  message Go
  message Bad
  queue 1
  protocol { initial I  I ? Go -> I  I ! Bad -> I }
}
contract Oracle {
  key exchange
  message Ask
  message Yes(at: H[0..1])
  protocol { initial Idle  Idle ? Ask -> Wait  Wait ! Yes -> Idle }
}
service S {
  provides cli: Front
  requires orc: Oracle
  property no_bad: never cli!Bad
}
`, `
component C for S {
  var asked: bool
  on cli?Go { if not asked { asked = true  send orc!Ask } }
  on orc?Yes(at) { if at >= now(H) + 1 { send cli!Bad } }
}
`);
  line(ex.result === "violation" && ex.property === "no_bad", `a window on a key exchange reply, at offset 1 only: ${brief(ex)}`);
  // a date value sent by the environment, in a counterexample on a timeline
  const day = check(bad("  message Offer(at: H[0..1], d: Day)", "I ? Offer -> I", "type Day = date 1d in @2027-01-01 .. @2027-01-03 zone +00:00\n"), `
component C for S { on cli?Offer(at, d) { if at >= now(H) + 1 { send cli!Bad } } }
`);
  line(day.result === "violation", `a date sent by the environment, with a timeline: ${brief(day)}`);
  // a date clock and a timeline in one program are refused, not crashed on
  const clk = check(bad("  message Beat", "I ? Beat -> I", "type Day = date 1d in @2027-01-01 .. @2027-01-03 zone +00:00\n"), `
component C for S {
  var b: H
  var d: Day
  on cli?Beat { b = now(H)  d = now(Day) }
}
`);
  line(clk.result === "error" && /a timeline and time or a date clock/.test(clk.errors.map((e) => e.message).join()), `a date clock with a timeline: ${brief(clk)}`);
  // an offset from an int of 2^32 values: its range, not its values
  const big = check(bad("  message Mark\n  message Beat", "I ? Mark -> I  I ? Beat -> I", "type Big = int[0..4294967295]\n"), `
component C for S {
  var s: H
  var d: Big
  on cli?Mark { s = now(H) + d }
  on cli?Beat { if s != none and now(H) < s { send cli!Bad } }
}
`);
  line(big.result === "proved", `an offset from int[0..4294967295]: ${brief(big)}`);
  // the binder of a for: its range enters the constants (age >= 3, then age < 3, never on a growing counter)
  const loop = check(bad("  message Mark\n  message Arm\n  message Beat", "I ? Mark -> I  I ? Arm -> I  I ? Beat -> I", "type D = int[3..3]\n"), `
component C for S {
  var s: H
  var marks: set D max 1
  var armed: bool
  on cli?Mark { if s == none { s = now(H)  add 3 to marks } }
  on cli?Arm { for d in marks { if s != none and now(H) >= s + d { armed = true } } }
  on cli?Beat { for d in marks { if armed and now(H) < s + d { send cli!Bad } } }
}
`);
  line(loop.result === "proved", `an offset bound by a for: ${brief(loop)}`);
  // an offset range at 2^53: refused before the constants are listed (a loop over it would not end)
  const huge = check(bad("  message Go(l: H[0..1], r: H[0..1])", "I ? Go -> I", "type X = int[4503599627370496..4503599627370496]\n"), `
component C for S {
  var a: X
  var b: X
  on cli?Go(l, r) { if l - a == r + b { send cli!Bad } }
}
`);
  line(huge.result === "inconclusive", `offsets at 2^53 in a comparison of two values: ${brief(huge)}`);
  // twelve values in every order, and a guard that never holds: the split stops at the state budget instead of
  // making 12! pieces first
  const twelve = Array.from({ length: 12 }, (_x, i) => i);
  const t0 = Date.now();
  const many = check(bad(`  message Go(${twelve.map((i) => `f${i}: H[0..11]`).join(", ")})`, "I ? Go -> I"), `
component C for S {
${twelve.map((i) => `  var v${i}: H\n`).join("")}  on cli?Go(${twelve.map((i) => `f${i}`).join(", ")}) {
    ${twelve.map((i) => `v${i} = f${i}`).join("  ")}
    if v0 > v1 + 1 and v1 > v0 + 1 { send cli!Bad }
  }
}
`, { maxStates: 50 });
  line(many.result === "inconclusive" && Date.now() - t0 < 60000, `twelve stored values with a budget of 50 states: ${brief(many).slice(0, 60)} in ~${Date.now() - t0} ms`);
  // depth, not breadth: twelve values from singleton windows and an offset of 61 values make 123 constants, 16,236
  // atoms to decide before the first piece, each with one side only
  const t2 = Date.now();
  const deep = check(bad(`  message Go(${twelve.map((i) => `f${i}: H[0..0]`).join(", ")})`, "I ? Go -> I", "type K = int[0..60]" + String.fromCharCode(10)), `
component C for S {
  var k: K
${twelve.map((i) => `  var v${i}: H`).join(String.fromCharCode(10))}
  on cli?Go(${twelve.map((i) => `f${i}`).join(", ")}) {
    ${twelve.map((i) => `v${i} = f${i}`).join("  ")}
    if v0 > v1 + k { send cli!Bad }
  }
}
`, { maxStates: 50 });
  line(deep.result !== "error" && Date.now() - t2 < 60000, `16,236 atoms in depth: ${brief(deep).slice(0, 60)} in ~${Date.now() - t2} ms`);
  // a violation found within a budget of 50 states, next to a split of six values: the replay stops at the piece it
  // takes, instead of making every piece of every successor again
  const six = Array.from({ length: 6 }, (_x, i) => i);
  const t1 = Date.now();
  const near = check(bad(`  message Go(${six.map((i) => `f${i}: H[0..11]`).join(", ")})`, "I ? Go -> I"), `
component C for S {
${six.map((i) => `  var v${i}: H`).join(String.fromCharCode(10))}
  on cli?Go(${six.map((i) => `f${i}`).join(", ")}) {
    ${six.map((i) => `v${i} = f${i}`).join("  ")}
    if v0 > v1 + 1 { send cli!Bad }
  }
}
`, { maxStates: 50 });
  line(near.result === "violation" && Date.now() - t1 < 10000, `a violation beside six stored values: ${brief(near)} in ~${Date.now() - t1} ms`);
  // windows at the edge of the exact range: 2^47 is checked, 2^52 is not
  const edge = (v: string) => check(bad(`  message Go(at: H[${v}..${v}])`, "I ? Go -> I"), `
component C for S { on cli?Go(at) { if at < now(H) + ${v} { send cli!Bad } } }
`);
  const e47 = edge(String(2 ** 47)), e52 = edge(String(2 ** 52));
  line(e47.result === "proved" && e52.result === "inconclusive", `a singleton window at 2^47: ${brief(e47)}; at 2^52: ${brief(e52)}`);
}

// ---- what the split on the atoms of G* is given: the constants of every comparison of two stored values

/** `end`: what is done at the last step of the second count, Bad or Good */
interface Drift { end: string; types?: string; vars?: string; first?: string; /** the type of a field `w` of the second count's message */ w?: string }
const when = (bad: string) => `if t3 != none and ${bad} { send cli!Bad } else { send cli!Good }`, THREE = "type W = int[3..3]", RANGE = "type W = int[0..3]";
/** A comparison of two stored values: each place that its offset may come from, and each operator. The offset is 3, as one of c gives
 *  the atoms of c - 1, c and c + 1: with 1, the program would not need more than an offset of 0 gives. */
const forms: Record<string, Drift> = {
  "t2 < t1 + 3": { end: when("t2 < t1 + 3 and now(H) >= t3 + 3") },
  "t1 + 3 > t2": { end: when("t1 + 3 > t2 and now(H) >= t3 + 3") },
  "t2 > t1 + 3": { end: when("t2 > t1 + 3 and now(H) <= t3 + 3") },
  "t2 <= t1 + 3": { end: when("t2 <= t1 + 3 and now(H) > t3 + 3") },
  "t2 >= t1 + 3": { end: when("t2 >= t1 + 3 and now(H) < t3 + 3") },
  "t2 == t1 + 3": { end: when("t2 == t1 + 3 and now(H) != t3 + 3") },
  "t2 != t1 + 3": { end: when("t2 != t1 + 3 and now(H) == t3 + 3") },
  "an offset on each side": { end: when("t2 - 1 <= t1 + 2 and now(H) > t3 + 3") },
  "the offset in a variable": { types: THREE, vars: "var w: W", first: "w = 3", end: when("t2 <= t1 + w and now(H) > t3 + 3") },
  "the largest value of its type": { types: RANGE, vars: "var w: W", first: "w = 3", end: when("t2 <= t1 + w and now(H) > t3 + w") },
  "the least value of its type": { types: RANGE, vars: "var w: W", first: "w = 0", end: when("t2 <= t1 + w and now(H) > t3 + w") },
  "the offset in a map": { types: `type K = int[0..0]\n${THREE}`, vars: "var d: map K -> { w: W } max 1", first: "d[0] = { w: 3 }", end: `if 0 in d { ${when("t2 <= t1 + d[0].w and now(H) > t3 + 3")} }` },
  "the offset in a message": { types: THREE, w: "W", end: when("t2 <= t1 + w and now(H) > t3 + 3") },
  "an element of a set, in a 'for'": { types: THREE, vars: "var d: set W max 1\n  var hit: bool", first: "add 3 to d", end: `for w in d { if t3 != none and t2 <= t1 + w and now(H) > t3 + 3 { hit = true } }  if hit { send cli!Bad } else { send cli!Good }` },
  "a key of a map, in an 'exists'": { types: THREE, vars: "var d: map W -> { kept: bool } max 1", first: "d[3] = { kept: true }", end: when("exists w in d: (t2 <= t1 + w and now(H) > t3 + 3)") },
};
const FORMS = Object.keys(forms), goal = "goal bad: reach cli!Bad", never = "property no_bad: never cli!Bad";
/** Two counts of N steps of P on one timeline, the second started `t2 - t1` after the first. A count goes on only when the counter is P
 *  after its last step, so at the last step of each, `now(H) - t3` is `t2 - t1`: no run has the one at most 3 and the other above. The
 *  zones forget it, for the counter is then further from t1 and t2 than any guard asks. P is 8: with one near 3, the order of the steps tells
 *  the two differences apart, without the split. */
const drift = (claim: string, f: Drift, N = 2, P = 8): [string, string] => [`
type H = timeline
${f.types ?? ""}
contract Chan {
  message First
  message Second
  message A
  message B${f.w ? `(w: ${f.w})` : ""}
  message Good
  message Bad
  queue 1
  protocol { initial S0  S0 ? First -> S1  S1 ? A -> S1  S1 ? Second -> S2  S2 ? A -> S2  S2 ? B -> S2  S2 ! Good -> F  S2 ! Bad -> F  F ? A -> F  F ? B -> F }
}
service S {
  provides cli: Chan
  ${claim}
}
`, `
component C for S {
  var t1: H
  var t2: H
  var t3: H
  var p: H
  var q: H
  ${f.vars ?? ""}
  var n: int[0..${N}]
  var k: int[0..${N}]
  on cli?First { t1 = now(H)  p = now(H)  ${f.first ?? ""} }
  on cli?Second { t2 = now(H)  q = now(H) }
  on cli?A { if n < ${N} and now(H) == p + ${P} { n = n + 1  if n < ${N} { p = now(H) } else { p = none  t3 = now(H) } } }
  on cli?B${f.w ? "(w)" : ""} { if k < ${N} and now(H) == q + ${P} { k = k + 1  if k < ${N} { q = now(H) } else { q = none  ${f.end} } } }
}
`];
console.log("[what the split is given]");
{
  const show = (f: () => R): string => { try { const r = f(); return r.result === "violation" ? `violation/${r.kind}` : r.result; } catch (e) { return `throws ${(e as Error).message.slice(0, 80)}`; } };
  const none = "violation/unreachable_goal", plain = { noSplit: true } as Parameters<typeof check>[2];
  for (const x of FORMS) {
    // the reference has every difference up to 6
    const got = [show(() => check(...drift(goal, forms[x]))), show(() => check(...drift(goal, forms[x]), plain))], ref = reference(...drift(never, forms[x]), 22);
    line(got.join() === [none, "proved"].join() && ref.found === null, `${x}: no run reaches Bad (${got[0]}; the reference: ${ref.found ?? "none"}, ${ref.states} states); without the split the goal is ${got[1]}, which is wrong`);
  }
  const LINES = "check/lines.ts", OFFSETS = "for (const d of [c - 1, c, c + 1, -c - 1, -c, -c + 1])";
  const mutations: (Mutation & { by: FoundBy<"forms"> })[] = [
    { name: "the zones of a timeline are not split", file: LINES, from: "    if (split) for (let p = 1;", to: "    if (false) for (let p = 1;", by: { forms: ["t2 < t1 + 3"] } },
    { name: "an offset is added where it is taken away", file: LINES, from: "[b.off[0] - hi, b.off[1] - lo]", to: "[b.off[0] + lo, b.off[1] + hi]", by: { forms: ["an offset on each side"] } },
    { name: "an offset in a variable or a message gives no constant", file: LINES, from: 'if (e.k === "id") return rangeOf(scope.get(e.name));', to: 'if (e.k === "id") return [0, 0];', by: { forms: ["the offset in a variable"] } },
    { name: "one in a message gives none", file: LINES, from: "if (h.params[i]) base.set(h.params[i], f.type);", to: "", by: { forms: ["the offset in a message"] } },
    { name: "one in a map gives none", file: LINES, from: "return rangeOf(m?.k === \"map\" ? m.fields.find((f) => f.name === e.field)?.type : undefined);", to: "return [0, 0];", by: { forms: ["the offset in a map"] } },
    { name: "an element of a set gives none", file: LINES, from: '(t?.k === "map" || t?.k === "set" ? t.key : undefined)', to: '(t?.k === "map" ? t.key : undefined)', by: { forms: ["an element of a set, in a 'for'"] } },
    { name: "a key of a map gives none", file: LINES, from: '(t?.k === "map" || t?.k === "set" ? t.key : undefined)', to: '(t?.k === "set" ? t.key : undefined)', by: { forms: ["a key of a map, in an 'exists'"] } },
    { name: "only the least value of a type gives a constant", file: LINES, from: "for (let c = lo; c <= hi; c++) for", to: "for (const c of [lo]) for", by: { forms: ["the largest value of its type"] } },
    { name: "only the largest does", file: LINES, from: "for (let c = lo; c <= hi; c++) for", to: "for (const c of [hi]) for", by: { forms: ["the least value of its type"] } },
    { name: "a comparison gives the constant of <= alone", file: LINES, from: OFFSETS, to: "for (const d of [c])", by: { forms: ["t2 < t1 + 3"] } },
    { name: "it gives that of < alone", file: LINES, from: OFFSETS, to: "for (const d of [c - 1])", by: { forms: ["t2 <= t1 + 3"] } },
    ...["for", "agg"].map((k): Mutation & { by: FoundBy<"forms"> } => ({ name: `a comparison inside '${k === "for" ? k : "exists"}' gives none`, file: LINES, from: '      if ((o.k === "for" || o.k === "agg")', to: `      if (o.k === "${k}") return;\n      if ((o.k === "for" || o.k === "agg")`, by: { forms: [k === "for" ? "an element of a set, in a 'for'" : "a key of a map, in an 'exists'"] } })),
  ];
  await eachMutant(mutations, (m, mutated) => {
    const gates: Record<"forms", MutantGate> = { forms: { programs: () => FORMS, bad: (x) => { const r = show(() => mutated(...drift(goal, forms[x])) as R); return r === none ? null : `the goal that no run reaches: ${r}`; } } };
    const r = foundBy(m.name, (m as (typeof mutations)[number]).by, gates, process.argv.includes("--find"));
    line(r.ok, r.text);
  });
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
