import { Expr, Stmt } from "../lang/ast.js";
import { RComponent, RService, RType, Value, typeName } from "../lang/typecheck.js";

/** A message a handler sent. `key`: the conversation's key, on a keyed port written `port[key]!Msg`. */
export interface Send { port: string; msg: string; args: Value[]; key?: Value }
/** What a handler run knows besides the variables and the message: the key of the conversation the message came in
 *  (`on port[x]?Msg`), the instance key of a `per` component, and where fresh values (`new`) come from. */
export interface RunContext { key?: Value; inst?: Value; fresh?: (type: string) => Value; clock?: HandlerClock }

/** An instant as a handler computes it (F5): `now` or a stored instant (a handle), plus `off` ms. */
export interface TimeRef { base: number | "now"; off: number }
/** What a handler asks of the clock. A stored instant is a handle: on a concrete clock the instant itself, in the
 *  checker a clock of the zone. */
export interface HandlerClock {
  /** a handle for the instant now + off */
  make(off: number): number;
  /** the comparison `a op b`; a choice in the checker */
  test(a: TimeRef, op: string, b: TimeRef): boolean;
}
/** A timer statement of a handler run, in order: `start T` with its deadline, or `cancel T`. */
export type TimerOp = { timer: string; at: TimeRef } | { timer: string; cancel: true };
export type Vars = Record<string, unknown>;

export class RuntimeErr extends Error {
  constructor(message: string, public where?: string) { super(message); }
}
/** Thrown by `choose` when the handler asks for an external result not yet decided. */
export class NeedChoice extends Error { constructor() { super("need-choice"); } }

export type Chooser = (name: string, args: Value[]) => boolean;

/** Uniform view of a component as the checker sees it (DslComponent below interprets a VIZ component). */
export interface ComponentImpl {
  /** the component's variables, in declaration order, with their types */
  variables(): { name: string; type: RType }[];
  /** the typechecked component, for the analysis of how values flow (see domains.ts) */
  declaration(): RComponent;
  init(): Vars;
  hasHandler(port: string, msg: string): boolean;
  /** Must not mutate `vars`; returns new vars and the sends in order. */
  run(vars: Vars, port: string, msg: string, args: Value[], choose: Chooser, ctx?: RunContext): { vars: Vars; sends: Send[]; timers?: TimerOp[] };
}

export function checkValue(t: RType, v: unknown, what: string): Value {
  switch (t.k) {
    case "bool":
      if (typeof v !== "boolean") throw new RuntimeErr(`${what} should be bool, it is ${JSON.stringify(v)}`);
      return v;
    case "int":
      if (typeof v !== "number" || !Number.isInteger(v)) throw new RuntimeErr(`${what} should be an integer, it is ${JSON.stringify(v)}`);
      if (v < t.lo || v > t.hi) throw new RuntimeErr(`${what} = ${v} is outside ${typeName(t)}`);
      return v;
    case "enum":
      if (typeof v !== "string" || !t.values.includes(v)) throw new RuntimeErr(`${what} should be one of ${t.values.join(", ")}, it is ${JSON.stringify(v)}`);
      return v;
    case "opaque":
      if (v === null || v === undefined) throw new RuntimeErr(`${what} is none (an opaque without a value) and cannot be sent`);
      if (typeof v !== "string" || !v.startsWith("#")) throw new RuntimeErr(`${what} should be an opaque value received in a message, it is ${JSON.stringify(v)}`);
      return v;
    case "time":
      if (v !== null && typeof v !== "number") throw new RuntimeErr(`${what} should be an instant, it is ${JSON.stringify(v)}`);
      return v;
    case "duration":
      if (typeof v !== "number" || !t.values.includes(v)) throw new RuntimeErr(`${what} should be one of the durations of ${t.name}, it is ${JSON.stringify(v)}`);
      return v;
  }
}

// ---------------------------------------------------------------- DSL interpreter

export class DslComponent implements ComponentImpl {
  private varType: Map<string, RType>;
  /** the types of the current handler's parameters */
  private paramType = new Map<string, RType>();
  private timerOps: TimerOp[] = [];
  constructor(private c: RComponent, private s: RService) {
    this.varType = new Map(c.vars.map((v) => [v.name, v.type]));
  }
  variables() { return this.c.vars.map((v) => ({ name: v.name, type: v.type })); }
  declaration() { return this.c; }
  init(): Vars {
    const o: Vars = {};
    for (const v of this.c.vars) o[v.name] = v.init;
    return o;
  }
  hasHandler(port: string, msg: string) { return this.c.handlers.has(`${port}?${msg}`); }

  private ctx: RunContext = {};
  run(vars: Vars, port: string, msg: string, args: Value[], choose: Chooser, ctx: RunContext = {}) {
    const h = this.c.handlers.get(`${port}?${msg}`)!;
    const env = new Map<string, Value>();
    this.ctx = ctx;
    this.timerOps = [];
    const fields = h.timer ? [] : this.s.portByName.get(port)!.contract.messages.get(msg)!.fields;
    this.paramType = new Map(h.params.map((p, i) => [p, fields[i].type]));
    if (this.c.per) env.set(this.c.per.name, ctx.inst ?? null);
    if (h.key !== undefined) env.set(h.key, ctx.key ?? null);
    h.params.forEach((p, i) => env.set(p, args[i]));
    const st: Vars = { ...vars };
    const sends: Send[] = [];
    this.exec(h.body, st, env, sends, choose);
    return this.timerOps.length ? { vars: st, sends, timers: this.timerOps } : { vars: st, sends };
  }

  private get clock(): HandlerClock {
    if (!this.ctx.clock) throw new Error("internal error: time without a clock");
    return this.ctx.clock;
  }
  /** Whether `e` is an instant: `now`, a variable or parameter of type time, or one of those plus or minus a duration. */
  private isTime(e: Expr, env: Map<string, Value>): boolean {
    if (e.k === "now") return true;
    if (e.k === "id") return (env.has(e.name) ? this.paramType.get(e.name) : this.varType.get(e.name))?.k === "time";
    return e.k === "bin" && (e.op === "+" || e.op === "-") && this.isTime(e.l, env);
  }
  /** An instant as `now` or a handle, plus an offset in ms; null when the stored instant is none. */
  private timeOf(e: Expr, st: Vars, env: Map<string, Value>, choose: Chooser): TimeRef | null {
    if (e.k === "now") return { base: "now", off: 0 };
    if (e.k === "bin") {
      const t = this.timeOf(e.l, st, env, choose);
      const d = this.eval(e.r, st, env, choose) as number;
      return t && { base: t.base, off: t.off + (e.op === "+" ? d : -d) };
    }
    const v = this.eval(e, st, env, choose);
    return v === null ? null : { base: v as number, off: 0 };
  }
  /** The handle an instant expression stores: a new one for `now ± D`, else the same handle. */
  private handleOf(e: Expr, st: Vars, env: Map<string, Value>, choose: Chooser): Value {
    if (e.k === "none") return null;
    const t = this.timeOf(e, st, env, choose);
    if (!t) return null;
    return t.base === "now" ? this.clock.make(t.off) : t.base;
  }

  private exec(stmts: Stmt[], st: Vars, env: Map<string, Value>, sends: Send[], choose: Chooser) {
    for (const s of stmts) {
      const where = `line ${s.loc.line}`;
      if (s.k === "start") {
        const at = s.after ? { base: "now" as const, off: this.eval(s.after, st, env, choose) as number } : this.timeOf(s.at!, st, env, choose);
        if (!at) throw new RuntimeErr(`'start ${s.timer} at': the instant is none`, where);
        this.timerOps.push({ timer: s.timer, at });
        continue;
      }
      if (s.k === "cancel") { this.timerOps.push({ timer: s.timer, cancel: true }); continue; }
      if (s.k === "assign" && this.varType.get(s.name)!.k === "time") {
        st[s.name] = this.handleOf(s.e, st, env, choose);
        continue;
      }
      if (s.k === "assign") {
        const v = this.eval(s.e, st, env, choose);
        const t = this.varType.get(s.name)!;
        // an opaque variable may hold none (it starts there, see docs/spec.md); only sending none is an error
        try { st[s.name] = t.k === "opaque" && (v === null || v === undefined) ? null : checkValue(t, v, `'${s.name}'`); }
        catch (e) { if (e instanceof RuntimeErr) e.where = where; throw e; }
      } else if (s.k === "send") {
        const contract = this.s.portByName.get(s.port)!.contract;
        const msg = contract.messages.get(s.msg)!;
        let key: Value | undefined;
        if (s.key) {
          const kv = this.eval(s.key, st, env, choose);
          try { key = checkValue(contract.key!.type, kv, `the key of ${s.port}!${s.msg}`); }
          catch (e) { if (e instanceof RuntimeErr) e.where = where; throw e; }
        }
        const args = s.args.map((a, i) => {
          const v = this.eval(a, st, env, choose);
          try { return checkValue(msg.fields[i].type, v, `field '${msg.fields[i].name}' of ${s.port}!${s.msg}`); }
          catch (e) { if (e instanceof RuntimeErr) e.where = where; throw e; }
        });
        sends.push(key === undefined ? { port: s.port, msg: s.msg, args } : { port: s.port, msg: s.msg, args, key });
      } else if (s.k === "if") {
        const c = this.eval(s.cond, st, env, choose);
        this.exec(c ? s.then : s.else, st, env, sends, choose);
      }
    }
  }

  private eval(e: Expr, st: Vars, env: Map<string, Value>, choose: Chooser): Value {
    switch (e.k) {
      case "int": return e.v;
      case "bool": return e.v;
      case "none": return null;
      case "id":
        if (env.has(e.name)) return env.get(e.name)!;
        if (e.name in st) return st[e.name] as Value;
        return e.name; // enum literal
      case "call": return choose(e.name, e.args.map((a) => this.eval(a, st, env, choose)));
      case "new":
        if (!this.ctx.fresh) throw new Error("internal error: 'new' without a source of fresh values");
        return this.ctx.fresh(e.type!);
      case "dur": return e.v;
      case "now": throw new Error("internal error: 'now' outside a comparison or an assignment");
      case "un": {
        const v = this.eval(e.e, st, env, choose);
        return e.op === "not" ? !v : -(v as number);
      }
      case "bin": {
        if (e.op === "and") return (this.eval(e.l, st, env, choose) as boolean) && (this.eval(e.r, st, env, choose) as boolean);
        if (e.op === "or") return (this.eval(e.l, st, env, choose) as boolean) || (this.eval(e.r, st, env, choose) as boolean);
        if (["==", "!=", "<", "<=", ">", ">="].includes(e.op) && (this.isTime(e.l, env) || this.isTime(e.r, env))) {
          // an instant compared with none, or two instants (one of them `now`, F5)
          if (e.l.k === "none" || e.r.k === "none") {
            const t = this.timeOf(e.l.k === "none" ? e.r : e.l, st, env, choose);
            return e.op === "==" ? t === null : t !== null;
          }
          const a = this.timeOf(e.l, st, env, choose), b = this.timeOf(e.r, st, env, choose);
          if (!a || !b) throw new RuntimeErr(`an instant compared with '${e.op}' is none; test it with '== none' first`);
          return this.clock.test(a, e.op, b);
        }
        const l = this.eval(e.l, st, env, choose), r = this.eval(e.r, st, env, choose);
        switch (e.op) {
          case "+": return (l as number) + (r as number);
          case "-": return (l as number) - (r as number);
          case "==": return l === r;
          case "!=": return l !== r;
          case "<": return (l as number) < (r as number);
          case "<=": return (l as number) <= (r as number);
          case ">": return (l as number) > (r as number);
          case ">=": return (l as number) >= (r as number);
        }
        throw new Error(`operator ${e.op}`);
      }
    }
  }
}
