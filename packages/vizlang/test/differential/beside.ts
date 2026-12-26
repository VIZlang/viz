// The generated module run beside the interpreter, for the programs of item 9 (run-timed.ts --frontend): each run of a
// handler and each read that the search makes is made again by the module `viz gen` writes, given the same variables,
// arguments, key and instance, and the answers the clock and `new` gave the interpreter, in their order. The two must ask
// the same and end alike: the same variables, sends and timers, the same value, or the same error (its message, code and
// `where`), or stop at the same choice. So the rules and the cells of frontend-rules.ts hold for the module too.
import ts from "typescript";
import type { Chooser, ComponentImpl, HandlerClock, RunContext, Vars } from "../../src/check/impl.js";
import { RuntimeErr } from "../../src/check/impl.js";
import { generateTs } from "../../src/gen/ts.js";
import { validateModule } from "../../src/gen/validate/index.js";
import type { RComponent, RService, Value } from "../../src/lang/typecheck.js";
import * as runtime from "../../src/runtime/index.js";

/** a value as text, with -0, which JSON writes as 0, NaN and the infinities (null), a bigint and undefined told apart, and
 *  from every string, which has a mark: `undefined` may be a value of an enum */
const text = (x: unknown) => JSON.stringify(x, (_k, v: unknown) => (typeof v === "string" ? `'${v}` : typeof v === "bigint" ? `${v}n` : v === undefined ? "undefined" : typeof v === "number" && (Object.is(v, -0) || !Number.isFinite(v)) ? `number ${Object.is(v, -0) ? "-0" : v}` : v));
/** what a run or a read did, as text */
const ended = (f: () => unknown): string => {
  try { return text(f()); } catch (e) {
    return e instanceof RuntimeErr ? `error ${JSON.stringify([e.message, e.code, e.where, e.coded?.values])}` : `stops: ${(e as Error).message}`;
  }
};

/** The module of a program, and how it differs from the interpreter: "" while it does not. `runs`: the runs compared. */
export class Beside {
  differs = "";
  runs = 0;
  private readonly module: Pick<ComponentImpl, "run" | "read">;
  /** `edit`: a change of the module's text, for a mutation of this comparison */
  constructor(service: RService, component: RComponent, edit: (code: string) => string = (c) => c) {
    const code = generateTs(service, component), { findings } = validateModule(service, component, code);
    if (findings.length) this.differs = `the validator refuses the module: ${JSON.stringify(findings[0])}`;
    const js = ts.transpileModule(edit(code), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const out: { generated?: runtime.Generated } = {};
    new Function("exports", "require", js)(out, () => runtime);
    this.module = runtime.componentImpl(out.generated!);
  }
  private compare(what: string, theirs: string, mine: string) {
    this.runs++;
    if (theirs !== mine) this.differs ||= `the module's ${what}: ${mine}; the interpreter's: ${theirs}`;
  }
  /** runs `own`, the interpreter, with its context watched, and then the module on what it was given and answered */
  run<T>(own: (choose: Chooser, ctx: RunContext) => T, vars: Vars, port: string, msg: string, args: Value[], choose: Chooser, ctx: RunContext): T {
    const log: { ask: string; got?: unknown; threw?: unknown }[] = [];
    const watch = <A extends unknown[], R>(name: string, f: (...a: A) => R) => (...a: A): R => {
      const x: (typeof log)[number] = { ask: text([name, ...a]) };
      log.push(x);
      try { const r = f(...a); x.got = r; return r; } catch (e) { x.threw = e; throw e; }
    };
    const answer = (name: string) => (...a: unknown[]): never => {
      const x = log[at++], ask = text([name, ...a]);
      if (!x || x.ask !== ask) throw new Error(`asks ${ask}, where the interpreter asked ${x?.ask ?? "nothing"}`);
      if ("threw" in x) throw x.threw;
      return x.got as never;
    };
    let at = 0;
    const context = (w: (name: string, f: never) => unknown): RunContext => ({ ...ctx,
      ...(ctx.fresh ? { fresh: w("new", ctx.fresh as never) as RunContext["fresh"] } : {}),
      ...(ctx.clock ? { clock: { make: w("make", ctx.clock.make.bind(ctx.clock) as never), test: w("test", ctx.clock.test.bind(ctx.clock) as never) } as HandlerClock } : {}) });
    const before = JSON.stringify(vars), given = [...args];
    let result: { v: T } | null = null, error: unknown;
    const theirs = ended(() => { try { result = { v: own(watch("call", choose), context(watch as never)) }; return result.v; } catch (e) { error = e; throw e; } });
    const mine = ended(() => this.module.run(JSON.parse(before) as Vars, port, msg, given, answer("call") as Chooser, context((name) => answer(name))));
    this.compare(`${port}?${msg}(${JSON.stringify(given)}) on ${before}`, theirs, at < log.length ? `${mine}, after ${at} of ${log.length} questions` : mine);
    if (result === null) throw error;
    return (result as { v: T }).v;
  }
  read(own: () => Value, vars: Vars, name: string, args: Value[], inst?: Value): Value {
    let v: Value = null, error: unknown;
    const theirs = ended(() => { try { return (v = own()); } catch (e) { error = e ?? new Error("nothing thrown"); throw e; } });
    this.compare(`@${name}(${JSON.stringify(args)}) on ${JSON.stringify(vars)}`, theirs, ended(() => this.module.read!(vars, name, args, inst)));
    if (error !== undefined) throw error;
    return v;
  }
}
