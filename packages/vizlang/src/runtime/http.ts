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
// beyond the port's `max`; 500 {"outcome": "violation", "violation"}: the step broke a property or hit a runtime
// error and was refused, nothing changed; 500 {"outcome": "error", "error"}: a step that threw. What a function of the host threw
// is told to the host, and the client gets "the step failed"; 400 for a message the port does not have, a value outside its type or a
// keyed port without Conversation-Key; 413 for a body over `maxBody` (1 MiB unless set), which is not kept in memory
// or delivered; 404 and 405 for other paths and methods.
//
// Outgoing. Each message the component sends is POSTed to the peer of its port, `peers[port]`, with Message-Id and
// Idempotency-Key set to the message's id, so that the peer can drop the copies that retries make, and
// Conversation-Key set to its conversation's key (or exchange id) on a keyed port. A 2xx or 4xx
// answer settles it (the peer took it, or refused it); a network error, a timeout or a 5xx is retried, up to
// `attempts`, and then the message is lost: it is settled and reported to `onLost`. Until it settles, the message is
// in flight and counts toward the contract's `queue`.
import http from "node:http";
import { Value } from "../lang/typecheck.js";
import { ofHost } from "./host.js";
import { BadMessage, Delivery, Generated, Outbound, Runtime, RuntimeOptions, Scheduled } from "./index.js";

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
  /** the largest request body taken, in bytes (default `MAX_BODY`, 1 MiB): a larger one is answered 413 and not
   *  buffered */
  maxBody?: number;
  /** a message sent that was lost after every try */
  onLost?: (m: Outbound, why: string) => void;
  /** an error of a timer or timeout that the adapter fired (default: written to stderr); the process goes on */
  onError?: (e: Error, t: Scheduled) => void;
}

export interface HttpRuntime {
  runtime: Runtime;
  server: http.Server;
  /** the base URL the server listens on */
  url: string;
  /** resolves when every message sent so far has settled */
  idle(): Promise<void>;
  /** resolves when the message `id` has settled (at once if it is not being sent) */
  settled(id: string): Promise<void>;
  close(): Promise<void>;
}

const PATH = /^\/v0\/([^/]+)\/([^/]+)\/([^/]+)$/;

/** the largest request body the adapter takes by default, in bytes (1 MiB; the option `maxBody` sets another): a
 *  larger one is answered 413 and not buffered */
export const MAX_BODY = 1 << 20;

/** what a client is told of an error of the host's functions, whose text may name a host, a file or a password */
const STEP_FAILED = "the step failed";
/** `text` in one line of a log, with no control character: the entity's name is the client's, and an error's text may have what it sent */
const oneLine = (text: string): string => text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
/** the text of what a function of the host threw, which may be anything */
const textOf = (e: unknown): string => { try { return e instanceof Error ? String(e.message) : String(e); } catch { return "an error whose text cannot be read"; } };

/** the cap of the adapter's request bodies: its option `maxBody`, a positive whole number of bytes, or `MAX_BODY` */
function bodyCap(maxBody: number | undefined): number {
  if (maxBody === undefined) return MAX_BODY;
  if (!Number.isSafeInteger(maxBody) || maxBody < 1) throw new Error(`maxBody is a positive whole number of bytes, not ${String(maxBody)}`);
  return maxBody;
}

/**
 * The body of a request: `body` with its bytes once it has ended, or `tooLarge` as soon as the bytes received pass
 * `cap`. Past the cap nothing more is kept: what still comes is read and dropped, and `body` is never called.
 */
function readBody(req: http.IncomingMessage, cap: number, tooLarge: () => void, body: (raw: Buffer) => void): void {
  const chunks: Buffer[] = [];
  let size = 0, over = false;
  const refuse = () => { over = true; chunks.length = 0; tooLarge(); };
  req.on("data", (c: Buffer) => {
    if (over) return;
    size += c.length;
    if (size > cap) { refuse(); return; }
    chunks.push(c);
  });
  req.on("end", () => { if (!over) body(Buffer.concat(chunks)); });
}

export async function serveHttp(generated: Generated, rt: Omit<RuntimeOptions, "output">, opts: HttpOptions): Promise<HttpRuntime> {
  const attempts = opts.attempts ?? 3, retryDelay = opts.retryDelay ?? 200, timeout = opts.timeout ?? 10_000, maxBody = bodyCap(opts.maxBody);
  const pending = new Map<string, Promise<void>>();
  let runtime: Runtime;

  const send = async (o: Outbound) => {
    const base = opts.peers[o.port];
    const fields = runtime.service.portByName.get(o.port)!.contract.messages.get(o.msg)!.fields;
    const body = JSON.stringify(Object.fromEntries(fields.map((f, k) => [f.name, o.values[k]])));
    let why = base ? "" : `no peer URL for port '${o.port}'`;
    for (let k = 0; base && k < attempts; k++) {
      if (k) await new Promise((r) => setTimeout(r, retryDelay));
      try {
        const res = await fetch(`${base.replace(/\/$/, "")}/v0/${encodeURIComponent(o.entity)}/${encodeURIComponent(o.port)}/${encodeURIComponent(o.msg)}`, {
          method: "POST",
          headers: { "content-type": "application/json", "message-id": o.id, "idempotency-key": o.id, ...(o.key !== undefined && o.key !== null ? { "conversation-key": String(o.key) } : {}) },
          body,
          signal: AbortSignal.timeout(timeout),
        });
        await res.arrayBuffer();
        if (res.status < 500) { runtime.settle(o.entity, o.port, o.id); return; }
        why = `HTTP ${res.status}`;
      } catch (e) {
        why = (e as Error).message;
      }
    }
    runtime.settle(o.entity, o.port, o.id);
    opts.onLost?.(o, why);
  };

  // with time (F5), unless the caller schedules them: each timer and timeout fires when the runtime's clock reaches
  // its deadline, through setTimeout (a stale one, cancelled or restarted since, is discarded by its generation)
  // One handle per entity and timer (or timeout): a new generation replaces the old handle, and a timer no longer
  // armed is cleared. setTimeout waits at most 2^31 - 1 ms, so a longer wait is taken in steps.
  const MAX_WAIT = 2 ** 31 - 1;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const clock = rt.clock ?? Date.now;
  const nameOf = scheduledName;
  const arm = (t: Scheduled) => {
    const name = nameOf(t);
    const old = timers.get(name);
    if (old) clearTimeout(old);
    const h = setTimeout(() => {
      timers.delete(name);
      if (t.at - clock() > 0) { arm(t); return; }
      try {
        if ("timer" in t) runtime.fire(t.entity, t.timer, t.generation, t.key);
        else runtime.timeout(t.entity, t.port, t.msg, t.generation, t.key);
      } catch (e) {
        if (opts.onError) opts.onError(e as Error, t);
        else console.error(`viz runtime: ${"timer" in t ? `timer '${t.timer}'` : `timeout of '${t.port}'`} of '${t.entity}': ${(e as Error).message}`);
      }
    }, Math.min(MAX_WAIT, Math.max(0, t.at - clock())));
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
      pending.set(o.id, send(o).finally(() => pending.delete(o.id)));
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
    readBody(req, maxBody, () => { reply(413, { error: `the body is larger than ${maxBody} bytes` }, { connection: "close" }); }, (raw) => {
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
        const text = raw.toString("utf8");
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
      /** (there is no option for an error of a request: standard error has it, as a timer's without `onError`) */
      const tell = (what: string) => { console.error(oneLine(`viz runtime: a request on '${port}' of '${entity}': ${what}`)); };
      // (a `BadMessage` after this is one that a function of the host let through: not of this message, whose sender would give it up at a 400)
      let asked = false;
      try {
        const id = req.headers["message-id"];
        runtime.accepts(port, msg, values, typeof ckey === "string" ? ckey : undefined);
        asked = true;
        d = runtime.receive(entity, port, msg, values, { ...(typeof id === "string" ? { id } : {}), ...(typeof ckey === "string" ? { key: ckey } : {}) });
      } catch (e) {
        if (!asked && e instanceof BadMessage) { reply(400, { error: e.message }); return; }
        reply(500, { outcome: "error", error: STEP_FAILED });
        tell(textOf(e));
        return;
      }
      const hosts = d.violation !== undefined && ofHost.has(d.violation);
      const status = d.outcome === "rejected" ? 409 : d.outcome === "refused" ? 429 : d.outcome === "violation" ? 500 : 200;
      const body = {
        outcome: d.outcome,
        events: d.events,
        sent: d.sent.map((o) => o.id),
        ...(d.state !== undefined ? { state: d.state, error: `${port}?${msg} is outside the protocol in state '${d.state}'` } : {}),
        ...(d.reason === "late" ? { error: `${port}?${msg}: an instant of the message is outside its window after arrival` } : {}),
        ...(d.violation ? { violation: hosts ? { ...d.violation, message: STEP_FAILED } : d.violation } : {}),
        ...(d.breach ? { breach: d.breach } : {}),
      };
      const text = reply(status, body);
      if (hosts && !rt.onViolation) tell(d.violation!.message!);
      if (slot) replies.set(slot, { status, body: text });
    });
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve));
  const addr = server.address() as { port: number; address: string };
  return {
    runtime,
    server,
    url: `http://${opts.host ?? "127.0.0.1"}:${addr.port}`,
    async idle() { while (pending.size) await Promise.allSettled([...pending.values()]); },
    async settled(id) { await pending.get(id); },
    close: () => new Promise((resolve) => { for (const h of timers.values()) clearTimeout(h); timers.clear(); server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** The identity of a scheduled timer or timeout in the default scheduler: one handle per entity and timer (per
 *  entry, for the timer of a map entry, F3) or per conversation's timeout. */
export function scheduledName(t: Scheduled): string {
  return JSON.stringify("timer" in t ? ["timer", t.entity, t.timer, t.key ?? null] : ["timeout", t.entity, t.port, t.key ?? null, t.msg]);
}
