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
import { pairsReplies } from "./frontend.js";
import { breachOf, isA } from "./hooks.js";
import { BadMessage, RuntimeError, StepError, describeThrown, type Delivery, type Runtime, type Violation } from "./index.js";
import type { ReceiveOptions } from "./durable/index.js";
import { sha256 } from "./store/canonical.js";
import { MAX_INSTANCE_BYTES, instanceTooLong } from "./store/types.js";
import { Malformed, TARGET, argumentsOf, jsonOf, tableOf, unitOf, valuesOf, wireFields } from "./wire.js";

/** What `authenticate` is asked with: the request, before anything of the instance is read. `event`: the message or read. */
export interface AuthRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  entity: string;
  port: string;
  /** the message or the read; empty for a unit of `serveDurable`, whose messages are in the body */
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
   *  step (default: written to stderr) */
  onRequestError?: (e: unknown, request: { method: string; entity: string; port: string; event: string }) => void;
}
/** What the adapter shares with this file */
export interface Adapter {
  runtime: Runtime;
  closed: () => boolean;
  maxBody: number;
  readBody: (req: http.IncomingMessage, cap: number, tooLarge: () => void, body: (raw: Buffer) => void) => void;
  statusOf: (d: Delivery) => number;
  /** the body of the 409 to an entry on the name `entity` that was refused for its key (3.12); undefined: another error */
  keyTaken: (e: unknown, entity: string) => Record<string, unknown> | undefined;
  violation: (v: Violation) => unknown;
  /** whether the host's `onBreach` or `onViolation` was called with it */
  told: (x: object) => boolean;
  refused: (v: Violation) => Error;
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
  send?: { delivery?: number; enqueued?: string };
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
/** the responses kept for `Idempotency-Key`, for each sender on each instance's port (for all, when the host is not asked who sends) */
const KEPT = 1024;
const REQUEST_HEADERS = "Content-Type, Idempotency-Key, Message-Id, Conversation-Key, Viz-Contract, Authorization";
const ANSWER_HEADERS = "Viz-Store, Viz-Generation, Idempotent-Replayed, Retry-After";

/** The refusal of a program whose requests are owed replies (decision Q5): their records would be lost with the process. */
export function refusePairs(service: unknown): void {
  const p = (service as { ports: RPort[] }).ports.find(pairsReplies);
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

/** The handler of `who`, an adapter, for such a program; null for any other, whose requests are answered as before. `serveDurable` gives
 *  each request its `Wire`. */
export function frontendOf(service: RService, opts: FrontendOptions, adapter: () => Adapter, who: "serveHttp" | "serveDurable"): ((req: http.IncomingMessage, res: http.ServerResponse, wire?: Wire) => void) | null {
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
  const kept = new Map<string, Map<string, { h: string; status: number; body: string }>>();

  return (req, res, wire) => {
    const { runtime, closed, maxBody, readBody, statusOf, keyTaken, violation, told, refused } = adapter();
    const answer = (status: number, body: Record<string, unknown> | string, headers: Record<string, string> = {}): string => {
      if (wire) { wire.reply(status, body as Record<string, unknown>, headers); return ""; }
      const text = typeof body === "string" ? body : JSON.stringify(body);
      if (!res.headersSent) res.writeHead(status, { "content-type": "application/json", ...headers }).end(text);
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
    // a unit of messages, in `serveDurable`
    const u = wire && !m ? /^\/v0\/([^/]+)\/([^/]+)$/.exec(path) : null;
    try { if (u) [entity, port] = [u[1], u[2]].map(decodeURIComponent); } catch { refuse(400, { error: "the path is not percent-encoded UTF-8" }); return; }
    const p = service.portByName.get(port), its = table.get(port), read = its?.reads.get(event);
    const broker = its?.broker, ended = after !== undefined, places = !!broker && event === "~places" && !ended;
    // (a unit has no count of a broker's sends, which a port with `dead_letter` needs)
    if (!p || !its || !(u ? !broker?.letters : read ? !ended : places || (its.messages.has(event) && (!ended || (broker && after === "~DeadLetter"))))) { refuse(404, { error: `not found: POST /v0/{entity}/{port}/{message}, or GET /v0/{entity}/{port}/{read}?{parameters}${wire ? ", or a unit: POST /v0/{entity}/{port}" : ""}` }); return; }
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
    /** gives the host what the caller is not told; a report never throws, and leaves no rejection behind */
    const report = (e: unknown) => {
      const say = (x: unknown): string => { try { return clip(String(describeThrown(x))); } catch { return "a value whose description throws"; } };
      const name = `viz runtime: ${method} ${clip(JSON.stringify(path))}`;
      try {
        const tell = opts.onRequestError;
        if (!tell) { console.error(`${name}: ${say(e)}`); return; }
        const r: unknown = tell.call(opts, e, where);
        if (r !== null && (typeof r === "object" || typeof r === "function") && typeof (r as PromiseLike<unknown>).then === "function") (r as PromiseLike<unknown>).then(undefined, (x: unknown) => { console.error(`${name}: onRequestError rejected with ${say(x)} on: ${say(e)}`); });
      } catch (x) { console.error(`${name}: onRequestError threw ${say(x)} on: ${say(e)}`); }
    };
    const failed = (e: unknown, error: string, [status, headers]: [number, Record<string, string>] = [500, {}]) => { report(e); answer(status, { outcome: "error", error }, headers); };
    /** what the runtime threw: its breaches, unless `onBreach` had them, and each error that came with them (rule H);
     *  `cause`, whether the step's own error is one more than its breaches */
    const fault = (e: unknown, error: string, cause = true, [status, headers]: [number, Record<string, string>] = [500, {}]) => {
      const breach = isA(e, StepError) ? breachOf(e) : undefined, own = causeOf(e);
      if (breach && !told(breach)) report(new StepError(breach));
      for (const x of errorsOf(e)) if (cause || !breach || x !== own) report(x);
      answer(status, { outcome: "error", error }, headers);
    };

    /** a refusal of the runtime that has an answer of its own (`serveDurable`): given, and what came with it told to the host */
    const refusal = (e: unknown): boolean => {
      const r = wire?.failed(e, entity);
      if (!r) return false;
      const over = r === "stopped";
      for (const [k, x] of errorsOf(e).entries()) if (k || (!over && r.own)) report(x);
      if (over) { req.socket.destroy(); return true; }
      answer(r.status, r.body, r.headers);
      return true;
    };

    readBody(req, read || places ? 0 : maxBody, () => {
      if (read || places) answer(400, { error: "a read has no body" }, { connection: "close" });
      else answer(413, { error: `the body is larger than ${maxBody} bytes` }, { connection: "close" });
    }, (raw) => {
      // a run that stopped answers nothing; and check 7 (a), before the body is looked at
      if (wire && closed()) { req.socket.destroy(); return; }
      const peer = wire?.peer(raw);
      if (wire && !peer) return;
      const fenced = peer?.sender.from !== undefined;
      // check 3: the shape of the request, by the contract alone
      let send: Taken["send"], values: Value[] = [], msgs: Taken["msgs"] = [];
      const header = (h: string) => (typeof req.headers[h] === "string" ? req.headers[h] as string : undefined);
      const key = header("conversation-key"), id = header("message-id"), idem = p.provided ? header("idempotency-key") : undefined;
      try {
        if (read) values = argumentsOf(event, read.params, q < 0 ? "" : url.slice(q + 1));
        else if (!places) {
          const body = jsonOf(raw);
          if (broker && !u) send = sendOf(req.headers);
          if (broker?.letters && (id === undefined || (send!.delivery === undefined && !ended))) throw new Malformed(`port '${port}' has 'dead_letter': a delivery needs its id, in Message-Id, and the broker's count of its sends, in Delivery-Count`);
          if (send?.enqueued !== undefined && (id ?? idem) === undefined) throw new Malformed("Enqueue-Id needs the message's id too");
          if (ended) {
            const why = header("reason") ?? "limit";
            if (id === undefined) throw new Malformed("the report of a message needs its id, in Message-Id");
            if (!REASONS.includes(why) || (why === "limit" && !broker!.letters)) throw new Malformed(`Reason is one of ${REASONS.filter((x) => x !== "limit" || broker!.letters).join(", ")}`);
          }
          if (u) msgs = unitOf(its, body);
          else {
            values = valuesOf(event, its.messages.get(event)!, body.value, body.rounded.own);
            if (wire && id !== undefined && idem !== undefined && id !== idem) throw new Malformed("Message-Id and Idempotency-Key differ: in durable mode the key is the message id");
            msgs = [{ msg: event, values, ...(id ?? idem) !== undefined ? { id: id ?? idem } : {} }];
          }
          if (msgs.some((x) => x.id?.startsWith("\n"))) throw new Malformed("a message's id does not begin with a line feed");
          if (its.conversation === "message" && (key === undefined || !key.startsWith("#"))) throw new Malformed(`port '${port}' is keyed: the message needs its conversation's key in Conversation-Key, an opaque value such as "#a1"`);
        }
      } catch (e) { answer(400, { error: clip((e as Error).message) }); return; }
      // check 4: the contract the client was made for
      const contract = header("viz-contract");
      if (contract !== undefined && contract !== its.hash) { answer(409, { outcome: "rejected", code: "runtime.contract_mismatch", error: `the client was made for another version of the contract of '${port}'` }); return; }

      /** a name with no instance whose key is another's (3.12): the answer, which tells nothing of the other */
      const other = (e: unknown): boolean => { const a = keyTaken(e, entity); if (a) answer(409, a); return a !== undefined; };
      /** what a caller is told of a step (3.9, 3) */
      const bodyOf = (d: Delivery): Record<string, unknown> => ({ outcome: d.outcome, ...(d.reason ? { reason: d.reason } : {}), ...(d.code ? { code: d.code } : {}), ...(d.reason === "retention" ? { retry_in: d.retryIn } : {}), ...(d.violated ? { violated: d.violated } : {}), ...(d.violation ? { violation: violation(d.violation) } : {}) });
      /** a host that cannot say who a VIZ peer is: "not taken yet", so that the peer keeps its unit (3.11, 3) */
      const unsaid: [number, Record<string, string>] = fenced ? [503, { "retry-after": "1" }] : [500, {}];
      /** from here on one synchronous turn: check 6, and the instance */
      const run = (sender: Value | undefined) => {
        // check 6: `allow`, before any response kept, and before the instance
        const who = p.from ? { sender } : {}, on = wire ?? runtime;
        if (p.from) {
          let ev = event;
          try {
            // (F9': the free places are for a sender that may send one of the port's messages)
            const may = (m: string): boolean => { try { on.authorize(entity, port, m, sender); return true; } catch (e) { if (isA(e, RuntimeError) && e.code === "runtime.sender_refused") return false; throw e; } };
            for (ev of places ? [[...its.messages.keys()].find(may) ?? [...its.messages.keys()][0]] : u ? new Set(msgs.map((x) => x.msg)) : [event]) on.authorize(entity, port, ev, sender);
          } catch (e) {
            if (refusal(e)) return;
            if (isA(e, RuntimeError) && e.code === "runtime.sender_refused") { answer(403, { code: "runtime.sender_refused", error: `the sender may not use ${port}/${ev}` }); return; }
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
        const unfit = (e: unknown): boolean => { const c = causeOf(e); if (!broker || !isA(c, BadMessage)) return false; answer(400, { error: clip(describeThrown(c)) }); return true; };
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
        const by = asks ? [sender] : [];
        const mine = JSON.stringify([entity, port, ...by]), slot = idem === undefined ? null : createHash("sha256").update(JSON.stringify([idem, runtime.needsKey(port) ? key : null])).digest("base64");
        const h = slot === null ? "" : createHash("sha256").update(JSON.stringify([event, values])).digest("base64");
        const named = id === undefined ? undefined : asks ? JSON.stringify([...by, id]) : id;
        // (F9', 9.8: a redelivery of a broker is no retry of the request)
        const again = ended || (!!send && named !== undefined && runtime.sentAgainNow(entity, port, { id: named, ...(key !== undefined ? { key } : {}), ...send, what: { msg: event, values } }));
        const was = slot === null || again ? undefined : kept.get(mine)?.get(slot);
        if (was) {
          if (was.h !== h) answer(409, { outcome: "rejected", code: "runtime.id_reuse", error: "Idempotency-Key names another request" });
          else answer(was.status, was.body, { "idempotent-replayed": "true" });
          return;
        }
        let d: Delivery;
        try {
          const of = { ...who, ...(named !== undefined ? { id: named } : {}), ...(key !== undefined ? { key } : {}), ...send };
          d = ended ? runtime.deadLetter(entity, port, event, values, { ...of, ...why } as Parameters<Runtime["deadLetter"]>[4]) : runtime.receive(entity, port, event, values, of);
        } catch (e) {
          if (!unfit(e) && !other(e)) fault(e, "the step failed");
          return;
        }
        told2(d);
        const status = statusOf(d);
        const text = answer(status, bodyOf(d), { ...(d.outcome === "deferred" ? { "retry-after": "1" } : {}), ...(d.replayed ? { "idempotent-replayed": "true" } : {}), ...placesHeader(d.places) });
        if (slot !== null && !ended && !(send && noStep(d)) && d.outcome !== "violation" && d.outcome !== "deferred") {
          let of = kept.get(mine);
          if (!of) kept.set(mine, of = new Map());
          of.set(slot, { h, status, body: text });
          if (of.size > KEPT) of.delete(of.keys().next().value!);
        }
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
      let timer: ReturnType<typeof setTimeout>;
      const late = new Promise<never>((_r, no) => { timer = setTimeout(() => no(new Error(`authenticate gave no answer in ${AUTH_WAIT} ms`)), AUTH_WAIT); });
      Promise.race([asked, late]).finally(() => clearTimeout(timer)).then((s) => { still(() => { known(s); }); }, (e: unknown) => { still(() => { unknown(e); }); }).catch(unknown);
    });
  };
}
