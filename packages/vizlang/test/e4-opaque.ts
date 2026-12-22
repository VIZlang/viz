// Engine E4 on opaque values (item 5 of 0.2, milestone M1; docs/design/item5-proof.md, PO7): the corpus, directed
// programs, and the mutations of section 9 that belong to opaque values, each of which must fail a gate. The random
// programs of gate G1 are run by test/differential/run-e4.ts --opaque; here they are what the mutations are tried on.
//   tsx test/e4-opaque.ts [--record]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check, runComponent } from "../src/check/oracle.js";
import { compareE4, showResult, type E4Result } from "./differential/compare-e4.js";
import { digestOf, golden, mergeSeeds, record } from "./differential/e4-golden.js";
import { generate } from "./differential/generate.js";
import { generateOpaque } from "./differential/generate-opaque.js";
import { corpusPrograms, gatePrograms } from "./po17-programs.js";

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const refusal = (r: E4Result) => (r.result === "error" ? r.errors.map((e) => e.message).join(" | ") : "");
const actions = (r: E4Result) => (r.result === "violation" ? r.steps.map((s) => s.action) : []);

console.log("[the corpus: the examples, the conformance and exactness cases, the gate programs of PO17]");
{
  const corpus = [...corpusPrograms(), ...gatePrograms()];
  const old = golden().corpus;
  // the programs with opaque values that E4 takes since M1, with E4's verdict; a program added to the corpus is added here
  const NEW: Record<string, string> = {
    "examples/room-booking/component-fixed.viz": "proved",
    "examples/room-booking/component.viz": "violation property/no_room_first in 3 steps",
    "cases/every-form": "violation send_outside_protocol in 9 steps",
    "exactness/opaque-third-value": "violation property/no_error in 9 steps",
  };
  const digests: Record<string, string> = {};
  let same = 0, taken = 0;
  for (const p of corpus) {
    const r = check(p.svc, p.comp, { engine: "bdd" });
    const key = digestOf([p.svc, p.comp]);
    if (!(p.name in NEW)) digests[key] = digestOf(r);
    if (old[key] !== undefined && !process.argv.includes("--record")) {
      if (old[key] === digestOf(r)) same++; else line(false, `${p.name}: E4's output is not the one of before item 5 (G4)`);
    }
    if (r.result === "error") { if (p.name in NEW) line(false, `${p.name}: refused: ${refusal(r)}`); continue; }
    taken++;
    const e2 = check(p.svc, p.comp);
    const c = compareE4(p.svc, p.comp, e2);
    const isNew = p.component.vars.some((v) => v.type.k === "opaque") || p.service.ports.some((x) => [...x.contract.messages.values()].some((m) => m.fields.some((f) => f.type.k === "opaque")));
    const sizes = `E4 ${"states" in r ? r.states : "-"}, E2 ${"states" in e2 ? e2.states : "-"} states`;
    line(!c.bad && isNew === (p.name in NEW) && (!isNew || showResult(r) === NEW[p.name]), `${p.name}${isNew ? " (refused before item 5)" : ""}: ${showResult(r)}, as E2; ${sizes}${c.bad ? `: ${c.bad.why} (${c.bad.gate})` : ""}`);
  }
  if (process.argv.includes("--record")) record({ corpus: digests });
  else line(same >= 45 && Object.keys(old).every((k) => k in digests), `every recorded program is in the corpus, and ${same} programs of the corpus, taken or refused, with the output of before item 5, byte for byte (G4)`);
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
const DIRECTED: { name: string; svc: string; comp: string; want: string; puts?: string[] }[] = [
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
  { name: "a stored value that arrives again, with an integer of range 10^9 beside it", svc: front("x: T, n: Big", "", "type Big = int[0..1000000000]"),
    comp: impl("var a: T\n  var m: Big = 0", "x, n", "if a == x and m + n == 1234567890 { send cli!Err } else { a = x  m = n  send cli!Ok }"), want: "violation property/safe in 6 steps" },
];
/** the values of each Put of a counterexample, as written */
const puts = (r: E4Result) => actions(r).flatMap((a) => { const m = /sends Put\((.*)\)$/.exec(a); return m ? [m[1]] : []; });
const directedOk = (d: (typeof DIRECTED)[number], e4: E4Result): string | null => {
  if (showResult(e4) !== d.want) return `E4 ${showResult(e4)}, expected ${d.want}`;
  if (d.puts && JSON.stringify(puts(e4)) !== JSON.stringify(d.puts)) return `E4 sends ${JSON.stringify(puts(e4))}`;
  return null;
};
const WIDE = "with an integer of range 10^9";
console.log("[directed programs]");
for (const d of DIRECTED) {
  // E2 would list 10^9 values: that program is compared with its replay only
  const e2 = d.name.includes(WIDE) ? null : check(d.svc, d.comp);
  const e4 = check(d.svc, d.comp, { engine: "bdd" });
  const c = e2 ? compareE4(d.svc, d.comp, e2).bad?.why : (() => { const r = runComponent(d.svc, d.comp, { trace: (e4 as { steps: unknown[] }).steps }); return r.result === "violation" && JSON.stringify(r.steps) === JSON.stringify((e4 as { steps: unknown[] }).steps) ? undefined : "viz run does not reproduce it"; })();
  const why = c ?? directedOk(d, e4);
  line(!why, `${d.name}: ${showResult(e4)}${puts(e4).length ? `, ${puts(e4).map((x) => `(${x})`).join(" ")}` : ""}${why ? `: ${why}` : ""}`);
}

console.log("[the programs still outside E4]");
{
  const dur = check("type T = opaque\ntype G = duration { 3d, 7d }\ncontract Front {\n  message Put(x: T, g: G)\n  queue 1\n  protocol { initial I  I ? Put -> I }\n}\nservice S { provides cli: Front }\n", "component C for S { on cli?Put(x, g) { } }", { engine: "bdd" });
  line(/outside engine E4 in 0\.1: it has opaque values and values of a duration type/.test(refusal(dur)), `an opaque value beside a duration (milestone M2): ${refusal(dur)}`);
  const date = check("type T = opaque\ntype Day = date 1d in @2027-01-01 .. @2027-01-31 zone +00:00\ncontract Front {\n  message Put(x: T, d: Day)\n  queue 1\n  protocol { initial I  I ? Put -> I }\n}\nservice S { provides cli: Front }\n", "component C for S { on cli?Put(x, d) { } }", { engine: "bdd" });
  line(/it uses forms of 0\.1 \(keys, time/.test(refusal(date)), `an opaque value beside a date (milestone M2): ${refusal(date)}`);
}

// ---------------------------------------------------------------------------------------------------------------
// The mutations: a copy of src/ with one edit of check/e4.ts, whose verdicts are compared with E2's (the unmodified
// checker's). Each must fail the gates named: G1 (the verdicts, the levels, the replay), G3 (the count bound) on the
// random programs, or a directed program.
interface Mutation { name: string; what: string; edits: [string, string][]; gates: ("G1" | "G3" | "directed")[] }
const MUTATIONS: Mutation[] = [
  { name: "renaming-skipped", what: "the canonical renaming skipped", gates: ["G1", "G3"],
    edits: [["canon(places.opaque.length ? places.rename(s).state : s)", "canon(s)"], ["const c = canon(places.map(places.rename(s).state, ", "const c = canon(places.map(s, "]] },
  { name: "fresh-among-present", what: "the fresh value taken among the present ones", gates: ["G1", "directed"],
    edits: [["        values[k] = `#${++known[c]}`;", "        known[c]++; values[k] = `#${Math.max(1, known[c] - 1)}`;"]] },
  { name: "one-fresh-per-message", what: "one fresh value per message instead of one per field", gates: ["G1", "directed"],
    edits: [["        values[k] = `#${++known[c]}`;", "        if (known[c] > present[c]) return;\n        values[k] = `#${++known[c]}`;"]] },
  { name: "not-equal-as-equal", what: "!= on opaque values decided as ==", gates: ["G1", "directed"],
    edits: [["return e.op === \"==\" ? l === r : l !== r;", "return l === r;"]] },
  { name: "monitor-dropped", what: "a monitor's bound value dropped from the traversal", gates: ["G1", "directed"],
    edits: [["return ts ? (m as Value[]).map((x, k) => (ts[k] ? f(ts[k]!, x) : x)) : m; });", "return m; });"]] },
  { name: "last-dropped", what: "a client's last message dropped from the traversal (a resend carries it)", gates: ["G1"],
    edits: [["const last = s.last.map((m, i) => m && msg(i, m));", "const last = s.last;"]] },
  { name: "types-shared", what: "the fresh values of one type counted among those of another", gates: ["directed"],
    edits: [["        const c = places.opaque.indexOf(t.name);\n        for (let j", "        const c = 0;\n        for (let j"]] },
  { name: "trace-name-reused", what: "a new value of the counterexample given a name used before in it", gates: ["directed"],
    edits: [["      names.saw(now.map((m) => [...m.keys()]));\n", ""]] },
  { name: "none-refused", what: "none assigned to an opaque variable raises the error of sending it", gates: ["G1", "directed"],
    edits: [["st[s.name] = t.k === \"opaque\" && (v === null || v === undefined) ? null : this.checked(", "st[s.name] = this.checked("]] },
];
console.log("[the mutations of section 9 on opaque values]");
{
  const SEEDS = 300;
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
  const e4File = path.join("check", "e4.ts");
  const programs = Array.from({ length: SEEDS }, (_, i) => generateOpaque(i + 1)).map((g) => ({ g, e2: check(g.service, g.component) }));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-e4-opaque-"));
  try {
    for (const mu of MUTATIONS) {
      const dir = path.join(tmp, mu.name);
      fs.cpSync(src, dir, { recursive: true });
      let text = fs.readFileSync(path.join(dir, e4File), "utf8").replace(/\r\n/g, "\n");
      for (const [from, to] of mu.edits) {
        const n = text.split(from).length - 1;
        if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${e4File}`);
        text = text.replace(from, () => to);
      }
      fs.writeFileSync(path.join(dir, e4File), text);
      const m = (await import(pathToFileURL(path.join(dir, "check", "oracle.ts")).href)) as { check: typeof check };
      const caught = { G1: 0, G3: 0, directed: 0 };
      for (const { g, e2 } of programs) {
        const c = compareE4(g.service, g.component, e2, m.check, !g.copies);
        if (c.bad) caught[c.bad.gate]++;
      }
      for (const d of DIRECTED) {
        let e4: E4Result;
        try { e4 = m.check(d.svc, d.comp, { engine: "bdd" }); } catch { caught.directed++; continue; }
        if (directedOk(d, e4)) caught.directed++;
      }
      line(mu.gates.every((x) => caught[x] > 0), `${mu.name} (${mu.what}): fails G1 on ${caught.G1} and G3 on ${caught.G3} of ${SEEDS} programs, and ${caught.directed} of ${DIRECTED.length} directed ones (must fail: ${mu.gates.join(", ")})`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// recording a part of the seeds keeps the digests of the others
{
  const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
  const later: string[] = [];
  later[3] = "D";
  const refused = (() => { try { mergeSeeds(["a"], later); return false; } catch { return true; } })();
  line(same(mergeSeeds(["a", "b", "c"], ["A"]), ["A", "b", "c"]) && same(mergeSeeds(["a", "b", "c"], later), ["a", "b", "c", "D"]) && refused,
    "--record of a few seeds changes only their digests, and refuses to leave a seed without one");
  line(golden().seeds.length === 1000, `the recorded baseline covers seeds 1..1000 (${golden().seeds.length})`);
}

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
