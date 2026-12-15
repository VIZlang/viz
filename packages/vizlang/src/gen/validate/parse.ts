// PO17 (docs/design/po17-proof.md, 3.1 and Q8): the parser of the TypeScript subset that `viz gen` writes, for the
// validator. It reads the text that is written, without the TypeScript compiler (the package has no runtime
// dependency), and refuses anything outside the subset: a refusal is a module the validator cannot vouch for.
//
// The subset. Comments `//` and `/* */`. At the top level: one `import { [type] N, … } from "S";`, `[export] const N
// [: TYPE] = EXPR;`, `export type N = TYPE;` and `export interface N { m(p: TYPE, …): TYPE; … }`. Statements in a
// function body: a block, `if (E) S [else S]`, `for (const N of E) S`, `const`/`let N [: TYPE] = E, …;`, `continue;`,
// `return E;`, `T = E;` (T a name, `o[E]` or `o.p`), `N++;` and `E;`. Expressions: decimal numbers, double-quoted
// strings with JSON's escapes, template literals without escapes, `true`, `false`, `null`, names, `o.p`, `o[E]`,
// calls, `!E`, `-E`, `* + - < <= > >= === !== && ||` with JavaScript's precedence, `E as TYPE` (precedence of `<`,
// as TypeScript reads it), parentheses, object literals (keys names or strings, shorthand names), array literals and
// arrow functions with plain parameters. TYPE: names with type arguments and `["k"]`, string literals, object types,
// tuples, `T[]`, unions.
//
// The tree is the one after erasure (V5): parentheses, `as TYPE` and type annotations are dropped, types are not
// kept. Each node has `ln`, its line in the text.

export type Node =
  | { t: "num"; v: number; ln: number }
  | { t: "str"; v: string; ln: number }
  | { t: "lit"; v: boolean | null; ln: number }
  | { t: "id"; v: string; ln: number }
  | { t: "tmpl"; parts: string[]; subs: Node[]; ln: number }
  | { t: "mem"; o: Node; p: string; ln: number }
  | { t: "idx"; o: Node; i: Node; ln: number }
  | { t: "call"; f: Node; args: Node[]; ln: number }
  | { t: "un"; op: "!" | "-"; e: Node; ln: number }
  | { t: "bin"; op: string; l: Node; r: Node; ln: number }
  | { t: "obj"; props: { k: string; v: Node; short: boolean }[]; ln: number }
  | { t: "arr"; els: Node[]; ln: number }
  | { t: "arrow"; params: string[]; body: Node | Stmt[]; ln: number };

export type Stmt =
  | { t: "expr"; e: Node; ln: number }
  | { t: "set"; target: Node; e: Node; ln: number }
  | { t: "incr"; target: Node; ln: number }
  | { t: "block"; body: Stmt[]; ln: number }
  | { t: "if"; c: Node; then: Stmt; else: Stmt | null; ln: number }
  | { t: "forof"; x: Node; of: Node; body: Stmt; ln: number }
  | { t: "decl"; kind: "const" | "let"; decls: { x: Node; init: Node }[]; ln: number }
  | { t: "continue"; ln: number }
  | { t: "return"; e: Node; ln: number };

/** A top-level declaration of the module. */
export type Top =
  | { t: "import"; from: string; names: { name: string; type: boolean }[]; ln: number }
  | { t: "const"; name: string; exported: boolean; init: Node; ln: number }
  | { t: "type"; name: string; ln: number };

/** Text outside the subset. */
export class SubsetError extends Error {
  constructor(message: string, public ln: number) { super(message); }
}

interface Tok { k: "id" | "num" | "str" | "tmpl" | "p" | "eof"; v: string; ln: number; parts?: string[]; subs?: Tok[][] }

const PUNCT = ["===", "!==", "=>", "&&", "||", "<=", ">=", "++", "{", "}", "(", ")", "[", "]", ";", ",", ":", ".", "=", "!", "<", ">", "+", "-", "*", "|"];
const ID0 = /[A-Za-z_$]/, ID = /[A-Za-z0-9_$]/;
const ESC: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
const isLineEnd = (c: string) => c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";

/** The tokens of `src` from `i` to its end, or to the `}` that closes a template substitution (`inTmpl`). */
function lex(src: string, i: number, ln: number, inTmpl: boolean): { toks: Tok[]; i: number; ln: number } {
  const toks: Tok[] = [];
  let depth = 0;
  for (;;) {
    const c = src[i];
    if (c === undefined) {
      if (inTmpl) throw new SubsetError("a template substitution is not closed", ln);
      toks.push({ k: "eof", v: "", ln });
      return { toks, i, ln };
    }
    if (c === "\n") { ln++; i++; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && !isLineEnd(src[i])) i++; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) throw new SubsetError("a comment is not closed", ln);
      for (let j = i; j < end; j++) if (src[j] === "\n") ln++;
      i = end + 2;
      continue;
    }
    if (ID0.test(c)) {
      let j = i + 1;
      while (j < src.length && ID.test(src[j])) j++;
      toks.push({ k: "id", v: src.slice(i, j), ln });
      i = j;
      continue;
    }
    if (c >= "0" && c <= "9") {
      const m = /^(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(src.slice(i, i + 400))!;
      if (ID.test(src[i + m[0].length] ?? "") || src[i + m[0].length] === ".") throw new SubsetError(`a number outside the subset near '${src.slice(i, i + 12)}'`, ln);
      toks.push({ k: "num", v: m[0], ln });
      i += m[0].length;
      continue;
    }
    if (c === '"') {
      let v = "";
      let j = i + 1;
      for (;;) {
        const d = src[j];
        if (d === undefined || isLineEnd(d) || d < " ") throw new SubsetError("a string outside the subset (not closed, or a raw control character or line end)", ln);
        if (d === '"') break;
        if (d === "\\") {
          const e = src[j + 1];
          if (e === "u") {
            const h = src.slice(j + 2, j + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(h)) throw new SubsetError("a string escape outside the subset", ln);
            v += String.fromCharCode(parseInt(h, 16));
            j += 6;
          } else if (e !== undefined && Object.hasOwn(ESC, e)) { v += ESC[e]; j += 2; }
          else throw new SubsetError("a string escape outside the subset", ln);
          continue;
        }
        v += d;
        j++;
      }
      toks.push({ k: "str", v, ln });
      i = j + 1;
      continue;
    }
    if (c === "`") {
      // a template literal: text without escapes, and substitutions `${ … }` lexed as tokens
      const parts: string[] = [], subs: Tok[][] = [];
      const at = ln;
      let j = i + 1, text = "";
      for (;;) {
        const d = src[j];
        if (d === undefined || d === "\\" || isLineEnd(d) || d < " ") throw new SubsetError("a template literal outside the subset", ln);
        if (d === "`") { parts.push(text); j++; break; }
        if (d === "$" && src[j + 1] === "{") {
          parts.push(text);
          text = "";
          const inner = lex(src, j + 2, ln, true);
          subs.push(inner.toks);
          j = inner.i;
          ln = inner.ln;
          continue;
        }
        text += d;
        j++;
      }
      toks.push({ k: "tmpl", v: "`", ln: at, parts, subs });
      i = j;
      continue;
    }
    const p = PUNCT.find((x) => src.startsWith(x, i));
    if (p === undefined || src.startsWith("==", i) && p !== "===" || src.startsWith("!=", i) && p !== "!==") {
      throw new SubsetError(`a character or operator outside the subset: '${src.slice(i, i + 3)}'`, ln);
    }
    if (inTmpl && p === "{") depth++;
    if (inTmpl && p === "}") {
      if (depth === 0) { toks.push({ k: "eof", v: "", ln }); return { toks, i: i + 1, ln }; }
      depth--;
    }
    toks.push({ k: "p", v: p, ln });
    i += p.length;
  }
}

/** The words a name may not be: a keyword of the subset, or one that would change what a name means. */
const RESERVED = new Set(["import", "from", "export", "const", "let", "var", "type", "interface", "if", "else", "for", "of", "in", "continue", "return", "true", "false", "null", "as", "function", "new", "this", "delete", "void", "typeof", "class", "while", "do", "switch", "case", "break", "throw", "try", "catch", "finally", "with", "yield", "await", "async", "super", "default", "debugger", "instanceof", "enum", "eval", "arguments", "undefined"]);

class Parser {
  private p = 0;
  constructor(private toks: Tok[]) {}
  private get tok(): Tok { return this.toks[this.p]; }
  private fail(what: string): never {
    const t = this.tok;
    throw new SubsetError(`${what}, found ${t.k === "eof" ? "the end" : `'${t.k === "str" ? JSON.stringify(t.v) : t.v}'`}`, t.ln);
  }
  private is(v: string, k: Tok["k"] = "p"): boolean { return this.tok.k === k && this.tok.v === v; }
  private isWord(v: string): boolean { return this.is(v, "id"); }
  private eat(v: string, k: Tok["k"] = "p"): Tok {
    if (!this.is(v, k)) this.fail(`expected '${v}'`);
    return this.toks[this.p++];
  }
  private name(): string {
    const t = this.tok;
    if (t.k !== "id" || RESERVED.has(t.v)) this.fail("expected a name");
    this.p++;
    return t.v;
  }
  /** a property name of a type: any word or a string (erased) */
  private anyName(): void {
    if (this.tok.k !== "id" && this.tok.k !== "str") this.fail("expected a property name");
    this.p++;
  }
  end(): void { if (this.tok.k !== "eof") this.fail("expected the end"); }

  // ---- types: read and dropped (erasure)
  type(): void {
    if (this.is("|")) this.p++;
    this.typeMember();
    while (this.is("|")) { this.p++; this.typeMember(); }
  }
  private typeMember(): void {
    const t = this.tok;
    if (t.k === "str") this.p++;
    else if (t.k === "id" && ["string", "number", "boolean", "null", "never", "any"].includes(t.v)) this.p++;
    else if (this.is("{")) {
      this.p++;
      while (!this.is("}")) {
        this.anyName();
        this.eat(":");
        this.type();
        if (this.is(";") || this.is(",")) this.p++; else if (!this.is("}")) this.fail("expected ';' in an object type");
      }
      this.p++;
    } else if (this.is("[")) {
      this.p++;
      this.type();
      while (this.is(",")) { this.p++; this.type(); }
      this.eat("]");
    } else if (t.k === "id" && !RESERVED.has(t.v)) {
      this.p++;
      if (this.is("<")) {
        this.p++;
        this.type();
        while (this.is(",")) { this.p++; this.type(); }
        this.eat(">");
      }
      if (this.is("[") && this.toks[this.p + 1].k === "str") { this.p++; this.p++; this.eat("]"); }
    } else this.fail("expected a type");
    while (this.is("[") && this.toks[this.p + 1].k === "p" && this.toks[this.p + 1].v === "]") { this.p += 2; }
  }

  // ---- expressions, by precedence: || && (=== !==) (< <= > >= as) (+ -) (*) unary postfix primary
  expr(): Node { return this.binary(0); }
  private static LEVELS = [["||"], ["&&"], ["===", "!=="], ["<", "<=", ">", ">=", "as"], ["+", "-"], ["*"]];
  private binary(level: number): Node {
    if (level === Parser.LEVELS.length) return this.unary();
    let l = this.binary(level + 1);
    for (;;) {
      const ops = Parser.LEVELS[level];
      if (ops.includes("as") && this.isWord("as")) {
        this.p++;
        if (this.isWord("const")) this.p++; else this.type();
        continue;
      }
      const t = this.tok;
      if (t.k !== "p" || !ops.includes(t.v)) return l;
      this.p++;
      const r = this.binary(level + 1);
      l = { t: "bin", op: t.v, l, r, ln: t.ln };
    }
  }
  private unary(): Node {
    const t = this.tok;
    if (this.is("!") || this.is("-")) { this.p++; return { t: "un", op: t.v as "!" | "-", e: this.unary(), ln: t.ln }; }
    return this.postfix(this.primary());
  }
  private postfix(n: Node): Node {
    for (;;) {
      const t = this.tok;
      if (this.is(".")) { this.p++; const p = this.tok; if (p.k !== "id") this.fail("expected a property name"); this.p++; n = { t: "mem", o: n, p: p.v, ln: t.ln }; }
      else if (this.is("[")) { this.p++; const i = this.expr(); this.eat("]"); n = { t: "idx", o: n, i, ln: t.ln }; }
      else if (this.is("(")) { this.p++; n = { t: "call", f: n, args: this.list(")"), ln: t.ln }; }
      else return n;
    }
  }
  private list(close: string): Node[] {
    const out: Node[] = [];
    while (!this.is(close)) {
      out.push(this.expr());
      if (this.is(",")) this.p++; else if (!this.is(close)) this.fail(`expected ',' or '${close}'`);
    }
    this.p++;
    return out;
  }
  /** at `(`: whether an arrow function's parameters follow: `()` or `(a, b, …)` then `=>` */
  private arrowAhead(): boolean {
    let j = this.p + 1;
    for (;;) {
      const t = this.toks[j];
      if (t.k === "p" && t.v === ")") return this.toks[j + 1].k === "p" && this.toks[j + 1].v === "=>";
      if (t.k !== "id") return false;
      j++;
      if (this.toks[j].k === "p" && this.toks[j].v === ",") j++;
    }
  }
  private primary(): Node {
    const t = this.tok;
    if (t.k === "num") { this.p++; return { t: "num", v: Number(t.v), ln: t.ln }; }
    if (t.k === "str") { this.p++; return { t: "str", v: t.v, ln: t.ln }; }
    if (t.k === "tmpl") {
      this.p++;
      const subs = t.subs!.map((ts) => { const q = new Parser(ts); const e = q.expr(); q.end(); return e; });
      return { t: "tmpl", parts: t.parts!, subs, ln: t.ln };
    }
    if (t.k === "id") {
      if (t.v === "true" || t.v === "false") { this.p++; return { t: "lit", v: t.v === "true", ln: t.ln }; }
      if (t.v === "null") { this.p++; return { t: "lit", v: null, ln: t.ln }; }
      return { t: "id", v: this.name(), ln: t.ln };
    }
    if (this.is("(")) {
      if (this.arrowAhead()) {
        this.p++;
        const params: string[] = [];
        while (!this.is(")")) { params.push(this.name()); if (this.is(",")) this.p++; }
        this.p++;
        if (this.is("=>") && this.toks[this.p].ln !== this.toks[this.p - 1].ln) throw new SubsetError("a line end before '=>'", this.toks[this.p].ln);
        this.eat("=>");
        if (new Set(params).size !== params.length) throw new SubsetError("a parameter named twice", t.ln);
        return { t: "arrow", params, body: this.is("{") ? this.block().body : this.expr(), ln: t.ln };
      }
      this.p++;
      const e = this.expr();
      this.eat(")");
      return e;
    }
    if (this.is("[")) { this.p++; return { t: "arr", els: this.list("]"), ln: t.ln }; }
    if (this.is("{")) {
      this.p++;
      const props: { k: string; v: Node; short: boolean }[] = [];
      while (!this.is("}")) {
        const k = this.tok;
        if (k.k === "str") { this.p++; this.eat(":"); props.push({ k: k.v, v: this.expr(), short: false }); }
        else if (k.k === "id" && (this.toks[this.p + 1].v === "," || this.toks[this.p + 1].v === "}") && this.toks[this.p + 1].k === "p") {
          props.push({ k: this.name(), v: { t: "id", v: k.v, ln: k.ln }, short: true });
        } else if (k.k === "id") { this.p++; this.eat(":"); props.push({ k: k.v, v: this.expr(), short: false }); }
        else this.fail("expected a property");
        if (this.is(",")) this.p++; else if (!this.is("}")) this.fail("expected ',' or '}'");
      }
      this.p++;
      return { t: "obj", props, ln: t.ln };
    }
    this.fail("expected an expression");
  }

  // ---- statements
  block(): { t: "block"; body: Stmt[]; ln: number } {
    const t = this.eat("{");
    const body: Stmt[] = [];
    while (!this.is("}")) body.push(this.stmt());
    this.p++;
    return { t: "block", body, ln: t.ln };
  }
  stmt(): Stmt {
    const t = this.tok;
    if (this.is("{")) return this.block();
    if (this.isWord("if")) {
      this.p++;
      this.eat("(");
      const c = this.expr();
      this.eat(")");
      const then = this.stmt();
      let els: Stmt | null = null;
      if (this.isWord("else")) { this.p++; els = this.stmt(); }
      return { t: "if", c, then, else: els, ln: t.ln };
    }
    if (this.isWord("for")) {
      this.p++;
      this.eat("(");
      this.eat("const", "id");
      const x = this.tok;
      const name = this.name();
      this.eat("of", "id");
      const of = this.expr();
      this.eat(")");
      return { t: "forof", x: { t: "id", v: name, ln: x.ln }, of, body: this.stmt(), ln: t.ln };
    }
    if (this.isWord("const") || this.isWord("let")) {
      this.p++;
      const decls: { x: Node; init: Node }[] = [];
      do {
        if (decls.length) this.p++;
        const x = this.tok;
        const name = this.name();
        if (this.is(":")) { this.p++; this.type(); }
        this.eat("=");
        decls.push({ x: { t: "id", v: name, ln: x.ln }, init: this.expr() });
      } while (this.is(","));
      this.eat(";");
      return { t: "decl", kind: t.v as "const" | "let", decls, ln: t.ln };
    }
    if (this.isWord("continue")) { this.p++; this.eat(";"); return { t: "continue", ln: t.ln }; }
    if (this.isWord("return")) {
      this.p++;
      // a line end right after `return` ends the statement in JavaScript (a restricted production): `return` then
      // a value on the next line returns nothing, so the subset refuses it rather than read it as one statement
      if (this.toks[this.p].ln !== t.ln) throw new SubsetError("a line end after 'return' (it would return nothing)", t.ln);
      const e = this.expr(); this.eat(";"); return { t: "return", e, ln: t.ln };
    }
    const e = this.expr();
    const target = e.t === "id" || e.t === "idx" || e.t === "mem";
    if (this.is("=") && target) { this.p++; const r = this.expr(); this.eat(";"); return { t: "set", target: e, e: r, ln: t.ln }; }
    // a postfix `++` must be on the line of its operand (a restricted production, as `return`)
    if (this.is("++") && e.t === "id" && this.toks[this.p].ln !== this.toks[this.p - 1].ln) throw new SubsetError("a line end before a postfix '++'", this.toks[this.p].ln);
    if (this.is("++") && e.t === "id") { this.p++; this.eat(";"); return { t: "incr", target: e, ln: t.ln }; }
    this.eat(";");
    return { t: "expr", e, ln: t.ln };
  }

  // ---- the module
  top(): Top[] {
    const out: Top[] = [];
    while (this.tok.k !== "eof") {
      const t = this.tok;
      if (this.isWord("import")) {
        this.p++;
        this.eat("{");
        const names: { name: string; type: boolean }[] = [];
        while (!this.is("}")) {
          let type = false;
          if (this.isWord("type") && this.toks[this.p + 1].k === "id") { this.p++; type = true; }
          names.push({ name: this.name(), type });
          if (this.is(",")) this.p++; else if (!this.is("}")) this.fail("expected ',' or '}' in an import");
        }
        this.p++;
        this.eat("from", "id");
        const from = this.tok;
        if (from.k !== "str") this.fail("expected the module of an import");
        this.p++;
        this.eat(";");
        out.push({ t: "import", from: from.v, names, ln: t.ln });
        continue;
      }
      let exported = false;
      if (this.isWord("export")) { this.p++; exported = true; }
      if (exported && this.isWord("type")) {
        this.p++;
        const name = this.name();
        this.eat("=");
        this.type();
        this.eat(";");
        out.push({ t: "type", name, ln: t.ln });
      } else if (exported && this.isWord("interface")) {
        this.p++;
        const name = this.name();
        this.eat("{");
        while (!this.is("}")) {
          this.anyName();
          this.eat("(");
          while (!this.is(")")) { this.name(); this.eat(":"); this.type(); if (this.is(",")) this.p++; else if (!this.is(")")) this.fail("expected ',' or ')'"); }
          this.p++;
          this.eat(":");
          this.type();
          this.eat(";");
        }
        this.p++;
        out.push({ t: "type", name, ln: t.ln });
      } else if (this.isWord("const")) {
        this.p++;
        const name = this.name();
        if (this.is(":")) { this.p++; this.type(); }
        this.eat("=");
        const init = this.expr();
        this.eat(";");
        out.push({ t: "const", name, exported, init, ln: t.ln });
      } else this.fail("expected an import, a 'const', a type or an interface");
    }
    return out;
  }
}

/** Parses a module of the subset; throws a SubsetError for text outside it. */
export function parseModule(src: string): Top[] {
  return new Parser(lex(src, 0, 1, false).toks).top();
}
/** Parses one expression (a template of the validator, or a test's). */
export function parseExpr(src: string): Node {
  const p = new Parser(lex(src, 0, 1, false).toks);
  const e = p.expr();
  p.end();
  return e;
}
/** Parses one statement. */
export function parseStmt(src: string): Stmt {
  const p = new Parser(lex(src, 0, 1, false).toks);
  const s = p.stmt();
  p.end();
  return s;
}
