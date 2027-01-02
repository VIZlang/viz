// The order of the checks of `serveHttp` for a program with reads or senders, or with the option `authenticate` or `cors`
// (docs/design/item9-proof.md 3.3 to 3.6 and 3.9): path and method, Origin, size and shape, Viz-Contract, authenticate,
// allow, and only then the instance. Checks 1 to 6 are functions of the request and the configuration (PO14, Lemma X), a
// caller learns nothing of another's request (Lemma S), and no request costs more than its size (Lemma W).
// `serveDurable` has the same checks here, and does the rest its own way (`Wire`; item9-proof.md 3.11).
import { createHash, randomUUID } from "node:crypto";
import type http from "node:http";
import { frontendPort, type RPort, type RService, type RType, type Value } from "../lang/typecheck.js";
import { REASONS, noStep, placesHeader, sendOf, type Reason } from "./broker.js";
import { causeOf, errorsOf } from "./errors.js";
import { logPort, pairsReplies } from "./frontend.js";
import { badMessage, breachOf, hear, isA, line, ofHost, ownRefusal, textsOf } from "./hooks.js";
import { BadMessage, RuntimeError, StepError, describeThrown, type Delivery, type Runtime, type UnitAnswer, type UnitMessage, type Violation } from "./index.js";
import { RunStopped, type ReceiveOptions } from "./durable/index.js";
import { sha256 } from "./store/canonical.js";
import { MAX_INSTANCE_BYTES, instanceTooLong } from "./store/types.js";
import { Malformed, TARGET, argumentsOf, jsonOf, tableOf, unitOf, valuesOf, wireFields } from "./wire.js";

export const UNIT_PATH = /^\/v0\/([^/]+)\/([^/]+)$/;
/** What `authenticate` is asked with: the request, before anything of the instance is read. `event`: the message or read. */
export interface AuthRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  entity: string;
  port: string;
  /** the message or the read; empty for a unit of messages, which are in the body */
  event: string;
  /** `serveDurable` with `peerAuth` keys: the store of the VIZ peer that sent the request, as its signature says. `headers` then has
   *  only those that the signature covers */
  peer?: string;
}
export interface FrontendOptions {
  /** who sends the request: a value of the sender type of the port, or `null` to refuse it (401). Asked for every request
   *  that is well formed, also on a port without `from`, where it is a string, a number or a boolean that tells one caller from
   *  another. A caller's ids and the responses kept for it are its own by this value, so it is the same each time that the caller
   *  asks: not a time, nor a token that is renewed. It may be a promise; one that throws, rejects or gives nothing in 10 s is a 500,
   *  and the request is not run. A service with a port `from` needs it. */
  authenticate?: (request: AuthRequest) => Value | undefined | Promise<Value | undefined>;
  /** the origins whose pages may call (each as a browser writes it, `https://shop.example`; none without this option), and
   *  the seconds a browser may keep the answer to a preflight */
  cors?: { origins: string[]; maxAge?: number };
  /** what a request met that its caller is not told: an error of the host's `authenticate`, of a step or of a hook
   *  that the step called, and what no `onBreach` or `onViolation` was called with: a breach (as a `StepError`) or a refused
   *  step (default: written to stderr); without `authenticate` and `cors`, of the refused steps only one that an error let through by an
   *  external refused, since the caller has the others' answer whole. What a hook threw comes as an error that names the hook and what it was called about, with
   *  the hook's own as its `cause`, where the step's end does not depend on it. Called for every program of `serveHttp` and `serveDurable` */
  onRequestError?: (e: unknown, request: { method: string; entity: string; port: string; event: string }) => void;
}
/** What the adapter shares with this file */
export interface Adapter {
  runtime: Runtime;
  closed: () => boolean;
  maxBody: number;
  readBody: (req: http.IncomingMessage, cap: number, safe: Safe, tooLarge: () => void, body: (raw: Buffer) => void) => void;
  statusOf: (d: Delivery) => number;
  /** the body of the 409 to an entry on the name `entity` that was refused for its key (3.12); undefined: another error */
  keyTaken: (e: unknown, entity: string) => Record<string, unknown> | undefined;
  violation: (v: Violation) => unknown;
  /** whether the host's `onBreach` or `onViolation` was called with it */
  told: (x: object) => boolean;
  refused: (v: Violation) => Error;
  /** makes `entry`, the entries of a request: what the host's hooks throw goes to `errors`, and changes nothing of them (not given: it is the entry's, rule H) */
  within?: <T>(errors: unknown[], entry: () => T) => T;
}

/** What a VIZ peer says of itself (./durable/index.ts, `Sender`) */
type Peer = Pick<ReceiveOptions, "from" | "generation" | "echo">;
/** A request that passed the checks, for the runtime to take. `by`: who sent it, when the host is asked */
export interface Taken {
  entity: string;
  port: string;
  msgs: { msg: string; values: Value[]; id?: string }[];
  unit: boolean;
  key?: string;
  by?: [Value];
  /** whether the port has senders, and whether the component provides it */
  from: boolean;
  provided: boolean;
  sender: Peer;
  /** what a caller is told of a delivery; and what the host is told of one that no hook was */
  body: (d: Delivery) => Record<string, unknown>;
  met: (d: Delivery) => void;
  /** F9': what a broker's adapter says of the delivery; and, of a report that the message ended, why */
  send?: { delivery?: number; enqueued?: string; receipt?: string };
  report?: { reason?: Reason };
}
/** What `serveDurable` does its own way with a request: its answers are signed, its peers known by their signature, its instances in
 *  the store */
export interface Wire {
  reply: (status: number, body: Record<string, unknown>, headers?: Record<string, string>) => void;
  /** whether a fencing header is there: check 2 then leaves an `Origin` to `peer` */
  fenced: boolean;
  /** check 7 (a), once the body is read, whose bytes the signature covers; undefined when it was answered */
  peer: (raw: Buffer) => { sender: Peer; store?: string; headers: http.IncomingHttpHeaders } | undefined;
  authorize: Runtime["authorize"];
  ownConversation: Runtime["ownConversation"];
  read: Runtime["read"];
  version: Runtime["version"];
  places: Runtime["places"];
  /** the answer to an error of the runtime that has one of its own; "stopped": the run is over, and answers nothing */
  failed: (e: unknown, entity: string) => { status: number; body: Record<string, unknown>; headers?: Record<string, string>; own?: boolean } | "stopped" | undefined;
  take: (t: Taken) => void;
}

const AUTH_WAIT = 10_000;
/** the responses kept for a name of a request, for each sender on each instance's port (for all, when the host is not asked who sends) */
const KEPT = 1024;
/** The names of a request of one message, in every adapter: `id`, its Message-Id; `idem`, its Idempotency-Key, which a `provides` port
 *  (`provided`) reads; and `retry`, the name under which the adapters in memory keep the response for the same request sent again.
 *  That is the Idempotency-Key, and where a request has none, the Message-Id, on a port whose contract has no second message
 *  (`Runtime.comesOnce`): a client that names its message so sends it again after a lost answer too, and as a new message it would say
 *  that the client went on (L0-F23). Elsewhere the runtime or the component takes it for the copy that it is. Two headers that
 *  differ are refused, an empty one too */
export function namesOf(headers: http.IncomingHttpHeaders, provided: boolean, once: boolean): { id?: string; idem?: string; retry?: string } {
  const of = (h: string) => { const v = headers[h]; return typeof v === "string" ? v : undefined; };
  const id = of("message-id"), idem = provided ? of("idempotency-key") : undefined;
  if (id !== undefined && idem !== undefined && id !== idem) throw new Malformed("Message-Id and Idempotency-Key differ: the key is the message id");
  // (an empty Message-Id names nothing)
  const named = id || undefined;
  return { id: named, idem, retry: idem ?? (once ? named : undefined) };
}
/** Whether a request has the fencing headers of a durable runtime (`Viz-Store`, `Viz-Generation`). The adapters in memory check nothing by them: such a sender settles
 *  its message by the `outcome` in the body of a 200, so it gets that for a message that was turned away too (L0-F16), and its answer is kept (`unitNames`) */
export const fromDurable = (h: http.IncomingHttpHeaders): boolean => typeof h["viz-store"] === "string" && h["viz-store"] !== "" && typeof h["viz-generation"] === "string" && /^[1-9][0-9]*$/.test(h["viz-generation"]);
/** The names of a message of a durable runtime, in a unit or alone: its answer is kept under its id, a rejection and a refusal past `max` too, on a port that the component requires
 *  too (not where its unit was turned away, nor, on a port with a broker, where it made no step: `noStep`). That sender gives the message again until it has an answer, and what it settles by is what became of it the first time */
export const unitNames = (id: string, provided: boolean): Names => (provided ? { idem: id, retry: id } : { retry: id, always: true });
/** what `keptAnswers` keeps an answer under (`namesOf`); `always`: not the answer of a message that was taken alone */
interface Names { idem?: string; retry?: string; always?: true }
/** The hash of what a message asks (item9-proof.md 3.11, 8), in every adapter: its sender, when the host is asked, its message and its values
 *  (`Runtime.asksOf`) */
export const contentOf = (rt: Runtime, port: string, by: Value[] | null, m: { msg: string; values: Value[] }): string => createHash("sha256").update(rt.asksOf(port, m.msg, m.values, by)).digest("base64");
/** The responses that the adapters in memory keep for the names of requests (`namesOf`), of each `place`: an instance's port, and the
 *  sender where the host is asked for it. A name is of one request in one conversation (`conv`): `was` is the response kept for it, or the
 *  409 of a name that another message or other content has (`h`: the hash of this one's, `contentOf`). Under a Message-Id alone only a 200 is kept: a message that was rejected or
 *  refused may only have come early, so it is delivered again when it is sent again. The last `KEPT` of a place stay, but with `keys`
 *  every one under an Idempotency-Key. Those of one `unit` go together, once `KEPT` came after them: so none of its messages is on record while another one's answer was dropped */
export function keptAnswers(keys: boolean) {
  type Kept = { h: string; status: number; body: string; unit: KeptUnit };
  const last = new Map<string, Map<string, Kept>>(), all = new Map<string, Map<string, Kept>>();
  const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("base64");
  return (place: string, names: Names, conv: string | null, h: string, unit: KeptUnit = { n: 0 }) => {
    const { idem, retry } = names, slot = retry === undefined ? null : hash([retry, conv]);
    const was = slot === null ? undefined : all.get(place)?.get(slot) ?? last.get(place)?.get(slot);
    return {
      was: was && was.h !== h ? { status: 409, body: JSON.stringify({ outcome: "rejected", code: "runtime.id_reuse", error: `${idem === undefined ? "Message-Id" : "Idempotency-Key"} names another request` }), other: true as const, headers: {} as Record<string, string> }
        : was && { status: was.status, body: was.body, headers: { "idempotent-replayed": "true" } as Record<string, string> },
      // only a step the runtime took is kept for a key. A refused step (a violation, runtime.reentrant_delivery included) and a deferred opening
      // changed nothing and recorded nothing, not even the message's id: like a thrown step, they are not kept, and the
      // sender's retry is delivered again
      keep(d: Delivery, status: number, body: string) {
        if (slot === null || d.outcome === "violation" || d.outcome === "deferred" || (idem === undefined && !names.always && status !== 200)) return;
        const free = keys && idem !== undefined, to = free ? all : last;
        let of = to.get(place);
        if (!of) to.set(place, of = new Map());
        const had = of.get(slot)?.unit ?? unit;
        if (!of.has(slot)) had.n++;
        of.set(slot, { h, status, body, unit: had });
        for (const [first, x] of of) { if (free || of.size - x.unit.n < KEPT) break; x.unit.n--; of.delete(first); }
      },
    };
  };
}
/** What the entry `run` gave, or what it took where it threw all the same (`despite`: `Runtime.takenDespite`, `unitDespite`): its step was committed, and what threw came after that. So the answer is the one of the message,
 *  or of the unit, and is kept: with another one the sender would send it again, and it would run twice. `tell` has the error */
export const answerOf = <T>(run: () => T, despite: (e: unknown) => T | undefined, tell: (e: unknown) => void): T => { try { return run(); } catch (e) { const took = despite(e); if (took === undefined) throw e; tell(e); return took; } };
/** the answers kept of one request: how many of them are kept still */
interface KeptUnit { n: number }

/** the answer to a unit with an id of another request, and the one to a unit with a message whose answer is kept no longer (`unitAnswered`) */
const UNIT_REUSE = { outcome: "rejected", code: "runtime.id_reuse", error: "the id names another request" };
const NOT_RUN = { outcome: "error", code: "runtime.recorded_not_run", error: "the id is on record, and no answer to this request is" };
const UNIT_NOT_RUN = { outcome: "error", code: "runtime.recorded_not_run", error: "a later message of the unit is on record, and one before it is not: it may have been taken before, with an answer that is kept no longer. Nothing was run" };
/** A unit as an adapter in memory has it once its checks are passed: its messages, each with the hash of what it asks (`contentOf`), and `by`, its caller where the host is asked for it */
export interface UnitAsked { entity: string; port: string; msgs: { msg: string; values: Value[]; id: string; content: string }[]; key?: string; by: Value[]; sender?: Value }
/** The deliveries as the answer to a unit has them, each given by `body`. Of a unit that was turned away nothing was kept of the messages before the one that turned it, and the answer has the outcome alone of each: so it is no
 *  longer than the unit, but for what it says of the last (durable-l0.md, L0-F27, "Its size") */
export const toldOf = <T>(ds: readonly Delivery[], turned: boolean, body: (d: Delivery, k: number) => T): (T | { outcome: Delivery["outcome"] })[] => ds.map((d, k) => (turned && k < ds.length - 1 ? { outcome: d.outcome } : body(d, k)));
/**
 * The answer of an adapter in memory to a unit (durable-l0.md, L0-F16). A message on record is answered from there, and the others run, in their order, as one unit (`Runtime.receiveUnit`, called by `run`): then each has
 * its answer on record, under its id. With each on record the answer is that of a retry. Nothing runs where an id names another request; nor, on a `provides` port, where a message with no record comes before one that has
 * one: a sender that keeps the order had that one taken before, with an answer that was dropped (`KEPT`), and it would run twice. (Of a client that puts a new one there nothing is known here: it gets the same answer.) A port that the component requires knows its copies by their ids (`Instance.seen`), and one
 * with a broker by the ledger. `met`: the deliveries that ran, for what the host is told of them
 */
export function unitAnswered(rt: Runtime, kept: ReturnType<typeof keptAnswers>, u: UnitAsked, broker: boolean, on: { body: (d: Delivery, msg: string) => unknown; status: (d: Delivery) => number; run: (rest: UnitMessage[]) => UnitAnswer }): { status: number; body: string | Record<string, unknown>; headers: Record<string, string>; met: Delivery[] } {
  const { provided } = rt.service.portByName.get(u.port)!, place = JSON.stringify([u.entity, u.port, ...u.by]), conv = rt.needsKey(u.port) ? u.key ?? null : null, unit: KeptUnit = { n: 0 };
  const its = u.msgs.map(({ msg, values, id: bare, content }) => {
    const id = u.by.length ? JSON.stringify([...u.by, bare]) : bare, { was, keep } = kept(place, unitNames(bare, provided), conv, content, unit);
    // (as for a message that comes alone: what a broker sends again, or another message with its id, goes to the step)
    const again = !!was && broker && rt.sentAgainNow(u.entity, u.port, { id, ...(u.key !== undefined ? { key: u.key } : {}), what: { msg, values } }, was.other);
    return { m: { msg, values, id }, was: again ? undefined : was, keep };
  });
  if (its.some((x) => x.was?.other)) return { status: 409, body: UNIT_REUSE, headers: {}, met: [] };
  const rest = its.filter((x) => !x.was);
  if (provided && !broker && rest.length && its.slice(its.indexOf(rest[0])).some((x) => x.was)) return { status: 500, body: UNIT_NOT_RUN, headers: {}, met: [] };
  const a = rest.length ? on.run(rest.map((x) => x.m)) : undefined, ran = [...a?.deliveries ?? []], bodies: string[] = [];
  for (const { m, was, keep } of its) {
    const d = was ? undefined : ran.shift();
    if (!was && !d) break; // (the unit ended before it)
    const text = was ? was.body : JSON.stringify(on.body(d!, m.msg));
    // (as `toldOf`, which has no message that is on record)
    bodies.push(a?.turned && d !== a.turned ? JSON.stringify({ outcome: d ? d.outcome : (JSON.parse(text) as { outcome: string }).outcome }) : text);
    if (d && a!.outcome === "taken" && !(broker && noStep(d))) keep(d, on.status(d), text);
    if (d && d === a!.turned) break; // (one after it may be on record: the message that turned the unit away is the last one that is told)
  }
  const late = a?.turned?.outcome === "deferred";
  return {
    status: a?.turned ? on.status(a.turned) : 200, met: a?.deliveries ?? [],
    // (a durable sender keeps a unit that is `deferred`, and reads that word, which no fencing header vouches for, at the top)
    body: `{"outcome":"${late ? "deferred" : a?.turned ? "refused" : "taken"}","deliveries":[${bodies.join()}]}`,
    headers: { ...(late ? { "retry-after": "1" } : {}), ...(a ? {} : { "idempotent-replayed": "true" }) },
  };
}
const REQUEST_HEADERS = "Content-Type, Idempotency-Key, Message-Id, Conversation-Key, Viz-Contract, Authorization";
const ANSWER_HEADERS = "Viz-Store, Viz-Generation, Idempotent-Replayed, Retry-After";

/** The refusal of a program whose requests are owed replies (decision Q5): their records would be lost with the process. And of one that appends to
 *  a log: an append is part of its step, and what `serveHttp` sends can fail after the step. */
export function refusePairs(service: unknown): void {
  const s = service as Pick<RService, "ports" | "broker">, log = logPort(s, false), p = s.ports.find(pairsReplies);
  if (log) throw new RuntimeError(`port '${log.name}' appends to a log ('log on ${log.name}'), in the step that sends the message: serveHttp has no log, and a message that it sends to a peer can be lost after the step. Runtime hands the message to the host, in process`, undefined, { code: "runtime.log_unsupported", values: { port: log.name } });
  if (p) throw new RuntimeError(`port '${p.name}' has request clauses: the record of each reply must outlive the process, and serveHttp keeps nothing on disk. Runtime runs them, in process`, undefined, { code: "runtime.rr_needs_durable", values: { port: p.name } });
}

/** The identity of the contract of a port (2.5): the SHA-256 of what a client of it relies on, in canonical JSON. Without the names of
 *  the contract and of its types, which are not on the wire, and without the sender, which is the service's. */
export function contractHash(p: Pick<RPort, "contract" | "from">): string {
  const type = (t: RType): unknown => {
    const { name: _name, ...rest } = t as unknown as { name?: string; zone?: { name: string } };
    return rest.zone ? { ...rest, zone: rest.zone.name } : rest;
  };
  const fields = (fs: readonly { name: string; type: RType }[]) => fs.map((f) => [f.name, type(f.type)]);
  const { name: _name, messages, key, reads, ...rest } = p.contract;
  const plain = (x: unknown): unknown => (x instanceof Map ? Object.fromEntries([...x].map(([k, v]) => [`:${k}`, plain(v)])) : x instanceof Set ? [...x].sort() : x);
  return sha256({
    ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, plain(v)])),
    messages: Object.fromEntries([...messages.values()].map((m) => [`:${m.name}`, fields(wireFields(p, m))])),
    ...(key ? { key: { type: type(key.type), fresh: key.fresh === true } } : {}),
    ...(reads ? { reads: Object.fromEntries(reads.map((r) => [`:${r.name}`, [fields(r.params), type(r.type)]])) } : {}),
  });
}

/** The origins allowed, checked: each is one that a browser may send */
function originsOf(cors: FrontendOptions["cors"]): Set<string> {
  if (!cors) return new Set();
  if (!Array.isArray(cors.origins)) throw new Error("cors.origins is a list of origins, such as \"https://shop.example\"");
  for (const o of cors.origins) {
    let is = "";
    try { const u = new URL(o); if (/^https?:$/.test(u.protocol)) is = u.origin; } catch { /* below */ }
    if (!is || is !== o) throw new Error(`cors.origins: ${JSON.stringify(o)} is not an origin as a browser writes it, such as "https://shop.example"${is ? ` (did you mean ${JSON.stringify(is)}?)` : ""}`);
  }
  if (cors.maxAge !== undefined && (!Number.isSafeInteger(cors.maxAge) || cors.maxAge < 0)) throw new Error(`cors.maxAge is a whole number of seconds, not ${String(cors.maxAge)}`);
  return new Set(cors.origins);
}

const clip = (s: string) => (s.length > 300 ? `${s.slice(0, 300)}…` : s);

/** what is read and dropped of a request after an answer that refuses it, at most: for how long, in ms, and how many bytes */
const DROPPED_FOR = 30_000, DROPPED = 64 * 1024 * 1024;
/** Sends `text`, the whole of the answer `res`. One that closes the connection (`connection: close`, of a body too large) ends our half
 *  of it once the answer is written, and the other once the request was read, and dropped, to its end: a connection closed with bytes
 *  still on their way is reset, and the client could lose the answer, which a sender would take for no answer and send again. The answers to
 *  requests that came before on the connection are written first, and the client can read them too. Then one that goes on for
 *  `DROPPED_FOR` is cut, and so is one that sends more than `DROPPED`, of which no more is read. A client cut so may lose this answer, and
 *  with it those before that it has not read: its connection is reset */
export function lastOf(req: http.IncomingMessage, res: http.ServerResponse, text: string | Buffer, headers: Record<string, string>): void {
  if (headers.connection !== "close" || req.complete) { res.end(text); return; }
  const socket = req.socket;
  let left = DROPPED, read = false, sent = false;
  const over = () => { if (sent && (read || left < 0)) socket.destroy(); };
  req.on("data", (c: Buffer) => { left -= c.length; if (left < 0) { req.pause(); over(); } });
  req.once("close", () => { read = true; over(); });
  // (called once the bytes are the connection's: until the answers before have ended, they wait in `res`)
  res.write(text, () => {
    if (socket.destroyed) return;
    const late = setTimeout(() => { socket.destroy(); }, DROPPED_FOR);
    socket.once("close", () => { clearTimeout(late); });
    socket.end(() => { sent = true; over(); });
  });
}
/** gives the host what the caller is not told of a request to `path`; a report never throws, and leaves no rejection behind */
export function reportTo(opts: FrontendOptions, e: unknown, path: string, where: { method: string; entity: string; port: string; event: string }): void {
  const say = (x: unknown): string => { try { return clip(String(describeThrown(x, undefined, true))); } catch { return "a value whose description throws"; } };
  const name = `viz runtime: ${where.method} ${clip(JSON.stringify(path))}`;
  try {
    const tell = opts.onRequestError;
    if (!tell) { line(() => `${name}: ${say(e)}`); return; }
    hear(tell.call(opts, e, where), (x) => { line(() => `${name}: onRequestError rejected with ${say(x)} on: ${say(e)}`); });
  } catch (x) { line(() => `${name}: onRequestError threw ${say(x)} on: ${say(e)}`); }
}
/** Runs what a request's listener does, and lets nothing thrown leave it, which would end the process */
export type Safe = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => void;
/** The one boundary of a request in every adapter: what no `try` further in caught is told to the host (`onRequestError`), and the request
 *  is answered 500 by `answer`, or 400 when the runtime calls it a bad message. With no answer given so, its connection is closed: the client then does not
 *  know what became of the request, which is so */
export function boundary(req: http.IncomingMessage, res: http.ServerResponse, opts: FrontendOptions, answer: (status: number, body: Record<string, unknown>) => void): Safe {
  return (f) => (...a) => {
    try { f(...a); } catch (e) {
      const bad = badMessage(e);
      try { answer(bad ? 400 : 500, bad ? { error: clip(describeThrown(e)) } : { outcome: "error", error: "the request failed" }); } catch { /* closed below */ }
      if (!res.writableEnded) req.socket.destroy();
      if (bad) return;
      const path = (req.url ?? "").split("?")[0], [entity = "", port = "", event = ""] = path.split("/").slice(2).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
      reportTo(opts, e, path, { method: req.method ?? "", entity, port, event });
    }
  };
}

/** The handler of `who`, an adapter, for such a program; null for any other, whose requests are answered as before. `serveDurable` gives
 *  each request its `Wire`. `safe`: the request's boundary, which the caller has around this handler too */
export function frontendOf(service: RService, opts: FrontendOptions, adapter: () => Adapter, who: "serveHttp" | "serveDurable"): ((req: http.IncomingMessage, res: http.ServerResponse, safe: Safe, wire?: Wire) => void) | null {
  if (opts.authenticate !== undefined && typeof opts.authenticate !== "function") throw new Error("authenticate is a function of the request that gives its sender, or null");
  if (!frontendPort(service) && !opts.authenticate && !opts.cors) return null;
  const origins = originsOf(opts.cors), maxAge = opts.cors?.maxAge;
  /** decided at the start: one taken away later is a 500, and not a port open to everyone */
  const asks = opts.authenticate !== undefined;
  const from = service.ports.find((p) => p.from);
  if (from && !opts.authenticate) throw new Error(`port '${from.name}' has senders ('from'): give ${who} the option authenticate, which says who sends each request`);
  /** what the checks 1, 3 and 4 interpret, and `viz openapi` prints (6.8) */
  const table = tableOf(service.ports, adapter().runtime.generated.component.per !== undefined, contractHash, service.broker);
  /** this run: what the versions of its instances are counted in */
  const store = randomUUID();
  const kept = keptAnswers(false);

  return (req, res, safe, wire) => {
    const { runtime, closed, maxBody, readBody, statusOf, keyTaken, violation, told, refused, within = (_errors, entry) => entry() } = adapter();
    const answer = (status: number, body: Record<string, unknown> | string, headers: Record<string, string> = {}): string => {
      if (wire) { wire.reply(status, body as Record<string, unknown>, headers); return ""; }
      const text = typeof body === "string" ? body : JSON.stringify(body);
      if (!res.headersSent) { res.writeHead(status, { "content-type": "application/json", ...headers, "content-length": Buffer.byteLength(text) }); lastOf(req, res, text, headers); }
      return text;
    };
    /** a refusal before the body is read: the server drops the body, and closes the connection of one that may pass the cap */
    const long = req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) > maxBody;
    const refuse = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) => { answer(status, body, long ? { ...headers, connection: "close" } : headers); };
    const origin = req.headers.origin, listed = origin !== undefined && origins.has(origin);
    res.setHeader("cache-control", "no-store");
    res.setHeader("vary", "Origin");
    if (listed) { res.setHeader("access-control-allow-origin", origin); res.setHeader("access-control-expose-headers", ANSWER_HEADERS); }

    // check 1: the path names a message that the component receives, or a read; and the method is its own
    const url = req.url ?? "", q = url.indexOf("?"), path = q < 0 ? url : url.slice(0, q);
    if (!TARGET.test(url)) { refuse(400, { error: "the target of the request has a character that is not visible ASCII: it is percent-encoded" }); return; }
    // (F9': and with `/~DeadLetter` after it, the report of a message that its broker ended)
    const m = /^\/v0\/([^/]+)\/([^/]+)\/([^/]+?)(?:\/([^/]+))?$/.exec(path);
    let after: string | undefined, entity = "", port = "", event = "";
    try { if (m) { [entity, port, event] = [m[1], m[2], m[3]].map(decodeURIComponent); after = m[4] && decodeURIComponent(m[4]); } } catch { refuse(400, { error: "the path is not percent-encoded UTF-8" }); return; }
    // a unit of messages
    const u = m ? null : UNIT_PATH.exec(path);
    try { if (u) [entity, port] = [u[1], u[2]].map(decodeURIComponent); } catch { refuse(400, { error: "the path is not percent-encoded UTF-8" }); return; }
    const p = service.portByName.get(port), its = table.get(port), read = its?.reads.get(event);
    const broker = its?.broker, ended = after !== undefined, places = !!broker && event === "~places" && !ended;
    // (a unit has no count of a broker's sends, which a port with `dead_letter` needs)
    if (!p || !its || !(u ? !broker?.letters : read ? !ended : places || (its.messages.has(event) && (!ended || (broker && after === "~DeadLetter"))))) { refuse(404, { error: `not found: POST /v0/{entity}/{port}/{message}, or GET /v0/{entity}/{port}/{read}?{parameters}, or a unit: POST /v0/{entity}/{port}` }); return; }
    const method = read || places ? "GET" : "POST", preflight = req.method === "OPTIONS" && origin !== undefined && req.headers["access-control-request-method"] !== undefined;
    if (req.method !== method && !preflight) { refuse(405, { error: `only ${method}` }, { allow: method }); return; }
    // (the store of `serveDurable` keeps no longer name: OI-30)
    if (wire && instanceTooLong(entity)) { refuse(400, { error: `the name of the instance is longer than ${MAX_INSTANCE_BYTES} bytes of UTF-8` }); return; }
    // check 2: a page of another origin causes nothing; the layer answers a preflight itself
    if (origin !== undefined && !listed && !(wire?.fenced && !preflight)) { refuse(403, { code: "runtime.origin_refused", error: "the page's origin is not one of cors.origins" }); return; }
    if (preflight) {
      res.writeHead(204, { ...(long ? { connection: "close" } : {}), "access-control-allow-methods": "GET, POST", "access-control-allow-headers": REQUEST_HEADERS, ...(maxAge !== undefined ? { "access-control-max-age": String(maxAge) } : {}) }).end();
      return;
    }

    const where = { method, entity, port, event };
    const report = (e: unknown) => { reportTo(opts, e, path, where); };
    const failed = (e: unknown, error: string, [status, headers]: [number, Record<string, string>] = [500, {}]) => { report(e); answer(status, { outcome: "error", error }, headers); };
    /** what the runtime threw: its breaches, unless `onBreach` had them, and each error that came with them (rule H);
     *  `cause`, whether the step's own error is one more than its breaches */
    const fault = (e: unknown, error: string, cause = true, [status, headers]: [number, Record<string, string>] = [500, {}]) => {
      tellAll(e, cause);
      answer(status, { outcome: "error", error }, headers);
    };
    const tellAll = (e: unknown, cause = true) => {
      // (a StepError that a function of the host let through is one error of the host)
      const breach = isA(e, StepError) && !ofHost(e) ? breachOf(e) : undefined, own = causeOf(e);
      if (breach && !told(breach)) report(new StepError(textsOf(breach) ?? []));
      for (const x of errorsOf(e)) if (cause || !breach || x !== own) report(x);
    };

    /** a refusal of the runtime that has an answer of its own (`serveDurable`): given, and what came with it told to the host */
    const refusal = (e: unknown): boolean => {
      const r = wire?.failed(e, entity);
      if (!r) return false;
      const over = r === "stopped";
      // (its own stop may come again with it, from the entry that met it)
      for (const [k, x] of errorsOf(e).entries()) if (k ? !(over && isA(x, RunStopped)) : !over && r.own) report(x);
      if (over) { req.socket.destroy(); return true; }
      answer(r.status, r.body, r.headers);
      return true;
    };

    readBody(req, read || places ? 0 : maxBody, safe, () => {
      if (read || places) answer(400, { error: "a read has no body" }, { connection: "close" });
      else answer(413, { error: `the body is larger than ${maxBody} bytes` }, { connection: "close" });
    }, (raw) => {
      // a run that stopped answers nothing; and check 7 (a), before the body is looked at
      if (wire && closed()) { req.socket.destroy(); return; }
      const peer = wire?.peer(raw);
      if (wire && !peer) return;
      const fenced = peer?.sender.from !== undefined;
      // check 3: the shape of the request, by the contract alone
      let send: Taken["send"], values: Value[] = [], msgs: Taken["msgs"] = [], contents: string[] = [];
      const header = (h: string) => (typeof req.headers[h] === "string" ? req.headers[h] as string : undefined);
      const key = header("conversation-key");
      let id: string | undefined, names: Names = {}, durable = false;
      try {
        if (read) values = argumentsOf(event, read.params, q < 0 ? "" : url.slice(q + 1));
        else if (!places) {
          const body = jsonOf(raw);
          const { id: mid, ...rest } = u ? {} : namesOf(req.headers, p.provided, !wire && runtime.comesOnce(port));
          id = mid;
          durable = !wire && !ended && id !== undefined && fromDurable(req.headers);
          if (!ended) names = durable ? unitNames(id!, p.provided) : rest;
          const named = id ?? rest.idem;
          if (broker && !u) send = sendOf(req.headers);
          if (broker?.letters && (id === undefined || (send!.delivery === undefined && !ended))) throw new Malformed(`port '${port}' has 'dead_letter': a delivery needs its id, in Message-Id, and the broker's count of its sends, in Delivery-Count`);
          if (send?.enqueued !== undefined && named === undefined) throw new Malformed("Enqueue-Id needs the message's id too");
          if (ended) {
            const why = header("reason") ?? "limit";
            if (id === undefined) throw new Malformed("the report of a message needs its id, in Message-Id");
            if (!REASONS.includes(why) || (why === "limit" && !broker!.letters)) throw new Malformed(`Reason is one of ${REASONS.filter((x) => x !== "limit" || broker!.letters).join(", ")}`);
          }
          if (u) msgs = unitOf(its, body);
          else {
            values = valuesOf(event, its.messages.get(event)!, body.value, body.rounded.own);
            msgs = [{ msg: event, values, ...(named !== undefined ? { id: named } : {}) }];
          }
          if (msgs.some((x) => x.id?.startsWith("\n"))) throw new Malformed("a message's id does not begin with a line feed");
          if (its.conversation === "message" && (key === undefined || !key.startsWith("#"))) throw new Malformed(`port '${port}' is keyed: the message needs its conversation's key in Conversation-Key, an opaque value such as "#a1"`);
          if (!wire && (u || names.retry !== undefined)) contents = msgs.map((x) => contentOf(runtime, port, null, x));
        }
      } catch (e) { if (!isA(e, Malformed) && !isA(e, BadMessage)) throw e; answer(400, { error: clip(e.message) }); return; }
      // check 4: the contract the client was made for
      const contract = header("viz-contract");
      if (contract !== undefined && contract !== its.hash) { answer(409, { outcome: "rejected", code: "runtime.contract_mismatch", error: `the client was made for another version of the contract of '${port}'` }); return; }

      /** a name with no instance whose key is another's (3.12): the answer, which tells nothing of the other */
      const other = (e: unknown): boolean => {
        if (!wire && runtime.recordedNotRun(e, entity)) { tellAll(e, false); answer(500, NOT_RUN); return true; }
        const a = keyTaken(e, entity); if (a) answer(409, a); return a !== undefined;
      };
      /** what a caller is told of a step (3.9, 3) */
      const bodyOf = (d: Delivery): Record<string, unknown> => ({ outcome: d.outcome, ...(d.reason ? { reason: d.reason } : {}), ...(d.code ? { code: d.code } : {}), ...(d.reason === "retention" ? { retry_in: d.retryIn } : {}), ...(d.violated ? { violated: d.violated } : {}), ...(d.violation ? { violation: violation(d.violation) } : {}) });
      /** a host that cannot say who a VIZ peer is: "not taken yet", so that the peer keeps its unit (3.11, 3) */
      const unsaid: [number, Record<string, string>] = fenced ? [503, { "retry-after": "1" }] : [500, {}];
      /** from here on one synchronous turn: check 6, and the instance */
      const run = (sender: Value | undefined) => {
        const errors: unknown[] = [];
        try { within(errors, () => { enter(sender); }); } finally { errors.forEach(report); }
      };
      const enter = (sender: Value | undefined) => {
        // check 6: `allow`, before any response kept, and before the instance
        const who = p.from ? { sender } : {}, on = wire ?? runtime;
        if (p.from) {
          let ev = event;
          try {
            // (F9': the free places are for a sender that may send one of the port's messages)
            const may = (m: string): boolean => { try { on.authorize(entity, port, m, sender); return true; } catch (e) { if (ownRefusal(e) && (e as RuntimeError).code === "runtime.sender_refused") return false; throw e; } };
            for (ev of places ? [[...its.messages.keys()].find(may) ?? [...its.messages.keys()][0]] : u ? new Set(msgs.map((x) => x.msg)) : [event]) on.authorize(entity, port, ev, sender);
          } catch (e) {
            if (refusal(e)) return;
            if (ownRefusal(e) && (e as RuntimeError).code === "runtime.sender_refused") { answer(403, { code: "runtime.sender_refused", error: `the sender may not use ${port}/${ev}` }); return; }
            fault(e, "the sender could not be established", false, unsaid);
            return;
          }
        }
        // check 6a, of a message and of a read: on a port keyed by the instance, a key given is the instance's own. The host is
        // asked for it here, and not before check 5
        if (key !== undefined) {
          let own: Value;
          try { own = on.ownConversation(entity, port); } catch (e) { if (refusal(e)) return; failed(e, "the instance's key could not be established"); return; }
          if (own !== null && key !== own) { answer(400, { error: `the conversation of '${port}' is the instance's: Conversation-Key is its key, or is not given` }); return; }
        }
        if (read || places) {
          let value: Value, version: number;
          try { if (places) { answer(200, { ...on.places(entity, port) }); return; } value = on.read(entity, port, event, values, who); version = on.version(entity); } catch (e) { if (!refusal(e) && !other(e)) failed(e, "the read failed"); return; }
          answer(200, { read: event, value, version }, wire ? {} : { "viz-store": store, "viz-generation": "1" });
          return;
        }
        const why = typeof req.headers.reason === "string" ? { reason: req.headers.reason as Reason } : {};
        /** (F9': a report that is none, or names a message otherwise than its delivery did) */
        const unfit = (e: unknown): boolean => { const c = causeOf(e); if (!broker || ofHost(e) || !badMessage(c)) return false; answer(400, { error: clip(describeThrown(c)) }); return true; };
        const told2 = (d: Delivery) => {
          if (d.breach?.length && !told(d.breach)) report(new StepError(d.breach));
          if (d.violation && !told(d.violation)) report(refused(d.violation));
        };
        if (wire) {
          try {
            wire.take({ entity, port, msgs, unit: u !== null, ...(key !== undefined ? { key } : {}), ...(asks ? { by: [sender!] as [Value] } : {}), from: !!p.from, provided: p.provided, sender: peer!.sender, body: bodyOf, met: told2, ...(send ? { send } : {}), ...(ended ? { report: why } : {}) });
          } catch (e) { if (!unfit(e) && !refusal(e)) fault(e, "the step failed"); }
          return;
        }
        // the response kept for the same request of the same sender: what `authenticate` gave, on a port without `from` too
        const by = asks ? [sender!] : [];
        if (u) {
          let a: ReturnType<typeof unitAnswered>;
          try {
            a = unitAnswered(runtime, kept, { entity, port, msgs: msgs.map((x, k) => ({ msg: x.msg, values: x.values, id: x.id!, content: contents[k] })), ...(key !== undefined ? { key } : {}), by }, !!broker,
              { body: bodyOf, status: statusOf, run: (rest) => answerOf(() => runtime.receiveUnit(entity, port, rest, { ...who, ...(key !== undefined ? { key } : {}) }), (e) => runtime.unitDespite(entity, e), tellAll) });
          } catch (e) { if (!unfit(e) && !other(e)) fault(e, "the step failed"); return; }
          a.met.forEach(told2);
          answer(a.status, a.body, a.headers);
          return;
        }
        const { was, keep } = kept(JSON.stringify([entity, port, ...by]), names, runtime.needsKey(port) ? key ?? null : null, contents[0] ?? "");
        const named = id === undefined ? undefined : asks ? JSON.stringify([...by, id]) : id;
        // (F9', 9.8: a redelivery of a broker, a message sent again after its end, or another one with its id, is no retry of the request, and goes to the step)
        if (was && !(send && named !== undefined && runtime.sentAgainNow(entity, port, { id: named, ...(key !== undefined ? { key } : {}), ...send, what: { msg: event, values } }, was.other))) { answer(durable && !was.other ? 200 : was.status, was.body, was.headers); return; }
        let d: Delivery;
        try {
          const of = { ...who, ...(named !== undefined ? { id: named } : {}), ...(key !== undefined ? { key } : {}), ...send };
          d = answerOf(() => (ended ? runtime.deadLetter(entity, port, event, values, { ...of, ...why } as Parameters<Runtime["deadLetter"]>[4]) : runtime.receive(entity, port, event, values, of)), (e) => runtime.takenDespite(entity, e), tellAll);
        } catch (e) {
          if (!unfit(e) && !other(e)) fault(e, "the step failed");
          return;
        }
        told2(d);
        const status = statusOf(d);
        const text = answer(durable && (status === 409 || status === 429) ? 200 : status, bodyOf(d), { ...(d.outcome === "deferred" ? { "retry-after": "1" } : {}), ...(d.replayed ? { "idempotent-replayed": "true" } : {}), ...placesHeader(d.places) });
        if (!(send && noStep(d))) keep(d, status, text);
      };
      // check 5: who sends; nothing of the runtime is entered while the host is asked, or once the adapter is closed
      if (!asks) { run(undefined); return; }
      const unknown = (e: unknown) => { failed(e, "the sender could not be established", unsaid); };
      /** `f`, unless the adapter was closed, or its run ended, while the host was asked */
      const still = (f: () => void) => { if (!closed()) f(); else if (wire) req.socket.destroy(); };
      const known = (sender: Value | undefined) => {
        if (sender === null) { answer(401, { code: "runtime.unauthenticated", error: "the request's sender is not authenticated" }, { "www-authenticate": "Bearer" }); return; }
        if (!p.from && typeof sender !== "string" && typeof sender !== "boolean" && !Number.isFinite(sender)) { unknown(new Error("authenticate gives a string, a number or a boolean, the same for each request of one caller, or null to refuse the request")); return; }
        run(sender);
      };
      let asked: Value | undefined | Promise<Value | undefined>;
      try { asked = opts.authenticate!({ method, path: url, headers: peer?.headers ?? req.headers, body: raw, entity, port, event, ...(peer?.store !== undefined ? { peer: peer.store } : {}) }); } catch (e) { unknown(e); return; }
      if (asked === null || typeof asked !== "object") { still(() => { known(asked as Value | undefined); }); return; }
      // (what `known` and `unknown` throw is the boundary's, as it is of a host that answers at once: an answer begun may have to be cut)
      let timer: ReturnType<typeof setTimeout>;
      const late = new Promise<never>((_r, no) => { timer = setTimeout(() => no(new Error(`authenticate gave no answer in ${AUTH_WAIT} ms`)), AUTH_WAIT); });
      Promise.race([asked, late]).finally(() => clearTimeout(timer)).then((s) => { still(() => { known(s); }); }, (e: unknown) => { still(() => { unknown(e); }); }).catch(safe((e: unknown) => { throw e; }));
    });
  };
}
