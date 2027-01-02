// The HTTP adapter of the runtime: every message, in both directions, is one POST.
//
//   POST {base}/v0/{entity}/{port}/{Msg}      body: a JSON object with one key per field of the message
//
// Incoming (the runtime's server). The message goes to the instance of {entity}. Headers:
//   Idempotency-Key  on a provides port: a second request with the same key for the same entity and port is not
//                    delivered again; the runtime answers with the response of the first one, and the header
//                    Idempotent-Replayed: true. A client that retries after a timeout therefore never makes the
//                    component handle its request twice.
//   Message-Id       on a requires port: the id of the reply; a second message with an id already received is a
//                    network copy, and is discarded (docs/spec.md, rule 3). On a provides port with `dedup`: a
//                    second message with an id already handled is answered with the replies recorded for it. On one with
//                    neither `dedup` nor a `dup` budget nor a broker, it does what Idempotency-Key does, if that is absent, for a
//                    message that was taken (200): one answered 409 or 429 is delivered again when it is sent again. The last
//                    1,024 of these responses are kept for each port of an instance. An empty one is none.
//                    (With both, they are equal: 400 otherwise.)
//   One name for two requests, of another message or content: the second gets 409 `runtime.id_reuse`, and is not delivered.
//   Conversation-Key on a keyed port: the key of the message's conversation (required, but not on a port keyed by the
//   instance, whose conversation is the entity's). On a requires port with
//                    `key exchange`: the exchange id the runtime gave the request; a reply with another one than
//                    the open exchange's is stale, and is discarded.
// On a port with `redeliver` (docs/design/f9-redelivery-proof.md, section 9) the client is the broker's adapter:
//   Delivery-Count   the broker's count of its sends of the message, from 1 (required with `dead_letter`, as Message-Id is)
//   Enqueue-Id       the broker's identity of this enqueue, required of a broker that has one
//   Delivery-Receipt the broker's receipt of this one delivery, which comes back with its answer
//   POST {base}/v0/{entity}/{port}/{Msg}/~DeadLetter  reports that the broker ended the message without an `Ack`: the headers and the body of
//                    the delivery, and Reason: limit (or none), expired, purged or rejected. 200 dead_letter, ended or ignored
//   GET {base}/v0/{entity}/{port}/~places             {"places", "at"}: how many messages the adapter may ask for. Every answer to it, and
//                    every message to the broker, has the header Places with the two
// Its `Ack` and `Nack` go out with Answers-Id, Answers-Delivery, Answers-Enqueue, Answers-Receipt and Answers-Stale. The broker answers 200, 200
// {"outcome": "unknown"} for a message that it does not have, or 410 for an answer that it refuses: the message is still there.
// For a `per` component, {entity} is the instance key ("#" is added in front unless it is there).
//   POST {base}/v0/{entity}/{port}   body: {"messages": [{"message", "id", "fields"}, ...]}
//                    a unit: the messages that one step of a peer sent on one queue, as `serveDurable` hands them (durable-l0.md, L0-F27). They are taken in
//                    their order as one step of the instance (`Runtime.receiveUnit`). 200 {"outcome": "taken", "deliveries"}, with the answer to each
//                    message, one that is rejected or refused too; or nothing of it is taken: 503 "deferred", or 500 "refused", with the outcome alone of each message
//                    before the one that turned it away. Of a unit that was taken each answer is kept under the id of its message (on a port with a broker, but for one that made no step).
//                    A unit with a message that is not on record before one that is: 500 `runtime.recorded_not_run`, on a provides port without a broker.
// A message of a durable runtime (`Viz-Store`, `Viz-Generation` and an id) is answered 200 with its outcome also where a client gets 409 or 429, and
// that answer is kept: such a sender settles by the body.
// Responses: 200 {"outcome": "received" | "discarded" | "replayed", "events", "sent"}; 409 {"outcome": "rejected",
// "state", "error"}: the message is outside the component's protocol in its state, or, with no "state", an instant, a
// date or a timeline value of it is outside its window, which "error" says; 429 {"outcome": "refused"}: an opening
// beyond the port's `max`; 503 {"outcome": "deferred"} with Retry-After: an opening while a port that the component
// provides has `max + 65` conversation entries (closed ones whose replies are still in flight), or, with "reason":
// "receipt", a peer's message on whose queue too many messages of the component are in flight (C4r), or whose step finds no room
// on a broker's queue while messages there are not settled (f9-redelivery-proof.md 9.4), not taken: the
// sender sends the same message again, before any later one of its conversation (durable-l0.md, 5.1, E2); 500
// {"outcome": "violation", "violation"}: the step broke a property or hit a runtime error and was
// refused, nothing changed (the id of the message is not recorded either, nor is the response kept for its
// Idempotency-Key: a retry is delivered again).
// The sender gets the violation's `kind`, `property`, `code` and `copy` (its own id) only: its message and values, which can come from
// the component's state, go to the runtime's `onViolation`; 400 for a message the port does not have, a value outside its type or a
// keyed port without Conversation-Key; 404 and 405 for other paths and methods; 500 {"outcome": "error", "error"} for
// a step that threw (what a function of the host or the store threw is told to the host: `error` says that the step failed), and for a delivery the runtime refused because a step of the same entity was going on (a host
// callback that delivered to it, `runtime.reentrant_delivery`): nothing changed and its Message-Id is not recorded,
// so a sender's retry (a 5xx is retried) is delivered once the step is done. Requests themselves never nest: a
// step runs synchronously, and the server takes the next request after it.
//
// Outgoing. Each message the component sends is POSTed to the peer of its port, `peers[port]`, with Message-Id and
// Idempotency-Key set to the message's id, so that the peer can drop the copies that retries make, and
// Conversation-Key set to its conversation's key (or exchange id) on a keyed port. The adapter goes on to the next message
// of a queue only once no try of this one can still be taken as new (L0-F19), its receiver keeping its id on record for as
// long as a request with it may come; until then it sends it again, after longer and
// longer waits. What an answer proves (`answerOf`):
//   - every try of it is over: a 2xx (its receiver has it, and drops a later copy by its id), or an answer that the
//     receiver gives from its record of the id (`Idempotent-Replayed: true`, or 500 `runtime.recorded_not_run`). The
//     message is settled;
//   - this try is not taken: a 307 or 308 (not followed) or any other 4xx, and a 500 `violation` or 503 `refused` of this
//     wire. If every try before had such an answer, or never left (no connection was made), nothing of the message is on
//     its way: a 409 `rejected` or 429 `refused` of this wire settles it, and another 4xx, a 307 or a 308,
//     which no later try would change (the 409 `runtime.instance_key_taken` too: no instance took it), settles it as lost,
//     told to `onLost` at once. 408, 425, 429 and the two 5xx may change: it is sent again, up to `attempts` times if the host sets it;
//   - nothing: another 3xx or 5xx, a time that ran out, a connection that broke, a 409 `unknown`. That try may still be taken, so
//     from then on only the first kind of answer ends it. The host is told after three tries, or at the first refusal, and
//     again at a slow pace, and may settle it (`settleMessage`) once it knows what became of it. A later message of the peer
//     that it sends only after it took this one ends it too, and so does the host's own `runtime.settle` (`needless`).
// The words of an answer are believed whoever gives them: whose they are nothing here can tell. The peer's URL is read at each
// try: a new one must be the same receiver's, with its record of ids. One to which no request can be sent (no http or https
// URL, a user or password in it, a port that `fetch` refuses) loses the message at once, unless a try may still be taken.
// A 503 `deferred` is not counted in `attempts`: the message is sent again when the peer asks
// (after 100 ms at least), for as long as it is deferred, and the host is told at the same pace. Closing the adapter ends every wait: the message is lost. One
// that a contract timeout of the component discarded is not sent again (E2). Until it settles, the
// message is in flight and counts toward the contract's `queue` (unless the peer sends a message that it could send
// only after taking it: the runtime then settles it first, L0-F1). The messages of one queue (a port, or a
// conversation on a keyed port) are POSTed one at a time, in the order the component sent them:
// the next one starts once the previous one settled, so retries never reorder a queue
// (L0-F2). A `key exchange` port is one queue, so an exchange waits for the messages of the one before it.
// With no URL for its port a message is never sent: it is settled at once, and told to `onLost`. It is a loss (`message_lost` past the
// port's `loss`), but for one that the answer to a request has: a client that gives no URL of its own reads there, in `events`, what the step of its
// request sent on that port, in that conversation (`inAnswer`, ./left.ts). The answer of a program with reads or senders, or with `authenticate`
// or `cors`, has no events, and a durable service of VIZ reads the outcome alone: there such a message is a loss as any other.
//
// A program with reads or senders, or a host that gives `authenticate` or `cors`, has its requests checked and answered by
// ./http-frontend.ts instead: GET for a read, and answers that say only what the caller may know.
//
// The durable mode (`serveDurable`, below) serves the same wire with the durable runtime; its differences are listed
// where it is defined.
import { subscribe } from "node:diagnostics_channel";
import { KeyObject, createHash, createPrivateKey, createPublicKey, randomBytes, sign as edSign, verify as edVerify } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { Value } from "../lang/typecheck.js";
import { DurableRuntime, IdReuse, OverCapacity, Quarantined, ReceivedBefore, RunStopped, StaleGeneration, StoreBreach, internalOf, ownStore, unreturned, type DurableOptions, type Answer, type Asked, type HandOff, type Peer, type ReportOptions, type UnitAnswer } from "./durable/index.js";
import { answersHeaders, isAbsent, noStep, placesHeader, sendOf, type Reason } from "./broker.js";
import { causeOf, errorsOf } from "./errors.js";
import { UNIT_PATH, answerOf as stepOf, boundary, contentOf, fromDurable, frontendOf, keptAnswers, lastOf, namesOf, refusePairs, reportTo, toldOf, unitAnswered, unitNames, type FrontendOptions, type Safe, type Taken } from "./http-frontend.js";
import { HookError, answeredBreach, badMessage, breachOf, calledSafely, giveNotice, hear, heldBy, isA, line, ofHost, optionsOver, ownError, ownRefusal, plain, textsOf, say, sayNotice, toStderr, unkeyed, ofSteps, refusing } from "./hooks.js";
import { BadMessage, Delivery, Generated, InstanceKeyTaken, OtherRules, Outbound, Runtime, Room, RuntimeOptions, Scheduled, StepError, Violation, checkModuleVersion, describeThrown, roomFor } from "./index.js";
import { handedOf, inAnswer, leftOf, offEarly, readBy, readThere, type Reader } from "./left.js";
import type { DurableHttp as StoreHttp, DurableHttpOptions as StoreHttpOptions } from "./http-store.js";
import { openFolder, type Ending } from "./store/folder.js";
import { MAX_INSTANCE_BYTES, instanceTooLong } from "./store/types.js";
export { contractHash, type AuthRequest, type FrontendOptions } from "./http-frontend.js";

export interface HttpOptions extends FrontendOptions {
  /** where to listen (default: port 0, any free port, on 127.0.0.1) */
  port?: number;
  host?: string;
  /** the base URL of the peer of each port, where the runtime POSTs what it sends there: read at each try. A new URL must be the
   *  same receiver's, with its record of ids: a try sent to the one before may still be taken there. A port with none: its client reads what the step of its request sent it in the
   *  answer, in `events`, and each other message of the port is lost (`message_lost`) */
  peers: Record<string, string>;
  /** the tries after which a message is given up, when none of them can still be taken: each was answered as not taken, or never
   *  left (default: none, it is sent until it is answered, or its peer's next message shows that it came). One with a try whose outcome is not known is sent on all the
   *  same: given up, it could arrive after a later one */
  attempts?: number;
  /** ms before the second try (default 200): each wait is twice the one before, up to 128 times this; also before a timer
   *  whose clock could not be read is tried again (`onError`), or whose step the host's own `fresh` had refused (`runtime.new_not_fresh`), and before a settlement that threw twice is (told on stderr) */
  retryDelay?: number;
  /** ms before a try with no answer is ended (default 10,000): its outcome is not known */
  timeout?: number;
  /** a message sent that is lost: refused by its receiver (a 4xx that is no answer of the protocol, a 307 or 308), given up
   *  after `attempts`, with no peer URL for its port (also where the answer to a request has it, and it is no loss), or one that cannot be used, settled as lost by `settleMessage`, or not settled at `close` (then a try
   *  of it may still arrive, as `why` says): called once it is settled, in a turn of the event loop after the call that sent it returns, so it may deliver to the same entity, and one
   *  that sends again what is lost again keeps no request and no timer waiting; `idle` and `settled` do not wait for it, and its error goes to stderr */
  onLost?: (m: Outbound, why: string) => void;
  /** an error of a timer or timeout that the adapter fired (default: written to stderr); the process goes on. A clock that
   *  cannot be read (it throws, gives no whole ms, or went back at the firing) is one: the timer is kept, and tried again
   *  after `retryDelay`, until it can be. Also, when the runtime has no `onBreach`, the breaches such a timer found, as a
   *  `StepError` without a `cause` (PO11), and when it has no `onViolation`, a step of such a timer that was refused, as
   *  a `RefusedStep` (of one that is made again, for a value of `fresh`, the first and every 32nd after it). And what the runtime's `schedule` or `unschedule` throws at a step that the host takes itself on `runtime`, with the
   *  timer it was called with, in a turn of the event loop after the step (at a request, `onRequestError` has it): a host that takes
   *  a step here again, while its `schedule` is down, keeps no request and no timer waiting. `close` resolves after the reports of what
   *  was met before it */
  onError?: (e: Error, t: Scheduled) => void;
  /** the largest request body taken, in bytes (default `MAX_BODY`, 1 MiB): a larger one is answered 413 and not
   *  buffered */
  maxBody?: number;
}

export interface HttpRuntime {
  runtime: Runtime;
  /** the server, listening: an error of it from then on is the host's (with no `error` listener, Node throws it) */
  server: http.Server;
  /** the base URL the server listens on */
  url: string;
  /** resolves when every message sent so far has settled, and `onLost` was called for each one lost (and `onError` for what `schedule` threw at a step
   *  that the host took itself), those that these calls sent included: what a fallback delivers has been taken then. A promise that they return is not waited for */
  idle(): Promise<void>;
  /** resolves when the message `id` has settled (at once if the adapter does not hold it; one that waits behind another of its queue once the queue comes to it), and every copy of it a `dedup`
   *  replay sent with the same id (F1), and `onLost` was called for each one lost: an `onLost` that asks the same request again at every loss keeps it waiting */
  settled(id: string): Promise<void>;
  /** the operator's word on the message `id`, the one of its queue being sent, whose outcome the adapter cannot learn: its
   *  receiver took it, or nothing of it is taken nor will be (`"lost"`). The adapter cannot check it. It ends the tries,
   *  goes on with the queue, and is told to `onNotice` with its reason. Resolves once it is settled, and `onLost` called if it is lost. Rejects when `id` is not being sent */
  settleMessage(id: string, as: "taken" | "lost", reason: string): Promise<void>;
  /** stops the server, the timers and the waits for a next try, and makes no try more. A try in flight goes on to its answer, or
   *  to its `timeout`. This resolves once every message is settled, and `onLost` called for each one lost (one whose settlement throws still, a `retention` that cannot be read say, stays in flight, and is told on stderr), those that waited
   *  behind such a try included, and those that `onLost` itself sent meanwhile (so one that always sends again keeps it from resolving, as
   *  an `onError` does that always takes a step whose `schedule` throws): a host
   *  may exit then. A promise that `onLost` returns is not waited for */
  close(): Promise<void>;
}

/** what the host's onBreach (a list of breaches) or onViolation (a violation) was called with: a timer's step, which has no
 *  caller, tells the adapter's own way what neither was, whether the host has the hook or not when the step returns */
class Told {
  private readonly given = new WeakSet<object>();
  /** `guard` makes each call of a hook, `call`, and says what an error of it does (by default it is the caller's) */
  constructor(private readonly guard: (hook: string, args: unknown[], call: () => void) => void = (_hook, _args, call) => { call(); }) {}
  /** (of a unit: what each of its steps told) */
  has(x: object): boolean { const its = ofSteps.get(x); return this.given.has(x) || (!!its?.length && its.every((y) => this.given.has(y))); }
  /** the hook `tell` of `host` (none: none), called as its method, and noted */
  by<A extends object, R extends unknown[]>(host: object, tell: ((entity: string, x: A, ...rest: R) => void) | undefined): ((entity: string, x: A, ...rest: R) => void) | undefined {
    return tell && ((entity, x, ...rest) => { this.given.add(x); this.guard(Array.isArray(x) ? "onBreach" : "onViolation", [entity, x, ...rest], () => { tell.call(host, entity, x, ...rest); }); });
  }
}

/** without `authenticate` and `cors`: a step refused for an error that an external of the host let through goes to `onRequestError`, unless `onViolation` was called with it */
const tellRefused = (opts: Parameters<typeof reportTo>[0], told: Told, d: Delivery, path: string, where: Parameters<typeof reportTo>[3]): void => {
  if (d.violation && refusing.has(d.violation) && !told.has(d.violation)) reportTo(opts, new RefusedStep(d.violation), path, where);
};

/** what an adapter writes of `err` to standard error: a StepError gives its breaches `unkeyed`, and then its cause, if it has one */
const written = (err: unknown, room?: Room): string => {
  const breach = isA(err, StepError) ? textsOf(breachOf(err)) : undefined, cause = breach && heldBy(err, "cause");
  if (!breach || (cause !== undefined && !breach.length)) return say(err, room);
  return `${say(new StepError(breach.map(unkeyed)), room)}${cause === undefined ? "" : `, and the step threw ${say(cause, room)}`}`;
};
const aTurn = () => new Promise<void>((r) => { setImmediate(r); });
/** The calls of the host that come after a step, each in a turn of the event loop of its own (`setImmediate`): one that takes a step there
 *  may meet the same again, and in microtasks no timer and no request would run between. An adapter's `idle` and `close` wait for those yet to be made (`over`) */
class Apart {
  private n = 0;
  /** whether one is yet to be made */
  get left(): boolean { return this.n > 0; }
  /** `f` in its turn (one that has begun is not waited for: it may itself await `idle`) */
  soon(f: () => void): void { this.n++; setImmediate(() => { this.n--; f(); }); }
  async over(): Promise<void> { while (this.n) await aTurn(); }
}

/**
 * A hook of the host is told of a step, or is to arm a timer of one: what it throws changes nothing of the step, whose delivery is the
 * answer. `guarded` makes the call, `within` an entry that the adapter makes, whose hooks' errors go to `errors`: the adapter gives
 * them to `onRequestError` for a request, to `onError` for a timer. With no such entry (at a step the host takes itself on `runtime`,
 * or in an entry of the adapter's own, a wake or a settlement, which `during` names), an error of `schedule` or `unschedule` is given to
 * the host's `onError` (`opts`) with the timer it was called with, once the entry has returned, since a hook of a step may not call the
 * runtime, and in a turn of the event loop of its own (`apart`); that of another hook, and each for a host with no `onError`, is written to standard error. An error that is the runtime's own (`own`) is thrown on
 */
function hookGuard(opts: { onError?: (error: Error, timer: Scheduled) => void }, apart: Apart, own: (e: unknown) => boolean = () => false) {
  let met: unknown[] | undefined, at = "";
  const as = <T>(errors: unknown[] | undefined, where: string, entry: () => T): T => { const was = met, wasAt = at; met = errors; at = where; try { return entry(); } finally { met = was; at = wasAt; } };
  return {
    guarded: (hook: string, args: unknown[], call: () => void, then?: string): void => {
      try { call(); } catch (e) {
        if (own(e)) throw e;
        const err = new HookError(hook, args, e, then);
        if (met) met.push(err);
        else if ((hook === "schedule" || hook === "unschedule") && heldBy(opts, "onError")) apart.soon(() => { reportOf(opts, args[0] as Scheduled, err); });
        else line(() => `viz runtime: ${at}${say(err)}`);
      }
    },
    within: <T>(errors: unknown[], entry: () => T): T => as(errors, "", entry),
    during: (where: string, entry: () => void): void => { as(undefined, `${where}: `, entry); },
  };
}

/**
 * PO11: what the step of a timer that an adapter fires has to report, `e`, to the host's onError, or to standard error. The
 * one report of both adapters: it never throws, and leaves no rejection behind. An onError that cannot be read (a getter that
 * throws), that throws, or that returns a promise that rejects, is written to standard error with what it was to be given (each
 * `written`: it may throw what it was given), and not called again for it. `room`: what the texts of the errors reported
 * together may take (rule H). `comes`: the timer is fired again whatever `e` is, for an error of the runtime itself came with it, or it is the refusal of a value of `fresh`, so it is counted as such an error is
 */
function reportOf(opts: { onError?: (error: Error, timer: Scheduled) => void }, t: Scheduled, e: unknown, room = roomFor(), comes = false): void {
  if ((comes || ownError(e)) && !tellsCut(opts, t, e)) return;
  const err = isA(e, Error) ? e : new Error(plain(`the step threw ${say(e, room)}`));
  const where = `viz runtime: ${"timer" in t ? `timer '${t.timer}'` : `timeout of '${t.port}'`} of '${t.entity}'`;
  try {
    const tell = opts.onError;
    if (!tell) { line(() => `${where}: ${written(err, room)}`); return; }
    hear(tell.call(opts, err, t), (h) => { line(() => `${where}: onError rejected with ${written(h, room)} on: ${written(err, room)}`); });
  } catch (h) { line(() => `${where}: onError threw ${written(h, room)} on: ${written(err, room)}`); }
}

/** counts the error `e` in `its`, by its text (by a hash of a long one, which is not kept), and says whether it is told: the first of each, and then every 32nd. (Errors whose text is another each time are told each time, and no more of them are kept than this) */
function tellsNth(its: Map<string, number>, e: unknown): boolean {
  const text = plain(say(e)), key = text.length > 64 ? createHash("sha256").update(text).digest("base64") : text, n = (its.get(key) ?? 0) + 1;
  if (n === 1 && its.size >= TELL_EVERY) its.clear();
  its.set(key, n);
  return n % TELL_EVERY === 1;
}
/** by the options of an adapter: how often each error of the runtime itself (`ownError`), known by its text, cut each timer that is due still. It is fired again each time, and the host is told of the first of each, and then of every 32nd, as of a settlement */
const cutsOf = new WeakMap<object, Map<string, { generation: number; n: Map<string, number> }>>();
function tellsCut(opts: object, t: Scheduled, e: unknown): boolean {
  let of = cutsOf.get(opts);
  if (!of) cutsOf.set(opts, of = new Map());
  const name = scheduledName(t), was = of.get(name), its = was?.generation === t.generation ? was.n : new Map<string, number>();
  of.set(name, { generation: t.generation, n: its });
  return tellsNth(its, e);
}
/** `t` had its step, or is dropped */
const cutsEnd = (opts: object, t: Scheduled): void => { cutsOf.get(opts)?.delete(scheduledName(t)); };
/** whether the step of a timer or timeout was refused because the host's `fresh` gave a value that the instance has (NV, docs/design/item5-proof.md, 4.3). It has no sender to make it again, as a
 *  message has, and the next value may be a new one: the adapter fires it again after `retryDelay`, with its generation, and tells of it as of a step that an error of the runtime cut */
const notFresh = (d: Delivery | undefined): boolean => d?.outcome === "violation" && d.violation?.code === "runtime.new_not_fresh";

const PATH = /^\/v0\/([^/]+)\/([^/]+)\/([^/]+)$/;
/** F9': the report of a message that its broker ended without an `Ack`, and the free places of a broker's port, at the path of a message */
const REPORT = /^\/v0\/([^/]+)\/([^/]+)\/([^/]+)\/~DeadLetter$/, PLACES = "~places";
const fromBroker = (service: { broker?: Record<string, { redeliver?: boolean }> }, port: string): boolean => !!service.broker && Object.hasOwn(service.broker, port) && !!service.broker[port].redeliver;

/** the largest request body either adapter takes by default, in bytes (1 MiB; the option `maxBody` of each adapter
 *  sets another): a larger one is answered 413 and not buffered */
export const MAX_BODY = 1 << 20;

/** the cap of an adapter's request bodies: its option `maxBody`, a positive whole number of bytes, or `MAX_BODY` */
function bodyCap(maxBody: number | undefined): number {
  if (maxBody === undefined) return MAX_BODY;
  if (!Number.isSafeInteger(maxBody) || maxBody < 1) throw new Error(`maxBody is a positive whole number of bytes, not ${String(maxBody)}`);
  return maxBody;
}

/**
 * The body of a request, read for both adapters: `body` with its bytes once it has ended, or `tooLarge` as soon as
 * the bytes received pass `cap`. Past the cap nothing more is kept: the rest of the body
 * is drained (read and dropped), so that the answer reaches the sender, and `body` is never called.
 */
function readBody(req: http.IncomingMessage, cap: number, safe: Safe, tooLarge: () => void, body: (raw: Buffer) => void): void {
  const chunks: Buffer[] = [];
  let size = 0, over = false;
  const refuse = () => { over = true; chunks.length = 0; tooLarge(); };
  req.on("data", safe((c: Buffer) => {
    if (over) return;
    size += c.length;
    if (size > cap) { refuse(); return; }
    chunks.push(c);
  }));
  req.on("end", safe(() => { if (!over) body(Buffer.concat(chunks)); }));
}

/** the longest wait of setTimeout, which fires at once when given more: the wait for a timer's deadline is taken in parts, and
 *  the pauses and timeouts of the options are cut to it (about 24 days) */
const MAX_WAIT = 2 ** 31 - 1;
/** a timer the adapter holds. Each reading of the clock puts its deadline at an instant of the process's monotonic clock: `due` is
 *  the least of these still to come, `past` the last `due` that came with the timer not due by the clock (the arming, before any).
 *  `left` is how far away the last reading put the deadline, and `still` the first reading that found the clock where the one
 *  before had, of those that go on so to the last (`Infinity`: the last found it moved) */
interface Armed { past: number; due: number; still: number; left: number }
const armedNow = (): Armed => ({ past: performance.now(), due: Infinity, still: Infinity, left: Infinity });
/**
 * How long the callback of the timer `a` waits, whose deadline is `left` ms away by the reading of the clock just made. A
 * callback that finds its deadline to come may be early by setTimeout's rounding, the end of one part of a long wait, or right
 * about a clock that was, or is, low or high: they look the same, so no reading is trusted with a wait it alone asks for. The
 * wait is `left` at most, and ends at `a.due`, or once as long again has gone by as since `a.past`, if that is sooner (`pause` at
 * the least). So, from the instant the clock reads right, a timer due is late by `pause` at most, or by as long as the readings
 * before were wrong and a pause; and each wait doubles the time since `a.past`, which bounds their number (docs/spec.md, "The
 * HTTP adapter fires timers"). A clock that stands has its readings spread in the same way, however near the deadline it stands
 */
function partOf(a: Armed, left: number, pause: number): number {
  const now = performance.now();
  a.still = left !== a.left ? Infinity : Math.min(a.still, now);
  a.left = left;
  if (a.due <= now) { a.past = a.due; a.due = Infinity; }
  a.due = Math.min(a.due, now + left);
  const part = Math.min(a.due - now, now - a.past);
  return Math.max(0, Math.min(MAX_WAIT, Math.max(now - a.still, Math.min(left, Math.max(pause, part)))));
}

/** The pauses of an adapter between its tries: each resolves after its time, or at once when the adapter closes (`cut`), so
 *  that none stays armed */
class Pauses {
  private held = new Set<{ h: ReturnType<typeof setTimeout>; go: () => void }>();
  private ended = false;
  /** `free`: they do not keep the process alive */
  constructor(private readonly free = false) {}
  /** one longer than setTimeout's longest is taken in parts; one between the tries of `of` ends with it */
  async of(ms: number, of?: Pick<HandOff, "ended">): Promise<void> {
    let over = false, cut = () => {};
    if (of) of.ended = () => { over = true; cut(); };
    for (let left = ms; !this.ended && !over; left -= MAX_WAIT) {
      await new Promise<void>((go) => {
        const p = { h: setTimeout(() => { this.held.delete(p); go(); }, Math.min(MAX_WAIT, left)), go };
        if (this.free) p.h.unref();
        this.held.add(p);
        cut = () => { clearTimeout(p.h); this.held.delete(p); go(); };
      });
      if (left <= MAX_WAIT) break;
    }
    if (of) of.ended = undefined;
  }
  cut(): void {
    this.ended = true;
    for (const p of this.held) { clearTimeout(p.h); p.go(); }
    this.held.clear();
  }
}

/** whether an answer is a deferral in the words of this wire: a 503 whose body says so. It proves that the receiver did not
 *  take the message and recorded nothing of it, as no other 5xx does */
function isDeferral(status: number, body: string | undefined): boolean {
  if (status !== 503 || !body) return false;
  try { return (JSON.parse(body) as { outcome?: unknown }).outcome === "deferred"; } catch { return false; }
}

/** whether an answer is a refusal in the words of `serveHttp`: a 500 that says that the step of a message was refused, so that nothing changed (a message alone, "violation"; of a unit of several, "refused", with that message the last
 *  of `deliveries`). A step that threw is another 500, `error`, a word that any server may say of anything */
function isRefusal(status: number, body: string | undefined, several: boolean): boolean {
  if (status !== 500 || !body) return false;
  try {
    const { outcome, deliveries } = JSON.parse(body) as { outcome?: unknown; deliveries?: { outcome?: unknown }[] };
    return several ? outcome === "refused" && deliveries!.at(-1)!.outcome === "violation" : outcome === "violation";
  } catch { return false; }
}

/** whether a status is a redirect that does not say whether the receiver took the request: a 307 and a 308 ask for the same one
 *  elsewhere; a 303, 301 or 302 may be how it answers one that it took */
const vagueRedirect = (status: number): boolean => status >= 300 && status < 400 && status !== 307 && status !== 308;

/** What an answer to a try of `serveHttp` proves of its message (see the header). `every`: no try of it can be taken any more;
 *  `turned`: this try is not taken, by the receiver's protocol; `never`: nor would a later one be; `later`: a later one may be;
 *  `nothing`: this try may still be taken. Whose answer it is, the words of its body say */
function answerOf(status: number, body: string, replayed: boolean): "every" | "turned" | "never" | "later" | "nothing" {
  let said: { outcome?: unknown; code?: unknown } = {};
  try { said = (JSON.parse(body) as typeof said | null) ?? {}; } catch { /* not of this wire */ }
  const { outcome, code } = said;
  if (status >= 200 && status < 300 || replayed && (outcome === "rejected" || outcome === "refused") || code === RECORDED_NOT_RUN) return "every";
  if (status >= 500) return outcome === "violation" || outcome === "refused" ? "later" : "nothing";
  if (outcome === "unknown") return "nothing";
  // (one with a code is not the protocol's word on the message: it names a contract of another version, say, or a name whose key
  // is another instance's, which made no instance: nothing took it, item9-proof.md 3.12)
  if (code === undefined && (status === 409 && outcome === "rejected" || status === 429 && outcome === "refused")) return "turned";
  if (vagueRedirect(status)) return "nothing";
  return status === 408 || status === 425 || status === 429 ? "later" : "never";
}

/** the errors of connections that were never made: `fetch` tells each on this channel, before a request is written to one. The
 *  channel is of the undici inside Node. If a Node does not tell them there, a
 *  try that made no connection counts as one that may be taken: no message is lost by it, but `attempts` ends none of a peer
 *  that is down, which wait for it or for the operator. test/http-sender.ts fails on such a Node */
const unmade = new WeakSet<object>();
subscribe("undici:client:connectError", (m) => { const { error } = m as { error?: unknown }; if (error !== null && typeof error === "object") unmade.add(error); });

/** `fetch`, that rejects where a host's own one throws: `answerTo` would else leave its `ended` with nobody to handle it */
async function asked(req: Request): Promise<Response> { return fetch(req); }
/** the answer to `req`, with its body, or the reason for which `cut` ended the wait. It does not rest on `fetch` for that end: a
 *  `Request` follows the signal it is given through a reference that a collection may clear, and `fetch` then hears of no abort.
 *  So the caller keeps `req` until then (`turn.req`), which ends the request itself and closes its connection, and what a `fetch`
 *  that was left says later is dropped */
function answerTo(req: Request, cut: AbortSignal): Promise<{ res: Response; text: string }> {
  const ended = new Promise<never>((_ok, no) => { cut.addEventListener("abort", () => { no(cut.reason as Error); }, { once: true }); });
  return Promise.race([asked(req).then(async (res) => ({ res, text: await res.text() })), ended]);
}
/** whether `fetch` failed before a byte of the request left, for certain: its connection was never made (no address found, none
 *  that answers, no TLS), as it says itself. A try that `timeout` ends while it connects is not known to be one */
const neverLeft = (e: unknown): boolean => unmade.has(heldBy(e, "cause") as object);
/** whether `fetch` refused the port of the URL (it has a list of those that are other protocols'), before it connected */
const badPort = (e: unknown): boolean => heldBy(heldBy(e, "cause"), "message") === "bad port";
/** why `fetch` failed, in the words of its cause, if it has any ("fetch failed" alone says nothing) */
function failureOf(e: unknown): string {
  const message = say(e), cause = heldBy(e, "cause"), of = [heldBy(cause, "message"), heldBy(cause, "code")].find((x) => typeof x === "string" && x.trim());
  return of === undefined ? message : `${message} (${(of as string).trim().slice(0, 200)})`;
}
/** why no request can be sent to a peer's URL, whatever its peer is; the URL is not told: it may hold a password */
function unfitUrl(base: string): string | undefined {
  let u: URL;
  try { u = new URL(base); } catch { return "it is no URL"; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "it does not begin with http:// or https://";
  return u.username || u.password ? "it has a user or a password" : undefined;
}

/** what holds of a timer that the host's `schedule` threw at */
const UNARMED = ": it is due in the runtime and may be armed by nobody, and the instance's next step asks for it again";
/** the same in the durable mode */
const UNARMED_KEPT = ": it is due in the runtime and may be armed by nobody, and the next restart asks for it again";
/** how many times `serveHttp` doubles the wait between two tries, at most */
const LONGER = 7;
/** the tries after which it tells the host that a message is not settled, and how many more before it says so again */
const TELL_AFTER = 3, TELL_EVERY = 32;

/** the least pause (ms) before a deferred message is sent again: a receiver that asks for none (`Retry-After: 0`) would
 *  else be sent the same message without a stop */
const MIN_PAUSE = 100;
/** 11.5: the ms a deferral asks for, `MIN_PAUSE` at least: the body's `retry_in` (ms), else `Retry-After` (whole
 *  seconds, or an HTTP date), else (neither, or one in no such form, "1.5" say) the host's `retryDelay` */
function waitAsked(body: string | undefined, retryAfter: string | undefined, retryDelay: number): number {
  let ms: number | undefined;
  try {
    const b = body ? JSON.parse(body) as { retry_in?: unknown } : undefined;
    if (b && typeof b === "object" && typeof b.retry_in === "number" && Number.isFinite(b.retry_in) && b.retry_in >= 0) ms = b.retry_in;
  } catch { /* not JSON: no retry_in */ }
  if (ms === undefined && retryAfter !== undefined) {
    const v = retryAfter.trim();
    if (/^\d+$/.test(v)) ms = Number(v) * 1000;
    else { const t = httpDate(v); if (t !== undefined) ms = Math.max(0, t - Date.now()); }
  }
  return ms === undefined ? retryDelay : Math.max(MIN_PAUSE, ms);
}

export async function serveHttp(generated: Generated, rt: Omit<RuntimeOptions, "output">, opts: HttpOptions): Promise<HttpRuntime> {
  checkModuleVersion(generated);
  refusePairs(generated.service);
  rt = calledSafely(rt);
  opts = calledSafely(opts);
  const attempts = opts.attempts ?? Infinity, retryDelay = opts.retryDelay ?? 200, timeout = opts.timeout ?? 10_000, maxBody = bodyCap(opts.maxBody);
  const notice = (text: string) => { sayNotice(rt, text); };
  /** the messages being sent, by id: `word`, what the operator said of one, `cut`, which ends its try, and `req`, its request; `ended` ends its wait */
  const turns = new Map<string, { word?: { as: "taken" | "lost"; why: string }; cut: AbortController; req?: Request; ended?: () => void }>();
  /** the sends not yet settled, by message id: several when a `dedup` replay sent copies with the id (F1) */
  const pending = new Map<string, Promise<void>[]>();
  /** L0-F2: per queue (entity, port, conversation key on a keyed port) whose message is being sent, the starts of
   *  the messages waiting after it, in order */
  const queues = new Map<string, (() => void)[]>();
  /** those whose settlement threw, by message id, with when it is made again */
  const unmadeSettles = new Map<string, string>();
  /** the messages not yet settled, by id (a replay's copy: by its `ref`), those that wait behind another included. `left`: the runtime
   *  told that it took this one off (./left.ts): "settled", since the host said so itself; "shown", for what the peer or a contract timeout
   *  did. It counts for nothing while `back`: the last state put in place has it in flight again. `look`, once it is being sent: looks
   *  whether it needs no try more, and ends its wait, or its try, then */
  type Flight = { readonly entity: string; readonly id: string; left?: "shown" | "settled"; back?: boolean; look?: () => void; /** a try of it may have reached its peer: one was begun, and was not one that made no connection */ begun?: boolean; /** the answer to the message of its step has it, for the peer to read */ answered?: boolean };
  const flights = new Map<string, Flight>();
  /** those that are `back`, by entity (none: no entry) */
  const again = new Map<string, Set<Flight>>();
  const notAgain = (f: Flight) => { f.back = false; const those = again.get(f.entity); if (those?.delete(f) && !those.size) again.delete(f.entity); };
  /** the ports with `key exchange`, whose messages carry an exchange's id and are one queue */
  const oneQueue = new Set<string>();
  /** the queue `q` is done with its message: the next one starts, or the queue is idle */
  const advance = (q: string) => {
    const w = queues.get(q);
    const next = w?.shift();
    if (next) next(); else queues.delete(q);
  };
  let runtime: Runtime;
  const pauses = new Pauses(true);
  /** whether a contract timeout of the component may discard `o` */
  const lapses = (o: Outbound) => !!runtime.service.portByName.get(o.port)!.contract.timeouts?.size;
  /** whether the host itself settled it, and no state put in place since has it in flight again */
  const settledBy = (f: Flight) => f.left === "settled" && !f.back;
  /** whether `o` needs no try more, though no answer said so: the runtime took it off (`left`). That it is not in flight says
   *  less: the host may have taken its instance out, and nobody said what became of it, so it is sent on. On a port with a contract
   *  timeout, that may have discarded it: by E2 it may then arrive at any time, or never. On another port, but for the host, only a later message
   *  of the peer settles it (L0-F1), one that the peer sends only after it took this one: it has the id on
   *  record, so each other try is a copy (durable-l0.md, L0-F19). `open`: a try of it may be that one. If none may, the peer
   *  broke its contract, and the message is sent on; so is a replay's copy, of which no message of the peer tells. What the host
   *  itself settled is sent no more, on any port, whatever became of its tries: it is the operator's word (`settleMessage`) */
  const needless = (o: Outbound, f: Flight, open: boolean) => settledBy(f) || (f.left && !f.back && (lapses(o) || (open && o.ref === undefined)));

  /** sends `o`, settles it, and lets its queue `q` go on right after (so that, with no peer URL, the next message of it
   *  starts inside the same call) */
  const send = async (o: Outbound, q: string, flight: Flight) => {
    let why = `no try is made (attempts: ${attempts})`;
    const fields = runtime.service.portByName.get(o.port)!.contract.messages.get(o.msg)!.fields;
    const body = JSON.stringify(Object.fromEntries(fields.map((f, k) => [f.name, o.values[k]])));
    // `open`: a try has no answer that proves it not taken, and may still be; `tries` so far, and `failed`, those that were not deferred
    // `known`: what became of it, where it is given up
    let known = true, absent = false, end: "taken" | "lost" | "gone" = "lost", wait: number | undefined, open = false, tries = 0, failed = 0, told = 0, refused = false, unread = false, homeless: boolean | undefined, flying = false, cutting: ReturnType<typeof setTimeout> | undefined;
    const turn = { cut: new AbortController() } as { word?: { as: "taken" | "lost"; why: string }; cut: AbortController; req?: Request; ended?: () => void };
    turns.set(o.id, turn);
    const own = o.ref ?? o.id;
    flight.look = () => {
      if (!needless(o, flight, open || flying)) return;
      turn.ended?.();
      // a try with no answer yet can bring nothing more, since its peer has the message: it is ended, after `retryDelay`. (Not at once:
      // a peer may send its reply and then answer, and a cut then would cost the connection each time, and stop what the peer
      // still does with the request.) One of a message that a contract timeout may have discarded goes on to its end. One of a message
      // that the host settled is ended now, as by `settleMessage`
      if (settledBy(flight)) turn.cut.abort();
      else if (flying && !lapses(o)) cutting ??= setTimeout(() => turn.cut.abort(), Math.min(Math.max(1, retryDelay), MAX_WAIT)).unref();
    };
    // after close, no request is started (a first try or a retry): the message is lost, settled and reported
    while (open || failed < attempts) {
      if (wait !== undefined && !turn.word) await pauses.of(wait, turn);
      if (turn.word) break;
      if (needless(o, flight, open)) { end = "gone"; break; }
      wait = Math.max(1, retryDelay) * 2 ** Math.min(failed, LONGER);
      // `over`: no later try would do better, as far as this one tells
      let base: string | undefined, over = false, deferred = false;
      // the host's peers, read at each try: the peer may have moved. One that cannot be read (a getter that throws) is a try that failed
      unread = false;
      try { base = peerUrl(opts.peers, o.port); } catch (e) { unread = true; why = `the peer URL of port '${o.port}' cannot be read: ${say(e)}`; }
      const unfit = base === undefined ? undefined : unfitUrl(base);
      homeless = base === undefined && !unread;
      if (base === undefined) { if (!unread) { over = true; why = `no peer URL for port '${o.port}'`; } }
      else if (unfit) { over = true; why = `the peer URL of port '${o.port}' cannot be used: ${unfit}`; }
      else {
        turn.cut = new AbortController();
        // a request that cannot be built (a key that no header can carry) is built by no later try either. The turn alone keeps it
        // (`answerTo`): a variable of this function would too, or not, as the engine has compiled the function or not
        try {
          turn.req = new Request(`${base.replace(/\/$/, "")}/v0/${encodeURIComponent(o.entity)}/${encodeURIComponent(o.port)}/${encodeURIComponent(o.msg)}`, {
            method: "POST",
            headers: { "content-type": "application/json", "message-id": o.id, "idempotency-key": o.id, ...(o.key !== undefined && o.key !== null ? { "conversation-key": String(o.key) } : {}), ...answersHeaders(o, (id) => (opts.authenticate ? JSON.parse(id) as string[] : [id]).at(-1)!) },
            body,
            // (the answer to another request is no answer to this one)
            redirect: "manual",
            signal: turn.cut.signal,
          });
        } catch (e) { over = true; why = say(e); }
      }
      // (the host's code ran while `peers` was read: the operator's word may have come there, or its `settle`)
      if (turn.word) break;
      if (settledBy(flight)) { end = "gone"; break; }
      if (over && !open) break;
      if (closed) { known = !open; why = `the HTTP adapter is closed${open ? " (a try of the message had no answer: it may have been taken, or be taken yet)" : ""}`; break; }
      if (turn.req) {
        const had = flight.begun;
        const late = setTimeout(() => turn.cut.abort(new DOMException("the try had no answer in time", "TimeoutError")), Math.min(timeout, MAX_WAIT));
        late.unref();
        try {
          flying = flight.begun = true;
          const { res, text } = await answerTo(turn.req, turn.cut.signal);
          // a message that its receiver defers is no try that failed: it is sent again, with its id, when the receiver asks,
          // for as long as it is deferred, and those behind it on its queue wait. Given up here, it would be a message that
          // the receiver may still count on (E2): the next one could imply a receipt that did not happen (durable-l0.md, 5.1)
          if (isDeferral(res.status, text)) { wait = waitAsked(text, res.headers.get("retry-after") ?? undefined, retryDelay); deferred = true; why = "HTTP 503, deferred"; }
          else {
            // (F9', 9.2: a broker that has the message and refuses this answer to its delivery took none of its tries, nor will it)
            if (res.status === 410 && o.answers) { why = "the broker has the message, and does not take this answer to its delivery (410)"; break; }
            const proves = answerOf(res.status, text, res.headers.get("idempotent-replayed") === "true");
            if (proves === "every" || (proves === "turned" && !open)) { end = "taken"; absent = !!o.answers && isAbsent(res.status, text); break; }
            const code = codeIn(text);
            why = `HTTP ${res.status}${code === KEY_TAKEN ? ` ${KEY_TAKEN}: the receiver has an instance with the key of '${o.entity}' under another name` : typeof code === "string" ? ` ${code.slice(0, 100)}` : ""}`;
            if (proves === "never" && !open) break;
            over = proves === "never";
            open ||= proves === "nothing";
          }
        } catch (e) {
          // (the operator's word, or the time, ended the try)
          if (turn.word) break;
          if (badPort(e)) { over = true; why = `the peer URL of port '${o.port}' cannot be used: fetch connects to no such port`; if (!open) break; }
          else {
            if (neverLeft(e)) flight.begun = had; else open = true;
            why = failureOf(e);
          }
        } finally {
          flying = false;
          turn.req = undefined;
          clearTimeout(late); clearTimeout(cutting); cutting = undefined;
        }
      }
      tries++;
      if (!deferred) failed++;
      if (needless(o, flight, open)) { wait = undefined; continue; }
      if (closed || (!open && failed >= attempts)) continue;
      if ((over && !refused) || tries === TELL_AFTER || (told && tries - told >= TELL_EVERY)) {
        told = tries;
        refused ||= over;
        notice(`message '${o.id}' (${o.msg} of '${o.entity}' to port '${o.port}') is not settled after ${tries} ${tries === 1 ? "try" : "tries"}: ${why}. ${open ? "A try of it may still be taken, so it" : "It"} is sent again ${deferred ? "when its receiver asks" : `after longer and longer waits, up to ${Math.max(1, retryDelay) * 2 ** LONGER} ms`}, and those behind it on its queue wait; once it is known what became of it, settleMessage ends this`);
      }
    }
    // (with no try, `attempts` 0, nothing has asked yet whether the port has a URL)
    if (homeless === undefined && flight.answered) try { homeless = peerUrl(opts.peers, o.port) === undefined; } catch { homeless = false; }
    // (the host settled it after an answer that ends it had come, and before this: it knows, and is told nothing)
    if (end === "lost" && !turn.word && settledBy(flight)) end = "gone";
    turns.delete(o.id);
    flight.look = undefined;
    flights.delete(own);
    notAgain(flight);
    // (an answer that came with the word goes before it)
    if (turn.word && end === "lost") ({ as: end, why } = turn.word);
    if (end === "gone") { advance(q); return; }
    // settled at once (with no peer URL, inside the runtime's `output`, where `settle` is taken: the slot of the queue
    // is free when the step's call returns); a loss is reported after, on its own (`lost`)
    try {
      for (let cuts = 1; ; cuts++) {
        try {
          // (PO11: what it found has no caller to hear of it)
          // (with no URL its peer reads it in the answer, and whether it did nobody says)
          const { breach } = runtime.settle(o.entity, o.port, own, absent || (homeless && flight.answered && end === "lost" && !turn.word) ? "unknown" : end, known || !!turn.word || end !== "lost");
          tellFound(o.entity, breach);
          break;
        } catch (e) {
          // an error of the runtime itself took nothing of it, a full stack say: inside `output` it is deeper than the step's own entry, which found its room. Nobody else says it
          // again: once more, with a stack of its own, and then (a getter of the host's `retention` that throws each time) after `retryDelay`, as a timer, until it is taken or the adapter
          // closes. Any other error came once it was settled, of a hook say. It is told where one of `onLost` is, not at every pause: `onError` is given the timer that its error is of
          // (the runtime may give it with the breaches it found, as the cause; a getter of the host may throw a StepError of its own)
          const cut = [e, causeOf(e)].some((x) => runtime.cutByClock(o.entity, x));
          const ends = !cut || (closed && cuts > 1);
          // (the host may settle it itself meanwhile, in its `console.error` too: it knows then, and is told nothing)
          flight.left = undefined;
          flights.set(own, flight);
          unmadeSettles.set(o.id, cuts === 1 ? "in the next turn of the event loop" : `every ${pause} ms`);
          if (ends || cuts % TELL_EVERY === 2) line(() => `viz runtime: the settlement of message '${o.id}' threw ${written(e)}${!cut ? "" : closed ? ": it stays in flight, since the adapter is closed" : `: it is tried again every ${pause} ms`}`);
          if (!ends) await (cuts === 1 ? aTurn() : pauses.of(pause));
          unmadeSettles.delete(o.id);
          flights.delete(own);
          // (it did not, where a state that it put back since has it in flight: read before that is forgotten)
          const its = settledBy(flight);
          notAgain(flight);
          if (its) return;
          if (ends) break;
        }
      }
    } finally { advance(q); }
    if (end === "lost") lost(o, why);
  };
  // onLost is called in a turn of the event loop of its own (`Apart`: with no peer URL, one that steps the instance again is told
  // of the next loss): after the call whose step sent the message has returned (with no peer
  // URL, `send` runs inside the runtime's `output`, where a delivery to the same entity is refused), and outside
  // `send`. `idle`, `settled` and `settleMessage` resolve once it has been called, and wait for nothing of it (an onLost that awaits them
  // does not wait for itself). A throw, or a promise it returns that rejects, goes to stderr and leaves no rejection behind. A fallback onLost
  // delivers is checked against the instance as it is then (its protocol, and the conversation on a keyed port), which
  // a delivery the host made in between may have moved on.
  const apart = new Apart();
  /** how many losses are yet to be told, by message id */
  const untold = new Map<string, number>();
  const lossTold = async (id: string) => { while (untold.has(id)) await aTurn(); };
  const lost = (o: Outbound, why: string) => {
    untold.set(o.id, (untold.get(o.id) ?? 0) + 1);
    apart.soon(() => {
      const n = untold.get(o.id)! - 1;
      if (n) untold.set(o.id, n); else untold.delete(o.id);
      try {
        hear(opts.onLost?.(o, why), (h) => { line(() => `viz runtime: onLost rejected with ${say(h)} for message '${o.id}'`); });
      } catch (h) { line(() => `viz runtime: onLost threw ${say(h)} for message '${o.id}'`); }
    });
  };

  // with time (F5), unless the caller schedules them: each timer and timeout fires when the runtime's clock reaches
  // its deadline, through setTimeout (a stale one, cancelled or restarted since, is discarded by its generation)
  // One handle per entity and timer (or timeout): a new generation replaces the old handle, and a timer no longer
  // armed is cleared. setTimeout waits at most 2^31 - 1 ms, so a longer wait is taken in steps.
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** the wait before a clock that could not be read, or was low, is read again: 1 ms at the least, setTimeout's shortest */
  const pause = Math.min(MAX_WAIT, Math.max(1, retryDelay));
  let closed = false;
  // the host's clock as the runtime reads it: a reading that is no whole ms is an error too, in the runtime's words
  const clock = () => {
    const read = rt.clock, now = read ? read.call(rt) : Date.now();
    if (!Number.isInteger(now)) throw new Error(`the runtime's clock gave ${now}, not whole ms`);
    return now;
  };
  const { guarded, within } = hookGuard(opts, apart);
  const told = new Told(guarded);
  /** what a settlement found, for a host with no `onBreach` */
  const tellFound = (entity: string, breach: string[] | undefined) => { if (breach?.length && !told.has(breach)) breachToStderr(entity, breach); };
  const nameOf = scheduledName;
  const arm = (t: Scheduled) => {
    // after close, no timer is armed: a step run then (an onLost queued before close, an in-process delivery) leaves
    // its timers to the host
    if (closed) return;
    unarm(t);
    // the wait is read first (the host's clock may close the adapter). A clock that cannot be read cuts nothing of the
    // step, which is taken: the error is reported once the step has returned, in a turn of its own as that of `schedule` is
    // (`hookGuard`), whatever arms or drops the timer meanwhile, and the clock is read again after a pause
    const a = armedNow();
    let wait = pause;
    try { wait = partOf(a, t.at - clock(), pause); } catch (e) { if (!closed) apart.soon(() => { reportOf(opts, t, e); }); }
    hold(t, wait, a);
  };
  /** the one handle of `t`, whose callback comes after `wait` ms (none after close, nor once a step that the host took
   *  meanwhile has armed the timer anew) */
  const hold = (t: Scheduled, wait: number, a: Armed) => {
    const name = nameOf(t);
    if (closed || timers.has(name)) return;
    const h = setTimeout(() => {
      timers.delete(name);
      // the clock could not be read: the timer, not fired, is tried again after `retryDelay`, as a message is, so a clock
      // that never can be is reported once in each pause for each timer.
      // Held first, then reported: onError may close the adapter, or take a step that arms the timer anew or drops it
      const later = (e: unknown) => { if (closed) return; hold(t, pause, a); reportOf(opts, t, e); };
      let now: number;
      try { now = clock(); } catch (e) { later(e); return; }
      if (closed) return;
      if (t.at - now > 0) { hold(t, partOf(a, t.at - now, pause), a); return; }
      // PO11: this timer's own report goes to the host: its breaches to the runtime's onBreach (which the runtime
      // already called) or else to onError or stderr; its error, in every case, to onError or stderr
      const report = (e: unknown) => { reportOf(opts, t, e); };
      // (an error of the clock, as this step read it, or of the runtime itself before it was done, cut the step: it was not taken, and the timer is still due)
      const tell = (e: unknown) => { (runtime.cutByClock(t.entity, e) ? later : report)(e); };
      const errors: unknown[] = [];
      try {
        const d = within(errors, () => ("timer" in t ? runtime.fire(t.entity, t.timer, t.generation, t.key) : runtime.timeout(t.entity, t.port, t.msg, t.generation, t.key)));
        // (held first, then reported, as in `later`)
        const again = notFresh(d);
        if (again) hold(t, pause, a); else cutsEnd(opts, t);
        if (d.breach?.length && !told.has(d.breach)) report(new StepError(d.breach));
        // a refused step has no caller to answer: without onViolation, the host learns of it here
        if (d.outcome === "violation" && d.violation && !told.has(d.violation)) reportOf(opts, t, new RefusedStep(d.violation), undefined, again);
      } catch (e) {
        // (one that is itself what cut the step is of a getter of the host, and its breaches are not the step's)
        if (isA(e, StepError) && !runtime.cutByClock(t.entity, e)) {
          const breach = breachOf(e);
          if (breach && !told.has(breach)) report(new StepError(textsOf(breach) ?? []));
          tell(causeOf(e));
        } else tell(e);
      }
      for (const e of errors) report(e);
    }, wait);
    timers.set(name, h);
  };
  const unarm = (t: Scheduled) => {
    const h = timers.get(nameOf(t));
    if (h) { clearTimeout(h); timers.delete(nameOf(t)); }
  };
  // (before the options, which read it: whatever reads all of them early finds no frontend yet, and no error)
  let front: ReturnType<typeof frontendOf> = null;
  /** the hook `name` of the host. One that throws as it is read (a getter) is one that throws as it is called: the host is told what it threw, and of what, as of any other, and the step, which is taken by then, has its answer */
  const hookOf = <K extends "onOccurrences" | "onBreach" | "onViolation" | "onBroken" | "onNotice">(name: K): RuntimeOptions[K] => { try { return rt[name]; } catch (e) { return () => { throw e; }; } };
  const given = optionsOver(rt, {
    // the host's hooks where it has them, and the adapter's own timers where it has none; its clock, as the timers read it
    clock,
    // (a timer that the host's own `schedule` threw at may be armed by nobody: the runtime asks again at the instance's next step)
    schedule: (t: Scheduled) => { guarded("schedule", [t], () => { try { const arms = rt.schedule; if (arms) arms.call(rt, t); else arm(t); } catch (e) { runtime.unarmed(t); throw e; } }, UNARMED); },
    unschedule: (t: Scheduled) => { guarded("unschedule", [t], () => { cutsEnd(opts, t); const drops = rt.unschedule; if (drops) drops.call(rt, t); else unarm(t); }); },
    get onOccurrences() { const tell = hookOf("onOccurrences"); return tell && ((entity: string, ids: (string | null)[]) => { guarded("onOccurrences", [entity, ids], () => { tell.call(rt, entity, ids); }); }); },
    get onBreach() { return told.by(rt, hookOf("onBreach")); },
    get onViolation() { return told.by(rt, hookOf("onViolation")); },
    get hidesInferred() { return front !== null; },
    get onBroken() { const tell = hookOf("onBroken"); return tell && ((entity: string, v: Violation, d: Delivery) => { guarded("onBroken", [entity, v, d], () => { tell.call(rt, entity, v, d); }); }); },
    get onNotice() { const tell = hookOf("onNotice"); return (text: string) => { if (tell) tell.call(rt, text); else line(() => `viz runtime: ${text}`); }; },
    output: (o: Outbound) => {
      // L0-F2: one message at a time per queue. A message whose queue is idle starts at once (with no peer URL it
      // settles inside this call, as before); a later one starts once the earlier one has settled. A queue is the
      // model's: an entity's port, and on a keyed port one conversation. The exchanges of a `key exchange` port are one
      // queue, as in the durable runtime (`queueOf`): the peer may have one state for them all, and rejects the first
      // message of one that comes before the last of the one before it
      const q = JSON.stringify([o.entity, o.port, oneQueue.has(o.port) ? null : o.key ?? null]);
      // (`answered`: the request that the step is of waits for its answer now. Where the host closed the adapter within the step, it gets none)
      const waiting = queues.get(q), flight: Flight = { entity: o.entity, id: o.ref ?? o.id, answered: inAnswer.has(o) && !closed, left: offEarly.has(o) ? "settled" : undefined };
      flights.set(flight.id, flight);
      let run: Promise<void>;
      if (!waiting) {
        queues.set(q, []);
        run = send(o, q, flight);
      } else {
        let start!: () => void;
        const turn = new Promise<void>((r) => { start = r; });
        waiting.push(start);
        run = turn.then(() => send(o, q, flight));
      }
      const sends = pending.get(o.id) ?? [];
      const p: Promise<void> = run.finally(() => {
        sends.splice(sends.indexOf(p), 1);
        if (!sends.length && pending.get(o.id) === sends) pending.delete(o.id);
      });
      sends.push(p);
      pending.set(o.id, sends);
    },
  });
  // a message taken off, whether another waits behind it or not, is looked at once the step that did it is over
  const lookAt = (flight: Flight) => {
    if (flight.look) queueMicrotask(() => { flight.look?.(); });
  };
  // (a message whose turn has not come waits behind another of its queue, and one of which no try made a connection waits for the next: nobody has it)
  handedOf.set(given, (entity, id) => { const flight = flights.get(id); return flight?.entity !== entity || flight.begun === true; });
  leftOf.set(given, {
    off(entity, ids, settled) {
      for (const id of ids) {
        const flight = flights.get(id);
        if (flight?.entity !== entity) continue;
        // (the last reason counts: one that a state put in place took back is over once the message is taken off again)
        if (settled) flight.left = "settled"; else if (flight.back || !flight.left) flight.left = "shown";
        notAgain(flight);
        lookAt(flight);
      }
    },
    put(entity, ids) {
      for (const flight of again.get(entity) ?? []) if (!ids.has(flight.id)) { notAgain(flight); lookAt(flight); }
      for (const id of ids) {
        const flight = flights.get(id);
        if (flight?.entity !== entity || !flight.left) continue;
        flight.back = true;
        const those = again.get(entity);
        if (those) those.add(flight); else again.set(entity, new Set([flight]));
      }
    },
  });
  runtime = new Runtime(generated, given);

  for (const p of runtime.service.ports) if (p.contract.exchange) oneQueue.add(p.name);
  front = frontendOf(runtime.service, opts, () => ({ runtime, closed: () => closed, maxBody, readBody, statusOf, keyTaken: (e, x) => (keyTaken(e, runtime, x) ? KEY_TAKEN_ANSWER : undefined), violation: peerViolation, told: (x) => told.has(x), refused: (v) => new RefusedStep(v), within }), "serveHttp");
  /** the responses kept for the names of requests, per entity and port */
  const kept = keptAnswers(true);

  const server = http.createServer((req, res) => {
    const safe = boundary(req, res, opts, (status, body) => { if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body)); });
    safe(() => { serve(req, res, safe); })();
  });
  const serve = (req: http.IncomingMessage, res: http.ServerResponse, safe: Safe): void => {
    if (front) { front(req, res, safe); return; }
    const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      res.writeHead(status, { "content-type": "application/json", ...headers, "content-length": Buffer.byteLength(text) });
      lastOf(req, res, text, headers);
      return text;
    };
    const path = (req.url ?? "").split("?")[0], report = REPORT.exec(path), single = report ?? PATH.exec(path), m = single ?? UNIT_PATH.exec(path);
    if (!m) { reply(404, NOT_FOUND); return; }
    if (m[3] === PLACES && req.method === "GET") {
      let entity = "", port = "";
      try { [entity, port] = [m[1], m[2]].map(decodeURIComponent); } catch { reply(400, { error: "bad path" }); return; }
      try { reply(200, runtime.places(entity, port)); } catch (e) {
        if (keyTaken(e, runtime, entity)) { reply(409, KEY_TAKEN_ANSWER); return; }
        const its = badMessage(e) || ownRefusal(e);
        reply(400, { error: its ? describeThrown(e) : READ_FAILED });
        if (!its) reportTo(opts, e, path, { method: "GET", entity, port, event: PLACES });
      }
      return;
    }
    if (req.method !== "POST") { reply(405, { error: "only POST" }, { allow: "POST" }); return; }
    readBody(req, maxBody, safe, () => { reply(413, { error: `the body is larger than ${maxBody} bytes` }, { connection: "close" }); }, (raw) => {
      let entity: string, port: string, msg = "";
      try { [entity, port] = [m[1], m[2]].map(decodeURIComponent); if (single) msg = decodeURIComponent(m[3]); } catch { reply(400, { error: "bad path" }); return; }
      const p = runtime.service.portByName.get(port);
      if (!p) { reply(400, { error: `no port '${port}'` }); return; }
      if (!single && runtime.service.broker?.[port]?.deadLetter !== undefined) { reply(404, noUnits(port)); return; }
      const ckey = req.headers["conversation-key"];
      let names: ReturnType<typeof namesOf>, send: ReturnType<typeof sendOf> = {};
      const broker = fromBroker(runtime.service, port);
      try { names = single ? namesOf(req.headers, p.provided, runtime.comesOnce(port)) : {}; if (broker && single) send = sendOf(req.headers); } catch (e) { reply(400, { error: describeThrown(e) }); return; }
      const { id: mid } = names, durable = !report && mid !== undefined && fromDurable(req.headers), by = report ? {} : durable ? unitNames(mid, p.provided) : names;
      let values: Value[] = [], content = "", msgs: { msg: string; values: Value[]; id: string; content: string }[] = [];
      try {
        const text = raw.toString("utf8"), body = (text.trim() ? JSON.parse(text) : {}) as unknown, hash = (x: { msg: string; values: Value[] }) => contentOf(runtime, port, null, x);
        if (single) {
          values = fieldsOf(p, port, msg, body);
          if (names.retry !== undefined || durable) content = hash({ msg, values });
        } else msgs = messagesOf(p, port, body).map((x) => ({ ...x, content: hash(x) }));
      } catch (e) {
        const its = wordOfBody(e);
        reply(400, { error: its ?? BODY_FAILED });
        if (its === undefined) reportTo(opts, e, path, { method: "POST", entity, port, event: msg });
        return;
      }
      const errors: unknown[] = [], tellErrors = () => { for (const e of errors) reportTo(opts, e, (req.url ?? "").split("?")[0], { method: "POST", entity, port, event: msg }); };
      // (a durable sender reads the outcome alone)
      const reader: Reader | undefined = fromDurable(req.headers) ? undefined : {};
      /** the answer to an entry that threw `e` */
      const threw = (e: unknown): void => {
        tellErrors();
        // PO11: a step that threw after it found breaches comes as a StepError; the response is its cause's, with
        // the same `breach` field as a delivery's
        if (keyTaken(e, runtime, entity)) { reply(409, KEY_TAKEN_ANSWER); return; }
        const cause = causeOf(e);
        const mine = !ofHost(e), breach = mine && isA(e, StepError) ? { breach: answeredBreach(textsOf(breachOf(e))) } : {};
        if (mine && badMessage(cause)) { reply(400, { error: describeThrown(cause), ...breach }); return; }
        // (a VIZ sender takes the code for an outcome that nobody can tell, and does not send the message again)
        if (runtime.recordedNotRun(e, entity)) {
          reply(500, { outcome: "error", code: RECORDED_NOT_RUN, error: describeThrown(cause), ...breach });
          if (!hookOf("onBreach")) reportTo(opts, cause, path, { method: "POST", entity, port, event: msg });
          return;
        }
        const its = mine && ownRefusal(cause);
        reply(500, { outcome: "error", error: its ? describeThrown(cause) : STEP_FAILED, ...breach });
        if (!its) reportTo(opts, cause, path, { method: "POST", entity, port, event: msg });
      };
      if (!single) {
        const key = typeof ckey === "string" ? { key: ckey } : {};
        let a: ReturnType<typeof unitAnswered>;
        try {
          a = unitAnswered(runtime, kept, { entity, port, msgs, ...key, by: [] }, broker,
            { body: (d, of) => deliveryBody(d, port, of), status: statusOf, run: (rest) => stepOf(() => within(errors, () => runtime.receiveUnit(entity, port, rest, readBy(reader, { ...key }))), (e) => runtime.unitDespite(entity, e), (e) => { errors.push(...errorsOf(e)); }) });
        } catch (e) { threw(e); return; }
        tellErrors();
        for (const d of a.met) tellRefused(opts, told, d, path, { method: "POST", entity, port, event: msg });
        reply(a.status, a.body, a.headers);
        return;
      }
      // (a port whose conversation is not the caller's to name reads no Conversation-Key: it does not make a retry another request; a report is never answered from here)
      const { was, keep } = kept(JSON.stringify([entity, port]), by, runtime.needsKey(port) && typeof ckey === "string" ? ckey : null, content);
      // (F9', 9.8: a redelivery of a broker, a message sent again after its end, or another one with its id, is no retry of the request, and goes to the step)
      if (was && !(broker && mid !== undefined && runtime.sentAgainNow(entity, port, { id: mid, ...(typeof ckey === "string" ? { key: ckey } : {}), ...send, what: { msg, values } }, was.other))) { reply(durable && !was.other ? 200 : was.status, was.body, was.headers); return; }
      let d: Delivery;
      try {
        const of = { ...(mid !== undefined ? { id: mid } : {}), ...(typeof ckey === "string" ? { key: ckey } : {}), ...send };
        d = stepOf(() => within(errors, () => (report ? runtime.deadLetter(entity, port, msg, values, { ...of, ...reasonOf(req.headers) } as ReportNamed) : runtime.receive(entity, port, msg, values, readBy(reader, of)))), (e) => runtime.takenDespite(entity, e), (e) => { errors.push(...errorsOf(e)); });
      } catch (e) { threw(e); return; }
      tellErrors();
      tellRefused(opts, told, d, path, { method: "POST", entity, port, event: msg });
      const status = statusOf(d);
      const body = deliveryBody(d, port, msg);
      const text = reply(durable && (status === 409 || status === 429) ? 200 : status, body, { ...(d.outcome === "deferred" ? { "retry-after": "1" } : {}), ...(d.replayed ? { "idempotent-replayed": "true" } : {}), ...placesHeader(d.places) });
      if (!(broker && noStep(d))) keep(d, status, text);
    });
  };

  // a server that cannot listen (its port taken, say) is refused, with nothing left: it holds no socket, and no timer is armed
  // before it listens. Its later errors are the host's, on `server`, and are not caught here
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const addr = server.address() as { port: number; address: string };
  const idle = async () => { while (pending.size || apart.left) await (pending.size ? Promise.allSettled([...pending.values()].flat()) : apart.over()); };
  return {
    runtime,
    server,
    url: `http://${opts.host ?? "127.0.0.1"}:${addr.port}`,
    idle,
    async settled(id) { await Promise.all(pending.get(id) ?? []); await lossTold(id); },
    async settleMessage(id, as, reason) {
      if (as !== "taken" && as !== "lost") throw new Error(`settleMessage: a message is settled as 'taken' or 'lost', not ${String(as)}`);
      if (typeof reason !== "string" || !reason.trim()) throw new Error("settleMessage: a reason is required (it is told to onNotice)");
      const turn = turns.get(id);
      if (!turn || turn.word) throw new Error(plain(`settleMessage: '${id}' is not a message being sent${turn || !pending.has(id) ? "" : unmadeSettles.has(id) ? `: its tries are over, and its settlement threw: it is made again ${unmadeSettles.get(id)}` : ": it waits behind another of its queue"}`));
      turn.word = { as, why: `settled by the operator: ${reason}` };
      notice(`message '${id}' is settled as '${as}' by the operator: ${reason}`);
      turn.cut.abort();
      turn.ended?.();
      // (said while `peers` is read for the first try: `output` has the promise once it goes on)
      if (!pending.has(id)) await Promise.resolve();
      await pending.get(id)?.[0];
      await lossTold(id);
    },
    async close() {
      closed = true; pauses.cut(); for (const h of timers.values()) clearTimeout(h); timers.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
      // (each loss is told, and so is what `schedule` threw at a step that the host took then; what onLost sent then is lost in its turn, and told)
      await idle();
    },
  };
}

/** what a caller is told of an error that is not the runtime's word on its request (one of a function of the host, of the disk, of the
 *  clock): no more, since its text is the operator's, and may name a host, a file or a password */
const STEP_FAILED = "the step failed", READ_FAILED = "the read failed", BODY_FAILED = "the body could not be read";
/** what a caller is told of an error met as its body is read: undefined for one of the engine (a body or a field's name longer than its longest text, say) */
const wordOfBody = (e: unknown): string | undefined => (isA(e, SyntaxError) ? `the body is not JSON: ${describeThrown(e)}` : isA(e, BadMessage) ? describeThrown(e) : undefined);
/** the code of the 409 to a request on a name with no instance whose key is another instance's (item9-proof.md 3.12), and its body */
const KEY_TAKEN = "runtime.instance_key_taken";
export const KEY_TAKEN_ANSWER = { outcome: "rejected", code: KEY_TAKEN, error: "the instance key of this name is another instance's: nothing was run" };
/** whether `e` refused this request, on `entity` of `runtime`, so: one that a step met on another name is the host's error */
export const keyTaken = (e: unknown, runtime: object, entity: string): boolean => isA(e, InstanceKeyTaken) && heldBy(e, "runtime") === runtime && heldBy(e, "entity") === entity;
/** the `code` of a body, when it is a JSON object with one */
const codeIn = (text: string): unknown => { try { return (JSON.parse(text) as { code?: unknown } | null)?.code; } catch { return undefined; } };

/** The peer URL of a port: an own entry of the host's map that is a string (a port may be named `constructor`). */
function peerUrl(peers: Record<string, string>, port: string): string | undefined {
  const u = Object.prototype.hasOwnProperty.call(peers, port) ? (peers as Record<string, unknown>)[port] : undefined;
  return typeof u === "string" && u ? u : undefined;
}

/** The values of a message from its JSON body: one key per field, every field present, no other key. */
function fieldsOf(p: { contract: { messages: Map<string, { fields: { name: string }[] }> } }, port: string, msg: string, body: unknown): Value[] {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadMessage("the body must be a JSON object, one key per field");
  const def = p.contract.messages.get(msg);
  if (!def) throw new BadMessage(`port '${port}' has no message '${msg}'`);
  const o = body as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!def.fields.some((f) => f.name === k)) throw new BadMessage(`${msg} has no field '${k}'`);
  return def.fields.map((f) => {
    if (!Object.prototype.hasOwnProperty.call(o, f.name)) throw new BadMessage(`${msg} needs the field '${f.name}'`);
    return o[f.name] as Value;
  });
}

/** The messages of a unit from its body, each with its id: `{"messages": [{"message", "id", "fields"}, ...]}` */
function messagesOf(p: Parameters<typeof fieldsOf>[0], port: string, body: unknown): { msg: string; values: Value[]; id: string }[] {
  const o = body as { messages?: unknown };
  if (!o || typeof o !== "object" || Array.isArray(o) || !Array.isArray(o.messages) || !o.messages.length) throw new BadMessage('a unit\'s body is {"messages": [{"message", "id", "fields"}, ...]}, with at least one message');
  const msgs = o.messages.map((e: unknown, k: number) => {
    const u = e as { message?: unknown; id?: unknown; fields?: unknown };
    if (!u || typeof u !== "object" || typeof u.message !== "string" || typeof u.id !== "string" || !u.id) throw new BadMessage(`message ${k + 1} of the unit needs "message" and a non-empty "id"`);
    return { msg: u.message, id: u.id, values: fieldsOf(p, port, u.message, u.fields ?? {}) };
  });
  if (new Set(msgs.map((x) => x.id)).size !== msgs.length) throw new BadMessage("the messages of a unit have different ids");
  return msgs;
}
/** the answers to a path that is none, and to a unit on a port with `dead_letter` (it has no count of a broker's sends, which that port needs: f9-redelivery-proof.md, 9.8 and B7 in 9.12) */
const NOT_FOUND = { error: "not found: POST /v0/{entity}/{port}/{message}, or a unit: POST /v0/{entity}/{port}" };
const noUnits = (port: string) => ({ error: `not found: port '${port}' has 'dead_letter', and takes one delivery for each request: POST /v0/{entity}/{port}/{message}` });

/** F9', what `deadLetter` needs of a report: `Reason` is why the message ended ("limit" if it is not there). The runtime checks both */
type ReportNamed = Parameters<Runtime["deadLetter"]>[4];
const reasonOf = (h: http.IncomingHttpHeaders): { reason?: Reason } => (typeof h.reason === "string" ? { reason: h.reason as Reason } : {});

/** The HTTP status of a delivery (see the header). */
function statusOf(d: Delivery): number {
  return d.outcome === "rejected" ? 409 : d.outcome === "refused" ? 429 : d.outcome === "violation" ? 500 : d.outcome === "deferred" ? 503 : 200;
}

/** What a rejection's `reason` says of the message, for the notice of its sender's host */
const NOT_TAKEN = new Map([["protocol", "the protocol does not allow the message in the conversation's state"], ["late", "an instant of the message is outside its window at arrival"],
  ["window", "a date or a timeline value of the message is outside its window at arrival"]]);

/** The status of a unit's answer: 200 once it is taken, whatever became of each message; else that of the delivery that
 *  turned it away. One before it may be a rejection, whose 409 would have the sender give up a unit that only waits */
function unitStatus(a: UnitAnswer): number { return a.outcome === "taken" ? 200 : a.turned ? statusOf(a.turned) : 500; }

/** The Retry-After of a deferral (see the header): for retention by age (durable-proof.md 3.7), its `retryIn` in whole
 *  seconds, rounded down (the body's `retry_in` has the ms, refusal-policy.md 4.2); otherwise 1 */
function retryAfterOf(d: Delivery): Record<string, string> {
  if (d.outcome !== "deferred") return {};
  return { "retry-after": d.reason === "retention" ? String(Math.floor((d.retryIn ?? 0) / 1000)) : "1" };
}

/** The body of the answer to a delivery (see the header). */
function deliveryBody(d: Delivery, port: string, msg: string): Record<string, unknown> {
  return {
    outcome: d.outcome,
    events: d.events,
    sent: d.sent.map((o) => o.id),
    ...(d.state !== undefined ? { state: d.state, error: `${port}?${msg} is outside the protocol in state '${d.state}'` } : {}),
    ...(d.reason === "late" ? { error: `${port}?${msg}: an instant of the message is outside its window after arrival` } : {}),
    ...(d.reason === "window" ? { error: `${port}?${msg}: ${NOT_TAKEN.get("window")}` } : {}),
    ...(d.outcome === "deferred" && d.reason === "receipt" ? {
      reason: "receipt",
      error: `${port}?${msg}: too many messages of the component are not settled yet, on its own queue or on one that its step sends on; `
        + "send it again later, before any other of its conversation",
    } : {}),
    ...(d.outcome === "deferred" && d.reason === "retention" ? {
      reason: "retention", retry_in: d.retryIn,
      error: `${port}?${msg}: '${port}' keeps its ids by age, and has no room for this request's (or may still take a `
        + "copy of an id it dropped); retry at retry_in",
    } : {}),
    ...(d.outcome === "deferred" && d.reason === "acknowledgement" ? {
      reason: "acknowledgement",
      error: `${port}?${msg}: the broker may have taken the Ack of the last message of this key, or have given that message up: hand this delivery over again once the Ack is answered, or the message is reported`,
    } : {}),
    ...(d.outcome === "ignored" ? { reason: d.reason } : {}),
    // F9': a dead letter's event is a fact: what it broke is told, and it is not refused. One that this message showed, before it
    ...(d.violated ? { violated: d.violated } : {}),
    ...(d.inferred ? { inferred: d.inferred } : {}),
    ...(d.outcome === "deferred" && d.reason !== "receipt" && d.reason !== "retention" && d.reason !== "acknowledgement" ? {
      error: `${port}?${msg}: '${port}' has as many conversations as it can hold, closed ones whose replies are `
        + "still in flight included; retry later",
    } : {}),
    // what the sender learns of a refused step: its kind, property and code (see the header), and that its message is a copy beyond the `dup`
    // budget (`Violation.copy`), as `breach` says it of one that was taken; a service that tells its callers apart answers without either
    ...(d.violation ? { violation: { ...peerViolation(d.violation), ...(d.violation.copy !== undefined ? { copy: d.violation.copy } : {}) } } : {}),
    ...(d.breach ? { breach: answeredBreach(d.breach) } : {}),
  };
}

/** A step of a timer or timeout that the adapter fired, refused with `violation` (nothing changed). Its message has
 *  the violation's kind, property and code only, as a peer's 500: it may reach standard error, and the violation's
 *  own message can hold values of the state; that message is in `violation`. */
export class RefusedStep extends Error {
  constructor(readonly violation: Violation) {
    super(`the step was refused: ${violation.kind}${violation.property ? ` of '${violation.property}'` : ""}${violation.code ? ` [${violation.code}]` : ""}`);
    this.name = "RefusedStep";
  }
}

/** The part of a violation the sender of the message sees: not its message or values, which can hold the state. */
export function peerViolation(v: Violation): Pick<Violation, "kind" | "property" | "code"> {
  return { kind: v.kind, ...(v.property !== undefined ? { property: v.property } : {}), ...(v.code !== undefined ? { code: v.code } : {}) };
}

/** The identity of a scheduled timer or timeout in the default scheduler: one handle per entity and timer (per
 *  entry, for the timer of a map entry, F3) or per conversation's timeout. */
export function scheduledName(t: Scheduled): string {
  return JSON.stringify("timer" in t ? ["timer", t.entity, t.timer, t.key ?? null] : ["timeout", t.entity, t.port, t.key ?? null, t.msg]);
}

// ---------------------------------------------------------------------------------------------------------------------
// The durable mode (item 1 of 0.2, docs/design/durable-proof.md F4 and Q8, docs/design/durable-op6.md 2.2 to 2.4): the
// same wire, served by the durable runtime (./durable/). What differs from the 0.1 adapter above:
//
//   - Acknowledgement (Q8). The response to a POST is the acknowledgement of STEP line 10: written after the step's
//     commit and its check, inside the runtime's effect, in the same synchronous turn as its test of the run's stop
//     flag (R6, Fact S). A run that has stopped answers nothing: the connection is closed with no response.
//   - Idempotency-Key is the message id (Q8; F4): a request with Message-Id (or Idempotency-Key; both, only if equal)
//     on a provides port is looked up in the response index first, and a request whose step committed, also in an
//     earlier run of the store, is answered from its commit record with the step's response and
//     Idempotent-Replayed: true, nothing run and nothing committed. Nothing of the adapter is kept in memory for it. A
//     request of which nothing was taken (409, 429, or a unit with each message so) has its answer also once its commit
//     left the response horizon (L0-F22). A retry of any other whose commit left it is answered 500 (Q10), not run, as
//     is any other request with an id the instance has recorded and no record to answer it from: its body has the code
//     `runtime.recorded_not_run`, and it does not say that the request was not taken (a VIZ sender takes the outcome as
//     unknown).
//   - Retention by age (durable-proof.md 3.2, 3.7, L9a), on a port that has it: an option internal to the durable
//     runtime until item 9's M3 (`serveDurable` refuses `aged`; the gate gives it through `internalOf`). A request with
//     an id is always looked up in the response index first; one none of whose ids is recorded, on a port full of
//     entries not past their expiry, or at a reading at most the drop bound plus E, is answered 503 {"outcome":
//     "deferred", "reason": "retention", "retry_in"} (ms) with Retry-After (whole seconds, rounded down), nothing
//     committed or recorded (a unit of several messages: {"outcome": "refused", "retry_in", "deliveries"}, its
//     deferred delivery in the shape above); past that drop bound plus E, a unit of more ids than the capacity, none
//     of them recorded, is answered 422 {"outcome": "refused", "code": "runtime.unit_over_capacity"}, nothing
//     committed or recorded (a VIZ sender takes it as a refusal: handed again within its tries, then lost).
//   - An instance stored under other rules of a named zone than the module's (item4-proof.md 5.8): no step is taken on it. A
//     request that no record answers gets 503 {"outcome": "refused", "code": "runtime.tz_stored_mismatch"} with
//     Retry-After: 60, nothing committed or recorded (a VIZ sender takes it as a deferral); its timers are not armed.
//   - Units (Q1, EA5). The publisher hands each commit's messages of a queue as one unit, or, on a port with `redeliver`, each alone. A unit of one message is POSTed
//     on the message's path (so that a peer outside VIZ takes it); a receiver in durable mode takes a request there
//     that carries the fencing headers and an id as a unit of one: 200, the body the delivery's, also when the step
//     rejects it, or refuses it beyond `max` (a client's request gets 409 or 429 for that).
//     A unit of several is one POST to {base}/v0/{entity}/{port}, whose body is
//       {"messages": [{"message": Msg, "id": id, "fields": {...}}, ...]}
//     in order (each with its id), taken by the receiver in one commit, each message as if it came alone (200
//     {"outcome": "taken", "deliveries"}, in order: received, rejected or refused, L0-F16), or not at all ({"outcome":
//     "refused", "deliveries"}, 503 with a Retry-After when a message is deferred, 500 when its step is refused for a
//     violation: at most what the attempt observed of the world is committed, PO11, and the sender hands it again; of
//     each message before that one the answer has the outcome alone). The
//     sender settles a unit taken, and tells its host of the messages rejected (`HandOff.rejected`).
//   - Fencing headers (durable-op6.md 2.2). Every hand-off and every answer carries Viz-Store (the store's id) and
//     Viz-Generation (the generation of the run that hands or answers, not of the run that committed), but for the
//     404, 405 and 413 of a service with `peerAuth` keys, written before the body is read; a hand-off also
//     carries Viz-Fence, the generation of the receiving store the sending instance holds, with Viz-Fence-Store, the id
//     of the store it is of (a choice where the design is silent: an echo is used only for the store it names, so an
//     echo of an earlier peer of the port lifts nothing). A client outside VIZ sends none of them.
//   - The receivers' rule (R3). A request of store S at a generation below the one the instance has taken of S is
//     answered 412 {"outcome": "fenced"}: no step, nothing changed. A sender that gets 412 for a hand-off stops its run
//     (it is fenced, 2.4); an answer whose Viz-Generation is below the one the instance has taken of its Viz-Store is no
//     answer (the unit's outcome is unknown, and it is handed again).
//   - The sender (PUBLISH line 4). Each hand-off is tried up to `attempts` times; before each try, and in the same
//     synchronous turn as the request's bytes are handed to the socket, the run's stop flag is tested (R6); `timeout`
//     bounds each try from its start, the connection included. A unit, of one message too, is taken on a 2xx answer
//     only (a 412 of a VIZ receiver: fenced; without its fencing headers, outside "none", a refusal; any other answer,
//     a redirect included, which is not followed, does not take it); a 503 or a 403 `runtime.peer_unauthenticated` of a
//     VIZ receiver defers it, outside the tries (below), and so does a 503 `deferred` without fencing headers on a port
//     not bound to a VIZ peer, inside the hand-off (while each try was turned away, a later message of the peer that settles
//     the unit all the same has it not sent again, and the host is told: `HandOff.away`). A 500 in the words by which
//     serveHttp says that it refused a step is that too, on a port on which no VIZ store has answered, after waits that double, and the host is
//     told at the third (L0-F27: `isRefusal`). It is answered
//     `lost` when every try had an answer that says it was not taken, `unknown` at the first try that failed with no
//     such answer (a network error, a timeout, a 5xx of a receiver outside VIZ, or a 3xx of it
//     but a 307 or 308, a 500 `runtime.recorded_not_run` of a VIZ receiver, a `serveHttp` too, an answer that vouches for nothing, below): its outcome is then not known, it
//     stays in flight, and the adapter wakes its publisher after `retryDelay` to hand it again. While its receiver goes
//     on refusing a unit no refusal settles (an earlier attempt may have reached it, durable-proof.md 3.5, Lemma U), each
//     wait is twice the one before, up to 1,024 times `retryDelay`; one answered `runtime.recorded_not_run` is not
//     handed again in this run, since no later answer says what became of it; the operator is told once per unit (durable-op6.md
//     11.5). The tries of one hand-off so never copy the unit: a unit the receiver may have taken is handed again only by
//     the publisher, which counts the copy first (durable-proof.md 4.7, Q16). A close cuts the pauses between tries
//     short: nothing stays armed. Of an answer at most `maxBody` is kept, or 64 KiB more than the request has, where that is
//     more. A larger 200 to a unit of several takes it by its status, and the host is told, once it is settled so, that what became of each message was not
//     read (`HandOff.unread`); with keys, one that has fencing headers cannot be verified, and is no answer (L0-F27, "Its size").
//   - Breaches (PO11). Every breach goes to the runtime's onBreach: the host's, or, when the host gives none, the
//     adapter's own, which writes it to standard error with its id. So every breach a commit records is reported, and
//     marked reported, and none waits in the payload for a later run with a hook (pending breaches never pile up), and
//     none goes to onError as well: onError gets a timer's own error (a step that threw, the cause of its StepError,
//     an onBreach that threw) and, without onViolation, its refusal, as in the 0.1 adapter; an onError that throws or
//     rejects is written to stderr.
//   - Timers are armed on the runtime's clock (Q7) and re-armed by the restart from the payload.
//   - Authenticated peers (durable-op6.md section 11, OI-13 (a)). The fencing headers are taken only from a VIZ peer
//     that signs its request: `peerAuth` gives this store's Ed25519 private key and binds each peer store's id to that
//     store's public key. A request that carries a fencing header passes only if its `Viz-Signature` verifies, with the
//     key bound to its Viz-Store, over the request's string m(q) (`requestString`), which holds `Viz-Try`, 128 random
//     bits drawn for each try, so that an answer is of one try only; otherwise it is answered 403
//     {"outcome": "refused", "code": "runtime.peer_unauthenticated"}, checked after the fencing headers are found well
//     formed and before anything else of the request is used (its JSON, its fields, the runtime: no instance or store is
//     read, nothing recorded). With keys, every answer written once the body is read is signed over the answer's string
//     a(q, r) (`answerString`); the answers written before (404, 405, 413) carry no fencing header and no signature. The
//     sender signs each hand-off and verifies each answer that carries fencing headers; on a port bound to a VIZ peer
//     (named in `peerAuth.ports`, or learned from a verified answer, not under "none", unless the port is declared
//     "outside") every answer must verify. An answer that does not (or, without keys, any with fencing headers) is no answer: the try's
//     outcome is unknown, reported through `onNotice`. A 503 or a 403 `runtime.peer_unauthenticated` of a VIZ receiver
//     (its headers verified; under "none", present) keeps the unit in flight, outside `attempts`: it is handed again at
//     the answer's `retry_in` or `Retry-After` (a 503) or after `retryDelay` (a 403, reported, or a 503 with neither
//     in its form), never settled `lost` (11.5). Without `peerAuth` the fencing headers are refused (a breaking change of M4c); `peerAuth: "none"` keeps
//     them taken from anyone, as built with M4b-1 (OI-13 open), and says so in a notice at the start.

/** The options of `serveDurable`: the service, and the folder that its state is in (docs/design/durable-folder.md) */
export interface DurableHttpOptions extends Omit<DurableOptions, "transport" | "output" | "unnamedCallers" | "store" | "generation" | "hook" | "observe">, FrontendOptions {
  /** the folder of this component's state, on a disk of this machine. It holds one component, and one process serves it at a time. One
   *  that is not there, or that holds no store, is refused (`runtime.store_missing`), unless `create` is true */
  folder: string;
  /** true: for the first start of a service. Where the folder holds no store, one is made, and the folder too if it is not there (its
   *  parent must be). A store that is there is opened as without it. Where it stays set, a wrong path, or a volume that is not mounted,
   *  begins a new store, which knows nothing of what was answered: only a notice says so */
  create?: boolean;
  /** the id of the program whose state in the folder this one goes on from (`runtime.store_other_program` gives it as `stored`): the
   *  host's word that every state of that one is a state that this one may start from. It says so of that program alone */
  replaces?: string;
  /** a start without `authenticate` on a store whose ids are on record by caller is refused (`runtime.callers_unnamed`): `true` goes
   *  on all the same, and a retry of a request taken before is refused (`runtime.received_before`). With `authenticate` it changes nothing */
  unnamedCallers?: boolean;
  port?: number;
  host?: string;
  /** the base URL of the peer of each port. A port with none: its client reads what the step of its request sent it in the answer, in
   *  `events`, and each other message of the port is lost (`message_lost`) */
  peers: Record<string, string>;
  /** tries for each hand-off (default 3), ms between tries (default 200), ms before a try is given up (default 10,000) */
  attempts?: number;
  retryDelay?: number;
  timeout?: number;
  /** an error of a timer or timeout that the adapter fired (default: written to stderr); never a breach (`onBreach`). Also what
   *  `schedule` or `unschedule` throws at a step that the host takes itself on `runtime`, or as the adapter wakes an instance, with the timer it
   *  was called with, in a turn of the event loop after it, before `close` resolves (at a request, `onRequestError` has it) */
  onError?: (e: Error, t: Scheduled) => void;
  /** the largest request body taken, in bytes (default `MAX_BODY`, 1 MiB): a larger one is answered 413 and not
   *  buffered */
  maxBody?: number;
  /** authenticated peers (durable-op6.md 11.2): this store's private key, each peer store's public key by its store id,
   *  and the ports bound to a peer store (or declared "outside": never bound); or "none", the fencing headers taken
   *  from anyone (OI-13 open). Default: fencing headers refused (403) */
  peerAuth?: PeerAuth;
}

/** how a run on a folder ended: by the host (`closed`: `close`, or `runtime.stop()`), or by itself (`fenced`: a later run serves the folder, or a peer refused this one as an
 *  older run; `failed`: the disk, an error of the runtime's own as it wrote, a folder that was moved, or files of it that something else deleted; also a stop by the host whose record could not be written, by `close` too). The `code` of the error of `fenced` says who has the folder: `runtime.store_taken` (a later run), `runtime.store_taken_ended` (it has
 *  ended: a start is right) or `runtime.store_taken_unknown` (look first). In each case nothing is served any more, and the port and the folder are free */
export type Ended = { why: "closed"; error?: undefined } | Ending;

/** A private key: a `KeyObject`, or what `node:crypto`'s `createPrivateKey` takes (PEM or DER) */
export type PrivateKeyLike = KeyObject | Parameters<typeof createPrivateKey>[0];
/** A public key: a `KeyObject`, or what `node:crypto`'s `createPublicKey` takes (PEM or DER) */
export type PublicKeyLike = KeyObject | Parameters<typeof createPublicKey>[0];
/** `serveDurable`'s option `peerAuth` (durable-op6.md 11.2) */
export type PeerAuth = { key: PrivateKeyLike; peers: Record<string, PublicKeyLike>; ports?: Record<string, string> } | "none";

/** the code of the 422 to a unit with more ids than an aged port's capacity, none of them recorded (durable-proof.md
 *  3.7; retention by age, internal until item 9's M3) */
export const UNIT_OVER_CAPACITY = "runtime.unit_over_capacity";
/** The Retry-After, in seconds, of the 503 to a message for an instance stored under other rules of a named zone
 *  (item4-proof.md 5.8): only another version of the service can take the message */
const STORED_RULES_WAIT = "60";

/** the code of the 403 to a request whose fencing headers are not authenticated (durable-op6.md 11.2) */
export const PEER_UNAUTHENTICATED = "runtime.peer_unauthenticated";

/** the code of the 500 to a request with an id the instance has recorded and no record to answer it from (Q10's
 *  findings, and a unit partly taken before): not run, and no proof that it was not taken (D-FT-1) */
export const RECORDED_NOT_RUN = "runtime.recorded_not_run";

/** 11.5: how many times the wait of a unit its receiver goes on refusing is doubled, at most; the first is `retryDelay`,
 *  or 1 ms when that is 0 (so that these waits grow for any `retryDelay`) */
const DOUBLINGS = 10;
/** what the sender reads of an answer beyond the size of its request, whatever its `maxBody` (`answerCap`) */
const ANSWER_ROOM = 64 * 1024;
/** the refusals of a unit by the word of a `serveHttp` after which the host of its sender is told */
const REFUSED_TELL = 3;

/** `peerAuth` read: the mode, and with keys this store's private and public key, the peers' keys and the ports' bindings */
interface Auth { mode: "default" | "none" | "keys"; key?: KeyObject; pub?: KeyObject; peers: Map<string, KeyObject>; ports: Map<string, string> }

/** whether `o` is a plain object (of any realm): its fields are its own entries, which a Map's or an array's are not */
function isPlain(o: unknown): o is Record<string, unknown> {
  if (!o || typeof o !== "object") return false;
  const p: unknown = Object.getPrototypeOf(o);
  return p === null || (Object.getPrototypeOf(p) === null && !Array.isArray(o));
}

/** whether `v`, given where a public key goes, is or holds a private (or secret) key: a `KeyObject` or a `CryptoKey`
 *  not public; PEM with a private block, whatever `type` names it; a JWK with its private part; or any of these as the
 *  `key` of an object of any class, as `createPublicKey` reads it, a string decoded by its `encoding`; or whatever else
 *  `createPrivateKey` takes */
function holdsSecret(v: unknown): boolean {
  const one = (k: unknown): boolean => {
    if (k instanceof KeyObject || Object.prototype.toString.call(k) === "[object CryptoKey]") return (k as { type?: unknown }).type !== "public";
    if (typeof k === "string") return /PRIVATE KEY-----/.test(k);
    if (k instanceof ArrayBuffer || ArrayBuffer.isView(k)) {
      const raw = k instanceof ArrayBuffer ? Buffer.from(k) : Buffer.from(k.buffer, k.byteOffset, k.byteLength);
      return /PRIVATE KEY-----/.test(raw.toString("latin1"));
    }
    return !!k && typeof k === "object" && (k as { d?: unknown }).d !== undefined;
  };
  if (one(v)) return true;
  if (v && typeof v === "object") {
    const { key, encoding } = v as { key?: unknown; encoding?: unknown };
    if (one(key)) return true;
    if (typeof key === "string" && typeof encoding === "string" && Buffer.isEncoding(encoding) && one(Buffer.from(key, encoding))) return true;
  }
  if (v instanceof KeyObject) return false;
  try { createPrivateKey(v as Parameters<typeof createPrivateKey>[0]); return true; } catch { return false; }
}
/** a peer's public key. `createPublicKey` derives one from a private key too: a private key given for a peer (a secret
 *  of that store, which only its own runs hold: PK of durable-op6.md 11.3) is refused, whatever its form */
function peerKey(v: unknown, id: string): KeyObject {
  const secret = holdsSecret(v);
  if (secret) throw new TypeError(plain(`peerAuth: the key of store '${id}' is not a public key (a private key is given: a peer's private key stays with that peer)`));
  if (v instanceof KeyObject) return v;
  try { return createPublicKey(v as Parameters<typeof createPublicKey>[0]); } catch (e) { throw new TypeError(plain(`peerAuth: the key of store '${id}' is not a public key (${describeThrown(e)})`)); }
}

/** `peerAuth`, checked: an Ed25519 private key, Ed25519 public keys, and ports of the service bound to a store of
 *  `peers` or to "outside"; anything else (another field, a Map, a private key for a peer) is refused (a TypeError)
 *  before the runtime starts */
function authOf(pa: unknown, isPort: (p: string) => boolean): Auth {
  if (pa === undefined) return { mode: "default", peers: new Map(), ports: new Map() };
  if (pa === "none") return { mode: "none", peers: new Map(), ports: new Map() };
  if (!isPlain(pa)) throw new TypeError(`peerAuth is a plain object { key, peers, ports? } or "none", not ${pa && typeof pa === "object" ? `a value of another kind (${Object.prototype.toString.call(pa)})` : String(pa)}`);
  const extra = Object.keys(pa).find((k) => k !== "key" && k !== "peers" && k !== "ports");
  if (extra !== undefined) throw new TypeError(`peerAuth has no field '${extra}': its fields are key, peers and ports`);
  const o = pa as { key?: unknown; peers?: unknown; ports?: unknown };
  const ed = (k: KeyObject, type: "private" | "public", what: string) => {
    if (k.type !== type || k.asymmetricKeyType !== "ed25519") throw new TypeError(`peerAuth: ${what} is not an Ed25519 ${type} key`);
    return k;
  };
  let key: KeyObject;
  try { key = o.key instanceof KeyObject ? o.key : createPrivateKey(o.key as Parameters<typeof createPrivateKey>[0]); } catch (e) { throw new TypeError(`peerAuth: key is not a private key (${describeThrown(e)})`); }
  ed(key, "private", "key");
  if (!isPlain(o.peers)) throw new TypeError("peerAuth: peers is a plain object, a public key per store id");
  const peers = new Map<string, KeyObject>();
  for (const [id, v] of Object.entries(o.peers)) {
    if (!id) throw new TypeError("peerAuth: an empty store id in peers");
    peers.set(id, ed(peerKey(v, id), "public", `the key of store '${id}'`));
  }
  const ports = new Map<string, string>();
  if (o.ports !== undefined) {
    if (!isPlain(o.ports)) throw new TypeError("peerAuth: ports is a plain object, a store id or \"outside\" per port");
    for (const [port, v] of Object.entries(o.ports)) {
      if (!isPort(port)) throw new TypeError(`peerAuth: ports names '${port}', which is not a port of the service`);
      if (typeof v !== "string" || (v !== "outside" && !peers.has(v))) throw new TypeError(`peerAuth: the port '${port}' is bound to ${JSON.stringify(v)}, which is neither "outside" nor a store of peers`);
      ports.set(port, v);
    }
  }
  return { mode: "keys", key, pub: createPublicKey(key), peers, ports };
}

/** a header of a request or an answer, as one string (absent: undefined) */
type HeaderOf = (name: string) => string | undefined;
const headerOf = (h: http.IncomingHttpHeaders | http.OutgoingHttpHeaders): HeaderOf => (n) => { const v = h[n]; return typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined; };
/** an optional header in a signed string: `-` when absent, `+` and its value when present (so an empty one is not an absent one) */
/** the headers that have a line of the string only when the request has them, in the order of their lines */
const SIGNED_MORE = ["viz-contract", "authorization"];
const opt = (v: string | undefined) => (v === undefined ? "-" : `+${v}`);

/**
 * The request's string m(q) (durable-op6.md 11.2), a byte string: the lines `viz-request-2`, the method, the path as
 * sent on the wire (with its query), `Viz-Store`, `Viz-Generation`, then `Viz-Fence`, `Viz-Fence-Store`, `Viz-Try`,
 * `Message-Id`, `Idempotency-Key` and `Conversation-Key` each `-` or `+value`, then a line `viz-contract:value` and a line
 * `authorization:value`, each only when the request has that header, and the body's length in bytes, each
 * followed by a line feed; then the body's bytes. Header values and the path are taken as the bytes that travel (latin1, as Node
 * writes and reads them). A choice where the design is silent: an absent `Viz-Store` or `Viz-Generation` (a request
 * without fencing headers, whose answer is signed all the same) is written as an empty line; a VIZ sender always sends
 * both, non-empty, so no string of its requests is one of these.
 */
export function requestString(method: string, path: string, h: HeaderOf, body: Buffer): Buffer {
  const more = SIGNED_MORE.flatMap((n) => { const v = h(n); return v === undefined ? [] : [`${n}:${v}`]; });
  const head = ["viz-request-2", method, path, h("viz-store") ?? "", h("viz-generation") ?? "", opt(h("viz-fence")), opt(h("viz-fence-store")),
    opt(h("viz-try")), opt(h("message-id")), opt(h("idempotency-key")), opt(h("conversation-key")), ...more, String(body.length)].join("\n");
  return Buffer.concat([Buffer.from(`${head}\n`, "latin1"), body]);
}

/**
 * The answer's string a(q, r) (durable-op6.md 11.2): the lines `viz-answer-1`, the status, the answer's `Viz-Store`
 * and `Viz-Generation`, `Retry-After` and `Idempotent-Replayed` each `-` or `+value`, and the length of m(q), each
 * followed by a line feed; then m(q) itself; then a line feed, the length of the answer's body and a line feed; then
 * the body's bytes.
 */
export function answerString(status: number, h: HeaderOf, mq: Buffer, body: Buffer): Buffer {
  const head = ["viz-answer-1", String(status), h("viz-store") ?? "", h("viz-generation") ?? "", opt(h("retry-after")), opt(h("idempotent-replayed")), String(mq.length)].join("\n");
  return Buffer.concat([Buffer.from(`${head}\n`, "latin1"), mq, Buffer.from(`\n${body.length}\n`, "latin1"), body]);
}

/** what an id on record is to a request of `msgs` (item9-proof.md 3.11, 7): for a request whose ids name its caller, one that is its id as it
 *  came; for one whose ids do not (`named` false), one that names any caller and has that id. The text of such an id is a line feed and the JSON
 *  text of a list whose last member is the id: its last `,"` (but for one that ends the id) opens that member, since a quote within a text has a `\` before it */
function beforeOf(rt: Runtime, port: string, msgs: { msg: string; values: Value[]; id?: string }[], named: boolean): Asked {
  const at = new Map(msgs.flatMap((m, k) => (m.id === undefined ? [] : [[named ? m.id : JSON.stringify(m.id), k] as const])));
  if (!at.size) return {};
  return { before: (text) => {
    const k = named ? at.get(text) : text.startsWith("\n") ? at.get(text.slice(text.lastIndexOf(",\"", text.length - 4) + 1, -1)) : undefined;
    return k === undefined ? undefined : { k, content: () => contentOf(rt, port, named ? null : (JSON.parse(text) as Value[]).slice(0, -1), msgs[k]) };
  } };
}

/** a try's `Viz-Try` (durable-op6.md 11.2): 128 bits of the operating system's generator, so that no two tries have the
 *  same m(q) and an answer verifies for its own try only (Lemma AT; NT of 11.3) */
const newTry = () => randomBytes(16).toString("hex");
const TRY = /^[0-9a-f]{32}$/;

/** an Ed25519 signature of `data`, as `Viz-Signature` carries it: 64 bytes in base64 */
const signed = (data: Buffer, key: KeyObject) => edSign(null, data, key).toString("base64");
/** whether `sig` (a `Viz-Signature`) is 64 bytes in base64 that verify over `data` with `key` */
function verifies(data: Buffer, key: KeyObject, sig: string | undefined): boolean {
  if (sig === undefined || !/^[A-Za-z0-9+/]{86}==$/.test(sig)) return false;
  const raw = Buffer.from(sig, "base64");
  if (raw.length !== 64) return false;
  try { return edVerify(null, data, key, raw); } catch { return false; }
}

/** whether a header value travels as it is: HTTP drops the spaces and tabs at either end of a value, and Node refuses
 *  a control character or one beyond latin1. A signed value that does not travel as it is would be read otherwise by
 *  the receiver (another conversation, and a signature that does not verify), so it is never sent */
const travels = (v: string): boolean => /^(?:[\x21-\x7e\x80-\xff](?:[\t\x20-\x7e\x80-\xff]*[\x21-\x7e\x80-\xff])?)?$/.test(v);

/** whether an instance's name is a dot segment: no URL path carries it, percent-encoded or not (the URL is resolved
 *  without it) */
const dotSegment = (v: string): boolean => v === "." || v === "..";

/** why a header value does not travel as it is (`travels`), for a report */
const untravelled = (v: string): string => (/[^\x00-\xff]/.test(v) ? "it has a character beyond Latin-1 (U+00FF)"
  : /[\x00-\x08\x0a-\x1f\x7f]/.test(v) ? "it has a control character" : "it has a space or tab at an end");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** the instant of an HTTP date (RFC 9110 5.6.7: IMF-fixdate, or the obsolete RFC 850 and asctime forms), in ms; anything
 *  else is none, a date no calendar has included (`Date.parse` reads "1.5" and "-5" as dates of 2001, and 31 February as
 *  one of March). RFC 850's year of two digits is the latest that is not more than 50 years after `now` */
function httpDate(v: string, now = Date.now()): number | undefined {
  const time = "(\\d{2}):(\\d{2}):(\\d{2})", mon = `(${MONTHS.join("|")})`, day = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
  const imf = new RegExp(`^${day}, (\\d{2}) ${mon} (\\d{4}) ${time} GMT$`).exec(v);
  const rfc850 = new RegExp(`^(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, (\\d{2})-${mon}-(\\d{2}) ${time} GMT$`).exec(v);
  const asctime = new RegExp(`^${day} ${mon} ([ \\d]\\d) ${time} (\\d{4})$`).exec(v); // it names no zone: it is UTC
  const [d, m, y, hh, mm, ss] = imf ? imf.slice(1) : rfc850 ? rfc850.slice(1) : asctime ? [2, 1, 6, 3, 4, 5].map((k) => asctime[k]!) : [];
  if (d === undefined) return undefined;
  // a leap second (23:59:60, which RFC 9110 allows) is the instant after 23:59:59
  const leap = hh === "23" && mm === "59" && ss === "60", sec = leap ? 59 : Number(ss);
  const at = (year: number): number | undefined => {
    const t = new Date(0);
    t.setUTCFullYear(year, MONTHS.indexOf(m!), Number(d));
    t.setUTCHours(Number(hh), Number(mm), sec);
    const same = t.getUTCFullYear() === year && t.getUTCDate() === Number(d) && t.getUTCHours() === Number(hh) && t.getUTCMinutes() === Number(mm) && t.getUTCSeconds() === sec;
    return same ? t.getTime() + (leap ? 1000 : 0) : undefined;
  };
  if (!rfc850) return at(Number(y));
  const last = new Date(now);
  last.setUTCFullYear(last.getUTCFullYear() + 50);
  const top = last.getUTCFullYear(), year = top - ((((top - Number(y)) % 100) + 100) % 100), t = at(year);
  return t !== undefined && t > last.getTime() ? at(year - 100) : t;
}

/** a peer's text in a notice: a string of printable ASCII, at most `max` characters of it (it comes from anyone) */
const shown = (v: string, max = 64): string => JSON.stringify(v.length > max ? `${v.slice(0, max)}...` : v).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
/** the stores not in `peerAuth.peers` whose refused requests (403) a run reports, at most: their ids are anyone's to choose */
const STRANGERS = 16;

/** the fencing headers of a request or an answer (any of them present) */
const FENCING = ["viz-store", "viz-generation", "viz-fence", "viz-fence-store"];
/** the headers that a request's string holds: with keys, what `authenticate` is given of a VIZ peer's request (item9-proof.md 3.11) */
const SIGNED = [...FENCING, "viz-try", "message-id", "idempotency-key", "conversation-key", ...SIGNED_MORE];

export interface DurableHttp {
  runtime: DurableRuntime;
  /** the server, listening: an error of it from then on is the host's (with no `error` listener, Node throws it) */
  server: http.Server;
  url: string;
  /** resolves when no hand-off is being tried, and `onError` has what `schedule` threw at a step that the host took itself */
  idle(): Promise<void>;
  /** closes the server; with `stop` (the default) a clean stop of the run first (its stop record, R6); without it, as a
   *  crash: nothing more is sent, and no stop record is written */
  close(o?: { stop?: boolean }): Promise<void>;
  /** resolves once the service has ended, whatever ended it; it never rejects. A host that is to serve again starts again */
  ended: Promise<Ended>;
}

/** The sender's fencing headers of a request, as the runtime takes them; a string (the reason, answered 400) when they are malformed. */
function senderHeaders(h: http.IncomingHttpHeaders): { from?: string; generation?: number; echo?: Peer } | string {
  const one = (n: string) => { const v = h[n]; return typeof v === "string" ? v : undefined; };
  const store = one("viz-store"), gen = one("viz-generation"), fence = one("viz-fence"), fenceStore = one("viz-fence-store");
  const int = (s: string) => (/^[1-9][0-9]*$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : undefined);
  // a VIZ sender sends both or neither (durable-op6.md 2.2); a part of them is refused rather than guessed
  if ((store === undefined) !== (gen === undefined)) return "Viz-Store and Viz-Generation go together";
  if ((fence === undefined) !== (fenceStore === undefined)) return "Viz-Fence and Viz-Fence-Store go together";
  if (store === undefined) return fence === undefined ? {} : "Viz-Fence without Viz-Store";
  if (!store) return "an empty Viz-Store";
  const g = int(gen!);
  if (g === undefined) return `Viz-Generation is not a positive integer: ${JSON.stringify(gen)}`;
  if (fence === undefined) return { from: store, generation: g };
  const e = int(fence);
  if (e === undefined || !fenceStore) return `Viz-Fence is not a positive integer with its store: ${JSON.stringify(fence)}`;
  return { from: store, generation: g, echo: { store: fenceStore, generation: e } };
}

/** The durable adapter's onBreach when the host gives none: each breach written to standard error, with its id (the id
 *  every report of it carries, PO11), the key of a map's entry left out (`unkeyed`) */
export function breachToStderr(entity: string, breach: string[], _d?: Delivery, id?: string): void {
  line(() => `viz runtime: a breach on '${entity}'${id !== undefined ? ` (id ${id})` : ""}: ${breach.map(unkeyed).join("; ")}`);
}

/** Serves `generated` with the durable runtime over HTTP (the durable mode above). The runtime restarts (RESTART:
 *  fence, check every instance, re-arm the timers, start the publishers) before the server accepts a request. */
export async function serveDurable(generated: Generated, opts: DurableHttpOptions): Promise<DurableHttp> {
  if (typeof opts !== "object" || !opts) throw new TypeError("serveDurable takes { folder, peers }: the folder of the service's state, and where its messages go");
  if (ownStore.has(opts)) return serveStore(generated, opts as unknown as StoreHttpOptions) as Promise<DurableHttp>;
  return serveFolder(generated, opts);
}

/** the ms that the folder and the notice of an end wait for the adapter to close */
const CLOSES = 1000;
/** `serveDurable` on a folder: opened, served, and given back in the one order that the proofs ask for (store/folder.ts) */
async function serveFolder(generated: Generated, opts: DurableHttpOptions): Promise<DurableHttp> {
  for (const k of ["store", "generation"]) if ((opts as unknown as Record<string, unknown>)[k] !== undefined) throw new TypeError(`serveDurable takes no option '${k}': the state of the service is in a folder, which has a store and a generation of its own. Give its path: folder: "data"`);
  const folder = opts.folder, create = opts.create, replaces = opts.replaces;
  if (typeof folder !== "string" || !folder.trim() || folder.includes("\0")) throw new TypeError("folder is the path of the folder that holds the state of the service, a string");
  if (create !== undefined && typeof create !== "boolean") throw new TypeError("create is true, for the first start of a service, or false");
  if (replaces !== undefined && typeof replaces !== "string") throw new TypeError("replaces is the id of a program, a string");
  checkModuleVersion(generated);
  const tell = (text: () => string) => { sayNotice(calledSafely(opts), text); };
  const held = await openFolder(folder, generated, { replaces, create }, undefined, (text) => { tell(() => text); });
  let served: StoreHttp;
  try {
    for (const n of held.notices) tell(() => n);
    served = await serveStore(generated, optionsOver(opts as unknown as StoreHttpOptions, { store: held.store, generation: held.generation, folder: undefined, create: undefined, replaces: undefined }));
  } catch (e) { const its = held.refusal(e); held.abandon("the start failed"); throw its; }
  const its = served;
  let over: (e: Ended) => void, closing: Promise<void> | undefined;
  const ended = new Promise<Ended>((ok) => { over = ok; });
  let last: Ended | undefined, late: ReturnType<typeof setTimeout> | undefined;
  /** the end, once: the folder is freed, and then the host is told, who may start again as it is */
  const free = (how: Ended | undefined, open = ""): Ended => {
    if (last) return last;
    // (the run may end by itself as its host closes it: its stop record cannot be written, say)
    last = how ?? held.ending() ?? { why: "closed" };
    for (const e of held.close()) line(() => `viz runtime: the end of the store: ${say(e)}`);
    told(last, open);
    return last;
  };
  /** The run is over, and writes nothing more. A connection that the host took from the server (an upgraded one, say) may keep the adapter from closing for ever: neither the folder nor the notice waits for it longer than this */
  const soon = (how: Ended | undefined): void => {
    if (!last) late ??= setTimeout(() => { free(how, ". The service has not closed yet (a connection that the host upgraded may be open): `ended` waits for that, and the port may be taken until then"); }, CLOSES);
  };
  /** once, whoever asks: the adapter first, which ends every answer and every timer, and with them all that uses the store */
  const finish = (how: Ended | undefined, o?: { stop?: boolean }): Promise<void> => (closing ??= (async () => {
    try {
      const done = its.close(o);
      // (with `stop: false` the run goes on, and may take a step of its host, until the adapter has closed)
      if (how || o?.stop !== false) soon(how);
      await done;
    } catch (e) { line(() => `viz runtime: the end of the service: ${say(e)}`); }
    clearTimeout(late);
    over(free(how));
  })());
  const told = (e: Ended, open: string): void => {
    if (e.why === "closed") return; // (by the host's own word)
    tell(() => `the service has ended by itself (${e.why}): ${say(e.error)}${e.error.cause === undefined ? "" : `: ${say(e.error.cause)}`}. Nothing is served until it is started again; what was answered is kept${open}`);
  };
  void held.over.then((e) => { void finish(e); soon(e); });
  // (a run that has ended already is not closed by its host, who may not have heard of it yet)
  return { ...its, ended, close: (o) => finish(held.ending(), o) };
}

async function serveStore(generated: Generated, opts: StoreHttpOptions): Promise<StoreHttp> {
  // durable-proof.md 3.2: retention by age is internal until item 9's M3 builds OI-11's expiry check; a host that
  // passes it anyway is refused at the start
  if (opts && typeof opts === "object" && "aged" in opts) throw new TypeError("serveDurable takes no option 'aged': retention by age is internal to the durable runtime until item 9's M3 (durable-proof.md 3.2)");
  const internal = internalOf.get(opts) ?? {};
  opts = calledSafely(opts);
  const attempts = opts.attempts ?? 3, retryDelay = opts.retryDelay ?? 200, timeout = opts.timeout ?? 10_000, maxBody = bodyCap(opts.maxBody);
  /** the most that the sender reads of the answer to a request of `asked` bytes (durable-l0.md, L0-F27, "Its size"): its own maxBody, as for a request's body, or `ANSWER_ROOM` more than it asked, where that is more: a VIZ receiver
   *  that turned the unit away says no more than that, unless it says it of the last message alone. Of a larger answer it has the status and the headers alone; with keys, the signature of one that has fencing headers cannot be verified, and it is taken as one whose signature does not verify */
  const answerCap = (asked: number): number => Math.max(maxBody, asked + ANSWER_ROOM);
  checkModuleVersion(generated);
  let closed = false;
  /** the hand-offs being tried */
  const sending = new Set<Promise<void>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const wakes = new Set<{ timer?: ReturnType<typeof setTimeout> }>();
  /** `peerAuth`, read once the runtime is made (its ports are the service's) */
  let auth: Auth = { mode: "default", peers: new Map(), ports: new Map() };
  /** a notice of the adapter (durable-op6.md 11): to `onNotice`, or else to standard error; one that throws, or returns
   *  a promise that rejects, is ignored */
  const notice = (text: string, more?: string) => {
    // (`more`, lines of the runtime's own making, as they are)
    giveNotice(opts, more !== undefined ? `${text}\n${more}` : text, () => { toStderr(() => `${plain(`viz runtime: ${text}`)}${more !== undefined ? `\n${more}` : ""}`); });
  };
  /** 11.2: whether a VIZ peer learned with keys on `port` binds it: not under "none", and not on a port `ports` declares
   *  "outside" (one `ports` binds to a store is bound whatever is learned); the runtime judges it when a hand-off
   *  starts (`HandOff.bound`), and again when its answer is settled */
  const binds = (port: string): boolean => auth.mode !== "none" && auth.ports.get(port) !== "outside";

  /**
   * One try's answer, judged (durable-op6.md 11.2): its status, its body, and its answering run `from` when its fencing
   * headers vouch for it (with keys: their signature verified over a(q, r) with the key `peers` binds to its store;
   * under "none": present, as built); `bad` (the reason) when it carries fencing headers that vouch for nothing (they
   * do not verify, or this service has no keys); `bare` when it carries none; `unread`, of one whose body is larger than what
   * is read of it, how much that is (`answerCap`): its `body` is null.
   */
  type Got = { status: number; body: Buffer | null; unread?: number; from?: Peer; bad?: string; bare: boolean; retryAfter?: string };
  /** one try of a hand-off: its answer, judged, or `null` when it got no answer, "stopped" when the run stopped (or the
   *  adapter closed) before its bytes left, or "unwritten" when its request could not be built (a peer URL that is not
   *  a URL, or of a scheme other than http and https): nothing was sent */
  const post = (h: HandOff, base: string): Promise<Got | null | "stopped" | "unwritten" | "unsent"> => new Promise((resolve) => {
    const one = h.messages.length === 1, o = h.messages[0];
    const fieldsFor = (m: Outbound) => {
      const fields = runtime.inner.service.portByName.get(m.port)!.contract.messages.get(m.msg)!.fields;
      return Object.fromEntries(fields.map((f, k) => [f.name, m.values[k]]));
    };
    const where = `/v0/${encodeURIComponent(o.entity)}/${encodeURIComponent(o.port)}${one ? `/${encodeURIComponent(o.msg)}` : ""}`;
    const body = JSON.stringify(one ? fieldsFor(o) : { messages: h.messages.map((m) => ({ message: m.msg, id: m.id, fields: fieldsFor(m) })) });
    const headers: Record<string, string> = {
      "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
      "viz-store": h.store, "viz-generation": String(h.generation),
      ...(h.echo ? { "viz-fence": String(h.echo.generation), "viz-fence-store": h.echo.store } : {}),
      ...(one ? { "message-id": o.id, "idempotency-key": o.id, ...answersHeaders(o, (id) => (id.startsWith("\n") ? (JSON.parse(id) as string[]).at(-1)! : id)) } : {}),
      ...(o.key !== undefined && o.key !== null ? { "conversation-key": String(o.key) } : {}),
    };
    // 11.2: a value the receiver would read otherwise (an instance named by a dot segment; a signed Conversation-Key with
    // a space at its end, say) is never sent: the try is unwritten, and reported
    if (dotSegment(o.entity)) {
      notice(`a hand-off of '${h.entity}' on '${h.queue.port}': an instance named "." or ".." does not travel as it is in a URL (the path names another one): the hand-off is never written (its unit is settled lost after the tries, unless an earlier attempt of it may have reached the receiver)`);
      resolve("unwritten");
      return;
    }
    // (the key of a conversation may be personal data: the notice names its messages, not the value)
    const odd = Object.entries(headers).find(([, v]) => !travels(v));
    if (odd) {
      notice(`a hand-off of '${h.entity}' on '${h.queue.port}': its ${odd[0] === "conversation-key" ? `Conversation-Key (its messages: ${h.messages.map((m) => m.id).join(", ")})` : `${odd[0]} ${JSON.stringify(odd[1])}`} does not travel as it is in an HTTP header (${untravelled(odd[1])}): the hand-off is never written (its unit is settled lost after the tries, unless an earlier attempt of it may have reached the receiver)`);
      resolve("unwritten");
      return;
    }
    let req: http.ClientRequest, mq: Buffer, done = false, gone = false, deadline: NodeJS.Timeout | undefined;
    const end = (r: Got | null | "stopped" | "unsent") => { if (!done) { done = true; clearTimeout(deadline); trying.delete(cancel); resolve(r); } };
    // rule S: the shutdown cancels the try: its deadline cleared, its request destroyed, the try ended "stopped" (it
    // settles nothing)
    const cancel = () => { end("stopped"); req.destroy(); };
    // 11.2: the request's string m(q), over the path as it goes on the wire and the body's bytes; signed with keys (the
    // fencing headers are sent in every mode: without keys a VIZ receiver refuses them, and both sides report it), with a
    // value of this try alone, drawn here
    // the body goes to the socket as bytes: with a string, Node writes the header block in the string's encoding (UTF-8)
    // together with it, and a header with a character of U+0080 to U+00FF would not travel as the latin1 bytes signed
    const bytes = Buffer.from(body);
    try {
      const url = new URL(`${base.replace(/\/$/, "")}${where}`);
      if (auth.key) headers["viz-try"] = newTry();
      req = (url.protocol === "https:" ? https : http).request(url, { method: "POST", headers });
    } catch { resolve("unwritten"); return; }
    // (before `go` nothing of the request was written: no connection was made, and nobody has it. Heard from the first: an error of a request that nobody hears ends the process)
    req.on("error", () => end(gone ? null : "unsent"));
    // the string is read off the request that Node made, and not off `headers`: Node adds an Authorization for a peer URL with a
    // user and a password, and what a receiver checks is what is sent
    try {
      mq = requestString(req.method, req.path, headerOf(req.getHeaders()), bytes);
      if (auth.key) req.setHeader("viz-signature", signed(mq, auth.key));
    } catch (e) { req.destroy(); throw e; }
    // `timeout` bounds the whole try, the connection included (a socket's own timeout is armed only once it connects)
    deadline = setTimeout(() => { req.destroy(new Error("timeout")); }, Math.min(MAX_WAIT, timeout));
    trying.add(cancel);
    req.on("response", (res) => {
      // the body is kept up to answerCap (its signature covers it), then drained; a response cut before its end is no
      // answer
      const chunks: Buffer[] = [], cap = answerCap(bytes.length);
      let size = 0;
      res.on("data", (c: Buffer) => { size += c.length; if (size <= cap) chunks.push(c); else chunks.length = 0; });
      res.on("error", () => end(null));
      res.on("aborted", () => end(null));
      res.on("close", () => { if (!res.complete) end(null); });
      // (nothing of what a peer answers ends the process: an answer that cannot be read is none)
      res.on("end", () => { try { ended(); } catch { end(null); } });
      const ended = () => {
        const status = res.statusCode ?? 0, body = size <= cap ? Buffer.concat(chunks) : null, unread = body ? {} : { unread: cap };
        const s = senderHeaders(res.headers);
        const from = typeof s === "object" && s.from !== undefined && s.generation !== undefined ? { store: s.from, generation: s.generation, verified: auth.mode === "keys" } : undefined;
        const ra = res.headers["retry-after"], retryAfter = typeof ra === "string" ? { retryAfter: ra } : {};
        const bare = !FENCING.some((n) => res.headers[n] !== undefined);
        // under "none", as built with M4b-1: the fencing headers taken as they come
        if (auth.mode === "none") { end({ status, body, ...unread, bare, ...retryAfter, ...(from ? { from } : {}) }); return; }
        if (bare) { end({ status, body, ...unread, bare, ...retryAfter }); return; }
        const bad = (why: string) => end({ status, body, bare, bad: why, ...retryAfter });
        if (!auth.key) { bad("it carries fencing headers, and this service has no peerAuth keys to verify them"); return; }
        if (!from) { bad("its fencing headers are malformed"); return; }
        const key = auth.peers.get(from.store);
        if (!key) { bad(`its store '${from.store}' is not in peerAuth.peers`); return; }
        if (!body) { bad(`its body is larger than ${cap} bytes, so its signature cannot be verified`); return; }
        const sig = res.headers["viz-signature"];
        if (!verifies(answerString(status, headerOf(res.headers), mq, body), key, typeof sig === "string" ? sig : undefined)) {
          bad(sig === undefined ? "it is not signed" : `its signature does not verify with the key of store '${from.store}': it is not signed with that key, or not for this try, or its service runs a version that signs another string`);
          return;
        }
        end({ status, body, bare, from, ...retryAfter });
      };
    });
    // R6, Fact S: the stop flag is tested in the same synchronous turn as the request's bytes go to the socket (no byte
    // is written before `end`: the headers go with the body)
    const go = () => {
      let on: boolean;
      try { on = !closed && h.live(); } catch { req.destroy(); end("unsent"); return; }
      if (!on) { end("stopped"); req.destroy(); return; }
      gone = true;
      h.away = undefined;
      req.end(bytes);
    };
    req.on("socket", (sock) => { if ((sock as { connecting?: boolean }).connecting) sock.once("connect", go); else go(); });
  });

  /** the tries in flight, each by its cancellation (rule S) */
  const trying = new Set<() => void>();
  /** the pauses between tries: cut short when the adapter closes */
  const pauses = new Pauses();

  /** 11.5: per hand-off its receiver deferred, the ms after which it is handed again */
  const deferrals = new WeakMap<HandOff, number>();
  /** 11.5: the delay a deferral asks for */
  const textOf = (r: Got) => r.body?.toString("utf8");
  const deferralDelay = (r: Got): number => waitAsked(textOf(r), r.retryAfter, retryDelay);
  /** L0-F16: notes on the hand-off of a unit that `r` takes the messages its receiver says it did not take, in the order of
   *  the unit (a unit of one: the body is the delivery), for the runtime to tell the host of once it has settled them */
  const rejections = (r: Got, h: HandOff): void => {
    let body: { outcome?: unknown; error?: unknown; deliveries?: unknown } | null;
    try { body = JSON.parse(textOf(r) ?? "null"); } catch { return; } // (a peer outside VIZ may say anything, or nothing)
    if (typeof body !== "object" || body === null) return;
    const ds = Array.isArray(body.deliveries) ? body.deliveries as ({ outcome?: unknown; error?: unknown } | null)[] : h.messages.length === 1 ? [body] : [];
    const not = h.messages.flatMap((m, k) => (["rejected", "refused"].includes(ds[k]?.outcome as string) ? [{ id: m.id, d: ds[k]! }] : []));
    if (!not.length) return;
    const { d } = not[not.length - 1] as { d: { outcome?: unknown; reason?: unknown; error?: unknown } };
    h.rejected = not.map((x) => x.id);
    h.words = typeof d.error === "string" ? shown(d.error, 300) : `the receiver says '${d.outcome as string}'${d.outcome === "refused" ? ", as past the 'max' of its port" : typeof d.reason === "string" ? `: ${NOT_TAKEN.get(d.reason) ?? shown(d.reason)}` : ""}`;
  };
  /** a field of an answer's JSON body (`code`, `error`), if any */
  const fieldOf = (r: Got, name: "code" | "error"): unknown => { try { return r.body ? (JSON.parse(r.body.toString("utf8")) as Record<string, unknown>)[name] : undefined; } catch { return undefined; } };
  const codeOf = (r: Got): unknown => fieldOf(r, "code");
  const errorOf = (r: Got): string => { const e = fieldOf(r, "error"); return typeof e === "string" ? shown(e, 300) : "no reason given"; };

  /** 11.5: the hand-offs after which another one now would settle nothing: the unit recorded at its receiver with no
   *  record to answer it ("held": not handed again in this run), or refused, which does not settle it (`why`: each wait
   *  twice the one before) */
  const lasting = new WeakMap<HandOff, "held" | { why: string }>();
  /** 11.5: per queue, the unit, by its name, whose rounds are counted */
  const rounds = new Map<string, { unit: string; n: number; told?: true }>();
  /** the rounds an answer that may settle the unit forgot: counted on when the runtime says the unit stays in flight (a
   *  2xx of a stale run of the receiver, a settlement the store cut) */
  const forgotten = new WeakMap<HandOff, { unit: string; n: number; told?: true }>();
  const recall = (h: HandOff) => { const r = forgotten.get(h); if (r && !rounds.has(queueOf(h))) rounds.set(queueOf(h), r); };
  /** by queue: how often the tries of the unit handed there threw each error (`tellsNth`) */
  const threw = new Map<string, { unit: string; n: Map<string, number> }>();
  const queueOf = (h: Pick<HandOff, "entity" | "queue">) => JSON.stringify([h.entity, h.queue.port, h.queue.conv ?? null]);
  /** what the operator needs to end the wait of a unit that no answer settles (OU, 11.5) */
  const settledWith = (h: HandOff) => `the unit is ${h.unit} (its messages: ${h.messages.map((m) => m.id).join(", ")}); the operator settles it by that name with settleUnit, once it is known whether the receiver took it`;
  /** the wait before the unit of `h`, in flight after such a round, is handed again; its round `at` in a row, the second, is
   *  reported, once per unit in a run (`tell`: once the wait is armed, since the host may settle the unit from there) */
  const backoff = (h: HandOff, why: string, at = 2): { ms: number; tell: string | undefined } => {
    const q = queueOf(h), { unit } = h;
    let r = rounds.get(q);
    if (r?.unit !== unit) rounds.set(q, (r = { unit, n: 0 }));
    const first = Math.max(1, retryDelay), wait = first * 2 ** Math.min(r.n, DOUBLINGS);
    if (++r.n < at || r.told) return { ms: wait, tell: undefined };
    r.told = true;
    return { ms: wait, tell: `a hand-off of '${h.entity}' on '${h.queue.port}': its unit stays in flight, and its queue waits behind it: ${why}. It is handed again after longer and longer waits, up to ${first * 2 ** DOUBLINGS} ms (reported once for this unit in this run); ${settledWith(h)}` };
  };

  const refusedWhy = (last: string) => `every try of it was refused or never written (${last}), and it is not settled lost, since an earlier attempt of it may have reached its receiver (Lemma U of durable-proof.md)`;
  /** PUBLISH line 4 to 6: the tries of a hand-off, and the transport's answer */
  const transport = (h: HandOff) => {
    // rule S: after the shutdown nothing is sent or settled (a hand-off then stays in flight, as at a crash)
    if (closed) return;
    turnOf.set(h, ++turns);
    // (of a unit that is over: the operator settled it, say)
    if (threw.get(queueOf(h))?.unit !== h.unit) threw.delete(queueOf(h));
    const base = peerUrl(opts.peers, h.queue.port);
    // with no peer URL, the unit is never written: lost at once (D-FT-1 decides whether it may be settled so)
    if (!base) h.words = "the port has no peer URL";
    // (one that the answer to the message of its step has is no loss: the peer reads it there)
    if (!base && inAnswer.has(h)) readThere.add(h);
    if (!base) { lasting.set(h, { why: refusedWhy("the port has no peer URL") }); h.done("lost"); return; }
    const where = `a hand-off of '${h.entity}' on '${h.queue.port}'`;
    // the transport answers each hand-off once, at the end of its tries: a try without an answer leaves the outcome
    // unknown, the answering run of every try is kept (R3 judges each), a request that cannot be built is never written
    // with `bare`, whether the answer that decides carried no verified fencing headers (the runtime judges the
    // binding again with it at the settlement, 11.2)
    // (an error here is the settlement's, told as it is thrown: another entry may take its object as its own, `isArmingError`)
    // (the count may be of the next unit: the operator may have settled this one while its request was under way)
    const done = (how: Answer, from?: Peer, seen?: Peer[], bare?: boolean) => { if (how !== "unknown" && threw.get(queueOf(h))?.unit === h.unit) threw.delete(queueOf(h)); try { during(where, () => { h.done(how, from, seen, bare); }); } catch (e) { failed(e); } };
    const failed = (e: unknown) => { tell(where, e); };
    // 11.2: the port is bound to a VIZ peer when `peerAuth.ports` names its store, or when the peer the instance has
    // learned binds it (`HandOff.bound`: by `binds`, and unless that peer was learned under "none"); under "none" no
    // port is bound (as built)
    const decl = auth.ports.get(h.queue.port), named = decl !== undefined && decl !== "outside" ? decl : undefined;
    const bound = (auth.mode !== "none" && named !== undefined) || h.bound === true;
    // (the tries begin in a turn of their own, and only once this function has done all else: an error before that sent nothing, and the runtime hears it as the transport's)
    let begins = false;
    const run = Promise.resolve().then(async () => {
      if (!begins) return;
      const seen: Peer[] = [];
      // whether the last answer that refused the unit carried no verified fencing headers (none yet)
      let lastBare = false, last = h.words = "its request cannot be built";
      // each try so far was turned away, so none can have arrived (`HandOff.away`): how the last one was, and whether the answer of one carried no verified fencing headers
      let naked = false;
      const several = h.messages.length > 1;
      /** whether a `serveHttp` can have given an answer: with none of the fencing headers, and on a port on which no VIZ store has answered, also none since the request left (a port bound to a VIZ peer has one, 11.2) */
      const ofServeHttp = (r: Got): boolean => r.bare && runtime.peerOn(h.entity, h.queue.port) === undefined;
      const turned = (how: string, bare: boolean, by = seen) => { naked ||= bare; h.away = { why: `it was turned away at each try (${how})`, seen: by, bare: naked }; };
      for (let k = 0; k < attempts; k++) {
        if (k) {
          if (!h.live()) return;
          await pauses.of(retryDelay, h);
        }
        // the adapter closed during the pause, or the attempt is over: no answer is given (nothing settles), and no request made,
        // which might wait for its connection until its deadline
        if (closed || !h.live()) return;
        let r = await post(h, base);
        // a deferral of a receiver that sends no fencing headers (a `serveHttp`), on a port not bound to a VIZ peer: it
        // proves that the unit was not taken, so it is tried again here, when the receiver asks, outside `attempts`, and is
        // no copy (Q16). A bound port takes no such answer (below). So does the word of a `serveHttp` that refused a step of it, where one can have said it: a later try
        // may be taken, after longer and longer waits, and the host is told (L0-F27 of durable-l0.md)
        while (r && typeof r === "object" && r.bare && !bound) {
          const refused = isRefusal(r.status, textOf(r), several) && ofServeHttp(r);
          if (!refused && !isDeferral(r.status, textOf(r))) break;
          turned(refused ? "the last answer 500, its step refused" : "the last answer 503, deferred", true);
          // (the attempt may be over since the request left, or be in the pause: no answer is given)
          if (!h.live()) return;
          if (refused) {
            const { ms, tell } = backoff(h, `its receiver answers each try that it took none of it, since the step of ${several ? 'a message of it is refused there (500 "refused")' : 'its message is refused there (500 "violation")'}`, REFUSED_TELL);
            if (tell !== undefined) notice(tell);
            // (the host may have settled the unit from that notice)
            if (!h.live()) return;
            await pauses.of(ms, h);
          } else await pauses.of(deferralDelay(r), h);
          if (closed || !h.live()) return;
          r = await post(h, base);
        }
        // the run stopped, or the adapter closed (before the bytes left, or while the answer came: a closed adapter
        // settles nothing, as at a crash): no answer is given
        if (r === "stopped" || closed) return;
        if (r === "unwritten") h.away ??= { why: `it was sent at no try (${last})`, bare: false };
        if (r === "unwritten") continue; // nothing was sent: as with no peer URL, this try reached no receiver
        // a try with no answer may have reached the receiver: the next try would be a copy, which only the runtime's
        // publisher hands, once it has counted it (4.7, Q16). So the outcome is unknown now, and the adapter wakes the
        // publisher after `retryDelay` to hand the unit again; another try follows here only an answer that proves the
        // unit was not taken
        if (r === null) { done("unknown"); return; }
        // (one that made no connection sent nothing, so it is no attempt that a later one copies. It does not count as a refusal either: an outage loses no message)
        if (r === "unsent") { done("unsent"); return; }
        // 11.2: an answer whose fencing headers vouch for nothing, or, on a bound port, any answer not verified (one
        // without fencing headers, an early 404, 405 or 413 included), or verified with the key of another store than
        // the one `ports` names, is no answer: the outcome is unknown, nothing is raised, learned, forgotten or stopped,
        // and the unit is handed again (counted, Q16); it is reported
        const unheard = r.bad ?? (bound && !r.from ? "it carries no fencing headers, and the port is bound to a VIZ peer"
          : named !== undefined && r.from && r.from.store !== named ? `it is of store '${r.from.store}', and peerAuth.ports binds the port to '${named}'` : undefined);
        if (unheard !== undefined) {
          notice(`${where} got an answer ${r.status} that asserts nothing (${unheard}): its outcome is unknown, and it is handed again`);
          done("unknown");
          return;
        }
        // 11.5: a 503 (a deferral) or a 403 runtime.peer_unauthenticated of a VIZ receiver keeps the unit in flight,
        // outside the tries, never settled lost; it is handed again at the deferral's instant, or after retryDelay
        if (r.from && (r.status === 503 || (r.status === 403 && codeOf(r) === PEER_UNAUTHENTICATED))) {
          if (r.status === 403) notice(`${where}: the receiver (store '${r.from.store}') could not authenticate this store (403 ${PEER_UNAUTHENTICATED}): check the peerAuth keys of both sides; the unit stays in flight, and is handed again`);
          deferrals.set(h, r.status === 503 ? deferralDelay(r) : retryDelay);
          turned(r.status === 503 ? "the last answer 503, deferred" : `the last answer 403 ${PEER_UNAUTHENTICATED}`, false, [...seen, r.from]);
          done("deferred", r.from);
          return;
        }
        // D-FT-1: a VIZ receiver's 500 runtime.recorded_not_run says that it has recorded ids of the unit and has no
        // record to answer it from (Q10): no proof that the unit was not taken, so the outcome is unknown (the attempt was
        // answered with the peer's headers all the same: Q16's `heard`), and it is reported. A `serveHttp` says it too (L0-F27 of durable-l0.md), with no
        // fencing headers, so anything on the way could: its word is taken only where a `serveHttp` can have said it (`ofServeHttp`), of one message as of several (L0-F29). Anywhere else it is a 500 as any other, below
        if (r.status === 500 && codeOf(r) === RECORDED_NOT_RUN && (r.from || ofServeHttp(r))) {
          // (where the unit was settled before this came, by a later message of the peer say, there is no wait to tell of)
          if (!h.live()) { done("unknown", r.from, undefined, !r.from); return; }
          // the unit is held, not handed again in this run. The record of a durable receiver never comes back, so no later answer of it can differ: a hand-off of the unit would only be
          // counted, or run it again once its ids leave the ids kept (OP-4). A `serveHttp` has its records in memory: one that was started again would run the unit whole, also what ran
          // before. So in both cases the operator says what became of it (`settleUnit`), or the next run of this service hands it once more
          notice(`${where}: the receiver${r.from ? ` (store '${r.from.store}')` : ""} has recorded ids of the unit, and has no record to answer it from (500 ${RECORDED_NOT_RUN}): the unit's outcome is unknown, and stays so; it is not handed again in this run, and its queue waits behind it (never settled lost); ${settledWith(h)}`);
          h.hold();
          lasting.set(h, "held");
          done("unknown", r.from, undefined, !r.from);
          return;
        }
        // a unit, of one message too, is taken in one commit or not at all: only a 2xx answer takes it, and says of each
        // message what became of it (a refusal, or a 307 or 308, which is not followed, takes nothing; the unit is handed
        // again, then lost). A 412 stops the run
        // only from a VIZ receiver (Lemma AP (b): with keys, a verified answer); without fencing headers, outside
        // "none", it is a receiver outside VIZ's refusal
        const how = r.status === 412 && (r.from || auth.mode === "none") ? "fenced" : r.status >= 200 && r.status < 300 ? "taken" : null;
        // the answer's own words name the fence, which the operator needs to start a run above it: the runtime gives them
        // in its notice, once it has judged the answer (one of a stale run of the receiver stops nothing, R3)
        if (how === "fenced") h.words = `412, ${errorOf(r)}`;
        if (how === "taken") {
          h.words = undefined;
          rejections(r, h);
          // (L0-F27, "Its size": the status alone settles the unit. Of a message alone such an answer says that it was taken: a VIZ receiver says less of one that was not)
          // The runtime tells the host, where it settles the unit by it: not where the answer is none (of a stale run of the receiver, R3), or the peer's message settled the unit before
          if (r.unread !== undefined && several) { h.unread = true; h.words = `the answer is a ${r.status} of more than ${r.unread} bytes, which is the most that is read here (a larger 'maxBody' of this service reads more)`; }
        }
        const r0 = how && rounds.get(queueOf(h));
        if (r0 && r0.unit === h.unit) { forgotten.set(h, r0); rounds.delete(queueOf(h)); }
        if (how) { done(how === "taken" && h.messages.some((o) => o.answers) && isAbsent(r.status, textOf(r)) ? "absent" : how, r.from, undefined, !r.from); return; }
        // D-FT-1: only an answer that proves the unit not taken is a refusal: a 307, 308 or 4xx, or any other answer of a durable
        // receiver (its fencing headers: it never refuses past its take point, it closes the connection instead); a
        // 5xx of a receiver outside VIZ may come after it took the unit, so it counts as no answer (outcome unknown)
        if (r.status >= 500 && !r.from) { done("unknown"); return; }
        // (F9', 9.2: the broker has the message and refuses this answer to its delivery, on each try)
        if (r.status === 410 && !r.from && h.messages.some((o) => o.answers)) { h.words = "the broker has the message, and does not take this answer to its delivery (410)"; done("kept", undefined, undefined, true); return; }
        // (nor does another redirect say so. No later one would: each wait is twice the one before, and the operator is told)
        if (vagueRedirect(r.status) && !r.from) {
          lasting.set(h, { why: `it was answered ${r.status}, a redirect (not followed), which does not say whether its receiver took it` });
          done("unknown");
          return;
        }
        if (r.from) seen.push(r.from);
        lastBare = !r.from;
        const code = codeOf(r);
        // (L0-F28 of durable-l0.md: such a peer answers each message alone with 200, so the number alone does not say what is wrong)
        const oneByOne = !r.from && several && (r.status === 404 || r.status === 405) ? "; a receiver that takes one message in each request, and has no path for a unit of several, answers so" : "";
        last = h.words = `the last answer ${r.status}${typeof code === "string" ? ` ${shown(code)}` : ""}${oneByOne}`;
        turned(last, lastBare);
      }
      lasting.set(h, { why: refusedWhy(last) });
      // `lost` carries the last answering run (R3: its store's generation is taken) and every earlier one: an answer of
      // a stale generation, at any try, makes the outcome unknown
      // (and whether the last answer itself carried no verified fencing headers: the binding judged again, 11.2)
      done("lost", seen[seen.length - 1], seen.slice(0, -1), lastBare);
    }).catch((e) => {
      // (the unit is handed again after `retryDelay`, and may throw so each time)
      const q = queueOf(h);
      if (!threw.has(q)) threw.set(q, { unit: h.unit, n: new Map() });
      if (tellsNth(threw.get(q)!.n, e)) failed(e);
      if (!closed) done("unknown");
    }).finally(() => { sending.delete(run); }); // (`done` tells its own. An error here left no answer: the unit would stay in flight, and nobody hand it again)
    sending.add(run);
    begins = true;
  };

  /** an error of the clock for a timer once the adapter is closed, which that reading may have done: it is told nowhere. For
   *  another entry (`unarmed`), one of a reading to arm a timer alone: any other reading refuses the entry's own work */
  const late = (e: unknown): boolean => closed && runtime.isClockError(e);
  const unarmed = (e: unknown): boolean => closed && runtime.isArmingError(e);
  /** writes the errors of an entry to standard error: its own (`own` false: an answer tells it), and those that came with
   *  it. The run's stop is not an error to tell */
  /** (another run's stop, that a function of the host let through, is an error of the host) */
  const ended = (e: unknown): boolean => isA(e, RunStopped) && runtime.isStopped;
  const tell = (where: string, e: unknown, own = true) => {
    const room = roomFor();
    errorsOf(e).forEach((x, k) => { if ((k || own) && !ended(x) && !unarmed(x) && !(restarting && isA(x, StoreBreach) && toldNow.has(heldBy(x, "result") as object))) line(() => `viz runtime: ${where}${k ? ", another error with it" : ""}: ${say(x, room)}`); });
  };
  // (the durable runtime takes the errors of the other hooks after its commit, rule H, and tells them with the entry's)
  const apart = new Apart();
  const { guarded, within, during } = hookGuard(opts, apart, (e) => ended(e) || isA(e, StoreBreach));
  const told = new Told(guarded);
  /** a hook called after the commit. The restart is no step: what one throws there ends it, or is told as its error */
  const after = (hook: string, args: unknown[], call: () => void, then?: string): void => { if (restarting) call(); else guarded(hook, args, call, then); };
  // timers on the runtime's clock, as the 0.1 adapter arms them
  const report = (e: unknown, t: Scheduled, room?: Room, comes = false) => {
    if (!ended(e)) reportOf(opts, t, e, room, comes);
  };
  const arm = (t: Scheduled) => {
    if (closed) return;
    unarm(t);
    // the host's clock may throw (its error goes to the step that schedules: the runtime throws it at the step's end)
    // or close the adapter: nothing is armed after a close
    let now: number;
    // (the timer is due and not armed: the instance owes it)
    try { now = runtime.now(true); } catch (e) { runtime.owe(t.entity); throw e; }
    hold(t, t.at - now, armedNow());
  };
  /** the one handle of `t`, whose deadline is `left` ms away by the clock (none after close, nor once a step that the
   *  host's clock took has armed the timer anew) */
  const hold = (t: Scheduled, left: number, a: Armed) => {
    const name = scheduledName(t);
    if (closed || timers.has(name)) return;
    timers.set(name, setTimeout(() => {
      timers.delete(name);
      if (closed) return;
      // here no step is there to take a clock that throws: it is reported, and the timer is not fired
      let now: number;
      // (the timer is still due: the instance owes it, and a wake after `retryDelay` arms it again)
      try { now = runtime.now(); } catch (e) { if (closed) return; report(e, t); runtime.owe(t.entity); return; }
      if (closed) return;
      if (t.at - now > 0) { hold(t, t.at - now, a); return; }
      const errors: unknown[] = [], hooks = (comes = false) => { for (const e of errors) report(e, t, undefined, comes); };
      const refusal = (d: Delivery | undefined) => { if (d?.outcome === "violation" && d.violation && !told.has(d.violation)) report(new RefusedStep(d.violation), t, undefined, notFresh(d)); };
      // (held first, then reported, as in `serveHttp`. The instance owes nothing here: the step is made again by itself)
      const again = () => { hold(t, Math.max(1, retryDelay), armedNow()); };
      unreturned.delete(runtime);
      try {
        const d = within(errors, () => ("timer" in t ? runtime.fire(t.entity, t.timer, t.generation, t.key) : runtime.timeout(t.entity, t.port, t.msg, t.generation, t.key)));
        if (notFresh(d)) again(); else cutsEnd(opts, t);
        hooks();
        // a timer's step has no caller: its breaches went to onBreach (the host's, or the adapter's own), and, without
        // onViolation, its refusal is reported here
        refusal(d);
      } catch (e) {
        // a step that threw after its monitors found a breach (a hook that threw, say): the breach went to onBreach;
        // its cause, and the errors of the host's callbacks with it, are reported here
        const room = roomFor(), all = errorsOf(e), comes = all.some(ownError), its = unreturned.get(runtime) as Delivery | undefined;
        if (notFresh(its)) again();
        hooks(comes);
        cutBefore(t.entity, e);
        all.forEach((x, k) => { if (!late(x)) report(!k || isA(x, Error) ? x : new Error(plain(`a callback of the host threw ${say(x, room)}`)), t, room, comes); });
        refusal(its);
      }
    }, partOf(a, left, Math.max(1, retryDelay))));
  };
  const unarm = (t: Scheduled) => { const h = timers.get(scheduledName(t)); if (h) { clearTimeout(h); timers.delete(scheduledName(t)); } };
  // a wait longer than a timer's longest (MAX_WAIT) is armed in parts, each at most MAX_WAIT, so that the wake comes no
  // earlier than `ms` after it is armed (11.5: a deferral's instant is kept, whatever its length)
  // rule O of durable-proof.md 3.9: an entry that an error of the store or of the clock cuts, whichever it is (a request,
  // a timer, a settlement, a wake, the restart), may have left a timer not armed, a breach not reported or a unit not
  // handed, and no one else wakes the instance before its next step: the runtime says so (`onOwed`), and a wake is
  // armed after `retryDelay` (one such wake per instance at a time, so that they never pile up; none after the run's
  // stop, nor on a quarantined instance, on which nothing is done, Q12)
  const again = new Set<string>();
  /** the same for an error of the runtime itself that came before the entry had begun, so that nothing marked the instance */
  const cutBefore = (entity: string, e: unknown) => { if (errorsOf(e).some(ownError) && !runtime.owing(entity)) runtime.owe(entity); };
  const rewake = (entity: string) => {
    if (closed || runtime.isStopped || runtime.quarantined(entity) || again.has(entity)) return;
    wake(entity, retryDelay, () => { again.delete(entity); });
    again.add(entity); // (after it: where it cannot be planned, the next mark plans it)
  };
  const wake = (entity: string, ms: number, before: () => void): (() => void) => {
    const its: { timer?: ReturnType<typeof setTimeout> } = {};
    const part = (left: number) => {
      if (closed) return;
      const step = Math.min(MAX_WAIT, left);
      its.timer = setTimeout(() => {
        if (closed) return;
        if (left - step > 0) { part(left - step); return; }
        wakes.delete(its);
        before();
        const where = `a wake of '${entity}'`;
        try { during(where, () => { runtime.wake(entity); }); } catch (e) { cutBefore(entity, e); tell(where, e); }
      }, step);
    };
    // (kept before it is planned: no timer lives that the close, or a later wait of its queue, does not know)
    wakes.add(its);
    part(ms);
    return () => { clearTimeout(its.timer); wakes.delete(its); };
  };
  // 11.5: a unit that stays in flight is held, and one wake of its queue is to come, which releases it: the last attempt
  // moves it to its own wait after itself (what an earlier attempt asked for is taken back, its hold with it), so that
  // the wakes of a queue never add up. No other wake hands the unit sooner: neither rule O's nor another queue's.
  // (Except where an error of the runtime itself cuts the answer before its wait is planned: the unit is held by nothing then, and rule O's wake hands it, after `retryDelay`)
  const waits = new Map<string, { turn: number; end: () => void }>();
  /** the hand-offs in their order: an attempt may be reported after a later one of its queue (the host has the unit handed
   *  again from the notice of the earlier one's answer, and that hand-off is refused at once) */
  const turnOf = new WeakMap<HandOff, number>();
  let turns = 0;
  const wait = (h: HandOff, ms: number, hold: () => () => void) => {
    let stop = () => {}, release = () => {};
    try {
      release = hold(); // (here, so that no error comes between the hold and what lets it go)
      const q = queueOf(h), turn = turnOf.get(h)!;
      // (the later attempt's wait stands: this one has no hold left)
      if ((waits.get(q)?.turn ?? 0) > turn) return;
      waits.get(q)?.end();
      waits.set(q, { turn, end: () => { stop(); release(); } });
      stop = wake(h.entity, ms, () => { waits.delete(q); release(); });
    } catch (e) { // (rule O: an error of the runtime itself, and no wake is to come that releases the unit: the instance is owed, and the wake that pays it finds no hold)
      release();
      throw e;
    }
  };

  let restarting = false;
  /** the store breaches written while the restart runs: each once, also when a callback lets it through to the restart's end */
  const toldNow = new WeakSet<object>();
  const named = opts.authenticate !== undefined, goOn = opts.unnamedCallers ?? false;
  if (typeof goOn !== "boolean") throw new TypeError("unnamedCallers is true or false");
  // (before the options, which read it: whatever reads all of them early finds no frontend yet, and no error)
  let front: ReturnType<typeof frontendOf> = null;
  const runtime: DurableRuntime = new DurableRuntime(generated, optionsOver(opts, {
    // PO11: the host's onBreach, or the adapter's own (see Breaches above); and the host's timers, or the adapter's
    onBreach: (x: string, breach: string[], d?: Delivery, id?: string) => { after("onBreach", [x, breach], () => { (opts.onBreach ?? breachToStderr).call(opts, x, breach, d, id); }); },
    get onViolation() { return told.by(opts, opts.onViolation); },
    // Q12: a breach the restart finds has no caller to throw it to: with no onStoreBreach it is written here. (One found later is
    // written by the entry that met it: a request, a timer, a wake, a settlement)
    get onStoreBreach() {
      const hook = opts.onStoreBreach;
      if (hook) return (x: string, b: StoreBreach["result"]) => { hook.call(opts, x, b); };
      return restarting ? (x: string, b: StoreBreach["result"]) => { toldNow.add(b); line(() => `viz runtime: the restart: ${new StoreBreach(x, b).message}`); } : undefined;
    },
    // (an error of the clock, as the adapter arms a timer itself, is the entry's: the instance then owes the timer)
    schedule: (t: Scheduled) => { const arms = opts.schedule; if (arms) after("schedule", [t], () => { try { arms.call(opts, t); } catch (e) { runtime.notTaken(t); throw e; } }, UNARMED_KEPT); else arm(t); },
    unschedule: (t: Scheduled) => { cutsEnd(opts, t); const drops = opts.unschedule; if (drops) after("unschedule", [t], () => { drops.call(opts, t); }); else unarm(t); },
    transport,
    // 11.5: a unit held is not woken; one that goes on being refused is held between its rounds, a step's hand-off
    // included; any other waits `retryDelay`, unless a step taken hands it before
    onUnknown: (x: string, h: HandOff) => {
      recall(h);
      const l = lasting.get(h);
      if (l === undefined) wait(h, retryDelay, () => h.hold(true));
      else if (l !== "held") {
        const { ms, tell } = backoff(h, l.why);
        wait(h, ms, () => h.hold());
        if (tell !== undefined) notice(tell);
      }
      opts.onUnknown?.(x, h);
    },
    onOwed: (x: string) => { rewake(x); opts.onOwed?.(x); },
    // 11.2: the binding of a port a learned peer binds, judged again at the settlement, and its notice
    binds,
    onNotice: notice,
    get hidesInferred() { return front !== null; },
    // item 9 (item9-proof.md 3.13)
    unnamedCallers: named ? undefined : goOn,
    // 11.5: a deferred unit is released, and its publisher woken, at the instant its receiver asked for
    onDeferred: (x: string, h: HandOff, release: () => void) => { wait(h, deferrals.get(h) ?? retryDelay, () => release); opts.onDeferred?.(x, h, release); },
  }), {
    ...internal,
    // (each conversation whose unit was deferred or refused, or threw, and was settled another way, would leave its counts, and its wait until that passed. The wait's wake was
    // to hand that unit again: what the instance owes has a wake of its own, `rewake`, and each other queue's unit its own wait)
    emptied: (entity, queue) => {
      const q = queueOf({ entity, queue });
      rounds.delete(q);
      threw.delete(q);
      waits.get(q)?.end();
      waits.delete(q);
    },
  });
  auth = authOf(opts.peerAuth, (p) => runtime.inner.service.portByName.has(p));
  // item 9 (item9-proof.md 3.11): the checks of the requests of a program with reads or senders, or whose host tells its callers apart
  front = frontendOf(runtime.inner.service, opts, () => ({ runtime: runtime.inner, closed: () => closed || runtime.isStopped, maxBody, readBody, statusOf, keyTaken: () => undefined, violation: peerViolation,
    // (a breach always goes to onBreach, the host's or the adapter's own)
    told: (x) => Array.isArray(x) || told.has(x), refused: (v) => new RefusedStep(v), within }), "serveDurable");
  /**
   * Rule S, the shutdown (a restart that fails, a server that cannot listen, `close`), here and only here: `closed` is
   * set, so that nothing more is armed, sent or settled (a try not yet written is stopped at its socket, an answer that
   * comes after it settles nothing, a timer's callback dispatches nothing); every pause between tries is cut, every
   * try in flight cancelled (its request destroyed, its deadline cleared), every timer and wake cleared.
   */
  const quiesce = () => {
    closed = true;
    for (const c of [...trying]) c();
    pauses.cut();
    for (const h of timers.values()) clearTimeout(h);
    timers.clear();
    for (const w of wakes) clearTimeout(w.timer);
    wakes.clear();
  };
  // a restart that fails (fenced at its fence, by a check, or by an error of the host) leaves nothing armed. One that has
  // checked every instance, and whose store or clock then threw on one, is made: that instance is owed (rule O), and is
  // woken after `retryDelay`; the others are served
  restarting = true;
  try { runtime.start(); } catch (e) {
    if (!runtime.isStarted || runtime.isStopped || !runtime.isOwedError(e)) { quiesce(); throw e; }
    tell("the restart, on an instance recovered later", e);
  } finally { restarting = false; }
  // 11.2: the store's id goes in every answer's Viz-Store, signed; one that does not travel as it is would be read
  // otherwise by every peer (no answer would verify, and R3's fence and R4's echo would name another store)
  if (!travels(runtime.storeId)) { quiesce(); throw new Error(`the store's id ${JSON.stringify(runtime.storeId)} does not travel as it is in an HTTP header (${untravelled(runtime.storeId)}): serveDurable does not start`); }
  // 11.2: the store's id and public key, for the peers' configuration; or the opt-out, which leaves OI-13 open
  if (auth.mode === "keys") notice(`peerAuth: this store's id is '${runtime.storeId}', and its public key (Ed25519) is`, String(auth.pub!.export({ type: "spki", format: "pem" })).trim());
  else if (auth.mode === "none") notice("peerAuth is \"none\": the fencing headers are taken from any client, unauthenticated, so a forged one can raise a fence or lift a hold (OI-13 of item9-proof.md open; durable-op6.md 11)");

  // 11.2: a request refused with 403 is reported here too (the sender reports its answer): once in a run per store and
  // cause, and for stores not in `peers`, whose ids anyone can make up, for the first STRANGERS pairs only
  const refusedOnce = new Set<string>();
  let strangers = 0;
  const reportRefused = (store: string, cause: string, why: string) => {
    const known = auth.peers.has(store);
    if (!known && strangers > STRANGERS) return;
    const k = JSON.stringify([store, cause]);
    if (refusedOnce.has(k)) return;
    if (!known && ++strangers > STRANGERS) { notice(`more requests with fencing headers refused (403 ${PEER_UNAUTHENTICATED}), of stores not in peerAuth.peers: not reported again in this run`); return; }
    refusedOnce.add(k);
    notice(`a request with the fencing headers of store ${shown(store)} refused (403 ${PEER_UNAUTHENTICATED}): ${why}; if it is a peer of this service, check the peerAuth of both sides (reported once in this run)`);
  };

  /** item9-proof.md 3.11, 7: the first request of a run without `authenticate` that is refused for an id on record under a caller is told to the
   *  operator, after its answer (what the host does from a notice may take an input, past which nothing is refused) */
  let toldOfRetry = named;
  const unnamedRetry = (e: ReceivedBefore) => {
    if (toldOfRetry) return;
    toldOfRetry = true;
    queueMicrotask(() => { notice(`a request on '${e.port}' of '${e.entity}' was refused (409 runtime.received_before): its id is on record under a caller, from a run whose host gave 'authenticate', and this one's does not. Every such retry is refused until the host gives it again (reported once in this run)`); });
  };
  /** the answer to an error of the runtime that a caller is told by a code, in the new order: nothing of it is of another caller, and
   *  `own`, whether the host is to be told the error itself (else the runtime told it, or it is an answer like another). `entered`: the
   *  runtime was given the message (before, a breach is of its sender) */
  const failure = (e: unknown, entity: string): { status: number; body: Record<string, unknown>; headers?: Record<string, string>; own?: boolean } | "stopped" | undefined => {
    const cause = causeOf(e);
    if (keyTaken(e, runtime.inner, entity)) return { status: 409, body: KEY_TAKEN_ANSWER };
    // (one that a function of the host let through refused what the host asked, and not this request)
    if (!runtime.isOwn(e, entity)) return undefined;
    if (isA(e, RunStopped)) return "stopped";
    if (isA(e, StaleGeneration)) return { status: 412, body: { outcome: "fenced", error: `a message of generation ${e.generation} of a store whose generation ${e.fence} was taken before` } };
    if (isA(e, OverCapacity)) return { status: 422, body: { outcome: "refused", code: UNIT_OVER_CAPACITY, error: "the unit has more messages than the port keeps ids" } };
    if (isA(e, OtherRules) && heldBy(e, "runtime") === runtime.inner) return { status: 503, body: { outcome: "refused", code: e.code, error: "the instance is stored under other rules of a time zone: only another version of the service can go on with it" }, headers: { "retry-after": STORED_RULES_WAIT } };
    if (isA(e, IdReuse)) return { status: 409, body: { outcome: "rejected", code: "runtime.id_reuse", error: "the id names another request" } };
    if (isA(e, ReceivedBefore)) { unnamedRetry(e); return { status: 409, body: { outcome: "unknown", code: "runtime.received_before", error: "a request with this id was received when the service told its callers apart otherwise than now: it is not run, and what became of the first one is not told" } }; }
    if (runtime.recordedNotRun(e, entity)) return { status: 500, body: { outcome: "error", code: RECORDED_NOT_RUN, error: "the id is on record, and no answer to this request is" } };
    if (runtime.isOwn(cause, entity) && (isA(cause, StoreBreach) || isA(cause, Quarantined))) return { status: 500, body: { outcome: "error", error: "the instance is quarantined after a store breach" }, own: isA(cause, Quarantined) || heldBy(cause, "hookFailed") === true };
    return undefined;
  };
  /** the entry of a request in the new order (item9-proof.md 3.11, 6 to 8): its ids are of its caller, when the host
   *  tells callers apart, in a form that no request can give as its own id (it begins with a line feed) */
  const take = (t: Taken, ack: (status: number, body: Record<string, unknown>, headers: Record<string, string>) => void): void => {
    const { entity, port, msgs, by, sender: { from } } = t, bare = msgs.flatMap((m) => (m.id === undefined ? [] : [m.id]));
    const ids = by ? bare.map((id) => `\n${JSON.stringify([...by, id])}`) : bare, named = by !== undefined;
    const asks = { ...t.sender, ...(t.key !== undefined ? { key: t.key } : {}), ...(t.from ? { sender: by![0] } : {}),
      ...(bare.length ? { content: msgs.map((m) => contentOf(runtime.inner, port, by ?? null, m)) } : {}), ...(named && bare.length ? { callers: true } : {}), ...beforeOf(runtime.inner, port, msgs, named) };
    const headers = (d: Delivery | undefined, replayed: boolean | undefined) => ({ ...(d ? retryAfterOf(d) : {}), ...placesHeader(d?.places), ...(replayed ? { "idempotent-replayed": "true" } : {}) });
    // (what `ack` is given is a copy: the host's hooks had the delivery that the entry returns, or leaves when it throws a hook's error)
    let fresh = false, its: Delivery | UnitAnswer | undefined;
    unreturned.delete(runtime);
    try {
      if (t.unit || (!t.report && from !== undefined && bare.length)) {
        its = runtime.receiveUnit(entity, port, msgs.map((m, k) => ({ msg: m.msg, values: m.values, id: ids[k], ...t.send })), { ...asks, ack: (a, replayed) => {
          const late = a.turned?.outcome === "deferred" ? a.turned : undefined, status = unitStatus(a);
          fresh = !replayed;
          ack(status, t.unit ? { outcome: a.outcome, ...(late?.reason === "retention" ? { retry_in: late.retryIn } : {}), deliveries: toldOf(a.deliveries, a.turned !== undefined, t.body) } : a.deliveries[0] ? t.body(a.deliveries[0]) : { outcome: a.outcome }, headers(late, replayed));
        } });
        return;
      }
      const m = msgs[0];
      if (t.report) {
        its = runtime.deadLetter(entity, port, m.msg, m.values, { id: ids[0], ...(t.key !== undefined ? { key: t.key } : {}), ...(t.from ? { sender: by![0] } : {}), ...t.send, ...t.report, ack: (d) => {
          fresh = true;
          ack(statusOf(d), t.body(d), headers(d, false));
        } });
        return;
      }
      its = runtime.receive(entity, port, m.msg, m.values, { ...asks, ...t.send, ...(bare.length ? { id: ids[0] } : {}), retry: bare.length > 0 && t.provided, ack: (d, replayed) => {
        fresh = !replayed;
        ack(statusOf(d), t.body(d), headers(d, replayed || d.replayed));
      } });
    } finally {
      its ??= unreturned.get(runtime) as Delivery | UnitAnswer | undefined;
      if (fresh && its) for (const d of "deliveries" in its ? its.deliveries : [its]) t.met(d);
    }
  };

  const server = http.createServer((req, res) => {
    // a run that has stopped answers nothing (R6): the connection is closed
    const dropped = () => closed || runtime.isStopped;
    if (dropped()) { req.socket.destroy(); return; }
    let answered = false, given = false;
    const vizHeaders = () => ({ "viz-store": runtime.storeId, "viz-generation": String(runtime.g) });
    /** 11.2: the request's string m(q), once its body is read whole; with keys, every answer from then on is signed over
     *  a(q, r), and the answers before (404, 405, 413) carry no fencing header and no signature */
    let mq: Buffer | undefined;
    // every answer tests the run's stop flag in the same synchronous turn as it is written (R6, Fact S): an
    // acknowledgement inside the runtime's effect, which tested it already, and every other answer here
    // D-FT-1, the take point: the runtime's count of inputs taken (`takesBegun`), read just before the entry. Past it
    // (the entry began the commit of its input, or found it in the response index) the input may be taken: only the
    // entry's own answer (`fromAck`) may then refuse it; any other failure closes the connection, so that the sender
    // sees no answer (its outcome unknown) rather than a refusal it would take for proof the input was not taken
    let begun: number | undefined;
    const reply = (status: number, body: unknown, headers: Record<string, string> = {}, fromAck = false) => {
      if (answered) return;
      answered = true;
      if (dropped()) { req.socket.destroy(); return; }
      if (!fromAck && (status < 200 || status >= 300) && begun !== undefined && runtime.takesBegun !== begun) { req.socket.destroy(); return; }
      const text = Buffer.from(JSON.stringify(body));
      const keyed = auth.mode === "keys";
      const hs: Record<string, string> = { "content-type": "application/json", ...(keyed && !mq ? {} : vizHeaders()), ...headers };
      if (keyed && mq) hs["viz-signature"] = signed(answerString(status, headerOf(hs), mq, text), auth.key!);
      res.writeHead(status, { ...hs, "content-length": String(text.length) });
      lastOf(req, res, text, headers);
      given = true;
    };
    const safe = boundary(req, res, opts, (status, body) => { reply(status, body); });
    safe(() => { serve(safe); })();
    function serve(safe: Safe): void {
    /** 11.2, 11.6 steps 4 and 5: the sender's fencing headers, their form, and who sent them; undefined when that was answered */
    const peerOf = (mq: Buffer) => {
      const sender = senderHeaders(req.headers);
      if (typeof sender === "string") { reply(400, { error: sender }); return; }
      // 11.2, 11.6 step 5: the peer's signature, before anything else of the request is used (its JSON, its fields, the
      // runtime's entry): a function of the request and the configuration, which reads no instance and no store and
      // records nothing. A signature with nothing to authenticate is refused (400), as a part of the fencing headers is
      const sig = req.headers["viz-signature"];
      if (sender.from === undefined) {
        if (sig !== undefined) { reply(400, { error: "Viz-Signature without the fencing headers it would authenticate" }); return; }
      } else if (req.headers.origin !== undefined) {
        // (OI-13 (b): no VIZ peer is a browser's page. The answer keeps the sender's unit in flight, 11.5; it is of any mode)
        reply(403, { outcome: "refused", code: PEER_UNAUTHENTICATED, error: "a request with fencing headers has no Origin" });
        reportRefused(sender.from, "origin", "the request has an Origin: no VIZ peer sends one, so a page sent it, or a proxy added it");
        return;
      } else if (auth.mode !== "none") {
        const key = auth.peers.get(sender.from);
        const no = (cause: string, text: string) => ({ cause, text });
        const why = auth.mode === "default" ? no("no keys", "this service takes the fencing headers only from an authenticated VIZ peer, and has no peerAuth keys")
          : sig === undefined ? no("unsigned", "the request carries fencing headers and no Viz-Signature")
          : !key ? no("not a peer", "its store is not in peerAuth.peers")
          : !TRY.test(headerOf(req.headers)("viz-try") ?? "") ? no("no try", "the request is signed and carries no Viz-Try of 32 hex digits, which the string signed holds: its service signs an earlier form of that string; both sides must run versions that sign the same one")
          : !verifies(mq, key, typeof sig === "string" ? sig : undefined) ? no("signature", "its signature does not verify with the key peerAuth.peers binds to its store") : undefined;
        // (answered first: a host that delivers from the notice takes an input, after which `reply` refuses nothing)
        if (why !== undefined) { reply(403, { outcome: "refused", code: PEER_UNAUTHENTICATED, error: why.text }); reportRefused(sender.from, why.cause, why.text); return; }
      }
      return sender;
    };
    if (front) {
      let version = 0;
      front(req, res, safe, {
        reply: (status, body, headers) => { reply(status, body, headers); },
        fenced: FENCING.some((n) => req.headers[n] !== undefined),
        peer: (raw) => {
          mq = requestString(req.method ?? "", req.url ?? "", headerOf(req.headers), raw);
          const sender = peerOf(mq);
          if (!sender) return undefined;
          if (sender.from === undefined || auth.mode !== "keys") return { sender, headers: req.headers };
          return { sender, store: sender.from, headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => SIGNED.includes(k))) };
        },
        authorize: (entity, port, event, by) => { runtime.authorize(entity, port, event, by); },
        ownConversation: (entity, port) => runtime.ownConversation(entity, port),
        read: (entity, port, read, args, by) => { const r = runtime.read(entity, port, read, args, by); version = r.version; return r.value; },
        version: () => version,
        places: (entity, port) => runtime.places(entity, port),
        failed: (e, entity) => failure(e, entity),
        take: (t) => { begun = runtime.takesBegun; take(t, (status, body, headers) => { reply(status, body, headers, true); }); if (!answered) reply(500, { outcome: "error", error: "the message was not answered" }); },
      });
      return;
    }
    const path = (req.url ?? "").split("?")[0];
    const report = REPORT.exec(path), single = report ?? PATH.exec(path), places = single?.[3] === PLACES && req.method === "GET", unit = single ? null : UNIT_PATH.exec(path);
    if (!single && !unit) { reply(404, NOT_FOUND); return; }
    if (req.method !== "POST" && !places) { reply(405, { error: "only POST" }, { allow: "POST" }); return; }
    readBody(req, maxBody, safe, () => reply(413, { error: `the body is larger than ${maxBody} bytes` }, { connection: "close" }), (raw) => {
      if (dropped()) { req.socket.destroy(); return; }
      mq = requestString(req.method ?? "", req.url ?? "", headerOf(req.headers), raw);
      begun = runtime.takesBegun; // (from here to the entry, nothing runs another entry: one synchronous turn)
      const m = (single ?? unit)!;
      let entity: string, port: string, msg = "";
      try { [entity, port] = [m[1], m[2]].map(decodeURIComponent); if (single) msg = decodeURIComponent(m[3]); } catch { reply(400, { error: "bad path" }); return; }
      if (instanceTooLong(entity)) { reply(400, { error: `the name of the instance is longer than ${MAX_INSTANCE_BYTES} bytes of UTF-8` }); return; }
      const p = runtime.inner.service.portByName.get(port);
      if (!p) { reply(400, { error: `no port '${port}'` }); return; }
      if (unit && runtime.inner.service.broker?.[port]?.deadLetter !== undefined) { reply(404, noUnits(port)); return; }
      const sender = peerOf(mq);
      if (!sender) return;
      const ckey = req.headers["conversation-key"];
      const key = typeof ckey === "string" ? { key: ckey } : {};
      // (a durable sender reads the outcome alone)
      const reader: Reader | undefined = sender.from === undefined ? {} : undefined;
      /** the entry of the request, whose hooks' errors and refused steps go to the host, as in every way to serve. `once`: the same request again has no answer from the record */
      const enter = (entry: () => Delivery | UnitAnswer, once = false): void => {
        const errors: unknown[] = [], where = { method: "POST", entity, port, event: msg };
        let its: Delivery | UnitAnswer | undefined;
        unreturned.delete(runtime);
        try { its = within(errors, entry); } finally {
          // (its step may have been committed, and an error after it, of the store say, have cut the answer: what it sent is handed later than this)
          if (once && reader && !given) reader.unread = true;
          // (an entry that throws a hook's error leaves its delivery, as in `take`; read first: the host may take a step as it is told)
          its ??= unreturned.get(runtime) as Delivery | UnitAnswer | undefined;
          for (const e of errors) reportTo(opts, e, path, where);
          for (const d of its ? ("deliveries" in its ? its.deliveries : [its]) : []) tellRefused(opts, told, d, path, where);
        }
      };
      let text: string, body: unknown;
      const unread = (e: unknown) => {
        const its = wordOfBody(e);
        reply(400, { error: its ?? BODY_FAILED });
        if (its === undefined) reportTo(opts, e, path, { method: "POST", entity, port, event: msg });
      };
      try { text = raw.toString("utf8"); body = text.trim() ? JSON.parse(text) : {}; } catch (e) { unread(e); return; }
      const fail = (e: unknown, failed = STEP_FAILED) => {
        // (`mine`: a refusal that a function of the host let through refused what the host asked, and not this request; `word`: so its cause)
        const cause = causeOf(e), mine = runtime.isOwn(e, entity), word = mine && runtime.isOwn(cause, entity);
        const stored = mine && isA(e, OtherRules) && heldBy(e, "runtime") === runtime.inner;
        const taken = keyTaken(e, runtime.inner, entity);
        const refused = stored || taken || (mine && (isA(e, RunStopped) || isA(e, StaleGeneration) || isA(e, OverCapacity) || isA(e, ReceivedBefore) || isA(e, IdReuse)));
        const known = refused || (mine && isA(e, StepError)) || badMessage(e), broken = word && isA(cause, StoreBreach);
        // Q10: an entry refused by a finding (an id the instance has recorded, with no record to answer it from; not run)
        const finding = runtime.recordedNotRun(e, entity);
        // the answer has the text of the runtime's own refusals; of any other error it says that the step failed, and the host is told the error (`onRequestError`)
        const its = refused || finding || broken || (word && (badMessage(cause) || isA(cause, Quarantined) || ownRefusal(cause)));
        // what no answer tells the operator goes to standard error: an error of the store or of the clock (the client's
        // answer is a 500, or none), a store breach that the host has no `onStoreBreach` for, or whose report to it threw (one
        // of the instance is found once: a later request is refused as of a quarantined one, Q12), any error past the take point (the
        // connection is cut, D-FT-1) or after the answer, and every error the entry's own came with (rule H)
        const mute = begun !== undefined && runtime.takesBegun !== begun;
        const lined = answered ? !known : mute || runtime.isOwedError(cause) || (broken && (heldBy(cause, "hookFailed") === true || !heldBy(opts, "onStoreBreach")));
        tell(`a request on '${port}' of '${entity}'${answered ? ", after its answer" : ""}`, e, lined);
        if (answered) return;
        if (mine && isA(e, RunStopped)) { answered = true; req.socket.destroy(); return; } // R6: nothing is sent after the stop
        if (mine && isA(e, StaleGeneration)) { reply(412, { outcome: "fenced", error: describeThrown(e) }); return; }
        // durable-proof.md 3.7: a unit none of whose ids is recorded, with more ids than an aged port's capacity, after
        // the response index is read: refused, nothing committed or recorded (a refusal before the record)
        if (mine && (isA(e, ReceivedBefore) || isA(e, IdReuse))) { const f = failure(e, entity) as { status: number; body: Record<string, unknown> }; reply(f.status, f.body); return; }
        if (mine && isA(e, OverCapacity)) { reply(422, { outcome: "refused", code: UNIT_OVER_CAPACITY, error: describeThrown(e) }); return; }
        // no step is taken on such an instance, and nothing recorded: a 503: the message was not taken, and may be sent
        // again. A durable VIZ sender takes it as a deferral (11.5) and never settles it lost; one of `serveHttp` sends it
        // again after longer and longer waits, and loses it only after its `attempts`, if the host set them and no try of it may still be taken (`onLost`)
        if (stored) { reply(503, { outcome: "refused", code: (e as OtherRules).code, error: describeThrown(e) }, { "retry-after": STORED_RULES_WAIT }); return; }
        if (taken) { reply(409, KEY_TAKEN_ANSWER); return; }
        const breach = mine && isA(e, StepError) ? { breach: answeredBreach(textsOf(breachOf(e))) } : {};
        if (word && badMessage(cause)) { reply(400, { error: describeThrown(cause), ...breach }); return; }
        if (finding) { reply(500, { outcome: "error", code: RECORDED_NOT_RUN, error: describeThrown(cause), ...breach }); return; }
        if (broken) { reply(500, { outcome: "error", error: `the instance '${String(heldBy(cause, "entity"))}' is quarantined after a store breach (Q12)` }); return; }
        reply(500, { outcome: "error", error: its ? describeThrown(cause) : failed, ...breach });
        if (!its && !lined) reportTo(opts, cause, path, { method: req.method ?? "", entity, port, event: msg });
      };
      if (places) { try { reply(200, runtime.places(entity, port)); } catch (e) { fail(e, READ_FAILED); } return; }
      if (single) {
        let values: Value[];
        try { values = fieldsOf(p, port, msg, body); } catch (e) { unread(e); return; }
        let id: string | undefined;
        // (Q8: in durable mode the key is the message id)
        try { const n = namesOf(req.headers, p.provided, false); id = n.id ?? n.idem; } catch (e) { reply(400, { error: describeThrown(e) }); return; }
        let send: ReturnType<typeof sendOf> = {};
        try { if (fromBroker(runtime.inner.service, port)) send = sendOf(req.headers); } catch (e) { reply(400, { error: describeThrown(e) }); return; }
        if (report) {
          try {
            enter(() => runtime.deadLetter(entity, port, msg, values, { ...(id !== undefined ? { id } : {}), ...key, ...send, ...reasonOf(req.headers), ack: (d) => { reply(statusOf(d), deliveryBody(d, port, msg), placesHeader(d.places), true); } } as ReportOptions));
          } catch (e) { fail(e); }
          if (!answered) reply(500, { outcome: "error", error: "the report was not answered" });
          return;
        }
        // a hand-off of a VIZ sender (its fencing headers, and an id) is a unit of one message: taken, or refused
        // whole, as on the unit path: a message that the step rejects is taken from the network, and its answer is a 200
        // that says so (L0-F16: 409 or 429 would have the sender hand it again); its shape is a single message's
        if (sender.from !== undefined && id) {
          try {
            enter(() => runtime.receiveUnit(entity, port, [{ msg, values, id, ...send }], {
              ...key, ...sender, ...beforeOf(runtime.inner, port, [{ msg, values, id }], false),
              ack: (a: UnitAnswer, replayed) => {
                const d = a.deliveries[0];
                if (!d) { reply(500, { outcome: "error", error: "the unit was not answered" }); return; }
                reply(a.outcome === "taken" ? 200 : statusOf(d) === 200 ? 500 : statusOf(d), deliveryBody(d, port, msg),
                  { ...retryAfterOf(d), ...(replayed ? { "idempotent-replayed": "true" } : {}) }, true);
              },
            }));
          } catch (e) { fail(e); }
          if (!answered) reply(500, { outcome: "error", error: "the unit was not answered" });
          return;
        }
        // Q8: on a provides port a request with an id may repeat one whose step committed; on a requires port a copy
        // of a reply is discarded by the step (rule 3), as in 0.1
        const retry = id !== undefined && p.provided;
        try {
          enter(() => runtime.receive(entity, port, msg, values, readBy(reader, {
            ...(id !== undefined ? { id } : {}), ...key, ...send, ...sender, ...beforeOf(runtime.inner, port, [{ msg, values, ...(id !== undefined ? { id } : {}) }], false),
            retry,
            ack: (d: Delivery, replayed?: boolean) => {
              reply(statusOf(d), deliveryBody(d, port, msg), { ...retryAfterOf(d), ...placesHeader(d.places), ...(replayed || d.replayed ? { "idempotent-replayed": "true" } : {}) }, true);
            },
          })), !retry);
        } catch (e) { fail(e); }
        if (!answered) reply(500, { outcome: "error", error: "the step was not answered" });
        return;
      }
      // a unit: every message with its id, in order
      let msgs: ReturnType<typeof messagesOf>;
      try { msgs = messagesOf(p, port, body); } catch (e) { unread(e); return; }
      try {
        enter(() => runtime.receiveUnit(entity, port, msgs, readBy(reader, {
          ...key, ...sender, ...beforeOf(runtime.inner, port, msgs, false),
          ack: (a: UnitAnswer, replayed?: boolean) => {
            // a deferred unit has its deferral's Retry-After, as a single message has (11.5); one deferred by retention by
            // age, its retry_in in the body too, where a VIZ sender reads it
            const late = a.turned?.outcome === "deferred" ? a.turned : undefined;
            const wait = late?.reason === "retention" ? late : undefined;
            reply(unitStatus(a), { outcome: a.outcome, ...(wait ? { retry_in: wait.retryIn } : {}), deliveries: toldOf(a.deliveries, a.turned !== undefined, (d, k) => deliveryBody(d, port, msgs[k]?.msg ?? "")) },
              { ...(late ? retryAfterOf(late) : {}), ...(replayed ? { "idempotent-replayed": "true" } : {}) }, true);
          },
        })));
      } catch (e) { fail(e); }
      if (!answered) reply(500, { outcome: "error", error: "the unit was not answered" });
    });
    }
  });

  // a server that cannot listen (its port taken, or refused at once): the run ends as at a crash (no stop record), with nothing armed
  // (an error emitted, or one `listen` throws at once, a bad port say: both)
  await new Promise<void>((resolve, reject) => {
    const refused = (e: unknown) => { quiesce(); reject(e); };
    server.once("error", refused);
    // (once it listens, an error of the server is the host's, on `server`: it ends no run in silence)
    try { server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => { server.off("error", refused); resolve(); }); } catch (e) { quiesce(); reject(e); }
  });
  const addr = server.address() as { port: number };
  return {
    runtime, server,
    url: `http://${opts.host ?? "127.0.0.1"}:${addr.port}`,
    async idle() { while (sending.size || apart.left) await (sending.size ? Promise.allSettled([...sending]) : apart.over()); },
    close: (o = {}) => new Promise((resolve) => {
      quiesce();
      if (o.stop !== false) { try { runtime.stop(); } catch (e) { line(() => `viz runtime: the stop record could not be written: ${say(e)}`); } }
      server.closeAllConnections();
      // (`onError` has what `schedule` threw before, and what it threw at a step that the host took meanwhile, where the run goes on)
      server.close(() => { void apart.over().then(resolve); });
    }),
  };
}
