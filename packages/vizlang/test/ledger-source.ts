// Two rules on the source of the broker's ledger (docs/design/f9-redelivery-proof.md 9.4, docs/design/item2-proof.md 4.8), read from it with its types: a part of test/broker-units.ts.
// A run shows one place where a rule is broken, and only if it goes there; each of these looks at every place there is, also at one that is written later.
import path from "node:path";
import ts from "typescript";

/** The records that the ledger of an instance holds. Its maps keep what is written to them (src/runtime/undo.ts), and the numbers of the ledger itself are copied whole: a field of a record is kept by `saved` alone */
const RECORDS = new Set(["Kept", "Over", "Answered", "Placed"]);
/** Writes to a record that no step before this one left, so nothing of it is to be put back: the function, what it writes, and why it is new */
const NEW: [fn: string, write: string, why: string][] = [
  ["ledgerMoves", "L.kept.get(qk)!.now", "the line before put the record there"],
  ["apply", "kept.first", "the delivery is `new` or `again`, and `ledgerMoves` made a record of its own for either"],
  ["upTo", "kept.upto", "the same: `apply` calls it for these two alone"],
  ["answersInStep", "kept.own", "the same: the step took the delivery, and with a `dup`, where it may be a copy, nothing is written"],
  ["answersInStep", "kept.on", "as `own`"],
  ["arrives", "gone.inferred", "`givesUp` made the record of the end, and calls this after it"],
  ["settles", "a.h", "only an answer that settles as `unknown` has it, which `verdict` kept as it wrote it: no answer settles again after that (`settleIn`)"],
];
/** Whatever takes a loss off the port's budgets, or calls what does */
const SPENDERS = new Set(["spends", "loses", "losesSends", "losesBehind", "tellLate", "refused", "nackRefused", "nacksLeft", "nackAfter"]);

/** What `src`, a folder of the sources, breaks of the two, or null; `runs`: the places that were looked at */
export function ledgerSource(src: string): { bad: string | null; runs: number } {
  const file = path.join(src, "runtime", "index.ts").replace(/\\/g, "/");
  const program = ts.createProgram([file], { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, strict: true, noEmit: true, skipLibCheck: true, types: [] });
  const sf = program.getSourceFile(file)!, types = program.getTypeChecker(), wrong: string[] = [], met = new Set<number>();
  let runs = 0;
  const bare = (n: ts.Expression): ts.Expression => (ts.isNonNullExpression(n) || ts.isParenthesizedExpression(n) || ts.isAsExpression(n) ? bare(n.expression) : n);
  const called = (n: ts.Node): string | undefined => (!ts.isCallExpression(n) ? undefined : ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) && n.expression.expression.kind === ts.SyntaxKind.ThisKeyword ? n.expression.name.text : undefined);
  const where = (n: ts.Node) => `runtime/index.ts:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const within = (n: ts.Node): string => { for (let x: ts.Node | undefined = n; x; x = x.parent) { if (ts.isMethodDeclaration(x) || ts.isFunctionDeclaration(x)) return x.name?.getText() ?? ""; } return ""; };
  const all = (n: ts.Node, f: (x: ts.Node) => void): void => { f(n); ts.forEachChild(n, (x) => { all(x, f); }); };

  // ---- each field of a record is kept before it is written
  /** whether `n` calls `saved(name)` whatever comes: not in a branch, in a loop or in a function of its own */
  const keeps = (n: ts.Node, name: string): boolean => {
    if (ts.isCallExpression(n) && called(n) === "saved" && bare(n.arguments[0]).getText() === name) return true;
    if (ts.isFunctionLike(n)) return false;
    if (ts.isIfStatement(n) || ts.isWhileStatement(n)) return keeps(n.expression, name);
    if (ts.isForStatement(n)) return !!n.initializer && keeps(n.initializer, name);
    if (ts.isForOfStatement(n) || ts.isForInStatement(n)) return keeps(n.expression, name);
    if (ts.isConditionalExpression(n)) return keeps(n.condition, name);
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind)) return keeps(n.left, name);
    return ts.forEachChild(n, (x) => keeps(x, name) || undefined) ?? false;
  };
  const isKept = (at: ts.Node, x: ts.Expression): boolean => {
    if (called(x) === "saved") return true;
    if (!ts.isIdentifier(x)) return false;
    const its = types.getSymbolAtLocation(x)?.valueDeclaration, from = its && ts.isVariableDeclaration(its) && its.initializer ? bare(its.initializer) : undefined;
    // (one that is made here is new, and one that is taken by `saved` is kept)
    if (from && (ts.isObjectLiteralExpression(from) || called(from) === "saved")) return true;
    for (let n: ts.Node = at; !ts.isFunctionLike(n); n = n.parent) {
      const own = ts.isBlock(n.parent) || ts.isSourceFile(n.parent) || ts.isCaseOrDefaultClause(n.parent) ? n.parent.statements : undefined;
      if (own) for (const s of own) { if (s === n) break; if (keeps(s, x.text)) return true; }
    }
    return false;
  };
  const names = (t: ts.Type): string[] => [t, ...(t.isUnionOrIntersection() ? t.types : [])].flatMap((x) => [x.aliasSymbol?.name, x.getSymbol()?.name]).filter((x) => x !== undefined);
  const written = (at: ts.Node, n: ts.Expression): void => {
    if ((!ts.isPropertyAccessExpression(n) && !ts.isElementAccessExpression(n)) || !names(types.getTypeAtLocation(n.expression)).some((x) => RECORDS.has(x))) return;
    runs++;
    if (isKept(at, bare(n.expression))) return;
    const is = NEW.findIndex(([fn, write]) => fn === within(at) && write === n.getText());
    if (is < 0) wrong.push(`${where(at)}, ${within(at)}: "${at.getText().slice(0, 80)}" writes to a record of the ledger that nothing kept before (\`saved\`), so a step that is undone leaves it so`);
    else met.add(is);
  };
  all(sf, (n) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) written(n, n.left);
    else if (ts.isDeleteExpression(n)) written(n, n.expression);
    else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) written(n, n.operand);
  });
  NEW.forEach(([fn, write], k) => { if (!met.has(k)) wrong.push(`${fn} writes no ${write} any more that needs its reason`); });

  // ---- a loss is taken off the budget where its caller hears how many are past it
  const calls: { n: ts.CallExpression; name: string; fn: string }[] = [];
  all(sf, (n) => { const name = called(n); if (name !== undefined && (SPENDERS.has(name) || name === "tellHoles" || name === "holes")) calls.push({ n: n as ts.CallExpression, name, fn: within(n) }); });
  /** whether `n` runs on a port with no `loss` alone, where `tellLate` takes nothing off */
  const free = (n: ts.Node): boolean => { for (let x = n; !ts.isFunctionLike(x); x = x.parent) if (ts.isIfStatement(x.parent) && x.parent.elseStatement === x && x.parent.expression.getText() === 'this.hasFault(i, "loss")') return true; return false; };
  const before = (x: ts.Node, fn: string) => calls.filter((y) => y.fn === fn && y.n !== x && SPENDERS.has(y.name) && y.n.getStart() < x.getStart());
  for (const { n, name, fn } of calls) {
    runs++;
    if (name === "holes" && n.arguments[3].getText() !== "false" && fn !== "spends") wrong.push(`${where(n)}, ${fn}: takes losses off the budget, and \`spends\` does not count them`);
    if (name === "tellHoles" && fn === "arrives" && calls.some((y) => y.fn === fn && SPENDERS.has(y.name) && y.n.getStart() > n.getStart() && !(y.name === "tellLate" && free(y.n)))) wrong.push(`${where(n)}, arrives: a loss is spent after the sends before the delivery are held against the budget`);
    if (name === "tellHoles" && fn !== "arrives" && fn !== "losesSends") wrong.push(`${where(n)}, ${fn}: tells of sends that were lost, and nothing counts them: that is \`losesSends\``);
    if (name !== "spends" || !ts.isExpressionStatement(n.parent)) continue;
    // (the two that hear it in another way: the sends are told of in the line before, or by `arrives`, and then nothing may be spent between)
    const s = n.parent.parent, k = ts.isBlock(s) ? s.statements.indexOf(n.parent) : -1, last = k > 0 ? (s as ts.Block).statements[k - 1] : undefined;
    if (fn === "losesSends" && last && ts.isExpressionStatement(last) && called(last.expression) === "tellHoles") continue;
    if (fn === "ledgerMoves" && !before(n, fn).length) continue;
    wrong.push(`${where(n)}, ${fn}: takes a loss off the budget and does not look whether it is past it${fn === "ledgerMoves" ? `: ${before(n, fn).map((x) => x.name).join()} may have spent what was left since \`arrives\` told` : ""}`);
  }
  if (!runs) wrong.push("nothing of the ledger is found in runtime/index.ts");
  return { bad: wrong.length ? `${wrong.length} in the source: ${wrong.slice(0, 40).join("; ")}` : null, runs };
}
