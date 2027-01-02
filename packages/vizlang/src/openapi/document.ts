// The OpenAPI 3.1 description of a service (docs/design/item9-proof.md 6.8, PO15), printed from the table that the adapters' checks
// interpret (../runtime/wire.ts). What OpenAPI has no words for is in `x-viz-rules`, as data; a request passes the adapter's checks 1, 3
// and 4 when it is valid against the description and keeps every rule, and only then. test/openapi.ts holds that (gate G9-5).
import { format } from "../lang/dates.js";
import { REASONS } from "../runtime/broker.js";
import { MAX_BODY } from "../runtime/http.js";
import { sha256 } from "../runtime/store/index.js";
import { MAX_INSTANCE_BYTES } from "../runtime/store/types.js";
import { BLANK, QUERY_INTEGER, TARGET, UNSAFE, type WireField, type WirePort, type WireTable, type WireType } from "../runtime/wire.js";
import { DELIVERIES, DELIVERIES_OF_BROKERS, answersOf, type AdapterName, type AnswerRow, type Asked } from "./answers.js";
import { datePattern } from "./dates.js";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };
const obj = (entries: [string, Json][]): Obj => Object.fromEntries(entries);

/** The largest double: a number of JSON is read as one of at most this size, or as infinite. As a number it is the same once a tool has read the
 *  description and written it again, which 2^1024 - 2^970, the least that is read as infinite, is not */
const LIMIT = Number.MAX_VALUE;
/** `DECIMAL` of ../lang/ordered.ts */
const DECIMAL = "^-?(0|[1-9][0-9]*)(\\.[0-9]+)?$";
/** The text of a date, whatever its type: with `x-viz-date`, where the exact expression would be too long */
const DATE = "^@?[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\\.[0-9]{1,3})?)?)?$";

/** The schema of a value. In a query every value is text: an integer is read from its decimal, and an ordered value is its decimal */
export function fragment(t: WireType, query = false): Obj {
  switch (t.k) {
    case "int": return { type: "integer", minimum: t.lo, maximum: t.hi };
    case "bool": return { type: "boolean" };
    case "enum": return { enum: t.values };
    case "duration": return { type: "integer", enum: t.values, description: "ms" };
    case "opaque": return { type: "string", pattern: "^#" };
    case "ordered": return query ? { type: "string", pattern: DECIMAL } : { type: ["number", "string"], minimum: -LIMIT, maximum: LIMIT, pattern: DECIMAL, "x-viz-exact": true };
    case "time": return { type: "integer", minimum: 1 - UNSAFE, maximum: UNSAFE - 1, description: "an instant, in ms of the service's clock" };
    case "timeline": return { type: "integer", minimum: 1 - UNSAFE, maximum: UNSAFE - 1, description: `a value of the timeline ${t.name}` };
    case "date": {
      const s = t as unknown as { g: number; a: number; n: number }, first = format(0, s), last = format(s.n - 1, s), pattern = datePattern(s);
      return { type: "string", pattern: pattern ?? DATE, ...(pattern === null ? { "x-viz-date": { first, last, unit_ms: s.g } } : {}), description: `a date from ${first} to ${last}, such as "${first}"` };
    }
    case "map": case "set": throw new Error("internal error: a collection is not on the wire");
  }
}
const object = (properties: Obj, required: string[]): Obj => ({ type: "object", required, properties, additionalProperties: false });
const bodyOf = (fields: readonly WireField[]): Obj => object(obj(fields.map((f) => [f.name, fragment(f.type)])), fields.map((f) => f.name));

/** what OpenAPI 3.1 cannot say of a request, each rule with the requests it is of, the part it reads, its predicate as data, and what refuses it */
export function rulesOf(table: WireTable, adapter: AdapterName): Obj[] {
  const ports = [...table.values()], reads = ports.some((p) => p.reads.size), brokers = ports.some((p) => p.broker);
  const posts = ["message", "unit", ...(brokers ? ["report"] : [])], gets = [...(reads ? ["read"] : []), ...(brokers ? ["places"] : [])], all = [...posts, ...gets];
  const provided = ports.filter((p) => p.provided).map((p) => p.name);
  const long = (fields: readonly WireField[]) => fields.some((f) => fragment(f.type)["x-viz-date"] !== undefined);
  const dates = [...(ports.some((p) => [...p.messages.values()].some(long)) ? posts : []), ...(ports.some((p) => [...p.reads.values()].some((r) => long(r.params))) ? ["read"] : [])];
  return [
    { name: "target", of: all, part: "target", answer: 400, characters: TARGET.source, text: "The path and the query have only visible ASCII characters, as a URI has: any other is percent-encoded." },
    { name: "path-encoding", of: all, part: "path", answer: 400, text: "Each part of the path is percent-encoded UTF-8, and is compared once it is decoded." },
    ...(adapter === "serveDurable" ? [{ name: "entity-size", of: all, part: "path", answer: 400, max_bytes: MAX_INSTANCE_BYTES, text: "The name of the instance is at most max_bytes long, in UTF-8, once it is decoded." }] : []),
    { name: "body-size", of: posts, part: "body", answer: 413, max_bytes: MAX_BODY, text: "The body is at most max_bytes long, unless the host sets another maxBody." },
    { name: "body-json", of: posts, part: "body", answer: 400, blank: BLANK.source, text: "The body is JSON in UTF-8, without a byte order mark, whatever the Content-Type of the request; one of the expression blank, which is empty or has only spaces, tabs, line feeds and carriage returns, is {}." },
    { name: "unique-keys", of: posts, part: "body", answer: 400, text: "No object of the body gives a key twice." },
    ...(reads ? [
      { name: "query", of: ["read"], part: "query", answer: 400, integers: QUERY_INTEGER, text: "The query gives each parameter once and no other, percent-encoded in UTF-8; an integer has the form of the expression integers, and a boolean is true or false." },
    ] : []),
    ...(provided.length ? [{ name: "one-id", of: posts.filter((x) => x !== "unit"), part: "headers", answer: 400, ports: provided, equal: ["Message-Id", "Idempotency-Key"], text: "On a port that the component provides, the two headers are equal when both are given." }] : []),
    ...(gets.length ? [{ name: "read-body", of: gets, part: "body", answer: 400, text: "A read has no body." }] : []),
    ...(ports.some((p) => p.broker && !p.broker.letters) ? [{ name: "enqueue-id", of: ["message"], part: "headers", answer: 400, needs_one: ["Enqueue-Id", "Message-Id", ...(provided.length ? ["Idempotency-Key"] : [])], ports: provided,
      text: "With Enqueue-Id the message has its id too: in Message-Id or, on the ports of ports, in Idempotency-Key." }] : []),
    { name: "unit-ids", of: ["unit"], part: "body", answer: 400, text: "The messages of a unit have different ids." },
    ...(adapter === "serveDurable" ? [
      { name: "fencing-headers", of: all, part: "headers", answer: 400, together: [["Viz-Store", "Viz-Generation"], ["Viz-Fence", "Viz-Fence-Store"]], needs: [["Viz-Fence", "Viz-Store"], ["Viz-Signature", "Viz-Store"]],
        positive_integers: ["Viz-Generation", "Viz-Fence"], not_empty: ["Viz-Store", "Viz-Fence-Store"], text: "Only a VIZ peer sends these headers: those of a pair in together are both there or neither, the first of a pair in needs comes with the second, and a positive integer is a decimal below 2^53." },
    ] : []),
    ...(ports.some((p) => [...p.messages.values()].some((fs) => fs.some((f) => f.type.k === "ordered"))) ? [{ name: "exact-numbers", of: posts, part: "values", answer: 400,
      text: "A number whose schema has x-viz-exact is, as the decimal that is written, the shortest decimal of the double that it is read as (what JSON.stringify writes); any other value is sent as a string." }] : []),
    ...(dates.length ? [{ name: "dates", of: dates, part: "values", answer: 400, text: "A value whose schema has x-viz-date is a date from first to last, a whole number of unit_ms after first. It is counted on the dates as they are written, with days of 24 hours each: no time zone, and no change of its clocks, is part of it. The exact expression would be too long." }] : []),
  ];
}

const VIOLATION = object({ kind: { type: "string" }, property: { type: "string" }, code: { type: "string" } }, ["kind"]);
/** the schema of the body of an answer; `value`, the one of a read's value */
export function answerSchema(r: AnswerRow, value: Obj = {}, read = ""): Obj {
  // (a unit that was turned away: what is told of the messages before the last)
  const each: Obj = { $ref: "#/components/schemas/Delivery" }, away = r.status >= 500 ? { anyOf: [each, { $ref: "#/components/schemas/DeliveryBefore" }] } : each;
  const is: Record<string, Json> = {
    error: { type: "string" }, violation: VIOLATION, deliveries: { type: "array", items: away },
    read: { const: read }, value, version: { type: "integer", minimum: 0 },
    violated: { type: "array", items: { type: "string" } }, places: { type: "integer", minimum: 0 }, at: { type: "integer", minimum: 0 },
  };
  const fixed = (["outcome", "reason", "code"] as const).filter((k) => r[k] !== undefined), more = Object.keys(r.more ?? {});
  return object({ ...obj(fixed.map((k) => [k, { const: r[k]! }])), ...obj(more.map((k) => [k, is[k]])) }, [...fixed, ...more.filter((k) => r.more![k] === "always")]);
}

const string = (text: string): Obj => ({ schema: { type: "string" }, description: text });
/** the headers of an answer, by its status and what it answers */
function headersOf(status: number, to: Asked, adapter: AdapterName, brokers: boolean): Obj {
  const run = (to === "read" && status === 200) || adapter === "serveDurable";
  return {
    ...(run ? { "Viz-Store": string("what the versions of the answers are counted in"), "Viz-Generation": string("the run of the service") } : {}),
    ...(status === 401 ? { "WWW-Authenticate": string("Bearer") } : {}),
    ...(status === 503 ? { "Retry-After": string("the seconds after which to ask again") } : {}),
    ...(brokers && ["message", "report"].includes(to) ? { Places: { schema: { type: "string", pattern: "^[0-9]+; at=[0-9]+$" }, description: "of a port whose broker redelivers: the free places after this step, and its number, as GET ~places gives them" } } : {}),
    ...((to === "message" || to === "unit") && ![400, 401, 403, 413].includes(status) ? { "Idempotent-Replayed": { schema: { const: "true" }, description: "the answer is the one of an earlier attempt" } } : {}),
  };
}

/** The description of a service whose ports are `table`, as served by `adapter`. `always`: every request gets the checks that it
 *  describes; else those of a host that gives `authenticate` or `cors` do (3.9, 1) */
export function documentOf(name: string, table: WireTable, adapter: AdapterName, always: boolean): Obj {
  const ports = [...table.values()], brokers = ports.some((p) => p.broker), asked: Asked[] = ["message", ...(ports.some((p) => p.reads.size) ? ["read" as const] : []), ...(ports.some((p) => p.messages.size && !p.broker?.letters) ? ["unit" as const] : []), ...(brokers ? ["report" as const, "places" as const] : []), "path"];
  const rows = answersOf(adapter).filter((r) => brokers || !r.broker).flatMap((r) => { const to = r.to.filter((x) => asked.includes(x)); return to.length ? [{ ...r, to }] : []; }), paths: Obj = {}, schemas: Obj = {}, responses: Obj = {};
  const entity: Obj = { name: "entity", in: "path", required: true, description: "the name of the instance", schema: { type: "string", minLength: 1 } };
  const header = (h: string, required: boolean, schema: Obj, description: string): Obj => ({ name: h, in: "header", required, description, schema });
  /** the answers to `to`, by status; `own`, the one of a read, whose value has its type */
  const answers = (to: Asked, own?: { read: string; type: WireType }): Obj => obj([...new Set(rows.filter((r) => r.to.includes(to)).map((r) => r.status))].sort((x, y) => x - y).map((status) => {
    const its = rows.filter((r) => r.status === status && r.to.includes(to));
    const response = (): Obj => ({ description: its.map((r) => r.when).join("; or "), headers: headersOf(status, to, adapter, brokers),
      content: { "application/json": { schema: its.length === 1 ? answerSchema(its[0], own && fragment(own.type), own?.read) : { anyOf: its.map((r) => answerSchema(r)) } } } });
    if (own && status === 200) return [String(status), response()];
    const at = `${to}_${status}`;
    responses[at] ??= response();
    return [String(status), { $ref: `#/components/responses/${at}` }];
  }));
  const contract = (p: WirePort): Obj => header("Viz-Contract", false, { const: p.hash }, "the hash of the contract that the client was made for");
  const conversation = (p: WirePort, to: Asked): Obj[] => (p.conversation === "message" && to !== "read" && to !== "places" ? [header("Conversation-Key", true, { type: "string", pattern: "^#" }, "the key of the conversation")]
    : p.conversation === "instance" ? [header("Conversation-Key", false, { type: "string" }, "the key of the instance, when it is given: another is refused (400)")]
      : p.conversation === "exchange" && !p.provided && to !== "read" ? [header("Conversation-Key", false, { type: "string" }, "the id of the exchange that the message answers")] : []);
  /** what the adapter of a broker says of a delivery, and of a report */
  const named = (p: WirePort, report: boolean): Obj[] => (p.broker ? [
    ...(report || p.broker.letters ? [header("Message-Id", true, { type: "string" }, "the id of the message at its broker, the same at each delivery")] : []),
    header("Delivery-Count", p.broker.letters && !report, { type: "string", pattern: "^[1-9][0-9]{0,14}$" }, "how many times the broker has sent the message, this one with it"),
    header("Enqueue-Id", false, { type: "string" }, "the broker's identity of this enqueue, another one when an old message is put on its queue again: required of a broker that has one"),
    ...(report ? [] : [header("Delivery-Receipt", false, { type: "string" }, "the broker's receipt of this one delivery, which comes back in Answers-Receipt with the answer to it")]),
  ] : []);
  for (const p of table.values()) {
    for (const [msg, fields] of p.messages) {
      schemas[`${p.name}.${msg}`] = bodyOf(fields);
      const requestBody: Obj = { required: fields.length > 0, content: { "application/json": { schema: { $ref: `#/components/schemas/${p.name}.${msg}` } } } };
      paths[`/v0/{entity}/${p.name}/${msg}`] = { post: {
        operationId: `${p.name}.${msg}`, tags: [p.name], summary: `sends ${msg} to ${p.name}`,
        parameters: [entity, ...conversation(p, "message"),
          ...named(p, false),
          ...(p.provided ? [header("Idempotency-Key", false, { type: "string" }, "the id of the request, the same on every retry")] : []),
          ...(p.broker?.letters ? [] : [header("Message-Id", false, { type: "string" }, "the id of the message, the same on every copy")]), contract(p)],
        requestBody,
        responses: answers("message"),
      } };
      if (p.broker) paths[`/v0/{entity}/${p.name}/${msg}/~DeadLetter`] = { post: {
        operationId: `${p.name}.${msg}.~DeadLetter`, tags: [p.name], summary: `reports a ${msg} that the broker of ${p.name} ended without an acknowledgement: the message as it was delivered, and why`,
        parameters: [entity, ...conversation(p, "report"), ...named(p, true),
          header("Reason", !p.broker.letters, { enum: REASONS.filter((x) => x !== "limit" || p.broker!.letters) }, `why the message ended${p.broker.letters ? "; without it, limit: the broker gave it up after its last send" : ""}`),
          ...(p.provided ? [header("Idempotency-Key", false, { type: "string" }, "not used")] : []), contract(p)],
        requestBody,
        responses: answers("report"),
      } };
    }
    for (const [read, r] of p.reads) {
      paths[`/v0/{entity}/${p.name}/${read}`] = { get: {
        operationId: `${p.name}.${read}`, tags: [p.name], summary: `reads ${read} of ${p.name}`,
        parameters: [entity, ...r.params.map((f): Obj => ({ name: f.name, in: "query", required: true, schema: fragment(f.type, true) })), ...conversation(p, "read"), contract(p)],
        responses: answers("read", { read, type: r.type }),
      } };
    }
    if (p.broker) paths[`/v0/{entity}/${p.name}/~places`] = { get: {
      operationId: `${p.name}.~places`, tags: [p.name], summary: `how many messages ${p.name} has places for: its adapter takes no more from the broker`,
      parameters: [entity, ...conversation(p, "places"), contract(p)], responses: answers("places"),
    } };
    // (a unit has no count of a broker's sends, which a port with `dead_letter` needs)
    if (p.messages.size && !p.broker?.letters) {
      const one = ([msg, fields]: [string, WireField[]]): Obj => {
        const body: Obj = { $ref: `#/components/schemas/${p.name}.${msg}` };
        return { type: "object", required: ["message", "id", ...(fields.length ? ["fields"] : [])], properties: { message: { const: msg }, id: { type: "string", pattern: "^[^\\n]" }, fields: fields.length ? body : { anyOf: [body, { type: "null" }] } } };
      };
      paths[`/v0/{entity}/${p.name}`] = { post: {
        operationId: p.name, tags: [p.name], summary: `sends a unit of messages to ${p.name}, in one step: each is taken or not as if it came alone, and deliveries says which`,
        parameters: [entity, ...conversation(p, "unit"), contract(p)],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["messages"], properties: { messages: { type: "array", minItems: 1, items: { anyOf: [...p.messages].map(one) } } } } } } },
        responses: answers("unit"),
      } };
    }
  }
  // (a name without a dot is no message's)
  if (asked.includes("unit")) {
    const its = [...DELIVERIES, ...(ports.some((p) => p.broker && !p.broker.letters && p.messages.size) ? DELIVERIES_OF_BROKERS : [])];
    schemas.Delivery = { anyOf: its.map((r) => answerSchema(r)) };
    schemas.DeliveryBefore = object({ outcome: { enum: [...new Set(its.filter((r) => r.status < 500).map((r) => r.outcome!))] } }, ["outcome"]);
  }
  return {
    openapi: "3.1.0",
    info: {
      title: name,
      version: sha256(Object.fromEntries([...table.values()].map((p) => [p.name, p.hash]))),
      description: [
        `The service ${name} over HTTP, as ${adapter} serves it${always ? "" : " for a host that gives authenticate or cors; for another host it runs the checks of 0.1, which take every request that this description takes, do not read Viz-Contract, and give answers with more members, such as the cause of a rejection in error"}.`,
        "A request is taken for its form when it is valid against this description and keeps the rules of x-viz-rules.",
        "Each number of a body is read as the IEEE 754 double nearest to it, as JSON.parse reads it, and the schemas are of that value (x-viz-numbers). A number of an ordered type is refused when it is not the number that its double is written as, the shortest decimal of that double: 9007199254740993, which no double is, and 1152921504606846976 (2^60) too, since its double is written 1152921504606847000. Such a value is sent as a string, which is always taken as it is; the service sends each whole number of 2^53 or more in size so.",
        "Who the sender of a request is, the host decides (401), and what that sender may do, the service (403).",
        "This is of requests that are HTTP/1.1. One that is not (a header or a chunk with a wrong form, a Content-Length that is not the body's), or whose path and headers are more than the HTTP server of Node takes (16 KiB together and 2,000 headers, unless the host sets others), is answered by that server, with a status such as 400, 408, 417 or 431, no Content-Type and no body (x-viz-http). A client concludes nothing from such an answer. A header given twice is read as one, with its values joined by a comma and a space.",
        ...(asked.includes("unit") ? ["A unit of messages is answered 200 also when some of its messages, or all, were not taken: a client that sends units reads the outcome of each in deliveries. Only a message that is deferred (503) or whose step is refused (500) turns the whole unit away: it is the last one in deliveries, and of those before it the outcome alone is told."] : []),
        "x-viz-answers says what a client may conclude from each answer, on the first attempt of a request and on a retry with the same id, while the service has that id on record.",
      ].join(" "),
    },
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    "x-viz-adapter": { name: adapter, when: always ? "always" : "the host gives authenticate or cors" },
    "x-viz-http": { by: "node:http", answers: [400, 408, 417, 431], content: false, first_attempt: "unknown", retry: "unknown" },
    "x-viz-numbers": "json-parse-binary64",
    "x-viz-rules": rulesOf(table, adapter),
    "x-viz-answers": rows.map(({ status, to, outcome, reason, code, when, first, retry }) => ({ status, to, ...(outcome ? { outcome } : {}), ...(reason ? { reason } : {}), ...(code ? { code } : {}), when, first_attempt: first, retry })),
    paths,
    components: { schemas, responses },
  };
}

/** The text of a description */
export function textOf(doc: Obj): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}
