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

/** The longest string a host error's value may be and still reach a result (errorCode). */
export const MAX_VALUE_TEXT = 1024;

/** The `coded` of an error, read in a guard: a host's error may have a getter that throws, and then it has none. */
export function codedOf(e: unknown): { code?: RuntimeCode; values?: Record<string, unknown> } | undefined {
  try { return (e as { coded?: { code?: RuntimeCode; values?: Record<string, unknown> } } | null)?.coded; } catch { return undefined; }
}

/** The code of a runtime_error, as the keys a violation adds after its own (item 10): from a RuntimeErr's `coded`,
 *  or from a step's violation. Nothing for another error. */
export function errorCode(c: { code?: RuntimeCode; values?: Record<string, unknown> } | undefined): { code?: RuntimeCode; values?: Record<string, unknown> } {
  // a host's own RuntimeError may carry anything: only a code of the registry, and of its values only those the
  // registry names for that code, each a string, a finite number or a boolean, reach a result. An HTTP reply can
  // always be written, and a host's other data is never sent to a caller or kept for replay. Only the named keys
  // are read (no serialization of the whole object: no work, getter or toJSON for data that is dropped).
  // each property is read once, in a guard (a getter may throw, a toJSON may change the object), and the code
  // returned is the one checked
  let code: unknown;
  try { code = c?.code; } catch { return {}; }
  if (typeof code !== "string" || !Object.hasOwn(RUNTIME, code)) return {};
  const named: readonly string[] = (RUNTIME[code as RuntimeCode] as { values?: readonly string[] }).values ?? [];
  let values: Record<string, unknown> | undefined;
  if (named.length) {
    // every look at the host's object is in a guard (a revoked Proxy throws even on Array.isArray); a failure keeps
    // the code and drops the values
    let raw: unknown, record = false;
    try { raw = c!.values; record = !!raw && typeof raw === "object" && !Array.isArray(raw); } catch { record = false; }
    if (record) {
      const kept: Record<string, unknown> = {};
      for (const k of named) {
        let x: unknown;
        try { if (!Object.hasOwn(raw as object, k)) continue; x = (raw as Record<string, unknown>)[k]; } catch { continue; }
        // a string is at most MAX_VALUE_TEXT characters: a value names a collection, a key or an external, and a
        // longer one is dropped rather than sent and kept for replay
        if ((typeof x === "string" && x.length <= MAX_VALUE_TEXT) || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x))) kept[k] = x;
      }
      if (Object.keys(kept).length) values = kept;
    }
  }
  return { code: code as RuntimeCode, ...(values ? { values } : {}) };
}
