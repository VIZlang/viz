// The conformance harness over HTTP: the runtime behind its HTTP adapter (packages/vizlang/src/runtime/http.ts), and
// a peer server that plays every peer. Every message crosses a socket: the harness POSTs the messages it delivers,
// and the runtime POSTs the messages it sends to the peer server, which holds each request until the trace says the
// peer takes the message (200) or the network loses it (404: it was not taken, and no later try would be, so the runtime
// settles it as lost). The adapter POSTs the messages of one queue one at a time (L0-F2): the next one arrives once the
// peer answered the previous.
import http from "node:http";
import { RService, Value } from "../../packages/vizlang/src/lang/typecheck.js";
import { Generated, Outbound } from "../../packages/vizlang/src/runtime/index.js";
import { serveHttp } from "../../packages/vizlang/src/runtime/http.js";
import { MODEL_OPTIONS, Transport, VirtualTime, dateBase, eventName, observed, scriptedExternals, watchSends } from "./harness.js";

/** A trace that has no run over HTTP: its peer takes, or the network loses, a message whose queue has an earlier one that the peer has not answered (`order none`, or a
 *  `reorder`), and the adapter sends the next one after that answer alone */
export class OutOfTurn extends Error {}
/** What the traces of a pair run over; `session(entity)` gives the transport of one trace, on its own entity. */
export interface OverHttp { session(entity: string): Transport | Promise<Transport>; close(): Promise<void> }

/** One runtime and one peer server for a pair. The instance of a `per` component has the model's key in each trace
 *  (MODEL_OPTIONS), and two instances of a runtime never have one key: there each trace has a runtime and a peer of its own.
 *  `slow`: the peer sees each request these milliseconds after it came, and nothing that the harness says may depend on it */
export async function overHttp(generated: Generated, service: RService, slow = 0): Promise<OverHttp> {
  if (!generated.component.per) return served(generated, service, slow);
  let last: OverHttp | undefined;
  const close = async () => { const s = last; last = undefined; await s?.close(); };
  return { async session(entity) { await close(); last = await served(generated, service, slow); return last.session(entity); }, close };
}
async function served(generated: Generated, service: RService, slow: number): Promise<OverHttp> {
  // ---- the peer server: every request is a message the runtime sent
  const arrived = new Map<string, { o: Outbound; res: http.ServerResponse }>();
  let wake: (() => void) | null = null;
  // once the harness closes, every request is answered as taken at once (a message queued behind one it held)
  let closing = false;
  const peer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    const seen = () => {
      // (one whose body ends after the harness closed: nothing would answer it any more)
      if (closing) { res.writeHead(200).end(); return; }
      const [, , ent, port, msg] = (req.url ?? "").split("/").map(decodeURIComponent);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, Value>;
      const fields = service.portByName.get(port)!.contract.messages.get(msg)!.fields;
      const id = String(req.headers["message-id"]);
      const key = req.headers["conversation-key"];
      arrived.set(id, { o: { entity: ent, port, msg, values: fields.map((f) => body[f.name]), id, ...(typeof key === "string" ? { key } : {}) }, res });
      wake?.();
    };
    req.on("end", () => { if (slow) setTimeout(seen, slow); else seen(); });
  });
  await new Promise<void>((r) => peer.listen(0, "127.0.0.1", r));
  const peerUrl = `http://127.0.0.1:${(peer.address() as { port: number }).port}`;

  // ---- the runtime behind its adapter
  // G6: the runtime runs in this process, so the host sees each call, and the watched handlers its position among
  // the sends
  const w = watchSends(generated);
  const ext = scriptedExternals(service, w.sends);
  // timers fire inside the runtime's process: the harness drives its clock and fires them there
  const vt = new VirtualTime();
  const rt = await serveHttp(w.generated, { externals: ext.externals, ...MODEL_OPTIONS, ...vt.options, counters: vt.counters(generated) }, {
    peers: Object.fromEntries(service.ports.map((p) => [p.name, peerUrl])),
    // (a request is held for as long as the trace says nothing of it: a try that ended without an answer would be sent on)
    timeout: 3_600_000,
  });
  // every message the runtime hands to its adapter, by what settles it: its id, or the `ref` of a reply given again, whose id is the first one's. A message
  // queued behind one the peer holds has not reached the peer yet (L0-F2), and the harness reads it here (`news`: those that it has not read)
  const handed = new Map<string, Outbound>(), news: Outbound[] = [];
  const opts = rt.runtime.opts;
  const output = opts.output!;
  opts.output = (o) => { handed.set(o.ref ?? o.id, o); news.push(o); output(o); };

  /** waits until `done`, which is looked at as each message arrives and every few milliseconds, and fails after 1000 looks: they are counted, and no clock is read, since
   *  a process that stood still has looked at nothing meanwhile */
  const until = async (done: () => boolean, failed: string) => {
    for (let looks = 0; !done(); looks++) {
      if (looks === 1000) throw new Error(failed);
      await new Promise<void>((r) => { wake = r; setTimeout(r, 10); });
    }
  };

  const session = (entity: string): Transport => {
  let sent: string[] = [];
  // each trace starts at the clock's present instant (the runtime is shared by the traces of a pair without `per`); with date
  // clocks (F5b), at the first instant of their ranges, as viz run: each trace has its own entity, whose clock is new
  if (generated.component.clocks?.length) vt.now = dateBase(generated.component.clocks);
  const start = vt.now;
  // F6b: each trace's counters start at 0, as viz run's (each trace has its own entity)
  vt.line.clear();
  // F7: each trace has its own memo of the pure externals
  ext.reset();
  ext.calls.splice(0);
  const local = (externals: boolean[], f: () => import("../../packages/vizlang/src/runtime/index.js").Delivery) => {
    ext.answers.splice(0, ext.answers.length, ...externals);
    const d = f();
    if (ext.answers.length) throw new Error("the runtime made fewer external calls than the trace");
    sent = d.sent.map((o) => o.id);
    return observed(d);
  };
  const net: Transport = {
    async advance(ms) { vt.now += ms; return { late: rt.runtime.tick(entity).late }; },
    async fire(timer, externals, key) { return local(externals, () => rt.runtime.fire(entity, timer, vt.timerGen(entity, timer, key), key)); },
    async timeout(port, msg, externals, key) { return local(externals, () => rt.runtime.timeout(entity, port, msg, vt.timeoutGen(entity, port, msg, key), key)); },
    base: () => start,
    async move(line, delta) { vt.line.set(line, (vt.line.get(line) ?? 0) + delta); },
    // F9': the broker's adapter reports the message that the broker gave up
    async dead(port, msg, values, id, delivery, key) {
      const fields = service.portByName.get(port)!.contract.messages.get(msg)!.fields;
      const res = await fetch(`${rt.url}/v0/${encodeURIComponent(entity)}/${encodeURIComponent(port)}/${encodeURIComponent(msg)}/~DeadLetter`, {
        method: "POST",
        headers: { "content-type": "application/json", "message-id": id, "delivery-count": String(delivery), reason: "limit", ...(typeof key === "string" ? { "conversation-key": key } : {}) },
        body: JSON.stringify(Object.fromEntries(fields.map((f, k) => [f.name, values[k]]))),
      });
      const body = (await res.json()) as { outcome: string; events?: { port: string; dir: string; msg: string; key?: Value }[]; sent?: string[]; violated?: string[]; error?: string };
      if (res.status !== 200) throw new Error(`HTTP ${res.status}: ${body.error ?? JSON.stringify(body)}`);
      sent = body.sent ?? [];
      return { outcome: body.outcome, events: (body.events ?? []).map(eventName), ...(body.violated ? { violation: `property ${body.violated[0]}` } : {}) };
    },
    async deliver(port, msg, values, id, externals, key, _sender, delivery) {
      ext.answers.splice(0, ext.answers.length, ...externals);
      const fields = service.portByName.get(port)!.contract.messages.get(msg)!.fields;
      const res = await fetch(`${rt.url}/v0/${encodeURIComponent(entity)}/${encodeURIComponent(port)}/${encodeURIComponent(msg)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "message-id": id, ...(typeof key === "string" ? { "conversation-key": key } : {}), ...(delivery === undefined ? {} : { "delivery-count": String(delivery) }) },
        body: JSON.stringify(Object.fromEntries(fields.map((f, k) => [f.name, values[k]]))),
      });
      const body = (await res.json()) as { outcome: string; events?: { port: string; dir: string; msg: string; key?: Value }[]; sent?: string[]; violation?: { kind: string; property?: string; code?: string }; error?: string };
      if (ext.answers.length) throw new Error("the runtime made fewer external calls than the trace");
      if (res.status >= 400 && res.status !== 409 && res.status !== 429 && res.status !== 500) throw new Error(`HTTP ${res.status}: ${body.error ?? JSON.stringify(body)}`);
      if (body.outcome === "error") throw new Error(`runtime error: ${body.error}`);
      sent = body.sent ?? [];
      const v = body.violation;
      // G6: the peer sees the code of a runtime_error only (its message and values can hold the state)
      return { outcome: body.outcome, events: (body.events ?? []).map(eventName), ...(v ? { violation: `${v.kind}${v.property ? " " + v.property : ""}`, ...(v.kind === "runtime_error" ? { detail: { code: v.code } } : {}) } : {}) };
    },
    async settle(port, by, how) {
      // (the wire has the message's id: a reply given again is settled by its `ref`, which the peer does not see)
      const id = handed.get(by)?.id ?? by, flying = () => Object.values(rt.runtime.snapshot(entity).in_flight), flight = () => flying().flat().filter((x) => x === id).length;
      // a message queued behind another of its queue arrives once that one was answered (L0-F2), and one still in flight here is answered later in the trace, if ever. The
      // runtime's own record tells it: what the peer has seen by now depends on how fast it is
      const its = flying().find((q) => q.includes(id));
      if (!its) throw new Error(`the message ${id} on '${port}' is not in flight`);
      if (its[0] !== id) throw new OutOfTurn(`the message ${id} on '${port}' waits for the answer to one before it`);
      await until(() => {
        if (arrived.has(id)) return true;
        // (one before it that a contract timeout discarded: the trace says no more of it, so its request is answered here)
        const on = flying().flat();
        for (const [i, b] of arrived) if (b.o.port === port && b.o.entity === entity && !on.includes(i)) { arrived.delete(i); for (const [k, o] of handed) if (o.id === i) handed.delete(k); b.res.writeHead(200).end(); }
        return false;
      }, `the message ${id} on '${port}' never reached the peer`);
      const a = arrived.get(id)!;
      // what the peer parsed off the wire is what the runtime handed to its adapter (and `drain` gave the comparison
      // with viz run)
      const h = handed.get(by);
      // (the conversation key crosses as a header, a string)
      const wire = (o: Outbound) => JSON.stringify({ entity: o.entity, port: o.port, msg: o.msg, values: o.values, id: o.id, key: o.key === undefined || o.key === null ? null : String(o.key) });
      if (!h) throw new Error(`the message ${id} on '${port}' reached the peer but was never handed to the adapter`);
      if (wire(a.o) !== wire(h)) throw new Error(`the message ${id} on '${port}' reached the peer as ${wire(a.o)}, not as handed to the adapter ${wire(h)}`);
      handed.delete(by);
      arrived.delete(id);
      const had = flight();
      a.res.writeHead(how === "lost" ? 404 : 200, { "content-type": "application/json" }).end(how === "unknown" ? '{"outcome":"unknown"}' : undefined);
      // (`settled` waits for every copy of the message, and the peer holds the next one of them)
      if (had < 2) await rt.settled(id);
      else await until(() => flight() < had, `the message ${id} on '${port}' stays in flight`);
    },
    async snapshot() { return rt.runtime.snapshot(entity); },
    async calls() { return ext.calls.splice(0); },
    async drain() {
      // the messages of the last delivery, in the runtime's order, as it handed them to its adapter; each reaches the
      // peer server once the messages before it on its queue are answered (`settle` waits for it)
      const out = sent.map((id) => {
        const k = news.findIndex((o) => o.id === id);
        if (k < 0) throw new Error(`the message ${id} was never handed to the adapter`);
        return news.splice(k, 1)[0];
      });
      sent = [];
      return out;
    },
  };
  return net;
  };
  return {
    session,
    async close() {
      closing = true;
      for (const a of arrived.values()) a.res.writeHead(200).end();
      arrived.clear();
      await rt.idle();
      await rt.close();
      peer.closeAllConnections();
      await new Promise<void>((r) => peer.close(() => r()));
    },
  };
}
