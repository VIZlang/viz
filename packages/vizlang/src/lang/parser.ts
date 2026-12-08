import {
  ComponentDecl, ContractDecl, Decl, Dir, EvDir, EventRef, Expr, Field, Handler, LangError, Loc,
  FaultDecl, MessageDecl, Program, Property, Scope, EventSet, ServiceDecl, Stmt, Transition, TypeRef, VarDecl,
} from "./ast.js";

type TokKind = "id" | "int" | "dur" | "sym" | "eof";
interface Tok { kind: TokKind; v: string; loc: Loc }

const SYMS = ["->", "..", "==", "!=", "<=", ">=", "{", "}", "(", ")", "[", "]", ":", ",", "=", "?", "!", "<", ">", "+", "-", ";", "~"];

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
        if (!(ms <= MAX_MS)) throw new LangError("syntax", `the duration ${src.slice(i, j + unit[1].length)} is above the largest, 2^47 ms`, loc, file);
        toks.push({ kind: "dur", v: String(ms), loc });
        adv(j + unit[1].length - i);
        continue;
      }
      toks.push({ kind: "int", v: src.slice(i, j), loc });
      adv(j - i);
      continue;
    }
    const sym = SYMS.find((s) => src.startsWith(s, i));
    if (!sym && c === "&") throw new LangError("syntax", `unexpected character '&': write 'and' instead of '&&'`, loc, file);
    if (!sym && c === "|") throw new LangError("syntax", `unexpected character '|': write 'or' instead of '||'`, loc, file);
    if (!sym) throw new LangError("syntax", `unexpected character '${c}'`, loc, file);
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
  private anonName(kind: "enum" | "opaque") {
    return `${kind}#${this.file && this.file !== "service" ? `${this.file}.` : ""}${++this.anon}`;
  }

  private get t() { return this.toks[this.p]; }
  /** the token `k` places ahead */
  private ahead(k: number) { return this.toks[Math.min(this.p + k, this.toks.length - 1)]; }
  private err(msg: string, loc: Loc = this.t.loc): never { throw new LangError("syntax", msg, loc, this.file); }
  private is(v: string) { return (this.t.kind === "sym" || this.t.kind === "id") && this.t.v === v; }
  private accept(v: string) { if (this.is(v)) { this.p++; return true; } return false; }
  private expect(v: string): Tok {
    if (!this.is(v)) this.err(`expected '${v}', found '${this.t.v}'`);
    return this.toks[this.p++];
  }
  private ident(what = "a name"): Tok {
    if (this.t.kind !== "id" || KEYWORDS.has(this.t.v)) this.err(`expected ${what}, found '${this.t.v}'`);
    return this.toks[this.p++];
  }
  private dur(what = "a duration"): number {
    if (this.t.kind !== "dur") this.err(`expected ${what} (an integer and a unit with no space: 250ms, 5s, 30min, 24h, 7d), found '${this.t.v}'`);
    return parseInt(this.toks[this.p++].v, 10);
  }
  private int(): number {
    let neg = false;
    if (this.accept("-")) neg = true;
    if (this.t.kind !== "int") this.err(`expected an integer, found '${this.t.v}'`);
    const v = parseInt(this.toks[this.p++].v, 10);
    return neg ? -v : v;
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
      else if (this.is("enum")) this.err(`a bare enum is not a declaration: write type Name = enum { A, B }`);
      else this.err(`expected 'type', 'contract', 'service' or 'component', found '${this.t.v}'`);
    }
    return { decls };
  }

  private typeRef(nameHint?: string): TypeRef {
    const loc = this.t.loc;
    if (this.accept("bool")) return { k: "bool" };
    if (this.accept("int")) {
      if (!this.is("[")) this.err(`int needs a range: write int[min..max], for example int[0..3]`);
      this.expect("[");
      const lo = this.int();
      this.expect("..");
      const hi = this.int();
      this.expect("]");
      if (hi < lo) this.err(`empty range int[${lo}..${hi}]`, loc);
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
    // contextual: `time[A..B]`, an instant in a window after arrival (a bare `time` is resolved by the typechecker)
    if (this.is("time") && this.ahead(1).v === "[") {
      this.p += 2;
      const lo = this.dur("the start of the window");
      this.expect("..");
      const hi = this.dur("the end of the window");
      this.expect("]");
      if (hi < lo) this.err(`empty window time[${lo}ms..${hi}ms]`, loc);
      return { k: "time", lo, hi };
    }
    const n = this.ident("a type");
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
    while (!this.accept("}")) {
      const l = this.t.loc;
      // contextual: `key` starts a declaration only when a name follows
      if (this.is("key") && this.ahead(1).kind === "id") {
        if (key) this.err(`contract '${name}' declares 'key' twice`);
        this.p++;
        if (this.is("exchange") && !(this.ahead(1).kind === "sym" && this.ahead(1).v === ":")) { this.p++; key = { exchange: true, loc: l }; }
        else {
          const kn = this.ident("the key name").v;
          this.expect(":");
          key = { name: kn, type: this.typeRef(), loc: l };
        }
      } else if (this.is("order") && (this.ahead(1).v === "fifo" || this.ahead(1).v === "none") && this.ahead(1).kind === "id") {
        // contextual: `order fifo` or `order none`
        if (order) this.err(`contract '${name}' declares 'order' twice`);
        this.p++;
        order = { none: this.toks[this.p++].v === "none", loc: l };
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
        if (queue < 1) this.err("queue must be at least 1", l);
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
          else this.err(`expected '?' or '!' after the state '${from}'`);
          const msg = this.ident("the message name").v;
          this.expect("->");
          const to = this.ident("the target state").v;
          transitions.push({ from, dir, msg, to, loc: tl, ...(after !== undefined ? { after } : {}) });
        }
      } else this.err(`expected 'message', 'queue', 'protocol' or 'idempotent', found '${this.t.v}'`);
      this.accept(";");
    }
    if (!initial) this.err(`the protocol of contract '${name}' does not declare 'initial'`, loc);
    return { kind: "contract", name, messages, queue, initial, transitions, idempotent, ...(key ? { key } : {}), ...(order ? { order } : {}), loc };
  }

  private event(): EventRef {
    const loc = this.t.loc;
    const port = this.ident("the port name").v;
    let key: string | undefined;
    if (this.accept("[")) { key = this.ident("the key name").v; this.expect("]"); }
    let dir: EvDir;
    if (this.accept("?")) dir = "?";
    else if (this.accept("!")) dir = "!";
    else if (this.accept("~")) dir = "~";
    else this.err(`expected '?' or '!' after the port '${port}'`);
    const msg = this.ident("the message name").v;
    const e: EventRef = { port, dir, msg, loc, ...(key !== undefined ? { key } : {}) };
    if (this.accept("(")) {
      const binds: (string | null)[] = [];
      do {
        const b = this.ident("a name for the field, or '_'").v;
        binds.push(b === "_" ? null : b);
      } while (this.accept(","));
      this.expect(")");
      e.binds = binds;
    }
    return e;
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
    this.err(`after the scope, expected 'never' or 'at_most', found '${this.t.v}'`);
  }

  /** contextual: `within D` after a property */
  private within(): { within?: number } {
    if (this.is("within") && this.ahead(1).kind === "dur") { this.p++; return { within: this.dur() }; }
    return {};
  }

  private property(): Property {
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
      this.err(`after 'after …', expected 'never', 'until', 'respond' or 'for', found '${this.t.v}'`);
    }
    // contextual: `first` is a word only before a port name (`first?M` is an event on a port named first)
    const first = this.is("first") && this.ahead(1).kind === "id";
    if (first) this.p++;
    const a = this.eventSet();
    this.expect("precedes");
    const each = this.accept("each");
    if (first && !each) this.err(`'first' needs 'precedes each': write first … precedes each …`);
    return { k: "precedes", a, b: this.eventSet(), each, ...(first ? { first } : {}), ...this.within() };
  }

  private service(loc: Loc): ServiceDecl {
    const name = this.ident("the service name").v;
    this.expect("{");
    const s: ServiceDecl = { kind: "service", name, ports: [], externals: [], properties: [], goals: [], faults: { loss: 0, dup: 0, list: [] }, loc };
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
            if (port.max !== undefined) this.err(`port '${pn}' declares 'max' twice`, ml);
            port.max = this.int();
            if (port.max < 1) this.err("max must be at least 1", ml);
          } else if (this.is("dedup") && !(this.ahead(1).kind === "sym" && this.ahead(1).v === ":")) {
            if (port.dedup) this.err(`port '${pn}' declares 'dedup' twice`);
            this.p++;
            port.dedup = true;
          } else break;
        }
        s.ports.push(port);
      } else if (this.is("time") && this.ahead(1).v === "{") {
        // contextual: `time { timer lag L }`
        if (s.time) this.err(`service '${name}' declares 'time' twice`);
        this.p += 2;
        if (!(this.is("timer") && this.ahead(1).v === "lag")) this.err(`expected 'timer lag' and a duration, for example time { timer lag 50ms }, found '${this.t.v}'`);
        this.p += 2;
        s.time = { lag: this.dur("the lag"), loc: l };
        this.expect("}");
      } else if (this.accept("external")) {
        const en = this.ident("the external name").v;
        const params = this.fields();
        this.expect(":");
        this.expect("bool");
        s.externals.push({ name: en, params, loc: l });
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
          let kind: FaultDecl["kind"];
          if (this.accept("loss")) kind = "loss";
          else if (this.accept("dup")) kind = "dup";
          else if (this.is("reorder") && this.ahead(1).kind === "int") { this.p++; kind = "reorder"; }
          else this.err(`expected 'loss', 'dup' or 'reorder', found '${this.t.v}'`);
          // contextual: `any` (loss only) and `on p, q`
          let n: number | "any";
          if (kind === "loss" && this.is("any") && this.ahead(1).kind !== "int") { this.p++; n = "any"; }
          else n = this.int();
          const f: FaultDecl = { kind, n, loc: fl };
          if (this.is("on") && this.ahead(1).kind === "id") {
            this.p++;
            f.on = [];
            do { const t = this.ident("a port name"); f.on.push({ name: t.v, loc: t.loc }); } while (this.is(",") && this.ahead(1).kind === "id" && !["loss", "dup", "reorder"].includes(this.ahead(1).v) && this.accept(","));
          }
          s.faults.list.push(f);
          // the 0.x forms keep their 0.x meaning: the last one written counts
          if (!f.on && typeof n === "number" && kind !== "reorder") s.faults[kind] = n;
          this.accept(",");
        }
      } else this.err(`expected 'provides', 'requires', 'external', 'property', 'goal', 'faults' or 'time', found '${this.t.v}'`);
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
    while (!this.accept("}")) {
      const l = this.t.loc;
      if (this.is("timer") && this.ahead(1).kind === "id") {
        // contextual: `timer T`
        this.p++;
        timers.push({ name: this.ident("the timer name").v, loc: l });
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
        this.expect("?");
        const msg = this.ident("the message name").v;
        const params: string[] = [];
        if (this.accept("(")) {
          if (!this.is(")")) { do { params.push(this.ident("the parameter name").v); } while (this.accept(",")); }
          this.expect(")");
        }
        handlers.push({ port, msg, params, body: this.block(), loc: l, ...(key !== undefined ? { key } : {}) });
      } else if (["fun", "function", "def", "fn", "func"].includes(this.t.v)) {
        this.err(`there are no functions in the language: a component only has 'var' and 'on' handlers; repeat the logic in the handler or keep the result in a variable`);
      } else this.err(`expected 'var', 'timer' or 'on', found '${this.t.v}'`);
      this.accept(";");
    }
    return { kind: "component", name, service, ...(per ? { per } : {}), vars, timers, handlers, loc };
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
    const name = this.ident("a statement (assignment, 'send' or 'if')").v;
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
    let l = this.unE();
    while (this.t.kind === "sym" && (this.t.v === "+" || this.t.v === "-")) {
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
    if (this.t.kind === "int") return { k: "int", v: parseInt(this.toks[this.p++].v, 10), loc };
    if (this.t.kind === "dur") return { k: "dur", v: parseInt(this.toks[this.p++].v, 10), loc };
    if (this.accept("true")) return { k: "bool", v: true, loc };
    if (this.accept("false")) return { k: "bool", v: false, loc };
    if (this.accept("none")) return { k: "none", loc };
    if (this.accept("(")) { const e = this.expr(); this.expect(")"); return e; }
    if (this.t.kind === "sym" && this.t.v === "!") this.err(`expected an expression, found '!': write 'not' to negate ('!' only appears in sends, as port!Msg)`);
    const name = this.ident("an expression").v;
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
  return new Parser(lex(src, file), file).program();
}
