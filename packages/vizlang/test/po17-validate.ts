// PO17 M4 (docs/design/po17-proof.md, 3.1, G5 and Q8): the validator of the generated module. The gates G1 to G4
// (every program of the corpus and 300 seeds of each generator, every mutation of the generator, the lemma checks,
// rule coverage) are test/po17-gates.ts (M5); this test checks the validator itself:
//   - the corpus (the examples' components, the conformance cases, the exactness cases), the gate's own programs and
//     random programs of the six differential generators (test/po17-programs.ts; 25 seeds of each by default):
//     every one validated with no finding;
//   - mutations of the written text itself, each rejected;
//   - the parser of the subset against TypeScript's (Q8): the same tree, after erasure, on every module; and text
//     outside the subset refused;
//   - `viz gen` with a mutated generator (run from a copy of the sources): refused, exit 4, `gen.validation_failed`, no file.
//   tsx test/po17-validate.ts [--seeds N]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { generateTs } from "../src/gen/ts.js";
import { generate as genCommand } from "../src/check/oracle.js";
import { validateModule, findingsText } from "../src/gen/validate/index.js";
import { parseExpr, parseModule, parseStmt, SubsetError, type Node, type Stmt, type Top } from "../src/gen/validate/parse.js";
import { MUTATIONS, writeMutantSources } from "./po17-mutants.js";
import { eachMutant } from "./mutant.js";
import { corpusPrograms, gatePrograms, randomPrograms } from "./po17-programs.js";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkgDir, "../..");
const args = process.argv.slice(2);
const SEEDS = args.includes("--seeds") ? Number(args[args.indexOf("--seeds") + 1]) : 25;
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else { failures++; console.log(`  FAIL ${what}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-po17-validate-"));

// ---- the programs (test/po17-programs.ts)
const corpus = corpusPrograms(), own = gatePrograms(), random = randomPrograms(SEEDS).programs;

console.log("[every program validated with no finding (the gate G1, with all its seeds, is test/po17-gates.ts)]");
const rules = new Map<string, number>();
const t0 = performance.now();
let genMs = 0, valMs = 0, handlers = 0;
const modules: { name: string; code: string }[] = [];
for (const [group, ps] of [["corpus", corpus], ["own", own], ["random", random]] as const) {
  let ok = 0;
  for (const p of ps) {
    const g0 = performance.now();
    const code = generateTs(p.service, p.component);
    const g1 = performance.now();
    const r = validateModule(p.service, p.component, code);
    valMs += performance.now() - g1; genMs += g1 - g0;
    handlers += r.handlers;
    modules.push({ name: p.name, code });
    for (const [k, n] of r.rules) rules.set(k, (rules.get(k) ?? 0) + n);
    if (r.findings.length) console.log(`  ${p.name}:\n${findingsText(r.findings).replace(/^/gm, "    ")}`);
    else ok++;
  }
  line(ok === ps.length && ps.length > 0, `${group}: ${ok} of ${ps.length} programs with no finding`);
}
console.log(`  ${corpus.length + own.length + random.length} programs, ${handlers} handlers; ${rules.size} rules used, ${[...rules.values()].reduce((a, b) => a + b, 0)} times`);
console.log(`  time: generation ~${genMs.toFixed(0)} ms, validation ~${valMs.toFixed(0)} ms (~${(valMs / (corpus.length + own.length + random.length)).toFixed(2)} ms a program), total ~${(performance.now() - t0).toFixed(0)} ms`);
line(corpus.length >= 48, `the corpus has its programs (${corpus.length})`);

console.log("[mutations of the written module rejected (those of the generator are G2, test/po17-gates.ts)]");
const mutDir = path.join(tmp, "mutants");
fs.mkdirSync(mutDir);
// mutations of the written text itself
{
  const base = corpus.find((p) => p.name === "cases/every-form")!;
  const code = generateTs(base.service, base.component);
  const edits: [string, (s: string) => string][] = [
    ["a statement added to a handler", (s) => s.replace(`"led?Noted": (v, a, x) => {`, `"led?Noted": (v, a, x) => {\n      v["stock"] = checkAssign(T1, 0, "'stock'", "line 32");`)],
    ["a line changed", (s) => s.replace(`"'noted'", "line 32"`, `"'noted'", "line 33"`)],
    ["the runtime changed", (s) => s.replace(`from "vizlang/runtime"`, `from "vizlang/runtime2"`)],
    ["a helper renamed in the import", (s) => s.replace("checkAssign, checkSend", "checkAssign as checkSend2, checkSend")],
    ["a helper redeclared", (s) => s.replace("const T0: RType", "const checkAssign = (t: unknown, v: unknown) => v;\nconst T0: RType")],
    ["a type's data changed", (s) => s.replace(`const T1: RType = {"k":"int","lo":0,"hi":4};`, `const T1: RType = {"k":"int","lo":0,"hi":5};`)],
    ["the service changed", (s) => s.replace(`"queue":3`, `"queue":4`)],
    ["a handler written twice", (s) => s.replace(`    // on led?Noted`, `    "led?Noted": (v, a, x) => {\n    },\n    // on led?Noted`)],
    ["the version changed", (s) => s.replace(/export const version = "[^"]*";/, `export const version = "0.0.0";`)],
    ["a statement at the top level", (s) => s + "\nglobalThis.x = 1;\n"],
    ["a loose equality", (s) => s.replace(`((a[0]) === (a[1]))`, `((a[0]) == (a[1]))`)],
    ["a key of Object.prototype in the data", (s) => s.replace(`"name":"Shop"`, `"__proto__":{},"name":"Shop"`)],
    ["the handlers' parameters renamed", (s) => s.replace(`"led?Noted": (v, a, x) =>`, `"led?Noted": (v, a, y) =>`)],
    ["generated not the module's data", (s) => s.replace("{ version, service, component }", "{ version, component, service: component }")],
  ];
  for (const [what, edit] of edits) {
    const changed = edit(code);
    line(changed !== code && validateModule(base.service, base.component, changed).findings.length > 0, `text: ${what} rejected`);
  }
}

// R69: the module has the source's reads, each once, and no other. The module of a component with two reads is changed so
// that R69 alone fails; without the check of the validator that says so, it is accepted
{
  const base = corpus.find((p) => p.name === "examples/cart/component.viz")!, code = generateTs(base.service, base.component);
  const settled = /\n {4}\/\/ read Settled\n {4}"Settled": .*\n/.exec(code)![0];
  const none = corpus.find((p) => p.name === "cases/every-form")!, bare = generateTs(none.service, none.component);
  const cases: { what: string; p: typeof base; changed: string; mutant: [string, string] }[] = [
    { what: "a read written twice", p: base, changed: code.replace(settled, () => settled + settled.slice(1)), mutant: ["p.short || genReads.has(p.k) || !reads.has(p.k)", "p.short || !reads.has(p.k)"] },
    { what: "a read that the source does not have", p: base, changed: code.replace(settled, () => settled + settled.slice(1).replaceAll("Settled", "Other")), mutant: ["p.short || genReads.has(p.k) || !reads.has(p.k)", "p.short || genReads.has(p.k)"] },
    { what: "reads in the module of a component with none", p: none, changed: bare.replace(/\n {2}\},\n\};\n/, "\n  },\n  reads: {\n  },\n};\n"), mutant: ["if (rs && (rs.t !== \"obj\" || !reads.size)) fail(", "if (rs && rs.t !== \"obj\") fail("] },
    { what: "a read missing", p: base, changed: code.replace(settled, "\n"), mutant: ["if (!genReads.has(k)) fail(\"R69\", `@${k}`, null, \"the source's read is missing\");", "if (!genReads.has(k)) reads.delete(k);"] },
  ];
  for (const { what, p, changed, mutant } of cases) {
    const { findings } = validateModule(p.service, p.component, changed);
    line(changed !== code && changed !== bare && findings.length > 0 && findings.every((x) => x.rule === "R69"), `R69: ${what} is rejected by its own check (${JSON.stringify(findings)})`);
    const file = "gen/validate/index.ts" as const;
    await eachMutant([{ name: what, file, from: mutant[0], to: mutant[1] }], async (_m, _c, load) => { const mutated = ((await load(file)) as { validateModule: typeof validateModule }).validateModule; line(!mutated(p.service, p.component, changed).findings.length, `R69: without its check, ${what} is accepted`); }, true, false);
  }
}

console.log("[Q8: the parser of the subset agrees with TypeScript's]");
/** TypeScript's tree in the shape of parse.ts's, after erasure (parentheses, `as`, types dropped) */
function tsNode(n: ts.Node): Node {
  const ln = 0;
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) n = n.expression;
  if (ts.isNumericLiteral(n)) return { t: "num", v: Number(n.text), ln };
  if (ts.isStringLiteral(n)) return { t: "str", v: n.text, ln };
  if (n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword) return { t: "lit", v: n.kind === ts.SyntaxKind.TrueKeyword, ln };
  if (n.kind === ts.SyntaxKind.NullKeyword) return { t: "lit", v: null, ln };
  if (ts.isIdentifier(n)) return { t: "id", v: n.text, ln };
  if (ts.isNoSubstitutionTemplateLiteral(n)) return { t: "tmpl", parts: [n.text], subs: [], ln };
  if (ts.isTemplateExpression(n)) return { t: "tmpl", parts: [n.head.text, ...n.templateSpans.map((s) => s.literal.text)], subs: n.templateSpans.map((s) => tsNode(s.expression)), ln };
  if (ts.isPropertyAccessExpression(n)) return { t: "mem", o: tsNode(n.expression), p: n.name.text, ln };
  if (ts.isElementAccessExpression(n)) return { t: "idx", o: tsNode(n.expression), i: tsNode(n.argumentExpression), ln };
  if (ts.isCallExpression(n)) return { t: "call", f: tsNode(n.expression), args: n.arguments.map(tsNode), ln };
  if (ts.isPrefixUnaryExpression(n) && (n.operator === ts.SyntaxKind.ExclamationToken || n.operator === ts.SyntaxKind.MinusToken)) return { t: "un", op: n.operator === ts.SyntaxKind.ExclamationToken ? "!" : "-", e: tsNode(n.operand), ln };
  if (ts.isBinaryExpression(n)) return { t: "bin", op: n.operatorToken.getText(), l: tsNode(n.left), r: tsNode(n.right), ln };
  if (ts.isObjectLiteralExpression(n)) {
    return { t: "obj", props: n.properties.map((p) => {
      if (ts.isShorthandPropertyAssignment(p)) return { k: p.name.text, v: { t: "id", v: p.name.text, ln } as Node, short: true };
      if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return { k: p.name.text, v: tsNode(p.initializer), short: false };
      throw new Error(`a property ${ts.SyntaxKind[p.kind]}`);
    }), ln };
  }
  if (ts.isArrayLiteralExpression(n)) return { t: "arr", els: n.elements.map(tsNode), ln };
  if (ts.isArrowFunction(n)) return { t: "arrow", params: n.parameters.map((p) => (p.name as ts.Identifier).text), body: ts.isBlock(n.body) ? n.body.statements.map(tsStmt) : tsNode(n.body), ln };
  throw new Error(`a node ${ts.SyntaxKind[n.kind]}`);
}
function tsStmt(s: ts.Statement): Stmt {
  const ln = 0;
  if (ts.isBlock(s)) return { t: "block", body: s.statements.map(tsStmt), ln };
  if (ts.isIfStatement(s)) return { t: "if", c: tsNode(s.expression), then: tsStmt(s.thenStatement), else: s.elseStatement ? tsStmt(s.elseStatement) : null, ln };
  if (ts.isForOfStatement(s)) return { t: "forof", x: { t: "id", v: ((s.initializer as ts.VariableDeclarationList).declarations[0].name as ts.Identifier).text, ln }, of: tsNode(s.expression), body: tsStmt(s.statement), ln };
  if (ts.isVariableStatement(s)) return { t: "decl", kind: s.declarationList.flags & ts.NodeFlags.Const ? "const" : "let", decls: s.declarationList.declarations.map((d) => ({ x: { t: "id", v: (d.name as ts.Identifier).text, ln } as Node, init: tsNode(d.initializer!) })), ln };
  if (ts.isContinueStatement(s)) return { t: "continue", ln };
  if (ts.isReturnStatement(s)) return { t: "return", e: tsNode(s.expression!), ln };
  if (ts.isExpressionStatement(s)) {
    const e = s.expression;
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) return { t: "set", target: tsNode(e.left), e: tsNode(e.right), ln };
    if (ts.isPostfixUnaryExpression(e) && e.operator === ts.SyntaxKind.PlusPlusToken) return { t: "incr", target: tsNode(e.operand), ln };
    return { t: "expr", e: tsNode(e), ln };
  }
  throw new Error(`a statement ${ts.SyntaxKind[s.kind]}`);
}
function tsTop(code: string): Top[] {
  const f = ts.createSourceFile("m.ts", code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  if ((f as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length) throw new Error("TypeScript does not parse it");
  return f.statements.map((s): Top => {
    const ln = 0;
    if (ts.isImportDeclaration(s)) {
      const els = (s.importClause!.namedBindings as ts.NamedImports).elements;
      return { t: "import", from: (s.moduleSpecifier as ts.StringLiteral).text, names: els.map((e) => ({ name: e.name.text, type: e.isTypeOnly })), ln };
    }
    if (ts.isVariableStatement(s)) {
      const d = s.declarationList.declarations[0];
      return { t: "const", name: (d.name as ts.Identifier).text, exported: !!s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword), init: tsNode(d.initializer!), ln };
    }
    if (ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) return { t: "type", name: s.name.text, ln };
    throw new Error(`a top-level ${ts.SyntaxKind[s.kind]}`);
  });
}
/** equal trees, lines aside */
const sameTree = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameTree(x, b[i]));
  if (a !== null && typeof a === "object") {
    if (b === null || typeof b !== "object") return false;
    const ka = Object.keys(a).filter((k) => k !== "ln"), kb = Object.keys(b).filter((k) => k !== "ln");
    return ka.length === kb.length && ka.every((k) => sameTree((a as never)[k], (b as never)[k]));
  }
  return Object.is(a, b);
};
{
  let agree = 0;
  for (const m of modules) {
    let mine: Top[] | string, theirs: Top[] | string;
    try { mine = parseModule(m.code); } catch (e) { mine = `refused: ${(e as Error).message}`; }
    try { theirs = tsTop(m.code); } catch (e) { theirs = `refused: ${(e as Error).message}`; }
    if (typeof mine !== "string" && typeof theirs !== "string" && sameTree(mine, theirs)) agree++;
    else console.log(`  ${m.name}: ${typeof mine === "string" ? mine : typeof theirs === "string" ? theirs : "the trees differ"}`);
  }
  line(agree === modules.length, `the same tree on ${agree} of ${modules.length} modules`);
  // the parser's precedence and erasure against TypeScript's on expressions the generator does not write
  const probes = ["a + b * c - d", "a - (b - c)", "!a && b || c", "a < b === c > d", "a + b as number", "a < b as boolean", "(a as any)[0].b(c, [d, e])", "-a * -b", "() => ({ a: 1 }) as Record<string, any>", "x.f(`p${a}q${b.c}r`)"];
  for (const p of probes) {
    const f = ts.createSourceFile("e.ts", `(${p});`, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    const t = tsNode((f.statements[0] as ts.ExpressionStatement).expression);
    line(sameTree(parseExpr(p), t), `the same tree for ${p}`);
  }
  for (const p of ["{ const k = a; if (k) k[\"f\"] = null; }", "for (const l0_x of c) { n++; continue; }", "if (a) { } else b = c;"]) {
    const f = ts.createSourceFile("s.ts", p, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    line(sameTree(parseStmt(p), tsStmt(f.statements[0])), `the same tree for ${p}`);
  }
}
{
  // text outside the subset is refused, never read as something else
  const outside = ["a == b", "a != b", "a / b", "a % b", "a ? b : c", "a?.b", "new A()", "typeof a", "a, b", "'a'", "0x10", "1_000", ".5", "01", "a++", "x => x", "function () {}", "async () => a", "`a\\n`", "a += 1", "a = b", "delete a.b", "void a", "a in b", "a instanceof b", "eval(a)", "undefined", "this", "\"\\x41\"", "\"a\nb\"", "\"\u2028\"", "{ ...a }", "[...a]", "a!", "<T>a", "a satisfies b", "/a/", "{ get a() { return 1; } }", "{ [a]: 1 }", "{ a() {} }", "(a, a) => a", "(a)\n=> a"];
  for (const s of outside) {
    let refused = false;
    try { parseExpr(s); } catch (e) { refused = e instanceof SubsetError; }
    line(refused, `refused: ${JSON.stringify(s)}`);
  }
  for (const s of ["var a = 1;", "while (a) {}", "for (let x of a) {}", "for (const x in a) {}", "a = b, c;", "try {} catch {}", "throw a;", "label: a;", "if (a) b", "return;", "debugger;", "let a;", "return\na;", "n\n++;"]) {
    let refused = false;
    try { parseStmt(s); } catch (e) { refused = e instanceof SubsetError; }
    line(refused, `refused: ${JSON.stringify(s)}`);
  }
  // a restricted production in a whole module: a line end after `return` makes JavaScript return nothing, so a
  // generator that wrote it would be refused, not matched as the aggregate's value (R28/R29)
  {
    const p = corpus.find((x) => x.name === "cases/collections")!;
    const code = generateTs(p.service, p.component);
    const broken = code.replace(/return (sumOf\(terms\)|any|every|n);/, (_m, v: string) => `return\n${v};`);
    const v = validateModule(p.service, p.component, broken);
    line(broken !== code && v.findings.some((f) => f.rule === "subset" && /after 'return'/.test(f.message)),
      `a line end after 'return' in a module is refused (${v.findings.length ? findingsText(v.findings).split("\n")[0] : "accepted"})`);
  }
  for (const s of ["export default 1;", "import x from \"m\";", "import * as m from \"m\";", "import { a as b } from \"m\";", "export { a };", "function f() {}", "class A {}", "a();", "export const a = 1", "/* open"]) {
    let refused = false;
    try { parseModule(s); } catch (e) { refused = e instanceof SubsetError; }
    line(refused, `refused at the top level: ${JSON.stringify(s)}`);
  }
}

console.log("[G5: viz gen refuses a module the validator rejects]");
{
  // the library: a mutated generator's module is refused, with the findings
  const p = corpus.find((x) => x.name === "cases/every-form")!;
  const ok = genCommand(p.svc, p.comp);
  line(ok.result === "generated", "the module of every-form is generated");
  const svcFile = path.join(tmp, "service.viz"), compFile = path.join(tmp, "component.viz"), out = path.join(tmp, "out.ts");
  fs.writeFileSync(svcFile, p.svc);
  fs.writeFileSync(compFile, p.comp);
  // tsx through node (on Windows .bin/tsx is a .cmd shim); a mutant runs from a copy of the sources
  const tsx = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const cli = (mutant: string | undefined, extra: string[]) => spawnSync(process.execPath, [tsx, mutant ?? path.join(pkgDir, "src", "cli.ts"), "gen", ...extra, svcFile, compFile],
    { encoding: "utf8" });
  const mutant = writeMutantSources(mutDir, MUTATIONS.find((x) => x.name === "where-off-by-one")!);
  const good = cli(undefined, ["--out", out]);
  line(good.status === 0 && fs.existsSync(out), `without a mutant, viz gen writes the module (exit ${good.status}${good.stderr ? `, ${good.stderr.slice(0, 200)}` : ""})`);
  fs.rmSync(out, { force: true });
  const bad = cli(mutant, ["--out", out]);
  let j: Record<string, unknown> = {};
  try { j = JSON.parse(bad.stdout); } catch { /* checked below */ }
  const fs0 = (j.findings as { rule: string; handler: string; line: number; message: string }[] | undefined) ?? [];
  line(bad.status === 4, `with a mutant, viz gen exits 4 (got ${bad.status})`);
  line(j.result === "refused" && j.code === "gen.validation_failed" && typeof j.message === "string" && typeof j.version === "string", `the result is refused with gen.validation_failed (${bad.stdout.slice(0, 200)})`);
  line(fs0.length > 0 && fs0.every((f) => typeof f.rule === "string" && typeof f.message === "string" && "handler" in f && "line" in f) && fs0[0].rule === "R46", `the findings name the rule, the handler and the line (${JSON.stringify(fs0[0])})`);
  line(!fs.existsSync(out), "nothing is written to --out");
  const badStdout = cli(mutant, []);
  line(badStdout.status === 4 && !badStdout.stdout.includes("export const component"), "without --out, the module is not printed");
  const text = cli(mutant, ["--text"]);
  line(text.status === 4 && text.stdout.startsWith("refused [gen.validation_failed]"), `--text prints the refusal (${text.stdout.split("\n")[0]})`);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\npo17-validate: ${passes} passed, ${failures} failed`);
process.exitCode = failures ? 1 : 0;
