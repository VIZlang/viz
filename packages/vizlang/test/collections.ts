// Self-test of F3 (docs/design/0.1-language.md): maps, sets, aggregates and `for`, and F2 on map keys. The cases of
// step 8: a full map or set refuses an insert (capacity_exceeded), a loop whose result depends on the order exposes
// the order that violates, the commuting-loop optimization gives the verdict and the counterexample of full
// exploration, the overlap check of a booking service, a `for each` property over a map's keys, and what the
// typechecker rejects. The differential test (differential/run-collections.ts) compares the checker with the
// reference explorer on generated programs.
import { check, runComponent } from "../src/check/oracle.js";
import type { Step } from "../src/check/explore.js";
import { sumOf } from "../src/check/impl.js";

type R = ReturnType<typeof check>;
let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => {
  if (ok) passes++; else failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`);
};
const show = (r: R) =>
  `${r.result}${"kind" in r && r.kind ? "/" + r.kind : ""}${"property" in r && r.property ? "/" + r.property : ""}${"states" in r ? ", " + r.states + " states" : ""}${"detail" in r ? ": " + r.detail : ""}`;
/** viz run reproduces the counterexample, step for step (AT12) */
const replays = (svc: string, comp: string, r: R) => {
  if (r.result !== "violation" || !r.steps.length) return false;
  const x = runComponent(svc, comp, { trace: r.steps } as never) as { result: string; steps?: Step[] };
  return x.result === "violation" && JSON.stringify(x.steps) === JSON.stringify(r.steps);
};

// ---- holds of a small budget, one per client conversation
const holds = (props: string) => `
type K = opaque
type Amount = int[1..2]
contract Holds {
  key id: K
  message Hold(a: Amount)
  message Held
  message Refused
  message Release
  message Released
  queue 1
  protocol {
    initial Idle
    Idle      ? Hold     -> Deciding
    Deciding  ! Held     -> Holding
    Deciding  ! Refused  -> Done
    Holding   ? Release  -> Releasing
    Releasing ! Released -> Done
  }
}
service Hotel {
  provides cli: Holds max 3
${props}
}
`;
const holdsImpl = (onHold: string, max = 2) => `
component HotelImpl for Hotel {
  var holds: map K -> { amount: Amount, open: bool } max ${max}
  on cli[id]?Hold(a) {
${onHold}
  }
  on cli[id]?Release { remove holds[id]  send cli[id]!Released }
}
`;

{
  console.log("capacity (a full map or set refuses an insert)");
  const svc = holds("  property p: never cli!Refused");
  const r = check(svc, holdsImpl("    holds[id] = { amount: a, open: true }  send cli[id]!Held", 1));
  line(r.result === "violation" && r.kind === "runtime_error" && r.detail.includes("capacity_exceeded: 'holds' is full (max 1)"), `an insert into a full map: ${show(r)}`);
  line(replays(svc, holdsImpl("    holds[id] = { amount: a, open: true }  send cli[id]!Held", 1), r), "viz run reproduces it");
  const ok = check(svc, holdsImpl("    if size(holds) == 1 { send cli[id]!Held } else { holds[id] = { amount: a, open: true }  send cli[id]!Held }", 1));
  line(ok.result === "proved", `checked first, no insert into the full map: ${show(ok)}`);
  const budget = holds("  property p: never cli!Released");
  const sum = check(budget, holdsImpl(`    if id in holds or size(holds) == 2 { send cli[id]!Refused }
    else if (sum h in holds: holds[h].amount where holds[h].open) + a <= 3 {
      holds[id] = { amount: a, open: true }
      send cli[id]!Held
    } else { send cli[id]!Refused }`));
  line(sum.result === "violation" && sum.kind === "property" && sum.property === "p", `the budget with sum and where: ${show(sum)}`);
  const setFull = check(svc, `
component HotelImpl for Hotel {
  var seen: set K max 2
  on cli[id]?Hold(a) { add id to seen  send cli[id]!Held }
  on cli[id]?Release { send cli[id]!Released }
}
`);
  line(setFull.result === "violation" && setFull.kind === "runtime_error" && setFull.detail.includes("capacity_exceeded: 'seen' is full (max 2)"), `an add to a full set: ${show(setFull)}`);
  const absent = check(svc, `
component HotelImpl for Hotel {
  var holds: map K -> { amount: Amount, open: bool } max 2
  on cli[id]?Hold(a) { holds[id].open = false  send cli[id]!Held }
  on cli[id]?Release { send cli[id]!Released }
}
`);
  line(absent.result === "violation" && absent.kind === "runtime_error" && /\(line 4\): 'holds' has no entry for key "#1"/.test(absent.detail), `a field of an absent key: ${show(absent)}`);
}

// ---- a loop whose result depends on the order of the entries
const tagsSvc = `
type Tag = enum { red, blue }
contract Tags {
  message AddRed
  message AddBlue
  message Go
  message Red
  message Blue
  protocol {
    initial S0
    S0 ? AddRed  -> S1
    S1 ? AddBlue -> S2
    S2 ? Go      -> S3
    S3 ! Red     -> S4
    S3 ! Blue    -> S4
  }
}
service Painter {
  provides cli: Tags
  property never_red: never cli!Red
}
`;
const tagsImpl = (loop: string) => `
component PainterImpl for Painter {
  var tags: set Tag max 2
  var last: Tag = blue
  on cli?AddRed  { add red to tags }
  on cli?AddBlue { add blue to tags }
  on cli?Go {
    ${loop}
    if last == red { send cli!Red } else { send cli!Blue }
  }
}
`;
{
  console.log("for: the order of the entries");
  const comp = tagsImpl("for t in tags { last = t }");
  const r = check(tagsSvc, comp);
  const go = r.result === "violation" ? r.steps.find((s) => (s.act as { order?: number[] } | undefined)?.order) : undefined;
  line(r.result === "violation" && r.property === "never_red" && !!go, `an order-dependent loop: the order that violates (${go ? JSON.stringify((go.act as { order: number[] }).order) : "none"}): ${show(r)}`);
  line(replays(tagsSvc, comp, r), "viz run reproduces it, with the order the trace records");
  // in insertion order, the runtime's, the last tag is blue: the trace without `order` does not violate
  if (r.result === "violation") {
    const plain = r.steps.slice(1).map((s) => { const { order: _o, ...act } = s.act as { order?: number[] }; return { act }; });
    const x = runComponent(tagsSvc, comp, { trace: plain } as never) as { result: string };
    line(x.result !== "violation", `the same trace in insertion order does not violate (${x.result})`);
  }
  const commuting = check(tagsSvc, tagsImpl("for t in tags { if t == red { last = blue } }"));
  line(commuting.result === "proved", `a loop that cannot make red: ${show(commuting)}`);
  // the stored state has its entries sorted (blue, red) and the replayed one keeps them as added (red, blue): their
  // orders come in another sequence, and in this one a runtime error comes first; the counterexample is still the
  // search's violation
  const twoWays = tagsImpl("for t in tags { if t == red { last = red } else if last == red { last = missing[t].value } }")
    .replace("  var last: Tag = blue", "  var last: Tag = blue\n  var missing: map Tag -> { value: Tag } max 1");
  let r2: R | null = null, err = "";
  try { r2 = check(tagsSvc, twoWays); } catch (e) { err = (e as Error).message; }
  line(!!r2 && r2.result === "violation" && r2.property === "never_red" && replays(tagsSvc, twoWays, r2),
    `another violation first in the replayed order: the search's one is reported (${r2 ? show(r2) : err})`);
}

// ---- an aggregate whose body calls an external: the calls are events, in the order of the entries
{
  console.log("aggregates that call externals: every order");
  const svc = (p: string, pure = "", more = "") => `type T = opaque
contract C { message Put(k: T, hi: bool) message Go message R queue 1 protocol { initial A A ? Put -> A A ? Go -> B B ! R -> Z } }
service S { provides c: C external ${pure}ok(k: T): bool external ${pure}non(k: T): bool property p: ${p} ${more} }`;
  const comp = (body: string, put = "size(m) < 2", max = 2) => `component X for S { var m: map T -> { hi: bool } max ${max} var n: int[0..3] = 0
  on c?Put(k, h) { if ${put} { m[k] = { hi: h } } } on c?Go { ${body} send c!R } }`;
  const OK = "after ok(_) is true never non(_) is true", NON = "after non(_) is true never ok(_) is true";
  const B = "(m[x].hi and ok(x)) or (not m[x].hi and non(x))", LOOP = "for x in m { if m[x].hi { if ok(x) { } } else { if non(x) { } } }";
  // the entry with hi first, and the entry without it first: the order that violates is then one the runtime does not take
  const HI = "(size(m) == 0 and h) or (size(m) == 1 and not h)", LO = "(size(m) == 0 and not h) or (size(m) == 1 and h)";
  const orderOf = (r: R) => (r.result === "violation" ? r.steps.map((s) => (s.act as { order?: number[] } | undefined)?.order).find((o) => o) : undefined);
  const forms: [string, string][] = [
    ["exists", `if exists x in m: (${B}) { }`], ["all", `if all x in m: (${B}) { }`], ["count", `n = count x in m: (${B})`],
    ["sum", `n = sum x in m: 1 where (${B})`],
    ["one inside another, where the order of the outer one decides", `if exists y in m: (exists x in m: (x == y and (${B}))) { }`],
    ["one in the condition of a loop", `for y in m { if exists x in m: (x == y and (${B})) { } }`],
  ];
  for (const pure of ["", "pure "]) for (const [p, put] of [[OK, HI], [NON, LO]]) {
    const loop = check(svc(p, pure), comp(LOOP, put));
    const all = forms.map(([, body]) => check(svc(p, pure), comp(body, put)));
    line(loop.result === "violation" && all.every((r, i) => r.result === "violation" && r.kind === "property" && r.steps.length === loop.steps.length && replays(svc(p, pure), comp(forms[i][1], put), r)),
      `${pure}${p}: ${forms.map((f) => f[0]).join(", ")}, each a violation as the same loop, replayed by viz run (${all.map((r) => show(r)).join("; ")})`);
    const [a, b] = [check(svc(p, pure), comp(forms[0][1], put === HI ? LO : HI)), check(svc(p, pure), comp(forms[0][1], put))];
    // the order of insertion is the one that violates in one of the two, and the other needs a choice
    line([a, b].filter((r) => orderOf(r)).length === 1, `${pure}${p}: the trace has the order (${JSON.stringify([orderOf(a), orderOf(b)])})`);
  }
  // two aggregates of one step, and one inside another: a choice for each
  const two = check(svc("after ok(_) is true never non(_) is true"), comp(`if exists x in m: (m[x].hi and ok(x)) { } if exists y in m: (not m[y].hi and non(y)) { }`));
  line(two.result === "violation" && replays(svc(OK), comp(`if exists x in m: (m[x].hi and ok(x)) { } if exists y in m: (not m[y].hi and non(y)) { }`), two), `two aggregates in one step: ${show(two)}`);
  const inner = "if all y in m: (exists x in m: (x != y and m[y].hi and m[x].hi == false and (non(x) and ok(y)))) { }", s3 = svc(OK), r3 = check(s3, comp(inner, "size(m) < 3", 3));
  const outer = "for y in m { for x in m { if x != y and m[y].hi and m[x].hi == false { if non(x) { if ok(y) { } } } } }", l3 = check(s3, comp(outer, "size(m) < 3", 3));
  line(r3.result === "violation" && l3.result === "violation" && r3.steps.length === l3.steps.length && replays(s3, comp(inner, "size(m) < 3", 3), r3), `one aggregate inside another, three entries: as the two loops (${show(r3)}, ${show(l3)})`);
  // the calls take a field of the entry, and not its key
  const sf = svc(OK).replaceAll("(k: T): bool", "(h: bool): bool"), cf = comp(`if exists x in m: (${B.replace("ok(x)", "ok(m[x].hi)").replace("non(x)", "non(m[x].hi)")}) { }`, HI), rf = check(sf, cf);
  line(rf.result === "violation" && orderOf(check(sf, cf.replace(HI, LO))) !== undefined && replays(sf, cf, rf), `calls that take a field of the entry (${show(rf)})`);
  // three entries: the six orders, counted. A property of two events cannot tell them from three of the six
  const s6 = svc("at_most 3 ok(_) is true"), tr = (r: R) => (r as { transitions: number }).transitions;
  const [a6, l6] = ["if all x in m: (ok(x) or true) { }", "for x in m { if ok(x) { } }"].map((b) => check(s6, comp(b, "size(m) < 3", 3)));
  line(a6.result === "proved" && l6.result === "proved" && a6.states === l6.states && tr(a6) === tr(l6), `three entries: as many orders as the loop (${tr(a6)} and ${tr(l6)} transitions)`);
  // no call: one order, the search is the one it was
  const plain = comp("if exists x in m: m[x].hi { n = count x in m: m[x].hi }", "size(m) < 3", 3);
  const one = check(svc(OK), plain), every = check(svc(OK), plain, { everyOrder: true });
  const strip = (x: R) => JSON.stringify({ ...x, transitions: undefined, ms: undefined });
  line(one.result === "proved" && every.result === "proved" && strip(one) === strip(every) && (one as { transitions: number }).transitions < (every as { transitions: number }).transitions,
    `an aggregate without a call: one order, the result of every order (${(one as { transitions: number }).transitions} and ${(every as { transitions: number }).transitions} transitions)`);
  // calls that no property names: nothing sees the order, so one order, the result of every order, and no `order` in the trace
  const quiet = svc("at_most 0 c!R", "pure ").replace("external pure non", "external non"), q1 = quiet.replace("at_most 0", "at_most 1");
  const cq = comp("if exists x in m: ((ok(x) and non(x)) or (m[x].hi and ok(x))) { n = 1 }", "size(m) < 3", 3);
  const [q, qe, p1, pe] = [quiet, q1].flatMap((s) => [check(s, cq), check(s, cq, { everyOrder: true })]);
  line(q.result === "violation" && strip(q) === strip(qe) && orderOf(q) === undefined && replays(quiet, cq, q) && p1.result === "proved" && strip(p1) === strip(pe) && tr(p1) < tr(pe),
    `calls that no property names: one order, the result of every order (${tr(p1)} and ${tr(pe)} transitions)`);
  // with `new` in the body every order is explored, although no property names the external: the value made is another
  const sn = svc("at_most 1 c!R"), [n0, n1, ne] = ([["ok(x)", false], ["ok(new)", false], ["ok(new)", true]] as const).map(([e, everyOrder]) => check(sn, comp(`n = count x in m: ${e}`, "size(m) < 3", 3), { everyOrder }));
  line([n0, n1, ne].every((x) => x.result === "proved") && tr(n1) === tr(ne) && tr(n0) < tr(n1), `a call with \`new\` that no property names: every order (${tr(n0)} transitions without \`new\`, ${tr(n1)} with it)`);
  // a call that a property names, inside the argument of one that none names
  const sa = svc(OK).replace("external ok", "external w(b: bool): bool external ok"), ca = comp(`if exists x in m: w(${B}) { }`, HI), ra = check(sa, ca);
  line(ra.result === "violation" && check(sa, ca.replace(HI, LO)).result === "violation" && replays(sa, ca, ra), `a call inside the argument of another (${show(ra)})`);
  // a step with more runs than the search lists ends it, with the reason
  const many = comp("if exists x in m: ok(x) { }", "size(m) < 3", 3), [l47, l48] = [47, 48].map((stepRuns) => check(svc(OK), many, { stepRuns }));
  line(l47.result === "inconclusive" && l47.reason.startsWith("one step (deliver on 'c') has more than 47 runs") && l48.result === "proved", `48 runs of one step: ${show(l47)} with a limit of 47, ${show(l48)} with 48`);
  // past the cut of D6: the stored order meets the error of one entry first, the order of insertion the 13th call. The rebuild
  // of the trace follows the longer run, which `viz run` takes; with a small budget the reason names the violation
  const seven = "(" + Array.from({ length: 7 }, (_, i) => `(lots(x, ${i}) and false)`).join(" or ") + ")";
  for (const pure of ["", "pure "]) for (const time of ["", "time { timer lag 50ms }"]) {
    const sc = svc("at_most 5 c!R", pure, time).replace("(k: T, hi: bool)", "(k: T, n: int[0..2])").replace("provides c: C", `provides c: C external ${pure}lots(k: T, i: int[0..15]): bool`);
    const cc = `component X for S { ${time ? "timer t " : ""}var z: int[0..1] = 0 var m: map T -> { n: int[0..2] } max 3 on c?Put(k, n) { if size(m) < 3 and n == 2 - size(m) { m[k] = { n: n } } }
  on c?Go { if size(m) == 3 { if exists x in m: ((m[x].n > 0 and ${seven}) or (m[x].n == 0 and 1 / z == 1)) { } } ${time ? "start t after 1s } on t { " : ""}send c!R } }`;
    const r = check(sc, cc), w = check(sc, cc, { workers: 2 }), few = check(sc, cc, { maxStates: 200 });
    line(r.result === "violation" && r.kind === "runtime_error" && r.steps.at(-1)!.externals?.length === 14 && replays(sc, cc, r) && strip(w) === strip(r), `${pure}${time ? "timed, " : ""}an error past the cut in the order of insertion: a trace with its 14 calls (${show(r)})`);
    // (the search of every order takes a run in another order; the trace is of the order that `viz run` takes)
    const each = [cc, cc.replace(/if (exists x in m: .*) \{ \} \}/, "if not ($1) { } }")].map((c) => { try { const y = check(sc, c, { everyOrder: true }); return y.result === "violation" && replays(sc, c, y) ? "" : show(y); } catch (e) { return (e as Error).message; } });
    line(!each.join(""), `  exploring every order: the trace replays${each.join("") ? ` (${each.join("; ")})` : ""}`);
    line(few.result === "inconclusive" && few.code === "limit.trace_rebuild" && few.reason.startsWith("the search found a violation (runtime_error)"), `  with a budget of 200: ${show(few)}`);
  }
  // a step before the last comes from a run that the search listed, with at most 12 results in every order: the long runs of a
  // handler that the trace passes, which lead elsewhere, are not followed (they took the whole budget)
  const D2 = "contract C { message Put(k: T, n: int[0..2]) message Go message R message Go2 message R2 queue 1 protocol { initial A A ? Put -> A A ? Go -> B B ! R -> D D ? Go2 -> E E ! R2 -> Z } }";
  const calls = (r: R) => (r.result === "violation" ? r.steps.map((x) => x.externals?.filter((y) => !(y as { memo?: boolean }).memo).length ?? 0) : []); // (an answer of a memo is none of the 12)
  const PUT = "component X for S { var z: int[0..1] = 0 var g: bool = false var s: int[0..3] = 0 var m: map T -> { n: int[0..2] } max 3 on c?Put(k, n) { if size(m) < 3 and n == 2 - size(m) { m[k] = { n: n } } }";
  const GO2 = `on c?Go2 { if g { if exists x in m: ((m[x].n == 0 and 1 / z == 1) or (m[x].n > 0 and ${seven})) { } } send c!R2 } }`;
  const fourteen = "(" + Array.from({ length: 14 }, (_, i) => `(lots(x, ${i}) and false)`).join(" or ") + ")", six = "(" + Array.from({ length: 6 }, (_, i) => `(lots(x, ${i}) and false)`).join(" or ") + ")";
  const middle = `on c?Go { if size(m) == 3 { s = (sum x in m: m[x].n where m[x].n > 0 and b(x)) if s == 1 { if exists x in m: ${fourteen} { } } if s == 2 { g = true } s = 0 } send c!R }`;
  const natural = `on c?Go { if size(m) == 3 { g = true if exists y in m: b(y) { if exists x in m: ${six} { } } } send c!R }`;
  for (const pure of ["", "pure "]) for (const [name, go] of [["a middle step with long runs elsewhere", middle], ["the same, the other sum", middle.replace("s == 1", "s == 9").replace("s == 2", "s == 1").replace("s == 9", "s == 2")], ["a check only after a yes", natural]]) {
    const sm = svc("at_most 5 c!R", pure).replace(/contract C [^]*?\} \}/, D2).replace("provides c: C", `provides c: C external ${pure}lots(k: T, i: int[0..15]): bool external b(k: T): bool`), cm = `${PUT} ${go} ${GO2}`;
    const r = check(sm, cm, { maxStates: 20_000 }), n = calls(r), max = Math.max(0, ...n.slice(0, -1));
    line(r.result === "violation" && r.kind === "runtime_error" && replays(sm, cm, r) && n.at(-1)! > 12 && max <= 12, `${pure}${name}: the trace, of which only the last step has more than 12 results ([${n}], ${show(r).slice(0, 120)})`);
  }
  // and the runs past the 12 results are bounded by the budget: in the violating step itself, 2^16 runs without the error come first
  const sg = svc("at_most 5 c!R").replace(/contract C [^]*?\} \}/, "contract C { message Put(k: T, n: int[0..2]) message Go message R queue 1 protocol { initial A A ? Put -> A A ? Go -> B B ! R -> Z } }").replace("provides c: C", "provides c: C external lots(k: T, i: int[0..15]): bool");
  const cg = `component X for S { var z: int[0..1] = 0 var seen: bool var first: int[0..2] = 0 var m: map T -> { n: int[0..2] } max 3 on c?Put(k, n) { if size(m) < 3 and n == 2 - size(m) { m[k] = { n: n } } }
  on c?Go { if size(m) == 3 { for x in m { if not seen { first = m[x].n seen = true } } if exists x in m: ((m[x].n > 0 and ${seven}) or (m[x].n == 0 and first == 0 and 1 / z == 1)) { } } send c!R } }`;
  const [low, high] = [40_000, 80_000].map((maxStates) => check(sg, cg, { maxStates }));
  line(low.result === "inconclusive" && low.code === "limit.trace_rebuild" && high.result === "violation" && replays(sg, cg, high), `the runs of the rebuild past the cut are bounded by the budget: 40,000 ${show(low)}; 80,000 ${show(high)}`);
  // --workers, --accelerate, entries with timers; engine E4 refuses maps
  const par = check(svc(OK), comp(forms[0][1], HI), { workers: 2 });
  line(strip(par) === strip(check(svc(OK), comp(forms[0][1], HI))), `two workers give the same result (${show(par)})`);
  const timed = (body: string) => `component X for S { timer t var on2: bool = false var m: map T -> { hi: bool, u: timer } max 2
  on c?Put(k, h) { if size(m) < 2 { m[k] = { hi: h }  start m[k].u after 3s } if not on2 { on2 = true  start t after 1s } } on m[k].u { ${body} } on t { start t after 1s  ${body} } on c?Go { send c!R } }`;
  const ts = svc(OK, "", "time { timer lag 50ms }"), at = check(ts, timed(forms[0][1]), { accelerate: true }), lt = check(ts, timed(LOOP), { accelerate: true }), pt = check(ts, timed(forms[0][1]));
  line([at, lt, pt].every((r) => r.result === "violation" && r.steps.length === (at as { steps: unknown[] }).steps.length) && replays(ts, timed(forms[0][1]), at), `timers, accelerated and not: as the loop (${show(at)}, ${show(lt)}, ${show(pt)})`);
  const e4 = check(svc(OK), comp(forms[0][1]), { engine: "bdd" });
  line(e4.result === "error" && /maps and sets/.test(e4.errors[0].message), "--engine bdd refuses maps and sets");
}

// ---- the commuting-loop optimization against full exploration
{
  console.log("commuting loops: one order against every order");
  const svc = holds("  property p: never cli!Released");
  const bodies: [string, string][] = [
    ["commuting field writes", `    if id in holds { send cli[id]!Refused } else {
      holds[id] = { amount: a, open: true }
      for h in holds { holds[h].open = false }
      for h in holds { if holds[h].amount == 2 { holds[h].open = true } }
      send cli[id]!Held
    }`],
    ["a loop that does not commute", `    if id in holds { send cli[id]!Refused } else {
      holds[id] = { amount: a, open: true }
      for h in holds { if holds[h].amount == 1 { remove holds[h] } }
      send cli[id]!Held
    }`],
  ];
  for (const [what, body] of bodies) {
    for (const p of ["  property p: never cli!Released", "  property p: at_most 2 cli!Held"]) {
      const s2 = holds(p);
      const one = check(s2, holdsImpl(body, 3));
      const every = check(s2, holdsImpl(body, 3), { everyOrder: true });
      const strip = (x: R) => JSON.stringify({ ...x, transitions: undefined, ms: undefined });
      line(strip(one) === strip(every), `${what}, ${p.trim()}: the same verdict, states and counterexample (${show(one)})`);
    }
  }
  void svc;
}

// ---- a booking service: a booking must not overlap a stored one
const slotsSvc = `
type K = opaque
type T = int[0..2]
contract Slots {
  key id: K
  message Book(s: T, e: T)
  message Booked
  message Taken
  message Audit
  message Clean
  message Overlap
  queue 1
  protocol {
    initial Idle
    Idle  ? Book    -> Wait
    Wait  ! Booked  -> Done
    Wait  ! Taken   -> Done
    Idle  ? Audit   -> Check
    Check ! Clean   -> Done
    Check ! Overlap -> Done
  }
}
service Calendar {
  provides cli: Slots max 1
  property no_overlap: never cli!Overlap
}
`;
const slotsImpl = (guard: string) => `
component CalendarImpl for Calendar {
  var slots: map K -> { start: T, stop: T } max 2
  on cli[id]?Book(s, e) {
    if s >= e or size(slots) == 2 or ${guard} { send cli[id]!Taken }
    else { slots[id] = { start: s, stop: e }  send cli[id]!Booked }
  }
  on cli[id]?Audit {
    if exists x in slots: exists y in slots: x != y and slots[x].start < slots[y].stop and slots[y].start < slots[x].stop { send cli[id]!Overlap }
    else { send cli[id]!Clean }
  }
}
`;
{
  console.log("overlap (a booking service)");
  const fixed = check(slotsSvc, slotsImpl("(exists k in slots: slots[k].start < e and s < slots[k].stop)"));
  line(fixed.result === "proved", `the overlap check: ${show(fixed)}`);
  const buggy = check(slotsSvc, slotsImpl("(exists k in slots: slots[k].start == s)"));
  line(buggy.result === "violation" && buggy.property === "no_overlap", `only equal starts refused: ${show(buggy)}`);
  line(replays(slotsSvc, slotsImpl("(exists k in slots: slots[k].start == s)"), buggy), "viz run reproduces it");
}

// ---- F2 on map keys: the value stored per key
const storeSvc = `
type K = opaque
type V = int[0..1]
contract Store {
  key id: K
  message Put(v: V)
  message Ok
  message Get
  message Got(v: V)
  queue 1
  protocol {
    initial Idle
    Idle ? Put -> Saving
    Saving ! Ok -> Full
    Full ? Get -> Reading
    Reading ! Got -> Full
  }
}
service Shelf {
  provides cli: Store max 2
  property same: for each k: first cli[k]?Put(v) precedes each cli[k]!Got(v)
}
`;
{
  console.log("for each over a map's keys (F2)");
  const good = check(storeSvc, `
component ShelfImpl for Shelf {
  var vals: map K -> { v: V } max 2
  on cli[id]?Put(v) { vals[id] = { v: v }  send cli[id]!Ok }
  on cli[id]?Get { send cli[id]!Got(vals[id].v) }
}
`);
  line(good.result === "proved", `the value stored under each key: ${show(good)}`);
  const badComp = `
component ShelfImpl for Shelf {
  var vals: map K -> { v: V } max 2
  var lastV: V = 0
  on cli[id]?Put(v) { vals[id] = { v: v }  lastV = v  send cli[id]!Ok }
  on cli[id]?Get { send cli[id]!Got(lastV) }
}
`;
  const bad = check(storeSvc, badComp);
  line(bad.result === "violation" && bad.property === "same", `the last value of any key: ${show(bad)}`);
  line(replays(storeSvc, badComp, bad), "viz run reproduces it");
}

// ---- what the typechecker rejects
{
  console.log("rejected");
  const svc = holds("  property p: never cli!Refused");
  const comp = (vars: string, body: string) => `component HotelImpl for Hotel {\n${vars}\n  on cli[id]?Hold(a) { ${body}  send cli[id]!Held }\n  on cli[id]?Release { send cli[id]!Released }\n}\n`;
  const M = "  var holds: map K -> { amount: Amount, open: bool } max 2";
  const S = "  var seen: set K max 2";
  const cases: [string, string, string, string][] = [
    ["assigning a map", M, "holds = holds", "'holds' is a map"],
    ["a map without max", "  var holds: map K -> { amount: Amount }", "", "a map needs its capacity"],
    ["a map with an initial value", "  var seen: set K max 2 = 1", "", "a set starts empty"],
    ["an entry without every field", M, "holds[id] = { amount: a }", "open missing"],
    ["an unknown field", M, "holds[id].color = 1", "have no field 'color'"],
    ["a key of the wrong type", M, "holds[a] = { amount: a, open: true }", "the keys of 'holds' are K"],
    ["a set used as a map", S, "seen[id] = { x: 1 }", "'seen' is a set"],
    ["a map in an expression", M, "if holds == holds { }", "'holds' is a map: read it"],
    ["new in a map", M, "if new in holds { }", "'new' is a value never seen before"],
    ["sum of a condition", M, "if (sum h in holds: holds[h].open) == 1 { }", "'sum' adds integers"],
    ["assigning the loop variable", M, "for h in holds { h = id }", "is the loop variable"],
    ["a map field of type time without a lag", "  var holds: map K -> { until: time } max 2", "", "declare the lag"],
    ["a timer of an entry without a lag", "  var holds: map K -> { ttl: timer } max 2", "", "declare the lag"],
    ["a map as a message field", "", "", "only"],
  ];
  for (const [what, vars, body, frag] of cases) {
    const s2 = what === "a map as a message field" ? svc.replace("message Hold(a: Amount)", "message Hold(a: map K -> { x: Amount } max 1)") : svc;
    const r = check(s2, comp(vars, body));
    const msg = r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : r.result;
    line(r.result === "error" && msg.includes(frag), `rejected: ${what} (${msg.slice(0, 110)})`);
  }
}

// ---- review cases: exact sums, names of types and variables, an order out of range
{
  console.log("sums, names and orders");
  // beyond 2^53 a sum of numbers depends on the order of its terms; sumOf does not
  const M = Number.MAX_SAFE_INTEGER;
  line(sumOf([M, 2, -M]) === 2 && sumOf([M, -M, 2]) === 2 && sumOf([-M, 2, M]) === 2, `a sum is exact in any order: ${sumOf([M, 2, -M])}, ${sumOf([M, -M, 2])}`);
  const big = `
type K = int[0..2]
type V = int[-9007199254740991..9007199254740991]
contract C { message Go  message Ok  message Bad  protocol { initial I  I ? Go -> W  W ! Ok -> I  W ! Bad -> I } }
service S { provides cli: C  property p: never cli!Bad }
`;
  const vals: Record<string, string> = { "0": "9007199254740991", "1": "2", "2": "-9007199254740991" };
  for (const order of [["0", "1", "2"], ["2", "0", "1"], ["1", "2", "0"]]) {
    const puts = order.map((k) => `m[${k}] = { v: ${vals[k]} }`).join("  ");
    const c = `component X for S {\n  var m: map K -> { v: V } max 3\n  on cli?Go { ${puts}  if (sum k in m: m[k].v) == 2 { send cli!Ok } else { send cli!Bad } }\n}\n`;
    const r = check(big, c);
    line(r.result === "proved", `entries put in the order ${order.join(", ")}: the sum is 2 (${show(r)})`);
  }
  // `map` and `set` as names of types, before another declaration or a semicolon
  const named = `
type map = int[0..1]
type set = bool
contract C { message Go  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> I } }
service S { provides cli: C }
`;
  const rn = check(named, "component X for S {\n  var a: set\n  var b: map;\n  var c: bool\n  on cli?Go { a = true  b = 1  c = a  send cli!Ok }\n}\n");
  line(rn.result === "proved", `types named map and set: ${show(rn)}`);
  // a map named `add` and a set named `remove`
  const svc2 = `
type K = int[0..1]
contract C { message Go(k: K)  message Ok  protocol { initial I  I ? Go -> W  W ! Ok -> I } }
service S { provides cli: C }
`;
  const ra = check(svc2, "component X for S {\n  var add: map K -> { f: bool } max 2\n  var remove: set K max 2\n  on cli?Go(k) { add[k] = { f: true }  add[k].f = false  add k to remove  remove k from remove  remove add[k]  send cli!Ok }\n}\n");
  line(ra.result === "proved", `a map named add and a set named remove: ${show(ra)}`);
  // an order out of range is input that cannot happen, not an error of the component
  const comp = tagsImpl("for t in tags { last = t }");
  const r = check(tagsSvc, comp);
  if (r.result === "violation") {
    const bad = r.steps.slice(1).map((st) => ({ act: (st.act as { order?: number[] }).order ? { ...(st.act as object), order: [2] } : st.act }));
    const x = runComponent(tagsSvc, comp, { trace: bad } as never) as { result: string; message?: string };
    line(x.result === "error" && /not an index among the 2 entries left/.test(x.message ?? ""), `viz run: an order out of range is an input error (${x.result}: ${x.message})`);
  } else line(false, `the order case needs a violation: ${show(r)}`);
}

console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed`);
process.exit(failures ? 1 : 0);
