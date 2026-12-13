// The registry of codes (item 10): every area's table, merged.
import { SYNTAX } from "./syntax.js";
import { TYPE } from "./type.js";
import { RUNTIME } from "./runtime.js";
import { CLI, LIMIT, STOP, TRACE, WARNING } from "./other.js";
import type { CodeInfo, Fix } from "./types.js";

export type { Area, CodeInfo, Fix } from "./types.js";

export const CODES = { ...SYNTAX, ...TYPE, ...RUNTIME, ...LIMIT, ...WARNING, ...STOP, ...TRACE, ...CLI } as const satisfies Record<string, CodeInfo>;
export type Code = keyof typeof CODES;
export type SyntaxCode = keyof typeof SYNTAX;
export type TypeCode = keyof typeof TYPE;
export type RuntimeCode = keyof typeof RUNTIME;
export type LimitCode = keyof typeof LIMIT;
export type WarningCode = keyof typeof WARNING;
export type StopCode = keyof typeof STOP;
export type TraceCode = keyof typeof TRACE;

/** What a coded error adds to its JSON, after the keys it had: its code, the rule it is about, its values, its fix. */
export interface Coded { code: Code; values?: Record<string, unknown>; fix?: Fix }
export function codedJSON(c: Coded): { code: Code; rule: string; values?: Record<string, unknown>; fix?: Fix } {
  return { code: c.code, rule: (CODES as Record<string, CodeInfo>)[c.code].rule, ...(c.values ? { values: c.values } : {}), ...(c.fix ? { fix: c.fix } : {}) };
}

/** The code of a runtime_error, as the keys a violation adds after its own (item 10): from a RuntimeErr's `coded`,
 *  or from a step's violation. Nothing for another error. */
export function errorCode(c: { code?: RuntimeCode; values?: Record<string, unknown> } | undefined): { code?: RuntimeCode; values?: Record<string, unknown> } {
  // a host's own RuntimeError may carry anything: only a code of the registry, and values that are plain JSON (a
  // copy), reach a result, so that an HTTP reply can always be written
  if (!c || typeof c.code !== "string" || !Object.hasOwn(RUNTIME, c.code)) return {};
  let values: Record<string, unknown> | undefined;
  if (c.values !== undefined) {
    try {
      const v = JSON.parse(JSON.stringify(c.values)) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) values = v as Record<string, unknown>;
    } catch { values = undefined; }
  }
  return { code: c.code, ...(values ? { values } : {}) };
}
