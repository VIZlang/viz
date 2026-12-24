// A mutation that names what does not exist throws a ReferenceError where it runs, and its gate would fail for that and
// not for the mutation: no name of a mutated text may be one that the file neither declares, nor imports, nor finds in
// JavaScript's own globals or Node's. Read off the TypeScript binder, one file alone.
import ts from "typescript";

type Resolver = { resolveName(name: string, at: ts.Node, meaning: ts.SymbolFlags, excludeGlobals: boolean): ts.Symbol | undefined };
const ANY = ts.SymbolFlags.Value | ts.SymbolFlags.Type | ts.SymbolFlags.Namespace | ts.SymbolFlags.Alias;
const known = new Map<string, Set<string>>();

function missing(text: string): Set<string> {
  const name = "mutated.ts", file = ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true);
  const program = ts.createProgram({ rootNames: [name], options: { noLib: true, noResolve: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, types: [] }, host: {
    getSourceFile: (f) => (f === name ? file : undefined), getDefaultLibFileName: () => "", writeFile() {}, getCurrentDirectory: () => "", getCanonicalFileName: (f) => f, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n", fileExists: (f) => f === name, readFile: () => undefined } });
  const checker = program.getTypeChecker() as unknown as Resolver, out = new Set<string>();
  const seen = (n: ts.Node): void => {
    if (ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n)) return; // (a type is gone when it runs)
    if (ts.isIdentifier(n) && !(n.text in globalThis) && n.text !== "undefined" && n.text !== "arguments" && ts.isIdentifier(n) && used(n) && !checker.resolveName(n.text, n, ANY, false)) out.add(n.text);
    ts.forEachChild(n, seen);
  };
  seen(file);
  return out;
}
/** whether an identifier is the use of a name, and not a member's, a property's, a label's or what a declaration declares */
function used(n: ts.Identifier): boolean {
  const p = n.parent;
  if (ts.isPropertyAccessExpression(p) || ts.isMetaProperty(p)) return p.name !== n && !ts.isMetaProperty(p);
  if (ts.isPropertyAssignment(p) || ts.isBindingElement(p) || ts.isPropertyDeclaration(p)) return p.initializer === n;
  if (ts.isShorthandPropertyAssignment(p)) return p.name === n;
  if (ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isExportSpecifier(p) || ts.isNamespaceImport(p) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  if (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isEnumMember(p)) return p.initializer === n;
  return !((ts.isMethodDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isEnumDeclaration(p) || ts.isModuleDeclaration(p) || ts.isTypeParameterDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodSignature(p)) && p.name === n);
}
/** throws when `mutated` uses a name that it does not have, and that `text`, the file before the mutation, does not lack too */
export function checkNames(mutation: string, file: string, text: string, mutated: string): void {
  if (!file.endsWith(".ts")) return;
  let had = known.get(text);
  if (!had) known.set(text, had = missing(text));
  const lacks = [...missing(mutated)].filter((n) => !had.has(n));
  if (lacks.length) throw new Error(`mutation ${mutation}: ${file} has no ${lacks.map((n) => `'${n}'`).join(", ")}: it would fail its gate by a ReferenceError`);
}
