// `viz trace check`: the checker on the texts of a service, a component and a trace's files. It adds to ./index.ts what only a command
// needs: the two programs are parsed, the trace is one of this program, and of one instance the run that was found is given.
import { LangError } from "../lang/ast.js";
import { parse } from "../lang/parser.js";
import { buildModel } from "../lang/typecheck.js";
import { alone, checkRead, malformedReport, otherProgram, readTrace, type RunStep, type TraceFile, type TraceOptions, type TraceReport } from "./index.js";

export interface TraceCheckOptions extends Pick<TraceOptions, "limit"> {
  /** check this instance alone */
  instance?: string;
  /** give the run that explains the instance, or its entries up to where it stopped (the only one of the trace, where `instance` names none) */
  witness?: boolean;
}
/** The run that explains an instance, in the form that `viz run --trace` takes: with dates, its first step says where it starts */
export interface TraceWitness { instance: string; steps: (RunStep | { step: 0; start: string })[] }
export type TraceCheckResult = (TraceReport & { code?: "trace.malformed" }) | { result: "error"; errors: ReturnType<LangError["toJSON"]>[] } | { result: "error"; message: string; code: "trace.other_program" | "trace.no_instance" };

export function traceCheck(serviceSrc: string, componentSrc: string, files: TraceFile[], o: TraceCheckOptions = {}): { report: TraceCheckResult; witness?: TraceWitness } {
  let model: ReturnType<typeof buildModel>;
  try { model = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component")); } catch (e) {
    if (e instanceof LangError) return { report: { result: "error", errors: [e.toJSON()] } };
    throw e;
  }
  const { service } = model, component = model.component!, t = readTrace(files, alone(service)), error = (code: "trace.other_program" | "trace.no_instance", message: string) => ({ report: { result: "error" as const, message, code } });
  if (t.k === "malformed") return { report: { ...malformedReport(t, files.length), code: "trace.malformed" } };
  const other = otherProgram(service, component, t);
  if (other) return error("trace.other_program", other);
  const { instance: x } = o;
  if (x !== undefined && !t.instances.has(x)) return error("trace.no_instance", `the trace has no instance '${x}'`);
  if (x === undefined && o.witness && t.instances.size !== 1) return error("trace.no_instance", `the run of one instance can be given, and the trace has ${t.instances.size}: name one with --instance`);
  let witness: TraceWitness | undefined;
  const report = checkRead(service, component, x === undefined ? t : { ...t, instances: new Map([[x, t.instances.get(x)!]]) }, files.length, {
    limit: o.limit, each: (instance, c) => { if (o.witness && (c.k === "accepted" || c.k === "stopped")) witness = { instance, steps: [...(c.run.start !== undefined ? [{ step: 0 as const, start: c.run.start }] : []), ...c.run.steps] }; },
  });
  return { report, ...(witness ? { witness } : {}) };
}
