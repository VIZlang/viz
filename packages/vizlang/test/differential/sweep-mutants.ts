// The mutants of src/run/step.ts, for the two sweeps: sweep-rules.ts (the rules of the reference's step, docs/design/item9-proof.md,
// 11.1) and sweep-broker.ts (the rules of a broker, docs/design/f9-redelivery-proof.md, section 8). One copy of the step function has every
// mutant of a fixed set of operators, each behind a switch.
//
// The operators: a statement is left out (`gone`); a condition, or a part of one, is always or never so (`true`,
// `false`); a comparison takes or loses its equal case; + and - are exchanged; a number is one more or one less; a result,
// an outcome, a kind of violation or a direction is another one of its kind; a result has a field less, or one of another
// kind of result; its events are gone, an event has a field that no event has; an error has another code, place, read or arguments; an action that is not possible is a step.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import v8 from "node:v8";
import vm from "node:vm";
import ts from "typescript";

export interface Mutant { name: string; line: number }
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
export function schemata(text: string): { text: string; mutants: Mutant[] } {
  const mutants: Mutant[] = [];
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
  return { text: emit(file) + "\n", mutants };
}

/** `on`: the mutant that runs; `hit`: those that were reached; `n`, `most`: what was asked, and the limit of it. `inside`: a step is made now; `one`, `end`: what it has asked, and the limit of that; `long`: the most
 *  that a step asked since `long` was 0; `calls`, `endCalls`, `longCalls`: the same of the calls that one step took; `endless`: the step that passed `end` */
export interface Run { on: number; hit: Uint8Array; n: number; most: number; inside: boolean; one: number; end: number; long: number; calls: number; endCalls: number; longCalls: number; endless: string }
/** What the searches ask of the step function from outside */
export const METHODS = ["initial", "enabled", "step", "checkState", "toCome", "lastEnd", "invariants", "alarms", "armedEntries", "ended", "outOfWindow", "readsOver", "mayOpen", "usedKey", "allowed", "cap", "max"] as const;
/** Counts what each step asks: a step is one call from outside. An answer that asks for more (`need_watch`, `need_order`, `need_test`) is no end of it: the caller makes the same action of the same state again, with more, so these calls are one step */
export function counted(proto: object, run: Run): void {
  const p = proto as Record<string, (...a: unknown[]) => unknown>;
  let depth = 0, open: unknown = null; // (the state of a step that asked for more)
  for (const m of METHODS) {
    const f = p[m];
    p[m] = function (this: unknown, ...a: unknown[]) {
      if (depth) return f.apply(this, a);
      if (open === null || m !== "step" || a[0] !== open) { run.one = 0; run.calls = 0; }
      run.calls++;
      open = null; depth++; run.inside = true;
      try {
        const r = f.apply(this, a);
        if (run.one > run.end || run.calls > run.endCalls) { run.one = Infinity; throw new Error("one step does not end"); } // (a mutant may take the error for one of its own)
        if (m === "step" && String((r as { k?: string }).k).startsWith("need_")) open = a[0];
        return r;
      } catch (e) {
        if (run.one > run.end) run.endless ||= `${m}${m === "step" ? ` ${JSON.stringify(a[1]).slice(0, 80)}` : ""}`;
        throw e;
      } finally { run.long = Math.max(run.long, run.one); run.longCalls = Math.max(run.longCalls, run.calls); run.inside = false; depth--; }
    };
  }
}
/** The limit of one step, for a mutant that ran past the limit of asks: this many times the most that a step of the source asks (or the calls that it takes) on any program of the sweep. Past it
 *  the step does not end, and that is a verdict, not a limit of the search: a search of any size has it. (The loops of `step.ts` that do so come back to where they were, or have
 *  no last value: the limit only says when to stop the count) */
export const TIMES = 100;

/** A copy of the package's sources and of `dirs`, with every mutant in its step function. `run.on`: the mutant that runs (-1: none);
 *  `run.hit`: those whose place was reached since it was filled with 0; a mutant that asks more than `run.most` is stopped. */
export function workshop(dirs: string[]): { mutants: Mutant[]; run: Run; at(file: string): Promise<unknown>; close(): void } {
  const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-sweep-")), close = () => fs.rmSync(tmp, { recursive: true, force: true });
  try {
    for (const d of ["src", "tz", "std", ...dirs]) fs.cpSync(path.join(pkgDir, d), path.join(tmp, d), { recursive: true });
    fs.copyFileSync(path.join(pkgDir, "package.json"), path.join(tmp, "package.json"));
    const step = path.join(tmp, "src", "run", "step.ts"), { text, mutants } = schemata(fs.readFileSync(step, "utf8").replace(/\r\n/g, "\n"));
    fs.writeFileSync(step, `// @ts-nocheck\n${text}`);
    const run: Run = { on: -1, hit: new Uint8Array(mutants.length), n: 0, most: Infinity, inside: false, one: 0, end: Infinity, long: 0, calls: 0, endCalls: Infinity, longCalls: 0, endless: "" };
    // a mutant may loop for ever, or open choices without end: it is stopped at ten times what the source asks; and before a list that grows fills the heap,
    // which would end the process and the mutants after it. Both count as the limit (`run.n > run.most`). (What nothing holds any more does not count: else the list
    // of one mutant, not collected yet, would stop the next one too, and that one would pass for caught)
    // (a number, and not a part of what the machine gives: the same mutant is stopped at the same place on each)
    const full = 2_400 * 2 ** 20;
    if (v8.getHeapStatistics().heap_size_limit < 4_000 * 2 ** 20) throw new Error("the heap is too small for the sweep: NODE_OPTIONS=--max-old-space-size=4144");
    const used = () => v8.getHeapStatistics().used_heap_size;
    v8.setFlagsFromString("--expose-gc");
    const collect = vm.runInNewContext("gc") as () => void;
    const asked = () => {
      if (run.on >= 0 && (run.n & 1023) === 0 && used() > full) { collect(); if (used() > full) run.n = Infinity; }
      if (run.inside && ++run.one > run.end) throw new Error("one step does not end");
      if (++run.n > run.most) throw new Error("the search does not end");
    };
    Object.assign(globalThis, {
      vizMutant: (i: number) => { run.hit[i] = 1; asked(); return run.on === i; },
      // a mutant that gives the value the source has changes nothing here: it is reached when it gives another one
      vizTest: (i: number, j: number, x: unknown) => { asked(); const other = x ? j : i; if (other >= 0) { run.hit[other] = 1; if (run.on === other) return !x; } return x; },
      vizSwap: (i: number, x: unknown, y: unknown) => { asked(); if (x !== y) { run.hit[i] = 1; if (run.on === i) return y; } return x; },
    });
    return { mutants, run, at: (f) => import(pathToFileURL(path.join(tmp, ...f.split("/"))).href), close };
  } catch (e) { close(); throw e; }
}
