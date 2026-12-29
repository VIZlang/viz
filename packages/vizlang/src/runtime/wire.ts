// The table of what a client may send (docs/design/item9-proof.md 6.8, PO15: `Sh(P)`): for each port its conversation's key, the
// contract's hash, the messages the component receives and its reads, and for each field its type, which is the form of its value on
// the wire. Two things interpret it: the HTTP adapters' checks 1, 3 and 4 (./http-frontend.ts), and `viz openapi` (../openapi/),
// so the description accepts what the adapters accept. Everything here is a function of the request and of the table; the runtime
// checks a message again, by its own writing of the same rules (`Runtime.message`), and test/openapi.ts holds the two together.
import type { InModule } from "../lang/dates.js";
import { parseUnit } from "../lang/dates.js";
import { ordOf, shownValue } from "../lang/ordered.js";
import { compDir, typeName, type RPort, type RService, type RType, type Value } from "../lang/typecheck.js";
import { plain } from "./store/plain.js";

/** The form of a value: a type of the language, as the checker has it or as a generated module does. A window is no part of it: it is
 *  checked when the message arrives (409) */
export type WireType = RType | InModule<RType>;
export interface WireField { name: string; type: WireType }
export interface WireRead { params: WireField[]; type: WireType }
/** Whose the conversation of a port is. `message`: each message needs its key, in Conversation-Key; `instance`: it is the entity's,
 *  and a key given is compared with the instance's own (check 6a); `exchange`: a hidden key, which a stale reply may show; `none` */
export type Conversation = "none" | "message" | "instance" | "exchange";
export interface WirePort {
  name: string;
  provided: boolean;
  /** `contractHash`: what `Viz-Contract` is compared with (check 4) */
  hash: string;
  conversation: Conversation;
  /** the messages the component receives, with their fields in order, without the sender (`from`) */
  messages: Map<string, WireField[]>;
  reads: Map<string, WireRead>;
  /** its peer is a broker that redelivers (F9'); `letters`: and that gives a message up (`dead_letter`) */
  broker?: { letters: boolean };
}
export type WireTable = Map<string, WirePort>;

/** The fields of a message in its body: the sender that a port `from` adds to those it receives, as the last, is not one */
export const wireFields = (p: Pick<RPort, "contract" | "from">, m: { name: string; fields: { name: string; type: RType }[] }): { name: string; type: RType }[] => (p.from && p.contract.msgDir.get(m.name) === "?" ? m.fields.slice(0, -1) : m.fields);

/** The table of a service's ports. `per`: the component has an instance for each key; `hash`: `contractHash`; `brokers`: the service's */
export function tableOf(ports: readonly RPort[], per: boolean, hash: (p: RPort) => string, brokers: RService["broker"] = {}): WireTable {
  return new Map(ports.map((p) => [p.name, {
    name: p.name, provided: p.provided, hash: hash(p),
    conversation: p.contract.exchange ? "exchange" : !p.contract.key ? "none" : per && p.provided ? "instance" : "message",
    messages: new Map([...p.contract.messages.values()].filter((m) => compDir(p, m.name) === "?").map((m) => [m.name, wireFields(p, m)])),
    reads: new Map((p.provided ? p.contract.reads ?? [] : []).map((r) => [r.name, { params: r.params, type: r.type }])),
    ...(Object.hasOwn(brokers, p.name) && brokers[p.name].redeliver ? { broker: { letters: brokers[p.name].deadLetter !== undefined } } : {}),
  }]));
}

/** A malformed request: its text, about the request alone, is given to the caller (400). A client chose the names in it: they are written as in the
 *  text of a `BadMessage`, so that the two say the same */
export class Malformed extends Error { constructor(message: string) { super(plain(message)); } }

/** Why `v`, a value of the JSON body (or of the query), is no value of the type; null when it is one */
export function refusalOf(t: WireType, v: unknown, name: string): string | null {
  const what = `field '${name}'`, it = () => `it is ${shownValue(v)}`;
  switch (t.k) {
    case "bool": return typeof v === "boolean" ? null : `${what} should be bool, ${it()}`;
    case "int":
      if (typeof v !== "number" || !Number.isInteger(v)) return `${what} should be an integer, ${it()}`;
      return v >= t.lo && v <= t.hi ? null : `${what} = ${v} is outside ${typeName(t)}`;
    case "enum": return typeof v === "string" && t.values.includes(v) ? null : `${what} should be one of ${t.values.join(", ")}, ${it()}`;
    case "duration": return typeof v === "number" && t.values.includes(v) ? null : `${what} should be one of the durations of ${t.name}, ${it()}`;
    case "opaque":
      if (typeof v !== "string") return `${what} must be a string`;
      return v.startsWith("#") ? null : `${what} should be an opaque value received in a message, ${it()}`;
    case "ordered": return ordOf(v) !== null ? null : `${what} is a value of ${typeName(t)}: a number, or a string of a decimal number such as "12.5"; it is ${shownValue(v)}`;
    case "time": return Number.isSafeInteger(v) ? null : `${what} is an instant: whole ms of the runtime's clock`;
    case "timeline": return Number.isSafeInteger(v) ? null : `${what} is a value of timeline ${t.name}: a whole number of its counter, at most 2^53 - 1 in size; it is ${shownValue(v)}`;
    case "date": { const u = parseUnit(v, t as Parameters<typeof parseUnit>[1], what); return typeof u === "string" ? u : null; }
    case "map": case "set": throw new Error(`internal error: ${what} is a collection`);
  }
}

/** The target of a request, its path and its query: visible ASCII, as a URI has. Some versions of Node's parser refuse any other themselves,
 *  and some let it pass, each byte as a character of Latin-1 */
export const TARGET = /^[!-~]*$/;
/** The least integer that a number of JSON may give for another: an instant or a timeline's value is below it */
export const UNSAFE = 2 ** 53;
/** The value of a number's text, exactly, in one form: its digits without the zeros at both ends, and the power of ten. It costs the
 *  size of the text, whatever the exponent */
function decimalOf(token: string): string {
  const [, sign, whole, frac = "", exp = "0"] = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(token)!, digits = whole + frac;
  let from = 0, to = digits.length;
  while (from < to && digits[from] === "0") from++;
  while (to > from && digits[to - 1] === "0") to--;
  return from === to ? "0" : `${sign}${digits.slice(from, to)}e${Number(exp) - frac.length + digits.length - to}`;
}
/** Whether the number `token` is not the one that its double is written as. An ordered value read from a double is the double's shortest
 *  decimal (`ordOf`, `ordOut`, and JSON.stringify), so another number would come to be another value in the state: 2^53 + 1, which no double is, and
 *  2^60 = 1152921504606846976 too, which a double holds and is written as 1152921504606847000. A number read as infinite is refused for that */
function rounded(token: string): boolean {
  const x = Number(token);
  return Number.isFinite(x) && decimalOf(token) !== decimalOf(String(x));
}

/** The fields of a body with a number that is `rounded`: those of the body itself, and those of each message of a unit, by its place. A name is the
 *  client's, so the two are kept apart, and no name can be taken for a place */
export interface Rounded { own: Set<string>; unit: Map<number, Set<string>> }
export interface Body { value: unknown; rounded: Rounded }
/** What JSON.parse does not tell of `text`, which it took: the first key that an object gives twice, as a refusal, and the fields with a
 *  number that is `rounded`. One pass, with a list for the depth, so it costs the size of the text (Lemma W) */
export function scan(text: string): { twice: string | null; rounded: Rounded } {
  /** the objects and lists open: the keys of an object, null for a list; `at`, the key or the place of the value read */
  const open: { keys: Set<string> | null; at: string | number }[] = [], out: Rounded = { own: new Set(), unit: new Map() };
  let key = false;
  for (let i = 0; i < text.length;) {
    const c = text[i], top = open[open.length - 1];
    if (c === '"') {
      const from = i++;
      let plain = true;
      while (text[i] !== '"') { if (text[i] === "\\") { plain = false; i++; } i++; }
      i++;
      if (!key) continue;
      key = false;
      const name = plain ? text.slice(from + 1, i - 1) : JSON.parse(text.slice(from, i)) as string;
      if (top.keys!.has(name)) return { twice: `the body gives the key ${shownValue(name)} twice in one object`, rounded: out };
      top.keys!.add(name);
      top.at = name;
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      const from = i++;
      while (i < text.length && "0123456789.eE+-".includes(text[i])) i++;
      // (a field of the message, or of one of a unit: `{"messages": [{"fields": {...}}]}`)
      const unit = open.length === 4 && open[0].at === "messages" && open[1].keys === null && open[2].at === "fields";
      if (top?.keys && (open.length === 1 || unit) && rounded(text.slice(from, i))) {
        const k = open[1]?.at as number, its = unit ? out.unit.get(k) ?? new Set<string>() : out.own;
        if (unit) out.unit.set(k, its);
        its.add(top.at as string);
      }
      continue;
    }
    if (c === "{") { open.push({ keys: new Set(), at: "" }); key = true; }
    else if (c === "[") { open.push({ keys: null, at: 0 }); key = false; }
    else if (c === "}" || c === "]") { open.pop(); key = false; }
    else if (c === ",") { key = top.keys !== null; if (!key) (top.at as number)++; }
    i++;
  }
  return { twice: null, rounded: out };
}

/** The bodies that are `{}`: empty, or with nothing but JSON's white space, which is these four characters. (`trim` would take a byte order
 *  mark, U+00A0 and others) */
export const BLANK = /^[ \t\n\r]*$/;
/** The value of a request's body: UTF-8, JSON, and no key twice; a `BLANK` one is `{}`. Its Content-Type is not read */
export function jsonOf(raw: Buffer): Body {
  let text: string, value: unknown;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw); value = BLANK.test(text) ? {} : JSON.parse(text); } catch { throw new Malformed("the body is not JSON in UTF-8"); }
  const { twice, rounded } = scan(text);
  if (twice) throw new Malformed(twice);
  return { value, rounded };
}

/** The values of `msg` from its body, in the order of its fields: every field there, each of its type, and no other key. An ordered value is
 *  never `rounded`: the component would have another value than the client wrote. `rounded`: its fields that are */
export function valuesOf(msg: string, fields: readonly WireField[], body: unknown, rounded?: ReadonlySet<string>): Value[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Malformed("the body must be a JSON object, one key per field");
  const o = body as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!fields.some((f) => f.name === k)) throw new Malformed(`${msg} has no field '${k}'`);
  for (const f of fields) if (!Object.prototype.hasOwnProperty.call(o, f.name)) throw new Malformed(`${msg} needs the field '${f.name}'`);
  const values = checked(fields, fields.map((f) => o[f.name]));
  const other = rounded ? fields.find((f) => f.type.k === "ordered" && rounded.has(f.name)) : undefined;
  if (other) throw new Malformed(`field '${other.name}' has a number that is not the one its double is written as, ${String(o[other.name])}: send it as a string, such as "12.5"`);
  return values;
}
function checked(fields: readonly WireField[], values: unknown[]): Value[] {
  for (const [k, f] of fields.entries()) { const why = refusalOf(f.type, values[k], f.name); if (why) throw new Malformed(why); }
  return values as Value[];
}

/** An integer or a duration in a query: its shortest decimal */
export const QUERY_INTEGER = "^(0|-?[1-9][0-9]{0,15})$";
const INTEGER = new RegExp(QUERY_INTEGER);
/** The values of a read's parameters from the query, each once, strictly decoded, in the wire form of a message's fields */
export function argumentsOf(read: string, params: readonly WireField[], query: string): Value[] {
  const given = new Map<string, string>();
  for (const part of query ? query.split("&") : []) {
    const at = part.indexOf("="), decode = (s: string) => decodeURIComponent(s.replace(/\+/g, " "));
    let k: string, v: string;
    try { k = decode(at < 0 ? part : part.slice(0, at)); v = at < 0 ? "" : decode(part.slice(at + 1)); } catch { throw new Malformed("the query is not percent-encoded UTF-8"); }
    if (!params.some((p) => p.name === k)) throw new Malformed(`${read} has no parameter '${k}'`);
    if (given.has(k)) throw new Malformed(`the parameter '${k}' is given twice`);
    given.set(k, v);
  }
  return checked(params, params.map((p) => {
    const v = given.get(p.name);
    if (v === undefined) throw new Malformed(`${read} needs the parameter '${p.name}'`);
    if (p.type.k === "bool") return v === "true" ? true : v === "false" ? false : v;
    if (p.type.k === "int" || p.type.k === "duration") return INTEGER.test(v) ? Number(v) : v;
    return v;
  }));
}

/** The messages of a unit (`{"messages": [{"message", "id", "fields"}, ...]}`), each with an id of its own */
export function unitOf(p: WirePort, { value: body, rounded }: Body): { msg: string; id: string; values: Value[] }[] {
  const list = body && typeof body === "object" && !Array.isArray(body) ? (body as { messages?: unknown }).messages : undefined;
  if (!Array.isArray(list) || !list.length) throw new Malformed('a unit\'s body is {"messages": [{"message", "id", "fields"}, ...]}, with at least one message');
  const msgs = list.map((e: unknown, k) => {
    const { message, id, fields } = (e ?? {}) as { message?: unknown; id?: unknown; fields?: unknown };
    if (typeof message !== "string" || typeof id !== "string" || !id) throw new Malformed(`message ${k + 1} of the unit needs "message" and a non-empty "id"`);
    const its = p.messages.get(message);
    if (!its) throw new Malformed(`'${message}' is not a message that '${p.name}' receives`);
    return { msg: message, id, values: valuesOf(message, its, fields ?? {}, rounded.unit.get(k)) };
  });
  if (new Set(msgs.map((m) => m.id)).size !== msgs.length) throw new Malformed("the messages of a unit have different ids");
  return msgs;
}
