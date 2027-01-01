// PO17 (docs/design/po17-proof.md, method (a), 3.1; the lemmas in docs/design/po17-lemmas.md): the validator of the
// module `viz gen` writes. The text is parsed back with the parser of the generated subset (parse.ts), and each
// handler is checked to be an image of the source handler under the relation R, one rule per construct (R1 to R69 of
// 4.1). A rule is a template with holes (`$name`, written in the subset and parsed with the same parser) and a side
// condition; the holes are matched against the sub-terms of the source, recursively.
//
// The validator is not a second generator: each choice is decided from the interpreter's definitions
// (src/check/impl.ts: which name a name is, whether an expression is an instant or a timeline value, a date, an
// ordered value), and a choice is accepted when it is correct, not only when it is the generator's: an exact helper
// always, plain arithmetic only within the validator's own interval bounds (V7, with SC-F1 of the lemmas' finding
// F1), `x.arg` on any argument of an external, the bare argument only when it is never beyond 2^53.
//
// A module with no finding is, by V13, a module whose handlers compute the interpreter's observation (PO17-C), and
// whose data are the source's (PO17-D).
import type { Expr, Handler, Stmt } from "../../lang/ast.js";
import type { RComponent, RReadDef, RService, RType } from "../../lang/typecheck.js";
import { fromData, inModule } from "../model.js";
import { VERSION } from "../../version.js";
import { type Node, type Stmt as JStmt, type Top, SubsetError, parseExpr, parseModule, parseStmt } from "./parse.js";

/** A rule the module breaks: `rule` (R1 to R69 of po17-proof.md 4.1, or `subset` for text outside the parser's
 *  subset), the handler's key (null for the module's data), the line of the construct in the .viz component (null
 *  when there is none), and what is wrong. */
export interface Finding { rule: string; handler: string | null; line: number | null; message: string }
export interface Validation {
  findings: Finding[];
  /** how many times each rule was applied (rule coverage, G4) */
  rules: Map<string, number>;
  /** the handlers checked */
  handlers: number;
}
export interface ValidateOptions {
  /** the runtime the module must import (default "vizlang/runtime") */
  runtime?: string;
  /** the version the module must export (default this package's) */
  version?: string;
}

type Coll = Extract<RType, { k: "map" | "set" }>;
type MapT = Extract<RType, { k: "map" }>;
type Iv = [bigint, bigint] | null;
type Sub = Expr | ((n: Node) => boolean);

/** The helpers the rules name (V4): the runtime's, each the interpreter's own function or the step's checks. */
export const HELPERS: ReadonlySet<string> = new Set(["checkAssign", "checkSend", "checkField", "checkKey", "collHas", "collKeys", "collRemove", "collSize", "entryIf", "entryOf", "mapPut", "setAdd", "sumOf", "iabs", "iadd", "idiv", "imax", "imin", "imod", "imul", "ineg", "isub", "roundDiv", "calendar", "dateBin", "ordLess", "checkRead"]);
const MAXB = BigInt(Number.MAX_SAFE_INTEGER);
const CMP = ["==", "!=", "<", "<=", ">", ">="];
const js = (v: unknown) => JSON.stringify(v);

class NotData extends Error {}
/** The value of a literal of plain data (V3): objects with keys that are not `__proto__`, each once, arrays, strings,
 *  numbers, booleans and null. */
function data(n: Node): unknown {
  switch (n.t) {
    case "num": case "str": case "lit": return n.v;
    case "un": if (n.op === "-" && n.e.t === "num" && n.e.v !== 0) return -n.e.v; break;
    case "arr": return n.els.map(data);
    case "obj": {
      const o: Record<string, unknown> = {};
      for (const p of n.props) {
        if (p.short || p.k === "__proto__" || Object.hasOwn(o, p.k)) throw new NotData();
        o[p.k] = data(p.v);
      }
      return o;
    }
  }
  throw new NotData();
}
const dataOf = (n: Node | undefined): { ok: true; v: unknown } | { ok: false } => {
  if (!n) return { ok: false };
  try { return { ok: true, v: data(n) }; } catch (e) { if (e instanceof NotData) return { ok: false }; throw e; }
};
/** Equality of plain data, keys in any order, `undefined` keys ignored, numbers by Object.is. */
function deepEq(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return Object.is(a, b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => deepEq(x, (b as unknown[])[i]));
  const ka = Object.keys(a).filter((k) => (a as never)[k] !== undefined).sort();
  const kb = Object.keys(b).filter((k) => (b as never)[k] !== undefined).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && deepEq((a as never)[k], (b as never)[k]));
}
/** The same, with the keys of records in the same order (an `init`, V11). */
function orderedEq(a: unknown, b: unknown): boolean {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return Object.is(a, b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && orderedEq((a as never)[k], (b as never)[k]));
}
/** A source position, `{ line, col }`: the value of a record's `loc` that the data leaves out. */
const isPos = (v: unknown): boolean => {
  if (v === null || typeof v !== "object" || Array.isArray(v) || v instanceof Map || v instanceof Set) return false;
  const ks = Object.keys(v);
  return ks.length === 2 && typeof (v as { line?: unknown }).line === "number" && typeof (v as { col?: unknown }).col === "number";
};
/** The service as the typechecker gives it, without `undefined` keys, the source positions (a `loc` key whose value is
 *  a position) and, on the service record itself, the derived index `portByName` (the generator omits it and
 *  serviceFromData rebuilds it from `ports`, which R65 compares). Every other own key is kept, a `__proto__` key as
 *  data, not as a prototype, so that a record keyed by port names that lost an entry differs (F4 of po17-o7.md). */
const plain = (x: unknown, top = false): unknown => {
  if (x instanceof Map) return new Map([...x].map(([k, v]) => [plain(k), plain(v)]));
  if (x instanceof Set) return new Set([...x].map((v) => plain(v)));
  if (Array.isArray(x)) return x.map((v) => plain(v));
  if (x && typeof x === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) {
      if (v === undefined || (k === "loc" && isPos(v)) || (top && k === "portByName" && v instanceof Map)) continue;
      Object.defineProperty(o, k, { value: plain(v), enumerable: true, writable: true, configurable: true });
    }
    return o;
  }
  return x;
};
/** Equality of the service data: maps, sets and arrays in order, records by their keys in order (V3). */
function eqData(a: unknown, b: unknown): boolean {
  if (a instanceof Map || b instanceof Map) return a instanceof Map && b instanceof Map && eqData([...a], [...b]);
  if (a instanceof Set || b instanceof Set) return a instanceof Set && b instanceof Set && eqData([...a], [...b]);
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => eqData(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && eqData((a as never)[k], (b as never)[k]));
  }
  return Object.is(a, b);
}

/** Structural unification of template `t` with generated `g` (both after erasure): an identifier `$x` of the template
 *  binds the generated sub-tree, the same each time it occurs. */
function unify(t: unknown, g: unknown, b: Map<string, Node>): boolean {
  if (Array.isArray(t)) return Array.isArray(g) && t.length === g.length && t.every((x, i) => unify(x, g[i], b));
  if (t !== null && typeof t === "object") {
    const o = t as Record<string, unknown>;
    if (o.t === "id" && typeof o.v === "string" && o.v.startsWith("$")) {
      const had = b.get(o.v);
      if (had) return same(had, g);
      if (g === null || typeof g !== "object" || Array.isArray(g)) return false;
      b.set(o.v, g as Node);
      return true;
    }
    if (g === null || typeof g !== "object" || Array.isArray(g)) return false;
    const h = g as Record<string, unknown>;
    if (o.t !== h.t) return false;
    for (const k of Object.keys(o)) if (k !== "ln" && !unify(o[k], h[k], b)) return false;
    return true;
  }
  return t === g;
}
/** Equality of two generated trees (no holes). */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a !== null && typeof a === "object") {
    if (b === null || typeof b !== "object" || Array.isArray(b)) return false;
    const o = a as Record<string, unknown>, h = b as Record<string, unknown>;
    return Object.keys(o).every((k) => k === "ln" || same(o[k], h[k]));
  }
  return a === b;
}
const exprTpl = new Map<string, Node>(), stmtTpl = new Map<string, JStmt>();
const tplE = (s: string) => { let n = exprTpl.get(s); if (!n) { n = parseExpr(s); exprTpl.set(s, n); } return n; };
const tplS = (s: string) => { let n = stmtTpl.get(s); if (!n) { n = parseStmt(s); stmtTpl.set(s, n); } return n; };
/** Every identifier of a tree. */
function idsOf(x: unknown, out: Set<string>): Set<string> {
  if (Array.isArray(x)) for (const y of x) idsOf(y, out);
  else if (x !== null && typeof x === "object") {
    const o = x as Record<string, unknown>;
    if (o.t === "id" && typeof o.v === "string") out.add(o.v);
    for (const k of Object.keys(o)) if (k !== "ln") idsOf(o[k], out);
  }
  return out;
}

/** Validates `code`, the module written for `component` of `service`. */
export function validateModule(service: RService, component: RComponent, code: string, opts: ValidateOptions = {}): Validation {
  const findings: Finding[] = [];
  const rules = new Map<string, number>();
  const use = (r: string) => rules.set(r, (rules.get(r) ?? 0) + 1);
  const fail = (rule: string, handler: string | null, line: number | null, message: string) => { findings.push({ rule, handler, line, message }); return false; };
  let tops: Top[];
  try { tops = parseModule(code); } catch (e) {
    if (!(e instanceof SubsetError)) throw e;
    fail("subset", null, null, `the module is not in the generated subset: ${e.message} (line ${e.ln} of the module)`);
    return { findings, rules, handlers: 0 };
  }

  // ---- R63 to R66: the imports, the type data, the service, the component's data
  const runtime = opts.runtime ?? "vizlang/runtime";
  const imported = new Set<string>();
  const types = new Map<string, unknown>();
  const consts = new Map<string, Extract<Top, { t: "const" }>>();
  const order: string[] = [];
  tops.forEach((st, i) => {
    if (st.t === "import") {
      if (i !== 0) fail("R63", null, null, "an import after the first statement of the module");
      if (st.from !== runtime) fail("R63", null, null, `the module imports ${js(st.from)}, not its runtime ${js(runtime)}`);
      for (const n of st.names) {
        if (n.type ? !["Generated", "RType"].includes(n.name) : !HELPERS.has(n.name)) fail("R63", null, null, `the module imports ${n.name}, not a ${n.type ? "type" : "helper"} of the rules`);
        if (imported.has(n.name)) fail("R63", null, null, `${n.name} is imported twice`);
        if (!n.type) imported.add(n.name);
      }
      use("R63");
    } else if (st.t === "const") {
      if (consts.has(st.name)) fail("R63", null, null, `${st.name} is declared twice`);
      consts.set(st.name, st);
      order.push(st.name);
      if (/^T(0|[1-9][0-9]*)$/.test(st.name)) {
        const d = dataOf(st.init);
        if (!d.ok || st.exported) fail("R64", null, null, `${st.name} is not the data of a type`); else { types.set(st.name, d.v); use("R64"); }
      } else if (!["service", "component", "version", "generated"].includes(st.name) || !st.exported) fail("R63", null, null, `an unexpected declaration ${st.name}`);
    }
  });
  if (tops.filter((s) => s.t === "import").length !== 1) fail("R63", null, null, "the module does not have exactly one import");
  const want4 = ["service", "component", "version", "generated"];
  if (order.filter((n) => want4.includes(n)).join() !== want4.join()) fail("R63", null, null, "service, component, version and generated are not each declared once, in that order");
  // the service, as the runtime rebuilds it (serviceFromData), is the typechecker's (R65, V3)
  const svc = dataOf(consts.get("service")?.init);
  const sameService = (v: unknown) => { try { return eqData(fromData(v), inModule(plain(service, true))); } catch { return false; } };
  if (!svc.ok || !sameService(svc.v)) fail("R65", null, null, "the service data differs from the source's service");
  else use("R65");
  const version = consts.get("version")?.init;
  if (!version || version.t !== "str" || version.v !== (opts.version ?? VERSION)) fail("R66", null, null, `the module's version is not ${js(opts.version ?? VERSION)}`);
  const generated = consts.get("generated")?.init;
  if (!generated || !unify(tplE("{ version, service, component }"), generated, new Map())) fail("R66", null, null, "generated is not { version, service, component }");
  const comp = consts.get("component")?.init;
  if (!comp || comp.t !== "obj") { fail("R66", null, null, "no component literal"); return { findings, rules, handlers: 0 }; }
  const props = new Map<string, Node>();
  for (const p of comp.props) {
    if (p.short || props.has(p.k) || !["name", "variables", "init", "collections", "per", "timers", "clocks", "lines", "handlers", "reads"].includes(p.k)) fail("R66", null, null, `an unexpected property ${p.k} of the component`);
    props.set(p.k, p.v);
  }
  const colls = component.vars.some((v) => v.type.k === "map" || v.type.k === "set");
  const want: Record<string, unknown> = {
    name: component.name,
    variables: inModule(component.vars.map((v) => ({ name: v.name, type: v.type }))),
    collections: colls ? "map" : undefined,
    per: inModule(component.per),
    timers: component.timers.length ? component.timers : undefined,
    clocks: component.clocks?.length ? inModule(component.clocks) : undefined,
    lines: component.lines?.length ? component.lines.map((l) => ({ name: l.name, R: l.R, N: l.N })) : undefined,
  };
  for (const [k, v] of Object.entries(want)) {
    const n = props.get(k);
    const d = n ? dataOf(n) : { ok: true as const, v: undefined };
    if (!d.ok || !deepEq(d.v, v) || (n === undefined) !== (v === undefined)) fail("R66", null, null, `the component's ${k} differs from the source's`);
    else use("R66");
  }
  // R67: init is a new object each call, the source's initial values in declaration order
  const init = props.get("init");
  const initVal = init?.t === "arrow" && !init.params.length && !Array.isArray(init.body) && init.body.t === "obj" ? dataOf(init.body) : { ok: false as const };
  if (!initVal.ok || !orderedEq(initVal.v, Object.fromEntries(component.vars.map((v) => [v.name, v.init])))) fail("R67", null, null, "init differs from the source's initial values");
  else use("R67");
  const hs = props.get("handlers");
  if (!hs || hs.t !== "obj") { fail("R68", null, null, "no handlers"); return { findings, rules, handlers: 0 }; }
  const genHandlers = new Map<string, Node>();
  for (const p of hs.props) {
    if (p.short || genHandlers.has(p.k) || !component.handlers.has(p.k)) fail("R68", p.k, null, `a handler the source does not have, or written twice`);
    genHandlers.set(p.k, p.v);
  }
  for (const k of component.handlers.keys()) if (!genHandlers.has(k)) fail("R68", k, null, "the source's handler is missing");
  // R69, the reads (item 9): the source's, each once, and no `reads` when it has none
  const reads = component.reads ?? new Map<string, RReadDef>(), rs = props.get("reads"), genReads = new Map<string, Node>();
  if (rs && (rs.t !== "obj" || !reads.size)) fail("R69", null, null, "reads the source does not have");
  for (const p of rs?.t === "obj" ? rs.props : []) {
    if (p.short || genReads.has(p.k) || !reads.has(p.k)) fail("R69", `@${p.k}`, null, "a read the source does not have, or written twice");
    genReads.set(p.k, p.v);
  }
  for (const k of reads.keys()) if (!genReads.has(k)) fail("R69", `@${k}`, null, "the source's read is missing");

  // ---- R1 to R62: each handler, and the expression of each read
  const varType = new Map(component.vars.map((v) => [v.name, v.type]));
  const coll = (n: string) => varType.get(n) as Coll;
  const fieldType = (map: string, f: string) => (coll(map) as MapT).fields.find((x) => x.name === f)?.type;
  let handlers = 0;
  // a read is a function of its parameters with no port, no key and no statement
  type Unit = Pick<Handler, "loc" | "timer" | "port" | "msg" | "params" | "key" | "field" | "body">;
  const units: [string, Unit, RReadDef?][] = [...component.handlers, ...[...reads].map(([name, r]): [string, Unit, RReadDef] =>
    [`@${name}`, { loc: { line: r.line, col: 1 }, port: "", msg: "", params: r.params.map((p) => p.name), body: [] }, r])];
  for (const [key, h, read] of units) {
    const fn = read ? genReads.get(read.name) : genHandlers.get(key);
    if (!fn || fn.t !== "arrow" || fn.params.join() !== "v,a,x" || Array.isArray(fn.body) !== !read) { fail(read ? "R69" : "R68", key, h.loc.line, `not a ${read ? "read (v, a, x) => checkRead(…)" : "handler (v, a, x) => { … }"}`); continue; }
    if (!read) { handlers++; use("R68"); }
    const fields = read ? read.params : h.timer ? [] : service.portByName.get(h.port)!.contract.messages.get(h.msg)!.fields;
    const params = new Map(h.params.map((p, i) => [p, i]));
    const paramType = new Map(h.params.map((p, i) => [p, fields[i].type]));
    /** the names a `for` or an aggregate binds: the generated name, and the key type (V8) */
    const locals = new Map<string, { id: string; type: RType }>();
    const keyType = (): RType | undefined => (h.field !== undefined ? coll(h.port).key : service.portByName.get(h.port)?.contract.key?.type);
    // the interpreter's environment (impl.ts, run): the instance key, the conversation's key, the parameters and the
    // names a loop binds; then the variables, own properties of the state; then an enum literal (R6)
    const envHas = (n: string) => locals.has(n) || params.has(n) || (h.key !== undefined && n === h.key) || component.per?.name === n;
    const typeOfId = (n: string): RType | undefined => {
      if (locals.has(n)) return locals.get(n)!.type;
      if (params.has(n)) return paramType.get(n);
      if (h.key !== undefined && n === h.key) return keyType();
      if (component.per?.name === n) return component.per.type;
      return varType.get(n);
    };
    // impl.ts isTime and lineName: a name in the environment has the type of a parameter, or none
    const isTime = (e: Expr): boolean => {
      if (e.k === "now") return true;
      if (e.k === "field") return fieldType(e.map, e.field)?.k === "time";
      if (e.k === "id") return (envHas(e.name) ? paramType.get(e.name) : varType.get(e.name))?.k === "time";
      return e.k === "bin" && (e.op === "+" || e.op === "-") && isTime(e.l);
    };
    const lineName = (e: Expr): string | null => {
      if (e.k === "linenow") return e.type;
      if (e.k === "id") { const t = envHas(e.name) ? paramType.get(e.name) : varType.get(e.name); return t?.k === "timeline" ? t.name : null; }
      return e.k === "bin" && (e.op === "+" || e.op === "-") ? lineName(e.l) : null;
    };
    // V7, rules R30 to R33: the validator's own interval bounds of an integer expression, a sound over-approximation of
    // every value the interpreter computes for it; null claims nothing. Each case it computes is counted as a branch of
    // its rule (`R30.name`, `R33.*`, …) for the rule coverage of G4
    const ofType = (t: RType | undefined): Iv => (t?.k === "int" ? [BigInt(t.lo), BigInt(t.hi)] : null);
    const mn = (...x: bigint[]) => x.reduce((p, q) => (q < p ? q : p)), mx = (...x: bigint[]) => x.reduce((p, q) => (q > p ? q : p));
    const mag = (i: [bigint, bigint]) => mx(-i[0], i[1], 0n);
    const bounds = (e: Expr, inner?: Map<string, RType>): Iv => {
      switch (e.k) {
        case "int": use("R30.literal"); return [BigInt(e.v), BigInt(e.v)];
        case "id": {
          const t = ofType(inner?.get(e.name) ?? typeOfId(e.name));
          if (t) use(inner?.has(e.name) || locals.has(e.name) ? "R30.loop" : "R30.name");
          return t;
        }
        case "field": { const t = ofType(fieldType(e.map, e.field)); if (t) use("R31.field"); return t; }
        case "size": use("R31.size"); return [0n, BigInt(coll(e.coll).max)];
        case "agg": {
          const n = BigInt(coll(e.coll).max);
          if (e.op === "count") { use("R31.count"); return [0n, n]; }
          if (e.op !== "sum") return null;
          const t = bounds(e.e, new Map([...(inner ?? []), [e.x, coll(e.coll).key]]));
          if (t) use("R31.sum");
          return t && [n * mn(t[0], 0n), n * mx(t[1], 0n)];
        }
        case "un": { if (e.op !== "-") return null; const t = bounds(e.e, inner); if (t) use("R32.neg"); return t && [-t[1], -t[0]]; }
        case "fn": {
          if (e.spec) return null;
          const [a, b] = e.args.map((x) => bounds(x, inner));
          if (!a) return null;
          if (e.name === "abs") { use("R32.abs"); return [0n, mag(a)]; }
          if (!b) return null;
          if (e.name === "min") { use("R32.min"); return [mn(a[0], b[0]), mn(a[1], b[1])]; }
          if (e.name === "max") { use("R32.max"); return [mx(a[0], b[0]), mx(a[1], b[1])]; }
          use("R32.round_div");
          return [-(mag(a) + 1n), mag(a) + 1n]; // round_div: |a / b| <= |a|, and the rounding adds at most 1
        }
        case "bin": {
          if (e.date) return null;
          const a = bounds(e.l, inner), b = bounds(e.r, inner);
          if (!a || !b) return null;
          if (["+", "-", "*", "/", "%"].includes(e.op)) use(`R33.${e.op}`);
          if (e.op === "+") return [a[0] + b[0], a[1] + b[1]];
          if (e.op === "-") return [a[0] - b[1], a[1] - b[0]];
          if (e.op === "*") { const p = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]]; return [mn(...p), mx(...p)]; }
          if (e.op === "/") return [-mag(a), mag(a)];
          if (e.op === "%") { const m = mn(mag(a), mag(b)); return [-m, m]; }
          return null;
        }
      }
      return null;
    };
    const safe = (e: Expr) => { const t = bounds(e); return !!t && t[0] >= -MAXB && t[1] <= MAXB; };
    /** Q1: a product within the safe integers that may be -0 (a zero times a negative) */
    const negZero = (e: Extract<Expr, { k: "bin" }>) => {
      const a = bounds(e.l), b = bounds(e.r);
      if (!a || !b) return true;
      const zero = (i: [bigint, bigint]) => i[0] <= 0n && i[1] >= 0n;
      return (zero(a) && b[0] < 0n) || (zero(b) && a[0] < 0n);
    };
    /** R24: whether an argument of an external may be an exact integer beyond 2^53 (a bigint): an integer or date
     *  computed outside the safe integers; a stored value, a literal, now(D) and size never are */
    const mayBeBig = (e: Expr, t: RType | undefined) => (t?.k === "int" || t?.k === "date") && !["id", "field", "int", "datelit", "today", "size"].includes(e.k) && !safe(e);
    /** the branch of R24's side condition an argument takes (G4): not an integer or a date, a stored or literal value,
     *  a computed value within the safe integers, or one that may be beyond them (refused by x.arg, R42) */
    const argBranch = (e: Expr, t: RType | undefined) =>
      !(t?.k === "int" || t?.k === "date") ? "R24.arg.other" : ["id", "field", "int", "datelit", "today", "size"].includes(e.k) ? "R24.arg.stored" : safe(e) ? "R24.arg.safe" : "R24.arg.big";
    const W = (e: { loc: { line: number } }) => js(`line ${e.loc.line}`);
    const bad = (rule: string, s: { loc: { line: number } }, message: string) => fail(rule, key, s.loc.line, message);

    /** Matches `g` against the template and each hole against its source sub-term (or its check). */
    const holes = (g: Node, tpl: string, subs: Record<string, Sub>, rule: string, s: { loc: { line: number } }): boolean => {
      const b = new Map<string, Node>();
      if (!unify(tplE(tpl), g, b)) return bad(rule, s, `the code is not the image of the construct (${tpl.slice(0, 120)})`);
      use(rule);
      let ok = true;
      for (const [name, sub] of Object.entries(subs)) {
        const n = b.get(name);
        ok = (n ? (typeof sub === "function" ? sub(n) : expr(n, sub)) : bad(rule, s, `hole ${name} unbound`)) && ok;
      }
      return ok;
    };
    const S = (g: JStmt, tpl: string, subs: Record<string, Sub>, rule: string, s: Stmt): boolean => {
      const b = new Map<string, Node>();
      if (!unify(tplS(tpl), g, b)) return bad(rule, s, `the code is not the image of the statement (${tpl.slice(0, 120)})`);
      use(rule);
      let ok = true;
      for (const [name, sub] of Object.entries(subs)) {
        const n = b.get(name);
        ok = (n ? (typeof sub === "function" ? sub(n) : expr(n, sub)) : bad(rule, s, `hole ${name} unbound`)) && ok;
      }
      return ok;
    };
    /** a hole that names the type data `Ti` equal to `t` (R64) */
    const isType = (t: RType | undefined, rule: string, s: { loc: { line: number } }) => (n: Node) =>
      (n.t === "id" && types.has(n.v) && deepEq(types.get(n.v), inModule(t))) || bad(rule, s, `the type is not ${js(t)}`);
    /** a hole that is a literal of the data `v` */
    const isData = (v: unknown, rule: string, s: { loc: { line: number } }) => (n: Node) => {
      const d = dataOf(n);
      return (d.ok && deepEq(d.v, v)) || bad(rule, s, `the data is not ${js(v)}`);
    };
    const keyOf = (name: string, e: Expr, s: { loc: { line: number } }) => (n: Node) =>
      holes(n, `checkKey($T, $k, ${js(name)}, ${W(s)})`, { $T: isType(coll(name).key, "R25.key", s), $k: e }, "R25.key", s);
    /** an offset of an instant or a timeline value: a stored or literal number (H1, `type.time_arithmetic` and
     *  `type.timeline_offset_form`), so `0 - d` is `-d` and nothing fails in it but a missing entry, on both sides */
    const offset = (e: Expr, rule: string) => (n: Node): boolean => {
      if (!["dur", "int", "id", "field"].includes(e.k)) return bad(rule, e, "an offset that is not a stored or literal number");
      use(e.k === "dur" || e.k === "int" ? "R45.offset.literal" : "R45.offset.stored");
      return expr(n, e);
    };
    /** an instant as a reference { base, off } (R39, R45) */
    const ref = (e: Expr, rule: string) => (g: Node): boolean => {
      if (e.k === "now") return holes(g, `{ base: "now", off: 0 }`, {}, `${rule}.now`, e);
      if (e.k === "bin") return holes(g, `x.shift($l, ${e.op === "-" ? "0 - " : ""}$r)`, { $l: ref(e.l, rule), $r: offset(e.r, rule) }, "R45.shift", e);
      return holes(g, "x.ref($e)", { $e: e }, "R45.ref", e);
    };
    const lref = (e: Expr) => (g: Node): boolean => {
      if (e.k === "linenow") return holes(g, `{ base: "now", off: 0 }`, {}, "R41.now", e);
      if (e.k === "bin") return holes(g, `x.shift($l, ${e.op === "-" ? "0 - " : ""}$r)`, { $l: lref(e.l), $r: offset(e.r, "R41") }, "R45.shift", e);
      return holes(g, "x.ref($e)", { $e: e }, "R45.ref", e);
    };
    /** binds the name of a `for` or an aggregate: a fresh `l<i>_` name (V4) */
    const bindLocal = (x: string, c: string, s: { loc: { line: number } }) => (n: Node) => {
      if (n.t !== "id" || !/^l(0|[1-9][0-9]*)_[A-Za-z_][A-Za-z0-9_]*$/.test(n.v) || [...locals.values()].some((l) => l.id === n.v)) return bad("R55", s, "a loop variable that is not a fresh l<i>_ name");
      locals.set(x, { id: n.v, type: coll(c).key });
      return true;
    };
    const scoped = <T>(x: string, f: () => T): T => {
      const saved = locals.get(x);
      try { return f(); } finally { if (saved) locals.set(x, saved); else locals.delete(x); }
    };
    const call = (e: Extract<Expr, { k: "call" }>) => (a: Expr, i: number) => (n: Node): boolean => {
      // R24, R42: `x.arg` refuses a bigint as it is evaluated, as the interpreter does; the bare argument only when it
      // is never one
      const b = new Map<string, Node>();
      use(argBranch(a, service.externals.get(e.name)?.[i]));
      if (unify(tplE(`x.arg(${js(e.name)}, $e)`), n, b)) { use("R42"); return expr(b.get("$e")!, a); }
      if (mayBeBig(a, service.externals.get(e.name)?.[i])) return bad("R24", a, `argument ${i + 1} of '${e.name}' may be beyond 2^53 and is not refused as it is evaluated (x.arg)`);
      return expr(n, a);
    };

    const expr = (g: Node, e: Expr): boolean => {
      switch (e.k) {
        case "int": return holes(g, String(e.v), {}, "R1", e);
        case "bool": return holes(g, String(e.v), {}, "R2", e);
        case "none": return holes(g, "null", {}, "R3", e);
        case "dur": return holes(g, String(e.v), {}, "R4", e);
        case "datelit": return holes(g, String(e.idx), {}, "R5", e);
        case "id": {
          // side condition (type.name_hidden): at most one binding of the name
          const binds = [locals.has(e.name), params.has(e.name), h.key === e.name, component.per?.name === e.name, !envHas(e.name) && varType.has(e.name)].filter(Boolean).length;
          if (binds > 1) return bad("R6", e, `the name ${e.name} is bound twice`);
          if (locals.has(e.name)) return holes(g, locals.get(e.name)!.id, {}, "R6.local", e);
          if (params.has(e.name)) return holes(g, `a[${params.get(e.name)}]`, {}, "R6.param", e);
          if (h.key === e.name) return holes(g, "x.key", {}, "R6.key", e);
          if (component.per?.name === e.name) return holes(g, "x.inst", {}, "R6.inst", e);
          if (varType.has(e.name)) return holes(g, `v[${js(e.name)}]`, {}, "R6.var", e);
          return holes(g, js(e.name), {}, "R6.enum", e);
        }
        case "new": return holes(g, `x.fresh(${js(e.type)})`, {}, "R7", e);
        case "today": return holes(g, `x.today(${js(e.type)})`, {}, "R8", e);
        case "call": {
          const subs: Record<string, Sub> = {};
          e.args.forEach((a, i) => { subs[`$a${i}`] = call(e)(a, i); });
          return holes(g, `x.call(${js(e.name)}, [${e.args.map((_a, i) => `$a${i}`).join(", ")}])`, subs, "R24", e);
        }
        case "field": return holes(g, `entryOf(v[${js(e.map)}], $k, ${js(e.map)}, ${W(e)})[${js(e.field)}]`, { $k: keyOf(e.map, e.key, e) }, "R25", e);
        case "in": return holes(g, `collHas(v[${js(e.coll)}], $k, ${coll(e.coll).k === "map"})`, { $k: keyOf(e.coll, e.e, e) }, "R26", e);
        case "size": return holes(g, `collSize(v[${js(e.coll)}])`, {}, "R27", e);
        case "agg": {
          const keys = `collKeys(v[${js(e.coll)}], ${coll(e.coll).k === "map"})`;
          const tpl = e.op === "sum"
            ? `(() => { const terms = []; for (const $x of ${keys}) { ${e.where ? "if (!$w) continue; " : ""}terms.push($e); } return sumOf(terms); })()`
            : `(() => { let n = 0, any = false, every = true; for (const $x of ${keys}) { if ($e) { any = true; n++; } else every = false; } return ${e.op === "exists" ? "any" : e.op === "all" ? "every" : "n"}; })()`;
          return scoped(e.x, () => holes(g, tpl, { $x: bindLocal(e.x, e.coll, e), ...(e.where ? { $w: e.where } : {}), $e: e.e }, e.op === "sum" ? "R29" : "R28", e));
        }
        case "un":
          if (e.op === "not") return holes(g, "!$e", { $e: e.e }, "R21", e);
          // R14: ineg always; `0 - e` within the safe integers (never -0)
          if (unify(tplE("ineg($e)"), g, new Map())) {
            // the branch of the side condition (G4): the helper where the plain form would be refused
            if (!safe(e)) use("R14.sc.node");
            return holes(g, "ineg($e)", { $e: e.e }, "R14.exact", e);
          }
          if (!safe(e)) return bad("R14", e, "a plain negation outside the safe integers");
          return holes(g, "0 - $e", { $e: e.e }, "R14.plain", e);
        case "fn": {
          if (e.spec) {
            const spec = { g: e.spec.g, a: e.spec.a, n: e.spec.n, off: e.spec.off };
            use("R44"); // the form M2 gave R37: the none check after both arguments (po17-lemmas.md)
            return holes(g, `calendar(${js(e.name)}, $a, ${e.args[1] ? "$b" : "0"}, $s, ${W(e)})`, { $a: e.args[0], ...(e.args[1] ? { $b: e.args[1] } : {}), $s: isData(spec, "R37", e) }, "R37", e);
          }
          if (e.name === "round_div") return holes(g, `roundDiv($a, $b, ${js(e.mode)}, ${W(e)})`, { $a: e.args[0], $b: e.args[1] }, "R18", e);
          const [f, rule] = ({ min: ["imin", "R15"], max: ["imax", "R16"], abs: ["iabs", "R17"] } as Record<string, [string, string]>)[e.name];
          return holes(g, `${f}(${e.args.map((_a, i) => `$a${i}`).join(", ")})`, Object.fromEntries(e.args.map((a, i) => [`$a${i}`, a])), rule, e);
        }
        case "now": case "linenow": return bad("R39", e, `${e.k} outside a comparison or an assignment`);
        case "bin": return bin(g, e);
      }
    };
    // D: the interpreter's dispatch of a binary operator (impl.ts, eval)
    const bin = (g: Node, e: Extract<Expr, { k: "bin" }>): boolean => {
      if (e.op === "and" || e.op === "or") return holes(g, `$l ${e.op === "and" ? "&&" : "||"} $r`, { $l: e.l, $r: e.r }, e.op === "and" ? "R22" : "R23", e);
      if (CMP.includes(e.op) && (lineName(e.l) || lineName(e.r))) {
        if (e.l.k === "none" || e.r.k === "none") {
          const t = e.l.k === "none" ? e.r : e.l;
          if (t.k !== "id") return bad("R40", e, "a timeline value other than a stored one compared with none (type.none_stored_only)");
          return holes(g, `$t ${e.op === "==" ? "===" : "!=="} null`, { $t: t }, "R40", e);
        }
        return holes(g, `x.lineTest(${js((lineName(e.l) ?? lineName(e.r))!)}, $a, ${js(e.op)}, $b, ${W(e)})`, { $a: lref(e.l), $b: lref(e.r) }, "R41", e);
      }
      if (CMP.includes(e.op) && (isTime(e.l) || isTime(e.r))) {
        if (e.l.k === "none" || e.r.k === "none") {
          const t = e.l.k === "none" ? e.r : e.l;
          if (t.k !== "id" && t.k !== "field") return bad("R38", e, "an instant other than a stored one compared with none (type.none_stored_only)");
          use(t.k === "id" ? "R38.name" : "R38.field");
          return holes(g, `$t ${e.op === "==" ? "===" : "!=="} null`, { $t: t }, "R38", e);
        }
        return holes(g, `x.test($a, ${js(e.op)}, $b)`, { $a: ref(e.l, "R39"), $b: ref(e.r, "R39") }, "R39", e);
      }
      if (e.date && e.op !== "==" && e.op !== "!=") {
        // R43: dateBin, the form M2 gave R35 and R36 (po17-lemmas.md)
        use("R43");
        return holes(g, `dateBin(${js(e.op)}, $l, $r, ${e.unit ?? 0}, ${W(e)})`, { $l: e.l, $r: e.r }, e.op === "+" || e.op === "-" ? "R35" : "R36", e);
      }
      switch (e.op) {
        case "==": case "!=": return holes(g, `$l ${e.op}= $r`, { $l: e.l, $r: e.r }, "R20", e);
        case "+": case "-": case "*": {
          const rule = { "+": "R9", "-": "R10", "*": "R11" }[e.op];
          const helper = { "+": "iadd", "-": "isub", "*": "imul" }[e.op];
          if (unify(tplE(`${helper}($l, $r)`), g, new Map())) {
            // the branch of SC-F1 that makes the helper necessary (G4): the node's bounds, an operand's, or -0 (Q1)
            if (!safe(e)) use(`${rule}.sc.node`);
            else if (!safe(e.l) || !safe(e.r)) use(`${rule}.sc.operand`);
            else if (e.op === "*" && negZero(e)) use("R11.sc.negzero");
            return holes(g, `${helper}($l, $r)`, { $l: e.l, $r: e.r }, `${rule}.exact`, e);
          }
          // SC-F1 (po17-lemmas.md, finding F1): the bounds of the node and of both operands within the safe integers,
          // and (Q1) a product that cannot be -0
          if (!safe(e) || !safe(e.l) || !safe(e.r)) return bad(rule, e, `a plain '${e.op}' whose bounds or operands' bounds are not within the safe integers (SC-F1)`);
          if (e.op === "*" && negZero(e)) return bad(rule, e, "a plain '*' that can give -0 (Q1)");
          return holes(g, `$l ${e.op} $r`, { $l: e.l, $r: e.r }, `${rule}.plain`, e);
        }
        case "/": return holes(g, `idiv($l, $r, ${W(e)})`, { $l: e.l, $r: e.r }, "R12", e);
        case "%": return holes(g, `imod($l, $r, ${W(e)})`, { $l: e.l, $r: e.r }, "R13", e);
        case "<": case "<=": case ">": case ">=":
          if (e.ord) return holes(g, `ordLess($l, ${js(e.op)}, $r, ${W(e)})`, { $l: e.l, $r: e.r }, "R34", e);
          return holes(g, `$l ${e.op} $r`, { $l: e.l, $r: e.r }, "R19", e);
      }
      return bad("R19", e, `an operator ${e.op} no rule has`);
    };

    // ---- statements: one generated statement per source statement (V10)
    const stmts = (gs: JStmt[], ss: Stmt[], at: { loc: { line: number } }): boolean => {
      if (gs.length !== ss.length) return bad("R56", ss[0] ?? at, `${gs.length} statements for the source's ${ss.length}`);
      let ok = true;
      for (let i = 0; i < ss.length; i++) ok = stmt(gs[i], ss[i]) && ok;
      return ok;
    };
    /** the value an instant variable or field stores (R47, impl.ts handleOf) */
    const instant = (e: Expr) => (n: Node): boolean => {
      if (e.k === "none") return holes(n, "null", {}, "R47.none", e);
      if (e.k === "now" || (e.k === "bin" && isTime(e))) return holes(n, "x.store($r)", { $r: ref(e, "R47") }, "R47.store", e);
      use("R47.copy");
      return expr(n, e);
    };
    const fieldValue = (map: string, name: string, e: Expr, s: Stmt) => (n: Node): boolean => {
      const ft = fieldType(map, name)!;
      if (ft.k === "time") return instant(e)(n);
      return holes(n, `checkField($T, $e, \`'${map}[\${JSON.stringify(k)}].${name}'\`, ${W(s)})`, { $T: isType(ft, "R51", s), $e: e }, "R51.field", s);
    };
    const block = (g: JStmt, s: Stmt, rule: string): JStmt[] | null => (g.t === "block" ? g.body : (bad(rule, s, "not a block"), null));
    const stmt = (g: JStmt, s: Stmt): boolean => {
      const w = W(s);
      if (s.k === "assign" && varType.get(s.name)!.k === "timeline") {
        const t = varType.get(s.name) as Extract<RType, { k: "timeline" }>;
        if (s.e.k === "none") return S(g, `v[${js(s.name)}] = null;`, {}, "R48.none", s);
        if (lineName(s.e) && (s.e.k === "linenow" || s.e.k === "bin")) return S(g, `v[${js(s.name)}] = x.lineStore(${js(t.name)}, $r);`, { $r: lref(s.e) }, "R48.store", s);
        return S(g, `v[${js(s.name)}] = $e;`, { $e: s.e }, "R48.copy", s);
      }
      if (s.k === "assign" && varType.get(s.name)!.k === "time") return S(g, `v[${js(s.name)}] = $e;`, { $e: instant(s.e) }, "R47", s);
      if ((s.k === "start" || s.k === "cancel") && s.field !== undefined) {
        const k = { $k: keyOf(s.timer, s.key!, s) };
        if (s.k === "cancel") return S(g, `{ const k = $k; const e = entryIf(v[${js(s.timer)}], k); if (e) e[${js(s.field)}] = null; }`, k, "R62", s);
        const what = js(`'start ${s.timer}[…].${s.field} at': the instant is none`);
        const at: Sub = s.after ? (n) => holes(n, `{ base: "now", off: $d }`, { $d: s.after! }, "R61.after", s) : ref(s.at!, "R61");
        return S(g, `{ const k = $k; const e = entryOf(v[${js(s.timer)}], k, ${js(s.timer)}, ${w}); e[${js(s.field)}] = x.arm($at, ${what}, ${w}); }`, { ...k, $at: at }, "R61", s);
      }
      if (s.k === "start" && s.date) {
        const { name, g: gg, a, n, off } = s.date;
        return S(g, `x.startDate(${js(s.timer)}, $e, $s, ${w});`, { $e: s.at!, $s: isData({ name, g: gg, a, n, off }, "R59", s) }, "R59", s);
      }
      if (s.k === "start") {
        if (s.after) return S(g, `x.start(${js(s.timer)}, { base: "now", off: $d }, ${w});`, { $d: s.after }, "R57", s);
        return S(g, `x.start(${js(s.timer)}, $at, ${w});`, { $at: ref(s.at!, "R58") }, "R58", s);
      }
      if (s.k === "cancel") return S(g, `x.cancel(${js(s.timer)});`, {}, "R60", s);
      if (s.k === "assign") return S(g, `v[${js(s.name)}] = checkAssign($T, $e, ${js(`'${s.name}'`)}, ${w});`, { $T: isType(varType.get(s.name), "R46", s), $e: s.e }, "R46", s);
      if (s.k === "send") {
        const contract = service.portByName.get(s.port)!.contract;
        const m = contract.messages.get(s.msg)!;
        const subs: Record<string, Sub> = {};
        const args = s.args.map((a, i) => {
          subs[`$T${i}`] = isType(m.fields[i].type, "R49", s);
          subs[`$a${i}`] = a;
          return `checkSend($T${i}, $a${i}, ${js(`field '${m.fields[i].name}' of ${s.port}!${s.msg}`)}, ${w})`;
        });
        const send = `x.send(${js(s.port)}, ${js(s.msg)}, [${args.join(", ")}]`;
        if (s.key) return S(g, `{ const k = checkSend($TK, $k, ${js(`the key of ${s.port}!${s.msg}`)}, ${w}); ${send}, k); }`, { $TK: isType(contract.key!.type, "R50", s), $k: s.key, ...subs }, "R50", s);
        return S(g, `${send});`, subs, "R49", s);
      }
      if (s.k === "put") {
        const t = coll(s.map) as MapT;
        const subs: Record<string, Sub> = { $k: keyOf(s.map, s.key, s) };
        const fs = [...s.fields.map((f, i) => { subs[`$f${i}`] = fieldValue(s.map, f.name, f.e, s); return `${js(f.name)}: $f${i}`; }), ...(t.timers ?? []).map((x) => `${js(x)}: null`)];
        return S(g, `{ const k = $k; mapPut(v[${js(s.map)}], k, { ${fs.join(", ")} }, ${js(s.map)}, ${t.max}, ${w}); }`, subs, "R51", s);
      }
      if (s.k === "setField") return S(g, `{ const k = $k; const e = entryOf(v[${js(s.map)}], k, ${js(s.map)}, ${w}); e[${js(s.field)}] = $v; }`, { $k: keyOf(s.map, s.key, s), $v: fieldValue(s.map, s.field, s.e, s) }, "R52", s);
      if (s.k === "remove") return S(g, `v[${js(s.coll)}] = collRemove(v[${js(s.coll)}], $k, ${coll(s.coll).k === "map"});`, { $k: keyOf(s.coll, s.key, s) }, "R53", s);
      if (s.k === "add") return S(g, `setAdd(v[${js(s.set)}], $k, ${js(s.set)}, ${coll(s.set).max}, ${w});`, { $k: keyOf(s.set, s.e, s) }, "R54", s);
      if (s.k === "for") {
        // R55: the keys present at the start, in the collection's order: the interpreter's order without `pick` (Q2)
        if (g.t !== "forof" || g.body.t !== "block" || !unify(tplE(`collKeys(v[${js(s.coll)}], ${coll(s.coll).k === "map"})`), g.of, new Map())) return bad("R55", s, "not a for … of over the keys of the collection");
        use("R55");
        const body = g.body.body;
        return scoped(s.x, () => bindLocal(s.x, s.coll, s)(g.x) && stmts(body, s.body, s));
      }
      if (s.k === "if") {
        if (g.t !== "if") return bad("R56", s, "not an if");
        use("R56");
        let ok = expr(g.c, s.cond);
        const then = block(g.then, s, "R56");
        ok = (then !== null && stmts(then, s.then, s)) && ok;
        if (s.else.length) { const els = g.else && block(g.else, s, "R56"); ok = (!!els && stmts(els, s.else, s)) && ok; }
        else if (g.else) ok = bad("R56", s, "an else the source does not have");
        return ok;
      }
      return bad("R56", s, `a statement ${(s as Stmt).k} no rule has`);
    };
    // R69: the value of the read's expression, checked against the read's type as the interpreter checks it (impl.ts, read)
    if (read) holes(fn.body as Node, `checkRead($T, $e, ${js(`the read '${read.name}'`)}, ${W(h)})`, { $T: isType(read.type, "R69", h), $e: read.e }, "R69", h);
    else stmts(fn.body as JStmt[], h.body, h);
    // V4: every helper and type data the handler names is imported or declared
    for (const n of idsOf(fn.body, new Set())) {
      if (HELPERS.has(n) && !imported.has(n)) fail("R63", key, null, `${n} is used but not imported`);
      if (/^T[0-9]+$/.test(n) && !types.has(n)) fail("R64", key, null, `${n} is used but not declared`);
    }
  }
  return { findings, rules, handlers };
}

/** The text of the findings, one line each. */
export function findingsText(fs: Finding[]): string {
  return fs.map((f) => `${f.rule}${f.handler !== null ? ` in ${f.handler}` : ""}${f.line !== null ? ` at line ${f.line}` : ""}: ${f.message}`).join("\n");
}
