// The conformance harness over HTTP: the runtime behind its HTTP adapter (packages/vizlang/src/runtime/http.ts), and
// a peer server that plays every peer. Every message crosses a socket: the harness POSTs the messages it delivers,
// and the runtime POSTs the messages it sends to the peer server, which holds each request until the trace says the
// peer takes the message (200) or the network loses it (503, with one try, so the runtime gives it up).
import http from "node:http";
import { RService, Value } from "../../packages/vizlang/src/lang/typecheck.js";
import { Generated, Outbound } from "../../packages/vizlang/src/runtime/index.js";
import { serveHttp } from "../../packages/vizlang/src/runtime/http.js";
import { MODEL_OPTIONS, Transport, VirtualTime, dateBase, eventName, observed, scriptedExternals, watchSends } from "./harness.js";

/** One runtime and one peer server for a pair; `session(entity)` gives the transport of one trace, on its own entity. */
export async function overHttp(generated: Generated, service: RService): Promise<{ session(entity: string): Transport; close(): Promise<void> }> {
  // ---- the peer server: every request is a message the runtime sent
  const arrived = new Map<string, { o: Outbound; res: http.ServerResponse }>();
  let wake: (() => void) | null = null;
  const peer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const [, , ent, port, msg] = (req.url ?? "").split("/").map(decodeURIComponent);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, Value>;
      const fields = service.portByName.get(port)!.contract.messages.get(msg)!.fields;
      const id = String(req.headers["message-id"]);
      const key = req.headers["conversation-key"];
      arrived.set(id, { o: { entity: ent, port, msg, values: fields.map((f) => body[f.name]), id, ...(typeof key === "string" ? { key } : {}) }, res });
      wake?.();
    });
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
    attempts: 1,
  });

  const session = (entity: string): Transport => {
  let sent: string[] = [];
  // each trace starts at the clock's present instant (the runtime is shared by the traces of a pair); with date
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
    async deliver(port, msg, values, id, externals, key) {
      ext.answers.splice(0, ext.answers.length, ...externals);
      const fields = service.portByName.get(port)!.contract.messages.get(msg)!.fields;
      const res = await fetch(`${rt.url}/v0/${encodeURIComponent(entity)}/${encodeURIComponent(port)}/${encodeURIComponent(msg)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "message-id": id, ...(typeof key === "string" ? { "conversation-key": key } : {}) },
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
    async settle(port, id, how) {
      const a = arrived.get(id);
      if (!a) throw new Error(`the message ${id} on '${port}' never reached the peer`);
      arrived.delete(id);
      a.res.writeHead(how === "taken" ? 200 : 503).end();
      await rt.settled(id);
    },
    async snapshot() { return rt.runtime.snapshot(entity); },
    async calls() { return ext.calls.splice(0); },
    async drain() {
      // every message of the last delivery must reach the peer server; they come in the runtime's order
      const deadline = Date.now() + 10_000;
      while (sent.some((id) => !arrived.has(id))) {
        if (Date.now() > deadline) throw new Error(`messages ${sent.filter((id) => !arrived.has(id)).join(", ")} never reached the peer`);
        await new Promise<void>((r) => { wake = r; setTimeout(r, 50); });
      }
      const out = sent.map((id) => arrived.get(id)!.o);
      sent = [];
      return out;
    },
  };
  return net;
  };
  return {
    session,
    async close() {
      for (const a of arrived.values()) a.res.writeHead(503).end();
      arrived.clear();
      await rt.idle();
      await rt.close();
      peer.closeAllConnections();
      await new Promise<void>((r) => peer.close(() => r()));
    },
  };
}
