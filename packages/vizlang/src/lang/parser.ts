import {
  ComponentDecl, ContractDecl, Decl, Dir, EvDir, EventRef, Expr, Field, Handler, LangError, Loc,
  FaultDecl, MessageDecl, ReadDecl, ReadDef, RequestDecl, Program, Property, Scope, EventSet, ServiceDecl, Stmt, Term, Transition, TypeRef, VarDecl,
} from "./ast.js";
import type { Coded, SyntaxCode } from "../codes/index.js";
import { parseLocal } from "./dates.js";

type TokKind = "id" | "int" | "dur" | "date" | "sym" | "eof";
/** `raw`: a duration as written (its `v` is in ms) */
interface Tok { kind: TokKind; v: string; loc: Loc; raw?: string }

const SYMS = ["->", "..", "==", "!=", "<=", ">=", "{", "}", "(", ")", "[", "]", ":", ",", "=", "?", "!", "<", ">", "+", "-", ";", "~", ".", "*", "/", "%"];

export function lex(src: string, file?: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0, line = 1, col = 1;
  const adv = (n: number) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === "\n") { line++; col = 1; } else col++;
      i++;
    }
  };
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\r" || c === "\n") { adv(1); continue; }
    if (c === "/" && src[i + 1] === "/") { while (i < src.length && src[i] !== "\n") adv(1); continue; }
    if (c === "/" && src[i + 1] === "*") {
      adv(2);
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) adv(1);
      adv(2);
      continue;
    }
    const loc = { line, col };
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ kind: "id", v: src.slice(i, j), loc });
      adv(j - i);
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9]/.test(src[j])) j++;
      // a duration is one token: an integer and a unit, with no space (F5)
      const unit = /^(ms|min|s|h|d)(?![A-Za-z0-9_])/.exec(src.slice(j, j + 4));
      if (unit) {
        const ms = parseInt(src.slice(i, j), 10) * UNITS[unit[1]];
        if (!(ms <= MAX_MS)) throw new LangError("syntax", `the duration ${src.slice(i, j + unit[1].length)} is above the largest, 2^47 ms`, loc, file, { code: "syntax.duration_too_large", values: { text: src.slice(i, j + unit[1].length) } });
        toks.push({ kind: "dur", v: String(ms), loc, raw: src.slice(i, j + unit[1].length) });
        adv(j + unit[1].length - i);
        continue;
      }
      toks.push({ kind: "int", v: src.slice(i, j), loc });
      adv(j - i);
      continue;
    }
    if (c === "@" && /[0-9]/.test(src[i + 1] ?? "")) {
      // a date literal (F5b): one token
      const m = /^@[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,3})?)?)?(?![A-Za-z0-9_])/.exec(src.slice(i, i + 30));
      if (!m) throw new LangError("syntax", `a date is written @2026-01-31, or @2026-01-31T09:30 with a time`, loc, file, { code: "syntax.date_form" });
      const t = parseLocal(m[0].slice(1));
      if (typeof t === "string") throw new LangError("syntax", t, loc, file, { code: "syntax.invalid_date" });
      toks.push({ kind: "date", v: m[0].slice(1), loc });
      adv(m[0].length);
      continue;
    }
    // `@` before a name is the event of a read, `cli@Total` (item 9)
    const sym = c === "@" && /[A-Za-z_]/.test(src[i + 1] ?? "") ? "@" : SYMS.find((s) => src.startsWith(s, i));
    // item 10: '&&' and '||' have one certain fix, 'and' and 'or'; a single '&' or '|' has none
    if (!sym && (c === "&" || c === "|")) {
      const word = c === "&" ? "and" : "or";
      const twice = src[i + 1] === c;
      // the word keeps its tokens apart: a space where the operator touches its neighbor (`a&&b` -> `a and b`)
      const spaced = `${i > 0 && !/\s/.test(src[i - 1]) ? " " : ""}${word}${i + 2 < src.length && !/\s/.test(src[i + 2]) ? " " : ""}`;
      throw new LangError("syntax", `unexpected character '${c}': write '${word}' instead of '${c}${c}'`, loc, file, {
        code: "syntax.unexpected_character", values: { character: c },
        fix: { text: `write '${word}'`, ...(twice ? { edit: { line: loc.line, column: loc.col, length: 2, text: spaced } } : {}) },
      });
    }
    if (!sym) throw new LangError("syntax", `unexpected character '${c}'`, loc, file, { code: "syntax.unexpected_character", values: { character: c } });
    toks.push({ kind: "sym", v: sym, loc });
    adv(sym.length);
  }
  toks.push({ kind: "eof", v: "<end of file>", loc: { line, col } });
  return toks;
}

/** milliseconds per unit of a duration */
const UNITS: Record<string, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 };
/** the largest duration, in ms (F5) */
export const MAX_MS = 2 ** 47;

const KEYWORDS = new Set([
  "type", "int", "bool", "enum", "opaque", "contract", "message", "queue", "protocol", "initial",
  "service", "provides", "requires", "external", "property", "goal", "reach", "faults", "loss", "dup",
  "never", "at_most", "precedes", "after", "component", "for", "var", "on", "send", "if", "else",
  "and", "or", "not", "true", "false", "none", "idempotent",
]);

class Parser {
  private p = 0;
  private anon = 0;
  constructor(private toks: Tok[], private file?: string) {}

  /** The name of an anonymous type: every place that writes one is its own type. The service file numbers them
   *  `opaque#1`, `enum#2`…; any other file adds its name (`opaque#component.1`), so an anonymous type of the
   *  component is never the same type as one of the service. */
  private anonName(kind: "enum" | "opaque" | "date" | "ordered" | "timeline") {
    return `${kind}#${this.file && this.file !== "service" ? `${this.file}.` : ""}${++this.anon}`;
  }

  private get t() { return this.toks[this.p]; }
  /** the token `k` places ahead */
  private ahead(k: number) { return this.toks[Math.min(this.p + k, this.toks.length - 1)]; }
  private err(code: SyntaxCode, msg: string, loc: Loc = this.t.loc, more: Omit<Coded, "code"> = {}): never { throw new LangError("syntax", msg, loc, this.file, { code, ...more }); }
  /** F9: whether the tokens `k` places ahead start a broker's freedom, `redeliver on …` or `dead_letter N …`, or `log on …` (the words
   *  are not reserved: a port may be named redeliver) */
  /** whether the tokens `k` places ahead start another fault: `loss` or `dup` (reserved), `reorder N`, or a broker's
   *  freedom; `reorder`, `redeliver`, `dead_letter` and `log` may also name ports */
  private faultAhead(k: number) {
    const t = this.ahead(k);
    return ["loss", "dup"].includes(t.v) || (t.kind === "id" && t.v === "reorder" && this.ahead(k + 1).kind === "int") || this.brokerAhead(k);
  }
  private brokerAhead(k: number) {
    const t = this.ahead(k), u = this.ahead(k + 1);
    return t.kind === "id" && (((t.v === "redeliver" || t.v === "log") && u.kind === "id" && u.v === "on") || (t.v === "dead_letter" && u.kind === "int"));
  }
  private is(v: string) { return (this.t.kind === "sym" || this.t.kind === "id") && this.t.v === v; }
  private accept(v: string) { if (this.is(v)) { this.p++; return true; } return false; }
  private expect(v: string): Tok {
    if (!this.is(v)) this.err("syntax.expected_token", `expected '${v}', found '${this.t.v}'`, undefined, { values: { expected: v, found: this.t.v } });
    return this.toks[this.p++];
  }
  private ident(what = "a name"): Tok {
    if (this.t.kind !== "id" || KEYWORDS.has(this.t.v)) this.err("syntax.expected_name", `expected ${what}, found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
    return this.toks[this.p++];
  }
  private dur(what = "a duration"): number {
    if (this.t.kind !== "dur") this.err("syntax.expected_duration", `expected ${what} (an integer and a unit with no space: 250ms, 5s, 30min, 24h, 7d), found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
    return parseInt(this.toks[this.p++].v, 10);
  }
  /** The tokens from here on written with no space between them, while `take` accepts them, joined as written (item 4: a
   *  zone's name, a release): the current one is always taken */
  private joined(take: (t: Tok) => boolean): string {
    let text = "";
    for (;;) {
      const t = this.toks[this.p++], w = t.raw ?? t.v, n = this.t;
      text += w;
      if (n.loc.line !== t.loc.line || n.loc.col !== t.loc.col + w.length || !take(n)) return text;
    }
  }
  /** a date literal, in local ms (F5b) */
  private dateLit(what: string): number {
    if (this.t.kind !== "date") this.err("syntax.expected_date", `expected ${what}, a date such as @2026-01-01, found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
    return parseLocal(this.toks[this.p++].v) as number;
  }
  private int(): number {
    let neg = false;
    if (this.accept("-")) neg = true;
    if (this.t.kind !== "int") this.err("syntax.expected_integer", `expected an integer, found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
    const v = this.safeInt(this.toks[this.p++].v);
    return neg ? 0 - v : v; // `0 - v`, not `-v`: `-0` reads as 0 (F2)
  }
  /** An integer literal: exact, so at most 2^53 - 1 (F4) */
  private safeInt(text: string): number {
    const v = parseInt(text, 10);
    if (!Number.isSafeInteger(v)) this.err("syntax.integer_too_large", `the integer ${text} is beyond 2^53 - 1 (9007199254740991), the largest exact integer`, this.toks[this.p - 1].loc, { values: { text } });
    return v;
  }

  program(): Program {
    const decls: Decl[] = [];
    while (this.t.kind !== "eof") {
      const loc = this.t.loc;
      if (this.accept("type")) {
        const name = this.ident("the type name").v;
        this.expect("=");
        let type: TypeRef;
        // contextual: `duration { 3d, 7d }`
        if (this.is("duration") && this.ahead(1).v === "{") {
          this.p += 2;
          const values: number[] = [];
          do { values.push(this.dur()); } while (this.accept(","));
          this.expect("}");
          type = { k: "duration", name, values };
        } else type = this.typeRef(name);
        decls.push({ kind: "type", name, type, loc });
      } else if (this.accept("contract")) decls.push(this.contract(loc));
      else if (this.accept("service")) decls.push(this.service(loc));
      else if (this.accept("component")) decls.push(this.component(loc));
      else if (this.is("enum")) this.err("syntax.bare_enum", `a bare enum is not a declaration: write type Name = enum { A, B }`);
      else this.err("syntax.expected_declaration", `expected 'type', 'contract', 'service' or 'component', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
    }
    return { decls };
  }

  private typeRef(nameHint?: string): TypeRef {
    const loc = this.t.loc;
    // contextual (F3): `map K -> { f: T, … } max N` and `set K max N`, K a type name or `int[a..b]`; otherwise `map`
    // and `set` are names of types
    const keyThen = (next: string) => this.ahead(1).kind === "id" && (this.ahead(2).v === next || (this.ahead(1).v === "int" && this.ahead(2).v === "["));
    if (this.is("map") && this.t.kind === "id" && keyThen("->")) {
      this.p++;
      const key = this.typeRef();
      this.expect("->");
      this.expect("{");
      const fields: Field[] = [];
      do {
        const name = this.ident("the field name").v;
        this.expect(":");
        fields.push({ name, type: this.typeRef() });
      } while (this.accept(","));
      this.expect("}");
      if (!(this.is("max") && this.ahead(1).kind === "int")) this.err("syntax.map_needs_max", `a map needs its capacity: write 'max N' after its fields`);
      this.p++;
      const max = this.int();
      if (max < 1) this.err("syntax.max_below_one", "max must be at least 1", loc);
      return { k: "map", key, fields, max };
    }
    if (this.is("set") && this.t.kind === "id" && keyThen("max")) {
      this.p++;
      const key = this.typeRef();
      if (!(this.is("max") && this.ahead(1).kind === "int")) this.err("syntax.set_needs_max", `a set needs its capacity: write 'max N' after its element type`);
      this.p++;
      const max = this.int();
      if (max < 1) this.err("syntax.max_below_one", "max must be at least 1", loc);
      return { k: "set", key, max };
    }
    if (this.accept("bool")) return { k: "bool" };
    if (this.accept("int")) {
      if (!this.is("[")) this.err("syntax.int_needs_range", `int needs a range: write int[min..max], for example int[0..3]`);
      this.expect("[");
      const lo = this.int();
      this.expect("..");
      const hi = this.int();
      this.expect("]");
      if (hi < lo) this.err("syntax.empty_range", `empty range int[${lo}..${hi}]`, loc, { values: { lo, hi } });
      return { k: "int", lo, hi };
    }
    if (this.accept("enum")) {
      this.expect("{");
      const values: string[] = [];
      do { values.push(this.ident("an enum value").v); } while (this.accept(","));
      this.expect("}");
      return { k: "enum", name: nameHint ?? this.anonName("enum"), values };
    }
    if (this.accept("opaque")) return { k: "opaque", name: nameHint ?? this.anonName("opaque") };
    // contextual (F6): `ordered`, a type of its own, never a type name
    if (this.is("ordered") && !(this.ahead(1).v === "[")) { this.p++; return { k: "ordered", name: nameHint ?? this.anonName("ordered") }; }
    // contextual (F6b): `timeline [back R max N]`, a counter outside the service
    if (this.is("timeline") && !(this.ahead(1).v === "[")) {
      this.p++;
      let R = 0, N = 0;
      if (this.is("back")) {
        this.p++;
        R = this.int();
        if (!this.accept("max")) this.err("syntax.timeline_budget_form", `a budget of moves back is written 'back R max N': at most R each time, at most N times per run`);
        N = this.int();
        // T4 (docs/design/f6b-proof.md): a move back by at most 0, or never, is no budget
        if (R < 1 || N < 1) this.err("syntax.timeline_budget_zero", `'back ${R} max ${N}': a budget of moves back needs R >= 1 and N >= 1; without moves back, write 'timeline'`, loc, { values: { R, N } });
      }
      return { k: "timeline", name: nameHint ?? this.anonName("timeline"), R, N, loc };
    }
    // contextual (F5b): `date G in A .. B zone O`; item 4: `zone Europe/Paris`
    if (this.is("date") && this.ahead(1).kind === "dur") {
      this.p++;
      const g = this.dur("the granularity");
      if (!this.is("in")) this.err("syntax.date_type_form", `a date type is written date 1d in @2026-01-01 .. @2028-12-31 zone +00:00`);
      this.p++;
      const a = this.dateLit("the first unit");
      this.expect("..");
      const b = this.dateLit("the last unit");
      if (!this.is("zone")) this.err("syntax.date_needs_zone", `a date type needs its offset from UTC: write 'zone +00:00', or a zone by its IANA name, 'zone Europe/Paris'`);
      this.p++;
      const zl = this.t.loc;
      if (this.t.kind === "id") {
        // item 4, Q8: a zone's IANA name, letters, digits, '/', '_', '-' and '+', written without spaces
        const zone = this.joined((x) => x.kind === "id" || x.kind === "int" || x.kind === "dur" || ["/", "-", "+"].includes(x.v));
        if (!/^[A-Za-z]\w*(?:[/+-]\w+)*$/.test(zone)) this.err("syntax.zone_name_form", `'${zone}' is not the name of a zone: write its IANA name with no spaces, such as Europe/Paris`, zl, { values: { found: zone } });
        return { k: "date", name: nameHint ?? this.anonName("date"), g, a, b, zone: { name: zone, loc: zl }, loc };
      }
      let sign = 0;
      if (this.accept("+")) sign = 1; else if (this.accept("-")) sign = -1;
      else this.err("syntax.offset_form", `the offset is written +HH:MM or -HH:MM, such as +00:00 or -03:00; a zone by its IANA name, such as Europe/Paris`);
      const two = () => {
        const t = this.ahead(0);
        if (t.kind !== "int" || !/^\d\d$/.test(t.v)) this.err("syntax.offset_form", `the offset is written +HH:MM or -HH:MM with two digits each, such as +00:00 or -03:00`);
        this.p++;
        return Number(t.v);
      };
      const hh = two();
      this.expect(":");
      const mm = two();
      if (hh > 14 || mm > 59) this.err("syntax.offset_out_of_range", `the offset ${sign > 0 ? "+" : "-"}${hh}:${mm} is not an offset from UTC`, loc);
      return { k: "date", name: nameHint ?? this.anonName("date"), g, a, b, off: 0 + sign * (hh * 60 + mm), loc }; // `0 + …`: `-00:00` is 0, never -0 (F2)
    }
    // contextual: `time[A..B]`, an instant in a window after arrival (a bare `time` is resolved by the typechecker)
    if (this.is("time") && this.ahead(1).v === "[") {
      this.p += 2;
      const lo = this.dur("the start of the window");
      this.expect("..");
      const hi = this.dur("the end of the window");
      this.expect("]");
      if (hi < lo) this.err("syntax.empty_window", `empty window time[${lo}ms..${hi}ms]`, loc);
      return { k: "time", lo, hi };
    }
    const n = this.ident("a type");
    // F5b: `Day[1..366]`, a date field in a window of units from now(Day)
    if (this.accept("[")) {
      const lo = this.int();
      this.expect("..");
      const hi = this.int();
      this.expect("]");
      if (hi < lo) this.err("syntax.empty_window", `empty window ${n.v}[${lo}..${hi}]`, n.loc);
      return { k: "window", name: n.v, lo, hi, loc: n.loc };
    }
    return { k: "named", name: n.v, loc: n.loc };
  }

  private fields(): Field[] {
    const fs: Field[] = [];
    if (this.accept("(")) {
      if (!this.is(")")) {
        do {
          const name = this.ident("the field name").v;
          this.expect(":");
          fs.push({ name, type: this.typeRef() });
        } while (this.accept(","));
      }
      this.expect(")");
    }
    return fs;
  }

  private contract(loc: Loc): ContractDecl {
    const name = this.ident("the contract name").v;
    this.expect("{");
    const messages: MessageDecl[] = [];
    const transitions: Transition[] = [];
    const idempotent: { name: string; loc: Loc }[] = [];
    let queue = 2, initial: string | null = null;
    let key: ContractDecl["key"];
    let order: ContractDecl["order"];
    const requests: RequestDecl[] = [], reads: ReadDecl[] = [];
    while (!this.accept("}")) {
      const l = this.t.loc;
      // contextual: `key` starts a declaration only when a name follows
      if (this.is("key") && this.ahead(1).kind === "id") {
        if (key) this.err("syntax.duplicate_clause", `contract '${name}' declares 'key' twice`, undefined, { values: { clause: "key" } });
        this.p++;
        if (this.is("exchange") && !(this.ahead(1).kind === "sym" && this.ahead(1).v === ":")) { this.p++; key = { exchange: true, loc: l }; }
        else {
          // contextual: `fresh` is a word only before the key's name (`key fresh: K` is a key named fresh)
          const fresh = this.is("fresh") && this.ahead(1).kind === "id";
          if (fresh) this.p++;
          const kn = this.ident("the key name").v;
          this.expect(":");
          key = { name: kn, type: this.typeRef(), loc: l, ...(fresh ? { fresh: true } : {}) };
        }
      } else if (this.is("order") && (this.ahead(1).v === "fifo" || this.ahead(1).v === "none") && this.ahead(1).kind === "id") {
        // contextual: `order fifo` or `order none`
        if (order) this.err("syntax.duplicate_clause", `contract '${name}' declares 'order' twice`, undefined, { values: { clause: "order" } });
        this.p++;
        order = { none: this.toks[this.p++].v === "none", loc: l };
      } else if (this.is("request") && this.ahead(1).kind === "id") {
        // contextual (item 9): `request Req -> R1, R2 within D else T`
        this.p++;
        const msg = this.ident("the request's message").v;
        this.expect("->");
        const replies: RequestDecl["replies"] = [];
        do { const t = this.ident("a reply's message"); replies.push({ name: t.v, loc: t.loc }); } while (this.accept(","));
        if (!this.is("within")) this.err("syntax.request_clause_form", `a request clause gives the bound of its reply: write request ${msg} -> ${replies.map((r) => r.name).join(", ")} within 5s else T, found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
        this.p++;
        const within = this.dur("the bound of the reply");
        if (!this.accept("else")) this.err("syntax.request_clause_form", `a request clause names the reply the component sends when it can give no other in time: write 'else' and that message, found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
        const t = this.ident("the timeout reply's message");
        requests.push({ msg, replies, within, else: { name: t.v, loc: t.loc }, loc: l });
      } else if (this.is("read") && this.ahead(1).kind === "id") {
        // contextual (item 9): `read Name(p: T): R`
        this.p++;
        const rn = this.ident("the name of the read").v;
        const params = this.fields();
        this.expect(":");
        reads.push({ name: rn, params, type: this.typeRef(), loc: l });
      } else if (this.accept("idempotent")) {
        do {
          const nt = this.ident("a message name");
          idempotent.push({ name: nt.v, loc: nt.loc });
        } while (this.accept(","));
      } else if (this.accept("message")) {
        const n = this.ident("the message name").v;
        messages.push({ name: n, fields: this.fields(), loc: l });
      } else if (this.accept("queue")) {
        queue = this.int();
        if (queue < 1) this.err("syntax.queue_below_one", "queue must be at least 1", l);
      } else if (this.accept("protocol")) {
        this.expect("{");
        while (!this.accept("}")) {
          const tl = this.t.loc;
          if (this.accept("initial")) { initial = this.ident("the initial state").v; continue; }
          const from = this.ident("a state").v;
          let after: number | undefined;
          if (this.accept("after")) after = this.dur("the timeout");
          let dir: Dir;
          if (this.accept("?")) dir = "?";
          else if (this.accept("!")) dir = "!";
          else this.err("syntax.expected_direction", `expected '?' or '!' after the state '${from}'`);
          const msg = this.ident("the message name").v;
          this.expect("->");
          const to = this.ident("the target state").v;
          transitions.push({ from, dir, msg, to, loc: tl, ...(after !== undefined ? { after } : {}) });
        }
      } else this.err("syntax.expected_contract_item", `expected 'message', 'queue', 'protocol', 'idempotent', 'request' or 'read', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
      this.accept(";");
    }
    if (!initial) this.err("syntax.missing_initial", `the protocol of contract '${name}' does not declare 'initial'`, loc, { values: { contract: name } });
    return { kind: "contract", name, messages, queue, initial, transitions, idempotent, ...(key ? { key } : {}), ...(order ? { order } : {}), ...(requests.length ? { requests } : {}), ...(reads.length ? { reads } : {}), loc };
  }

  private event(): EventRef {
    const loc = this.t.loc;
    const port = this.ident("the port name").v;
    let key: string | undefined;
    // F7: the outcome of an external predicate, `p(x, _) is true`
    if (this.is("(")) {
      const binds = this.binds();
      if (!(this.t.kind === "id" && this.t.v === "is")) this.err("syntax.expected_outcome", `expected 'is true' or 'is false' after '${port}(…)', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
      this.p++;
      let v: string;
      if (this.accept("true")) v = "true";
      else if (this.accept("false")) v = "false";
      else this.err("syntax.expected_outcome", `expected 'true' or 'false' after '${port}(…) is', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
      return { port, dir: "is", msg: v, loc, binds };
    }
    if (this.accept("[")) { key = this.ident("the key name").v; this.expect("]"); }
    let dir: EvDir;
    if (this.accept("?")) dir = "?";
    else if (this.accept("!")) dir = "!";
    else if (this.accept("~")) dir = "~";
    else if (this.accept("@")) dir = "@";
    else this.err("syntax.expected_direction", `expected '?' or '!' after the port '${port}'`);
    const msg = this.ident("the message name").v;
    const e: EventRef = { port, dir, msg, loc, ...(key !== undefined ? { key } : {}) };
    if (this.is("(")) e.binds = this.binds();
    // contextual (item 9): `… from X`, the sender. `from` cannot follow an event otherwise
    if (this.is("from") && this.t.kind === "id" && this.ahead(1).kind === "id") {
      this.p++;
      const t = this.ident("the sender");
      e.from = { name: t.v, loc: t.loc };
    }
    return e;
  }
  /** `(x, _, y)`: names for the fields of an event, by position; `()` only for an external without parameters */
  private binds(): (string | null)[] {
    this.expect("(");
    const binds: (string | null)[] = [];
    if (this.accept(")")) return binds;
    do {
      const b = this.ident("a name for the field, or '_'").v;
      binds.push(b === "_" ? null : b);
    } while (this.accept(","));
    this.expect(")");
    return binds;
  }
  /** `a or b or c` */
  private eventSet(): EventSet {
    const set = [this.event()];
    while (this.accept("or")) set.push(this.event());
    return set;
  }
  private scopedBody(scope: Scope): Property {
    this.expect(":");
    if (this.accept("never")) return { k: "never", e: this.eventSet(), scope };
    if (this.accept("at_most")) { const n = this.int(); return { k: "at_most", n, e: this.eventSet(), scope }; }
    this.err("syntax.expected_scope_body", `after the scope, expected 'never' or 'at_most', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
  }

  /** contextual: `within D` after a property */
  private within(): { within?: number } {
    if (this.is("within") && this.ahead(1).kind === "dur") { this.p++; return { within: this.dur() }; }
    return {};
  }

  /** `always T1 cmp T2` (F4) */
  private always(): Property {
    const l = this.term();
    const cmps = ["==", "!=", "<=", ">=", "<", ">"];
    if (this.t.kind !== "sym" || !cmps.includes(this.t.v)) this.err("syntax.expected_comparison", `after the first term of 'always', expected a comparison (${cmps.join(" ")}), found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
    const cmp = this.toks[this.p++].v as "==" | "!=" | "<" | "<=" | ">" | ">=";
    return { k: "always", l, cmp, r: this.term() };
  }
  /** Term ::= Int | Term (+|-) Term | Int * Term | amount */
  private term(): Term {
    let l = this.termMul();
    while (this.t.kind === "sym" && (this.t.v === "+" || this.t.v === "-")) {
      const op = this.toks[this.p++].v as "+" | "-";
      l = { k: "add", op, l, r: this.termMul() };
    }
    return l;
  }
  private termMul(): Term {
    if (this.t.kind === "int" || (this.is("-") && this.ahead(1).kind === "int")) {
      const c = this.int();
      if (this.accept("*")) return { k: "mul", c, t: this.termMul() };
      return { k: "int", v: c };
    }
    const loc = this.t.loc;
    const word = this.t.kind === "id" ? this.t.v : "";
    if (!["count", "sum", "first", "last"].includes(word) || this.ahead(1).v !== "(") {
      this.err("syntax.always_term", `a term of 'always' is an integer, count(E), sum(E: x), first(E: x) or last(E: x), found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
    }
    this.p++;
    const op = word as "count" | "sum" | "first" | "last";
    this.expect("(");
    const e = this.eventSet();
    let x: string | undefined;
    if (this.accept(":")) x = this.ident("the bound name whose values the term takes").v;
    this.expect(")");
    let bound: number | undefined;
    if (this.is("bound") && (this.ahead(1).kind === "int" || this.ahead(1).v === "-")) { this.p++; bound = this.int(); }
    if (this.is("*")) this.err("syntax.always_product", `only a constant multiplies a term of 'always': write 2 * ${op}(…), not ${op}(…) * …`);
    return { k: "amount", op, e, ...(x !== undefined ? { x } : {}), ...(bound !== undefined ? { bound } : {}), loc };
  }

  private property(): Property {
    // contextual: `always` starts the property unless it is a port name (`always?M`, `always[k]!M`)
    if (this.is("always") && !["?", "!", "~", "@", "["].includes(this.ahead(1).v)) { this.p++; return this.always(); }
    if (this.accept("never")) return { k: "never", e: this.eventSet() };
    if (this.accept("at_most")) { const n = this.int(); return { k: "at_most", n, e: this.eventSet(), ...this.within() }; }
    // contextual words (per, until, respond, each) stay usable as names elsewhere
    if (this.is("per") && this.toks[this.p + 1]?.kind === "id") {
      this.p++;
      return this.scopedBody({ k: "per", s: this.eventSet() });
    }
    if (this.accept("after")) {
      const a = this.eventSet();
      if (this.accept("never")) return { k: "after_never", a, b: this.eventSet() };
      if (this.accept("until")) return this.scopedBody({ k: "after_until", s: a, t: this.eventSet() });
      if (this.accept("respond")) return { k: "respond", a, b: this.eventSet(), ...this.within() };
      if (this.accept("for")) return this.scopedBody({ k: "for", s: a, d: this.dur() });
      this.err("syntax.expected_after_body", `after 'after …', expected 'never', 'until', 'respond' or 'for', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
    }
    // contextual: `first` is a word only before a port name (`first?M` is an event on a port named first)
    const first = this.is("first") && this.ahead(1).kind === "id";
    if (first) this.p++;
    const a = this.eventSet();
    // F7, contextual: `B only if C`
    if (!first && this.t.kind === "id" && this.t.v === "only" && this.ahead(1).v === "if") {
      this.p += 2;
      return { k: "only_if", b: a, c: this.eventSet() };
    }
    this.expect("precedes");
    const each = this.accept("each");
    if (first && !each) this.err("syntax.first_needs_each", `'first' needs 'precedes each': write first … precedes each …`);
    return { k: "precedes", a, b: this.eventSet(), each, ...(first ? { first } : {}), ...this.within() };
  }

  private service(loc: Loc): ServiceDecl {
    const name = this.ident("the service name").v;
    // F10, contextual: `service S durable { … }`
    const durable = this.t.kind === "id" && this.t.v === "durable" && this.ahead(1).v === "{";
    if (durable) this.p++;
    this.expect("{");
    const s: ServiceDecl = { kind: "service", name, ports: [], externals: [], properties: [], goals: [], faults: { loss: 0, dup: 0, list: [] }, loc, ...(durable ? { durable } : {}) };
    while (!this.accept("}")) {
      const l = this.t.loc;
      if (this.is("provides") || this.is("requires")) {
        const provided = this.t.v === "provides";
        this.p++;
        const pn = this.ident("the port name").v;
        this.expect(":");
        const c = this.ident("the contract name").v;
        const port: ServiceDecl["ports"][number] = { name: pn, contract: c, provided, loc: l };
        // contextual: `max N` and `dedup` after the contract
        for (;;) {
          if (this.is("max") && this.ahead(1).kind === "int") {
            const ml = this.t.loc;
            this.p++;
            if (port.max !== undefined) this.err("syntax.duplicate_clause", `port '${pn}' declares 'max' twice`, ml, { values: { clause: "max" } });
            port.max = this.int();
            if (port.max < 1) this.err("syntax.max_below_one", "max must be at least 1", ml);
          } else if (this.is("dedup") && !(this.ahead(1).kind === "sym" && this.ahead(1).v === ":")) {
            if (port.dedup) this.err("syntax.duplicate_clause", `port '${pn}' declares 'dedup' twice`, undefined, { values: { clause: "dedup" } });
            this.p++;
            port.dedup = true;
          } else if (this.is("serve") && this.ahead(1).v === "within" && this.ahead(1).kind === "id") {
            // contextual (item 9): `serve within S`
            if (port.serve !== undefined) this.err("syntax.duplicate_clause", `port '${pn}' declares 'serve' twice`, undefined, { values: { clause: "serve" } });
            this.p += 2;
            port.serve = this.dur("the service budget");
          } else if (this.is("from") && this.t.kind === "id" && this.ahead(1).kind === "id") {
            // contextual (item 9): `from T`
            if (port.from) this.err("syntax.duplicate_clause", `port '${pn}' declares 'from' twice`, undefined, { values: { clause: "from" } });
            const fl = this.t.loc;
            this.p++;
            port.from = { type: this.typeRef(), loc: fl };
          } else break;
        }
        s.ports.push(port);
      } else if (this.is("allow") && this.ahead(1).v === "{") {
        // contextual (item 9): `allow { cli?Add by Customer or Support  cli@Total by any }`
        this.p += 2;
        while (!this.accept("}")) {
          const al = this.t.loc;
          const event = this.event();
          if (!(this.is("by") && this.t.kind === "id")) this.err("syntax.allow_form", `an entry of 'allow' is an event and its senders: write ${event.port}${event.dir}${event.msg} by A or B, or by any, found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
          this.p++;
          let by: { name: string; loc: Loc }[] | "any";
          if (this.is("any")) { this.p++; by = "any"; } else {
            by = [];
            do { const t = this.ident("a sender"); by.push({ name: t.v, loc: t.loc }); } while (this.accept("or"));
          }
          (s.allow ??= []).push({ event, by, loc: al });
          this.accept(";");
        }
      } else if (this.is("time") && this.ahead(1).v === "{") {
        // contextual: `time { timer lag L }`
        if (s.time) this.err("syntax.duplicate_clause", `service '${name}' declares 'time' twice`, undefined, { values: { clause: "time" } });
        this.p += 2;
        if (!(this.is("timer") && this.ahead(1).v === "lag")) this.err("syntax.expected_time_lag", `expected 'timer lag' and a duration, for example time { timer lag 50ms }, found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
        this.p += 2;
        s.time = { lag: this.dur("the lag"), loc: l };
        this.expect("}");
      } else if (this.is("tz") && this.t.kind === "id") {
        // contextual (item 4, Q3): `tz 2026f`
        if (s.tz) this.err("syntax.duplicate_clause", `service '${name}' declares 'tz' twice`, undefined, { values: { clause: "tz" } });
        this.p++;
        // the lexer reads 2026f as a number and a name, and 2026d as a duration
        const r = this.ahead(0), release = r.kind === "int" || r.kind === "dur" ? this.joined((x) => x.kind === "id") : r.v;
        if (!/^\d{4}[a-z]+$/.test(release)) this.err("syntax.tz_form", `'tz' takes a release of the tz database, a year and a letter such as tz 2026f, found '${release}'`, r.loc, { values: { found: release } });
        s.tz = { release, loc: r.loc };
      } else if (this.accept("external")) {
        // contextual: `external pure p(…)` (F7); a predicate named pure is `external pure(…)`
        const pure = this.t.kind === "id" && this.t.v === "pure" && this.ahead(1).kind === "id";
        if (pure) this.p++;
        const en = this.ident("the external name").v;
        const params = this.fields();
        this.expect(":");
        this.expect("bool");
        s.externals.push({ name: en, params, loc: l, ...(pure ? { pure } : {}) });
      } else if (this.accept("property")) {
        const pn = this.ident("the property name").v;
        this.expect(":");
        let forEach: { name: string; loc: Loc } | undefined;
        if (this.is("for") && this.ahead(1).kind === "id" && this.ahead(1).v === "each") {
          const fl = this.t.loc;
          this.p += 2;
          forEach = { name: this.ident("the key name").v, loc: fl };
          this.expect(":");
        }
        s.properties.push({ name: pn, p: this.property(), loc: l, ...(forEach ? { forEach } : {}) });
      } else if (this.accept("goal")) {
        const gn = this.ident("the goal name").v;
        this.expect(":");
        this.expect("reach");
        const seq: EventRef[] = [];
        do { seq.push(this.event()); } while (this.accept(","));
        s.goals.push({ name: gn, seq, loc: l });
      } else if (this.accept("faults")) {
        this.expect("{");
        while (!this.accept("}")) {
          const fl = this.t.loc;
          // F9, contextual: the broker's freedoms `redeliver on p, q` and `dead_letter N on p, q`, and `log on p, q`
          if (this.brokerAhead(0)) {
            const bk = this.t.v as "redeliver" | "dead_letter" | "log";
            this.p++;
            const bn = bk === "dead_letter" ? this.int() : undefined;
            if (!(this.is("on") && this.ahead(1).kind === "id")) this.err("syntax.broker_needs_ports", `'${bk}' names its ports: write ${bk}${bk === "dead_letter" ? " N" : ""} on p`);
            this.p++;
            const on: { name: string; loc: Loc }[] = [];
            do { const t = this.ident("a port name"); on.push({ name: t.v, loc: t.loc }); } while (this.is(",") && this.ahead(1).kind === "id" && !this.faultAhead(1) && this.accept(","));
            (s.broker ??= []).push({ kind: bk, ...(bn !== undefined ? { n: bn } : {}), on, loc: fl });
            this.accept(",");
            continue;
          }
          let kind: FaultDecl["kind"];
          if (this.accept("loss")) kind = "loss";
          else if (this.accept("dup")) kind = "dup";
          else if (this.is("reorder") && this.ahead(1).kind === "int") { this.p++; kind = "reorder"; }
          else this.err("syntax.expected_fault", `expected 'loss', 'dup', 'reorder', 'redeliver', 'dead_letter' or 'log', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
          // contextual: `any` (loss only) and `on p, q`
          let n: number | "any";
          if (kind === "loss" && this.is("any") && this.ahead(1).kind !== "int") { this.p++; n = "any"; }
          else n = this.int();
          const f: FaultDecl = { kind, n, loc: fl };
          if (this.is("on") && this.ahead(1).kind === "id") {
            this.p++;
            f.on = [];
            do { const t = this.ident("a port name"); f.on.push({ name: t.v, loc: t.loc }); } while (this.is(",") && this.ahead(1).kind === "id" && !this.faultAhead(1) && this.accept(","));
          }
          s.faults.list.push(f);
          // the 0.x forms keep their 0.x meaning: the last one written counts
          if (!f.on && typeof n === "number" && kind !== "reorder") s.faults[kind] = n;
          this.accept(",");
        }
      } else this.err("syntax.expected_service_item", `expected 'provides', 'requires', 'external', 'property', 'goal', 'faults', 'time', 'tz' or 'allow', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
      this.accept(";");
    }
    return s;
  }

  private component(loc: Loc): ComponentDecl {
    const name = this.ident("the component name").v;
    this.expect("for");
    const service = this.ident("the service name").v;
    let per: ComponentDecl["per"];
    if (this.is("per") && this.ahead(1).kind === "id") {
      const pl = this.t.loc;
      this.p++;
      const kn = this.ident("the key name").v;
      this.expect(":");
      per = { name: kn, type: this.typeRef(), loc: pl };
    }
    this.expect("{");
    const vars: VarDecl[] = [];
    const handlers: Handler[] = [];
    const timers: { name: string; loc: Loc }[] = [];
    const reads: ReadDef[] = [];
    while (!this.accept("}")) {
      const l = this.t.loc;
      if (this.is("timer") && this.ahead(1).kind === "id") {
        // contextual: `timer T`
        this.p++;
        timers.push({ name: this.ident("the timer name").v, loc: l });
      } else if (this.is("read") && this.ahead(1).kind === "id") {
        // contextual (item 9): `read Total = e`, `read Line(i) = e`
        this.p++;
        const rn = this.ident("the name of the read").v;
        const params: string[] = [];
        if (this.accept("(")) {
          if (!this.is(")")) { do { params.push(this.ident("the parameter name").v); } while (this.accept(",")); }
          this.expect(")");
        }
        this.expect("=");
        reads.push({ name: rn, params, e: this.expr(), loc: l });
      } else if (this.accept("var")) {
        const vn = this.ident("the variable name").v;
        this.expect(":");
        const type = this.typeRef();
        const init = this.accept("=") ? this.expr() : null;
        vars.push({ name: vn, type, init, loc: l });
      } else if (this.accept("on")) {
        const port = this.ident("the port name").v;
        if (this.is("{")) { handlers.push({ port, msg: "", params: [], body: this.block(), loc: l, timer: true }); continue; }
        let key: string | undefined;
        if (this.accept("[")) { key = this.ident("the key name").v; this.expect("]"); }
        // `on m[k].t { … }`: the timer of a map entry (F3)
        if (key !== undefined && this.accept(".")) {
          const field = this.ident("the timer field").v;
          handlers.push({ port, msg: "", params: [], body: this.block(), loc: l, timer: true, key, field });
          continue;
        }
        this.expect("?");
        const msg = this.ident("the message name").v;
        const params: string[] = [];
        if (this.accept("(")) {
          if (!this.is(")")) { do { params.push(this.ident("the parameter name").v); } while (this.accept(",")); }
          this.expect(")");
        }
        // contextual (item 9): `from who`, the message's sender
        let from: string | undefined;
        if (this.is("from") && this.t.kind === "id") { this.p++; from = this.ident("a name for the sender").v; }
        handlers.push({ port, msg, params, body: this.block(), loc: l, ...(key !== undefined ? { key } : {}), ...(from !== undefined ? { from } : {}) });
      } else if (["fun", "function", "def", "fn", "func"].includes(this.t.v)) {
        this.err("syntax.no_functions", `there are no functions in the language: a component only has 'var' and 'on' handlers; repeat the logic in the handler or keep the result in a variable`);
      } else this.err("syntax.expected_component_item", `expected 'var', 'timer', 'read' or 'on', found '${this.t.v}'`, undefined, { values: { found: this.t.v } });
      this.accept(";");
    }
    return { kind: "component", name, service, ...(per ? { per } : {}), vars, timers, handlers, ...(reads.length ? { reads } : {}), loc };
  }

  private block(): Stmt[] {
    this.expect("{");
    const out: Stmt[] = [];
    while (!this.accept("}")) {
      out.push(this.stmt());
      this.accept(";");
    }
    return out;
  }

  private stmt(): Stmt {
    const loc = this.t.loc;
    if (this.accept("send")) {
      const port = this.ident("the port name").v;
      let key: Expr | undefined;
      if (this.accept("[")) { key = this.expr(); this.expect("]"); }
      this.expect("!");
      const msg = this.ident("the message name").v;
      const args: Expr[] = [];
      if (this.accept("(")) {
        if (!this.is(")")) { do { args.push(this.expr()); } while (this.accept(",")); }
        this.expect(")");
      }
      return { k: "send", port, msg, args, loc, ...(key ? { key } : {}) };
    }
    if (this.accept("if")) return this.ifRest(loc);
    // contextual (F3): `start m[k].t after D`, `start m[k].t at E`, `cancel m[k].t`
    if ((this.is("start") || this.is("cancel")) && this.ahead(1).kind === "id" && this.ahead(2).kind === "sym" && this.ahead(2).v === "[") {
      const start = this.is("start");
      this.p++;
      const timer = this.ident("the map").v;
      this.expect("[");
      const key = this.expr();
      this.expect("]");
      this.expect(".");
      const field = this.ident("the timer field").v;
      if (!start) return { k: "cancel", timer, key, field, loc };
      if (this.accept("after")) return { k: "start", timer, key, field, after: this.expr(), loc };
      if (!(this.is("at") && this.t.kind === "id")) this.err("syntax.expected_timer_start", `expected 'after D' or 'at E' after 'start ${timer}[…].${field}'`);
      this.p++;
      return { k: "start", timer, key, field, at: this.expr(), loc };
    }
    // contextual: `start T after D`, `start T at E`, `cancel T`
    if (this.is("start") && this.ahead(1).kind === "id" && (this.ahead(2).v === "after" || this.ahead(2).v === "at") && this.ahead(2).kind === "id") {
      this.p++;
      const timer = this.ident("the timer name").v;
      if (this.accept("after")) return { k: "start", timer, after: this.expr(), loc };
      this.p++;
      return { k: "start", timer, at: this.expr(), loc };
    }
    if (this.is("cancel") && this.ahead(1).kind === "id" && !(this.ahead(2).kind === "sym" && this.ahead(2).v === "=")) {
      this.p++;
      return { k: "cancel", timer: this.ident("the timer name").v, loc };
    }
    // F3: `for x in c { … }`, `remove m[k]`, `remove e from s`, `add e to s`
    if (this.accept("for")) {
      const x = this.ident("the loop variable").v;
      if (!(this.is("in") && this.t.kind === "id")) this.err("syntax.expected_in", `expected 'in' after 'for ${x}'`);
      this.p++;
      const coll = this.ident("the map or set").v;
      return { k: "for", x, coll, body: this.block(), loc };
    }
    if (this.is("remove") && !(this.ahead(1).kind === "sym" && ["=", "[", "."].includes(this.ahead(1).v))) {
      this.p++;
      // `remove m[k]`, unless `m[k].f` starts an element: `remove m[k].f from s`
      if (this.t.kind === "id" && this.ahead(1).v === "[") {
        const save = this.p;
        const coll = this.ident("a map").v;
        this.expect("[");
        const key = this.expr();
        this.expect("]");
        if (!this.is(".")) return { k: "remove", coll, key, loc };
        this.p = save;
      }
      const e = this.expr();
      if (!(this.is("from") && this.t.kind === "id")) this.err("syntax.remove_form", `expected 'remove m[k]' (a map entry) or 'remove e from s' (a set element)`);
      this.p++;
      return { k: "remove", coll: this.ident("the set").v, key: e, loc };
    }
    if (this.is("add") && !(this.ahead(1).kind === "sym" && ["=", "[", "."].includes(this.ahead(1).v))) {
      this.p++;
      const e = this.expr();
      if (!(this.is("to") && this.t.kind === "id")) this.err("syntax.add_form", `expected 'to' and a set after 'add …'`);
      this.p++;
      return { k: "add", set: this.ident("the set").v, e, loc };
    }
    const name = this.ident("a statement (assignment, 'send' or 'if')").v;
    if (this.accept("[")) {
      // `m[k] = { f: e, … }` or `m[k].f = e`
      const key = this.expr();
      this.expect("]");
      if (this.accept(".")) {
        const field = this.ident("the field name").v;
        this.expect("=");
        return { k: "setField", map: name, key, field, e: this.expr(), loc };
      }
      this.expect("=");
      this.expect("{");
      const fields: { name: string; e: Expr }[] = [];
      if (!this.is("}")) {
        do {
          const f = this.ident("the field name").v;
          this.expect(":");
          fields.push({ name: f, e: this.expr() });
        } while (this.accept(","));
      }
      this.expect("}");
      return { k: "put", map: name, key, fields, loc };
    }
    this.expect("=");
    return { k: "assign", name, e: this.expr(), loc };
  }

  private ifRest(loc: Loc): Stmt {
    const cond = this.expr();
    const then = this.block();
    let els: Stmt[] = [];
    if (this.accept("else")) {
      const l = this.t.loc;
      if (this.accept("if")) els = [this.ifRest(l)];
      else els = this.block();
    }
    return { k: "if", cond, then, else: els, loc };
  }

  // precedence: or < and < not < comparison < additive < unary
  private expr(): Expr { return this.orE(); }
  private orE(): Expr {
    let l = this.andE();
    while (this.is("or")) { const loc = this.t.loc; this.p++; l = { k: "bin", op: "or", l, r: this.andE(), loc }; }
    return l;
  }
  private andE(): Expr {
    let l = this.notE();
    while (this.is("and")) { const loc = this.t.loc; this.p++; l = { k: "bin", op: "and", l, r: this.notE(), loc }; }
    return l;
  }
  private notE(): Expr {
    if (this.is("not")) { const loc = this.t.loc; this.p++; return { k: "un", op: "not", e: this.notE(), loc }; }
    return this.cmpE();
  }
  private cmpE(): Expr {
    const l = this.addE();
    // contextual (F3): `e in c`
    if (this.is("in") && this.t.kind === "id" && this.ahead(1).kind === "id") {
      const loc = this.t.loc;
      this.p++;
      return { k: "in", e: l, coll: this.ident("a map or set").v, loc };
    }
    for (const op of ["==", "!=", "<=", ">=", "<", ">"]) {
      if (this.t.kind === "sym" && this.t.v === op) {
        const loc = this.t.loc;
        this.p++;
        return { k: "bin", op, l, r: this.addE(), loc };
      }
    }
    return l;
  }
  private addE(): Expr {
    let l = this.mulE();
    while (this.t.kind === "sym" && (this.t.v === "+" || this.t.v === "-")) {
      const loc = this.t.loc;
      const op = this.toks[this.p++].v;
      l = { k: "bin", op, l, r: this.mulE(), loc };
    }
    return l;
  }
  /** F4: `*`, `/` (truncating) and `%` (the sign of the dividend), above `+` and `-` */
  private mulE(): Expr {
    let l = this.unE();
    while (this.t.kind === "sym" && (this.t.v === "*" || this.t.v === "/" || this.t.v === "%")) {
      const loc = this.t.loc;
      const op = this.toks[this.p++].v;
      l = { k: "bin", op, l, r: this.unE(), loc };
    }
    return l;
  }
  private unE(): Expr {
    const loc = this.t.loc;
    if (this.t.kind === "sym" && this.t.v === "-") { this.p++; return { k: "un", op: "-", e: this.unE(), loc }; }
    return this.atom();
  }
  private atom(): Expr {
    const loc = this.t.loc;
    if (this.t.kind === "int") { this.p++; return { k: "int", v: this.safeInt(this.toks[this.p - 1].v), loc }; }
    if (this.t.kind === "dur") return { k: "dur", v: parseInt(this.toks[this.p++].v, 10), loc };
    if (this.t.kind === "date") { const text = this.toks[this.p++].v; return { k: "datelit", v: parseLocal(text) as number, text, loc }; }
    if (this.accept("true")) return { k: "bool", v: true, loc };
    if (this.accept("false")) return { k: "bool", v: false, loc };
    if (this.accept("none")) return { k: "none", loc };
    if (this.accept("(")) { const e = this.expr(); this.expect(")"); return e; }
    if (this.t.kind === "sym" && this.t.v === "!") {
      // a space before 'not' when a word or number may touch it on the left (`if!x` -> `if not x`); one more space is harmless
      const prev = this.toks[this.p - 1];
      const before = prev && prev.kind !== "sym" && prev.loc.line === this.t.loc.line ? " " : "";
      // 'not' starts an expression only (notE): as the operand of a comparison or arithmetic it needs parentheses,
      // so there the fix is the text alone, without an exact edit
      const operand = prev?.kind === "sym" && ["==", "!=", "<", "<=", ">", ">=", "+", "-", "*", "/", "%"].includes(prev.v);
      this.err("syntax.bang_not", `expected an expression, found '!': write 'not' to negate ('!' only appears in sends, as port!Msg)`, undefined, { fix: { text: "write 'not'", ...(operand ? {} : { edit: { line: this.t.loc.line, column: this.t.loc.col, length: 1, text: `${before}not ` } }) } });
    }
    // contextual (F3): `exists x in c: e`, `all …`, `count …`, `sum x in c: e [where w]`
    if (this.t.kind === "id" && ["exists", "all", "count", "sum"].includes(this.t.v) && this.ahead(1).kind === "id" && this.ahead(2).v === "in" && this.ahead(3).kind === "id" && this.ahead(4).v === ":") {
      const op = this.toks[this.p++].v as "exists" | "all" | "count" | "sum";
      const x = this.ident("the variable").v;
      this.p++;
      const coll = this.ident("the map or set").v;
      this.expect(":");
      const e = this.expr();
      if (op === "sum" && this.is("where") && this.t.kind === "id") { this.p++; return { k: "agg", op, x, coll, e, where: this.expr(), loc }; }
      return { k: "agg", op, x, coll, e, loc };
    }
    const name = this.ident("an expression").v;
    if (this.is("[") ) {
      // `m[k].f`
      this.p++;
      const key = this.expr();
      this.expect("]");
      this.expect(".");
      return { k: "field", map: name, key, field: this.ident("the field name").v, loc };
    }
    if (this.accept("(")) {
      const args: Expr[] = [];
      if (!this.is(")")) { do { args.push(this.expr()); } while (this.accept(",")); }
      this.expect(")");
      return { k: "call", name, args, loc };
    }
    return { k: "id", name, loc };
  }
}

export function parse(src: string, file?: string): Program {
  let toks: Tok[];
  try { toks = lex(src, file); } catch (e) { throw e instanceof LangError ? checkedEdit(e, src, file) : e; }
  return new Parser(toks, file).program();
}

/** parse with no check of the lexer's edits: the check of one edit parses the edited program once, and an error
 *  further on (another '&&') ends it there */
function parseRaw(src: string, file?: string): Program {
  const toks = lex(src, file);
  return new Parser(toks, file).program();
}

/** The lexer knows the right word for `&&` and `||` but not where it stands: `and` is no event of an event set
 *  (`never a?X && b?Y`). Its edit is kept when the edited program gets past it (it parses, or fails further on);
 *  otherwise only the advice in words stays. */
function checkedEdit(e: LangError, src: string, file?: string): LangError {
  const edit = e.coded?.fix?.edit;
  if (!edit) return e;
  const lines = src.split("\n");
  const at = lines.slice(0, edit.line - 1).reduce((a, l) => a + l.length + 1, 0) + edit.column - 1;
  const edited = src.slice(0, at) + edit.text + src.slice(at + edit.length);
  let ok = true;
  try { parseRaw(edited, file); } catch (e2) {
    // past the replaced text: a later line, or further on the same line
    ok = e2 instanceof LangError && (e2.loc.line > edit.line || (e2.loc.line === edit.line && e2.loc.col >= edit.column + edit.text.length));
  }
  if (ok) return e;
  const { edit: _dropped, ...advice } = e.coded!.fix!;
  return new LangError(e.phase, e.message, e.loc, e.file, { ...e.coded!, fix: advice });
}
