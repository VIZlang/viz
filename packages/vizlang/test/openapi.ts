// `viz openapi` (item 9, M4; docs/design/item9-proof.md 6.8, PO15): gate G9-5. A request passes the adapters' checks 1, 3 and 4 when it is
// valid against the printed description and keeps each rule of `x-viz-rules`, and only then. The description is read here by an
// evaluator of OpenAPI requests and JSON Schema 2020-12 written for this test, for what `viz openapi` prints and nothing else, and the
// rules by their data. An adapter's verdict is taken over HTTP: its host refuses every sender, so a request that passes the checks is
// answered 401 and runs nothing. Then: the table against the runtime's own check of a message, value by value and text by text, and
// against the handler of 0.1; the expressions of dates against their reader (Lemma O3); the answers against their schemas; and the
// mutations, each of which must fail.
//   npx tsx test/openapi.ts
import fs from "node:fs";
import nodeHttp from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type DateSpec, format, parseUnit } from "../src/lang/dates.js";
import { compDir, frontendPort, type Value } from "../src/lang/typecheck.js";
import * as answersM from "../src/openapi/answers.js";
import * as datesM from "../src/openapi/dates.js";
import * as openapi from "../src/openapi/index.js";
import { pairsReplies } from "../src/runtime/frontend.js";
import * as http from "../src/runtime/http.js";
import type * as HttpT from "../src/runtime/http.js";
import { Runtime } from "../src/runtime/index.js";
import * as wireM from "../src/runtime/wire.js";
import type { WireType } from "../src/runtime/wire.js";
import { type Pair, MODEL_OPTIONS, dateBase, load, loadGenerated } from "../../../test/conformance/harness.js";
import { newStore } from "./engine-store.js";
import { type Mutation, eachMutant } from "./mutant.js";
import { checkNames } from "./names.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-openapi-"));
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, "../../..");
class Fails extends Error {}
const must = (ok: boolean, what: string) => { if (!ok) throw new Fails(what); };
const cut = (s: string) => (s.length > 200 ? `${s.slice(0, 200)}…` : s);
type Adapter = answersM.AdapterName;
const ADAPTERS: Adapter[] = ["serveHttp", "serveDurable"];

// ---------------------------------------------------------------- JSON Schema 2020-12, for the keywords that are printed

type Doc = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
/** The document: an integer longer than any safe one is a bigint, as its text says */
function read(text: string): Doc {
  const mark = "bigint:";
  return JSON.parse(text.replace(/^(\s*"[A-Za-z]+": )(-?[0-9]{17,})(,?)$/gm, `$1"${mark}$2"$3`), (_k, v: unknown) => (typeof v === "string" && v.startsWith(mark) ? BigInt(v.slice(mark.length)) : v)) as Doc;
}
/** A number by its token, as an exact decimal: how a mutation of the evaluator reads it, against rule N */
class Exact {
  private readonly m: bigint; private readonly e: number;
  constructor(token: string) { const [, sign, whole, frac = "", exp = "0"] = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(token)!; this.m = BigInt(`${sign}${whole}${frac}`); this.e = Number(exp) - frac.length; }
  whole(): boolean { return this.e >= 0 || this.m % 10n ** BigInt(-this.e) === 0n; }
  is(x: Exact): boolean { const e = Math.min(this.e, x.e); return this.m * 10n ** BigInt(this.e - e) === x.m * 10n ** BigInt(x.e - e); }
  /** negative, 0 or positive, against an integer */
  against(x: number | bigint): number { const [a, b] = [this.m * 10n ** BigInt(Math.max(this.e, 0)), BigInt(x) * 10n ** BigInt(Math.max(-this.e, 0))]; return a < b ? -1 : a > b ? 1 : 0; }
}
const ANNOTATIONS = ["description", "x-viz-date", "x-viz-exact"];
const KEYWORDS = ["$ref", "type", "const", "enum", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "pattern", "minLength", "required", "properties", "additionalProperties", "items", "minItems", "anyOf", ...ANNOTATIONS];
const equal = (a: unknown, b: unknown): boolean => (a instanceof Exact ? typeof b === "number" && a.against(b) === 0 : a === b);
/** against a bound, exactly: a double and an integer of any size */
const against = (v: unknown, x: number | bigint): number => (v instanceof Exact ? v.against(x) : (v as number) < x ? -1 : (v as number) > x ? 1 : 0);
/** `v` against `s`; a keyword that this does not know is an error of the test, and never passed over */
function valid(doc: Doc, s: Doc, v: unknown): boolean {
  const type = v === null ? "null" : Array.isArray(v) ? "array" : v instanceof Exact ? "number" : typeof v, isObject = type === "object";
  return Object.entries(s).every(([k, x]) => {
    switch (k) {
      case "$ref": return valid(doc, at(doc, x as string), v);
      case "type": return ([x].flat() as string[]).some((t) => t === type || (t === "integer" && (v instanceof Exact ? v.whole() : Number.isInteger(v))));
      case "const": return equal(v, x);
      case "enum": return (x as unknown[]).some((y) => equal(v, y));
      case "minimum": return type !== "number" || against(v, x) >= 0;
      case "maximum": return type !== "number" || against(v, x) <= 0;
      case "exclusiveMinimum": return type !== "number" || against(v, x) > 0;
      case "exclusiveMaximum": return type !== "number" || against(v, x) < 0;
      case "pattern": return type !== "string" || expression(x as string).test(v as string);
      case "minLength": return type !== "string" || [...(v as string)].length >= x;
      case "required": return !isObject || (x as string[]).every((y) => Object.hasOwn(v as object, y));
      case "properties": return !isObject || Object.entries(x as Doc).every(([p, y]) => !Object.hasOwn(v as object, p) || valid(doc, y, (v as Doc)[p]));
      case "additionalProperties": must(x === false, "additionalProperties is a schema"); return !isObject || Object.keys(v as object).every((p) => Object.hasOwn(s.properties ?? {}, p));
      case "items": return type !== "array" || (v as unknown[]).every((y) => valid(doc, x, y));
      case "minItems": return type !== "array" || (v as unknown[]).length >= x;
      case "anyOf": return (x as Doc[]).some((y) => valid(doc, y, v));
      default: if (ANNOTATIONS.includes(k)) return true; throw new Error(`the evaluator does not know the keyword ${k}`);
    }
  });
}
const compiled = new Map<string, RegExp>();
const expression = (x: string): RegExp => { let r = compiled.get(x); if (!r) compiled.set(x, (r = new RegExp(x, "u"))); return r; };
const at = (doc: Doc, ref: string): Doc => { const x = ref.replace(/^#\//, "").split("/").reduce((o: Doc | undefined, k) => o?.[k.replace(/~1/g, "/").replace(/~0/g, "~")], doc); if (!x) throw new Fails(`the reference ${ref} names nothing`); return x; };

// ---------------------------------------------------------------- a request against the description

interface Request { method: string; target: string; headers: Record<string, string>; body?: Buffer }
/** a request as OpenAPI validation sees it: its operation, the values of its parameters and its body */
interface Seen { op: Doc; to: "message" | "read" | "unit"; port: string; query: string; parts: string[]; value?: unknown }
const kindOf = (route: string, method: string) => (method === "get" ? "read" : route.split("/").length === 4 ? "unit" : "message");
const decoded = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const text = (b: Buffer) => b.toString("utf8"), lenient = (b: Buffer) => new TextDecoder().decode(b);
/** the reading of numbers, for the mutation of the evaluator that 11 names */
type Reading = { numbers?: "exact" };
/** the body as a value, its numbers by rule N (JSON.parse); undefined when it is not JSON. Its bytes are read as fetch's `json` reads them,
 *  without a byte order mark and with U+FFFD for what is not UTF-8: that both are refused is for a rule to say */
function bodyOf(raw: Buffer, how: Reading): unknown {
  const t = lenient(raw);
  if (!t.trim()) return {};
  try { return how.numbers === "exact" ? plain(parsed(t)) : JSON.parse(t); } catch { return undefined; }
}
/** the operation that the request names, or null: OpenAPI's validation of the path and the method */
function operation(doc: Doc, r: Request): Seen | null {
  const q = r.target.indexOf("?"), parts = (q < 0 ? r.target : r.target.slice(0, q)).split("/").map(decoded);
  for (const [route, item] of Object.entries(doc.paths as Doc)) {
    const its = route.split("/");
    if (its.length !== parts.length || !its.every((x, i) => (x === "{entity}" ? parts[i] !== "" : x === parts[i]))) continue;
    const op = item[r.method.toLowerCase()] as Doc | undefined;
    return op ? { op, to: kindOf(route, r.method.toLowerCase()), port: its[3], query: q < 0 ? "" : r.target.slice(q + 1), parts } : null;
  }
  return null;
}
/** a parameter in the query, from its text by its schema's type, as a validator reads it: a number in any form of JSON */
function typed(s: Doc, t: string): unknown {
  if (["integer", "number"].some((x) => [s.type].flat().includes(x)) && /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(t)) return Number(t);
  if (s.type === "boolean" && (t === "true" || t === "false")) return t === "true";
  return t;
}
const pairsIn = (query: string): [string, string][] => (query ? query.split("&").map((x) => { const i = x.indexOf("="), d = (y: string) => decoded(y.replace(/\+/g, " ")); return i < 0 ? [d(x), ""] : [d(x.slice(0, i)), d(x.slice(i + 1))]; }) : []);
/** `Acc_O`: the request is valid against the description under OpenAPI 3.1 */
function accepted(doc: Doc, r: Request, how: Reading = {}): boolean {
  const s = operation(doc, r);
  if (!s) return false;
  const headers = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v])), query = pairsIn(s.query);
  for (const p of s.op.parameters as Doc[]) {
    const v = p.in === "path" ? s.parts[2] : p.in === "header" ? headers[p.name.toLowerCase()] : query.find(([k]) => k === p.name)?.[1];
    if (v === undefined) { if (p.required) return false; continue; }
    if (!valid(doc, p.schema, p.in === "query" ? typed(p.schema, v) : v)) return false;
  }
  if (!s.op.requestBody) return true;
  const raw = r.body ?? Buffer.alloc(0);
  if (!text(raw).trim()) return !s.op.requestBody.required && valid(doc, s.op.requestBody.content["application/json"].schema, {});
  const v = bodyOf(raw, how);
  return v !== undefined && valid(doc, s.op.requestBody.content["application/json"].schema, v);
}

/** JSON read apart from JSON.parse and from the adapter's pass: each object as the list of its entries, each number as its token */
type Read = { entries: [string, Read][] } | { items: Read[] } | { token: string } | { value: unknown };
function parsed(t: string): Read {
  let i = 0;
  const space = () => { while (/[ \t\n\r]/.test(t[i] ?? "")) i++; }, take = (r: RegExp): string => { const m = new RegExp(r.source, "y"); m.lastIndex = i; const x = m.exec(t); if (!x) throw new SyntaxError(`at ${i}`); i += x[0].length; return x[0]; };
  const value = (): Read => {
    space();
    let x: Read;
    const list = <T>(end: string, one: () => T): T[] => {
      const out: T[] = [];
      i++; space();
      if (t[i] === end) { i++; return out; }
      for (;;) { out.push(one()); space(); if (t[i] === end) { i++; return out; } take(/,/); }
    };
    const string = () => JSON.parse(take(/"(?:[^"\\\u0000-\u001f]|\\.)*"/)) as string;
    if (t[i] === "{") x = { entries: list("}", () => { space(); const k = string(); space(); take(/:/); return [k, value()] as [string, Read]; }) };
    else if (t[i] === "[") x = { items: list("]", value) };
    else if (t[i] === '"') x = { value: string() };
    else if (/[-0-9]/.test(t[i] ?? "")) x = { token: take(/-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/) };
    else x = { value: JSON.parse(take(/true|false|null/)) as unknown };
    space();
    return x;
  };
  const x = value();
  if (i !== t.length) throw new SyntaxError("more text");
  return x;
}
const plain = (x: Read): unknown => ("entries" in x ? Object.fromEntries(x.entries.map(([k, v]) => [k, plain(v)])) : "items" in x ? x.items.map(plain) : "token" in x ? new Exact(x.token) : x.value);

/** the values under a schema that has `x-viz-date`, each with that schema's data */
function* datesIn(doc: Doc, s: Doc, v: unknown): Generator<[Doc, unknown]> {
  if (s.$ref) { yield* datesIn(doc, at(doc, s.$ref), v); return; }
  if (s["x-viz-date"]) yield [s["x-viz-date"], v];
  if (v !== null && typeof v === "object") {
    if (s.items && Array.isArray(v)) for (const x of v) yield* datesIn(doc, s.items, x);
    for (const [k, x] of Object.entries((s.properties ?? {}) as Doc)) if (Object.hasOwn(v, k)) yield* datesIn(doc, x, (v as Doc)[k]);
    for (const x of (s.anyOf ?? []) as Doc[]) if (valid(doc, x, v)) yield* datesIn(doc, x, v);
  }
}
/** each rule of `x-viz-rules` by its name: whether a request that is valid against the description keeps it, by the rule's data */
const RULES: Record<string, (rule: Doc, r: Request, s: Seen, doc: Doc) => boolean> = {
  "path-encoding": (_x, r) => r.target.split("?")[0].split("/").slice(1).every((p) => { try { return decodeURIComponent(p) !== ""; } catch { return false; } }),
  "body-size": (x, r) => (r.body?.length ?? 0) <= x.max_bytes,
  "body-json": (_x, r) => { try { const t = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(r.body ?? Buffer.alloc(0)); if (t.trim()) JSON.parse(t); return true; } catch { return false; } },
  "unique-keys": (_x, r) => {
    const t = lenient(r.body ?? Buffer.alloc(0)), ok = (v: Read): boolean => ("entries" in v ? new Set(v.entries.map(([k]) => k)).size === v.entries.length && v.entries.every(([, y]) => ok(y)) : !("items" in v) || v.items.every(ok));
    return !t.trim() || ok(parsed(t));
  },
  query: (x, _r, s) => {
    const params = (s.op.parameters as Doc[]).filter((p) => p.in === "query"), given = pairsIn(s.query);
    if (s.query && s.query.split("&").some((y) => { try { decodeURIComponent(y); return false; } catch { return true; } })) return false;
    return given.length === params.length && params.every((p) => { const its = given.filter(([k]) => k === p.name); return its.length === 1 && (p.schema.type !== "integer" || new RegExp(x.integers).test(its[0][1])) && (p.schema.type !== "boolean" || ["true", "false"].includes(its[0][1])); });
  },
  "read-body": (_x, r) => !r.body?.length,
  "one-id": (x, r, s) => { const [a, b] = (x.equal as string[]).map((n) => header(r, n)); return !x.ports.includes(s.port) || a === undefined || b === undefined || a === b; },
  dates: (_x, r, s, doc) => valuesIn(r, s).every(([schema, v]) => [...datesIn(doc, schema, v)].every(([d, x]) => { const t = msOf(x as string), a = msOf(d.first); return t >= a && t <= msOf(d.last) && (t - a) % d.unit_ms === 0; })),
  "exact-numbers": (_x, r, s, doc) => {
    const raw = r.body ?? Buffer.alloc(0), t = lenient(raw);
    return !t.trim() || [...exactIn(doc, s.op.requestBody.content["application/json"].schema, JSON.parse(t), parsed(t))].every((n) => !Number.isFinite(Number(n)) || new Exact(n).is(new Exact(JSON.stringify(Number(n)))));
  },
  "unit-ids": (_x, r) => { const ids = ((JSON.parse(text(r.body!)) as Doc).messages as Doc[]).map((m) => m.id as string); return new Set(ids).size === ids.length; },
  "fencing-headers": (x, r) => (x.together as string[][]).every(([a, b]) => (header(r, a) === undefined) === (header(r, b) === undefined)) && (x.needs as string[][]).every(([a, b]) => header(r, a) === undefined || header(r, b) !== undefined)
    && (x.positive_integers as string[]).every((n) => { const v = header(r, n); return v === undefined || (/^[1-9][0-9]*$/.test(v) && Number(v) < 2 ** 53); }) && (x.not_empty as string[]).every((n) => header(r, n) !== ""),
};
/** the numbers, as they are written, under a schema that has `x-viz-exact`; `v`, the same value as JSON.parse reads it */
function* exactIn(doc: Doc, s: Doc, v: unknown, x: Read): Generator<string> {
  if (s.$ref) { yield* exactIn(doc, at(doc, s.$ref), v, x); return; }
  if (s["x-viz-exact"] && "token" in x) yield x.token;
  if (s.items && "items" in x) for (const [i, y] of x.items.entries()) yield* exactIn(doc, s.items, (v as unknown[])[i], y);
  if ("entries" in x) for (const [k, y] of x.entries) if (Object.hasOwn(s.properties ?? {}, k)) yield* exactIn(doc, s.properties[k], (v as Doc)[k], y);
  for (const y of (s.anyOf ?? []) as Doc[]) if (valid(doc, y, v)) yield* exactIn(doc, y, v, x);
}
/** the schemas of a request's values, each with its value */
const valuesIn = (r: Request, s: Seen): [Doc, unknown][] => (s.op.requestBody ? [[s.op.requestBody.content["application/json"].schema, bodyOf(r.body ?? Buffer.alloc(0), {})]] : (s.op.parameters as Doc[]).filter((p) => p.in === "query").map((p) => [p.schema, pairsIn(s.query).find(([k]) => k === p.name)![1]]));
/** the ms of a date's text, which a schema's pattern has let through; NaN for a day or a time that is none */
function msOf(t: string): number {
  const [y, mo, d, h = 0, mi = 0, sec = 0, ms = 0] = t.replace(/^@/, "").split(/[-T:.]/).map((x, i) => Number(i === 6 ? x.padEnd(3, "0") : x)), at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d); at.setUTCHours(h, mi, sec, ms);
  return at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d && h < 24 && mi < 60 && sec < 60 ? at.getTime() : NaN;
}
const header = (r: Request, n: string): string | undefined => Object.entries(r.headers).find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1];
/** the rules of `Acc_O ∧ X_O` that a valid request breaks */
function broken(doc: Doc, r: Request): string[] {
  const s = operation(doc, r)!, out: string[] = [];
  for (const x of doc["x-viz-rules"] as Doc[]) {
    if (!RULES[x.name]) throw new Error(`the rule ${x.name} is not known to this test`);
    // (the first broken ends it: the later ones read what the earlier ones say can be read)
    if (x.of.includes(s.to) && !RULES[x.name](x, r, s, doc)) { out.push(x.name); return out; }
  }
  return out;
}

// ---------------------------------------------------------------- the document is one of OpenAPI 3.1, in the part that is printed

function wellFormed(doc: Doc): string | null {
  try {
    const keys = (o: Doc, need: string[], may: string[], where: string) => { for (const k of need) must(Object.hasOwn(o, k), `${where} has no ${k}`); for (const k of Object.keys(o)) must(need.includes(k) || may.includes(k) || k.startsWith("x-"), `${where} has ${k}`); };
    const schema = (s: Doc): void => {
      if (s.$ref) at(doc, s.$ref);
      if (s.pattern) expression(s.pattern);
      if (s.properties) { for (const x of Object.values(s.properties as Doc)) schema(x); for (const r of s.required ?? []) must(Object.hasOwn(s.properties, r), `${r} is required and is no property`); }
      for (const x of (s.anyOf ?? []) as Doc[]) schema(x);
      if (s.items) schema(s.items);
      for (const k of Object.keys(s)) must(KEYWORDS.includes(k), `a schema has the keyword ${k}`);
    };
    keys(doc, ["openapi", "info", "paths"], ["jsonSchemaDialect", "components"], "the document");
    must(/^3\.1\.[0-9]+$/.test(doc.openapi) && doc.jsonSchemaDialect === "https://json-schema.org/draft/2020-12/schema", "it is not of OpenAPI 3.1 with JSON Schema 2020-12");
    keys(doc.info, ["title", "version"], ["description"], "info");
    must(doc["x-viz-numbers"] === "json-parse-binary64" && /JSON\.parse/.test(doc.info.description), "the reading of numbers is not told");
    const ids = new Set<string>();
    const response = (r: Doc, where: string) => { keys(r, ["description"], ["headers", "content"], where); for (const h of Object.values((r.headers ?? {}) as Doc)) { keys(h, ["schema"], ["description"], `a header of ${where}`); schema(h.schema); } for (const c of Object.values(r.content as Doc)) schema(c.schema); };
    for (const [route, item] of Object.entries(doc.paths as Doc)) {
      must(route.startsWith("/"), `the path ${route}`);
      for (const [method, op] of Object.entries(item as Doc)) {
        const where = `${method} ${route}`;
        must(["get", "post"].includes(method), where);
        keys(op, ["responses", "operationId"], ["parameters", "requestBody", "tags", "summary"], where);
        must(!ids.has(op.operationId), `two operations are ${op.operationId}`);
        ids.add(op.operationId);
        const names = new Set<string>();
        for (const p of op.parameters as Doc[]) { keys(p, ["name", "in", "schema"], ["required", "description"], `a parameter of ${where}`); must(["path", "query", "header"].includes(p.in) && (p.in !== "path" || p.required === true), `${where}: ${p.name}`); must(!names.has(`${p.in} ${p.name}`), `${where} has ${p.name} twice`); names.add(`${p.in} ${p.name}`); schema(p.schema); }
        for (const [, n] of route.matchAll(/\{(\w+)\}/g)) must(names.has(`path ${n}`), `${where} does not say what {${n}} is`);
        must([...names].filter((n) => n.startsWith("path ")).every((n) => route.includes(`{${n.slice(5)}}`)), `${where} has a parameter that the path does not`);
        must(method === "get" ? op.requestBody === undefined : true, `${where} has a body`);
        if (op.requestBody) { keys(op.requestBody, ["content"], ["required"], `the body of ${where}`); for (const c of Object.values(op.requestBody.content as Doc)) schema(c.schema); }
        must(Object.keys(op.responses).length > 0 && Object.keys(op.responses).every((s) => /^[1-5][0-9][0-9]$/.test(s)), `the answers of ${where}`);
        for (const r of Object.values(op.responses as Doc)) response(r.$ref ? at(doc, r.$ref) : r, `an answer of ${where}`);
      }
    }
    for (const kind of Object.values((doc.components ?? {}) as Doc)) for (const n of Object.keys(kind)) must(/^[A-Za-z0-9._-]+$/.test(n), `the component name ${n}`);
    for (const s of Object.values((doc.components?.schemas ?? {}) as Doc)) schema(s);
    return null;
  } catch (e) { if (e instanceof Fails) return e.message; throw e; }
}

// ---------------------------------------------------------------- programs

// every form of a value and of a conversation; names that JavaScript has members of; a value of each type in a read too
const CHAT = "contract Chat { key c: Id  message Hi(t: Id)  message End  message Yo  protocol { initial I  I ? Hi -> I  I ? End -> E  I ! Yo -> I }  read Size: int[0..9] }";
const ALL = `type Id = opaque  type Price = ordered  type Role = enum { A, B, constructor }  type Wait = duration { 0s, 1s, 90s }
type Day = date 1d in @2024-02-27 .. @2025-03-02 zone +00:00  type Shift = date 7h in @2026-01-01T05:00 .. @2026-01-03T20:00 zone +02:00
type Tick = date 13ms in @2026-01-01T00:00 .. @2026-01-01T02:46:40.003 zone -03:30  type H = timeline
contract Values {
  message Int(n: int[0..1])  message Low(n: int[-9..-3])  message Bool(b: bool)  message Role(r: Role)  message Opaque(i: Id)  message Price(p: Price)  message Wait(w: Wait)
  message Day(d: Day)  message Shift(d: Shift)  message Tick(d: Tick)  message Near(d: Day[0..1])  message At(t: time[0s..5s])  message Line(h: H[1..1])  message None
  message Many(a: int[0..3], valueOf: Role, p: Price, toString: bool)  message Sent(n: int[0..3])
  protocol { initial I  I ? Int -> I  I ? Low -> I  I ? Bool -> I  I ? Role -> I  I ? Opaque -> I  I ? Price -> I  I ? Wait -> I  I ? Day -> I  I ? Shift -> I  I ? Tick -> I  I ? Near -> I
    I ? At -> I  I ? Line -> I  I ? None -> I  I ? Many -> I  I ! Sent -> I }
  read Sum: int[-9..99]  read Last(i: Id, n: int[-3..9], b: bool, r: Role, w: Wait): Price  read Is(p: Price, d: Day, s: Shift, t: Tick): Day
}
${CHAT}
contract Bank { key exchange  message Ask(p: Price)  message Ok(n: int[0..9])  message No  protocol { initial I  I ? Ask -> W  W ! Ok -> E  W ! No -> E } }
contract Log { message Note  message Seen(at: Day)  protocol { initial I  I ? Note -> I  I ! Seen -> I } }`;
/** `senders`: with senders, and an instance for each key */
const allOf = (chat: string, senders = false) => `${senders ? ALL.replace("contract Values {", "contract Values { key k: Id ") : ALL}
service All { provides cli: Values${senders ? " from Role" : ""}  provides chat: Chat ${chat}  requires bank: Bank  requires log: Log  time { timer lag 1s }${senders ? "\n  allow { cli?Int by A or B  cli?Low by any  cli?Bool by any  cli?Role by any  cli?Opaque by any  cli?Price by any  cli?Wait by any  cli?Day by any  cli?Shift by any  cli?Tick by any  cli?Near by any  cli?At by any  cli?Line by any  cli?None by any  cli?Many by any  cli@Sum by any  cli@Last by any  cli@Is by any }" : ""} }`;
const allComp = (senders = false, per = "") => `component C for All ${per} { var n: int[0..9] = 0  var top: Price  var last: Day
  read Sum = n  read Last(i, k, b, r, w) = top  read Is(p, d, s, t) = d  read Size = n
  ${["Int(k)", "Low(k)", "Bool(b)", "Role(r)", "Opaque(i)", "Price(p)", "Wait(w)", "Day(d)", "Shift(d)", "Tick(d)", "Near(d)", "At(t)", "Line(h)", "None", "Many(a, b, c, d)"].map((m) => `on cli?${m}${senders ? " from who" : ""} { n = 0 }`).join("  ")}
  on chat${per ? "" : "[c]"}?Hi(t) { n = 0 }  on chat${per ? "" : "[c]"}?End { n = 0 }  on bank?Ok(k) { n = k }  on bank?No { n = 0 }  on log?Seen(d) { last = d } }`;

interface Program { name: string; pair: Pair; service: string; component: string }
const program = (name: string, service: string, component: string): Program => ({ name, service, component, pair: load(service, component) });
const DIRECTED = [program("every form, a conversation for each key", allOf("max 2"), allComp()), program("every form, with senders and an instance for each key", allOf("", true), allComp(true, "per id: Id"))];
/** the client of a contract with reads */
const CLIENT = program("a client", `${CHAT.replace("key c: Id  ", "")}  type Id = opaque\nservice S { requires chat: Chat }`, "component C for S { on chat?Yo { } }");
const file = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const CORPUS = [...fs.readdirSync(path.join(root, "examples")).map((d) => `examples/${d}`), ...fs.readdirSync(path.join(root, "test/conformance/cases")).map((d) => `test/conformance/cases/${d}`)]
  .filter((d) => fs.existsSync(path.join(root, d, "service.viz"))).map((d) => program(path.basename(d), file(`${d}/service.viz`), file(`${d}/component.viz`)));

// ---------------------------------------------------------------- the requests: every value at its bounds, every part changed

const L = 2n ** 1024n - 2n ** 970n;
/** texts of JSON values that are tried as every field: the ones of G9-5, and the forms of the other types */
const TOKENS = ["1.00000000000000001", "0.99999999999999999", "1e-400", "-1e-400", "-0.00000000000000001", "1.0000000000000002", "9007199254740991", "-9007199254740991", "9007199254740992", "-9007199254740992", "9007199254740991.4", "9007199254740991.5", "12.5", "0", "-0", "1", "1.0",
  "0.10000000000000001", `${L - 1n}`, `${1n - L}`, `${L}`, `-${L}`, "1e400", "-1e400", "1e21", "-1E+21", "1000000000000000000000", "1e23", "99999999999999991611392", "9007199254740993", "9007199254740994", "-9007199254740995", "12.50", "0.125e2", "1250E-2", "0.1", "0.0", "0e5", "1.7976931348623157e308", "1.7976931348623158e308", "5e-324", "4e-324", "18446744073709551616", "true", "false", "null", "[]", "[1]", "{}", '""', '"#"', '"#a"', '"\\u0023a"', '"a"', '" #a"', '"12.5"', '"-0"', '"-0.0"', '"18446744073709551617"', '"01"', '"1."', '".5"', '"+1"', '"1e3"', '" 1"', '"1 "', '"1\\n"', '"-"', '"~1"', '"1"', '"true"', '"x1"', '"constructor"'];
/** the ms of each unit of a date and the other texts that a date is tried in */
function dateTexts(s: DateSpec, units: readonly number[]): string[] {
  const out = new Set<string>(), p = (x: number, n = 2) => String(x).padStart(n, "0");
  for (const i of units) for (const by of [0, 1, -1, 1000, 60_000, 3_600_000]) {
    const t = new Date(s.a + i * s.g + by), day = `${p(t.getUTCFullYear(), 4)}-${p(t.getUTCMonth() + 1)}-${p(t.getUTCDate())}`, hm = `${day}T${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`, ms = p(t.getUTCMilliseconds(), 3);
    for (const x of [day, hm, `${hm}:${p(t.getUTCSeconds())}`, ...[1, 2, 3].map((n) => `${hm}:${p(t.getUTCSeconds())}.${ms.slice(0, n)}`)]) { out.add(x); if (by === 0) out.add(`@${x}`); }
  }
  return [...out];
}
const BAD_DATES = ["", "@", "2026", "2026-1-01", "2026-01-1", "2026-00-10", "2026-13-01", "2026-02-29", "2026-02-30", "2024-02-30", "2026-01-00", "2026-01-32", "0000-01-01", "10000-01-01", "2026-01-01T", "2026-01-01T0", "2026-01-01T00", "2026-01-01T24:00", "2026-01-01T00:60", "2026-01-01T00:00:60", "2026-01-01T00:00:00.", "2026-01-01T00:00:00.0000",
  "2026-01-01T00:00Z", "2026-01-01 00:00", "2026-01-01t00:00", " 2026-01-01", "2026-01-01 ", "2026-01-01\n", "@@2026-01-01", "+2026-01-01", "-2026-01-01", "x2026-01-01", "2026/01/01"];
const spec = (t: WireType) => t as unknown as DateSpec;
/** the texts of JSON tried as a value of the type */
function tokens(t: WireType): string[] {
  const more = t.k === "int" ? [t.lo - 1, t.lo, t.hi, t.hi + 1].flatMap((x) => [`${x}`, `${x}.5`, `${x}e0`, `"${x}"`]) : t.k === "enum" ? [...t.values, t.values[0].toLowerCase(), `${t.values[0]} `].map((x) => JSON.stringify(x))
    : t.k === "duration" ? t.values.flatMap((x) => [`${x}`, `${x}.0`, `${x + 1}`, `"${x}"`]) : t.k === "date" ? [...dateTexts(spec(t), [-1, 0, 1, spec(t).n - 1, spec(t).n]), ...BAD_DATES].map((x) => JSON.stringify(x)) : [];
  return [...new Set([...TOKENS, ...more])];
}
/** a value that is one of the type, as JSON */
const good = (t: WireType): string => (t.k === "int" ? `${t.lo}` : t.k === "bool" ? "true" : t.k === "enum" ? JSON.stringify(t.values[0]) : t.k === "duration" ? `${t.values[0]}` : t.k === "opaque" ? '"#a"' : t.k === "date" ? JSON.stringify(format(0, spec(t))) : "3");
/** the text of a JSON value in a query */
const inQuery = (token: string): string => { const v: unknown = /^-?[0-9]/.test(token) ? token : JSON.parse(token); return typeof v === "string" ? v : token; };

/** the requests to a program served by `adapter`; `whole`: every change of every part too, and not of the first message of each port alone */
function requests(p: Program, adapter: Adapter, whole: boolean): Request[] {
  const out: Request[] = [], { service, component } = p.pair;
  const post = (target: string, body: string | Buffer | undefined, headers: Record<string, string> = {}, method = "POST") => { out.push({ method, target, headers, ...(body !== undefined ? { body: Buffer.from(body as string) } : {}) }); };
  const of = (fields: readonly { name: string; type: WireType }[], change: Record<string, string | undefined> = {}) => `{${fields.flatMap((f) => { const v = Object.hasOwn(change, f.name) ? change[f.name] : good(f.type); return v === undefined ? [] : [`${JSON.stringify(f.name)}:${v}`]; }).join(",")}}`;
  const NAUGHTY = ["%ff", "%23a", "a%2Fb", "a/b", "", "é", "%C3%A9", "+", "%", "..."];
  const FENCES: Record<string, string>[] = [{ "viz-store": "s", "viz-generation": "1" }, { "viz-store": "s" }, { "viz-generation": "1" }, { "viz-store": "", "viz-generation": "1" }, { "viz-store": "s", "viz-generation": "0" }, { "viz-store": "s", "viz-generation": "9007199254740991" }, { "viz-store": "s", "viz-generation": "9007199254740992" }, { "viz-store": "s", "viz-generation": "01" }, { "viz-store": "s", "viz-generation": "x" },
    { "viz-fence": "1", "viz-fence-store": "t" }, { "viz-store": "s", "viz-generation": "1", "viz-fence": "1", "viz-fence-store": "t" }, { "viz-store": "s", "viz-generation": "1", "viz-fence": "1" }, { "viz-store": "s", "viz-generation": "1", "viz-fence-store": "t" }, { "viz-store": "s", "viz-generation": "1", "viz-fence": "1", "viz-fence-store": "" }, { "viz-store": "s", "viz-generation": "1", "viz-fence": "-1", "viz-fence-store": "t" }, { "viz-signature": "x" }, { "viz-store": "s", "viz-generation": "1", "viz-signature": "x" }];
  for (const port of service.ports) {
    const keyed: Record<string, string> = port.contract.key && !(component.per && port.provided) ? { "conversation-key": "#k" } : {}, hash = http.contractHash(port), base = `/v0/e/${port.name}`;
    const headers = (target: string, body: string | undefined, method: string) => {
      for (const h of [{}, { "conversation-key": "" }, { "conversation-key": "a" }, { "conversation-key": "#" }, { "conversation-key": "#k" }] as Record<string, string>[]) post(target, body, h, method);
      for (const h of [{ "viz-contract": hash }, { "viz-contract": "" }, { "viz-contract": "0" }, { "viz-contract": hash.toUpperCase() }, { "message-id": "a" }, { "idempotency-key": "a" }, { "message-id": "a", "idempotency-key": "a" }, { "message-id": "a", "idempotency-key": "b" }, { "message-id": "", "idempotency-key": "b" }, { "content-type": "text/plain" }, { "x-other": "1" }, ...FENCES]) post(target, body, { ...keyed, ...h } as Record<string, string>, method);
      for (const other of NAUGHTY) post(target.replace("/v0/e/", `/v0/${other}/`), body, keyed, method);
      for (const other of ["PUT", "DELETE", "OPTIONS", method === "GET" ? "POST" : "GET"]) post(target, body, keyed, other);
      for (const x of [`/v1${target.slice(3)}`, `${target}/`, `/x${target}`, target.replace(port.name, `%${port.name.charCodeAt(0).toString(16)}${port.name.slice(1)}`), target.replace(port.name, port.name.toUpperCase()), target.replace(port.name, "none")]) post(x, body, keyed, method);
    };
    const bodies = (target: string, body: string) => {
      for (const b of [undefined, "", " \r\n\t", "\u00a0", "\ufeff", `\ufeff${body}`, ` ${body} `, "[]", "null", "1", '"a"', "{", `${body}}`, `${body}{}`, body.replace(/}$/, ",}"), body.replace(/}$/, `${body === "{}" ? "" : ","}"none":1}`), body.replace(/}$/, `${body === "{}" ? "" : ","}"__proto__":{}}`),
        body.replace(/}$/, `${body === "{}" ? "" : ","}"no":{"a":1,"a":1}}`), Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]), Buffer.concat([Buffer.from(body.slice(0, -1)), Buffer.from([0xc0, 0xaf]), Buffer.from("}")])]) post(target, b, keyed);
    };
    let first = true;
    for (const m of port.contract.messages.values()) {
      const target = `${base}/${m.name}`, fields = wireM.wireFields(port, m);
      if (compDir(port, m.name) !== "?") { post(target, of(fields), keyed); continue; }
      post(target, of(fields), keyed);
      for (const f of fields) {
        for (const x of tokens(f.type)) post(target, of(fields, { [f.name]: x }), keyed);
        post(target, of(fields, { [f.name]: undefined }), keyed);
        if (f.type.k === "opaque") { const [a, z] = of(fields, { [f.name]: '"#|"' }).split("|"); post(target, Buffer.concat([Buffer.from(a), Buffer.from([0xff]), Buffer.from(z)]), keyed); }
        const name = JSON.stringify(f.name), escaped = `"\\u${f.name.charCodeAt(0).toString(16).padStart(4, "0")}${f.name.slice(1)}"`;
        post(target, of(fields).replace(/}$/, `,${name}:${good(f.type)}}`), keyed);
        post(target, of(fields).replace(/}$/, `,${escaped}:${good(f.type)}}`), keyed);
        post(target, of(fields).replace(`${name}:`, `${escaped}:`), keyed);
        post(target, of(fields).replace(`${name}:`, `${JSON.stringify(` ${f.name}`)}:`), keyed);
      }
      if (whole || first) { bodies(target, of(fields)); headers(target, of(fields), "POST"); post(`${target}?a=1&a=2`, of(fields), keyed); }
      first = false;
      if (m.name === "None" || m.name === "Hi") for (const n of [http.MAX_BODY, http.MAX_BODY + 1]) post(target, `${of(fields)}${" ".repeat(n - of(fields).length)}`, keyed);
    }
    for (const r of port.provided ? port.contract.reads ?? [] : []) {
      const q = (change: Record<string, string | undefined> = {}) => r.params.flatMap((f) => { const v = Object.hasOwn(change, f.name) ? change[f.name] : inQuery(good(f.type)); return v === undefined ? [] : [`${f.name}=${encodeURIComponent(v)}`]; }).join("&");
      const target = `${base}/${r.name}`, whole = `${target}${r.params.length ? "?" : ""}${q()}`, sep = r.params.length ? "&" : "?";
      for (const f of r.params) { for (const x of new Set([...tokens(f.type).map(inQuery), "+1", "01", "1e0", "1.0", "-01", "TRUE", "1_0"])) post(`${target}?${q({ [f.name]: x })}`, undefined, {}, "GET"); post(`${target}?${q({ [f.name]: undefined })}`, undefined, {}, "GET"); post(`${whole}&${f.name}=${encodeURIComponent(inQuery(good(f.type)))}`, undefined, {}, "GET"); }
      for (const x of [whole, `${whole}${sep}none=1`, `${whole}${sep}`, `${whole}${sep}%ff=1`, `${whole}${sep}a=%`, `${target}?`]) post(x, undefined, {}, "GET");
      post(whole, "{}", {}, "GET"); post(whole, "", {}, "GET");
      headers(whole, undefined, "GET");
    }
    const its = [...port.contract.messages.values()].filter((m) => compDir(port, m.name) === "?");
    if (!its.length) continue;
    const one = (m: (typeof its)[number], id = '"a"', fields: string | undefined = of(wireM.wireFields(port, m)), more = "") => `{"message":${JSON.stringify(m.name)},"id":${id}${fields === undefined ? "" : `,"fields":${fields}`}${more}}`, u = (...x: string[]) => `{"messages":[${x.join(",")}]}`;
    post(base, u(one(its[0])), keyed);
    for (const [k, m] of its.entries()) if (whole || k === 0) for (const x of [one(m), one(m, '"message"'), one(m, '""'), one(m, '"\\n"'), one(m, '"\\na"'), one(m, '"a\\n"'), one(m, "1"), one(m, "null"), one(m, '"a"', "null"), one(m, '"a"', "{}"), one(m, '"a"', "[]"), one(m, '"a"', "1"), `{"message":${JSON.stringify(m.name)},"id":"a"}`, one(m, '"a"', undefined, ',"more":1'), one(m, '"a"', undefined, ',"more":9007199254740992'), one(m, '"a"', undefined, ',"id":"a"'), one(m, '"a"', '{"none":1}')]) post(base, u(x), keyed);
    if (whole) for (const f of wireM.wireFields(port, its[0])) for (const x of tokens(f.type)) post(base, u(one(its[0], '"a"', of(wireM.wireFields(port, its[0]), { [f.name]: x }))), keyed);
    for (const m of whole ? its : []) for (const f of wireM.wireFields(port, m)) if (f.type.k === "ordered") for (const x of ["9007199254740993", "9007199254740994", "12.50", '"9007199254740993"']) {
      const it = (id: string) => one(m, id, of(wireM.wireFields(port, m), { [f.name]: x }));
      for (const y of [u(it('"a"')), u(it('"a"'), one(its[0], '"b"')), u(one(its[0], '"a"'), it('"b"'))]) post(base, y, keyed);
    }
    for (const m of port.contract.messages.values()) if (compDir(port, m.name) !== "?") post(base, u(one(m)), keyed);
    for (const x of ["", "{}", "[]", "null", '{"messages":1}', '{"messages":{}}', u(), u("null"), u("1"), u("[]"), u('{"id":"a"}'), u('{"message":"None"}'), u('{"message":"none","id":"a","fields":{}}'), u(one(its[0]), one(its[0])), u(one(its[0]), one(its[0], '"b"')), u(one(its[0]), one(its[0], '"\\u0061"')), u(one(its[0])).replace(/}$/, ',"more":[1]}'), u(one(its[0])).replace(/}$/, ',"messages":[]}')]) post(base, x, keyed);
    if (whole) headers(base, u(one(its[0])), "POST");
    // (a request for a unit that serveHttp does not have is tried once: its path is not described)
    if (adapter === "serveHttp") for (let k = out.length - 1, n = 0; k >= 0; k--) if (out[k].target === base && n++) out.splice(k, 1);
  }
  return out;
}

// ---------------------------------------------------------------- the adapters' verdicts

interface Answer { status: number; headers: nodeHttp.IncomingHttpHeaders; body: Doc | null }
type Ask = (r: Request) => Promise<Answer>;
function asker(url: string): { ask: Ask; end: () => void } {
  const agent = new nodeHttp.Agent({ keepAlive: true }), { hostname, port } = new URL(url);
  return { end: () => agent.destroy(), ask: ({ method, target, headers, body }) => new Promise((resolve, reject) => {
    const r = nodeHttp.request({ hostname, port, path: target, method, headers: { ...headers, ...(body ? { "content-length": String(body.length) } : {}) }, agent }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => { let b: Doc | null = null; try { b = JSON.parse(Buffer.concat(parts).toString()) as Doc; } catch { /* no body */ } resolve({ status: res.statusCode!, headers: res.headers, body: b }); });
    });
    r.on("error", reject);
    r.end(body);
  }) };
}
type H = typeof HttpT;
type Gen = Awaited<ReturnType<typeof loadGenerated>>;
/** what a host gives for these programs, and what the test changes of it */
const HOST = { externals: new Proxy({}, { has: () => true, get: () => () => true }), counters: new Proxy({}, { has: () => true, get: () => () => 0 }) };
async function serve(h: H, g: Gen, adapter: Adapter, o: Doc = {}): Promise<{ url: string; close: () => Promise<void>; runtime: unknown }> {
  const { store, generation = 1, clock, peers = {}, authenticate = () => null, ...more } = o, quiet = { onBreach: () => {}, onViolation: () => {}, onRequestError: () => {}, onNotice: () => {}, onError: () => {}, onLost: () => {}, onStoreBreach: () => {} };
  const rest = { ...hostOf(g), ...quiet, ...(clock ? { clock } : {}), ...more }, auth = { peers, ...(authenticate ? { authenticate } : {}) };
  if (adapter === "serveHttp") { const s = await h.serveHttp(g, rest as never, { ...quiet, ...more, ...auth } as never); return { url: s.url, runtime: s.runtime, close: () => s.close() }; }
  const s = await h.serveDurable(g, { peerAuth: "none", ...rest, store: store ?? newStore(), generation, ...auth } as never);
  return { url: s.url, runtime: s.runtime, close: () => s.close({ stop: false }) };
}
/** the host of a program: its predicates say yes, its counters stand still, and its clock is at the start of its dates */
const hostOf = (g: Gen): Doc => { const base = dateBase(g.component.clocks); return { ...MODEL_OPTIONS, ...HOST, clock: () => base, schedule: () => {}, unschedule: () => {}, output: () => {} }; };

// ---------------------------------------------------------------- the gates

interface Case { p: Program; adapter: Adapter; doc: Doc; requests: Request[]; passes: boolean[]; statuses: number[] }
let made = 0;
const gens = new Map<Program, Gen>();
const genOf = async (p: Program): Promise<Gen> => { let g = gens.get(p); if (!g) gens.set(p, (g = await loadGenerated(p.pair, tmp, `m${++made}`))); return g; };
const show = (r: Request) => cut(`${r.method} ${r.target} ${JSON.stringify(r.headers)} ${r.body === undefined ? "no body" : JSON.stringify(text(r.body.subarray(0, 200)))}`);
const docOf = (o: typeof openapi, p: Program, adapter: Adapter): Doc => { const d = o.describe(p.service, p.component, adapter); if (d.result !== "described") throw new Fails(`${p.name} has no description: ${JSON.stringify(d.errors)}`); return read(d.document); };
/** the adapter's answers to the requests: each passes the checks 1, 3 and 4 when it is answered 401. With `were`, those of the adapter, it
 *  stops after the first that is another */
async function verdicts(h: H, p: Program, adapter: Adapter, list: Request[], were?: number[]): Promise<number[]> {
  const s = await serve(h, await genOf(p), adapter), { ask, end } = asker(s.url), out: number[] = [];
  try {
    for (let i = 0; i < list.length && !(were && out.some((x, k) => k >= i - 32 && (x === 401) !== (were[k] === 401))); i += 32) out.push(...(await Promise.all(list.slice(i, i + 32).map(ask))).map((a) => a.status));
    return out;
  } finally { end(); await s.close(); }
}
async function caseOf(p: Program, adapter: Adapter, whole: boolean): Promise<Case> {
  const list = requests(p, adapter, whole), statuses = await verdicts(http, p, adapter, list);
  return { p, adapter, doc: docOf(openapi, p, adapter), requests: list, statuses, passes: statuses.map((x) => x === 401) };
}
/** PO15 on the requests of a case: null, or the first request that the two sides do not take alike */
function differs(c: Case, doc: Doc = c.doc, how: Reading = {}): string | null {
  const ruled = new Map((doc["x-viz-rules"] as Doc[]).map((x) => [x.name as string, x.answer as number]));
  for (const [i, r] of c.requests.entries()) {
    const ok = accepted(doc, r, how), why = ok ? broken(doc, r) : [], said = ok && !why.length;
    if (said !== c.passes[i]) return `${c.p.name}, ${c.adapter}: the description ${said ? "takes" : `refuses (${why[0] ?? "not valid"})`} what the adapter answers ${c.statuses[i]}: ${show(r)}`;
    if (why.length && ruled.get(why[0]) !== c.statuses[i]) return `${c.p.name}, ${c.adapter}: the rule ${why[0]} says ${ruled.get(why[0])}, and the answer is ${c.statuses[i]}: ${show(r)}`;
  }
  return null;
}
const gate = async (says: string, f: () => Promise<string | void> | string | void) => {
  const t = Date.now();
  try { const did = await f(); line(true, `${says}${did ? `: ${did}` : ""} (${Date.now() - t} ms)`); } catch (e) { line(false, `${says}: ${e instanceof Fails ? e.message : (e as Error).stack}`); }
};

console.log("[the description and the adapters]");
const cases: Case[] = [];
/** what each program's start on each adapter says; "" when it starts */
const started = new Map<string, string>();
await gate("a program has a description when the adapter starts it, and only then", async () => {
  let described = 0, refused = 0;
  for (const p of [...DIRECTED, ...CORPUS, CLIENT]) for (const adapter of ADAPTERS) {
    const d = openapi.describe(p.service, p.component, adapter);
    let why = "";
    try { await (await serve(http, await genOf(p), adapter)).close(); } catch (e) { why = (e as Error).message; }
    started.set(`${p.name} ${adapter}`, why);
    must((d.result === "described") === (why === ""), `${p.name}, ${adapter}: ${d.result}, and its start says ${why || "nothing"}`);
    if (d.result === "described") described++;
    else { refused++; must(d.errors.length === 1 && d.errors[0].code === "gen.openapi_not_served", `${p.name}, ${adapter}: ${JSON.stringify(d.errors)}`); }
  }
  must(described > 0 && refused > 0, "one of the two never happens");
  return `${described} described, ${refused} not`;
});
const SERVED = CORPUS.filter((p) => openapi.describe(p.service, p.component, "serveHttp").result === "described");
await gate("PO15: a request passes checks 1, 3 and 4 when it is valid against the description and keeps its rules, and only then; a rule refuses with the status it says", async () => {
  let n = 0, taken = 0;
  for (const p of [...DIRECTED, ...SERVED]) for (const adapter of ADAPTERS) {
    const c = await caseOf(p, adapter, DIRECTED.includes(p));
    if (DIRECTED.includes(p)) cases.push(c);
    n += c.requests.length; taken += c.passes.filter(Boolean).length;
    const why = differs(c);
    if (why) throw new Fails(why);
  }
  return `${n} requests to ${DIRECTED.length + SERVED.length} programs, ${taken} taken`;
});

/** what is wrong with the text of a description, apart from any request */
function textOf(o: typeof openapi, p: Program, adapter: Adapter): string | null {
  const d = o.describe(p.service, p.component, adapter), again = o.describe(p.service, p.component, adapter);
  if (d.result !== "described" || again.result !== "described" || d.document !== again.document) return "two texts";
  if (/exclusiveMaximum/.test(d.document) && !(d.document.includes(`"exclusiveMaximum": ${L}`) && d.document.includes(`"exclusiveMinimum": -${L}`))) return "another limit of an ordered number";
  return wellFormed(read(d.document));
}
await gate("each description is a document of OpenAPI 3.1 whose references hold, the same each time it is printed, with 2^1024 - 2^970 to its last digit", () => {
  let n = 0;
  for (const p of [...DIRECTED, ...SERVED]) for (const adapter of ADAPTERS) {
    const why = textOf(openapi, p, adapter);
    must(why === null, `${p.name}, ${adapter}: ${why}`);
    n++;
  }
  return `${n} descriptions`;
});
/** the tokens of the fields of a program's messages, each as JSON.parse reads it */
function* fieldValues(p: Program): Generator<{ port: string; msg: string; fields: wireM.WireField[]; k: number; v: unknown }> {
  for (const port of p.pair.service.ports) for (const m of port.contract.messages.values()) if (compDir(port, m.name) === "?") {
    const fields = wireM.wireFields(port, m);
    for (const [k, f] of fields.entries()) for (const x of tokens(f.type)) yield { port: port.name, msg: m.name, fields, k, v: JSON.parse(x) as unknown };
  }
}
/** the runtime's own check against the table's, on the values of the programs */
async function agree(w: typeof wireM, programs: Program[]): Promise<string | number> {
  let n = 0;
  for (const p of programs) {
    const g = await genOf(p), rt = new Runtime(g as never, hostOf(g) as never), says = (f: () => unknown) => { try { f(); return null; } catch (e) { return (e as Error).message; } };
    for (const { port, msg, fields, k, v } of fieldValues(p)) {
      const values = fields.map((f, i) => (i === k ? v : JSON.parse(good(f.type)) as unknown)) as Value[];
      const a = says(() => w.valuesOf(msg, fields, Object.fromEntries(fields.map((f, i) => [f.name, values[i]])), new Set())), b = says(() => rt.message(port, msg, [...values])), big = fields[k].type.k === "time" && Number.isInteger(v) && !Number.isSafeInteger(v);
      if (big ? a === null || b !== null : a !== b) return `${p.name}, ${port}?${msg}, ${fields[k].name} = ${JSON.stringify(v)}: the table says ${a}, and the runtime ${b}`;
      n++;
    }
  }
  return n;
}
await gate("the table refuses a value when Runtime.message does, with the same text; but for an instant of 2^53 or more, which the table refuses", async () => {
  const did = await agree(wireM, [...DIRECTED, ...SERVED]);
  must(typeof did === "number", String(did));
  return `${did} values`;
});
/** ordered values, as their decimals: on both sides of 2^53, those that a double holds and those that none does */
const DECIMALS = ["0", "-0.25", "12.5", "0.1", "0.10000000000000001", "9007199254740991", "-9007199254740991", "9007199254740992", "-9007199254740992", "9007199254740993", "9007199254740994", "18446744073709551616", "1000000000000000000000", "-1000000000000000000000", "0.0000001", "1" + "0".repeat(308)];
const HANDS = `type P = ordered  contract G { message Go(p: P)  message Two(p: P)  protocol { initial I  I ? Go -> I  I ? Two -> I } }
contract T { message Put(p: P)  message Also(p: P)  protocol { initial I  I ? Put -> I  I ? Also -> I } READ }`;
const receiver = (read: boolean) => program(`a receiver${read ? " with a read" : ""}`, `${HANDS.replace("READ", read ? "read Last: P  read Is(p: P): bool" : "")}  service R { provides cli: T dedup }`, `component C for R { var a: P  var b: P  ${read ? "read Last = a  read Is(p) = a == p" : ""}  on cli?Put(q) { a = q }  on cli?Also(q) { b = q } }`);
const sending = program("a sender", `${HANDS.replace("READ", "")}  service S { provides go: G dedup  requires cli: T }`, "component C for S { var a: P  on go?Go(p) { a = p  send cli!Put(p) }  on go?Two(p) { a = p  send cli!Put(p)  send cli!Also(p) } }");
const RECEIVERS = [receiver(true), receiver(false)];
const until = async <T>(f: () => T | undefined): Promise<T | undefined> => { for (let i = 0; i < 2500; i++) { try { const x = f(); if (x !== undefined) return x; } catch { /* no instance yet */ } await new Promise((r) => setTimeout(r, 2)); } return undefined; };
const varsOf = (runtime: unknown, e: string): Doc => (runtime as Runtime).snapshot(e)!.variables as Doc;
/** hands each value from a component of `a` to one of `b`, over every pair of adapters: what is wrong, or null */
async function hands(a: H, b: H): Promise<string | null> {
  for (const [ri, r] of RECEIVERS.entries()) for (const to of ADAPTERS) for (const authenticate of ri ? [null, () => "me"] : [() => "me"]) {
    const store = newStore(), rec = await serve(b, await genOf(r), to, { store, authenticate }), { ask, end } = asker(rec.url);
    const what = (by: string, x: string) => `${x} from ${by} to ${to}${ri ? "" : " with a read"}${authenticate ? "" : ", the handler of 0.1"}`;
    try {
      for (const by of ADAPTERS) {
        const bodies: string[] = [], tap = nodeHttp.createServer((q, w) => { // (between the two, to see what is sent)
          const parts: Buffer[] = [];
          q.on("data", (c: Buffer) => parts.push(c)).on("end", () => {
            const body = Buffer.concat(parts);
            bodies.push(body.toString());
            nodeHttp.request(rec.url + q.url, { method: q.method, headers: q.headers }, (p) => { w.writeHead(p.statusCode!, p.headers); p.pipe(w); }).end(body);
          });
        });
        await new Promise<void>((ok) => tap.listen(0, "127.0.0.1", ok));
        const s = await serve(a, await genOf(sending), by, { peers: { cli: `http://127.0.0.1:${(tap.address() as { port: number }).port}` }, authenticate: null }), out = asker(s.url);
        try {
          for (const [xi, x] of DECIMALS.entries()) for (const two of by === "serveDurable" && to === "serveHttp" ? [false] : [false, true]) { // (serveHttp takes no unit)
            const e = `${by}${two}${xi}`;
            if ((await out.ask({ method: "POST", target: `/v0/${e}/go/${two ? "Two" : "Go"}`, headers: {}, body: Buffer.from(JSON.stringify({ p: x })) })).status !== 200) return `${what(by, x)}: not taken by the sender`;
            const did = await until(() => (varsOf(rec.runtime, e)[two ? "b" : "a"] as string | null) ?? undefined);
            if (did !== `~${x}` || varsOf(s.runtime, e).a !== did || varsOf(rec.runtime, e).a !== did) return `${what(by, x)}: the receiver has ${did}`;
            if (!ri) {
              const got = await ask({ method: "GET", target: `/v0/${e}/cli/Last`, headers: {} }), is = await ask({ method: "GET", target: `/v0/${e}/cli/Is?p=${x}`, headers: {} });
              if (JSON.stringify(got.body?.value) !== form(x) || is.body?.value !== true) return `${what(by, x)}: a read gives ${JSON.stringify(got.body)}`;
            }
          }
        } finally { out.end(); await s.close(); tap.close(); tap.closeAllConnections(); }
        const sent = bodies.flatMap((t) => [...t.matchAll(/"p":("[^"]*"|[^,}]*)/g)].map((m) => m[1])), forms = new Set(DECIMALS.map(form)), other = sent.find((t) => !forms.has(t));
        if (other || !DECIMALS.every((x) => sent.includes(form(x)))) return `${what(by, String(other))}: not the form of the wire`;
      }
    } finally { end(); await rec.close(); }
    if (to === "serveDurable") { // the store gives the same values to a later run
      const again = await serve(b, await genOf(r), to, { store, generation: 2, authenticate });
      try { for (const [xi, x] of DECIMALS.entries()) if (varsOf(again.runtime, `serveHttptrue${xi}`).b !== `~${x}`) return `${x} is another value after a restart`; } finally { await again.close(); }
    }
  }
  return null;
}
/** the form of a value on the wire, by its rule: a number where it is the shortest form of a double that is no integer of 2^53 or more */
const form = (x: string): string => (new Exact(x).is(new Exact(JSON.stringify(Number(x)))) && !(Number.isInteger(Number(x)) && Math.abs(Number(x)) >= 2 ** 53) ? JSON.stringify(Number(x)) : JSON.stringify(x));
await gate("an ordered value is the same in the state of a sender and of a receiver, in a read and after a restart, for each pair of adapters and with each handler, and is a string on the wire from 2^53 on", async () => { const why = await hands(http, http); must(why === null, String(why)); return `${DECIMALS.length} values`; });
await gate("a number that a sender of a version before writes for such a value is taken as that value; one that JSON.parse rounds is refused", async () => {
  for (const adapter of ADAPTERS) {
    const s = await serve(http, await genOf(RECEIVERS[0]), adapter, { authenticate: () => "me" }), { ask, end } = asker(s.url);
    try {
      for (const [t, x] of [["9007199254740992", "9007199254740992"], ["9007199254740994", "9007199254740994"], ["1e+21", "1000000000000000000000"], ["-1e+21", "-1000000000000000000000"], ["9007199254740993", null], ["18446744073709551616", null], ["0.10000000000000001", null]] as const) {
        const a = await ask({ method: "POST", target: `/v0/${t}/cli/Put`, headers: {}, body: Buffer.from(`{"p":${t}}`) });
        must(x === null ? a.status === 400 : a.status === 200 && varsOf(s.runtime, t).a === `~${x}`, `${adapter}: ${t} is answered ${a.status} ${JSON.stringify(a.body)}`);
      }
    } finally { end(); await s.close(); }
  }
});
await gate("the pass over a body, for a key given twice and a number that is rounded, costs the size of the body", () => {
  const n = 1 << 20, bodies = ["[".repeat(n / 2) + "]".repeat(n / 2), `{"a":`.repeat(n / 8) + "1" + "}".repeat(n / 8), `{${Array.from({ length: n / 16 }, (_x, i) => `"${String(i).padStart(9, "k")}":1`).join()}}`, `{"a":"${"\\\\".repeat(n / 2)}"}`, `{"${"\\u0061".repeat(n / 6)}":1}`, `{"a":0.${"0".repeat(n - 20)}1e9}`, `{"a":${"10".repeat(n / 2)}}`, `{"a":1e${"9".repeat(n)}}`, `{"messages":[${Array.from({ length: n / 64 }, () => '{"fields":{"a":0.10000000000000001}}').join()}]}`], t = Date.now();
  for (const b of bodies) must(wireM.scan(b).twice === null, `a key is twice in ${cut(b)}`);
  must(Date.now() - t < 2000, `${Date.now() - t} ms for ${bodies.length} bodies of 1 MiB`);
});
/** the same requests, each few of them to an instance of their own: a step costs what its instance has on record */
const spread = (list: Request[]): Request[] => list.map((r, i) => ({ ...r, target: r.target.replace("/v0/e/", `/v0/e${i >> 6}/`) }));
/** the handler of 0.1 */
const OLD = [program("every form, for the handler of 0.1", allOf("max 2").replace(/ {2}read (Sum|Last|Size)[^\n}]*/g, ""), allComp().replace(/ {2}read [^\n]*/, "")), ...SERVED.filter((p) => !frontendPort(p.pair.service))];
await gate("the handler of 0.1 takes the form of every request that the description takes", async () => {
  let n = 0;
  for (const p of OLD) for (const adapter of ADAPTERS) {
    const s = await serve(http, await genOf(p), adapter, { authenticate: null }), { ask, end } = asker(s.url), doc = docOf(openapi, p, adapter);
    must(doc["x-viz-adapter"].when === "the host gives authenticate or cors", `${p.name} does not say which handler it is of`);
    try {
      for (const [i, r] of spread(requests(p, adapter, OLD[0] === p)).entries()) {
        if ((OLD[0] !== p && i % 5) || !accepted(doc, r) || broken(doc, r).length) continue;
        const a = await ask(r), other = a.status === 400 && /instance/.test(String(a.body?.error)); // (another instance's key: a check 6a, on both)
        must(a.status !== 401, `${p.name} has no handler of 0.1`);
        must(other || ![400, 404, 405, 413].includes(a.status), `${p.name}, ${adapter}: ${a.status} ${JSON.stringify(a.body)} to ${show(r)}`);
        n++;
      }
    } finally { end(); await s.close(); }
  }
  return `${n} requests`;
});

// Lemma O3
const DAY = 86_400_000, at0 = (iso: string) => msOf(iso);
const SPECS: [string, DateSpec][] = ([["days of a leap year", DAY, "2024-01-01", 366], ["days over 1900, no leap year", DAY, "1899-12-30", 800], ["weeks", 7 * DAY, "2026-01-05", 520], ["31 days", 31 * DAY, "2020-02-29", 90], ["the first days", DAY, "0001-01-01", 400], ["the last days", DAY, "9999-01-01", 365], ["the last 7 hours", 25_200_000, "9999-12-01T03:00", 100],
  ["hours", 3_600_000, "2026-02-27T22:00", 100], ["7 hours", 25_200_000, "2026-01-01T05:00", 500], ["half a day from an hour", DAY / 2, "2026-01-01T01:00", 100], ["days from an hour", DAY, "2026-01-01T09:30", 400], ["15 minutes", 900_000, "2026-12-31T20:00", 200], ["7 minutes", 420_000, "2026-01-01T00:03", 400], ["90 s", 90_000, "2026-01-01T23:58:30", 100], ["seconds", 1000, "2026-01-01T23:59:01", 400], ["11 s", 11_000, "2026-01-01T00:00:05", 300],
  ["100 ms", 100, "2026-01-01T00:00:59.700", 200], ["ms", 1, "2026-01-01T00:00:59.995", 1200], ["13 ms", 13, "2026-01-01T00:00:00.001", 300], ["one unit", DAY, "2026-07-04", 1]] as [string, number, string, number][]).map(([name, g, first, n]) => [name, { g, a: at0(first), n } as DateSpec]);
/** the texts that the expression and the reader do not take alike, over every unit, two beyond each end, and the malformed forms */
function lemmaO3(m: typeof datesM): string | null {
  for (const [name, s] of SPECS) {
    const e = m.datePattern(s);
    if (e === null) return `${name}: no expression`;
    const x = new RegExp(e, "u");
    for (const t of [...dateTexts(s, Array.from({ length: s.n + 4 }, (_, i) => i - 2).filter((i) => { const y = s.a + i * s.g; return y >= at0("0001-01-02") && y < at0("9999-12-31"); })), ...BAD_DATES, "9999-12-31", "9999-12-31T23:59:59.999", "0001-01-01", ...[0, s.n - 1].map((i) => format(i, s)).flatMap((t) => [`x${t}`, ` ${t}`, `${t} `, `${t}x`, `${t}\n`, t.replace(".", ","), t.replace("-", "."), t.replace("T", " ")])])
      if (x.test(t) !== (typeof parseUnit(t, s, "d") === "number")) return `${name}: ${JSON.stringify(t)} is ${x.test(t) ? "" : "not "}of the expression`;
  }
  return null;
}
await gate("Lemma O3: the expression of a date takes the texts that its reader takes, and no other", () => { const why = lemmaO3(datesM); must(why === null, String(why)); return `${SPECS.length} types`; });

// ---------------------------------------------------------------- the answers (OI-5: a gate, not a theorem)

/** the rows that this gate does not meet: they need a store under other rules of a time zone (zones-runtime.ts), and closed conversations
 *  or receipts with messages still in flight (honest-peers.ts) */
const UNMET = ["serveHttp 503 deferred", "serveHttp 503 deferred receipt", "serveDurable 200 replayed", "serveDurable 503 deferred", "serveDurable 503 deferred receipt", "serveDurable 503 refused", "serveDurable 503 refused runtime.tz_stored_mismatch"];
/** the answers met, for the mutations */
const answered: { p: Program; adapter: Adapter; r: Request; a: Answer }[] = [];
const rowName = (adapter: string, r: Doc) => [adapter, r.status, r.outcome, r.reason, r.code].filter((x) => x !== undefined).join(" ");
const met = new Set<string>();
/** what is wrong with an answer, by the description: its body, its headers, and its row of `x-viz-answers` */
function told(doc: Doc, r: Request, a: Answer): string | null {
  const s = operation(doc, r), to = s?.to ?? "path", b = a.body;
  if (b === null) return "it has no body of JSON";
  const rows = (doc["x-viz-answers"] as Doc[]).filter((x) => x.status === a.status && (x.to as string[]).includes(to) && ["outcome", "reason", "code"].every((k) => x[k] === b[k]));
  if (rows.length !== 1) return `x-viz-answers has ${rows.length} rows for it`;
  met.add(rowName(doc["x-viz-adapter"].name, rows[0]));
  if (!s) return Object.keys(b).join() === "error" ? null : "its body";
  const its = s.op.responses[a.status] as Doc | undefined, response = its?.$ref ? at(doc, its.$ref) : its;
  if (!response) return "its operation has no such status";
  if (!valid(doc, response.content["application/json"].schema, b)) return "its body is not valid";
  for (const [h, x] of Object.entries((response.headers ?? {}) as Doc)) { const v = a.headers[h.toLowerCase()]; if (v === undefined ? h !== "Idempotent-Replayed" : !valid(doc, x.schema, v)) return `its header ${h} is ${v}`; }
  return a.headers["idempotent-replayed"] !== undefined && !response.headers?.["Idempotent-Replayed"] ? "Idempotent-Replayed is not described" : null;
}
await gate("every answer is one of its operation: its status, its body, its headers, and one row of x-viz-answers", async () => {
  let n = 0;
  for (const p of [...DIRECTED, ...SERVED]) for (const adapter of ADAPTERS) {
    const s = await serve(http, await genOf(p), adapter, { authenticate: (r: HttpT.AuthRequest) => (r.headers["x-nobody"] ? null : frontendPort(p.pair.service) && p.pair.service.portByName.get(r.port)?.from ? "A" : "me") }), { ask, end } = asker(s.url), doc = docOf(openapi, p, adapter);
    try {
      for (const [i, r] of spread(requests(p, adapter, false)).entries()) {
        // (every request of a right form, and one in 11 of the others)
        if (r.method === "OPTIONS" || (i % 11 && !(r.body && r.body.length > http.MAX_BODY) && (!accepted(doc, r) || broken(doc, r).length))) continue;
        const were = met.size, a = await ask(r), why = told(doc, r, a);
        must(why === null, `${p.name}, ${adapter}: ${a.status} ${JSON.stringify(a.body)}: ${why}: ${show(r)}`);
        if (p === DIRECTED[0] || met.size > were) answered.push({ p, adapter, r, a });
        n++;
      }
    } finally { end(); await s.close(); }
  }
  // the answers that those requests do not meet: who asks, how much is held, and other runs of the store
  const few = program("few conversations", `type Id = opaque  type Role = enum { A, B }  ${CHAT.replace("message End  ", "").replace("I ? End -> E  ", "")}
service Few { provides chat: Chat from Role dedup max 1 allow { chat?Hi by A  chat@Size by A } }`, "component C for Few { read Size = 0  on chat[c]?Hi(t) from who { send chat[c]!Yo } }");
  const one = program("one message", `type Id = opaque  ${CHAT.replace("message End  ", "").replace("I ? End -> E  ", "").replace("key c: Id", "")}\nservice One { provides chat: Chat dedup }`, "component C for One { read Size = 0  on chat?Hi(t) { } }");
  for (const adapter of ADAPTERS) {
    const doc = docOf(openapi, few, adapter), get = (headers: Record<string, string> = {}): Request => ({ method: "GET", target: "/v0/e/chat/Size", headers }), body = (id: string) => `{"message":"Hi","id":"${id}","fields":{"t":"#a"}}`;
    const hi = (key: string, id: string, more: Record<string, string> = {}, t = "#a"): Request => ({ method: "POST", target: "/v0/e/chat/Hi", headers: { "conversation-key": key, "message-id": id, ...more }, body: Buffer.from(JSON.stringify({ t })) }), unit = (key: string, id: string, more: Record<string, string> = {}): Request => ({ method: "POST", target: "/v0/e/chat", headers: { "conversation-key": key, ...more }, body: Buffer.from(`{"messages":[${body(id)}]}`) });
    const asks = async (o: Doc, list: [Request, number][], p = few, d = doc) => {
      const s = await serve(http, await genOf(p), adapter, o), { ask, end } = asker(s.url);
      try { for (const [r, status] of list) { const a = await ask(r), why = a.status === status ? told(d, r, a) : `not ${status}`; must(why === null, `${adapter}: ${a.status} ${JSON.stringify(a.body)} ${JSON.stringify(a.headers)}: ${why}: ${show(r)}`); answered.push({ p, adapter, r, a }); n++; } } finally { end(); await s.close(); }
    };
    const durable = adapter === "serveDurable", who = { authenticate: (r: HttpT.AuthRequest) => (r.headers.authorization === "none" ? null : r.headers.authorization ?? "A"), cors: { origins: ["https://shop.example"] } }, none = { authorization: "none" }, B = { authorization: "B" }, evil = { origin: "https://evil.example" }, fence = { "viz-store": "s", "viz-generation": "1" };
    await asks(who, [[hi("#1", "a"), 200], [hi("#1", "a"), 200], [hi("#1", "a", {}, "#b"), durable ? 409 : 200], [hi("#1", "k", { "idempotency-key": "k" }), 200], [hi("#1", "k", { "idempotency-key": "k" }, "#b"), 409], [hi("#2", "b"), 429], [get(), 200], ...[none, B, evil].flatMap((h): [Request, number][] => [[hi("#1", "c", h), h === none ? 401 : 403], [get(h), h === none ? 401 : 403], ...(durable ? [[unit("#1", "c", h), h === none ? 401 : 403] as [Request, number]] : [])]),
      ...(durable ? [[unit("#1", "u"), 200], [unit("#2", "v"), 429]] as [Request, number][] : [])]);
    if (!durable) continue;
    await asks({ ...who, peerAuth: undefined }, [[hi("#1", "a", fence), 403], [get(fence), 403], [unit("#1", "u", fence), 403]]);
    await asks({ authenticate: () => { throw new Error("away"); } }, [[hi("#1", "a", fence), 503], [get(fence), 503], [unit("#1", "u", fence), 503], [get(), 500]]);
    const d1 = docOf(openapi, one, adapter), store = newStore(), first: Request = { method: "POST", target: "/v0/e/chat/Hi", headers: { "message-id": "a" }, body: Buffer.from('{"t":"#a"}') };
    await asks({ store, authenticate: null }, [[first, 200]], one, d1);
    await asks({ store, generation: 2, authenticate: () => "me" }, [[first, 409], [{ ...first, target: "/v0/e/chat", headers: {}, body: Buffer.from(`{"messages":[${body("a")}]}`) }, 409]], one, d1);
  }
  const unmet = ADAPTERS.flatMap((x) => answersM.answersOf(x).map((r) => rowName(x, r))).filter((x) => !met.has(x));
  must(JSON.stringify(unmet) === JSON.stringify(UNMET), `the rows that no request here meets are ${JSON.stringify(unmet)}`);
  return `${n} answers`;
});

// ---------------------------------------------------------------- the mutations

console.log("[the mutations: each must fail]");
const [first, last] = [cases[1], cases[cases.length - 1]];
line(cases.some((c) => differs(c, c.doc, { numbers: "exact" }) !== null), "a validator that reads a number's token as an exact decimal, and not by rule N, differs from the adapter");
for (const x of new Map(cases.flatMap((c) => (c.doc["x-viz-rules"] as Doc[]).map((r) => [r.name as string, c]))).entries()) {
  const [name, c] = x, but = (f: (r: Doc) => Doc[]) => differs(c, { ...c.doc, "x-viz-rules": (c.doc["x-viz-rules"] as Doc[]).flatMap((r) => (r.name === name ? f(r) : [r])) });
  line(but(() => []) !== null && but((r) => [{ ...r, answer: 499 }]) !== null, `without the rule ${name}, or with another answer to it, the description differs from the adapter`);
}
type How = "hands" | "requests" | "text" | "answers" | "starts" | "dates" | "values" | "adapter";
const D = "openapi/document.ts" as const, P = "openapi/dates.ts" as const, A = "openapi/answers.ts" as const, I = "openapi/index.ts" as const, W = "runtime/wire.ts" as const, F = "runtime/http-frontend.ts" as const, O = "lang/ordered.ts" as const;
const MUTANTS: (Mutation & { by: How | null })[] = [
  { by: null, name: "none", file: D, from: "/** `DECIMAL` of", to: "/** (the control) `DECIMAL` of" },
  { by: "requests", name: "the least integer is one more", file: D, from: 'type: "integer", minimum: t.lo,', to: 'type: "integer", minimum: t.lo + 1,' },
  { by: "requests", name: "the largest integer is one more", file: D, from: "maximum: t.hi }", to: "maximum: t.hi + 1 }" },
  { by: "requests", name: "an integer is any number", file: D, from: 'return { type: "integer", minimum: t.lo', to: 'return { type: "number", minimum: t.lo' },
  { by: "requests", name: "a field is not required", file: D, from: "fields.map((f) => f.name));", to: "fields.map((f) => f.name).slice(1));" },
  { by: "requests", name: "other fields are taken", file: D, from: "required, properties, additionalProperties: false });", to: "required, properties });" },
  { by: "requests", name: "Conversation-Key may be left out where each message needs it", file: D, from: 'header("Conversation-Key", true,', to: 'header("Conversation-Key", false,' },
  { by: "requests", name: "Conversation-Key has any text", file: D, from: '{ type: "string", pattern: "^#" }, "the key of the conversation"', to: '{ type: "string" }, "the key of the conversation"' },
  { by: "requests", name: "Conversation-Key is needed on a port keyed by the instance", file: D, from: 'header("Conversation-Key", false, { type: "string" }, "the key of the instance', to: 'header("Conversation-Key", true, { type: "string" }, "the key of the instance' },
  { by: "requests", name: "Conversation-Key is needed on an exchange", file: D, from: 'header("Conversation-Key", false, { type: "string" }, "the id of', to: 'header("Conversation-Key", true, { type: "string" }, "the id of' },
  { by: "requests", name: "an ordered value is a string", file: D, from: 'type: ["number", "string"]', to: 'type: "string"' },
  { by: "requests", name: "an ordered value is a number", file: D, from: 'type: ["number", "string"]', to: 'type: "number"' },
  { by: "requests", name: "a decimal may start anywhere", file: D, from: 'DECIMAL = "^-?(0|', to: 'DECIMAL = "-?(0|' },
  { by: "requests", name: "a decimal may end anywhere", file: D, from: '(\\\\.[0-9]+)?$";\n/** The text', to: '(\\\\.[0-9]+)?";\n/** The text' },
  { by: "requests", name: "an ordered number has no upper limit", file: D, from: "exclusiveMaximum: LIMIT, ", to: "" },
  { by: "requests", name: "an ordered number has no lower limit", file: D, from: "exclusiveMinimum: -LIMIT, ", to: "" },
  { by: "text", name: "the limit of an ordered number is another", file: D, from: "2n ** 1024n - 2n ** 970n;", to: "2n ** 1024n - 2n ** 970n - 1n;" },
  { by: "text", name: "the limit of an ordered number is printed as a double", file: D, from: 'typeof v === "bigint" ? `\\0${v}` : v)', to: 'typeof v === "bigint" ? Number(v) / 2 : v)' },
  { by: "requests", name: "an instant is not negative", file: D, from: 'case "time": return { type: "integer", minimum: 1 - UNSAFE', to: 'case "time": return { type: "integer", minimum: 0' },
  { by: "requests", name: "a timeline's value is not negative", file: D, from: 'case "timeline": return { type: "integer", minimum: 1 - UNSAFE', to: 'case "timeline": return { type: "integer", minimum: 0' },
  { by: "requests", name: "an instant has no upper limit", file: D, from: 'maximum: UNSAFE - 1, description: "an instant', to: 'description: "an instant' },
  { by: "requests", name: "a timeline's value has no upper limit", file: D, from: "maximum: UNSAFE - 1, description: `a value of", to: "description: `a value of" },
  { by: "requests", name: "an opaque value has any text", file: D, from: 'case "opaque": return { type: "string", pattern: "^#" }', to: 'case "opaque": return { type: "string" }' },
  { by: "requests", name: "an enum has a value less", file: D, from: 'case "enum": return { enum: t.values }', to: 'case "enum": return { enum: t.values.slice(1) }' },
  { by: "requests", name: "a duration is any integer", file: D, from: 'return { type: "integer", enum: t.values,', to: 'return { type: "integer",' },
  { by: "requests", name: "an ordered value of a query is as in a body", file: D, from: 'return query ? { type: "string", pattern: DECIMAL } :', to: 'return false ? { type: "string", pattern: DECIMAL } :' },
  { by: "requests", name: "a client's contract is any", file: D, from: "{ const: p.hash }", to: '{ type: "string" }' },
  { by: "requests", name: "a body is always needed", file: D, from: "required: fields.length > 0, content", to: "required: true, content" },
  { by: "requests", name: "a body is never needed", file: D, from: "required: fields.length > 0, content", to: "required: false, content" , also: [["object(obj(fields.map((f) => [f.name, fragment(f.type)])), fields.map((f) => f.name))", "object(obj(fields.map((f) => [f.name, fragment(f.type)])), [])"]] },
  { by: "requests", name: "a unit may have no message", file: D, from: "minItems: 1, ", to: "" },
  { by: "requests", name: "the id of a unit's message may be empty", file: D, from: 'id: { type: "string", pattern: "^[^\\\\n]" }', to: 'id: { type: "string" }' },
  { by: "requests", name: "a unit's message needs no id", file: D, from: 'required: ["message", "id", ', to: 'required: ["message", ' },
  { by: "requests", name: "the fields of a unit's message are always needed", file: D, from: '...(fields.length ? ["fields"] : [])', to: '"fields"' },
  { by: "requests", name: "the fields of a unit's message are not null", file: D, from: '{ anyOf: [body, { type: "null" }] }', to: "body" },
  { by: "requests", name: "a unit is not described", file: D, from: 'if (adapter === "serveDurable" && p.messages.size) {', to: "if (false) {" },
  { by: "requests", name: "reads are not described", file: D, from: "for (const [read, r] of p.reads) {", to: "for (const [read, r] of [...p.reads].slice(1)) {" },
  { by: "requests", name: "a parameter of a read is not needed", file: D, from: "in: \"query\", required: true, schema: fragment(f.type, true) })", to: 'in: "query", required: true, schema: {} })' },
  { by: "requests", name: "a long date is any date", file: D, from: '...(pattern === null ? { "x-viz-date"', to: '...(false ? { "x-viz-date"' },
  { by: "requests", name: "a date has any text", file: D, from: "pattern: pattern ?? DATE", to: 'pattern: ""' },
  { by: "answers", name: "an answer has another word", file: A, from: 'outcome: "received", when', to: 'outcome: "taken", when' },
  { by: "answers", name: "an answer without the code", file: A, from: 'code: "runtime.unauthenticated", ', to: "" },
  { by: "answers", name: "an answer is left out", file: A, from: '  { status: 429, to: ["message"], outcome: "refused"', to: '  { status: 428, to: ["message"], outcome: "refused"' },
  { by: "answers", name: "the version of a read is left out", file: A, from: 'value: "always", version: "always" }', to: 'value: "always" }' },
  { by: "answers", name: "the refused step is left out", file: A, from: 'outcome: "violation", more: { violation: "always" }', to: 'outcome: "violation"' },
  { by: "answers", name: "the value of a read has another type", file: D, from: "own && fragment(own.type)", to: 'own && { type: "null" }' },
  { by: "answers", name: "the messages of a unit are not told", file: D, from: "schemas.Delivery = { anyOf: DELIVERIES.map((r) => answerSchema(r)) };", to: "schemas.Delivery = { anyOf: DELIVERIES.slice(1).map((r) => answerSchema(r)) };" },
  { by: "answers", name: "a header of an answer has another name", file: D, from: '"WWW-Authenticate": string', to: '"Authenticate": string' },
  { by: "answers", name: "an answer of an earlier attempt is not told", file: D, from: "![400, 401, 403, 413].includes(status)", to: "![200, 400, 401, 403, 413].includes(status)" },
  { by: "text", name: "a reference names nothing", file: D, from: "#/components/schemas/Delivery", to: "#/components/schemas/Deliveries" },
  { by: "text", name: "two operations have one name", file: D, from: "operationId: `${p.name}.${read}`", to: "operationId: p.name" },
  { by: "text", name: "the reading of numbers is not told", file: D, from: '    "x-viz-numbers": "json-parse-binary64",\n', to: "" },
  { by: "starts", name: "a port with request clauses is described", file: I, from: "not = client ?? pairs;", to: "not = client;" },
  { by: "starts", name: "the client of a contract with reads is described", file: I, from: "not = client ?? pairs;", to: "not = pairs;" },
  { by: "starts", name: "every read is refused", file: I, from: "service.ports.filter((p) => !p.provided)", to: "service.ports" },
  { by: "dates", name: "no `@` before a date", file: P, from: "kept(`^@?${", to: "kept(`^${" },
  { by: "dates", name: "a date may start anywhere", file: P, from: "kept(`^@?${", to: "kept(`${" },
  { by: "dates", name: "a date may end anywhere", file: P, from: "`${words(ys)}-${x}`))}$`);", to: "`${words(ys)}-${x}`))}`);" },
  { by: "dates", name: "a unit less at the end", file: P, from: "const z = a + (n - 1) * g;", to: "const z = a + (n - 2) * g;" },
  { by: "dates", name: "a unit more at the end", file: P, from: "const z = a + (n - 1) * g;", to: "const z = a + n * g;" },
  { by: "dates", name: "a unit more at the start", file: P, from: "Math.ceil((Math.max(from, a) - a) / g)", to: "Math.ceil((Math.max(from, a - g) - a) / g)" },
  { by: "dates", name: "a day of units is alike for every start", file: P, from: "`${(((start - a) % g) + g) % g}|", to: "`" },
  { by: "dates", name: "the first block is as the others", file: P, from: "|${Math.max(0, a - start)}|", to: "|" },
  { by: "dates", name: "the last block is as the others", file: P, from: "|${Math.min(len, z - start + 1)}`", to: "`" },
  { by: "dates", name: "every year has 365 days", file: P, from: "len = (utc(y + 1, 1, 1) - start) / DAY;", to: "len = 365;" },
  { by: "dates", name: "the time is always written", file: P, from: '24, "T", hour), some(s, s))', to: '24, "T", hour), false)' },
  { by: "dates", name: "the time may always be left out", file: P, from: '24, "T", hour), some(s, s))', to: '24, "T", hour), true)' },
  { by: "dates", name: "the seconds are always written", file: P, from: '60, ":", second), some(s, s))', to: '60, ":", second), false)' },
  { by: "dates", name: "the ms are always written", file: P, from: "[`\\\\.${any(alts)}`], some(s, s))", to: "[`\\\\.${any(alts)}`], false)" },
  { by: "dates", name: "the ms have three digits", file: P, from: "[[1, 100], [2, 10], [3, 1]]", to: "[[3, 1]]" },
  { by: "dates", name: "a point is any character", file: P, from: "[`\\\\.${any(alts)}`]", to: "[`.${any(alts)}`]" },
  { by: "dates", name: "a run of digits is one too long", file: P, from: "runs.push(j > i + 1 ? `${cs[i]}-${cs[j]}`", to: "runs.push(j > i ? `${cs[i]}-${String.fromCharCode(cs[j].charCodeAt(0) + 1)}`" },
  { by: "values", name: "the table: an integer may have a fraction", file: W, from: 'if (typeof v !== "number" || !Number.isInteger(v)) return', to: 'if (typeof v !== "number") return' },
  { by: "values", name: "the table: the least integer", file: W, from: "v >= t.lo &&", to: "v > t.lo &&" },
  { by: "values", name: "the table: the largest integer", file: W, from: "&& v <= t.hi ?", to: "?" },
  { by: "values", name: "the table: any text for an enum", file: W, from: 'typeof v === "string" && t.values.includes(v)', to: 'typeof v === "string"' },
  { by: "values", name: "the table: any number for a duration", file: W, from: 'typeof v === "number" && t.values.includes(v)', to: 'typeof v === "number"' },
  { by: "values", name: "the table: any text for an opaque value", file: W, from: 'return v.startsWith("#") ? null :', to: "return true ? null :" },
  { by: "values", name: "the table: any value for an ordered one", file: W, from: "ordOf(v) !== null ? null", to: "v !== undefined ? null" },
  { by: "values", name: "the table: a date is not read", file: W, from: 'return typeof u === "string" ? u : null;', to: "void u; return null;" },
  { by: "values", name: "the table: a number of any size for an instant", file: W, from: 'case "time": return Number.isSafeInteger(v)', to: 'case "time": return Number.isInteger(v)' },
  { by: "values", name: "the table: a number of any size for a timeline", file: W, from: 'case "timeline": return Number.isSafeInteger(v)', to: 'case "timeline": return Number.isInteger(v)' },
  { by: "values", name: "the table: another refusal", file: W, from: "should be bool, ${it()}", to: "should be a bool, ${it()}" },
  { by: "hands", name: "a sender writes a large integer as a number", file: O, from: "!(Number.isInteger(x) && Math.abs(x) >= 2 ** 53) && ", to: "" },
  { by: "hands", name: "a sender writes a large integer as a number when it is negative", file: O, from: "Math.abs(x) >= 2 ** 53", to: "x >= 2 ** 53" },
  { by: "hands", name: "a sender writes 2^53 as a number", file: O, from: "Math.abs(x) >= 2 ** 53", to: "Math.abs(x) > 2 ** 53" },
  { by: "hands", name: "a sender writes a rounded number", file: O, from: " && ordOf(x) === v ? x : s;", to: " ? x : s;" },
  { by: "adapter", name: "a number that JSON.parse rounds is taken", file: W, from: "const other = rounded.size ?", to: "const other = false ?" },
  { by: "adapter", name: "a number that JSON.parse rounds is refused for an integer too", file: W, from: 'f.type.k === "ordered" && rounded.has', to: "rounded.has" },
  { by: "adapter", name: "a number that JSON.parse rounds is taken in a unit", file: W, from: "|| unit) && rounded(", to: "|| false) && rounded(" },
  { by: "adapter", name: "a rounded number of one message of a unit is of each", file: W, from: "unit ? open[1].at as number : undefined", to: "unit ? 0 : undefined" },
  { by: "adapter", name: "the size alone of a rounded number", file: W, from: "decimalOf(token) !== decimalOf(String(x));", to: "Number.isInteger(x) && Math.abs(x) >= 2 ** 53;" },
  { by: "adapter", name: "another writing of the same number is refused", file: W, from: "decimalOf(token) !== decimalOf(String(x));", to: "token !== String(x);" },
  { by: "adapter", name: "a number too small is read as 0", file: W, from: "return Number.isFinite(x) && decimalOf", to: "return Number.isFinite(x) && x !== 0 && decimalOf" },
  { by: "requests", name: "no schema says that its number is exact", file: D, from: ', "x-viz-exact": true }', to: " }" },
  { by: "adapter", name: "a key given twice is taken", file: W, from: "if (top.keys!.has(name)) return", to: "if (false) return" },
  { by: "adapter", name: "a key given twice with an escape is taken", file: W, from: "const name = plain ?", to: "const name = true ?" },
  { by: "adapter", name: "a key is one in the whole body", file: W, from: "open.push({ keys: new Set(), at: \"\" });", to: "open.push({ keys: open[0]?.keys ?? new Set(), at: \"\" });" },
  { by: "adapter", name: "a value is a key", file: W, from: "      key = false;\n      const name", to: "      const name" },
  { by: "adapter", name: "bytes that are not UTF-8 are taken", file: W, from: "{ fatal: true, ignoreBOM: true }", to: "{ ignoreBOM: true }" },
  { by: "adapter", name: "a byte order mark is taken", file: W, from: "{ fatal: true, ignoreBOM: true }", to: "{ fatal: true }" },
  { by: "adapter", name: "a body with nothing is refused", file: W, from: "text.trim() ? JSON.parse(text) : {};", to: "JSON.parse(text);" },
  { by: "adapter", name: "a list is a body", file: W, from: 'typeof body !== "object" || Array.isArray(body)) throw', to: 'typeof body !== "object") throw' },
  { by: "adapter", name: "a field that the message does not have", file: W, from: "if (!fields.some((f) => f.name === k)) throw", to: "if (false) throw" },
  { by: "adapter", name: "a parameter that the read does not have", file: W, from: "if (!params.some((p) => p.name === k)) throw", to: "if (false) throw" },
  { by: "adapter", name: "a parameter given twice", file: W, from: "if (given.has(k)) throw", to: "if (false) throw" },
  { by: "adapter", name: "an integer of a query in any form", file: W, from: "INTEGER.test(v) ? Number(v) : v;", to: "Number(v);" },
  { by: "adapter", name: "a boolean of a query in any form", file: W, from: 'v === "true" ? true : v === "false" ? false : v;', to: 'v === "true";' },
  { by: "adapter", name: "a unit's equal ids", file: W, from: "if (new Set(msgs.map((m) => m.id)).size !== msgs.length) throw", to: "if (false) throw" },
  { by: "adapter", name: "a unit with no message", file: W, from: "if (!Array.isArray(list) || !list.length) throw", to: "if (!Array.isArray(list)) throw" },
  { by: "adapter", name: "a message that the component sends", file: W, from: '.filter((m) => compDir(p, m.name) === "?")', to: "" },
  { by: "adapter", name: "every key is the message's", file: W, from: 'per && p.provided ? "instance" : "message"', to: '"message"' },
  { by: "adapter", name: "no key is the message's", file: W, from: 'per && p.provided ? "instance" : "message"', to: '"instance"' },
  { by: "adapter", name: "a backend's reads are asked", file: W, from: "(p.provided ? p.contract.reads ?? [] : [])", to: "(p.provided ? [] : p.contract.reads ?? [])" },
  { by: "adapter", name: "a client of another contract is let in", file: F, from: "contract !== undefined && contract !== its.hash", to: "false" },
  { by: "adapter", name: "the key of a conversation is not asked", file: F, from: 'its.conversation === "message" && (key', to: "false && (key" },
  { by: "adapter", name: "an id that begins with a line feed", file: F, from: 'if (msgs.some((x) => x.id?.startsWith("\\n"))) throw', to: "if (false) throw" },
  { by: "adapter", name: "two ids of one request", file: F, from: "if (wire && id !== undefined && idem !== undefined && id !== idem) throw", to: "if (false) throw" },
];
/** what a mutant gets wrong, by the gate that must see it */
const wrong: Record<How, (load: (file: string) => Promise<unknown>) => Promise<string | null>> = {
  requests: async (load) => { const o = (await load("openapi/index.ts")) as typeof openapi; for (const c of cases) { const why = differs(c, docOf(o, c.p, c.adapter)); if (why) return why; } return null; },
  text: async (load) => { const o = (await load("openapi/index.ts")) as typeof openapi; for (const c of cases) { const why = textOf(o, c.p, c.adapter); if (why) return why; } return null; },
  answers: async (load) => {
    const o = (await load("openapi/index.ts")) as typeof openapi, docs = new Map<string, Doc>();
    for (const { p, adapter, r, a } of answered) { const k = `${p.name} ${adapter}`; if (!docs.has(k)) docs.set(k, docOf(o, p, adapter)); const why = told(docs.get(k)!, r, a); if (why) return why; }
    return null;
  },
  starts: async (load) => { const o = (await load("openapi/index.ts")) as typeof openapi; for (const p of [...DIRECTED, ...CORPUS, CLIENT]) for (const x of ADAPTERS) if ((o.describe(p.service, p.component, x).result === "described") !== (started.get(`${p.name} ${x}`) === "")) return `${p.name}, ${x}`; return null; },
  dates: async (load) => lemmaO3((await load("openapi/dates.ts")) as typeof datesM),
  values: async (load) => { const did = await agree((await load("runtime/wire.ts")) as typeof wireM, DIRECTED); return typeof did === "string" ? did : null; },
  hands: async (load) => hands((await load("runtime/http.ts")) as H, http),
  adapter: async (load) => {
    const h = (await load("runtime/http.ts")) as H;
    for (const c of [first, last]) { const did = await verdicts(h, c.p, c.adapter, c.requests, c.statuses), i = did.findIndex((x, k) => (x === 401) !== c.passes[k]); if (i >= 0) return `${c.p.name}, ${c.adapter}: ${did[i]}, and not ${c.statuses[i]}, to ${show(c.requests[i])}`; }
    return null;
  },
};
/** One copy of the sources has each mutant of a file that few others import: the file and those that lead to it, under names of their own.
 *  A copy for each mutant would load the whole runtime again */
const LEADS: Partial<Record<Mutation["file"], Mutation["file"][]>> = { [A]: [D, I], [P]: [D, I], [D]: [I], [I]: [], [W]: [F, "runtime/http.ts"], [F]: ["runtime/http.ts"] };
const src = path.resolve(here, "..", "src"), copy = path.join(tmp, "copy", "src");
fs.cpSync(src, copy, { recursive: true });
fs.cpSync(path.join(src, "..", "tz"), path.join(copy, "..", "tz"), { recursive: true });
/** what loads a file of the mutant `as` */
function mutant(m: Mutation, as: string): (file: string) => Promise<unknown> {
  const files = [m.file, ...LEADS[m.file]!], named = (f: string) => f.replace(/\.ts$/, `-${as}.ts`);
  for (const f of files) {
    const was = fs.readFileSync(path.join(copy, f), "utf8").replace(/\r\n/g, "\n");
    let is = was;
    if (f === m.file) {
      for (const [from, to] of [[m.from, m.to], ...(m.also ?? [])]) { const n = is.split(from).length - 1; if (n !== 1) throw new Error(`mutation ${m.name}: the text to replace occurs ${n} times in ${f}`); is = is.replace(from, () => to); }
      checkNames(m.name, f, was, is);
    }
    is = is.replace(/from "(\.[^"]+)\.js"/g, (all, to: string) => (files.includes(path.posix.join(path.posix.dirname(f), `${to}.ts`) as Mutation["file"]) ? `from "${to}-${as}.js"` : all));
    fs.writeFileSync(path.join(copy, named(f)), is);
  }
  return (f) => import(pathToFileURL(path.join(copy, files.includes(f as Mutation["file"]) ? named(f) : f)).href);
}
const play = async (x: Mutation, load: (file: string) => Promise<unknown>) => {
  const m = x as (typeof MUTANTS)[number];
  const see = async (how: How): Promise<string | null> => { try { return await wrong[how](load); } catch (e) { if (e instanceof Fails) return e.message; throw e; } };
  if (m.by === null) { const all: string[] = []; for (const how of Object.keys(wrong) as How[]) { const why = await see(how); if (why) all.push(`${how}: ${why}`); } line(!all.length, `the control, a copy with no mutation, ${all.length ? `fails ${all.join("; ")}` : "passes every gate"}`); return; }
  const why = await see(m.by);
  line(why !== null, `the mutation '${m.name}' ${why ? `fails (${m.by}): ${cut(why)}` : `PASSES (${m.by})`}`);
};
for (const [i, m] of MUTANTS.entries()) if (LEADS[m.file]) await play(m, mutant(m, `m${i}`));
await eachMutant(MUTANTS.filter((m) => !LEADS[m.file]), (m, _check, load) => play(m, load), true, false);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${failures ? `${failures} FAILED, ${passes} ok` : `all ${passes} ok`} in ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = failures ? 1 : 0;
