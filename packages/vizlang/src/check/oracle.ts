// Entry point of the checker: parse and typecheck a service and a component, then explore every state.
import { externalCallBound } from "./bound.js";
import { LangError } from "../lang/ast.js";
import { parse } from "../lang/parser.js";
import { RService, buildModel } from "../lang/typecheck.js";
import { CheckOptions, CheckResult, explore } from "./explore.js";
import { DslComponent } from "./impl.js";
import { RunOptions, RunResult, run } from "../run/run.js";
import { GenOptions, generateTs } from "../gen/ts.js";

/** `external_call_bound` (PO9, Q2): the most external calls one run of each handler can make, for the handlers
 *  that call an external predicate; a bound above 2^53 - 1 is a decimal string. */
export type OracleResult = (CheckResult & { external_call_bound?: Record<string, number | string> }) | { result: "error"; errors: ReturnType<LangError["toJSON"]>[] };

/** Ends the idle threads of the parallel search (the option `workers`): `check` keeps one pool of workers, for the
 *  last number of workers used, so that the next check with that number does not start them again. The pool does
 *  not keep the process alive; this frees its threads and memory. Synchronous: it returns once the pool's threads (and
 *  those of any pool ended before) have exited, or after ten seconds. A later check makes a new pool. */
export { disposePools as disposeWorkers } from "./par.js";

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
    // the parallel search's workers build the program again from its texts: always the two texts checked here (a
    // caller's `sources` are not taken, so they cannot name another program)
    const o = opts.workers !== undefined ? { ...opts, sources: { service: serviceSrc, component: componentSrc } } : opts;
    const r = explore(model.service, new DslComponent(model.component!, model.service), o);
    // PO9, Q2: the most external calls one run of each handler can make (an additive key, only when some handler
    // calls an external predicate)
    const bound = externalCallBound(model.component!);
    return Object.keys(bound).length ? { ...r, external_call_bound: bound } : r;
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
