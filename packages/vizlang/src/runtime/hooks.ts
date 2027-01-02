import type { DurableOptions } from "./durable/index.js";
import type { HttpOptions } from "./http.js";
import { BadMessage, describeThrown, type Room, type RuntimeOptions } from "./index.js";
import { plain } from "./store/plain.js";
import { RuntimeErr } from "../check/impl.js";

export { plain };

/** whether `e` is of the class `of`: `instanceof`, for a value the host threw, which may be a proxy that cannot be asked */
export function isA<T>(e: unknown, of: abstract new (...a: never[]) => T): e is T { try { return e instanceof of; } catch { return false; } }
/** the breaches of `e`, a StepError, the very list that it holds, to be known by (`textsOf` reads it); one of the host's own may hold no list of them, or one that cannot be read */
export function breachOf(e: unknown): string[] | undefined {
  const b = heldBy(e, "breach");
  return textsOf(b) && b as string[];
}
/** the texts of the list `b`, which a host may have made, in a new list: its own may have a `map` or a `join` that throws, or be a proxy. None where it is no list of texts, or one that cannot be read */
export function textsOf(b: unknown): string[] | undefined {
  try {
    if (!Array.isArray(b)) return undefined;
    const all: string[] = [];
    for (let k = 0, n = b.length; k < n; k++) { const s: unknown = b[k]; if (typeof s !== "string") return undefined; all.push(s); }
    return all;
  } catch { return undefined; }
}
/** what `e` holds as `key`; an error of the host may be any value, also one whose getter throws */
export function heldBy(e: unknown, key: string): unknown {
  if (typeof e !== "object" || e === null) return undefined;
  try { return (e as Record<string, unknown>)[key]; } catch { return undefined; }
}

/** The options of a runtime made over a host's (an adapter's, the durable runtime's): `over`, with its own values, and for
 *  every other option the host's own object `host`, read when the option is, whatever its shape: a field, a method of a
 *  class, an inherited one, a getter. A function of the host's is called as its method, so a host may write a hook as a
 *  method that reads `this`; one it takes away is there no more, and one it sets later is there from then on. Nothing is
 *  copied, so neither is this object to be (a spread of it has the options of `over` alone). */
export function optionsOver<T extends object, O extends object>(host: T, over: O): Omit<T, keyof O> & O {
  const mine = (k: PropertyKey) => Object.prototype.hasOwnProperty.call(over, k);
  const layer = new Proxy(over, {
    get: (_o, k) => {
      if (mine(k)) return Reflect.get(over, k);
      const v = Reflect.get(host, k) as unknown;
      // (a record of functions keeps its own, also one that is itself a function: a class with static methods)
      if (typeof v !== "function" || k === "counters" || k === "externals") return v;
      return heardAs(v, (v as (...a: unknown[]) => unknown).bind(host));
    },
    has: (_o, k) => mine(k) || k in host,
  }) as Omit<T, keyof O> & O;
  layers.add(layer);
  return layer;
}

/** The breaches of a step as an answer has them. One text has what a function of the host answered: that of a pure external that answered two
 *  ways, whose answers are left out. The hooks and the store have the text whole; it is known by its form, all of it, as that of `unkeyed` is */
export const answeredBreach = (breach: readonly string[] | undefined): string[] | undefined => breach?.map((x) => x.replace(/^(purity: the external predicate '\w+' is declared pure, and) answered .* for the same arguments$/s, "$1 gave two answers for the same arguments"));

/** what is written in the place of a text that cannot be made */
const UNWRITTEN = "an error that could not be written: its text threw as it was made";
/** The text that `make` makes, for a report: an error of the host may throw as it is read, whatever it is read by. So a text with an error in it is made by such a function alone, which `line`, `toStderr` and
 *  `giveNotice` take, and never before the call (`shapeOf` of test/host-hooks.ts finds one that is) */
export const made = (make: () => string, or = UNWRITTEN): string => { try { return make(); } catch { return or; } };
export const line = (make: () => string): void => { toStderr(() => plain(make())); };
/** One that cannot be written (a `console.error` of the host that throws, say, or the end of the stack) is lost, and changes nothing of what it is about */
export const toStderr = (make: () => string): void => { try { console.error(made(make, `viz runtime: ${UNWRITTEN}`)); } catch { /* there is nowhere to tell it */ } };

/** A thrown value as text, for a report, which never throws. The report is escaped once, as it is written (`line`), so an error of the runtime, whose message is escaped already, is given here as its text was before (`bare`). So is a text of the host in that form: what is made with this is escaped as a whole, by `plain` or by `line`
 *  (`shapeOf` of test/host-hooks.ts finds a call that is not within one) */
export const say = (x: unknown, room?: Room): string => { try { return String(describeThrown(x, room, true)); } catch { return "a value whose description throws"; } };
/** what a breach of a conversation says before its key; and a key that is a string, before the id and the count of the delivery */
const AT_KEY = / \(port '\w+', key /, STRING_KEY = /^"(?:[^"\\]|\\.)*"(?=(?:, id "(?:[^"\\]|\\.)*")?(?:, delivery \d+)?\))/s;
/** the text of a breach with the key of its conversation left out: the first that it has, which is a string, or else all up to the last bracket. Who sends a request chooses its key, which may be long
 *  and have that text in it many times. So each part is looked for from one place alone, and the time grows with the length and no faster (one expression for all of it would try every such place, and read on from each) */
function keyless(text: string): string {
  const from = /^\w+: /.exec(text)?.[0].length, met = from === undefined ? null : AT_KEY.exec(text.slice(from));
  if (from === undefined || !met) return text;
  const at = from + met.index + met[0].length, key = STRING_KEY.exec(text.slice(at)), end = key ? at + key[0].length : text.lastIndexOf(")");
  return end < at ? text : `${text.slice(0, at)}...${text.slice(end)}`;
}
/**
 * The text of a breach as an adapter writes it to standard error, for a host with no hook or whose hook failed. Two have a value of the program, a key, which may be
 * personal data. A breach of a conversation names it by its key (`textOf` of the runtime): `key ...` is written there. And the lateness of the timer of a map's entry names the entry by its key. There the timer is written
 * with the key left out, `m[...].ttl`; a hook, the store and the trace have the text whole. The text is known by its form, all of
 * it (`observeLag` of the runtime makes it, one breach a string): one that an earlier run recorded is no more than its text.
 */
export const unkeyed = (text: string): string => keyless(text).replace(/^(timer '\w+\[).*(\]\.\w+' is \d[\d.e+]* ms past its deadline, beyond the lag of \d[\d.e+]* ms)$/s, "$1...$2");

/** the timer or timeout `t`, as a line names it: the key of a map's entry, which may be personal data, is left out */
const namedTimer = (t: { entity?: unknown; timer?: unknown; port?: unknown; msg?: unknown }): string => (t.timer !== undefined ? `timer '${String(t.timer)}' of '${String(t.entity)}'` : `timeout '${String(t.msg)}' of '${String(t.port)}' of '${String(t.entity)}'`);
/** what the call `args` of the host's `name` was about, for the line that says it failed: the instance, and the breach, the messages, the
 *  timer or the notice. A refusal is told by its kind, property and code, and a timer without the key of its entry, as elsewhere on
 *  standard error. It never throws */
function aboutOf(name: string, args: readonly unknown[]): string {
  try {
    const [a, b] = args, of = `of '${String(a)}'`, ids = (h: unknown) => (h as { messages: { id: string }[] }).messages.map((m) => `'${m.id}'`).join(", ");
    switch (name) {
      case "onBreach": return `on a breach ${of}: ${(b as string[]).map(unkeyed).join("; ")}`;
      case "onViolation": case "onBroken": { const v = b as { kind: string; property?: string; code?: string }; return `on a refusal ${of}: ${v.kind}${v.property ? ` of '${v.property}'` : ""}${v.code ? ` [${v.code}]` : ""}`; }
      case "onNoted": return `on the notice ${of}: ${String(b)}`;
      case "onNotice": return `on the notice: ${String(a)}`;
      case "onUnknown": case "onDeferred": return `on the messages ${ids(b)} ${of}`;
      case "transport": return `on the messages ${ids(a)} of '${(a as { entity: string }).entity}'`;
      case "output": { const o = a as { id: string; entity: string }; return `on the message '${o.id}' of '${o.entity}'`; }
      // (a line of the trace has all that the message said)
      case "trace": return "on a line, or the file, of the trace";
      case "schedule": case "unschedule": return `on ${namedTimer(a as object)}`;
      default: return args.length === 0 ? "" : typeof a === "string" ? `on '${a}'` : `on ${typeof (a as { t?: unknown } | null)?.t === "string" ? String((a as { t: string }).t) : "its call"}`;
    }
  } catch { return "on a call that cannot be read"; }
}
/** An error of a function of the host, `cause`, with what the bare value does not say: which one, and what it was called about. Its message is one text, escaped once, since a host prints it: also what `cause` says */
export class HookError extends Error {
  constructor(readonly hook: string, args: readonly unknown[], readonly cause: unknown, then = "") {
    super(made(() => plain(`${hook} threw ${say(cause)} ${aboutOf(hook, args)}${then}`)));
    this.name = "HookError";
  }
}
/** Hears the promise that a function of the host may have returned as `r`: with none to hear it, one that rejects ends the process. `failed`
 *  is given the error, that of a `then` that cannot be read too. Nothing waits for it */
export function hear(r: unknown, failed: (e: unknown) => void): void {
  if (r === null || (typeof r !== "object" && typeof r !== "function")) return;
  try {
    const then: unknown = (r as { then?: unknown }).then;
    if (typeof then !== "function") return;
    (then as (ok: undefined, no: (e: unknown) => void) => unknown).call(r, undefined, (e) => { try { failed(e); } catch { /* no standard error to write to */ } });
  } catch (e) { failed(e); }
}
/** a rejection of the host's `name`, called with `args`, on standard error */
export const rejected = (name: string, args: readonly unknown[]) => (e: unknown): void => { line(() => `viz runtime: ${name} rejected with ${say(e)} ${aboutOf(name, args)}`); };
/** the functions of a host whose promise its caller hears itself: what it answers is waited for, or its error is told with what it was to be given */
const OWN = new Set<PropertyKey>(["authenticate", "onRequestError", "onError", "onLost"]);
/** the functions that `calledSafely` and `heldCalls` made (but one of `OWN`, which its caller hears), and those bound to them (`optionsOver`): what
 *  one returns is heard as it is called, each call by itself (a host may return one promise again), so neither a layer of options over
 *  another nor a function that the host reads there and puts back tells anything twice */
const heard = new WeakSet<object>();
/** `to`, which calls `from` and gives back what it returns: heard already when `from` is */
export const heardAs = <T extends object>(from: object, to: T): T => { if (heard.has(from)) heard.add(to); return to; };
/** what the functions of a host, and the getters of its options, threw: an error that came by one of them is the host's, not the runtime's own */
const threw = new WeakSet<object>();
/** what the store of a run threw: the store may be the host's own, whose errors may be of any class. (`ownError` does not ask it: an error of the engine in there, a full stack say, may be the runtime's) */
const stored = new WeakSet<object>();
/** an operation of a store, whose errors are marked so: every one that an entry makes goes by here */
export const asked = <T>(f: () => T): T => { try { return f(); } catch (e) { if (typeof e === "object" && e !== null) stored.add(e); throw e; } };
/** the options that an adapter or a runtime made over a host's (`optionsOver`): a function of its own there is not the host's */
const layers = new WeakSet<object>();
/** an error of the engine, a full stack say, that no function of the host threw: the runtime's own */
export const ownError = (e: unknown): boolean => isA(e, RangeError) && !threw.has(e);
/** the violations that the host made, with an error that a function of its own let through, or with what it gave or did not give (`HOST` of trace.ts): it is told each (another says what the message or the component did) */
export const refusing = new WeakSet<object>();
/** the breaches that a unit ends with, one list, and the lists of its steps, each of which `onBreach` is given: an adapter tells the host those alone that no `onBreach` had */
export const ofSteps = new WeakMap<object, readonly object[]>();
/** a refusal by the runtime of what a caller asked: of the message itself (`BadMessage`), or another, whose text a caller may have. Not one that a function of the host or the store threw, whatever its class: it is of what the host asked */
export const badMessage = (e: unknown): e is BadMessage => isA(e, BadMessage) && !ofHost(e);
export const ownRefusal = (e: unknown): boolean => isA(e, RuntimeErr) && !ofHost(e);
/** whether a function of the host, or the store, threw `e`: an object, since what else is thrown has no mark. The `cause` and the breaches of a `StepError` that it let through are not of the step that called it */
export const ofHost = (e: unknown): boolean => threw.has(e as object) || stored.has(e as object);
const applied = (host: object, f: (...a: never[]) => unknown, on: unknown, args: unknown[]): unknown => { try { return Reflect.apply(f, on, args) as unknown; } catch (e) { if (!layers.has(host) && typeof e === "object" && e !== null) threw.add(e); throw e; } };
/** the options that are no function to call, but may be one that holds others (a class with static methods) */
const HOLDERS = new Set<PropertyKey>(["peers", "store"]);
type Called<T> = { [K in keyof T]-?: NonNullable<T[K]> extends (...a: never[]) => unknown ? K : never }[keyof T];
/** the options that are functions: their types ask for each one here, but for `authenticate`, which the adapter looks at as it starts (and `fresh` may be a word) */
const CALLED = new Set<PropertyKey>(Object.keys({
  onViolation: true, onBreach: true, onBroken: true, onNoted: true, onNotice: true, onOccurrences: true, onUnknown: true, onDeferred: true, onOwed: true, onStoreBreach: true, onLost: true, onError: true, onRequestError: true,
  clock: true, schedule: true, unschedule: true, output: true, transport: true, trace: true, instanceKey: true, copies: true, outside: true, binds: true, hook: true, observe: true,
} satisfies Record<Exclude<Called<RuntimeOptions> | Called<DurableOptions> | Called<HttpOptions>, "authenticate">, true>));
/** what stands for a value of the host that is no function where one is called: a place that has read it into a variable of its own would say only that the variable is none */
const noFunction = (name: string) => (): never => { throw new TypeError(plain(`${name} is not a function`)); };
/** the traps by which what is set, defined or deleted on a proxy that reads the host's own object `to` is so there: where it is read from */
export const writtenTo = <T extends object>(to: T): ProxyHandler<T> => ({
  set: (_o, k, v) => Reflect.set(to, k, v), defineProperty: (_o, k, d) => Reflect.defineProperty(to, k, d), deleteProperty: (_o, k) => Reflect.deleteProperty(to, k),
});
/**
 * The options of a host, `host`, as every runtime and adapter reads them: the one way a function of the host is called, whatever its name, so
 * one added later is called so too. Its caller calls it as a method of these options, and it is one of the host's, with what it is given; what it returns or throws goes to
 * its caller, who says what a throw does. A promise it returns is heard (`hear`): an async function that rejects is told on standard
 * error, with its name and what it was called about, and changes nothing more. What an option holds is read when it is, and what is
 * written to these options, or to a record they hold, is written to the host's own object
 */
export function calledSafely<T extends object>(host: T): T {
  const safe: T = new Proxy({} as T, {
    get: (_o, k) => {
      const its: unknown = applied(host, Reflect.get, undefined, [host, k]);
      if (its !== null && (k === "counters" || k === "externals" ? typeof its === "object" || typeof its === "function" : k === "fresh" && typeof its === "object")) return heldCalls(its as object, k as string);
      if (typeof its !== "function" || HOLDERS.has(k)) return its && CALLED.has(k) ? noFunction(String(k)) : its;
      const told = OWN.has(k) || heard.has(its), call = function (this: unknown, ...args: unknown[]) { const r = applied(host, its as () => unknown, this === safe ? host : this, args); if (!told) hear(r, rejected(String(k), args)); return r; };
      if (!OWN.has(k) || heard.has(its)) heard.add(call);
      return call;
    },
    has: (_o, k) => k in host,
    ...writtenTo(host),
  });
  return safe;
}
/** the functions that an option of the host holds by name (an external predicate, a counter), called so too */
function heldCalls(given: object, option: string): object {
  // (a layer over another: what it holds is heard there, function by function. It needs no layer more)
  if (heard.has(given)) return given;
  const held: object = new Proxy(Object.create(null) as object, {
    get: (_o, k) => {
      const f = applied(given, Reflect.get, undefined, [given, k]);
      // what every object has (`toString`, `constructor`, …) is nothing that the host gave for an external, or a timeline, of that name
      if (f === Reflect.get(Object.prototype, k) || f === Object.prototype) return undefined;
      if (typeof f !== "function") return f && noFunction(`${option}.${String(k)}`);
      // (one read here, and put back, is heard already)
      const told = heard.has(f), call = function (this: unknown, ...args: unknown[]) { const r = applied(given, f as () => unknown, this === held ? given : this, args); if (!told) hear(r, rejected(`${option}.${String(k)}`, [])); return r; };
      heard.add(call);
      return call;
    },
    has: (_o, k) => k in given,
    ...writtenTo(given),
  });
  heard.add(held);
  return held;
}

/** F9': what a host without `onViolation` is told of a dead letter that broke a property */
export const brokenBy = (entity: string, v: { property?: string; message?: string }): string => `a dead letter of '${entity}' broke the property '${v.property}': ${v.message}`;

/** gives a notice to the host's `onNotice`: a notice only, so one that throws, as it is called or as it is read, cuts nothing: its error is written to standard
 *  error, with the notice, which the host may not have. The option is read once, and `none` has the notice where that read gives no function: a getter may
 *  give another thing at each read, so a place that asks first whether there is one may lose the notice. (`host` is one of `calledSafely`, which hears a promise that rejects) */
export function giveNotice(host: { onNotice?: (notice: string) => void }, its: string | (() => string), none?: (text: string) => void): void {
  const text = typeof its === "string" ? its : made(its);
  try {
    const tell = host.onNotice;
    if (tell) { tell.call(host, text); return; }
  } catch (e) { line(() => `viz runtime: ${new HookError("onNotice", [text], e).message}`); return; }
  none?.(text);
}
/** the same, for a notice that is on standard error where the host takes none */
export const sayNotice = (host: { onNotice?: (notice: string) => void }, its: string | (() => string)): void => { giveNotice(host, its, (text) => { line(() => `viz runtime: ${text}`); }); };
