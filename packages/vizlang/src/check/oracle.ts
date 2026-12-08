// Entry point of the checker: parse and typecheck a service and a component, then explore every state.
import { LangError } from "../lang/ast.js";
import { parse } from "../lang/parser.js";
import { RService, buildModel } from "../lang/typecheck.js";
import { CheckOptions, CheckResult, explore } from "./explore.js";
import { DslComponent } from "./impl.js";
import { RunOptions, RunResult, run } from "../run/run.js";
import { GenOptions, generateTs } from "../gen/ts.js";

export type OracleResult = CheckResult | { result: "error"; errors: ReturnType<LangError["toJSON"]>[] };

/** Parses and typechecks a service file alone. Throws LangError. */
export function loadService(serviceSrc: string): RService {
  return buildModel(parse(serviceSrc, "service"), null).service;
}

/** Checks a component against a service. Syntax and type errors come back as `{ result: "error" }`. */
export function check(serviceSrc: string, componentSrc: string, opts: CheckOptions = {}): OracleResult {
  try {
    const spec = parse(serviceSrc, "service");
    const comp = parse(componentSrc, "component");
    const model = buildModel(spec, comp);
    return explore(model.service, new DslComponent(model.component!, model.service), opts);
  } catch (e) {
    if (e instanceof LangError) return { result: "error", errors: [e.toJSON()] };
    throw e;
  }
}

/** Generates the TypeScript module of a component (`viz gen`). Syntax and type errors come back as an error result. */
export function generate(serviceSrc: string, componentSrc: string, opts: GenOptions = {}): { result: "generated"; code: string } | OracleResult {
  try {
    const model = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component"));
    return { result: "generated", code: generateTs(model.service, model.component!, { ...opts, sources: { service: serviceSrc, component: componentSrc } }) };
  } catch (e) {
    if (e instanceof LangError) return { result: "error", errors: [e.toJSON()] };
    throw e;
  }
}

/** Runs a component with its service (`viz run`): replays `opts.trace`, then with a seed goes on pseudo-randomly.
 *  Syntax and type errors come back as `{ result: "error" }`. */
export function runComponent(serviceSrc: string, componentSrc: string, opts: RunOptions = {}): RunResult | OracleResult {
  try {
    const model = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component"));
    return run(model.service, new DslComponent(model.component!, model.service), opts);
  } catch (e) {
    if (e instanceof LangError) return { result: "error", errors: [e.toJSON()] };
    throw e;
  }
}
