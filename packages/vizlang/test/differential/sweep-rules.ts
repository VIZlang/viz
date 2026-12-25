// The sweep of the second writing of the rules (docs/design/item9-proof.md, 11.1): is a wrong step function seen by
// frontend-rules.ts? Not in npm test: it takes minutes. It writes one copy of src/run/step.ts that has every mutant of a
// fixed set of operators, each behind a switch, and runs the searches of the reference, held to the rules, on the programs
// of run-timed.ts --frontend that reach its place, one mutant at a time, until a rule (or a crash) stops one.
//
//   tsx packages/vizlang/test/differential/sweep-rules.ts [--count N] [--part K/N] [--only TEXT] [--skip FILE] [--states N] [--unreached] [--verbose]
// (--only: the mutants with TEXT in their name; --skip: not those that FILE names, one on each line; two processes take
// --part 1/2 and --part 2/2)
//
// The operators: a statement is left out (`gone`); a condition, or a part of one, is always or never so (`true`,
// `false`); a comparison takes or loses its equal case; + and - are exchanged; a number is one more or one less; a result,
// an outcome, a kind of violation or a direction is another one of its kind; a result has a field less, or one of another
// kind of result; its events are gone, an event has a field that no event has; an error has another code, place, read or arguments; an action that is not possible is a step. A
// place no program reaches is counted, and its mutants are not run ("not reached": also a condition that has one value in
// every program, so that its mutant is the source); nor are those of COPIES, the functions that copy a
// state or freeze it, which test/share.ts and test/clone.ts compare with a plain copy (the rules hold only that no step
// changes its state; 11.1 has the reason of each).
//
// A mutant that nothing stops is listed as one of two. "a gap": on some program its search is another one (another list of
// actions, another answer on a state, or another step), and no rule says so. "no effect": every search is the same, step
// by step, so the mutant is equivalent to the source on these programs. A name in ACCEPTED (sweep-accepted.ts) has its
// reason there: a proof that it is equivalent for every program that the rules read, or what is not held. The run fails on
// a mutant that is not in it, on a name of it that is caught now, on one that no program reaches, on a proof whose mutant
// has another search on some program (unless the reason is that only names differ: `renames`), when no mutant is run, and
// when the numbers of 11.1 are not those of the run.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import type { Inspect, referenceTimed as Reference } from "./regions.js";
import type { rulesOf as Rules } from "./frontend-rules.js";
import type { PROGRAMS as Programs, generateFrontend as Generate } from "./generate-frontend.js";
import { ACCEPTED } from "./sweep-accepted.js";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const count = Number(opt("--count") ?? 95), maxStates = Number(opt("--states") ?? 1_000), verbose = args.includes("--verbose"), only = opt("--only");
const skip = new Set(opt("--skip") ? fs.readFileSync(opt("--skip")!, "utf8").split(/\r?\n/) : []);
const [part, parts] = (opt("--part") ?? "1/1").split("/").map(Number);
if (![count, maxStates, part, parts].every((n) => Number.isInteger(n) && n >= 1) || part > parts) { console.log("the sweep FAILED: a count or a part it cannot take"); process.exit(1); }
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// ---------------------------------------------------------------- the mutants
interface Mutant { name: string; line: number }
const mutants: Mutant[] = [];
/** another of its kind, for the words of a step's result */
const OTHER: Record<string, string> = {
  received: "ignored", ignored: "received", discarded: "received", rejected: "refused", refused: "rejected", replayed: "received",
  runtime_error: "missing_handler", missing_handler: "runtime_error", property: "runtime_error", obligation: "deadlock", deadlock: "obligation",
  send_outside_protocol: "queue_full", queue_full: "too_many_conversations", too_many_conversations: "send_outside_protocol", ok: "disabled", violation: "ok", "!": "?", "?": "!", "~": "!", "@": "?",
};
const COPIES = new Set(["copyJson", "zeroed", "queue", "queues", "keysAre", "conv", "convAny", "share", "shareAny", "sameCopy", "prims", "monitors", "shareHooks", "deepFreeze", "freezeLeaves"]);
const WORDS = new Set(["k", "kind", "outcome", "dir"]);
/** The text of the step function with every mutant in it: `vizMutant(i)` is so when the mutant i is the one that runs;
 *  `vizTest(i, j, x)` is x, or true for the mutant i, or false for j; `vizSwap(i, x, y)` is x, or y for the mutant i */
function schemata(text: string): string {
  const file = ts.createSourceFile("step.ts", text, ts.ScriptTarget.ESNext, true), K = ts.SyntaxKind;
  let where = "";
  const seen = new Map<string, number>();
  const mutant = (node: ts.Node, what: string): string => {
    const short = node.getText(file).replace(/\s+/g, " "), base = `${where}: ${short.length > 90 ? `${short.slice(0, 87)}...` : short} -> ${what}`, n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    mutants.push({ name: n > 1 ? `${base} (${n})` : base, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
    return `vizMutant(${mutants.length - 1})`;
  };
  const LESS: Partial<Record<ts.SyntaxKind, string>> = { [K.LessThanToken]: "<=", [K.LessThanEqualsToken]: "<", [K.GreaterThanToken]: ">=", [K.GreaterThanEqualsToken]: ">" };
  const EQUAL = new Set([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken]);
  const isTest = (n: ts.Node): boolean => ts.isParenthesizedExpression(n) ? isTest(n.expression) : ts.isPrefixUnaryExpression(n) ? n.operator === K.ExclamationToken
    : ts.isBinaryExpression(n) && (EQUAL.has(n.operatorToken.kind) || n.operatorToken.kind in LESS || n.operatorToken.kind === K.AmpersandAmpersandToken || n.operatorToken.kind === K.BarBarToken);
  /** the source text of a node, each of its children written by `emit` */
  const inner = (node: ts.Node): string => {
    let out = "", at = node.getStart(file);
    node.forEachChild((c) => {
      if (c.getStart(file) < at) return; // a decorator or a comment
      out += text.slice(at, c.getStart(file)) + emit(c);
      at = c.end;
    });
    return out + text.slice(at, node.end);
  };
  const test = (n: ts.Expression, ways: ("true" | "false")[]): string => {
    const of = (w: "true" | "false") => (ways.includes(w) ? (mutant(n, w), mutants.length - 1) : -1);
    return `vizTest(${of("true")}, ${of("false")}, ${inside(n)})`;
  };
  /** an expression whose own mutants are made, when it is a test that its parent did not take */
  const inside = (n: ts.Node): string => {
    if (ts.isParenthesizedExpression(n)) return `(${inside(n.expression)})`;
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (op === K.AmpersandAmpersandToken) return `(${test(n.left, ["true"])} && ${test(n.right, ["true"])})`;
      if (op === K.BarBarToken) return `(${test(n.left, ["false"])} || ${test(n.right, ["false"])})`;
      const l = emit(n.left), r = emit(n.right), sign = n.operatorToken.getText(file);
      const swap = (to: string) => { mutant(n, to); return `((l, r) => vizSwap(${mutants.length - 1}, l ${sign} r, l ${to} r))(${l}, ${r})`; };
      if (op in LESS) return swap(LESS[op]!);
      const string = [n.left, n.right].some((x) => ts.isStringLiteral(x) || ts.isTemplateExpression(x) || /Dir\(|msg$/.test(x.getText(file)));
      if ((op === K.PlusToken || op === K.MinusToken) && !string) return swap(op === K.PlusToken ? "-" : "+");
      return `${l} ${sign} ${r}`;
    }
    return inner(n);
  };
  const emit = (node: ts.Node): string => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node) || ts.isTypeParameterDeclaration(node)) return node.getText(file);
    if (ts.isThrowStatement(node)) return node.getText(file); // what cannot be: its condition has its mutants
    const was = where;
    if (ts.isVariableDeclaration(node) && node.parent.parent.parent === file) { where = node.name.getText(file); if (COPIES.has(where)) { where = was; return node.getText(file); } }
    if ((ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name) where = node.name.getText(file);
    if (ts.isConstructorDeclaration(node)) where = "constructor";
    if (ts.isClassDeclaration(node)) where = node.name!.text;
    try {
      if (ts.isExpressionStatement(node) || ts.isContinueStatement(node) || ts.isBreakStatement(node) && !ts.isCaseClause(node.parent) || (ts.isReturnStatement(node) && !node.expression)) {
        if (ts.isExpressionStatement(node) && node.expression.getText(file).startsWith("super(")) return node.getText(file);
        return `{ if (!${mutant(node, "gone")}) { ${inner(node)} } }`;
      }
      if (ts.isReturnStatement(node) && node.expression && ts.isObjectLiteralExpression(node.expression) && /^\{ k: "disabled"/.test(node.expression.getText(file))) return `return ${mutant(node, "a step")} ? { k: "ok", state: n, events: [] } : ${inner(node.expression)};`;
      if (ts.isIfStatement(node)) return `if (${test(node.expression, ["true", "false"])}) ${emit(node.thenStatement)}${node.elseStatement ? ` else ${emit(node.elseStatement)}` : ""}`;
      if (ts.isConditionalExpression(node)) return `(${test(node.condition, ["true", "false"])} ? ${emit(node.whenTrue)} : ${emit(node.whenFalse)})`;
      if (ts.isWhileStatement(node)) return `while (${test(node.expression, ["true", "false"])}) ${emit(node.statement)}`;
      if (ts.isForStatement(node)) return `for (${node.initializer ? emit(node.initializer) : ""}; ${node.condition ? test(node.condition, ["true", "false"]) : ""}; ${node.incrementor ? emit(node.incrementor) : ""}) ${emit(node.statement)}`;
      if (ts.isBinaryExpression(node) || ts.isParenthesizedExpression(node) || ts.isPrefixUnaryExpression(node)) return isTest(node) ? test(node as ts.Expression, ["true", "false"]) : inside(node);
      if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.initializer) && WORDS.has(node.name.getText(file)) && OTHER[node.initializer.text]) return `${node.name.getText(file)}: (${mutant(node, `"${OTHER[node.initializer.text]}"`)} ? "${OTHER[node.initializer.text]}" : ${node.initializer.getText(file)})`;
      if (ts.isNumericLiteral(node) && !ts.isPropertyAssignment(node.parent) || ts.isNumericLiteral(node) && ts.isPropertyAssignment(node.parent) && node.parent.initializer === node) {
        const n = Number(node.text);
        return `(${mutant(node.parent, `${node.text} is ${n + 1}`)} ? ${n + 1} : ${n >= 1 ? `${mutant(node.parent, `${node.text} is ${n - 1}`)} ? ${n - 1} : ` : ""}${node.text})`;
      }
      if (node.kind === K.TrueKeyword || node.kind === K.FalseKeyword) { const to = node.kind === K.TrueKeyword ? "false" : "true"; return `(${mutant(node.parent, `${node.getText(file)} is ${to}`)} ? ${to} : ${node.getText(file)})`; }
      if (ts.isObjectLiteralExpression(node)) {
        // the fields of a result: one that it has is left out, and one of another kind of result is there
        const has = (f: string) => node.properties.find((x) => x.name?.getText(file) === f), word = (f: string) => { const x = has(f); return x && ts.isPropertyAssignment(x) && ts.isStringLiteral(x.initializer) ? x.initializer.text : ""; };
        const bad = word("k") === "violation" || (where.startsWith("check") && !!has("kind")), good = word("k") === "ok" && !!has("events");
        const changes = (bad || good ? Object.entries(bad ? { property: '"p"', attempted: '{ port: "", dir: "!", msg: "", values: [] }', message: "", calls: "" } : { outcome: '"received"', calls: "" }) : []).flatMap(([f, value]) => (has(f) ? [`if (${mutant(node, `no ${f}`)}) delete o.${f};`] : value ? [`if (${mutant(node, `with ${f}`)}) o.${f} = ${value};`] : []));
        // ... also those that come with another object (an error's), and the events: each when the result has it
        if ((bad || good) && has("events") && !/^events: \[\]$/.test(has("events")!.getText(file))) changes.push(`if (o.events.length && ${mutant(node, "events is []")}) o.events = [];`);
        if (bad && node.properties.some((x) => ts.isSpreadAssignment(x))) for (const f of ["where", "code", "values", ...(/readError/.test(node.getText(file)) ? ["read", "args"] : [])]) if (!has(f)) {
          changes.push(`if (o.${f} !== undefined && ${mutant(node, `no ${f}`)}) delete o.${f};`);
          if (f !== "values") changes.push(`if (o.${f} !== undefined && ${mutant(node, `another ${f}`)}) o.${f} = ${f === "args" ? "[...o.args, 0]" : f === "code" ? '"stop.no_action"' : '"x"'};`);
        }
        // an event with a field that no event has
        if (["port", "dir", "msg", "values"].every(has)) changes.push(`if (${mutant(node, "with late")}) o.late = 1;`);
        if (changes.length) return `((o) => { ${changes.join(" ")} return o; })(${inner(node)})`;
      }
      return inner(node);
    } finally { where = was; }
  };
  return emit(file) + "\n";
}

// ---------------------------------------------------------------- the runs
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-sweep-"));
let bad = 0;
const t0 = Date.now();
try {
  for (const d of ["src", "tz", "std", path.join("test", "differential")]) fs.cpSync(path.join(pkgDir, d), path.join(tmp, d), { recursive: true });
  fs.copyFileSync(path.join(pkgDir, "package.json"), path.join(tmp, "package.json"));
  const step = path.join(tmp, "src", "run", "step.ts");
  const text = schemata(fs.readFileSync(step, "utf8").replace(/\r\n/g, "\n"));
  fs.writeFileSync(step, `// @ts-nocheck\n${text}`);
  const run = { on: -1, hit: new Uint8Array(mutants.length), n: 0, most: Infinity };
  // a mutant may loop for ever, or open choices without end: it is stopped at ten times what the source asks
  const asked = () => { if (++run.n > run.most) throw new Error("the search does not end"); };
  Object.assign(globalThis, {
    vizMutant: (i: number) => { run.hit[i] = 1; asked(); return run.on === i; },
    // a mutant that gives the value the source has changes nothing here: it is reached when it gives another one
    vizTest: (i: number, j: number, x: unknown) => { asked(); const other = x ? j : i; if (other >= 0) { run.hit[other] = 1; if (run.on === other) return !x; } return x; },
    vizSwap: (i: number, x: unknown, y: unknown) => { asked(); if (x !== y) { run.hit[i] = 1; if (run.on === i) return y; } return x; },
  });
  const at = (f: string) => import(pathToFileURL(path.join(tmp, "test", "differential", f)).href);
  const { referenceTimed } = await at("regions.ts") as { referenceTimed: typeof Reference }, { rulesOf, BACKEND_RANDOM } = await at("frontend-rules.ts") as { rulesOf: typeof Rules; BACKEND_RANDOM: string[] };
  const { PROGRAMS, generateFrontend } = await at("generate-frontend.ts") as { PROGRAMS: typeof Programs; generateFrontend: typeof Generate };
  Error.stackTraceLimit = 0;
  const programs = [...PROGRAMS.map((p) => ({ ...p })), ...Array.from({ length: count }, (_, k) => ({ what: `seed ${k + 1}`, ...generateFrontend(k + 1) }))];
  /** one search with the rules: why it stopped, or "", and with `print` a print of all that the step function said; with
   *  "names", each thing said is printed beside the state it is of, and the identities and opaque values of the two are
   *  numbered as they come, so that two prints are equal when only these names differ */
  const search = (p: { service: string; component: string }, print: boolean | "names", cells?: Set<string>): { why: string; print: string } => {
    const h = crypto.createHash("sha1");
    const say = (...x: unknown[]) => {
      if (!print) return;
      const names = new Map<string, number>(), text = JSON.stringify(x);
      h.update(print === true ? text : text.replace(/"id":\d+|#\d+/g, (n) => { if (!names.has(n)) names.set(n, names.size); return `${n[0]}${names.get(n)}`; }));
    };
    const of = (s: unknown) => (print === "names" ? [s] : []);
    const inspect: Inspect = (service, first, domain, component, impl) => {
      const rules = rulesOf(p.service, service, first, domain, component, impl, cells);
      say(first);
      return {
        named: (types) => { say(types); return rules.named(types); },
        checked: (s, said) => { say(...of(s), said); return rules.checked(s, said); },
        bounds: (s, i, a) => { say(...of(s), i.map((x) => [x.h, x.b]), a); return rules.bounds(s, i, a); },
        listed: (s, as) => { say(...of(s), as); return rules.listed(s, as); },
        overdue: (s, w, said) => { say(...of(s), said); return rules.overdue(s, w, said); },
        stepped: (s, a, r, t) => {
          say(...of(s), ...of(a), r);
          return rules.stepped(s, a, r, t);
        },
      };
    };
    run.n = 0;
    try {
      const r = referenceTimed(p.service, p.component, { maxStates, inspect });
      say(r);
      if (r.result === "error") throw new Error(r.message);
      if (r.result !== "proved") say(referenceTimed(p.service, p.component, { maxStates: 10 * maxStates, inspect, narrow: { width: 12, depth: 8 }, target: { kind: "none" } }));
    } catch (e) { return { why: (e as Error).message || String(e), print: "" }; }
    return { why: "", print: h.digest("hex") };
  };
  /** the print of a program up to its names, without a mutant: made when a mutant that only renames asks for it */
  const named = new Map<number, string>();
  const cells = new Set<string>();
  const reach = programs.map((p, k) => {
    run.hit.fill(0);
    run.most = Infinity;
    const { why, print } = search(p, true, k < PROGRAMS.length ? undefined : cells);
    if (why) throw new Error(`${p.what}: ${why}`);
    return { print, hit: run.hit.slice(), n: run.n };
  });
  // the shortest searches first: most mutants are seen in the first one that reaches them
  const cost = programs.map((p) => { const t = performance.now(); search(p, false); return performance.now() - t; });
  const order = programs.map((_, k) => k).sort((x, y) => cost[x] - cost[y]);
  const reached = mutants.map((_, i) => i).filter((i) => reach.some((r) => r.hit[i]));
  const mine = reached.filter((i, k) => k % parts === part - 1 && (only === undefined || mutants[i].name.includes(only)) && !skip.has(mutants[i].name));
  console.log(`${mutants.length} mutants, ${reached.length} in a place that ${programs.length} programs reach (one pass ~${(cost.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} s); ${mine.length} are run here`);
  if (args.includes("--unreached")) for (const [i, m] of mutants.entries()) if (!reach.some((r) => r.hit[i])) console.log(`  not reached ${m.line} ${m.name}`);
  // 11.1 of the design gives the numbers of a run with no options: each one is counted here
  if (count === 95 && maxStates === 1_000) {
    const listed = (kind: "proof" | "open") => ACCEPTED.reduce((n, x) => n + (kind in x ? x.names.length : 0), 0);
    const says = `As of this version it makes ${mutants.length} mutants, and ${reached.length} are in a place that a program reaches: all are caught but ${listed("proof")} that have a proof and ${listed("open")} that are not held.`;
    if (!fs.readFileSync(path.join(pkgDir, "..", "..", "docs", "design", "item9-proof.md"), "utf8").replace(/\s+/g, " ").includes(says)) { bad++; console.log(`  11.1 of docs/design/item9-proof.md does not say: ${says}`); }
  }
  // (the random programs alone, with these budgets, have the faults on the way to a backend)
  const missed = count >= 95 ? BACKEND_RANDOM.filter((c) => !cells.has(c)) : [];
  if (missed.length) { bad++; console.log(`  no random program has these faults on a backend's port: ${missed.join("; ")}`); }
  const tally = { rule: 0, crash: 0, gap: 0, none: 0, proof: 0, open: 0 };
  const reasons = new Map(ACCEPTED.flatMap((x) => x.names.map((n) => [n, "proof" in x ? { kind: "proof" as const, why: x.proof, renames: x.renames } : { kind: "open" as const, why: x.open }] as const)));
  // a name of the list that is no mutant, or whose place no program reaches, has no reason to be there
  if (part === 1) for (const n of reasons.keys()) if (!reached.some((i) => mutants[i].name === n)) { bad++; console.log(`  IN THE LIST, and not run: ${n}`); }
  if (!mine.length) { bad++; console.log("  no mutant is run: nothing here says that one is caught"); }
  for (const i of mine) {
    const { name, line } = mutants[i], known = reasons.get(name), renames = known?.kind === "proof" && known.renames, seeds = order.filter((k) => reach[k].hit[i]);
    run.on = i;
    let why = "", by = "", differs = "";
    for (const k of seeds) {
      run.most = 10 * reach[k].n + 100_000;
      const r = search(programs[k], !differs && (renames ? "names" : true));
      if (r.why) { why = r.why; by = programs[k].what; break; }
      if (differs) continue;
      if (renames && !named.has(k)) { run.on = -1; named.set(k, search(programs[k], "names").print); run.on = i; }
      if (r.print !== (renames ? named.get(k) : reach[k].print)) differs = programs[k].what;
    }
    run.on = -1;
    if (why) {
      tally[why.includes("a rule of the design is broken") ? "rule" : "crash"]++;
      if (verbose) console.log(`  caught ${line} ${name} | ${by}: ${why.slice(0, 160)}`);
      if (reasons.has(name)) { bad++; console.log(`  CAUGHT NOW, and still in the list: ${name}`); }
      continue;
    }
    // a proof says that the search is the same one (`renames`: up to the names in it): it is false when a program's is another
    if (known?.kind === "proof" && differs) { bad++; console.log(`  THE PROOF IS FALSE: ${name}: another search on ${differs}, and the list says: ${known.why}`); }
    tally[known ? known.kind : differs ? "gap" : "none"]++;
    if (known) { if (verbose) console.log(`  known ${line} ${name} | ${known.kind}: ${known.why}`); continue; }
    bad++;
    console.log(`  ${differs ? "A GAP" : "NO EFFECT"} ${line} ${name}${differs ? ` | ${differs}` : ` (${seeds.length} programs)`}`);
  }
  console.log(`caught by a rule: ${tally.rule}; by a crash of the search: ${tally.crash}; in the list, with a proof: ${tally.proof}, as not held: ${tally.open}; a gap: ${tally.gap}; no effect: ${tally.none} (~${((Date.now() - t0) / 60_000).toFixed(1)} min)`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(bad ? `the sweep FAILED: ${bad} line(s) above, of a mutant with no rule and no reason, a list that is not right, or a number of 11.1` : "the sweep PASSED: every mutant that is run is caught, or in the list with its reason");
process.exit(bad ? 1 : 0);
