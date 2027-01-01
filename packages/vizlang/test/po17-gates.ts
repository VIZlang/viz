// PO17, milestone M5: the gates G1 to G4 of docs/design/po17-proof.md (section 5), run by `npm test`, so by
// `npm run check`, `npm run check:parallel` and CI.
//   G1 every program validated with no finding: the corpus (the examples' components, the conformance cases, the
//      exactness cases), the gate's own programs (test/po17-programs.ts) and the random programs of the six
//      differential generators, seeds 1 to 300 of each. A program the validator rejects fails the gate; so does a seed
//      whose program does not load: none is skipped.
//   G2 every mutation of the generator (test/po17-mutants.ts) rejected by a program of G1 (the gate's own programs
//      included, which are G4's); each is printed with the rules it targets and the program and finding that reject
//      it. The list must hold the 22 of 3.4, M2's fixes reverted (A to F), and a mutation for every rule R1 to R69.
//   G3 the lemma checks (test/po17-lemmas.ts) on a copy of the sources, and the three fixes of #43, each reverted in a
//      copy of the sources, each failing its check; every helper the rules mark as shared is the interpreter's own
//      function object in the runtime.
//   G4 rule coverage: every rule R1 to R69, and every branch of a side condition or of a bound (R30 to R33) that the
//      validator counts, used by at least one program of G1. The uncovered ones are printed and fail the gate, as
//      does a branch the validator counts that the gate does not list.
//
//   tsx test/po17-gates.ts [--seeds N]     (N: the seeds of each generator, 300 by default; the gate is 300)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { generateTs } from "../src/gen/ts.js";
import { HELPERS, findingsText, validateModule } from "../src/gen/validate/index.js";
import * as impl from "../src/check/impl.js";
import * as rt from "../src/runtime/index.js";
import { FOUND, MUTATIONS, writeMutant } from "./po17-mutants.js";
import { corpusPrograms, gatePrograms, randomPrograms, type Program } from "./po17-programs.js";

const t0 = performance.now();
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkgDir, "../..");
const args = process.argv.slice(2);
for (const a of args) if (a.startsWith("--") && a !== "--seeds") throw new Error(`po17-gates: unknown option '${a}'`);
const SEEDS = args.includes("--seeds") ? Number(args[args.indexOf("--seeds") + 1]) : 300;
if (!Number.isSafeInteger(SEEDS) || SEEDS < 1) throw new Error("po17-gates: --seeds takes a whole number above 0");
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else { failures++; console.log(`  FAIL ${what}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-po17-gates-"));
const ms = (t: number) => `~${(performance.now() - t).toFixed(0)} ms`;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_x, i) => a + i);

// ---------------------------------------------------------------- G3's runs, started first: they take the longest
/** The sources reverted for G3 (po17-proof.md 3.4 and section 2): the file under src, the text, its replacement, and
 *  the checks of test/po17-lemmas.ts that must fail. */
interface Revert { name: string; edits: [string, string, string][]; fails: string[] }
const CALL_CHECK = "          for (const x of a) if (typeof x === \"bigint\") throw new RuntimeErr(`argument of '${name}' = ${x} is beyond the exact integers`, undefined, { code: \"runtime.beyond_exact\" });\n";
const ARG_CHECK = "          if (typeof x === \"bigint\") throw new RuntimeErr(`argument of '${name}' = ${x} is beyond the exact integers`, undefined, { code: \"runtime.beyond_exact\" });\n";
const REVERTS: Revert[] = [
  { name: "none (the sources as they are)", edits: [], fails: [] },
  { name: "#43 (1): checkAssign without ordered", fails: ["assign.ordered"],
    edits: [["runtime/index.ts", `(t.k === "opaque" || t.k === "date" || t.k === "ordered") && (v === null`, `(t.k === "opaque" || t.k === "date") && (v === null`]] },
  { name: "#43 (2): componentImpl's call without the bigint check", fails: ["call.helper"],
    edits: [["runtime/index.ts", CALL_CHECK, ""]] },
  { name: "#43 (2) as M2 moved it: call and x.arg without the bigint check", fails: ["call.beyond", "call.order"],
    edits: [["runtime/index.ts", CALL_CHECK, ""], ["runtime/index.ts", ARG_CHECK, ""]] },
  { name: "#43 (3): the interpreter's `in` for a variable", fails: ["id.enum.toString", "id.enum.constructor", "id.enum.__defineGetter__"],
    edits: [["check/impl.ts", "if (Object.prototype.hasOwnProperty.call(st, e.name)) return st[e.name] as Value;", "if (e.name in st) return st[e.name] as Value;"]] },
];
const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
/** test/po17-lemmas.ts run on a copy of the sources with the revert applied: its exit code and output */
function lemmasOn(rv: Revert, i: number): Promise<{ code: number | null; out: string; error?: string }> {
  const dir = path.join(tmp, `lemmas-${i}`);
  try {
    fs.mkdirSync(path.join(dir, "test"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
    fs.cpSync(path.join(pkgDir, "src"), path.join(dir, "src"), { recursive: true });
    fs.copyFileSync(path.join(pkgDir, "test", "po17-lemmas.ts"), path.join(dir, "test", "po17-lemmas.ts"));
    for (const [file, from, to] of rv.edits) {
      const p = path.join(dir, "src", file), src = fs.readFileSync(p, "utf8");
      const n = src.split(from).length - 1;
      if (n !== 1) return Promise.resolve({ code: null, out: "", error: `the text to revert occurs ${n} times in src/${file}` });
      fs.writeFileSync(p, src.replace(from, () => to));
    }
  } catch (e) { return Promise.resolve({ code: null, out: "", error: (e as Error).message }); }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [tsx, path.join(dir, "test", "po17-lemmas.ts")], { cwd: dir });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("error", (e) => resolve({ code: null, out, error: e.message }));
    child.on("close", (code) => resolve({ code, out }));
  });
}
const t3 = performance.now();
const lemmaRuns = REVERTS.map(lemmasOn);

// ---------------------------------------------------------------- G1
console.log(`[G1: every program validated with no finding (the random programs: seeds 1 to ${SEEDS} of each generator)]`);
const corpus = corpusPrograms(), own = gatePrograms();
const random = randomPrograms(SEEDS);
const groups: [string, Program[]][] = [["corpus", corpus], ["own", own], ["random", random.programs]];
/** for G4: each rule or branch the validator counted, with the groups of the programs that used it, and which of
 *  the gate's own programs did */
const used = new Map<string, { groups: Set<string>; own: string[] }>();
const t1 = performance.now();
let handlers = 0, genMs = 0, valMs = 0;
for (const [group, ps] of groups) {
  let ok = 0;
  for (const p of ps) {
    const a = performance.now();
    const code = generateTs(p.service, p.component);
    const b = performance.now();
    const r = validateModule(p.service, p.component, code);
    genMs += b - a; valMs += performance.now() - b;
    handlers += r.handlers;
    for (const k of r.rules.keys()) {
      const u = used.get(k) ?? { groups: new Set<string>(), own: [] };
      u.groups.add(group);
      if (group === "own") u.own.push(p.name);
      used.set(k, u);
    }
    if (r.findings.length) console.log(`  ${p.name}:\n${findingsText(r.findings).replace(/^/gm, "    ")}`);
    else ok++;
  }
  line(ok === ps.length && ps.length > 0, `${group}: ${ok} of ${ps.length} programs with no finding`);
}
line(random.programs.length === SEEDS * 6 && random.skipped.length === 0, `every seed gives a program (${random.programs.length} of ${SEEDS * 6}${random.skipped.length ? `; not loaded: ${random.skipped.slice(0, 5).join(", ")}` : ""})`);
line(corpus.length >= 48, `the corpus has its programs (${corpus.length})`);
const all = groups.flatMap(([, ps]) => ps);
console.log(`  ${all.length} programs (${corpus.length} corpus, ${own.length} own, ${random.programs.length} random), ${handlers} handlers; generation ~${genMs.toFixed(0)} ms, validation ~${valMs.toFixed(0)} ms, ${ms(t1)} with the loading`);

// ---------------------------------------------------------------- G2
console.log("[G2: every mutation of the generator rejected by the program of G1 or G4 that it names]");
const t2 = performance.now();
const mutDir = path.join(tmp, "mutants");
fs.mkdirSync(mutDir);
const isOwn = new Set(own.map((p) => p.name)), isCorpus = new Set(corpus.map((p) => p.name));
let killed = 0;
const by = { corpus: 0, own: 0, random: 0 };
for (const mu of MUTATIONS) {
  const { generateTs: gen } = await import(pathToFileURL(writeMutant(mutDir, mu)).href) as { generateTs: typeof generateTs };
  let at: Program | undefined, finding = "";
  const [name, begins] = FOUND[mu.name] ?? ["none", "none"], p = all.find((x) => x.name === name);
  if (p) {
    const r = validateModule(p.service, p.component, gen(p.service, p.component));
    if (r.findings.length) finding = findingsText(r.findings.slice(0, 1));
    if (/^[\w.]+/.exec(finding)?.[0] === begins) at = p;
  }
  line(at !== undefined, `${mu.name} [${mu.rules.join(" ")}] (${mu.what}) rejected on ${name} by ${begins}: ${p ? finding || "no finding" : "no such program"}`);
  if (!at) continue;
  killed++;
  const where = isCorpus.has(at.name) ? "corpus" : isOwn.has(at.name) ? "own" : "random";
  by[where]++;
  console.log(`  ${mu.rules.join(" ").padEnd(10)} ${mu.name.padEnd(22)} on ${at.name}: ${finding.length > 110 ? `${finding.slice(0, 110)}…` : finding}`);
}
console.log(`  ${killed} of ${MUTATIONS.length} rejected: ${by.corpus} by a program of the corpus, ${by.own} by one of the gates', ${by.random} by a random one; ${ms(t2)}`);
{
  // what the list must hold (G2)
  const groupOf = (g: string) => MUTATIONS.filter((m) => m.group === g);
  line(groupOf("3.4").length === 22, `the 22 mutations of 3.4 (${groupOf("3.4").length})`);
  const m2 = groupOf("M2").map((m) => m.name);
  const fixes = ["a", "b", "c", "d", "e", "f"].filter((x) => !m2.some((n) => n.startsWith(`m2-${x}-`)));
  line(fixes.length === 0, `each fix of M2 reverted, A to F${fixes.length ? ` (missing: ${fixes.join(", ")})` : ""}`);
  const targeted = new Set(MUTATIONS.flatMap((m) => m.rules));
  const untargeted = range(1, 69).map((i) => `R${i}`).filter((r) => !targeted.has(r));
  line(untargeted.length === 0, `every rule of 4.1 targeted by a mutation${untargeted.length ? ` (not: ${untargeted.join(", ")})` : ""}`);
  const names = new Set(MUTATIONS.map((m) => m.name));
  line(names.size === MUTATIONS.length, "every mutation has its own name");
}

// ---------------------------------------------------------------- G4
console.log("[G4: every rule and every branch of a side condition or a bound used by a program of G1]");
{
  /** the branches the validator counts (src/gen/validate/index.ts, `use`), by rule; a rule not listed is counted
   *  under its own name only */
  const BRANCHES: Record<string, string[]> = {
    R6: ["local", "param", "key", "inst", "var", "enum"],
    R9: ["plain", "exact", "sc.node", "sc.operand"],
    R10: ["plain", "exact", "sc.node", "sc.operand"],
    R11: ["plain", "exact", "sc.node", "sc.operand", "sc.negzero"],
    R14: ["plain", "exact", "sc.node"],
    R24: ["arg.other", "arg.stored", "arg.safe", "arg.big"],
    R25: ["key"],
    R30: ["literal", "name", "loop"],
    R31: ["field", "size", "count", "sum"],
    R32: ["neg", "abs", "min", "max", "round_div"],
    R33: ["+", "-", "*", "/", "%"],
    R38: ["name", "field"],
    R39: ["now"],
    R41: ["now"],
    R45: ["shift", "ref", "offset.literal", "offset.stored"],
    R47: ["none", "store", "copy", "now"],
    R48: ["none", "store", "copy"],
    R51: ["field"],
    R58: ["now"],
    R61: ["after", "now"],
  };
  const want = [...range(1, 69).map((i) => `R${i}`), ...Object.entries(BRANCHES).flatMap(([r, bs]) => bs.map((b) => `${r}.${b}`))];
  const usedRules = new Set([...used.keys()].map((k) => k.split(".")[0]));
  const uncovered = want.filter((w) => (/^R[0-9]+$/.test(w) ? !usedRules.has(w) : !used.has(w)));
  const known = new Set(want);
  const unknown = [...used.keys()].filter((k) => !known.has(k));
  for (const u of uncovered) console.log(`  uncovered: ${u}`);
  line(uncovered.length === 0, `every rule and branch used: ${want.length - uncovered.length} of ${want.length} (${range(1, 69).length} rules, ${want.length - 69} branches)`);
  line(unknown.length === 0, `every branch the validator counts is listed by the gate${unknown.length ? ` (not: ${unknown.join(", ")})` : ""}`);
  // what only the gate's own programs reach (the reason they exist, 3.4)
  const viaOwn = [...used].filter(([, u]) => u.groups.size === 1 && u.groups.has("own")).map(([k, u]) => `${k} (${u.own.join(", ")})`);
  console.log(`  reached only by the gate's own programs: ${viaOwn.length ? viaOwn.sort().join("; ") : "none"}`);
}

// ---------------------------------------------------------------- G3
console.log("[G3: the lemma checks, #43's fixes reverted, the shared helpers]");
{
  const runs = await Promise.all(lemmaRuns);
  REVERTS.forEach((rv, i) => {
    const r = runs[i];
    const failed = [...r.out.matchAll(/^FAIL (.+?) \(/gm)].map((x) => x[1]);
    const summary = /po17 lemmas: .*/.exec(r.out)?.[0] ?? (r.error ?? r.out.slice(-300));
    if (!rv.fails.length) {
      const ok = r.code === 0 && failed.length === 0;
      line(ok, `the lemma checks pass on a copy of the sources (${summary})`);
      if (ok) console.log(`  the sources as they are: ${summary}`);
      return;
    }
    const missing = rv.fails.filter((f) => !failed.includes(f));
    const what = `reverted ${rv.name}: fails ${failed.length ? failed.join(", ") : "no check"}`;
    line(r.code === 1 && missing.length === 0, `${what}${missing.length ? `; expected ${missing.join(", ")} to fail` : ""}`);
    if (r.code === 1 && !missing.length) console.log(`  ${what}`);
  });
  console.log(`  ${REVERTS.length} runs of test/po17-lemmas.ts on copies of the sources, in parallel: ${ms(t3)}`);

  // every helper a module may import (the validator's list, V4) is the interpreter's own function, re-exported by
  // the runtime, except the step's bound checks of an assignment and a send, which are the runtime's (R46, R49)
  const RUNTIME_ONLY = new Set(["checkAssign", "checkSend"]);
  const before = passes;
  const r = rt as unknown as Record<string, unknown>, i = impl as unknown as Record<string, unknown>;
  for (const h of [...HELPERS].sort()) {
    if (RUNTIME_ONLY.has(h)) line(typeof r[h] === "function" && i[h] === undefined, `${h} is the runtime's own (not the interpreter's)`);
    else line(typeof r[h] === "function" && r[h] === i[h], `${h} is the interpreter's function in the runtime`);
  }
  // the runtime's methods that call a shared helper of the interpreter not re-exported (R59 dateTimer, R61 armAt):
  // imported from the interpreter, under their own names, and bound nowhere else in the runtime
  const file = path.join(pkgDir, "src", "runtime", "index.ts");
  const sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  for (const h of ["dateTimer", "armAt"]) {
    let imported = false, bound = 0;
    const visit = (n: ts.Node) => {
      if (ts.isImportDeclaration(n) && (n.moduleSpecifier as ts.StringLiteral).text === "../check/impl.js") {
        const nb = n.importClause?.namedBindings;
        if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) if (el.name.text === h && !el.propertyName && !el.isTypeOnly) imported = true;
      }
      if ((ts.isImportSpecifier(n) || ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isClassDeclaration(n))
        && n.name && ts.isIdentifier(n.name) && n.name.text === h) bound++;
      ts.forEachChild(n, visit);
    };
    visit(sf);
    line(imported && bound === 1 && typeof i[h] === "function", `${h} is the interpreter's function in the runtime (imported once, bound nowhere else)`);
  }
  console.log(`  the shared helpers: ${passes - before} of ${HELPERS.size + 2} checks pass (${HELPERS.size - RUNTIME_ONLY.size} re-exported, ${RUNTIME_ONLY.size} the runtime's own, dateTimer and armAt imported)`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\npo17-gates: ${passes} passed, ${failures} failed; ${ms(t0)}`);
process.exitCode = failures ? 1 : 0;
