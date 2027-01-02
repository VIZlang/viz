// Whether a text that a table names is the start of a text that a test can say, read from the test's sources, with nothing run. A text of
// the sources is a template, with what it writes and its values (`${how}`). A name is compared with it so: what the template writes is there
// as it is; a value is a number, one of `words` (names that a program computes, as those of the example files), a text that the sources
// write, or a list of these; and `…` in the name stands for any text. A value that is none of these (a date, a JSON text) must be `…` in the
// name, or the name end before it. It does not see that a text is of another gate, or that no run says it: a mutation does.
import ts from "typescript";

/** a text of the file: what it writes, and null for a value */
type Text = (string | null)[];

/** texts by the characters they begin with */
interface Tree { on: Map<string, Tree>; texts: Text[] }

/** the texts of `source`, but for those in the declarations named `tables` */
function textsOf(source: string, tables: readonly string[]): Text[] {
  const file = ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true);
  /** the text of the constant that `id` names where it is used, when it is written out */
  const constant = (id: ts.Identifier): Text | null => {
    for (let n: ts.Node = id; n.parent; n = n.parent) {
      if (!ts.isBlock(n) && !ts.isSourceFile(n) && !ts.isCaseOrDefaultClause(n)) continue;
      for (const s of n.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === id.text) return d.initializer && s.declarationList.flags & ts.NodeFlags.Const ? parts(d.initializer) : null;
      }
    }
    return null;
  };
  const parts = (e: ts.Node): Text | null => {
    if (ts.isParenthesizedExpression(e)) return parts(e.expression);
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isTemplateExpression(e)) return [e.head.text, ...e.templateSpans.flatMap((s) => [...(ts.isIdentifier(s.expression) ? constant(s.expression) ?? [null] : [null]), s.literal.text])];
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = parts(e.left), r = parts(e.right);
      return l || r ? [...(l ?? [null]), ...(r ?? [null])] : null;
    }
    return null;
  };
  const out = new Map<string, Text>();
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && tables.includes(n.name.text)) return;
    const p = parts(n);
    if (p) {
      const t = p.reduce<Text>((l, x) => { const z = l.length - 1; if (typeof x === "string" && typeof l[z] === "string") l[z] += x; else if (x !== "" && !(x === null && l[z] === null)) l.push(x); return l; }, []);
      // (the backend that a check's text begins with is no part of its name)
      if (t[0] === "[" && t[1] === null && typeof t[2] === "string" && t[2].startsWith("] ")) { const rest = t[2].slice(2); t.splice(0, 3, ...(rest ? [rest] : [])); }
      if (t.length) out.set(JSON.stringify(t), t);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return [...out.values()];
}

/** those of `starts` that begin no text of the sources, but for the declarations named `tables` */
export function unsaid(sources: readonly string[], starts: readonly string[], tables: readonly string[], words: readonly string[]): string[] {
  const checks: Text[] = [], open: Text[] = [], tree: Tree = { on: new Map(), texts: [] };
  // (by the characters they begin with; of those that begin with a value, the ones with a `: ` are checks' texts and no
  // values: as a value they would let one check's start go on with another's end)
  for (const t of sources.flatMap((s) => textsOf(s, tables))) {
    if (t[0] === null) { if (t.length > 1) (t.some((p) => p?.includes(": ")) ? checks : open).push(t); continue; }
    let at = tree;
    for (const c of t[0]!) { let n = at.on.get(c); if (!n) at.on.set(c, n = { on: new Map(), texts: [] }); at = n; }
    at.texts.push(t);
  }
  const under = (n: Tree): Text[] => [...n.texts, ...[...n.on.values()].flatMap(under)];
  /** those that begin as `name` does from `i` on, up to the first `…` or its end; the one that begins with the most first */
  const begun = (name: string, i: number): Text[] => {
    const out: Text[] = [];
    let at: Tree | undefined = tree;
    for (let j = i; at; at = at.on.get(name[j++]!)) {
      if (j === name.length || name[j] === "…") return [...under(at), ...out.reverse()];
      out.push(...at.texts);
    }
    return out.reverse();
  };
  const said = (name: string): boolean => {
    // the values that begin at each place of `name` that is asked for: where they end, with -1 when the rest is the start of one (a value
    // within a value begins after it, or is what it begins with)
    const values = new Map<number, Set<number>>();
    /** where `t` ends when it goes on from character `c` of its part `k` at `i`; -1, when `name` ends within it */
    const run = (t: Text, i: number, out: Set<number>, k = 0, c = 0, seen = new Set<number>()): void => {
      if (k === t.length) { out.add(i); return; }
      if (i === name.length) { out.add(-1); return; }
      const at = (i * 1e4 + k) * 1e6 + c, p = t[k]!;
      if (seen.has(at)) return;
      seen.add(at);
      if (name[i] === "…") {
        // any text: from each place of `t` from which `name` can go on
        for (let q = k, d = c; q < t.length; q++, d = 0) {
          const x = t[q]!;
          if (x === null || i + 1 === name.length) run(t, i + 1, out, q, d, seen);
          else for (d = x.indexOf(name[i + 1]!, d); d >= 0; d = x.indexOf(name[i + 1]!, d + 1)) run(t, i + 1, out, q, d, seen);
        }
        out.add(i + 1);
      } else if (p !== null) {
        let j = i, d = c;
        while (d < p.length && j < name.length && name[j] !== "…") if (name[j++] !== p[d++]) return;
        if (d === p.length) run(t, j, out, k + 1, 0, seen); else run(t, j, out, k, d, seen);
      } else {
        run(t, i, out, k + 1, 0, seen);
        for (const j of valuesAt(i)) if (j < 0) out.add(-1); else run(t, j, out, k + 1, 0, seen);
      }
    };
    const valuesAt = (i: number): Set<number> => {
      const had = values.get(i);
      if (had) return had;
      const here = new Set<number>(), found: number[] = [], add = (j: number) => { if (!here.has(j)) { here.add(j); found.push(j); } };
      values.set(i, here);
      if (i === name.length) add(-1);
      else if (name[i] === "…") add(i + 1);
      else {
        const out = new Set<number>();
        for (const t of begun(name, i)) run(t, i, out);
        const n = /^-?[\d.,]*\d/.exec(name.slice(i));
        if (n) for (let j = 1; j <= n[0].length; j++) out.add(i + j);
        for (const w of words) if (name.startsWith(w, i)) out.add(i + w.length);
        out.forEach(add);
      }
      for (let j = found.pop(); j !== undefined; j = found.pop()) if (j >= 0) {
        const out = new Set<number>();
        if (name.startsWith(", ", j)) valuesAt(j + 2).forEach(add);
        for (const t of open) run(t, j, out, 1);
        out.forEach(add);
      }
      return here;
    };
    // the check's own text
    const out = new Set<number>(), done = () => out.has(-1) || out.has(name.length);
    for (const t of begun(name, 0)) { run(t, 0, out); if (done()) return true; }
    for (const j of [0, ...valuesAt(0)]) if (j >= 0 && j < name.length) for (const t of [...open, ...checks]) { run(t, j, out, 1); if (done()) return true; }
    return false;
  };
  return starts.filter((s) => !said(s));
}
