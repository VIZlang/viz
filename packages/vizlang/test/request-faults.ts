// No request ends the process: whatever a client sends, `serveHttp` and `serveDurable` answer it (or close its connection), and the
// next request is served. Each handler of the two (the plain one, and the one of a program with reads or senders, or of a host that
// gives `authenticate` or `cors`), with texts that a check, a hash or an error's own text may not survive, under each name of a request.
//
//   npx tsx test/request-faults.ts              the requests: every text in every way to serve, under each of the five names over
//                                               `serveHttp`, and over `serveDurable` under one of them, another in each way, so
//                                               that each text is played under each name in one of its six ways
//   npx tsx test/request-faults.ts --whole      the same, with each text under each name in every way of `serveDurable` too
//   npx tsx test/request-faults.ts --mutations  the mutations: each must be found
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";

const VIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const deep = (n: number, a: string, x: string, b: string) => a.repeat(n) + x + b.repeat(n);
/** what a field is given */
const VALUES: [string, string][] = [["nested lists", deep(10_000, "[", "0", "]")], ["nested lists, 1,000,000", deep(1_000_000, "[", "0", "]")], ["nested objects", deep(10_000, "{\"a\":", "0", "}")],
  ["a long text", `"${"a".repeat(1_000_000)}"`], ["a long number's text", `"${"9".repeat(100_000)}.${"9".repeat(100_000)}"`], ["a long number", "9".repeat(100_000)], ["a number out of range", "1e999"], ["a large number", "1e308"], ["a number", "-1"],
  ["half of a pair", "\"#\\ud800\""], ["a control character", "\"#\\u0000\\n\\r\""], ["not latin", "\"#\\u2028\\u4e2d\""], ["an object of __proto__", "{\"__proto__\":{\"toString\":1,\"message\":2}}"], ["an object of toJSON", "{\"toJSON\":1,\"toString\":1,\"valueOf\":1}"], ["null", "null"], ["a text", "\"#a\""], ["a list", "[]"]];
const FIELDS: [string, string][] = [["n", "int"], ["k", "opaque"], ["o", "ordered"], ["b", "bool"], ["d", "date"], ["t", "timeline"]];
const GOOD: Record<string, string> = { n: "1", k: "\"#a\"", o: "1.5", b: "true", d: "\"2027-01-02\"", t: "5" };
const body = (v: Record<string, string>) => `{${Object.entries({ ...GOOD, ...v }).map(([k, x]) => `${JSON.stringify(k)}:${x}`).join()}}`;
/** whole bodies */
const BODIES: [string, string | Buffer][] = [["nested lists alone", deep(10_000, "[", "0", "]")], ["an open list", "[".repeat(100_000)], ["__proto__ alone", "{\"__proto__\":{\"n\":1}}"], ["__proto__ beside", `{"__proto__":{"n":1},${body({}).slice(1)}`], ["constructor beside", body({ constructor: "1" })],
  ["null", "null"], ["bytes that are no text", Buffer.from([0x7b, 0xff, 0xfe, 0xc0, 0x7d])], ["a mark in front", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body({}))])], ["nothing", ""], ["a field too many", body({ zz: deep(10_000, "[", "0", "]") })], ["a long name of a field", body({ ["z".repeat(1_000_000)]: "0" })]];

const LARGE = Buffer.alloc(60_000_000, 97);
/** how long, in ms, a client without an end waits to be cut */
const LAST = 8000;

const TYPES = "type K = opaque\ntype O = ordered\ntype L = timeline\ntype D = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00\n";
const MESSAGE = "message M(n: int[0..9], k: K, o: O, b: bool, d: D, t: L[-1000..1000])";
/** a program of each kind: it hands each message on, under the key that the client gave */
const PROGRAMS: Record<string, [service: string, component: string]> = {
  plain: [`${TYPES}contract C { ${MESSAGE}  protocol { initial I  I ? M -> I } }
contract B { key k: K  message P(o: O, b: bool)  protocol { initial I  I ! P -> E } }
service S { provides cli: C  provides out: B max 4 }`, "component X for S { on cli?M(n, k, o, b, d, t) { } }"],
  keyed: [`${TYPES}contract C { key c: K  ${MESSAGE}  protocol { initial I  I ? M -> I } }
service S { provides cli: C max 100000 }`, "component X for S { on cli[c]?M(n, k, o, b, d, t) { } }"],
  asking: [`${TYPES}type Role = enum { A, B }
contract C { ${MESSAGE}  protocol { initial I  I ? M -> I }  read R(n: int[0..9], k: K, o: O, b: bool, d: D): bool }
service S { provides cli: C from Role  allow { cli?M by A  cli@R by A } }`, "component X for S { var v: bool = false  read R(n, k, o, b, d) = v  on cli?M(n, k, o, b, d, t) from who { v = b } }"],
  sending: [`${TYPES}contract C { ${MESSAGE}  protocol { initial I  I ? M -> I } }
contract B { message P(k: K, o: O, d: D)  queue 1000  protocol { initial I  I ? P -> I } }
service S { provides cli: C  requires be: B }`, "component X for S { on cli?M(n, k, o, b, d, t) { send be!P(k, o, d) } }"],
};

interface Said { status: number; body: string }
/** the largest body that a server takes, by default, and what is said of a longer one whose connection was closed without an answer */
const CAP = 1024 * 1024, OVER = " (a body over the cap)";
/** sends one request, and gives its answer: 0 when the connection was closed without one */
const ask = (port: number, method: string, target: string, headers: http.OutgoingHttpHeaders, text: string | Buffer): Promise<Said> => new Promise((ok) => {
  const q = http.request({ port, host: "127.0.0.1", method, path: target, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(text), ...headers }, agent: false }, (r) => {
    let all = ""; r.on("data", (x) => { all += x; }); r.on("end", () => ok({ status: r.statusCode!, body: all })); r.on("error", () => ok({ status: 0, body: "" }));
  });
  q.on("error", (e) => ok({ status: 0, body: `${String(e)}${Buffer.byteLength(text) > CAP ? OVER : ""}` }));
  const late = setTimeout(() => { ok({ status: -1, body: "no answer in 10 s" }); q.destroy(); }, 10_000); q.on("close", () => { clearTimeout(late); });
  q.end(text);
});
/** bytes as they are, for what no client library sends */
const raw = (port: number, text: string): Promise<void> => new Promise((ok) => { const s = net.connect(port, "127.0.0.1", () => { s.end(text, "latin1"); }); s.on("error", () => ok()); s.on("data", () => {}); s.on("close", () => ok()); setTimeout(() => s.destroy(), 500).unref(); });

type Http = typeof import("../src/runtime/http-store.js");
const CORS = { cors: { origins: ["http://localhost:5173"] } }, AUTH = { authenticate: async (q: { entity: string }) => { if (q.entity === "late") await new Promise((r) => setTimeout(r, 1500)); return "#who"; } }, ROLE = { authenticate: () => "A" };
/** the ways to serve: the program, whether `serveDurable`, the options */
const MODES: [string, string, boolean, Any][] = [["serveHttp", "plain", false, {}], ["serveHttp, keyed", "keyed", false, {}], ["serveHttp, a program that sends", "sending", false, {}], ["serveHttp with cors", "plain", false, CORS], ["serveHttp with authenticate", "plain", false, AUTH],
  ["serveHttp with a read and senders", "asking", false, ROLE], ["serveDurable", "plain", true, {}], ["serveDurable, keyed", "keyed", true, {}], ["serveDurable, a program that sends", "sending", true, {}], ["serveDurable with cors", "plain", true, CORS], ["serveDurable with authenticate", "plain", true, AUTH], ["serveDurable with a read and senders", "asking", true, ROLE]];

/** plays every request to each way to serve; gives what ended a handler, or was not answered. `only`: the ways that are there */
async function play(tmp: string, H: Http, only: (m: string) => boolean, all = false, whole = false): Promise<string[]> {
  const bad: string[] = [], { MemoryStore } = "serveDurable" in H ? await import("../src/runtime/store/memory.js") : { MemoryStore: null as Any };
  /** `serveDurable`: an id on record whose response the store keeps no more (Q10) */
  const unknown = (r: Said) => r.status === 500 && r.body.includes("runtime.recorded_not_run");
  let now = "";
  // (what leaves a listener: it would end the process)
  const fell = (e: unknown) => { bad.push(`${now} ends the process: ${String((e as Error)?.message ?? e).slice(0, 120)}`); };
  process.on("uncaughtException", fell); process.on("unhandledRejection", fell);
  // (it takes each message, and answers what no reader of JSON goes to the end of)
  const peer = http.createServer((q, r) => { q.resume(); q.on("end", () => { r.writeHead(200, { "content-type": "application/json" }).end(deep(10_000, "[", "0", "]")); }); });
  await new Promise<void>((ok) => { peer.listen(0, "127.0.0.1", ok); });
  const quiet = { onNotice: () => {}, onBreach: () => {}, onViolation: () => {} };
  try {
    for (const [way, [mode, name, durable, more]] of MODES.entries()) {
      if (!only(mode)) continue;
      const since = Date.now();
      const told: string[] = [], g = await loadGenerated(load(...PROGRAMS[name]), tmp, `faults-${name}`), host = { ...quiet, counters: { L: () => 5 } };
      const o = { peers: name === "sending" ? { be: `http://127.0.0.1:${(peer.address() as net.AddressInfo).port}` } : {}, onLost: () => {}, onRequestError: (_e: unknown, w: Any) => { told.push(`${w.method} ${w.entity} ${w.port} ${w.event}`); }, onError: () => {}, ...more };
      const h = durable ? await H.serveDurable(g, { store: new MemoryStore(), generation: 1, peerAuth: "none", ...host, ...o } as Any) : await H.serveHttp(g, host as Any, o as Any);
      const port = (h.server.address() as net.AddressInfo).port, key = name === "keyed" ? { "conversation-key": "#a" } : {};
      // (an instance keeps what it took: another one for every 25 texts, so that no request reads and writes what hundreds before it left)
      let nth = 0, M = "/v0/e/cli/M", U = "/v0/e/cli";
      const another = () => { nth++; U = `/v0/e${nth}/cli`; M = `${U}/M`; };
      const one = async (what: string, f: () => Promise<Said | void>, want: (r: Said) => boolean = (r) => r.status >= 400 && r.status < 500) => {
        if (bad.length && !all) return;
        now = `${mode}: ${what}`;
        const was = bad.length, r = await f(), good = await ask(port, "POST", M, key, body({}));
        if (bad.length > was) return;
        if (r && !want(r)) bad.push(`${now} is answered ${r.status} ${r.body.slice(0, 120)}`);
        else if (good.status !== 200) bad.push(`${now}: the next request is answered ${good.status} ${good.body.slice(0, 120)}`);
      };
      const front = !!(more.cors || more.authenticate), names: [string, Record<string, string>][] = [["no name", {}], ["Message-Id", { "message-id": "m" }], ["Idempotency-Key", { "idempotency-key": "i" }]];
      // each text under a name that has no request yet, and under one that has: of what is no message nothing is kept
      const under = [...names, ["Message-Id of a request before", { "message-id": "had" }], ["Idempotency-Key of a request before", { "idempotency-key": "had2" }]] as [string, Record<string, string>][];
      for (const [u, [n, headers]] of under.entries()) {
        const before = async () => { another(); if (n.endsWith("before")) await one(`a request under ${n.split(" ")[0]}`, () => ask(port, "POST", M, { ...key, ...headers }, body({})), (r) => r.status === 200); };
        const lists: [string, string | Buffer][] = [...FIELDS.flatMap(([f, t]) => VALUES.map(([v, x]) => [`${v} for a field of ${t}`, body({ [f]: x })] as [string, string])), ...BODIES];
        let at = Date.now();
        for (const [k, [what, text]] of lists.entries()) {
          if (k % 25 === 0) await before();
          // (some are a value of some type: then it is a message, or another request under the name)
          if (Date.now() - at > 700 && process.argv.includes("--times")) console.log(`before ${what}: ${Date.now() - at} ms`);
          at = Date.now();
          const fine = what.includes(" for a field of ") || what === "a mark in front" && !front, large = text.length > 1 << 20;
          if (whole || !durable || (k + way) % under.length === u) await one(`${what}, under ${n}`, () => ask(port, "POST", M, { ...key, ...headers }, text), (r) => !r.body.includes("call stack") && (large ? r.status === 413 : r.status === 400 || (fine && (r.status === 200 || r.status === 409 || unknown(r)))));
          if (!durable || n !== "no name") continue;
          if (typeof text === "string") await one(`${what}, in a unit`, () => ask(port, "POST", U, key, `{"messages":[{"message":"M","id":"${what}","fields":${text || "0"}}]}`), (r) => !r.body.includes("call stack") && (r.status >= 200 && r.status < 500 || unknown(r)));
        }
        // (a message's name and an id, in the path and in the headers)
        for (const [what, target] of [["a name of __proto__", "/v0/__proto__/cli/M"], ["a port of __proto__", "/v0/e/__proto__/M"], ["a message of __proto__", "/v0/e/cli/__proto__"], ["a message of toString", "/v0/e/cli/toString"], ["a path that is no UTF-8", "/v0/%ff/cli/M"], ["half of a pair in the path", "/v0/%ed%a0%80/cli/M"], ["a long name", `/v0/${"e".repeat(12_000)}/cli/M`], ["a control character", "/v0/%00%0a/cli/M"], ["an empty name", "/v0//cli/M"], ["two slashes", "//"]])
          await one(`${what}, under ${n}`, () => ask(port, "POST", target, { ...key, ...headers }, body({})), (r) => r.status >= 200 && r.status < 500 || unknown(r));
      }
      for (const [what, headers] of [["a key that is not opaque", { "conversation-key": "a" }], ["a key of bytes", { "conversation-key": "#\u00ff\u00fe" }], ["a long key", { "conversation-key": `#${"k".repeat(12_000)}` }], ["an id of bytes", { "message-id": "\u00ff" }], ["an id of JSON", { "message-id": "\"],[\"" }], ["another contract", { "viz-contract": "__proto__" }], ["an origin", { origin: "null" }],
        ["a fence that is no number", { "viz-store": "s", "viz-generation": "x" }], ["a fence", { "viz-store": "__proto__", "viz-generation": "1", "viz-start": "x", "message-id": "z" }], ["a signature", { "viz-signature": "x" }], ["two hosts of auth", { authorization: "\u00ff" }]] as [string, Record<string, string>][])
        await one(what, () => ask(port, "POST", M, { ...key, ...headers }, body({})), (r) => r.status >= 200 && r.status < 500 || unknown(r));
      if (durable) for (const [what, text] of [["a unit of nested lists", `{"messages":${deep(10_000, "[", "0", "]")}}`], ["a unit whose message is nested lists", `{"messages":[${deep(10_000, "[", "0", "]")}]}`], ["a unit whose id is nested lists", `{"messages":[{"message":"M","id":${deep(10_000, "[", "0", "]")},"fields":{}}]}`], ["a unit of __proto__", "{\"messages\":[{\"message\":\"__proto__\",\"id\":\"__proto__\",\"fields\":{\"__proto__\":1}}]}"],
        ["a unit of 150,000 messages", `{"messages":[${Array.from({ length: 150_000 }, (_x, n) => `{"message":"M","id":"${n}"}`).join()}]}`], ["an id that is half of a pair", `{"messages":[{"message":"M","id":"\\ud800","fields":${body({})}}]}`], ["a long id", `{"messages":[{"message":"M","id":"${"i".repeat(1_000_000)}","fields":${body({})}}]}`]])
        await one(what, () => ask(port, "POST", U, key, text), (r) => r.status >= 200 && r.status < 500 || unknown(r));
      if (process.argv.includes("--times")) console.log(`units ${Date.now() - since}`);
      if (name === "asking") for (const [n, args] of [["none", ""], ["a long one", `n=${"9".repeat(12_000)}`], ["__proto__", "__proto__=1"], ["no UTF-8", "n=%ff"], ["half of a pair", "k=%ed%a0%80"], ["nested lists", `n=${"[".repeat(10_000)}`], ["twice", "n=1&n=1"]])
        await one(`a read whose arguments are ${n}`, () => ask(port, "GET", `/v0/e/cli/R?${args}`, {}, ""));
      another();
      // a body past the cap: the answer reaches a client that sends the rest of it still, and one that reads only once it has sent it all;
      // past the bytes that the server drops (64 MiB) the connection may be cut before the answer is read, as the client's system says it
      for (let k = 0; k < 3; k++) await one("a body of 60 MB", () => ask(port, "POST", M, key, LARGE), (r) => r.status === 413);
      await one("a body of 80 MB", () => ask(port, "POST", M, key, Buffer.alloc(80_000_000, 97)), (r) => r.status === 413 || (r.status === 0 && /ECONNRESET|EPIPE/.test(r.body)));
      const head = `POST ${M} HTTP/1.1\r\nHost: a\r\n`, answerOf = (all: string): Said => ({ status: Number(all.slice(9, 12)), body: all.slice(0, 40) });
      await one("a body of 2 MB in small pieces, its answer read at the end", () => new Promise<Said>((ok) => {
        const c = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true }), piece = "a".repeat(8192);
        let all = "", left = 256, why = "";
        const late = setTimeout(() => { why = "not closed in 10 s"; c.destroy(); }, 10_000), more = () => { if (c.destroyed) return; if (!left--) { c.end(); c.resume(); return; } c.write(piece, () => { setImmediate(more); }); };
        c.pause(); c.on("data", (x) => { all += String(x); }); c.on("error", (e) => { why = String(e); }); c.on("close", () => { clearTimeout(late); ok(all ? answerOf(all) : { status: 0, body: `${why}${OVER}` }); });
        c.write(`${head}Content-Length: ${256 * 8192}\r\n\r\n`, more);
      }), (r) => r.status === 413);
      // a request, and one too large behind it on its connection: both are answered, the first one first, also when it is answered late
      const first = `POST /v0/${more === AUTH ? "late" : "e"}/cli/M HTTP/1.1\r\nHost: a\r\n${name === "keyed" ? "Conversation-Key: #a\r\n" : ""}Content-Length: ${Buffer.byteLength(body({}))}\r\n\r\n${body({})}`;
      await one("a request, and one too large behind it", () => new Promise<Said>((ok) => {
        const c = net.connect({ port, host: "127.0.0.1" });
        let all = "";
        const late = setTimeout(() => { c.destroy(); }, 10_000);
        c.on("data", (x) => { all += String(x); }); c.on("error", () => {}); c.on("close", () => { clearTimeout(late); ok({ status: 0, body: `by ${[...all.matchAll(/HTTP\/1\.1 (\d+)/g)].map((x) => x[1]).join() || "nothing"}` }); });
        c.write(`${first}${head}Content-Length: ${2 * CAP}\r\n\r\n${"a".repeat(2 * CAP)}`);
      }), (r) => r.body === "by 200,413");
      // a client that sends the whole of its body and leaves the connection open: the server closes it once it has read the body, not after 30 s
      await one("a body of 2 MB, of a client that never closes", () => new Promise<Said>((ok) => {
        const c = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true });
        let all = "";
        const late = setTimeout(() => { ok({ status: -1, body: `still open after ${LAST} ms` }); c.destroy(); }, LAST);
        h.server.once("connection", (its) => { its.once("close", () => { clearTimeout(late); setTimeout(() => { ok(answerOf(all)); c.destroy(); }, 50); }); });
        c.on("data", (x) => { all += String(x); }); c.on("error", () => {});
        c.write(`${head}Content-Length: ${2 * CAP}\r\n\r\n${"a".repeat(2 * CAP)}`);
      }), (r) => r.status === 413);
      // one without an end behind a request that is answered late: no more than the 64 MiB (and what the sockets hold) is read before that
      if (more === AUTH) await one("a body without an end, behind a request that is answered late", () => new Promise<Said>((ok) => {
        const c = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true }), piece = `100000\r\n${"a".repeat(CAP)}\r\n`;
        let all = "", its: net.Socket | undefined;
        const late = setTimeout(() => { c.destroy(); }, 10_000), more = () => { if (!c.destroyed) c.write(piece, () => { setImmediate(more); }); };
        h.server.once("connection", (x) => { its = x; });
        c.on("data", (x) => { all += String(x); }); c.on("error", () => {}); c.on("close", () => { clearTimeout(late); ok({ status: its!.bytesRead <= 72 * CAP ? 0 : 1, body: `after ${Math.round(its!.bytesRead / CAP)} MiB: ${all.slice(9, 12)}` }); });
        c.write(`${first}${head}Transfer-Encoding: chunked\r\n\r\n`, more);
      }), (r) => r.status === 0);
      // one without an end, of a client that reads the answer and goes on sending: its connection is cut all the same, after 30 s (here 0.3 s), or
      // after 64 MiB. Each bound is met alone, however short the waits of the machine's timers are: the slow one sends a byte at a time once it is
      // past the cap, too few for the bound of bytes, and the time of the fast one is longer than the test waits
      const endless = (ms: number, pause: number): Promise<Said> => {
        const wait = globalThis.setTimeout;
        globalThis.setTimeout = ((f: () => void, t?: number, ...a: unknown[]) => wait(f, t === 30_000 ? ms : t, ...a)) as typeof setTimeout;
        return new Promise<Said>((ok) => {
          let all = "";
          const c = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true }), large = `10000\r\n${"a".repeat(65_536)}\r\n`, chunk = pause ? "1\r\na\r\n" : large;
          const more = () => { if (!c.destroyed) c.write(chunk, () => { if (pause) wait(more, pause); else setImmediate(more); }); };
          const late = wait(() => { all = `still open after ${LAST} ms`; c.destroy(); }, LAST);
          c.on("data", (x) => { all += String(x); }); c.on("error", () => {}); c.on("close", () => { clearTimeout(late); ok(answerOf(all)); });
          c.write(`${head}Transfer-Encoding: chunked\r\n\r\n${large.repeat(CAP / 65_536 + 1)}`, more);
        }).finally(() => { globalThis.setTimeout = wait; });
      };
      await one("a body without an end, sent slowly", () => endless(300, 5), (r) => r.status === 413);
      await one("a body without an end, sent fast", () => endless(30_000, 0), (r) => r.status === 413);
      // what a client library does not send: a connection cut in the head, in the body, a wrong length, chunks that are none
      for (const [what, text] of [["a head cut", "POST /v0/e/cli/M HTTP/1.1\r\nHo"], ["a body cut", `POST ${M} HTTP/1.1\r\nHost: a\r\nContent-Length: 100\r\n\r\n{"n":`], ["chunks that are none", `POST ${M} HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n`], ["a target of bytes", "POST /v0/\u00ff\u0001/cli/M HTTP/1.1\r\nHost: a\r\nContent-Length: 0\r\n\r\n"], ["a whole URL", `POST http://x${M} HTTP/1.1\r\nHost: a\r\nContent-Length: 0\r\n\r\n`], ["no path", "POST * HTTP/1.1\r\nHost: a\r\nContent-Length: 0\r\n\r\n"], ["CONNECT", "CONNECT a:1 HTTP/1.1\r\nHost: a\r\n\r\n"], ["an upgrade", `POST ${M} HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nContent-Length: 0\r\n\r\n`], ["no HTTP", "\u0000\u0001\u0002\r\n\r\n"]])
        await one(what, () => raw(port, text));
      // an error of ours, at each place of the handler: before the body, after it, as the answer is made; it is told, and the next request is served
      const rt = (durable ? (h.runtime as Any).inner : h.runtime) as Any, faults: [string, Any, string][] = [["the port is looked for", rt.service.portByName, "get"], ["the request's names are read", rt, "comesOnce"], ["its content is made", rt, "asksOf"], ["the key is read", rt, "needsKey"]];
      if (durable) faults.push(["the count of inputs is read", h.runtime, "takesBegun"], ["the answer is made", h.runtime, "g"]);
      let met = 0;
      for (const [what, on, member] of faults) {
        if (bad.length) break;
        now = `${mode}: an error as ${what}`;
        const own = Object.getOwnPropertyDescriptor(on, member), n0 = told.length;
        let thrown = 0;
        Object.defineProperty(on, member, { configurable: true, get() { thrown++; throw new RangeError("ours"); } });
        const a = await ask(port, "POST", M, { ...key, "message-id": `f-${what}` }, body({}));
        if (own) Object.defineProperty(on, member, own); else delete on[member];
        if (!thrown) continue;
        met++;
        const good = await ask(port, "POST", M, key, body({}));
        if (bad.length) break;
        if (a.status !== 0 && a.status !== 500 && a.status !== 400 && !(what === "the answer is made" && a.status === 200)) bad.push(`${now} is answered ${a.status}`);
        if (a.body.includes("ours") && front) bad.push(`${now} is told to the caller: ${a.body}`);
        if (a.status !== 400 && !a.body.includes("ours") && told.length === n0) bad.push(`${now} (${a.status}) is told to nobody`);
        if (good.status !== 200) bad.push(`${now}: the next request is answered ${good.status}`);
      }
      if (!bad.length && met < 2) bad.push(`${mode}: ${met} of the errors of ours were met`);
      await h.close();
      if (process.argv.includes("--times")) console.log(`${mode}: ${Date.now() - since} ms`);
    }
  } finally { process.off("uncaughtException", fell); process.off("unhandledRejection", fell); peer.close(); peer.closeAllConnections(); }
  return bad;
}

/** `fails`: the failure that it must cause, and that the code without it does not have */
interface Mutation { name: string; file: string; from: string; to: string; ways: (m: string) => boolean; fails: RegExp }
const HTTP = "runtime/http.ts", FRONT = "runtime/http-frontend.ts", AT = (...its: string[]) => (m: string) => its.includes(m);
const MUTATIONS: Mutation[] = [
  { name: "the text of the values is made before the check", file: "runtime/index.ts", from: "    const its = this.message(port, msg, values);\n", to: "    JSON.stringify(values);\n    const its = this.message(port, msg, values);\n", ways: AT("serveHttp"), fails: /nested lists for a field of int, under .* is answered 400 .*Maximum call stack/ },
  { name: "the content is made out of the check", file: HTTP, from: "        if (names.retry !== undefined) content = contentOf(runtime, port, null, { msg, values });\n      } catch (e) {", to: "      } catch (e) {", ways: AT("serveHttp"), fails: /nested lists for a field of int, under .* is answered 500 .*the request failed/ },
  { name: "a date's refusal has the whole text of what came", file: "lang/dates.ts", from: "it is ${shownValue(v)}`;", to: "it is ${JSON.stringify(v)}`;", ways: AT("serveHttp"), fails: /nested lists for a field of date, under .* is answered 500 .*Maximum call stack/ },
  { name: "no boundary", file: FRONT, from: "    try { f(...a); } catch (e) {\n      const bad", to: "    f(...a);\n    try { /* gone */ } catch (e) {\n      const bad", ways: AT("serveHttp"), fails: /an error as the port is looked for ends the process: ours/ },
  { name: "no boundary around the body of serveHttp and serveDurable", file: HTTP, from: "  req.on(\"end\", safe(() => { if (!over) body(Buffer.concat(chunks)); }));", to: "  req.on(\"end\", () => { if (!over) body(Buffer.concat(chunks)); });", ways: AT("serveHttp", "serveDurable"), fails: /an error as the port is looked for ends the process: ours/ },
  { name: "no boundary around the listener of serveHttp", file: HTTP, from: "    safe(() => { serve(req, res, safe); })();", to: "    serve(req, res, safe);", ways: AT("serveHttp with cors"), fails: /an error as the port is looked for ends the process: ours/ },
  { name: "no boundary around the listener of serveDurable", file: HTTP, from: "    safe(() => { serve(safe); })();", to: "    serve(safe);", ways: AT("serveDurable with cors"), fails: /an error as the port is looked for ends the process: ours/ },
  { name: "a connection is closed with bytes of the request still to come", file: FRONT, from: "if (headers.connection !== \"close\" || req.complete) {", to: "if (res) {", ways: AT("serveHttp"), fails: /is answered 0 .*(ECONNRESET|EPIPE).* \(a body over the cap\)/ },
  { name: "a refused body without an end is read for ever", file: FRONT, from: "late = setTimeout(() => { socket.destroy(); }, DROPPED_FOR);", to: "late = setTimeout(() => {}, DROPPED_FOR);", ways: AT("serveHttp"), fails: /a body without an end, sent slowly is answered/ },
  { name: "a refused body without an end is read without a bound of its bytes", file: FRONT, from: "if (left < 0) { req.pause(); over(); } });", to: "});", ways: AT("serveHttp"), fails: /a body without an end, sent fast is answered/ },
  { name: "our half is closed before the answers before are written", file: FRONT, from: "  res.write(text, () => {\n", to: "  res.write(text);\n  setImmediate(() => {\n", ways: AT("serveHttp with authenticate"), fails: /a request, and one too large behind it is answered 0 by (nothing|200)$/ },
  { name: "a refused body that ended leaves its connection open", file: FRONT, from: "  req.once(\"close\", () => { read = true; over(); });\n", to: "", ways: AT("serveHttp"), fails: /a body of 2 MB, of a client that never closes is answered -1 still open/ },
  { name: "all is read of a refused body while an answer before it is owed", file: FRONT, from: "req.pause(); over(); }", to: "over(); }", ways: AT("serveHttp with authenticate"), fails: /behind a request that is answered late is answered 1 after \d+ MiB/ },
  { name: "the host is not told", file: FRONT, from: "      reportTo(opts, e, path, { method: req.method", to: "      if (!e) reportTo(opts, e, path, { method: req.method", ways: AT("serveHttp"), fails: /an error as the port is looked for \(500\) is told to nobody/ },
  { name: "a request with no answer is left open", file: FRONT, from: "      if (!res.writableEnded) req.socket.destroy();\n      if (bad)", to: "      if (bad)", ways: AT("serveDurable"), fails: /an error as the answer is made is answered -1/ },
  { name: "the same, once an async authenticate has answered", file: FRONT, from: ".catch(safe((e: unknown) => { throw e; }));", to: ".catch(safe(unknown));", ways: AT("serveDurable with authenticate"), fails: /an error as the answer is made is answered -1/ },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-request-faults-")), t0 = Date.now(), i = process.argv.indexOf("--mutations");
let failed = 0;
if (i < 0) {
  const H = await import("../src/runtime/http-store.js");
  // (`--all` goes on after a failure; a version before 0.2 has only some of the ways)
  const bad = await play(tmp, H, (m) => "serveDurable" in H || !/durable|cors|authenticate|senders$/i.test(m), process.argv.includes("--all"), process.argv.includes("--whole"));
  for (const b of bad) console.log(`  FAIL ${b}`);
  failed = bad.length;
  if (!failed) console.log("  ok   every request is answered, and the next one is served");
} else {
 const those = MUTATIONS.filter((mu) => !process.argv[i + 1] || mu.name.includes(process.argv[i + 1]));
 // the code with no mutation first: what it fails itself shows nothing of a mutation
 const its = await play(tmp, await import("../src/runtime/http-store.js"), (m) => those.some((mu) => mu.ways(m)), true);
 for (const b of its) console.log(`  FAIL the code with no mutation: ${b}`);
 failed = its.length;
 if (!failed) for (const [n, mu] of those.entries()) {
  const dir = path.join(tmp, `m${n}`), file = path.join(dir, mu.file);
  fs.cpSync(path.join(VIZ, "src"), dir, { recursive: true });
  let text = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  if (text.split(mu.from).length !== 2) throw new Error(`the text to replace of '${mu.name}' occurs ${text.split(mu.from).length - 1} times in ${mu.file}`);
  text = text.replace(mu.from, () => mu.to);
  if (mu.name === "the content is made out of the check") text = text.replace("      // (a port whose conversation is not the caller's to name reads", () => "      if (names.retry !== undefined) content = contentOf(runtime, port, null, { msg, values: JSON.parse(JSON.stringify(values)) as Value[] });\n      // (a port whose conversation is not the caller's to name reads");
  fs.writeFileSync(file, text);
  const bad = await play(tmp, await import(pathToFileURL(path.join(dir, "runtime/http-store.ts")).href) as Http, mu.ways), meant = !!bad[0] && mu.fails.test(bad[0]);
  if (!meant) failed++;
  console.log(meant ? `  ok   mutation '${mu.name}': ${bad[0].slice(0, 260)}` : `  FAIL mutation '${mu.name}' ${bad.length ? `fails, but not as it must (${mu.fails}): ${bad[0].slice(0, 260)}` : "is not noticed"}`);
 }
}
console.log(`request-faults: ${failed ? `${failed} failed` : "all passed"} (${Date.now() - t0} ms)`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
