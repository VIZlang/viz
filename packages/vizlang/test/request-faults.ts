// No request ends the process: whatever a client sends, `serveHttp` and `serveDurable` answer it (or close its connection), and the
// next request is served. Each handler of the two (the plain one, and the one of a program with reads or senders, or of a host that
// gives `authenticate` or `cors`), with texts that a check, a hash or an error's own text may not survive, under each name of a request.
// And no answer has the text of an error that a function of the host, its clock or its disk threw: the operator is told it, once.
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
  /** whether the body was not read for an error of the engine: each of these is, and gets a word on what it is */
  const engine = (r: Said) => r.body.includes("call stack") || r.body.includes("could not be read");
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
          if (whole || !durable || (k + way) % under.length === u) await one(`${what}, under ${n}`, () => ask(port, "POST", M, { ...key, ...headers }, text), (r) => !engine(r) && (large ? r.status === 413 : r.status === 400 || (fine && (r.status === 200 || r.status === 409 || unknown(r)))));
          if (!durable || n !== "no name") continue;
          if (typeof text === "string") await one(`${what}, in a unit`, () => ask(port, "POST", U, key, `{"messages":[{"message":"M","id":"${what}","fields":${text || "0"}}]}`), (r) => !engine(r) && (r.status >= 200 && r.status < 500 || unknown(r)));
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

const SECRET = "connect ECONNREFUSED postgres://app:s3cret@10.0.0.7/db";
/** whether a timer of the process calls this: the stack says so, read whole */
const byTimer = (): boolean => { const was = Error.stackTraceLimit; Error.stackTraceLimit = Infinity; try { return /\b_onTimeout\b/.test(new Error().stack!); } finally { Error.stackTraceLimit = was; } };
/** What a client and the operator are told of an error at a request, by each adapter of the code in `dir`, the plain handler and the one of `cors` */
async function texts(tmp: string, dir: string): Promise<string[]> {
  const at = (f: string) => import(pathToFileURL(path.join(dir, "runtime", f)).href) as Promise<Any>;
  const [H, R, D, { MemoryStore }] = await Promise.all(["http-store.ts", "index.ts", "durable/index.ts", "store/memory.ts"].map(at));
  const g = await loadGenerated(load(`type Id = opaque
contract J { key m: Id  message Job  message Ack  queue 2  protocol { initial R  R ? Job -> W  W ! Ack -> D } }
contract C { key c: Id  message M  protocol { initial I  I ? M -> I } }
type L = timeline
service S { provides cli: C  provides jobs: J max 2  external ok(): bool  external pure same(n: int[0..3]): bool  time { timer lag 1s }  faults { redeliver on jobs } }`,
  "component X for S per id: Id { var v: bool = false  var l: L = none  timer T  on cli?M { l = now(L)  if same(1) { }  if ok() { v = true  start T after 1h } }  on jobs?Job { if ok() { send jobs!Ack } }  on T { } }"), tmp, "texts") as Any;
  const bad: string[] = [], real = console.error, lines: string[] = [];
  console.error = (...x: unknown[]) => { lines.push(x.join(" ")); };
  try {
    for (const durable of [false, true]) for (const cors of [false, true]) for (const hooked of [true, false]) {
      let ok: () => Any = () => true, same: () => Any = () => true, height = 100, clock: () => Any = () => 1000, key: (e: string) => string | void = () => {}, sink: () => void = () => {}, broken = "", brief = "", down = "", fault: unknown;
      const eio = Object.assign(new Error(`EIO: ${SECRET}`), { code: "EIO" });
      const told: string[] = [], breaches: string[] = [], base = new MemoryStore() as Any;
      const store = new Proxy(base, { get: (o, k) => (typeof o[k] !== "function" ? o[k] : (...a: unknown[]) => { if (down === k && (!brief || a[0] === brief)) { if (brief) down = ""; throw fault; } const r = o[k](...a); return k === "read" && a[0] === broken && r.state ? { ...r, state: { ...r.state, v: r.state.v + 7 } } : r; }) });
      const host = { externals: { ok: () => ok(), same: () => same() }, checkPure: true, counters: { L: () => height }, clock: () => clock(), instanceKey: (e: string) => key(e) ?? `#${e}`, onNotice: () => {}, onBreach: (_e: string, b: string[]) => { breaches.push(...b); sink(); }, onViolation: () => {}, onStoreBreach: () => {} };
      const o = { peers: {}, ...(cors ? CORS : {}), ...(hooked ? { onRequestError: (e: unknown) => { told.push(R.describeThrown(e)); } } : {}) };
      const h = durable ? await H.serveDurable(g, { store, generation: 1, peerAuth: "none", horizon: 1, ...host, ...o }) : await H.serveHttp(g, host, o);
      const mode = `${durable ? "serveDurable" : "serveHttp"}${cors ? " with cors" : ""}${hooked ? "" : ", no onRequestError"}`, port = (h.server.address() as net.AddressInfo).port;
      /** the clock throws once, at the request. A timer that the adapter holds (T, of an hour) looks at the clock too, first some 200 ms after it was armed: a look between here and the request would take the error, and the request would be taken */
      const clockThrows = (made: () => unknown) => () => { clock = () => { if (byTimer()) return 1000; clock = () => 1000; throw made(); }; };
      let n = 0;
      /** one request while `set` holds, which is answered `want` and told `times`; then the same is taken */
      const one = async (what: string, set: () => void, want: [number, string], times = 1, target = "/v0/e/cli/M", text = "{}") => {
        const name = { "message-id": `m${n++}` }, method = target.endsWith("~places") ? "GET" : "POST", go = () => ask(port, method, target, name, method === "GET" ? "" : text);
        lines.length = told.length = 0;
        set();
        const r = await go();
        ok = () => true; clock = () => 1000; key = () => {}; down = "";
        const its = [...told, ...lines].filter((x) => x.includes("s3cret")).length;
        if (r.status !== want[0] || (want[0] && r.body !== want[1])) bad.push(`${mode}: ${what} is answered ${r.status} ${r.body}`);
        if (its !== times) bad.push(`${mode}: ${what} is told ${its} times: ${JSON.stringify([told, lines])}`);
        const again = await go();
        if (again.status !== 200) bad.push(`${mode}: ${what}: the same request again is answered ${again.status} ${again.body}`);
        // (what a failure left owed is paid: no wake of it meets, or tells, what the next one sets)
        for (const t = Date.now(); durable && h.runtime.owing(target.split("/")[2]) && Date.now() - t < 1000;) await new Promise((ok) => setTimeout(ok, 1));
      };
      const plain = async (id: string, e = "e") => { const r = await ask(port, "POST", `/v0/${e}/cli/M`, { "message-id": id }, "{}"); return { status: r.status, ...JSON.parse(r.body) as { code?: string; error?: string; breach?: string[] } }; };
      const step: [number, string] = [500, '{"outcome":"error","error":"the step failed"}'], throws = (x: unknown) => () => { throw x; };
      await one("an external that throws", () => { ok = throws(new Error(SECRET)); }, step);
      await one("an external that throws a text", () => { ok = throws(SECRET); }, step);
      await one("an external that throws an object", () => { ok = throws({ url: SECRET }); }, step);
      await one("a clock that throws", clockThrows(() => new Error(SECRET)), step);
      await one("a clock that throws an error of the runtime's class", clockThrows(() => new R.RuntimeError(SECRET)), step);
      // (the free places of a name with no instance: its key is the host's)
      const read = '{"outcome":"error","error":"the read failed"}';
      await one("an instanceKey that throws at the free places", () => { key = throws(new Error(SECRET)); }, durable || cors ? [500, read] : [400, '{"error":"the read failed"}'], 1, `/v0/p${n}/jobs/~places`);
      await one("an instanceKey that throws an error of the runtime's class at the free places", () => { key = throws(new R.RuntimeError(SECRET)); }, durable || cors ? [500, read] : [400, '{"error":"the read failed"}'], 1, `/v0/p${n}/jobs/~places`);
      if (durable) {
        await one("an external that throws in a unit", () => { ok = throws(new Error(SECRET)); }, step, 1, "/v0/e/cli", '{"messages":[{"message":"M","id":"u1","fields":{}}]}');
        await one("a disk that fails at a read", () => { down = "read"; fault = eio; }, step);
        await one("a store that fails with an error of the runtime's class", () => { down = "read"; fault = new R.RuntimeError(SECRET); }, step);
        // (what it holds is not known: no answer)
        await one("a disk that fails at a commit", () => { down = "commit"; fault = eio; }, [0, ""]);
      }
      await one("an external that lets a BadMessage of its own delivery through", () => { ok = throws(new R.BadMessage(SECRET)); }, step);
      // the finding of a request whose id is on record is known by itself: neither a text that is equal to a breach of the step is one, nor the finding of another instance
      if (durable) {
        const past = async (e: string) => { for (const id of ["x", "y"]) await plain(id, e); return plain("x", e); };
        const its = await past("q");
        if (its.status !== 500 || its.code !== "runtime.recorded_not_run") bad.push(`${mode}: an id on record without its answer is answered ${JSON.stringify(its)}`);
        height -= 7;
        const text = `L moved back by 7, from ${height + 7} to ${height}; the timeline has no moves back`;
        ok = throws(new Error(text)); breaches.length = 0;
        const equal = await plain("t1");
        if (breaches.join() !== text || equal.status !== 500 || equal.code !== undefined || equal.error !== "the step failed") bad.push(`${mode}: an error with the text of a breach (${breaches.join()}) is answered ${JSON.stringify(equal)}`);
        ok = () => { ok = () => true; h.runtime.receive("q", "cli", "M", [], { id: "x", retry: true }); return true; };
        const other = await plain("t2");
        ok = () => true;
        if (other.status !== 500 || other.code !== undefined || other.error !== "the step failed") bad.push(`${mode}: the finding of another instance is answered ${JSON.stringify(other)}`);
      }
      await one("an external that lets the error of another step through", () => { ok = throws(new R.StepError([SECRET], new R.BadMessage(SECRET))); }, step);
      await one("an external that lets the refusal of another step through", () => { ok = throws(new R.StepError([SECRET], new R.RuntimeError(SECRET))); }, step);
      await one("an external that lets a BadMessage through, at a broker's delivery", () => { ok = throws(new R.BadMessage(SECRET)); }, step, 1, `/v0/j${n}/jobs/Job`);
      await one("an external that lets the BadMessage of another step through, at a broker's delivery", () => { ok = throws(new R.StepError([SECRET], new R.BadMessage(SECRET))); }, step, 1, `/v0/j${n}/jobs/Job`);
      // (a step that found a breach of its own before the external threw: the runtime's error has the host's as its cause)
      height -= 3;
      await one("an external that throws a BadMessage after a breach", () => { ok = throws(new R.BadMessage(SECRET)); }, cors ? step : [500, `{"outcome":"error","error":"the step failed","breach":["L moved back by 3, from ${height + 3} to ${height}; the timeline has no moves back"]}`]);
      // a refusal that a function of the host lets through is of a request that the host made: another runtime's, or this one's to another instance
      const refusals: [string, () => unknown][] = [["StaleGeneration", () => new D.StaleGeneration(SECRET, SECRET, 1, 2)], ["IdReuse", () => new D.IdReuse(SECRET, SECRET, SECRET)], ["OverCapacity", () => new D.OverCapacity(SECRET, SECRET, 3, 2)], ["ReceivedBefore", () => new D.ReceivedBefore(SECRET, SECRET, SECRET)],
        ["RunStopped", () => new D.RunStopped(SECRET)], ["StoreBreach", () => new D.StoreBreach(SECRET, { failed: [SECRET] })], ["Quarantined", () => new D.Quarantined(SECRET)]];
      for (const [name, made] of refusals) await one(`an external that lets a ${name} through`, () => { ok = throws(made()); }, step);
      await one("an external that lets a step with a Quarantined through", () => { ok = throws(new R.StepError([SECRET], new D.Quarantined(SECRET))); }, step);
      height -= 3;
      const parts = `"breach":["L moved back by 3, from ${height + 3} to ${height}; the timeline has no moves back"]}`;
      await one("a step whose cause is another's Quarantined", () => { ok = throws(new D.Quarantined(SECRET)); }, cors ? step : [500, `{"outcome":"error","error":"the step failed",${parts}`]);
      if (durable) await one("a clock that lets an OtherRules through", clockThrows(() => new R.OtherRules(SECRET, h.runtime.inner, {})), step);
      for (const [name, made] of durable ? refusals : []) {
        height -= 3; sink = throws(made()); lines.length = told.length = 0;
        const r = await plain(`k${n++}`), its = [...told, ...lines].filter((x) => x.includes("s3cret")).length;
        sink = () => {};
        if (r.status !== 200 || its !== 1) bad.push(`${mode}: an onBreach that lets a ${name} through: the request is answered ${JSON.stringify(r)}, and the error told ${its} times: ${JSON.stringify([told, lines])}`);
      }
      if (durable) {
        // (for one operation of a name of its own: the wake of an instance owed would meet it too, and tell it)
        for (const [name, made] of [["a BadMessage", () => new R.BadMessage(SECRET)], ["a StepError", () => new R.StepError([SECRET], new R.BadMessage(SECRET))], ["a refusal of a sender", () => new R.RuntimeError(SECRET, undefined, { code: "runtime.sender_refused" })], ...refusals.map(([x, f]) => [`a ${x}`, f] as const)] as const) {
          await one(`a store that throws ${name}`, () => { brief = `s${n}`; down = "read"; fault = made(); }, step, 1, `/v0/s${n + 1}/cli/M`);
          await one(`a store that throws ${name} at the free places`, () => { brief = `s${n}`; down = "read"; fault = made(); }, [500, read], 1, `/v0/s${n + 1}/jobs/~places`);
          await one(`a store that throws ${name} at a broker's delivery`, () => { brief = `s${n}`; down = "read"; fault = made(); }, step, 1, `/v0/s${n + 1}/jobs/Job`);
        }
        brief = "";
        // (a breach that this run found: of the instance that it is of, and an error of the host for a step of another)
        await plain("b1", "qq");
        await one("an external that lets the breach of another instance through", () => { broken = "qq"; ok = () => { try { h.runtime.receive("qq", "cli", "M", [], { id: "b2" }); } catch (e) { (e as Error).message += " s3cret"; throw e; } }; }, step);
        const its = await plain("b3", "qq");
        broken = "";
        if (its.status !== 500 || !its.error?.includes("quarantined")) bad.push(`${mode}: an instance with a breach of its store is answered ${JSON.stringify(its)}`);
        // (and of the instance itself, found by an entry that a function of the host made on it: this run's own word)
        await plain("k1", "qk");
        ok = () => { broken = "qk"; h.runtime.wake("qk"); return true; };
        const own = await plain("k2", "qk");
        broken = ""; ok = () => true;
        if (own.status !== 500 || !own.error?.includes("quarantined")) bad.push(`${mode}: an instance whose breach an external lets through is answered ${JSON.stringify(own)}`);
      }
      // the key of an instance is the host's: no answer has it
      key = () => SECRET;
      await plain("y1", `y${n}`);
      const second = await ask(port, "GET", `/v0/y${n}b/jobs/~places`, {}, "");
      key = () => {};
      if (second.status !== 409 || second.body !== '{"outcome":"rejected","code":"runtime.instance_key_taken","error":"the instance key of this name is another instance\'s: nothing was run"}') bad.push(`${mode}: the free places of a name with another instance's key are answered ${second.status} ${second.body}`);
      // a stop of this run that a function of the host lets through is this run's own: nothing is sent after it
      const stops = async () => {
        if (!durable) return;
        lines.length = told.length = 0;
        ok = () => { base.fence(99); h.runtime.receive("q2", "cli", "M", [], { id: "s1" }); return true; };
        const r = await ask(port, "POST", "/v0/e/cli/M", { "message-id": "s2" }, "{}");
        if (r.status !== 0 || !h.runtime.isStopped) bad.push(`${mode}: a stop of the run in an external is answered ${r.status} ${r.body}`);
        if (told.length + lines.length) bad.push(`${mode}: a stop of the run in an external is told ${told.length + lines.length} times: ${JSON.stringify([told, lines])}`);
      };
      // a pure external that answers two ways: what it answered is for onBreach alone
      let twice = 0;
      same = () => (twice++ ? { url: SECRET } : true); breaches.length = 0;
      const two = await ask(port, "POST", `/v0/z${n}/cli/M`, { "message-id": "z" }, "{}");
      same = () => true;
      if (two.status !== 500 || two.body.includes("s3cret") || (!cors && !two.body.includes('"breach":["purity: the external predicate \'same\' is declared pure, and gave two answers for the same arguments"]')) || !breaches.join().includes("s3cret")) bad.push(`${mode}: a pure external that answers two ways is answered ${two.body}, and onBreach has ${breaches.join()}`);
      if (cors) { await stops(); await h.close(); continue; }
      // an error of the engine as the body is read (a body longer than its longest text, say)
      const parse = JSON.parse, engine = () => { throw new RangeError(SECRET); }, names = new Proxy({}, { ownKeys: engine });
      for (const [what, read, target] of [["a body", engine, "/v0/e/cli/M"], ["the names of the fields", () => names, "/v0/e/cli/M"], ...(durable ? [["the fields of a unit", () => ({ messages: [{ message: "M", id: "n", fields: names }] }), "/v0/e/cli"] as const] : [])] as const) {
        lines.length = told.length = 0;
        // (of this body alone: a wake may read what it keeps meanwhile)
        JSON.parse = (text: string, ...more: Any[]) => (text === "{   }" ? read() : parse(text, ...more) as unknown);
        const r = await ask(port, "POST", target, {}, "{   }");
        JSON.parse = parse;
        if (r.status !== 400 || r.body !== '{"error":"the body could not be read"}' || told.length + lines.length !== 1) bad.push(`${mode}: an error of the engine at ${what} is answered ${r.status} ${r.body}, and told ${told.length + lines.length} times`);
      }
      // the runtime's own word on the request
      const word = async (what: string, e: unknown, want: string) => {
        Object.defineProperty(h.runtime, "receive", { configurable: true, value: () => { throw e; } });
        lines.length = told.length = 0;
        const r = await ask(port, "POST", "/v0/e/cli/M", { "message-id": `w${n++}` }, "{}");
        delete h.runtime.receive;
        if (r.status !== 500 || r.body !== want || told.length + lines.length) bad.push(`${mode}: ${what} is answered ${r.status} ${r.body}, and told ${told.length + lines.length} times`);
      };
      await word("a refusal of the runtime", new R.RuntimeError("a step of 'e' is going on", undefined, { code: "runtime.reentrant_delivery" }), '{"outcome":"error","error":"a step of \'e\' is going on"}');
      if (durable) await word("an instance in quarantine", new D.Quarantined("instance 'e' is quarantined"), '{"outcome":"error","error":"instance \'e\' is quarantined"}');
      await stops();
      await h.close();
    }
    bad.push(...await senders(tmp, R, H, D, MemoryStore));
  } finally { console.error = real; }
  return bad;
}
/** VIZ senders whose receiver has an external that lets the refusal of another runtime through, once: nothing is lost, and the sender's run goes on */
async function senders(tmp: string, R: Any, H: Any, D: Any, Store: Any): Promise<string[]> {
  const B = "contract B { message M(n: int[0..9])  queue 4  protocol { initial I  I ? M -> I } }\n", S = "a".repeat(32), bad: string[] = [];
  const recv = await loadGenerated(load(`${B}service S { provides cli: B  external ok(): bool }`, "component X for S { var n: int[0..9] = 0  on cli?M(x) { if ok() { n = min(n + x, 9) } } }"), tmp, "receives") as Any;
  const send = await loadGenerated(load(`${B}contract G { message Go(n: int[0..9])  protocol { initial I  I ? Go -> I } }\nservice S { provides g: G  requires cli: B }`, "component X for S { on g?Go(n) { send cli!M(n) } }"), tmp, "sends") as Any;
  for (const cors of [false, true]) for (const durable of [false, true]) for (const kind of ["StaleGeneration", "IdReuse"]) {
    const other = new D.DurableRuntime(recv, { store: new Store(), generation: 1, externals: { ok: () => true }, onNotice: () => {}, onBreach: () => {} });
    other.start();
    const first = kind === "IdReuse" ? { id: "k", content: ["1"], callers: true } : { id: `${S}:o:cli:1`, from: S, generation: 5 }, then = kind === "IdReuse" ? { id: "k", content: ["2"], callers: true } : { id: `${S}:o:cli:2`, from: S, generation: 4 };
    other.receive("o", "cli", "M", [1], first);
    let left = 1, threw = "";
    const told: string[] = [], lost: string[] = [], notices: string[] = [], quiet = { store: new Store(), generation: 1, peerAuth: "none" };
    const r = await H.serveDurable(recv, { ...quiet, peers: {}, ...(cors ? CORS : {}), externals: { ok: () => { if (left-- > 0) try { other.receive("o", "cli", "M", [2], then); } catch (e) { threw = (e as Error).name; throw e; } return true; } }, onNotice: () => {}, onRequestError: (e: Error) => { told.push(e.name); } });
    const its = { peers: { cli: r.url }, retryDelay: 5, onLost: (m: { id: string }) => { lost.push(m.id); } }, onNotice = (x: string) => { notices.push(x); };
    const s = durable ? await H.serveDurable(send, { ...quiet, store: new Store(), ...its, onNotice }) : await H.serveHttp(send, { onNotice }, its);
    const go = async (id: string) => (await ask((s.server.address() as net.AddressInfo).port, "POST", "/v0/s/g/Go", { "message-id": id }, '{"n":3}')).status, n = () => (r.runtime.payload("s")?.inst?.state?.v as Any)?.n;
    const a = await go("g1");
    for (const t = Date.now(); n() !== 3 && !lost.length && !s.runtime.isStopped && Date.now() - t < 3000;) await new Promise((ok) => setTimeout(ok, 5));
    const b = await go("g2");
    for (const t = Date.now(); n() !== 6 && !lost.length && !s.runtime.isStopped && Date.now() - t < 3000;) await new Promise((ok) => setTimeout(ok, 5));
    if (threw !== kind || a !== 200 || b !== 200 || n() !== 6 || lost.length || s.runtime.isStopped || told.join() !== kind) bad.push(`a sender by ${durable ? "serveDurable" : "serveHttp"}, its receiver${cors ? " with cors" : ""} letting a ${kind} (${threw}) through once: its client got ${a} and ${b}, the receiver has ${n()} of 6, lost ${lost.join()}, ${s.runtime.isStopped ? "its run stopped" : "its run goes on"}, the receiver's host told ${told.join()}`);
    await s.close(); await r.close();
  }
  // a step of the adapter's own timer whose external does the same: the host is told
  // a step refused for an error that an external let through, which no onViolation hears of: the host is told, once, with the kind and the code alone.
  // (another refused step is told so only to a host that tells its callers apart)
  const over = await loadGenerated(load(`${B}service S { provides cli: B  external ok(): bool }`, "component X for S { var n: int[0..9] = 0  on cli?M(x) { if ok() { n = n + x } } }"), tmp, "refuses") as Any;
  for (const cors of [false, true]) for (const durable of [false, true]) for (const hooked of [false, true]) for (const heard of [false, true]) {
    const told: string[] = [], lines: string[] = [], seen: string[] = [], real = console.error;
    let ok: () => boolean = () => true;
    const host = { externals: { ok: () => ok() }, onNotice: () => {}, onBreach: () => {}, ...(heard ? { onViolation: (_e: string, v: Any) => { seen.push(v.code); } } : {}) };
    const o = { peers: {}, ...(cors ? CORS : {}), ...(hooked ? { onRequestError: (e: Any) => { told.push(`${e.name}: ${e.message}`); } } : {}) };
    const h = durable ? await H.serveDurable(over, { store: new Store(), generation: 1, peerAuth: "none", ...host, ...o }) : await H.serveHttp(over, host, o);
    const port = (h.server.address() as net.AddressInfo).port, mode = `${durable ? "serveDurable" : "serveHttp"}${cors ? " with cors" : ""}${hooked ? "" : ", no onRequestError"}${heard ? ", with onViolation" : ""}`;
    const cases: [string, string, () => boolean, string, string][] = [
      ["an OtherRules of an external", "runtime.tz_stored_mismatch", () => { throw new R.OtherRules("s3cret", {}, {}); }, "/v0/e/cli/M", '{"n":1}'],
      ["a delivery of an external to its own instance", "runtime.reentrant_delivery", () => { h.runtime.receive("e", "cli", "M", [1], { id: "in" }); return true; }, "/v0/e/cli/M", '{"n":1}'],
      ["a value out of its range", "runtime.out_of_range", () => true, "/v0/r/cli/M", '{"n":9}'],
      ...(durable && !cors ? [["an OtherRules of an external, in a unit", "runtime.tz_stored_mismatch", () => { throw new R.OtherRules("s3cret", {}, {}); }, "/v0/u/cli", '{"messages":[{"message":"M","id":"u1","fields":{"n":1}}]}'] as [string, string, () => boolean, string, string]] : [])];
    console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
    try {
      await ask(port, "POST", "/v0/r/cli/M", { "message-id": "r0" }, '{"n":9}');
      for (const [what, code, f, target, text] of cases) {
        ok = f; told.length = lines.length = seen.length = 0;
        const r = await ask(port, "POST", target, target.endsWith("/M") ? { "message-id": code } : {}, text);
        ok = () => true;
        const its = [...told, ...lines], want = heard || (!cors && target.startsWith("/v0/r/")) ? 0 : 1;
        if (r.status !== 500 || !r.body.includes(`"kind":"runtime_error","code":"${code}"`) || r.body.includes("s3cret")) bad.push(`${mode}: ${what} is answered ${r.status} ${r.body}`);
        if (its.length !== want || (hooked ? lines : told).length || its.some((x) => !x.includes(`the step was refused: runtime_error [${code}]`) || x.includes("s3cret")) || seen.join() !== (heard ? code : "")) bad.push(`${mode}: ${what} is told ${its.length} times: ${JSON.stringify([told, lines, seen])}`);
      }
    } finally { console.error = real; await h.close(); }
  }
  // the same, where a hook that is called after the answer throws in place of the delivery: the host has both, each once
  const lined = await loadGenerated(load(`${B}type L = timeline\nservice S { provides cli: B  external ok(): bool  time { timer lag 1s } }`, "component X for S { var l: L = none  on cli?M(x) { l = now(L)  if ok() { } } }"), tmp, "refuses-late") as Any;
  for (const cors of [false, true]) for (const durable of [false, true]) for (const kind of ["StoreBreach", "RunStopped", "Error"]) for (const unit of durable && !cors ? [false, true] : [false]) {
    const told: string[] = [], real = console.error, mode = `${durable ? "serveDurable" : "serveHttp"}${cors ? " with cors" : ""}`, what = `a refusal by an external, and an onBreach that throws ${kind === "Error" ? "an Error" : `a ${kind} of another run`}${unit ? ", in a unit" : ""}`;
    let height = 100, ok = (): boolean => true;
    const late = (): unknown => (kind === "StoreBreach" ? new D.StoreBreach("z", { verdict: "breach", failed: ["K4: another"], named: {} }) : kind === "RunStopped" ? new D.RunStopped("another") : new Error("the hook"));
    const host = { externals: { ok: () => ok() }, counters: { L: () => height }, clock: () => 1000, onNotice: () => {}, onBreach: () => { throw late(); } };
    const o = { peers: {}, ...(cors ? CORS : {}), onRequestError: (e: Any) => { told.push(e instanceof H.RefusedStep ? "the refusal" : "the hook's"); } };
    const h = durable ? await H.serveDurable(lined, { store: new Store(), generation: 1, peerAuth: "none", ...host, ...o }) : await H.serveHttp(lined, host, o), port = (h.server.address() as net.AddressInfo).port;
    const go = (id: string) => (unit ? ask(port, "POST", "/v0/e/cli", {}, `{"messages":[{"message":"M","id":"${id}","fields":{"n":1}}]}`) : ask(port, "POST", "/v0/e/cli/M", { "message-id": id }, '{"n":1}'));
    console.error = (...a: unknown[]) => { told.push(a.join(" ").includes("the step was refused") ? "the refusal" : "the hook's"); };
    try {
      await go("a");
      height = 90; ok = () => { throw new R.OtherRules("s3cret", {}, {}); }; told.length = 0;
      const r = await go("b");
      if (r.status !== 500 || !r.body.includes('"runtime.tz_stored_mismatch"')) bad.push(`${mode}: ${what}: answered ${r.status} ${r.body}`);
      if (told.sort().join() !== "the hook's,the refusal") bad.push(`${mode}: ${what}: the host is told ${told.join() || "nothing"}`);
    } finally { console.error = real; await h.close(); }
  }
  const timed = await loadGenerated(load("contract G { message Go  protocol { initial I  I ? Go -> I } }\nservice S { provides g: G  external ok(): bool  time { timer lag 1h } }", "component X for S { timer T  on g?Go { start T after 1ms }  on T { if ok() { } } }"), tmp, "timed") as Any;
  for (const name of ["RunStopped", "StaleGeneration"]) {
    const told: string[] = [], h = await H.serveDurable(timed, { store: new Store(), generation: 1, peerAuth: "none", peers: {}, externals: { ok: () => { throw name === "RunStopped" ? new D.RunStopped("another") : new D.StaleGeneration("o", "s", 1, 2); } }, onNotice: () => {}, onError: (e: Error) => { told.push(e.name); } });
    await ask((h.server.address() as net.AddressInfo).port, "POST", "/v0/e/g/Go", {}, "{}");
    for (const t = Date.now(); !told.length && Date.now() - t < 1000;) await new Promise((ok) => setTimeout(ok, 5));
    if (told.join() !== name) bad.push(`serveDurable: a timer whose external lets a ${name} through is told as '${told.join()}'`);
    await h.close();
  }
  bad.push(...await madeValues(tmp, R, H, Store));
  return bad;
}
/** What the source of the values of `new` (`fresh`) throws, whatever it is: a request is answered, with no text of it, and the host is told once: `onViolation`, or
 *  without it as a refusal of an external is; a null, of which the step makes no violation, as any error of a step. So at a unit, at a timer, and in process at a request of a clause */
async function madeValues(tmp: string, R: Any, H: Any, Store: Any): Promise<string[]> {
  const bad: string[] = [], real = console.error, quiet = { onNotice: () => {}, onBreach: () => {} };
  const g = await loadGenerated(load(`type K = opaque\ncontract C { message M(n: int[0..9])  queue 4  protocol { initial I  I ? M -> I } }\nservice S { provides cli: C  external ok(): bool  time { timer lag 1h } }`,
    "component X for S { var k: K = none  var n: int[0..3] = 0  timer T  on cli?M(x) { if x == 1 { k = new }  if x == 2 { start T after 1ms }  if x == 9 { if ok() { n = x } } }  on T { k = new } }"), tmp, "makes") as Any;
  const kinds: [string, () => unknown][] = [["an Error", () => new Error("s3cret")], ["a BadMessage", () => new R.BadMessage("s3cret")], ["a RuntimeError", () => new R.RuntimeError("s3cret")], ["a RuntimeError that no JSON has", () => Object.assign(new R.RuntimeError("x"), { message: { toJSON() { throw new Error("s3cret"); }, toString: () => "s3cret" } })],
    ["a RuntimeError with a where that no JSON has", () => Object.assign(new R.RuntimeError("s3cret"), { where: { toJSON() { throw new Error("s3cret"); } } })],
    ["a text", () => "s3cret"], ["a symbol", () => Symbol("s3cret")], ["null", () => null], ["undefined", () => undefined]];
  for (const cors of [false, true]) for (const durable of [false, true]) for (const heard of [false, true]) for (const avoid of [false, true]) {
    // (none twice: a step that gets a value that its instance holds is refused)
    let values = 0, ok: () => boolean = () => true;
    const value = (): string => `#f${++values}`;
    let gives: () => string = value;
    const told: unknown[] = [], seen: string[] = [], lines: string[] = [], timers: unknown[] = [], mode = `${durable ? "serveDurable" : "serveHttp"}${cors ? " with cors" : ""}${heard ? ", with onViolation" : ""}, ${avoid ? "fresh.avoid" : "fresh"}`;
    const host = { ...quiet, externals: { ok: () => ok() }, fresh: avoid ? { avoid: () => [gives()] } : () => gives(), ...(heard ? { onViolation: (_e: string, v: Any) => { seen.push(v.message); } } : {}) };
    const o = { peers: {}, ...(cors ? CORS : {}), onRequestError: (e: unknown) => { told.push(e); }, onError: (e: unknown) => { timers.push(e); } };
    const h = durable ? await H.serveDurable(g, { store: new Store(), generation: 1, peerAuth: "none", ...host, ...o }) : await H.serveHttp(g, host, o), port = (h.server.address() as net.AddressInfo).port;
    const post = (n: number, id: string, e = "e") => ask(port, "POST", `/v0/${e}/cli/M`, { "message-id": id }, `{"n":${n}}`);
    /** what a report `e` says: of a refused step what was thrown is in its violation, and its own text has the kind alone */
    const says = (e: Any) => (e instanceof H.RefusedStep ? `${e.message.includes("s3cret") ? "TOLD " : ""}refused ${e.violation.message}` : R.describeThrown(e)) as string;
    console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
    try {
      for (const [name, made] of kinds) {
        const none = name === "null" || name === "undefined", text = name === "a symbol" ? "Symbol(s3cret)" : "s3cret";
        for (const by of ["a message", ...(durable && !cors ? ["a unit"] : []), "a timer"]) {
          let asked = 0;
          told.length = seen.length = lines.length = timers.length = 0;
          gives = () => { asked++; throw made(); };
          const id = `${name}, ${by}`, r = by === "a unit" ? await ask(port, "POST", "/v0/e/cli", {}, `{"messages":[{"message":"M","id":"${id}","fields":{"n":1}}]}`) : await post(by === "a timer" ? 2 : 1, id);
          for (const t = Date.now(); by === "a timer" && !timers.length && !seen.length && Date.now() - t < 1000;) await new Promise((ok) => setTimeout(ok, 1));
          gives = value;
          const right = by === "a timer" ? r.status === 200 : r.status === 500 && (none ? r.body.includes('"the step failed"') : r.body.includes('"violation":{"kind":"runtime_error"}'));
          if (!asked || !right || r.body.includes("s3cret")) bad.push(`${mode}: ${name} at ${by} is answered ${r.status} ${r.body}${asked ? "" : ", and fresh was not asked"}`);
          const its = [...(by === "a timer" ? timers : told).map(says), ...seen.map((x) => `seen ${x}`), ...lines, ...(by === "a timer" ? told : timers).map((x) => `elsewhere ${says(x)}`)];
          const want = none ? (by === "a timer" || (durable && name === "undefined") ? `the step threw ${name}` : name) : heard ? `seen ${text}` : `refused ${text}`;
          if (its.length !== 1 || its[0] !== want) bad.push(`${mode}: ${name} at ${by} is told as ${JSON.stringify(its)}, not ${JSON.stringify([want])}`);
          if (by !== "a unit" && (await post(1, `${id}, again`)).status !== 200) bad.push(`${mode}: ${name} at ${by}: the next message is not taken`);
        }
      }
      // (what was thrown may hold much: nothing keeps it once its step is over)
      if ((h.runtime as unknown as { freshThrew?: unknown }).freshThrew !== undefined) bad.push(`${mode}: the runtime keeps what fresh threw`);
      // (an undefined of an external too)
      told.length = lines.length = 0;
      ok = () => { throw undefined; };
      const nothing = await post(9, "undefined");
      ok = () => true;
      if (nothing.status !== 500 || !nothing.body.includes('"the step failed"') || told.length !== 1 || lines.length || !says(told[0]).endsWith("undefined")) bad.push(`${mode}: an external that throws undefined is answered ${nothing.status} ${nothing.body}, and told as ${JSON.stringify([...told.map(says), ...lines])}`);
      // a step refused for what a function of the host gave, and did not throw: an external no boolean, `fresh` a value that the instance holds
      for (const [code, n] of [["runtime.adapter_not_boolean", 9], ...(avoid ? [] : [["runtime.new_not_fresh", 1]])] as [string, number][]) {
        gives = () => "#held";
        if (n === 1) await post(n, "held");
        ok = (() => "yes") as never;
        told.length = seen.length = lines.length = 0;
        const r = await post(n, code), its = [...told.map((e: Any) => `${e instanceof H.RefusedStep} ${e.violation?.code}`), ...seen.map(() => "seen"), ...lines];
        gives = value;
        ok = () => true;
        if (r.status !== 500 || !r.body.includes(code) || its.length !== 1 || its[0] !== (heard ? "seen" : `true ${code}`)) bad.push(`${mode}: a step refused with ${code} is answered ${r.status} ${r.body}, and told as ${JSON.stringify(its)}`);
      }
      // what `fresh` threw in a step of another instance, made by an external, is not of the step that called it, refused for its own value
      told.length = seen.length = 0;
      let inner = "";
      ok = () => { gives = () => { throw new Error("s3cret"); }; inner = h.runtime.receive("o", "cli", "M", [1], durable ? { id: "in", callers: true } : { id: "in" }).outcome; gives = value; return true; };
      const r = await post(9, "outer");
      ok = () => true;
      if (inner !== "violation" || r.status !== 500 || !r.body.includes("runtime.out_of_range")) bad.push(`${mode}: a step whose external made another of ${inner} is answered ${r.status} ${r.body}`);
      const its = heard ? seen : told.map(says);
      if (heard ? its.length !== 2 || its[1].includes("s3cret") : cors ? its.length !== 1 || its[0].includes("s3cret") : its.length) bad.push(`${mode}: a step whose external made another, that fresh threw in, is told as ${JSON.stringify(its)}`);
    } finally { console.error = real; await h.close(); }
  }
  // no adapter serves a port with request clauses yet: the step is the runtime's, and its caller has the violation
  const q = await loadGenerated(load(`type Id = opaque\ncontract Q { key c: Id  message Ask  message Yes  message Late  protocol { initial I  I ? Ask -> W  W ! Yes -> E  W ! Late -> E }  request Ask -> Yes within 1h else Late }\nservice S { provides q: Q  time { timer lag 1s } }`,
    "component X for S per id: Id { var k: Id = none  on q?Ask { k = new  send q!Yes } }"), tmp, "asked") as Any;
  for (const [name, made] of kinds) {
    let on = true, got: string;
    const seen: string[] = [], rt = new R.Runtime(q, { ...quiet, clock: () => 1000, instanceKey: (e: string) => `#${e}`, fresh: () => { if (on) throw made(); return "#f"; }, onViolation: (_e: string, v: Any) => { seen.push(v.message); } });
    try { const d = rt.receive("e", "q", "Ask", [], { id: "a" }); got = `${d.outcome} ${d.violation?.kind} ${d.violation?.message}`; } catch (e) { got = `throws ${String(e)}`; }
    on = false;
    const text = name === "a symbol" ? "Symbol(s3cret)" : "s3cret", none = name === "null" || name === "undefined", want = none ? `throws ${name}` : `violation runtime_error ${text}`;
    if (got !== want || seen.join() !== (none ? "" : text)) bad.push(`Runtime: ${name} at a request of a clause gives '${got}', and onViolation has '${seen.join()}'`);
    const next = rt.receive("e", "q", "Ask", [], { id: "a" });
    if (next.outcome !== "received" || !next.events.some((x: Any) => x.dir === "!" && x.msg === "Yes")) bad.push(`Runtime: ${name} at a request of a clause: the same request again is ${next.outcome}`);
  }
  return bad;
}

/** `fails`: the failure that it must cause, and that the code without it does not have */
interface Mutation { name: string; file: string; from: string; to: string; /** none: `texts` plays it */ ways?: (m: string) => boolean; fails: RegExp }
const RUN = "runtime/index.ts", DUR = "runtime/durable/index.ts", HTTP = "runtime/http.ts", FRONT = "runtime/http-frontend.ts", AT = (...its: string[]) => (m: string) => its.includes(m);
const MUTATIONS: Mutation[] = [
  { name: "the text of the values is made before the check", file: "runtime/index.ts", from: "    const its = this.message(port, msg, values);\n", to: "    JSON.stringify(values);\n    const its = this.message(port, msg, values);\n", ways: AT("serveHttp"), fails: /nested lists for a field of int, under .* is answered 400 .*the body could not be read/ },
  { name: "the content is made out of the check", file: HTTP, from: "          if (names.retry !== undefined || durable) content = hash({ msg, values });\n", to: "", ways: AT("serveHttp"), fails: /nested lists for a field of int, under .* is answered 500 .*the request failed/ },
  { name: "a date's refusal has the whole text of what came", file: "lang/dates.ts", from: "it is ${shownValue(v)}`;", to: "it is ${JSON.stringify(v)}`;", ways: AT("serveHttp"), fails: /nested lists for a field of date, under .* is answered 500 .*the step failed/ },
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
  { name: "serveHttp gives the text of a step's error", file: HTTP, from: "error: its ? describeThrown(cause) : STEP_FAILED", to: "error: describeThrown(cause)", fails: /^serveHttp: an external that throws is answered 500 .*s3cret/ },
  { name: "serveHttp tells nobody a step's error", file: HTTP, from: "if (!its) reportTo(opts, cause, path,", to: "if (!cause) reportTo(opts, cause, path,", fails: /^serveHttp: an external that throws is told 0 times/ },
  { name: "serveHttp gives no text of its own", file: HTTP, from: "        const its = mine && ownRefusal(cause);\n", to: "        const its = false;\n", fails: /^serveHttp: a refusal of the runtime is answered 500 .*the step failed/ },
  { name: "serveHttp gives the text of an error at the free places", file: HTTP, from: "{ error: its ? describeThrown(e) : READ_FAILED }", to: "{ error: describeThrown(e) }", fails: /^serveHttp: an instanceKey that throws at the free places is answered 400 .*s3cret/ },
  { name: "serveHttp tells nobody an error at the free places", file: HTTP, from: "if (!its) reportTo(opts, e, path,", to: "if (!e) reportTo(opts, e, path,", fails: /^serveHttp: an instanceKey that throws at the free places is told 0 times/ },
  { name: "serveDurable gives the text of a step's error", file: HTTP, from: "error: its ? describeThrown(cause) : failed", to: "error: describeThrown(cause)", fails: /^serveDurable: an external that throws is answered 500 .*s3cret/ },
  { name: "serveDurable tells nobody a step's error", file: HTTP, from: "if (!its && !lined) reportTo(", to: "if (!cause) reportTo(", fails: /^serveDurable: an external that throws is told 0 times/ },
  { name: "serveDurable tells an error of its clock twice", file: HTTP, from: "if (!its && !lined) reportTo(", to: "if (!its) reportTo(", fails: /^serveDurable: a clock that throws is told 2 times/ },
  { name: "serveDurable gives no text of its own", file: HTTP, from: " || ownRefusal(cause)));", to: "));", fails: /^serveDurable: a refusal of the runtime is answered 500 .*the step failed/ },
  { name: "serveDurable gives no word of a quarantine", file: HTTP, from: "(badMessage(cause) || isA(cause, Quarantined) ||", to: "(badMessage(cause) ||", fails: /^serveDurable: an instance with a breach of its store is answered .*the step failed/ },
  { name: "a BadMessage of the host is of the request", file: "runtime/hooks.ts", from: "isA(e, BadMessage) && !ofHost(e)", to: "isA(e, BadMessage)", fails: /^serveHttp: an external that throws a BadMessage after a breach is answered 400 .*s3cret/ },
  { name: "a BadMessage of another step is of the request, in serveHttp", file: HTTP, from: "if (mine && badMessage(cause)) {", to: "if (badMessage(cause)) {", fails: /^serveHttp: an external that lets the error of another step .* is answered 400 .*s3cret/ },
  { name: "a refusal of another step is of the request, in serveHttp", file: HTTP, from: "const its = mine && ownRefusal(cause);", to: "const its = ownRefusal(cause);", fails: /^serveHttp: an external that lets the refusal of another step .* is answered 500 .*s3cret/ },
  { name: "the breaches of another step are of the request, in serveHttp", file: HTTP, from: "const mine = !ofHost(e), breach = mine && isA(e, StepError)", to: "const mine = !ofHost(e), breach = isA(e, StepError)", fails: /^serveHttp: an external that lets the error of another step .* is answered 500 .*the step failed.*s3cret/ },
  { name: "a BadMessage of another step is of the request, in serveDurable", file: HTTP, from: "if (word && badMessage(cause)) { reply(400, { error: describeThrown(cause), ...breach }); return; }\n        if (finding)", to: "if (badMessage(cause)) { reply(400, { error: describeThrown(cause), ...breach }); return; }\n        if (finding)", fails: /^serveDurable: an external that lets the error of another step .* is answered 400 .*s3cret/ },
  { name: "a refusal of another step is of the request, in serveDurable", file: HTTP, from: "(word && (badMessage(cause) || isA(cause, Quarantined) || ownRefusal(cause)));", to: "ownRefusal(cause) || (word && (badMessage(cause) || isA(cause, Quarantined)));", fails: /^serveDurable: an external that lets the refusal of another step .* is answered 500 .*s3cret/ },
  { name: "the breaches of another step are of the request, in serveDurable", file: HTTP, from: "const breach = mine && isA(e, StepError)", to: "const breach = isA(e, StepError)", fails: /^serveDurable: an external that lets the error of another step .* is answered 500 .*the step failed.*s3cret/ },
  { name: "a BadMessage of another step is of a broker's delivery, with cors", file: FRONT, from: "ofHost(e) || !badMessage(c)", to: "!badMessage(c)", fails: /^serveHttp with cors: an external that lets the BadMessage of another step .* is answered 400 .*s3cret/ },
  // (what a function of the host or its store throws, whatever its class)
  { name: "a refusal that an external let through is this request's", file: DUR, from: "return this.cuts(e, entity) || !ofHost(e);", to: "return true;", fails: /^serveDurable: an external that lets the error of another step through is answered 400/ },
  { name: "a refusal let through is this request's, with cors", file: HTTP, from: "    if (!runtime.isOwn(e, entity)) return undefined;\n", to: "", fails: /^serveDurable with cors: an external that lets a StaleGeneration through is answered 412/ },
  { name: "a quarantine let through in a step is this request's, with cors", file: HTTP, from: "if (runtime.isOwn(cause, entity) && (isA(cause, StoreBreach) || isA(cause, Quarantined)))", to: "if (isA(cause, StoreBreach) || isA(cause, Quarantined))", fails: /^serveDurable with cors: a step whose cause is another's Quarantined is answered 500 .*quarantined/ },
  { name: "a quarantine let through in a step is this request's", file: HTTP, from: "word = mine && runtime.isOwn(cause, entity);", to: "word = mine;", fails: /^serveDurable: an external that throws a BadMessage after a breach is told|^serveDurable: a step whose cause is another's Quarantined is answered 500 .*s3cret/ },
  { name: "a RunStopped let through is this request's", file: HTTP, from: "if (mine && isA(e, RunStopped)) { answered", to: "if (isA(e, RunStopped)) { answered", fails: /^serveDurable: an external that lets a RunStopped through is answered 0 / },
  { name: "a StaleGeneration let through is this request's", file: HTTP, from: "if (mine && isA(e, StaleGeneration)) { reply", to: "if (isA(e, StaleGeneration)) { reply", fails: /^serveDurable: an external that lets a StaleGeneration through is answered 412 / },
  { name: "a IdReuse let through is this request's", file: HTTP, from: "if (mine && (isA(e, ReceivedBefore) || isA(e, IdReuse))) {", to: "if (isA(e, ReceivedBefore) || isA(e, IdReuse)) {", fails: /^serveDurable: an external that lets a IdReuse through is answered 500 .*the request failed/ },
  { name: "a OverCapacity let through is this request's", file: HTTP, from: "if (mine && isA(e, OverCapacity)) { reply", to: "if (isA(e, OverCapacity)) { reply", fails: /^serveDurable: an external that lets a OverCapacity through is answered 422 / },
  { name: "a StoreBreach let through is this request's", file: HTTP, from: "broken = word && isA(cause, StoreBreach);", to: "broken = isA(cause, StoreBreach);", fails: /^serveDurable: an external that lets a StoreBreach through is answered 500 .*quarantined/ },
  { name: "a Quarantined let through is this request's", file: HTTP, from: "|| (word && (badMessage(cause) || isA(cause, Quarantined) || ownRefusal(cause)));", to: "|| isA(cause, Quarantined) || (word && (badMessage(cause) || ownRefusal(cause)));", fails: /^serveDurable: an external that lets a Quarantined through is answered 500 .*s3cret/ },
  { name: "a refusal of the clock's is this request's", file: HTTP, from: "const stored = mine && isA(e, OtherRules)", to: "const stored = isA(e, OtherRules)", fails: /^serveDurable: a clock that lets an OtherRules through is answered 503/ },
  { name: "a refusal let through after the answer is known", file: HTTP, from: "refused || (mine && isA(e, StepError)) || badMessage(e)", to: "refused || !mine || isA(e, StepError) || badMessage(e)", fails: /^serveDurable: an onBreach that lets a StoreBreach through: .* told 0 times/ },
  { name: "another run's stop is told to nobody", file: HTTP, from: "isA(e, RunStopped) && runtime.isStopped;", to: "isA(e, RunStopped);", fails: /^serveDurable: an onBreach that lets a RunStopped through: .* told 0 times/ },
  { name: "another run's stop at a timer is told to nobody", file: HTTP, from: "if (!ended(e)) reportOf(", to: "if (!isA(e, RunStopped)) reportOf(", fails: /^serveDurable: a timer whose external lets a RunStopped through is told as ''/ },
  { name: "this run's own stop is told, with cors", file: FRONT, from: "if (k ? !(over && isA(x, RunStopped)) : !over && r.own) report(x);", to: "if (k || (!over && r.own)) report(x);", fails: /^serveDurable with cors: a stop of the run in an external is told 1 times/ },
  { name: "serveHttp tells nobody a refused step", file: HTTP, from: "      tellRefused(opts, told, d, path, { method: \"POST\", entity, port, event: msg });\n", to: "", fails: /^serveHttp, no onRequestError: an OtherRules of an external is told 0 times/ },
  { name: "serveDurable tells nobody a refused step", file: HTTP, from: "for (const d of its ? (\"deliveries\" in its ? its.deliveries : [its]) : []) tellRefused(", to: "for (const d of [] as Delivery[]) tellRefused(", fails: /^serveDurable, no onRequestError: an OtherRules of an external is told 0 times/ },
  { name: "a refused step whose entry throws a hook's error is told to nobody", file: HTTP, from: "          its ??= unreturned.get(runtime) as Delivery | UnitAnswer | undefined;\n          for (const e of errors)", to: "          for (const e of errors)", fails: /^serveDurable: a refusal by an external, and an onBreach that throws a StoreBreach of another run: the host is told the hook's$/ },
  { name: "every refused step is told", file: HTTP, from: "d.violation && refusing.has(d.violation) &&", to: "d.violation &&", fails: /^serveHttp, no onRequestError: a value out of its range is told 1 times/ },
  { name: "a refused step that onViolation had is told again", file: HTTP, from: "refusing.has(d.violation) && !told.has(d.violation)) reportTo(", to: "refusing.has(d.violation)) reportTo(", fails: /with onViolation: an OtherRules of an external is told 1 times/ },
  { name: "this run's own breach is an error of the host", file: DUR, from: "return this.cuts(e, entity) || !ofHost(e);", to: "return !ofHost(e);", fails: /^serveDurable: an instance whose breach an external lets through is answered .*the step failed/ },
  { name: "an error of the store at a step is the runtime's by its class", file: DUR, from: "try { return asked(f); }", to: "try { return f(); }", fails: /^serveDurable: a store that fails with an error of the runtime's class is answered 500 .*s3cret/ },
  { name: "an error of the store at a read is the runtime's by its class", file: DUR, from: "const D = asked(() => this.store.read(x));", to: "const D = this.store.read(x);", fails: /^serveDurable: a store that throws a BadMessage at the free places is answered 400 .*s3cret/ },
  { name: "the free places have the key of another instance", file: HTTP, from: "        if (keyTaken(e, runtime, entity)) { reply(409, KEY_TAKEN_ANSWER); return; }\n        const its = badMessage", to: "        const its = badMessage", fails: /^serveHttp: the free places of a name with another instance's key are answered 400 .*s3cret/ },
  { name: "a step's error let through is told twice, with cors", file: FRONT, from: "isA(e, StepError) && !ofHost(e) ? breachOf(e)", to: "isA(e, StepError) ? breachOf(e)", fails: /^serveHttp with cors: an external that lets the error of another step through is told 2 times/ },
  { name: "a finding is known by its text", file: HTTP, from: "const finding = runtime.recordedNotRun(e, entity);", to: "const finding = isA(e, StepError) && isA(cause, Error) && describeThrown(cause) === textsOf(breachOf(e))?.[0];", fails: /^serveDurable: an error with the text of a breach .*recorded_not_run/ },
  { name: "a finding is known by its text, with cors", file: HTTP, from: "if (runtime.recordedNotRun(e, entity)) return", to: "if (isA(e, StepError) && isA(cause, Error) && describeThrown(cause) === textsOf(breachOf(e))?.[0]) return", fails: /^serveDurable with cors: an error with the text of a breach .*recorded_not_run/ },
  { name: "the finding of another instance is the request's", file: "runtime/durable/index.ts", from: "this.findings.get(e as object) === entity && !ofHost(e)", to: "this.findings.has(e as object)", fails: /^serveDurable: the finding of another instance .*recorded_not_run/ },
  { name: "a finding is not marked", file: "runtime/durable/index.ts", from: "      this.findings.set(se, x);\n", to: "", fails: /^serveDurable: an id on record without its answer is answered .*the step failed/ },
  { name: "the answers of a pure external are told in a delivery", file: HTTP, from: "{ breach: answeredBreach(d.breach) }", to: "{ breach: d.breach }", fails: /^serveHttp: a pure external that answers two ways is answered .*s3cret/ },
  { name: "serveHttp gives the text of the engine at a body", file: HTTP, from: "        const its = wordOfBody(e);\n        reply(400, { error: its ?? BODY_FAILED });\n        if (its === undefined) reportTo(opts, e, path, { method: \"POST\", entity, port, event: msg });\n        return;", to: "        reply(400, { error: describeThrown(e) });\n        return;", fails: /^serveHttp: an error of the engine at a body is answered 400 .*s3cret/ },
  { name: "serveDurable gives the text of the engine at a body", file: HTTP, from: ": {}; } catch (e) { unread(e); return; }", to: ": {}; } catch (e) { reply(400, { error: `the body is not JSON: ${describeThrown(e)}` }); return; }", fails: /^serveDurable: an error of the engine at a body is answered 400 .*s3cret/ },
  { name: "serveDurable gives the text of the engine at the names of the fields", file: HTTP, from: "values = fieldsOf(p, port, msg, body); } catch (e) { unread(e); return; }", to: "values = fieldsOf(p, port, msg, body); } catch (e) { reply(400, { error: describeThrown(e) }); return; }", fails: /^serveDurable: an error of the engine at the names of the fields is answered 400 .*s3cret/ },
  { name: "serveDurable gives the text of the engine at the fields of a unit", file: HTTP, from: "try { msgs = messagesOf(p, port, body); } catch (e) { unread(e); return; }", to: "try { msgs = messagesOf(p, port, body); } catch (e) { reply(400, { error: describeThrown(e) }); return; }", fails: /^serveDurable: an error of the engine at the fields of a unit is answered 400 .*s3cret/ },
  { name: "a step refused for what fresh threw is told to nobody", file: RUN, from: "      if (threw) refusing.add(v);\n", to: "", fails: /^serveHttp, fresh: an Error at a message is told as \[\], not/ },
  { name: "a step refused for what an external gave is told to nobody", file: RUN, from: 'if (ofHost(e.cause) || HOST.has(v.code ?? "")) refusing', to: "if (ofHost(e.cause)) refusing", fails: /^serveHttp, fresh: a step refused with runtime.adapter_not_boolean is answered 500 .*, and told as \[\]$/ },
  { name: "a step refused for a value that fresh gave is told to nobody", file: RUN, from: '      if (HOST.has(v.code ?? "")) refusing.add(v); // (a value of `fresh` that `new` cannot be)\n', to: "", fails: /^serveHttp, fresh: a step refused with runtime.new_not_fresh is answered 500 .*, and told as \[\]$/ },
  { name: "what fresh threw is read by its message alone", file: RUN, from: "r.message = describeThrown(threw.e); ", to: "", fails: /^serveHttp, fresh: a text at a message is told as \["refused undefined"\]/ },
  { name: "a where of what fresh threw is the component's", file: RUN, from: " r.where = undefined; }", to: " }", fails: /^serveDurable, fresh: a RuntimeError with a where that no JSON has at a message is answered 500 .*the step failed/ },
  { name: "an undefined that fresh or an external threw is no error to serveDurable", file: DUR, from: "const e = u === undefined ? new Error(\"the step threw undefined\") : u;", to: "const e = u;", fails: /^serveDurable, fresh: undefined at a message is told as/ },
  { name: "a null that fresh threw is told as the step's own error", file: RUN, from: "throw threw ? threw.e : e;", to: "throw e;", fails: /^serveHttp, fresh: null at a message is told as \["Cannot read/ },
  { name: "what fresh threw is kept", file: RUN, from: "    this.freshThrew = undefined;\n", to: "", fails: /^serveHttp, fresh: the runtime keeps what fresh threw/ },
  { name: "an error of the host is the runtime's by its class", file: "runtime/hooks.ts", from: "isA(e, RuntimeErr) && !ofHost(e)", to: "isA(e, RuntimeErr)", fails: /^serveHttp: an instanceKey that throws an error of the runtime's class at the free places is answered 400 .*s3cret/ },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-request-faults-")), t0 = Date.now(), i = process.argv.indexOf("--mutations");
let failed = 0;
if (i < 0) {
  const H = await import("../src/runtime/http-store.js");
  // (`--all` goes on after a failure; a version before 0.2 has only some of the ways)
  const bad = await play(tmp, H, (m) => "serveDurable" in H || !/durable|cors|authenticate|senders$/i.test(m), process.argv.includes("--all"), process.argv.includes("--whole"));
  const its = await texts(tmp, path.join(VIZ, "src"));
  for (const b of [...bad, ...its]) console.log(`  FAIL ${b}`);
  failed = bad.length + its.length;
  if (!bad.length) console.log("  ok   every request is answered, and the next one is served");
  if (!its.length) console.log("  ok   no answer has the text of an error of the host, and the operator is told each, once");
} else {
 const those = MUTATIONS.filter((mu) => !process.argv[i + 1] || mu.name.includes(process.argv[i + 1]));
 // the code with no mutation first: what it fails itself shows nothing of a mutation
 const its = await play(tmp, await import("../src/runtime/http-store.js"), (m) => those.some((mu) => mu.ways?.(m)), true);
 if (those.some((mu) => !mu.ways)) its.push(...await texts(tmp, path.join(VIZ, "src")));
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
  const bad = mu.ways ? await play(tmp, await import(pathToFileURL(path.join(dir, "runtime/http-store.ts")).href) as Http, mu.ways) : await texts(tmp, dir), meant = !!bad[0] && mu.fails.test(bad[0]);
  if (!meant) failed++;
  console.log(meant ? `  ok   mutation '${mu.name}': ${bad[0].slice(0, 260)}` : `  FAIL mutation '${mu.name}' ${bad.length ? `fails, but not as it must (${mu.fails}): ${bad[0].slice(0, 260)}` : "is not noticed"}`);
 }
}
console.log(`request-faults: ${failed ? `${failed} failed` : "all passed"} (${Date.now() - t0} ms)`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
