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
//                    second message with an id already handled is answered with the replies recorded for it.
//   Conversation-Key on a keyed port: the key of the message's conversation (required). On a requires port with
//                    `key exchange`: the exchange id the runtime gave the request; a reply with another one than
//                    the open exchange's is stale, and is discarded.
// For a `per` component, {entity} is the instance key ("#" is added in front unless it is there).
// Responses: 200 {"outcome": "received" | "discarded" | "replayed", "events", "sent"}; 409 {"outcome": "rejected",
// "state"}: the message is outside the component's protocol in its state; 429 {"outcome": "refused"}: an opening
// beyond the port's `max`; 503 {"outcome": "deferred"} with Retry-After: an opening while the port has `max + 1`
// conversation entries (closed ones whose replies are still in flight), or, with "reason": "receipt", a peer's
// message that waits for the settlement of messages in flight (C4r), not taken, nothing recorded: the sender
// retries; 500 {"outcome": "violation", "violation"}: the step broke a property or hit a runtime error and was
// refused, nothing changed (the id of the message is not recorded either, nor is the response kept for its
// Idempotency-Key: a retry is delivered again).
// The sender gets the violation's `kind`, `property` and `code` only: its message and values, which can come from
// the component's state, go to the runtime's `onViolation`; 400 for a message the port does not have, a value outside its type or a
// keyed port without Conversation-Key; 404 and 405 for other paths and methods; 500 {"outcome": "error", "error"} for
// a step that threw, and for a delivery the runtime refused because a step of the same entity was going on (a host
// callback that delivered to it, `runtime.reentrant_delivery`): nothing changed and its Message-Id is not recorded,
// so a sender's retry (a 5xx is retried) is delivered once the step is done. Requests themselves never nest: a
// step runs synchronously, and the server takes the next request after it.
//
// Outgoing. Each message the component sends is POSTed to the peer of its port, `peers[port]`, with Message-Id and
// Idempotency-Key set to the message's id, so that the peer can drop the copies that retries make, and
// Conversation-Key set to its conversation's key (or exchange id) on a keyed port. A 2xx or 4xx
// answer settles it (the peer took it, or refused it); a network error, a timeout or a 5xx is retried, up to
// `attempts`, and then the message is lost: it is settled as lost and reported to `onLost`. Until it settles, the
// message is in flight and counts toward the contract's `queue` (unless the peer sends a message that it could send
// only after taking it: the runtime then settles it first, L0-F1). The messages of one queue (a port, or a
// conversation on a keyed or key exchange port) are POSTed one at a time, in the order the component sent them:
// the next one starts once the previous one settled (taken, refused, or given up), so retries never reorder a queue
// (L0-F2).
import http from "node:http";
import { Value } from "../lang/typecheck.js";
import { BadMessage, Delivery, Generated, Outbound, Runtime, RuntimeOptions, Scheduled, StepError, Violation, describeThrown } from "./index.js";

export interface HttpOptions {
  /** where to listen (default: port 0, any free port, on 127.0.0.1) */
  port?: number;
  host?: string;
  /** the base URL of the peer of each port, where the runtime POSTs what it sends there */
  peers: Record<string, string>;
  /** tries for each message sent (default 3) */
  attempts?: number;
  /** ms between tries (default 200) */
  retryDelay?: number;
  /** ms before a try is given up (default 10,000) */
  timeout?: number;
  /** a message sent that was lost after every try (or at once, with no peer URL for its port): called once it is
   *  settled, in a microtask after the call that sent it returns, so it may deliver to the same entity; nothing waits
   *  for it, and its error goes to stderr */
  onLost?: (m: Outbound, why: string) => void;
  /** an error of a timer or timeout that the adapter fired (default: written to stderr); the process goes on. Also,
   *  when the runtime has no `onBreach`, the breaches such a timer found, as a `StepError` without a `cause` (PO11),
   *  and when it has no `onViolation`, a step of such a timer that was refused, as a `RefusedStep` */
  onError?: (e: Error, t: Scheduled) => void;
}

export interface HttpRuntime {
  runtime: Runtime;
  server: http.Server;
  /** the base URL the server listens on */
  url: string;
  /** resolves when every message sent so far has settled */
  idle(): Promise<void>;
  /** resolves when the message `id` has settled (at once if it is not being sent), and every copy of it a `dedup`
   *  replay sent with the same id (F1) */
  settled(id: string): Promise<void>;
  close(): Promise<void>;
}

const PATH = /^\/v0\/([^/]+)\/([^/]+)\/([^/]+)$/;

export async function serveHttp(generated: Generated, rt: Omit<RuntimeOptions, "output">, opts: HttpOptions): Promise<HttpRuntime> {
  const attempts = opts.attempts ?? 3, retryDelay = opts.retryDelay ?? 200, timeout = opts.timeout ?? 10_000;
  /** the sends not yet settled, by message id: several when a `dedup` replay sent copies with the id (F1) */
  const pending = new Map<string, Promise<void>[]>();
  /** L0-F2: per queue (entity, port, conversation key on a keyed or key exchange port) whose message is being sent, the starts of
   *  the messages waiting after it, in order */
  const queues = new Map<string, (() => void)[]>();
  /** the queue `q` is done with its message: the next one starts, or the queue is idle */
  const advance = (q: string) => {
    const w = queues.get(q);
    const next = w?.shift();
    if (next) next(); else queues.delete(q);
  };
  let runtime: Runtime;

  /** sends `o`, settles it, and calls `done` right after (so that, with no peer URL, the next message of its queue
   *  starts inside the same call) */
  const send = async (o: Outbound, done: () => void) => {
    const base = opts.peers[o.port];
    const fields = runtime.service.portByName.get(o.port)!.contract.messages.get(o.msg)!.fields;
    const body = JSON.stringify(Object.fromEntries(fields.map((f, k) => [f.name, o.values[k]])));
    let why = base ? "" : `no peer URL for port '${o.port}'`;
    let taken = false;
    // after close, no request is started (a first try or a retry): the message is lost, settled and reported
    for (let k = 0; base && k < attempts; k++) {
      if (k) await new Promise((r) => setTimeout(r, retryDelay));
      if (closed) { why = "the HTTP adapter is closed"; break; }
      try {
        const res = await fetch(`${base.replace(/\/$/, "")}/v0/${encodeURIComponent(o.entity)}/${encodeURIComponent(o.port)}/${encodeURIComponent(o.msg)}`, {
          method: "POST",
          headers: { "content-type": "application/json", "message-id": o.id, "idempotency-key": o.id, ...(o.key !== undefined && o.key !== null ? { "conversation-key": String(o.key) } : {}) },
          body,
          signal: AbortSignal.timeout(timeout),
        });
        await res.arrayBuffer();
        if (res.status < 500) { taken = true; break; }
        why = `HTTP ${res.status}`;
      } catch (e) {
        why = (e as Error).message;
      }
    }
    if (taken) {
      try { runtime.settle(o.entity, o.port, o.ref ?? o.id); } finally { done(); }
      return;
    }
    // settled at once (with no peer URL, inside the runtime's `output`, where `settle` is taken: the slot of the queue
    // is free when the step's call returns); the loss is reported after, on its own (`lost`)
    try { runtime.settle(o.entity, o.port, o.ref ?? o.id, "lost"); } finally { done(); }
    lost(o, why);
  };
  // onLost is called in a microtask of its own: after the call whose step sent the message has returned (with no peer
  // URL, `send` runs inside the runtime's `output`, where a delivery to the same entity is refused), and outside
  // `send`, so neither `settled` nor `idle` waits for it (an onLost that awaits them does not wait for itself). A
  // throw, or a promise it returns that rejects, goes to stderr and leaves no rejection behind. A fallback onLost
  // delivers is checked against the instance as it is then (its protocol, and the conversation on a keyed port), which
  // a delivery the host made in between may have moved on.
  const lost = (o: Outbound, why: string) => {
    if (!opts.onLost) return;
    const say = (x: unknown): string => { try { return String(describeThrown(x)); } catch { return "a value whose description throws"; } };
    queueMicrotask(() => {
      try {
        const r: unknown = opts.onLost!(o, why);
        if (r !== null && (typeof r === "object" || typeof r === "function") && typeof (r as PromiseLike<unknown>).then === "function") {
          (r as PromiseLike<unknown>).then(undefined, (h: unknown) => { console.error(`viz runtime: onLost rejected with ${say(h)} for message '${o.id}'`); });
        }
      } catch (h) { console.error(`viz runtime: onLost threw ${say(h)} for message '${o.id}'`); }
    });
  };

  // with time (F5), unless the caller schedules them: each timer and timeout fires when the runtime's clock reaches
  // its deadline, through setTimeout (a stale one, cancelled or restarted since, is discarded by its generation)
  // One handle per entity and timer (or timeout): a new generation replaces the old handle, and a timer no longer
  // armed is cleared. setTimeout waits at most 2^31 - 1 ms, so a longer wait is taken in steps.
  const MAX_WAIT = 2 ** 31 - 1;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  const clock = rt.clock ?? Date.now;
  const nameOf = scheduledName;
  const arm = (t: Scheduled) => {
    // after close, no timer is armed: a step run then (an onLost queued before close, an in-process delivery) leaves
    // its timers to the host
    if (closed) return;
    const name = nameOf(t);
    const old = timers.get(name);
    if (old) clearTimeout(old);
    // the host's clock may close the adapter: the wait is read first, and closed checked again after it
    const wait = Math.min(MAX_WAIT, Math.max(0, t.at - clock()));
    if (closed) return;
    const h = setTimeout(() => {
      timers.delete(name);
      const now = clock();
      if (closed) return;
      if (t.at - now > 0) { arm(t); return; }
      // PO11: this timer's own report goes to the host: its breaches to the runtime's onBreach (which the runtime
      // already called) or else to onError or stderr; its error, in every case, to onError or stderr
      // a report never throws, and leaves no rejection behind: an onError that throws, or returns a promise that
      // rejects, is written to stderr with what it was given, and not called again for it; a thrown value whose
      // description itself throws is named as such
      const describe = (x: unknown): string => { try { return String(describeThrown(x)); } catch { return "a value whose description throws"; } };
      const text = (x: Error): string => { try { return String(x.message); } catch { return describe(x); } };
      const report = (e: unknown) => {
        const err = e instanceof Error ? e : new Error(`the step threw ${describe(e)}`);
        const where = `viz runtime: ${"timer" in t ? `timer '${t.timer}'` : `timeout of '${t.port}'`} of '${t.entity}'`;
        if (!opts.onError) { console.error(`${where}: ${text(err)}`); return; }
        try {
          const r: unknown = opts.onError(err, t);
          if (r !== null && (typeof r === "object" || typeof r === "function") && typeof (r as PromiseLike<unknown>).then === "function") {
            (r as PromiseLike<unknown>).then(undefined, (h: unknown) => { console.error(`${where}: onError rejected with ${describe(h)} on: ${text(err)}`); });
          }
        } catch (h) { console.error(`${where}: onError threw ${describe(h)} on: ${text(err)}`); }
      };
      try {
        const d = "timer" in t ? runtime.fire(t.entity, t.timer, t.generation, t.key) : runtime.timeout(t.entity, t.port, t.msg, t.generation, t.key);
        if (d.breach?.length && !rt.onBreach) report(new StepError(d.breach));
        // a refused step has no caller to answer: without onViolation, the host learns of it here
        if (d.outcome === "violation" && d.violation && !rt.onViolation) report(new RefusedStep(d.violation));
      } catch (e) {
        if (e instanceof StepError) {
          if (!rt.onBreach) report(new StepError(e.breach));
          report(e.cause);
          if (e.hookFailed) report(e.hookError instanceof Error ? e.hookError : new Error(`onBreach threw ${describeThrown(e.hookError)}`));
        } else report(e);
      }
    }, wait);
    timers.set(name, h);
  };
  const schedule = rt.schedule ?? arm;
  const unschedule = rt.unschedule ?? (rt.schedule ? undefined : (t: Scheduled) => {
    const h = timers.get(nameOf(t));
    if (h) { clearTimeout(h); timers.delete(nameOf(t)); }
  });
  runtime = new Runtime(generated, {
    ...rt,
    schedule,
    ...(unschedule ? { unschedule } : {}),
    output: (o) => {
      // L0-F2: one message at a time per queue. A message whose queue is idle starts at once (with no peer URL it
      // settles inside this call, as before); a later one starts once the earlier one has settled. A queue is the
      // model's: an entity's port, and on a port with conversations (keyed, key exchange) one conversation
      const q = JSON.stringify([o.entity, o.port, o.key ?? null]);
      const waiting = queues.get(q);
      let run: Promise<void>;
      if (!waiting) {
        queues.set(q, []);
        run = send(o, () => advance(q));
      } else {
        let start!: () => void;
        const turn = new Promise<void>((r) => { start = r; });
        waiting.push(start);
        run = turn.then(() => send(o, () => advance(q)));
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

  /** responses kept for Idempotency-Key, per entity, port and key */
  const replies = new Map<string, { status: number; body: string }>();

  const server = http.createServer((req, res) => {
    const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      const text = typeof body === "string" ? body : JSON.stringify(body);
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(text);
      return text;
    };
    const m = PATH.exec((req.url ?? "").split("?")[0]);
    if (!m) { reply(404, { error: "not found: POST /v0/{entity}/{port}/{message}" }); return; }
    if (req.method !== "POST") { reply(405, { error: "only POST" }, { allow: "POST" }); return; }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      let entity: string, port: string, msg: string;
      try { [entity, port, msg] = [m[1], m[2], m[3]].map(decodeURIComponent); } catch { reply(400, { error: "bad path" }); return; }
      const p = runtime.service.portByName.get(port);
      if (!p) { reply(400, { error: `no port '${port}'` }); return; }
      const ckey = req.headers["conversation-key"];
      const key = p.provided ? req.headers["idempotency-key"] : undefined;
      const slot = typeof key === "string" ? JSON.stringify([entity, port, key, typeof ckey === "string" ? ckey : null]) : null;
      if (slot && replies.has(slot)) {
        const r = replies.get(slot)!;
        reply(r.status, r.body, { "idempotent-replayed": "true" });
        return;
      }
      let values: Value[];
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        const body = (text.trim() ? JSON.parse(text) : {}) as unknown;
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadMessage("the body must be a JSON object, one key per field");
        const def = p.contract.messages.get(msg);
        if (!def) throw new BadMessage(`port '${port}' has no message '${msg}'`);
        const o = body as Record<string, unknown>;
        for (const k of Object.keys(o)) if (!def.fields.some((f) => f.name === k)) throw new BadMessage(`${msg} has no field '${k}'`);
        values = def.fields.map((f) => {
          if (!(f.name in o)) throw new BadMessage(`${msg} needs the field '${f.name}'`);
          return o[f.name] as Value;
        });
      } catch (e) {
        reply(400, { error: e instanceof SyntaxError ? `the body is not JSON: ${e.message}` : (e as Error).message });
        return;
      }
      let d: Delivery;
      try {
        const id = req.headers["message-id"];
        d = runtime.receive(entity, port, msg, values, { ...(typeof id === "string" ? { id } : {}), ...(typeof ckey === "string" ? { key: ckey } : {}) });
      } catch (e) {
        // PO11: a step that threw after it found breaches comes as a StepError; the response is its cause's, with
        // the same `breach` field as a delivery's
        const cause = e instanceof StepError ? e.cause : e;
        const breach = e instanceof StepError ? { breach: e.breach } : {};
        if (cause instanceof BadMessage) { reply(400, { error: cause.message, ...breach }); return; }
        reply(500, { outcome: "error", error: cause instanceof Error ? cause.message : `the step threw ${describeThrown(cause)}`, ...breach });
        return;
      }
      const status = d.outcome === "rejected" ? 409 : d.outcome === "refused" ? 429 : d.outcome === "violation" ? 500 : d.outcome === "deferred" ? 503 : 200;
      const body = {
        outcome: d.outcome,
        events: d.events,
        sent: d.sent.map((o) => o.id),
        ...(d.state !== undefined ? { state: d.state, error: `${port}?${msg} is outside the protocol in state '${d.state}'` } : {}),
        ...(d.reason === "late" ? { error: `${port}?${msg}: an instant of the message is outside its window after arrival` } : {}),
        ...(d.outcome === "deferred" && d.reason === "receipt" ? {
          reason: "receipt",
          error: `${port}?${msg}: the message may follow a receipt of a message still in flight whose settlement `
            + "has not arrived; retry later",
        } : {}),
        ...(d.outcome === "deferred" && d.reason !== "receipt" ? {
          error: `${port}?${msg}: '${port}' has as many conversations as it can hold, closed ones whose replies are `
            + "still in flight included; retry later",
        } : {}),
        // what the sender learns of a refused step: its kind, property and code (see the header)
        ...(d.violation ? { violation: peerViolation(d.violation) } : {}),
        ...(d.breach ? { breach: d.breach } : {}),
      };
      const text = reply(status, body, d.outcome === "deferred" ? { "retry-after": "1" } : {});
      // only a step the runtime took is kept for the key. A refused step (a violation, runtime.reentrant_delivery
      // included) and a deferred opening changed nothing and recorded nothing, not even the message's id: like a
      // thrown step, they are not kept, and the sender's retry is delivered again
      if (slot && d.outcome !== "violation" && d.outcome !== "deferred") replies.set(slot, { status, body: text });
    });
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve));
  const addr = server.address() as { port: number; address: string };
  return {
    runtime,
    server,
    url: `http://${opts.host ?? "127.0.0.1"}:${addr.port}`,
    async idle() { while (pending.size) await Promise.allSettled([...pending.values()].flat()); },
    async settled(id) { await Promise.all(pending.get(id) ?? []); },
    close: () => new Promise((resolve) => { closed = true; for (const h of timers.values()) clearTimeout(h); timers.clear(); server.closeAllConnections(); server.close(() => resolve()); }),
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
