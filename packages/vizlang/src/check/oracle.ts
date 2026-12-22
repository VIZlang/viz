// Entry point of the checker: parse and typecheck a service and a component, then explore every state.
import { externalCallBound } from "./bound.js";
import { LangError, Loc } from "../lang/ast.js";
import { parse } from "../lang/parser.js";
import { RService, buildModel, frontendPort, zonesRefused } from "../lang/typecheck.js";
import { CheckOptions, CheckResult, Searched, explore } from "./explore.js";
import { DslComponent } from "./impl.js";
import { RunOptions, RunResult, run } from "../run/run.js";
import { GenOptions, generateTs } from "../gen/ts.js";
import { type Finding, findingsText, validateModule } from "../gen/validate/index.js";

/** `external_call_bound` (PO9, Q2): the most external calls one run of each handler can make, for the handlers
 *  that call an external predicate; a bound above 2^53 - 1 is a decimal string. */
export type OracleResult = (CheckResult & Searched & { external_call_bound?: Record<string, number | string> }) | { result: "error"; errors: ReturnType<LangError["toJSON"]>[] };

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

/** Where a program first names zone `z` in a date type, or null */
function zoneAt(z: string, x: unknown, file: string): { loc: Loc; file: string } | null {
  if (!x || typeof x !== "object") return null;
  const o = x as { k?: unknown; zone?: { name: string; loc: Loc } };
  if (o.k === "date" && o.zone?.name === z) return { loc: o.zone.loc, file };
  for (const y of Object.values(x)) { const r = zoneAt(z, y, file); if (r) return r; }
  return null;
}

/** `viz gen` refusing the module it wrote (PO17, Q5): the validator found it is not an image of the component under the
 *  rules (docs/design/po17-proof.md), so it is not proved to compute what `viz run` computes. A bug of viz gen,
 *  never of the program. */
export interface GenRefused { result: "refused"; code: "gen.validation_failed"; message: string; findings: Finding[] }

/** Generates the TypeScript module of a component (`viz gen`), and validates the text before it is given back
 *  (PO17, G5): a module the validator rejects is refused. Syntax and type errors come back as an error result. */
export function generate(serviceSrc: string, componentSrc: string, opts: GenOptions = {}): { result: "generated"; code: string } | GenRefused | OracleResult {
  try {
    const model = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component"));
    const fp = frontendPort(model.service);
    if (fp) {
      const loc = parse(serviceSrc, "service").decls.flatMap((d) => d.kind === "service" ? d.ports : []).find((p) => p.name === fp.name)!.loc;
      throw new LangError("type", `viz gen does not generate a program with request clauses, reads or senders yet (port '${fp.name}'): the runtime does not enforce their rules, and the module would run without them; viz check and viz run take it`, loc, "service", { code: "gen.frontend_forms", values: { port: fp.name } });
    }
    // item 4, until its milestone M4: the module would compute the clock of a named zone under other rules
    if (model.service.tz) {
      const z = model.service.tz.zones[0];
      const at = zoneAt(z, parse(serviceSrc, "service"), "service") ?? zoneAt(z, parse(componentSrc, "component"), "component")!;
      throw new LangError("type", `viz gen does not generate a program with named zones yet: ${zonesRefused(z)}; viz check and viz run take it`, at.loc, at.file, { code: "gen.named_zones", values: { zone: z } });
    }
    const code = generateTs(model.service, model.component!, { ...opts, sources: { service: serviceSrc, component: componentSrc } });
    const { findings } = validateModule(model.service, model.component!, code, { runtime: opts.runtime, version: opts.version });
    if (findings.length) {
      const message = `viz gen wrote a module that its validator rejects (${findings.length} finding${findings.length === 1 ? "" : "s"}, the first: ${findingsText(findings.slice(0, 1))}); nothing is written. This is a bug of viz gen, not of the component: please report it with the two files.`;
      return { result: "refused", code: "gen.validation_failed", message, findings };
    }
    return { result: "generated", code };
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
