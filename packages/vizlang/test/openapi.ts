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
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type DateSpec, format, parseUnit } from "../src/lang/dates.js";
import { compDir, frontendPort, type Value } from "../src/lang/typecheck.js";
import * as answersM from "../src/openapi/answers.js";
import * as datesM from "../src/openapi/dates.js";
import * as openapi from "../src/openapi/index.js";
import { pairsReplies } from "../src/runtime/frontend.js";
import * as http from "../src/runtime/http-store.js";
import type * as HttpT from "../src/runtime/http-store.js";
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
const read = (text: string): Doc => JSON.parse(text) as Doc;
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
interface Seen { op: Doc; to: "message" | "read" | "unit" | "report" | "places"; port: string; query: string; parts: string[]; value?: unknown }
const kindOf = (route: string, method: string) => (method === "get" ? (route.endsWith("/~places") ? "places" : "read") : route.endsWith("/~DeadLetter") ? "report" : route.split("/").length === 4 ? "unit" : "message");
const decoded = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const text = (b: Buffer) => b.toString("utf8"), lenient = (b: Buffer) => new TextDecoder().decode(b);
/** the reading of numbers, for the mutation of the evaluator that 11 names */
type Reading = { numbers?: "exact" };
/** whether the body is empty or has only the white space of JSON: space, tab, line feed, carriage return. By its bytes, and not by `trim` */
const blank = (b: Buffer | undefined): boolean => (b ?? Buffer.alloc(0)).every((x) => x === 0x20 || x === 0x09 || x === 0x0a || x === 0x0d);
/** the body as a value, its numbers by rule N (JSON.parse); undefined when it is not JSON. Its bytes are read as fetch's `json` reads them,
 *  without a byte order mark and with U+FFFD for what is not UTF-8: that both are refused is for a rule to say */
function bodyOf(raw: Buffer, how: Reading): unknown {
  const t = lenient(raw);
  if (blank(raw)) return {};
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
  // (a body that is not there is valid when it is not required, whatever its schema; one of white space is a body, and `body-json` says of what)
  if (!raw.length) return !s.op.requestBody.required;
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
  target: (x, r) => new RegExp(x.characters).test(r.target),
  "entity-size": (x, _r, s) => Buffer.byteLength(s.parts[2]) <= x.max_bytes,
  "path-encoding": (_x, r) => r.target.split("?")[0].split("/").slice(1).every((p) => { try { decodeURIComponent(p); return true; } catch { return false; } }),
  "body-size": (x, r) => (r.body?.length ?? 0) <= x.max_bytes,
  "body-json": (_x, r) => { try { const t = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(r.body ?? Buffer.alloc(0)); if (!blank(r.body)) JSON.parse(t); return true; } catch { return false; } },
  "unique-keys": (_x, r) => {
    const t = lenient(r.body ?? Buffer.alloc(0)), ok = (v: Read): boolean => ("entries" in v ? new Set(v.entries.map(([k]) => k)).size === v.entries.length && v.entries.every(([, y]) => ok(y)) : !("items" in v) || v.items.every(ok));
    return blank(r.body) || ok(parsed(t));
  },
  query: (x, _r, s) => {
    const params = (s.op.parameters as Doc[]).filter((p) => p.in === "query"), given = pairsIn(s.query);
    if (s.query && s.query.split("&").some((y) => { try { decodeURIComponent(y); return false; } catch { return true; } })) return false;
    return given.length === params.length && params.every((p) => { const its = given.filter(([k]) => k === p.name); return its.length === 1 && (p.schema.type !== "integer" || new RegExp(x.integers).test(its[0][1])) && (p.schema.type !== "boolean" || ["true", "false"].includes(its[0][1])); });
  },
  "read-body": (_x, r) => !r.body?.length,
  "enqueue-id": (x, r, s) => { const [of, ...ids] = (x.needs_one as string[]).filter((n) => n !== "Idempotency-Key" || x.ports.includes(s.port)); return header(r, of) === undefined || ids.some((n) => header(r, n) !== undefined); },
  "one-id": (x, r, s) => { const [a, b] = (x.equal as string[]).map((n) => header(r, n)); return !x.ports.includes(s.port) || a === undefined || b === undefined || a === b; },
  dates: (_x, r, s, doc) => valuesIn(r, s).every(([schema, v]) => [...datesIn(doc, schema, v)].every(([d, x]) => { const t = msOf(x as string), a = msOf(d.first); return t >= a && t <= msOf(d.last) && (t - a) % d.unit_ms === 0; })),
  "exact-numbers": (_x, r, s, doc) => {
    const raw = r.body ?? Buffer.alloc(0), t = lenient(raw);
    return blank(raw) || [...exactIn(doc, s.op.requestBody.content["application/json"].schema, JSON.parse(t), parsed(t))].every((n) => !Number.isFinite(Number(n)) || new Exact(n).is(new Exact(JSON.stringify(Number(n)))));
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
CORPUS.push(program("a broker that never gives up", `type Id = opaque
contract Deliver { key k: Id  message Job(n: int[0..1])  message Ack  protocol { initial R  R ? Job -> W  W ! Ack -> D } }
service Work { provides jobs: Deliver max 2  faults { redeliver on jobs } }`, "component C for Work { on jobs[k]?Job(n) { send jobs[k]!Ack } }"));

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
  const NAUGHTY = ["%ff", "%23a", "a%2Fb", "a/b", "", "é", "\u0080", "%C3%A9", "%09", "+", "%", "...", "a".repeat(256), "a".repeat(257), "%C3%A9".repeat(128), `${"%C3%A9".repeat(128)}a`];
  const FENCES: Record<string, string>[] = [{ "viz-store": "s", "viz-generation": "1" }, { "viz-store": "s" }, { "viz-generation": "1" }, { "viz-store": "", "viz-generation": "1" }, { "viz-store": "s", "viz-generation": "0" }, { "viz-store": "s", "viz-generation": "9007199254740991" }, { "viz-store": "s", "viz-generation": "9007199254740992" }, { "viz-store": "s", "viz-generation": "01" }, { "viz-store": "s", "viz-generation": "x" },
    { "viz-fence": "1", "viz-fence-store": "t" }, { "viz-store": "s", "viz-generation": "1", "viz-fence": "1", "viz-fence-store": "t" }, { "viz-store": "s", "viz-generation": "1", "viz-fence": "1" }, { "viz-store": "s", "viz-generation": "1", "viz-fence-store": "t" }, { "viz-store": "s", "viz-generation": "1", "viz-fence": "1", "viz-fence-store": "" }, { "viz-store": "s", "viz-generation": "1", "viz-fence": "-1", "viz-fence-store": "t" }, { "viz-signature": "x" }, { "viz-store": "s", "viz-generation": "1", "viz-signature": "x" }];
  for (const port of service.ports) {
    const broker = service.broker && Object.hasOwn(service.broker, port.name) ? service.broker[port.name] : undefined;
    const keyed: Record<string, string> = { ...(port.contract.key && !(component.per && port.provided) ? { "conversation-key": "#k" } : {}), ...(broker?.deadLetter !== undefined ? { "message-id": "m", "delivery-count": "1" } : {}) }, keyedBy = keyed, hash = http.contractHash(port), base = `/v0/e/${port.name}`;
    const headers = (target: string, body: string | undefined, method: string, keyed: Record<string, string> = keyedBy) => {
      if (broker) for (const h of [{ "message-id": "a", "idempotency-key": "b" }, { "message-id": "a", "idempotency-key": "a" }, { "viz-contract": hash }, { "viz-contract": "0" }, ...FENCES] as Record<string, string>[]) post(target, body, { ...keyed, ...h }, method);
      for (const h of [{}, { "conversation-key": "" }, { "conversation-key": "a" }, { "conversation-key": "#" }, { "conversation-key": "#k" }] as Record<string, string>[]) post(target, body, h, method);
      for (const h of [{ "viz-contract": hash }, { "viz-contract": "" }, { "viz-contract": "0" }, { "viz-contract": hash.toUpperCase() }, { "message-id": "a" }, { "idempotency-key": "a" }, { "message-id": "a", "idempotency-key": "a" }, { "message-id": "a", "idempotency-key": "b" }, { "message-id": "", "idempotency-key": "b" }, { "content-type": "text/plain" }, { "x-other": "1" }, ...FENCES]) post(target, body, { ...keyed, ...h } as Record<string, string>, method);
      for (const other of NAUGHTY) post(target.replace("/v0/e/", `/v0/${other}/`), body, keyed, method);
      for (const other of ["PUT", "DELETE", "OPTIONS", method === "GET" ? "POST" : "GET"]) post(target, body, keyed, other);
      for (const x of [`/v1${target.slice(3)}`, `${target}/`, `/x${target}`, target.replace(port.name, `%${port.name.charCodeAt(0).toString(16)}${port.name.slice(1)}`), target.replace(port.name, port.name.toUpperCase()), target.replace(port.name, "none")]) post(x, body, keyed, method);
    };
    const bodies = (target: string, body: string, keyed: Record<string, string> = keyedBy) => {
      for (const b of [undefined, "", " \r\n\t", "\u00a0", "\u2028", "\v", "\f", "\ufeff", "\ufeff ", `\ufeff${body}`, ` ${body} `, "[]", "null", "1", '"a"', "{", `${body}}`, `${body}{}`, body.replace(/}$/, ",}"), body.replace(/}$/, `${body === "{}" ? "" : ","}"none":1}`), body.replace(/}$/, `${body === "{}" ? "" : ","}"__proto__":{}}`),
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
      if (broker && (whole || first)) {
        // what a broker's adapter says of a delivery, and its report that the message ended
        const report = `${target}/~DeadLetter`, by = { ...keyed, "message-id": "m", reason: "purged" };
        for (const [to, all] of [[target, keyed], [report, by]] as [string, Record<string, string>][]) for (const h of [{}, ...["", "0", "1", "01", "+1", "1.0", "1e3", "1 1", "x", "999999999999999", "1000000000000000"].map((x) => ({ "delivery-count": x })), { "enqueue-id": "" }, { "enqueue-id": "e" }] as Record<string, string>[]) {
          post(to, of(fields), { ...all, ...h });
          for (const k of ["message-id", "delivery-count"]) { const { [k]: _k, ...less } = { ...all, ...h }; post(to, of(fields), less); }
        }
        for (const x of ["", "limit", "expired", "purged", "rejected", "LIMIT", "none", "constructor"]) post(report, of(fields), { ...by, reason: x });
        const { reason: _r, ...unsaid } = by;
        post(report, of(fields), unsaid);
        for (const x of tokens(fields[0]?.type ?? { k: "bool" })) if (fields.length) post(report, of(fields, { [fields[0].name]: x }), by);
        bodies(report, of(fields), by); headers(report, of(fields), "POST", by);
        for (const x of ["~deadletter", "DeadLetter", "~places", "~DeadLetter/", "%7EDead%4Cetter", "%ff"]) post(`${target}/${x}`, of(fields), by);
        for (const b of [undefined, "", "{}"]) post(`${base}/~places`, b, {}, "GET");
        headers(`${base}/~places`, undefined, "GET");
        for (const x of [`${base}/%7Eplaces`, `${base}/~places/~DeadLetter`, `${base}/~places?a=%ff`, `${base}/~Places`]) post(x, undefined, {}, "GET");
      } else if (first) { post(`${target}/~DeadLetter`, of(fields), { ...keyed, "message-id": "m", reason: "purged" }); post(`${base}/~places`, undefined, {}, "GET"); }
      first = false;
      if (m.name === "None" || m.name === "Hi") for (const n of [http.MAX_BODY, http.MAX_BODY + 1]) post(target, `${of(fields)}${" ".repeat(n - of(fields).length)}`, keyed);
    }
    for (const r of port.provided ? port.contract.reads ?? [] : []) {
      const q = (change: Record<string, string | undefined> = {}) => r.params.flatMap((f) => { const v = Object.hasOwn(change, f.name) ? change[f.name] : inQuery(good(f.type)); return v === undefined ? [] : [`${f.name}=${encodeURIComponent(v)}`]; }).join("&");
      const target = `${base}/${r.name}`, whole = `${target}${r.params.length ? "?" : ""}${q()}`, sep = r.params.length ? "&" : "?";
      for (const f of r.params) { for (const x of new Set([...tokens(f.type).map(inQuery), "+1", "01", "1e0", "1.0", "-01", "TRUE", "1_0"])) post(`${target}?${q({ [f.name]: x })}`, undefined, {}, "GET"); post(`${target}?${q({ [f.name]: undefined })}`, undefined, {}, "GET"); post(`${whole}&${f.name}=${encodeURIComponent(inQuery(good(f.type)))}`, undefined, {}, "GET"); }
      for (const x of [whole, `${whole}${sep}é=1`, `${whole}${sep}none=1`, `${whole}${sep}`, `${whole}${sep}%ff=1`, `${whole}${sep}a=%`, `${target}?`]) post(x, undefined, {}, "GET");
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
    // (members that a unit or its message may have beside its own, with the names and the places of a rounded number)
    for (const m of whole ? its : []) for (const f of wireM.wireFields(port, m)) if (f.type.k === "ordered") {
      const fields = of(wireM.wireFields(port, m)), other = `{${JSON.stringify(f.name)}:9007199254740993}`, more = (x: string) => u(one(m)).replace(/}$/, `,${x}}`);
      for (const y of [more(`"0:${f.name}":9007199254740993`), more(`"${f.name}":9007199254740993`), more(`"0":${other}`), more(`"more":[{"fields":${other}}]`), more(`"more":[${other}]`), u(one(m, '"a"', fields, `,"more":${other}`)), u(one(m, '"a"', fields, `,"0:${f.name}":9007199254740993`))]) post(base, y, keyed);
    }
    for (const m of port.contract.messages.values()) if (compDir(port, m.name) !== "?") post(base, u(one(m)), keyed);
    for (const x of ["", "{}", "[]", "null", '{"messages":1}', '{"messages":{}}', u(), u("null"), u("1"), u("[]"), u('{"id":"a"}'), u('{"message":"None"}'), u('{"message":"none","id":"a","fields":{}}'), u(one(its[0]), one(its[0])), u(one(its[0]), one(its[0], '"b"')), u(one(its[0]), one(its[0], '"\\u0061"')), u(one(its[0])).replace(/}$/, ',"more":[1]}'), u(one(its[0])).replace(/}$/, ',"messages":[]}')]) post(base, x, keyed);
    if (whole) headers(base, u(one(its[0])), "POST");
  }
  return out;
}

// ---------------------------------------------------------------- the adapters' verdicts

interface Answer { status: number; headers: nodeHttp.IncomingHttpHeaders; body: Doc | null }
type Ask = (r: Request) => Promise<Answer>;
/** an answer of Node's own parser, given before the adapter sees the request or once its body is not one: an adapter's has always a Content-Type */
const ofNode = (a: { headers: nodeHttp.IncomingHttpHeaders }) => a.headers["content-type"] === undefined;
/** the requests here that Node may answer itself: 22 refuses a target with other characters than a URI has, and 20 gives it to the adapter */
const byNode = (r: Request) => !/^[\x21-\x7e]*$/.test(r.target);
function asker(url: string): { ask: Ask; end: () => void } {
  const agent = new nodeHttp.Agent({ keepAlive: true }), { hostname, port } = new URL(url);
  return { end: () => agent.destroy(), ask: ({ method, target, headers, body }) => new Promise((resolve, reject) => {
    const r = nodeHttp.request({ hostname, port, path: target, method, headers: { ...headers, ...(body ? { "content-length": String(body.length) } : {}) }, agent }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => { let b: Doc | null = null; try { b = JSON.parse(Buffer.concat(parts).toString()) as Doc; } catch { /* no body */ } const a = { status: res.statusCode!, headers: res.headers, body: b };
        if (method === "OPTIONS" || !ofNode(a) || (byNode({ method, target, headers }) && a.status === 400)) resolve(a); else reject(new Fails(`Node answers ${a.status} to ${method} ${cut(target)}`)); });
    });
    r.on("error", reject);
    r.end(body);
  }) };
}
type H = typeof HttpT;
type Gen = Awaited<ReturnType<typeof loadGenerated>>;
/** what a host gives for these programs, and what the test changes of it */
const HOST = { externals: new Proxy({}, { has: () => true, get: () => () => true }), counters: new Proxy({}, { has: () => true, get: () => () => 0 }) };
async function serve(h: H, g: Gen, adapter: Adapter, o: Doc = {}): Promise<{ url: string; close: () => Promise<void>; runtime: unknown; server: nodeHttp.Server }> {
  const { store, generation = 1, clock, peers = {}, authenticate = () => null, ...more } = o, quiet = { onBreach: () => {}, onViolation: () => {}, onRequestError: () => {}, onNotice: () => {}, onError: () => {}, onLost: () => {}, onStoreBreach: () => {} };
  const rest = { ...hostOf(g), ...quiet, ...(clock ? { clock } : {}), ...more }, auth = { peers, ...(authenticate ? { authenticate } : {}) };
  if (adapter === "serveHttp") { const s = await h.serveHttp(g, rest as never, { ...quiet, ...more, ...auth } as never); return { url: s.url, runtime: s.runtime, server: s.server, close: () => s.close() }; }
  const s = await h.serveDurable(g, { peerAuth: "none", ...rest, store: store ?? newStore(), generation, ...auth } as never);
  return { url: s.url, runtime: s.runtime, server: s.server, close: () => s.close({ stop: false }) };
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
/** the same requests in an order that mixes their kinds (a step that has no factor in common with their number), so that a mutation meets the request that
 *  shows it early: every one is still asked */
function scattered<T>(list: T[]): T[] {
  const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x);
  let k = Math.floor(list.length * 0.618) | 1;
  while (gcd(k, list.length) !== 1) k += 2;
  return list.map((_x, i) => list[(i * k) % list.length]);
}
async function caseOf(p: Program, adapter: Adapter, whole: boolean): Promise<Case> {
  const list = scattered(requests(p, adapter, whole)), statuses = await verdicts(http, p, adapter, list);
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
/** those of programs with a broker's port */
const brokers: Case[] = [];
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
/** which adapter a description is of when none is named, and when it says that the checks it describes run: against the `durable` of the service, and
 *  against the adapter with a host that gives no option (only the handler of these checks says no-store, which a 404 shows) */
async function adapters(o: typeof openapi): Promise<string | null> {
  for (const [durable, want] of [[" durable", "serveDurable"], ["", "serveHttp"]] as const) {
    const d = o.describe(`contract T { message Put  protocol { initial I  I ? Put -> I } }  service S${durable} { provides cli: T }`, "component C for S { on cli?Put { } }");
    if (d.result !== "described" || d.adapter !== want || read(d.document)["x-viz-adapter"].name !== want) return `a service${durable} is described as ${d.result === "described" ? d.adapter : JSON.stringify(d.errors)} serves it`;
  }
  for (const p of [...DIRECTED, ...SERVED, ...OLD]) for (const adapter of ADAPTERS) {
    const { when } = docOf(o, p, adapter)["x-viz-adapter"];
    let checks = whens.get(`${p.name} ${adapter}`);
    if (checks === undefined) {
      // (with senders it does not start without `authenticate`)
      let s: Awaited<ReturnType<typeof serve>>;
      try { s = await serve(http, await genOf(p), adapter, { authenticate: null }); } catch (e) { if (!/authenticate/.test((e as Error).message)) throw e; whens.set(`${p.name} ${adapter}`, checks = true); if (when !== "always") return `${p.name}, ${adapter}: ${when}`; continue; }
      const { ask, end } = asker(s.url);
      try { checks = (await ask({ method: "POST", target: "/v0/e/none/None", headers: {} })).headers["cache-control"] === "no-store"; } finally { end(); await s.close(); }
      whens.set(`${p.name} ${adapter}`, checks);
    }
    if ((when === "always") !== checks) return `${p.name}, ${adapter}: ${when}, and with no option the checks ${checks ? "run" : "do not run"}`;
  }
  return null;
}
const whens = new Map<string, boolean>();
const SERVED = CORPUS.filter((p) => openapi.describe(p.service, p.component, "serveHttp").result === "described");
await gate("PO15: a request passes checks 1, 3 and 4 when it is valid against the description and keeps its rules, and only then; a rule refuses with the status it says", async () => {
  let n = 0, taken = 0;
  for (const p of [...DIRECTED, ...SERVED]) for (const adapter of ADAPTERS) {
    const c = await caseOf(p, adapter, DIRECTED.includes(p));
    if (DIRECTED.includes(p)) cases.push(c);
    const kinds = (x: Program) => Object.values(x.pair.service.broker ?? {}).map((b) => b.deadLetter !== undefined);
    if (kinds(p).some((k) => !brokers.some((b) => b.adapter === adapter && kinds(b.p).includes(k)))) brokers.push(c);
    n += c.requests.length; taken += c.passes.filter(Boolean).length;
    const why = differs(c);
    if (why) throw new Fails(why);
  }
  must(brokers.length >= 2, "no program with a broker's port");
  return `${n} requests to ${DIRECTED.length + SERVED.length} programs, ${taken} taken`;
});

/** the operations of a description against the program itself: which there are, the parameters of each and whether they are needed, and whether its
 *  body is. A request cannot tell all of it: a header that is not described is passed over, and what is not said to be needed a rule may ask for */
function operationsOf(doc: Doc, p: Program, adapter: Adapter): string | null {
  const want: Record<string, string> = {}, per = p.pair.component.per !== undefined;
  for (const port of p.pair.service.ports) {
    const c = port.contract, own = per && port.provided, base = `/v0/{entity}/${port.name}`, its = [...c.messages.values()].filter((m) => compDir(port, m.name) === "?");
    const key = c.exchange ? (port.provided ? [] : ["header Conversation-Key"]) : !c.key ? [] : own ? ["header Conversation-Key"] : ["header Conversation-Key!"], contract = "header Viz-Contract", path = "path entity!";
    const says = (body: string, names: string[]) => `${body}: ${names.sort().join(", ")}`;
    const broker = p.pair.service.broker?.[port.name], letters = broker?.deadLetter !== undefined, idem = port.provided ? ["header Idempotency-Key"] : [];
    for (const m of its) {
      const body = wireM.wireFields(port, m).length ? "a body" : "a body or none";
      want[`post ${base}/${m.name}`] = says(body, [path, ...key, contract, `header Message-Id${letters ? "!" : ""}`, ...(broker ? [`header Delivery-Count${letters ? "!" : ""}`, "header Enqueue-Id", "header Delivery-Receipt"] : []), ...idem]);
      if (broker) want[`post ${base}/${m.name}/~DeadLetter`] = says(body, [path, ...key, contract, "header Message-Id!", "header Delivery-Count", "header Enqueue-Id", `header Reason${letters ? "" : "!"}`, ...idem]);
    }
    if (broker) want[`get ${base}/~places`] = says("no body", [path, ...(own ? key : []), contract]);
    for (const r of port.provided ? c.reads ?? [] : []) want[`get ${base}/${r.name}`] = says("no body", [path, ...(own ? key : []), contract, ...r.params.map((x) => `query ${x.name}!`)]);
    if (its.length && !letters) want[`post ${base}`] = says("a body", [path, ...key, contract]);
  }
  const has = Object.fromEntries(Object.entries(doc.paths as Doc).flatMap(([route, item]) => Object.entries(item as Doc).map(([method, op]) => [`${method} ${route}`, `${op.requestBody ? (op.requestBody.required ? "a body" : "a body or none") : "no body"}: ${(op.parameters as Doc[]).map((x) => `${x.in} ${x.name}${x.required ? "!" : ""}`).sort().join(", ")}`])));
  for (const k of new Set([...Object.keys(want), ...Object.keys(has)])) if (want[k] !== has[k]) return `${k} is described with ${has[k]}, and has ${want[k]}`;
  return null;
}
/** what the expressions of a blank body take, of every character alone */
const whites = new Map<string, string>();
/** what is wrong with the text of a description, apart from any request */
function textOf(o: typeof openapi, p: Program, adapter: Adapter): string | null {
  { // (what became of a message in a unit is one of the answers that a message alone has)
    const doc = docOf(o, p, adapter), rows = (doc["x-viz-answers"] as Doc[]).filter((r) => (r.to as string[]).includes("message"));
    for (const x of (doc.components.schemas.Delivery?.anyOf ?? []) as Doc[]) if (!rows.some((r) => r.outcome === x.properties.outcome.const && r.reason === x.properties.reason?.const)) return `a message of a unit may be ${JSON.stringify(x.properties)}, and none alone`;
  }
  const d = o.describe(p.service, p.component, adapter), again = o.describe(p.service, p.component, adapter);
  if (d.result !== "described" || again.result !== "described" || d.document !== again.document) return "two texts";
  const doc = read(d.document);
  if (`${JSON.stringify(doc, null, 2)}\n` !== d.document || /: null/.test(d.document)) return "another text once it is read and written again";
  const white = (doc["x-viz-rules"] as Doc[]).find((x) => x.name === "body-json")!.blank as string;
  if (!whites.has(white)) whites.set(white, ["", " \t\r\n ", ...Array.from({ length: 0x10000 }, (_x, i) => String.fromCharCode(i))].filter((x) => new RegExp(white).test(x)).map((x) => JSON.stringify(x)).join());
  if (whites.get(white) !== '""," \\t\\r\\n ","\\t","\\n","\\r"," "') return `a body of nothing is one of ${cut(whites.get(white)!)}`;
  return wellFormed(doc) ?? operationsOf(doc, p, adapter);
}
await gate("each description is a document of OpenAPI 3.1 whose references hold, the same each time it is printed and once it is read and written again, with the operations of its program and the parameters of each", () => {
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
      const a = says(() => w.valuesOf(msg, fields, Object.fromEntries(fields.map((f, i) => [f.name, values[i]])))), b = says(() => rt.message(port, msg, [...values])), big = fields[k].type.k === "time" && Number.isInteger(v) && !Number.isSafeInteger(v);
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
          for (const [xi, x] of DECIMALS.entries()) for (const two of [false, true]) {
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

// ---------------------------------------------------------------- what Node's HTTP parser answers, and what the adapter does

/** `adapter`: the adapter answers, with this status, on every version. `node`: Node does, and the status is its own. `either`: which of the two
 *  is a matter of Node's version, and the request is refused by both, or is not HTTP. `runs`: a request that is whole came before the bytes
 *  that are none, and the adapter took it, though what the client sees may be Node's answer to the rest */
interface Raw { says: string; raw: string; by: "adapter" | "node" | "either"; status: number[]; runs?: boolean; ends?: boolean }
const crlf = "\r\n", HOSTED = `Host: h${crlf}`, sized = (b: string) => `Content-Length: ${b.length}${crlf}`, CHUNKED = `Transfer-Encoding: chunked${crlf}`;
const rawOf = (target: string, headers = sized("{}"), body = "{}", version = "HTTP/1.1", method = "POST") => `${method} ${target} ${version}${crlf}${HOSTED}${headers}${crlf}${body}`;
/** the requests to `none`, a message with no field, whose contract has the hash `hash` */
function raws(none: string, hash: string, adapter: Adapter): Raw[] {
  const row = (by: Raw["by"], status: number[], says: string, raw: string, o: Partial<Raw> = {}): Raw => ({ by, status, says, raw, ...o }), one = none.replace("/v0/", "/v0/e"), h = (x: string) => rawOf(none, `${sized("{}")}${x}${crlf}`);
  return [
    row("adapter", [401], "a request", rawOf(none)),
    // the target
    ...["\xe9", "\xc3\xa9", "\x80", "\xff", "\t", "\f"].map((c) => row("either", [400], `${JSON.stringify(c)} in the path`, rawOf(one.replace("/v0/", `/v0/${c}`)))),
    row("either", [400], "a byte that is not ASCII in the query", rawOf(`${none}?a=\xe9`)),
    ...["\x00", "\x01", "\x7f", " "].map((c) => row("node", [400], `${JSON.stringify(c)} in the path`, rawOf(one.replace("/v0/", `/v0/${c}`)))),
    row("adapter", [401], "the visible characters that a URI has not", rawOf(one.replace("/v0/", '/v0/"<>\\^`{|}#'))),
    row("adapter", [404], "a fragment", rawOf(`${none}#x`)), row("adapter", [404], "a target with its host", rawOf(`http://h${none}`)), row("node", [400], "a target with no slash", rawOf(none.slice(1))),
    row("adapter", [adapter === "serveHttp" ? 401 : 400], "a long name", rawOf(one.replace("/v0/", `/v0/${"a".repeat(12_000)}`))), row("node", [431], "a target over 16 KiB", rawOf(one.replace("/v0/", `/v0/${"a".repeat(17_000)}`))),
    // the headers
    row("node", [431], "a header over 16 KiB", h(`X-A: ${"a".repeat(17_000)}`)), row("either", [431, 401], "2,500 headers", h(`b:${crlf}`.repeat(2499) + "b:")), row("adapter", [401], "500 headers", h(`b:${crlf}`.repeat(499) + "b:")),
    ...["\x00", "\x01", "\x7f", "\r", "\n", `${crlf} `].map((c) => row("node", [400], `${JSON.stringify(c)} in a header`, h(`Message-Id: a${c}b`))),
    row("adapter", [401], "a tab and a byte of Latin-1 in a header", h("Message-Id: a\t\xe9")), row("adapter", [401], "white space around a header", h("Viz-Contract:  \t" + hash + " \t")),
    row("either", [400, 401], "a space before the colon", h("Viz-Contract : x")), row("either", [400, 401], "a space in the name of a header", h("Viz Contract: x")), row("node", [400], "a header without a colon", h("Viz-Contract")),
    // (joined by a comma: the hash twice is no hash, and the same id twice is another id)
    row("adapter", [401], "a header twice", h(`Message-Id: a${crlf}Message-Id: a`)), row("adapter", [409], "Viz-Contract twice", h(`Viz-Contract: ${hash}${crlf}Viz-Contract: ${hash}`)),
    row("adapter", [400], "an id twice, and once in the other header", h(`Message-Id: a${crlf}Message-Id: a${crlf}Idempotency-Key: a`)), row("adapter", [401], "the two ids joined alike", h(`Message-Id: a${crlf}Message-Id: a${crlf}Idempotency-Key: a, a`)),
    row("node", [400], "no Host", rawOf(none).replace(HOSTED, "")), row("adapter", [401], "Host twice", h("Host: other")),
    // the length of the body
    row("adapter", [401], "no body and no length", rawOf(none, "", "")), row("node", [400], "a body and no length", rawOf(none, ""), { runs: true }), row("node", [400], "a length below the body's", rawOf(none, sized("")), { runs: true }),
    row("node", [400], "a length over the body's", rawOf(none, sized("{}   ")), { ends: true }), ...["-1", "+2", "2x", "", "2, 2", "9".repeat(30)].map((x) => row("node", [400], `the length ${JSON.stringify(x)}`, rawOf(none, `Content-Length: ${x}${crlf}`))),
    row("node", [400], "the length twice", h("Content-Length: 2")), row("node", [400], "two lengths", h("Content-Length: 3")),
    // chunks
    row("adapter", [401], "chunks", rawOf(none, CHUNKED, `1${crlf}{${crlf}1${crlf}}${crlf}0${crlf}${crlf}`)), row("adapter", [400], "chunks that are not JSON", rawOf(none, CHUNKED, `1${crlf}{${crlf}0${crlf}${crlf}`)), row("adapter", [401], "a chunk with an extension", rawOf(none, CHUNKED, `2;a=b${crlf}{}${crlf}0${crlf}${crlf}`)),
    row("adapter", [401], "a header after the chunks, which is not read", rawOf(none, CHUNKED, `2${crlf}{}${crlf}0${crlf}Viz-Contract: x${crlf}${crlf}`)),
    row("node", [400], "a chunk longer than its length", rawOf(none, CHUNKED, `2${crlf}{}x${crlf}0${crlf}${crlf}`)), row("node", [400], "a chunk with no length", rawOf(none, CHUNKED, `zz${crlf}{}${crlf}0${crlf}${crlf}`)), row("node", [400], "chunks without a last one", rawOf(none, CHUNKED, `2${crlf}{}${crlf}`), { ends: true }),
    row("node", [400], "chunks and a length", rawOf(none, `${CHUNKED}${sized("{}")}`, `2${crlf}{}${crlf}0${crlf}${crlf}`)), row("node", [400], "an encoding that is not chunked", rawOf(none, `Transfer-Encoding: gzip${crlf}`)), row("node", [400], "an encoding after chunked", rawOf(none, `Transfer-Encoding: chunked, gzip${crlf}`, `2${crlf}{}${crlf}0${crlf}${crlf}`)),
    // the first line
    row("adapter", [401], "Expect: 100-continue", h("Expect: 100-continue")), row("node", [417], "another Expect", h("Expect: x")), row("adapter", [401], "HTTP/1.0", rawOf(none, undefined, undefined, "HTTP/1.0")), row("node", [400], "HTTP/1.2", rawOf(none, undefined, undefined, "HTTP/1.2")),
    row("node", [400], "a method that is none", rawOf(none, undefined, undefined, undefined, "FOO")), row("node", [400], "a method in small letters", rawOf(none, undefined, undefined, undefined, "post")), row("either", [400, 405], "a method that not every version has", rawOf(none, undefined, undefined, undefined, "QUERY")),
  ];
}
/** sends the bytes, one for each character, and gives the first answer: its status, and whether it has a Content-Type */
const firstAnswer = (port: number, r: Raw) => new Promise<{ status: number; headers: nodeHttp.IncomingHttpHeaders }>((resolve, reject) => {
  const k = net.connect(port, "127.0.0.1"), got: Buffer[] = [], late = setTimeout(() => { k.destroy(); reject(new Fails(`${r.says}: no answer`)); }, 20_000);
  const see = (closed: boolean) => {
    const t = Buffer.concat(got).toString("latin1").replace(/^HTTP\/1\.1 100 [^]*?\r\n\r\n/, ""), end = t.indexOf("\r\n\r\n");
    if (end < 0) { if (closed) { clearTimeout(late); reject(new Fails(`${r.says}: the connection is closed without an answer`)); } return; }
    clearTimeout(late); k.destroy();
    resolve({ status: Number(t.slice(9, 12)), headers: Object.fromEntries(t.slice(0, end).split("\r\n").slice(1).map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 2)])) });
  };
  k.on("data", (b: Buffer) => { got.push(b); see(false); }).on("error", () => {}).on("close", () => { see(true); });
  k.write(Buffer.from(r.raw, "latin1"));
  if (r.ends) k.end();
});
await gate("a request that is not HTTP is answered by Node, with no Content-Type, and the host is asked nothing unless a whole request came before the bytes that are none; what else differs from one version of Node to another is refused by both", async () => {
  const seen = { adapter: 0, node: 0 };
  for (const adapter of ADAPTERS) {
    let asked = 0;
    const p = DIRECTED[0], s = await serve(http, await genOf(p), adapter, { authenticate: () => { asked++; return null; } }), doc = docOf(openapi, p, adapter), x = doc["x-viz-http"], port = p.pair.service.portByName.get("cli")!;
    must(x.content === false && x.first_attempt === "unknown" && x.retry === "unknown", "x-viz-http");
    try {
      for (const r of raws("/v0/e/cli/None", http.contractHash(port), adapter)) {
        const were = asked, a = await firstAnswer(Number(new URL(s.url).port), r), node = ofNode(a), what = `${adapter}: ${r.says}: ${a.status} of ${node ? "Node" : "the adapter"}`;
        must(r.status.includes(a.status) && (r.by === "either" || node === (r.by === "node")), what);
        must(!node || x.answers.includes(a.status), `${what}, which x-viz-http has not`);
        // (given after the body was read, or not at all)
        must(asked - were === (r.runs || (!node && a.status === 401) ? 1 : 0), `${what}, and the host was asked ${asked - were} times`);
        seen[node ? "node" : "adapter"]++;
      }
    } finally { await s.close(); }
  }
  return `Node ${process.versions.node}: ${seen.node} answers of Node, ${seen.adapter} of the adapter`;
});
/** the adapter's own check of the target, whatever the parser lets pass: it is given to the adapter behind the parser */
async function targets(h: H): Promise<string | null> {
  for (const adapter of ADAPTERS) {
    const p = DIRECTED[0], s = await serve(h, await genOf(p), adapter), { ask, end } = asker(s.url);
    s.server.prependListener("request", (q: nodeHttp.IncomingMessage) => { q.url = JSON.parse(q.headers["x-target"] as string) as string; });
    try {
      for (const [target, status] of [["/v0/e/cli/None", 401], ["/v0/!~/cli/None", 401], ...["é", "Ã©", "\u0080", "ÿ", "\t", "\f", " ", "\u007f"].flatMap((c) => [[`/v0/${c}/cli/None`, 400], [`/v0/e/cli/None?${c}`, 400], [`/v0/e/cli/None${c}`, 400]])] as [string, number][]) {
        const a = await ask({ method: "POST", target: "/", headers: { "x-target": JSON.stringify(target).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`) } });
        if (a.status !== status) return `${adapter}: ${a.status}, and not ${status}, to ${JSON.stringify(target)}`;
      }
    } finally { end(); await s.close(); }
  }
  return null;
}
await gate("a target with a character that is not visible ASCII is refused by the adapter when Node's parser lets it pass", async () => { const why = await targets(http); must(why === null, String(why)); });
/** OI-30 in the handler of 0.1, for a message, a unit and a hand-off: a name of 256 bytes is taken and a longer one is refused, by `serveDurable` alone */
async function names(h: H): Promise<string | null> {
  for (const adapter of ADAPTERS) {
    const s = await serve(h, await genOf(RECEIVERS[1]), adapter, { authenticate: null }), { ask, end } = asker(s.url), unit = '{"messages":[{"message":"Put","id":"u","fields":{"p":1}}]}';
    try {
      for (const [name, fits] of [["a".repeat(256), true], ["%C3%A9".repeat(128), true], ["a".repeat(257), false], [`${"%C3%A9".repeat(128)}a`, false], ["a".repeat(5000), false]] as const) for (const [i, [to, body, headers]] of ([["/Put", '{"p":1}', {}], ["", unit, {}], ["/Put", '{"p":1}', { "viz-store": "s", "viz-generation": "1", "message-id": "h" }]] as [string, string, Record<string, string>][]).entries()) {
        const a = await ask({ method: "POST", target: `/v0/${name}/cli${to}`, headers, body: Buffer.from(body) }).catch((e: unknown): Answer => ({ status: 0, headers: {}, body: { error: `no answer: ${String(e)}` } })), want = fits || adapter === "serveHttp" ? 200 : 400;
        if (i === 2 && fits && adapter === "serveDurable" ? a.status === 400 : a.status !== want) return `${adapter}: ${a.status} ${JSON.stringify(a.body)}, and not ${want}, to ${cut(name)}${to}`;
        if (want === 400 && !/longer than 256 bytes/.test(String(a.body?.error))) return `${adapter}: ${JSON.stringify(a.body)}`;
      }
      if ((await ask({ method: "POST", target: "/v0/e/cli/Put", headers: {}, body: Buffer.from('{"p":1}') })).status !== 200) return `${adapter}: the service does not go on`;
    } finally { end(); await s.close(); }
  }
  return null;
}
await gate("the handler of 0.1 refuses a name that the store of serveDurable cannot keep, with 400, and takes the longest that it can", async () => { const why = await names(http); must(why === null, String(why)); });

await gate("a description is of serveDurable for a durable service and of serveHttp for any other, when no adapter is named, and says when its checks run", async () => { const why = await adapters(openapi); must(why === null, String(why)); must(new Set(whens.values()).size === 2, "one of the two never happens"); });

// Lemma O3
const DAY = 86_400_000, at0 = (iso: string) => msOf(iso);
const SPECS: [string, DateSpec][] = ([["days of a leap year", DAY, "2024-01-01", 366], ["days over 1900, no leap year", DAY, "1899-12-30", 800], ["weeks", 7 * DAY, "2026-01-05", 520], ["31 days", 31 * DAY, "2020-02-29", 90], ["the first days", DAY, "0001-01-01", 400], ["the last days", DAY, "9999-01-01", 365], ["the last 7 hours", 25_200_000, "9999-12-01T03:00", 100],
  ["hours", 3_600_000, "2026-02-27T22:00", 100], ["7 hours", 25_200_000, "2026-01-01T05:00", 500], ["half a day from an hour", DAY / 2, "2026-01-01T01:00", 100], ["days from an hour", DAY, "2026-01-01T09:30", 400], ["15 minutes", 900_000, "2026-12-31T20:00", 200], ["7 minutes", 420_000, "2026-01-01T00:03", 400], ["90 s", 90_000, "2026-01-01T23:58:30", 100], ["seconds", 1000, "2026-01-01T23:59:01", 400], ["11 s", 11_000, "2026-01-01T00:00:05", 300],
  ["100 ms", 100, "2026-01-01T00:00:59.700", 200], ["ms", 1, "2026-01-01T00:00:59.995", 1200], ["13 ms", 13, "2026-01-01T00:00:00.001", 300], ["one unit", DAY, "2026-07-04", 1]] as [string, number, string, number][]).map(([name, g, first, n]) => [name, { g, a: at0(first), n } as DateSpec]);
/** the texts that the expression and the reader do not take alike, over every unit, two beyond each end, and the malformed forms */
function lemmaO3(m: typeof datesM): string | null {
  for (const [name, s] of SPECS) {
    const e = m.datePattern(s);
    if (e === null || e.length > 65_536) return `${name}: ${e === null ? "no expression" : `an expression of ${e.length} characters`}`;
    const x = new RegExp(e, "u");
    for (const t of [...dateTexts(s, Array.from({ length: s.n + 4 }, (_, i) => i - 2).filter((i) => { const y = s.a + i * s.g; return y >= at0("0001-01-02") && y < at0("9999-12-31"); })), ...BAD_DATES, "9999-12-31", "9999-12-31T23:59:59.999", "0001-01-01", ...[0, s.n - 1].map((i) => format(i, s)).flatMap((t) => [`x${t}`, ` ${t}`, `${t} `, `${t}x`, `${t}\n`, t.replace(".", ","), t.replace("-", "."), t.replace("T", " ")])])
      if (x.test(t) !== (typeof parseUnit(t, s, "d") === "number")) return `${name}: ${JSON.stringify(t)} is ${x.test(t) ? "" : "not "}of the expression`;
  }
  // units that do not divide a day make each year another one: the expression has a bound, and so has the work, which is told. (Few years come first:
  // without the bound of the work the last ones do not end)
  const from = at0("0001-01-01"), years = (y: number, g: number): DateSpec => ({ g, a: from, n: Math.floor((at0(`${String(y + 1).padStart(4, "0")}-01-01`) - from - 1) / g) + 1 }) as DateSpec;
  for (const [g, y, printed] of [[DAY, 9998, true], [25_200_001, 2, true], [25_200_001, 3, false], [25_200_001, 20, false], [86_400_001, 5, true], [86_400_001, 9998, false], [864_000_001, 60, true], [864_000_001, 9998, false], [366 * DAY + 1, 9998, false], [366 * DAY + 3_600_000, 9998, false], [1001, 9998, false]] as [number, number, boolean][]) {
    const work = { steps: 0 }, e = m.datePattern(years(y, g), work), what = `dates of ${g} ms over ${y} years`;
    // (each year is one step at the least)
    if (work.steps < y || work.steps > 2_100_000) return `${what} take ${work.steps} steps`;
    if (printed ? e === null : e !== null) return `${what}: ${e === null ? "no expression" : `an expression of ${e.length} characters`}`;
    if (e !== null && e.length > 65_536) return `${what}: an expression of ${e.length} characters`;
  }
  return null;
}
await gate("Lemma O3: the expression of a date takes the texts that its reader takes, and no other; its length has a bound, and so has the work, whatever the unit", () => { const why = lemmaO3(datesM); must(why === null, String(why)); return `${SPECS.length} types`; });

// ---------------------------------------------------------------- the answers (OI-5: a gate, not a theorem)

/** the rows that this gate does not meet, each with the kind of request: they need a store under other rules of a time zone (zones-runtime.ts), an id
 *  whose record is gone (durable-runtime.ts), or closed conversations and receipts with messages still in flight (honest-peers.ts), or an instance from
 *  before the ledger of a broker's messages (f9-runtime.ts) */
const UNMET = ["serveHttp message 503 deferred receipt", "serveHttp report 200 ignored before_upgrade", "serveHttp message 500 error runtime.recorded_not_run", "serveDurable message 200 replayed", "serveDurable message 503 deferred receipt", "serveDurable report 200 ignored before_upgrade", "serveDurable message 500 error runtime.recorded_not_run",
  ...["message", "read", "unit", "report", "places"].map((to) => `serveDurable ${to} 503 refused runtime.tz_stored_mismatch`)];
/** what a client may conclude, by 3.6 of the document: the answers that say what became of the request itself, on any attempt; those that are of this
 *  attempt alone, so that on a retry the request may have been taken before; those of a request that was not taken yet; and those that say nothing */
const CLASSES: [string[], string, string][] = [
  [["200 dead_letter", "200 ended", "200 ignored acknowledged", "200 ignored told", "200 ignored before_upgrade", "200 received", "200 discarded", "200 replayed", "200", "200 taken", "200 rejected protocol", "200 rejected late", "200 rejected window", "200 refused", "409 rejected protocol", "409 rejected late", "409 rejected window", "409 rejected runtime.instance_key_taken", "429 refused", "500 violation", "500 refused"], "definite", "definite"],
  [["400", "401 runtime.unauthenticated", "403 runtime.origin_refused", "403 runtime.sender_refused", "403 refused runtime.peer_unauthenticated", "404", "405", "409 rejected runtime.contract_mismatch", "409 rejected runtime.id_reuse", "412 fenced", "413"], "definite", "unknown"],
  [["503 deferred", "503 deferred receipt", "503 deferred acknowledgement", "503 refused", "503 refused runtime.tz_stored_mismatch", "503 error"], "transient", "transient"],
  [["409 unknown runtime.received_before", "500 error", "500 error runtime.recorded_not_run"], "unknown", "unknown"],
];
/** headers of an answer that are HTTP's own or of cross-origin requests, and are not described */
const PLAIN = ["content-type", "content-length", "transfer-encoding", "connection", "keep-alive", "date", "cache-control", "vary", "access-control-allow-origin", "access-control-expose-headers"];
/** the answers met, for the mutations */
const answered: { p: Program; adapter: Adapter; r: Request; a: Answer; after?: boolean }[] = [];
const rowName = (...x: unknown[]) => { const r = x.pop() as Doc; return [...x, r.status, r.outcome, r.reason, r.code].filter((y) => y !== undefined).join(" "); };
const met = new Set<string>();
/** what is wrong with an answer, by the description: its body, its headers, and its row of `x-viz-answers`; `after`: an attempt of the same request was taken */
function told(doc: Doc, r: Request, a: Answer, after = false): string | null {
  const s = operation(doc, r), to = s?.to ?? "path", b = a.body;
  if (ofNode(a) && byNode(r)) return null; // (not of the adapter: x-viz-http)
  if (b === null) return "it has no body of JSON";
  const rows = (doc["x-viz-answers"] as Doc[]).filter((x) => x.status === a.status && (x.to as string[]).includes(to) && ["outcome", "reason", "code"].every((k) => x[k] === b[k]));
  if (rows.length !== 1) return `x-viz-answers has ${rows.length} rows for it`;
  met.add(rowName(doc["x-viz-adapter"].name, to, rows[0]));
  const [row] = rows, cls = CLASSES.find(([names]) => names.includes(rowName(row)));
  if (!cls || row.first_attempt !== cls[1] || row.retry !== cls[2]) return `its class is ${row.first_attempt}, and ${row.retry} on a retry`;
  if (after && a.status >= 400 && row.retry === "definite") return "the request was taken by an attempt before, and the row says that a retry's answer is definite";
  if (!s) return Object.keys(b).join() === "error" ? null : "its body";
  const its = s.op.responses[a.status] as Doc | undefined, response = its?.$ref ? at(doc, its.$ref) : its;
  if (!response) return "its operation has no such status";
  if (!valid(doc, response.content["application/json"].schema, b)) return "its body is not valid";
  for (const [h, x] of Object.entries((response.headers ?? {}) as Doc)) { const v = a.headers[h.toLowerCase()]; if (v === undefined ? !["Idempotent-Replayed", "Places"].includes(h) : !valid(doc, x.schema, v)) return `its header ${h} is ${v}`; }
  const names = Object.keys((response.headers ?? {}) as Doc).map((h) => h.toLowerCase()), more = Object.keys(a.headers).find((h) => !PLAIN.includes(h) && !names.includes(h));
  return more ? `its header ${more} is not described` : null;
}
/** a keyed port with a rejection, an opening past `max`, a refused step and a deferral */
const UNITS = program("units", `type K = opaque
contract C { key k: K  message Open  message More  message Twice  message Done  queue 4  protocol { initial I  I ? Open -> G  G ? More -> B  B ! Done -> E  I ? Twice -> B }  read N: int[0..1] }
service S { provides p: C max 1 }`, "component P for S { read N = 0  on p[k]?Open { }  on p[k]?More { send p[k]!Done }  on p[k]?Twice { send p[k]!Done  send p[k]!Done } }");
/** The answers to units and to a VIZ peer's messages, by what became of each message: the status is 200, or that of the message
 *  that turned the unit away, which is the last one told, by the rows of `answers.ts` for a message alone. Each is one of the
 *  description's, and the description has no other. Null, or what is wrong */
async function units(h: H, o: typeof openapi, rows: typeof answersM, adapter: Adapter): Promise<string | null> {
  const doc = docOf(o, UNITS, adapter), late = adapter === "serveHttp" ? "deferred" : "refused", hung: nodeHttp.ServerResponse[] = [], peer = nodeHttp.createServer((_q, res) => { hung.push(res); }), seen = new Set<string>();
  await new Promise<void>((ok) => peer.listen(0, "127.0.0.1", ok));
  const s = await serve(h, await genOf(UNITS), adapter, { authenticate: () => "me", peers: { p: `http://127.0.0.1:${(peer.address() as net.AddressInfo).port}` } }), { ask, end } = asker(s.url);
  try {
    // (an opening is deferred at `max + 1` entries, not 64 later: how many there may be is the runtime's gate, not this one's)
    type Caps = { sem: { cap(i: number): number } };
    const { sem } = adapter === "serveHttp" ? s.runtime as Caps : (s.runtime as { inner: Caps }).inner, cap = sem.cap.bind(sem);
    sem.cap = (i) => cap(i) - 64;
    let n = 0;
    const fence = { "viz-store": "s", "viz-generation": "1" };
    // the key, the messages, what becomes of each, and the status that a message alone gets from a client (none: units only)
    const steps: [string, string[], string, number?][] = [
      ["#v", ["More", "Twice"], "rejected+violation"], ["#v", ["Twice"], "violation", 500],
      ["#a", ["More", "Open"], "rejected+received"], ["#b", ["Open"], "refused", 429], ["#b", ["More", "Open"], "rejected+refused"], ["#b", ["More"], "rejected", 409],
      ["#a", ["More", "More"], "received+rejected"], ["#c", ["Open", "More"], "received+received"],
      ["#d", ["More", "Open"], "rejected+deferred"], ["#d", ["Open"], "deferred", 503],
    ];
    for (const [k, ms, want, alone] of steps) for (const by of ["client", "peer"]) {
      if (by === "peer" && want.includes("received")) continue; // (once: it moves the conversation)
      const head = { "conversation-key": k, ...(by === "peer" ? fence : {}) }, id = () => `m${++n}`;
      const r: Request = { method: "POST", target: "/v0/e/p", headers: head, body: Buffer.from(JSON.stringify({ messages: ms.map((message) => ({ message, id: id() })) })) };
      const a = await ask(r), ds = (a.body?.deliveries ?? []) as Doc[], got = ds.map((d) => d.outcome).join("+"), last = ds.at(-1);
      const row = rows.DELIVERIES.find((x) => x.outcome === last?.outcome && x.reason === last?.reason), status = row && row.status >= 500 ? row.status : 200, why = told(doc, r, a);
      if (got !== want || a.status !== status || a.body?.outcome !== (status === 200 ? "taken" : status === 503 ? late : "refused")) return `a unit of a ${by} whose messages are ${got}, and not ${want}, is answered ${a.status} ${a.body?.outcome}, and not ${status}`;
      if (why) return `the answer ${a.status} to a unit that is ${got}: ${why}`;
      if (status !== 200 && ds.slice(0, -1).some((d) => Object.keys(d).join() !== "outcome")) return `the answer ${a.status} to a unit that is ${got} says more than the outcome of a message before the last: ${JSON.stringify(ds)}`;
      seen.add(`${a.status} ${a.body?.outcome}`);
      if (alone === undefined) continue;
      const m: Request = { method: "POST", target: `/v0/e/p/${ms[0]}`, headers: { ...head, "message-id": id() } }, b = await ask(m), as = by === "peer" && alone < 500 ? 200 : alone, whyOne = told(doc, m, b);
      if (b.status !== as || b.body?.outcome !== want || whyOne) return `a message of a ${by} that is ${want} is answered ${b.status} ${b.body?.outcome}, and not ${as}${whyOne ? `: ${whyOne}` : ""}`;
    }
  } finally { end(); await s.close(); for (const r of hung) r.destroy(); await new Promise<void>((ok) => { peer.closeAllConnections(); peer.close(() => ok()); }); }
  const more = (doc["x-viz-answers"] as Doc[]).filter((r) => (r.to as string[]).includes("unit") && ["taken", "refused", "deferred"].includes(r.outcome) && r.code === undefined && !seen.has(`${r.status} ${r.outcome}`));
  return more.length ? `no unit is answered ${more.map((r) => `${r.status} ${r.outcome}`).join(", ")}, which the description has` : null;
}
await gate("a unit is answered by what became of its messages, as the description says: 200 also when none was taken, and else as the message that turned it away; and a VIZ peer's message as a unit of one", async () => { for (const adapter of ADAPTERS) { const why = await units(http, openapi, answersM, adapter); must(why === null, `${adapter}: ${why}`); } return "10 units, of a client and of a VIZ peer, to each adapter"; });
await gate("every answer is one of its operation: its status, its body, its headers, and one row of x-viz-answers", async () => {
  let n = 0;
  // (the rows that the gate of units met are met here again, so that the mutations have an answer of each)
  const before = [...met];
  met.clear();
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
  const keyed = program("an instance for each key", "type Id = opaque\ncontract C { key k: Id  message Hi  protocol { initial I  I ? Hi -> I } }\nservice Own { provides c: C }", "component X for Own per k: Id { on c?Hi { } }");
  for (const adapter of ADAPTERS) {
    const doc = docOf(openapi, few, adapter), get = (headers: Record<string, string> = {}): Request => ({ method: "GET", target: "/v0/e/chat/Size", headers }), body = (id: string) => `{"message":"Hi","id":"${id}","fields":{"t":"#a"}}`;
    const hi = (key: string, id: string, more: Record<string, string> = {}, t = "#a"): Request => ({ method: "POST", target: "/v0/e/chat/Hi", headers: { "conversation-key": key, "message-id": id, ...more }, body: Buffer.from(JSON.stringify({ t })) }), unit = (key: string, id: string, more: Record<string, string> = {}): Request => ({ method: "POST", target: "/v0/e/chat", headers: { "conversation-key": key, ...more }, body: Buffer.from(`{"messages":[${body(id)}]}`) });
    const asks = async (o: Doc, list: [Request, number][], p = few, d = doc) => {
      const s = await serve(http, await genOf(p), adapter, o), { ask, end } = asker(s.url), taken = new Set<string>();
      try { for (const [r, status] of list) { const a = await ask(r), id = r.method === "POST" ? r.headers["message-id"] : undefined, after = id !== undefined && taken.has(id), why = a.status === status ? told(d, r, a, after) : `not ${status}`; if (id && a.status === 200) taken.add(id); must(why === null, `${adapter}: ${a.status} ${JSON.stringify(a.body)} ${JSON.stringify(a.headers)}: ${why}: ${show(r)}`); answered.push({ p, adapter, r, a, after }); n++; } } finally { end(); await s.close(); }
    };
    const durable = adapter === "serveDurable", who = { authenticate: (r: HttpT.AuthRequest) => (r.headers.authorization === "none" ? null : r.headers.authorization ?? "A"), cors: { origins: ["https://shop.example"] } }, none = { authorization: "none" }, B = { authorization: "B" }, evil = { origin: "https://evil.example" }, fence = { "viz-store": "s", "viz-generation": "1" };
    await asks(who, [[hi("#1", "a"), 200], [hi("#1", "a"), 200], [hi("#1", "a", {}, "#b"), durable ? 409 : 200], [hi("#1", "k", { "idempotency-key": "k" }), 200], [hi("#1", "k", { "idempotency-key": "k" }, "#b"), 409], [hi("#2", "b"), 429], [get(), 200], ...[none, B, evil].flatMap((h): [Request, number][] => [[hi("#1", "c", h), h === none ? 401 : 403], [get(h), h === none ? 401 : 403], [unit("#1", "c", h), h === none ? 401 : 403]]),
      [unit("#1", "u"), 200], [unit("#2", "v"), 200], [hi("#2", "w", { "viz-store": "s", "viz-generation": "1" }), 200],
      // (a unit again; one with an id of another request; and, in memory, one with a message on record and one before it that is not)
      [unit("#1", "u"), 200], [{ ...unit("#1", "u"), body: Buffer.from(unit("#1", "u").body!.toString().replace('"#a"', '"#b"')) }, 409], ...(durable ? [] : [[{ ...unit("#1", "u"), body: Buffer.from(`{"messages":[${body("z")},${body("u")}]}`) }, 500] as [Request, number]])]);
    // each refusal of a form or of a sender, first of a new request, then of one that was taken before
    const large = (r: Request): Request => ({ ...r, body: Buffer.concat([r.body!, Buffer.alloc(http.MAX_BODY, " ")]) }), other = { "viz-contract": "x" }, gen = (g: number) => ({ "viz-store": "s", "viz-generation": String(g) });
    await asks(who, [...(["n", "a"] as const).flatMap((id): [Request, number][] => [...(id === "a" ? [[hi("#1", "a"), 200] as [Request, number]] : []), [hi("#1", id, none), 401], [hi("#1", id, B), 403], [hi("#1", id, evil), 403], [hi("#1", id, other), 409], [large(hi("#1", id)), 413], [hi("1", id), 400]]), [get(other), 409], [{ ...get(), target: "/v0/%ff/none/Size" }, 400], [{ ...get(), target: "/v0/e/none/Size" }, 404], [{ ...get(), method: "POST" }, 405],
      [unit("#1", "n", other), 409], [large(unit("#1", "n")), 413], [unit("1", "n"), 400],
      ...(durable ? [[{ ...unit("#1", "a"), body: Buffer.from(unit("#1", "a").body!.toString().replace('"#a"', '"#b"')) }, 409],
        [hi("#1", "p", gen(1)), 200], [hi("#1", "q", gen(2)), 200], [hi("#1", "p", gen(1)), 412], [hi("#1", "r", gen(1)), 412], [unit("#1", "s", gen(1)), 412]] as [Request, number][] : [])]);
    await asks({ authenticate: () => { throw new Error("away"); } }, [[hi("#1", "a"), 500], [get(), 500], [unit("#1", "u"), 500]]);
    // a message of a VIZ peer whose instant, or whose date, is outside its window
    const outside = (msg: string, body: Doc): Request => ({ method: "POST", target: `/v0/e/cli/${msg}`, headers: { "message-id": msg, ...gen(1) }, body: Buffer.from(JSON.stringify(body)) });
    await asks({ authenticate: () => "me" }, [[outside("At", { t: 0 }), 200], [outside("Near", { d: "2025-03-01" }), 200]], DIRECTED[0], docOf(openapi, DIRECTED[0], adapter));
    // a unit to an instance whose key is another's
    const own = (e: string): Request => ({ method: "POST", target: `/v0/${e}/c`, headers: {}, body: Buffer.from('{"messages":[{"message":"Hi","id":"1"}]}') });
    await asks({ authenticate: () => "me", instanceKey: () => "#same" }, [[own("e"), 200], [own("f"), 409]], keyed, docOf(openapi, keyed, adapter));
    if (!durable) continue;
    await asks({ ...who, peerAuth: undefined }, [[hi("#1", "a", fence), 403], [get(fence), 403], [unit("#1", "u", fence), 403]]);
    await asks({ authenticate: () => { throw new Error("away"); } }, [[hi("#1", "a", fence), 503], [get(fence), 503], [unit("#1", "u", fence), 503], [get(), 500]]);
    const d1 = docOf(openapi, one, adapter), store = newStore(), first: Request = { method: "POST", target: "/v0/e/chat/Hi", headers: { "message-id": "a" }, body: Buffer.from('{"t":"#a"}') };
    await asks({ store, authenticate: null }, [[first, 200]], one, d1);
    await asks({ store, generation: 2, authenticate: () => "me" }, [[first, 409], [{ ...first, target: "/v0/e/chat", headers: {}, body: Buffer.from(`{"messages":[${body("a")}]}`) }, 409]], one, d1);
  }
  // a broker's adapter: its deliveries, its reports and the free places. The broker takes each answer for the key "#1", and gives none for another
  const work = program("work of a broker", `type Id = opaque  type Role = enum { A, B }
contract Deliver { key k: Id  message Job(n: int[0..1])  message Ack  message Nack  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> R } }
service Work { provides jobs: Deliver from Role max 2  allow { jobs?Job by A }  faults { redeliver on jobs, dead_letter 1 on jobs }  property all_done: never jobs~DeadLetter }`, "component C for Work { on jobs[k]?Job(n) from who { send jobs[k]!Ack } }");
  const redone = program("work of a broker that gives nothing up", `type Id = opaque
contract Deliver { key k: Id  message Job(n: int[0..1])  message Ack  protocol { initial R  R ? Job -> W  W ! Ack -> D } }
service Again { provides jobs: Deliver max 2 dedup  faults { redeliver on jobs } }`, "component C for Again { on jobs[k]?Job(n) { send jobs[k]!Ack } }");
  const hung: nodeHttp.ServerResponse[] = [], peer = nodeHttp.createServer((q, res) => { q.resume(); if (q.headers["conversation-key"] === "#1") res.writeHead(200).end(); else hung.push(res); });
  await new Promise<void>((ok) => peer.listen(0, "127.0.0.1", ok));
  try {
    for (const adapter of ADAPTERS) {
      const doc = docOf(openapi, work, adapter), durable = adapter === "serveDurable", fence = { "viz-store": "s", "viz-generation": "1" };
      const s = await serve(http, await genOf(work), adapter, { peers: { jobs: `http://127.0.0.1:${(peer.address() as net.AddressInfo).port}` }, cors: { origins: ["https://shop.example"] }, peerAuth: undefined,
        authenticate: (r: HttpT.AuthRequest) => { if (r.headers.authorization === "away") throw new Error("away"); return r.headers.authorization === "none" ? null : r.headers.authorization ?? "A"; } }), { ask, end } = asker(s.url);
      const job = (key: string, id: string, more: Record<string, string> = {}, to = ""): Request => ({ method: "POST", target: `/v0/e/jobs/Job${to}`, headers: { "conversation-key": key, "message-id": id, ...(to ? {} : { "delivery-count": "1" }), ...more }, body: Buffer.from('{"n":1}') });
      const report = (key: string, id: string, more: Record<string, string> = {}) => job(key, id, more, "/~DeadLetter"), places = (more: Record<string, string> = {}): Request => ({ method: "GET", target: "/v0/e/jobs/~places", headers: more });
      const large = (r: Request): Request => ({ ...r, body: Buffer.concat([r.body!, Buffer.alloc(http.MAX_BODY, " ")]) });
      const list: [Request, number, string?][] = [[places(), 200], [job("#1", "a"), 200, "received"], [job("#1", "a", { "delivery-count": "2" }), 200, "ignored acknowledged"], [report("#1", "a"), 200, "ignored acknowledged"],
        [job("#2", "b"), 200, "received"], [job("#2", "c"), 503, "deferred acknowledgement"], [report("#2", "b"), 200, "dead_letter"], [report("#2", "b"), 200, "ignored told"], [report("#2", "c", { reason: "expired" }), 200, "ended"], [places(), 200],
        // (a delivery of an enqueue whose end was reported, by the broker's identity of it)
        [job("#4", "f", { "enqueue-id": "e" }), 200, "received"], [report("#4", "f", { "enqueue-id": "e" }), 200, "dead_letter"], [job("#4", "f", { "enqueue-id": "e" }), 200, "ignored told"],
        ...[report("#3", "d"), places()].flatMap((r): [Request, number][] => [[{ authorization: "none" }, 401], [{ authorization: "B" }, 403], [{ origin: "https://evil.example" }, 403], [{ "viz-contract": "x" }, 409], [{ authorization: "away" }, 500],
          ...(durable ? [[fence, 403], [{ ...fence, authorization: "away" }, 403]] as [Record<string, string>, number][] : [])].map(([h, status]) => [{ ...r, headers: { ...r.headers, ...h as Record<string, string> } }, status as number])),
        [large(report("#3", "d")), 413], [report("3", "d"), 400], [{ ...places(), body: Buffer.from("{}") }, 400]];
      try {
        for (const [r, status, want] of list) {
          // (the broker's word on the answer before comes by itself)
          const owed = () => ((s.runtime as { snapshot(e: string): { in_flight: Record<string, string[]> } }).snapshot("e").in_flight["jobs[#1]"] ?? []).length;
          for (const t = Date.now(); want?.startsWith("ignored ack") && owed() && Date.now() - t < 5000;) await new Promise((ok) => setTimeout(ok, 5));
          const a = await ask(r);
          const why = a.status !== status || (want && [a.body?.outcome, a.body?.reason].filter(Boolean).join(" ") !== want) ? `not ${status} ${want ?? ""}` : told(doc, r, a);
          must(why === null, `${adapter}: ${a.status} ${JSON.stringify(a.body)} ${JSON.stringify(a.headers)}: ${why}: ${show(r)}`);
          if (want?.startsWith("ignored")) answered.push({ p: work, adapter, r, a });
          n++;
        }
      } finally { end(); await s.close(); }
      // the same broker that gives nothing up, whose port takes units: a message of one whose acknowledgement it took before is told so among the others
      // (one came alone first, and serveHttp then tells it so beside a new one. serveDurable refuses that unit, for what it has on record, unless its peer turned
      // an acknowledgement away: that message is then to come again, and the unit runs, with the other one acknowledged before)
      { let gone = durable;
        const docR = docOf(openapi, redone, adapter), away = nodeHttp.createServer((q, r) => { q.resume(); r.writeHead(gone ? 410 : 200).end(); gone = false; });
        await new Promise<void>((ok) => { away.listen(0, "127.0.0.1", () => { ok(); }); });
        const s = await serve(http, await genOf(redone), adapter, { peers: { jobs: `http://127.0.0.1:${(away.address() as net.AddressInfo).port}` }, authenticate: () => "me" }), { ask, end } = asker(s.url);
        const unit: Request = { method: "POST", target: "/v0/e/jobs", headers: { "conversation-key": "#1" }, body: Buffer.from(JSON.stringify({ messages: ["a", "b"].map((id) => ({ message: "Job", id, fields: { n: 1 } })) })) };
        try {
          const alone = await ask({ method: "POST", target: "/v0/e/jobs/Job", headers: { "conversation-key": "#1", "message-id": "a" }, body: Buffer.from('{"n":1}') });
          must(alone.body?.outcome === "received", `${adapter}: a message alone: ${JSON.stringify(alone.body)}`);
          const owed = () => ((s.runtime as { snapshot(e: string): { in_flight: Record<string, string[]> } }).snapshot("e").in_flight["jobs[#1]"] ?? []).length;
          for (const t = Date.now(); !durable && owed() && Date.now() - t < 5000;) await new Promise((ok) => setTimeout(ok, 5));
          const words: string[] = [];
          for (const t = Date.now(); !words.at(-1)?.includes("ignored acknowledged") && Date.now() - t < 5000; await new Promise((ok) => setTimeout(ok, 20))) {
            const a = await ask(unit), why = told(docR, unit, a);
            must(why === null, `${adapter}: a unit: ${a.status} ${JSON.stringify(a.body)}: ${why}`);
            words.push(((a.body?.deliveries ?? []) as Doc[]).map((d) => [d.outcome, d.reason].filter(Boolean).join(" ")).join("+") || String(a.body?.code));
            if (words.at(-1) !== words.at(-2)) { answered.push({ p: redone, adapter, r: unit, a }); n++; }
          }
          must(!!words.at(-1)?.includes("ignored acknowledged"), `${adapter}: a unit is never told that a message of it was acknowledged: ${[...new Set(words)].join(", ")}`);
        } finally { end(); await s.close(); away.closeAllConnections(); away.close(); } }
      if (!durable) continue;
      const t = await serve(http, await genOf(work), adapter, { authenticate: () => { throw new Error("away"); } }), of = asker(t.url);
      try { for (const r of [report("#3", "d", fence), places(fence)]) { const a = await of.ask(r), why = a.status === 503 ? told(doc, r, a) : "not 503"; must(why === null, `${a.status} ${JSON.stringify(a.body)}: ${why}: ${show(r)}`); } } finally { of.end(); await t.close(); }
    }
  } finally { for (const r of hung) r.destroy(); peer.closeAllConnections(); await new Promise<void>((ok) => peer.close(() => ok())); }
  for (const x of before) met.add(x);
  const unmet = ADAPTERS.flatMap((x) => answersM.answersOf(x).flatMap((r) => r.to.map((to) => rowName(x, to, r)))).filter((x) => !met.has(x));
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
type How = "adapters" | "targets" | "names" | "hands" | "requests" | "text" | "answers" | "starts" | "dates" | "values" | "adapter" | "units" | "broker";
const D = "openapi/document.ts" as const, P = "openapi/dates.ts" as const, A = "openapi/answers.ts" as const, I = "openapi/index.ts" as const, W = "runtime/wire.ts" as const, F = "runtime/http-frontend.ts" as const, HTTP = "runtime/http.ts" as const, STORE = "runtime/http-store.ts" as const, O = "lang/ordered.ts" as const;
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
  { by: "requests", name: "an ordered number has no upper limit", file: D, from: ", maximum: LIMIT", to: "" },
  { by: "requests", name: "an ordered number has no lower limit", file: D, from: "minimum: -LIMIT, ", to: "" },
  { by: "requests", name: "the largest ordered number is another", file: D, from: "LIMIT = Number.MAX_VALUE;", to: "LIMIT = Number.MAX_VALUE / 2;" },
  { by: "text", name: "the largest ordered number is one that JSON has not", file: D, from: "LIMIT = Number.MAX_VALUE;", to: "LIMIT = Infinity;" },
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
  { by: "requests", name: "a body is never needed", file: D, from: "required: fields.length > 0, content", to: "required: false, content" },
  { by: "requests", name: "the schema of a body asks for no field", file: D, from: "object(obj(fields.map((f) => [f.name, fragment(f.type)])), fields.map((f) => f.name))", to: "object(obj(fields.map((f) => [f.name, fragment(f.type)])), [])" },
  { by: "requests", name: "a unit may have no message", file: D, from: "minItems: 1, ", to: "" },
  { by: "requests", name: "the id of a unit's message may be empty", file: D, from: 'id: { type: "string", pattern: "^[^\\\\n]" }', to: 'id: { type: "string" }' },
  { by: "requests", name: "a unit's message needs no id", file: D, from: 'required: ["message", "id", ', to: 'required: ["message", ' },
  { by: "requests", name: "the fields of a unit's message are always needed", file: D, from: '...(fields.length ? ["fields"] : [])', to: '"fields"' },
  { by: "requests", name: "the fields of a unit's message are not null", file: D, from: '{ anyOf: [body, { type: "null" }] }', to: "body" },
  { by: "requests", name: "a unit is not described", file: D, from: "if (p.messages.size && !p.broker?.letters) {", to: "if (false) {" },
  { by: "requests", name: "a unit is described for serveDurable alone", file: D, from: "if (p.messages.size && !p.broker?.letters) {", to: 'if (adapter === "serveDurable" && p.messages.size && !p.broker?.letters) {' },
  { by: "requests", name: "reads are not described", file: D, from: "for (const [read, r] of p.reads) {", to: "for (const [read, r] of [...p.reads].slice(1)) {" },
  { by: "requests", name: "a parameter of a read has any value", file: D, from: "in: \"query\", required: true, schema: fragment(f.type, true) })", to: 'in: "query", required: true, schema: {} })' },
  { by: "text", name: "a parameter of a read is not needed", file: D, from: 'in: "query", required: true,', to: 'in: "query", required: false,' },
  { by: "text", name: "Message-Id is not described", file: D, from: '[header("Message-Id", false, { type: "string" }, "the id of the message, the same on every copy")]', to: "[]" },
  { by: "text", name: "Idempotency-Key is not described", file: D, from: '(p.provided ? [header("Idempotency-Key", false, { type: "string" }, "the id of', to: '(false ? [header("Idempotency-Key", false, { type: "string" }, "the id of' },
  { by: "text", name: "a report is not described", file: D, from: "      if (p.broker) paths[", to: "      if (false) paths[" },
  { by: "text", name: "the places are not described", file: D, from: "    if (p.broker) paths[`/v0/{entity}/${p.name}/~places`]", to: "    if (false) paths[`/v0/{entity}/${p.name}/~places`]" },
  { by: "text", name: "a unit is described for a port with dead_letter", file: D, from: "p.messages.size && !p.broker?.letters) {", to: "p.messages.size) {" },
  { by: "text", name: "the count of a delivery is not needed with dead_letter", file: D, from: 'header("Delivery-Count", p.broker.letters && !report,', to: 'header("Delivery-Count", false,' },
  { by: "text", name: "the reason of a report is not needed without dead_letter", file: D, from: 'header("Reason", !p.broker.letters,', to: 'header("Reason", false,' },
  { by: "broker", name: "a count of a delivery may begin with 0", file: D, from: "^[1-9][0-9]{0,14}$", to: "^[0-9]{1,15}$" },
  { by: "broker", name: "without the rule enqueue-id", file: D, from: '{ name: "enqueue-id", of: ["message"]', to: '{ name: "enqueue-id", of: []' },
  { by: "broker", name: "the frontend takes the identity of an enqueue without the message's id", file: F, from: "if (send?.enqueued !== undefined && named === undefined)", to: "if (false)" },
  { by: "broker", name: "a report may have any reason", file: D, from: '{ enum: REASONS.filter((x) => x !== "limit" || p.broker!.letters) }', to: '{ type: "string" }' },
  { by: "broker", name: "the frontend takes a delivery without its count on a port with dead_letter", file: F, from: "(id === undefined || (send!.delivery === undefined && !ended))", to: "id === undefined" },
  { by: "broker", name: "the frontend answers a unit on a port with dead_letter", file: F, from: "u ? !broker?.letters :", to: "u ? true :" },
  { by: "text", name: "the key of the instance is not described", file: D, from: ': p.conversation === "instance" ? [header', to: ": false ? [header" },
  { by: "text", name: "the id of an exchange is not described", file: D, from: ': p.conversation === "exchange" && !p.provided && to !== "read" ? [header', to: ": false ? [header" },
  { by: "answers", name: "the run of the service is not described", file: D, from: 'const run = (to === "read" && status === 200) || adapter === "serveDurable";', to: "const run = false;" },
  { by: "answers", name: "WWW-Authenticate is not described", file: D, from: "...(status === 401 ? {", to: "...(false ? {" },
  { by: "answers", name: "Retry-After is not described", file: D, from: "...(status === 503 ? {", to: "...(false ? {" },
  { by: "adapters", name: "the checks run for some hosts only, for every service", file: I, from: "frontendPort(service) !== null)) };", to: "false)) };" },
  { by: "adapters", name: "the checks run always, for every service", file: I, from: "frontendPort(service) !== null)) };", to: "true)) };" },
  { by: "adapters", name: "serveHttp for a durable service", file: I, from: '(service.durable ? "serveDurable" : "serveHttp")', to: '"serveHttp"' },
  { by: "adapters", name: "serveDurable for every service", file: I, from: '(service.durable ? "serveDurable" : "serveHttp")', to: '"serveDurable"' },
  { by: "text", name: "a body of any white space is told to be {}", file: D, from: "blank: BLANK.source,", to: 'blank: "^\\\\s*$",' },
  { by: "requests", name: "a long date is any date", file: D, from: '...(pattern === null ? { "x-viz-date"', to: '...(false ? { "x-viz-date"' },
  { by: "requests", name: "a date has any text", file: D, from: "pattern: pattern ?? DATE", to: 'pattern: ""' },
  { by: "answers", name: "an answer has another word", file: A, from: 'outcome: "received", when', to: 'outcome: "taken", when' },
  { by: "answers", name: "an answer of the record says nothing of the first attempt", file: A, from: 'D = { first: "definite",', to: 'D = { first: "unknown",' },
  { by: "answers", name: "an answer of the record is transient on a retry", file: A, from: 'D = { first: "definite", retry: "definite" }', to: 'D = { first: "definite", retry: "transient" }' },
  { by: "answers", name: "an answer that says nothing is definite", file: A, from: 'NOBODY = { first: "unknown", retry: "unknown" }', to: 'NOBODY = { first: "definite", retry: "definite" }' },
  { by: "answers", name: "an answer that says nothing is definite on a retry", file: A, from: 'NOBODY = { first: "unknown", retry: "unknown" }', to: 'NOBODY = { first: "unknown", retry: "definite" }' },
  { by: "answers", name: "a refusal of this attempt is definite on a retry", file: A, from: 'BEFORE = { first: "definite", retry: "unknown" }', to: 'BEFORE = { first: "definite", retry: "definite" }' },
  { by: "answers", name: "a deferral is definite", file: A, from: 'LATER = { first: "transient", retry: "transient" }', to: 'LATER = { first: "definite", retry: "definite" }' },
  { by: "answers", name: "412 is definite on a retry", file: A, from: "one before it may have been\", ...BEFORE }", to: "one before it may have been\", ...D }" },
  { by: "answers", name: "412 is told of a message only", file: A, from: "{ status: 412, to: POSTS,", to: '{ status: 412, to: ["message"],' },
  { by: "answers", name: "an id of another request is told of a message only", file: A, from: 'to: POSTS, outcome: "rejected", code: "runtime.id_reuse"', to: 'to: ["message"], outcome: "rejected", code: "runtime.id_reuse"' },
  { by: "answers", name: "an answer without the code", file: A, from: 'code: "runtime.unauthenticated", ', to: "" },
  { by: "answers", name: "an answer is left out", file: A, from: '  { status: 429, to: ["message"], outcome: "refused"', to: '  { status: 428, to: ["message"], outcome: "refused"' },
  { by: "answers", name: "the version of a read is left out", file: A, from: 'value: "always", version: "always" }', to: 'value: "always" }' },
  { by: "answers", name: "the refused step is left out", file: A, from: 'outcome: "violation", more: { violation: "always" }', to: 'outcome: "violation"' },
  { by: "answers", name: "the value of a read has another type", file: D, from: "own && fragment(own.type)", to: 'own && { type: "null" }' },
  { by: "answers", name: "the messages of a unit are not told", file: D, from: "schemas.Delivery = { anyOf: its.map((r) => answerSchema(r)) };", to: "schemas.Delivery = { anyOf: its.slice(1).map((r) => answerSchema(r)) };" },
  { by: "answers", name: "a message of a unit that its broker acknowledged before has no answer", file: D, from: "p.broker && !p.broker.letters && p.messages.size", to: "p.broker && p.broker.letters && p.messages.size" },
  { by: "text", name: "such an answer is told of a service with no broker", file: D, from: "ports.some((p) => p.broker && !p.broker.letters && p.messages.size)", to: "ports.length" },
  { by: "answers", name: "that the end of a message was known is told of a report alone", file: A, from: '{ status: 200, to: ["message", "report"], broker: true, outcome: "ignored", reason: "told"', to: '{ status: 200, to: ["report"], broker: true, outcome: "ignored", reason: "told"' },
  { by: "units", name: "of a unit that is turned away, every message is told as of one that is taken", file: D, from: "away = r.status >= 500 ?", to: "away = r.status >= 600 ?" },
  { by: "units", name: "a unit that is turned away is answered for its first message that is not taken", file: HTTP, from: "a.turned ? statusOf(a.turned) : 500; }", to: "statusOf(a.deliveries.find((d) => statusOf(d) !== 200)!); }" },
  { by: "units", name: "a unit is answered 409 when one of its messages is rejected", file: HTTP, from: 'return a.outcome === "taken" ? 200 :', to: 'const no = a.deliveries.find((d) => statusOf(d) !== 200); return a.outcome === "taken" ? (no ? statusOf(no) : 200) :' },
  { by: "units", name: "a unit is refused for a rejected message", file: A, from: '  { status: 500, to: ["unit"], outcome: "refused",', to: '  { status: 409, to: ["unit"], outcome: "refused", more: { deliveries: "always" }, when: "no message of the unit was taken: one of them is rejected", ...D },\n  { status: 500, to: ["unit"], outcome: "refused",' },
  { by: "units", name: "serveHttp says of a unit that waits that it is refused", file: A, from: '...MEMORY, outcome: "deferred"', to: '...MEMORY, outcome: "refused"' },
  { by: "answers", name: "a unit of serveHttp that is on record in part has no answer", file: A, from: '{ status: 500, to: ["unit"], ...MEMORY, outcome: "error"', to: '{ status: 501, to: ["unit"], ...MEMORY, outcome: "error"' },
  { by: "units", name: "a unit is never deferred", file: A, from: '  { status: 503, to: ["unit"], ...DURABLE, outcome: "refused"', to: '  { status: 502, to: ["unit"], ...DURABLE, outcome: "refused"' },
  { by: "units", name: "a VIZ peer's message that is not taken has a client's status", file: A, from: "...DELIVERIES, ...OF_PEERS,", to: "...DELIVERIES," },
  { by: "answers", name: "a header of an answer has another name", file: D, from: '"WWW-Authenticate": string', to: '"Authenticate": string' },
  { by: "answers", name: "an answer of an earlier attempt is not told", file: D, from: "![400, 401, 403, 413].includes(status)", to: "![200, 400, 401, 403, 413].includes(status)" },
  { by: "text", name: "a reference names nothing", file: D, from: '#/components/schemas/Delivery"', to: '#/components/schemas/Deliveries"' },
  { by: "text", name: "two operations have one name", file: D, from: "operationId: `${p.name}.${read}`", to: "operationId: p.name" },
  { by: "text", name: "the reading of numbers is not told", file: D, from: '    "x-viz-numbers": "json-parse-binary64",\n', to: "" },
  { by: "starts", name: "a port with request clauses is described", file: I, from: "not = client ?? pairs;", to: "not = client;" },
  { by: "starts", name: "the client of a contract with reads is described", file: I, from: "not = client ?? pairs;", to: "not = pairs;" },
  { by: "starts", name: "every read is refused", file: I, from: "service.ports.filter((p) => !p.provided)", to: "service.ports" },
  { by: "dates", name: "no `@` before a date", file: P, from: "kept(`^@?${", to: "kept(`^${" },
  { by: "dates", name: "an expression of 4 MiB", file: P, from: "LONGEST = 1 << 16;", to: "LONGEST = 1 << 22;" },
  { by: "dates", name: "an expression of 1 KiB", file: P, from: "LONGEST = 1 << 16;", to: "LONGEST = 1 << 10;" },
  { by: "dates", name: "the work has no bound", file: P, from: "if (work.steps > WORK) throw", to: "if (false) throw" },
  { by: "dates", name: "the work is not counted for a block", file: P, from: "    step(1);\n    if", to: "    if" },
  { by: "dates", name: "the bound of the work is 16 times as large", file: P, from: "WORK = 1 << 21;", to: "WORK = 1 << 25;" },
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
  { by: "targets", name: "a target with any character", file: F, from: "if (!TARGET.test(url)) {", to: "if (false) {" },
  { by: "targets", name: "the query may have any character", file: F, from: "TARGET.test(url)", to: "TARGET.test(path)" },
  { by: "targets", name: "a target with a byte of Latin-1", file: W, from: "TARGET = /^[!-~]*$/", to: "TARGET = /^[!-~\\x80-\\xff]*$/" },
  { by: "targets", name: "a target with a control character", file: W, from: "TARGET = /^[!-~]*$/", to: "TARGET = /^[\\0-~]*$/" },
  { by: "requests", name: "the target's characters are not told", file: D, from: '{ name: "target", of: all, part: "target", answer: 400, characters: TARGET.source,', to: '{ name: "target", of: all, part: "target", answer: 400, characters: "",' },
  { by: "requests", name: "the largest name is not told", file: D, from: 'adapter === "serveDurable" ? [{ name: "entity-size"', to: 'false ? [{ name: "entity-size"' },
  { by: "requests", name: "the largest name is one byte less", file: D, from: "max_bytes: MAX_INSTANCE_BYTES,", to: "max_bytes: MAX_INSTANCE_BYTES - 1," },
  { by: "requests", name: "serveHttp has a largest name", file: D, from: 'adapter === "serveDurable" ? [{ name: "entity-size"', to: 'true ? [{ name: "entity-size"' },
  { by: "adapter", name: "a name that the store cannot keep passes the checks", file: F, from: "if (wire && instanceTooLong(entity)) {", to: "if (false) {" },
  { by: "adapter", name: "serveHttp refuses a long name", file: F, from: "if (wire && instanceTooLong(entity)) {", to: "if (instanceTooLong(entity)) {" },
  { by: "adapter", name: "a name's size is of its characters", file: F, from: "wire && instanceTooLong(entity)", to: "wire && entity.length > MAX_INSTANCE_BYTES" },
  { by: "names", name: "the handler of 0.1 takes a name that the store cannot keep", file: HTTP, from: "if (instanceTooLong(entity)) {", to: "if (false) {" },
  { by: "names", name: "the handler of 0.1 refuses the longest name", file: HTTP, from: "if (instanceTooLong(entity)) {", to: "if (Buffer.byteLength(entity) >= MAX_INSTANCE_BYTES) {" },
  { by: "hands", name: "a sender writes a large integer as a number", file: O, from: "!(Number.isInteger(x) && Math.abs(x) >= 2 ** 53) && ", to: "" },
  { by: "hands", name: "a sender writes a large integer as a number when it is negative", file: O, from: "Math.abs(x) >= 2 ** 53", to: "x >= 2 ** 53" },
  { by: "hands", name: "a sender writes 2^53 as a number", file: O, from: "Math.abs(x) >= 2 ** 53", to: "Math.abs(x) > 2 ** 53" },
  { by: "hands", name: "a sender writes a rounded number", file: O, from: " && ordOf(x) === v ? x : s;", to: " ? x : s;" },
  { by: "adapter", name: "a number that JSON.parse rounds is taken", file: W, from: "const other = rounded ?", to: "const other = rounded && !rounded ?" },
  { by: "adapter", name: "a number that JSON.parse rounds is refused for an integer too", file: W, from: 'f.type.k === "ordered" && rounded.has', to: "rounded.has" },
  { by: "adapter", name: "a number that JSON.parse rounds is taken in a unit", file: W, from: "|| unit) && rounded(", to: "|| false) && rounded(" },
  { by: "adapter", name: "a rounded number of one message of a unit is of the first", file: W, from: "const k = open[1]?.at as number,", to: "const k = 0," },
  { by: "adapter", name: "a member beside a unit's messages is read as they are", file: W, from: 'open[0].at === "messages" && ', to: "" },
  { by: "adapter", name: "a member beside a message's fields is read as they are", file: W, from: ' && open[2].at === "fields"', to: "" },
  { by: "adapter", name: "a member of the unit is a field of its first message", file: W, from: "rounded.unit.get(k)", to: "(k ? rounded.unit.get(k) : rounded.own)" },
  { by: "adapter", name: "a member with the name of a place is a field of that message", file: W, from: "        its.add(top.at as string);\n", to: '        its.add(top.at as string);\n        const [n, ...f] = String(top.at).split(":");\n        if (!unit && f.length) out.unit.set(Number(n), new Set(f));\n' },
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
  { by: "adapter", name: "a body with nothing is refused", file: W, from: "BLANK.test(text) ? {} : JSON.parse(text);", to: "JSON.parse(text);" },
  { by: "adapter", name: "a body with nothing but a byte order mark is {}", file: W, from: "BLANK.test(text) ?", to: "!text.trim() ?" },
  { by: "adapter", name: "a body of a no-break space is {}", file: W, from: "BLANK = /^[ \\t\\n\\r]*$/;", to: "BLANK = /^[ \\xa0\\t\\n\\r]*$/;" },
  { by: "adapter", name: "a body of a line feed is none", file: W, from: "BLANK = /^[ \\t\\n\\r]*$/;", to: "BLANK = /^[ \\t]*$/;" },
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
  { by: "adapter", name: "two ids of one request", file: F, from: "if (id !== undefined && idem !== undefined && id !== idem) throw", to: "if (false) throw" },
];
/** what a mutant gets wrong, by the gate that must see it */
const wrong: Record<How, (load: (file: string) => Promise<unknown>) => Promise<string | null>> = {
  requests: async (load) => { const o = (await load("openapi/index.ts")) as typeof openapi; for (const c of cases) { const why = differs(c, docOf(o, c.p, c.adapter)); if (why) return why; } return null; },
  text: async (load) => { const o = (await load("openapi/index.ts")) as typeof openapi; for (const c of [...cases, ...brokers]) { const why = textOf(o, c.p, c.adapter); if (why) return why; } return null; },
  answers: async (load) => {
    const o = (await load("openapi/index.ts")) as typeof openapi, docs = new Map<string, Doc>();
    for (const { p, adapter, r, a, after } of answered) { const k = `${p.name} ${adapter}`; if (!docs.has(k)) docs.set(k, docOf(o, p, adapter)); const why = told(docs.get(k)!, r, a, after); if (why) return why; }
    return null;
  },
  starts: async (load) => { const o = (await load("openapi/index.ts")) as typeof openapi; for (const p of [...DIRECTED, ...CORPUS, CLIENT]) for (const x of ADAPTERS) if ((o.describe(p.service, p.component, x).result === "described") !== (started.get(`${p.name} ${x}`) === "")) return `${p.name}, ${x}`; return null; },
  units: async (load) => { for (const adapter of ADAPTERS) { const why = await units((await load("runtime/http-store.ts")) as H, (await load("openapi/index.ts")) as typeof openapi, answersM, adapter); if (why) return why; } return null; },
  dates: async (load) => lemmaO3((await load("openapi/dates.ts")) as typeof datesM),
  values: async (load) => { const did = await agree((await load("runtime/wire.ts")) as typeof wireM, DIRECTED); return typeof did === "string" ? did : null; },
  adapters: async (load) => adapters((await load("openapi/index.ts")) as typeof openapi),
  targets: async (load) => targets((await load("runtime/http-store.ts")) as H),
  // the requests to programs with a broker's port, of the description and of the adapter that are given
  broker: async (load) => {
    const o = (await load("openapi/index.ts")) as typeof openapi, h = (await load("runtime/http-store.ts")) as H;
    for (const c of brokers) {
      const why = differs(c, docOf(o, c.p, c.adapter));
      if (why) return why;
      const did = await verdicts(h, c.p, c.adapter, c.requests, c.statuses), i = did.findIndex((x, k) => x !== c.statuses[k]);
      if (i >= 0) return `${c.p.name}, ${c.adapter}: ${did[i]}, and not ${c.statuses[i]}, to ${show(c.requests[i])}`;
    }
    return null;
  },
  names: async (load) => names((await load("runtime/http-store.ts")) as H),
  hands: async (load) => hands((await load("runtime/http-store.ts")) as H, http),
  adapter: async (load) => {
    const h = (await load("runtime/http-store.ts")) as H;
    for (const c of [first, last, cases[0]]) { const did = await verdicts(h, c.p, c.adapter, c.requests, c.statuses), i = did.findIndex((x, k) => (x === 401) !== c.passes[k]); if (i >= 0) return `${c.p.name}, ${c.adapter}: ${did[i]}, and not ${c.statuses[i]}, to ${show(c.requests[i])}`; }
    return null;
  },
};
/** One copy of the sources has each mutant of a file that few others import: the file and those that lead to it, under names of their own.
 *  A copy for each mutant would load the whole runtime again */
const LEADS: Partial<Record<Mutation["file"], Mutation["file"][]>> = { [A]: [D, I], [P]: [D, I], [D]: [I], [I]: [], [W]: [F, HTTP, STORE], [F]: [HTTP, STORE], [HTTP]: [STORE] };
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
