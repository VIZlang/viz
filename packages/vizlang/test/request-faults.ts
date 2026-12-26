// No request ends the process: whatever a client sends, `serveHttp` and `serveDurable` answer it (or close its connection), and the
// next request is served. Each handler of the two (the plain one, and the one of a program with reads or senders, or of a host that
// gives `authenticate` or `cors`), with texts that a check, a hash or an error's own text may not survive, under each name of a request.
//
//   npx tsx test/request-faults.ts              the requests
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
const BODIES: [string, string | Buffer][] = [["nested lists alone", deep(10_000, "[", "0", "]")], ["an open list", "[".repeat(100_000)], ["__proto__ alone", "{\"__proto__\":{\"n\":1}}"], ["__proto__ beside", body({}).replace("{", "{\"__proto__\":{\"n\":1},")], ["constructor beside", body({ constructor: "1" })],
  ["null", "null"], ["bytes that are no text", Buffer.from([0x7b, 0xff, 0xfe, 0xc0, 0x7d])], ["a mark in front", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body({}))])], ["nothing", ""], ["a field too many", body({ zz: deep(10_000, "[", "0", "]") })], ["a long name of a field", body({ ["z".repeat(1_000_000)]: "0" })]];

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
/** sends one request, and gives its answer: 0 when the connection was closed without one */
const ask = (port: number, method: string, target: string, headers: http.OutgoingHttpHeaders, text: string | Buffer): Promise<Said> => new Promise((ok) => {
  const q = http.request({ port, host: "127.0.0.1", method, path: target, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(text), ...headers }, agent: false }, (r) => {
    let all = ""; r.on("data", (x) => { all += x; }); r.on("end", () => ok({ status: r.statusCode!, body: all })); r.on("error", () => ok({ status: 0, body: "" }));
  });
  q.on("error", (e) => ok({ status: 0, body: String(e) }));
  const late = setTimeout(() => { ok({ status: -1, body: "no answer in 10 s" }); q.destroy(); }, 10_000); q.on("close", () => { clearTimeout(late); });
  q.end(text);
});
/** bytes as they are, for what no client library sends */
const raw = (port: number, text: string): Promise<void> => new Promise((ok) => { const s = net.connect(port, "127.0.0.1", () => { s.end(text, "latin1"); }); s.on("error", () => ok()); s.on("data", () => {}); s.on("close", () => ok()); setTimeout(() => s.destroy(), 500).unref(); });

type Http = typeof import("../src/runtime/http.js");
const CORS = { cors: { origins: ["http://localhost:5173"] } }, AUTH = { authenticate: () => "#who" }, ROLE = { authenticate: () => "A" };
/** the ways to serve: the program, whether `serveDurable`, the options */
const MODES: [string, string, boolean, Any][] = [["serveHttp", "plain", false, {}], ["serveHttp, keyed", "keyed", false, {}], ["serveHttp, a program that sends", "sending", false, {}], ["serveHttp with cors", "plain", false, CORS], ["serveHttp with authenticate", "plain", false, AUTH],
  ["serveHttp with a read and senders", "asking", false, ROLE], ["serveDurable", "plain", true, {}], ["serveDurable, keyed", "keyed", true, {}], ["serveDurable, a program that sends", "sending", true, {}], ["serveDurable with cors", "plain", true, CORS], ["serveDurable with authenticate", "plain", true, AUTH], ["serveDurable with a read and senders", "asking", true, ROLE]];

/** plays every request to each way to serve; gives what ended a handler, or was not answered. `only`: the ways that are there */
async function play(tmp: string, H: Http, only: (m: string) => boolean, all = false): Promise<string[]> {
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
    for (const [mode, name, durable, more] of MODES) {
      if (!only(mode)) continue;
      const since = Date.now();
      const told: string[] = [], g = await loadGenerated(load(...PROGRAMS[name]), tmp, `faults-${name}`), host = { ...quiet, counters: { L: () => 5 } };
      const o = { peers: name === "sending" ? { be: `http://127.0.0.1:${(peer.address() as net.AddressInfo).port}` } : {}, onLost: () => {}, onRequestError: (_e: unknown, w: Any) => { told.push(`${w.method} ${w.entity} ${w.port} ${w.event}`); }, onError: () => {}, ...more };
      const h = durable ? await H.serveDurable(g, { store: new MemoryStore(), generation: 1, peerAuth: "none", ...host, ...o } as Any) : await H.serveHttp(g, host as Any, o as Any);
      const port = (h.server.address() as net.AddressInfo).port, M = "/v0/e/cli/M", key = name === "keyed" ? { "conversation-key": "#a" } : {};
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
      for (const [n, headers] of [...names, ["Message-Id of a request before", { "message-id": "had" }], ["Idempotency-Key of a request before", { "idempotency-key": "had2" }]] as [string, Record<string, string>][]) {
        if (n.endsWith("before")) await one(`a request under ${n.split(" ")[0]}`, () => ask(port, "POST", M, { ...key, ...headers }, body({})), (r) => r.status === 200);
        const lists: [string, string | Buffer][] = [...FIELDS.flatMap(([f, t]) => VALUES.map(([v, x]) => [`${v} for a field of ${t}`, body({ [f]: x })] as [string, string])), ...BODIES];
        let at = Date.now();
        for (const [what, text] of lists) {
          // (some are a value of some type: then it is a message, or another request under the name)
          if (Date.now() - at > 700 && process.argv.includes("--times")) console.log(`before ${what}: ${Date.now() - at} ms`);
          at = Date.now();
          const fine = what.includes(" for a field of ") || what === "a mark in front" && !front, large = text.length > 1 << 20;
          await one(`${what}, under ${n}`, () => ask(port, "POST", M, { ...key, ...headers }, text), (r) => !r.body.includes("call stack") && (large ? r.status === 413 : r.status === 400 || (fine && (r.status === 200 || r.status === 409 || unknown(r)))));
          if (!durable || n !== "no name") continue;
          if (typeof text === "string") await one(`${what}, in a unit`, () => ask(port, "POST", "/v0/e/cli", key, `{"messages":[{"message":"M","id":"${what}","fields":${text || "0"}}]}`), (r) => !r.body.includes("call stack") && (r.status >= 200 && r.status < 500 || unknown(r)));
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
        await one(what, () => ask(port, "POST", "/v0/e/cli", key, text), (r) => r.status >= 200 && r.status < 500 || unknown(r));
      if (process.argv.includes("--times")) console.log(`units ${Date.now() - since}`);
      if (name === "asking") for (const [n, args] of [["none", ""], ["a long one", `n=${"9".repeat(12_000)}`], ["__proto__", "__proto__=1"], ["no UTF-8", "n=%ff"], ["half of a pair", "k=%ed%a0%80"], ["nested lists", `n=${"[".repeat(10_000)}`], ["twice", "n=1&n=1"]])
        await one(`a read whose arguments are ${n}`, () => ask(port, "GET", `/v0/e/cli/R?${args}`, {}, ""));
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

interface Mutation { name: string; file: string; from: string; to: string; ways: (m: string) => boolean }
const HTTP = "runtime/http.ts", FRONT = "runtime/http-frontend.ts", ANY = () => true;
const MUTATIONS: Mutation[] = [
  { name: "the text of the values is made before the check", file: "runtime/index.ts", from: "    const its = this.message(port, msg, values);\n", to: "    JSON.stringify(values);\n    const its = this.message(port, msg, values);\n", ways: (m) => m === "serveHttp" },
  { name: "the content is made out of the check", file: HTTP, from: "        if (names.retry !== undefined) content = contentOf(runtime, port, null, { msg, values });\n      } catch (e) {", to: "      } catch (e) {", ways: (m) => m === "serveHttp" },
  { name: "a date's refusal has the whole text of what came", file: "lang/dates.ts", from: "it is ${shownValue(v)}`;", to: "it is ${JSON.stringify(v)}`;", ways: (m) => m === "serveHttp" },
  { name: "no boundary", file: FRONT, from: "    try { f(...a); } catch (e) {\n      const bad", to: "    f(...a);\n    try { /* gone */ } catch (e) {\n      const bad", ways: ANY },
  { name: "no boundary around the body of serveHttp and serveDurable", file: HTTP, from: "  req.on(\"end\", safe(() => { if (!over) body(Buffer.concat(chunks)); }));", to: "  req.on(\"end\", () => { if (!over) body(Buffer.concat(chunks)); });", ways: ANY },
  { name: "no boundary around the listener of serveHttp", file: HTTP, from: "    safe(() => { serve(req, res, safe); })();", to: "    serve(req, res, safe);", ways: (m) => m === "serveHttp with cors" },
  { name: "no boundary around the listener of serveDurable", file: HTTP, from: "    safe(() => { serve(safe); })();", to: "    serve(safe);", ways: (m) => m === "serveDurable with cors" },
  { name: "the host is not told", file: FRONT, from: "      reportTo(opts, e, path, { method: req.method", to: "      if (!e) reportTo(opts, e, path, { method: req.method", ways: ANY },
  { name: "a request with no answer is left open", file: FRONT, from: "      if (!res.writableEnded) req.socket.destroy();\n      if (bad)", to: "      if (bad)", ways: (m) => m === "serveDurable" },
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-request-faults-")), t0 = Date.now(), i = process.argv.indexOf("--mutations");
let failed = 0;
if (i < 0) {
  const H = await import("../src/runtime/http.js");
  // (`--all` goes on after a failure; a version before 0.2 has only some of the ways)
  const bad = await play(tmp, H, (m) => "serveDurable" in H || !/durable|cors|authenticate|senders$/i.test(m), process.argv.includes("--all"));
  for (const b of bad) console.log(`  FAIL ${b}`);
  failed = bad.length;
  if (!failed) console.log("  ok   every request is answered, and the next one is served");
} else for (const [n, mu] of MUTATIONS.entries()) {
  if (process.argv[i + 1] && !mu.name.includes(process.argv[i + 1])) continue;
  const dir = path.join(tmp, `m${n}`), file = path.join(dir, mu.file);
  fs.cpSync(path.join(VIZ, "src"), dir, { recursive: true });
  let text = fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  if (text.split(mu.from).length !== 2) throw new Error(`the text to replace of '${mu.name}' occurs ${text.split(mu.from).length - 1} times in ${mu.file}`);
  text = text.replace(mu.from, () => mu.to);
  if (mu.name === "the content is made out of the check") text = text.replace("      // (a port whose conversation is not the caller's to name reads", () => "      if (names.retry !== undefined) content = contentOf(runtime, port, null, { msg, values: JSON.parse(JSON.stringify(values)) as Value[] });\n      // (a port whose conversation is not the caller's to name reads");
  fs.writeFileSync(file, text);
  const bad = await play(tmp, await import(pathToFileURL(path.join(dir, HTTP)).href) as Http, mu.ways);
  if (!bad.length) failed++;
  console.log(bad.length ? `  ok   mutation '${mu.name}': ${bad[0].slice(0, 260)}` : `  FAIL mutation '${mu.name}' is not noticed`);
}
console.log(`request-faults: ${failed ? `${failed} failed` : "all passed"} (${Date.now() - t0} ms)`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
