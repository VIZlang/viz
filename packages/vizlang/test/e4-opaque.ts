// Engine E4 on opaque values (item 5 of 0.2, milestone M1; docs/design/item5-proof.md, PO7): the corpus, directed
// programs, and the mutations of section 9 that belong to opaque values, each of which must fail a gate. The random
// programs of gate G1 are run by test/differential/run-e4.ts --opaque; here the ones that find a mutation, which
// is tried on these and no other.
//   tsx test/e4-opaque.ts [--record | --find]
import { check, runComponent } from "../src/check/oracle.js";
import { generateInts } from "./differential/generate-ints.js";
import { compareE4, showResult, type E4Result } from "./differential/compare-e4.js";
import { RECORDED_SEEDS, digestOf, golden, mergeSeeds, record, wholeRecord } from "./differential/e4-golden.js";
import { generate } from "./differential/generate.js";
import { generateOpaque } from "./differential/generate-opaque.js";
import { type FoundBy, type Mutation, type MutantGate, eachMutant, foundBy } from "./mutant.js";
import { corpusPrograms, gatePrograms } from "./po17-programs.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const refusal = (r: E4Result) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : "");
const actions = (r: E4Result) => (r.result === "violation" ? r.steps.map((s) => s.action) : []);

console.log("[the corpus: the examples, the conformance and exactness cases, the gate programs of PO17]");
{
  const corpus = [...corpusPrograms(), ...gatePrograms()];
  const old = golden().corpus;
  // the programs with opaque values that E4 takes since M1, and with dates since M2, with E4's verdict; a program added
  // to the corpus is added here
  const NEW: Record<string, string> = {
    "examples/room-booking/component-fixed.viz": "proved",
    "examples/room-booking/component.viz": "violation property/no_room_first in 3 steps",
    "cases/calendar-domain": "violation runtime_error in 3 steps",
    "cases/every-form": "violation send_outside_protocol in 9 steps",
    "exactness/opaque-third-value": "violation property/no_error in 9 steps",
  };
  const BOUND = "viz check --engine bdd: the program is outside engine E4 in 0.1: property 'same_amount' binds an integer field (cli?Authorize(a)); check it without --engine";
  const OTHER_TEXT: Readonly<Record<string, string>> = {
    "examples/payment/component-small-amounts.viz": BOUND,
    "examples/payment/component.viz": BOUND,
    "own/none-and-now": "viz check: a timeline and time or a date clock in one program are not in 0.1 yet; check them in separate programs",
  };
  const ADDED: ReadonlySet<string> = new Set(["opaque", "date", "duration"]);
  const digests: Record<string, string> = {};
  let same = 0, taken = 0;
  const refused: string[] = [], other: string[] = [];
  for (const p of corpus) {
    const r = check(p.svc, p.comp, { engine: "bdd" });
    const key = digestOf([p.svc, p.comp]);
    if (!(p.name in NEW)) digests[key] = digestOf(r);
    if (old[key] !== undefined && !process.argv.includes("--record")) {
      if (old[key] === digestOf(r)) same++; else line(false, `${p.name}: E4's output is not the one of before item 5 (G4)`);
    }
    // a refused program has the text, but for those refused by another rule, whose texts are given,
    // for the forms of 0.1, or for those of item 9
    if (r.result === "error") { if (/: it uses (forms of 0\.1 \(keys, time, maps and sets, \* \/ %, dates, [^)]*\)|request clauses, reads or senders); check it without --engine$/.test(refusal(r))) refused.push(p.name); else if (OTHER_TEXT[p.name] !== refusal(r)) other.push(`${p.name}: ${refusal(r)}`); }
    if (r.result === "error") { if (p.name in NEW) line(false, `${p.name}: refused: ${refusal(r)}`); continue; }
    taken++;
    const e2 = check(p.svc, p.comp);
    const c = compareE4(p.svc, p.comp, e2);
    const isNew = p.component.vars.some((v) => ADDED.has(v.type.k)) || p.service.ports.some((x) => [...x.contract.messages.values()].some((m) => m.fields.some((f) => ADDED.has(f.type.k))));
    const sizes = `E4 ${"states" in r ? r.states : "-"}, E2 ${"states" in e2 ? e2.states : "-"} states`;
    line(!c.bad && isNew === (p.name in NEW) && (!isNew || showResult(r) === NEW[p.name]), `${p.name}${isNew ? " (refused before item 5)" : ""}: ${showResult(r)}, as E2; ${sizes}${c.bad ? `: ${c.bad.why} (${c.bad.gate})` : ""}`);
  }
  if (process.argv.includes("--record")) record({ corpus: digests });
  else line(same >= 45 && Object.keys(old).every((k) => k in digests), `every recorded program is in the corpus, and ${same} programs of the corpus, taken or refused, with the output of before item 5, byte for byte (G4)`);
  line(!other.length && refused.length >= 12, `${refused.length} programs refused for forms of 0.1 or of item 9${other.length ? `; with another text: ${other.join(", ")}` : ""}`);
  line(taken >= 8, `E4 takes ${taken} of the ${corpus.length} programs of the corpus`);
}

console.log("[the random programs of the 0.x forms (generate.ts), where E4 takes them]");
{
  let taken = 0, proofs = 0, bad = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const g = generate(seed);
    const r = check(g.service, g.component, { engine: "bdd" });
    if (r.result === "error") { if (!/binds an integer field/.test(refusal(r))) { bad++; console.log(`  seed ${seed}: ${refusal(r)}`); } continue; }
    taken++;
    const e2 = check(g.service, g.component);
    const c = compareE4(g.service, g.component, e2);
    if (c.counted) proofs++;
    if (c.bad) { bad++; console.log(`  seed ${seed}: ${c.bad.why} (${c.bad.gate})`); }
  }
  line(bad === 0 && taken >= 200 && proofs >= 10, `seeds 1..300: ${taken} taken, all as E2 (${proofs} proofs within the count bound), the others bind an integer`);
}

// ---- directed programs: each separates one rule of section 3.1
const front = (fields: string, extra = "", more = "") => `type T = opaque\ntype U = opaque\n${more}
contract Front {
  message Put(${fields})
  message Ok
  message Err
  queue 1
  protocol { initial I  I ? Put -> W  W ! Ok -> I  W ! Err -> I }
}
service S {
  provides cli: Front
${extra}  property safe: never cli!Err
}
`;
const impl = (vars: string, params: string, body: string) => `component C for S {\n  ${vars}\n  on cli?Put(${params}) { ${body} }\n}\n`;
/** a provider that sends Ev in a loop, with copies: their ids split E4's skeletons (open item O7), so the count bound is
 *  not compared; `states` holds E4's count and E2's, as the document gives them */
const feed = (queue: number, dup: number, field = "") => `type T = opaque
contract Front {
  message Go
  message Ok
  queue 1
  protocol { initial I  I ? Go -> W  W ! Ok -> I }
}
contract Feed {
  message Ev${field}
  queue ${queue}
  protocol { initial R  R ! Ev -> R }
}
service S {
  requires feed: Feed
  faults { dup ${dup} }
}
`;
const DIRECTED: { name: string; svc: string; comp: string; want: string; puts?: string[]; states?: [number, number] }[] = [
  { name: "two fields of one message that differ", svc: front("x: T, y: T"), comp: impl("var a: T", "x, y", "if x != y { send cli!Err } else { send cli!Ok }"),
    want: "violation property/safe in 3 steps", puts: ['x="#1", y="#2"'] },
  { name: "three fields, each different from the others", svc: front("x: T, y: T, z: T"), comp: impl("var a: T", "x, y, z", "if x != y and y != z and x != z { send cli!Err } else { send cli!Ok }"),
    want: "violation property/safe in 3 steps", puts: ['x="#1", y="#2", z="#3"'] },
  { name: "a value that left the state never comes back: each new one has a name not used before", svc: front("x: T"),
    comp: impl("var a: T\n  var n: int[0..3] = 0", "x", "if x != a and n == 2 { send cli!Err } else { if x != a { a = x  n = n + 1 }  send cli!Ok }"),
    want: "violation property/safe in 9 steps", puts: ['x="#1"', 'x="#2"', 'x="#3"'] },
  { name: "two types have values of their own", svc: front("x: T, u: U"), comp: impl("var a: T\n  var b: U", "x, u", "if a != none and a != x and b == u { send cli!Err } else { a = x  b = u  send cli!Ok }"),
    want: "violation property/safe in 6 steps", puts: ['x="#1", u="#1"', 'x="#2", u="#1"'] },
  { name: "none sent", svc: front("x: T").replace("message Ok", "message Ok(t: T)"), comp: impl("var a: T", "x", "send cli!Ok(a)"), want: "violation runtime_error in 3 steps" },
  { name: "a variable set to none again", svc: front("x: T"), comp: impl("var a: T", "x", "a = x  a = none  if a == none { send cli!Ok } else { send cli!Err }"), want: "proved" },
  { name: "a second type's values counted on their own", svc: front("u: U"), comp: impl("var a: T\n  var b: U", "u", "if a == none and b != none and b != u { send cli!Err } else { b = u  send cli!Ok }"),
    want: "violation property/safe in 6 steps", puts: ['u="#1"', 'u="#2"'] },
  { name: "a value only a monitor holds", svc: `type T = opaque
contract Front {
  message Put(t: T)
  message Go
  message Give(t: T)
  queue 1
  protocol { initial I  I ? Put -> A  A ? Go -> B  B ? Give -> I }
}
service S {
  provides cli: Front
  property same: cli?Put(v) precedes each cli?Give(v)
}
`, comp: "component C for S {\n  on cli?Put(x) { }\n  on cli?Go { }\n  on cli?Give(x) { }\n}\n", want: "violation property/same in 7 steps" },
  { name: "a monitor that binds two values, which the component stores the other way round", svc: `type T = opaque
contract Front {
  message Put(x: T, y: T)
  message Go
  message Ok(x: T, y: T)
  queue 1
  protocol { initial I  I ? Put -> A  A ? Go -> W  W ! Ok -> I }
}
service S {
  provides cli: Front
  property both: cli?Put(v, w) precedes each cli!Ok(v, w)
}
`, comp: "component C for S {\n  var a: T\n  var b: T\n  on cli?Put(x, y) { a = y  b = x }\n  on cli?Go { send cli!Ok(b, a) }\n}\n", want: "proved" },
  { name: "a third value of the second type: a name not used before", svc: front("u: U"),
    comp: impl("var a: T\n  var b: U\n  var n: int[0..3] = 0", "u", "if u != b and n == 2 { send cli!Err } else { if u != b { b = u  n = n + 1 }  send cli!Ok }"),
    want: "violation property/safe in 9 steps", puts: ['u="#1"', 'u="#2"', 'u="#3"'] },
  { name: "a proof with a copy of one of two messages", svc: feed(2, 1), comp: "component C for S { on feed?Ev { } }", want: "proved", states: [15, 12] },
  { name: "a proof with a copy of one of two messages that carry a value", svc: feed(2, 1, "(t: T)"), comp: "component C for S { on feed?Ev(x) { } }", want: "proved", states: [30, 26] },
  { name: "a proof with two copies of one message", svc: feed(1, 2), comp: "component C for S { on feed?Ev { } }", want: "proved", states: [19, 16] },
  { name: "a stored value that arrives again, with an integer of range 10^9 beside it", svc: front("x: T, n: Big", "", "type Big = int[0..1000000000]"),
    comp: impl("var a: T\n  var m: Big = 0", "x, n", "if a == x and m + n == 1234567890 { send cli!Err } else { a = x  m = n  send cli!Ok }"), want: "violation property/safe in 6 steps" },
];
/** the values of each Put of a counterexample, as written */
const puts = (r: E4Result) => actions(r).flatMap((a) => { const m = /sends Put\((.*)\)$/.exec(a); return m ? [m[1]] : []; });
const directedOk = (d: (typeof DIRECTED)[number], e4: E4Result): string | null => {
  if (showResult(e4) !== d.want) return `E4 ${showResult(e4)}, expected ${d.want}`;
  if (d.states && (e4 as { states: number }).states !== d.states[0]) return `E4 has ${(e4 as { states: number }).states} skeletons, expected ${d.states[0]}`;
  if (d.puts && JSON.stringify(puts(e4)) !== JSON.stringify(d.puts)) return `E4 sends ${JSON.stringify(puts(e4))}`;
  return null;
};
const WIDE = "with an integer of range 10^9";
console.log("[directed programs]");
for (const d of DIRECTED) {
  // E2 would list 10^9 values: that program is compared with its replay only
  const e2 = d.name.includes(WIDE) ? null : check(d.svc, d.comp);
  const e4 = check(d.svc, d.comp, { engine: "bdd" });
  const c = e2 ? d.states && (e2 as { states: number }).states !== d.states[1] ? `E2 has ${(e2 as { states: number }).states} states, expected ${d.states[1]}` : compareE4(d.svc, d.comp, e2, check, !d.states).bad?.why : (() => { const r = runComponent(d.svc, d.comp, { trace: (e4 as { steps: unknown[] }).steps }); return r.result === "violation" && JSON.stringify(r.steps) === JSON.stringify((e4 as { steps: unknown[] }).steps) ? undefined : "viz run does not reproduce it"; })();
  const why = c ?? directedOk(d, e4);
  line(!why, `${d.name}: ${showResult(e4)}${d.states ? `; E4 ${d.states[0]}, E2 ${d.states[1]} states` : ""}${puts(e4).length ? `, ${puts(e4).map((x) => `(${x})`).join(" ")}` : ""}${why ? `: ${why}` : ""}`);
}

console.log("[opaque values beside the types that milestone M2 added]");
{
  const dur = check("type T = opaque\ntype G = duration { 3d, 7d }\ncontract Front {\n  message Put(x: T, g: G)\n  queue 1\n  protocol { initial I  I ? Put -> I }\n}\nservice S { provides cli: Front }\n", "component C for S { on cli?Put(x, g) { } }", { engine: "bdd" });
  line(dur.result === "proved", `an opaque value beside a duration: ${dur.result}${refusal(dur)}`);
  const date = check("type T = opaque\ntype Day = date 1d in @2027-01-01 .. @2027-01-31 zone +00:00\ncontract Front {\n  message Put(x: T, d: Day)\n  queue 1\n  protocol { initial I  I ? Put -> I }\n}\nservice S { provides cli: Front }\n", "component C for S { on cli?Put(x, d) { } }", { engine: "bdd" });
  line(date.result === "proved", `an opaque value beside a date: ${date.result}${refusal(date)}`);
}

// ---------------------------------------------------------------------------------------------------------------
// The mutations: a copy of src/ with one edit of check/e4.ts, whose verdicts are compared with E2's (the unmodified
// checker's). Each must fail the gates named: G1 (the verdicts, the levels, the replay), G3 (the count bound) on the
// random programs, or a directed program.
// `by`: the programs that find it, on which it is tried and on no other (test/mutant.ts; --find prints them again).
type Gate = "G1" | "G3" | "directed";
const MUTATIONS: { name: string; what: string; edits: [string, string][]; by: FoundBy<Gate> }[] = [
  { name: "renaming-skipped", what: "the canonical renaming skipped", by: { G1: [169], G3: [23] },
    edits: [["canon(places.opaque.length ? places.rename(s).state : s)", "canon(s)"], ["const c = canon(places.map(places.rename(own).state, ", "const c = canon(places.map(own, "]] },
  { name: "fresh-among-present", what: "the fresh value taken among the present ones", by: { G1: [44], directed: ["a second type's values counted on their own"] },
    edits: [["        values[k] = `#${++known[c]}`;", "        known[c]++; values[k] = `#${Math.max(1, known[c] - 1)}`;"]] },
  { name: "one-fresh-per-message", what: "one fresh value per message instead of one per field", by: { G1: [25], directed: ["two fields of one message that differ"] },
    edits: [["        values[k] = `#${++known[c]}`;", "        if (known[c] > present[c]) return;\n        values[k] = `#${++known[c]}`;"]] },
  { name: "not-equal-as-equal", what: "!= on opaque values decided as ==", by: { G1: [32], directed: ["a value that left the state never comes back: each new one has a name not used before"] },
    edits: [["return e.op === \"==\" ? l === r : l !== r;", "return l === r;"]] },
  { name: "monitor-dropped", what: "a monitor's bound value dropped from the traversal", by: { G1: [209], directed: ["a value only a monitor holds"] },
    edits: [["return ts ? (m as Value[]).map((x, k) => (ts[k] ? f(ts[k]!, x) : x)) : m; });", "return m; });"]] },
  { name: "monitor-second-kept", what: "a monitor's second bound value left out of the renaming", by: { directed: ["a monitor that binds two values, which the component stores the other way round"] },
    edits: [["(ts[k] ? f(ts[k]!, x) : x)", "(ts[k] && k < 2 ? f(ts[k]!, x) : x)"]] },
  { name: "last-dropped", what: "a client's last message dropped from the traversal (a resend carries it)", by: { G1: [29] },
    edits: [["const last = s.last.map((m, i) => m && msg(i, m));", "const last = s.last;"]] },
  { name: "types-shared", what: "the fresh values of one type counted among those of another", by: { directed: ["a second type's values counted on their own"] },
    edits: [["        const c = places.opaque.indexOf(t.name);\n        for (let j", "        const c = 0;\n        for (let j"]] },
  { name: "trace-name-reused", what: "a new value of the counterexample given a name used before in it", by: { directed: ["a third value of the second type: a name not used before"] },
    edits: [["      names.saw(now.map((m) => [...m.keys()]));\n", ""]] },
  { name: "trace-types-shared", what: "a new value of the counterexample named among those of the first type", by: { directed: ["a third value of the second type: a name not used before"] },
    edits: [["names.opaque(c, new Set", "names.opaque(0, new Set"]] },
  { name: "code-dropped", what: "a counterexample without the code of its error", by: { G1: [5], directed: ["none sent"] },
    edits: [["...errorCode(r.result === \"violation\" ? r : undefined) };", "};"]] },
  { name: "detail-wrong", what: "a detail that is not that of the failure", by: { G1: [5], directed: ["none sent"] },
    edits: [["detail: detailOf(semantics(), dsl, steps.flatMap((_s, k) => runs(k)), f),", "detail: \"a failure\","]] },
  { name: "none-refused", what: "none assigned to an opaque variable raises the error of sending it", by: { G1: [37], directed: ["a variable set to none again"] },
    edits: [["st[s.name] = (t.k === \"opaque\" || t.k === \"date\") && (v === null || v === undefined) ? null : this.checked(", "st[s.name] = t.k === \"date\" && (v === null || v === undefined) ? null : this.checked("]] },
];
console.log("[the mutations of section 9 on opaque values]");
{
  const seeds = Array.from({ length: 300 }, (_, i) => i + 1), programs = new Map<number, { g: ReturnType<typeof generateOpaque>; e2: E4Result }>();
  const program = (seed: number) => { if (!programs.has(seed)) { const g = generateOpaque(seed); programs.set(seed, { g, e2: check(g.service, g.component) }); } return programs.get(seed)!; };
  const mutations = MUTATIONS.map((m): Mutation => ({ name: m.name, file: "check/e4.ts", from: m.edits[0][0], to: m.edits[0][1], also: m.edits.slice(1) }));
  await eachMutant(mutations, (m, mutated) => {
    const mu = MUTATIONS.find((x) => x.name === m.name)!;
    const random = (gate: "G1" | "G3"): MutantGate => ({ programs: () => seeds, bad: (x) => { const { g, e2 } = program(x as number), { bad } = compareE4(g.service, g.component, e2, mutated, !g.copies); return bad?.gate === gate ? bad.why : null; } });
    const { ok, text } = foundBy(mu.name, mu.by, { G1: random("G1"), G3: random("G3"), directed: { programs: () => DIRECTED.map((d) => d.name), bad: (x) => {
      const d = DIRECTED.find((y) => y.name === x)!;
      let e4: E4Result;
      try { e4 = mutated(d.svc, d.comp, { engine: "bdd" }); } catch (e) { return (e as Error).message; }
      const why = directedOk(d, e4);
      if (why || e4.result !== "violation") return why;
      // what a counterexample says of its failure is what its replay says
      const r = runComponent(d.svc, d.comp, { trace: e4.steps });
      return r.result !== "violation" || r.code !== e4.code || !e4.detail.includes((r as { message?: string }).message ?? r.property ?? "") ? "its replay says something else" : null;
    } } }, process.argv.includes("--find"));
    line(ok, `${text} (${mu.what})`);
  }, true);
}

// recording a part of the seeds keeps the digests of the others
{
  const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
  const later: string[] = [];
  later[3] = "D";
  const refused = (() => { try { mergeSeeds(["a"], later); return false; } catch { return true; } })();
  line(same(mergeSeeds(["a", "b", "c"], ["A"]), ["A", "b", "c"]) && same(mergeSeeds(["a", "b", "c"], later), ["a", "b", "c", "D"]) && refused,
    "--record of a few seeds changes only their digests, and refuses to leave a seed without one");
  const holds = (seeds: string[]) => { try { return wholeRecord(seeds).length === seeds.length; } catch { return false; } };
  const seeds = golden().seeds, holed = seeds.slice();
  delete holed[RECORDED_SEEDS / 2];
  line(holds(seeds), `the recorded baseline covers seeds 1..${RECORDED_SEEDS} (${seeds.length})`);
  line(!holds(golden('{"seeds":[]}').seeds) && !holds(seeds.slice(0, RECORDED_SEEDS - 1)) && !holds(holed), "a baseline that is missing, short or with a hole is refused, not compared in part");
}

{ // a wrong detail on a counterexample with other steps than E2's, which the replay gives no message for
  let other = 0, missed = 0;
  for (let seed = 1; seed <= 120; seed++) {
    const g = generateInts(seed), e2 = check(g.service, g.component), e4 = check(g.service, g.component, { engine: "bdd" });
    if (e2.result !== "violation" || e4.result !== "violation" || e4.kind === "unreachable_goal" || e4.kind === "runtime_error" || JSON.stringify(e2.steps) === JSON.stringify(e4.steps)) continue;
    other++;
    const bad = (say: (d: string) => string) => compareE4(g.service, g.component, e2, (v, c, o) => { const r = check(v, c, o); return r.result === "violation" ? { ...r, detail: say(r.detail) } : r; }).bad;
    if (bad((d) => d) || !bad(() => "a failure") || !bad((d) => d.replace(/\w+/, "x")) || !bad((d) => `${d}x`)) missed++;
  }
  line(other >= 5 && missed === 0, `a wrong detail is found also where the engines give other steps (${other} programs, ${missed} missed)`);
}

// a result of both engines that says nothing of the program is no agreement
{
  const p = generateOpaque(1);
  const cut = compareE4(p.service, p.component, check(p.service, p.component, { maxStates: 1 }), (s, c, o) => check(s, c, { ...o, maxStates: 1 }));
  const broken = compareE4(p.service, "component", check(p.service, "component"));
  line(!!cut.bad && !!broken.bad, `two results inconclusive (${cut.bad?.why}), or two errors (${broken.bad?.why}), are not counted as agreement`);
}

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
